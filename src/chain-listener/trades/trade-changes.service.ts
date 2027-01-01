import { Injectable } from "@nestjs/common";
import * as pMap from "p-map";
import { TradesService } from "../../trades/trades.service";
import { ignoreNotFound } from "../../utils/blockchain/chainAnswer";
import { Network } from "../../utils/blockchain/dto/network.dto";
import { ContractEvent, contractEvents, TxResponse } from "../../utils/lcd/tx-events";
import { HANDLER_CONCURRENCY, TxHandler } from "../tx-handler";

/** The trade, and maybe the counter trade, that an event is about. */
export function tradeIds(event: ContractEvent): { tradeId: number; counterTradeId: number } {
  return {
    tradeId: parseInt(event.trade_id ?? event.trade),
    counterTradeId: parseInt(event.counter_id ?? event.counter),
  };
}

/** Updates the trades and counter trades that the transactions are about. */
@Injectable()
export class TradeChangesService implements TxHandler {
  constructor(private readonly tradesService: TradesService) {}

  async handle(network: Network, contract: string, txs: TxResponse[]): Promise<void> {
    // A trade is read once, however many transactions it was in
    const counterTradesByTrade = new Map<number, Set<number>>();
    for (const event of txs.flatMap(tx => contractEvents(tx, contract))) {
      const { tradeId, counterTradeId } = tradeIds(event);
      if (isNaN(tradeId)) continue;
      if (!counterTradesByTrade.has(tradeId)) counterTradesByTrade.set(tradeId, new Set());
      if (!isNaN(counterTradeId)) counterTradesByTrade.get(tradeId).add(counterTradeId);
    }

    await pMap(
      counterTradesByTrade,
      ([tradeId, counterTradeIds]) =>
        this.tradesService
          .updateTradeAndCounterTrades(network, tradeId, [...counterTradeIds])
          .catch(ignoreNotFound),
      { concurrency: HANDLER_CONCURRENCY, stopOnError: false },
    );
  }
}
