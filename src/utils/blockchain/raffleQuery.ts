import { Injectable } from "@nestjs/common";
import { LcdService } from "../lcd/lcd.service";
import { contracts } from "./chains";
import { Network } from "./dto/network.dto";
import { BlockChainRaffleResponse } from "./dto/raffle-info.dto";
import * as camelCaseObjectDeep from "camelcase-object-deep";

/** The most that the contract returns at once */
const TICKETS_PER_QUERY = 100;

@Injectable()
export class BlockchainRaffleQuery {
  constructor(private readonly lcd: LcdService) {}

  async getRaffleInfo(network: Network, raffleId: number): Promise<BlockChainRaffleResponse> {
    return camelCaseObjectDeep(
      await this.lcd.query(network, contracts[network].raffle, {
        raffle_info: {
          raffle_id: raffleId,
        },
      }),
    );
  }

  /** The owners of the tickets numbered from `from` up to, but excluding, `to`. */
  async getTicketOwners(
    network: Network,
    raffleId: number,
    from: number,
    to: number,
  ): Promise<string[]> {
    const owners: string[] = [];
    while (from + owners.length < to) {
      const next = from + owners.length;
      const batch: string[] = await this.lcd.query(network, contracts[network].raffle, {
        all_tickets: {
          raffle_id: raffleId,
          // Tickets are numbered from 0, and this one is excluded
          start_after: next ? next - 1 : null,
          limit: TICKETS_PER_QUERY,
        },
      });
      if (!batch.length) break;
      owners.push(...batch);
    }
    return owners;
  }
}
