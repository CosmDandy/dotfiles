import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { getEventListeners, once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const dist = join(process.env.PI_TEST_MODULES, '@earendil-works/pi-tui/dist');
const { CombinedAutocompleteProvider } = await import(pathToFileURL(join(dist, 'autocomplete.js')));

function suggest(provider, text, signal = new AbortController().signal) {
  return provider.getSuggestions([text], 0, text.length, { signal });
}

function controlledWalks(t) {
  const walks = [];
  const spawn = childProcess.spawn;
  const mock = t.mock.method(childProcess, 'spawn', (file, args) => {
    assert.equal(file, 'controlled-fd');
    const child = spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)']);
    walks.push({ args, child, closed: once(child, 'close') });
    return child;
  });
  syncBuiltinESMExports();
  t.after(async () => {
    mock.mock.restore();
    syncBuiltinESMExports();
    for (const { child } of walks) if (!child.killed && child.exitCode === null) child.kill('SIGKILL');
    await Promise.all(walks.map(walk => walk.closed));
  });
  return { walks, provider: new CombinedAutocompleteProvider([], process.cwd(), 'controlled-fd') };
}

test('both fd walks start together; recursive results arriving first retain the same ranking and limits', async t => {
  const { walks, provider } = controlledWalks(t);
  const pending = suggest(provider, '@file');
  assert.equal(walks.length, 2);
  const [base, recursive] = walks;
  for (const { args } of walks) assert.equal(args[args.indexOf('--max-results') + 1], '100');
  assert.equal(base.args[base.args.indexOf('--max-depth') + 1], '1');
  assert.ok(!recursive.args.includes('--max-depth'));
  const nested = Array.from({ length: 30 }, (_, i) => `dir/file-${String(i).padStart(2, '0')}`);
  recursive.child.stdin.end(['file-b', ...nested.toReversed(), nested[0]].join('\n'));
  await recursive.closed;
  base.child.stdin.end('file-b\nfile-a\n');
  const { items, prefix } = await pending;
  assert.equal(prefix, '@file');
  assert.deepEqual(items.map(item => item.value), ['file-a', 'file-b', ...nested.slice(0, 18)].map(path => `@${path}`));
});

test('successive cancelled queries reap both children and remove abort listeners', async t => {
  const { walks, provider } = controlledWalks(t);
  assert.equal(await suggest(provider, '@', AbortSignal.abort()), null);
  assert.equal(walks.length, 0);
  for (const text of ['@f', '@fi', '@fil', '@file']) {
    const controller = new AbortController();
    const before = walks.length;
    const pending = suggest(provider, text, controller.signal);
    controller.abort();
    assert.equal(await pending, null);
    assert.equal(walks.length, before + 2);
    for (const { child } of walks.slice(before)) assert.equal(child.signalCode, 'SIGKILL');
    assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
  }
});

test('cancellation discards an already completed walk and reaps its sibling', async t => {
  const { walks, provider } = controlledWalks(t);
  const controller = new AbortController();
  const pending = suggest(provider, '@file', controller.signal);
  walks[1].child.stdin.end('dir/file\n');
  await walks[1].closed;
  controller.abort();
  assert.equal(await pending, null);
  assert.equal(walks[0].child.signalCode, 'SIGKILL');
  assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
});

test('a failed walk does not suppress the other result; a missing fd gives no menu', async t => {
  assert.equal(await suggest(new CombinedAutocompleteProvider([], process.cwd(), '/missing/fd'), '@file'), null);
  const { walks, provider } = controlledWalks(t);
  const pending = suggest(provider, '@file');
  walks[0].child.kill('SIGKILL');
  await walks[0].closed;
  walks[1].child.stdin.end('dir/file\n');
  assert.deepEqual((await pending).items.map(item => item.value), ['@dir/file']);
});

test('real fd respects ignored trees, excludes .git and returns hidden and nested matches once', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-suggestions-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, '.gitignore'), 'ignored/\n');
  for (const path of ['.git', 'ignored', '.hidden', 'src', '.']) {
    mkdirSync(join(dir, path), { recursive: true });
    writeFileSync(join(dir, path, 'fixture.js'), '');
  }
  const provider = new CombinedAutocompleteProvider([], dir, 'fd');
  const result = await suggest(provider, '@fixture');
  assert.deepEqual(result.items.map(item => item.value), ['@fixture.js', '@src/fixture.js', '@.hidden/fixture.js']);
});
