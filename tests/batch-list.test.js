import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batchListText, removeList } from '../src/batch.js';
import { COMMANDS, createT } from '../src/i18n.js';

const t = createT('es');
const text = (s) => ({ type: 'text', text: s });

test('lista los elementos del trabajo numerados, con el nombre de las capturas', () => {
  const job = { site: 'demo', pending: [text('El menú se corta'), { type: 'image', fileId: 'x', path: '/tmp/img/qa-01.jpg' }] };
  assert.equal(batchListText(job, [], t), 'Lote en demo: 2\n1. El menú se corta\n2. [captura qa-01.jpg]');
});

test('una captura sin descargar sale sin nombre', () => {
  assert.equal(batchListText(null, [{ type: 'image', fileId: 'x' }], t), 'Lote sin sitio: 1\n1. [captura]');
});

test('con trabajo abierto, lo guardado aparte sale como lote siguiente', () => {
  const job = { site: 'demo', pending: [text('uno')] };
  // Numeración seguida entre los dos bloques: /quitar N no es ambiguo.
  assert.equal(batchListText(job, [text('dos')], t), 'Lote en demo: 1\n1. uno\n\nLote siguiente: 1\n2. dos');
});

test('sin elementos avisa de que el lote está vacío', () => {
  assert.equal(batchListText(null, [], t), 'No hay elementos en el lote.');
  assert.equal(batchListText({ site: 'demo', pending: [] }, [], t), 'No hay elementos en el lote.');
});

test('un texto largo o de varias líneas queda en una línea recortada', () => {
  const line = batchListText(null, [text(`a\n\nb ${'x'.repeat(500)}`)], t).split('\n')[1];
  assert.ok(line.startsWith('1. a b xxx'));
  assert.ok(line.endsWith('…'));
  assert.equal(line.length, '1. '.length + 200);
});

test('el comando y el aviso existen en los dos idiomas', () => {
  assert.deepEqual(COMMANDS.list, ['lote', 'batch']);
  assert.match(t('start'), /\/lote/);
  assert.match(createT('en')('start'), /\/batch/);
  assert.equal(t('batchReceived', { count: 3, idle: '2 min' }), 'Recibido. Elementos en el lote: 3. Míralos con /lote. Lo cierro con /plan o tras 2 min sin mensajes.');
  assert.match(createT('en')('batchReceived', { count: 3, idle: '2 min' }), /3.*\/batch.*\/plan.*2 min/);
});

test('con Claude trabajando y sin elementos nuevos, no dice que el lote esté vacío', () => {
  const job = { site: 'demo', pending: [] };
  assert.equal(batchListText(job, [], t, { busy: true }), 'Claude ya está trabajando con el lote. No hay elementos nuevos.');
  assert.equal(batchListText(job, [text('dos')], t, { busy: true }), 'Lote siguiente: 1\n1. dos');
});

test('/quitar existe en los dos idiomas y sale en la ayuda', () => {
  assert.deepEqual(COMMANDS.remove, ['quitar', 'remove']);
  assert.match(t('start'), /\/quitar N/);
  assert.match(createT('en')('start'), /\/remove N/);
});

test('removeList: usa la lista del último /lote mientras le quede algún elemento vivo', () => {
  const a = { type: 'text', text: 'a' };
  const b = { type: 'text', text: 'b' };
  const c = { type: 'text', text: 'c' };
  const current = [a, b];
  assert.equal(removeList(null, current), current);
  const listed = [a, null, b];
  assert.equal(removeList(listed, [b, c]), listed);
});

test('removeList: si ningún elemento del último /lote sigue en el lote, numera sobre el lote actual', () => {
  const a = { type: 'text', text: 'a' };
  const b = { type: 'text', text: 'b' };
  const c = { type: 'text', text: 'c' };
  const current = [b, c];
  assert.equal(removeList([a, null], current), current);
  assert.equal(removeList([null], current), current);
  // Un elemento igual pero que no es el mismo objeto no cuenta como vivo: removeItem quita por referencia.
  assert.equal(removeList([{ ...b }], current), current);
});
