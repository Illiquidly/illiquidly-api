import { WebSocketServer } from "ws";
import { TxSubscription } from "./tx-subscription";

const until = async (check: () => boolean) => {
  for (let i = 0; !check(); i++) {
    if (i > 200) throw new Error("Timed out");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

describe("TxSubscription", () => {
  const startNode = async (port = 0) => {
    const server = new WebSocketServer({ port, path: "/websocket" });
    await new Promise(resolve => server.once("listening", resolve));
    const queries: string[] = [];
    server.on("connection", socket =>
      socket.on("message", message => {
        const { id, params } = JSON.parse(message.toString());
        queries.push(params.query);
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
      }),
    );
    return {
      queries,
      port: (server.address() as any).port as number,
      announce: (id: number) =>
        server.clients.forEach(socket =>
          socket.send(JSON.stringify({ jsonrpc: "2.0", id, result: { data: { type: "tx" } } })),
        ),
      stop: () => {
        server.clients.forEach(socket => socket.terminate());
        return new Promise(resolve => server.close(resolve));
      },
    };
  };

  it("tells which contract had a transaction, also after the node was down", async () => {
    let node = await startNode();
    const { port } = node;
    const seen: string[] = [];
    const url = `http://127.0.0.1:${port}/`;
    const subscription = new TxSubscription(url, ["a", "b"], c => seen.push(c), 20);

    await until(() => node.queries.length === 2);
    expect(node.queries[1]).toBe("tm.event='Tx' AND wasm._contract_address='b'");
    expect(seen).toEqual([]);
    node.announce(1);
    await until(() => seen.length === 1);

    await node.stop();
    await new Promise(resolve => setTimeout(resolve, 100)); // A few failed attempts
    node = await startNode(port);
    await until(() => node.queries.length === 2);
    node.announce(0);
    await until(() => seen.length === 2);
    expect(seen).toEqual(["b", "a"]);

    subscription.close();
    await node.stop();
  });
});
