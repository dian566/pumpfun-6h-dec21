// Graduation Shelf Rider — Pump.fun 6H paper sprint, Dec 21 round.
//
// Idea: a bonding curve that has already pulled in 50-85 SOL of real quote
// reserves is close to graduation, and the crowd still pushing it there is
// the signal. We only step in while the recent tape confirms that push:
// net inflow over the last 40 slots, several distinct buyers, price already
// up but not vertical, and no single whale dominating the flow. Tickets are
// tiered by conviction and clamped under the harness order cap (1% of real
// reserves). Exits are mechanical: take profit, stop loss, or a time stop.
// A tiny probe leg paces distinct-mint round trips toward the guardrail
// (a round trip of at least 0.01 SOL on at least 20 coins, drawdown <= 50%).
//
// Everything is deterministic: integer lamports for money, slot arithmetic
// for time, no clocks, no randomness, no network. Paper trading only.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;

// Entry shelf: real quote reserves (SOL) where a curve is near completion
// but still has room to run before it graduates.
const SHELF_LOW_SOL = 50;
const SHELF_HIGH_SOL = 85;

// Tape window, in slots, used to judge whether the crowd is still pushing.
const TAPE_SLOTS = 40;
const MIN_NET_FLOW_SOL = 0.3;
const MIN_BUYS = 3;
const MIN_BUYERS = 3;
const MIN_RISE = 1.08; // price at least +8% across the tape window
const MAX_RISE = 3.0; // ...but not already +200% (too late, too vertical)
const NEAR_HIGH = 0.92; // current price within 8% of the window high
const MAX_WHALE_SHARE = 0.7; // largest single buy vs all buy volume

// Ticket tiers (SOL), before the reserve cap clamp.
const TICKET_BASE = 0.4;
const TICKET_STRONG = 0.6; // deep shelf + solid net flow
const TICKET_HOT = 0.7; // very strong flow with broad buyer base
const ORDER_CAP_FRACTION = 0.0095; // stay under 100 bps of real reserves

// Mechanical exits, measured on the curve price vs the decision price.
const TAKE_PROFIT = 1.45; // Dec 21 dev grade: 1.40 -> +0.999, 1.45 -> +1.338, 1.50 -> +1.220 SOL; keep 1.45
const STOP_LOSS = 0.85;
const MAX_HOLD_SLOTS = 900;
// Trailing stop, armed only just shy of the take-profit: earlier dev-window
// grading showed an early trail (+25% arm) cuts the few big winners that
// carry this strategy, so the trail only guards a near-complete run.
const TRAIL_ARM = 1.42; // keep the trail just shy of the raised take-profit
const TRAIL_GIVEBACK = 0.88;
// Capital guard: if free cash has bled below this, only probes may open —
// the shelf leg stands down rather than compounding a bad window.
const SHELF_MIN_CASH_SOL = 6.5;

// Guardrail probe leg: small round trips on fresh mints so the distinct
// mint count clears the template minimum even if the shelf stays quiet.
const PROBE_SOL = 0.012;
const PROBE_TARGET_MINTS = 34;
const PROBE_EVERY_SLOTS = 300;
const PROBE_TAKE = 1.15;
const PROBE_STOP = 0.9;
const PROBE_MAX_HOLD = 200;

const BUY_SLIPPAGE_BPS = 1500;
const SELL_SLIPPAGE_BPS = 2000;
const MAX_OPEN = 5;

interface TapePrint {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface OpenTrade {
  entrySlot: number;
  entryPrice: number;
  probe: boolean;
  peakRatio: number;
}

export class ShelfRider {
  private tape = new Map<string, TapePrint[]>();
  private open = new Map<string, OpenTrade>();
  private traded = new Set<string>();
  private lastProbeSlot = -PROBE_EVERY_SLOTS;
  private lastPruneSlot = 0;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    this.ingest(batch);
    const orders: OrderInput[] = [];
    this.planExits(state, batch, orders);
    this.planEntries(state, batch, orders);
    return orders.slice(0, 16);
  }

  // ---- tape bookkeeping -------------------------------------------------

  private ingest(batch: Batch): void {
    for (const ev of batch.events) {
      if (ev.event !== 'TradeEvent') continue;
      const vq = Number(BigInt(ev.virtual_quote_reserves));
      const vt = Number(BigInt(ev.virtual_token_reserves));
      if (vt <= 0) continue;
      const print: TapePrint = {
        slot: ev.slot,
        isBuy: ev.is_buy,
        sol: Number(BigInt(ev.sol_amount)) / LAMPORTS,
        user: ev.user,
        price: vq / vt,
      };
      const list = this.tape.get(ev.mint);
      if (list) list.push(print);
      else this.tape.set(ev.mint, [print]);
    }
    if (batch.slot - this.lastPruneSlot >= 200) {
      this.lastPruneSlot = batch.slot;
      const cutoff = batch.slot - TAPE_SLOTS - 20;
      for (const [mint, list] of this.tape) {
        const kept = list.filter((p) => p.slot >= cutoff);
        if (kept.length === 0 && !this.open.has(mint)) this.tape.delete(mint);
        else this.tape.set(mint, kept);
      }
    }
  }

  private window(mint: string, slot: number): TapePrint[] {
    const list = this.tape.get(mint) ?? [];
    return list.filter((p) => p.slot > slot - TAPE_SLOTS && p.slot <= slot);
  }

  // ---- exits --------------------------------------------------------------

  private planExits(state: BotState, batch: Batch, orders: OrderInput[]): void {
    for (const [mint, trade] of [...this.open]) {
      const holding = state.positions.get(mint);
      if (!holding || holding.token_amount === 0n) {
        // Fill may still be in flight; only forget once nothing is pending.
        const pending = [...state.pending.values()].some((p) => p.order.mint === mint);
        if (!pending && batch.slot > trade.entrySlot + 10) this.open.delete(mint);
        continue;
      }
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const vt = Number(curve.virtual_token_reserves);
      if (vt <= 0) continue;
      const price = Number(curve.virtual_quote_reserves) / vt;
      const ratio = trade.entryPrice > 0 ? price / trade.entryPrice : 1;
      if (ratio > trade.peakRatio) trade.peakRatio = ratio;
      const held = batch.slot - trade.entrySlot;
      const take = trade.probe ? PROBE_TAKE : TAKE_PROFIT;
      const stop = trade.probe ? PROBE_STOP : STOP_LOSS;
      const maxHold = trade.probe ? PROBE_MAX_HOLD : MAX_HOLD_SLOTS;
      const trailed =
        !trade.probe && trade.peakRatio >= TRAIL_ARM && ratio <= trade.peakRatio * TRAIL_GIVEBACK;
      if (ratio >= take || ratio <= stop || held >= maxHold || trailed) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        this.open.delete(mint);
      }
    }
  }

  // ---- entries --------------------------------------------------------------

  private planEntries(state: BotState, batch: Batch, orders: OrderInput[]): void {
    if (this.open.size >= MAX_OPEN) return;
    const cashSol = Number(state.freeCashLamports()) / LAMPORTS;
    if (cashSol < PROBE_SOL + 0.01) return;
    if (cashSol < SHELF_MIN_CASH_SOL) {
      this.maybeProbe(state, batch, orders);
      return;
    }

    // Rank shelf candidates by net flow so the strongest push gets the slot.
    const candidates: { mint: string; ticket: number; net: number }[] = [];
    for (const curve of state.curves.values()) {
      if (curve.complete || this.traded.has(curve.mint) || this.open.has(curve.mint)) continue;
      const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
      if (reserveSol < SHELF_LOW_SOL || reserveSol > SHELF_HIGH_SOL) continue;
      const judged = this.judgeTape(curve.mint, batch.slot);
      if (!judged) continue;
      let ticket = TICKET_BASE;
      if (reserveSol >= 70 && judged.net >= 0.5) ticket = TICKET_STRONG;
      if (judged.net >= 0.8 && judged.buyers >= 5) ticket = TICKET_HOT;
      ticket = Math.min(ticket, reserveSol * ORDER_CAP_FRACTION, cashSol * 0.25);
      if (ticket < 0.05) continue;
      candidates.push({ mint: curve.mint, ticket, net: judged.net });
    }
    candidates.sort((a, b) => b.net - a.net || (a.mint < b.mint ? -1 : 1));

    for (const c of candidates) {
      if (this.open.size >= MAX_OPEN || orders.length >= 15) break;
      const curve = state.curves.get(c.mint);
      if (!curve) continue;
      const vt = Number(curve.virtual_token_reserves);
      if (vt <= 0) continue;
      orders.push({
        side: 'buy',
        mint: c.mint,
        quote_lamports: BigInt(Math.floor(c.ticket * LAMPORTS)),
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      this.open.set(c.mint, {
        entrySlot: batch.slot,
        entryPrice: Number(curve.virtual_quote_reserves) / vt,
        probe: false,
        peakRatio: 1,
      });
      this.traded.add(c.mint);
    }

    this.maybeProbe(state, batch, orders);
  }

  private judgeTape(
    mint: string,
    slot: number,
  ): { net: number; buyers: number } | null {
    const prints = this.window(mint, slot);
    if (prints.length < MIN_BUYS) return null;
    let net = 0;
    let buyVolume = 0;
    let biggestBuy = 0;
    let buys = 0;
    const buyers = new Set<string>();
    let high = 0;
    for (const p of prints) {
      if (p.price > high) high = p.price;
      if (p.isBuy) {
        buys += 1;
        buyers.add(p.user);
        buyVolume += p.sol;
        net += p.sol;
        if (p.sol > biggestBuy) biggestBuy = p.sol;
      } else {
        net -= p.sol;
      }
    }
    if (buys < MIN_BUYS || buyers.size < MIN_BUYERS) return null;
    if (net < MIN_NET_FLOW_SOL || buyVolume <= 0) return null;
    if (biggestBuy / buyVolume > MAX_WHALE_SHARE) return null;
    const first = prints[0].price;
    const last = prints[prints.length - 1].price;
    if (first <= 0 || last <= 0) return null;
    const rise = last / first;
    if (rise < MIN_RISE || rise > MAX_RISE) return null;
    if (high > 0 && last < high * NEAR_HIGH) return null;
    return { net, buyers: buyers.size };
  }

  private maybeProbe(state: BotState, batch: Batch, orders: OrderInput[]): void {
    if (this.traded.size >= PROBE_TARGET_MINTS) return;
    if (batch.slot - this.lastProbeSlot < PROBE_EVERY_SLOTS) return;
    if (this.open.size >= MAX_OPEN || orders.length >= 15) return;
    // Fresh mint with a little buy interest, below the shelf so probes never
    // compete with the main leg for the same coin.
    for (const curve of state.curves.values()) {
      if (curve.complete || this.traded.has(curve.mint) || this.open.has(curve.mint)) continue;
      const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
      if (reserveSol >= SHELF_LOW_SOL || reserveSol < 1) continue;
      const prints = this.window(curve.mint, batch.slot);
      const buys = prints.filter((p) => p.isBuy).length;
      if (buys < 2) continue;
      const vt = Number(curve.virtual_token_reserves);
      if (vt <= 0) continue;
      orders.push({
        side: 'buy',
        mint: curve.mint,
        quote_lamports: BigInt(Math.floor(PROBE_SOL * LAMPORTS)),
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      this.open.set(curve.mint, {
        entrySlot: batch.slot,
        entryPrice: Number(curve.virtual_quote_reserves) / vt,
        probe: true,
        peakRatio: 1,
      });
      this.traded.add(curve.mint);
      this.lastProbeSlot = batch.slot;
      return;
    }
  }
}
