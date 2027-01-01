import { SigningCosmWasmClient } from "@cosmjs/cosmwasm-stargate";
import { fromUtf8 } from "@cosmjs/encoding";
import { BaseAccount } from "cosmjs-types/cosmos/auth/v1beta1/auth";
import { QueryAccountResponse } from "cosmjs-types/cosmos/auth/v1beta1/query";
import { SimulateResponse } from "cosmjs-types/cosmos/tx/v1beta1/service";
import { AuthInfo, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { MsgExecuteContract } from "cosmjs-types/cosmwasm/wasm/v1/tx";
import { createHash } from "crypto";
import { createServer, Server } from "http";
import { AddressInfo } from "net";
import { rpcs } from "./chains";
import { Network } from "./dto/network.dto";
import { createWallet, executeContract, SignerService } from "./signer.service";

// The public key of everyone's local test networks, never to be used elsewhere
const MNEMONIC =
  "notice oak worry limit wrap speak medal online prefer cluster roof addict wrist behave treat actual wasp year salad speed social layer crew genius";
const ADDRESS = "terra1x46rqay4d3cssq8gxxvqz8xt6nwlz4td20k38v";
const MESSAGE = {
  update_randomness: {
    raffle_id: 5,
    randomness: { round: 123456, signature: "c2ln", previous_signature: "cHJldg==" },
  },
};

/** What terra.js 3.1.10 signed for the same wallet, message and fee */
const SIGNED_BY_TERRA_JS =
  "0a86020afd010a242f636f736d7761736d2e7761736d2e76312e4d736745786563757465436f6e747261637412d4010a2c74657272613178343672716179346433637373713867787876717a387874366e776c7a34746432306b333876122c74657272613178343672716179346433637373713867787876717a387874366e776c7a34746432306b3338761a767b227570646174655f72616e646f6d6e657373223a7b22726166666c655f6964223a352c2272616e646f6d6e657373223a7b22726f756e64223a3132333435362c227369676e6174757265223a2263326c6e222c2270726576696f75735f7369676e6174757265223a2263484a6c64673d3d227d7d7d12046d656d6f12680a500a460a1f2f636f736d6f732e63727970746f2e736563703235366b312e5075624b657912230a21023b33a8524344061b12364cba20fe0a1ab36d4486abf451bb7cebd11ea2241e5b12040a020801180312140a0e0a05756c756e611205333030303010c09a0c1a403f569bc9673795c310e08a0f779a9c513a7f53aca1b41f55662748cf64bdf3971136733b46f77d5cad2b8b1d83540897f7d9324232e6ba60de2009d8645dc16d";

it("signs the same bytes as terra.js did", async () => {
  const wallet = await createWallet(MNEMONIC);
  expect((await wallet.getAccounts())[0].address).toBe(ADDRESS);
  const client = await SigningCosmWasmClient.offline(wallet);
  const signed = await client.sign(
    ADDRESS,
    [executeContract(ADDRESS, ADDRESS, MESSAGE)],
    { amount: [{ denom: "uluna", amount: "30000" }], gas: "200000" },
    "memo",
    { accountNumber: 7, sequence: 3, chainId: "pisco-1" },
  );
  expect(Buffer.from(TxRaw.encode(signed).finish()).toString("hex")).toBe(SIGNED_BY_TERRA_JS);
});

describe("SignerService", () => {
  let server: Server;
  let sent: Uint8Array[];
  let resultCode: number;
  const savedUrl = rpcs.testnet;

  // The few methods of a node that sending a transaction takes
  const answer = (method: string, params: any): unknown => {
    switch (method) {
      case "status":
        return {
          node_info: {
            protocol_version: { p2p: "8", block: "11", app: "0" },
            id: "00",
            listen_addr: "tcp://0.0.0.0:26656",
            network: "pisco-1",
            version: "0.38.17",
            channels: "40",
            moniker: "mock",
            other: { tx_index: "on", rpc_address: "tcp://0.0.0.0:26657" },
          },
          sync_info: {
            latest_block_hash: "00",
            latest_app_hash: "00",
            latest_block_height: "10",
            latest_block_time: "2027-01-01T00:00:00Z",
            catching_up: false,
          },
          validator_info: {
            address: "00",
            pub_key: {
              type: "tendermint/PubKeyEd25519",
              value: Buffer.alloc(32).toString("base64"),
            },
            voting_power: "0",
          },
        };
      case "abci_query": {
        const account = BaseAccount.fromPartial({
          address: ADDRESS,
          accountNumber: BigInt(7),
          sequence: BigInt(3),
        });
        const response = params.path.endsWith("Simulate")
          ? SimulateResponse.encode(
              SimulateResponse.fromPartial({ gasInfo: { gasUsed: BigInt(100_000) } }),
            )
          : QueryAccountResponse.encode({
              account: {
                typeUrl: "/cosmos.auth.v1beta1.BaseAccount",
                value: BaseAccount.encode(account).finish(),
              },
            });
        const value = Buffer.from(response.finish()).toString("base64");
        return { response: { code: 0, key: "", value, height: "10", index: "0", log: "" } };
      }
      case "broadcast_tx_sync": {
        const tx = Buffer.from(params.tx, "base64");
        sent.push(tx);
        const hash = createHash("sha256").update(tx).digest("hex").toUpperCase();
        return { code: 0, data: "", log: "", hash };
      }
      case "tx_search": {
        const tx = Buffer.from(sent[0]);
        const hash = createHash("sha256").update(tx).digest("hex").toUpperCase();
        const result = { code: resultCode, log: resultCode ? "wrong state" : "", events: [] };
        return {
          txs: [
            {
              hash,
              height: "11",
              index: 0,
              tx: tx.toString("base64"),
              tx_result: { ...result, data: "", gas_wanted: "1", gas_used: "1" },
            },
          ],
          total_count: "1",
        };
      }
      default:
        throw new Error(`Unexpected ${method}`);
    }
  };

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const requests = [].concat(JSON.parse(body));
      const answers = requests.map(({ id, method, params }) => ({
        jsonrpc: "2.0",
        id,
        result: answer(method, params),
      }));
      res.end(JSON.stringify(Array.isArray(JSON.parse(body)) ? answers : answers[0]));
    });
    await new Promise<void>(resolve => server.listen(0, resolve));
    rpcs.testnet = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    rpcs.testnet = savedUrl;
    server.close();
  });
  beforeEach(() => {
    sent = [];
    resultCode = 0;
  });

  const signer = new SignerService({
    mnemonics: { testnet: MNEMONIC, mainnet: "" },
    gasPrice: "0.04uluna",
  });

  it("only has the wallets that were set", () => {
    expect(signer.hasWallet(Network.testnet)).toBe(true);
    expect(signer.hasWallet(Network.mainnet)).toBe(false);
    expect(signer.hasWallet(Network.classic)).toBe(false);
  });

  it("sends the messages in one transaction, with the estimated fee", async () => {
    const txHash = await signer.execute(Network.testnet, ADDRESS, [MESSAGE, MESSAGE]);
    expect(sent).toHaveLength(1);
    expect(txHash).toBe(createHash("sha256").update(sent[0]).digest("hex").toUpperCase());

    const { bodyBytes, authInfoBytes } = TxRaw.decode(sent[0]);
    const messages = TxBody.decode(bodyBytes).messages.map(({ value }) =>
      JSON.parse(fromUtf8(MsgExecuteContract.decode(value).msg)),
    );
    expect(messages).toEqual([MESSAGE, MESSAGE]);
    const { fee, signerInfos } = AuthInfo.decode(authInfoBytes);
    expect(fee.gasLimit).toBe(BigInt(175_000));
    expect(fee.amount).toEqual([{ denom: "uluna", amount: "7000" }]);
    expect(signerInfos[0].sequence).toBe(BigInt(3));
  }, 15_000);

  it("throws when the transaction fails in its block", async () => {
    resultCode = 5;
    await expect(signer.execute(Network.testnet, ADDRESS, [MESSAGE])).rejects.toThrow(
      "wrong state",
    );
    expect(sent).toHaveLength(1);
  }, 15_000);
});
