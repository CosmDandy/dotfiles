import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dist = join(process.env.PI_TEST_MODULES, '@earendil-works/pi-coding-agent/dist');
const { loadExtensions, createExtensionRuntime } = await import(pathToFileURL(join(dist, 'core/extensions/loader.js')));
const { createCodemodeToolDefinition } = await import(pathToFileURL(join(dist, 'extensions/codemode/tool.js')));
const runtime = createExtensionRuntime();
const loaded = await loadExtensions([fileURLToPath(new URL('../extensions/codex-web-search.ts', import.meta.url))], '/tmp', undefined, runtime);
assert.deepEqual(loaded.errors, []);
const extension = loaded.extensions[0];
const tool = extension.tools.get('codex_web_search').definition;

const direct = { model: { provider: 'direct', baseUrl: 'https://chatgpt.com/backend-api/' } };
const other = { model: { provider: 'relay', baseUrl: 'http://127.0.0.1:4015' } };
const relay = { model: { ...other.model, compat: { supportsHostedWebSearch: true } } };
const optedOut = { model: { ...direct.model, compat: { supportsHostedWebSearch: false } } };
const virtual = { model: { provider: 'preset', api: 'pi-virtual' } };
const setup = (activeTools = ['read']) => {
  runtime.getActiveTools = () => activeTools;
  return Object.fromEntries([...extension.handlers].map(([name, handlers]) => [name, handlers[0]]));
};

test('only explicit search tool calls can request hosted search', () => {
  assert.equal(setup().before_provider_request, undefined);
});

test('the search instructions use the current route in Codemode and Explore', () => {
  const section = (tools, ctx) => {
    const event = { systemPromptOptions: { sections: {} } };
    setup(tools).before_agent_start(event, ctx);
    return event.systemPromptOptions.sections.codex_web_search;
  };
  for (const ctx of [direct, relay, virtual]) {
    assert.match(section(['codex_web_search'], ctx), /Use codex_web_search before Exa/);
    const prompt = section(['codemode'], ctx);
    assert.match(prompt, /Try hosted web search before Exa/);
    assert.match(prompt, /tools\.codex_web_search\(\{ query \}\)/);
    assert.match(prompt, /Omit timeout_ms/);
  }
  for (const ctx of [{}, other, optedOut]) {
    assert.match(section(['codemode'], ctx), /does not support hosted web search. Use Exa/);
    assert.match(section(['codex_web_search'], ctx), /does not support hosted web search. Use Exa/);
  }
  assert.equal(section(['read'], other), undefined);
  assert.equal(section([], direct), undefined);
});

test('the current route must support hosted search, with no switch to another account', async () => {
  const modelRegistry = {
    getAvailable: () => assert.fail('must not enumerate other models'),
    streamSimple: () => assert.fail('must not send a request'),
  };
  for (const ctx of [{}, other, optedOut]) {
    await assert.rejects(tool.execute('id', { query: 'public query' }, undefined, undefined, { ...ctx, modelRegistry }), /Use Exa instead/);
  }
  const virtualRegistry = { streamSimple(model, _context, options) {
    assert.equal(model, virtual.model);
    return { async result() { options.onPayload({}, other.model); assert.fail('must not send the payload'); } };
  } };
  await assert.rejects(tool.execute('id', { query: 'public query' }, undefined, undefined, { ...virtual, modelRegistry: virtualRegistry }), /Use Exa instead/);
});

test('Pi loads the model capability from models.json', async (t) => {
  const { ModelRuntime } = await import(pathToFileURL(join(dist, 'core/model-runtime.js')));
  const dir = await mkdtemp(join(tmpdir(), 'pi-web-search-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modelsPath = join(dir, 'models.json');
  await writeFile(modelsPath, JSON.stringify({ providers: { relay: { ...relay.model, api: 'openai-responses', models: [{ id: 'm' }] } } }));
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath });
  assert.equal(modelRuntime.getModel('relay', 'm').compat.supportsHostedWebSearch, true);
});

test('Pi lists the search tool and its timeout guidance in the codemode catalog', () => {
  const search = extension.tools.get('codex_web_search').definition;
  const codemode = createCodemodeToolDefinition();
  const catalog = codemode.prepareLoadout({
    callable: [search],
    declared: [codemode],
    getExposure: () => search.exposure,
    getNamespace: () => undefined,
    getPromptGuidelines: () => search.promptGuidelines,
  }).descriptions.codemode;
  assert.match(catalog, /tools\.codex_web_search/);
  assert.match(catalog, /Omit timeout_ms/);
});

test('short codemode deadlines are rejected before a hosted web search starts', () => {
  const check = (code, toolName = 'codemode') => setup().tool_call({ toolName, input: { code } });
  const short = '// @options: {"timeout_ms": 20000}';
  const search = 'return await tools.codex_web_search({ query: "public query" });';
  assert.match(check(`${short}\n${search}`).reason, /without timeout_ms.*300000/);
  assert.equal(check(`${short}\nreturn await tools["codex_web_search"]({ query: "public query" });`).block, true);
  assert.equal(check(search), undefined);
  assert.equal(check(`// @options: {"max_output_tokens": 500}\n${search}`), undefined);
  assert.equal(check(`// @options: {"timeout_ms": 300000}\n${search}`), undefined);
  assert.equal(check(`${short}\nreturn await tools.read({ path: "README.md" });`), undefined);
  assert.equal(check(`${short}\n${search}`, 'another_tool'), undefined);
});

test('the 180-second deadline is distinguished from a caller abort', async (t) => {
  const deadline = new AbortController();
  const caller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 180_000);
    return deadline.signal;
  });
  const ctx = { ...direct, modelRegistry: { streamSimple(_model, _context, options) {
    return { async result() {
      assert.equal(options.signal.aborted, true);
      return { stopReason: 'aborted', errorMessage: 'Request was aborted' };
    } };
  } } };
  const run = signal => tool.execute('id', { query: 'public query' }, signal, undefined, ctx);
  caller.abort();
  await assert.rejects(run(caller.signal), { message: 'Request was aborted' });
  deadline.abort(new DOMException('Timed out', 'TimeoutError'));
  await assert.rejects(run(), { message: 'Hosted web search timed out after 180 seconds.' });
});

test('the codemode tool requires provider search evidence and returns structured citations', async () => {
  const events = [
    { type: 'response.output_item.done', item: { type: 'web_search_call', status: 'completed' } },
    { type: 'response.output_text.annotation.added', annotation: { type: 'url_citation', url: 'https://example.org/', title: 'Example' } },
  ];
  let observed = events;
  const run = (ctx = relay) => tool.execute('id', { query: 'public query' }, undefined, undefined, { ...ctx, modelRegistry: { streamSimple(model, context, options) {
    assert.equal(model, ctx.model);
    assert.deepEqual(context.messages.map(message => message.content), ['public query']);
    assert.equal(options.transport, 'auto');
    assert.equal(options.cacheRetention, 'none');
    assert.deepEqual(options.onPayload({}, ctx === virtual ? relay.model : model), { tools: [{ type: 'web_search' }], tool_choice: 'required' });
    assert.equal(options.fetch, undefined, 'leave the response body to the provider');
    return { async result() {
      options.onResponse({});
      for (const event of observed) options.onProviderStreamEvent(event);
      return { stopReason: 'stop', content: [{ type: 'text', text: 'Answer' }] };
    } };
  } } });
  observed = [...events, { item: { content: [null, { annotations: {} }] } },
    { item: { content: [{ annotations: [{ ...events[1].annotation, title: 42 }, { type: 'url_citation', url: 'file:///tmp/x' }] }] } }];
  for (const ctx of [direct, relay, virtual]) {
    assert.deepEqual((await run(ctx)).structuredContent, { answer: 'Answer', sources: [{ url: 'https://example.org/', title: 'Example' }] });
  }
  for (observed of [events.slice(1), events.slice(0, 1)]) await assert.rejects(run, /did not return a completed web search/);
});
