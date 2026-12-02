import { VERSION_NEUTRAL, VersioningType } from "@nestjs/common";

import { AppConfigService } from "@/commons/config/configuration.js";
import { setupSwagger } from "@/commons/swagger/setupSwagger.js";

import { RequestContextMiddleware } from "./request-context.middleware.js";

import type { INestApplication } from "@nestjs/common";

export async function configureApp(app: INestApplication) {
  const config = app.get(AppConfigService);
  const settings = config.get("app", { infer: true });

  if (settings.cors) app.enableCors();
  app.setGlobalPrefix(settings.prefix);
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: settings.version ?? VERSION_NEUTRAL,
  });
  if (config.get("env", { infer: true }) !== "production") {
    await setupSwagger(app);
  }

  // 必须在 app.init() 挂载默认 body parser 之前注册，否则 400/413 等 JSON 解析异常会绕过 Nest 中间件导致缺少请求追踪；
  // 仅挂载在 apiPath 下以跳过根路径的 Swagger / Knife4j 文档与静态资源。
  const requestContext = app.get(RequestContextMiddleware);
  const apiPath = settings.prefix.startsWith("/")
    ? settings.prefix
    : `/${settings.prefix}`;
  app.use(apiPath, requestContext.use.bind(requestContext));
}
