import { Logger } from "@nestjs/common";
import { WebSocket } from "ws";

const RECONNECT_DELAY_MS = 8_000;
/** Without an answer to the previous ping by then, the connection is considered dead */
const PING_INTERVAL_MS = 30_000;

/** Tells about new transactions on contracts, and reconnects by itself for as long as it's open. */
export class TxSubscription {
  private readonly logger = new Logger(TxSubscription.name);
  private socket?: WebSocket;
  private reconnection?: NodeJS.Timeout;
  private isClosed = false;

  constructor(
    private readonly rpcUrl: string,
    private readonly contracts: string[],
    private readonly onTx: (contract: string) => void,
    private readonly reconnectDelayMs = RECONNECT_DELAY_MS,
  ) {
    this.connect();
  }

  close(): void {
    this.isClosed = true;
    clearTimeout(this.reconnection);
    this.socket.terminate();
  }

  private connect(): void {
    const socket = new WebSocket(
      `${this.rpcUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/websocket`,
    );
    this.socket = socket;
    let isAlive = true;
    const pings = setInterval(() => {
      if (!isAlive) return socket.terminate();
      isAlive = false;
      if (socket.readyState === WebSocket.OPEN) socket.ping();
    }, PING_INTERVAL_MS);

    socket.on("pong", () => (isAlive = true));
    socket.on("open", () => {
      this.contracts.forEach((contract, id) => {
        const query = `tm.event='Tx' AND wasm._contract_address='${contract}'`;
        socket.send(JSON.stringify({ jsonrpc: "2.0", method: "subscribe", id, params: { query } }));
      });
    });
    socket.on("message", message => this.handleMessage(message.toString()));
    // Always followed by "close"
    socket.on("error", error => this.logger.warn(`${this.rpcUrl}: ${error.message}`));
    socket.on("close", () => {
      clearInterval(pings);
      if (this.isClosed) return;
      this.reconnection = setTimeout(() => this.connect(), this.reconnectDelayMs);
    });
  }

  private handleMessage(message: string): void {
    const { id, result, error } = JSON.parse(message);
    if (error) this.logger.warn(`${this.rpcUrl}: ${error.data ?? error.message}`);
    // The first answer only confirms the subscription
    else if (result?.data) this.onTx(this.contracts[id]);
    else this.logger.log(`Subscribed to ${this.contracts[id]}`);
  }
}
