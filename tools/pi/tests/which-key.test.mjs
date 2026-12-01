import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const workMode = fileURLToPath(new URL('../extensions/work-mode.ts', import.meta.url));
const response = 'Leader fixture response';

async function withPi(mode, body) {
  assert.ok(process.env.PI_TEST_BIN, 'PI_TEST_BIN must point to the patched Pi executable');
  const directory = mkdtempSync(join(tmpdir(), 'pi-which-key-'));
  const socket = `pi-which-key-${mode}-${process.pid}`;
  const agent = join(directory, 'agent');
  const tmux = (...args) => execFileSync('tmux', ['-f', '/dev/null', '-L', socket, ...args], { encoding: 'utf8' });
  mkdirSync(agent);
  copyFileSync(new URL('../keybindings.json', import.meta.url), join(agent, 'keybindings.json'));
  const sessionArgs = ['--no-session'];
  if (mode === 'fullscreen') {
    const timestamp = new Date().toISOString();
    const file = join(directory, 'fixture.jsonl');
    const message = { role: 'assistant', content: [{ type: 'text', text: response }], api: 'openai-responses',
      provider: 'openai', model: 'gpt-5', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0,
        cost: { total: 0 } }, stopReason: 'stop', timestamp: Date.now() };
    writeFileSync(file, [
      { type: 'session', version: 3, id: 'which-key', timestamp, cwd: directory },
      { type: 'message', id: '00000001', parentId: null, timestamp, message },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    sessionArgs.splice(0, 1, '--session', file);
  }
  try {
    const pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-c', directory, '-x', '92', '-y', '36',
      '-e', `HOME=${directory}`, '-e', `PI_CODING_AGENT_DIR=${agent}`, process.env.PI_TEST_BIN,
      '--offline', '--no-extensions', '--no-skills', '--no-mcp', '-e', workMode, '--tui-mode', mode, ...sessionArgs).trim();
    const send = (...keys) => tmux('send-keys', '-t', pane, ...keys);
    async function waitFor(condition) {
      const deadline = Date.now() + 8000;
      let frame;
      do {
        frame = tmux('capture-pane', '-p', '-t', pane);
        if (condition(frame)) return frame;
        await delay(35);
      } while (Date.now() < deadline);
      assert.fail(`Expected state was not rendered:\n${frame}`);
    }
    await waitFor(frame => frame.includes('unknown') || frame.includes(response));
    await body({ send, waitFor });
  } finally {
    try { tmux('kill-server'); } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
}

const hasHint = frame => frame.includes('Which-key ·');
const hasDraft = frame => frame.includes('keep this draft');

test('which-key starts in fullscreen NORMAL without taking Vim focus', async () => {
  await withPi('fullscreen', async ({ send, waitFor }) => {
    await waitFor(frame => frame.includes(response));
    send('k', 'e', 'e', 'p', 'Space');
    send('-l', 'this draft');
    send('C-j');
    send('-l', 'second draft line');
    await waitFor(frame => hasDraft(frame) && frame.includes('second draft line'));
    send('Escape');
    const selected = frame => /▸.*Leader fixture response/.test(frame);
    await waitFor(frame => frame.includes('NORMAL') && selected(frame));
    send('Space');
    const root = await waitFor(hasHint);
    assert.match(root, /Which-key · Space/);
    assert.match(root, /s  Session/);
    assert.match(root, /w  Work/);
    assert.match(root, /NORMAL/);
    assert.ok(root.indexOf('Which-key ·') < root.indexOf('keep this draft'));
    assert.match(root, /second draft line/);
    send('m');
    const model = await waitFor(frame => frame.includes('Cycle thinking level'));
    assert.match(model, /m  Select model/);
    assert.doesNotMatch(model, /next preset|n  .*model/i);
    send('Escape');
    await waitFor(frame => !hasHint(frame) && frame.includes('NORMAL') && selected(frame) && hasDraft(frame));
    send('v', 'Space');
    await waitFor(frame => frame.includes('VISUAL'));
    await delay(350);
    await waitFor(frame => frame.includes('VISUAL') && !hasHint(frame));
    send('Escape');
    await waitFor(frame => frame.includes('NORMAL') && !frame.includes('VISUAL'));
    send('Space', 'v', 'o');
    await waitFor(frame => !frame.includes('NORMAL') && !hasHint(frame) && hasDraft(frame));

    send('C-Space', 's', 'r');
    await waitFor(frame => /No sessions|Loading sessions|Search sessions|Current folder/.test(frame) && !hasHint(frame));
    send('Escape');
    await waitFor(hasDraft);
  });
});

test('which-key works with a draft and no transcript in regular mode', async () => {
  await withPi('regular', async ({ send, waitFor }) => {
    send('-l', 'keep this draft');
    await waitFor(hasDraft);
    send('C-Space', 'm');
    await waitFor(frame => frame.includes('Cycle thinking level'));
    send('n');
    await waitFor(frame => !hasHint(frame) && hasDraft(frame) && !frame.includes('keep this draftn'));
    send('C-Space', 'w', 'e');
    await waitFor(frame => frame.includes('EXPLORE') && hasDraft(frame) && !hasHint(frame));
    send('C-Space', 'w', 'e');
    await waitFor(frame => !frame.includes('EXPLORE') && hasDraft(frame));
    send('C-Space', 'w', 'p');
    await waitFor(frame => frame.includes('Execute profile') && frame.includes('Autonomous'));
    send('Escape');
    await waitFor(frame => !frame.includes('Execute profile') && hasDraft(frame));
    send('C-Space');
    await waitFor(hasHint);
    send('C-c');
    await waitFor(frame => !hasHint(frame) && hasDraft(frame));
    send('C-Space');
    await waitFor(hasHint);
    send('-l', '\x1b[200~ pasted\x1b[201~');
    await waitFor(frame => !hasHint(frame) && frame.includes('keep this draft pasted'));
  });
});
