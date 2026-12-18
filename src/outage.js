// Caídas de red del sondeo de Telegram (getUpdates). El runner de grammY escribía unas 25 líneas
// de traza por fallo y en una semana mala hubo más de 200. Aquí cada fallo es una línea, la vuelta
// de la conexión otra, y solo una caída de noticeMs o más se avisa por Telegram. Mientras dura,
// Telegram no responde: el aviso sale al volver.

const pad = (n) => String(n).padStart(2, '0');

// Hora local HH:MM (o HH:MM:SS).
export function clock(ms, seconds = false) {
  const d = new Date(ms);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return seconds ? `${hm}:${pad(d.getSeconds())}` : hm;
}

// Código de red (ETIMEDOUT, ECONNRESET, EAI_AGAIN…) del HttpError de grammY, sin URL ni traza.
export function errorReason(err) {
  const inner = err?.error;
  return inner?.code ?? inner?.errno ?? err?.code ?? (err?.message || 'error desconocido');
}

const duration = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

export function createOutageTracker({ now = Date.now, noticeMs = 5 * 60_000, log = console.error, notify }) {
  let since = null;
  let failures = 0;
  return {
    failure(err) {
      if (since === null) since = now();
      failures++;
      log(`getUpdates: ${errorReason(err)} (fallo ${failures}, sin conexión desde ${clock(since, true)})`);
    },
    success() {
      if (since === null) return;
      const start = since;
      const end = now();
      const count = failures;
      since = null;
      failures = 0;
      log(`getUpdates: conexión recuperada tras ${duration(end - start)} (${count} fallos)`);
      if (end - start < noticeMs) return;
      const info = { from: clock(start), to: clock(end), minutes: Math.round((end - start) / 60_000), failures: count };
      // Síncrono o promesa, un fallo del aviso no puede romper el sondeo.
      Promise.resolve()
        .then(() => notify(info))
        .catch((e) => log(`Aviso de caída de red: ${e?.message ?? e}`));
    },
  };
}
