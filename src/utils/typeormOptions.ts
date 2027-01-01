import "dotenv/config";
import { readFileSync } from "fs";
import { SnakeNamingStrategy } from "typeorm-naming-strategies";
import Entities from "./entities";

const host = process.env.MYSQL_HOST || "127.0.0.1";
const isLocal = ["127.0.0.1", "localhost", "::1"].includes(host);
const caPath = process.env.MYSQL_SSL_CA;

export const typeOrmOptions = {
  host,
  port: parseInt(process.env.MYSQL_PORT || "3306"),
  username: process.env.MYSQL_USER || "illiquidly",
  password: process.env.MYSQL_PASSWORD || "illiquidly",
  database: process.env.MYSQL_DATABASE || "ILLIQUIDLY",
  entities: Entities,
  autoLoadEntities: true,
  synchronize: true,
  //logging: true,
  namingStrategy: new SnakeNamingStrategy(),
  ssl: caPath ? { ca: readFileSync(caPath, "utf8") } : undefined,
  extra: {
    connectionLimit: parseInt(process.env.MYSQL_POOL_SIZE || "20"),
    // MySQL 8 sends the key that encrypts the password. Without TLS someone on the network could
    // replace it, so this is only for a database on this machine. Others need MYSQL_SSL_CA.
    allowPublicKeyRetrieval: isLocal,
  },
};
