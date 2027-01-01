import { InjectRedis } from "@liaoliaots/nestjs-redis";
import { Injectable } from "@nestjs/common";
import Redis from "ioredis";
import { Network } from "../blockchain/dto/network.dto";
import { LcdService, TXS_PER_PAGE } from "./lcd.service";
import { TxResponse } from "./tx-events";

/** The larger the batch, the fewer times a busy trade is read again when catching up */
const PAGES_PER_BATCH = 10;

/** Hands over the transactions that weren't processed yet, oldest first. */
@Injectable()
export class TxFeedService {
  constructor(
    @InjectRedis("default-client") private readonly redis: Redis,
    private readonly lcd: LcdService,
  ) {}

  /**
   * Calls `handle` with each batch of new transactions. The hashes of those done
   * are kept in the redis set `setName`, whose size tells where to resume.
   * If `handle` fails, its batch is given again next time.
   */
  async processNew(
    network: Network,
    event: string,
    setName: string,
    handle: (txs: TxResponse[]) => Promise<void>,
  ): Promise<void> {
    const key = `${setName}-${network}`;
    for (;;) {
      const { txs, isLast } = await this.fetchBatch(network, event, await this.redis.scard(key));
      if (!txs.length) return;

      const hashes = txs.map(tx => tx.txhash);
      const seen = await this.redis.smismember(key, hashes);
      const newTxs = txs.filter((_, i) => !seen[i]);
      if (!newTxs.length) return;

      await handle(newTxs);
      await this.redis.sadd(key, hashes);
      if (isLast) return;
    }
  }

  private async fetchBatch(
    network: Network,
    event: string,
    offset: number,
  ): Promise<{ txs: TxResponse[]; isLast: boolean }> {
    const txs: TxResponse[] = [];
    const firstPage = Math.floor(offset / TXS_PER_PAGE) + 1;
    for (let page = firstPage; page < firstPage + PAGES_PER_BATCH; page++) {
      const pageTxs = await this.lcd.txs(network, event, page);
      txs.push(...pageTxs);
      if (pageTxs.length < TXS_PER_PAGE) return { txs, isLast: true };
    }
    return { txs, isLast: false };
  }
}
