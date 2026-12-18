import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOutageTracker, errorReason, clock } from '../src/outage.js';

const netError = (code) => ({ name: 'HttpError', message: "Network request for 'getUpdates' failed!", error: { code, message: `request failed, reason: read ${code}` } });

function setup(noticeMs = 5 * 60_000) {
  let now = Date.UTC(2026, 11, 18, 10, 0, 0);
  const lines = [];
  const notices = [];
  const tracker = createOutageTracker({ now: () => now, mono: () => now, noticeMs, log: (l) => lines.push(l), notify: (n) => notices.push(n) });
  return { tracker, lines, notices, advance: (ms) => { now += ms; }, at: () => now };
}

test('errorReason saca el código de red del error de grammY', () => {
  assert.equal(errorReason(netError('ETIMEDOUT')), 'ETIMEDOUT');
  assert.equal(errorReason({ error: { errno: 'EAI_AGAIN' } }), 'EAI_AGAIN');
  assert.equal(errorReason(new Error('algo raro')), 'algo raro');
  assert.equal(errorReason(undefined), 'error desconocido');
});

test('cada fallo deja una sola línea con la cuenta y la hora de inicio', () => {
  const { tracker, lines, advance } = setup();
  const start = clock(Date.UTC(2026, 11, 18, 10, 0, 0), true);
  tracker.failure(netError('ETIMEDOUT'));
  advance(30_000);
  tracker.failure(netError('ECONNRESET'));
  assert.equal(lines.length, 2);
  assert.equal(lines[0], `getUpdates: ETIMEDOUT (fallo 1, sin conexión desde ${start})`);
  assert.equal(lines[1], `getUpdates: ECONNRESET (fallo 2, sin conexión desde ${start})`);
  for (const l of lines) assert.ok(!l.includes('\n'));
});

test('al volver la conexión registra la duración; una caída corta no avisa por Telegram', async () => {
  const { tracker, lines, notices, advance } = setup();
  tracker.failure(netError('ETIMEDOUT'));
  advance(90_000);
  tracker.success();
  assert.equal(lines.at(-1), 'getUpdates: conexión recuperada tras 2 min (1 fallos)');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(notices, []);
});

test('una caída de 5 min o más avisa al volver, con horas y minutos', async () => {
  const { tracker, notices, advance } = setup();
  const t0 = Date.UTC(2026, 11, 18, 10, 0, 0);
  tracker.failure(netError('ETIMEDOUT'));
  advance(3 * 60_000);
  tracker.failure(netError('ETIMEDOUT'));
  advance(4 * 60_000);
  tracker.success();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(notices, [{ from: clock(t0), to: clock(t0 + 7 * 60_000), minutes: 7, failures: 2, long: false }]);
});

test('un éxito sin caída no registra nada, y tras recuperarse la cuenta empieza de cero', () => {
  const { tracker, lines, notices, advance } = setup();
  tracker.success();
  assert.deepEqual(lines, []);
  tracker.failure(netError('ETIMEDOUT'));
  tracker.success();
  advance(60_000);
  tracker.failure(netError('EAI_AGAIN'));
  assert.match(lines.at(-1), /^getUpdates: EAI_AGAIN \(fallo 1, /);
  assert.deepEqual(notices, []);
});

test('si notify falla no rompe el sondeo', () => {
  let now = 0;
  const tracker = createOutageTracker({ now: () => now, mono: () => now, noticeMs: 1000, log: () => {}, notify: () => { throw new Error('sin red'); } });
  tracker.failure(netError('ETIMEDOUT'));
  now = 5000;
  assert.doesNotThrow(() => tracker.success());
});

test('el transformer ve el sobre {ok, result} de grammY: éxito recupera, ok:false solo registra', async () => {
  const { Api } = await import('grammy');
  const { outageTransformer } = await import('../src/outage.js');
  const calls = [];
  const tracker = { failure: (e) => calls.push(['failure', e.message]), success: () => calls.push(['success']) };
  const lines = [];
  let reply = { ok: true, result: [] };
  const fetch = async () => {
    if (reply === 'down') throw Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT' });
    return new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
  };
  const api = new Api('123:abc', { fetch });
  api.config.use(outageTransformer(tracker, (l) => lines.push(l)));
  assert.deepEqual(await api.getUpdates(), []);
  reply = 'down';
  await assert.rejects(api.getUpdates());
  reply = { ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' };
  await assert.rejects(api.getUpdates(), /Conflict/);
  reply = { ok: true, result: [] };
  await api.getMe().catch(() => {});
  assert.deepEqual(calls.map((c) => c[0]), ['success', 'failure']);
  assert.deepEqual(lines, ['getUpdates rechazado: 409 Conflict: terminated by other getUpdates request']);
});

test('elapsed usa el reloj monotónico: un salto del reloj de pared no cambia la duración', async () => {
  let wall = 0;
  let mono = 0;
  const notices = [];
  const tracker = createOutageTracker({ now: () => wall, mono: () => mono, noticeMs: 5 * 60_000, log: () => {}, notify: (n) => notices.push(n) });
  tracker.failure(netError('ETIMEDOUT'));
  wall += 3 * 3600_000; // el reloj de pared salta 3 h
  mono += 60_000;
  tracker.success();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(notices, []);
});

test('una caída de 24 h o más lo dice en el aviso', async () => {
  let now = 0;
  const notices = [];
  const tracker = createOutageTracker({ now: () => now, mono: () => now, noticeMs: 5 * 60_000, log: () => {}, notify: (n) => notices.push(n) });
  tracker.failure(netError('ETIMEDOUT'));
  now = 25 * 3600_000;
  tracker.success();
  await new Promise((r) => setImmediate(r));
  assert.equal(notices[0].long, true);
});

test('si el aviso falla, se reintenta', async () => {
  let now = 0;
  let tries = 0;
  const tracker = createOutageTracker({ now: () => now, mono: () => now, noticeMs: 1000, retryMs: 1, log: () => {}, notify: async () => { tries++; if (tries < 3) throw new Error('red'); } });
  tracker.failure(netError('ETIMEDOUT'));
  now = 5000;
  tracker.success();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(tries, 3);
});
