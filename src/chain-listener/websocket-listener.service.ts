import { InjectRedis } from "@liaoliaots/nestjs-redis";
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import Redis from "ioredis";
import { contracts, rpcs } from "../utils/blockchain/chains";
import { Network } from "../utils/blockchain/dto/network.dto";
import { redisQueueConfig } from "../utils/configuration";
import { TxSubscription } from "../utils/lcd/tx-subscription";

export interface QueueMessage {
  message: string;
  network: Network;
}

/** Asks for an update as soon as a transaction on one of our contracts is announced. */
@Injectable()
export class WebsocketListenerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebsocketListenerService.name);
  private subscriptions: TxSubscription[] = [];

  constructor(
    @InjectRedis("trade-publisher") private readonly redisPublisher: Redis,
    @Inject(redisQueueConfig.KEY) private readonly config: ConfigType<typeof redisQueueConfig>,
  ) {}

  onModuleInit(): void {
    for (const network of Object.values(Network)) {
      const { p2pTrade, raffle, loan } = contracts[network];
      const messages = new Map([
        [p2pTrade, this.config.TRIGGER_P2P_TRADE_QUERY_MSG],
        [raffle, this.config.TRIGGER_RAFFLE_QUERY_MSG],
        [loan, this.config.TRIGGER_LOAN_QUERY_MSG],
      ]);
      messages.delete(undefined);
      if (!messages.size) continue;
      this.subscriptions.push(
        new TxSubscription(rpcs[network], [...messages.keys()], contract =>
          this.askForUpdate(network, messages.get(contract)),
        ),
      );
    }
  }

  onModuleDestroy(): void {
    this.subscriptions.forEach(subscription => subscription.close());
  }

  private async askForUpdate(network: Network, message: string): Promise<void> {
    const queueMessage: QueueMessage = { message, network };
    try {
      await this.redisPublisher.publish(
        this.config.CONTRACT_UPDATE_QUEUE_NAME,
        JSON.stringify(queueMessage),
      );
    } catch (error) {
      this.logger.error(`Couldn't ask for an update: ${error.message}`);
    }
  }
}
