import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  ShieldAlert,
  Zap,
  Lock,
  Percent,
  Layers,
  AlertTriangle,
  ArrowRight,
  SlidersHorizontal,
  TrendingUp,
  TrendingDown,
  Activity,
  Radio,
  Target,
  RefreshCw,
  Loader2,
} from "lucide-react";

export const Route = createFileRoute("/arena")({
  component: ArenaPage,
});

type InstrumentKey = "NIFTY" | "BANKNIFTY" | "FINNIFTY";

interface SpotQuote {
  token: string;
  ltp: number;
  change: number;
  changePercent: number;
  close: number;
}

interface FnoOptionContract {
  token: string;
  tradingSymbol: string;
  strike: number;
  optionType: "CE" | "PE";
  expiryIso: string;
  expiryRaw: string;
  expiryLabel: string;
  lotSize: number;
  tickSize: number;
}

interface FnoFutureContract {
  token: string;
  tradingSymbol: string;
  expiryIso: string;
  expiryRaw: string;
  expiryLabel: string;
  lotSize: number;
  tickSize: number;
}

interface FnoExpiryInfo {
  iso: string;
  raw: string;
  label: string;
  isMonthly: boolean;
}

interface FnoStrikeRow {
  strike: number;
  ce: FnoOptionContract | null;
  pe: FnoOptionContract | null;
}

interface FnoChainData {
  instrument: InstrumentKey;
  lotSize: number;
  strikeStep: number;
  atmStrike: number;
  selectedExpiry: FnoExpiryInfo | null;
  availableExpiries: FnoExpiryInfo[];
  strikes: FnoStrikeRow[];
  futures: FnoFutureContract[];
}

interface ApiQuote {
  token?: string;
  exchange?: string;
  symbol?: string;
  ltp?: number;
  change?: number;
  changePercent?: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
}

interface MarketFeedResponse {
  status?: string;
  message?: string;
  timestamp?: string;
  quotes?: ApiQuote[];
}

interface ActivePosition {
  id: string;
  instrument: InstrumentKey;
  strike: number;
  type: "CE" | "PE" | "FUT";
  assetType: "OPTION" | "FUTURE";
  tradingSymbol: string;
  token: string;
  expiry: string;
  lotSize: number;
  lots: number;
  orderType: "MARKET";
  feedMode: "SMARTAPI_LIVE";
  buyPrice: number;
  currentPrice: number;
  qty: number;
  sl: number;
  target?: number;
  pnl: number;
  orderId: string;
  productType: "INTRADAY" | "CARRYFORWARD";
  entryTime: string;
  date: string;
  status: "OPEN" | "CLOSED";
}

const SPOT_TOKENS: Record<InstrumentKey, string> = {
  NIFTY: "99926000",
  BANKNIFTY: "99926009",
  FINNIFTY: "99926037",
};

const ALL_SPOT_TOKENS_CSV = `${SPOT_TOKENS.NIFTY},${SPOT_TOKENS.BANKNIFTY},${SPOT_TOKENS.FINNIFTY}`;
const INSTRUMENTS: InstrumentKey[] = ["NIFTY", "BANKNIFTY", "FINNIFTY"];
const FALLBACK_LOT_SIZES: Record<InstrumentKey, number> = {
  NIFTY: 65,
  BANKNIFTY: 30,
  FINNIFTY: 60,
};

const POLL_INTERVAL_MS = 4_000;
const MAX_NFO_TOKENS_PER_POLL = 47; // Leaves room for 3 spot index tokens inside SmartAPI's 50-token cap.
const FUTURES_MARGIN_FACTOR = 0.15; // Simplified ~15% notional margin estimate for paper sizing.

const getTodayIST = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

const getNowTimeIST = () =>
  new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(new Date());

function isMarketPollingWindow(now: Date = new Date()): boolean {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);

    const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
    if (weekday === "Sat" || weekday === "Sun") return false;

    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    const minute = Number(parts.find((p) => p.type === "minute")?.value);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return true;

    const mins = hour * 60 + minute;
    // Mon-Fri 09:14 IST to 15:46 IST
    return mins >= 9 * 60 + 14 && mins <= 15 * 60 + 46;
  } catch {
    return true;
  }
}

function emptySpotMap(): Record<InstrumentKey, SpotQuote> {
  return {
    NIFTY: { token: SPOT_TOKENS.NIFTY, ltp: 0, change: 0, changePercent: 0, close: 0 },
    BANKNIFTY: { token: SPOT_TOKENS.BANKNIFTY, ltp: 0, change: 0, changePercent: 0, close: 0 },
    FINNIFTY: { token: SPOT_TOKENS.FINNIFTY, ltp: 0, change: 0, changePercent: 0, close: 0 },
  };
}

function ArenaPage() {
  // --- ROLLING CAPITAL & GUARDRAIL STATE ---
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [guardrailPercent, setGuardrailPercent] = useState<5 | 10 | 20>(5);
  const [optionsCapital, setOptionsCapital] = useState<number>(1000000);
  const [futuresCapital, setFuturesCapital] = useState<number>(5000000);
  const [maxTrades, setMaxTrades] = useState<number>(5);
  const [productType, setProductType] = useState<"INTRADAY" | "CARRYFORWARD">("INTRADAY");

  // --- LIVE FEED & CONTRACT CHAIN STATE ---
  const [spots, setSpots] = useState<Record<InstrumentKey, SpotQuote>>(emptySpotMap);
  const [nfoQuotes, setNfoQuotes] = useState<Record<string, ApiQuote>>({});
  const [chain, setChain] = useState<FnoChainData | null>(null);
  const [chainStatus, setChainStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [chainError, setChainError] = useState<string>("");
  const [requestedExpiryByInst, setRequestedExpiryByInst] = useState<Record<InstrumentKey, string>>({
    NIFTY: "",
    BANKNIFTY: "",
    FINNIFTY: "",
  });
  const [recenterTick, setRecenterTick] = useState<number>(0);

  const [feedMessage, setFeedMessage] = useState<string>("");
  const [pollingMode, setPollingMode] = useState<"active" | "hidden" | "closed" | "offline">("active");
  const [lastUpdated, setLastUpdated] = useState<string>("");
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const manualRefreshRef = useRef<(() => void) | null>(null);

  // --- ORDER TICKET STATE ---
  const [selectedInstrument, setSelectedInstrument] = useState<InstrumentKey>("NIFTY");
  const [activeTab, setActiveTab] = useState<"OPTIONS" | "FUTURES">("OPTIONS");
  const [selectedStrike, setSelectedStrike] = useState<number>(0);
  const [optionType, setOptionType] = useState<"CE" | "PE">("CE");
  const [selectedFutureToken, setSelectedFutureToken] = useState<string>("");
  const [lotsInput, setLotsInput] = useState<string>("1");
  const [customSlPrice, setCustomSlPrice] = useState<string>("");
  const [customTargetPrice, setCustomTargetPrice] = useState<string>("");
  const [executedTradesCount, setExecutedTradesCount] = useState<number>(0);
  const [todayRealizedPnL, setTodayRealizedPnL] = useState<number>(0);
  const [orderMessage, setOrderMessage] = useState<{ type: "success" | "error"; text: string } | null>(
    null,
  );

  const lastSlInitKeyRef = useRef<string>("");
  const spotsRef = useRef<Record<InstrumentKey, SpotQuote>>(spots);
  useEffect(() => {
    spotsRef.current = spots;
  }, [spots]);

  const applyQuotePayload = useCallback((quotes: ApiQuote[]) => {
    if (quotes.length === 0) return;

    const spotUpdates: Partial<Record<InstrumentKey, SpotQuote>> = {};
    const nfoUpdates: Record<string, ApiQuote> = {};

    for (const q of quotes) {
      const token = String(q.token ?? "");
      const exch = String(q.exchange ?? "").toUpperCase();
      const ltp = Number(q.ltp ?? 0);
      if (!token) continue;

      if (exch === "NFO") {
        nfoUpdates[token] = q;
        continue;
      }

      if (exch === "NSE" && Number.isFinite(ltp) && ltp > 0) {
        const change = Number(q.change ?? 0);
        const changePercent = Number(q.changePercent ?? 0);
        const close = Number(q.close ?? 0);
        for (const inst of INSTRUMENTS) {
          if (SPOT_TOKENS[inst] === token) {
            spotUpdates[inst] = {
              token,
              ltp,
              change: Number.isFinite(change) ? change : 0,
              changePercent: Number.isFinite(changePercent) ? changePercent : 0,
              close: Number.isFinite(close) && close > 0 ? close : 0,
            };
          }
        }
      }
    }

    if (Object.keys(spotUpdates).length > 0) {
      setSpots((prev) => ({ ...prev, ...spotUpdates }));
    }
    if (Object.keys(nfoUpdates).length > 0) {
      setNfoQuotes((prev) => ({ ...prev, ...nfoUpdates }));
    }
  }, []);

  // --- LOAD GUARDRAILS & TODAY'S STATS (IST) ---
  useEffect(() => {
    try {
      const todayDate = getTodayIST();
      const savedRules = localStorage.getItem("capitalguard_rules");

      if (savedRules) {
        const parsed = JSON.parse(savedRules) as Record<string, unknown>;
        if (typeof parsed["optionsCapital"] === "number" && parsed["optionsCapital"] > 0) {
          setOptionsCapital(parsed["optionsCapital"]);
        }
        if (typeof parsed["futuresCapital"] === "number" && parsed["futuresCapital"] > 0) {
          setFuturesCapital(parsed["futuresCapital"]);
        }
        if (parsed["locked"] && parsed["date"] === todayDate) {
          const pct = parsed["guardrailPercent"];
          setGuardrailPercent(pct === 10 || pct === 20 ? pct : 5);
          const mt = parsed["maxTrades"];
          setMaxTrades(typeof mt === "number" && mt > 0 ? mt : 5);
          setIsLocked(true);
        }
      }

      const savedPositions = localStorage.getItem("capitalguard_positions");
      if (savedPositions) {
        const parsedPos = JSON.parse(savedPositions) as unknown;
        if (Array.isArray(parsedPos)) {
          const todayPositions = parsedPos.filter(
            (p): p is Record<string, unknown> =>
              typeof p === "object" && p !== null && (p as Record<string, unknown>)["date"] === todayDate,
          );
          setExecutedTradesCount(todayPositions.length);
          const realized = todayPositions
            .filter((p) => p["status"] === "CLOSED")
            .reduce((sum, p) => sum + (Number(p["pnl"]) || 0), 0);
          setTodayRealizedPnL(Number(realized.toFixed(2)));
        }
      }
    } catch (e) {
      console.error("Failed to load arena state:", e);
    }
  }, []);

  // --- LOAD LIVE SPOTS + NFO CONTRACT CHAIN ---
  const requestedExpiry = requestedExpiryByInst[selectedInstrument];

  useEffect(() => {
    if (!isLocked) return;

    const controller = new AbortController();
    let disposed = false;

    setChainStatus("loading");
    setChainError("");

    const loadChain = async () => {
      try {
        let spotForInst = spotsRef.current[selectedInstrument].ltp;

        if (spotForInst <= 0) {
          const spotRes = await fetch(`/api/public/market-feed?nse=${ALL_SPOT_TOKENS_CSV}`, {
            signal: controller.signal,
          });
          if (spotRes.ok) {
            const spotData = (await spotRes.json()) as MarketFeedResponse;
            if (disposed || controller.signal.aborted) return;

            if (spotData.status === "FALLBACK_OFFLINE") {
              setPollingMode("offline");
              setFeedMessage("Angel One SmartAPI keys are not set in Vercel yet.");
              setChainStatus("error");
              setChainError("Add Angel One SmartAPI credentials in Vercel to load live prices.");
              return;
            }
            if (Array.isArray(spotData.quotes)) {
              applyQuotePayload(spotData.quotes);
              const matched = spotData.quotes.find(
                (q) =>
                  String(q.exchange ?? "").toUpperCase() === "NSE" &&
                  String(q.token ?? "") === SPOT_TOKENS[selectedInstrument],
              );
              const matchedLtp = Number(matched?.ltp ?? 0);
              if (Number.isFinite(matchedLtp) && matchedLtp > 0) {
                spotForInst = matchedLtp;
              }
            }
          }
        }

        const params = new URLSearchParams({
          instrument: selectedInstrument,
          radius: "5",
        });
        if (spotForInst > 0) {
          params.set("spot", spotForInst.toFixed(2));
        }
        if (requestedExpiry) {
          params.set("expiry", requestedExpiry);
        }

        const chainRes = await fetch(`/api/public/fno-contracts?${params.toString()}`, {
          signal: controller.signal,
        });
        const chainJson = (await chainRes.json()) as Partial<FnoChainData> & {
          status?: string;
          message?: string;
        };

        if (disposed || controller.signal.aborted) return;

        if (!chainRes.ok || chainJson.status !== "OK") {
          throw new Error(chainJson.message || "Failed to load F&O contracts.");
        }

        const loaded: FnoChainData = {
          instrument: selectedInstrument,
          lotSize:
            typeof chainJson.lotSize === "number" && chainJson.lotSize > 0
              ? chainJson.lotSize
              : FALLBACK_LOT_SIZES[selectedInstrument],
          strikeStep:
            typeof chainJson.strikeStep === "number" && chainJson.strikeStep > 0
              ? chainJson.strikeStep
              : 50,
          atmStrike: typeof chainJson.atmStrike === "number" ? chainJson.atmStrike : 0,
          selectedExpiry: chainJson.selectedExpiry ?? null,
          availableExpiries: Array.isArray(chainJson.availableExpiries)
            ? chainJson.availableExpiries
            : [],
          strikes: Array.isArray(chainJson.strikes) ? chainJson.strikes : [],
          futures: Array.isArray(chainJson.futures) ? chainJson.futures : [],
        };

        setChain(loaded);
        setSelectedStrike((prev) => {
          const exists = loaded.strikes.some((row) => row.strike === prev);
          if (exists && prev > 0) return prev;
          return loaded.atmStrike || loaded.strikes[0]?.strike || 0;
        });
        setSelectedFutureToken((prev) => {
          const exists = loaded.futures.some((f) => f.token === prev);
          if (exists && prev) return prev;
          return loaded.futures[0]?.token ?? "";
        });
        setChainStatus("ready");
      } catch (error) {
        if (disposed || controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
          return;
        }
        setChainStatus("error");
        setChainError(
          error instanceof Error ? error.message : "Could not load live F&O contracts.",
        );
      }
    };

    void loadChain();

    return () => {
      disposed = true;
      controller.abort();
    };
  }, [isLocked, selectedInstrument, requestedExpiry, recenterTick, applyQuotePayload]);

  // --- COLLECT NFO TOKENS FOR ONE BATCHED 4s POLL ---
  const nfoTokensKey = useMemo(() => {
    if (!chain || chain.instrument !== selectedInstrument) return "";
    const unique = new Set<string>();
    for (const row of chain.strikes) {
      if (row.ce?.token) unique.add(row.ce.token);
      if (row.pe?.token) unique.add(row.pe.token);
    }
    for (const fut of chain.futures) {
      if (fut.token) unique.add(fut.token);
    }
    return Array.from(unique).slice(0, MAX_NFO_TOKENS_PER_POLL).sort().join(",");
  }, [chain, selectedInstrument]);

  // --- QUOTA-SAFE 4s BATCH POLLING ---
  useEffect(() => {
    if (!isLocked) {
      manualRefreshRef.current = null;
      return;
    }

    let disposed = false;
    let inFlight = false;
    let timeoutId: number | undefined;
    let activeController: AbortController | undefined;

    setPollingMode(document.hidden ? "hidden" : isMarketPollingWindow() ? "active" : "closed");

    const clearTimer = () => {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
        timeoutId = undefined;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (disposed) return;
      if (document.hidden) {
        setPollingMode("hidden");
        return;
      }
      if (!isMarketPollingWindow()) {
        setPollingMode("closed");
        return;
      }
      setPollingMode("active");
      timeoutId = window.setTimeout(() => {
        void runFetch(false);
      }, POLL_INTERVAL_MS);
    };

    const runFetch = async (isManual: boolean) => {
      if (disposed || inFlight) return;
      clearTimer();
      inFlight = true;
      if (isManual) setIsRefreshing(true);

      const controller = new AbortController();
      activeController = controller;
      let stopPolling = false;

      try {
        const params = new URLSearchParams({ nse: ALL_SPOT_TOKENS_CSV });
        if (nfoTokensKey) {
          params.set("nfo", nfoTokensKey);
        }

        const response = await fetch(`/api/public/market-feed?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error("Market feed request failed.");
        }

        const data = (await response.json()) as MarketFeedResponse;
        if (disposed || controller.signal.aborted) return;

        if (data.status === "FALLBACK_OFFLINE") {
          setPollingMode("offline");
          setFeedMessage("Angel One SmartAPI keys are not set in Vercel yet.");
          stopPolling = true;
          return;
        }

        if (Array.isArray(data.quotes) && data.quotes.length > 0) {
          applyQuotePayload(data.quotes);
          setFeedMessage("");
          setLastUpdated(getNowTimeIST());
        } else {
          setFeedMessage(data.message || "Waiting for market quotes.");
        }
      } catch (error) {
        if (
          !disposed &&
          !controller.signal.aborted &&
          !(error instanceof Error && error.name === "AbortError")
        ) {
          setFeedMessage("Unable to reach the market quote server.");
        }
      } finally {
        if (activeController === controller) {
          inFlight = false;
          activeController = undefined;
        }
        if (isManual && !disposed) {
          setIsRefreshing(false);
        }
        if (!disposed && !controller.signal.aborted && !stopPolling) {
          scheduleNext();
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearTimer();
        activeController?.abort();
        setPollingMode("hidden");
      } else if (isMarketPollingWindow()) {
        setPollingMode("active");
        void runFetch(false);
      } else {
        setPollingMode("closed");
      }
    };

    manualRefreshRef.current = () => {
      void runFetch(true);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    // Fetch once immediately on open/change so latest live or closing quotes show right away.
    void runFetch(false);

    return () => {
      disposed = true;
      manualRefreshRef.current = null;
      clearTimer();
      activeController?.abort();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isLocked, nfoTokensKey, applyQuotePayload]);

  // --- GUARDRAIL & SELECTED CONTRACT CALCULATIONS ---
  const calculatedOptionsMaxLoss = (optionsCapital * guardrailPercent) / 100;
  const calculatedFuturesMaxLoss = (futuresCapital * guardrailPercent) / 100;
  const activeCapitalPool = activeTab === "OPTIONS" ? optionsCapital : futuresCapital;
  const activeMaxLoss =
    activeTab === "OPTIONS" ? calculatedOptionsMaxLoss : calculatedFuturesMaxLoss;

  const currentChain = chain && chain.instrument === selectedInstrument ? chain : null;
  const currentSpotData = spots[selectedInstrument];
  const currentSpotLtp = currentSpotData.ltp;

  const activeOptionRow = currentChain?.strikes.find((row) => row.strike === selectedStrike) ?? null;
  const selectedOptionContract =
    activeOptionRow ? (optionType === "CE" ? activeOptionRow.ce : activeOptionRow.pe) : null;

  const selectedFutureContract =
    currentChain?.futures.find((f) => f.token === selectedFutureToken) ??
    currentChain?.futures[0] ??
    null;

  const isOptionMode = activeTab === "OPTIONS";
  const activeToken = isOptionMode
    ? selectedOptionContract?.token ?? ""
    : selectedFutureContract?.token ?? "";
  const activeSymbol = isOptionMode
    ? selectedOptionContract?.tradingSymbol ?? ""
    : selectedFutureContract?.tradingSymbol ?? "";
  const activeExpiryLabel = isOptionMode
    ? selectedOptionContract?.expiryLabel ?? currentChain?.selectedExpiry?.label ?? "—"
    : selectedFutureContract?.expiryLabel ?? "—";
  const currentLotSize = isOptionMode
    ? selectedOptionContract?.lotSize ?? currentChain?.lotSize ?? FALLBACK_LOT_SIZES[selectedInstrument]
    : selectedFutureContract?.lotSize ?? currentChain?.lotSize ?? FALLBACK_LOT_SIZES[selectedInstrument];

  const activeQuote = activeToken ? nfoQuotes[activeToken] : undefined;
  const rawActiveLtp = Number(activeQuote?.ltp ?? 0);
  const selectedContractLtp = Number.isFinite(rawActiveLtp) && rawActiveLtp > 0 ? rawActiveLtp : 0;
  const hasLivePrice = selectedContractLtp > 0 && activeToken.length > 0;

  const activeContractKey = `${selectedInstrument}:${activeTab}:${activeToken}`;

  // Initialize default SL to -20% ONCE per selected contract (never overwrite user edits on live ticks).
  useEffect(() => {
    if (!activeToken || !hasLivePrice) return;
    if (lastSlInitKeyRef.current === activeContractKey) return;
    lastSlInitKeyRef.current = activeContractKey;
    const defaultSl = Number((selectedContractLtp * 0.8).toFixed(2));
    setCustomSlPrice(defaultSl.toFixed(2));
    setCustomTargetPrice("");
    setOrderMessage(null);
  }, [activeContractKey, activeToken, hasLivePrice, selectedContractLtp]);

  const marginPerUnit = isOptionMode
    ? selectedContractLtp
    : selectedContractLtp * FUTURES_MARGIN_FACTOR;

  const maxLotsByCapital =
    marginPerUnit > 0 && currentLotSize > 0
      ? Math.max(1, Math.floor(activeCapitalPool / (marginPerUnit * currentLotSize)))
      : 1;

  const parsedLots = lotsInput.trim() === "" ? NaN : Number(lotsInput);
  const isLotsInvalid = !Number.isInteger(parsedLots) || parsedLots < 1;
  const validLots = isLotsInvalid ? 0 : parsedLots;
  const totalQuantity = validLots * currentLotSize;
  const notionalValue = totalQuantity * selectedContractLtp;
  const estimatedMargin = isOptionMode ? notionalValue : notionalValue * FUTURES_MARGIN_FACTOR;
  const isMarginExceeded = hasLivePrice && !isLotsInvalid && estimatedMargin > activeCapitalPool;

  // Hard Stop-Loss boundary: -20% below current market entry price, and strictly below entry for Buy
  const maxAllowedSlPrice = hasLivePrice ? Number((selectedContractLtp * 0.8).toFixed(2)) : 0;
  const parsedSl = customSlPrice.trim() === "" ? NaN : Number(customSlPrice);
  const isSlMissing = Number.isNaN(parsedSl) || parsedSl <= 0;
  const isSlBelowFloor = hasLivePrice && !isSlMissing && parsedSl < maxAllowedSlPrice;
  const isSlAboveEntry = hasLivePrice && !isSlMissing && parsedSl >= selectedContractLtp;
  const isSlInvalid = isSlMissing || isSlBelowFloor || isSlAboveEntry;

  // Target is optional; if entered, it must be above market entry price
  const parsedTarget = customTargetPrice.trim() === "" ? null : Number(customTargetPrice);
  const isTargetInvalid =
    hasLivePrice &&
    parsedTarget !== null &&
    (Number.isNaN(parsedTarget) || parsedTarget <= selectedContractLtp);

  const isMaxTradesReached = executedTradesCount >= maxTrades;
  const isDailyLossBreached = todayRealizedPnL <= -activeMaxLoss;

  const estimatedRisk =
    hasLivePrice && !isSlInvalid && !isLotsInvalid
      ? Math.max(0, (selectedContractLtp - parsedSl) * totalQuantity)
      : 0;

  const spotDriftFarFromAtm =
    currentChain && currentSpotLtp > 0 && currentChain.atmStrike > 0 && currentChain.strikeStep > 0
      ? Math.abs(currentSpotLtp - currentChain.atmStrike) >= currentChain.strikeStep * 2
      : false;

  const handleSelectInstrument = (inst: InstrumentKey) => {
    setSelectedInstrument(inst);
    setOrderMessage(null);
  };

  const handleExpiryChange = (expiryIso: string) => {
    setRequestedExpiryByInst((prev) => ({ ...prev, [selectedInstrument]: expiryIso }));
    setOrderMessage(null);
  };

  const handleLockGuardrails = () => {
    const todayDate = getTodayIST();
    const rules = {
      guardrailPercent,
      optionsCapital,
      futuresCapital,
      optionsMaxLoss: calculatedOptionsMaxLoss,
      futuresMaxLoss: calculatedFuturesMaxLoss,
      maxTrades,
      locked: true,
      date: todayDate,
      lockedAt: new Date().toISOString(),
    };
    try {
      localStorage.setItem("capitalguard_rules", JSON.stringify(rules));
    } catch (e) {
      console.error("Failed to save guardrails:", e);
    }
    setIsLocked(true);
  };

  const handlePlaceOrder = () => {
    setOrderMessage(null);

    if (pollingMode === "offline") {
      setOrderMessage({
        type: "error",
        text: "Angel One SmartAPI credentials are not configured in Vercel.",
      });
      return;
    }
    if (!activeToken || !hasLivePrice) {
      setOrderMessage({
        type: "error",
        text: "Waiting for a live Angel One quote for this contract.",
      });
      return;
    }
    if (isDailyLossBreached) {
      setOrderMessage({
        type: "error",
        text: `Daily loss circuit (-₹${activeMaxLoss.toLocaleString("en-IN")}) hit. Trading is locked until 12:00 AM IST.`,
      });
      return;
    }
    if (isMaxTradesReached) {
      setOrderMessage({
        type: "error",
        text: `Maximum daily trades (${maxTrades}) reached. Trading is locked until 12:00 AM IST.`,
      });
      return;
    }
    if (isLotsInvalid) {
      setOrderMessage({ type: "error", text: "Enter a whole number of lots (minimum 1)." });
      return;
    }
    if (isMarginExceeded) {
      const poolLabel = isOptionMode ? "Options" : "Futures";
      setOrderMessage({
        type: "error",
        text: `Estimated margin exceeds your ${poolLabel} pool (₹${activeCapitalPool.toLocaleString("en-IN")}).`,
      });
      return;
    }
    if (isSlMissing) {
      setOrderMessage({ type: "error", text: "A mandatory Stop-Loss price is required." });
      return;
    }
    if (isSlBelowFloor) {
      setOrderMessage({
        type: "error",
        text: `Stop-Loss cannot be lower than ₹${maxAllowedSlPrice.toFixed(2)} (-20% hard limit).`,
      });
      return;
    }
    if (isSlAboveEntry) {
      setOrderMessage({
        type: "error",
        text: `Stop-Loss must be below market entry ₹${selectedContractLtp.toFixed(2)} for a Buy order.`,
      });
      return;
    }
    if (isTargetInvalid) {
      setOrderMessage({
        type: "error",
        text: `Target price must be above market entry ₹${selectedContractLtp.toFixed(2)}.`,
      });
      return;
    }

    const todayDate = getTodayIST();
    const newPos: ActivePosition = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      instrument: selectedInstrument,
      strike: isOptionMode ? selectedOptionContract?.strike ?? selectedStrike : 0,
      type: isOptionMode ? optionType : "FUT",
      assetType: isOptionMode ? "OPTION" : "FUTURE",
      tradingSymbol: activeSymbol,
      token: activeToken,
      expiry: activeExpiryLabel,
      lotSize: currentLotSize,
      lots: validLots,
      orderType: "MARKET",
      feedMode: "SMARTAPI_LIVE",
      buyPrice: selectedContractLtp,
      currentPrice: selectedContractLtp,
      qty: totalQuantity,
      sl: Number(parsedSl.toFixed(2)),
      ...(parsedTarget !== null ? { target: Number(parsedTarget.toFixed(2)) } : {}),
      pnl: 0,
      orderId: `CG-${Math.floor(100000 + Math.random() * 900000)}`,
      productType,
      entryTime: getNowTimeIST(),
      date: todayDate,
      status: "OPEN",
    };

    try {
      const existing = JSON.parse(localStorage.getItem("capitalguard_positions") || "[]") as unknown;
      const safeExisting = Array.isArray(existing) ? existing : [];
      localStorage.setItem("capitalguard_positions", JSON.stringify([newPos, ...safeExisting]));
      setExecutedTradesCount((prev) => prev + 1);
      const modeTag = pollingMode === "active" ? "Live" : "Last Close";
      setOrderMessage({
        type: "success",
        text: `Saved paper Market Buy (${modeTag}): ${activeSymbol} | ${validLots}L (${totalQuantity} Qty) @ ₹${selectedContractLtp.toFixed(2)} | SL ₹${newPos.sl.toFixed(2)}.`,
      });
    } catch (e) {
      console.error("Failed to save order:", e);
      setOrderMessage({ type: "error", text: "Could not save order to local browser storage." });
    }
  };

  const canSubmit =
    pollingMode !== "offline" &&
    chainStatus === "ready" &&
    activeToken.length > 0 &&
    hasLivePrice &&
    !isDailyLossBreached &&
    !isMaxTradesReached &&
    !isLotsInvalid &&
    !isMarginExceeded &&
    !isSlInvalid &&
    !isTargetInvalid;

  const statusPillLabel =
    pollingMode === "active"
      ? "Live · 4s"
      : pollingMode === "hidden"
        ? "Paused (tab hidden)"
        : pollingMode === "closed"
          ? "Market closed"
          : "SmartAPI offline";

  const statusPillClass =
    pollingMode === "active"
      ? "text-emerald-300 bg-emerald-500/15 border-emerald-500/30"
      : pollingMode === "offline"
        ? "text-red-300 bg-red-500/15 border-red-500/30"
        : "text-slate-300 bg-slate-800 border-slate-700";

  // ==========================================
  // VIEW 1: MORNING RISK PROTOCOL
  // ==========================================
  if (!isLocked) {
    return (
      <div className="max-w-3xl mx-auto py-8 px-4 space-y-6">
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs font-black uppercase tracking-widest">
            <ShieldAlert className="w-3.5 h-3.5" /> Pre-Session Risk Protocol
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-white">
            Daily Rolling Capital Guardrails
          </h1>
          <p className="text-xs text-slate-400 max-w-lg mx-auto">
            Lock today&apos;s maximum loss circuits over dynamic rolling capital before opening the F&amp;O Arena.
          </p>
        </div>

        <div className="p-6 rounded-2xl bg-[#0c111c] border border-[#1a2336] space-y-6">
          <div className="grid grid-cols-2 gap-3 p-4 rounded-xl bg-[#090d14] border border-[#161f30]">
            <div>
              <div className="text-[10px] uppercase font-black text-slate-400 flex items-center gap-1.5">
                <Zap className="w-3 h-3 text-amber-400" /> Options Pool (Rolling)
              </div>
              <div className="text-base md:text-lg font-black text-amber-400 mt-1">
                ₹{optionsCapital.toLocaleString("en-IN")}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase font-black text-slate-400 flex items-center gap-1.5">
                <Layers className="w-3 h-3 text-blue-400" /> Futures Pool (Rolling)
              </div>
              <div className="text-base md:text-lg font-black text-blue-400 mt-1">
                ₹{futuresCapital.toLocaleString("en-IN")}
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-black text-slate-200 uppercase tracking-wider flex items-center gap-2">
                <Percent className="w-4 h-4 text-amber-400" /> Maximum Daily Loss Circuit
              </label>
              <span className="text-xs font-black text-amber-400 px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30">
                {guardrailPercent}% Rolling Capital
              </span>
            </div>

            <div className="grid grid-cols-3 gap-3">
              {[
                { pct: 5 as const, tag: "Conservative", desc: "Safe capital preservation" },
                { pct: 10 as const, tag: "Balanced", desc: "Standard intraday buffer" },
                { pct: 20 as const, tag: "Dynamic Max", desc: "High volatility expansion" },
              ].map(({ pct, tag, desc }) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setGuardrailPercent(pct)}
                  className={`p-3.5 rounded-xl text-left border transition-all flex flex-col justify-between space-y-2 ${
                    guardrailPercent === pct
                      ? "bg-amber-500/15 border-amber-500 text-white shadow-lg shadow-amber-500/10"
                      : "bg-[#121826] border-[#1f2a3e] text-slate-400 hover:text-white"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-lg font-black text-white">{pct}%</span>
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded uppercase bg-slate-800 text-slate-400">
                      {tag}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400">{desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid md:grid-cols-2 gap-3 p-4 rounded-xl bg-[#101622] border border-[#1d273a]">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-300 font-bold">
                Options Loss Limit ({guardrailPercent}%):
              </span>
              <span className="text-xs font-black text-red-400">
                -₹{calculatedOptionsMaxLoss.toLocaleString("en-IN")}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-300 font-bold">
                Futures Loss Limit ({guardrailPercent}%):
              </span>
              <span className="text-xs font-black text-red-400">
                -₹{calculatedFuturesMaxLoss.toLocaleString("en-IN")}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-black text-slate-200 uppercase tracking-wider flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-400" /> Max Daily Trades
            </label>
            <div className="grid grid-cols-4 gap-2">
              {[3, 5, 8, 12].map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => setMaxTrades(num)}
                  className={`py-2 rounded-xl text-xs font-bold border transition-all ${
                    maxTrades === num
                      ? "bg-amber-500/20 border-amber-500 text-amber-300 shadow-md shadow-amber-500/10"
                      : "bg-[#121826] border-[#1f2a3e] text-slate-400 hover:text-white"
                  }`}
                >
                  {num} Trades
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={handleLockGuardrails}
            className="w-full py-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-sm flex items-center justify-center gap-2 transition-all shadow-lg shadow-amber-500/20 active:scale-[0.99]"
          >
            <Lock className="w-4 h-4" />
            <span>Lock {guardrailPercent}% Guardrails &amp; Launch Arena</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  // ==========================================
  // VIEW 2: F&O ARENA (LIVE ANGEL ONE DATA)
  // ==========================================
  return (
    <div className="max-w-7xl mx-auto space-y-6 pb-12">
      {/* ACTIVE GUARDRAIL HUD BANNER */}
      <div className="p-4 rounded-2xl bg-[#0c111c] border border-amber-500/30 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-black uppercase tracking-wider text-amber-400">
                Guardrail Enforced
              </span>
              <span className="text-[10px] font-black px-2 py-0.5 rounded bg-amber-500/20 text-amber-300">
                {guardrailPercent}% Loss Max
              </span>
              <span
                className={`inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full border ${statusPillClass}`}
              >
                <Radio className="w-2.5 h-2.5" />
                {statusPillLabel}
              </span>
            </div>
            <div className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2">
              <span>
                Loss Circuit:{" "}
                <strong className="text-red-400">
                  -₹{activeMaxLoss.toLocaleString("en-IN")}
                </strong>
              </span>
              <span>|</span>
              <span>
                Today Realized:{" "}
                <strong className={todayRealizedPnL >= 0 ? "text-emerald-400" : "text-red-400"}>
                  {todayRealizedPnL >= 0
                    ? `+₹${todayRealizedPnL.toFixed(2)}`
                    : `-₹${Math.abs(todayRealizedPnL).toFixed(2)}`}
                </strong>
              </span>
              <span>|</span>
              <span>
                Trades:{" "}
                <strong className="text-white">
                  {executedTradesCount}/{maxTrades}
                </strong>
              </span>
              {lastUpdated && (
                <>
                  <span>|</span>
                  <span className="font-mono text-slate-500">Updated {lastUpdated} IST</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => manualRefreshRef.current?.()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141b29] border border-[#222e45] text-xs font-bold text-slate-200 hover:text-white disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${isRefreshing ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setIsLocked(false)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141b29] border border-[#222e45] text-xs font-bold text-slate-300 hover:text-white"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
            <span>Rules</span>
          </button>
        </div>
      </div>

      {/* FEED WARNING (ONLY SHOWN WHEN OFFLINE / ERROR) */}
      {(pollingMode === "offline" || feedMessage) && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <strong>Market Feed Notice:</strong> {feedMessage || "Angel One SmartAPI is offline."}
          </div>
        </div>
      )}

      {/* SPOT TICKER BAR */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {INSTRUMENTS.map((inst) => {
          const isSelected = selectedInstrument === inst;
          const data = spots[inst];
          const hasSpot = data.ltp > 0;
          const isPositive = data.change >= 0;

          return (
            <button
              key={inst}
              type="button"
              onClick={() => handleSelectInstrument(inst)}
              className={`p-4 rounded-xl border text-left transition-all ${
                isSelected
                  ? "bg-[#121926] border-amber-500 shadow-md shadow-amber-500/10"
                  : "bg-[#0c111c] border-[#1a2336] text-slate-400 hover:border-slate-600"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-white flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-amber-400" /> {inst}
                  <span className="text-[9px] text-slate-400 font-bold">
                    {pollingMode === "active" ? "(LIVE)" : hasSpot ? "(CLOSE)" : ""}
                  </span>
                </span>
                {hasSpot ? (
                  <span
                    className={`text-xs font-black flex items-center gap-0.5 ${
                      isPositive ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {isPositive ? (
                      <TrendingUp className="w-3 h-3" />
                    ) : (
                      <TrendingDown className="w-3 h-3" />
                    )}
                    {isPositive ? `+${data.change.toFixed(2)}` : data.change.toFixed(2)} (
                    {data.changePercent.toFixed(2)}%)
                  </span>
                ) : (
                  <span className="text-[11px] font-bold text-slate-500">Loading...</span>
                )}
              </div>
              <div className="text-2xl font-black tracking-tight mt-1 text-white font-mono">
                {hasSpot
                  ? `₹${data.ltp.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : "—"}
              </div>
              {data.close > 0 && (
                <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                  Prev Close: ₹{data.close.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* STRIKE CHAIN / FUTURES & ORDER TICKET */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* LEFT: MATRIX */}
        <div className="lg:col-span-2 p-5 rounded-2xl bg-[#0c111c] border border-[#1a2336] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#182236] pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <Zap className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-black text-white uppercase tracking-wider">
                {selectedInstrument} {activeTab === "OPTIONS" ? "Strike Matrix" : "Futures"}
              </h2>
              {currentChain && (
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                  Lot: {currentChain.lotSize}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeTab === "OPTIONS" && currentChain && currentChain.availableExpiries.length > 0 && (
                <select
                  value={currentChain.selectedExpiry?.iso ?? ""}
                  onChange={(e) => handleExpiryChange(e.target.value)}
                  aria-label="Select expiry date"
                  className="bg-[#141b29] border border-[#243047] rounded-lg px-2.5 py-1 text-xs font-bold text-white focus:outline-none focus:border-amber-500"
                >
                  {currentChain.availableExpiries.map((exp) => (
                    <option key={exp.iso} value={exp.iso}>
                      {exp.label} {exp.isMonthly ? "(Monthly)" : "(Weekly)"}
                    </option>
                  ))}
                </select>
              )}

              {activeTab === "OPTIONS" && spotDriftFarFromAtm && (
                <button
                  type="button"
                  onClick={() => setRecenterTick((n) => n + 1)}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[11px] font-bold hover:bg-amber-500/25"
                >
                  Recenter ATM
                </button>
              )}

              <div className="flex gap-1.5">
                {(["OPTIONS", "FUTURES"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => {
                      setActiveTab(tab);
                      setOrderMessage(null);
                    }}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                      activeTab === tab
                        ? "bg-amber-500 text-slate-950 font-black"
                        : "bg-[#141b29] text-slate-400 hover:text-white"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {chainStatus === "loading" && !currentChain ? (
            <div className="p-12 text-center space-y-2 text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-amber-400 mx-auto" />
              <div className="text-xs font-bold">
                Loading live {selectedInstrument} NFO contracts from Angel One...
              </div>
            </div>
          ) : chainStatus === "error" && !currentChain ? (
            <div className="p-8 rounded-xl bg-[#090d14] border border-red-500/30 text-center space-y-3">
              <AlertTriangle className="w-6 h-6 text-red-400 mx-auto" />
              <div className="text-xs text-red-300 font-bold">
                {chainError || "Unable to load F&O contracts."}
              </div>
              <button
                type="button"
                onClick={() => setRecenterTick((n) => n + 1)}
                className="px-3.5 py-1.5 rounded-lg bg-[#1d273b] hover:bg-[#273550] text-xs font-bold text-white"
              >
                Retry Contracts
              </button>
            </div>
          ) : activeTab === "FUTURES" ? (
            <div className="space-y-3">
              {currentChain && currentChain.futures.length > 0 ? (
                currentChain.futures.map((fut) => {
                  const q = nfoQuotes[fut.token];
                  const futLtp = Number(q?.ltp ?? 0);
                  const futChange = Number(q?.change ?? 0);
                  const futPct = Number(q?.changePercent ?? 0);
                  const futClose = Number(q?.close ?? 0);
                  const hasFutQuote = Number.isFinite(futLtp) && futLtp > 0;
                  const isPos = futChange >= 0;
                  const isSelected = selectedFutureContract?.token === fut.token;

                  return (
                    <button
                      key={fut.token}
                      type="button"
                      onClick={() => {
                        setSelectedFutureToken(fut.token);
                        setOrderMessage(null);
                      }}
                      className={`w-full p-4 rounded-xl border text-left transition-all flex flex-wrap items-center justify-between gap-3 ${
                        isSelected
                          ? "bg-blue-500/15 border-blue-500 text-white shadow-md shadow-blue-500/10"
                          : "bg-[#101724] border-[#1c263b] text-slate-300 hover:border-slate-600"
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 text-[10px] font-black font-mono">
                            FUT
                          </span>
                          <span className="text-sm font-black text-white font-mono">
                            {fut.tradingSymbol}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono">
                          Expiry: {fut.expiryLabel} • Lot: {fut.lotSize} Qty • Token: {fut.token}
                        </div>
                      </div>

                      <div className="text-right font-mono">
                        <div className="text-lg font-black text-white">
                          {hasFutQuote
                            ? `₹${futLtp.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                            : "—"}
                        </div>
                        {hasFutQuote ? (
                          <div className={`text-xs font-bold ${isPos ? "text-emerald-400" : "text-red-400"}`}>
                            {isPos ? "+" : ""}
                            {futChange.toFixed(2)} ({futPct.toFixed(2)}%)
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-500">Fetching quote...</div>
                        )}
                        {futClose > 0 && (
                          <div className="text-[10px] text-slate-500">
                            Prev Close: ₹{futClose.toFixed(2)}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })
              ) : (
                <div className="p-8 rounded-xl bg-[#090d14] border border-[#161f30] text-center text-xs text-slate-400">
                  No upcoming futures contracts found for {selectedInstrument}.
                </div>
              )}
              <div className="text-[11px] text-slate-500 pt-1">
                Paper futures margin uses a simplified ~15% of notional value estimate; actual exchange SPAN + Exposure margins vary daily.
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wider text-slate-400 border-b border-[#182236]">
                    <th className="py-2.5 px-3">Call LTP (CE)</th>
                    <th className="py-2.5 px-3 text-center">Strike Price</th>
                    <th className="py-2.5 px-3 text-right">Put LTP (PE)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#141d2e]">
                  {(currentChain?.strikes ?? []).map((row) => {
                    const isAtm = row.strike === currentChain?.atmStrike;
                    const ceQuote = row.ce ? nfoQuotes[row.ce.token] : undefined;
                    const peQuote = row.pe ? nfoQuotes[row.pe.token] : undefined;
                    const ceLtp = Number(ceQuote?.ltp ?? 0);
                    const peLtp = Number(peQuote?.ltp ?? 0);
                    const cePct = Number(ceQuote?.changePercent ?? 0);
                    const pePct = Number(peQuote?.changePercent ?? 0);
                    const hasCe = Boolean(row.ce) && Number.isFinite(ceLtp) && ceLtp > 0;
                    const hasPe = Boolean(row.pe) && Number.isFinite(peLtp) && peLtp > 0;
                    const isCeSelected = selectedStrike === row.strike && optionType === "CE";
                    const isPeSelected = selectedStrike === row.strike && optionType === "PE";

                    return (
                      <tr key={row.strike} className={isAtm ? "bg-amber-500/5" : ""}>
                        <td className="py-2 px-3">
                          <button
                            type="button"
                            disabled={!row.ce}
                            onClick={() => {
                              setSelectedStrike(row.strike);
                              setOptionType("CE");
                              setOrderMessage(null);
                            }}
                            className={`w-full py-2 px-3 rounded-lg font-black text-left flex items-center justify-between border transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                              isCeSelected
                                ? "bg-emerald-500/20 border-emerald-500 text-emerald-300"
                                : "bg-[#101724] border-transparent text-slate-300 hover:border-slate-600"
                            }`}
                          >
                            <div className="font-mono">
                              <div>{hasCe ? `₹${ceLtp.toFixed(2)}` : "—"}</div>
                              {hasCe && Number.isFinite(cePct) && (
                                <div className={`text-[9px] font-bold ${cePct >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                                  {cePct >= 0 ? "+" : ""}
                                  {cePct.toFixed(1)}%
                                </div>
                              )}
                            </div>
                            <span className="text-[10px] text-emerald-400 font-bold">BUY CE</span>
                          </button>
                        </td>

                        <td className="py-2 px-3 text-center font-black text-white">
                          <div className="flex flex-col items-center">
                            <span className="text-sm font-mono">{row.strike}</span>
                            {isAtm && (
                              <span className="text-[9px] text-amber-400 font-bold uppercase tracking-widest">
                                ATM
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-2 px-3 text-right">
                          <button
                            type="button"
                            disabled={!row.pe}
                            onClick={() => {
                              setSelectedStrike(row.strike);
                              setOptionType("PE");
                              setOrderMessage(null);
                            }}
                            className={`w-full py-2 px-3 rounded-lg font-black text-right flex items-center justify-between border transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                              isPeSelected
                                ? "bg-red-500/20 border-red-500 text-red-300"
                                : "bg-[#101724] border-transparent text-slate-300 hover:border-slate-600"
                            }`}
                          >
                            <span className="text-[10px] text-red-400 font-bold">BUY PE</span>
                            <div className="font-mono">
                              <div>{hasPe ? `₹${peLtp.toFixed(2)}` : "—"}</div>
                              {hasPe && Number.isFinite(pePct) && (
                                <div className={`text-[9px] font-bold ${pePct >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                                  {pePct >= 0 ? "+" : ""}
                                  {pePct.toFixed(1)}%
                                </div>
                              )}
                            </div>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* RIGHT: ORDER TICKET (MARKET PRICE ONLY) */}
        <div className="p-5 rounded-2xl bg-[#0c111c] border border-[#1a2336] space-y-4 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-[#182236] pb-3">
              <h3 className="text-sm font-black text-white">Execution Ticket</h3>
              <div className="flex gap-1">
                {(["INTRADAY", "CARRYFORWARD"] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setProductType(p)}
                    className={`px-2 py-0.5 rounded text-[9px] font-black uppercase transition-all ${
                      productType === p
                        ? "bg-amber-500 text-slate-950"
                        : "bg-[#141b29] text-slate-400"
                    }`}
                  >
                    {p === "INTRADAY" ? "MIS" : "NRML"}
                  </button>
                ))}
              </div>
            </div>

            {/* LOCKED MARKET ENTRY PREVIEW */}
            <div className="p-3.5 rounded-xl bg-[#101622] border border-[#1a2538] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-slate-400 uppercase">
                  Selected Contract
                </span>
                <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
                  <Lock className="w-2.5 h-2.5" /> Market Only
                </span>
              </div>
              <div className="text-sm font-black text-white font-mono break-all">
                {activeSymbol || `${selectedInstrument} —`}
              </div>
              <div className="text-[10px] text-slate-400 font-mono">
                Expiry: {activeExpiryLabel} {activeToken ? `• Token: ${activeToken}` : ""}
              </div>
              <div className="text-xs text-amber-400 font-bold flex items-center justify-between pt-1 border-t border-[#1c283d]">
                <span>Entry Price (Locked LTP):</span>
                <span className="font-mono text-sm">
                  {hasLivePrice ? `₹${selectedContractLtp.toFixed(2)}` : "Loading..."}
                </span>
              </div>
              <div className="text-[10px] text-slate-500">
                Manual entry price is disabled. Paper orders execute at the latest Angel One LTP.
              </div>
            </div>

            {/* LOT SIZING */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400 font-bold">Lot Sizing:</span>
                <span className="text-white font-mono font-bold">
                  {totalQuantity.toLocaleString("en-IN")} Qty ({validLots}{" "}
                  {validLots === 1 ? "Lot" : "Lots"} × {currentLotSize})
                </span>
              </div>
              <input
                type="number"
                min={1}
                step={1}
                value={lotsInput}
                onChange={(e) => setLotsInput(e.target.value)}
                className={`w-full px-3 py-2 rounded-lg bg-[#090d14] border text-sm font-mono font-bold focus:outline-none ${
                  isLotsInvalid
                    ? "border-red-500 text-red-400"
                    : "border-[#1d283d] text-white focus:border-amber-500"
                }`}
              />
              <div className="grid grid-cols-6 gap-1">
                {[1, 2, 4, 8, 10].map((num) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => setLotsInput(String(num))}
                    className={`py-1 rounded text-[10px] font-black border transition-all ${
                      parsedLots === num
                        ? "bg-amber-500 text-slate-950 border-amber-500"
                        : "bg-[#141b29] text-slate-300 border-[#212d42] hover:text-white"
                    }`}
                  >
                    {num}L
                  </button>
                ))}
                <button
                  type="button"
                  disabled={!hasLivePrice}
                  onClick={() => setLotsInput(String(maxLotsByCapital))}
                  className="py-1 rounded text-[10px] font-black border bg-[#141b29] text-amber-300 border-[#212d42] hover:border-amber-500 disabled:opacity-40"
                >
                  Max
                </button>
              </div>
              {isLotsInvalid && (
                <div className="text-[10px] font-bold text-red-400">
                  Enter a whole number of lots (1 or more).
                </div>
              )}
            </div>

            {/* MANDATORY STOP-LOSS */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label className="text-slate-300 font-bold flex items-center gap-1">
                  <ShieldAlert className="w-3.5 h-3.5 text-red-400" /> Stop-Loss Price (₹)
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-mono text-red-400 font-bold">
                    Min Floor: {hasLivePrice ? `₹${maxAllowedSlPrice.toFixed(2)}` : "—"}
                  </span>
                  {hasLivePrice && (
                    <button
                      type="button"
                      onClick={() => setCustomSlPrice(maxAllowedSlPrice.toFixed(2))}
                      className="text-[9px] font-black px-1.5 py-0.5 rounded bg-red-500/15 border border-red-500/30 text-red-300 hover:bg-red-500/25"
                    >
                      Set -20%
                    </button>
                  )}
                </div>
              </div>
              <input
                type="number"
                step="0.05"
                value={customSlPrice}
                onChange={(e) => setCustomSlPrice(e.target.value)}
                placeholder={hasLivePrice ? maxAllowedSlPrice.toFixed(2) : "Waiting for quote"}
                className={`w-full px-3 py-2 rounded-lg bg-[#090d14] border text-sm font-mono font-bold focus:outline-none ${
                  hasLivePrice && isSlInvalid
                    ? "border-red-500 text-red-400"
                    : "border-[#1d283d] text-white focus:border-amber-500"
                }`}
              />
              {hasLivePrice && isSlMissing && (
                <div className="text-[10px] text-red-400 font-bold">Stop-Loss price is required.</div>
              )}
              {hasLivePrice && isSlBelowFloor && (
                <div className="text-[10px] text-red-400 font-bold">
                  Cannot set SL below ₹{maxAllowedSlPrice.toFixed(2)} (-20% hard cap).
                </div>
              )}
              {hasLivePrice && isSlAboveEntry && (
                <div className="text-[10px] text-red-400 font-bold">
                  Stop-Loss must be below ₹{selectedContractLtp.toFixed(2)} for a Buy order.
                </div>
              )}
            </div>

            {/* OPTIONAL TARGET */}
            <div className="space-y-1.5">
              <label className="text-xs text-slate-300 font-bold flex items-center gap-1">
                <Target className="w-3.5 h-3.5 text-emerald-400" /> Target Price (₹, optional)
              </label>
              <input
                type="number"
                step="0.05"
                value={customTargetPrice}
                onChange={(e) => setCustomTargetPrice(e.target.value)}
                placeholder={hasLivePrice ? `Above ₹${selectedContractLtp.toFixed(2)}` : "Optional"}
                className={`w-full px-3 py-2 rounded-lg bg-[#090d14] border text-sm font-mono font-bold focus:outline-none ${
                  isTargetInvalid
                    ? "border-red-500 text-red-400"
                    : "border-[#1d283d] text-white focus:border-emerald-500"
                }`}
              />
              {isTargetInvalid && (
                <div className="text-[10px] text-red-400 font-bold">
                  Target must be above entry price ₹{selectedContractLtp.toFixed(2)}.
                </div>
              )}
            </div>

            {/* SUMMARY */}
            <div className="p-3 rounded-xl bg-[#090d14] border border-[#161f30] space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-400">
                  {isOptionMode ? "Premium Required:" : "Est. Margin (~15% notional):"}
                </span>
                <span
                  className={`font-mono font-bold ${
                    isMarginExceeded ? "text-red-400" : "text-white"
                  }`}
                >
                  {hasLivePrice && !isLotsInvalid
                    ? `₹${estimatedMargin.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`
                    : "—"}
                </span>
              </div>
              {!isOptionMode && (
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-500">Notional Value:</span>
                  <span className="font-mono text-slate-300">
                    {hasLivePrice && !isLotsInvalid
                      ? `₹${notionalValue.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`
                      : "—"}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-slate-400">
                  {isOptionMode ? "Options Pool:" : "Futures Pool:"}
                </span>
                <span className="font-mono text-amber-400">
                  ₹{activeCapitalPool.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                </span>
              </div>
              <div className="flex justify-between pt-1 border-t border-[#1b263b]">
                <span className="text-slate-400">Est. Risk to SL:</span>
                <span className="font-mono font-black text-red-400">
                  {estimatedRisk > 0
                    ? `-₹${estimatedRisk.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`
                    : "—"}
                </span>
              </div>
            </div>
          </div>

          <div className="space-y-2 pt-2">
            {orderMessage && (
              <div
                className={`p-2.5 rounded-lg border text-[11px] font-bold ${
                  orderMessage.type === "success"
                    ? "bg-emerald-950/60 border-emerald-500/60 text-emerald-300"
                    : "bg-red-950/60 border-red-500/60 text-red-300"
                }`}
              >
                {orderMessage.text}
              </div>
            )}

            <button
              type="button"
              disabled={!canSubmit}
              onClick={handlePlaceOrder}
              className={`w-full py-3.5 rounded-xl font-black text-xs uppercase tracking-wider transition-all active:scale-[0.98] ${
                canSubmit
                  ? isOptionMode
                    ? optionType === "CE"
                      ? "bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-lg shadow-emerald-500/20"
                      : "bg-red-500 hover:bg-red-400 text-white shadow-lg shadow-red-500/20"
                    : "bg-blue-500 hover:bg-blue-400 text-white shadow-lg shadow-blue-500/20"
                  : "bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed"
              }`}
            >
              {pollingMode === "offline"
                ? "SmartAPI Offline"
                : !hasLivePrice
                  ? "Waiting for Live Quote..."
                  : isDailyLossBreached
                    ? "Daily Loss Limit Hit"
                    : isMaxTradesReached
                      ? "Max Daily Trades Hit"
                      : isLotsInvalid
                        ? "Enter Valid Lots"
                        : isMarginExceeded
                          ? "Margin Exceeded"
                          : isSlInvalid
                            ? "Fix Stop-Loss Price"
                            : isTargetInvalid
                              ? "Fix Target Price"
                              : `Buy ${validLots}L (${totalQuantity} Qty) @ ₹${selectedContractLtp.toFixed(2)}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
