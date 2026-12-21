// Entrypoint for the Pump.fun 6H paper sprint (Dec 21 round).
// The harness speaks first with a hello message, then one batch per slot;
// ShelfRider answers each batch with its orders for that slot. Paper money
// only: 10 SOL of replay capital, ranked by net PnL after every fee.

import { runBot } from './vendor/makefun-bot.ts';
import { ShelfRider } from './strategy.ts';

const rider = new ShelfRider();

await runBot({
  onBatch: (state, batch) => rider.onBatch(state, batch),
});
