#!/usr/bin/env node
/**
 * AlcheMix II — garde-fou de démarrage du serveur de dev (port 1420 par défaut).
 *
 * Pourquoi : `npm run tauri dev` lance `beforeDevCommand` (= `npm run dev` →
 * `vite dev --port 1420 --strictPort`). Avec `strictPort`, Vite échoue immédiatement si le port
 * est déjà pris, et Tauri interrompt le démarrage. Or une session précédente (Vite orphelin,
 * `Ctrl-C` qui ne tue pas l'enfant, `tauri dev` interrompu) laisse très souvent le port occupé.
 *
 * Ce que fait ce script, AVANT Vite :
 *   1. liste les PID en LISTENING sur le port ;
 *   2. confirme l'identité de chacun (nom + ligne de commande) ;
 *   3. ne tue QUE les processus reconnus comme les nôtres (Vite de CE dépôt) — jamais un
 *      processus hors périmètre ;
 *   4. si un processus étranger occupe le port, il REFUSE (code 1) en nommant PID/nom/commande,
 *      pour que l'erreur soit lisible au lieu du « Port 1420 is already in use » de Vite ;
 *   5. vérifie ensuite que le port est réellement libéré.
 *
 * Usage : node scripts/free-dev-port.mjs [port] [--dry-run]
 * Câblage : hook npm `predev` (voir package.json) — donc actif pour `npm run dev`
 * ET pour `npm run tauri dev` (qui appelle `npm run dev`).
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '..'); // …\alchemixII
const PROJECT_BASENAME = path.basename(PROJECT_ROOT);

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');
const portArg = argv.find((a) => /^\d+$/.test(a));
const PORT = Number(portArg ?? process.env.DEV_PORT ?? 1420);
const IS_WINDOWS = process.platform === 'win32';

const tag = '[free-dev-port]';
const say = (...a) => console.log(tag, ...a);
const fail = (msg) => { console.error(tag, msg); process.exit(1); };

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
  return { status: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

/** PID en écoute (LISTENING) sur le port — jamais un PID en TIME_WAIT/ESTABLISHED. */
function listenerPids() {
  if (!IS_WINDOWS) {
    const { out } = run('bash', ['-lc', `lsof -ti tcp:${PORT} -sTCP:LISTEN 2>/dev/null || true`]);
    return [...new Set(out.split(/\s+/).filter((x) => /^\d+$/.test(x)).map(Number))];
  }
  const { out } = run('netstat', ['-ano']);
  const pids = new Set();
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trim();
    if (!/\sLISTENING\s/.test(line)) continue;
    const m = line.match(/^\S+\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)$/);
    if (!m) continue;
    const local = m[1];
    const pid = Number(m[2]);
    if (!local.endsWith(`:${PORT}`) || !pid) continue; // borne le port : « :1420 » n'attrape pas « :14209 »
    pids.add(pid);
  }
  return [...pids];
}

/** Nom + ligne de commande des PID visés (un seul appel PowerShell). */
function processInfos(pids) {
  if (!IS_WINDOWS) {
    const { out } = run('bash', ['-lc', pids.map((p) => `ps -o pid=,comm=,args= -p ${p} 2>/dev/null`).join('; ')]);
    return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const parts = l.split(/\s+/);
      return { pid: Number(parts[0]), name: parts[1] ?? '', cmd: parts.slice(2).join(' ') };
    });
  }
  const script =
    '$ids=@(' + pids.join(',') + ');' +
    'foreach($p in $ids){ $x = Get-CimInstance Win32_Process -Filter (\'ProcessId=\' + $p) -ErrorAction SilentlyContinue;' +
    ' if($x){ [string]$x.ProcessId + \'|\' + [string]$x.Name + \'|\' + [string]$x.CommandLine } }';
  const { out } = run('powershell', ['-NoProfile', '-Command', script]);
  return out.split(/\r?\n/).map((l) => l.trim()).flatMap((l) => {
    // N'accepte QUE « <pid numérique>|<nom>|<ligne de commande> » ; toute autre sortie est ignorée.
    const m = l.match(/^(\d+)\|([^|]*)\|([\s\S]*)$/);
    return m ? [{ pid: Number(m[1]), name: m[2], cmd: m[3] }] : [];
  });
}

/** « nôtre » = Vite de CE dépôt. Rien d'autre n'est reconnu. */
function isOurs(info) {
  const cmd = (info.cmd ?? '').toLowerCase();
  if (!cmd) return false;
  if (cmd.includes(PROJECT_ROOT.toLowerCase())) return true; // chemin absolu du dépôt
  return cmd.includes(PROJECT_BASENAME.toLowerCase()) && /vite/.test(cmd);
}

function killTree(pid) {
  if (IS_WINDOWS) return run('taskkill', ['/PID', String(pid), '/T', '/F']);
  try { process.kill(pid, 'SIGTERM'); return { status: 0, out: 'SIGTERM' }; } catch (e) { return { status: 1, out: String(e) }; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitPortFree(timeoutMs = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (listenerPids().length === 0) return true;
    await sleep(250);
  }
  return listenerPids().length === 0;
}

/** Remarque non bloquante : une instance de l'app peut traîner — hors périmètre du port, on ne la tue pas. */
function warnStaleApp() {
  if (!IS_WINDOWS) return;
  const { out } = run('tasklist', ['/FI', 'IMAGENAME eq alchemix_ii.exe', '/NH']);
  if (/alchemix_ii\.exe/i.test(out)) {
    say("remarque : une instance d'alchemix_ii.exe tourne encore — hors périmètre du port, laissée intacte (la fermer à la main si besoin).");
  }
}

const pids = listenerPids();
if (pids.length === 0) {
  say(`port ${PORT} libre — rien à libérer.`);
  warnStaleApp();
  process.exit(0);
}

const infos = processInfos(pids);
if (infos.length === 0) fail(`port ${PORT} occupé par PID ${pids.join(', ')} mais identité illisible — refus d'agir.`);

const ours = infos.filter(isOurs);
const foreign = infos.filter((i) => !isOurs(i));

if (foreign.length) {
  console.error(tag, `REFUS : le port ${PORT} est tenu par un processus HORS périmètre — je ne le tue pas.`);
  for (const f of foreign) console.error(tag, `  PID ${f.pid} — ${f.name} — ${f.cmd || '(commande illisible)'}`);
  console.error(tag, `Libérer le port manuellement (arrêter l'application concernée), puis relancer.`);
  process.exit(1);
}

say(`port ${PORT} occupé par ${ours.length} processus reconnu(s) comme les nôtres :`);
for (const o of ours) say(`  PID ${o.pid} — ${o.name} — ${o.cmd || '(commande illisible)'}`);

if (DRY_RUN) {
  say('--dry-run : aucun processus tué.');
  process.exit(0);
}

for (const o of ours) {
  const r = killTree(o.pid);
  say(`  kill PID ${o.pid} (arbre) → code ${r.status}`);
}

const freed = await waitPortFree();
if (!freed) {
  const left = listenerPids();
  fail(`le port ${PORT} est encore occupé après nettoyage (PID ${left.join(', ')}) — arrêt pour ne pas masquer le problème.`);
}
say(`port ${PORT} libéré.`);
warnStaleApp();
process.exit(0);
