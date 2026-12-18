import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const dist = join(process.env.PI_TEST_MODULES, '@earendil-works/pi-tui/dist');
const { Editor, CombinedAutocompleteProvider, TuiMainScreen } = await import(pathToFileURL(join(dist, 'index.js')));
const item = value => ({ value, label: value });
const commands = [{ name: 'alpha' }, { name: 'beta', getArgumentCompletions: () => [item('green')] }];
const identity = text => text;
const theme = {
  borderColor: identity,
  selectList: { selectedPrefix: identity, selectedText: identity, description: identity, scrollInfo: identity, noMatch: identity },
};

function fixture(getSuggestions) {
  const provider = new CombinedAutocompleteProvider(commands, process.cwd());
  if (getSuggestions) provider.getSuggestions = getSuggestions;
  const frames = [];
  const submitted = [];
  const tui = new TuiMainScreen({ columns: 80, rows: 24 });
  const editor = new Editor(tui, theme);
  editor.setAutocompleteProvider(provider);
  editor.onSubmit = text => submitted.push(text);
  tui.doRender = () => frames.push(editor.render(80).join('\n'));
  const type = text => { for (const key of text) editor.handleInput(key); };
  const ready = async () => {
    await editor.autocompleteRequestTask;
    await tick();
  };
  return { editor, frames, submitted, tui, type, ready };
}

test('Enter on the old slash menu neither runs a command nor replays on the new menu', async () => {
  const { editor, submitted, type, ready } = fixture();
  type('/');
  await ready();
  assert.match(editor.render(80).join('\n'), /alpha/);
  type('bet\r');
  assert.deepEqual(submitted, []);
  assert.equal(editor.getText(), '/bet');
  await ready();
  assert.deepEqual(submitted, []);
  assert.equal(editor.getText(), '/bet');
  type('\r');
  assert.deepEqual(submitted, ['/beta']);
});

test('Tab during attachment debounce and provider work preserves the draft until reconfirmed', { timeout: 3000 }, async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { editor, type, ready, submitted } = fixture(async ([prefix]) => {
    if (prefix === '@fixture-11') first.resolve();
    else {
      second.resolve();
      await release.promise;
    }
    return { prefix, items: [item(`${prefix}.js`)] };
  });
  type('@fixture-11');
  await first.promise;
  await ready();
  assert.ok(editor.isShowingAutocomplete());
  type('9\t');
  assert.equal(editor.getText(), '@fixture-119');
  await second.promise;
  type('\t\r');
  assert.deepEqual(submitted, []);
  assert.equal(editor.getText(), '@fixture-119');
  release.resolve();
  await ready();
  assert.equal(editor.getText(), '@fixture-119');
  type('\t');
  assert.equal(editor.getText(), '@fixture-119.js ');
});

test('returning to the same prefix and cursor does not revive an old menu or its click handler', async () => {
  const { editor, type, ready, submitted } = fixture();
  type('/bet');
  await ready();
  const click = { type: 'click', button: 'left', x: 2, y: 3, width: 80, height: 24 };
  const old = editor.autocompleteList;
  editor.render(80);
  editor.handleInput('\x1b[D');
  type('\r');
  assert.deepEqual(submitted, []);
  assert.equal(editor.getCursor().col, 3);
  editor.handleInput('\x1b[C');
  editor.handleMouse(click);
  type('\t');
  assert.equal(editor.getText(), '/bet');
  await ready();
  old.onSelect(item('alpha'));
  assert.equal(editor.getText(), '/bet');
  editor.render(80);
  editor.handleMouse(click);
  assert.equal(editor.getText(), '/beta ');
});

test('a sole explicit result is bound to the cursor at Tab, before and during lookup', async () => {
  const release = Promise.withResolvers();
  const { editor, ready, type } = fixture(() => release.promise);
  type('fi\t');
  editor.handleInput('\x1b[D');
  editor.handleInput('\x1b[C');
  await tick();
  assert.equal(editor.getText(), 'fi');
  type('\t');
  await tick();
  editor.handleInput('\x1b[D');
  editor.handleInput('\x1b[C');
  release.resolve({ prefix: 'fi', items: [item('file')] });
  await ready();
  assert.equal(editor.getText(), 'fi');
  type('\t');
  await ready();
  assert.equal(editor.getText(), 'file');
});

test('clicking away and back invalidates a pending explicit Tab without a menu', async () => {
  const release = Promise.withResolvers();
  const { editor, ready, type } = fixture(() => release.promise);
  type('fi\t');
  await tick();
  editor.render(80);
  for (const x of [0, 2]) {
    editor.handleMouse({ type: 'click', button: 'left', x, y: 1, width: 80, height: 24 });
    assert.equal(editor.getCursor().col, x);
  }
  release.resolve({ prefix: 'fi', items: [item('file')] });
  await ready();
  assert.equal(editor.getText(), 'fi');
});

test('moving out of a forced path context cannot confirm the old path', async () => {
  const { editor, ready, type, submitted } = fixture(([line], row, col, { force }) => force
    ? { prefix: line, items: [item('first'), item('second')] }
    : null);
  editor.setText('/beta fi');
  type('\t');
  await ready();
  assert.ok(editor.isShowingAutocomplete());
  editor.handleInput('\x01');
  editor.handleInput('\x1b[C');
  type('\r');
  assert.deepEqual(submitted, []);
  assert.equal(editor.getText(), '/beta fi');
  await ready();
  assert.equal(editor.isShowingAutocomplete(), false);
});

test('cancel and paste discard pending menus; argument Enter inserts, plain Enter submits', async () => {
  const { editor, type, submitted, ready } = fixture();
  type('/');
  await ready();
  type('b\x1b');
  await ready();
  assert.equal(editor.isShowingAutocomplete(), false);
  type('eta g');
  await ready();
  type('\r');
  assert.deepEqual(submitted, []);
  assert.equal(editor.getText(), '/beta green');
  type('\r');
  type('/');
  await ready();
  type('b');
  editor.handleInput('\x1b[200~ulk\x1b[201~');
  await ready();
  assert.equal(editor.isShowingAutocomplete(), false);
  assert.equal(editor.getText(), '/bulk');
  editor.setText('ordinary message');
  type('\r');
  assert.deepEqual(submitted, ['/beta green', 'ordinary message']);
});

test('only ready menu updates preempt the normal frame timer', async () => {
  const { editor, type, frames, tui } = fixture();
  tui.renderNow();
  tui.requestRender();
  type('/');
  await editor.autocompleteRequestTask;
  await new Promise(resolve => process.nextTick(resolve));
  assert.equal(frames.length, 2);
  assert.match(frames[1], /alpha/);
  assert.equal(tui.dockChanged, true);
  assert.equal(tui.renderTimer, undefined);
  type('z');
  await editor.autocompleteRequestTask;
  await new Promise(resolve => process.nextTick(resolve));
  assert.equal(frames.length, 2);
  assert.ok(tui.renderTimer);
  tui.renderNow();
  const path = fixture(() => ({ prefix: 'fi', items: [item('file'), item('fixture')] }));
  path.type('fi\t');
  await path.ready();
  assert.match(path.frames[0], /fixture/);
});
