import {
  BadRequestException,
  Module,
  StandardSchemaValidationPipe,
} from "@nestjs/common";
import { APP_FILTER, APP_PIPE } from "@nestjs/core";

import { HttpExceptionsFilter } from "@/commons/filters/http-exception/http-exception.filter.js";
import { LoggerModule } from "@/commons/logger/logger.module.js";

import { RequestContextMiddleware } from "./request-context.middleware.js";

@Module({
  imports: [LoggerModule],
  providers: [
    RequestContextMiddleware,
    {
      provide: APP_FILTER,
      useClass: HttpExceptionsFilter,
    },
    {
      provide: APP_PIPE,
      useFactory: () =>
        new StandardSchemaValidationPipe({
          exceptionFactory: (issues) =>
            new BadRequestException(issues.map(({ message }) => message)),
        }),
    },
  ],
})
export class HttpCommonModule {}
