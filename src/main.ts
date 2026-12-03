import { NestFactory } from "@nestjs/core";
import { WINSTON_MODULE_NEST_PROVIDER } from "nest-winston";

import { AppConfigService } from "@/commons/config/configuration.js";
import { configureApp } from "@/commons/http/configure-app.js";

import { AppModule } from "./app.module.js";

import type { NestExpressApplication } from "@nestjs/platform-express";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER));
  app.enableShutdownHooks();
  await configureApp(app);
  const config = app.get(AppConfigService);
  await app.listen(config.get("port", { infer: true }));
}

void bootstrap();
