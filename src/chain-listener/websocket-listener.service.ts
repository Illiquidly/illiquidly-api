import { InjectRedis } from "@liaoliaots/nestjs-redis";
import { Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { WebSocketClient } from "@terra-money/terra.js";
import Redis from "ioredis";
import { Contracts, contracts, ws } from "../utils/blockchain/chains";
import { Network } from "../utils/blockchain/dto/network.dto";
import { redisQueueConfig } from "../utils/configuration";

export interface QueueMessage {
  message: string;
  network: Network;
}

const RECONNECT_INTERVAL_MS = 8_000;

/** Asks for an update as soon as a transaction on one of our contracts is announced. */
@Injectable()
export class WebsocketListenerService implements OnModuleInit {
  private readonly logger = new Logger(WebsocketListenerService.name);

  constructor(
    @InjectRedis("trade-publisher") private readonly redisPublisher: Redis,
    @Inject(redisQueueConfig.KEY) private readonly config: ConfigType<typeof redisQueueConfig>,
  ) {}

  onModuleInit(): void {
    const messages: [keyof Contracts, string][] = [
      ["p2pTrade", this.config.TRIGGER_P2P_TRADE_QUERY_MSG],
      ["raffle", this.config.TRIGGER_RAFFLE_QUERY_MSG],
      ["loan", this.config.TRIGGER_LOAN_QUERY_MSG],
    ];
    for (const network of Object.values(Network)) {
      const watched = messages.filter(([name]) => contracts[network][name]);
      if (!watched.length) continue;
      if (!ws[network]) {
        this.logger.warn(`No websocket URL for ${network}, relying on the regular updates`);
        continue;
      }

      const wsclient = new WebSocketClient(ws[network], -1, RECONNECT_INTERVAL_MS);
      wsclient.on("error", error => this.logger.warn(`Websocket of ${network}: ${error?.message}`));
      for (const [name, message] of watched) {
        wsclient.subscribeTx(
          {
            "message.action": "/cosmwasm.wasm.v1.MsgExecuteContract",
            "wasm._contract_address": contracts[network][name],
          },
          () => this.askForUpdate(network, message),
        );
        this.logger.log(`Subscribed to the ${name} contract on ${network}`);
      }
      wsclient.start();
    }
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
