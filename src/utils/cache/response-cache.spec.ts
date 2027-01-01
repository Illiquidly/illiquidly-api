import * as express from "express";
import * as request from "supertest";
import { ResponseCache } from "./response-cache";

describe("ResponseCache", () => {
  const make = () => {
    const results: any[] = [];
    const dataSource: any = {
      createQueryRunner: () => ({ query: async () => results.shift() }),
    };
    const cache = new ResponseCache(dataSource);
    const sql = (text: string, result?: any) => {
      results.push(result);
      return dataSource.createQueryRunner().query(text);
    };

    let calls = 0;
    const app = express();
    app.use(cache.middleware);
    app.get("/data", async (_req, res) => {
      const n = ++calls;
      await new Promise(resolve => setTimeout(resolve, 20));
      res.json({ n, filler: "x".repeat(2000) });
    });
    app.get("/missing", (_req, res) => {
      calls++;
      res.status(404).json({});
    });
    app.patch("/data", (_req, res) => res.json({ patched: ++calls }));
    return { agent: request(app), sql, calls: () => calls };
  };

  it("answers again without the handler until something is written", async () => {
    const { agent, sql } = make();
    const n = async () => (await agent.get("/data")).body.n;
    expect([await n(), await n()]).toEqual([1, 1]);
    await sql("SELECT 1");
    await sql("UPDATE raffle SET state = 'closed'", { affectedRows: 0 });
    expect(await n()).toBe(1);
    await sql("UPDATE raffle SET state = 'closed'", { affectedRows: 1 });
    expect(await n()).toBe(2);
    await sql("COMMIT", { affectedRows: 0 });
    expect(await n()).toBe(3);
  });

  it("doesn't keep an answer that a write overtook", async () => {
    const { agent, sql } = make();
    const slow = agent.get("/data").then(res => res.body.n);
    await new Promise(resolve => setTimeout(resolve, 10));
    await sql("INSERT INTO trade", { affectedRows: 1 });
    expect(await slow).toBe(1);
    expect((await agent.get("/data")).body.n).toBe(2);
  });

  it("does the work of simultaneous requests once", async () => {
    const { agent, calls } = make();
    const server = await Promise.all([1, 2, 3, 4].map(() => agent.get("/data")));
    expect(server.map(res => res.body.n)).toEqual([1, 1, 1, 1]);
    expect(calls()).toBe(1);
  });

  it("only keeps successful GETs", async () => {
    const { agent, calls } = make();
    await agent.get("/missing").expect(404);
    await agent.get("/missing").expect(404);
    await agent.patch("/data");
    await agent.patch("/data");
    expect(calls()).toBe(4);
  });

  it("supports ETags and compression", async () => {
    const { agent } = make();
    const first = await agent.get("/data").set("Accept-Encoding", "gzip");
    expect(first.headers["content-encoding"]).toBe("gzip");
    await agent.get("/data").set("If-None-Match", first.headers.etag).expect(304);
    const plain = await agent.get("/data").set("Accept-Encoding", "identity");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body).toEqual(first.body);
  });
});
