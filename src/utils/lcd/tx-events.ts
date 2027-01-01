interface EventAttribute {
  key: string;
  value: string;
}

interface TxEvent {
  type: string;
  attributes: EventAttribute[];
}

export interface TxResponse {
  txhash: string;
  height: string;
  timestamp: string;
  tx: { body: { memo: string } };
  logs?: { events: TxEvent[] }[];
  /** Cosmos SDK 0.50 and later leave `logs` empty and only give this. */
  events?: TxEvent[];
}

/** The attributes that one execution of a contract emitted. */
export type ContractEvent = Record<string, string>;

/** The attribute lists of the wasm events of a transaction. */
export function wasmAttributes(tx: TxResponse): EventAttribute[][] {
  const events = tx.logs?.length ? tx.logs.flatMap(log => log.events) : tx.events ?? [];
  return events.filter(event => event.type === "wasm").map(event => event.attributes);
}

/**
 * What `contract` emitted in a transaction. Nodes merge the wasm events of a
 * message into one; each part starts with the address of its contract.
 */
export function contractEvents(tx: TxResponse, contract: string): ContractEvent[] {
  const events: ContractEvent[] = [];
  for (const attributes of wasmAttributes(tx)) {
    let current: ContractEvent | undefined;
    for (const { key, value } of attributes) {
      if (key === "_contract_address") {
        current = value === contract ? {} : undefined;
        if (current) events.push(current);
      } else if (current && !(key in current)) {
        current[key] = value;
      }
    }
  }
  return events;
}
