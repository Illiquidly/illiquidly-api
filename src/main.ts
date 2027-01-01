import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { DataSource } from "typeorm";
import { AppModule } from "./app.module";
import { AppLoggerMiddleware } from "./utils/request-logger";
import { ResponseCache } from "./utils/cache/response-cache";
import * as helmet from "helmet";
import "dotenv/config";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.enableCors();
  app.use(helmet());
  const requestLogger = new AppLoggerMiddleware();
  app.use(requestLogger.use.bind(requestLogger));
  // After the lines above, for its responses to be logged and to have these headers too
  app.use(new ResponseCache(app.get(DataSource)).middleware);

  const config = new DocumentBuilder()
    .setTitle("Illiquidlabs API")
    .setDescription("The Illiquidlabs API description")
    .setVersion("1.0")
    .build();

  const document = SwaggerModule.createDocument(app, config);

  SwaggerModule.setup("", app, document);

  app.useGlobalPipes(new ValidationPipe({ transform: true }));

  await app.listen(parseInt(process.env.PORT || "3000"));
}
bootstrap();
