import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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

test('repoStatus lanza si git status falla en un repo de verdad', { skip: process.getuid?.() === 0 }, async () => {
  const dir = repo();
  chmodSync(path.join(dir, '.git', 'index'), 0o000);
  try {
    await assert.rejects(repoStatus(dir), /index|Permission/i);
  } finally {
    chmodSync(path.join(dir, '.git', 'index'), 0o644);
  }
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
  assert.deepEqual(await upstreamOf(dir), { branch: 'main', upstream: 'origin/main', remote: 'origin', mergeRef: 'refs/heads/main' });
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
  await assert.rejects(pushBranch(dir), /does not appear|does not exist|not found|No such file/i);
});

test('pushBranch sube solo la rama actual a su upstream aunque la config de push diga otra cosa', async () => {
  const remote = mkdtempSync(path.join(tmpdir(), 'remote-'));
  git(remote, 'init', '-q', '--bare');
  const dir = repo();
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  git(dir, 'branch', 'otra');
  git(dir, 'config', 'remote.origin.push', 'refs/heads/*:refs/heads/*');
  writeFileSync(path.join(dir, 'd.txt'), 'd\n');
  await commitAll(dir, 'Add d');
  await pushBranch(dir);
  assert.equal(git(remote, 'branch', '--list', 'otra'), '');
  assert.equal(git(remote, 'rev-parse', 'main'), git(dir, 'rev-parse', 'HEAD'));
});

test('pushBranch lanza sin upstream', async () => {
  await assert.rejects(pushBranch(repo()), /upstream/i);
});

test('repoStatus conserva el espacio inicial de la primera línea ( M = cambio sin preparar)', async () => {
  const dir = repo();
  writeFileSync(path.join(dir, 'a.txt'), 'cambio\n');
  writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  assert.equal(await repoStatus(dir), ' M a.txt\n?? b.txt');
});

// Artefactos del navegador de Claude (mcp__playwright) en la raíz del sitio: no son del trabajo.
test('repoStatus y commitAll dejan fuera .playwright-mcp/', async () => {
  const dir = repo();
  mkdirSync(path.join(dir, '.playwright-mcp'));
  writeFileSync(path.join(dir, '.playwright-mcp', 'console.log'), 'x\n');
  assert.equal(await repoStatus(dir), '');
  writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  assert.equal(await repoStatus(dir), '?? b.txt');
  await commitAll(dir, 'b');
  assert.equal(git(dir, 'show', '--name-only', '--format=', 'HEAD'), 'b.txt');
  assert.match(git(dir, 'status', '--short'), /\?\? \.playwright-mcp\//);
});

test('.playwright-mcp/ queda fuera también si el sitio es una subcarpeta del repo', async () => {
  const dir = repo();
  const site = path.join(dir, 'web');
  mkdirSync(path.join(site, '.playwright-mcp'), { recursive: true });
  writeFileSync(path.join(site, '.playwright-mcp', 'page.yml'), 'x\n');
  writeFileSync(path.join(dir, 'raiz.txt'), 'r\n');
  assert.equal(await repoStatus(site), '?? ../raiz.txt');
  await commitAll(site, 'raiz');
  assert.equal(git(dir, 'show', '--name-only', '--format=', 'HEAD'), 'raiz.txt');
});

test('commitAll deja fuera .playwright-mcp/ aunque ya estuviera preparado en el índice', async () => {
  const dir = repo();
  mkdirSync(path.join(dir, '.playwright-mcp'));
  writeFileSync(path.join(dir, '.playwright-mcp', 'page.yml'), 'x\n');
  git(dir, 'add', '.playwright-mcp');
  writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  assert.equal(await repoStatus(dir), '?? b.txt');
  await commitAll(dir, 'b');
  assert.equal(git(dir, 'show', '--name-only', '--format=', 'HEAD'), 'b.txt');
});

test('los pathspecs funcionan aunque el entorno tenga GIT_LITERAL_PATHSPECS=1', async () => {
  const dir = repo();
  writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  process.env.GIT_LITERAL_PATHSPECS = '1';
  try {
    assert.equal(await repoStatus(dir), '?? b.txt');
  } finally {
    delete process.env.GIT_LITERAL_PATHSPECS;
  }
});

test('commitAll cierra un merge en curso (sin commit parcial) y deja fuera .playwright-mcp/', async () => {
  const dir = repo();
  git(dir, 'checkout', '-q', '-b', 'otra');
  writeFileSync(path.join(dir, 'c.txt'), 'c\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'c');
  git(dir, 'checkout', '-q', 'main');
  writeFileSync(path.join(dir, 'd.txt'), 'd\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'd');
  git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'otra');
  mkdirSync(path.join(dir, '.playwright-mcp'));
  writeFileSync(path.join(dir, '.playwright-mcp', 'page.yml'), 'x\n');
  await commitAll(dir, 'merge');
  assert.equal(git(dir, 'rev-list', '--count', '--merges', 'HEAD'), '1');
  assert.doesNotMatch(git(dir, 'show', '--name-only', '--format=', 'HEAD'), /playwright/);
});
