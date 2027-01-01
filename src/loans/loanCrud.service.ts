import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { TypeOrmCrudService } from "@rewiko/crud-typeorm";
import { Repository } from "typeorm";
import { TokenStore } from "../utils-api/token-store.service";
import { PagedCrudService } from "../utils/crud/paged-crud.service";
import { Loan, LoanFavorite, LoanNotification } from "./entities/loan.entity";
import { Offer } from "./entities/offer.entity";

@Injectable()
export class LoanCrudService extends PagedCrudService<Loan> {
  constructor(@InjectRepository(Loan) repo: Repository<Loan>, tokens: TokenStore) {
    super(repo, tokens);
  }
}

@Injectable()
export class OfferCrudService extends PagedCrudService<Offer> {
  constructor(@InjectRepository(Offer) repo: Repository<Offer>, tokens: TokenStore) {
    super(repo, tokens);
  }
}

@Injectable()
export class LoanNotificationCrudService extends TypeOrmCrudService<LoanNotification> {
  constructor(@InjectRepository(LoanNotification) repo) {
    super(repo);
  }
}

@Injectable()
export class LoanFavoriteCrudService extends TypeOrmCrudService<LoanFavorite> {
  constructor(@InjectRepository(LoanFavorite) repo) {
    super(repo);
  }
}
