import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

const blankToUndefined = (value: unknown) => (value === "" ? undefined : value);

const NodeEnvSchema = z.enum(["development", "production", "test"], {
  error: "NODE_ENV 必须是 development、production 或 test",
});

const PortSchema = z.coerce
  .number({ error: "PORT 必须是有效数字" })
  .int({ error: "PORT 必须是整数" })
  .min(1, { error: "PORT 必须在 1-65535 之间" })
  .max(65535, { error: "PORT 必须在 1-65535 之间" });

const EnvVarsSchema = z.object({
  NODE_ENV: z.preprocess(
    blankToUndefined,
    NodeEnvSchema.default("development"),
  ),
  PORT: z.preprocess(blankToUndefined, PortSchema.optional()),
  DATABASE_URL: z
    .string({
      error: (issue) =>
        issue.input === undefined
          ? "DATABASE_URL 不能为空"
          : "DATABASE_URL 必须是字符串",
    })
    .min(1, { error: "DATABASE_URL 不能为空" }),
});

const FileConfigSchema = z.strictObject({
  port: PortSchema,
  app: z.strictObject({
    name: z.string().min(1),
    cors: z.boolean(),
    // configureApp 会将请求追踪中间件挂载到该前缀下；若为 "" 或 "/" 会误拦截 /swagger、/doc.html 等根路径文档路由。
    prefix: z.string().refine((value) => value.length > 0 && value !== "/", {
      error: "app.prefix 不能为空或根路径 /",
    }),
    version: z.array(z.string()).optional(),
    // 透传给 Express 的 trust proxy：false 不信任代理头，数字为信任的代理层数，字符串/数组为可信代理地址或子网。
    trustProxy: z.union([
      z.boolean(),
      z.int().nonnegative(),
      z.string().min(1),
      z.array(z.string().min(1)),
    ]),
  }),
  log: z.strictObject({
    file: z.boolean(),
    access: z.boolean(),
  }),
});

export type Configuration = z.output<typeof FileConfigSchema> & {
  env: z.output<typeof NodeEnvSchema>;
  database: { url: string };
};

@Injectable()
export class AppConfigService extends ConfigService<Configuration, true> {}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergePlainObjects(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = result[key];
    result[key] =
      isPlainObject(current) && isPlainObject(value)
        ? mergePlainObjects(current, value)
        : value;
  }
  return result;
}

function readYamlFile(filePath: string): Record<string, unknown> {
  const parsed: unknown = parseYaml(readFileSync(filePath, "utf8"));
  if (parsed === null || parsed === undefined) {
    return {};
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`配置文件必须是 YAML 对象: ${filePath}`);
  }
  return parsed;
}

function parseOrThrow<T extends z.ZodType>(
  schema: T,
  input: unknown,
  source: string,
): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new Error(`${source}校验失败:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export function loadConfiguration({
  configDir = resolve(process.cwd(), "config"),
  env = process.env,
}: {
  configDir?: string;
  env?: NodeJS.ProcessEnv;
} = {}): Configuration {
  const vars = parseOrThrow(EnvVarsSchema, env, "环境变量");
  const envFile = resolve(configDir, `${vars.NODE_ENV}.yaml`);
  const fileConfig = parseOrThrow(
    FileConfigSchema,
    mergePlainObjects(
      readYamlFile(resolve(configDir, "default.yaml")),
      existsSync(envFile) ? readYamlFile(envFile) : {},
    ),
    "配置文件",
  );

  return {
    ...fileConfig,
    env: vars.NODE_ENV,
    port: vars.PORT ?? fileConfig.port,
    database: { url: vars.DATABASE_URL },
  };
}

export default function configuration(): Configuration {
  return loadConfiguration();
}
