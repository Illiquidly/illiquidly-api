import { Injectable, Logger } from "@nestjs/common";
import axios from "axios";
import { BlockchainCW721Token } from "../../utils-api/dto/nft.dto";
import { LcdService } from "../lcd/lcd.service";
import { registeredNftContracts } from "./chains";
import { Network } from "./dto/network.dto";
import { localNftList } from "./nft_list";
import * as camelCaseObjectDeep from "camelcase-object-deep";

@Injectable()
export class BlockchainNFTQuery {
  constructor(private readonly lcd: LcdService) {}

  /** The name and symbol of an NFT collection. */
  async getContractInfo(
    network: string,
    address: string,
  ): Promise<{ name?: string; symbol?: string }> {
    return this.lcd.queryLimited(network, address, { contract_info: {} });
  }

  /** The name, symbol and decimals of a CW20 token. */
  async getTokenInfo(
    network: string,
    address: string,
  ): Promise<{ name: string; symbol: string; decimals: number }> {
    return this.lcd.queryLimited(network, address, { token_info: {} });
  }

  async getAllNFTInfo(
    network: string,
    address: string,
    tokenId: string,
  ): Promise<{ info?: BlockchainCW721Token }> {
    return camelCaseObjectDeep(
      await this.lcd.queryLimited(network, address, {
        all_nft_info: {
          token_id: tokenId,
        },
      }),
    );
  }

  async getUserTokens(
    network: string,
    address: string,
    userAddress: string,
    limit = 100,
    startAfter?: string,
  ): Promise<string[]> {
    const { tokens } = await this.lcd.queryLimited(network, address, {
      tokens: {
        owner: userAddress,
        ...(limit ? { limit } : {}),
        ...(startAfter ? { start_after: startAfter } : {}),
      },
    });
    return tokens ?? [];
  }
}

const REGISTERED_NFTS_MAX_AGE_MS = 10 * 60 * 1000;
const REGISTERED_NFTS_TIMEOUT_MS = 10_000;

const logger = new Logger("RegisteredNFTs");
let remoteNfts: { data: Record<string, object>; fetchedAt: number } | undefined;
let remoteNftsRequest: Promise<void> | undefined;

/** The known collections of a network, by address. This is an offchain query, we don't limit it. */
export async function getRegisteredNFTs(network: Network): Promise<Record<string, any>> {
  if (!remoteNfts || Date.now() - remoteNfts.fetchedAt > REGISTERED_NFTS_MAX_AGE_MS) {
    remoteNftsRequest ??= axios
      .get(registeredNftContracts, { timeout: REGISTERED_NFTS_TIMEOUT_MS })
      .then(({ data }) => {
        remoteNfts = { data, fetchedAt: Date.now() };
      })
      .catch(error => {
        // The list hardly changes, so the previous one will do until the next try
        logger.warn(`Couldn't get the registered NFTs: ${error.message}`);
        remoteNfts = { data: remoteNfts?.data ?? {}, fetchedAt: Date.now() };
      })
      .finally(() => {
        remoteNftsRequest = undefined;
      });
    await remoteNftsRequest;
  }
  return { ...localNftList[network], ...remoteNfts.data[network] };
}
