import "./crud-config";
import { CrudRequest, CrudRequestOptions } from "@rewiko/crud";
import { RequestQueryBuilder, RequestQueryParser } from "@rewiko/crud-request";
import { TypeOrmCrudService } from "@rewiko/crud-typeorm";
import { DataSource } from "typeorm";
import { Trade } from "../../trades/entities/trade.entity";
import { TradesController } from "../../trades/trades.controller";
import { CW721Collection, CW721Token } from "../../utils-api/entities/nft-info.entity";
import { TokenStore } from "../../utils-api/token-store.service";
import { Network } from "../blockchain/dto/network.dto";
import { typeOrmOptions } from "../typeormOptions";
import { PagedCrudService } from "./paged-crud.service";

const database = process.env.TEST_MYSQL_DATABASE;
// It empties the database, so it needs one of its own
const describeWithDatabase = database ? describe : describe.skip;

describeWithDatabase("PagedCrudService", () => {
  let dataSource: DataSource;
  let paged: PagedCrudService<Trade>;
  let library: TypeOrmCrudService<Trade>;
  const options: CrudRequestOptions = Reflect.getMetadata(
    "NESTJSX_CRUD_OPTIONS_METADATA",
    TradesController,
  );

  beforeAll(async () => {
    dataSource = await new DataSource({
      ...typeOrmOptions,
      type: "mysql",
      database,
      dropSchema: true,
    }).initialize();
    await seed(dataSource);
    const trades = dataSource.getRepository(Trade);
    paged = new PagedCrudService(trades, new TokenStore(dataSource.getRepository(CW721Token)));
    library = new TypeOrmCrudService(trades);
  }, 60_000);
  afterAll(() => dataSource?.destroy());

  const makeRequest = (query: string): CrudRequest => {
    const parser = RequestQueryParser.create();
    const params = Object.fromEntries(new URLSearchParams(query));
    const parsed = parser.parseQuery(params).getParsed();
    return { parsed, options } as CrudRequest;
  };
  const search = (condition: object) => RequestQueryBuilder.create().search(condition as any);

  // Without filters on a relation the library returns complete entities, so they must be the same
  it.each([
    "",
    "limit=3&page=2",
    "limit=4&offset=3",
    "limit=5&page=1&sort=tradeId,DESC",
    "limit=5&page=1&sort=tradeInfo.state,ASC",
    "limit=5&page=99",
    "limit=3&fields=network",
    search({ network: "testnet" }).query(),
    search({ $or: [{ tradeId: 3 }, { tradeId: { $gt: 9 } }] }).query(),
  ])("returns what the library does for ?%s", async query => {
    const expected = await library.getMany(makeRequest(query));
    const actual = await paged.getMany(makeRequest(query));
    expect(normalize(actual)).toEqual(normalize(expected));
  });

  it.each([
    { "tradeInfo.owner": "owner1" },
    { "counterTrades.counterTradeId": 2 },
    { "counterTrade_tradeInfo_join.owner": "counter3" },
    { "tradeInfo_cw721Assets_join.tokenId": { $in: ["token1", "token4"] } },
    { "tradeInfo_cw721Assets_metadata_attributes_join.value": "value2" },
    { $and: [{ network: "mainnet" }, { "nftsWanted.symbol": { $cont: "SYM" } }] },
  ])("finds the same trades as the library, but complete, for %j", async condition => {
    const query = `limit=50&page=1&sort=tradeId,ASC&${search(condition).query()}`;
    const expected: any = await library.getMany(makeRequest(query));
    const actual: any = await paged.getMany(makeRequest(query));
    expect(actual.total).toBe(expected.total);
    expect(actual.total).toBeGreaterThan(0);
    const ids = expected.data.map(({ id }) => id);
    expect(actual.data.map(({ id }) => id)).toEqual(ids);

    const everything: any = await library.getMany(makeRequest("limit=50"));
    const complete = everything.filter(({ id }) => ids.includes(id));
    expect(normalize(actual.data)).toEqual(normalize(complete));
  });

  it("keeps the order of equal rows from one page to the next", async () => {
    const ids: number[] = [];
    for (let page = 1; page <= 4; page++) {
      const query = `limit=3&page=${page}&sort=network,ASC`;
      const { data }: any = await paged.getMany(makeRequest(query));
      ids.push(...data.map(({ id }) => id));
    }
    expect(new Set(ids).size).toBe(12);
  });

  it("finds one, or answers that there is none", async () => {
    const one = search({ id: 2 }).query();
    expect(normalize(await paged.getOne(makeRequest(one)))).toEqual(
      normalize(await library.getOne(makeRequest(one))),
    );
    await expect(paged.getOne(makeRequest(search({ id: 999 }).query()))).rejects.toThrow(
      "not found",
    );
  });
});

/** As JSON, with the collections in a fixed order: the library doesn't define one. */
function normalize(value: any): any {
  const sort = (v: any): any => {
    if (Array.isArray(v)) {
      const items = v.map(sort);
      return items.every(item => item?.id) ? items.sort((a, b) => a.id - b.id) : items;
    }
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).map(([key, item]) => [key, sort(item)]));
  };
  return sort(JSON.parse(JSON.stringify(value)));
}

async function seed({ manager }: DataSource) {
  const network = Network.mainnet;
  const collections = await manager.save(
    CW721Collection,
    [1, 2].map(i => ({
      network,
      collectionAddress: `collection${i}`,
      collectionName: `Collection ${i}`,
      symbol: `SYM${i}`,
    })),
  );
  const tokens = [];
  for (let i = 1; i <= 6; i++) {
    tokens.push(
      await manager.save(CW721Token, {
        tokenId: `token${i}`,
        collection: collections[i % 2],
        allNftInfo: "{}",
        metadata: {
          name: `Token ${i}`,
          attributes: [1, 2, 3].map(j => ({
            traitType: `trait${j}`,
            value: `value${(i + j) % 5}`,
          })),
        },
      }),
    );
  }
  const info = (i: number, owner: string) => ({
    owner,
    time: new Date(2022, 1, i),
    state: i % 3 ? "published" : "countered",
    assetsWithdrawn: false,
    cw721Assets: [tokens[i % 6], tokens[(i + 1) % 6]],
    coinAssets: i % 2 ? [{ network, denom: "uluna", amount: String(i) }] : [],
    cw1155Assets: "[]",
    whitelistedUsers: "[]",
    tokensWanted: "[]",
    tradePreview: "null",
  });
  for (let i = 1; i <= 12; i++) {
    const trade = await manager.save(Trade, {
      network: i % 4 ? network : Network.testnet,
      tradeId: i,
      nftsWanted: i % 2 ? collections : [],
      tradeInfo: info(i, `owner${i % 3}`),
    });
    for (let j = 1; j <= i % 4; j++) {
      await manager.save("CounterTrade", {
        network: trade.network,
        trade,
        counterTradeId: j,
        tradeInfo: info(i + j, `counter${j}`),
      });
    }
  }
}
