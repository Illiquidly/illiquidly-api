import { Injectable } from "@nestjs/common";
import { LcdService } from "../lcd/lcd.service";
import { contracts } from "./chains";
import { Network } from "./dto/network.dto";
import { BlockChainTradeInfo } from "./dto/trade-info.dto";
import * as camelCaseObjectDeep from "camelcase-object-deep";

@Injectable()
export class BlockchainTradeQuery {
  constructor(private readonly lcd: LcdService) {}

  async getTradeInfo(network: Network, tradeId: number): Promise<BlockChainTradeInfo> {
    return camelCaseObjectDeep(
      await this.lcd.queryLimited(network, contracts[network].p2pTrade, {
        trade_info: {
          trade_id: tradeId,
        },
      }),
    );
  }

  async getCounterTradeInfo(
    network: Network,
    tradeId: number,
    counterId: number,
  ): Promise<BlockChainTradeInfo> {
    return camelCaseObjectDeep(
      await this.lcd.queryLimited(network, contracts[network].p2pTrade, {
        counter_trade_info: {
          trade_id: tradeId,
          counter_id: counterId,
        },
      }),
    );
  }
}
