import { Injectable, Logger } from "@nestjs/common";
import { uniqBy } from "lodash";
import { CW721Token } from "../utils-api/entities/nft-info.entity";
import { UtilsService } from "../utils-api/utils.service";
import { Network } from "../utils/blockchain/dto/network.dto";
import { BlockchainNFTQuery } from "../utils/blockchain/nft_query";
import { NFTContentResponse } from "./dto/get-nft-content.dto";
import { UpdateState, WalletContent } from "./entities/nft-content.entity";

@Injectable()
export class NftContentQuerierService {
  private readonly logger = new Logger(NftContentQuerierService.name);

  constructor(
    private readonly utilsService: UtilsService,
    private readonly nftQuery: BlockchainNFTQuery,
  ) {}

  /** All the tokens of a collection that a wallet owns. Those without info are left out. */
  private async getOwnedTokens(
    network: Network,
    owner: string,
    collection: string,
  ): Promise<CW721Token[]> {
    const ids = new Set<string>();
    let startAfter: string | undefined;
    for (;;) {
      const batch = await this.nftQuery
        .getUserTokens(network, collection, owner, 100, startAfter)
        .catch(error => {
          this.logger.warn(`Can't list the tokens of ${collection}: ${error.message}`);
          return [] as string[];
        });
      const knownIds = ids.size;
      batch.forEach(id => ids.add(id));
      // Some contracts ignore start_after, and always return the same tokens
      if (ids.size === knownIds) break;
      startAfter = batch[batch.length - 1];
    }
    const tokens = await Promise.all(
      [...ids].map(id => this.utilsService.nftTokenInfoFromDB(network, collection, id)),
    );
    return tokens.filter(token => token);
  }

  // We update the tokens associated with all the new nfts that were encountered in the last transactions
  async parseNFTSet(
    data: WalletContent,
    network: Network,
    nfts: Iterable<string>,
    address: string,
  ): Promise<void> {
    await Promise.all(
      Array.from(nfts, async collectionAddress => {
        const newTokens = await this.getOwnedTokens(network, address, collectionAddress);
        // They replace all the tokens that we knew in this collection
        const otherTokens = (data.ownedTokens ?? []).filter(
          token => token.collection?.collectionAddress != collectionAddress,
        );
        data.ownedTokens = uniqBy([...otherTokens, ...newTokens], token => token.id);
      }),
    );
  }

  mapWalletContentDBForResponse(walletContent?: WalletContent): NFTContentResponse {
    const ownedTokens = (walletContent?.ownedTokens ?? []).map(token =>
      this.utilsService.parseTokenDBToResponse(token),
    );
    const ownedCollections = uniqBy(
      ownedTokens.map(({ collectionName, collectionAddress }) => ({
        collectionName,
        collectionAddress,
      })),
      "collectionAddress",
    );

    return {
      ownedCollections,
      ownedTokens,
      state: walletContent?.state ?? UpdateState.Partial,
    };
  }
}
