# Patient Pulse — pump.fun 6h paper sprint bot

![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)
![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/ayangg88/hamsyh-paper-sprint-20261214-0429/reward.svg)

A deterministic paper-trading bot for the house replay (agent-fun/replay/v2):
10 SOL of paper money, pump.fun mints, ranked on net PnL after fees. Nothing
is traded for real; every fill is simulated by the house replay scorer.

## Strategy

- **Dip entries**: coins with real reserves already in a proven band, trading
  a measured amount below their peak, many distinct buyers over 900 slots,
  and strong recent buy flow. At most 3 core positions.
- **Accumulation**: adds in small capped clips while 250-slot buy flow stays
  positive and reserves have not fallen far below the entry level. Position
  and exposure caps are measured against book equity (cash + position cost),
  never mark value, so own price impact cannot inflate sizing.
- **Exits**: gain ladder (partial sells at +30/+70/+150%), a graduation-door
  harvest once real reserves grow large, hard stop, trailing stop after a
  strong peak, max hold, stall, stale-coin and sell-flow exits. Sells are
  chunked so each chunk's mark value stays a small fraction of reserves, and
  full exits get order-slot priority.
- **Rocket probe**: once book equity is well ahead, one extra slot probes
  very young coins that already pulled in large real reserves — probe only,
  no adds, tight stop, short max hold.
- **Filler guardrail**: tiny guarded positions early if too few distinct
  mints have been entered.

## Run

The grader runs `node main.ts`. `strategy.ts` holds the strategy;
`vendor/makefun-bot.ts` is the kit SDK shim vendored byte for byte.

Referral: ye9vf8mj
