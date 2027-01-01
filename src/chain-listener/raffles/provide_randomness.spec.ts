import { contracts } from "../../utils/blockchain/chains";
import { Network } from "../../utils/blockchain/dto/network.dto";
import { RandomnessProviderService } from "./provide_randomness";

describe("RandomnessProviderService", () => {
  const make = (closedRaffles: { raffle_id: number; network: Network }[]) => {
    const builder: any = { getRawMany: async () => closedRaffles };
    for (const method of ["select", "where", "innerJoin", "distinct"]) {
      builder[method] = () => builder;
    }
    const signer = {
      hasWallet: (network: Network) => network === Network.testnet,
      execute: jest.fn(async (..._args: any[]) => "hash"),
    };
    const raffles = { updateRaffleAndParticipants: jest.fn(async () => undefined) };
    const service = new RandomnessProviderService(
      { createQueryBuilder: () => builder } as any,
      raffles as any,
      signer as any,
    );
    const getBeacon = jest
      .spyOn(service, "getBeacon")
      .mockResolvedValue({ round: 9, randomness: "", signature: "0102", previous_signature: "03" });
    return { service, signer, raffles, getBeacon };
  };
  const testnetRaffles = [
    { raffle_id: 1, network: Network.testnet },
    { raffle_id: 2, network: Network.testnet },
    { raffle_id: 3, network: Network.mainnet }, // Has no wallet here
  ];

  it("sends one transaction for the raffles of a network, then reads them again", async () => {
    const { service, signer, raffles } = make(testnetRaffles);
    await service.provideRandomness();
    const randomness = { round: 9, signature: "AQI=", previous_signature: "Aw==" };
    expect(signer.execute.mock.calls).toEqual([
      [
        Network.testnet,
        contracts.testnet.raffle,
        [1, 2].map(id => ({ update_randomness: { raffle_id: id, randomness } })),
      ],
    ]);
    expect(raffles.updateRaffleAndParticipants.mock.calls).toEqual([
      [Network.testnet, 1],
      [Network.testnet, 2],
    ]);
  });

  it("doesn't send anything again while a transaction is on its way", async () => {
    const { service, signer } = make(testnetRaffles);
    let finish: (hash: string) => void;
    signer.execute.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
    const first = service.provideRandomness();
    await new Promise(resolve => setTimeout(resolve, 10));
    await service.provideRandomness();
    expect(signer.execute).toHaveBeenCalledTimes(1);
    finish("hash");
    await first;
    await service.provideRandomness();
    expect(signer.execute).toHaveBeenCalledTimes(2);
  });

  it("carries on after a failure", async () => {
    const { service, signer, raffles, getBeacon } = make(testnetRaffles);
    signer.execute.mockRejectedValueOnce(new Error("no funds"));
    await service.provideRandomness();
    expect(raffles.updateRaffleAndParticipants).toHaveBeenCalledTimes(2);
    getBeacon.mockRejectedValueOnce(new Error("drand is down"));
    await expect(service.provideRandomness()).rejects.toThrow("drand is down");
    await service.provideRandomness();
    expect(signer.execute).toHaveBeenCalledTimes(2);
  });

  it("doesn't ask for randomness that nobody can send", async () => {
    const { service, getBeacon } = make([testnetRaffles[2]]);
    await service.provideRandomness();
    expect(getBeacon).not.toHaveBeenCalled();
  });
});
