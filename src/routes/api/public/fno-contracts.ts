import { createFileRoute } from "@tanstack/react-router";

const INSTRUMENT_MASTER_URL =
  "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json";
const CATALOG_CACHE_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 45_000;
const DEFAULT_STRIKE_RADIUS = 5;
const MIN_STRIKE_RADIUS = 2;
const MAX_STRIKE_RADIUS = 6;
const MAX_EXPIRIES_RETURNED = 12;
const MAX_FUTURES_RETURNED = 3;

type InstrumentKey = "NIFTY" | "BANKNIFTY" | "FINNIFTY";

const SUPPORTED_INSTRUMENTS = new Set<InstrumentKey>(["NIFTY", "BANKNIFTY", "FINNIFTY"]);

const FALLBACK_LOT_SIZE: Record<InstrumentKey, number> = {
  NIFTY: 65,
  BANKNIFTY: 30,
  FINNIFTY: 60,
};

const FALLBACK_STRIKE_STEP: Record<InstrumentKey, number> = {
  NIFTY: 50,
  BANKNIFTY: 100,
  FINNIFTY: 50,
};

const SPOT_TOKENS: Record<InstrumentKey, string> = {
  NIFTY: "99926000",
  BANKNIFTY: "99926009",
  FINNIFTY: "99926037",
};

const MONTHS: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

type RawInstrument = {
  token?: string;
  symbol?: string;
  name?: string;
  expiry?: string;
  strike?: string;
  lotsize?: string;
  instrumenttype?: string;
  exch_seg?: string;
  tick_size?: string;
};

type FnoOptionContract = {
  token: string;
  tradingSymbol: string;
  strike: number;
  optionType: "CE" | "PE";
  expiryIso: string;
  expiryRaw: string;
  expiryLabel: string;
  lotSize: number;
  tickSize: number;
};

type FnoFutureContract = {
  token: string;
  tradingSymbol: string;
  expiryIso: string;
  expiryRaw: string;
  expiryLabel: string;
  lotSize: number;
  tickSize: number;
};

type FnoExpiryInfo = {
  iso: string;
  raw: string;
  label: string;
  isMonthly: boolean;
};

type FnoStrikeRow = {
  strike: number;
  ce: FnoOptionContract | null;
  pe: FnoOptionContract | null;
};

type InstrumentBucket = {
  options: FnoOptionContract[];
  futures: FnoFutureContract[];
};

type FnoCatalogSnapshot = {
  buckets: Record<InstrumentKey, InstrumentBucket>;
  builtDateIst: string;
  updatedAt: string;
  expiresAt: number;
};

let fnoCache: FnoCatalogSnapshot | undefined;
let fnoPromise: Promise<FnoCatalogSnapshot> | undefined;

function getTodayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

function parseExpiry(raw?: string): { iso: string; raw: string; label: string } | null {
  if (!raw) return null;
  const clean = raw.trim().toUpperCase();
  const match = /^(\d{2})-?([A-Z]{3})-?(\d{4})$/.exec(clean);
  if (!match) return null;

  const dayStr = match[1];
  const monStr = match[2];
  const yearStr = match[3];
  if (!dayStr || !monStr || !yearStr) return null;

  const monIndex = MONTHS[monStr];
  if (monIndex === undefined) return null;

  const monthNum = String(monIndex + 1).padStart(2, "0");
  const iso = `${yearStr}-${monthNum}-${dayStr}`;
  const monTitle = monStr.charAt(0) + monStr.slice(1).toLowerCase();
  const label = `${Number(dayStr)} ${monTitle} ${yearStr}`;

  return { iso, raw: `${dayStr}${monStr}${yearStr}`, label };
}

function parseStrike(raw?: string): number | null {
  if (!raw) return null;
  const num = Number(raw.trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  // Angel One OpenAPIScripMaster stores strike prices multiplied by 100.
  const scaled = num / 100;
  return Math.round(scaled * 100) / 100;
}

function parseLotSize(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const num = Number(raw.trim());
  if (!Number.isInteger(num) || num <= 0) return fallback;
  return num;
}

function parseTickSize(raw: string | undefined): number {
  if (!raw) return 0.05;
  const num = Number(raw.trim());
  if (!Number.isFinite(num) || num <= 0) return 0.05;
  const scaled = num >= 1 ? num / 100 : num;
  return Math.round(scaled * 100) / 100 || 0.05;
}

async function loadFnoCatalog(): Promise<FnoCatalogSnapshot> {
  const todayIst = getTodayIst();
  if (fnoCache && fnoCache.builtDateIst === todayIst && fnoCache.expiresAt > Date.now()) {
    return fnoCache;
  }
  if (fnoPromise) return fnoPromise;

  fnoPromise = (async () => {
    try {
      const response = await fetch(INSTRUMENT_MASTER_URL, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`Instrument master request failed (${response.status}).`);
      }

      const rawList = (await response.json()) as RawInstrument[];
      if (!Array.isArray(rawList)) {
        throw new Error("Instrument master response was invalid.");
      }

      const buckets: Record<InstrumentKey, InstrumentBucket> = {
        NIFTY: { options: [], futures: [] },
        BANKNIFTY: { options: [], futures: [] },
        FINNIFTY: { options: [], futures: [] },
      };

      const seenTokens = new Set<string>();

      for (const item of rawList) {
        if (item.exch_seg !== "NFO") continue;
        const instType = item.instrumenttype?.trim().toUpperCase();
        if (instType !== "OPTIDX" && instType !== "FUTIDX") continue;

        const nameUpper = item.name?.trim().toUpperCase() as InstrumentKey | undefined;
        if (!nameUpper || !SUPPORTED_INSTRUMENTS.has(nameUpper)) continue;

        const token = item.token?.trim();
        const tradingSymbol = item.symbol?.trim();
        if (!token || !/^\d+$/.test(token) || !tradingSymbol) continue;
        if (seenTokens.has(token)) continue;

        const expiry = parseExpiry(item.expiry);
        if (!expiry || expiry.iso < todayIst) continue;

        const lotSize = parseLotSize(item.lotsize, FALLBACK_LOT_SIZE[nameUpper]);
        const tickSize = parseTickSize(item.tick_size);

        if (instType === "OPTIDX") {
          const symUpper = tradingSymbol.toUpperCase();
          const optionType: "CE" | "PE" | null = symUpper.endsWith("CE")
            ? "CE"
            : symUpper.endsWith("PE")
              ? "PE"
              : null;
          if (!optionType) continue;

          const strike = parseStrike(item.strike);
          if (strike === null) continue;

          seenTokens.add(token);
          buckets[nameUpper].options.push({
            token,
            tradingSymbol,
            strike,
            optionType,
            expiryIso: expiry.iso,
            expiryRaw: expiry.raw,
            expiryLabel: expiry.label,
            lotSize,
            tickSize,
          });
        } else {
          seenTokens.add(token);
          buckets[nameUpper].futures.push({
            token,
            tradingSymbol,
            expiryIso: expiry.iso,
            expiryRaw: expiry.raw,
            expiryLabel: expiry.label,
            lotSize,
            tickSize,
          });
        }
      }

      const keys: InstrumentKey[] = ["NIFTY", "BANKNIFTY", "FINNIFTY"];
      for (const key of keys) {
        buckets[key].futures.sort((a, b) => a.expiryIso.localeCompare(b.expiryIso));
      }

      const snapshot: FnoCatalogSnapshot = {
        buckets,
        builtDateIst: todayIst,
        updatedAt: new Date().toISOString(),
        expiresAt: Date.now() + CATALOG_CACHE_MS,
      };
      fnoCache = snapshot;
      return snapshot;
    } catch (error) {
      if (fnoCache) {
        console.warn("F&O catalog refresh failed; serving stale cache", error);
        return fnoCache;
      }
      throw error;
    }
  })().finally(() => {
    fnoPromise = undefined;
  });

  return fnoPromise;
}

function buildExpiriesList(options: FnoOptionContract[], todayIst: string): FnoExpiryInfo[] {
  const uniqueMap = new Map<string, { iso: string; raw: string; label: string }>();
  for (const opt of options) {
    if (opt.expiryIso < todayIst) continue;
    if (!uniqueMap.has(opt.expiryIso)) {
      uniqueMap.set(opt.expiryIso, {
        iso: opt.expiryIso,
        raw: opt.expiryRaw,
        label: opt.expiryLabel,
      });
    }
  }

  const sorted = Array.from(uniqueMap.values()).sort((a, b) => a.iso.localeCompare(b.iso));

  // Track the final expiry listed in each YYYY-MM month to tag monthly expiries.
  const lastInMonth = new Map<string, string>();
  for (const item of sorted) {
    const ym = item.iso.slice(0, 7);
    lastInMonth.set(ym, item.iso);
  }

  return sorted.slice(0, MAX_EXPIRIES_RETURNED).map((item) => ({
    ...item,
    isMonthly: lastInMonth.get(item.iso.slice(0, 7)) === item.iso,
  }));
}

export const Route = createFileRoute("/api/public/fno-contracts")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const rawInstrument = (url.searchParams.get("instrument") ?? "NIFTY").trim().toUpperCase();
          if (
            rawInstrument !== "NIFTY" &&
            rawInstrument !== "BANKNIFTY" &&
            rawInstrument !== "FINNIFTY"
          ) {
            return Response.json(
              {
                status: "INVALID_REQUEST",
                message: "Instrument must be NIFTY, BANKNIFTY, or FINNIFTY.",
              },
              { status: 400, headers: { "cache-control": "no-store" } },
            );
          }

          const instrument = rawInstrument as InstrumentKey;
          const requestedExpiry = url.searchParams.get("expiry")?.trim() ?? "";
          const rawSpot = Number(url.searchParams.get("spot"));
          const spotUsed = Number.isFinite(rawSpot) && rawSpot > 0 ? rawSpot : 0;

          const rawRadius = Number(url.searchParams.get("radius"));
          const radius = Number.isFinite(rawRadius)
            ? Math.min(MAX_STRIKE_RADIUS, Math.max(MIN_STRIKE_RADIUS, Math.floor(rawRadius)))
            : DEFAULT_STRIKE_RADIUS;

          const snapshot = await loadFnoCatalog();
          const todayIst = getTodayIst();
          const bucket = snapshot.buckets[instrument];

          const availableExpiries = buildExpiriesList(bucket.options, todayIst);
          const matchedExpiry = availableExpiries.find((item) => item.iso === requestedExpiry);
          const selectedExpiry = matchedExpiry ?? availableExpiries[0] ?? null;

          const futures = bucket.futures
            .filter((fut) => fut.expiryIso >= todayIst)
            .slice(0, MAX_FUTURES_RETURNED);

          let strikes: FnoStrikeRow[] = [];
          let atmStrike = 0;
          let strikeStep = FALLBACK_STRIKE_STEP[instrument];

          if (selectedExpiry) {
            const rowMap = new Map<number, FnoStrikeRow>();
            for (const opt of bucket.options) {
              if (opt.expiryIso !== selectedExpiry.iso) continue;
              let row = rowMap.get(opt.strike);
              if (!row) {
                row = { strike: opt.strike, ce: null, pe: null };
                rowMap.set(opt.strike, row);
              }
              if (opt.optionType === "CE") row.ce = opt;
              else row.pe = opt;
            }

            const allRows = Array.from(rowMap.values()).sort((a, b) => a.strike - b.strike);

            if (allRows.length > 0) {
              let atmIndex = Math.floor(allRows.length / 2);
              if (spotUsed > 0) {
                let bestDiff = Infinity;
                for (let i = 0; i < allRows.length; i++) {
                  const row = allRows[i];
                  if (!row) continue;
                  const diff = Math.abs(row.strike - spotUsed);
                  if (diff < bestDiff) {
                    bestDiff = diff;
                    atmIndex = i;
                  }
                }
              }

              const start = Math.max(0, atmIndex - radius);
              const end = Math.min(allRows.length, atmIndex + radius + 1);
              strikes = allRows.slice(start, end);

              const atmRow = allRows[atmIndex];
              if (atmRow) atmStrike = atmRow.strike;

              let minStep = Infinity;
              for (let i = 1; i < strikes.length; i++) {
                const prev = strikes[i - 1];
                const curr = strikes[i];
                if (!prev || !curr) continue;
                const diff = curr.strike - prev.strike;
                if (diff > 0 && diff < minStep) minStep = diff;
              }
              if (Number.isFinite(minStep) && minStep > 0) {
                strikeStep = Number(minStep.toFixed(2));
              }
            }
          }

          const firstOptionRow = strikes.find((row) => row.ce !== null || row.pe !== null);
          const lotSize =
            futures[0]?.lotSize ??
            firstOptionRow?.ce?.lotSize ??
            firstOptionRow?.pe?.lotSize ??
            FALLBACK_LOT_SIZE[instrument];

          return Response.json(
            {
              status: "OK",
              instrument,
              lotSize,
              strikeStep,
              atmStrike,
              spotUsed,
              selectedExpiry,
              availableExpiries,
              strikes,
              futures,
              spotTokens: SPOT_TOKENS,
              updatedAt: snapshot.updatedAt,
            },
            {
              headers: {
                "cache-control": "public, max-age=1800, stale-while-revalidate=86400",
              },
            },
          );
        } catch (error) {
          console.error("fno-contracts error", error);
          const message =
            error instanceof Error ? error.message : "F&O contract catalog is unavailable.";
          return Response.json(
            { status: "UPSTREAM_ERROR", message },
            { status: 502, headers: { "cache-control": "no-store" } },
          );
        }
      },
    },
  },
});
