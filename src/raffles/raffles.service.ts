import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { ValuedCoin, ValuedCW20Coin } from "../utils-api/entities/nft-info.entity";
import { UtilsService } from "../utils-api/utils.service";
import { orNotFound } from "../utils/blockchain/chainAnswer";
import { Network } from "../utils/blockchain/dto/network.dto";
import { BlockChainRaffleResponse } from "../utils/blockchain/dto/raffle-info.dto";
import { BlockchainRaffleQuery } from "../utils/blockchain/raffleQuery";
import { Coalescer, Throttled } from "../utils/concurrency";
import { formatNiceLuna } from "../utils/js/parseCoin";
import { FavoriteList } from "../utils/nest/favorites";
import { RaffleInfoResponse, RaffleResponse, TicketPrice } from "./dto/getRaffles.dto";
import {
  NotificationStatus,
  Participant,
  Raffle,
  RaffleFavorite,
  RaffleNotification,
} from "./entities/raffle.entity";

/** How late the state of a raffle may change after one of its deadlines */
const STATES_MAX_AGE_MS = 1_000;

@Injectable()
export class RafflesService {
  private readonly raffleUpdates = new Coalescer<Raffle>();
  private readonly stateUpdate = new Throttled(STATES_MAX_AGE_MS, () => this.updateStates());
  private readonly favorites: FavoriteList<"raffles", Raffle>;

  constructor(
    @InjectRepository(Raffle) private rafflesRepository: Repository<Raffle>,
    @InjectRepository(Participant) private participantRepository: Repository<Participant>,
    @InjectRepository(RaffleNotification)
    private notificationRepository: Repository<RaffleNotification>,
    @InjectRepository(RaffleFavorite) favoriteRepository: Repository<RaffleFavorite>,
    private readonly utilsService: UtilsService,
    private readonly raffleQuery: BlockchainRaffleQuery,
  ) {
    this.favorites = new FavoriteList(favoriteRepository, rafflesRepository, "raffles");
  }

  /** Moves on the raffles that reached a deadline, which no transaction tells us about. */
  ensureStatesAreCurrent(): Promise<void> {
    return this.stateUpdate.run();
  }

  private async updateStates(): Promise<void> {
    await this.rafflesRepository.query(`
        UPDATE raffle
        SET state = 'started'
        WHERE NOW() > raffle_start_date
        AND state = 'created'
      `);

    await this.rafflesRepository.query(`
        UPDATE raffle
        SET state = 'closed'
        WHERE NOW() > DATE_ADD(raffle_start_date, INTERVAL raffle_duration second)
        AND state = 'started'
      `);

    await this.rafflesRepository.query(`
        UPDATE raffle
        SET state = 'finished'
        WHERE NOW() > DATE_ADD(DATE_ADD(raffle_start_date, INTERVAL raffle_duration second), INTERVAL raffle_timeout second)
        AND state = 'closed'
        AND randomness_owner IS NOT NULL
      `);
  }

  updateRaffleAndParticipants(network: Network, raffleId: number): Promise<Raffle> {
    return this.raffleUpdates.run(`${network}/${raffleId}`, async () => {
      const [savedRaffle, distantRaffle] = await Promise.all([
        this.rafflesRepository.findOne({
          relations: { participants: true, coinTicketPrice: true, cw20TicketPrice: true },
          where: { raffleId, network },
        }),
        orNotFound(this.raffleQuery.getRaffleInfo(network, raffleId), "Raffle Not Found"),
      ]);
      const raffle = await this.mapDistantRaffleToDB(network, distantRaffle, savedRaffle);
      await this.rafflesRepository.save(raffle);
      raffle.participants = await this.updateParticipants(raffle, savedRaffle?.participants ?? []);
      return raffle;
    });
  }

  async getRaffleById(network: Network, raffleId: number): Promise<RaffleResponse> {
    const raffleDBObject = await this.updateRaffleAndParticipants(network, raffleId);
    return this.parseRaffleDBToResponse(network, raffleDBObject);
  }

  /** Counts the tickets bought since `participants` were saved. */
  private async updateParticipants(
    raffle: Raffle,
    participants: Participant[],
  ): Promise<Participant[]> {
    const knownTickets = participants.reduce((total, p) => total + p.ticketNumber, 0);
    const newOwners = await this.raffleQuery.getTicketOwners(
      raffle.network,
      raffle.raffleId,
      knownTickets,
      raffle.numberOfTickets,
    );
    if (!newOwners.length) return participants;

    const byUser = new Map(participants.map(p => [p.user, p]));
    const changed = new Set<Participant>();
    const updatedAt = new Date();
    for (const user of newOwners) {
      let participant = byUser.get(user);
      if (!participant) {
        participant = Object.assign(new Participant(), {
          raffleId: raffle.id,
          user,
          ticketNumber: 0,
        });
        byUser.set(user, participant);
      }
      participant.ticketNumber++;
      participant.updatedAt = updatedAt;
      changed.add(participant);
    }
    await this.participantRepository.save([...changed], { chunk: 500 });
    return [...byUser.values()];
  }

  /** Takes the place of `savedRaffle`, if there is one. */
  private async mapDistantRaffleToDB(
    network: Network,
    { raffleId, raffleState, raffleInfo }: BlockChainRaffleResponse,
    savedRaffle?: Raffle,
  ): Promise<Raffle> {
    const { coin, cw20Coin } = raffleInfo.raffleTicketPrice;
    const options = raffleInfo.raffleOptions;

    let cw20TicketPrice: ValuedCW20Coin = null;
    if (cw20Coin) {
      cw20TicketPrice = new ValuedCW20Coin();
      cw20TicketPrice.id = savedRaffle?.cw20TicketPrice?.id;
      cw20TicketPrice.amount = cw20Coin.amount;
      cw20TicketPrice.cw20Coin = await this.utilsService.CW20CoinInfo(network, cw20Coin.address);
    }

    let coinTicketPrice: ValuedCoin = null;
    if (coin) {
      coinTicketPrice = new ValuedCoin();
      coinTicketPrice.id = savedRaffle?.coinTicketPrice?.id;
      coinTicketPrice.amount = coin.amount;
      coinTicketPrice.denom = coin.denom;
      coinTicketPrice.network = network;
    }

    const tokens = await Promise.all(
      raffleInfo.assets
        .filter(asset => asset.cw721Coin)
        .map(({ cw721Coin: { address, tokenId } }) =>
          this.utilsService.nftTokenInfoFromDB(network, address, tokenId),
        ),
    );

    return {
      id: savedRaffle?.id,
      network,
      raffleId,
      owner: raffleInfo.owner,
      state: raffleState,
      // A token that can't be found anywhere has no row to refer to
      cw721Assets: tokens.filter(token => token),
      cw1155Assets: raffleInfo.assets.filter(asset => asset.cw1155Coin),
      cw20TicketPrice,
      coinTicketPrice,
      numberOfTickets: raffleInfo.numberOfTickets,
      winner: raffleInfo.winner,
      randomnessOwner: raffleInfo.randomness?.randomnessOwner,
      raffleStartDate: new Date(options.raffleStartTimestamp / 1000000),
      raffleDuration: options.raffleDuration,
      raffleTimeout: options.raffleTimeout,
      comment: options.comment,
      maxParticipantNumber: options.maxParticipantNumber,
      maxTicketPerAddress: options.maxTicketPerAddress,
      rafflePreview: raffleInfo.assets[options.rafflePreview],
      // Left out of the save: these are updated on their own
      participants: undefined,
      raffleFavorites: undefined,
    };
  }

  async parseRaffleDBToResponse(network: Network, raffle: Raffle): Promise<RaffleResponse> {
    let raffleTicketPrice: TicketPrice;
    if (raffle.cw20TicketPrice) {
      raffleTicketPrice = {
        cw20Coin: {
          currency: raffle.cw20TicketPrice.cw20Coin?.coinAddress,
          amount: raffle.cw20TicketPrice.amount,
        },
      };
    } else if (raffle.coinTicketPrice) {
      if (raffle.coinTicketPrice.denom == "uluna") {
        raffleTicketPrice = {
          coin: formatNiceLuna(raffle.coinTicketPrice.amount),
        };
      } else
        raffleTicketPrice = {
          coin: {
            currency: raffle.coinTicketPrice.denom,
            amount: raffle.coinTicketPrice.amount,
          },
        };
    } else {
      raffleTicketPrice = {};
    }

    const raffleInfo: RaffleInfoResponse = {
      id: raffle.id,
      owner: raffle.owner,
      allAssociatedAssets: (raffle.cw721Assets ?? [])
        .map(asset => {
          return {
            cw721Coin: this.utilsService.parseTokenDBToResponse(asset),
          };
        })
        .concat(raffle.cw1155Assets ?? []),
      raffleTicketPrice,
      numberOfTickets: raffle.numberOfTickets,
      randomnessOwner: raffle.randomnessOwner,
      winner: raffle.winner,
      state: raffle.state,
      raffleOptions: {
        raffleStartDate: raffle.raffleStartDate.toISOString(),
        raffleDuration: raffle.raffleDuration,
        raffleEndDate: raffle.raffleEndDate?.toISOString(),
        raffleTimeout: raffle.raffleTimeout,
        comment: raffle.comment,
        maxParticipantNumber: raffle.maxParticipantNumber,
        maxTicketPerAddress: raffle.maxTicketPerAddress,
        rafflePreview: await this.utilsService.addPreviewInfo(network, raffle.rafflePreview),
      },
    };

    // We parse the raffleInfo :
    return {
      network,
      raffleId: raffle.raffleId,
      id: raffle.id,
      participants: raffle.participants,
      raffleInfo,
    };
  }

  async readNotifications(network: Network, user: string) {
    await this.notificationRepository
      .createQueryBuilder()
      .update(RaffleNotification)
      .set({ status: NotificationStatus.read })
      .where("network = :network", { network })
      .andWhere("user = :user", { user })
      .execute();
  }

  addFavoriteRaffle(network: Network, user: string, raffleId: number[]) {
    return this.favorites.add(network, user, { raffleId: In(raffleId) });
  }

  setFavoriteRaffle(network: Network, user: string, raffleId: number[]) {
    return this.favorites.set(network, user, { raffleId: In(raffleId) });
  }

  removeFavoriteRaffle(network: Network, user: string, raffleId: number[]) {
    return this.favorites.remove(network, user, raffle => raffleId.includes(raffle.raffleId));
  }
}
