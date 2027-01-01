import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { truncate } from "lodash";
import { Repository } from "typeorm";
import { Network } from "../utils/blockchain/dto/network.dto";
import { fromIPFSImageURLtoImageURL } from "../utils/blockchain/ipfs";
import { BlockchainNFTQuery, getRegisteredNFTs } from "../utils/blockchain/nft_query";
import { Coalescer } from "../utils/concurrency";
import { BlockchainCW721Token, NFTAttribute, TokenResponse } from "./dto/nft.dto";
import {
  CW20Coin,
  CW721Collection,
  CW721Token,
  CW721TokenAttribute,
  CW721TokenMetadata,
} from "./entities/nft-info.entity";
import { TokenStore } from "./token-store.service";

const MAX_NAME_LENGTH = 28;

@Injectable()
export class UtilsService {
  private readonly logger = new Logger(UtilsService.name);
  private readonly tokenSaves = new Coalescer<CW721Token>();
  private readonly collectionSaves = new Coalescer<CW721Collection>();
  private readonly coinSaves = new Coalescer<CW20Coin | null>();
  private readonly registrations = new Coalescer<void>();

  constructor(
    @InjectRepository(CW721Collection) private collectionRepository: Repository<CW721Collection>,
    @InjectRepository(CW20Coin) private coinRepository: Repository<CW20Coin>,
    @InjectRepository(CW721Token) private NFTTokenRepository: Repository<CW721Token>,
    @InjectRepository(CW721TokenMetadata)
    private tokenMetadataRepository: Repository<CW721TokenMetadata>,
    private readonly tokenStore: TokenStore,
    private readonly nftQuery: BlockchainNFTQuery,
  ) {}

  async registeredNFTs(network: Network) {
    const knownNfts = await getRegisteredNFTs(network);
    // We don't wait for this, it may have to query every collection
    this.registrations
      .run(network, () => this.saveMissingCollections(network, Object.keys(knownNfts)))
      .catch(error => this.logger.error("Error when saving the registered NFTs", error));
    return knownNfts;
  }

  private async saveMissingCollections(network: Network, addresses: string[]): Promise<void> {
    const collections = await this.collectionRepository.find({
      select: { id: true, collectionAddress: true },
      where: { network },
    });
    const saved = new Set(collections.map(({ collectionAddress }) => collectionAddress));
    await Promise.all(
      addresses
        .filter(address => !saved.has(address))
        .map(address => this.collectionInfo(network, address)),
    );
  }

  /** The info of a token, from the database if it's there, or else from the chain. Null if it's nowhere. */
  async nftTokenInfoFromDB(
    network: Network,
    address: string,
    tokenId: string,
  ): Promise<CW721Token | null> {
    const savedToken = await this.tokenStore.findByRef(network, address, tokenId);
    if (savedToken) return savedToken;

    try {
      return await this.tokenSaves.run(`${network}/${address}/${tokenId}`, async () => {
        // Someone may have saved it while this was waiting
        const token =
          (await this.tokenStore.findByRef(network, address, tokenId)) ??
          (await this.saveNewTokenInfo(network, address, tokenId));
        this.tokenStore.remember(token);
        return token;
      });
    } catch (error) {
      this.logger.warn(`No info for token ${tokenId} of ${address}: ${error.message}`);
      return this.tokenStore.findByRef(network, address, tokenId);
    }
  }

  /// This function is used to load and cache Token info variables
  async nftTokenInfo(network: Network, address: string, tokenId: string): Promise<TokenResponse> {
    const nftInfo = await this.nftTokenInfoFromDB(network, address, tokenId);
    return this.parseTokenDBToResponse(nftInfo);
  }

  private async saveNewTokenInfo(
    network: Network,
    address: string,
    tokenId: string,
  ): Promise<CW721Token> {
    const { info } = await this.nftQuery.getAllNFTInfo(network, address, tokenId);
    if (!info) {
      throw new NotFoundException("Error when querying the token info");
    }

    const [collection, metadata] = await Promise.all([
      this.collectionInfo(network, address),
      this.tokenMetadataRepository.save(parseMetadata(info)),
    ]);
    const token = Object.assign(new CW721Token(), { tokenId, metadata, collection });
    // We want to keep allNftInfo for general filtering
    token.allNftInfo = JSON.stringify({
      ...token,
      metadata: {
        ...metadata,
        attributes: metadata.attributes.map(attribute => ({ ...attribute, metadata: null })),
      },
    });
    return this.NFTTokenRepository.save(token);
  }

  /// This function is used to load and cache NFT contract_info variables
  async collectionInfo(network: Network, collectionAddress: string): Promise<CW721Collection> {
    const where = { network, collectionAddress };
    const savedCollection = await this.collectionRepository.findOneBy(where);
    // If this info has been found in the database and they have a collection Name we simply return it
    if (savedCollection?.collectionName) return savedCollection;

    return this.collectionSaves.run(`${network}/${collectionAddress}`, async () => {
      const collection =
        (await this.collectionRepository.findOneBy(where)) ?? new CW721Collection();
      if (collection.collectionName) return collection;

      const info = await this.nftQuery.getContractInfo(network, collectionAddress).catch(error => {
        this.logger.warn(`No info for collection ${collectionAddress}: ${error.message}`);
        return {} as { name?: string; symbol?: string };
      });
      Object.assign(collection, {
        network,
        collectionAddress,
        collectionName: info.name,
        symbol: info.symbol,
      });
      return this.collectionRepository.save(collection);
    });
  }

  /// This function is used to load and cache CW20 token_info variables. Null if the contract can't be read
  async CW20CoinInfo(network: Network, coinAddress: string): Promise<CW20Coin | null> {
    const savedCoin = await this.coinRepository.findOneBy({ network, coinAddress });
    if (savedCoin) return savedCoin;

    return this.coinSaves.run(`${network}/${coinAddress}`, async () => {
      const coin = await this.coinRepository.findOneBy({ network, coinAddress });
      if (coin) return coin;
      try {
        const info = await this.nftQuery.getTokenInfo(network, coinAddress);
        return await this.coinRepository.save({
          network,
          coinAddress,
          coinName: info.name,
          symbol: info.symbol,
          decimals: String(info.decimals),
        });
      } catch (error) {
        this.logger.warn(`No info for coin ${coinAddress}: ${error.message}`);
        return null;
      }
    });
  }

  parseTokenDBToResponse(tokenInfo: CW721Token | null): TokenResponse {
    const collection = tokenInfo?.collection;
    const metadata = tokenInfo?.metadata;
    return {
      tokenId: tokenInfo?.tokenId,
      collectionName: truncate(collection?.collectionName, { length: MAX_NAME_LENGTH }),
      collectionAddress: collection?.collectionAddress,
      symbol: collection?.symbol,
      imageUrl: fromIPFSImageURLtoImageURL(metadata?.image),
      name: truncate(metadata?.name, { length: MAX_NAME_LENGTH }),
      attributes: metadata?.attributes,
      description: metadata?.description,
      traits: (metadata?.attributes ?? []).map(({ traitType, value }) => [traitType, value]),
      allNFTInfo: tokenInfo?.allNftInfo,
    };
  }

  // Allows to parse a token preview (address, token_id) object to it's metadata
  async parseTokenPreview(
    network: Network,
    preview: string,
  ): Promise<{ cw721Coin: TokenResponse }> {
    return this.addPreviewInfo(network, JSON.parse(preview));
  }

  /** Replaces an NFT by its metadata. Other assets stay as they are. */
  async addPreviewInfo(network: Network, preview: any): Promise<{ cw721Coin: TokenResponse }> {
    if (!preview?.cw721Coin) return preview;
    const { address, tokenId } = preview.cw721Coin;
    return { cw721Coin: await this.nftTokenInfo(network, address, tokenId) };
  }

  /** The preview to keep along with a notification. */
  async notificationPreview(
    network: Network,
    preview: any,
  ): Promise<{ cw721Coin?: TokenResponse }> {
    const parsedPreview = (await this.addPreviewInfo(network, preview)) ?? ({} as any);
    if (!parsedPreview.cw721Coin) return parsedPreview;
    const { attributes, ...token } = parsedPreview.cw721Coin;
    return {
      cw721Coin: {
        ...token,
        attributes: (attributes ?? []).map(attribute => ({ ...attribute, metadata: null })),
      },
    };
  }
}

function parseMetadata({ tokenUri, extension }: BlockchainCW721Token): CW721TokenMetadata {
  const metadata = new CW721TokenMetadata();
  metadata.tokenUri = tokenUri;
  metadata.image = extension?.image;
  metadata.imageData = extension?.imageData;
  metadata.externalUrl = extension?.externalUrl;
  metadata.name = extension?.name;
  metadata.backgroundColor = extension?.backgroundColor;
  metadata.animationUrl = extension?.animationUrl;
  metadata.youtubeUrl = extension?.youtubeUrl;
  metadata.attributes = (extension?.attributes ?? []).map((attribute: NFTAttribute) => {
    const dbAttribute = new CW721TokenAttribute();
    dbAttribute.displayType = attribute?.displayType;
    dbAttribute.traitType = attribute?.traitType;
    dbAttribute.value = attribute?.value;
    return dbAttribute;
  });
  return metadata;
}
