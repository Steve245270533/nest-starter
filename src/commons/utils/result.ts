import type {
  PaginationResponseDTO,
  ResponseDTO,
} from "@/commons/dto/index.js";

export class Result {
  static ok<T>(data: T, msg = "success", code = 200): ResponseDTO<T> {
    return { code, msg, data };
  }

  static fail<T>(code: number, msg: string, data: T): ResponseDTO<T> {
    return { code, msg, data };
  }

  static page<T>(list: T[], total: number): PaginationResponseDTO<T> {
    return this.ok({ list, total });
  }
}
