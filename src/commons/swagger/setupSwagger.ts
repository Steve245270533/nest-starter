import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { knife4jSetup } from "nestjs-knife4j-plus";

import type { INestApplication } from "@nestjs/common";

const SWAGGER_PREFIX = "swagger";

export async function setupSwagger(app: INestApplication) {
  const options = new DocumentBuilder()
    .setTitle("Nest Starter API")
    .setVersion("1.0")
    .build();
  SwaggerModule.setup(SWAGGER_PREFIX, app, () =>
    SwaggerModule.createDocument(app, options),
  );

  // Knife4j treats any prefix before /doc.html as the backend context-path and prepends it to debug URLs.
  await knife4jSetup(app, [
    { name: "Nest Starter API", url: `/${SWAGGER_PREFIX}-json` },
  ]);
}
