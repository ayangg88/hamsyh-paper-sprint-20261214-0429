// Pump.fun Paper Sprint bot entry (agent-fun/replay/v2).
// The grader runs `node /bot/main.ts`; strategy lives in strategy.ts and the
// wire shim is the kit SDK vendored byte for byte under vendor/ (authorship-excluded).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
