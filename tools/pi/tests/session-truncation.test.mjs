import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const path = join(process.env.PI_TEST_MODULES, '@earendil-works/pi-coding-agent/dist/core/session-manager.js');
const { loadEntriesFromFile, parseSessionEntries } = await import(pathToFileURL(path));

test('loading truncated results preserves exact JSON, including edited, legacy and non-text results', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-truncation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'test.jsonl');
  const entries = [{ type: 'session', id: 'test', version: 3, cwd: dir }];
  for (const toolName of ['read', 'bash']) {
    for (const text of ['small', 'x'.repeat(51200), '🧑‍💻 привет\n'.repeat(5000)]) {
      for (const [content, details] of [
        [[{ type: 'text', text: text + '\n[truncated]' }], { truncation: { content: text } }],
        [[{ type: 'text', text }], { truncation: { content: text.slice(0, -1) + '!' } }],
        [[{ type: 'image', data: text }], { truncation: { content: text } }],
        [[{ type: 'text', text }], undefined],
        [[], { truncation: null }],
      ]) {
        entries.push({ type: 'message', message: { role: 'toolResult', toolName, content, details, isError: !details } });
      }
    }
  }
  const original = entries.map(e => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(file, original);
  const parsed = loadEntriesFromFile(file);
  assert.deepEqual(parsed, parseSessionEntries(original));
  assert.equal(parsed.map(e => JSON.stringify(e)).join('\n') + '\n', original);
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.deepEqual(loadEntriesFromFile(file), parsed);
});
