import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { TypeOrmCrudService } from "@rewiko/crud-typeorm";
import { Repository } from "typeorm";
import { TokenStore } from "../utils-api/token-store.service";
import { PagedCrudService } from "../utils/crud/paged-crud.service";
import { Raffle, RaffleFavorite, RaffleNotification } from "./entities/raffle.entity";

@Injectable()
export class RaffleCrudService extends PagedCrudService<Raffle> {
  constructor(@InjectRepository(Raffle) repo: Repository<Raffle>, tokens: TokenStore) {
    super(repo, tokens);
  }
}

@Injectable()
export class RaffleNotificationCrudService extends TypeOrmCrudService<RaffleNotification> {
  constructor(@InjectRepository(RaffleNotification) repo) {
    super(repo);
  }
}

@Injectable()
export class RaffleFavoriteCrudService extends TypeOrmCrudService<RaffleFavorite> {
  constructor(@InjectRepository(RaffleFavorite) repo) {
    super(repo);
  }
}
