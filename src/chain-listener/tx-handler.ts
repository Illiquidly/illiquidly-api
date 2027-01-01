import { Network } from "../utils/blockchain/dto/network.dto";
import { TxResponse } from "../utils/lcd/tx-events";

/** Something to do with the new transactions of a contract. */
export interface TxHandler {
  handle(network: Network, contract: string, txs: TxResponse[]): Promise<void>;
}

/** How many items of a batch are worked on at the same time */
export const HANDLER_CONCURRENCY = 10;
