import { test } from 'node:test';
import assert from 'node:assert/strict';
import { systemPrompt, turnPrompt, userMessage } from '../src/prompts.js';

// Lo que Claude lee en un turno: system prompt común y mensaje con las instrucciones de la fase.
const full = (o) => `${systemPrompt(o)}\n${turnPrompt([], o)}`;

const ctx = { site: 'tienda-demo', sitePath: '/srv/http/tienda-demo', jobDir: '/home/user/audits/tienda-demo/results/qa-2026-09-21' };

test('plan: solo lectura, formato de plan y valores medidos', () => {
  const p = full({ ...ctx, phase: 'plan' });
  assert.match(p, /no edites/i);
  assert.match(p, /Causa/);
  assert.match(p, /getComputedStyle/);
  assert.match(p, /tienda-demo/);
});

test('ninguna fase pide leer el CLAUDE.md: se carga solo con --setting-sources', () => {
  assert.doesNotMatch(full({ ...ctx, phase: 'plan' }), /CLAUDE\.md/);
  assert.doesNotMatch(full({ ...ctx, phase: 'implement' }), /CLAUDE\.md/);
});

test('implement: solo lo aprobado, informe en la carpeta del trabajo', () => {
  const p = full({ ...ctx, phase: 'implement' });
  assert.match(p, /solo lo aprobado/i);
  assert.match(p, /informe\.json/);
  assert.match(p, /qa-2026-09-21/);
  assert.match(p, /sin commitear/i);
});

test('implement: pide el informe en español con Antes y Después', () => {
  const p = full({ ...ctx, phase: 'implement' });
  assert.match(p, /informe\.json \(UTF-8, en español\)/i);
  assert.match(p, /"qa": \{ "message"/);
  assert.match(p, /"after"/);
});

test('userMessage junta textos y rutas de capturas', () => {
  const m = userMessage([
    { type: 'text', text: '1. flechas pixeladas' },
    { type: 'image', path: '/x/img/qa-01.jpg' },
  ]);
  assert.match(m, /1\. flechas pixeladas/);
  assert.match(m, /\/x\/img\/qa-01\.jpg/);
});

test('inglés: instrucciones en inglés, mismas claves JSON y mismos status', () => {
  const es = full({ ...ctx, phase: 'implement' });
  const en = full({ ...ctx, phase: 'implement', lang: 'en' });
  assert.match(en, /Write in English/);
  assert.match(en, /only what was approved/i);
  assert.match(en, /informe\.json \(UTF-8, in English\)/);
  assert.match(en, /corregido \| mitigado \| no-codigo \| pendiente/);
  assert.match(en, /"corregido" = fixed/);
  const keys = (p) => [...p.matchAll(/"(\w+)":/g)].map((m) => m[1]).filter((k) => k !== 'status').sort();
  for (const k of ['context', 'branch', 'issues', 'title', 'qa', 'message', 'images', 'before', 'cause', 'fix', 'files', 'measurements', 'after', 'notes', 'element', 'viewport', 'property', 'src', 'label']) {
    assert.ok(en.includes(`"${k}":`), k);
  }
  assert.deepEqual([...new Set(keys(en))], [...new Set(keys(es))]);
  assert.doesNotMatch(en, /Escribe en español|solo lo aprobado|Nunca hagas/i);
  assert.match(en, /chromium/);
});

test('inglés: fase de plan', () => {
  const p = full({ ...ctx, phase: 'plan', lang: 'en', browser: 'google-chrome' });
  assert.match(p, /read-only/i);
  assert.match(p, /Cause:/);
  assert.match(p, /getComputedStyle/);
  assert.match(p, /google-chrome/);
  assert.match(p, /if available/);
  assert.doesNotMatch(p, /Escribe en español|solo lectura|Causa:/i);
});

test('el grafo codebase-memory es condicional en ambos idiomas', () => {
  assert.match(full({ ...ctx, phase: 'plan' }), /si está disponible/);
});

test('userMessage: marcador de captura por idioma', () => {
  const items = [{ type: 'image', path: '/x/a.jpg' }];
  assert.equal(userMessage(items), '[Captura: /x/a.jpg]');
  assert.equal(userMessage(items, { lang: 'en' }), '[Screenshot: /x/a.jpg]');
});

test('el prompt pide lecturas de wp antes que wp eval en ambos idiomas y fases', () => {
  for (const lang of ['es', 'en']) for (const phase of ['plan', 'implement']) {
    const p = full({ phase, lang, site: 'x', sitePath: '/s/x', jobDir: '/j' });
    assert.match(p, /wp eval/, `${lang} ${phase}`);
    assert.match(p, /wp post meta get/, `${lang} ${phase}`);
    assert.match(p, /wp menu item list/, `${lang} ${phase}`);
  }
});

test('implement: el informe propone un mensaje de commit en ambos idiomas', () => {
  for (const lang of ['es', 'en']) {
    const p = full({ ...ctx, phase: 'implement', lang });
    assert.match(p, /"commit": "/, lang);
    assert.match(p, lang === 'es' ? /"commit": "[^"]*una línea[^"]*git log/ : /"commit": "[^"]*one line[^"]*git log/, lang);
  }
});

// Claude Code, con --resume, conserva el --append-system-prompt del primer turno e ignora el
// nuevo: la fase tiene que ir en el mensaje del turno, no en el system prompt.
test('el system prompt no depende de la fase: las instrucciones de fase van en el mensaje', () => {
  for (const lang of ['es', 'en']) {
    const plan = systemPrompt({ ...ctx, phase: 'plan', lang });
    assert.equal(systemPrompt({ ...ctx, phase: 'implement', lang }), plan, lang);
    assert.doesNotMatch(plan, /FASE|PHASE|informe\.json/, lang);
  }
});

test('turnPrompt: instrucciones de la fase y después los mensajes del dueño', () => {
  const items = [{ type: 'text', text: 'Plan aprobado.' }];
  const impl = turnPrompt(items, { ...ctx, phase: 'implement' });
  assert.match(impl, /^FASE: IMPLEMENTACIÓN/);
  assert.match(impl, /qa-2026-09-21\/informe\.json/);
  assert.ok(impl.endsWith('Plan aprobado.'));
  const plan = turnPrompt(items, { ...ctx, phase: 'plan', lang: 'en' });
  assert.match(plan, /^PHASE: PLAN/);
  assert.ok(plan.endsWith('Plan aprobado.'));
});

// El modo plan de Claude Code pide escribir el plan en ~/.claude/plans/; el hook lo bloquea.
test('plan: el plan va en la respuesta, no en ~/.claude/plans, en ambos idiomas', () => {
  for (const lang of ['es', 'en']) {
    const p = turnPrompt([], { ...ctx, phase: 'plan', lang });
    assert.match(p, /~\/\.claude\/plans/, lang);
    assert.match(p, lang === 'es' ? /no lo hagas[\s\S]*plan entero en la respuesta/ : /do not[\s\S]*whole plan in your reply/, lang);
    assert.doesNotMatch(turnPrompt([], { ...ctx, phase: 'implement', lang }), /\.claude\/plans/, lang);
  }
});
