import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const previous = process.env.TMPDIR;
const dir = mkdtempSync(join(tmpdir(), 'pi-bash-snapshot-'));
process.env.TMPDIR = dir;
after(() => {
  if (previous === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previous;
  rmSync(dir, { recursive: true, force: true });
});
const load = (name, modules = process.env.PI_TEST_MODULES) =>
  import(pathToFileURL(join(modules, '@earendil-works/pi-coding-agent/dist/core/tools', `${name}.js`)));
const { OutputAccumulator } = await load('output-accumulator');
const { createBashToolDefinition } = await load('bash');
const { truncateTail } = await load('truncate', process.env.PI_TEST_BASELINE_MODULES);

const dense = 'x\n'.repeat(98000);
const unicode = Buffer.from('界🙂\r\n');
for (const [label, chunks, options] of [
  ['dense', [dense, 'last', '\n', '\n\n']],
  ['ordered', [Array.from({ length: 12000 }, (_, i) => `${i}\n`).join('')]],
  ['sparse', [('x'.repeat(79) + '\n').repeat(2400)]],
  ['rolling Unicode', [dense, dense, ...Array.from(unicode, byte => Buffer.of(byte)), Buffer.of(0xff, 0xe2)]],
  ['partial before blanks', ['x\n'.repeat(12000), '界'.repeat(18000), '\n'.repeat(100)]],
  ['custom limits', ['\n'.repeat(90), 'a\r\nb\nc\nd\n'], { maxLines: 3, maxBytes: 64 }],
  ['line boundary', ['a\n'.repeat(1999), 'b', '\n', 'c']],
]) {
  test(label, async () => {
    const output = new OutputAccumulator(options);
    const decoder = new TextDecoder();
    let decoded = '';
    function check() {
      const snapshot = output.snapshot({ persistIfTruncated: true });
      assert.deepEqual(snapshot.truncation, truncateTail(decoded, options));
      assert.equal(snapshot.content, snapshot.truncation.content);
      assert.equal(output.getLastLineBytes(), Buffer.byteLength(decoded.slice(decoded.lastIndexOf('\n') + 1)));
    }
    const buffers = chunks.map(chunk => Buffer.from(chunk));
    try {
      for (const buffer of buffers) {
        output.append(buffer);
        decoded += decoder.decode(buffer, { stream: true });
        check();
      }
      output.finish();
      decoded += decoder.decode();
      check();
    } finally {
      await output.closeTempFile();
    }
    assert.deepEqual(readFileSync(output.snapshot().fullOutputFile.path), Buffer.concat(buffers));
    assert.deepEqual(await output.readFullOutput(1024 * 1024), { content: decoded, truncated: false });
  });
}

test('failed file retains more than the display window', async () => {
  const output = new OutputAccumulator({ tempFilePrefix: 'missing/output' });
  output.append(Buffer.from(dense));
  output.finish();
  await output.closeTempFile();
  assert.equal(output.snapshot().fullOutputFile.kind, 'failed');
  assert.deepEqual(await output.readFullOutput(1024 * 1024), { content: dense, truncated: false });
});

for (const cancel of [false, true]) {
  test(cancel ? 'cancel flushes pending tail' : 'stream preserves structured result', async t => {
    const controller = new AbortController();
    const updates = [];
    let late;
    t.mock.method(Date, 'now', () => 100000);
    const tool = createBashToolDefinition(dir, { operations: {
      async exec(_command, _cwd, { signal, onData }) {
        late = onData;
        onData(Buffer.from(dense));
        onData(unicode.subarray(0, 4));
        onData(unicode.subarray(4));
        if (cancel) {
          controller.abort();
          assert.ok(signal.aborted);
          throw new Error('aborted');
        }
        return { exitCode: 0 };
      },
    } });
    const pending = tool.execute('fixture', { command: 'fixture' }, controller.signal, update => updates.push(update));
    const full = dense + unicode.toString();
    const expected = truncateTail(full);
    if (cancel) {
      await assert.rejects(pending, error => {
        assert.equal(error.details.shellOutcome.kind, 'cancelled');
        assert.deepEqual(error.details.truncation, expected);
        return true;
      });
    } else {
      const result = await pending;
      assert.deepEqual(result.details.truncation, expected);
      assert.equal(result.structuredContent.output, full);
      assert.equal(result.structuredContent.truncated, false);
    }
    late(Buffer.from('ignored'));
    assert.deepEqual(updates.map(update => update.content[0]?.text), [undefined, truncateTail(dense).content, expected.content]);
    assert.deepEqual(updates.at(-1).details.truncation, expected);
    assert.equal(readFileSync(updates.at(-1).details.fullOutputPath, 'utf8'), full);
  });
}
