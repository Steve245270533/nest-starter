import { Global, Module } from "@nestjs/common";
import {
  ConfigService,
  ConfigModule as NestConfigModule,
} from "@nestjs/config";

import configuration, { AppConfigService } from "./configuration.js";

@Global()
@Module({
  imports: [
    NestConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),
  ],
  providers: [{ provide: AppConfigService, useExisting: ConfigService }],
  exports: [AppConfigService],
})
export class ConfigModule {}
