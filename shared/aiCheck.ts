// How checking an AI's result went, in words for the author (see CheckRecord and server/ai/checkLoop.ts).
import type { CheckRecord } from "./types.ts";

/**
 * When the result wasn't confirmed by a check that changed nothing: how checking went, to follow
 * "Checking …" ("was still finding mistakes after 3 passes"). Null when it was.
 */
export function checkNote(c: CheckRecord | null | undefined): string | null {
  if (!c) return null;
  if (c.stopped) return `didn't finish (${c.stopped})`;
  if (c.capped) return `was still finding mistakes after ${c.passes.length} passes`;
  return null;
}
