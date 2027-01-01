import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Observable } from "rxjs";
import { mapResult } from "../../utils/crud/map-result";
import { NFTTransferTransaction } from "../entities/nft-transfer.entity";
import { NftTransferService } from "../nft-transfer.service";

@Injectable()
export class NFTTransferResultInterceptor implements NestInterceptor {
  constructor(private readonly nftTransferService: NftTransferService) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<any> {
    return mapResult(next, (tx: NFTTransferTransaction) =>
      this.nftTransferService.parseNFTTransferTransactionDBToResponse(tx),
    );
  }
}
