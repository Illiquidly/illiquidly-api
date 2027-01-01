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
   * are kept in the redis set `setName`. If `handle` fails, its batch is given
   * again next time.
   *
   * Transactions are always done in order, so the new ones are all after the last
   * one in the set. Their positions can't be relied on: most nodes forget the old
   * transactions after a while.
   */
  async processNew(
    network: Network,
    event: string,
    setName: string,
    handle: (txs: TxResponse[]) => Promise<void>,
  ): Promise<void> {
    const key = `${setName}-${network}`;
    for (;;) {
      const newest = await this.lcd.txs(network, event, 1, "newestFirst");
      let newTxs = await this.withoutDone(key, newest.txs);
      // Otherwise there are more new ones before this page
      const isLast = newTxs.length < newest.txs.length || newest.total <= newest.txs.length;
      if (isLast) newTxs.reverse();
      else newTxs = await this.fetchOldestNew(network, event, key, newest.total);

      if (newTxs.length) {
        await handle(newTxs);
        await this.redis.sadd(
          key,
          newTxs.map(tx => tx.txhash),
        );
      }
      if (isLast || !newTxs.length) return;
    }
  }

  private async fetchOldestNew(
    network: Network,
    event: string,
    key: string,
    total: number,
  ): Promise<TxResponse[]> {
    const lastPage = Math.ceil(total / TXS_PER_PAGE);
    const fetchNew = async (page: number) => {
      const { txs } = await this.lcd.txs(network, event, page, "oldestFirst");
      return this.withoutDone(key, txs);
    };

    // Look for the first page that has new ones. The last page does
    let low = 1;
    let high = lastPage;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if ((await fetchNew(middle)).length) high = middle;
      else low = middle + 1;
    }

    const newTxs: TxResponse[] = [];
    for (let page = low; page <= lastPage && page < low + PAGES_PER_BATCH; page++) {
      newTxs.push(...(await fetchNew(page)));
    }
    return newTxs;
  }

  private async withoutDone(key: string, txs: TxResponse[]): Promise<TxResponse[]> {
    if (!txs.length) return [];
    const done = await this.redis.smismember(
      key,
      txs.map(tx => tx.txhash),
    );
    return txs.filter((_, i) => !done[i]);
  }
}
