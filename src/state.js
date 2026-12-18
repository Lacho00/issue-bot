import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';

const tag = (item) => ({ ...item, forwarded: item.forwarded === true });

export class StateError extends Error {
  constructor(code, message = code) {
    super(message);
    this.code = code;
  }
}

export class Store {
  constructor(file) {
    this.file = file;
    this.job = null;
    this.nextBatch = [];
    this.recovered = null;
  }

  // Un state.json ilegible (escritura a medias, edición a mano) no debe impedir el arranque:
  // se aparta con otro nombre para revisarlo y el bot arranca sin trabajo. `recovered` guarda
  // la ruta de la copia para avisar al dueño.
  load() {
    this.recovered = null;
    let data = {};
    if (existsSync(this.file)) {
      try {
        data = JSON.parse(readFileSync(this.file, 'utf8'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('no es un objeto');
      } catch {
        this.recovered = `${this.file}.corrupt-${Date.now()}`;
        renameSync(this.file, this.recovered);
        data = {};
      }
    }
    this.job = data.job ?? null;
    this.nextBatch = Array.isArray(data.nextBatch) ? data.nextBatch : [];
    return this.job;
  }

  save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ job: this.job, nextBatch: this.nextBatch }, null, 2));
    renameSync(tmp, this.file);
  }

  #require(...phases) {
    if (!this.job) throw new StateError('no-job');
    if (phases.length && !phases.includes(this.job.phase)) throw new StateError('bad-phase');
  }

  open({ site, sitePath, jobDir, sessionId }) {
    if (this.job) throw new StateError('job-open');
    this.job = { site, sitePath, jobDir, sessionId, phase: 'collecting', round: 1, started: false, pending: [], imageCount: 0, contextTokens: 0, awaitingDirty: false, dirtyAtOpen: false, planTurns: 0 };
    this.save();
  }

  addPending(item) {
    this.#require();
    this.job.pending.push(tag(item));
    this.save();
  }

  addToNextBatch(item) {
    this.nextBatch.push(tag(item));
    this.save();
  }

  takeNextBatch() {
    const items = this.nextBatch;
    this.nextBatch = [];
    this.save();
    return items;
  }

  // Lo que lista /lote, en su orden: lo pendiente del trabajo y después el lote guardado.
  listItems() {
    return [...(this.job?.pending ?? []), ...this.nextBatch];
  }

  // /quitar: quita el elemento por referencia, no por posición, para que un cambio del lote entre
  // /lote y /quitar no se lleve otro. false si ya no está (ya quitado, o Claude ya lo tiene).
  removeItem(item) {
    for (const list of [this.job?.pending, this.nextBatch]) {
      const i = list?.indexOf(item) ?? -1;
      if (i < 0 || !item) continue;
      list.splice(i, 1);
      try {
        this.save();
      } catch (e) {
        list.splice(i, 0, item);
        throw e;
      }
      return true;
    }
    return false;
  }

  takePending() {
    this.#require();
    const items = this.job.pending;
    this.job.pending = [];
    this.save();
    return items;
  }

  // Un turno que falló antes de crear la sesión no llegó a Claude: sus elementos vuelven a la cola.
  returnPending(items) {
    this.#require();
    this.job.pending = [...items, ...this.job.pending];
    this.save();
  }

  setAwaitingDirty(value) {
    this.#require();
    // «Seguir» quita la espera, pero el commit del bot tiene que saber que esos cambios ya estaban.
    // Un trabajo guardado por una versión anterior no tiene dirtyAtOpen: lo deduce de la espera.
    if (value === true || this.job.awaitingDirty) this.job.dirtyAtOpen = true;
    this.job.awaitingDirty = value === true;
    this.save();
  }

  setCommitMessage(message) {
    this.#require();
    this.job.commitMessage = message;
    this.save();
  }

  // `git status --short` que vio el dueño en la oferta de commit: si cambia, la oferta no vale.
  setCommitStatus(status) {
    this.#require();
    this.job.commitStatus = status;
    this.save();
  }

  // Tras «Cambiar mensaje» el siguiente texto es el mensaje de commit, también tras un reinicio.
  setEditingCommit(value) {
    this.#require();
    this.job.editingCommit = value === true;
    this.save();
  }

  // Cada turno de plan invalida los botones «Aprobar plan» de los anteriores.
  beginPlanTurn() {
    this.#require();
    this.job.planTurns = (this.job.planTurns ?? 0) + 1;
    this.save();
    return this.job.planTurns;
  }

  startPlan() {
    this.#require('collecting', 'reported');
    if (this.job.pending.length === 0) throw new StateError('empty');
    if (this.job.phase === 'reported') this.job.round = (this.job.round ?? 1) + 1;
    this.job.phase = 'plan';
    this.save();
  }

  approve() {
    this.#require('plan');
    this.job.phase = 'implement';
    this.save();
  }

  finishImplement() {
    this.#require('implement');
    this.job.phase = 'reported';
    this.save();
  }

  markStarted() {
    this.#require();
    this.job.started = true;
    this.save();
  }

  setContextTokens(n) {
    this.#require();
    this.job.contextTokens = n;
    this.save();
  }

  nextImageName(ext) {
    this.#require();
    this.job.imageCount += 1;
    this.save();
    return `qa-${String(this.job.imageCount).padStart(2, '0')}.${ext}`;
  }

  // Permisos del botón «Permitir … en este trabajo». Viven con el trabajo: un despliegue o un
  // reinicio los conserva, y cerrar el trabajo los borra.
  addGrants(keys) {
    this.#require();
    const before = this.job.grants;
    this.job.grants = [...new Set([...(Array.isArray(before) ? before : []), ...keys])];
    try {
      this.save();
    } catch (e) {
      // Sin guardar no vale: un permiso solo en memoria se perdería en el próximo reinicio.
      this.job.grants = before;
      throw e;
    }
  }

  hasGrants(keys) {
    if (!this.job || !keys?.length) return false;
    // Solo un array: un texto haría que includes() aceptara subcadenas.
    const grants = Array.isArray(this.job.grants) ? this.job.grants : [];
    return keys.every((k) => grants.includes(k));
  }

  close() {
    this.job = null;
    this.save();
  }
}
