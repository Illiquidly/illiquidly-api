import { Injectable } from "@nestjs/common";
import * as pMap from "p-map";
import { RafflesService } from "../../raffles/raffles.service";
import { ignoreNotFound } from "../../utils/blockchain/chainAnswer";
import { Network } from "../../utils/blockchain/dto/network.dto";
import { contractEvents, TxResponse } from "../../utils/lcd/tx-events";
import { HANDLER_CONCURRENCY, TxHandler } from "../tx-handler";

/** Updates the raffles that the transactions are about. */
@Injectable()
export class RaffleChangesService implements TxHandler {
  constructor(private readonly rafflesService: RafflesService) {}

  async handle(network: Network, contract: string, txs: TxResponse[]): Promise<void> {
    const raffleIds = new Set(
      txs
        .flatMap(tx => contractEvents(tx, contract))
        .map(event => parseInt(event.raffle_id))
        .filter(id => !isNaN(id)),
    );
    await pMap(
      raffleIds,
      async raffleId => {
        await this.rafflesService
          .updateRaffleAndParticipants(network, raffleId)
          .catch(ignoreNotFound);
      },
      { concurrency: HANDLER_CONCURRENCY, stopOnError: false },
    );
  }
}
