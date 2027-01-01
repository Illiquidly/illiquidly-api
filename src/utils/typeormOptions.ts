import "dotenv/config";
import { SnakeNamingStrategy } from "typeorm-naming-strategies";
import Entities from "./entities";

export const typeOrmOptions = {
  host: process.env.MYSQL_HOST || "127.0.0.1",
  port: parseInt(process.env.MYSQL_PORT || "3306"),
  username: process.env.MYSQL_USER || "illiquidly",
  password: process.env.MYSQL_PASSWORD || "illiquidly",
  database: process.env.MYSQL_DATABASE || "ILLIQUIDLY",
  entities: Entities,
  autoLoadEntities: true,
  synchronize: true,
  //logging: true,
  namingStrategy: new SnakeNamingStrategy(),
  extra: { connectionLimit: parseInt(process.env.MYSQL_POOL_SIZE || "20") },
};
