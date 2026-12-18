import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

// bot.js arranca el bot al importarlo, así que ningún test lo carga: al menos, que todo src/ compile.
const SRC = path.join(import.meta.dirname, '..', 'src');

test('todos los ficheros de src/ pasan node --check', () => {
  for (const f of readdirSync(SRC).filter((n) => n.endsWith('.js'))) {
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', path.join(SRC, f)], { stdio: 'pipe' }), f);
  }
});
