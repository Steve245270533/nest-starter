import { ConfigModule, ConfigService } from "@nestjs/config";

import {
  AppConfigService,
  loadConfiguration,
} from "../../src/commons/config/configuration.js";

import type { Configuration } from "../../src/commons/config/configuration.js";
import type { DynamicModule } from "@nestjs/common";

class TestConfigModule {}

export function createTestConfigModule(
  log: Configuration["log"] = { file: false, access: false },
  env: Configuration["env"] = "test",
): DynamicModule {
  return {
    global: true,
    module: TestConfigModule,
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [
          () => ({
            ...loadConfiguration({
              env: {
                NODE_ENV: env,
                DATABASE_URL: "mysql://root:secret@127.0.0.1:3306/nest_starter",
              },
            }),
            log,
          }),
        ],
      }),
    ],
    providers: [{ provide: AppConfigService, useExisting: ConfigService }],
    exports: [AppConfigService],
  };
}
