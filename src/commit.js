import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Git sin terminal: un remoto que pida credenciales falla en vez de quedarse esperando.
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' };
const MAX_MESSAGE = 200;

// Asíncrono: un push lento no debe parar el sondeo de Telegram ni el puente de permisos.
async function git(dir, args, timeout = 60_000) {
  try {
    const { stdout } = await run('git', ['-C', dir, ...args], { encoding: 'utf8', env: ENV, timeout });
    return stdout.trim();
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

// `git status --short` del repo; null si la carpeta no es un repo git.
export async function repoStatus(dir) {
  try {
    return await git(dir, ['status', '--short']);
  } catch {
    return null;
  }
}

export async function currentBranch(dir) {
  return git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

// Lo ejecuta el bot, no Claude: añade todo lo que hay en el árbol y hace el commit.
export async function commitAll(dir, message) {
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-m', message]);
  return { hash: await git(dir, ['rev-parse', '--short', 'HEAD']), branch: await currentBranch(dir) };
}

// Rama actual y su upstream, o null si la rama no tiene upstream.
export async function upstreamOf(dir) {
  let upstream;
  try {
    upstream = await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  } catch {
    return null;
  }
  return { branch: await currentBranch(dir), upstream };
}

// Solo al upstream configurado de la rama: nunca elige remoto ni rama por su cuenta.
export async function pushBranch(dir) {
  return git(dir, ['push'], 120_000);
}
