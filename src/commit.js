import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Git sin terminal: un remoto que pida credenciales falla en vez de quedarse esperando. Sin
// GIT_LITERAL_PATHSPECS, que haría tomar ':(exclude)…' por un nombre de fichero.
const env = () => {
  const { GIT_LITERAL_PATHSPECS, ...rest } = process.env;
  return { ...rest, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' };
};
const MAX_MESSAGE = 200;
// Todo el repo menos los artefactos del navegador de Claude (mcp__playwright), que deja en la
// carpeta del sitio: status y add usan el mismo pathspec, así la oferta enseña lo que se commitea.
const PATHS = ['--', ':/', ':(exclude).playwright-mcp'];
// Mismo status para el aviso de repo sucio al abrir un trabajo (bot.js, síncrono).
export const STATUS_ARGS = ['status', '--short', ...PATHS];

// Asíncrono: un push lento no debe parar el sondeo de Telegram ni el puente de permisos.
// keepIndent: solo quita los saltos de línea del final (en `status --short` el espacio inicial es
// una columna: « M» no es «M »).
async function git(dir, args, { timeout = 60_000, keepIndent = false } = {}) {
  try {
    const { stdout } = await run('git', ['-C', dir, ...args], { encoding: 'utf8', env: env(), timeout });
    return keepIndent ? stdout.replace(/[\r\n]+$/, '') : stdout.trim();
  } catch (e) {
    // El mensaje de execFile repite el comando; al dueño le sirve lo que dijo git.
    const said = `${e.stderr ?? ''}\n${e.stdout ?? ''}`.trim();
    throw new Error(said || (e.signal ? `git ${args[0]}: ${e.signal}` : `git ${args[0]} terminó con código ${e.code}`));
  }
}

// Mensaje propuesto por Claude en informe.json ("commit"), en una sola línea.
export function commitMessage(report, { site, date }) {
  const line = typeof report?.commit === 'string' ? report.commit.split('\n').map((l) => l.trim()).find(Boolean) : '';
  if (!line) return `QA ${site} ${date}`;
  return line.length > MAX_MESSAGE ? `${line.slice(0, MAX_MESSAGE - 1)}…` : line;
}

// `git status --short` del repo; null si la carpeta no es un repo git. Cualquier otro fallo
// (permisos, repo roto) lanza: callarlo haría creer que no hay cambios.
export async function repoStatus(dir) {
  try {
    return await git(dir, STATUS_ARGS, { keepIndent: true });
  } catch (e) {
    if (/not a git repository/i.test(e.message)) return null;
    throw e;
  }
}

export async function currentBranch(dir) {
  return git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

// Lo ejecuta el bot, no Claude: añade todo lo que hay en el árbol (salvo .playwright-mcp/) y hace
// el commit.
export async function commitAll(dir, message) {
  await git(dir, ['add', '-A', ...PATHS]);
  // Lo de esa carpeta que ya estuviera en el índice se saca de él (sin tocar los ficheros). No se
  // pasa pathspec a commit: sería un commit parcial, que git rechaza con un merge en curso.
  await git(dir, ['reset', '-q', '--', '.playwright-mcp']);
  await git(dir, ['commit', '-m', message]);
  return { hash: await git(dir, ['rev-parse', '--short', 'HEAD']), branch: await currentBranch(dir) };
}

// Rama actual y su upstream (remoto y ref de la rama remota), o null si no tiene upstream.
// Se lee de branch.<rama>.remote/merge: vale aunque la rama remota aún no esté descargada.
export async function upstreamOf(dir) {
  const branch = await currentBranch(dir);
  const read = (key) => git(dir, ['config', '--get', key]).catch(() => '');
  const remote = await read(`branch.${branch}.remote`);
  const mergeRef = await read(`branch.${branch}.merge`);
  if (!remote || !mergeRef || branch === 'HEAD') return null;
  return { branch, upstream: `${remote}/${mergeRef.replace(/^refs\/heads\//, '')}`, remote, mergeRef };
}

// Solo HEAD al upstream de la rama, con refspec explícito: un `git push` a secas seguiría
// push.default o remote.*.push y podría publicar otras ramas.
export async function pushBranch(dir) {
  const up = await upstreamOf(dir);
  if (!up) throw new Error(`La rama no tiene upstream`);
  return git(dir, ['push', '--', up.remote, `HEAD:${up.mergeRef}`], { timeout: 120_000 });
}
