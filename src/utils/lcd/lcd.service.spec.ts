import { createServer, Server } from "http";
import { AddressInfo } from "net";
import { chains } from "../blockchain/chains";
import { Network } from "../blockchain/dto/network.dto";
import { LcdError, LcdService } from "./lcd.service";

describe("LcdService", () => {
  let server: Server;
  let requests: string[];
  let answer: (path: string) => { status?: number; body: unknown };
  const savedUrl = chains.devnet.URL;

  beforeAll(async () => {
    server = createServer((req, res) => {
      requests.push(req.url);
      const { status = 200, body } = answer(req.url);
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    });
    await new Promise<void>(resolve => server.listen(0, resolve));
    chains.devnet.URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    chains.devnet.URL = savedUrl;
    server.close();
  });
  beforeEach(() => {
    requests = [];
    answer = () => ({ body: { data: { n: requests.length } } });
  });

  it("asks the chain again for a query that is over", async () => {
    const lcd = new LcdService();
    expect(await lcd.queryLimited("devnet", "contract", { a: 1 })).toEqual({ n: 1 });
    expect(await lcd.queryLimited("devnet", "contract", { a: 1 })).toEqual({ n: 2 });
  });

  it("sends identical queries that wait in the queue once", async () => {
    const lcd = new LcdService();
    const first = lcd.queryLimited("devnet", "contract", { a: 1 });
    const second = lcd.queryLimited("devnet", "contract", { a: 1 });
    const third = lcd.queryLimited("devnet", "contract", { a: 1 });
    expect(await Promise.all([first, second, third])).toEqual([{ n: 1 }, { n: 2 }, { n: 2 }]);
  });

  it("lets requests go before background work", async () => {
    const lcd = new LcdService();
    const order: string[] = [];
    const query = (name: string) =>
      lcd.queryLimited("devnet", "contract", { name }).then(() => order.push(name));
    const background = lcd.inBackground(() => Promise.all(["a", "b", "c"].map(query)));
    await Promise.all([background, query("user")]);
    expect(order).toEqual(["a", "user", "b", "c"]);
  });

  it("encodes queries for a URL path", async () => {
    await new LcdService().query("devnet", "contract", { id: ">>>???" });
    const message = requests[0].split("/smart/")[1];
    expect(message).toMatch(/^[\w=-]+$/);
    expect(JSON.parse(Buffer.from(message, "base64").toString())).toEqual({ id: ">>>???" });
  });

  it("tells contract errors from unreachable nodes", async () => {
    const lcd = new LcdService();
    const query = () => lcd.query("devnet", "contract", {}).catch((error: LcdError) => error);
    answer = () => ({ status: 500, body: { code: 2, message: "trade not found" } });
    expect(await query()).toMatchObject({ message: "trade not found", isContractError: true });
    answer = () => ({ status: 502, body: {} });
    expect(await query()).toMatchObject({ isContractError: false });
  });

  it("reads the block height once for all, and survives failures", async () => {
    const lcd = new LcdService();
    answer = () => ({ body: { block: { header: { height: "42" } } } });
    const heights = [1, 2, 3].map(() => lcd.blockHeight(Network.devnet));
    expect(await Promise.all(heights)).toEqual([42, 42, 42]);
    expect(requests).toHaveLength(1);
    answer = () => ({ status: 502, body: {} });
    expect(await new LcdService().blockHeight(Network.devnet)).toBeUndefined();
  });
});
