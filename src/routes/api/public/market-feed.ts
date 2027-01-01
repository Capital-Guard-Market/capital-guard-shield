import { createFileRoute } from "@tanstack/react-router";

type Exchange = "NSE" | "BSE" | "NFO";

const DEFAULT_TOKENS: Record<string, string> = {
  "99926000": "NIFTY",
  "99926009": "BANKNIFTY",
  "99926037": "FINNIFTY",
  "2885": "RELIANCE",
  "11536": "TCS",
  "1333": "HDFCBANK",
};

const AUTH_TTL_MS = 20 * 60 * 1000;
const QUOTE_CACHE_MS = 1_500;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_BATCH_TOKENS = 50;
const MAX_CACHE_ENTRIES = 20;

type AngelSession = { jwt: string; expiresAt: number };

type Quote = {
  token: string;
  exchange: Exchange;
  symbol: string;
  ltp: number;
  change: number;
  changePercent: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

type CachedQuotes = {
  quotes: Quote[];
  timestamp: string;
  expiresAt: number;
};

let angelSession: AngelSession | undefined;
let loginPromise: Promise<string> | undefined;
const batchCache = new Map<string, CachedQuotes>();
const inFlightBatches = new Map<string, Promise<Quote[]>>();

/** Decode a Base32 (RFC 4648) secret into raw bytes — no external packages. */
function base32ToBytes(secret: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = secret.replace(/=+$/, "").replace(/\s/g, "").toUpperCase();
  let bits = "";
  for (const ch of clean) {
    const val = alphabet.indexOf(ch);
    if (val === -1) continue;
    bits += val.toString(2).padStart(5, "0");
  }
  const bytes = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  return bytes;
}

/** RFC 6238 TOTP (SHA-1, 30s step, 6 digits) using Web Crypto. */
async function getTotp(secret: string): Promise<string> {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = new Uint8Array(8);
  let tmp = counter;
  for (let i = 7; i >= 0; i--) {
    msg[i] = tmp & 0xff;
    tmp = Math.floor(tmp / 256);
  }
  const key = await crypto.subtle.importKey(
    "raw",
    base32ToBytes(secret) as unknown as ArrayBuffer,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg as unknown as ArrayBuffer));
  const lastByte = sig.at(-1);
  if (lastByte === undefined) throw new Error("Unable to generate TOTP.");
  const offset = lastByte & 0x0f;
  const byte0 = sig[offset];
  const byte1 = sig[offset + 1];
  const byte2 = sig[offset + 2];
  const byte3 = sig[offset + 3];
  if (byte0 === undefined || byte1 === undefined || byte2 === undefined || byte3 === undefined) {
    throw new Error("Invalid TOTP signature.");
  }
  const code =
    (((byte0 & 0x7f) << 24) |
      ((byte1 & 0xff) << 16) |
      ((byte2 & 0xff) << 8) |
      (byte3 & 0xff)) %
    1000000;
  return code.toString().padStart(6, "0");
}

function angelHeaders(apiKey: string, jwt?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-UserType": "USER",
    "X-SourceID": "WEB",
    "X-ClientLocalIP": "192.168.1.1",
    "X-ClientPublicIP": "106.193.147.98",
    "X-MACAddress": "fe80::216e:6507:4b90:3719",
    "X-PrivateKey": apiKey,
  };
  if (jwt) headers["Authorization"] = `Bearer ${jwt}`;
  return headers;
}

async function readAngelJson<T>(response: Response, operation: string): Promise<T> {
  const body = await response.text();
  let payload: unknown;

  try {
    payload = JSON.parse(body);
  } catch {
    const detail = body.trim().slice(0, 200) || "empty response";
    throw new Error(`Angel One ${operation} returned ${response.status}: ${detail}`);
  }

  if (!response.ok) {
    const message =
      typeof payload === "object" && payload !== null && "message" in payload
        ? String((payload as Record<string, unknown>)["message"])
        : response.statusText;
    throw new Error(`Angel One ${operation} failed (${response.status}): ${message}`);
  }

  return payload as T;
}

function isSessionError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /401|unauthor|token|session|expired|ag8001|ag8002|ab1007/i.test(error.message)
  );
}

async function login(apiKey: string, clientCode: string, pin: string, totpSecret: string) {
  if (angelSession && angelSession.expiresAt > Date.now()) return angelSession.jwt;
  if (loginPromise) return loginPromise;

  loginPromise = (async () => {
    const totp = await getTotp(totpSecret);
    const response = await fetch(
      "https://apiconnect.angelbroking.com/rest/auth/angelbroking/user/v1/loginByPassword",
      {
        method: "POST",
        headers: angelHeaders(apiKey),
        body: JSON.stringify({ clientcode: clientCode, password: pin, totp }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    const data = await readAngelJson<{
      status?: boolean;
      errorcode?: string;
      message?: string;
      data?: { jwtToken?: string };
    }>(response, "login");
    const jwt = data.data?.jwtToken;
    if (!data.status || !jwt) {
      const code = data.errorcode ? ` [${data.errorcode}]` : "";
      throw new Error(`${data.message || "SmartAPI authentication failed."}${code}`);
    }
    angelSession = { jwt, expiresAt: Date.now() + AUTH_TTL_MS };
    return jwt;
  })().finally(() => {
    loginPromise = undefined;
  });

  return loginPromise;
}

async function fetchQuotes(
  apiKey: string,
  jwt: string,
  exchangeTokens: Partial<Record<Exchange, string[]>>,
): Promise<Quote[]> {
  const tokenToExchange = new Map<string, Exchange>();
  for (const [exch, tokens] of Object.entries(exchangeTokens)) {
    if (exch !== "NSE" && exch !== "BSE" && exch !== "NFO") continue;
    if (!tokens) continue;
    for (const token of tokens) {
      tokenToExchange.set(token, exch);
    }
  }

  const response = await fetch(
    "https://apiconnect.angelbroking.com/rest/secure/angelbroking/market/v1/quote",
    {
      method: "POST",
      headers: angelHeaders(apiKey, jwt),
      body: JSON.stringify({ mode: "FULL", exchangeTokens }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  const data = await readAngelJson<{
    status?: boolean;
    errorcode?: string;
    data?: { fetched?: Array<Record<string, unknown>> };
    message?: string;
  }>(response, "quote request");
  if (data.status === false) {
    const code = data.errorcode ? ` [${data.errorcode}]` : "";
    throw new Error(`${data.message || "SmartAPI quote request failed."}${code}`);
  }

  return (data.data?.fetched ?? []).map((quote) => {
    const token = String(quote["symbolToken"] ?? "");
    const rawExch = String(quote["exchange"] ?? "").toUpperCase();
    const exchange: Exchange =
      rawExch === "NSE" || rawExch === "BSE" || rawExch === "NFO"
        ? rawExch
        : tokenToExchange.get(token) ?? "NSE";
    const defaultSymbol = exchange === "NSE" ? DEFAULT_TOKENS[token] : undefined;

    return {
      token,
      exchange,
      symbol: defaultSymbol ?? String(quote["tradingSymbol"] ?? token),
      ltp: Number(quote["ltp"] ?? 0),
      change: Number(quote["netChange"] ?? 0),
      changePercent: Number(quote["percentChange"] ?? 0),
      open: Number(quote["open"] ?? 0),
      high: Number(quote["high"] ?? 0),
      low: Number(quote["low"] ?? 0),
      close: Number(quote["close"] ?? 0),
    };
  });
}

function parseTokenList(raw: string | null): string[] | null {
  if (!raw || raw.trim() === "") return [];
  const parts = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const unique = new Set<string>();
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    unique.add(part);
  }
  return Array.from(unique);
}

function buildCacheKey(exchangeTokens: Partial<Record<Exchange, string[]>>): string {
  const exchanges: Exchange[] = ["NSE", "BSE", "NFO"];
  const segments: string[] = [];
  for (const exch of exchanges) {
    const tokens = exchangeTokens[exch];
    if (!tokens || tokens.length === 0) continue;
    const sorted = [...tokens].sort();
    segments.push(`${exch}:${sorted.join(",")}`);
  }
  return segments.join("|");
}

function setCacheEntry(key: string, entry: CachedQuotes): void {
  if (batchCache.has(key)) {
    batchCache.delete(key);
  } else if (batchCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = batchCache.keys().next().value;
    if (oldestKey !== undefined) {
      batchCache.delete(oldestKey);
    }
  }
  batchCache.set(key, entry);
}

async function fetchQuotesWithRetry(
  apiKey: string,
  clientCode: string,
  pin: string,
  totpSecret: string,
  exchangeTokens: Partial<Record<Exchange, string[]>>,
): Promise<{ quotes: Quote[]; timestamp: string }> {
  const key = buildCacheKey(exchangeTokens);
  const cached = batchCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { quotes: cached.quotes, timestamp: cached.timestamp };
  }

  let promise = inFlightBatches.get(key);
  if (!promise) {
    promise = (async () => {
      const jwt = await login(apiKey, clientCode, pin, totpSecret);
      try {
        return await fetchQuotes(apiKey, jwt, exchangeTokens);
      } catch (error) {
        if (!isSessionError(error)) throw error;
        angelSession = undefined;
        const freshJwt = await login(apiKey, clientCode, pin, totpSecret);
        return fetchQuotes(apiKey, freshJwt, exchangeTokens);
      }
    })().finally(() => {
      inFlightBatches.delete(key);
    });
    inFlightBatches.set(key, promise);
  }

  const quotes = await promise;
  const timestamp = new Date().toISOString();
  if (quotes.length > 0) {
    setCacheEntry(key, { quotes, timestamp, expiresAt: Date.now() + QUOTE_CACHE_MS });
  }
  return { quotes, timestamp };
}

export const Route = createFileRoute("/api/public/market-feed")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const noStore = { "cache-control": "no-store" };
        const url = new URL(request.url);

        const rawExchange = url.searchParams.get("exchange");
        const rawToken = url.searchParams.get("token");
        const isInstrumentQuote = rawExchange !== null || rawToken !== null;

        const rawNse = url.searchParams.get("nse");
        const rawBse = url.searchParams.get("bse");
        const rawNfo = url.searchParams.get("nfo");
        const isBatchQuote = rawNse !== null || rawBse !== null || rawNfo !== null;

        let batchExchangeTokens: Partial<Record<Exchange, string[]>> | null = null;

        if (isInstrumentQuote) {
          const exchUpper = rawExchange?.toUpperCase() ?? "";
          if (
            (exchUpper !== "NSE" && exchUpper !== "BSE" && exchUpper !== "NFO") ||
            !rawToken ||
            !/^\d+$/.test(rawToken)
          ) {
            return Response.json(
              {
                status: "INVALID_REQUEST",
                message: "Provide a valid NSE/BSE/NFO exchange and numeric token.",
              },
              { status: 400, headers: noStore },
            );
          }
        } else if (isBatchQuote) {
          const nseTokens = parseTokenList(rawNse);
          const bseTokens = parseTokenList(rawBse);
          const nfoTokens = parseTokenList(rawNfo);
          if (nseTokens === null || bseTokens === null || nfoTokens === null) {
            return Response.json(
              {
                status: "INVALID_REQUEST",
                message: "Batch token parameters must contain comma-separated numeric tokens.",
              },
              { status: 400, headers: noStore },
            );
          }
          const totalCount = nseTokens.length + bseTokens.length + nfoTokens.length;
          if (totalCount === 0 || totalCount > MAX_BATCH_TOKENS) {
            return Response.json(
              {
                status: "INVALID_REQUEST",
                message: `Provide between 1 and ${MAX_BATCH_TOKENS} total tokens per batch request.`,
              },
              { status: 400, headers: noStore },
            );
          }
          batchExchangeTokens = {};
          if (nseTokens.length > 0) batchExchangeTokens.NSE = nseTokens;
          if (bseTokens.length > 0) batchExchangeTokens.BSE = bseTokens;
          if (nfoTokens.length > 0) batchExchangeTokens.NFO = nfoTokens;
        }

        const apiKey = process.env["ANGEL_API_KEY"];
        const clientCode = process.env["ANGEL_CLIENT_CODE"];
        const pin = process.env["ANGEL_PIN"];
        const totpSecret = process.env["ANGEL_TOTP_SECRET"];

        if (!apiKey || !clientCode || !pin || !totpSecret) {
          return Response.json(
            {
              status: "FALLBACK_OFFLINE",
              message: "Angel One credentials are not configured.",
              quotes: [],
            },
            { headers: noStore },
          );
        }

        try {
          if (isInstrumentQuote && rawExchange && rawToken) {
            const exch = rawExchange.toUpperCase() as Exchange;
            const { quotes, timestamp } = await fetchQuotesWithRetry(
              apiKey,
              clientCode,
              pin,
              totpSecret,
              { [exch]: [rawToken] },
            );
            const quote = quotes[0] ?? null;
            return Response.json(
              {
                status: quote ? "LIVE_CONNECTED" : "NO_DATA",
                timestamp,
                quote,
              },
              { headers: noStore },
            );
          }

          const targetTokens: Partial<Record<Exchange, string[]>> =
            batchExchangeTokens ?? { NSE: Object.keys(DEFAULT_TOKENS) };

          const { quotes, timestamp } = await fetchQuotesWithRetry(
            apiKey,
            clientCode,
            pin,
            totpSecret,
            targetTokens,
          );

          return Response.json(
            {
              status: quotes.length > 0 ? "LIVE_CONNECTED" : "NO_DATA",
              timestamp,
              quotes,
            },
            { headers: noStore },
          );
        } catch (error) {
          console.error("market-feed error", error);
          return Response.json(
            { status: "SERVER_ERROR", message: "Market feed unavailable.", quotes: [] },
            { headers: noStore },
          );
        }
      },
    },
  },
});
