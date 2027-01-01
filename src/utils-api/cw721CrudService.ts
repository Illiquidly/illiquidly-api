import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { CrudRequestOptions } from "@rewiko/crud";
import { ParsedRequestParams } from "@rewiko/crud-request";
import { TypeOrmCrudService } from "@rewiko/crud-typeorm";
import { Repository, SelectQueryBuilder } from "typeorm";
import { PagedCrudService } from "../utils/crud/paged-crud.service";
import { CW721Collection, CW721Token } from "./entities/nft-info.entity";
import { TokenStore } from "./token-store.service";

@Injectable()
export class CW721CollectionCrudService extends TypeOrmCrudService<CW721Collection> {
  constructor(@InjectRepository(CW721Collection) repo) {
    super(repo);
  }
}

/** The tokens that are part of a trade or of a counter trade, as `relation` says. */
abstract class CW721TokenInContractCrudService extends PagedCrudService<CW721Token> {
  protected abstract readonly relation: "trade" | "counterTrade";

  public async createBuilder(
    parsed: ParsedRequestParams,
    options: CrudRequestOptions,
    many = true,
    withDeleted = false,
  ): Promise<SelectQueryBuilder<CW721Token>> {
    const builder = await super.createBuilder(parsed, options, many, withDeleted);
    return (
      builder
        .innerJoin(
          "trade_info_orm_cw721_assets_cw721_token",
          "token_join",
          `token_join.cw721_token_id = ${this.alias}.id`,
        )
        .innerJoin("trade_info_orm", "tradeInfo", "tradeInfo.id = token_join.trade_info_orm_id")
        // Requests can filter on the collection too
        .leftJoinAndSelect(`${this.alias}.collection`, "token_collection")
        .innerJoin(`tradeInfo.${this.relation}`, this.relation)
    );
  }

  protected async loadComplete(ids: number[]): Promise<CW721Token[]> {
    const tokens = await this.tokens.findByIds(ids);
    return ids.map(id => tokens.get(id));
  }
}

@Injectable()
export class CW721TokenInTradeCrudService extends CW721TokenInContractCrudService {
  protected readonly relation = "trade";

  constructor(@InjectRepository(CW721Token) repo: Repository<CW721Token>, tokens: TokenStore) {
    super(repo, tokens);
  }
}

@Injectable()
export class CW721TokenInCounterTradeCrudService extends CW721TokenInContractCrudService {
  protected readonly relation = "counterTrade";

  constructor(@InjectRepository(CW721Token) repo: Repository<CW721Token>, tokens: TokenStore) {
    super(repo, tokens);
  }
}
