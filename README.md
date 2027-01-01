# Illiquidlabs API

The API behind the Illiquidlabs marketplace: trades, raffles, loans, NFT collections and wallet contents on Terra. It keeps a MySQL copy of what the contracts hold, and updates it as transactions come in.

## Run

Needs Node 16 or later, MySQL 8 and Redis 6.2 or later. `docker-compose up -d` starts the last two.

```bash
npm ci
cp .env.example .env   # every setting is in there
npm run build
npm run start:prod
```

The documentation of the endpoints is served at `/`.

On startup, TypeORM updates the database schema to match the entities (`synchronize`).

## How requests are answered

1. `ResponseCache` answers repeated GETs from memory. Any write made by this process empties it, and entries last 2 seconds at most.
2. `PagedCrudService` finds the ids of the page with only the joins that the filters need, then `RelationLoader` loads each collection with its own query.
3. `TokenStore` keeps NFTs in memory, as their metadata doesn't change.

`PATCH` endpoints read the current state from the blockchain, and save it.

## How the database follows the blockchain

A websocket message, or a timer every 30 seconds, asks `ChangeListenerService` to update a contract. `TxFeedService` finds the transactions that aren't in the Redis set of those done, and the handlers in `chain-listener/` update what they touched.

`LcdService` makes all the queries to the Terra nodes. Those for trades and NFTs are limited to 9 per second; users go before background updates.

Run a single instance: the caches and the locks live in the process, and each instance would follow the blockchain on its own.

## Test

```bash
npm test
TEST_MYSQL_DATABASE=scratch npm test   # adds the database tests. Empties that database!
```
