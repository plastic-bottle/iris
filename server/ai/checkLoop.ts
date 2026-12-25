// Checking an AI's result before the author sees it: a fresh conversation gets the same instructions and
// material, and the result, and submits it corrected; this repeats until a check changes nothing, at most
// MAX_CHECKS times (or fewer, for results that one check suffices for, such as reviews). A check changed
// something when the result differs in substance (by `same`) or when it reports a correction, since the
// results are mostly prose (explanations, answers) that a comparison can't judge. A check that fails, or
// is cancelled, ends the checking with the result as it stands.
import { z } from "zod";
import type { CheckRecord, RunStats } from "../../shared/types.ts";

export const MAX_CHECKS = 3;

const CHANGES_DESCRIPTION = "What you corrected, one short line each (not rewording). Empty if everything was right.";
/** The field a checker's submit tool adds, and its JSON schema for the API. */
export const changesField = z.array(z.string()).optional().describe(CHANGES_DESCRIPTION);
export const changesSchema = { type: "array", items: { type: "string" }, description: CHANGES_DESCRIPTION } as const;
export const changeLines = (x: string[] | undefined) =>
  (x ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 50);

/** The system prompt for checking `what` made under `task` (another run's instructions), resubmitted with `submitTool`. */
export function checkerSystem(task: string, submitTool: string, what: string, focus = ""): string {
  return `You check another assistant's work before it reaches the author. It was given the instructions below and the same material you're given, and its ${what} is in the first message.

Check all of it against the material and the instructions. Correct what's wrong, remove what doesn't belong, and add what's missing; leave what's right exactly as it is. Don't reword or restyle correct text, and list only real corrections. Then submit the whole ${what}, corrected, with \`${submitTool}\`, and list what you corrected in \`changes\`, one short line each (empty if everything was right).${focus ? `\n\n${focus}` : ""}

The instructions it was given:

<instructions>
${task}
</instructions>`;
}

/** What earlier checks corrected, for the next one's first message. */
export const earlierChecks = (earlier: string[]) =>
  earlier.length ? `Earlier checks already made these corrections; leave them unless the material clearly shows one is wrong:\n${earlier.map((e) => `- ${e}`).join("\n")}` : "";

/**
 * Checks `first` until a check changes nothing, at most `max` times. With `max` 1 it's a single
 * correcting check, not a loop meant to settle, so one that changes things isn't reported as capped.
 */
export async function checkUntilClean<R>(
  first: R,
  checkOnce: (current: R, pass: number, earlier: string[]) => Promise<{ result: R; changes: string[] }>,
  same: (a: R, b: R) => boolean,
  signal: AbortSignal,
  max = MAX_CHECKS,
): Promise<{ result: R; check: CheckRecord }> {
  let current = first;
  const check: CheckRecord = { passes: [] };
  try {
    for (let n = 1; n <= max; n++) {
      const out = await checkOnce(
        current,
        n,
        check.passes.flatMap((p) => p.changes),
      );
      const changed = !same(out.result, current) || out.changes.length > 0;
      check.passes.push({ changes: changed ? (out.changes.length ? out.changes : ["(not described)"]) : [] });
      current = out.result;
      if (!changed) break;
      if (n === max && max > 1) check.capped = true;
    }
  } catch (err) {
    check.stopped = signal.aborted ? "you cancelled it" : err instanceof Error ? err.message : String(err);
  }
  return { result: current, check };
}

/** Whether two lists hold the same entries, by `key`, in any order. */
export function sameEntries<T>(a: T[], b: T[], key: (x: T) => string): boolean {
  if (a.length !== b.length) return false;
  const ka = a.map(key).sort();
  const kb = b.map(key).sort();
  return ka.every((k, i) => k === kb[i]);
}

/** Text compared loosely: case and spacing don't count. */
export const loose = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** Two runs' figures added up. */
export function addStats(a: RunStats, b: RunStats): RunStats {
  return {
    ...a,
    apiCalls: a.apiCalls + b.apiCalls,
    leanChecks: a.leanChecks + b.leanChecks,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    cacheWrite1hTokens: (a.cacheWrite1hTokens ?? 0) + (b.cacheWrite1hTokens ?? 0) || undefined,
    costUsd: a.costUsd + b.costUsd,
    durationMs: a.durationMs + b.durationMs,
  };
}
