import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { commitAll, commitMessage, pushBranch, repoStatus, upstreamOf } from '../src/commit.js';

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'commit-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

test('commitMessage usa el campo commit del informe, recortado a la primera línea no vacía', () => {
  assert.equal(commitMessage({ commit: '  Fix header overlap on mobile  ' }, { site: 's', date: '2026-12-18' }), 'Fix header overlap on mobile');
  assert.equal(commitMessage({ commit: '\nFix A\n\ndetalle' }, { site: 's', date: '2026-12-18' }), 'Fix A');
});

test('commitMessage cae en «QA <sitio> <fecha>» sin campo commit válido', () => {
  for (const report of [null, {}, { commit: '' }, { commit: '   ' }, { commit: 42 }]) {
    assert.equal(commitMessage(report, { site: 's', date: '2026-12-18' }), 'QA s 2026-12-18');
  }
});

test('commitMessage corta un mensaje demasiado largo', () => {
  const msg = commitMessage({ commit: 'x'.repeat(500) }, { site: 's', date: 'd' });
  assert.ok(msg.length <= 200);
});

test('repoStatus lista los cambios y queda vacío con el repo limpio', async () => {
  const dir = repo();
  assert.equal(await repoStatus(dir), '');
  writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  assert.match(await repoStatus(dir), /\?\? b\.txt/);
});

test('repoStatus devuelve null fuera de un repo git', async () => {
  assert.equal(await repoStatus(mkdtempSync(path.join(tmpdir(), 'nogit-'))), null);
});

test('commitAll añade todo y hace el commit con el mensaje dado', async () => {
  const dir = repo();
  writeFileSync(path.join(dir, 'a.txt'), 'cambio\n');
  writeFileSync(path.join(dir, 'b.txt'), 'nuevo\n');
  const r = await commitAll(dir, '--fix: mensaje que empieza por guiones');
  assert.match(r.hash, /^[0-9a-f]{7,}$/);
  assert.equal(r.branch, 'main');
  assert.equal(git(dir, 'log', '-1', '--format=%s'), '--fix: mensaje que empieza por guiones');
  assert.equal(await repoStatus(dir), '');
});

test('commitAll lanza sin cambios', async () => {
  await assert.rejects(commitAll(repo(), 'nada'), /nothing|nada/i);
});

test('upstreamOf da null sin upstream y la rama remota con él', async () => {
  const remote = mkdtempSync(path.join(tmpdir(), 'remote-'));
  git(remote, 'init', '-q', '--bare');
  const dir = repo();
  assert.equal(await upstreamOf(dir), null);
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  assert.deepEqual(await upstreamOf(dir), { branch: 'main', upstream: 'origin/main' });
});

test('pushBranch sube el commit a su upstream', async () => {
  const remote = mkdtempSync(path.join(tmpdir(), 'remote-'));
  git(remote, 'init', '-q', '--bare');
  const dir = repo();
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  writeFileSync(path.join(dir, 'c.txt'), 'c\n');
  const { hash } = await commitAll(dir, 'Add c');
  await pushBranch(dir);
  assert.ok(git(remote, 'rev-parse', 'main').startsWith(hash));
});

test('pushBranch lanza con un error legible si el push falla', async () => {
  const dir = repo();
  git(dir, 'remote', 'add', 'origin', path.join(tmpdir(), 'no-existe-remote-xyz'));
  git(dir, 'config', 'branch.main.remote', 'origin');
  git(dir, 'config', 'branch.main.merge', 'refs/heads/main');
  await assert.rejects(pushBranch(dir), (e) => e.message.length > 0 && !/Command failed/.test(e.message));
});
