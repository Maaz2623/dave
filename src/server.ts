// @ts-nocheck

import WebSocket from "ws";
import chalk from "chalk";
import { RSI, EMA, MACD } from "technicalindicators";



interface Candle {
  open: number;
  high: number;
  low: number;
  close: number;
}

let balance = 100;
let position: "LONG" | "SHORT" | null = null;
let entryPrice = 0;
let tradeCount = 0;

// --- Strategy parameters ---
const leverage = 50;
const profitTarget = 0.01;
const stopLoss = 0.01;

// Indicator periods (tuned for 5-min candles)
const RSI_PERIOD = 10;
const EMA_FAST = 20;
const EMA_SLOW = 50;

const candles: Candle[] = [];
let currentCandle: Candle | null = null;
let candleStart = 0;
const CANDLE_INTERVAL = 5 * 60 * 1000; // 5 minutes

const REQUIRED_CANDLES = 60; // For RSI, EMA, MACD

const ws = new WebSocket("wss://stream.binance.com:9443/ws/solusdt@trade");

console.log(chalk.yellow("🚀 Starting SOL/USDT RSI + EMA + MACD Strategy (5-min)...\n"));

let lastIdleLog = 0;

ws.on("message", (data) => {
  const trade = JSON.parse(data.toString());
  const price = parseFloat(trade.p);
  const now = Date.now();

  // --- Build 5-min candle ---
  if (!currentCandle) {
    currentCandle = { open: price, high: price, low: price, close: price };
    candleStart = now;
  } else {
    currentCandle.high = Math.max(currentCandle.high, price);
    currentCandle.low = Math.min(currentCandle.low, price);
    currentCandle.close = price;
  }

  if (now - candleStart >= CANDLE_INTERVAL) {
    if (currentCandle) {
      candles.push(currentCandle);
      if (candles.length > 300) candles.shift(); // keep last 300 candles
    }
    currentCandle = { open: price, high: price, low: price, close: price };
    candleStart = now;
  }

  // --- Idle logs every 10 seconds ---
  if (now - lastIdleLog > 10 * 1000) {
    lastIdleLog = now;

    if (candles.length < REQUIRED_CANDLES) {
      const remaining = REQUIRED_CANDLES - candles.length;
      const estTime = remaining * 5; // in minutes
      console.log(
        chalk.yellow(
          `[${new Date().toLocaleTimeString()}] 📊 Collecting data | Candles: ${candles.length}/${REQUIRED_CANDLES} | Remaining: ${remaining} | Est: ${estTime} min`
        )
      );
    } else {
      const closes = candles.map((c) => c.close);
      const rsiArr = RSI.calculate({ values: closes, period: RSI_PERIOD });
      const rsi = rsiArr[rsiArr.length - 1];

      const emaFastArr = EMA.calculate({ values: closes, period: EMA_FAST });
      const emaSlowArr = EMA.calculate({ values: closes, period: EMA_SLOW });

      const emaFast = emaFastArr[emaFastArr.length - 1];
      const emaSlow = emaSlowArr[emaSlowArr.length - 1];

      const macdData = MACD.calculate({
        values: closes,
        fastPeriod: 12,
        slowPeriod: 26,
        signalPeriod: 9,
        SimpleMAOscillator: false,
        SimpleMASignal: false,
      });

      const latestMACD = macdData[macdData.length - 1];
      const trend = emaFast > emaSlow ? "BULLISH" : emaFast < emaSlow ? "BEARISH" : "NEUTRAL";

      console.log(
        chalk.blue(
          `[${new Date().toLocaleTimeString()}] ⏳ Waiting for signal | Price: ${price.toFixed(
            3
          )} | RSI: ${rsi?.toFixed(2)} | Trend: ${trend} | EMA20: ${emaFast?.toFixed(
            2
          )} | EMA50: ${emaSlow?.toFixed(2)} | Balance: ₹${balance.toFixed(2)}`
        )
      );
    }
  }

  const closes = candles.map((c) => c.close);
  if (closes.length < REQUIRED_CANDLES) return; // wait for enough data for indicators

  // --- Indicator calculations ---
  const rsiArr = RSI.calculate({ values: closes, period: RSI_PERIOD });
  const rsi = rsiArr[rsiArr.length - 1];

  const emaFastArr = EMA.calculate({ values: closes, period: EMA_FAST });
  const emaSlowArr = EMA.calculate({ values: closes, period: EMA_SLOW });

  const emaFast = emaFastArr[emaFastArr.length - 1];
  const emaSlow = emaSlowArr[emaSlowArr.length - 1];

  const macdData = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });

  const latestMACD = macdData[macdData.length - 1];
  const prevMACD = macdData[macdData.length - 2];

  const macdCrossUp =
    prevMACD && latestMACD && prevMACD.MACD < prevMACD.signal && latestMACD.MACD > latestMACD.signal;
  const macdCrossDown =
    prevMACD && latestMACD && prevMACD.MACD > prevMACD.signal && latestMACD.MACD < latestMACD.signal;

  const trend =
    emaFast > emaSlow ? "BULLISH" : emaFast < emaSlow ? "BEARISH" : "NEUTRAL";

  // --- Entry logic ---
  if (!position && rsi && emaFast && emaSlow && latestMACD && prevMACD) {
    if (rsi < 30 && trend === "BULLISH" && macdCrossUp) {
      position = "LONG";
      entryPrice = price;
      console.log(
        chalk.green(
          `[${new Date().toLocaleTimeString()}] 🟢 LONG ENTERED @ ${price.toFixed(
            3
          )} | RSI: ${rsi.toFixed(2)} | EMA20>EMA50 | MACD Bullish`
        )
      );
    } else if (rsi > 70 && trend === "BEARISH" && macdCrossDown) {
      position = "SHORT";
      entryPrice = price;
      console.log(
        chalk.red(
          `[${new Date().toLocaleTimeString()}] 🔴 SHORT ENTERED @ ${price.toFixed(
            3
          )} | RSI: ${rsi.toFixed(2)} | EMA20<EMA50 | MACD Bearish`
        )
      );
    }
  }

  // --- Exit logic ---
  if (position) {
    const change =
      position === "LONG"
        ? (price - entryPrice) / entryPrice
        : (entryPrice - price) / entryPrice;

    const unrealizedPnL = change * balance * leverage;
    const pnlPercent = change * 100;

    console.log(
      chalk.gray(
        `[${new Date().toLocaleTimeString()}] Position: ${position} | Price: ${price.toFixed(
          3
        )} | Unrealized: ₹${unrealizedPnL.toFixed(2)} (${pnlPercent.toFixed(2)}%)`
      )
    );

    if (change >= profitTarget) {
      const profit = change * balance * leverage;
      balance += profit;
      tradeCount++;
      console.log(
        chalk.green(
          `[${new Date().toLocaleTimeString()}] ✅ TP Hit | ${position} closed @ ${price.toFixed(
            3
          )} | Profit: ₹${profit.toFixed(2)} | Balance: ₹${balance.toFixed(2)}`
        )
      );
      position = null;
    } else if (change <= -stopLoss) {
      const loss = stopLoss * balance * leverage;
      balance -= loss;
      tradeCount++;
      console.log(
        chalk.red(
          `[${new Date().toLocaleTimeString()}] ❌ SL Hit | ${position} closed @ ${price.toFixed(
            3
          )} | Loss: ₹${loss.toFixed(2)} | Balance: ₹${balance.toFixed(2)}`
        )
      );
      position = null;
    }
  }
});
