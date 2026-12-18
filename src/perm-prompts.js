import { randomUUID } from 'node:crypto';

// Preguntas de permiso en Telegram: un mensaje por petición, con Permitir, Denegar y, si la
// petición tiene claves, «Permitir … en este trabajo». Sin respuesta en timeoutMs, se deniega.
//
// Claude Code pide los permisos de uno en uno, incluso con órdenes en paralelo: la segunda
// petición llega cuando se ha contestado la primera. Por eso no se agrupan.
//
// send(text, reply_markup) → { message_id }, edit(message_id, text, reply_markup): Telegram.
// onAlways(keys, context): el dueño pulsó «Permitir … en este trabajo». Si lanza, la petición se
// permite igual, sin recordarla.
export function createPermissionPrompts({ send, edit, t, timeoutMs, onAlways }) {
  const entries = new Map(); // id → petición sin responder

  function settle(e, result, outcome) {
    if (!entries.has(e.id)) return false;
    entries.delete(e.id);
    clearTimeout(e.timer);
    e.resolve(result);
    // Sin botones: el mensaje queda como registro de lo que se decidió.
    e.sent.then((msg) => msg && edit(msg.message_id, t('permOutcome', { text: e.text, outcome }), undefined)).catch(() => {});
    return true;
  }

  const allow = () => ({ behavior: 'allow' });
  const deny = () => ({ behavior: 'deny', message: t('permDeniedByOwner') });

  return {
    // context viaja tal cual a onAlways (el bot pasa el trabajo de la petición).
    ask({ request, keys, label, context }) {
      return new Promise((resolve) => {
        const id = randomUUID();
        const text = t('permText', { request });
        const rows = [[{ text: t('btnAllow'), callback_data: `perm:${id}:allow` }, { text: t('btnDeny'), callback_data: `perm:${id}:deny` }]];
        if (keys) rows.push([{ text: t('btnAlways', { label }), callback_data: `perm:${id}:always` }]);
        const e = { id, text, keys, label, context, resolve };
        entries.set(id, e);
        e.timer = setTimeout(() => settle(e, { behavior: 'deny', message: t('permTimeout') }, t('permTimeoutOutcome')), timeoutMs);
        // El plazo no mantiene vivo el proceso: el bot ya vive por el sondeo de Telegram.
        e.timer.unref?.();
        // Si el mensaje no sale, el dueño no puede contestar: se deniega ya.
        e.sent = Promise.resolve()
          .then(() => send(text, { inline_keyboard: rows }))
          .catch(() => {
            settle(e, { behavior: 'deny', message: t('permSendFailed') }, t('permDenied'));
            return null;
          });
      });
    },

    // Botón de una petición: allow, deny o always. false si ya no está pendiente.
    answer(id, choice) {
      const e = entries.get(id);
      if (!e) return false;
      if (choice === 'always') {
        let remembered = false;
        if (e.keys) {
          try {
            onAlways(e.keys, e.context);
            remembered = true;
          } catch {
            // No se pudo recordar: esta petición se permite igual, sin decir que queda recordada.
          }
        }
        return settle(e, allow(), remembered ? t('permAlways', { label: e.label }) : t('permAllowed'));
      }
      if (choice === 'deny') return settle(e, deny(), t('permDenied'));
      return settle(e, allow(), t('permAllowed'));
    },
  };
}

// Botón perm:<id>:<choice> de Telegram (ctx de grammY). Si la petición ya está resuelta (o es de
// antes de un reinicio) y la edición del resultado no llegó a Telegram, el mensaje conserva sus
// botones: se quitan y se avisa, en vez de ignorar el clic.
export async function handlePermissionClick(prompts, ctx, t) {
  const [, id, choice] = ctx.match;
  if (prompts.answer(id, choice)) return ctx.answerCallbackQuery();
  await ctx.answerCallbackQuery({ text: t('permStale') });
  return ctx.editMessageReplyMarkup().catch(() => {});
}
