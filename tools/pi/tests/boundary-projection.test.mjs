import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const core = name => import(pathToFileURL(join(process.env.PI_TEST_MODULES, '@earendil-works/pi-coding-agent/dist/core', `${name}.js`)));
const { AgentSession } = await core('agent-session');
const { SessionManager } = await core('session-manager');

test('empty boundary previews project the current branch; drafts remain isolated', () => {
  const manager = SessionManager.inMemory();
  const session = Object.assign(Object.create(AgentSession.prototype), {
    sessionManager: manager, _cwd: process.cwd(), _pendingCustomMessages: [],
    agent: { peekQueuedMessages: () => [], hasQueuedMessages: () => false },
  });
  const preview = session._createBoundaryPreviewManager.bind(session);
  let previews = 0;
  session._createBoundaryPreviewManager = drafts => { previews++; return preview(drafts); };
  const append = content => manager.appendMessage({ role: 'user', content, timestamp: Date.now() });
  const check = () => {
    const expected = preview([]).buildSessionProjection();
    for (const boundary of ['turn_end', 'agent_before_settle']) {
      const current = session._buildBoundaryContext([], boundary);
      assert.deepEqual(current.contextEntries, expected.entries);
      assert.deepEqual(current.contextMessages, expected.messages);
      assert.equal(current.canContinue, expected.messages.length > 0);
      current.contextEntries.length = 0;
      current.contextMessages.length = 0;
      assert.deepEqual(manager.buildSessionProjection(), expected);
    }
  };
  check();
  const root = append('root');
  const first = append('first');
  manager.appendLabelChange(first, 'label');
  manager.appendContextEdit(first, { content: 'updated' });
  manager.appendCustomEntry('hidden', { value: 1 });
  check();
  manager.appendCompaction('summary', first, 20);
  const kept = append('kept');
  manager.appendCompaction('second summary', kept, 10);
  check();
  manager.branch(root);
  const second = append('second');
  manager.appendContextEdit(root, null);
  check();
  assert.equal(previews, 0);
  const leaf = manager.getLeafId();
  const proposed = session._buildBoundaryContext([{ type: 'context_edit', targetId: second, replacement: null }], 'turn_end');
  assert.equal(previews, 1);
  assert.equal(proposed.canContinue, false);
  assert.equal(manager.getLeafId(), leaf);
  check();
  manager.resetLeaf();
  check();
});
