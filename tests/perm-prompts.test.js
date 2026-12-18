import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createPermissionPrompts, handlePermissionClick } from '../src/perm-prompts.js';
import { createT } from '../src/i18n.js';

const t = createT('es');
const tick = () => new Promise((r) => setImmediate(r));

// Telegram de mentira: guarda cada mensaje con su texto y botones actuales.
function fakeChat() {
  const messages = [];
  return {
    messages,
    send: async (text, markup) => {
      const msg = { message_id: messages.length + 1, text, markup };
      messages.push(msg);
      return { message_id: msg.message_id };
    },
    edit: async (id, text, markup) => {
      const msg = messages[id - 1];
      msg.text = text;
      msg.markup = markup;
    },
  };
}

const buttons = (msg) => (msg.markup?.inline_keyboard ?? []).flat().map((b) => b.callback_data);
const idOf = (msg) => buttons(msg)[0].split(':')[1];

function setup(opts = {}) {
  const chat = fakeChat();
  const granted = [];
  const prompts = createPermissionPrompts({ send: chat.send, edit: chat.edit, t, timeoutMs: 60_000, onAlways: (keys) => granted.push(...keys), ...opts });
  return { chat, prompts, granted };
}

test('una petición sola sale como hoy: Permitir, Denegar y «en este trabajo»', async () => {
  const { chat, prompts, granted } = setup();
  const p = prompts.ask({ request: 'Bash: wp envsync diff', keys: ['Bash:wp envsync diff'], label: 'wp envsync diff' });
  await tick();
  assert.equal(chat.messages.length, 1);
  assert.equal(chat.messages[0].text, 'Permiso: Bash: wp envsync diff');
  const id = idOf(chat.messages[0]);
  assert.deepEqual(buttons(chat.messages[0]), [`perm:${id}:allow`, `perm:${id}:deny`, `perm:${id}:always`]);
  assert.equal(prompts.answer(id, 'always'), true);
  assert.deepEqual(await p, { behavior: 'allow' });
  assert.deepEqual(granted, ['Bash:wp envsync diff']);
  await tick();
  assert.match(chat.messages[0].text, /→ Permitido en este trabajo: wp envsync diff/);
  assert.deepEqual(buttons(chat.messages[0]), []);
});

test('sin claves no hay botón «en este trabajo»', async () => {
  const { chat, prompts } = setup();
  prompts.ask({ request: 'Bash: rm x', keys: null, label: '' });
  await tick();
  assert.equal(buttons(chat.messages[0]).length, 2);
});

test('dos peticiones a la vez salen en dos mensajes, cada una con sus botones', async () => {
  const { chat, prompts } = setup();
  const a = prompts.ask({ request: 'Bash: uno', keys: ['Bash:uno'], label: 'uno' });
  const b = prompts.ask({ request: 'Bash: dos', keys: ['Bash:dos'], label: 'dos' });
  await tick();
  await tick();
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[0].text, 'Permiso: Bash: uno');
  assert.equal(chat.messages[1].text, 'Permiso: Bash: dos');
  prompts.answer(idOf(chat.messages[1]), 'deny');
  assert.equal((await b).behavior, 'deny');
  prompts.answer(idOf(chat.messages[0]), 'allow');
  assert.deepEqual(await a, { behavior: 'allow' });
});

test('sin respuesta en el plazo, la petición se deniega y el mensaje lo dice', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { chat, prompts } = setup({ timeoutMs: 30 });
    const a = prompts.ask({ request: 'Bash: uno', keys: null, label: '' });
    await tick();
    mock.timers.tick(30);
    assert.deepEqual(await a, { behavior: 'deny', message: t('permTimeout') });
    await tick();
    assert.equal(chat.messages[0].text, 'Permiso: Bash: uno\n→ Denegado por tiempo');
    assert.deepEqual(buttons(chat.messages[0]), []);
  } finally {
    mock.timers.reset();
  }
});

test('un botón de una petición ya resuelta o desconocida no hace nada', async () => {
  const { chat, prompts } = setup();
  prompts.ask({ request: 'Bash: uno', keys: null, label: '' });
  await tick();
  const id = idOf(chat.messages[0]);
  assert.equal(prompts.answer(id, 'allow'), true);
  assert.equal(prompts.answer(id, 'deny'), false);
  assert.equal(prompts.answer('nope', 'allow'), false);
});

test('una petición larga o con saltos de línea sale entera', async () => {
  const { chat, prompts } = setup();
  const long = `Bash: ${'x'.repeat(400)}\nsegunda línea`;
  prompts.ask({ request: long, keys: null, label: '' });
  await tick();
  assert.equal(chat.messages[0].text, `Permiso: ${long}`);
});

test('si mandar el mensaje falla, la petición se deniega y no bloquea las siguientes', async () => {
  const chat = fakeChat();
  let fail = true;
  const send = async (...args) => {
    if (fail) { fail = false; throw new Error('red'); }
    return chat.send(...args);
  };
  const prompts = createPermissionPrompts({ send, edit: chat.edit, t, timeoutMs: 60_000, onAlways: () => {} });
  const a = await prompts.ask({ request: 'Bash: uno', keys: null, label: '' });
  assert.equal(a.behavior, 'deny');
  prompts.ask({ request: 'Bash: dos', keys: null, label: '' });
  await tick();
  assert.equal(chat.messages.length, 1);
  assert.equal(chat.messages[0].text, 'Permiso: Bash: dos');
});

test('onAlways recibe el contexto de la petición, y un fallo suyo no deja la petición colgada', async () => {
  const chat = fakeChat();
  const seen = [];
  const prompts = createPermissionPrompts({ send: chat.send, edit: chat.edit, t, timeoutMs: 60_000, onAlways: (keys, context) => { seen.push([keys, context]); throw new Error('disco lleno'); } });
  const p = prompts.ask({ request: 'Bash: uno', keys: ['Bash:uno'], label: 'uno', context: { sessionId: 's1' } });
  await tick();
  prompts.answer(idOf(chat.messages[0]), 'always');
  assert.deepEqual(seen, [[['Bash:uno'], { sessionId: 's1' }]]);
  assert.deepEqual(await p, { behavior: 'allow' });
  await tick();
  assert.match(chat.messages[0].text, /→ Permitido$/);
});

// Contexto de grammY de mentira para el botón de una petición.
function fakeCtx(id, choice) {
  const calls = [];
  return {
    calls,
    match: [`perm:${id}:${choice}`, id, choice],
    answerCallbackQuery: async (o) => { calls.push(['answer', o]); },
    // Sin argumentos, grammY manda un teclado vacío: Telegram quita los botones.
    editMessageReplyMarkup: async (...args) => { calls.push(['clearButtons', ...args]); },
  };
}

test('botón de una petición pendiente: la resuelve y contesta sin texto', async () => {
  const { chat, prompts } = setup();
  const p = prompts.ask({ request: 'Bash: uno', keys: null, label: '' });
  await tick();
  const ctx = fakeCtx(idOf(chat.messages[0]), 'allow');
  await handlePermissionClick(prompts, ctx, t);
  assert.deepEqual(await p, { behavior: 'allow' });
  assert.deepEqual(ctx.calls, [['answer', undefined]]);
});

test('si la edición del resultado no llegó, un clic en los botones viejos los quita y avisa', async () => {
  const chat = fakeChat();
  const edit = async () => { throw new Error('Too Many Requests'); };
  const prompts = createPermissionPrompts({ send: chat.send, edit, t, timeoutMs: 60_000, onAlways: () => {} });
  const p = prompts.ask({ request: 'Bash: uno', keys: null, label: '' });
  await tick();
  const id = idOf(chat.messages[0]);
  prompts.answer(id, 'deny');
  assert.equal((await p).behavior, 'deny');
  await tick();
  assert.equal(buttons(chat.messages[0]).length, 2); // Telegram conserva los botones
  const ctx = fakeCtx(id, 'allow');
  await handlePermissionClick(prompts, ctx, t);
  assert.deepEqual(ctx.calls, [['answer', { text: t('permStale') }], ['clearButtons']]);
});

test('quitar los botones viejos que fallan no rompe el manejador', async () => {
  const { prompts } = setup();
  const ctx = fakeCtx('nope', 'allow');
  ctx.editMessageReplyMarkup = async () => { throw new Error('message to edit not found'); };
  await handlePermissionClick(prompts, ctx, t);
  assert.deepEqual(ctx.calls, [['answer', { text: t('permStale') }]]);
});
