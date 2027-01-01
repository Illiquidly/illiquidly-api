import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Observable } from "rxjs";
import { mapResult } from "../../utils/crud/map-result";
import { Raffle } from "../entities/raffle.entity";
import { RafflesService } from "../raffles.service";

@Injectable()
export class RaffleResultInterceptor implements NestInterceptor {
  constructor(private readonly rafflesService: RafflesService) {}

  async intercept(_context: ExecutionContext, next: CallHandler): Promise<Observable<any>> {
    await this.rafflesService.ensureStatesAreCurrent();
    return mapResult(next, (raffle: Raffle) =>
      this.rafflesService.parseRaffleDBToResponse(raffle.network, raffle),
    );
  }
}
