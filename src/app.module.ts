// First, see the comment there
import "./utils/crud/crud-config";
import { RedisModule } from "@liaoliaots/nestjs-redis";
import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ChainListenerModule } from "./chain-listener/chain-listener.module";
import { NftContentModule } from "./nft-content/nft-content.module";
import { NftTransferModule } from "./nft-transfers/nft-transfer.module";
import { RafflesModule } from "./raffles/raffle.module";
import { TradesModule } from "./trades/trades.module";
import { UtilsModule } from "./utils-api/utils.module";
import { typeOrmOptions } from "./utils/typeormOptions";

@Module({
  imports: [
    ScheduleModule.forRoot(),
    NftContentModule,
    UtilsModule,
    TradesModule,
    RafflesModule,
    ChainListenerModule,
    NftTransferModule,
    RedisModule.forRoot({
      commonOptions: {
        host: process.env.REDIS_HOST || "127.0.0.1",
        port: parseInt(process.env.REDIS_PORT || "6379"),
      },
      config: [
        { namespace: "lock" },
        { namespace: "default-client" },
        // A connection that subscribes can't be used for anything else
        { namespace: "contract-subscriber" },
        { namespace: "trade-publisher" },
      ],
    }),
    TypeOrmModule.forRoot({
      ...typeOrmOptions,
      type: "mysql",
    }),
  ],
  controllers: [],
  providers: [],
})
export class AppModule {}
