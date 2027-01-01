import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { TypeOrmCrudService } from "@rewiko/crud-typeorm";
import { Repository } from "typeorm";
import { TokenStore } from "../utils-api/token-store.service";
import { PagedCrudService } from "../utils/crud/paged-crud.service";
import { CounterTrade, Trade, TradeFavorite, TradeNotification } from "./entities/trade.entity";

@Injectable()
export class TradeCrudService extends PagedCrudService<Trade> {
  constructor(@InjectRepository(Trade) repo: Repository<Trade>, tokens: TokenStore) {
    super(repo, tokens);
  }
}

@Injectable()
export class CounterTradeCrudService extends PagedCrudService<CounterTrade> {
  constructor(@InjectRepository(CounterTrade) repo: Repository<CounterTrade>, tokens: TokenStore) {
    super(repo, tokens);
  }
}

@Injectable()
export class TradeNotificationCrudService extends TypeOrmCrudService<TradeNotification> {
  constructor(@InjectRepository(TradeNotification) repo) {
    super(repo);
  }
}

@Injectable()
export class TradeFavoriteCrudService extends TypeOrmCrudService<TradeFavorite> {
  constructor(@InjectRepository(TradeFavorite) repo) {
    super(repo);
  }
}
