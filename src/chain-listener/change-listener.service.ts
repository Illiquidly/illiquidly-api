import { InjectRedis } from "@liaoliaots/nestjs-redis";
import { Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import Redis from "ioredis";
import { Contracts, contracts } from "../utils/blockchain/chains";
import { Network } from "../utils/blockchain/dto/network.dto";
import { Coalescer } from "../utils/concurrency";
import { redisQueueConfig } from "../utils/configuration";
import { sleep } from "../utils/js/sleep";
import { LcdService } from "../utils/lcd/lcd.service";
import { TxFeedService } from "../utils/lcd/tx-feed.service";
import { LoanChangesService } from "./loans/loan-changes.service";
import { LoanNotificationChangesService } from "./loans/notification-changes.service";
import { RaffleChangesService } from "./raffles/raffle-changes.service";
import { NotificationChangesService } from "./trades/notification-changes.service";
import { TradeChangesService } from "./trades/trade-changes.service";
import { TxHandler } from "./tx-handler";
import { QueueMessage } from "./websocket-listener.service";

/** The time that nodes need to index a transaction after announcing it */
const INDEXING_DELAY_MS = 2_000;

interface WatchedContract {
  name: keyof Contracts;
  /** In order: the notifications rely on the changes being in the database */
  steps: { handler: TxHandler; txHashSet: string }[];
}

/** Processes the new transactions of a contract when a message asks for it. */
@Injectable()
export class ChangeListenerService implements OnModuleInit {
  private readonly logger = new Logger(ChangeListenerService.name);
  private readonly updates = new Coalescer<void>();
  private readonly watchedContracts: Map<string, WatchedContract>;

  constructor(
    @InjectRedis("contract-subscriber") private readonly subscriber: Redis,
    @Inject(redisQueueConfig.KEY) private readonly config: ConfigType<typeof redisQueueConfig>,
    private readonly txFeed: TxFeedService,
    private readonly lcd: LcdService,
    tradeChanges: TradeChangesService,
    tradeNotifications: NotificationChangesService,
    raffleChanges: RaffleChangesService,
    loanChanges: LoanChangesService,
    loanNotifications: LoanNotificationChangesService,
  ) {
    this.watchedContracts = new Map<string, WatchedContract>([
      [
        config.TRIGGER_P2P_TRADE_QUERY_MSG,
        {
          name: "p2pTrade",
          steps: [
            { handler: tradeChanges, txHashSet: config.REDIS_TRADE_TXHASH_SET },
            { handler: tradeNotifications, txHashSet: config.REDIS_TRADE_NOTIFICATION_TXHASH_SET },
          ],
        },
      ],
      [
        config.TRIGGER_RAFFLE_QUERY_MSG,
        {
          name: "raffle",
          steps: [{ handler: raffleChanges, txHashSet: config.REDIS_RAFFLE_TXHASH_SET }],
        },
      ],
      [
        config.TRIGGER_LOAN_QUERY_MSG,
        {
          name: "loan",
          steps: [
            { handler: loanChanges, txHashSet: config.REDIS_LOAN_TXHASH_SET },
            { handler: loanNotifications, txHashSet: config.REDIS_LOAN_NOTIFICATION_TXHASH_SET },
          ],
        },
      ],
    ]);
  }

  async onModuleInit(): Promise<void> {
    this.subscriber.on("message", (_channel, text) => {
      const { message, network }: QueueMessage = JSON.parse(text);
      this.processNewTxs(network, message).catch(error =>
        this.logger.error(`Error when updating (${message} on ${network}): ${error.stack}`),
      );
    });
    await this.subscriber.subscribe(this.config.CONTRACT_UPDATE_QUEUE_NAME);
  }

  private async processNewTxs(network: Network, message: string): Promise<void> {
    const watched = this.watchedContracts.get(message);
    const contract = contracts[network]?.[watched?.name];
    if (!contract) return;

    await this.updates.run(`${network}/${message}`, async () => {
      await sleep(INDEXING_DELAY_MS);
      for (const { handler, txHashSet } of watched.steps) {
        await this.lcd.inBackground(() =>
          this.txFeed.processNew(network, `wasm._contract_address='${contract}'`, txHashSet, txs =>
            handler.handle(network, contract, txs),
          ),
        );
      }
    });
  }
}
