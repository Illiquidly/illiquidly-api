import { Injectable } from "@nestjs/common";
import { LcdService } from "../lcd/lcd.service";
import { contracts } from "./chains";
import { BlockChainCollateralInfo, BlockChainOfferResponse } from "./dto/loan-info.dto";
import { Network } from "./dto/network.dto";
import * as camelCaseObjectDeep from "camelcase-object-deep";

@Injectable()
export class BlockchainLoanQuery {
  constructor(private readonly lcd: LcdService) {}

  async getCollateralInfo(
    network: Network,
    borrower: string,
    loanId: number,
  ): Promise<BlockChainCollateralInfo> {
    return camelCaseObjectDeep(
      await this.lcd.query(network, contracts[network].loan, {
        collateral_info: {
          borrower,
          loan_id: loanId,
        },
      }),
    );
  }

  async getOfferInfo(network: Network, offerId: string): Promise<BlockChainOfferResponse> {
    return camelCaseObjectDeep(
      await this.lcd.query(network, contracts[network].loan, {
        offer_info: {
          global_offer_id: offerId,
        },
      }),
    );
  }
}
