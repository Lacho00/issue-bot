import path from 'node:path';

const ITEM_MAX = 200;

export function batchItemLine(it, t) {
  if (it.type === 'image') return it.path ? t('itemImageNamed', { name: path.basename(it.path) }) : t('itemImage');
  const line = String(it.text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > ITEM_MAX ? `${line.slice(0, ITEM_MAX - 1)}…` : line;
}

// Contenido del lote para /lote: lo pendiente del trabajo abierto y lo guardado aparte. La
// numeración sigue de un bloque al otro, igual que Store.removeItem: /quitar N no es ambiguo.
export function batchListText(job, nextBatch, t, { busy = false } = {}) {
  const block = (title, items, from) => [title, ...items.map((it, i) => `${from + i + 1}. ${batchItemLine(it, t)}`)].join('\n');
  const blocks = [];
  const first = job?.pending.length ?? 0;
  if (first) blocks.push(block(t('batchListJob', { site: job.site, n: first }), job.pending, 0));
  if (nextBatch.length) blocks.push(block(t(job ? 'batchListNext' : 'batchListNoSite', { n: nextBatch.length }), nextBatch, first));
  if (blocks.length) return blocks.join('\n\n');
  return t(busy ? 'batchListBusy' : 'batchListEmpty');
}

// Lista sobre la que /quitar N cuenta: la del último /lote (listed, con null en lo ya quitado)
// mientras le quede algún elemento en el lote; si no, el lote actual. Así, tras quitar o mandar a
// Claude todo lo listado, /quitar 1 se refiere a lo que llegó después, no da «ya no está».
export function removeList(listed, current) {
  if (listed?.some((it) => it && current.includes(it))) return listed;
  return current;
}

export function createBatchTimer(ms, onFire) {
  let timer = null;
  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    get pending() {
      return timer !== null;
    },
    touch() {
      clear();
      timer = setTimeout(() => {
        timer = null;
        onFire();
      }, ms);
    },
    flush() {
      clear();
      return onFire();
    },
    cancel: clear,
  };
}

// «Eso es todo» / «that's all» cierran el lote, sea cual sea el idioma del bot.
export const isBatchClose = (text) => /^(?:eso es todo|that(?:['’]s| is) all)\.?$/i.test(String(text ?? '').trim());
