import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import * as pMap from "p-map";
import { Repository } from "typeorm";
import {
  CounterTrade,
  Trade,
  TradeNotification,
  TradeNotificationType,
} from "../../trades/entities/trade.entity";
import { UtilsService } from "../../utils-api/utils.service";
import { Network } from "../../utils/blockchain/dto/network.dto";
import { ContractEvent, contractEvents, TxResponse } from "../../utils/lcd/tx-events";
import { HANDLER_CONCURRENCY, TxHandler } from "../tx-handler";
import { tradeIds } from "./trade-changes.service";

interface Recipient {
  user: string;
  counterTradeId: number;
  notificationType: TradeNotificationType;
}

/** Notifies the users that the transactions concern. */
@Injectable()
export class NotificationChangesService implements TxHandler {
  constructor(
    @InjectRepository(TradeNotification)
    private notificationRepository: Repository<TradeNotification>,
    @InjectRepository(Trade) private tradesRepository: Repository<Trade>,
    @InjectRepository(CounterTrade) private counterTradesRepository: Repository<CounterTrade>,
    private readonly utilsService: UtilsService,
  ) {}

  async handle(network: Network, contract: string, txs: TxResponse[]): Promise<void> {
    const events = txs.flatMap(tx => contractEvents(tx, contract).map(event => ({ tx, event })));
    const notifications = await pMap(
      events,
      ({ tx, event }) => this.createNotifications(network, tx, event),
      { concurrency: HANDLER_CONCURRENCY },
    );
    const newNotifications = notifications.flat();
    if (newNotifications.length) await this.notificationRepository.insert(newNotifications);
  }

  private async createNotifications(
    network: Network,
    tx: TxResponse,
    event: ContractEvent,
  ): Promise<Partial<TradeNotification>[]> {
    const { tradeId } = tradeIds(event);
    const recipients = await this.findRecipients(network, event);
    if (!recipients.length) return [];

    const trade = await this.tradesRepository.findOne({
      relations: { tradeInfo: true },
      where: { network, tradeId },
    });
    if (!trade) return [];
    const notificationPreview = await this.utilsService.notificationPreview(
      network,
      JSON.parse(trade.tradeInfo.tradePreview),
    );
    return recipients.map(recipient => ({
      network,
      time: new Date(tx.timestamp),
      tradeId,
      notificationPreview,
      ...recipient,
    }));
  }

  private async findRecipients(network: Network, event: ContractEvent): Promise<Recipient[]> {
    const { tradeId, counterTradeId } = tradeIds(event);
    switch (event.action) {
      // If there is a new counter_trade, we notify the owner of the trade
      case "confirm_counter_trade":
        return [
          {
            user: event.trader,
            counterTradeId,
            notificationType: TradeNotificationType.newCounterTrade,
          },
        ];
      // For what the owner of the trade answers, we notify the owner of the counter trade
      case "review_counter_trade":
        return [
          {
            user: event.counter_trader,
            counterTradeId,
            notificationType: TradeNotificationType.counterTradeReview,
          },
        ];
      case "refuse_counter_trade":
        return [
          {
            user: event.counter_trader,
            counterTradeId,
            notificationType: TradeNotificationType.refuseCounterTrade,
          },
        ];
      case "accept_counter_trade": {
        // But we also notify all the other counter traders that their counter_trade is cancelled
        const counterTraders = await this.findCounterTraders(
          network,
          tradeId,
          TradeNotificationType.otherCounterTradeAccepted,
        );
        return [
          {
            user: event.counter_trader,
            counterTradeId,
            notificationType: TradeNotificationType.counterTradeAccepted,
          },
          ...counterTraders.filter(other => other.counterTradeId != counterTradeId),
        ];
      }
      // If a trade was cancelled, we notify the owner of all the counter trades
      case "cancel_trade":
        return this.findCounterTraders(network, tradeId, TradeNotificationType.tradeCancelled);
      default:
        return [];
    }
  }

  private async findCounterTraders(
    network: Network,
    tradeId: number,
    notificationType: TradeNotificationType,
  ): Promise<Recipient[]> {
    const counterTrades = await this.counterTradesRepository.find({
      relations: { tradeInfo: true },
      where: { network, trade: { tradeId } },
    });
    return counterTrades.map(({ counterTradeId, tradeInfo }) => ({
      user: tradeInfo.owner,
      counterTradeId,
      notificationType,
    }));
  }
}
