import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Observable } from "rxjs";
import { mapResult } from "../../utils/crud/map-result";
import { CounterTrade, Trade } from "../entities/trade.entity";
import { TradesService } from "../trades.service";

@Injectable()
export class TradeResultInterceptor implements NestInterceptor {
  constructor(private readonly tradesService: TradesService) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<any> {
    return mapResult(next, (trade: Trade) =>
      this.tradesService.parseTradeDBToResponse(trade.network, trade),
    );
  }
}

@Injectable()
export class CounterTradeResultInterceptor implements NestInterceptor {
  constructor(private readonly tradesService: TradesService) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<any> {
    return mapResult(next, (counterTrade: CounterTrade) =>
      this.tradesService.parseCounterTradeDBToResponse(counterTrade.network, counterTrade),
    );
  }
}
