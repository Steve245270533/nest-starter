import { Module } from "@nestjs/common";

import { ConfigModule } from "@/commons/config/config.module.js";
import { HttpCommonModule } from "@/commons/http/http-common.module.js";
import { LoggerModule } from "@/commons/logger/logger.module.js";
import { UserModule } from "@/user/user.module.js";

import { AppController } from "./app.controller.js";

@Module({
  imports: [ConfigModule, LoggerModule, HttpCommonModule, UserModule],
  controllers: [AppController],
})
export class AppModule {}
