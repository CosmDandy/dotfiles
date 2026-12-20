import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateTail, type CodemodeToolDetails, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export type BatchCall = {
  isError?: boolean;
  shellOutcome?: CodemodeToolDetails["calls"][number]["shellOutcome"];
  durationMs?: number;
  outputRange?: [number, number];
  previewTruncated?: boolean;
};

export default function (pi: ExtensionAPI) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;
  pi.registerTool({
    name: "bash_batch",
    label: "Bash batch",
    description: "Run independent Bash commands in parallel, each in its own shell. Returns numbered results in input order. Command output shares a 50 KB / 2000 line preview budget, excluding labels and separators. A failure does not stop or retry other commands.",
    promptGuidelines: ["For independent Bash commands that need no processing, prefer bash_batch over writing a Codemode script."],
    exposure: "model-only",
    reachesTools: () => ["bash"],
    parameters: Type.Object({
      commands: Type.Array(Type.Object({
        command: Type.String({ minLength: 1 }),
        timeout: Type.Optional(Type.Number({ description: "Timeout in seconds" })),
      }), { minItems: 1 }),
    }),
    async execute(_id, { commands }, _signal, onUpdate, ctx) {
      const progress: BatchCall[] = commands.map(() => ({}));
      const publish = () => onUpdate?.({ content: [], details: { calls: progress.slice() } });
      publish();
      const results = await Promise.all(commands.map(async (args, index) => {
        const outcome = await ctx.executeTool("bash", args);
        progress[index] = { isError: outcome.isError, shellOutcome: outcome.result.details?.shellOutcome, durationMs: outcome.durationMs };
        publish();
        return outcome;
      }));
      const budget = {
        maxBytes: Math.max(1, Math.floor(DEFAULT_MAX_BYTES / results.length)),
        maxLines: Math.max(1, Math.floor(DEFAULT_MAX_LINES / results.length)),
      };
      let text = "";
      const calls = results.map(({ result, isError }, index): BatchCall => {
        const output = result.content.map(block => block.type === "text" ? block.text : "").join("\n");
        const preview = truncateTail(output, budget);
        const outcome = progress[index].shellOutcome;
        const status = outcome?.kind === "exit" ? `exit ${outcome.exitCode}` : outcome?.kind ?? (isError ? "error" : "ok");
        text += `${index ? "\n\n" : ""}[${index + 1}] ${status}\n`;
        const start = text.length;
        text += (preview.truncated ? "[preview truncated]\n" : "") + preview.content;
        return { ...progress[index], outputRange: [start, text.length], previewTruncated: preview.truncated };
      });
      return {
        content: [{ type: "text", text }],
        details: { calls },
        isError: results.some(result => result.isError),
      };
    },
  });
}
