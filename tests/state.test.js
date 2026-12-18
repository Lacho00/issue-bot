import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, StateError } from '../src/state.js';

const file = () => path.join(mkdtempSync(path.join(tmpdir(), 'state-')), 'state.json');
const base = { site: 's', sitePath: '/srv/http/s', jobDir: '/tmp/j', sessionId: '00000000-0000-4000-8000-000000000000' };

test('recorrido completo', () => {
  const st = new Store(file());
  st.open(base);
  assert.equal(st.job.phase, 'collecting');
  assert.equal(st.job.round, 1);
  st.addPending({ type: 'text', text: 'issue 1' });
  st.startPlan();
  assert.equal(st.job.phase, 'plan');
  assert.equal(st.job.round, 1);
  assert.deepEqual(st.takePending(), [{ type: 'text', text: 'issue 1', forwarded: false }]);
  assert.deepEqual(st.job.pending, []);
  st.approve();
  assert.equal(st.job.phase, 'implement');
  st.finishImplement();
  assert.equal(st.job.phase, 'reported');
  st.addPending({ type: 'text', text: 'corrige esto' });
  st.startPlan();
  assert.equal(st.job.phase, 'plan');
  assert.equal(st.job.round, 2);
  st.close();
  assert.equal(st.job, null);
});

test('transiciones inválidas', () => {
  const st = new Store(file());
  assert.throws(() => st.startPlan(), (e) => e instanceof StateError && e.code === 'no-job');
  st.open(base);
  assert.throws(() => st.open(base), (e) => e.code === 'job-open');
  assert.throws(() => st.startPlan(), (e) => e.code === 'empty');
  assert.throws(() => st.approve(), (e) => e.code === 'bad-phase');
  assert.throws(() => st.finishImplement(), (e) => e.code === 'bad-phase');
});

test('persistencia: otro Store lee el mismo trabajo', () => {
  const f = file();
  const a = new Store(f);
  a.open(base);
  a.addPending({ type: 'text', text: 'x' });
  a.markStarted();
  const b = new Store(f);
  b.load();
  assert.equal(b.job.site, 's');
  assert.equal(b.job.started, true);
  assert.equal(b.job.pending.length, 1);
});

test('nombres de captura correlativos', () => {
  const st = new Store(file());
  st.open(base);
  assert.equal(st.nextImageName('jpg'), 'qa-01.jpg');
  assert.equal(st.nextImageName('png'), 'qa-02.png');
});

test('addPending guarda forwarded como booleano', () => {
  const st = new Store(file());
  st.open(base);
  st.addPending({ type: 'text', text: 'de la QA', forwarded: true });
  st.addPending({ type: 'text', text: 'mío' });
  st.addPending({ type: 'image', path: '/tmp/j/img/qa-01.jpg', forwarded: 'sí' });
  assert.deepEqual(st.job.pending.map((i) => i.forwarded), [true, false, false]);
});

test('round: empieza en 1 y sube solo en correcciones tras reported', () => {
  const st = new Store(file());
  st.open(base);
  st.addPending({ type: 'text', text: 'a' });
  st.startPlan();
  st.approve();
  st.finishImplement();
  assert.equal(st.job.round, 1);
  for (const expected of [2, 3]) {
    st.addPending({ type: 'text', text: 'corrige' });
    st.startPlan();
    assert.equal(st.job.round, expected);
    st.approve();
    st.finishImplement();
  }
});

test('nextBatch: vive fuera del trabajo, se persiste y sobrevive a close', () => {
  const f = file();
  const a = new Store(f);
  a.addToNextBatch({ type: 'text', text: 'sin trabajo', forwarded: true });
  a.open(base);
  a.addToNextBatch({ type: 'image', fileId: 'F1', ext: 'jpg' });
  a.close();
  const b = new Store(f);
  b.load();
  assert.equal(b.job, null);
  assert.deepEqual(b.nextBatch, [
    { type: 'text', text: 'sin trabajo', forwarded: true },
    { type: 'image', fileId: 'F1', ext: 'jpg', forwarded: false },
  ]);
  assert.equal(b.takeNextBatch().length, 2);
  const c = new Store(f);
  c.load();
  assert.deepEqual(c.nextBatch, []);
});

test('state.json anterior sin round ni nextBatch se carga', () => {
  const f = file();
  writeFileSync(f, JSON.stringify({ job: { ...base, phase: 'reported', started: true, pending: [], imageCount: 0, contextTokens: 0 } }));
  const st = new Store(f);
  st.load();
  assert.deepEqual(st.nextBatch, []);
  st.addPending({ type: 'text', text: 'corrección' });
  st.startPlan();
  assert.equal(st.job.round, 2);
});

test('returnPending devuelve los elementos al frente de pending y persiste', () => {
  const f = file();
  const st = new Store(f);
  st.open(base);
  st.addPending({ type: 'text', text: 'a' });
  const taken = st.takePending();
  st.addPending({ type: 'text', text: 'b' });
  st.returnPending(taken);
  assert.deepEqual(st.job.pending.map((i) => i.text), ['a', 'b']);
  const again = new Store(f);
  again.load();
  assert.deepEqual(again.job.pending.map((i) => i.text), ['a', 'b']);
  st.close();
  assert.throws(() => st.returnPending(taken), (e) => e.code === 'no-job');
});

test('awaitingDirty se guarda en el trabajo y se limpia', () => {
  const f = file();
  const st = new Store(f);
  st.open(base);
  assert.equal(st.job.awaitingDirty, false);
  st.setAwaitingDirty(true);
  const again = new Store(f);
  again.load();
  assert.equal(again.job.awaitingDirty, true);
  st.setAwaitingDirty(false);
  assert.equal(st.job.awaitingDirty, false);
});

test('beginPlanTurn numera los turnos de plan del trabajo', () => {
  const st = new Store(file());
  st.open(base);
  assert.equal(st.job.planTurns, 0);
  assert.equal(st.beginPlanTurn(), 1);
  assert.equal(st.beginPlanTurn(), 2);
  delete st.job.planTurns; // trabajo guardado por una versión anterior
  assert.equal(st.beginPlanTurn(), 1);
});

test('un state.json corrupto se aparta y arranca vacío', () => {
  const f = file();
  writeFileSync(f, '{"job": {"site": ');
  const st = new Store(f);
  assert.equal(st.load(), null);
  assert.deepEqual(st.nextBatch, []);
  assert.match(st.recovered, /state\.json\.corrupt-\d+$/);
  assert.equal(readFileSync(st.recovered, 'utf8'), '{"job": {"site": ');
  assert.equal(existsSync(f), false);
});

test('un state.json que no es un objeto también se aparta', () => {
  const f = file();
  writeFileSync(f, 'null');
  const st = new Store(f);
  assert.equal(st.load(), null);
  assert.ok(st.recovered);
});

test('un state.json sano no deja copia apartada', () => {
  const f = file();
  writeFileSync(f, JSON.stringify({ job: null, nextBatch: [{ type: 'text', text: 'x' }] }));
  const st = new Store(f);
  st.load();
  assert.equal(st.recovered, null);
  assert.equal(st.nextBatch.length, 1);
});

test('el trabajo recuerda si el repo tenía cambios al abrirse aunque se siga adelante', () => {
  const st = new Store(file());
  st.open(base);
  assert.equal(st.job.dirtyAtOpen, false);
  st.setAwaitingDirty(true);
  st.setAwaitingDirty(false);
  assert.equal(st.job.dirtyAtOpen, true);
});

test('setCommitMessage guarda el mensaje de commit en state.json', () => {
  const f = file();
  const st = new Store(f);
  st.open(base);
  st.setCommitMessage('Fix header');
  const again = new Store(f);
  again.load();
  assert.equal(again.job.commitMessage, 'Fix header');
});

test('un trabajo antiguo que esperaba con el repo sucio queda marcado al seguir', () => {
  const f = file();
  writeFileSync(f, JSON.stringify({ job: { ...base, phase: 'collecting', round: 1, started: false, pending: [], imageCount: 0, contextTokens: 0, awaitingDirty: true, planTurns: 0 }, nextBatch: [] }));
  const st = new Store(f);
  st.load();
  st.setAwaitingDirty(false);
  assert.equal(st.job.dirtyAtOpen, true);
});

test('setCommitStatus y setEditingCommit se guardan en state.json', () => {
  const f = file();
  const st = new Store(f);
  st.open(base);
  st.setCommitStatus(' M a.txt');
  st.setEditingCommit(true);
  const again = new Store(f);
  again.load();
  assert.equal(again.job.commitStatus, ' M a.txt');
  assert.equal(again.job.editingCommit, true);
});

test('los permisos «en este trabajo» se guardan en state.json y sobreviven a un reinicio', () => {
  const f = file();
  const st = new Store(f);
  st.open(base);
  assert.equal(st.hasGrants(['Bash:wp post list']), false);
  st.addGrants(['Bash:wp post list', 'edit:/x']);
  st.addGrants(['Bash:wp post list']);
  const again = new Store(f);
  again.load();
  assert.deepEqual(again.job.grants, ['Bash:wp post list', 'edit:/x']);
  assert.equal(again.hasGrants(['Bash:wp post list', 'edit:/x']), true);
  assert.equal(again.hasGrants(['Bash:wp post list', 'Bash:otra']), false);
});

test('hasGrants es false sin trabajo, sin claves o con un trabajo antiguo sin grants', () => {
  const f = file();
  const st = new Store(f);
  assert.equal(st.hasGrants(['a']), false);
  writeFileSync(f, JSON.stringify({ job: { ...base, phase: 'implement', pending: [] }, nextBatch: [] }));
  st.load();
  assert.equal(st.hasGrants(['a']), false);
  assert.equal(st.hasGrants(null), false);
  assert.equal(st.hasGrants([]), false);
  st.addGrants(['a']);
  assert.equal(st.hasGrants(['a']), true);
});

test('cerrar el trabajo borra sus permisos', () => {
  const st = new Store(file());
  st.open(base);
  st.addGrants(['a']);
  st.close();
  st.open(base);
  assert.equal(st.hasGrants(['a']), false);
});

test('hasGrants ignora un grants que no es un array', () => {
  const f = file();
  writeFileSync(f, JSON.stringify({ job: { ...base, phase: 'implement', pending: [], grants: 'Bash:wp post list --x' }, nextBatch: [] }));
  const st = new Store(f);
  st.load();
  assert.equal(st.hasGrants(['Bash:wp post list']), false);
  st.addGrants(['a']);
  assert.deepEqual(st.job.grants, ['a']);
});

test('si guardar falla, addGrants no deja el permiso en memoria', () => {
  const st = new Store(path.join(file(), 'no-existe', 'state.json'));
  st.job = { ...base, phase: 'implement', pending: [] };
  assert.throws(() => st.addGrants(['a']));
  assert.equal(st.hasGrants(['a']), false);
});

test('listItems da lo pendiente del trabajo y luego el lote siguiente, como /lote', () => {
  const st = new Store(file());
  st.open(base);
  st.addPending({ type: 'text', text: 'Hola' });
  st.addToNextBatch({ type: 'text', text: 'otro sitio' });
  assert.deepEqual(st.listItems().map((it) => it.text), ['Hola', 'otro sitio']);
});

test('removeItem quita el elemento por referencia, del trabajo o del lote siguiente', () => {
  const f = file();
  const st = new Store(f);
  st.open(base);
  st.addPending({ type: 'text', text: 'Hola' });
  st.addPending({ type: 'text', text: 'issue 1' });
  st.addToNextBatch({ type: 'text', text: 'otro sitio' });
  const [hola, , otro] = st.listItems();
  assert.equal(st.removeItem(hola), true);
  assert.equal(st.removeItem(otro), true);
  assert.deepEqual(st.listItems().map((it) => it.text), ['issue 1']);
  const again = new Store(f);
  again.load();
  assert.deepEqual(again.job.pending.map((it) => it.text), ['issue 1']);
  assert.deepEqual(again.nextBatch, []);
});

test('removeItem da false si el elemento ya no está (otro /quitar, o Claude ya lo tiene)', () => {
  const st = new Store(file());
  st.open(base);
  st.addPending({ type: 'text', text: 'a' });
  const [a] = st.listItems();
  st.takePending();
  assert.equal(st.removeItem(a), false);
  assert.equal(st.removeItem(null), false);
});

test('si guardar falla, removeItem deja el elemento donde estaba', () => {
  const st = new Store(path.join(file(), 'no-existe', 'state.json'));
  st.nextBatch = [{ type: 'text', text: 'a' }];
  assert.throws(() => st.removeItem(st.nextBatch[0]));
  assert.equal(st.nextBatch.length, 1);
});
