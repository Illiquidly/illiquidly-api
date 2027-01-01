import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { Network } from "../utils/blockchain/dto/network.dto";
import { FavoriteList } from "../utils/nest/favorites";
import { Trade, TradeFavorite } from "./entities/trade.entity";

@Injectable()
export class TradeFavoritesService {
  private readonly favorites: FavoriteList<"trades", Trade>;

  constructor(
    @InjectRepository(Trade) tradesRepository: Repository<Trade>,
    @InjectRepository(TradeFavorite) favoriteRepository: Repository<TradeFavorite>,
  ) {
    this.favorites = new FavoriteList(favoriteRepository, tradesRepository, "trades");
  }

  addFavoriteTrade(network: Network, user: string, tradeId: number[]) {
    return this.favorites.add(network, user, { tradeId: In(tradeId) });
  }

  setFavoriteTrade(network: Network, user: string, tradeId: number[]) {
    return this.favorites.set(network, user, { tradeId: In(tradeId) });
  }

  removeFavoriteTrade(network: Network, user: string, tradeId: number[]) {
    return this.favorites.remove(network, user, trade => tradeId.includes(trade.tradeId));
  }
}
