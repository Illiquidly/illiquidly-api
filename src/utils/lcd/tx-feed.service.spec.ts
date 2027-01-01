import { Network } from "../blockchain/dto/network.dto";
import { contractEvents, TxResponse } from "./tx-events";
import { TxFeedService } from "./tx-feed.service";

const makeTx = (attributes: [string, string][], inLogs = true): TxResponse => {
  const events = [
    { type: "message", attributes: [] },
    { type: "wasm", attributes: attributes.map(([key, value]) => ({ key, value })) },
  ];
  return {
    txhash: "hash",
    height: "1",
    timestamp: "",
    tx: { body: { memo: "" } },
    ...(inLogs ? { logs: [{ events }] } : { logs: [], events }),
  };
};

describe("contractEvents", () => {
  const attributes: [string, string][] = [
    ["_contract_address", "p2p"],
    ["trade_id", "1"],
    ["_contract_address", "nft"],
    ["trade_id", "99"],
    ["_contract_address", "p2p"],
    ["trade_id", "2"],
    ["counter_id", "5"],
  ];

  it.each([true, false])("separates merged events (in the logs: %s)", inLogs => {
    expect(contractEvents(makeTx(attributes, inLogs), "p2p")).toEqual([
      { trade_id: "1" },
      { trade_id: "2", counter_id: "5" },
    ]);
  });
});

describe("TxFeedService", () => {
  const make = (total: number) => {
    const done = new Set<string>();
    const chain = Array.from({ length: total }, (_, i) => ({ txhash: `tx${i}` } as TxResponse));
    const redis = {
      scard: async () => done.size,
      smismember: async (_: string, hashes: string[]) => hashes.map(h => (done.has(h) ? 1 : 0)),
      sadd: async (_: string, hashes: string[]) => hashes.forEach(hash => done.add(hash)),
    };
    const lcd = {
      txs: jest.fn(async (_network: string, _event: string, page: number) =>
        chain.slice((page - 1) * 100, page * 100),
      ),
    };
    const feed = new TxFeedService(redis as any, lcd as any);
    const handled: string[] = [];
    const handle = jest.fn(async (txs: TxResponse[]) => {
      handled.push(...txs.map(tx => tx.txhash));
    });
    const run = () => feed.processNew(Network.mainnet, "event", "set", handle);
    return { chain, lcd, handle, handled, run };
  };

  it("goes through every page once, in order, and resumes in the middle of one", async () => {
    const { chain, handled, run } = make(1250);
    await run();
    expect(handled).toEqual(chain.map(tx => tx.txhash));
    chain.push({ txhash: "new" } as TxResponse);
    await run();
    expect(handled).toHaveLength(1251);
    expect(handled[1250]).toBe("new");
  });

  it("gives a batch again if it failed", async () => {
    const { handle, handled, run } = make(30);
    handle.mockRejectedValueOnce(new Error("no database"));
    await expect(run()).rejects.toThrow("no database");
    await run();
    expect(handled).toHaveLength(30);
  });
});
