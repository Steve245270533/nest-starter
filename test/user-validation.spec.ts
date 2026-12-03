import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Test } from "@nestjs/testing";
import request from "supertest";

import { configureApp } from "@/commons/http/configure-app.js";
import { HttpCommonModule } from "@/commons/http/http-common.module.js";
import { CreateUserSchema } from "@/user/dto/create-user.dto.js";
import { UpdateUserSchema } from "@/user/dto/update-user.dto.js";
import { UserController } from "@/user/user.controller.js";
import { UserService } from "@/user/user.service.js";

import { createTestConfigModule } from "./support/test-config.module.js";

import type { NestExpressApplication } from "@nestjs/platform-express";

void describe("User validation messages", () => {
  let app: NestExpressApplication;

  before(async () => {
    const module = await Test.createTestingModule({
      imports: [createTestConfigModule(), HttpCommonModule],
      controllers: [UserController],
      providers: [{ provide: UserService, useValue: {} }],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    await configureApp(app);
    await app.init();
  });

  after(async () => {
    await app?.close();
  });

  const name = (message: string) => ({ path: "name", message });
  const age = (message: string) => ({ path: "age", message });
  const cases = [
    { body: {}, errors: [name("姓名不能为空"), age("年龄不能为空")] },
    { body: { age: 18 }, errors: [name("姓名不能为空")] },
    { body: { name: null, age: 18 }, errors: [name("姓名不能为空")] },
    { body: { name: "", age: 18 }, errors: [name("姓名不能为空")] },
    { body: { name: "   ", age: 18 }, errors: [name("姓名不能为空")] },
    { body: { name: "张三" }, errors: [age("年龄不能为空")] },
    { body: { name: "张三", age: null }, errors: [age("年龄不能为空")] },
    { body: { name: "张三", age: 0 }, errors: [age("年龄不能小于1")] },
    { body: { name: "张三", age: -1 }, errors: [age("年龄不能小于1")] },
    { body: { name: 123, age: 18 }, errors: [name("姓名必须是字符串")] },
    { body: { name: "张三", age: "18" }, errors: [age("年龄必须是整数")] },
    { body: { name: "张三", age: 1.5 }, errors: [age("年龄必须是整数")] },
  ];

  for (const { body, errors } of cases) {
    const msg = errors.map(({ message }) => message).join("; ");
    void it(`returns ${msg} for ${JSON.stringify(body)}`, async () => {
      await request(app.getHttpServer())
        .post("/api/user")
        .send(body)
        .expect(400, { code: 400, msg, data: errors });
    });
  }

  void it("accepts the minimum age and trims names", () => {
    assert.deepEqual(CreateUserSchema.parse({ name: " 张三 ", age: 1 }), {
      name: "张三",
      age: 1,
    });
  });

  void it("keeps update fields optional and reuses validation messages", async () => {
    assert.deepEqual(UpdateUserSchema.parse({ name: "张三" }), {
      name: "张三",
    });
    assert.deepEqual(UpdateUserSchema.parse({ age: 1 }), { age: 1 });
    await request(app.getHttpServer())
      .patch("/api/user/1")
      .send({ age: 0 })
      .expect(400, {
        code: 400,
        msg: "年龄不能小于1",
        data: [age("年龄不能小于1")],
      });
  });
});
