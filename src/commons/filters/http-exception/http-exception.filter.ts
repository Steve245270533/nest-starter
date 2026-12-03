import {
  Catch,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from "@nestjs/common";

import { Result } from "@/commons/utils/result.js";

import { ValidationException } from "./validation.exception.js";

import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import type { Request, Response } from "express";

@Injectable()
@Catch()
export class HttpExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    const httpException =
      exception instanceof HttpException ? exception : undefined;
    const status =
      httpException?.getStatus() ?? HttpStatus.INTERNAL_SERVER_ERROR;
    // 5xx 统一记录错误与堆栈，且不向客户端透传原始文案（包括业务或第三方库抛出的 5xx HttpException）。
    const serverError = status >= 500;
    if (serverError) {
      const error = exception instanceof Error ? exception : undefined;
      this.logger.error(
        `${request.method} ${request.path} - ${error?.message ?? String(exception)}`,
        error?.stack,
        HttpExceptionsFilter.name,
      );
    }

    if (response.headersSent) {
      if (!response.writableEnded) {
        response.destroy();
      }
      return;
    }

    if (!httpException || serverError) {
      response
        .status(status)
        .json(Result.fail(status, "Internal server error", null));
      return;
    }

    const payload = httpException.getResponse();
    const message =
      typeof payload === "object" && "message" in payload
        ? payload.message
        : payload;
    const data =
      httpException instanceof ValidationException
        ? httpException.errors
        : null;

    response
      .status(status)
      .json(
        Result.fail(
          status,
          typeof message === "string"
            ? message
            : Array.isArray(message)
              ? message.join("; ")
              : httpException.message,
          data,
        ),
      );
  }
}
