import { randomUUID } from 'node:crypto';

// Preguntas de permiso en Telegram. Una petición que llega con otra sin responder entra en el
// mismo mensaje: «Permisos (N)» con Permitir todo, Denegar todo y Uno a uno. Sola, sale como
// siempre, con su botón «en este trabajo». El plazo corre para cada petición por separado.
//
// send(text, reply_markup) → { message_id }, edit(message_id, text, reply_markup): Telegram.
// onAlways(keys): el dueño pulsó «Permitir … en este trabajo».
const MAX_LINE = 300;

export function createPermissionPrompts({ send, edit, t, timeoutMs, onAlways }) {
  const entries = new Map(); // id → petición sin responder
  const groups = new Map(); // gid → grupo con alguna petición sin responder
  let open = null; // grupo que acepta peticiones nuevas

  const short = (s) => (s.length > MAX_LINE ? `${s.slice(0, MAX_LINE - 1)}…` : s);
  const pending = (g) => g.entries.filter((e) => !e.outcome && e.group === g);

  function render(g) {
    if (g.entries.length === 1 && !g.split) {
      const e = g.entries[0];
      const text = t('permText', { request: e.request });
      if (e.outcome) return { text: t('permOutcome', { text, outcome: e.outcome }), markup: undefined };
      const row = [{ text: t('btnAllow'), callback_data: `perm:${e.id}:allow` }, { text: t('btnDeny'), callback_data: `perm:${e.id}:deny` }];
      const rows = [row];
      if (e.keys) rows.push([{ text: t('btnAlways', { label: e.label }), callback_data: `perm:${e.id}:always` }]);
      return { text, markup: { inline_keyboard: rows } };
    }
    const list = g.entries
      .map((e, i) => {
        const outcome = e.group !== g ? t('permSplitOutcome') : e.outcome;
        return `${i + 1}. ${short(e.request)}${outcome ? ` → ${outcome}` : ''}`;
      })
      .join('\n');
    const text = t('permGroup', { n: g.entries.length, list });
    if (!pending(g).length) return { text, markup: undefined };
    const row = [
      { text: t('btnAllowAll'), callback_data: `permg:${g.id}:allow` },
      { text: t('btnDenyAll'), callback_data: `permg:${g.id}:deny` },
    ];
    return { text, markup: { inline_keyboard: [row, [{ text: t('btnOneByOne'), callback_data: `permg:${g.id}:split` }]] } };
  }

  // Las ediciones de un mensaje van en fila: si no, una vieja puede llegar después de una nueva.
  function refresh(g) {
    g.chain = g.chain.then(async (msg) => {
      if (!msg) return msg;
      const { text, markup } = render(g);
      await edit(msg.message_id, text, markup).catch(() => {});
      return msg;
    });
  }

  function newGroup(entry) {
    const g = { id: randomUUID().slice(0, 8), entries: [entry], split: false };
    entry.group = g;
    groups.set(g.id, g);
    const { text, markup } = render(g);
    g.chain = send(text, markup).catch(() => {
      // Sin mensaje el dueño no puede contestar: se deniega ya y el grupo deja de aceptar.
      if (open === g) open = null;
      groups.delete(g.id);
      for (const e of g.entries) settle(e, { behavior: 'deny', message: t('permSendFailed') }, t('permDenied'), false);
      return null;
    });
    return g;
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

  const results = {
    allow: () => ({ behavior: 'allow' }),
    deny: () => ({ behavior: 'deny', message: t('permDeniedByOwner') }),
  };

  return {
    ask({ request, keys, label }) {
      return new Promise((resolve) => {
        const e = { id: randomUUID().slice(0, 8), request, keys, label, resolve, outcome: null };
        entries.set(e.id, e);
        e.timer = setTimeout(() => settle(e, { behavior: 'deny', message: t('permTimeout') }, t('permTimeoutOutcome')), timeoutMs);
        if (open && pending(open).length) {
          e.group = open;
          open.entries.push(e);
          refresh(open);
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
        if (e.keys) onAlways(e.keys);
        return settle(e, results.allow(), e.keys ? t('permAlways', { label: e.label }) : t('permAllowed'));
      }
      return settle(e, results[choice === 'deny' ? 'deny' : 'allow'](), choice === 'deny' ? t('permDenied') : t('permAllowed'));
    },

    // Botón del grupo: allow, deny o split. false si el grupo ya no tiene nada pendiente.
    answerGroup(gid, choice) {
      const g = groups.get(gid);
      if (!g) return false;
      const todo = pending(g);
      if (!todo.length) return false;
      if (choice === 'split') {
        g.split = true;
        groups.delete(g.id);
        if (open === g) open = null;
        // Cada petición pasa a su propio mensaje; el del grupo queda como registro.
        for (const e of todo) {
          const single = { id: randomUUID().slice(0, 8), entries: [e], split: false, chain: Promise.resolve(null) };
          e.group = single;
          groups.set(single.id, single);
        }
        refresh(g);
        // Los mensajes sueltos salen después de editar el del grupo, en orden.
        g.chain = g.chain.then(async (msg) => {
          for (const e of todo) {
            const single = e.group;
            const { text, markup } = render(single);
            single.chain = send(text, markup).catch(() => null);
            const sent = await single.chain;
            // Pudo resolverse (plazo) mientras se mandaba: se redibuja con el resultado.
            if (sent && e.outcome) refresh(single);
          }
          return msg;
        });
        return true;
      }
      const deny = choice === 'deny';
      for (const e of todo) settle(e, results[deny ? 'deny' : 'allow'](), deny ? t('permDenied') : t('permAllowed'), false);
      refresh(g);
      return true;
    },
  };
}
