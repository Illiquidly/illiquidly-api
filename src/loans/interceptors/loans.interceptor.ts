import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Observable } from "rxjs";
import { mapResult } from "../../utils/crud/map-result";
import { Loan } from "../entities/loan.entity";
import { Offer } from "../entities/offer.entity";
import { LoansService } from "../loans.service";

@Injectable()
export class LoanResultInterceptor implements NestInterceptor {
  constructor(private readonly loansService: LoansService) {}

  async intercept(_context: ExecutionContext, next: CallHandler): Promise<Observable<any>> {
    await this.loansService.ensureStatesAreCurrent();
    return mapResult(next, (loan: Loan) =>
      this.loansService.parseLoanDBToResponse(loan.network, loan),
    );
  }
}

@Injectable()
export class OfferResultInterceptor implements NestInterceptor {
  constructor(private readonly loansService: LoansService) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<any> {
    return mapResult(next, (offer: Offer) =>
      this.loansService.parseOfferDBToResponse(offer.network, offer),
    );
  }
}
