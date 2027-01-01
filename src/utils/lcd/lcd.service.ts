import { Injectable, Logger } from "@nestjs/common";
import { AsyncLocalStorage } from "async_hooks";
import axios, { AxiosInstance } from "axios";
import { Agent as HttpAgent } from "http";
import { Agent as HttpsAgent } from "https";
import PQueue from "p-queue";
import { chains } from "../blockchain/chains";
import { Network } from "../blockchain/dto/network.dto";
import { TxResponse } from "./tx-events";

export const TXS_PER_PAGE = 100;

const TIMEOUT_MS = 30_000;
/** About the time between two blocks */
const HEIGHT_MAX_AGE_MS = 6_000;

/** gRPC codes: unknown (any error that a contract returns), invalid argument, not found */
const CONTRACT_ERROR_CODES = [2, 3, 5];

export class LcdError extends Error {
  constructor(
    message: string,
    /** True if the contract answered with an error, false if the node didn't answer properly. */
    readonly isContractError: boolean,
  ) {
    super(message);
    this.name = "LcdError";
  }
}

interface KnownHeight {
  value?: number;
  fetchedAt: number;
  refresh?: Promise<void>;
}

/** All the reads from the Terra nodes, over connections that are kept open. */
@Injectable()
export class LcdService {
  private readonly logger = new Logger(LcdService.name);
  private readonly clients = new Map<string, AxiosInstance>();
  private readonly queuedQueries = new Map<string, Promise<any>>();
  private readonly background = new AsyncLocalStorage<boolean>();
  private readonly heights = new Map<Network, KnownHeight>();

  /// We limit the requests to :
  /// 10 simultaneous requests
  /// 1 request every consecutive 0.111 seconds (providers limit to 100 / 10 secs + cloudflare limits the requests that are too sudden)
  private readonly queue = new PQueue({ concurrency: 10, interval: 111, intervalCap: 1 });

  /** Queries a contract, within the rate limit. Identical queries in the queue are sent once. */
  queryLimited<T = any>(network: string, contract: string, query: object): Promise<T> {
    const key = `${network}/${contract}/${JSON.stringify(query)}`;
    const queued = this.queuedQueries.get(key);
    if (queued) return queued;

    let isStarted = false;
    const promise = this.queue.add(
      () => {
        // From here on the answer may miss later changes, so it isn't shared anymore
        isStarted = true;
        this.queuedQueries.delete(key);
        return this.query<T>(network, contract, query);
      },
      { priority: this.background.getStore() ? 0 : 1 },
    );
    // An idle queue starts the query right away
    if (!isStarted) this.queuedQueries.set(key, promise);
    return promise;
  }

  /** In the queue, the queries that `fn` makes let those of the other requests go first. */
  inBackground<T>(fn: () => Promise<T>): Promise<T> {
    return this.background.run(true, fn);
  }

  /** Queries a contract right away. */
  async query<T = any>(network: string, contract: string, query: object): Promise<T> {
    if (!contract) throw new LcdError(`No such contract on ${network}`, true);
    // URL-safe, because the node splits paths on "/"
    const message = Buffer.from(JSON.stringify(query))
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
    const { data } = await this.get(
      network,
      `/cosmwasm/wasm/v1/contract/${contract}/smart/${message}`,
    );
    return data;
  }

  /**
   * One page of the transactions that emitted `event`, and how many there are in
   * all. Pages start at 1. Nodes refuse those after the last one.
   */
  async txs(
    network: string,
    event: string,
    page: number,
    order: "oldestFirst" | "newestFirst",
  ): Promise<{ txs: TxResponse[]; total: number }> {
    const answer = await this.get(network, "/cosmos/tx/v1beta1/txs", {
      // Cosmos SDK 0.45 and older
      events: event,
      "pagination.offset": (page - 1) * TXS_PER_PAGE,
      "pagination.limit": TXS_PER_PAGE,
      // 0.46 and later ignore that pagination for this one, and 0.50 reads `query`
      page,
      limit: TXS_PER_PAGE,
      query: event,
      order_by: order === "oldestFirst" ? "ORDER_BY_ASC" : "ORDER_BY_DESC",
    });
    return {
      txs: answer.tx_responses ?? [],
      total: Number(answer.total ?? answer.pagination?.total ?? 0),
    };
  }

  /**
   * The current block height, at most a few blocks old. Only waits for the node
   * when no height is known at all. Undefined if the node can't be reached.
   */
  async blockHeight(network: Network): Promise<number | undefined> {
    let height = this.heights.get(network);
    if (!height) this.heights.set(network, (height = { fetchedAt: -Infinity }));

    if (!height.refresh && Date.now() - height.fetchedAt > HEIGHT_MAX_AGE_MS) {
      height.refresh = this.get(network, "/cosmos/base/tendermint/v1beta1/blocks/latest")
        .then(({ block }) => {
          height.value = Number(block.header.height);
        })
        .catch(error => this.logger.warn(`No block height for ${network}: ${error.message}`))
        .finally(() => {
          height.fetchedAt = Date.now();
          height.refresh = undefined;
        });
    }
    if (height.value === undefined) await height.refresh;
    return height.value;
  }

  private async get(network: string, path: string, params?: object): Promise<any> {
    try {
      const { data } = await this.client(network).get(path, { params });
      return data;
    } catch (error) {
      const body = error.response?.data;
      if (CONTRACT_ERROR_CODES.includes(body?.code)) throw new LcdError(body.message, true);
      throw new LcdError(error.message, false);
    }
  }

  private client(network: string): AxiosInstance {
    let client = this.clients.get(network);
    if (!client) {
      const { URL: baseURL, axiosObject } = chains[network];
      client = axios.create({
        ...(axiosObject ?? { baseURL }),
        timeout: TIMEOUT_MS,
        httpAgent: new HttpAgent({ keepAlive: true }),
        httpsAgent: new HttpsAgent({ keepAlive: true }),
      });
      this.clients.set(network, client);
    }
    return client;
  }
}
