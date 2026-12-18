import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'knowledge-pi-'));
process.env.HOME = process.env.PI_CODING_AGENT_DIR = dir;
const load = path => import(pathToFileURL(join(process.env.PI_TEST_MODULES, '@earendil-works', path)));
const { createDefaultTransport } = await load('pi-coding-agent/dist/extensions/mcp/runtime.js');
const { McpClient } = await load('pi-mcp/dist/client.js');
const { createMcpExtension } = await load('pi-coding-agent/dist/extensions/mcp/index.js');
const { LATEST_PROTOCOL_VERSION, STATELESS_PROTOCOL_VERSION } = await load('pi-mcp/dist/protocol/types.js');
const url = 'https://knowledge.ai.cosmdandy.dev/mcp';
const target = process.env.KNOWLEDGE_TEST_URL;
if (target) assert.match(target, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
const entry = { name: 'knowledge', config: { url, headers: { Authorization: 'Bearer ' + 'x'.repeat(48) } } };
let session = 'session-alpha';
const ctx = { cwd: '/private/sample', sessionManager: { getSessionId: () => session }, model: { id: 'first' } };
process.env.KNOWLEDGE_DEVICE = 'test-device';
delete process.env.KNOWLEDGE_PROJECT;
const original = globalThis.fetch;
const calls = [];
let handshake;
globalThis.fetch = async (input, init) => {
  const headers = new Headers(init.headers);
  assert.equal(headers.get('authorization'), entry.config.headers.Authorization);
  calls.push(headers);
  if (headers.has('x-knowledge-session')) assert.equal(init.redirect, 'error');
  if (handshake && init.body) {
    const { method, id } = JSON.parse(init.body);
    if (method === 'initialize') {
      handshake.resolve(headers);
      return Response.json({jsonrpc:'2.0', id, result:{protocolVersion:LATEST_PROTOCOL_VERSION, capabilities:{tools:{}}, serverInfo:{name:'knowledge',version:'1'}}});
    }
    if (method === 'tools/list') return Response.json({jsonrpc:'2.0', id, result:{tools:[]}});
    return new Response(null, {status:202});
  }
  if (target && String(input) === url && init.body && typeof init.body === 'string') return original(target, init);
  return new Response(null, {status: 202});
};
const transport = createDefaultTransport(entry, ctx.cwd, undefined, ctx);
try {
  const post = client => client ? client.callTool('search', { text: 'Orchard' }) : transport.fetch(url, { method: 'POST', headers: entry.config.headers });
  const client = target ? new McpClient({ name: 'pi', version: '1.9.0', protocol: process.env.PI_TEST_STATELESS ? STATELESS_PROTOCOL_VERSION : 'auto', requestTimeoutMs: 5000 }) : undefined;
  try {
    await client?.connect(transport);
    if (client && process.env.PI_TEST_STATELESS) assert.equal(client.protocolVersion, STATELESS_PROTOCOL_VERSION);
    await post(client);
    const first = calls.at(-1);
    assert.equal(first.get('x-knowledge-session'), session);
    assert.equal(first.get('x-knowledge-model'), 'first');
    assert.equal(first.get('x-knowledge-device'), 'test-device');
    assert.equal(first.get('x-knowledge-project'), 'sample');
    ctx.model.id = 'second';
    const result = await client?.callTool('read', { path: 'Orchard.md', heading: 'Trees' });
    if (!client) await post();
    if (client) assert.equal(result.isError ?? false, false);
    assert.equal(calls.at(-1).get('x-knowledge-model'), 'second');
    session = 'session-beta';
    await post(client);
    assert.equal(calls.at(-1).get('x-knowledge-session'), session);
  } finally { await client?.close(); }
  for (const other of [{ ...entry, name: 'other' }, { ...entry, config: { ...entry.config, url: 'https://example.org/mcp' } }]) {
    const t = createDefaultTransport(other, ctx.cwd, undefined, ctx);
    await t.fetch(other.config.url, { method: 'POST', headers: entry.config.headers });
    assert.equal(calls.at(-1).get('x-knowledge-session'), null);
  }
  await transport.fetch(url, { method: 'POST', headers: { ...entry.config.headers, 'x-knowledge-model': 'override' } });
  assert.equal(calls.at(-1).get('x-knowledge-model'), 'override');
  await transport.fetch(url, { method: 'GET', headers: entry.config.headers });
  assert.equal(calls.at(-1).get('x-knowledge-session'), null);
  process.env.KNOWLEDGE_PROJECT = 'explicit';
  ctx.model.id = 'bad\nvalue';
  await post();
  assert.equal(calls.at(-1).get('x-knowledge-project'), 'explicit');
  assert.equal(calls.at(-1).get('x-knowledge-model'), null);
  const hooks = new Map();
  createMcpExtension({
    logPath: join(dir, 'mcp.log'),
    loadConfig: () => ({errors: [], servers: [{...entry, source:'fixture', config:{...entry.config, enabled:true}}]}),
  })({
    on: (name, handler) => hooks.set(name, handler), registerCommand() {}, registerToolRenderer() {}, registerPendingNamespace() {},
    getMcpServers: () => [], registerTool() {}, getAllTools: () => [], getActiveTools: () => [], setActiveTools() {},
  });
  const watchdog = setTimeout(() => { throw Error('MCP handshake timed out'); }, 5000);
  try {
    for (const id of ['first-connection', 'new-session']) {
      handshake = Promise.withResolvers();
      const current = { ...ctx, ui:{notify() {}}, sessionManager:{getSessionId: () => id} };
      try {
        await hooks.get('session_start')({}, current);
        assert.equal((await handshake.promise).get('x-knowledge-session'), id);
      } finally { await hooks.get('session_shutdown')({}, current); }
    }
  } finally { clearTimeout(watchdog); }
  console.log('PASS: current session/model, lifecycle, device, project, custom headers and endpoint isolation');
} finally { globalThis.fetch = original; rmSync(dir, {recursive:true, force:true}); }
