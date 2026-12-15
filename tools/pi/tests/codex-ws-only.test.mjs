import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const ai = join(process.env.PI_TEST_MODULES, "@earendil-works/pi-ai/dist");
const load = (path) => import(pathToFileURL(join(ai, path)).href);
const { closeOpenAICodexWebSocketSessions, stream } = await load("api/openai-codex-responses.js");
const { normalizeContext } = await load("utils/transcript.js");
const { retryAssistantCall } = await load("utils/retry.js");

const apiKey = `aaa.${Buffer.from(JSON.stringify({
  "https://api.openai.com/auth": { chatgpt_account_id: "fixture" },
})).toString("base64")}.bbb`;
const model = {
  id: "gpt-6.2-sol", name: "Fixture", api: "openai-codex-responses", provider: "devpod-ws",
  baseUrl: "http://127.0.0.1:4015", reasoning: true, input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000, maxTokens: 4096,
};
const user = (content) => ({ role: "user", content, timestamp: 1 });

function completed(id) {
  const item = { type: "message", id: `msg_${id}`, role: "assistant" };
  return [
    { type: "response.output_item.added", item: { ...item, content: [] } },
    { type: "response.output_item.done", item: { ...item, content: [{ type: "output_text", text: id }] } },
    { type: "response.completed", response: { id, status: "completed", usage: { input_tokens: 5, output_tokens: 2 } } },
  ];
}

function fixture(t, onSend) {
  let connections = 0;
  const sent = [];
  const closed = [];
  const upgrades = [];
  t.mock.method(globalThis, "fetch", async () => {
    const data = completed("resp_sse").map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
    return new Response(data, { headers: { "content-type": "text/event-stream" } });
  });
  const fetchMock = globalThis.fetch;
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class extends EventTarget {
    id = ++connections;
    readyState = 1;
    constructor(_url, options) {
      super();
      upgrades.push(new Headers(options?.headers));
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send(data) {
      sent.push({ connection: this.id, bytes: Buffer.byteLength(data), body: JSON.parse(data) });
      queueMicrotask(() => {
        for (const event of onSend(sent.length)) {
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
        }
      });
    }
    close() {
      this.readyState = 3;
      closed.push(this.id);
    }
  };
  t.after(() => {
    closeOpenAICodexWebSocketSessions();
    globalThis.WebSocket = original;
  });
  return { sent, closed, upgrades, fetchMock };
}

function response(endpoint, messages, sessionId, transport = "websocket-cached") {
  return stream(endpoint, normalizeContext({ messages }), { apiKey, sessionId, transport, timeoutMs: 50 }).result();
}

for (const afterStart of [false, true]) {
  test(`retries over a fresh WebSocket after a relay goes idle ${afterStart ? "after" : "before"} stream start`, async (t) => {
    const { sent, closed, fetchMock } = fixture(t, (number) => {
      if (number === 1) return completed("resp_first");
      if (number === 2) return afterStart ? [{ type: "response.created", response: { id: "resp_partial" } }] : [];
      return completed("resp_recovered");
    });
    const endpoint = { ...model, compat: { supportsCodexSse: false } };
    const sessionId = `ws-only-${afterStart}`;
    const first = user("first question");
    const prior = await response(endpoint, [first], sessionId);
    assert.equal(prior.stopReason, "stop");
    const transcript = [first, prior, user("second question")];
    const attempts = [];
    const result = await retryAssistantCall(async () => {
      const attempt = await response(endpoint, transcript, sessionId);
      attempts.push(attempt);
      return attempt;
    }, { enabled: true, maxRetries: 1, baseDelayMs: 0 });
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(attempts.length, 2);
    assert.match(attempts[0].errorMessage, /WebSocket idle timeout/);
    assert.equal(attempts[0].diagnostics[0].details.eventsEmitted, afterStart);
    assert.equal(result.content[0].text, "resp_recovered");
    assert.deepEqual(sent.map(({ connection }) => connection), [1, 1, 2]);
    assert.equal(sent[1].body.previous_response_id, "resp_first");
    assert.ok(closed.includes(1));
    assert.equal(sent[2].body.previous_response_id, undefined);
    assert.deepEqual(sent[2].body.input.map(({ role }) => role), ["user", "assistant", "user"]);
  });
}

const MiB = 1024 * 1024;
const gateway = { ...model, input: ["text", "image"], compat: { supportsCodexSse: false } };
const image = (char, size) => ({ type: "image", mimeType: "image/png", data: char.repeat(size) });

test("keeps cached image deltas intact and trims only the oldest images on reconnect", async (t) => {
  const { sent } = fixture(t, (n) => completed(`resp_${n}`));
  const sessionId = "image-reconnect";
  const first = user([{ type: "text", text: "original" }, image("A", MiB)]);
  const result = {
    role: "toolResult", toolName: "codemode", toolCallId: "call_1", timestamp: 2, isError: false,
    content: [{ type: "text", text: "screenshots" }, image("B", 2 * MiB), image("C", 3 * MiB)],
  };
  const prior = await response(gateway, [first, result], sessionId);
  const messages = [first, result, prior, user([image("D", 3 * MiB)])];
  await response(gateway, messages, sessionId);
  assert.equal(sent[1].body.previous_response_id, "resp_1");
  assert.equal(sent[1].body.input.length, 1);
  assert.equal(sent[1].body.input[0].content[0].type, "input_image");

  closeOpenAICodexWebSocketSessions(sessionId);
  const resumed = await response(gateway, messages, sessionId);
  assert.equal(resumed.stopReason, "stop");
  assert.ok(sent[2].bytes <= 8 * MiB);
  const [original, tool, , latest] = sent[2].body.input;
  assert.equal(original.content[0].text, "original");
  assert.match(original.content[1].text, /Image omitted/);
  assert.equal(tool.call_id, "call_1");
  assert.equal(tool.output[0].text, "screenshots");
  assert.match(tool.output[1].text, /Image omitted/);
  assert.equal(tool.output[2].image_url, `data:image/png;base64,${result.content[2].data}`);
  assert.equal(latest.content[0].image_url, `data:image/png;base64,${messages.at(-1).content[0].data}`);
  assert.equal(first.content[1].data.length, MiB);
  assert.equal(result.content[1].data.length, 2 * MiB);
  await response(gateway, [...messages, resumed, user("continue")], sessionId);
  assert.equal(sent[3].body.previous_response_id, "resp_3");
  assert.equal(sent[3].body.input.length, 1);
});

test("counts UTF-8 bytes including the frame envelope and leaves other providers alone", async (t) => {
  const { sent } = fixture(t, () => completed("resp_utf8"));
  const send = (endpoint, extra) => stream(endpoint, normalizeContext({ messages: [user("test")] }), {
    apiKey, transport: "websocket", onPayload(body) {
      const output = [{ type: "input_image", detail: "auto", image_url: "data:image/png;base64,AAAA" }];
      body.input.unshift({ type: "custom_tool_call_output", call_id: "call_2", output });
      body.input.at(-1).content[0].text = "Привет";
      const size = Buffer.byteLength(JSON.stringify({ type: "response.create", ...body }));
      body.input.at(-1).content[0].text += "x".repeat(8 * MiB - size + extra);
    },
  }).result();
  const endpoint = { ...gateway, provider: "litellm" };
  await send(endpoint, 0);
  assert.equal(sent[0].bytes, 8 * MiB);
  assert.equal(sent[0].body.input[0].output[0].type, "input_image");
  await send(endpoint, 1);
  assert.ok(sent[1].bytes <= 8 * MiB);
  assert.equal(sent[1].body.input[0].output[0].type, "input_text");
  await send({ ...gateway, provider: "openai-codex" }, 1);
  await send({ ...gateway, compat: {} }, 1);
  assert.deepEqual(sent.slice(2).map(({ bytes }) => bytes), [8 * MiB + 1, 8 * MiB + 1]);
});

test("rejects an oversized text request or newest image locally instead of losing the prompt", async (t) => {
  const { sent, fetchMock } = fixture(t, () => completed("unexpected"));
  for (const prompt of [user("x".repeat(8 * MiB)), user([image("A", MiB), image("B", 8 * MiB)])]) {
    const result = await response(gateway, [prompt], "too-large");
    assert.equal(result.stopReason, "error");
    assert.match(result.errorMessage, /8 MiB.*\/compact/);
  }
  assert.equal(sent.length, 0);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("sends compaction metadata on a standalone WebSocket upgrade, not in the provider payload", async (t) => {
  const { sent, upgrades, fetchMock } = fixture(t, () => completed("resp_compact"));
  const endpoint = { ...model, compat: { supportsCodexSse: false } };
  const result = await stream(endpoint, normalizeContext({ messages: [user("summarize")] }), {
    apiKey, sessionId: "summary", cacheRetention: "none", headers: { "x-pi-ws-compaction": "1" },
  }).result();
  assert.equal(result.stopReason, "stop");
  assert.deepEqual(upgrades.map((headers) => headers.get("x-pi-ws-compaction")), ["1"]);
  assert.equal(sent[0].body.previous_response_id, undefined);
  assert.equal(sent[0].body["x-pi-ws-compaction"], undefined);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("keeps the default HTTP fallback for Codex endpoints that support it", async (t) => {
  const { sent, fetchMock } = fixture(t, () => []);
  const result = await response(model, [user("hi")], "default-fallback");
  assert.equal(result.content[0].text, "resp_sse");
  assert.equal(sent.length, 1);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("inherits the WebSocket-only setting from the provider in models.json", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-codex-ws-only-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const modelsPath = join(root, "models.json");
  const { provider, api, baseUrl, id } = model;
  writeFileSync(modelsPath, JSON.stringify({ providers: {
    [provider]: { api, apiKey, baseUrl, compat: { supportsCodexSse: false }, models: [{ id }] },
  } }));
  const { ModelRuntime } = await import(pathToFileURL(join(process.env.PI_TEST_MODULES,
    "@earendil-works/pi-coding-agent/dist/core/model-runtime.js")).href);
  const runtime = await ModelRuntime.create({ modelsPath, authPath: join(root, "auth.json"), allowModelNetwork: false });
  assert.equal(runtime.getModelOfType("chat", provider, id)?.compat?.supportsCodexSse, false);
});

test("rejects explicit SSE for a WebSocket-only endpoint without sending a request", async (t) => {
  const { sent, fetchMock } = fixture(t, () => []);
  const result = await response({ ...model, compat: { supportsCodexSse: false } }, [user("hi")], "explicit-sse", "sse");
  assert.match(result.errorMessage, /does not support SSE/);
  assert.equal(sent.length, 0);
  assert.equal(fetchMock.mock.callCount(), 0);
});
