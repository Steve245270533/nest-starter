import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { after, before, describe, it } from "node:test";
import { setTimeout } from "node:timers/promises";

import { Prisma } from "@generated/client.js";
import {
  BadGatewayException,
  BadRequestException,
  Controller,
  Get,
  Logger,
  NotFoundException,
  Param,
  Req,
  Res,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  WINSTON_MODULE_NEST_PROVIDER,
  WINSTON_MODULE_PROVIDER,
} from "nest-winston";
import request from "supertest";
import { transports } from "winston";

import { configureApp } from "@/commons/http/configure-app.js";
import { HttpCommonModule } from "@/commons/http/http-common.module.js";
import { getRequestId } from "@/commons/logger/request-context.js";
import { Result } from "@/commons/utils/result.js";

import { createTestConfigModule } from "./support/test-config.module.js";

import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Request, Response } from "express";
import type { Logger as WinstonLogger } from "winston";

@Controller("errors")
class ErrorController {
  @Get("database")
  database() {
    return Promise.reject(
      new Error("Can't reach database server: private connection details"),
    );
  }

  @Get("prisma/:code")
  prisma(@Param("code") code: string) {
    throw new Prisma.PrismaClientKnownRequestError("private database details", {
      code,
      clientVersion: Prisma.prismaVersion.client,
      meta: { target: ["private_column"] },
    });
  }

  @Get("business")
  business() {
    throw new NotFoundException("用户不存在");
  }

  @Get("bad-gateway")
  badGateway() {
    throw new BadGatewayException("upstream private details");
  }

  @Get("slow")
  async slow() {
    await setTimeout(100);
    return Result.ok(null);
  }

  @Get("client")
  client(@Req() req: Request) {
    return Result.ok({ ip: req.ip, protocol: req.protocol });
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
  let app: NestExpressApplication;
  const logs: Array<{
    level: "log" | "warn" | "error";
    message:
      | string
      | {
          message: string;
          method: string;
          path: string;
          statusCode?: number;
          durationMs: number;
          aborted?: boolean;
        };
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
        log: (message: (typeof logs)[number]["message"], context?: string) => {
          logs.push({ level: "log", message, context });
        },
        warn: (message: (typeof logs)[number]["message"], context?: string) => {
          logs.push({
            level: "warn",
            message,
            context,
            requestId: getRequestId(),
          });
        },
        error: (
          message: (typeof logs)[number]["message"],
          stack?: string,
          context?: string,
        ) => {
          logs.push({ level: "error", message, stack, context });
        },
      })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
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
    const errorMessage = errors[0]?.message;
    assert.ok(typeof errorMessage === "string");
    assert.match(
      errorMessage,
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
    for (const { message } of accessLogs) {
      assert.ok(typeof message === "object");
      assert.equal(message.method, "GET");
      assert.ok(!message.path.includes("?"));
      assert.equal(typeof message.statusCode, "number");
      assert.equal(typeof message.durationMs, "number");
      assert.ok(message.durationMs >= 0);
    }
    assert.deepEqual(
      accessLogs.map(({ level, message }) => [
        level,
        (typeof message === "string" ? message : message.message).replace(
          / [\d.]+ms$/,
          "",
        ),
      ]),
      [
        ["log", "GET /api/errors/trace 200"],
        ["warn", "GET /api/errors/business 404"],
        ["error", "GET /api/errors/database 500"],
      ],
    );
  });

  for (const code of ["P2002", "P2003", "P2025", "P2024"]) {
    void it(`treats unhandled Prisma ${code} as an internal error`, async () => {
      logs.length = 0;
      await request(app.getHttpServer())
        .get(`/api/errors/prisma/${code}`)
        .expect(500, { code: 500, msg: "Internal server error", data: null });
      assert.equal(
        logs.filter((entry) => entry.context === "HttpExceptionsFilter").length,
        1,
      );
    });
  }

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
          message: (typeof message === "string"
            ? message
            : message.message
          ).replace(/ [\d.]+ms$/, ""),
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
    const accessLogs = logs.filter((entry) => entry.context === "HTTP");
    assert.equal(accessLogs.length, 1);
    assert.partialDeepStrictEqual(accessLogs[0], {
      level: "warn",
      message: { path: "/api/errors/stream-fail", aborted: true },
    });
  });

  void it("marks access logs as aborted when the client disconnects early", async () => {
    logs.length = 0;
    await assert.rejects(
      request(app.getHttpServer()).get("/api/errors/slow").timeout(20),
      { code: "ECONNABORTED" },
    );
    await setTimeout(200);

    const accessLogs = logs.filter((entry) => entry.context === "HTTP");
    assert.equal(accessLogs.length, 1);
    const entry = accessLogs[0];
    assert.ok(entry && typeof entry.message === "object");
    assert.equal(entry.level, "warn");
    assert.match(
      entry.message.message,
      /^GET \/api\/errors\/slow aborted [\d.]+ms$/,
    );
    assert.equal(entry.message.aborted, true);
    assert.equal(entry.message.statusCode, undefined);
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

  void it("returns every validation message", async () => {
    await request(app.getHttpServer())
      .get("/api/errors/validation")
      .expect(400, {
        code: 400,
        msg: "姓名不能为空; 年龄不能为空",
        data: null,
      });
  });

  void it("hides 5xx HttpException details from clients and logs them", async () => {
    logs.length = 0;
    await request(app.getHttpServer())
      .get("/api/errors/bad-gateway")
      .expect(502, { code: 502, msg: "Internal server error", data: null });

    const errors = logs.filter(
      (entry) => entry.context === "HttpExceptionsFilter",
    );
    assert.equal(errors.length, 1);
    assert.equal(
      errors[0]?.message,
      "GET /api/errors/bad-gateway - upstream private details",
    );
    assert.equal(typeof errors[0]?.stack, "string");
  });

  void it("does not log 4xx HttpException as errors", async () => {
    logs.length = 0;
    await request(app.getHttpServer()).get("/api/errors/business").expect(404);
    assert.equal(
      logs.filter((entry) => entry.context === "HttpExceptionsFilter").length,
      0,
    );
  });

  void it("applies helmet headers while keeping docs usable outside production", async () => {
    const api = await request(app.getHttpServer())
      .get("/api/errors/trace")
      .expect(200);
    assert.equal(api.headers["x-powered-by"], undefined);
    assert.equal(api.headers["x-content-type-options"], "nosniff");
    assert.equal(api.headers["content-security-policy"], undefined);

    const docs = await request(app.getHttpServer())
      .get("/doc.html")
      .expect(200);
    assert.equal(docs.headers["x-powered-by"], undefined);
    assert.equal(docs.headers["content-security-policy"], undefined);
  });

  void it("ignores X-Forwarded-* headers when trust proxy is disabled", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/errors/client")
      .set("X-Forwarded-For", "203.0.113.10")
      .set("X-Forwarded-Proto", "https")
      .expect(200);
    assert.partialDeepStrictEqual(res.body, { data: { protocol: "http" } });
    assert.ok(!res.text.includes("203.0.113.10"));
  });
});

void it("emits production access metadata as top-level JSON fields through Nest and Winston", async () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  const module = await Test.createTestingModule({
    imports: [
      createTestConfigModule({ file: false, access: true }, "production"),
      HttpCommonModule,
    ],
    controllers: [ErrorController],
  }).compile();
  const app: NestExpressApplication =
    module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
  const winston = app.get<WinstonLogger>(WINSTON_MODULE_PROVIDER);
  const consoleTransport = winston.transports[0];
  assert.ok(consoleTransport?.format);
  winston.clear();
  winston.add(
    new transports.Stream({ stream, format: consoleTransport.format }),
  );
  app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER));
  try {
    await configureApp(app);
    await app.init();
    for (const { path, status, level } of [
      { path: "trace", status: 200, level: "info" },
      { path: "business", status: 404, level: "warn" },
      { path: "database", status: 500, level: "error" },
    ]) {
      lines.length = 0;
      await request(app.getHttpServer())
        .get(`/api/errors/${path}?token=secret`)
        .set("X-Request-Id", "production-access-test")
        .expect(status);
      const entries: unknown[] = lines.map((line): unknown => JSON.parse(line));
      const access = entries.filter(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          "context" in entry &&
          entry.context === "HTTP",
      );
      assert.equal(access.length, 1);
      const entry = access[0];
      assert.ok(
        typeof entry === "object" && entry !== null && "durationMs" in entry,
      );
      assert.partialDeepStrictEqual(entry, {
        level,
        method: "GET",
        path: `/api/errors/${path}`,
        statusCode: status,
        requestId: "production-access-test",
      });
      assert.equal(typeof entry.durationMs, "number");
      assert.ok(Number.isFinite(entry.durationMs));
      assert.ok(!lines.join("").includes("secret"));
    }

    const res = await request(app.getHttpServer())
      .get("/api/errors/client")
      .set("X-Forwarded-For", "203.0.113.10")
      .set("X-Forwarded-Proto", "https")
      .expect(200, {
        code: 200,
        msg: "success",
        data: { ip: "203.0.113.10", protocol: "https" },
      });
    assert.equal(res.headers["x-powered-by"], undefined);
    assert.equal(typeof res.headers["content-security-policy"], "string");
  } finally {
    await app.close();
  }
});
