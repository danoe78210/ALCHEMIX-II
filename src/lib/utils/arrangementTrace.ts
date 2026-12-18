// ALC-317 : traçage du clic « ▶ Écouter la partition » — module PUR, testable sous `node --test`.
//
// Constat à l'origine du ticket : un clic pouvait ne produire **rien** d'observable — ni changement
// d'état, ni erreur affichée, ni ligne de console. Dans une application Tauri, la console du WebView
// n'est pas visible pour un utilisateur normal : une trace qui ne vit que dans `console.*` équivaut à
// une absence de trace. D'où deux canaux simultanés :
//   1) `console.info/error('[ARR-LAUNCH] …')` pour le développement ;
//   2) un **anneau mémoire** de N dernières lignes, exposé par le store et affiché DANS l'interface
//      (bandeau du Rouleau), pour que l'utilisateur voie toujours au moins une ligne après un clic.
// Toute la logique d'anneau et de mise en forme vit ici, sans store ni runes, donc testable.

/** Nombre de lignes conservées dans l'anneau de diagnostic (les plus récentes). */
export const ARRANGEMENT_TRACE_LIMIT = 12;

/** Préfixes stables : facilient le `grep` dans la console et le filtrage à l'écran. */
export const ARRANGEMENT_TRACE_PREFIX = '[ARR-LAUNCH]';
export const ARRANGEMENT_TRACE_ERROR_PREFIX = '[ARR-LAUNCH-ERR]';

/** Étapes tracées du chemin de lancement (libellés humains, affichés tels quels à l'écran). */
export const ARRANGEMENT_TRACE_STEPS = [
  'clic ▶ Écouter la partition',
  'toggle',
  'launch:entrée',
  'launch:partition',
  'launch:pré-conditions',
  'launch:extraction stems',
  'launch:tempo',
  'launch:montage stems',
  'launch:reprise AudioContext',
  'launch:source audio',
  'launch:lecture',
  'launch:OK',
  'launch:annulé',
  'launch:échec',
] as const;

export type ArrangementTraceStep = (typeof ARRANGEMENT_TRACE_STEPS)[number];

/** Horodatage court `hh:mm:ss.mmm` — lisible dans un bandeau d'une ligne. */
export function arrangementTraceStamp(at: number): string {
  const d = new Date(at);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/** Ligne de trace : `hh:mm:ss.mmm [étape] détail` (une seule ligne, jamais multi-ligne). */
export function arrangementTraceLine(step: string, detail: string, at = Date.now()): string {
  const clean = `${detail ?? ''}`.replace(/\s+/g, ' ').trim();
  const body = clean ? `${step} → ${clean}` : step;
  return `${arrangementTraceStamp(at)} ${body}`.slice(0, 300);
}

/**
 * Anneau de traces : ajoute en tête (la plus récente d'abord) et coupe à `limit`. Fonction PURE —
 * le store lui réassigne son champ réactif (`this.arrangementTrace = pushArrangementTrace(...)`).
 */
export function pushArrangementTrace(
  current: readonly string[],
  line: string,
  limit = ARRANGEMENT_TRACE_LIMIT
): string[] {
  const max = Math.max(1, Math.round(limit));
  return [line, ...current.filter((l) => l !== line)].slice(0, max);
}

/** Texte d'infobulle : toutes les lignes, la plus récente en premier. */
export function arrangementTraceSummary(current: readonly string[]): string {
  return current.length ? current.join('\n') : 'aucune trace';
}

/** Trace d'erreur : renvoie la ligne mise en forme (le store la pousse, la console la reçoit). */
export function arrangementTraceErrorLine(step: string, detail: string, at = Date.now()): string {
  return `${ARRANGEMENT_TRACE_ERROR_PREFIX} ${arrangementTraceLine(step, detail, at)}`;
}

/** Journalisation console du clic et de chaque étape (canal développement, jamais bloquant). */
export function arrangementTraceLog(line: string, isError = false): void {
  try {
    if (isError) console.error(`${ARRANGEMENT_TRACE_PREFIX} ${line}`);
    else console.info(`${ARRANGEMENT_TRACE_PREFIX} ${line}`);
  } catch {
    /* console indisponible (tests, environnement minimal) : la trace mémoire reste la référence */
  }
}
