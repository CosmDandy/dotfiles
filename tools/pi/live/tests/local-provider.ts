import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { appendFileSync, existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";

export default function localProvider(pi) {
  const root = process.env.PI_TEST_LIVE;
  if (!root) return;
  const record = value => appendFileSync(join(root, "events"), `${process.pid} ${value}\n`);
  pi.registerCommand("live-theme", { description: "Record current theme", handler: async (_, ctx) => {
    record("theme:" + ctx.ui.theme.name);
  } });
  const wait = async (file, signal?) => {
    for (let i = 0; i < 600 && !existsSync(join(root, file)); i++) {
      if (signal?.aborted) break;
      await delay(50);
    }
  };
  pi.registerCommand("ask-live", { description: "Test a background question", handler: async (_, ctx) => {
    record("waiting");
    await wait("ask");
    record("answer:" + await ctx.ui.input("Live question"));
  } });
  pi.registerProvider("fixture", {
    baseUrl: "http://localhost.invalid", apiKey: "fixture", api: "live-test",
    models: [{ id: "local", name: "Local test", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 4096 }],
    streamSimple(model, context, options) {
      const stream = createAssistantMessageEventStream();
      const message = context.messages.at(-1);
      const prompt = typeof message.content === "string" ? message.content : message.content?.[0]?.text;
      const output = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "pending", timestamp: Date.now() };
      async function reply() {
        stream.push({ type: "start", partial: output });
        record("request:" + message.role + ":" + prompt?.slice(0, 60));
        if (prompt === "hold" || prompt === "failure") await wait(prompt, options?.signal);
        if (prompt === "failure" || options?.signal?.aborted) {
          output.stopReason = options?.signal?.aborted ? "aborted" : "error";
          output.errorMessage = "Local test error";
          stream.push({ type: "error", reason: output.stopReason, error: output });
        } else if (message.role === "user" && (prompt === "delegate" || prompt === "respond" || prompt === "mcp" || process.env.PI_SUBAGENT_CHILD === "1")) {
          const action = process.env.PI_SUBAGENT_CHILD === "1"
            ? { name: "contact_supervisor", arguments: { reason: "need_decision", message: "Continue test?" } }
            : prompt === "mcp" ? { name: "codemode", arguments: { code: "return (await tools.mcp__fixture__probe({})).content[0].text" } }
            : prompt === "respond" ? { name: "subagent_supervisor", arguments: { action: "reply", message: "yes" } }
            : { name: "subagent", arguments: {
              agent: "basic", task: "Child check", model: "fixture/local", async: true, worktree: false,
            } };
          const call = { type: "toolCall", id: "test-" + action.name, ...action };
          output.content.push(call);
          output.stopReason = "toolUse";
          stream.push({ type: "toolcall_start", contentIndex: 0, partial: output });
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: output });
          stream.push({ type: "done", reason: output.stopReason, message: output });
        } else {
          if (process.env.PI_SUBAGENT_CHILD === "1") await wait("child", options?.signal);
          const text = "Reply from " + process.pid;
          output.content.push({ type: "text", text });
          output.stopReason = "stop";
          stream.push({ type: "text_start", contentIndex: 0, partial: output });
          stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: output });
          stream.push({ type: "text_end", contentIndex: 0, content: text, partial: output });
          stream.push({ type: "done", reason: output.stopReason, message: output });
        }
        stream.end();
      }
      void reply();
      return stream;
    },
  });
}
