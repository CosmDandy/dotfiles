import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const batch = fileURLToPath(new URL('../extensions/bash-batch.ts', import.meta.url));
const { defaultTools } = JSON.parse(readFileSync(new URL('../settings.json', import.meta.url)));

const fixtureProvider = `
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
export default function(pi) {
  pi.on('tool_call', event => {
    if (event.toolName === 'bash' && event.input.command === 'printf blocked') {
      return { block: true, reason: 'Blocked by fixture' };
    }
  });
  pi.registerProvider('fixture', {
    baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture', api: 'fixture',
    models: [{ id: 'local', name: 'Local', reasoning: false, input: ['text'], contextWindow: 100000,
      maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(_model, context) {
      for (const name of ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls', 'codemode', 'bash_batch']) {
        if (!pi.getActiveTools().includes(name)) throw new Error('Missing tool: ' + name);
      }
      const stream = createAssistantMessageEventStream();
      const calls = context.messages.some(message => message.role === 'toolResult')
        ? [] : JSON.parse(process.env.FIXTURE_CALLS);
      const stopReason = calls.length ? 'toolUse' : 'stop';
      stream.push({ type: 'done', reason: stopReason, message: {
        role: 'assistant', content: calls, api: 'fixture', provider: 'fixture', model: 'local',
        timestamp: Date.now(), stopReason, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
          totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      } });
      stream.end();
      return stream;
    },
  });
}
`;

const call = (id, name, args) => ({ type: 'toolCall', id, name, arguments: args });

function run(t, calls, settings = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-shell-outcome-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agentDir = join(dir, 'agent');
  const sessionDir = join(dir, 'sessions');
  const extension = join(dir, 'fixture.ts');
  mkdirSync(agentDir);
  mkdirSync(sessionDir);
  writeFileSync(extension, fixtureProvider);
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ defaultTools, ...settings }));
  const child = spawnSync(process.env.PI_TEST_BIN ?? 'pi', [
    '--offline', '--no-mcp', '--no-extensions', '--no-context-files', '--session-dir', sessionDir,
    '-e', 'builtin:codemode', '-e', extension, '-e', batch, '--model', 'fixture/local', '-p', 'Test shell outcomes.',
  ], { cwd: dir, timeout: 15000, encoding: 'utf8', env: {
    HOME: dir, PATH: process.env.PATH, PI_CODING_AGENT_DIR: agentDir, PI_TELEMETRY: '0', FIXTURE_CALLS: JSON.stringify(calls),
  } });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  const files = readdirSync(sessionDir, { recursive: true }).filter(file => file.endsWith('.jsonl'));
  assert.equal(files.length, 1);
  const rows = readFileSync(join(sessionDir, files[0]), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  return Object.fromEntries(rows.map(row => row.message).filter(message => message?.role === 'toolResult')
    .map(message => [message.toolCallId, message]));
}

test('managed defaults expose direct searches and preserve Bash and Codemode', t => {
  const messages = run(t, [
    call('grep', 'grep', { pattern: 'registerProvider(', literal: true, path: 'fixture.ts' }),
    call('find', 'find', { pattern: '*.ts' }),
    call('ls', 'ls', { path: '.' }),
    call('bash', 'bash', { command: 'printf ok | tr a-z A-Z' }),
    call('codemode', 'codemode', { code: 'return eval("6 * 7")' }),
  ]);
  for (const name of ['grep', 'find', 'ls', 'bash', 'codemode']) assert.equal(messages[name].isError, false, name);
  assert.match(messages.grep.content[0].text, /registerProvider\(/);
  assert.match(messages.find.content[0].text, /fixture.ts/);
  assert.match(messages.ls.content[0].text, /fixture.ts/);
  assert.match(messages.bash.content[0].text, /OK/);
  assert.match(messages.codemode.content.map(block => block.text).join('\n'), /\b42\b/);
});

test('batch preserves independent outcomes and input order even on partial failure', t => {
  const { batch } = run(t, [call('batch', 'bash_batch', { commands: [
    { command: 'sleep 0.2; printf "%s" \'a(b\'' },
    { command: 'printf bad >&2; exit 7' },
    { command: 'sleep 30', timeout: 0.1 },
    { command: 'printf done' },
  ] })]);
  assert.equal(batch.isError, true);
  assert.match(batch.content[0].text, /\[1\] exit 0\na\(b.*\[2\] exit 7\nbad.*\[3\] timeout.*\[4\] exit 0\ndone/s);
  assert.deepEqual(batch.details.calls.map(call => call.shellOutcome), [
    { kind: 'exit', exitCode: 0 }, { kind: 'exit', exitCode: 7 }, { kind: 'timeout' }, { kind: 'exit', exitCode: 0 },
  ]);
});

test('batch respects Bash hooks and executes a successful sibling only once', t => {
  const { batch } = run(t, [call('batch', 'bash_batch', { commands: [
    { command: 'printf blocked' }, { command: 'printf once >> count' },
  ] })]);
  assert.equal(batch.isError, true);
  assert.match(batch.content[0].text, /Blocked by fixture/);
  assert.deepEqual(batch.details.calls.map(call => call.isError), [true, false]);
  assert.equal(batch.nestedCalls.calls.length, 2);
});

test('batch shares the preview without hiding later results', t => {
  const { batch } = run(t, [call('batch', 'bash_batch', { commands: [
    { command: 'printf "%040000d" 0' }, { command: 'printf still-visible' },
  ] })]);
  assert.equal(batch.isError, false);
  assert.deepEqual(batch.details.calls.map(call => call.previewTruncated), [true, false]);
  assert.match(batch.content[0].text, /preview truncated.*still-visible/s);
  assert.ok(Buffer.byteLength(batch.content[0].text) < 30000);
});

const manyBytes = 'printf "%0600d" 0';

test('persists exit codes and timeouts independently of the Codemode error preview', t => {
  const messages = run(t, [
    call('direct-exit', 'bash', { command: `${manyBytes}; exit 1` }),
    call('direct-timeout', 'bash', { command: 'sleep 30', timeout: 0.1 }),
    call('nested', 'codemode', { code: `
      const result = await tools.bash({ command: ${JSON.stringify(`${manyBytes}; exit 1`)} });
      const [timeout] = await Promise.allSettled([tools.bash({ command: 'sleep 30', timeout: 0.1 })]);
      const ok = await tools.bash({ command: ':' });
      return { exit: result.exit_code, timeout: timeout.status, ok: ok.exit_code };
    ` }),
  ]);
  assert.equal(messages['direct-exit'].isError, true);
  assert.deepEqual(messages['direct-exit'].details.shellOutcome, { kind: 'exit', exitCode: 1 });
  assert.deepEqual(messages['direct-timeout'].details.shellOutcome, { kind: 'timeout' });
  const nested = messages.nested;
  assert.equal(nested.isError, false);
  assert.match(nested.content.map(block => block.text).join('\n'), /"exit":1,"timeout":"rejected","ok":0/);
  const [exit, timeout, ok] = nested.details.calls;
  assert.equal(exit.status, 'error');
  assert.doesNotMatch(exit.error, /Command exited/);
  assert.deepEqual(exit.shellOutcome, { kind: 'exit', exitCode: 1 });
  assert.deepEqual(timeout.shellOutcome, { kind: 'timeout' });
  assert.deepEqual(ok.shellOutcome, { kind: 'exit', exitCode: 0 });
});

test('persists a cancelled nested Bash call without inventing an exit code', t => {
  const { cancelled } = run(t, [call('cancelled', 'codemode', {
    code: '// @options: {"timeout_ms": 1500}\nawait tools.bash({ command: "sleep 30" });',
  })]);
  assert.equal(cancelled.isError, true);
  assert.equal(cancelled.details.calls.length, 1);
  const [bash] = cancelled.details.calls;
  assert.equal(bash.status, 'cancelled');
  assert.deepEqual(bash.shellOutcome, { kind: 'cancelled' });
});

test('persists shell startup errors in direct and nested Bash results', t => {
  const messages = run(t, [
    call('direct', 'bash', { command: 'exit 1' }),
    call('nested', 'codemode', { code: 'await tools.bash({ command: "exit 1" });' }),
  ], { shellPath: './missing-fixture-shell' });
  assert.equal(messages.direct.isError, true);
  assert.match(messages.direct.content[0].text, /Custom shell path not found/);
  assert.deepEqual(messages.direct.details.shellOutcome, { kind: 'start_error' });
  assert.equal(messages.nested.isError, true);
  assert.deepEqual(messages.nested.details.calls[0].shellOutcome, { kind: 'start_error' });
});
