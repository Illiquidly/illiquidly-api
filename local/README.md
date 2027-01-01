# Run Illiquid Labs on your computer

Starts MySQL, Redis, this API and the frontend, all reading Terra **mainnet**. Nothing here can send a transaction by
itself: the API runs without a mnemonic. If you connect your wallet on the site, what you sign there is real.

Needs Docker Desktop, or another Docker with Compose 2.20 or newer.

```sh
cd local
docker compose up -d --build      # the first time takes a few minutes
docker compose run --rm check     # loads the trades, raffles and loans from the chain, then says what works
```

- Site: http://localhost:4300
- API and its documentation: http://localhost:3000

Until `check` has run, the site is empty: public nodes no longer have the old transactions the API follows, so it reads
each item from the contracts instead. The data stays when you stop. Run `check` again to refresh it.

| To | Run |
| --- | --- |
| See what the API does | `docker compose logs -f api` |
| Stop | `docker compose down` |
| Stop and delete the data | `docker compose down -v` |
| Use other ports | `API_PORT=3100 FRONTEND_PORT=4400 docker compose up -d --build` |
| Use your own clone of the frontend | `FRONTEND=~/illiquid-labs-frontend docker compose up -d --build` |
| Use another Terra node | `MAINNET_LCD_URL=https://... docker compose up -d --build` |

By default the frontend is GitHub's `main`, built to use the local API.
