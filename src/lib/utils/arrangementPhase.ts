// ALC-303 : calage de PHASE réel au lancement d'une partition IA — logique PURE, testable sous
// `node --test` (même convention que `viewGrid`/`taskProgress` : les runes ne se compilent pas hors
// bundler). Le store `mixer.svelte.ts` délègue ici le calcul des positions de départ.

// ALC-428 : la résolution d'échantillonnage appartient à `rollWaveform` (son propriétaire) — ici on
// l'appelle, on ne la réinvente pas. Dépendance à SENS UNIQUE : arrangementPhase → rollWaveform.
import { sampleBlockWaveform, waveformPointCount, waveformPointsForWindow } from './rollWaveform';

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
/**
 * ALC-391 — mesure de SCORE → mesure de FICHIER, pour une platine donnée.
 *
 * C'est la DEUXIÈME moitié de la loi d'ALC-311 (la première est `alignArrangementLaunch`) :
 *
 * ```text
 * barA(s) = s                              // la platine A est indexée sur le score
 * barB(s) = sourceStartBar + (s − 1)       // la platine B démarre AILLEURS dans son fichier
 * ```
 *
 * Toute vue qui dessine le contenu d'une platine sur une mesure du score doit passer par ici :
 * sinon elle montre un passage du morceau que l'oreille n'entend pas au même instant (le rouleau
 * dessinait la mesure 25 du fichier de B alors que l'audio jouait sa mesure 41).
 */
export function deckBarForScoreBar(scoreBar: number, sourceStartBar?: number | null): number {
  const s = Number.isFinite(scoreBar) ? Math.max(1, Math.floor(scoreBar)) : 1;
  const raw = Number(sourceStartBar);
  const offset = Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : 1;
  return offset + s - 1;
}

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

/* ══ ALC-425 — PARITÉ TEMPORELLE DU ROULEAU (une seule arithmétique, deux platines) ═══════════════════
   Le rouleau, la couche « Phrase & Souffle » et le lecteur de stems doivent partager EXACTEMENT la même
   base de temps : la mesure de score vaut `secPerBarMaster(masterBpm)` en temps RÉEL, et `× rate(platine)`
   en temps de FICHIER — `rate` étant le ratio RÉELLEMENT appliqué au média (`normalizePlaybackRate` du
   pitch, octave ×2 / ÷2 et bornes comprises). Chaque platine a donc SES secondes par mesure de fichier :
   utiliser celles de la platine A pour convertir la position de B décale la voix B par rapport à sa courbe
   et à la grille. Ces quatre lois sont l'aller, le retour et l'écart — testables sans DOM.               */

/** Secondes de FICHIER par mesure de score pour une platine (loi de `barToSourceSeconds`). */
export function deckFileBarSeconds(masterBpm: number, playbackRate: number): number {
  const bpm = finite(masterBpm) !== null && masterBpm! > 0 ? masterBpm : 120;
  const rate = finite(playbackRate) !== null && playbackRate! > 0 ? playbackRate : 1;
  return (60 / bpm) * 4 * rate;
}

/**
 * Position (mesure de score) d'une position de FICHIER — l'INVERSE EXACT de `barToSourceSeconds`, à
 * condition d'employer les secondes par mesure de la MÊME platine.
 */
export function deckScoreBarAtSourceSeconds(
  positionSeconds: number,
  anchorSec: number,
  fileBarSeconds: number
): number {
  return scorePositionBar(positionSeconds, anchorSec, fileBarSeconds);
}

/**
 * Ancre (position de FICHIER de la mesure 1 du score) d'une platine, à partir d'une position connue :
 * l'ancre et la conversion DOIVENT employer les mêmes secondes par mesure, sinon le morceau dérive de
 * `(rate_mesuré / rate_supposé − 1)` mesure par mesure.
 */
export function deckSourceAnchorForBar(
  sourceSecAtBar: number,
  scoreBar: number,
  fileBarSeconds: number
): number {
  const pos = finite(sourceSecAtBar) ?? 0;
  const bar = finite(scoreBar) !== null && scoreBar! >= 1 ? scoreBar! : 1;
  const barSec = finite(fileBarSeconds) !== null && fileBarSeconds! > 0 ? fileBarSeconds! : 2;
  return pos - (bar - 1) * barSec;
}

/** Écart signé (ms) entre le temps attendu et le temps réellement lu — le cœur de la trace de calage. */
export function clockDeltaMs(expectedSec: number, actualSec: number): number {
  const expected = finite(expectedSec) ?? 0;
  const actual = finite(actualSec) ?? 0;
  return Math.round((actual - expected) * 1000);
}

export interface ClockTraceInput {
  /** Mesure de score du point de contrôle (entrée, milieu, sortie de bloc). */
  bar: number;
  /** Platine mesurée. */
  deck: string;
  /** Temps de FICHIER attendu, en secondes (`barToSourceSeconds`). */
  expectedSec: number;
  /** Position réellement lue sur le média, en secondes. */
  actualSec: number;
  /** Cause de la mesure (« entrée », « milieu », « sortie », « seek »…). */
  cause: string;
}

/**
 * Trace compacte de calage — une ligne, sans secret ni état de session : mesure, platine, temps attendu,
 * temps réel, écart en ms. Elle se lit dans la console Tauri, invisible pour l'utilisateur, et n'est
 * émise que par les points de contrôle demandés (entrée / milieu / sortie), jamais par trame.
 */
export function clockTraceLine(input: ClockTraceInput): string {
  const f = (v: number) => (Number.isFinite(v) ? v.toFixed(3) : 'null');
  const delta = clockDeltaMs(input.expectedSec, input.actualSec);
  return (
    `[ROLL-CLOCK-TRACE] cause=${input.cause} deck=${input.deck} bar=M${Math.max(1, Math.round(input.bar))} ` +
    `expectedTimeSec=${f(input.expectedSec)} actualTimeSec=${f(input.actualSec)} deltaMs=${delta}`
  );
}

/** Au-delà de cet écart (ms) entre l'horloge du rouleau et le média, la ligne de calage est signalée. */
export const CLOCK_TRACE_WARN_MS = 60;

/**
 * ALC-428 — LOI UNIQUE DE LECTURE D'UNE ENVELOPPE (rouleau, couche Phrase & Souffle, bande supérieure,
 * boucle de suivi).
 *
 * Avant : chaque consommateur reconstruisait sa fenêtre (`sourceStartBar`, ancre, ratio, nombre de
 * points) — trois reconstructions d'une même horloge, donc trois occasions de diverger dès qu'on
 * franchit une frontière de bloc. Ici, UNE seule lecture : la platine, la mesure de partition et la
 * largeur disponible entrent, la fenêtre du FICHIER et la résolution sortent. Aucun appelant ne
 * recalcule ni l'ancre ni le ratio.
 */
export interface ScoreWaveReadout {
  /** Ancre réelle du fichier pour la mesure 1 de la partition (coups de la platine). */
  anchorSec: number;
  masterBpm: number;
  playbackRate: number;
  /** Décalage de la source de la platine B (mesure de la partition lue à son entrée). */
  sourceStartBar: number;
  nativeDurationSeconds: number;
  startBar: number;
  endBar: number;
  sampleCount: number;
}

/**
 * ALC-429 — IDENTITÉ D'UNE PARTITION pour le cache d'échantillonnage. Une partition `MashupArrangementScore`
 * ne porte pas d'identifiant : on en dérive un des seules valeurs qui changent quand la partition change
 * (nombre de repères, première et dernière mesure, décalage de source, tempo maître). Deux partitions
 * différentes ne peuvent pas partager cette clé par accident.
 */
export function scoreIdentity(
  score: { timeline?: readonly { bar: number }[]; deckB?: { sourceStartBar?: number; entryBar?: number }; masterBpm?: number | null } | null | undefined
): string {
  if (!score || !Array.isArray(score.timeline) || !score.timeline.length) return 'none';
  const bars = score.timeline.map((c) => (Number.isFinite(c.bar) ? Math.round(c.bar) : 0));
  const first = Math.min(...bars);
  const last = Math.max(...bars);
  const src = Number.isFinite(score.deckB?.sourceStartBar ?? NaN) ? Math.round(score.deckB!.sourceStartBar as number) : 1;
  const entry = Number.isFinite(score.deckB?.entryBar ?? NaN) ? Math.round(score.deckB!.entryBar as number) : 1;
  const bpm = Number.isFinite(score.masterBpm ?? NaN) ? Number((score.masterBpm as number).toFixed(2)) : 0;
  return `t${bars.length}-${first}-${last}-s${src}-e${entry}-b${bpm}`;
}

/**
 * Résolution d'échantillonnage : une seule loi pour toutes les couches (jamais deux grilles).
 * ALC-429 : `lite` (lecture en cours) divise la résolution par deux — la silhouette reste lisible, le
 * thread UI/GPU relâche la moitié des points, et le cache garde les deux résolutions distinctes.
 */
export function waveformSampleCount(bars: number, widthPx?: number, binsInWindow?: number, lite = false): number {
  const b = Number.isFinite(bars) ? Math.max(1, bars) : 1;
  const byWidth = Number.isFinite(widthPx ?? NaN) && (widthPx as number) > 0 ? waveformPointCount(widthPx as number) : 0;
  const base = byWidth > 0 ? byWidth : Math.round(b * 6);
  const wanted = lite ? Math.max(2, Math.round(base / 2)) : base;
  // ALC-392/428 : jamais plus de points que de bins réellement couverts par le bloc.
  return Number.isFinite(binsInWindow ?? NaN)
    ? waveformPointsForWindow(wanted, binsInWindow as number)
    : Math.max(16, Math.min(240, wanted));
}

export function scoreWaveReadout(input: {
  deck: 'A' | 'B';
  scoreBar: number;
  bars: number;
  sourceStartBar?: number | null;
  clock: { masterBpm: number; playbackRate: number; downbeatSeconds: number } | null | undefined;
  nativeDurationSeconds: number;
  widthPx?: number;
  /** Longueur de l'enveloppe lue : borne la résolution au nombre de bins réellement couverts. */
  envelopeLength?: number;
  /** ALC-429 : rendu allégé pendant la lecture (résolution réduite, mêmes fenêtres). */
  lite?: boolean;
}): ScoreWaveReadout | null {
  const clock = input.clock;
  if (!clock || !(input.nativeDurationSeconds > 0)) return null;
  const bars = Number.isFinite(input.bars) ? Math.max(1, input.bars) : 1;
  const scoreBar = Number.isFinite(input.scoreBar) ? Math.max(1, input.scoreBar) : 1;
  const sourceStartBar =
    input.deck === 'B' && Number.isFinite(input.sourceStartBar ?? NaN)
      ? Math.max(1, Math.floor(input.sourceStartBar as number))
      : 1;
  const startBar = deckBarForScoreBar(scoreBar, sourceStartBar);
  // Durée RÉELLE d'une mesure de partition dans le FICHIER (tempo maître × ratio de lecture appliqué).
  const barSecFile = (60 / Math.max(1, clock.masterBpm)) * 4 * Math.max(0.1, clock.playbackRate);
  const len = Number.isFinite(input.envelopeLength ?? NaN) ? Math.max(0, input.envelopeLength as number) : 0;
  const binsInWindow = len > 0 ? Math.max(1, ((bars * barSecFile) / input.nativeDurationSeconds) * len) : undefined;
  return {
    anchorSec: clock.downbeatSeconds,
    masterBpm: clock.masterBpm,
    playbackRate: clock.playbackRate,
    sourceStartBar,
    nativeDurationSeconds: input.nativeDurationSeconds,
    startBar,
    endBar: startBar + bars,
    sampleCount: waveformSampleCount(bars, input.widthPx, binsInWindow, input.lite === true),
  };
}

/**
 * Échantillonne une enveloppe À PARTIR du relevé : les six paramètres de fenêtre viennent tous de lui,
 * donc la bande supérieure, la couche Phrase & Souffle et les travées lisent LA MÊME portion du fichier
 * avec la MÊME résolution — aucune divergence possible à une frontière de bloc.
 */
export function sampleReadoutWindow(readout: ScoreWaveReadout, envelope: ArrayLike<number>): number[] {
  return sampleBlockWaveform({
    startBar: readout.startBar,
    endBar: readout.endBar,
    sampleCount: readout.sampleCount,
    envelope,
    nativeDurationSeconds: readout.nativeDurationSeconds,
    anchorSec: readout.anchorSec,
    masterBpm: readout.masterBpm,
    effectivePlaybackRate: readout.playbackRate,
  });
}

