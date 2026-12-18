// ALC-303 : calage de PHASE réel au lancement d'une partition IA — logique PURE, testable sous
// `node --test` (même convention que `viewGrid`/`taskProgress` : les runes ne se compilent pas hors
// bundler). Le store `mixer.svelte.ts` délègue ici le calcul des positions de départ.

/** Le premier temps fort détecté d'une platine, en secondes depuis le début du fichier. */
export interface DeckGridInput {
  /** Ancre de grille posée par le DJ (« CALER 1 ») ou par l'analyse, en millisecondes. */
  gridOffsetMs?: number | null;
  /** Downbeat percussif (kick) du stem drums, en secondes — repli quand la grille n'est pas ancrée. */
  firstDownbeatSeconds?: number | null;
}

function finite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function nonNegative(v: unknown): number {
  const n = finite(v);
  return n === null ? 0 : Math.max(0, n);
}

/**
 * `firstBeatSec` d'une platine : **l'ancrage de grille prioritaire** (`gridOffsetMs`, posé par
 * « CALER 1 » ou par l'analyse), sinon le **premier downbeat percussif** détecté (`firstDownbeatSeconds`,
 * issu du stem drums), sinon `0` — jamais `NaN`, jamais négatif.
 *
 * C'est ce temps fort qui doit tomber PILE sur celui de l'autre platine au démarrage.
 */
export function firstBeatSecOf(deck: DeckGridInput): number {
  const grid = finite(deck.gridOffsetMs);
  if (grid !== null && grid > 0) return grid / 1000;
  return nonNegative(deck.firstDownbeatSeconds);
}

export interface PhaseAlignInput {
  /** `firstBeatSec` de la platine A. */
  firstBeatA: number;
  /** `firstBeatSec` de la platine B. */
  firstBeatB: number;
  /** Durée d'une mesure de A (4 temps) au BPM EFFECTIF verrouillé par la partition. */
  barSecA: number;
  /** Durée d'une mesure de B au BPM EFFECTIF verrouillé par la partition. */
  barSecB: number;
  /** Mesure de score à laquelle le lancement commence (`deckA.startBar`, borné ≥ 1). */
  startBar: number;
  /**
   * Mesure de départ propre à B dans son fichier (`deckB.sourceStartBar`, ALC-311) : le score est
   * indexé sur les mesures de A, et le modèle choisit ce décalage pour que le refrain de B tombe sur
   * celui de A. Absent → 1.
   */
  sourceStartBar?: number | null;
  /**
   * Mesure de SCORE où B devient audible (`deckB.entryBar`, ALC-311) : au-delà de `startBar`, B
   * n'entre qu'après quelques mesures d'intro de A. Absent → 1 (B entre dès le premier repère).
   */
  entryBar?: number | null;
}

export interface PhaseAlignResult {
  /** Position de lecture (secondes) de la platine A au démarrage. */
  posA: number;
  /** Position de lecture (secondes) de la platine B au MOMENT OÙ ELLE ENTRE. */
  posB: number;
  /** Silence (secondes, temps de A) avant l'entrée de B — `0` si B entre au premier repère. */
  delayBSec: number;
  /** Correction appliquée à B par rapport à une entrée immédiate à `startBar` (secondes). */
  phaseDeltaSeconds: number;
}

/**
 * Positions de départ des deux platines, mesures de score → mesures de fichier (ALC-303, précisé en
 * ALC-311).
 *
 * ```text
 * posA    = firstBeatA + (startBar − 1) · barSecA
 * barB(s) = sourceStartBar + (s − 1)                    // bar du score → bar du fichier de B
 * startB  = max(startBar, entryBar)                     // premier bar de score OÙ B SONNE
 * posB    = firstBeatB + (barB(startB) − 1) · barSecB    = firstBeatB + (sourceStartBar + startB − 2) · barSecB
 * delayBSec = (startB − startBar) · barSecA             // attente de B, comptée en temps de A
 * ```
 *
 * Le décalage de source est donc **réellement appliqué** : avec `sourceStartBar = 17` et un refrain
 * détecté au bar 33 de B, B démarre 16 mesures plus loin dans son fichier, et son refrain tombe sur
 * celui de A au lieu de jouer l'intro de B sous le refrain de A. Comme le décalage est un nombre
 * ENTIER de mesures de B, les deux grilles restent superposables (les Temps 1 coïncident) : c'est ce
 * que vérifient les tests (`(pos − firstBeat) mod barSec === 0` des deux côtés).
 *
 * `phaseDeltaSeconds` expose l'écart avec une entrée immédiate de B à `startBar` — utile pour
 * diagnostiquer un duo dont les grilles ou les octaves de tempo diffèrent.
 */
export function alignArrangementLaunch(input: PhaseAlignInput): PhaseAlignResult {
  const startBar = Math.max(1, Math.floor(nonNegative(input.startBar) || 1));
  const barSecA = finite(input.barSecA) !== null && input.barSecA > 0 ? input.barSecA : 2;
  const barSecB = finite(input.barSecB) !== null && input.barSecB > 0 ? input.barSecB : barSecA;
  const firstBeatA = nonNegative(input.firstBeatA);
  const firstBeatB = nonNegative(input.firstBeatB);
  const sourceStartBar = Math.max(1, Math.floor(nonNegative(input.sourceStartBar) || 1));
  const entryBar = Math.max(1, Math.floor(nonNegative(input.entryBar) || 1));

  const posA = firstBeatA + (startBar - 1) * barSecA;

  // Premier bar de score où B sonne : jamais avant sa propre entrée dans la partition.
  const startB = Math.max(startBar, entryBar);
  const sourceBarAtEntry = sourceStartBar + (startB - 1);
  const posB = firstBeatB + (sourceBarAtEntry - 1) * barSecB;
  const delayBSec = Number(((startB - startBar) * barSecA).toFixed(6));

  // Référence : B entrant directement au bar `startBar` (aucune attente) — écart = attente.
  const naiveB = firstBeatB + (sourceStartBar + (startBar - 1) - 1) * barSecB;
  const phaseDeltaSeconds = Number((posB - naiveB).toFixed(6));

  return { posA, posB, delayBSec, phaseDeltaSeconds };
}

// ── ALC-352 : rattrapage de phase de l'entrée DIFFÉRÉE de B ─────────────────────────────────────

export interface EntryCatchUpInput {
  /** Position de départ (score → fichier) de la platine qui entre, en secondes. */
  posB: number;
  /** Position de départ de la platine maîtresse A au lancement, en secondes. */
  posA: number;
  /** Position RÉELLE de A (horloge du lecteur) à l'instant où la platine B entre. */
  positionNow: number;
  /** Avance maximale acceptée avant l'entrée (secondes) : attente prévue + une mesure. */
  maxLeadSec: number;
}

/**
 * ALC-352 — POSITION D'ENTRÉE de la platine B quand son entrée est DIFFÉRÉE.
 *
 * L'entrée différée est armée par un `setTimeout` : le minuteur n'est PAS échantillon-précis (5 à
 * 60 ms de jitter mesurés, davantage quand la boucle d'événements est chargée). B était positionnée
 * à `posB` AVANT le lancement puis démarrée telle quelle : tout le retard du minuteur devenait un
 * décalage PERMANENT entre la voix (B) et l'accompagnement (A) — le « flottement » audible du duo.
 *
 * La position d'entrée est donc recalculée en ajoutant à `posB` l'avance RÉELLE de A depuis son
 * propre départ (`positionNow − posA`), bornée par `maxLeadSec` pour qu'une horloge aberrante ne
 * puisse pas projeter B hors de sa fenêtre d'entrée :
 *
 * ```text
 * avance = clamp(positionNow − posA, 0, maxLeadSec)
 * posB'  = posB + avance
 * ```
 *
 * Entrées corrompues (`NaN`, `Infinity`, horloge en arrière) → aucune correction : `posB` tel quel.
 */
export function entryCatchUpPosition(input: EntryCatchUpInput): number {
  const posB = nonNegative(input.posB);
  const posA = nonNegative(input.posA);
  const now = finite(input.positionNow);
  if (now === null) return Number(posB.toFixed(6));
  const cap = finite(input.maxLeadSec);
  const advance = Math.max(0, now - posA);
  const limited = cap !== null && cap >= 0 ? Math.min(advance, cap) : advance;
  const pos = posB + limited;
  return Number.isFinite(pos) ? Number(Math.max(0, pos).toFixed(6)) : Number(posB.toFixed(6));
}

/**
 * Instant (relatif au `play()` simultané) du prochain Temps 1 de la platine, pour une position de
 * départ donnée : `T1 = firstBeatSec − pos`. Deux platines sont calées quand ces valeurs coïncident.
 */
export function nextBeatOneInstant(firstBeatSec: number, positionSeconds: number): number {
  return nonNegative(firstBeatSec) - nonNegative(positionSeconds);
}

// ── ALC-318 : ancrage sur le downbeat RÉEL et Beat Nudge ±1 temps ────────────────────────────────

export interface DownbeatPhaseInput {
  /** Position de lecture courante de la platine A (secondes). */
  positionA: number;
  /** Downbeat RÉEL de A (`firstDownbeatSeconds`, origine de sa mesure 1) — jamais 0 par défaut. */
  firstBeatA: number;
  /** Downbeat RÉEL de B (origine de sa mesure 1). */
  firstBeatB: number;
  /** Durée d'un temps de B à son tempo EFFECTIF (pitch appliqué), en secondes. */
  beatSecB: number;
}

/**
 * ALC-318 — Position de B pour que son Temps 1 tombe PILE sur celui de A.
 *
 * Le raisonnement se fait en **temps écoulés depuis le downbeat réel** de chaque platine :
 * `beats = round((posA − firstBeatA) / beatSecB)` puis `posB = firstBeatB + beats · beatSecB`.
 * Utiliser `0,000 s` comme origine (comportement antérieur) décalait tout le duo du silence
 * d'encodage initial (~60–80 ms) et de l'offset de grille : la voix de B arrivait systématiquement
 * en avance/retard d'une fraction de temps, inaudible pour l'œil mais audible à l'oreille.
 */
export function alignPhaseOnDownbeat(input: DownbeatPhaseInput): number {
  const posA = nonNegative(input.positionA);
  const firstBeatA = nonNegative(input.firstBeatA);
  const firstBeatB = nonNegative(input.firstBeatB);
  const beatSecB = finite(input.beatSecB) !== null && input.beatSecB > 0 ? input.beatSecB : 0.5;
  const elapsed = Math.max(0, posA - firstBeatA);
  const beats = Math.round(elapsed / beatSecB);
  const pos = firstBeatB + beats * beatSecB;
  return Number.isFinite(pos) ? Math.max(0, pos) : firstBeatB;
}

/**
 * ALC-318 — Beat Nudge : décale une position de lecture de `beats` temps (±1, ±2…) au tempo donné,
 * bornée à `[0, durationSeconds]`. Fonction PURE : le store l'applique telle quelle à la platine et
 * au `Player` (seek échantillon-près, transport conservé — aucun son coupé).
 */
export function nudgePhaseSeconds(
  positionSeconds: number,
  beats: number,
  beatSec: number,
  durationSeconds = Number.POSITIVE_INFINITY
): number {
  const pos = nonNegative(positionSeconds);
  const b = finite(beats) ?? 0;
  const bs = finite(beatSec) !== null && beatSec > 0 ? beatSec : 0.5;
  const dur = finite(durationSeconds) !== null && durationSeconds > 0 ? durationSeconds : Number.MAX_SAFE_INTEGER;
  const target = pos + b * bs;
  return Number(Math.max(0, Math.min(dur, target)).toFixed(6));
}

/** Mesure de score atteinte par une position de lecture (1-indexée), jamais < 1. */
export function scoreBarAtPosition(positionSeconds: number, firstBeatSec: number, barSec: number): number {
  const bar = finite(barSec) !== null && barSec > 0 ? barSec : 2;
  const offset = nonNegative(positionSeconds) - nonNegative(firstBeatSec);
  return 1 + Math.floor(Math.max(0, offset) / bar);
}

/**
 * ALC-360 : position FRACTIONNAIRE de la tête sur l'axe de la partition (1-indexée, 1,5 = milieu de la
 * mesure 1). Même origine et même garde-fous que `scoreBarAtPosition`, sans l'arrondi : c'est la loi
 * qui alimente la tête de lecture du Rouleau (`transform: translateX`) — la mesure entière reste
 * `scoreBarAtPosition`, donc le compteur et la tête ne peuvent pas diverger.
 */
export function scorePositionBar(positionSeconds: number, firstBeatSec: number, barSec: number): number {
  const bar = finite(barSec) !== null && barSec > 0 ? barSec : 2;
  const offset = nonNegative(positionSeconds) - nonNegative(firstBeatSec);
  return 1 + Math.max(0, offset) / bar;
}
