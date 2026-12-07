import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

// Every source file must at least parse: some (app.js, controlDefs.js …) are only loaded by the
// browser, so a syntax error in them would otherwise get past the tests.
const files = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.m?js$/.test(f) ? [p] : [];
});

test('every source file parses', () => {
  const bad = [];
  for (const f of files('src')) {
    try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) { bad.push(`${f}: ${String(e.stderr).split('\n').find((l) => /Error/.test(l))}`); }
  }
  assert.deepEqual(bad, []);
});

test('the control definitions load', async () => {
  const { CONTROL_DEFS } = await import('../src/ui/controlDefs.js');
  assert.ok(CONTROL_DEFS.length > 50);
  assert.ok(CONTROL_DEFS.every((d) => d.id && d.title !== undefined));
});
