import { randomUUID } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../config/configuration.js";
import { requestContext } from "../logger/request-context.js";

import type { NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

const REQUEST_ID_PATTERN = /^[\w.-]{1,128}$/;

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  private readonly accessLog: boolean;

  constructor(
    private readonly logger: Logger,
    config: AppConfigService,
  ) {
    this.accessLog = config.get("log.access", { infer: true });
  }

  use(req: Request, res: Response, next: NextFunction) {
    const incoming = req.header("x-request-id");
    const requestId =
      incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
    res.setHeader("X-Request-Id", requestId);

    requestContext.run({ requestId }, () => {
      if (this.accessLog) {
        this.logOnClose(req, res);
      }
      next();
    });
  }

  private logOnClose(req: Request, res: Response) {
    const start = process.hrtime.bigint();
    const path = req.originalUrl.split("?")[0];
    // 使用 close 而非 finish，确保客户端提前断连或异常过滤器调用 response.destroy() 时仍能记录访问日志。
    res.once("close", () => {
      const durationMs = (
        Number(process.hrtime.bigint() - start) / 1_000_000
      ).toFixed(1);
      const line = `${req.method} ${path} ${res.statusCode} ${durationMs}ms`;
      if (res.statusCode >= 500) {
        this.logger.error(line, undefined, "HTTP");
        return;
      }
      if (res.statusCode >= 400) {
        this.logger.warn(line, "HTTP");
        return;
      }
      this.logger.log(line, "HTTP");
    });
  }
}
