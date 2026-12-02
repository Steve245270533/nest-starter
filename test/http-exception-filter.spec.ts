import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import {
  BadRequestException,
  Controller,
  Get,
  Logger,
  NotFoundException,
  Res,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { configureApp } from "../src/commons/http/configure-app.js";
import { HttpCommonModule } from "../src/commons/http/http-common.module.js";
import { getRequestId } from "../src/commons/logger/request-context.js";
import { Result } from "../src/commons/utils/result.js";
import { createTestConfigModule } from "./support/test-config.module.js";

import type { INestApplication } from "@nestjs/common";
import type { Response } from "express";

@Controller("errors")
class ErrorController {
  @Get("database")
  database() {
    return Promise.reject(
      new Error("Can't reach database server: private connection details"),
    );
  }

  @Get("business")
  business() {
    throw new NotFoundException("用户不存在");
  }

  @Get("validation")
  validation() {
    throw new BadRequestException(["姓名不能为空", "年龄不能为空"]);
  }

  @Get("trace")
  trace() {
    return Result.ok(getRequestId() ?? null);
  }

  @Get("stream-fail")
  streamFail(@Res() res: Response) {
    res.status(202).write("partial");
    throw new Error("stream interrupted after headers sent");
  }

  @Get("response-ended")
  responseEnded(@Res() res: Response) {
    res.status(202).send("complete");
    throw new Error("exception after response ended");
  }
}

void describe("HTTP exception responses and request tracing", () => {
  let app: INestApplication<Parameters<typeof request>[0]>;
  const logs: Array<{
    level: "log" | "warn" | "error";
    message: unknown;
    stack?: string;
    context?: string;
    requestId?: string;
  }> = [];

  before(async () => {
    const module = await Test.createTestingModule({
      imports: [
        createTestConfigModule({ file: false, access: true }),
        HttpCommonModule,
      ],
      controllers: [ErrorController],
    })
      .overrideProvider(Logger)
      .useValue({
        log: (message: unknown, context?: string) => {
          logs.push({ level: "log", message, context });
        },
        warn: (message: unknown, context?: string) => {
          logs.push({
            level: "warn",
            message,
            context,
            requestId: getRequestId(),
          });
        },
        error: (message: unknown, stack?: string, context?: string) => {
          logs.push({ level: "error", message, stack, context });
        },
      })
      .compile();
    app = module.createNestApplication({ logger: false });
    await configureApp(app);
    await app.init();
  });

  after(async () => {
    await app?.close();
  });

  void it("formats unexpected async errors, logs request context, and sets X-Request-Id", async () => {
    logs.length = 0;
    const res = await request(app.getHttpServer())
      .get("/api/errors/database?token=secret")
      .expect(500, {
        code: 500,
        msg: "Internal server error",
        data: null,
      });

    assert.equal(typeof res.headers["x-request-id"], "string");
    assert.ok(res.headers["x-request-id"].length > 0);
    const errors = logs.filter(
      (entry) => entry.context === "HttpExceptionsFilter",
    );
    assert.equal(errors.length, 1);
    assert.match(
      String(errors[0]?.message),
      /^GET \/api\/errors\/database - Can't reach database server/,
    );
    assert.equal(typeof errors[0]?.stack, "string");
  });

  void it("writes access logs by status level without query strings", async () => {
    logs.length = 0;
    await request(app.getHttpServer())
      .get("/api/errors/trace?token=secret")
      .expect(200);
    await request(app.getHttpServer()).get("/api/errors/business").expect(404);
    await request(app.getHttpServer()).get("/api/errors/database").expect(500);

    const accessLogs = logs.filter((entry) => entry.context === "HTTP");
    assert.deepEqual(
      accessLogs.map(({ level, message }) => [
        level,
        String(message).replace(/ [\d.]+ms$/, ""),
      ]),
      [
        ["log", "GET /api/errors/trace 200"],
        ["warn", "GET /api/errors/business 404"],
        ["error", "GET /api/errors/database 500"],
      ],
    );
  });

  void it("preserves incoming X-Request-Id across AsyncLocalStorage and response headers", async () => {
    const customId = "req-trace-12345";
    const res = await request(app.getHttpServer())
      .get("/api/errors/trace")
      .set("X-Request-Id", customId)
      .expect(200, {
        code: 200,
        msg: "success",
        data: customId,
      });

    assert.equal(res.headers["x-request-id"], customId);
  });

  void it("replaces invalid incoming X-Request-Id values", async () => {
    for (const invalidId of ["has space", "x".repeat(129), "a/b"]) {
      const res = await request(app.getHttpServer())
        .get("/api/errors/trace")
        .set("X-Request-Id", invalidId)
        .expect(200);

      const requestId = res.headers["x-request-id"];
      assert.notEqual(requestId, invalidId);
      assert.match(String(requestId), /^[\da-f-]{36}$/);
      assert.deepEqual(res.body, {
        code: 200,
        msg: "success",
        data: requestId,
      });
    }
  });

  void it("tracks unmatched routes under the API prefix", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/unknown")
      .expect(404);
    assert.equal(typeof res.headers["x-request-id"], "string");
  });

  for (const { body, status } of [
    { body: "{", status: 400 },
    { body: JSON.stringify("x".repeat(128 * 1024)), status: 413 },
  ]) {
    void it(`traces JSON requests rejected with ${status} during parsing`, async () => {
      logs.length = 0;
      const requestId = `parse-${status}`;
      const response = await request(app.getHttpServer())
        .post("/api/errors/trace")
        .set("X-Request-Id", requestId)
        .type("json")
        .send(body)
        .expect(status)
        .expect("X-Request-Id", requestId);

      assert.partialDeepStrictEqual(response.body, {
        code: status,
        data: null,
      });
      const accessLogs = logs.filter((entry) => entry.context === "HTTP");
      assert.deepEqual(
        accessLogs.map(({ level, message, requestId }) => ({
          level,
          message: String(message).replace(/ [\d.]+ms$/, ""),
          requestId,
        })),
        [
          {
            level: "warn",
            message: `POST /api/errors/trace ${status}`,
            requestId,
          },
        ],
      );
    });
  }

  void it("skips request tracing for Swagger and Knife4j routes", async () => {
    const docHtml = await request(app.getHttpServer())
      .get("/doc.html")
      .expect(200);
    assert.equal(docHtml.headers["x-request-id"], undefined);
    const scriptMatch = /src="(assets\/js\/app\.[^"]+\.js)"/.exec(docHtml.text);
    assert.ok(scriptMatch?.[1]);

    for (const docPath of [
      "/swagger",
      `/${scriptMatch[1]}`,
      "/services.json",
    ]) {
      const res = await request(app.getHttpServer()).get(docPath).expect(200);
      assert.equal(res.headers["x-request-id"], undefined);
    }
  });

  void it("aborts an incomplete response when the handler throws", async () => {
    logs.length = 0;
    await assert.rejects(
      request(app.getHttpServer())
        .get("/api/errors/stream-fail")
        .timeout({ deadline: 1000 }),
      { code: "ECONNRESET" },
    );
    assert.equal(
      logs.filter((entry) => entry.context === "HttpExceptionsFilter").length,
      1,
    );
    assert.equal(logs.filter((entry) => entry.context === "HTTP").length, 1);
  });

  void it("preserves a completed response when the handler throws", async () => {
    logs.length = 0;
    const res = await request(app.getHttpServer())
      .get("/api/errors/response-ended")
      .expect(202, "complete");

    assert.equal(typeof res.headers["x-request-id"], "string");
    const errors = logs.filter(
      (entry) => entry.context === "HttpExceptionsFilter",
    );
    assert.equal(errors.length, 1);
  });

  void it("preserves business exception statuses and messages", async () => {
    await request(app.getHttpServer()).get("/api/errors/business").expect(404, {
      code: 404,
      msg: "用户不存在",
      data: null,
    });
  });

  void it("returns the first validation message", async () => {
    await request(app.getHttpServer())
      .get("/api/errors/validation")
      .expect(400, {
        code: 400,
        msg: "姓名不能为空",
        data: null,
      });
  });
});
