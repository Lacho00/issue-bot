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

const DAY = 24 * 3600_000;

// now: reloj de pared, solo para las horas que se muestran. mono: reloj monotónico para medir
// la duración, que no salta si cambia la hora del sistema.
export function createOutageTracker({ now = Date.now, mono = () => performance.now(), noticeMs = 5 * 60_000, retryMs = 30_000, retries = 3, log = console.error, notify }) {
  let since = null;
  let sinceMono = 0;
  let failures = 0;

  // Justo al volver la red suele ir a trompicones: el aviso se reintenta unas veces.
  function deliver(info, attempt = 1) {
    Promise.resolve()
      .then(() => notify(info))
      .catch((e) => {
        log(`Aviso de caída de red (intento ${attempt}): ${e?.message ?? e}`);
        if (attempt < retries) setTimeout(() => deliver(info, attempt + 1), retryMs).unref?.();
      });
  }

  return {
    failure(err) {
      if (since === null) {
        since = now();
        sinceMono = mono();
      }
      failures++;
      log(`getUpdates: ${errorReason(err)} (fallo ${failures}, sin conexión desde ${clock(since, true)})`);
    },
    success() {
      if (since === null) return;
      const start = since;
      const elapsed = mono() - sinceMono;
      const count = failures;
      since = null;
      failures = 0;
      log(`getUpdates: conexión recuperada tras ${duration(elapsed)} (${count} fallos)`);
      if (elapsed < noticeMs) return;
      // Telegram guarda los updates 24 h: en una caída más larga se pueden haber perdido mensajes.
      deliver({ from: clock(start), to: clock(now()), minutes: Math.round(elapsed / 60_000), failures: count, long: elapsed >= DAY });
    },
  };
}

// Transformer de la API de grammY para getUpdates. Recibe el sobre {ok, result} de Telegram
// (callApi lanza después si ok es false): un fallo de red lanza aquí, un ok:false no.
export function outageTransformer(tracker, log = console.error) {
  return async (prev, method, payload, signal) => {
    if (method !== 'getUpdates') return prev(method, payload, signal);
    let res;
    try {
      res = await prev(method, payload, signal);
    } catch (err) {
      // Parar el runner aborta el sondeo en curso: eso no es una caída.
      if (!signal?.aborted) tracker.failure(err);
      throw err;
    }
    // Con el runner en silencio, un rechazo de la API (409: otro proceso con el mismo token) no se
    // vería en el journal. Un ok:false (502 de un proxy, 429) no cuenta como conexión recuperada.
    if (res.ok) tracker.success();
    else log(`getUpdates rechazado: ${res.error_code} ${res.description}`);
    return res;
  };
}
