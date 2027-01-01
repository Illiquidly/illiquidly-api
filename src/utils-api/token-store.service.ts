import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { Network } from "../utils/blockchain/dto/network.dto";
import { CW721Token } from "./entities/nft-info.entity";

const MAX_CACHED_TOKENS = 20_000;
const MAX_IDS_PER_QUERY = 500;

const TOKEN_RELATIONS = { collection: true, metadata: { attributes: true } };

interface Lookup {
  network: Network;
  address: string;
  tokenId: string;
  resolve: (token: CW721Token | null) => void;
  reject: (error: unknown) => void;
}

/**
 * Reads NFTs, with their collection, metadata and attributes.
 *
 * They don't change once saved, so the recent ones stay in memory. They are
 * shared between requests: don't modify them.
 */
@Injectable()
export class TokenStore {
  private readonly byId = new Map<number, CW721Token>();
  private readonly idByRef = new Map<string, number>();
  private lookups: Lookup[] = [];

  constructor(@InjectRepository(CW721Token) private readonly tokens: Repository<CW721Token>) {}

  /** Finds tokens by database id. Those that don't exist are left out. */
  async findByIds(ids: number[]): Promise<Map<number, CW721Token>> {
    const found = new Map<number, CW721Token>();
    const missing = new Set<number>();
    for (const id of ids) {
      const token = this.byId.get(id);
      if (token) found.set(id, token);
      else missing.add(id);
    }
    for (const chunk of chunks([...missing], MAX_IDS_PER_QUERY)) {
      const tokens = await this.tokens.find({
        where: { id: In(chunk) },
        relations: TOKEN_RELATIONS,
        loadEagerRelations: false,
      });
      for (const token of tokens) {
        this.remember(token);
        found.set(token.id, token);
      }
    }
    return found;
  }

  /** Finds a token by address. All the lookups made at the same time share their queries. */
  findByRef(network: Network, address: string, tokenId: string): Promise<CW721Token | null> {
    const cached = this.byId.get(this.idByRef.get(refKey(network, address, tokenId)));
    if (cached) return Promise.resolve(cached);

    return new Promise((resolve, reject) => {
      if (!this.lookups.length) setImmediate(() => this.flushLookups());
      this.lookups.push({ network, address, tokenId, resolve, reject });
    });
  }

  remember(token: CW721Token): void {
    // The name of a collection is filled in later if it couldn't be read at first
    if (!token.collection?.collectionName) return;
    const { network, collectionAddress } = token.collection;
    this.byId.delete(token.id);
    this.byId.set(token.id, token);
    this.idByRef.set(refKey(network, collectionAddress, token.tokenId), token.id);
    if (this.byId.size > MAX_CACHED_TOKENS) {
      const [oldest] = this.byId.values();
      this.byId.delete(oldest.id);
      this.idByRef.delete(
        refKey(oldest.collection.network, oldest.collection.collectionAddress, oldest.tokenId),
      );
    }
  }

  private async flushLookups(): Promise<void> {
    const { lookups } = this;
    this.lookups = [];
    try {
      const idByRef = new Map<string, number>();
      // MySQL compares without case, so ids that only differ by it can't both be saved
      const idByLowerCaseRef = new Map<string, number>();
      for (const chunk of chunks(lookups, MAX_IDS_PER_QUERY)) {
        for (const row of await this.findIds(chunk)) {
          const key = refKey(row.network, row.address, row.tokenId);
          idByRef.set(key, row.id);
          idByLowerCaseRef.set(key.toLowerCase(), row.id);
        }
      }
      const tokens = await this.findByIds([...idByRef.values()]);
      for (const { network, address, tokenId, resolve } of lookups) {
        const key = refKey(network, address, tokenId);
        const id = idByRef.get(key) ?? idByLowerCaseRef.get(key.toLowerCase());
        resolve(tokens.get(id) ?? null);
      }
    } catch (error) {
      for (const { reject } of lookups) reject(error);
    }
  }

  private findIds(
    lookups: Lookup[],
  ): Promise<{ id: number; tokenId: string; network: Network; address: string }[]> {
    const places = lookups.map(() => "(?, ?, ?)").join(", ");
    return this.tokens.query(
      `SELECT token.id AS id, token.token_id AS tokenId,
              collection.network AS network, collection.collection_address AS address
       FROM cw721_collection collection
       INNER JOIN cw721_token token ON token.collection_id = collection.id
       WHERE (collection.network, collection.collection_address, token.token_id) IN (${places})`,
      lookups.flatMap(({ network, address, tokenId }) => [network, address, tokenId]),
    );
  }
}

function refKey(network: Network, address: string, tokenId: string): string {
  return `${network}/${address}/${tokenId}`;
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}
