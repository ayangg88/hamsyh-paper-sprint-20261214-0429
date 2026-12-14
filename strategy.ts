// Patient Pulse successor: dip-entry accumulation bot for the pump.fun 6h paper sprint.
// Deterministic, no clock/random/network. Book-equity sizing (cash + position cost),
// flow-gated adds in capped clips, chunked exits, gain ladder, graduation-door harvest,
// an equity-gated young-coin probe sleeve once the book is well ahead, and a filler
// guardrail that keeps the distinct-mint count pacing up early in the window.

const SOL = 1e9;
const MAX_POS = 3;
const PROBE_FRAC = 0.0095;
const STAKE_FRAC = 1.056583108727757;
const EXPOSURE_FRAC = 0.9302197571650985;
const ADD_FLOW = 0.6;
const ADD_GAIN_MIN = -0.4889643736641114;
const ADD_DIP = 0.1;
const EARN_MARK = 0.15;
const STOP = -0.2709493000653815;
const TRAIL_ARM = 0.3595484605394928;
const TRAIL = 0.22;
const MAX_HOLD = 6500;
const STALL = 2751;
const COOLDOWN = 900;
const MAX_ENTRIES = 3;
const FLOW_EXIT_FRAC = 0.026485782950453878;
const DIP_BUYERS = 16;
const DIP_LO = 0.08623755830909331;
const DIP_HI = 0.1689692027318953;
const DIP_REAL = 24.24601509246075;
const DIP_REAL_HI = 120;
const DIP_FLOW_RATIO = 2.5766858048390255;
const DIP_VEL_MIN = 5;
const DIP_SCORE_W = 0.1;
const SELL_CHUNK_FRAC = 0.0058;
const SELL_CHUNKS = 16;
const SELL_SLOT_CAP = 15;
const BUY_SLIP = 1000;
const SELL_SLIP = 10000;
const MIN_REAL = 5;
const ENTRY_REAL_HI = 80;
const DOOR_REAL = 70.95456724802062;
const DOOR_FRAC = 0.46451216425592967;
const AGE_DOOR_W = 0.2;
const AGE_LADDER_W = -0.2;
const BUY_CAP = 0.0099;
const ADD_CAP_FRAC = 0.0095;
const ADD_MAX_GAIN = 0.3855485468778739;
const ADD_MAX_HELD = 20000;
const ADD_REAL_GATE = 0.8532608191485154;
const LADDER: [number, number][] = [[0.3, 0.3], [0.7, 0.4], [1.5, 0.5]];
const ROCKET_AGE = 10;
const ROCKET_REAL_LO = 24;
const ROCKET_REAL_HI = 80;
const ROCKET_EQ_MIN = 62;
const ROCKET_STOP = -0.06;
const ROCKET_MAX_HOLD = 200;
const ROCKET_STAKE_FRAC = 0.03;
const FILLER_TARGET = 22;
const FILLER_RATE = 2447;
const FILLER_CAP = 4;
const FILLER_REAL_LO = 10.083395788439203;
const FILLER_REAL_HI = 72;
const FILLER_RATIO = 1.2;
const FILLER_BUYERS = 3;
const FILLER_GAIN = 0.05;
const FILLER_HOLD = 300;

interface Coin {
  first: number; last: number; price: number; mark: number; real: number;
  markReal: number; peak: number; complete: boolean; entries: number;
  cool: number; lastExitGain: number;
  tape: [number, number, number, Set<string>][];
}
interface Pos {
  entrySlot: number; peak: number; lastAddPrice: number; filler: boolean;
  channel: string; ladderTier: number; entryReal: number;
}

export function createStrategy() {
  const coins = new Map<string, Coin>();
  const poss = new Map<string, Pos>();
  const entered = new Set<string>();
  const filler = new Set<string>();
  const pendChan = new Map<string, string>();
  let firstSlot = -1;

  function coin(mint: string, slot: number): Coin {
    let c = coins.get(mint);
    if (!c) {
      c = { first: slot, last: slot, price: 0, mark: 0, real: 0, markReal: 0,
        peak: 0, complete: false, entries: 0, cool: 0, lastExitGain: 0, tape: [] };
      coins.set(mint, c);
    }
    return c;
  }
  function stats(c: Coin, slot: number, span: number) {
    let buy = 0, sell = 0;
    const buyers = new Set<string>();
    for (let i = c.tape.length - 1; i >= 0; i--) {
      const t = c.tape[i]!;
      if (t[0] < slot - span) break;
      buy += t[1]; sell += t[2];
      for (const u of t[3]) buyers.add(u);
    }
    return { buy, sell, buyers: buyers.size };
  }
  function newPos(mint: string, slot: number): Pos {
    const c = coins.get(mint);
    return { entrySlot: slot, peak: c?.mark || c?.price || 0,
      lastAddPrice: c?.price ?? 0, filler: filler.has(mint),
      channel: pendChan.get(mint) ?? 'dip', ladderTier: 0, entryReal: c?.real ?? 0 };
  }

  return {
    onBatch(state: any, batch: any) {
      const slot: number = batch.slot;
      if (firstSlot < 0) firstSlot = slot;
      const touched = new Map<string, [number, number, Set<string>]>();
      for (const ev of batch.events) {
        const c = coin(ev.mint, slot);
        if (ev.event === 'CreateEvent') {
          const vt = Number(ev.virtual_token_reserves), vs = Number(ev.virtual_quote_reserves);
          if (vt > 0) { c.price = vs / vt; c.peak = Math.max(c.peak, c.price); }
        } else if (ev.event === 'CompleteEvent') {
          c.complete = true;
        } else if (ev.event === 'TradeEvent') {
          const vt = Number(ev.virtual_token_reserves), vs = Number(ev.virtual_quote_reserves);
          if (vt > 0) {
            c.price = vs / vt;
            c.real = Number(ev.real_sol_reserves) / SOL;
            c.last = slot;
            c.peak = Math.max(c.peak, c.price);
          }
          let agg = touched.get(ev.mint);
          if (!agg) { agg = [0, 0, new Set()]; touched.set(ev.mint, agg); }
          const amt = Number(ev.sol_amount) / SOL;
          if (ev.is_buy) { agg[0] += amt; if (ev.user) agg[2].add(ev.user); }
          else agg[1] += amt;
        }
      }
      for (const [mint, agg] of touched) {
        const c = coins.get(mint)!;
        c.tape.push([slot, agg[0], agg[1], agg[2]]);
        while (c.tape.length && c.tape[0]![0] < slot - 1200) c.tape.shift();
      }
      for (const m of batch.marks ?? []) {
        const c = coins.get(m.mint);
        if (!c) continue;
        const vt = Number(m.virtual_token_reserves), vq = Number(m.virtual_quote_reserves);
        if (vt > 0 && vq > 0) { c.mark = vq / vt; c.markReal = Number(m.real_quote_reserves) / SOL; }
      }
      for (const f of batch.fills ?? []) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') {
          entered.add(f.mint);
          const c = coins.get(f.mint);
          if (!poss.has(f.mint)) { poss.set(f.mint, newPos(f.mint, slot)); if (c) c.entries++; }
          else if (c) poss.get(f.mint)!.lastAddPrice = c.price;
        } else if (!state.positions.has(f.mint)) {
          poss.delete(f.mint);
          const c = coins.get(f.mint);
          if (c) c.cool = slot + COOLDOWN;
        }
      }
      for (const mint of [...poss.keys()]) if (!state.positions.has(mint)) poss.delete(mint);
      for (const mint of state.positions.keys()) {
        if (!poss.has(mint)) { poss.set(mint, newPos(mint, slot)); entered.add(mint); }
      }
      const pendSell = new Set<string>(), pendBuy = new Set<string>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') pendSell.add(po.order.mint);
        else pendBuy.add(po.order.mint);
      }
      let exposure = 0;
      const cash = Number(state.cash) / SOL;
      for (const [, h] of state.positions) exposure += Number(h.cost_lamports) / SOL;
      let pendingSpend = 0;
      const pendAmt = new Map<string, number>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'buy') {
          const a = Number(po.order.quote_lamports) / SOL;
          pendingSpend += a;
          pendAmt.set(po.order.mint, (pendAmt.get(po.order.mint) ?? 0) + a);
        }
      }
      const equity = cash + exposure;
      let spentThisBatch = 0;
      const orders: any[] = [];
      const buy = (mint: string, sol: number) => {
        const c = coins.get(mint)!;
        const s = Math.min(sol, BUY_CAP * Math.max(c.real, c.markReal),
          (cash - 0.1 - pendingSpend - spentThisBatch) * 0.99);
        if (s < 0.01 || orders.length >= 16) return 0;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(s * SOL)), max_slippage_bps: BUY_SLIP });
        spentThisBatch += s;
        return s;
      };
      let sellOrders = 0;
      const sellChunked = (mint: string, frac: number, cap: number = SELL_SLOT_CAP) => {
        const h = state.positions.get(mint);
        const c = coins.get(mint)!;
        if (!h) return false;
        const total = BigInt(Math.floor(Number(h.token_amount) * Math.min(frac, 1)));
        if (total <= 0n) return false;
        const pr = c.mark || c.price;
        const realRef = Math.max(c.markReal, c.real, 1);
        let chunk = total;
        if (pr > 0) {
          const maxTok = BigInt(Math.floor(SELL_CHUNK_FRAC * realRef * SOL / pr));
          if (maxTok > 0n && maxTok < chunk) chunk = maxTok;
          if (chunk <= 0n) chunk = total;
        }
        let left = total, placed = false, n = 0;
        while (left > 0n && orders.length < 16 && n < SELL_CHUNKS && sellOrders < cap) {
          const t = left < chunk ? left : chunk;
          if (t <= 0n) break;
          sellOrders++;
          orders.push({ side: 'sell', mint, token_amount: t, max_slippage_bps: SELL_SLIP });
          left -= t; placed = true; n++;
        }
        return placed;
      };

      // ---- exits ----
      const selling = new Set<string>();
      const decisions: { mint: string; frac: number; gain: number }[] = [];
      for (const mint of [...state.positions.keys()].sort()) {
        if (pendSell.has(mint)) continue;
        const h = state.positions.get(mint), c = coins.get(mint), pos = poss.get(mint);
        if (!c || !pos) continue;
        const pr = c.price || c.mark;
        if (pr <= 0) continue;
        pos.peak = Math.max(pos.peak, pr);
        const entry = Number(h.cost_lamports) / Number(h.token_amount);
        if (entry <= 0) continue;
        const gain = pr / entry - 1;
        const peakGain = pos.peak / entry - 1;
        const held = slot - pos.entrySlot;
        let frac = 0;
        if (pos.filler && (held > FILLER_HOLD || gain >= FILLER_GAIN || gain <= -FILLER_GAIN)) frac = 1;
        else if (c.complete) frac = 0;
        else if (c.real >= DOOR_REAL && gain >= 0) {
          frac = Math.min(0.95, Math.max(0,
            Math.min(0.95, DOOR_FRAC * c.real / 85) * (1 + AGE_DOOR_W * held / 1000)));
        }
        else if (pos.channel === 'rocket' && gain <= ROCKET_STOP) frac = 1;
        else if (pos.channel === 'rocket' && held > ROCKET_MAX_HOLD) frac = 1;
        else if (gain <= STOP) frac = 1;
        else if (peakGain >= TRAIL_ARM && pr <= pos.peak * (1 - TRAIL)) frac = 1;
        else if (held > MAX_HOLD) frac = 1;
        else if (held > STALL && peakGain < 0.25) frac = 1;
        else if (slot - c.last > 900 && held > 300) frac = 1;
        else {
          let tier = 0;
          for (const [g] of LADDER) if (gain >= g) tier++;
          if (tier > pos.ladderTier) {
            frac = Math.min(0.95, Math.max(0, LADDER[tier - 1]![1] * (1 + AGE_LADDER_W * held / 1000)));
            pos.ladderTier = tier;
          }
        }
        if (!frac && held > 100 && gain < 0.3) {
          const s = stats(c, slot, 250);
          if (s.sell > 2 * Math.max(s.buy, 0.01) && s.sell > FLOW_EXIT_FRAC * Math.max(c.real, 1)) frac = 1;
        }
        if (frac > 0) decisions.push({ mint, frac, gain });
      }
      decisions.sort((a, b) => (b.frac >= 1 ? 1 : 0) - (a.frac >= 1 ? 1 : 0));
      for (const d of decisions) {
        if (sellChunked(d.mint, d.frac)) {
          selling.add(d.mint);
          if (d.frac >= 1) {
            const c = coins.get(d.mint);
            if (c) c.lastExitGain = d.gain;
          }
        }
      }

      // ---- adds: flow-gated accumulation in capped clips ----
      for (const mint of [...state.positions.keys()].sort()) {
        if (orders.length >= 16) break;
        if (selling.has(mint) || pendSell.has(mint)) continue;
        const h = state.positions.get(mint), c = coins.get(mint), pos = poss.get(mint);
        if (!c || !pos || pos.filler || c.complete || c.price <= 0) continue;
        if (pos.channel === 'rocket') continue;
        if (slot - pos.entrySlot > ADD_MAX_HELD) continue;
        if (pos.entryReal > 0 && c.real < pos.entryReal * ADD_REAL_GATE) continue;
        const cost = Number(h.cost_lamports) / SOL + (pendAmt.get(mint) ?? 0);
        const stakeCap = STAKE_FRAC * equity;
        if (cost >= stakeCap || exposure >= EXPOSURE_FRAC * equity) continue;
        const entry = Number(h.cost_lamports) / Number(h.token_amount);
        const pr = c.price || c.mark;
        const gain = entry > 0 ? pr / entry - 1 : 0;
        const peakGain = entry > 0 ? pos.peak / entry - 1 : 0;
        const s = stats(c, slot, 250);
        const flow = s.buy - s.sell;
        const dipAdd = peakGain >= EARN_MARK && pos.lastAddPrice > 0 &&
          c.price <= pos.lastAddPrice * (1 - ADD_DIP) && gain > -0.35;
        if (gain > ADD_MAX_GAIN) continue;
        if (!dipAdd && (gain < ADD_GAIN_MIN || flow < ADD_FLOW)) continue;
        const want = Math.min(ADD_CAP_FRAC * Math.max(c.real, c.markReal),
          stakeCap - cost, EXPOSURE_FRAC * equity - exposure);
        const placed = buy(mint, want);
        if (placed > 0) exposure += placed;
      }

      // ---- entries: dip channel + equity-gated rocket probe ----
      let heldN = state.positions.size +
        [...pendBuy].filter((m) => !state.positions.has(m)).length;
      if (heldN < MAX_POS + 1 && exposure < EXPOSURE_FRAC * equity) {
        const cands: [number, string, string][] = [];
        for (const mint of touched.keys()) {
          const c = coins.get(mint)!;
          if (c.complete || state.positions.has(mint) || pendBuy.has(mint)) continue;
          if (c.entries >= MAX_ENTRIES || slot < c.cool || c.price <= 0) continue;
          if (c.real < MIN_REAL || c.real > ENTRY_REAL_HI) continue;
          if (c.entries > 0 && c.lastExitGain <= 0) continue;
          const age = slot - c.first;
          const s250 = stats(c, slot, 250);
          const vel = s250.buy - s250.sell;
          const dd = c.peak > 0 ? c.price / c.peak - 1 : 0;
          let ok = false, score = 0, chan = 'dip';
          if (c.real >= DIP_REAL && c.real <= DIP_REAL_HI && dd <= -DIP_LO && dd >= -DIP_HI) {
            const s900 = stats(c, slot, 900);
            if (s900.buyers >= DIP_BUYERS && s250.buy > DIP_FLOW_RATIO * s250.sell && vel >= DIP_VEL_MIN) {
              ok = true;
              score = 3 + s900.buyers * DIP_SCORE_W;
              chan = 'dip';
            }
          }
          if (equity >= ROCKET_EQ_MIN && age <= ROCKET_AGE &&
              c.real >= ROCKET_REAL_LO && c.real <= ROCKET_REAL_HI) {
            if (!ok || 100 >= score) chan = 'rocket';
            ok = true;
            score = Math.max(score, 100);
          }
          if (ok) cands.push([-score, mint, chan]);
        }
        cands.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
        let rocketHeld = 0;
        for (const m of state.positions.keys()) if (poss.get(m)?.channel === 'rocket') rocketHeld++;
        for (const m of pendBuy) {
          if (!state.positions.has(m) && pendChan.get(m) === 'rocket') rocketHeld++;
        }
        for (const [, mint, chan] of cands) {
          if (orders.length >= 16) break;
          if (chan === 'rocket') {
            if (rocketHeld >= 1 || heldN >= MAX_POS + 1) continue;
          } else if (heldN - rocketHeld >= MAX_POS) continue;
          const c = coins.get(mint)!;
          const placed = buy(mint, PROBE_FRAC * Math.max(c.real, 1));
          if (placed > 0) {
            heldN++;
            if (chan === 'rocket') rocketHeld++;
            exposure += placed;
            pendChan.set(mint, chan);
          }
        }
      }

      // ---- filler guardrail: keep distinct-mint count pacing up ----
      const elapsed = slot - firstSlot;
      if (entered.size < FILLER_TARGET && elapsed > 2500 &&
          entered.size < Math.min(FILLER_TARGET, elapsed / FILLER_RATE)) {
        let held2 = state.positions.size +
          [...pendBuy].filter((m) => !state.positions.has(m)).length;
        for (const mint of [...touched.keys()].sort()) {
          if (held2 >= FILLER_CAP || orders.length >= 16) break;
          const c = coins.get(mint)!;
          if (c.complete || state.positions.has(mint) || entered.has(mint) || c.entries) continue;
          if (c.real < FILLER_REAL_LO || c.real > FILLER_REAL_HI || c.price <= 0) continue;
          const s = stats(c, slot, 450);
          if (s.buyers < FILLER_BUYERS || s.buy < FILLER_RATIO * Math.max(s.sell, 0.01)) continue;
          filler.add(mint);
          if (buy(mint, 0.015) > 0) held2++;
        }
      }
      if (coins.size >= 4000) {
        for (const [mint, c] of coins) {
          if (!state.positions.has(mint) && slot - c.last > 12000) coins.delete(mint);
        }
      }
      return orders.slice(0, 16);
    },
  };
}
