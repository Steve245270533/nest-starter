import { randomUUID } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "@/commons/config/configuration.js";
import { requestContext } from "@/commons/logger/request-context.js";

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
      const durationMs = Number(
        (Number(process.hrtime.bigint() - start) / 1_000_000).toFixed(1),
      );
      // 仅在数据完整 flush 到 socket 后 writableFinished 才为 true；未写完即关闭时单独标记 aborted。
      if (!res.writableFinished) {
        this.logger.warn(
          {
            message: `${req.method} ${path} aborted ${durationMs}ms`,
            method: req.method,
            path,
            durationMs,
            aborted: true,
          },
          "HTTP",
        );
        return;
      }
      const entry = {
        message: `${req.method} ${path} ${res.statusCode} ${durationMs}ms`,
        method: req.method,
        path,
        statusCode: res.statusCode,
        durationMs,
      };
      if (res.statusCode >= 500) {
        this.logger.error(entry, undefined, "HTTP");
        return;
      }
      if (res.statusCode >= 400) {
        this.logger.warn(entry, "HTTP");
        return;
      }
      this.logger.log(entry, "HTTP");
    });
  }
}
