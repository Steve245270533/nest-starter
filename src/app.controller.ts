import { Controller, Get, Logger, Query, Version } from "@nestjs/common";
import { ApiOkResponse } from "@nestjs/swagger";
import { z } from "zod";

import { AppConfigService } from "./commons/config/configuration.js";
import { responseSchema } from "./commons/dto/index.js";
import { Result } from "./commons/utils/result.js";

const HelloQuerySchema = z.object({
  name: z.string().describe("用户名称").optional(),
});
const HelloResponseSchema = responseSchema(z.string()).meta({
  id: "HelloResponse",
});

@Controller()
export class AppController {
  constructor(
    private readonly logger: Logger,
    private readonly configService: AppConfigService,
  ) {}

  @Get()
  @ApiOkResponse({ standardSchema: HelloResponseSchema })
  getHello(
    @Query({ schema: HelloQuerySchema })
    { name }: z.infer<typeof HelloQuerySchema>,
  ) {
    this.logger.log(
      `appName: ${this.configService.get("app.name", { infer: true })}, name: ${name}`,
      AppController.name,
    );
    return Result.ok(`hello ${name}`);
  }

  @Get()
  @Version("2")
  @ApiOkResponse({ standardSchema: z.string() })
  getHelloV2() {
    return "hello-v2";
  }
}
