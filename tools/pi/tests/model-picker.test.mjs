import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { pathToFileURL } from "node:url";

const base = pathToFileURL(`${process.env.PI_TEST_MODULES}/@earendil-works/pi-coding-agent/dist/modes/interactive/`);
const { ModelSelectorComponent } = await import(new URL("components/model-selector.js", base));
const { initTheme } = await import(new URL("theme/theme.js", base));
initTheme("dark", false);

test("the native picker shows a live model without a price table or family tree", async () => {
  const entry = id => ({ id, name: id, provider: "litellm", contextWindow: 272000, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } });
  const sol = entry("gpt-6.2-sol"), astra = entry("gpt-6.3-astra");
  let models = [sol], picked;
  const picker = new ModelSelectorComponent({ requestRender() {} }, sol, {
    getAvailableSnapshot: () => models,
    refresh: async () => { models = [sol, astra]; return { errors: new Map() }; },
    getError: () => undefined,
  }, [], model => { picked = model; }, () => {});
  try {
    await new Promise(resolve => setImmediate(resolve));
    const screen = stripVTControlCharacters(picker.render(120).join("\n"));
    assert.match(screen, /gpt-6\.3-astra.*\[litellm\]/);
    assert.doesNotMatch(screen, /USD|[├└]──/);
    for (const key of "6.3-astra") picker.handleInput(key);
    picker.handleInput("\r");
    assert.equal(picked, astra);
  } finally { picker.dispose(); }
});
