// USD per million tokens. `cacheWrite` is the 5-minute rate; 1-hour writes cost twice the input rate.
interface Price {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

const PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-opus-5-6": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
};

export const MODEL_CHOICES = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 (recommended)" },
  { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
  { id: "claude-fable-5-1", label: "Claude Fable 5.1 (most capable, ~2.5x cost)" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (faster, cheaper)" },
];

export function estimateCost(
  model: string,
  usage: { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheWrite1hTokens?: number; cacheReadTokens: number },
): number {
  const p = PRICES[model] ?? PRICES["claude-opus-5-5"];
  const write1h = Math.min(usage.cacheWrite1hTokens ?? 0, usage.cacheWriteTokens);
  return (
    (usage.inputTokens * p.input +
      usage.outputTokens * p.output +
      (usage.cacheWriteTokens - write1h) * p.cacheWrite +
      write1h * p.input * 2 +
      usage.cacheReadTokens * p.cacheRead) /
    1e6
  );
}
