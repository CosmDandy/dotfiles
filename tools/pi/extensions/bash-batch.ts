import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateTail, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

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
    async execute(_id, { commands }, _signal, _update, ctx) {
      const results = await Promise.all(commands.map(args => ctx.executeTool("bash", args)));
      const budget = {
        maxBytes: Math.max(1, Math.floor(DEFAULT_MAX_BYTES / results.length)),
        maxLines: Math.max(1, Math.floor(DEFAULT_MAX_LINES / results.length)),
      };
      const calls = results.map(({ result, isError }, index) => {
        const details = result.details as { shellOutcome?: { kind: string; exitCode?: number } } | undefined;
        const output = result.content.map(block => block.type === "text" ? block.text : "").join("\n");
        const preview = truncateTail(output, budget);
        const outcome = details?.shellOutcome;
        const status = outcome?.kind === "exit" ? `exit ${outcome.exitCode}` : outcome?.kind ?? (isError ? "error" : "ok");
        return {
          text: `[${index + 1}] ${status}\n${preview.truncated ? "[preview truncated]\n" : ""}${preview.content}`,
          details: { isError, shellOutcome: outcome, previewTruncated: preview.truncated },
        };
      });
      return {
        content: [{ type: "text", text: calls.map(call => call.text).join("\n\n") }],
        details: { calls: calls.map(call => call.details) },
        isError: results.some(result => result.isError),
      };
    },
  });
}
