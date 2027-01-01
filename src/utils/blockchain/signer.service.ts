import { Inject, Injectable } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { SigningCosmWasmClient } from "@cosmjs/cosmwasm-stargate";
import { stringToPath } from "@cosmjs/crypto";
import { toUtf8 } from "@cosmjs/encoding";
import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import { GasPrice, isDeliverTxFailure } from "@cosmjs/stargate";
import { signingTerraConfig } from "../configuration";
import { rpcs } from "./chains";
import { Network } from "./dto/network.dto";

/** Where Terra wallets keep their first account */
const TERRA_HD_PATH = stringToPath("m/44'/330'/0'/0/0");
/** The gas needed may change between the estimate and the block */
const GAS_MARGIN = 1.75;

export function createWallet(mnemonic: string): Promise<DirectSecp256k1HdWallet> {
  return DirectSecp256k1HdWallet.fromMnemonic(mnemonic, {
    prefix: "terra",
    hdPaths: [TERRA_HD_PATH],
  });
}

export function executeContract(sender: string, contract: string, message: object) {
  return {
    typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract",
    value: { sender, contract, msg: toUtf8(JSON.stringify(message)), funds: [] },
  };
}

/** Sends transactions from the wallets of this API. */
@Injectable()
export class SignerService {
  constructor(
    @Inject(signingTerraConfig.KEY)
    private readonly config: ConfigType<typeof signingTerraConfig>,
  ) {}

  hasWallet(network: Network): boolean {
    return !!this.config.mnemonics[network];
  }

  /**
   * Executes `contract` with each of the messages, in a single transaction.
   * Waits for it to be in a block, and gives its hash. Throws if it failed.
   */
  async execute(network: Network, contract: string, messages: object[]): Promise<string> {
    const wallet = await createWallet(this.config.mnemonics[network]);
    const [{ address }] = await wallet.getAccounts();
    const client = await SigningCosmWasmClient.connectWithSigner(rpcs[network], wallet, {
      gasPrice: GasPrice.fromString(this.config.gasPrice),
    });
    try {
      const result = await client.signAndBroadcast(
        address,
        messages.map(message => executeContract(address, contract, message)),
        GAS_MARGIN,
      );
      if (isDeliverTxFailure(result)) {
        throw new Error(`Transaction ${result.transactionHash} failed: ${result.rawLog}`);
      }
      return result.transactionHash;
    } finally {
      client.disconnect();
    }
  }
}
