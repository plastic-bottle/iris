// What the driver (apiDriver) needs from a run: its prompt and tools, and a session
// that runs the tools and builds the result. Formalization (session.ts) and quick review (review.ts)
// are the two kinds of run; asking how to fix a LaTeX error (fixError.ts) and writing LaTeX from a
// screenshot (imageLatex.ts) use the same driver.
import type Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import type { RunResult, RunStats, Settings } from "../../shared/types.ts";

/** An image sent with the opening message, base64-encoded. */
export interface OpeningImage {
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: string;
}

/** The opening message: text, or text with images (shown to the model before it). */
export type Opening = string | { text: string; images: OpeningImage[] };

export interface RunHooks {
  status: (message: string) => void;
  note: (text: string) => void;
  /** `check` is 0 for checks outside the budget: `initial` (the previous file, before the AI starts) or the final verification. */
  leanCheck: (info: { check: number; initial?: boolean; errors: number; sorries: number; durationMs: number }) => void;
  stats: (stats: RunStats) => void;
}

export class RunStopped<R = RunResult> extends Error {
  constructor(
    message: string,
    readonly partial: R | null,
    readonly cancelled = false,
  ) {
    super(message);
  }
}

export interface ToolSpec {
  name: string;
  description: string;
  /** Validates the input. */
  input: z.ZodObject<z.ZodRawShape>;
  /** The JSON schema sent to the API. */
  schema: Anthropic.Beta.BetaTool["input_schema"];
  /** Inputs can be long (whole files, many issues): stream them as they are generated. */
  eager?: boolean;
}

export interface AgentSpec {
  system: string;
  tools: ToolSpec[];
  /** Sent when the AI ends its turn without submitting. */
  nudge: string;
  /** Status while the AI writes its submission, given the number of issues so far. */
  writingStatus?: (issues: number) => string;
}

export interface ToolOutcome<R = RunResult> {
  content: string;
  isError?: boolean;
  /** Set when a submission was accepted: the run is complete. */
  result?: R;
}

export interface AgentSession<R> {
  readonly spec: AgentSpec;
  readonly opts: { settings: Settings; hooks: RunHooks };
  readonly stats: RunStats;
  /** Upper bound on model turns, so a confused run can't go on forever. */
  readonly maxTurns: number;
  /** The accepted result, once the AI's submission succeeds. */
  readonly accepted: R | null;
  /**
   * What goes in the system prompt after the instructions so it stays cached between runs: the
   * document, when the "keep the document cached" setting is on (the opening message then leaves it
   * out). Null otherwise.
   */
  cachedContext(): string | null;
  /** Runs a tool call. `input` is untrusted model output and is validated here. */
  callTool(name: string, input: unknown): Promise<ToolOutcome<R>>;
  /** The best result available when a run ends early, or null to keep the previous one. */
  partialResult(reason: string, signal?: AbortSignal): Promise<R | null>;
  updateStats(patch: Partial<RunStats>): void;
}
