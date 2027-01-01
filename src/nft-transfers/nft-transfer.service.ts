import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { UtilsService } from "../utils-api/utils.service";
import { Network } from "../utils/blockchain/dto/network.dto";
import { Coalescer } from "../utils/concurrency";
import { nftTransferAPIConfig } from "../utils/configuration";
import { LcdService } from "../utils/lcd/lcd.service";
import { TxResponse, wasmAttributes } from "../utils/lcd/tx-events";
import { TxFeedService } from "../utils/lcd/tx-feed.service";
import { NFTTransferResponse } from "./dto/get-nft-transfer.dto";
import { NFTTransfer, NFTTransferTransaction } from "./entities/nft-transfer.entity";

const TRANSFERS_EVENT = "wasm.action='transfer_nft'";
/** What the contracts emit for a transfer, in this order */
const TRANSFER_KEYS = ["_contract_address", "action", "sender", "recipient", "token_id"];

@Injectable()
export class NftTransferService {
  private readonly logger = new Logger(NftTransferService.name);
  private readonly updates = new Coalescer<void>();

  constructor(
    @InjectRepository(NFTTransferTransaction)
    private transactionRepository: Repository<NFTTransferTransaction>,
    @Inject(nftTransferAPIConfig.KEY)
    private readonly config: ConfigType<typeof nftTransferAPIConfig>,
    private readonly txFeed: TxFeedService,
    private readonly lcd: LcdService,
    private readonly utilsService: UtilsService,
  ) {}

  /** Starts saving all the transfers that happened since last time. Doesn't wait for the end. */
  update(network: Network): void {
    this.updates
      .run(network, () =>
        this.lcd.inBackground(() =>
          this.txFeed.processNew(network, TRANSFERS_EVENT, this.config.TXHASH_SET_NAME, txs =>
            this.saveTransfers(network, txs),
          ),
        ),
      )
      .catch(error => this.logger.error("Error when updating the NFT transfers", error));
  }

  private async saveTransfers(network: Network, txs: TxResponse[]): Promise<void> {
    const transactions = await Promise.all(
      txs.map(async (tx): Promise<NFTTransferTransaction> => {
        const transfers = await Promise.all(
          findTransfers(tx).map(async ({ contract, sender, recipient, tokenId }) => {
            const token = await this.utilsService.nftTokenInfoFromDB(network, contract, tokenId);
            return Object.assign(new NFTTransfer(), { sender, recipient, cw721Token: token });
          }),
        );
        return {
          id: undefined,
          network,
          blockHeight: Number(tx.height),
          date: new Date(tx.timestamp),
          txHash: tx.txhash,
          memo: tx.tx.body.memo,
          sentAssets: transfers.filter(transfer => transfer.cw721Token),
        };
      }),
    );
    await this.transactionRepository.save(transactions);
    this.logger.log(`Saved ${transactions.length} NFT transfer transactions on ${network}`);
  }

  parseNFTTransferTransactionDBToResponse(tx: NFTTransferTransaction): NFTTransferResponse {
    return {
      id: tx.id,
      network: tx.network,
      blockHeight: tx.blockHeight,
      date: tx.date.toISOString(),
      txHash: tx.txHash,
      memo: tx.memo,
      sentAssets: tx.sentAssets.map(asset => ({
        id: asset.id,
        sender: asset.sender,
        recipient: asset.recipient,
        cw721Token: this.utilsService.parseTokenDBToResponse(asset.cw721Token),
      })),
    };
  }
}

function findTransfers(tx: TxResponse) {
  return wasmAttributes(tx).flatMap(attributes =>
    attributes.flatMap((_, start) => {
      const candidate = attributes.slice(start, start + TRANSFER_KEYS.length);
      if (!TRANSFER_KEYS.every((key, i) => candidate[i]?.key === key)) return [];
      const [contract, action, sender, recipient, tokenId] = candidate.map(({ value }) => value);
      return action === "transfer_nft" ? [{ contract, sender, recipient, tokenId }] : [];
    }),
  );
}
