import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Asset, AssetResponse, RawCoin } from "../utils-api/dto/nft.dto";
import { ValuedCoin, ValuedCW20Coin } from "../utils-api/entities/nft-info.entity";
import { UtilsService } from "../utils-api/utils.service";
import { ignoreNotFound, orNotFound } from "../utils/blockchain/chainAnswer";
import { Network } from "../utils/blockchain/dto/network.dto";
import { BlockChainTradeInfo } from "../utils/blockchain/dto/trade-info.dto";
import { BlockchainTradeQuery } from "../utils/blockchain/p2pTradeQuery";
import { Coalescer, settleAll } from "../utils/concurrency";
import { formatNiceLuna } from "../utils/js/parseCoin";
import { CounterTradeResponse, TradeInfoResponse, TradeResponse } from "./dto/getTrades.dto";
import { CounterTrade, Trade, TradeInfoORM } from "./entities/trade.entity";

/** What an update can reuse of the trade info that it replaces */
const TRADE_INFO_COINS = { coinAssets: true, cw20Assets: true };

@Injectable()
export class TradesService {
  private readonly tradeUpdates = new Coalescer<Trade>();
  private readonly counterTradeUpdates = new Coalescer<CounterTrade>();

  constructor(
    @InjectRepository(Trade) private tradesRepository: Repository<Trade>,
    @InjectRepository(CounterTrade) private counterTradesRepository: Repository<CounterTrade>,
    @InjectRepository(ValuedCoin) private coinRepository: Repository<ValuedCoin>,
    @InjectRepository(ValuedCW20Coin) private cw20Repository: Repository<ValuedCW20Coin>,
    private readonly utilsService: UtilsService,
    private readonly tradeQuery: BlockchainTradeQuery,
  ) {}

  // When updating a trade directly from the Blockchain, you want to update their tradeInfo only
  updateTrade(network: Network, tradeId: number): Promise<Trade> {
    return this.tradeUpdates.run(`${network}/${tradeId}`, async () => {
      // We query the brand new on-chain info
      const [savedTrade, distantTradeInfo] = await Promise.all([
        this.tradesRepository.findOne({
          relations: { tradeInfo: TRADE_INFO_COINS, counterTrades: true },
          where: { tradeId, network },
        }),
        orNotFound(this.tradeQuery.getTradeInfo(network, tradeId), "Trade Not Found"),
      ]);
      const [tradeInfo, nftsWanted] = await Promise.all([
        this.mapDistantTradeToDB(network, distantTradeInfo, savedTrade?.tradeInfo),
        Promise.all(
          distantTradeInfo.additionalInfo.nftsWanted.map(address =>
            this.utilsService.collectionInfo(network, address),
          ),
        ),
      ]);

      // We save it in place, and leave the counter trades alone
      const trade = { id: savedTrade?.id, network, tradeId, tradeInfo, nftsWanted } as Trade;
      await this.tradesRepository.save(trade);
      await this.removeReplacedCoins(savedTrade?.tradeInfo, tradeInfo);
      trade.counterTrades = savedTrade?.counterTrades ?? [];
      return trade;
    });
  }

  /** Updates a trade and its counter trades, including those that aren't in the database yet. */
  async updateTradeAndCounterTrades(
    network: Network,
    tradeId: number,
    newCounterTradeIds: number[] = [],
  ): Promise<void> {
    const { counterTrades } = await this.updateTrade(network, tradeId);
    const ids = new Set([...newCounterTradeIds, ...counterTrades.map(c => c.counterTradeId)]);
    await settleAll(
      [...ids].map(id => this.updateCounterTrade(network, tradeId, id).catch(ignoreNotFound)),
    );
  }

  updateCounterTrade(
    network: Network,
    tradeId: number,
    counterTradeId: number,
  ): Promise<CounterTrade> {
    return this.counterTradeUpdates.run(`${network}/${tradeId}/${counterTradeId}`, async () => {
      const [savedCounterTrade, distantInfo] = await Promise.all([
        this.counterTradesRepository.findOne({
          relations: { tradeInfo: TRADE_INFO_COINS, trade: true },
          where: { network, trade: { tradeId }, counterTradeId },
        }),
        orNotFound(
          this.tradeQuery.getCounterTradeInfo(network, tradeId, counterTradeId),
          "Counter Trade Not Found",
        ),
      ]);

      const counterTrade: CounterTrade = {
        id: savedCounterTrade?.id,
        network,
        counterTradeId,
        tradeInfo: await this.mapDistantTradeToDB(
          network,
          distantInfo,
          savedCounterTrade?.tradeInfo,
        ),
        // If the trade is not in the database, we have to look else-where
        trade:
          savedCounterTrade?.trade ??
          (await this.tradesRepository.findOneBy({ network, tradeId })) ??
          (await this.updateTrade(network, tradeId)),
      };
      await this.counterTradesRepository.save(counterTrade);
      await this.removeReplacedCoins(savedCounterTrade?.tradeInfo, counterTrade.tradeInfo);
      return counterTrade;
    });
  }

  async getTradeById(network: Network, tradeId: number): Promise<TradeResponse> {
    const tradeDBObject = await this.updateTrade(network, tradeId);
    return this.parseTradeDBToResponse(network, tradeDBObject);
  }

  async getCounterTradeById(
    network: Network,
    tradeId: number,
    counterTradeId: number,
  ): Promise<CounterTradeResponse> {
    const counterTradeDBObject = await this.updateCounterTrade(network, tradeId, counterTradeId);
    return this.parseCounterTradeDBToResponse(network, counterTradeDBObject);
  }

  /** Takes the place of `savedInfo`, if there is one. */
  private async mapDistantTradeToDB(
    network: Network,
    tradeInfo: BlockChainTradeInfo,
    savedInfo?: TradeInfoORM,
  ): Promise<TradeInfoORM> {
    const { additionalInfo } = tradeInfo;
    const assets = tradeInfo.associatedAssets;

    const tradeInfoORM = new TradeInfoORM();
    tradeInfoORM.id = savedInfo?.id;
    tradeInfoORM.owner = tradeInfo.owner;
    tradeInfoORM.time = toDate(additionalInfo.time);
    tradeInfoORM.lastCounterId = tradeInfo.lastCounterId ?? null;
    tradeInfoORM.ownerComment = additionalInfo.ownerComment?.comment ?? null;
    tradeInfoORM.ownerCommentTime = toDate(additionalInfo.ownerComment?.time);
    tradeInfoORM.traderComment = additionalInfo.traderComment?.comment ?? null;
    tradeInfoORM.traderCommentTime = toDate(additionalInfo.traderComment?.time);
    tradeInfoORM.state = tradeInfo.state;
    tradeInfoORM.acceptedCounterTradeId = tradeInfo.acceptedInfo?.counterId ?? null;
    tradeInfoORM.assetsWithdrawn = tradeInfo.assetsWithdrawn;
    tradeInfoORM.cw1155Assets = JSON.stringify(assets.filter((asset: Asset) => asset.cw1155Coin));
    tradeInfoORM.whitelistedUsers = JSON.stringify(tradeInfo.whitelistedUsers);
    tradeInfoORM.tokensWanted = JSON.stringify(additionalInfo.tokensWanted);
    tradeInfoORM.tradePreview = JSON.stringify(additionalInfo.tradePreview);

    // Coins that didn't change keep their row
    const savedCoins = [...(savedInfo?.coinAssets ?? [])];
    tradeInfoORM.coinAssets = assets
      .filter(asset => asset.coin)
      .map(({ coin: { amount, denom } }) => {
        const index = savedCoins.findIndex(c => c.amount === amount && c.denom === denom);
        if (index >= 0) return savedCoins.splice(index, 1)[0];
        return Object.assign(new ValuedCoin(), { id: null, amount, denom, network });
      });
    const savedCw20Coins = [...(savedInfo?.cw20Assets ?? [])];
    const savedTokens = assets
      .filter(asset => asset.cw721Coin)
      .map(({ cw721Coin: { address, tokenId } }) =>
        this.utilsService.nftTokenInfoFromDB(network, address, tokenId),
      );
    const cw20Coins = assets
      .filter(asset => asset.cw20Coin)
      .map(async ({ cw20Coin: { amount, address } }) => {
        const cw20Coin = await this.utilsService.CW20CoinInfo(network, address);
        const index = savedCw20Coins.findIndex(
          c => c.amount === amount && c.cw20Coin?.id === cw20Coin?.id,
        );
        if (index >= 0) return savedCw20Coins.splice(index, 1)[0];
        return Object.assign(new ValuedCW20Coin(), { id: null, amount, cw20Coin });
      });
    // A token that can't be found anywhere has no row to refer to
    tradeInfoORM.cw721Assets = (await Promise.all(savedTokens)).filter(token => token);
    tradeInfoORM.cw20Assets = await Promise.all(cw20Coins);
    return tradeInfoORM;
  }

  /** Deletes the coins that an update left without trade. */
  private async removeReplacedCoins(before: TradeInfoORM | undefined, after: TradeInfoORM) {
    if (!before) return;
    const isReplaced = (kept: { id: number }[]) => (coin: { id: number }) =>
      !kept.some(({ id }) => id === coin.id);
    const coins = before.coinAssets.filter(isReplaced(after.coinAssets));
    const cw20Coins = before.cw20Assets.filter(isReplaced(after.cw20Assets));
    if (coins.length) await this.coinRepository.remove(coins);
    if (cw20Coins.length) await this.cw20Repository.remove(cw20Coins);
  }

  async parseTradeDBToResponse(network: Network, trade: Trade): Promise<TradeResponse> {
    const tradeInfo: TradeInfoResponse = await this.parseTradeDBToResponseInfo(
      network,
      trade.tradeInfo,
    );
    const nftsWanted = trade.nftsWanted;
    tradeInfo.additionalInfo.nftsWanted = nftsWanted;
    tradeInfo.additionalInfo.lookingFor = (tradeInfo.additionalInfo.tokensWanted ?? []).map(token =>
      coinToRawCoin(token),
    );
    tradeInfo.additionalInfo.lookingFor = tradeInfo.additionalInfo.lookingFor.concat(nftsWanted);

    // We parse the tradeInfo :
    return {
      network,
      tradeId: trade.tradeId,
      id: trade.id,
      counterTrades: trade.counterTrades,
      tradeInfo: tradeInfo,
    };
  }

  async parseCounterTradeDBToResponse(
    network: Network,
    counterTrade: CounterTrade,
  ): Promise<CounterTradeResponse> {
    const tradeInfo: TradeInfoResponse = await this.parseTradeDBToResponseInfo(
      network,
      counterTrade.tradeInfo,
    );

    return {
      network,
      counterId: counterTrade.counterTradeId,
      id: counterTrade.id,
      trade: counterTrade.trade,
      tradeInfo,
    };
  }

  private async parseTradeDBToResponseInfo(
    network: Network,
    tradeInfo: TradeInfoORM,
  ): Promise<TradeInfoResponse> {
    // We fetch metadata for the associated assets :
    const coins: AssetResponse[] = (tradeInfo.coinAssets ?? []).map(coin => ({
      coin: coin.denom == "uluna" ? { ...coin, amount: formatNiceLuna(coin.amount).amount } : coin,
    }));
    const associatedAssets = coins.concat(
      // Clients get these as they are in the database, unlike the others
      (tradeInfo.cw20Assets ?? []) as any[],
      (tradeInfo.cw721Assets ?? []).map(asset => ({
        cw721Coin: this.utilsService.parseTokenDBToResponse(asset),
      })),
      JSON.parse(tradeInfo.cw1155Assets) ?? [],
    );
    // We don't want all the collections NFTs here, that's a bit heavy
    const tokensWanted = JSON.parse(tradeInfo.tokensWanted);
    const tradePreview = await this.utilsService.parseTokenPreview(network, tradeInfo.tradePreview);

    return {
      acceptedInfo: {
        counterId: tradeInfo.acceptedCounterTradeId,
      },
      assetsWithdrawn: tradeInfo.assetsWithdrawn,
      lastCounterId: tradeInfo.lastCounterId,
      associatedAssets,
      additionalInfo: {
        ownerComment: {
          comment: tradeInfo.ownerComment,
          time: tradeInfo?.ownerCommentTime?.toISOString(),
        },
        time: tradeInfo?.time?.toISOString(),
        tokensWanted,
        tradePreview,
        traderComment: {
          comment: tradeInfo.traderComment,
          time: tradeInfo?.traderCommentTime?.toISOString(),
        },
      },
      owner: tradeInfo.owner,
      state: tradeInfo.state,
      whitelistedUsers: JSON.parse(tradeInfo.whitelistedUsers),
    };
  }
}

export function coinToRawCoin(token: AssetResponse): RawCoin {
  if (token.coin) {
    if (token.coin.denom == "uluna") {
      return formatNiceLuna(token.coin.amount);
    }
    return {
      currency: token.coin.denom,
      amount: token.coin.amount,
    };
  } else {
    return {
      currency: token.cw20Coin.address,
      amount: token.cw20Coin.amount,
    };
  }
}

/** The blockchain gives times in nanoseconds. */
function toDate(time?: string): Date | null {
  return time ? new Date(parseInt(time) / 1000000) : null;
}
