import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import * as pMap from "p-map";
import { Repository } from "typeorm";
import { Loan, LoanNotification, LoanNotificationType } from "../../loans/entities/loan.entity";
import { Offer } from "../../loans/entities/offer.entity";
import { UtilsService } from "../../utils-api/utils.service";
import { Network } from "../../utils/blockchain/dto/network.dto";
import { ContractEvent, contractEvents, TxResponse } from "../../utils/lcd/tx-events";
import { HANDLER_CONCURRENCY, TxHandler } from "../tx-handler";

interface Recipient {
  user: string;
  globalOfferId: string;
  notificationType: LoanNotificationType;
}

/** Notifies the users that the transactions concern. */
@Injectable()
export class LoanNotificationChangesService implements TxHandler {
  constructor(
    @InjectRepository(LoanNotification)
    private notificationRepository: Repository<LoanNotification>,
    @InjectRepository(Loan) private loansRepository: Repository<Loan>,
    @InjectRepository(Offer) private offersRepository: Repository<Offer>,
    private readonly utilsService: UtilsService,
  ) {}

  async handle(network: Network, contract: string, txs: TxResponse[]): Promise<void> {
    const events = txs.flatMap(tx => contractEvents(tx, contract).map(event => ({ tx, event })));
    const notifications = await pMap(
      events,
      ({ tx, event }) => this.createNotifications(network, tx, event),
      { concurrency: HANDLER_CONCURRENCY },
    );
    const newNotifications = notifications.flat();
    if (!newNotifications.length) return;
    await this.notificationRepository
      .createQueryBuilder()
      .insert()
      .values(newNotifications)
      // A user has at most one unread notification of each type per loan
      .orIgnore()
      .execute();
  }

  private async createNotifications(
    network: Network,
    tx: TxResponse,
    event: ContractEvent,
  ): Promise<Partial<LoanNotification>[]> {
    const { borrower } = event;
    const loanId = parseInt(event.loan_id);
    const recipients = await this.findRecipients(network, event);
    if (!recipients.length) return [];

    const loan = await this.loansRepository.findOneBy({ network, borrower, loanId });
    if (!loan) return [];
    const notificationPreview = await this.utilsService.notificationPreview(
      network,
      JSON.parse(loan.loanPreview),
    );
    return recipients.map(recipient => ({
      network,
      time: tx.timestamp,
      borrower,
      loanId,
      notificationPreview,
      ...recipient,
    }));
  }

  private async findRecipients(network: Network, event: ContractEvent): Promise<Recipient[]> {
    const { borrower, lender, global_offer_id: globalOfferId } = event;
    const loanId = parseInt(event.loan_id);
    switch (event.action) {
      // If there is a new offer, we notify the owner of the loan
      case "make_offer":
        return [{ user: borrower, globalOfferId, notificationType: LoanNotificationType.newOffer }];
      // If an offer was refused, we notify the owner of the offer
      case "refuse_offer":
        return [
          { user: lender, globalOfferId, notificationType: LoanNotificationType.refuseOffer },
        ];
      case "start_loan": {
        // Either the borrower accepted an offer, or a lender accepted the terms of the loan
        const isOfferAccepted = event.action_type == "accept_offer";
        // But we also notify all the other potential lenders that their offer is cancelled
        const lenders = await this.findLenders(
          network,
          borrower,
          loanId,
          LoanNotificationType.otherOfferAccepted,
        );
        return [
          {
            user: isOfferAccepted ? lender : borrower,
            globalOfferId,
            notificationType: isOfferAccepted
              ? LoanNotificationType.offerAccepted
              : LoanNotificationType.loanAccepted,
          },
          ...lenders.filter(other => other.globalOfferId != globalOfferId),
        ];
      }
      // If a loan was cancelled, we notify the owner of all the offers
      case "withdraw_collateral":
        return this.findLenders(network, borrower, loanId, LoanNotificationType.loanCancelled);
      default:
        return [];
    }
  }

  private async findLenders(
    network: Network,
    borrower: string,
    loanId: number,
    notificationType: LoanNotificationType,
  ): Promise<Recipient[]> {
    const offers = await this.offersRepository.find({
      where: { network, loan: { borrower, loanId } },
    });
    return offers.map(({ lender, globalOfferId }) => ({
      user: lender,
      globalOfferId,
      notificationType,
    }));
  }
}
