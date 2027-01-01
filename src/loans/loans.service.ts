import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import big from "big.js";
import { Repository } from "typeorm";
import { coinToRawCoin } from "../trades/trades.service";
import { UtilsService } from "../utils-api/utils.service";
import { ignoreNotFound, orNotFound } from "../utils/blockchain/chainAnswer";
import { BlockChainCollateralInfo, LoanState, Term } from "../utils/blockchain/dto/loan-info.dto";
import { Network } from "../utils/blockchain/dto/network.dto";
import { BlockchainLoanQuery } from "../utils/blockchain/loanQuery";
import { Coalescer, KeyedMutex, settleAll, Throttled } from "../utils/concurrency";
import { formatDecimal } from "../utils/js/parseCoin";
import { LcdService } from "../utils/lcd/lcd.service";
import { FavoriteList } from "../utils/nest/favorites";
import {
  LoanInfoResponse,
  LoanResponse,
  OfferInfoResponse,
  OfferResponse,
  TermsResponse,
} from "./dto/getLoans.dto";
import { Loan, LoanFavorite, LoanNotification, NotificationStatus } from "./entities/loan.entity";
import { Offer } from "./entities/offer.entity";

/** How late the state of a loan may change, on top of the age of the block height */
const STATES_MAX_AGE_MS = 1_000;

@Injectable()
export class LoansService {
  private readonly loanUpdates = new Coalescer<Loan>();
  /** Nothing in the database prevents saving an offer twice. */
  private readonly offerSaves = new KeyedMutex();
  private readonly stateUpdate = new Throttled(STATES_MAX_AGE_MS, () => this.updateStates());
  private readonly favorites: FavoriteList<"loans", Loan>;

  constructor(
    @InjectRepository(Loan) private loansRepository: Repository<Loan>,
    @InjectRepository(Offer) private offerRepository: Repository<Offer>,
    @InjectRepository(LoanNotification)
    private notificationRepository: Repository<LoanNotification>,
    @InjectRepository(LoanFavorite) favoriteRepository: Repository<LoanFavorite>,
    private readonly utilsService: UtilsService,
    private readonly loanQuery: BlockchainLoanQuery,
    private readonly lcd: LcdService,
  ) {
    this.favorites = new FavoriteList(favoriteRepository, loansRepository, "loans");
  }

  /** Updates what changes without a transaction on the loan itself. */
  ensureStatesAreCurrent(): Promise<void> {
    return this.stateUpdate.run();
  }

  private async updateStates(): Promise<void> {
    // We update the terms for loans that have been accepted
    await this.loansRepository.query(`
        UPDATE loan
        INNER JOIN offer ON offer.loan_id = loan.id
        SET loan.terms_duration_in_blocks = offer.terms_duration_in_blocks,
           loan.terms_principle_denom = offer.terms_principle_denom,
           loan.terms_principle_amount = offer.terms_principle_amount,
           loan.terms_interest = offer.terms_interest
        WHERE offer.state = "accepted" AND loan.terms_interest IS NULL
    `);

    // We update the state of loans that are defaulted but have not been changed on the blockchain for now
    const networks = [Network.mainnet, Network.testnet];
    await Promise.all(
      networks.map(async network => {
        const height = await this.lcd.blockHeight(network);
        if (height === undefined) return;
        await this.loansRepository.query(
          `UPDATE loan
           INNER JOIN offer active_offer ON active_offer.id = loan.active_offer_id
           SET loan.state = 'pending_default'
           WHERE loan.state = 'started' AND loan.network = ?
             AND loan.start_block + active_offer.terms_duration_in_blocks < ?`,
          [network, height],
        );
      }),
    );
  }

  // When updating a loan directly from the Blockchain, you want to update their loanInfo only
  updateLoan(network: Network, borrower: string, loanId: number): Promise<Loan> {
    return this.loanUpdates.run(`${network}/${borrower}/${loanId}`, async () => {
      const [savedLoan, collateral, height] = await Promise.all([
        this.loansRepository.findOne({
          relations: { offers: true },
          where: { borrower, loanId, network },
        }),
        orNotFound(this.loanQuery.getCollateralInfo(network, borrower, loanId), "Loan Not Found"),
        this.lcd.blockHeight(network),
      ]);

      const loan = await this.mapDistantLoanToDB(network, borrower, loanId, collateral);
      // We assign the old id to the new object, to save it in place
      loan.id = savedLoan?.id;
      // The active offer refers to the loan, so a new loan has to be saved first
      if (!loan.id) await this.loansRepository.save(loan);

      if (collateral.activeOffer) {
        const offer = await this.fetchOffer(network, collateral.activeOffer);
        loan.activeOffer = await this.saveOffer(offer, loan);
      }
      if (
        loan.state == LoanState.Started &&
        loan.startBlock + loan.activeOffer?.terms?.durationInBlocks < height
      ) {
        loan.state = LoanState.PendingDefault;
      }
      await this.loansRepository.save(loan);

      loan.offers = savedLoan?.offers ?? [];
      return loan;
    });
  }

  /** Updates a loan and its offers, including those that aren't in the database yet. */
  async updateLoanAndOffers(
    network: Network,
    borrower: string,
    loanId: number,
    newOfferIds: string[] = [],
  ): Promise<void> {
    const { offers, activeOffer } = await this.updateLoan(network, borrower, loanId);
    const ids = new Set([...newOfferIds, ...offers.map(offer => offer.globalOfferId)]);
    ids.delete(activeOffer?.globalOfferId); // That one was just updated
    await settleAll([...ids].map(id => this.updateOffer(network, id).catch(ignoreNotFound)));
  }

  async updateOffer(network: Network, globalOfferId: string): Promise<Offer> {
    const offer = await this.fetchOffer(network, globalOfferId);
    const { borrower, loanId } = offer;
    const loan =
      (await this.loansRepository.findOneBy({ network, borrower, loanId })) ??
      // If it was not in the database, we have to look else-where
      (await this.updateLoan(network, borrower, loanId));
    await this.saveOffer(offer, loan);
    return { ...offer, loan };
  }

  async getLoanById(network: Network, borrower: string, loanId: number): Promise<LoanResponse> {
    const loanDBObject = await this.updateLoan(network, borrower, loanId);
    return this.parseLoanDBToResponse(network, loanDBObject);
  }

  async getOfferById(network: Network, globalOfferId: string): Promise<OfferResponse> {
    const offerDBObject = await this.updateOffer(network, globalOfferId);
    return this.parseOfferDBToResponse(network, offerDBObject);
  }

  private async fetchOffer(network: Network, globalOfferId: string): Promise<Offer> {
    const { offerInfo } = await orNotFound(
      this.loanQuery.getOfferInfo(network, globalOfferId),
      "Offer Not Found",
    );
    return {
      id: undefined,
      network,
      globalOfferId,
      borrower: offerInfo.borrower,
      loanId: offerInfo.loanId,
      lender: offerInfo.lender,
      loan: undefined,
      terms: offerInfo.terms,
      state: offerInfo.state,
      listDate: new Date(offerInfo.listDate / 1000000),
      depositedFunds: offerInfo.depositedFunds ?? { amount: null, denom: null },
      comment: offerInfo.comment,
    };
  }

  /** Takes the place of the offer that has the same global id, if there is one. */
  private saveOffer(offer: Offer, loan: Loan): Promise<Offer> {
    const { network, globalOfferId } = offer;
    return this.offerSaves.run(`${network}/${globalOfferId}`, async () => {
      const savedOffer = await this.offerRepository.findOneBy({ network, globalOfferId });
      offer.id = savedOffer?.id;
      // Only its id, as the loan refers to the offer too
      const { id, loanId } = await this.offerRepository.save({ ...offer, loan: { id: loan.id } });
      // `loanId` and `loan` share a column, which ends up with the id of the loan in the database
      return Object.assign(offer, { id, loanId });
    });
  }

  private async mapDistantLoanToDB(
    network: Network,
    borrower: string,
    loanId: number,
    collateral: BlockChainCollateralInfo,
  ): Promise<Loan> {
    const tokens = await Promise.all(
      collateral.associatedAssets
        .filter(asset => asset.cw721Coin)
        .map(({ cw721Coin: { address, tokenId } }) =>
          this.utilsService.nftTokenInfoFromDB(network, address, tokenId),
        ),
    );
    return {
      id: undefined,
      network,
      loanId,
      borrower,
      state: collateral.state,
      // A token that can't be found anywhere has no row to refer to
      cw721Assets: tokens.filter(token => token),
      cw1155Assets: collateral.associatedAssets.filter(asset => asset.cw1155Coin),
      terms: collateral.terms,
      startBlock: collateral.startBlock,
      listDate: new Date(collateral.listDate / 1000000),
      offerAmount: collateral.offerAmount,
      offers: undefined,
      loanFavorites: undefined,
      activeOfferOfferId: collateral.activeOffer,
      comment: collateral.comment,
      loanPreview: JSON.stringify(collateral.loanPreview),
    };
  }

  async parseLoanDBToResponse(network: Network, loan: Loan): Promise<LoanResponse> {
    const loanInfo: LoanInfoResponse = {
      associatedAssets: (loan.cw721Assets ?? [])
        .map(asset => {
          return {
            cw721Coin: this.utilsService.parseTokenDBToResponse(asset),
          };
        })
        .concat(loan.cw1155Assets ?? []),
      listDate: loan.listDate.toISOString(),
      state: loan.state,
      offerAmount: loan.offerAmount,
      activeOffer: loan.activeOffer
        ? this.parseOfferDBToResponse(network, { ...loan.activeOffer, loan: null })
        : null,
      startBlock: loan.startBlock,
      comment: loan.comment,
      loanPreview: await this.utilsService.parseTokenPreview(network, loan.loanPreview),
      terms: loan.terms ? termsToTermsResponse(loan.terms) : undefined,
    };

    // We parse the raffleInfo :
    return {
      network,
      loanId: loan.loanId,
      id: loan.id,
      borrower: loan.borrower,
      offers: loan.offers.map(offer => this.parseOfferDBToResponse(network, offer)),
      loanInfo,
    };
  }

  parseOfferDBToResponse(network: Network, offer: Offer): OfferResponse {
    const offerInfo: OfferInfoResponse = {
      lender: offer.lender,
      terms: termsToTermsResponse(offer.terms),
      state: offer.state,
      listDate: offer.listDate.toISOString(),
      depositedFunds: offer.depositedFunds?.denom ? offer.depositedFunds : null,
      comment: offer.comment,
    };

    return {
      id: offer.id,
      network,
      borrower: offer.borrower,
      loanId: offer.loanId,
      globalOfferId: offer.globalOfferId,
      loan: offer.loan,
      offerInfo,
    };
  }

  async readNotifications(network: Network, user: string) {
    await this.notificationRepository
      .createQueryBuilder()
      .update(LoanNotification)
      .set({ status: NotificationStatus.read })
      .where("network = :network", { network })
      .andWhere("user = :user", { user })
      .execute();
  }

  addFavoriteLoan(network: Network, user: string, borrower: string, loanId: number) {
    return this.favorites.add(network, user, { borrower, loanId });
  }

  removeFavoriteLoan(network: Network, user: string, borrower: string, loanId: number) {
    return this.favorites.remove(
      network,
      user,
      // The id comes from the query string, hence as a string
      loan => loan.borrower == borrower && loan.loanId == loanId,
    );
  }
}

function termsToTermsResponse(terms: Term): TermsResponse {
  return {
    principle: coinToRawCoin({
      coin: terms.principle,
    }),
    interest: formatDecimal(terms.interest),
    totalAmountToRepay: big(terms.principle.amount).plus(terms.interest).toString(),
    interestRate: big(terms.interest).mul(100).div(terms.principle.amount).round(2).toString(),
    durationInBlocks: terms.durationInBlocks,
  };
}
