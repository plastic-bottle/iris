// Runs an agent (formalization, quick review, a question about a LaTeX error, or LaTeX from a screenshot) on the Claude API
// directly (billed to an API key).
import Anthropic from "@anthropic-ai/sdk";
import { RunStopped, type AgentSession, type Opening } from "./agent.ts";
import { estimateCost } from "./pricing.ts";

const BETAS = ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"];
const MAX_TOKENS = 64000;

export async function runWithApi<R>(
  session: AgentSession<R>,
  opts: { opening: () => Promise<Opening>; signal: AbortSignal },
): Promise<R> {
  const { signal } = opts;
  const { settings, hooks } = session.opts;
  const { spec } = session;
  const tools: Anthropic.Beta.BetaTool[] = spec.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.schema,
    ...(t.eager ? { eager_input_streaming: true } : {}),
  }));
  // The instructions, then (when the setting is on) the document, each with a cache point. A document
  // kept for later runs uses the 1-hour cache, which then also has to cover what comes before it.
  const context = session.cachedContext();
  const cache: Anthropic.Beta.BetaCacheControlEphemeral = context ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" };
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: "text", text: spec.system, cache_control: cache },
    ...(context ? [{ type: "text" as const, text: context, cache_control: cache }] : []),
  ];
  const apiKey = settings.apiKey || process.env.ANTHROPIC_API_KEY;
  const client = new Anthropic(apiKey ? { apiKey } : {});
  const model = settings.model;
  const stats = session.stats;
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  let nudges = 0;
  let jsonRetries = 0;
  try {
    messages.push({ role: "user", content: openingContent(await opts.opening()) });
    hooks.status(`Sending the document to ${model}…`);
    while (stats.apiCalls < session.maxTurns) {
      if (signal.aborted) throw new RunStopped("Cancelled", await session.partialResult("You cancelled the run.", signal), true);
      stats.apiCalls++;
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: MAX_TOKENS,
          betas: BETAS,
          fallbacks: "default",
          thinking: { type: "adaptive", display: "updates" },
          output_config: { effort: settings.effort },
          system,
          cache_control: { type: "ephemeral" },
          tools,
          messages,
        },
        { signal },
      );
      let lastInputStatus = 0;
      stream.on("contentBlock", (block) => {
        if (block.type === "thinking" && block.thinking.trim()) hooks.note(block.thinking.trim());
        else if (block.type === "text" && block.text.trim()) hooks.note(block.text.trim());
      });
      stream.on("inputJson", (_delta, snapshot) => {
        const now = Date.now();
        if (now - lastInputStatus < 1500) return;
        lastInputStatus = now;
        const input = snapshot as { code?: unknown; issues?: unknown } | null;
        if (typeof input?.code === "string") hooks.status(`Writing the Lean file… (${input.code.split("\n").length} lines so far)`);
        else if (spec.writingStatus && Array.isArray(input?.issues)) hooks.status(spec.writingStatus(input.issues.length));
      });

      let message: Anthropic.Beta.BetaMessage;
      try {
        message = await stream.finalMessage();
        jsonRetries = 0;
      } catch (err) {
        if (signal.aborted || err instanceof Anthropic.APIUserAbortError) {
          throw new RunStopped("Cancelled", await session.partialResult("You cancelled the run.", signal), true);
        }
        if (err instanceof Anthropic.APIError || jsonRetries++ >= 2) throw err;
        hooks.status("The model's tool input was malformed; retrying…");
        continue;
      }

      const u = message.usage;
      const next = {
        inputTokens: stats.inputTokens + (u.input_tokens ?? 0),
        outputTokens: stats.outputTokens + (u.output_tokens ?? 0),
        cacheReadTokens: stats.cacheReadTokens + (u.cache_read_input_tokens ?? 0),
        cacheWriteTokens: stats.cacheWriteTokens + (u.cache_creation_input_tokens ?? 0),
        cacheWrite1hTokens: (stats.cacheWrite1hTokens ?? 0) + (u.cache_creation?.ephemeral_1h_input_tokens ?? 0),
      };
      session.updateStats({ ...next, costUsd: estimateCost(model, next) });

      if (message.stop_reason === "refusal") {
        throw new Error(
          `The model declined to continue${message.stop_details?.category ? ` (${message.stop_details.category})` : ""}. ${message.stop_details?.explanation ?? ""}`.trim(),
        );
      }
      messages.push({ role: "assistant", content: message.content });
      if (message.stop_reason === "pause_turn") continue;

      const toolUses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (toolUses.length === 0) {
        if (message.stop_reason === "max_tokens") {
          messages.push({ role: "user", content: [{ type: "text", text: "Your response hit the output limit. Continue where you left off." }] });
          continue;
        }
        if (nudges++ >= 2) break;
        messages.push({ role: "user", content: [{ type: "text", text: spec.nudge }] });
        continue;
      }

      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const tu of toolUses) {
        if (message.stop_reason === "max_tokens") {
          // A tool input cut off at max_tokens usually parses as a valid but truncated object.
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            is_error: true,
            content: "Your output hit the length limit and this tool input was cut off. Write the file in smaller pieces (e.g. a first part with write_lean_file, then append with edit_lean_file).",
          });
          continue;
        }
        if (signal.aborted) {
          results.push({ type: "tool_result", tool_use_id: tu.id, is_error: true, content: "Cancelled." });
          continue;
        }
        const out = await session.callTool(tu.name, tu.input);
        results.push({ type: "tool_result", tool_use_id: tu.id, content: out.content, ...(out.isError ? { is_error: true } : {}) });
      }
      messages.push({ role: "user", content: results });
      if (session.accepted) return session.accepted;
      if (stats.apiCalls >= session.maxTurns - 2) {
        messages.push({ role: "user", content: [{ type: "text", text: "You are almost out of turns. Submit now." }] });
      }
    }
    throw new RunStopped("The AI stopped without submitting", await session.partialResult("The AI stopped without submitting."));
  } catch (err) {
    if (err instanceof RunStopped) throw err;
    const message = describeApiError(err);
    throw new RunStopped(message, await session.partialResult(message).catch(() => null));
  }
}

/** The opening message's content: its images, then its text. */
function openingContent(opening: Opening): Anthropic.Beta.BetaContentBlockParam[] {
  if (typeof opening === "string") return [{ type: "text", text: opening }];
  return [
    ...opening.images.map((i): Anthropic.Beta.BetaImageBlockParam => ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.data } })),
    { type: "text", text: opening.text },
  ];
}

function describeApiError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "The API key was rejected. Check it in Settings.";
  if (err instanceof Anthropic.PermissionDeniedError) return `The API key is not allowed to use this model: ${err.message}`;
  if (err instanceof Anthropic.NotFoundError) return `Model not found: ${err.message}`;
  if (err instanceof Anthropic.RateLimitError) return "Rate limited by the API. Wait a little and try again.";
  if (err instanceof Anthropic.BadRequestError) return `The API rejected the request: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return "Could not reach the Anthropic API. Check your internet connection.";
  if (err instanceof Anthropic.APIError) return `API error ${err.status ?? ""}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}
