// ALC-352 : AUDIT DES RESPIRATIONS d'une partition — loi PURE, testable sous `node --test`.
//
// Défaut constaté à l'écoute (mashup Greensleeves × Street Spirit) : la voix chantait d'un bout à
// l'autre sans qu'aucune mesure instrumentale ne lui laisse de place. Rien dans le format ni dans la
// vue ne le signalait : la partition était « valide », simplement essoufflante.
//
// Cette loi lit la timeline telle qu'elle est écrite (chaque repère porte les stems réellement posés,
// et court jusqu'au repère suivant) et rend le plus LONG bloc de voix continue, en mesures. La vue
// n'a plus qu'à le dire ; elle n'invente ni respiration ni coupe.

/** Repère minimal lu par l'audit (compatible `ArrangementTimelineCue`). */
export interface BreathCueLike {
  bar: number;
  deckA?: readonly string[] | null;
  deckB?: readonly string[] | null;
}

export interface VocalBreathAudit {
  /** Plus longue suite de mesures portant une voix (A ou B), bornes réelles incluses. */
  longestRun: number;
  /** Mesure de DÉBUT de cette suite (`null` quand la partition ne chante jamais). */
  runStartBar: number | null;
  /** Mesure de FIN de cette suite (`null` quand la partition ne chante jamais). */
  runEndBar: number | null;
  /** Nombre de suites vocales distinctes. */
  runs: number;
  /** Vrai quand au moins une suite dépasse `maxRunBars` : la voix ne respire jamais. */
  needsBreath: boolean;
}

/** Longueur maximale d'un bloc chanté sans respiration (32 mesures ≈ 1 min 20 à 96 BPM). */
export const VOCAL_BREATH_MAX_RUN_BARS = 32;

const vocalsIn = (c: BreathCueLike): boolean =>
  (c.deckA ?? []).includes('vocals') || (c.deckB ?? []).includes('vocals');

/**
 * ALC-352 — audit des respirations.
 *
 * Les repères sont triés par mesure, dédoublonnés (un seul repère par mesure, le dernier posé gagne),
 * puis chaque suite de repères CONSÉCUTIFS portant une voix est mesurée de sa première mesure à la
 * mesure qui suit le dernier repère vocal (la fin d'un repère est le début du suivant). Une partition
 * vide, ou sans aucun bloc vocal, rend `needsBreath: false` — l'absence de voix n'est pas un défaut.
 */
export function vocalBreathAudit(
  timeline: readonly BreathCueLike[] | null | undefined,
  opts: { maxRunBars?: number } = {}
): VocalBreathAudit {
  const empty: VocalBreathAudit = {
    longestRun: 0,
    runStartBar: null,
    runEndBar: null,
    runs: 0,
    needsBreath: false,
  };
  const list = Array.isArray(timeline) ? timeline : [];
  if (!list.length) return empty;

  // Un repère par mesure, trié ; les mesures illisibles (≤ 0, non finies) sont écartées.
  const byBar = new Map<number, BreathCueLike>();
  for (const c of list) {
    const bar = Number(c?.bar);
    if (!Number.isFinite(bar) || bar < 1) continue;
    byBar.set(Math.floor(bar), c);
  }
  const bars = [...byBar.keys()].sort((a, b) => a - b);
  if (!bars.length) return empty;

  const limit = Number.isFinite(opts?.maxRunBars) && (opts.maxRunBars as number) > 0
    ? Math.floor(opts.maxRunBars as number)
    : VOCAL_BREATH_MAX_RUN_BARS;

  let longestRun = 0;
  let runStartBar: number | null = null;
  let runEndBar: number | null = null;
  let runs = 0;
  let currentStart: number | null = null;
  let currentEnd: number | null = null;

  const closeRun = () => {
    if (currentStart === null || currentEnd === null) return;
    runs += 1;
    const length = currentEnd - currentStart + 1;
    if (length > longestRun) {
      longestRun = length;
      runStartBar = currentStart;
      runEndBar = currentEnd;
    }
    currentStart = null;
    currentEnd = null;
  };

  for (let i = 0; i < bars.length; i++) {
    const cue = byBar.get(bars[i])!;
    if (!vocalsIn(cue)) {
      closeRun();
      continue;
    }
    // Fin réelle du repère : la mesure qui suit le repère SUIVANT (dernier repère = fin ouverte → 1 mesure).
    const next = bars[i + 1];
    const end = next != null ? next - 1 : bars[i];
    if (currentStart === null) currentStart = bars[i];
    currentEnd = Math.max(currentEnd ?? end, end);
  }
  closeRun();

  return { longestRun, runStartBar, runEndBar, runs, needsBreath: longestRun > limit };
}