import { mkdirSync, writeFileSync } from 'node:fs';
const [, , chunk, ...extra] = process.argv;
if (extra.length) throw new Error('Expected one Pi virtual module chunk');
const { VIRTUAL_MODULES } = await import(chunk);
function peer(name, paths = ['.']) {
  const dir = 'bundle/node_modules/' + name;
  mkdirSync(dir, { recursive: true });
  const exports = {};
  for (const path of paths) {
    const id = path === '.' ? name : name + path.slice(1);
    const file = path === '.' ? './index.mjs' : path + '.mjs';
    exports[path] = file;
    const keys = Object.keys(VIRTUAL_MODULES[id]).filter(key => key !== 'default');
    writeFileSync(dir + '/' + file, `import { VIRTUAL_MODULES } from "${chunk}";\nexport const { ${keys.join(', ')} } = VIRTUAL_MODULES["${id}"];\n`);
  }
  writeFileSync(dir + '/package.json', JSON.stringify({ name, exports }));
}
for (const pkg of ['pi-agent-core', 'pi-ai', 'pi-coding-agent', 'pi-tui']) peer('@earendil-works/' + pkg);
peer('typebox', ['.', './compile', './value']);
