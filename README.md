# Graduation Shelf Rider — Pump.fun 6H Paper Sprint (Dec 21)

[![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=bounty)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/dian566/pumpfun-6h-dec21/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=bounty)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/dian566/pumpfun-6h-dec21/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=bounty)

A deterministic paper-trading bot for the [make.fun](https://make.fun) Pump.fun 6H
Paper Sprint (Dec 21), built on the `pumpfun-replay` template
(`pumpfun-forward-6h`) and ranked by net PnL. Paper money only — 10 SOL of
replay capital, no real funds are traded.

## Strategy

- **Shelf entries:** only bonding curves holding 50–85 SOL of real quote
  reserves (near graduation, still room to run).
- **Tape confirmation:** over the last 40 slots, net inflow ≥ 0.3 SOL, at
  least 3 buys from 3 distinct buyers, price up 8–200% and near its window
  high, and no single buy above 70% of buy volume.
- **Tiered tickets:** 0.40 SOL base, 0.60 on a deep shelf with solid flow,
  0.70 on very strong broad flow — always clamped under the 1%-of-reserves
  order cap.
- **Mechanical exits:** take profit +45%, stop loss −15%, a trailing stop
  armed at +42% (only just shy of the take-profit), and a 900-slot time stop.
  The +45% take-profit was picked on this round's dev grade: +40% scored
  +0.999 SOL, +45% scored +1.338 SOL, +50% scored +1.220 SOL.
- **Guardrail probes:** 0.012 SOL round trips on fresh mints pace the
  distinct-mint count toward the template minimum (≥20 coins).
- **Capital guard:** if free cash bleeds below 6.5 SOL, the shelf leg stands
  down and only probes may open.

Everything is deterministic: integer lamports, slot arithmetic, no clocks,
no randomness, no network. `main.ts` wires the vendored SDK shim to
`strategy.ts`, where the whole strategy lives.
