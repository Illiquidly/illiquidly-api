# Illiquidlabs API

The API behind the Illiquidlabs marketplace: trades, raffles, loans, NFT collections and wallet contents on Terra. It keeps a MySQL copy of what the contracts hold, and updates it as transactions come in.

## Run

Needs Node 20.19 or later, MySQL 8 and Redis 6.2 or later. `docker-compose up -d` starts the last two.

```bash
npm ci
cp .env.example .env   # every setting is in there
npm run build
npm run start:prod
```

The documentation of the endpoints is served at `/`.

On startup, TypeORM updates the database schema to match the entities (`synchronize`).

To run it with the frontend and real data in Docker, see [local](local/README.md).

## How requests are answered

1. `ResponseCache` answers repeated GETs from memory. Any write made by this process empties it, and entries last 2 seconds at most.
2. `PagedCrudService` finds the ids of the page with only the joins that the filters need, then `RelationLoader` loads each collection with its own query.
3. `TokenStore` keeps NFTs in memory, as their metadata doesn't change.

`PATCH` endpoints read the current state from the blockchain, and save it.

## How the database follows the blockchain

A message from the websocket of a Terra node, or a timer every 30 seconds, asks `ChangeListenerService` to update a contract. `TxFeedService` finds the transactions that come after those in the Redis set of the ones done, and the handlers in `chain-listener/` update what they touched.

`LcdService` makes all the queries to the Terra nodes. Those for trades and NFTs are limited to 9 per second; users go before background updates.

`SignerService` sends the randomness of the raffles, if the mnemonic of a wallet is set. It uses CosmJS.

Run a single instance: the caches and the locks live in the process, and each instance would follow the blockchain on its own.

## Local patches

`patches/` holds two security fixes of NestJS that were never released for version 9. `npm ci` applies them. `npm audit` goes by version numbers, so it still lists both. The `overrides` in `package.json` force fixed versions of packages that others depend on.

Remove them when moving to a later NestJS.

## Test

```bash
npm test
TEST_MYSQL_DATABASE=scratch npm test   # adds the database tests. Empties that database!
```
