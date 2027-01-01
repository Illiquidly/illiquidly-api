import { Network } from "./dto/network.dto";
import "dotenv/config";

export const chains: any = {
  devnet: {
    URL: process.env.DEVNET_LCD_URL || "http://localhost:1317",
    chainId: "localterra",
  },
  testnet: {
    URL: process.env.TESTNET_LCD_URL || "https://terra-testnet-api.polkachu.com",
    chainID: "pisco-1",
  },
  classic: {
    URL: process.env.CLASSIC_LCD_URL || "https://terra-classic-lcd.publicnode.com",
    chainID: "columbus-5",
  },
  mainnet: {
    URL: process.env.MAINNET_LCD_URL || "https://terra-rest.publicnode.com",
    chainID: "phoenix-1",
  },
};

export interface Contracts {
  p2pTrade?: string;
  fee?: string;
  fee_distributor?: string;
  raffle?: string;
  loan?: string;
  multicall?: string;
}

export type AllContracts = {
  [key in Network]: Contracts;
};

export const contracts: AllContracts = {
  devnet: {},
  testnet: {
    p2pTrade: "terra1405pwjpdl629uemdqaf57gf765ufv7y3e2xszch4y8zhhwczapwsse2eh0",
    fee: "terra1uh0vx5eh5tu49g5hw98r622m805vg533j3kjf8c2mtqhz6qfyyxqms5tmw",
    fee_distributor: "terra1dnlq6uxmmqn56uspjh9wecc5mcu56hq5ckvzd90tmfqfn36paa6sfr6llq",
    raffle: "terra1vmrf7z6yr34rgpkkv2yk0t28hdlfzwunql9ldusum9cc8ef272ksy6kjgz",
    loan: "terra1md0gr59dy0fuzf6qqllz550evqqamr0f0q38gcfy2cnrc70y2rtqduxpmq",
    multicall: "terra1s2crcfhahev6dclcv6wyeg3sd0c5nj3jrtv40nf0wpey6elk6pvqt2r562",
  },
  classic: {},
  mainnet: {
    p2pTrade: "terra1vvwcxnrhzvwjw7c0t7ks3pe0fvj82rcyrmpsejj22csg0rawpc9qs9fyv4",
    fee: "terra14j02llvrly27dzw9zqumfql9uw5ea3kl0f0wujp42p8uq7g8w67srcyfdw",
    fee_distributor: "terra1vjyhmjnj79xlzk2s3n6k06wxmg0h8djkq27cwvmduhq62qcqq4tq4ff3t8",
    raffle: "terra1655tux08qla5rsl7w55xwx9nu4km9wuguy90ghqjxmcuh0c3zksq6jae9v",
    loan: "terra1ymhtlmsvmglmsf4r47n2yy4xhjvyxtlhyxws46chc6evk0r80s7qw0sumk",
    multicall: "terra1g5puatcgawc58d95rflj9sxrl8wsted6n66yp6pndy69rc40k39snsefs3",
  },
};

export const fcds: any = {
  testnet: "https://pisco-fcd.terra.dev",
  classic: "https://columbus-fcd.terra.dev",
  mainnet: "https://phoenix-fcd.terra.dev",
};

/** Used to send transactions, and to hear about new ones right away rather than every 30 seconds. */
export const rpcs: Partial<Record<Network, string>> = {
  devnet: process.env.DEVNET_RPC_URL || "http://localhost:26657",
  testnet: process.env.TESTNET_RPC_URL || "https://terra-testnet-rpc.polkachu.com",
  mainnet: process.env.MAINNET_RPC_URL || "https://terra-rpc.publicnode.com",
};

export const registeredNftContracts =
  process.env.REGISTERED_NFTS_URL || "https://assets.terra.money/cw721/contracts.json";
