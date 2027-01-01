import { Injectable } from "@nestjs/common";
import * as pMap from "p-map";
import { LoansService } from "../../loans/loans.service";
import { ignoreNotFound } from "../../utils/blockchain/chainAnswer";
import { Network } from "../../utils/blockchain/dto/network.dto";
import { contractEvents, TxResponse } from "../../utils/lcd/tx-events";
import { HANDLER_CONCURRENCY, TxHandler } from "../tx-handler";

/** Updates the loans and offers that the transactions are about. */
@Injectable()
export class LoanChangesService implements TxHandler {
  constructor(private readonly loansService: LoansService) {}

  async handle(network: Network, contract: string, txs: TxResponse[]): Promise<void> {
    // A loan is read once, however many transactions it was in
    const loans = new Map<string, { borrower: string; loanId: number; offerIds: Set<string> }>();
    for (const event of txs.flatMap(tx => contractEvents(tx, contract))) {
      const { borrower, global_offer_id: offerId } = event;
      const loanId = parseInt(event.loan_id);
      if (!borrower || isNaN(loanId)) continue;
      const key = `${borrower}/${loanId}`;
      if (!loans.has(key)) loans.set(key, { borrower, loanId, offerIds: new Set() });
      if (offerId) loans.get(key).offerIds.add(offerId);
    }

    await pMap(
      loans.values(),
      ({ borrower, loanId, offerIds }) =>
        this.loansService
          .updateLoanAndOffers(network, borrower, loanId, [...offerIds])
          .catch(ignoreNotFound),
      { concurrency: HANDLER_CONCURRENCY, stopOnError: false },
    );
  }
}
