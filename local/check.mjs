// Reads every trade, raffle and loan from the mainnet contracts into the API, then says what works.
// Needed once on an empty database: public nodes no longer have the old transactions the API follows.
const API = process.env.API_URL ?? "http://127.0.0.1:3000";
const FRONTEND = process.env.FRONTEND_URL ?? "http://frontend";
const LCD = process.env.LCD_URL;
const NET = "mainnet";

const results = [];
const report = (ok, name, detail) => results.push({ ok, name, detail });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function request(url, init) {
  for (let attempt = 1; ; attempt++) {
    let error;
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
      if (res.ok) return res;
      const text = (await res.text()).slice(0, 200);
      error = new Error(`${res.status} ${text}`);
      error.status = res.status;
      // Asking again won't change these
      if (res.status >= 400 && res.status < 500 && res.status !== 429) throw Object.assign(error, { final: true });
    } catch (e) {
      error = e;
    }
    if (error.final || attempt === 4) throw error;
    await sleep(1000 * 2 ** attempt);
  }
}
const json = async (url, init) => (await request(url, init)).json();
const query = async (contract, msg) => {
  const encoded = encodeURIComponent(Buffer.from(JSON.stringify(msg)).toString("base64"));
  return (await json(`${LCD}/cosmwasm/wasm/v1/contract/${contract}/smart/${encoded}`)).data;
};
const total = async path => (await json(`${API}/${path}?limit=1&page=1`)).total;

/** Has the API read each item from the chain, a few at a time. */
async function load(name, path, items) {
  const failures = [];
  let missing = 0;
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < items.length) {
      const params = new URLSearchParams({ network: NET, ...items[next++] });
      try {
        await request(`${API}/${path}?${params}`, { method: "PATCH" });
      } catch (e) {
        if (e.status === 404) missing++;
        else failures.push(`${params}: ${e.message}`);
      }
      if (++done % 25 === 0) console.log(`  ${name}: ${done}/${items.length}`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const saved = await total(path);
  report(
    !failures.length && saved > 0 && saved >= items.length - missing,
    name,
    `${items.length - missing} on chain, ${saved} in the API` + (failures.length ? `, ${failures.length} failed` : ""),
  );
  for (const failure of failures.slice(0, 5)) console.log(`  failed ${name} ${failure}`);
}

/** The contracts number trades and raffles from 0, and loan offers from 1. */
const ids = (key, first, last) =>
  Array.from({ length: (last ?? first - 1) - first + 1 }, (_, i) => ({ [key]: first + i }));

async function section(name, run) {
  console.log(name);
  try {
    await run();
  } catch (e) {
    report(false, name, e.cause?.message ?? e.message);
  }
}

await section("Terra node", async () => {
  const res = await request(`${LCD}/cosmos/base/tendermint/v1beta1/blocks/latest`, {
    headers: { origin: "http://localhost:4300" },
  });
  const { header } = (await res.json()).block;
  const age = Math.round((Date.now() - new Date(header.time)) / 1000);
  report(age < 300, "Terra node", `block ${header.height}, ${age} s old`);
  const cors = res.headers.get("access-control-allow-origin");
  report(Boolean(cors), "Terra node from a browser", cors ? "allowed" : "the site can't call it (no CORS header)");
});

let contracts;
await section("API", async () => {
  contracts = (await json(`${API}/utils/illiquidlabs-contracts`))[NET];
  report(true, "API", "answers");
});

if (contracts) {
  await section("Trades", async () => {
    const info = await query(contracts.p2pTrade, { contract_info: {} });
    const trades = ids("tradeId", 0, info.last_trade_id);
    await load("Trades", "trades", trades);
  });

  await section("Counter trades", async () => {
    const counters = [];
    const info = await query(contracts.p2pTrade, { contract_info: {} });
    for (const { tradeId } of ids("tradeId", 0, info.last_trade_id)) {
      let startAfter = null;
      for (;;) {
        const { counter_trades: page } = await query(contracts.p2pTrade, {
          get_counter_trades: { trade_id: tradeId, start_after: startAfter, limit: 30 },
        });
        counters.push(...page.map(c => ({ tradeId, counterId: c.counter_id })));
        if (page.length < 1 || page.at(-1).counter_id === startAfter) break;
        startAfter = page.at(-1).counter_id;
      }
    }
    await load("Counter trades", "counter-trades", counters);
  });

  await section("Raffles", async () => {
    const info = await query(contracts.raffle, { contract_info: {} });
    await load("Raffles", "raffles", ids("raffleId", 0, info.last_raffle_id));
  });

  await section("Loans", async () => {
    const loans = new Map();
    let startAfter = null;
    for (;;) {
      const { collaterals } = await query(contracts.loan, {
        all_collaterals: { start_after: startAfter, limit: 30 },
      });
      const before = loans.size;
      for (const c of collaterals) loans.set(`${c.borrower}/${c.loan_id}`, { borrower: c.borrower, loanId: c.loan_id });
      if (loans.size === before) break;
      startAfter = [collaterals.at(-1).borrower, collaterals.at(-1).loan_id];
    }
    await load("Loans", "loans", [...loans.values()]);
  });

  await section("Loan offers", async () => {
    const info = await query(contracts.loan, { contract_info: {} });
    await load("Loan offers", "loan-offers", ids("globalOfferId", 1, info.global_offer_index));
  });
}

await section("NFT images", async () => {
  const { data } = await json(`${API}/trades?limit=10&page=1`);
  const urls = data.map(t => t.tradeInfo?.additionalInfo?.tradePreview?.cw721Coin?.imageUrl).find(u => u?.[0]);
  if (!urls) throw new Error("no trade has an image");
  const loads = await Promise.all(
    urls.map(url =>
      fetch(url, { signal: AbortSignal.timeout(30_000) }).then(
        res => res.ok && Boolean(res.headers.get("content-type")?.startsWith("image/")),
        () => false,
      ),
    ),
  );
  const working = urls.filter((_, i) => loads[i]).map(url => new URL(url).host);
  report(working.length > 0, "NFT images", working.length ? `from ${working.join(", ")}` : "no gateway answers");
});

await section("Site", async () => {
  const pages = ["", "trade-listings/", "raffle-listings/", "loan-listings/", "dashboard/"];
  for (const page of pages) await request(`${FRONTEND}/${page}`);
  report(true, "Site", `${pages.length} pages served`);
});
// The browser loads these itself, without them the site stays blank
for (const url of ["https://station-assets.terra.dev/chains.json", "https://assets.terra.dev/station/coins.json"])
  await section(new URL(url).host, async () => {
    await json(url);
    report(true, new URL(url).host, "answers");
  });

console.log("\nResult");
for (const { ok, name, detail } of results) console.log(`${ok ? "  ok  " : " FAIL "} ${name.padEnd(28)} ${detail}`);
process.exit(results.every(r => r.ok) ? 0 : 1);
