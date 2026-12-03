import { BadRequestException } from "@nestjs/common";

export type ValidationError = { path: string; message: string };

export class ValidationException extends BadRequestException {
  constructor(readonly errors: ValidationError[]) {
    super(errors.map(({ message }) => message).join("; "));
  }
}
