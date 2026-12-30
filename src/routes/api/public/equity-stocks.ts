import { createFileRoute } from "@tanstack/react-router";

const INSTRUMENT_MASTER_URL =
  "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json";
const CATALOG_CACHE_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 45_000;
const MAX_DEFAULT_RESPONSE_STOCKS = 25_000;
const MAX_SEARCH_LIMIT = 100;
const DEFAULT_SEARCH_LIMIT = 50;

const NSE_EQUITY_SERIES = /-(EQ|BE|BZ|SM|ST)$/i;

type Instrument = {
  token?: string;
  symbol?: string;
  name?: string;
  exch_seg?: string;
  instrumenttype?: string;
};

type EquityStock = {
  id: string;
  symbol: string;
  name: string;
  token: string;
  exchange: "NSE" | "BSE";
};

type CatalogSnapshot = {
  stocks: EquityStock[];
  nseCount: number;
  bseCount: number;
  expiresAt: number;
};

let catalogCache: CatalogSnapshot | undefined;
let catalogPromise: Promise<CatalogSnapshot> | undefined;

function rankMatch(stock: EquityStock, query: string): number {
  const sym = stock.symbol.toLowerCase();
  const name = stock.name.toLowerCase();

  if (sym === query) return 0;
  if (sym.startsWith(query)) return 1;
  if (name.startsWith(query)) return 2;
  if (sym.includes(query)) return 3;
  if (name.includes(query)) return 4;
  return 99;
}

async function loadEquityCatalog(): Promise<CatalogSnapshot> {
  if (catalogCache && catalogCache.expiresAt > Date.now()) return catalogCache;
  if (catalogPromise) return catalogPromise;

  catalogPromise = (async () => {
    try {
      const response = await fetch(INSTRUMENT_MASTER_URL, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`Instrument master request failed (${response.status}).`);
      }

      const instruments = (await response.json()) as Instrument[];
      if (!Array.isArray(instruments)) {
        throw new Error("Instrument master response was invalid.");
      }

      const seen = new Set<string>();
      const stocks: EquityStock[] = [];
      let nseCount = 0;
      let bseCount = 0;

      for (const instrument of instruments) {
        const exchange = instrument.exch_seg;
        const token = instrument.token?.trim();
        const rawSymbol = instrument.symbol?.trim();

        if (
          (exchange !== "NSE" && exchange !== "BSE") ||
          !token ||
          !/^\d+$/.test(token) ||
          !rawSymbol ||
          instrument.instrumenttype?.trim()
        ) {
          continue;
        }

        // On NSE, keep cash equity series only (skips bonds, NCDs, G-Secs, T-Bills).
        if (exchange === "NSE" && !NSE_EQUITY_SERIES.test(rawSymbol)) {
          continue;
        }

        const id = `${exchange}_${token}`;
        if (seen.has(id)) continue;
        seen.add(id);

        const symbol = exchange === "NSE" ? rawSymbol.replace(/-EQ$/i, "") : rawSymbol;
        if (!symbol) continue;

        stocks.push({
          id,
          symbol,
          name: instrument.name?.trim() || symbol,
          token,
          exchange,
        });

        if (exchange === "NSE") nseCount += 1;
        else bseCount += 1;
      }

      stocks.sort(
        (left, right) =>
          left.symbol.localeCompare(right.symbol) || left.exchange.localeCompare(right.exchange),
      );

      const snapshot: CatalogSnapshot = {
        stocks,
        nseCount,
        bseCount,
        expiresAt: Date.now() + CATALOG_CACHE_MS,
      };
      catalogCache = snapshot;
      return snapshot;
    } catch (error) {
      if (catalogCache && catalogCache.stocks.length > 0) {
        console.warn("equity catalog refresh failed; serving stale cache", error);
        return catalogCache;
      }
      throw error;
    }
  })().finally(() => {
    catalogPromise = undefined;
  });

  return catalogPromise;
}

export const Route = createFileRoute("/api/public/equity-stocks")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const rawQuery = url.searchParams.get("q")?.trim().toLowerCase() ?? "";
          const rawExchange = url.searchParams.get("exchange")?.toUpperCase() ?? "ALL";
          const exchangeFilter: "ALL" | "NSE" | "BSE" =
            rawExchange === "NSE" || rawExchange === "BSE" ? rawExchange : "ALL";
          const rawLimit = Number(url.searchParams.get("limit"));
          const hasExplicitLimit = Number.isFinite(rawLimit) && rawLimit > 0;

          const snapshot = await loadEquityCatalog();

          const filtered =
            exchangeFilter === "ALL"
              ? snapshot.stocks
              : snapshot.stocks.filter((stock) => stock.exchange === exchangeFilter);

          if (rawQuery) {
            const ranked: Array<{ stock: EquityStock; rank: number }> = [];
            for (const stock of filtered) {
              const rank = rankMatch(stock, rawQuery);
              if (rank < 99) ranked.push({ stock, rank });
            }
            ranked.sort(
              (a, b) =>
                a.rank - b.rank ||
                a.stock.symbol.localeCompare(b.stock.symbol) ||
                a.stock.exchange.localeCompare(b.stock.exchange),
            );
            const limit = hasExplicitLimit
              ? Math.min(Math.floor(rawLimit), MAX_SEARCH_LIMIT)
              : DEFAULT_SEARCH_LIMIT;
            const results = ranked.slice(0, limit).map((item) => item.stock);

            return Response.json(
              {
                status: "OK",
                total: snapshot.stocks.length,
                nseCount: snapshot.nseCount,
                bseCount: snapshot.bseCount,
                matched: ranked.length,
                truncated: ranked.length > results.length,
                stocks: results,
              },
              { headers: { "cache-control": "public, max-age=300, stale-while-revalidate=3600" } },
            );
          }

          const limit = hasExplicitLimit
            ? Math.min(Math.floor(rawLimit), MAX_DEFAULT_RESPONSE_STOCKS)
            : MAX_DEFAULT_RESPONSE_STOCKS;
          const stocks = filtered.length > limit ? filtered.slice(0, limit) : filtered;

          return Response.json(
            {
              status: "OK",
              total: snapshot.stocks.length,
              nseCount: snapshot.nseCount,
              bseCount: snapshot.bseCount,
              matched: filtered.length,
              truncated: filtered.length > stocks.length,
              stocks,
            },
            { headers: { "cache-control": "public, max-age=3600, stale-while-revalidate=86400" } },
          );
        } catch (error) {
          console.error("equity catalog error", error);
          const message =
            error instanceof Error ? error.message : "Stock catalog is temporarily unavailable.";
          return Response.json(
            { status: "UPSTREAM_ERROR", message, stocks: [] },
            { status: 502, headers: { "cache-control": "no-store" } },
          );
        }
      },
    },
  },
});
