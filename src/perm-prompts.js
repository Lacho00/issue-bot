import { randomUUID } from 'node:crypto';

// Preguntas de permiso en Telegram. Una petición que llega con otra sin responder entra en el
// mismo mensaje: «Permisos (N)» con Permitir todo, Denegar todo y Uno a uno. Sola, sale como
// siempre, con su botón «en este trabajo». El plazo corre para cada petición por separado.
//
// send(text, reply_markup) → { message_id }, edit(message_id, text, reply_markup): Telegram.
// onAlways(keys, context): el dueño pulsó «Permitir … en este trabajo». Si lanza, la petición se
// permite igual, sin recordarla.
//
// «Permitir todo» solo actúa sobre lo que el dueño ha visto: las peticiones del último texto que
// Telegram aceptó (g.shown). Nada se recorta: una petición larga o multilínea va siempre sola, y un grupo
// lleva como mucho MAX_GROUP peticiones, así que su texto cabe en un mensaje.
const MAX_LINE = 300;
const MAX_GROUP = 10;

const notModified = (e) => /message is not modified/i.test(e?.description ?? e?.message ?? '');

export function createPermissionPrompts({ send, edit, t, timeoutMs, onAlways }) {
  const entries = new Map(); // id → petición sin responder
  const groups = new Map(); // gid → grupo con alguna petición sin responder
  let open = null; // grupo que acepta peticiones nuevas

  const pending = (g) => g.entries.filter((e) => !e.outcome && e.group === g);
  // Larga o con saltos de línea, va sola: en la lista no se recorta ni puede imitar otras líneas.
  const alone = (e) => e.request.length > MAX_LINE || /[\r\n\u0085\u2028\u2029]/.test(e.request);
  const canJoin = (g, e) => g && !g.solo && pending(g).length > 0 && g.entries.length < MAX_GROUP && !alone(e);

  function render(g) {
    if (g.entries.length === 1 && !g.split) {
      const e = g.entries[0];
      const text = t('permText', { request: e.request });
      if (e.outcome) return { text: t('permOutcome', { text, outcome: e.outcome }), markup: undefined };
      const rows = [[{ text: t('btnAllow'), callback_data: `perm:${e.id}:allow` }, { text: t('btnDeny'), callback_data: `perm:${e.id}:deny` }]];
      if (e.keys) rows.push([{ text: t('btnAlways', { label: e.label }), callback_data: `perm:${e.id}:always` }]);
      return { text, markup: { inline_keyboard: rows } };
    }
    const list = g.entries
      .map((e, i) => {
        const outcome = e.group === g ? e.outcome : t('permSplitOutcome');
        return `${i + 1}. ${e.request}${outcome ? ` → ${outcome}` : ''}`;
      })
      .join('\n');
    const text = t('permGroup', { n: g.entries.length, list });
    if (!pending(g).length) return { text, markup: undefined };
    const rows = [
      [{ text: t('btnAllowAll'), callback_data: `permg:${g.id}:allow` }, { text: t('btnDenyAll'), callback_data: `permg:${g.id}:deny` }],
      [{ text: t('btnOneByOne'), callback_data: `permg:${g.id}:split` }],
    ];
    return { text, markup: { inline_keyboard: rows } };
  }

  // Ids que lleva el texto que se va a enviar: si Telegram lo acepta, el dueño los ha visto.
  const visibleIds = (g) => new Set(g.entries.map((e) => e.id));

  // Mensaje nuevo para el grupo. Si no sale, el dueño no puede contestar: se deniega ya.
  function post(g) {
    groups.set(g.id, g);
    const ids = visibleIds(g);
    const { text, markup } = render(g);
    g.chain = send(text, markup).then(
      (msg) => {
        g.shown = ids;
        // Pudo resolverse algo (plazo) mientras se enviaba: se redibuja.
        if (g.entries.some((e) => e.outcome || e.group !== g)) refresh(g);
        return msg;
      },
      () => {
        if (open === g) open = null;
        for (const e of pending(g)) settle(e, { behavior: 'deny', message: t('permSendFailed') }, t('permDenied'), false);
        return null;
      },
    );
  }

  function newGroup(entry, { solo = false } = {}) {
    const g = { id: randomUUID(), entries: [entry], split: false, solo, shown: new Set() };
    entry.group = g;
    post(g);
    return g;
  }

  // Las ediciones de un mensaje van en fila: si no, una vieja puede llegar después de una nueva.
  function refresh(g) {
    g.chain = g.chain.then(async (msg) => {
      if (!msg) return msg;
      const ids = visibleIds(g);
      const { text, markup } = render(g);
      try {
        await edit(msg.message_id, text, markup);
        g.shown = ids;
      } catch (e) {
        if (notModified(e)) {
          g.shown = ids;
          return msg;
        }
        // El mensaje se quedó con el texto viejo: lo que no se ve pasa a su propio mensaje.
        if (open === g) open = null;
        for (const p of pending(g)) if (!g.shown.has(p.id)) newGroup(p, { solo: true });
        if (!pending(g).length) groups.delete(g.id);
      }
      return msg;
    });
  }

  function settle(e, result, outcome, redraw = true) {
    if (e.outcome) return false;
    e.outcome = outcome;
    clearTimeout(e.timer);
    entries.delete(e.id);
    const g = e.group;
    if (!pending(g).length) {
      groups.delete(g.id);
      if (open === g) open = null;
    }
    if (redraw) refresh(g);
    e.resolve(result);
    return true;
  }

  const allow = () => ({ behavior: 'allow' });
  const deny = () => ({ behavior: 'deny', message: t('permDeniedByOwner') });

  return {
    // context viaja tal cual a onAlways (el bot pasa el trabajo de la petición).
    ask({ request, keys, label, context }) {
      return new Promise((resolve) => {
        const e = { id: randomUUID(), request, keys, label, context, resolve, outcome: null };
        entries.set(e.id, e);
        e.timer = setTimeout(() => settle(e, { behavior: 'deny', message: t('permTimeout') }, t('permTimeoutOutcome')), timeoutMs);
        // El plazo no mantiene vivo el proceso: el bot ya vive por el sondeo de Telegram.
        e.timer.unref?.();
        if (canJoin(open, e)) {
          e.group = open;
          open.entries.push(e);
          if (open.entries.length >= MAX_GROUP) {
            const full = open;
            open = null;
            refresh(full);
          } else {
            refresh(open);
          }
        } else if (alone(e)) {
          // Sola y sin aceptar otras, para enseñarla tal cual. El grupo abierto sigue.
          newGroup(e, { solo: true });
        } else {
          open = newGroup(e);
        }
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

    // Botón del grupo: allow, deny o split. false si el grupo no tiene nada pendiente y visto.
    answerGroup(gid, choice) {
      const g = groups.get(gid);
      if (!g) return false;
      const todo = pending(g).filter((e) => g.shown.has(e.id));
      if (!todo.length) return false;
      if (choice === 'split') {
        g.split = true;
        if (open === g) open = null;
        // Cada petición pendiente pasa a su propio mensaje; el del grupo queda como registro.
        for (const e of pending(g)) newGroup(e, { solo: true });
        groups.delete(g.id);
        refresh(g);
        return true;
      }
      for (const e of todo) {
        if (choice === 'deny') settle(e, deny(), t('permDenied'), false);
        else settle(e, allow(), t('permAllowed'), false);
      }
      refresh(g);
      return true;
    },
  };
}
