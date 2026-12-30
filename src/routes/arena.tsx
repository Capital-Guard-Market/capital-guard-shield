import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect } from "react";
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
} from "lucide-react";

export const Route = createFileRoute("/arena")({
  component: ArenaPage,
});

type InstrumentKey = "NIFTY" | "BANKNIFTY" | "FINNIFTY";

interface ActivePosition {
  id: string;
  instrument: InstrumentKey;
  strike: number;
  type: "CE" | "PE";
  orderType: "MARKET";
  feedMode: "OFFLINE_REFERENCE" | "SMARTAPI_LIVE";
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

// Placeholder static reference snapshot only — NOT live Angel One SmartAPI data.
// Real quotes and current lot sizes will replace this once src/routes/api/ is reconnected.
const REFERENCE_SPOTS: Record<
  InstrumentKey,
  { ltp: number; open: number; change: number; pct: number; lotSize: number; strikeStep: number }
> = {
  NIFTY: { ltp: 24520.85, open: 24434.45, change: 86.4, pct: 0.35, lotSize: 25, strikeStep: 50 },
  BANKNIFTY: { ltp: 51840.1, open: 51952.4, change: -112.3, pct: -0.22, lotSize: 15, strikeStep: 100 },
  FINNIFTY: { ltp: 23610.5, open: 23565.35, change: 45.15, pct: 0.19, lotSize: 25, strikeStep: 50 },
};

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

function ArenaPage() {
  // --- FEED CONNECTION STATUS ---
  // Kept false until Angel One SmartAPI keys and backend API routes are reconnected.
  const isLiveFeedConnected = false;
  const spots = REFERENCE_SPOTS;

  // --- ROLLING CAPITAL & GUARDRAIL STATE ---
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [guardrailPercent, setGuardrailPercent] = useState<5 | 10 | 20>(5);
  const [optionsCapital, setOptionsCapital] = useState<number>(1000000);
  const [futuresCapital, setFuturesCapital] = useState<number>(5000000);
  const [maxTrades, setMaxTrades] = useState<number>(5);
  const [productType, setProductType] = useState<"INTRADAY" | "CARRYFORWARD">("INTRADAY");

  // --- ORDER TICKET STATE ---
  const [selectedInstrument, setSelectedInstrument] = useState<InstrumentKey>("NIFTY");
  const [activeTab, setActiveTab] = useState<"OPTIONS" | "FUTURES">("OPTIONS");
  const [selectedStrike, setSelectedStrike] = useState<number>(24500);
  const [optionType, setOptionType] = useState<"CE" | "PE">("CE");
  const [lotsInput, setLotsInput] = useState<string>("1");
  const [customSlPrice, setCustomSlPrice] = useState<string>("");
  const [customTargetPrice, setCustomTargetPrice] = useState<string>("");
  const [executedTradesCount, setExecutedTradesCount] = useState<number>(0);
  const [todayRealizedPnL, setTodayRealizedPnL] = useState<number>(0);
  const [orderMessage, setOrderMessage] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  // --- LOAD GUARDRAILS & TODAY'S STATS (IST) ---
  useEffect(() => {
    try {
      const todayDate = getTodayIST();
      const savedRules = localStorage.getItem("capitalguard_rules");

      if (savedRules) {
        const parsed = JSON.parse(savedRules);
        if (typeof parsed.optionsCapital === "number" && parsed.optionsCapital > 0) {
          setOptionsCapital(parsed.optionsCapital);
        }
        if (typeof parsed.futuresCapital === "number" && parsed.futuresCapital > 0) {
          setFuturesCapital(parsed.futuresCapital);
        }
        if (parsed.locked && parsed.date === todayDate) {
          setGuardrailPercent(
            parsed.guardrailPercent === 10 || parsed.guardrailPercent === 20
              ? parsed.guardrailPercent
              : 5
          );
          setMaxTrades(typeof parsed.maxTrades === "number" ? parsed.maxTrades : 5);
          setIsLocked(true);
        }
      }

      const savedPositions = localStorage.getItem("capitalguard_positions");
      if (savedPositions) {
        const parsedPos = JSON.parse(savedPositions);
        if (Array.isArray(parsedPos)) {
          const todayPositions = parsedPos.filter((p) => p && p.date === todayDate);
          setExecutedTradesCount(todayPositions.length);
          const realized = todayPositions
            .filter((p) => p.status === "CLOSED")
            .reduce((sum, p) => sum + (Number(p.pnl) || 0), 0);
          setTodayRealizedPnL(Number(realized.toFixed(2)));
        }
      }
    } catch (e) {
      console.error("Failed to load arena state:", e);
    }
  }, []);

  // --- GUARDRAIL & CONTRACT CALCULATIONS ---
  const calculatedOptionsMaxLoss = (optionsCapital * guardrailPercent) / 100;
  const calculatedFuturesMaxLoss = (futuresCapital * guardrailPercent) / 100;
  const activeCapitalPool = activeTab === "OPTIONS" ? optionsCapital : futuresCapital;
  const activeMaxLoss =
    activeTab === "OPTIONS" ? calculatedOptionsMaxLoss : calculatedFuturesMaxLoss;

  const currentSpotData = spots[selectedInstrument];
  const currentSpotLtp = currentSpotData.ltp;
  const currentStrikeStep = currentSpotData.strikeStep;
  const currentLotSize = currentSpotData.lotSize;
  const roundedAtm = Math.round(currentSpotLtp / currentStrikeStep) * currentStrikeStep;

  const calculateOptionPrice = (strike: number, type: "CE" | "PE") => {
    const diffSteps = (currentSpotLtp - strike) / currentStrikeStep;
    const base = type === "CE" ? 135 + diffSteps * 26 : 135 - diffSteps * 24;
    return Math.max(8.5, Number(base.toFixed(2)));
  };

  const selectedContractLtp = calculateOptionPrice(selectedStrike, optionType);

  // Lot sizing validation
  const maxLotsByCapital =
    selectedContractLtp > 0 && currentLotSize > 0
      ? Math.max(1, Math.floor(activeCapitalPool / (selectedContractLtp * currentLotSize)))
      : 1;
  const parsedLots = lotsInput.trim() === "" ? NaN : Number(lotsInput);
  const isLotsInvalid = !Number.isInteger(parsedLots) || parsedLots < 1;
  const validLots = isLotsInvalid ? 0 : parsedLots;
  const totalQuantity = validLots * currentLotSize;
  const estimatedMargin = totalQuantity * selectedContractLtp;
  const isMarginExceeded = !isLotsInvalid && estimatedMargin > activeCapitalPool;

  // Hard Stop-Loss boundary: -20% below market entry price, and strictly below entry for Buy
  const maxAllowedSlPrice = Number((selectedContractLtp * 0.8).toFixed(2));
  const parsedSl = customSlPrice.trim() === "" ? NaN : Number(customSlPrice);
  const isSlMissing = Number.isNaN(parsedSl) || parsedSl <= 0;
  const isSlBelowFloor = !isSlMissing && parsedSl < maxAllowedSlPrice;
  const isSlAboveEntry = !isSlMissing && parsedSl >= selectedContractLtp;
  const isSlInvalid = isSlMissing || isSlBelowFloor || isSlAboveEntry;

  // Target is optional; if entered, it must be above market entry price
  const parsedTarget = customTargetPrice.trim() === "" ? null : Number(customTargetPrice);
  const isTargetInvalid =
    parsedTarget !== null && (Number.isNaN(parsedTarget) || parsedTarget <= selectedContractLtp);

  const isMaxTradesReached = executedTradesCount >= maxTrades;
  const isDailyLossBreached = todayRealizedPnL <= -activeMaxLoss;
  const isFuturesUnavailable = activeTab === "FUTURES";

  const estimatedRisk =
    !isSlInvalid && !isLotsInvalid
      ? Math.max(0, (selectedContractLtp - parsedSl) * totalQuantity)
      : 0;

  // Reset SL default & clear optional Target when switching contract
  useEffect(() => {
    setCustomSlPrice(maxAllowedSlPrice.toFixed(2));
    setCustomTargetPrice("");
    setOrderMessage(null);
  }, [selectedStrike, optionType, selectedInstrument, maxAllowedSlPrice]);

  // Switch instrument and snap strike to its ATM strike
  const handleSelectInstrument = (inst: InstrumentKey) => {
    setSelectedInstrument(inst);
    const step = spots[inst].strikeStep;
    const newAtm = Math.round(spots[inst].ltp / step) * step;
    setSelectedStrike(newAtm);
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

    if (isFuturesUnavailable) {
      setOrderMessage({
        type: "error",
        text: "Futures contracts are disabled until Angel One SmartAPI is reconnected.",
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
      setOrderMessage({
        type: "error",
        text: `Order margin exceeds your Options pool (₹${activeCapitalPool.toLocaleString("en-IN")}).`,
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
      strike: selectedStrike,
      type: optionType,
      orderType: "MARKET",
      feedMode: isLiveFeedConnected ? "SMARTAPI_LIVE" : "OFFLINE_REFERENCE",
      buyPrice: selectedContractLtp,
      currentPrice: selectedContractLtp,
      qty: totalQuantity,
      sl: Number(parsedSl.toFixed(2)),
      target: parsedTarget !== null ? Number(parsedTarget.toFixed(2)) : undefined,
      pnl: 0,
      orderId: `CG-${Math.floor(100000 + Math.random() * 900000)}`,
      productType,
      entryTime: getNowTimeIST(),
      date: todayDate,
      status: "OPEN",
    };

    try {
      const existing = JSON.parse(localStorage.getItem("capitalguard_positions") || "[]");
      const safeExisting = Array.isArray(existing) ? existing : [];
      localStorage.setItem("capitalguard_positions", JSON.stringify([newPos, ...safeExisting]));
      setExecutedTradesCount((prev) => prev + 1);
      setOrderMessage({
        type: "success",
        text: `Saved paper Market Buy (Offline Reference): ${selectedInstrument} ${selectedStrike} ${optionType} | ${totalQuantity} Qty @ ₹${selectedContractLtp.toFixed(2)} | SL ₹${newPos.sl.toFixed(2)}.`,
      });
    } catch (e) {
      console.error("Failed to save order:", e);
      setOrderMessage({ type: "error", text: "Could not save order to local browser storage." });
    }
  };

  const canSubmit =
    !isFuturesUnavailable &&
    !isDailyLossBreached &&
    !isMaxTradesReached &&
    !isLotsInvalid &&
    !isMarginExceeded &&
    !isSlInvalid &&
    !isTargetInvalid;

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
            Lock today's maximum loss circuits over dynamic rolling capital before opening the F&amp;O Arena.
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
  // VIEW 2: F&O ARENA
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
              <span className="inline-flex items-center gap-1 text-[10px] font-black text-red-300 bg-red-500/15 px-2 py-0.5 rounded-full border border-red-500/30">
                <Radio className="w-2.5 h-2.5" />
                {isLiveFeedConnected ? "SmartAPI Live" : "SmartAPI Offline"}
              </span>
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              Loss Circuit:{" "}
              <strong className="text-red-400">
                -₹{activeMaxLoss.toLocaleString("en-IN")}
              </strong>{" "}
              | Today Realized:{" "}
              <strong className={todayRealizedPnL >= 0 ? "text-emerald-400" : "text-red-400"}>
                {todayRealizedPnL >= 0
                  ? `+₹${todayRealizedPnL.toFixed(2)}`
                  : `-₹${Math.abs(todayRealizedPnL).toFixed(2)}`}
              </strong>{" "}
              | Trades:{" "}
              <strong className="text-white">
                {executedTradesCount}/{maxTrades}
              </strong>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setIsLocked(false)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141b29] border border-[#222e45] text-xs font-bold text-slate-300 hover:text-white"
        >
          <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
          <span>Rules</span>
        </button>
      </div>

      {/* HONEST FEED STATUS NOTICE */}
      {!isLiveFeedConnected && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <strong>Offline Reference Prices (Not Live):</strong> Fake moving ticks have been
            removed. Prices and lot sizes shown below are static placeholders until your Angel One
            SmartAPI keys are added in Vercel Environment Variables and reconnected through{" "}
            <code className="font-mono text-amber-300">src/routes/api/</code>.
          </div>
        </div>
      )}

      {/* SPOT TICKER BAR */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {(["NIFTY", "BANKNIFTY", "FINNIFTY"] as const).map((inst) => {
          const isSelected = selectedInstrument === inst;
          const data = spots[inst];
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
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-white flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-amber-400" /> {inst}{" "}
                  <span className="text-[9px] text-slate-400 font-bold">(REF)</span>
                </span>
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
                  {isPositive ? `+${data.change}` : data.change} ({data.pct}%)
                </span>
              </div>
              <div className="text-2xl font-black tracking-tight mt-1 text-white font-mono">
                ₹{data.ltp.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
              </div>
            </button>
          );
        })}
      </div>

      {/* STRIKE CHAIN & ORDER TICKET */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* LEFT: MATRIX */}
        <div className="lg:col-span-2 p-5 rounded-2xl bg-[#0c111c] border border-[#1a2336] space-y-4">
          <div className="flex items-center justify-between border-b border-[#182236] pb-3">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-black text-white uppercase tracking-wider">
                {selectedInstrument} {activeTab === "OPTIONS" ? "Strike Matrix" : "Futures"}
              </h2>
            </div>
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

          {activeTab === "FUTURES" ? (
            <div className="p-10 rounded-xl bg-[#090d14] border border-[#161f30] text-center space-y-2">
              <Layers className="w-7 h-7 text-blue-400 mx-auto" />
              <div className="text-sm font-black text-white">
                Futures Contracts Waiting for Live Feed
              </div>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Real {selectedInstrument} Futures expiry contracts and margins will load here once
                Angel One SmartAPI is reconnected. Options order execution is paused while this tab
                is open.
              </p>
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
                  {[-2, -1, 0, 1, 2].map((stepIndex) => {
                    const strike = roundedAtm + stepIndex * currentStrikeStep;
                    const isAtm = stepIndex === 0;
                    const cePrice = calculateOptionPrice(strike, "CE");
                    const pePrice = calculateOptionPrice(strike, "PE");
                    const isCeSelected = selectedStrike === strike && optionType === "CE";
                    const isPeSelected = selectedStrike === strike && optionType === "PE";

                    return (
                      <tr key={strike} className={isAtm ? "bg-amber-500/5" : ""}>
                        <td className="py-2 px-3">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedStrike(strike);
                              setOptionType("CE");
                            }}
                            className={`w-full py-2 px-3 rounded-lg font-black text-left flex items-center justify-between border transition-all ${
                              isCeSelected
                                ? "bg-emerald-500/20 border-emerald-500 text-emerald-300"
                                : "bg-[#101724] border-transparent text-slate-300 hover:border-slate-600"
                            }`}
                          >
                            <span className="font-mono">₹{cePrice.toFixed(2)}</span>
                            <span className="text-[10px] text-emerald-400 font-bold">BUY CE</span>
                          </button>
                        </td>

                        <td className="py-2 px-3 text-center font-black text-white">
                          <div className="flex flex-col items-center">
                            <span className="text-sm font-mono">{strike}</span>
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
                            onClick={() => {
                              setSelectedStrike(strike);
                              setOptionType("PE");
                            }}
                            className={`w-full py-2 px-3 rounded-lg font-black text-right flex items-center justify-between border transition-all ${
                              isPeSelected
                                ? "bg-red-500/20 border-red-500 text-red-300"
                                : "bg-[#101724] border-transparent text-slate-300 hover:border-slate-600"
                            }`}
                          >
                            <span className="text-[10px] text-red-400 font-bold">BUY PE</span>
                            <span className="font-mono">₹{pePrice.toFixed(2)}</span>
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
              <div className="text-sm font-black text-white">
                {selectedInstrument} {selectedStrike} {optionType}
              </div>
              <div className="text-xs text-amber-400 font-bold flex items-center justify-between pt-1 border-t border-[#1c283d]">
                <span>Entry Price (Locked LTP):</span>
                <span className="font-mono text-sm">₹{selectedContractLtp.toFixed(2)}</span>
              </div>
              <div className="text-[10px] text-slate-400">
                Manual entry price is disabled. All orders execute at Market Price.
              </div>
            </div>

            {/* LOT SIZING */}
            <div className="space-y-2">
              <div className="flex justify-between items-center text-xs font-bold text-slate-300">
                <span>Lot Sizing:</span>
                <span className="text-white font-mono">
                  {totalQuantity} Qty ({validLots} {validLots === 1 ? "Lot" : "Lots"})
                </span>
              </div>
              <input
                type="number"
                min="1"
                step="1"
                value={lotsInput}
                onChange={(e) => setLotsInput(e.target.value)}
                className={`w-full px-3 py-2 rounded-xl bg-[#090d14] border text-white font-mono text-sm focus:outline-none ${
                  isLotsInvalid || isMarginExceeded
                    ? "border-red-500 text-red-300"
                    : "border-[#1f2b40] focus:border-amber-500"
                }`}
                placeholder="Enter lots"
              />
              <div className="grid grid-cols-6 gap-1.5">
                {[1, 2, 4, 8, 10].map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setLotsInput(String(l))}
                    className={`py-1.5 rounded-lg text-[11px] font-bold border transition-all ${
                      validLots === l
                        ? "bg-amber-500 text-slate-950 font-black border-amber-500"
                        : "bg-[#141b29] border-[#202c42] text-slate-300 hover:text-white"
                    }`}
                  >
                    {l}L
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setLotsInput(String(maxLotsByCapital))}
                  className={`py-1.5 rounded-lg text-[11px] font-bold border transition-all ${
                    validLots === maxLotsByCapital
                      ? "bg-amber-500 text-slate-950 font-black border-amber-500"
                      : "bg-[#141b29] border-[#202c42] text-slate-300 hover:text-white"
                  }`}
                >
                  Max
                </button>
              </div>
              {isLotsInvalid && (
                <div className="text-[10px] font-bold text-red-400">
                  Enter a whole number of lots (1 or more).
                </div>
              )}
              {isMarginExceeded && (
                <div className="text-[10px] font-bold text-red-400">
                  Margin exceeds your rolling pool (max {maxLotsByCapital} lots).
                </div>
              )}
            </div>

            {/* SL & OPTIONAL TARGET */}
            <div className="space-y-3 pt-1">
              <div className="space-y-1">
                <div className="flex justify-between items-center text-xs">
                  <label className="text-slate-300 font-bold flex items-center gap-1">
                    <ShieldAlert className="w-3.5 h-3.5 text-red-400" /> Stop-Loss Price (₹)
                  </label>
                  <span className="text-[10px] text-slate-400">
                    Min Floor:{" "}
                    <strong className="text-red-400">₹{maxAllowedSlPrice.toFixed(2)}</strong>
                  </span>
                </div>
                <input
                  type="number"
                  step="0.05"
                  value={customSlPrice}
                  onChange={(e) => setCustomSlPrice(e.target.value)}
                  className={`w-full px-3 py-2 rounded-xl bg-[#090d14] border font-mono text-sm focus:outline-none ${
                    isSlInvalid
                      ? "border-red-500 text-red-400"
                      : "border-[#1f2b40] text-white focus:border-amber-500"
                  }`}
                  placeholder="Mandatory SL Price"
                />
                {isSlMissing && (
                  <div className="flex items-center gap-1 text-[10px] font-bold text-red-400">
                    <AlertTriangle className="w-3 h-3" /> Stop-Loss is mandatory.
                  </div>
                )}
                {isSlBelowFloor && (
                  <div className="flex items-center gap-1 text-[10px] font-bold text-red-400">
                    <AlertTriangle className="w-3 h-3" /> Stop-Loss cannot be below ₹
                    {maxAllowedSlPrice.toFixed(2)} (-20% hard limit).
                  </div>
                )}
                {isSlAboveEntry && (
                  <div className="flex items-center gap-1 text-[10px] font-bold text-red-400">
                    <AlertTriangle className="w-3 h-3" /> Stop-Loss must be below ₹
                    {selectedContractLtp.toFixed(2)} for a Buy order.
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-xs text-slate-300 font-bold flex items-center gap-1">
                  <Target className="w-3.5 h-3.5 text-emerald-400" /> Target Price (₹){" "}
                  <span className="text-[10px] text-slate-500">(Optional)</span>
                </label>
                <input
                  type="number"
                  step="0.05"
                  value={customTargetPrice}
                  onChange={(e) => setCustomTargetPrice(e.target.value)}
                  className={`w-full px-3 py-2 rounded-xl bg-[#090d14] border font-mono text-sm focus:outline-none ${
                    isTargetInvalid
                      ? "border-red-500 text-red-400"
                      : "border-[#1f2b40] text-white focus:border-amber-500"
                  }`}
                  placeholder={`Optional (e.g. ${(selectedContractLtp * 1.35).toFixed(2)})`}
                />
                {isTargetInvalid && (
                  <div className="flex items-center gap-1 text-[10px] font-bold text-red-400">
                    <AlertTriangle className="w-3 h-3" /> Target must be above ₹
                    {selectedContractLtp.toFixed(2)}.
                  </div>
                )}
              </div>
            </div>

            {/* MARGIN & RISK SUMMARY */}
            <div className="p-3 rounded-xl bg-[#090d14] border border-[#161f30] space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-400">
                <span>Est. Margin Required:</span>
                <span className="font-bold text-white font-mono">
                  ₹{estimatedMargin.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                </span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>Max Trade Risk:</span>
                <span className="font-bold text-red-400 font-mono">
                  -₹{estimatedRisk.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                </span>
              </div>
            </div>

            {orderMessage && (
              <div
                className={`p-3 rounded-xl border text-[11px] font-bold ${
                  orderMessage.type === "success"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                    : "bg-red-500/10 border-red-500/30 text-red-300"
                }`}
              >
                {orderMessage.text}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handlePlaceOrder}
            disabled={!canSubmit}
            className="w-full py-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed text-slate-950 font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20 active:scale-[0.99] transition-all"
          >
            <Zap className="w-4 h-4" />
            <span>
              {isDailyLossBreached
                ? "Daily Loss Circuit Hit"
                : isMaxTradesReached
                  ? "Max Daily Trades Reached"
                  : isFuturesUnavailable
                    ? "Futures Feed Offline"
                    : "Place Market Buy (Offline Test)"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

export default ArenaPage;
