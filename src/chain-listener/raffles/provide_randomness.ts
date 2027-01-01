import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { Raffle } from "../../raffles/entities/raffle.entity";
import { Repository } from "typeorm";
import { InjectRepository } from "@nestjs/typeorm";
import { HttpCachingChain, HttpChainClient, fetchBeacon, ChainedBeacon } from "./beacon";
import { contracts } from "../../utils/blockchain/chains";
import { Network } from "../../utils/blockchain/dto/network.dto";
import { SignerService } from "../../utils/blockchain/signer.service";
import { RafflesService } from "../../raffles/raffles.service";

@Injectable()
export class RandomnessProviderService {
  private readonly logger = new Logger(RandomnessProviderService.name);
  private isRunning = false;

  constructor(
    @InjectRepository(Raffle) private rafflesRepository: Repository<Raffle>,
    private readonly rafflesService: RafflesService,
    private readonly signer: SignerService,
  ) {}

  async getBeacon(): Promise<ChainedBeacon> {
    const chainHash = "8990e7a9aaed2ffed73dbd7092123d6f289930540d7651336225dc172e51b2ce"; // (hex encoded)
    const publicKey =
      "868f005eb8e6e4ca0a47c8a77ceaa5309a47978a7c71bc5cce96366b5d7a569937c529eeda66c7293784a9402801af31"; // (hex encoded)

    const options = {
      disableBeaconVerification: false, // `true` disables checking of signatures on beacons - faster but insecure!!!
      noCache: true, // `true` disables caching when retrieving beacons for some providers
      chainVerificationParams: { chainHash, publicKey }, // these are optional, but recommended! They are compared for parity against the `/info` output of a given node
    };

    // if you want to connect to a single chain to grab the latest beacon you can simply do the following
    const chain = new HttpCachingChain("https://api.drand.sh", options);
    const client = new HttpChainClient(chain, options);
    return fetchBeacon(client);
  }

  @Cron(CronExpression.EVERY_10_SECONDS)
  async provideRandomness() {
    // A transaction may take longer than that, and sending it again would only cost fees
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      // 1. We query all raffles with a closed status and no randomness in the database
      const closedRaffles: { raffle_id: number; network: Network }[] = await this.rafflesRepository
        .createQueryBuilder("raffle")
        .select("raffle.raffle_id, raffle.network ")
        .where("state = 'closed' AND randomness_owner IS NULL")
        .innerJoin("raffle.participants", "participants")
        .distinct(true)
        .getRawMany();

      const networks = Object.values(Network).filter(
        network =>
          this.signer.hasWallet(network) && closedRaffles.some(raffle => raffle.network == network),
      );
      if (!networks.length) return;

      // 2. We look for the latests randomness
      const beacon = await this.getBeacon();
      await Promise.all(
        networks.map(network => {
          const raffles = closedRaffles.filter(raffle => raffle.network == network);
          return this.sendRandomness(
            network,
            raffles.map(raffle => raffle.raffle_id),
            beacon,
          );
        }),
      );
    } finally {
      this.isRunning = false;
    }
  }

  private async sendRandomness(network: Network, raffleIds: number[], beacon: ChainedBeacon) {
    const randomness = {
      round: beacon.round,
      signature: Buffer.from(beacon.signature, "hex").toString("base64"),
      previous_signature: Buffer.from(beacon.previous_signature, "hex").toString("base64"),
    };
    try {
      const txHash = await this.signer.execute(
        network,
        contracts[network].raffle,
        raffleIds.map(id => ({ update_randomness: { raffle_id: id, randomness } })),
      );
      this.logger.log(`Posted randomness for raffles ${raffleIds.join()} on ${network}: ${txHash}`);
    } catch (error) {
      this.logger.error(`Couldn't post randomness on ${network}: ${error.message}`);
    }

    // Either way the raffles may have changed on chain. Until we know, they'd look like they still need it
    const updates = await Promise.allSettled(
      raffleIds.map(id => this.rafflesService.updateRaffleAndParticipants(network, id)),
    );
    for (const update of updates) {
      if (update.status === "rejected") this.logger.error(update.reason);
    }
  }
}
