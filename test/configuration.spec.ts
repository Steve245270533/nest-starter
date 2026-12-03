import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Test } from "@nestjs/testing";
import { WINSTON_MODULE_NEST_PROVIDER } from "nest-winston";
import request from "supertest";

import { AppController } from "@/app.controller.js";
import { ConfigModule } from "@/commons/config/config.module.js";
import { loadConfiguration } from "@/commons/config/configuration.js";
import { configureApp } from "@/commons/http/configure-app.js";
import { HttpCommonModule } from "@/commons/http/http-common.module.js";
import { LoggerModule } from "@/commons/logger/logger.module.js";

import type { NestExpressApplication } from "@nestjs/platform-express";

void describe("Configuration loading and validation", () => {
  const baseEnv: NodeJS.ProcessEnv = {
    DATABASE_URL: "mysql://root:secret@127.0.0.1:3306/nest_starter",
  };

  void it("loads default.yaml and applies default env and port", () => {
    const config = loadConfiguration({ env: baseEnv });
    assert.equal(config.env, "development");
    assert.equal(config.port, 8080);
    assert.equal(config.database.url, baseEnv.DATABASE_URL);
    assert.equal(config.app.name, "nest-starter");
    assert.equal(config.app.prefix, "/api");
    assert.deepEqual(config.log, { file: true, access: true });
  });

  void it("treats blank NODE_ENV and PORT as unset", () => {
    const config = loadConfiguration({
      env: { ...baseEnv, NODE_ENV: "", PORT: "" },
    });
    assert.equal(config.env, "development");
    assert.equal(config.port, 8080);
  });

  void it("rejects env-owned keys in YAML and reports readable errors", () => {
    const configDir = mkdtempSync(join(tmpdir(), "nest-starter-config-"));
    try {
      writeFileSync(
        join(configDir, "default.yaml"),
        [
          "port: 8080",
          "app: { name: demo, cors: false, prefix: /api }",
          "log: { file: false, access: false }",
          "database: { url: mysql://yaml }",
        ].join("\n"),
      );
      assert.throws(
        () => loadConfiguration({ configDir, env: baseEnv }),
        /配置文件校验失败:\n✖ Unrecognized key: "database"/,
      );
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  void it("rejects empty or root app.prefix in YAML", () => {
    for (const prefix of ['""', '"/"']) {
      const configDir = mkdtempSync(join(tmpdir(), "nest-starter-prefix-"));
      try {
        writeFileSync(
          join(configDir, "default.yaml"),
          [
            "port: 8080",
            `app: { name: demo, cors: false, prefix: ${prefix} }`,
            "log: { file: false, access: false }",
          ].join("\n"),
        );
        assert.throws(
          () => loadConfiguration({ configDir, env: baseEnv }),
          /app\.prefix 不能为空或根路径 \//,
        );
      } finally {
        rmSync(configDir, { recursive: true, force: true });
      }
    }
  });

  void it("merges environment YAML overrides and coerces PORT to integer", () => {
    const config = loadConfiguration({
      env: {
        ...baseEnv,
        NODE_ENV: "test",
        PORT: "9090",
      },
    });
    assert.equal(config.env, "test");
    assert.equal(config.port, 9090);
    assert.deepEqual(config.log, { file: false, access: false });
    assert.equal(config.app.name, "nest-starter");
  });

  void it("rejects missing or empty DATABASE_URL", () => {
    assert.throws(
      () => loadConfiguration({ env: {} }),
      /DATABASE_URL 不能为空/,
    );
    assert.throws(
      () => loadConfiguration({ env: { DATABASE_URL: "" } }),
      /DATABASE_URL 不能为空/,
    );
  });

  void it("rejects invalid PORT and NODE_ENV values", () => {
    assert.throws(
      () => loadConfiguration({ env: { ...baseEnv, PORT: "abc" } }),
      /PORT 必须是有效数字/,
    );
    assert.throws(
      () => loadConfiguration({ env: { ...baseEnv, PORT: "70000" } }),
      /PORT 必须在 1-65535 之间/,
    );
    assert.throws(
      () => loadConfiguration({ env: { ...baseEnv, NODE_ENV: "staging" } }),
      /NODE_ENV 必须是 development、production 或 test/,
    );
  });

  void it("wires ConfigModule, LoggerModule, and HttpCommonModule in Nest DI", async () => {
    const previousUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL ??= baseEnv.DATABASE_URL;
    let app: NestExpressApplication | undefined;
    try {
      const moduleRef = await Test.createTestingModule({
        imports: [ConfigModule, LoggerModule, HttpCommonModule],
        controllers: [AppController],
      }).compile();
      app = moduleRef.createNestApplication<NestExpressApplication>({
        bufferLogs: true,
      });
      app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER));
      await configureApp(app);
      await app.init();

      const res = await request(app.getHttpServer())
        .get("/api?name=nest")
        .set("X-Request-Id", "cfg-trace-01")
        .expect(200, { code: 200, msg: "success", data: "hello nest" });
      assert.equal(res.headers["x-request-id"], "cfg-trace-01");
    } finally {
      if (previousUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = previousUrl;
      }
      await app?.close();
    }
  });
});
