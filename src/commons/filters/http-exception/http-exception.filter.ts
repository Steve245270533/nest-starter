import {
  Catch,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from "@nestjs/common";

import { Result } from "@/commons/utils/result.js";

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
    if (!httpException) {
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

    if (!httpException) {
      response
        .status(HttpStatus.INTERNAL_SERVER_ERROR)
        .json(
          Result.fail(
            HttpStatus.INTERNAL_SERVER_ERROR,
            "Internal server error",
          ),
        );
      return;
    }

    const status = httpException.getStatus();
    const payload = httpException.getResponse();
    const message =
      typeof payload === "string"
        ? payload
        : typeof payload === "object" &&
            payload !== null &&
            "message" in payload
          ? payload.message
          : undefined;
    const firstMessage: unknown = Array.isArray(message) ? message[0] : message;

    response
      .status(status)
      .json(
        Result.fail(
          status,
          typeof firstMessage === "string"
            ? firstMessage
            : httpException.message,
        ),
      );
  }
}
