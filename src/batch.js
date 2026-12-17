import path from 'node:path';

const ITEM_MAX = 200;

function itemLine(it, t) {
  if (it.type === 'image') return it.path ? t('itemImageNamed', { name: path.basename(it.path) }) : t('itemImage');
  const line = String(it.text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > ITEM_MAX ? `${line.slice(0, ITEM_MAX - 1)}…` : line;
}

// Contenido del lote para /lote: lo pendiente del trabajo abierto y lo guardado aparte.
export function batchListText(job, nextBatch, t, { busy = false } = {}) {
  const block = (title, items) => [title, ...items.map((it, i) => `${i + 1}. ${itemLine(it, t)}`)].join('\n');
  const blocks = [];
  if (job?.pending.length) blocks.push(block(t('batchListJob', { site: job.site, n: job.pending.length }), job.pending));
  if (nextBatch.length) blocks.push(block(t(job ? 'batchListNext' : 'batchListNoSite', { n: nextBatch.length }), nextBatch));
  if (blocks.length) return blocks.join('\n\n');
  return t(busy ? 'batchListBusy' : 'batchListEmpty');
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
