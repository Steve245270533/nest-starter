import { Logger, Module } from "@nestjs/common";
import {
  WinstonModule,
  utilities as nestWinstonModuleUtilities,
} from "nest-winston";
import * as winston from "winston";
import DailyRotateFile from "winston-daily-rotate-file";

import { AppConfigService } from "@/commons/config/configuration.js";

import { getRequestId } from "./request-context.js";

const attachRequestId = winston.format((info) => {
  const requestId = getRequestId();
  if (requestId) {
    info.requestId = requestId;
  }
  return info;
});

function createJsonFormat() {
  return winston.format.combine(
    attachRequestId(),
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json(),
  );
}

function createDailyRotateTransport(level: string, fileName: string) {
  return new DailyRotateFile({
    level,
    dirname: "logs",
    filename: `${fileName}-%DATE%.log`,
    datePattern: "YYYY-MM-DD",
    maxSize: "20m",
    maxFiles: "14d",
    format: createJsonFormat(),
  });
}

// 有意不设为 @Global()，保持业务模块按需显式导入 Logger；
// 运行时由 main.ts 调用 app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER)) 接管全局底层日志。
@Module({
  imports: [
    WinstonModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (configService: AppConfigService) => {
        const env = configService.get("env", { infer: true });
        const appName = configService.get("app.name", { infer: true });
        const fileLog = configService.get("log.file", { infer: true });
        const isProd = env === "production";

        return {
          transports: [
            new winston.transports.Console({
              format: isProd
                ? createJsonFormat()
                : winston.format.combine(
                    attachRequestId(),
                    winston.format.timestamp({
                      format: "YYYY/MM/DD, HH:mm:ss",
                    }),
                    nestWinstonModuleUtilities.format.nestLike(appName),
                  ),
            }),
            ...(fileLog
              ? [
                  createDailyRotateTransport("info", "application"),
                  createDailyRotateTransport("error", "error"),
                ]
              : []),
          ],
        };
      },
    }),
  ],
  providers: [Logger],
  exports: [Logger],
})
export class LoggerModule {}
