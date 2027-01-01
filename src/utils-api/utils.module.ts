import { Module } from "@nestjs/common";
import {
  CollectionsController,
  CounterTradeTokensController,
  TradeTokensController,
  UtilsController,
} from "./utils.controller";
import { UtilsService } from "./utils.service";
import { TypeOrmModule } from "@nestjs/typeorm";
import Entities from "../utils/entities";
import {
  CW721CollectionCrudService,
  CW721TokenInCounterTradeCrudService,
  CW721TokenInTradeCrudService,
} from "./cw721CrudService";
import { RedLockService } from "../utils/lock.service";
import { ConfigModule } from "@nestjs/config";
import { nftContentAPIConfig } from "../utils/configuration";
import { BlockchainLoanQuery } from "../utils/blockchain/loanQuery";
import { BlockchainNFTQuery } from "../utils/blockchain/nft_query";
import { BlockchainTradeQuery } from "../utils/blockchain/p2pTradeQuery";
import { BlockchainRaffleQuery } from "../utils/blockchain/raffleQuery";
import { LcdService } from "../utils/lcd/lcd.service";
import { TxFeedService } from "../utils/lcd/tx-feed.service";
import { TokenStore } from "./token-store.service";

const SHARED_SERVICES = [
  UtilsService,
  TokenStore,
  RedLockService,

  LcdService,
  TxFeedService,
  BlockchainNFTQuery,
  BlockchainTradeQuery,
  BlockchainRaffleQuery,
  BlockchainLoanQuery,
];

@Module({
  imports: [
    TypeOrmModule.forFeature(Entities),
    ConfigModule.forRoot({
      load: [nftContentAPIConfig],
    }),
  ],
  controllers: [
    UtilsController,
    CollectionsController,
    TradeTokensController,
    CounterTradeTokensController,
  ],
  providers: [
    ...SHARED_SERVICES,
    CW721CollectionCrudService,
    CW721TokenInTradeCrudService,
    CW721TokenInCounterTradeCrudService,
  ],
  exports: SHARED_SERVICES,
})
export class UtilsModule {}
