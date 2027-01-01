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
    let chain = Array.from({ length: total }, (_, i) => ({ txhash: `tx${i}` } as TxResponse));
    const redis = {
      smismember: async (_: string, hashes: string[]) => hashes.map(h => (done.has(h) ? 1 : 0)),
      sadd: async (_: string, hashes: string[]) => hashes.forEach(hash => done.add(hash)),
    };
    const lcd = {
      txs: jest.fn(async (_network: string, _event: string, page: number, order: string) => {
        // As nodes do
        const lastPage = Math.max(1, Math.ceil(chain.length / 100));
        if (page > lastPage) throw new Error(`page should be within [1, ${lastPage}] range`);
        const txs = order === "newestFirst" ? [...chain].reverse() : chain;
        return { txs: txs.slice((page - 1) * 100, page * 100), total: chain.length };
      }),
    };
    const feed = new TxFeedService(redis as any, lcd as any);
    const handled: string[] = [];
    const handle = jest.fn(async (txs: TxResponse[]) => {
      handled.push(...txs.map(tx => tx.txhash));
    });
    return {
      lcd,
      handle,
      handled,
      run: () => feed.processNew(Network.mainnet, "event", "set", handle),
      add: (...hashes: string[]) => chain.push(...hashes.map(h => ({ txhash: h } as TxResponse))),
      forgetOldest: (count: number) => (chain = chain.slice(count)),
    };
  };
  const names = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => `tx${from + i}`);

  it.each([0, 1, 99, 100, 101, 200, 1000, 2350])("does %i transactions once, in order", async n => {
    const { handled, run, add } = make(n);
    await run();
    expect(handled).toEqual(names(0, n));
    await run();
    expect(handled).toHaveLength(n);
    add("new1", "new2");
    await run();
    expect(handled.slice(n)).toEqual(["new1", "new2"]);
  });

  it("only needs one query when there is little news", async () => {
    const { lcd, run, add } = make(2350);
    await run();
    lcd.txs.mockClear();
    add("new");
    await run();
    expect(lcd.txs).toHaveBeenCalledTimes(1);
  });

  it("isn't lost when the node forgets old transactions", async () => {
    const { handled, run, add, forgetOldest } = make(450);
    await run();
    add(...names(450, 800));
    forgetOldest(430);
    await run();
    expect(handled).toEqual(names(0, 800));
    forgetOldest(370);
    add("tx800");
    await run();
    expect(handled).toEqual(names(0, 801));
  });

  it("gives a batch again if it failed", async () => {
    const { handle, handled, run } = make(1500);
    handle.mockRejectedValueOnce(new Error("no database"));
    await expect(run()).rejects.toThrow("no database");
    await run();
    expect(handled).toEqual(names(0, 1500));
  });
});
