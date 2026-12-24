// ALC-XXX : carte énergétique par blocs de mesures — module PUR testable sous `node --test`.
// Aucune dépendance Svelte ni Tauri : le module découpe la piste en tranches de `blockBars`
// mesures (défaut 8), plafonnées à 24 blocs, et rend des niveaux moyens normalisés 0..100 par
// stem (drums / bass / other / vocals), jamais NaN.
//
// Règles :
//   - barSec = (60 / bpm) * 4 ; bpm <= 0 (ou non fini) → 120.
//   - Tranches de `blockBars` mesures (défaut 8) ; PLAFOND 24 blocs.
//   - barStart commence à 1 (barEnd inclusif).
//   - Niveaux = moyenne de l'enveloppe du stem sur la fenêtre du bloc, normalisée 0..100 par stem
//     (le maximum du stem sur la piste vaut 100). Enveloppe absente / vide → 0.
//   - `fallbackEnvelope` sert d'enveloppe de repli pour tout stem sans enveloppe dédiée.
//   - tag déterministe, évalué dans cet ordre de priorité :
//       1. silence       — voix ET instruments bas.
//       2. climax        — bloc d'énergie globale maximale (et non trivialement bas).
//       3. break         — creux marqué (≤ 50 %) juste après un pic (bloc précédent ≥ HIGH).
//       4. intro-calme   — parmi les premiers blocs, encore calme.
//       5. vocal-nu      — voix forte, instruments faibles.
//       6. groove-inst   — instruments seuls (voix faible, instruments présents).
//       7. couplet-vocal — voix plus rythme (voix présente).
//       (repli : couplet-vocal si la voix domine, sinon groove-inst.)

export interface BarEnergyBlock {
  /** Première mesure du bloc (1-indexé). */
  barStart: number;
  /** Dernière mesure du bloc (1-indexé, inclusif). */
  barEnd: number;
  drums: number;
  bass: number;
  other: number;
  vocals: number;
  tag: string;
}

export interface BarEnergyParams {
  bpm: number;
  durationSec: number;
  stemEnvelopes?: {
    vocals?: Float32Array | number[];
    drums?: Float32Array | number[];
    bass?: Float32Array | number[];
    other?: Float32Array | number[];
  };
  fallbackEnvelope?: Float32Array | number[];
  blockBars?: number;
}

export const DEFAULT_BLOCK_BARS = 8;
export const MAX_BLOCKS = 24;
export const DEFAULT_BPM = 120;

// Seuils de classement (échelle 0..100 par stem).
const LOW = 20;
const MID = 40;
const HIGH = 65;
const EPS = 1e-9;
// Nombre de blocs initiaux pouvant recevoir le tag `intro-calme`.
const INTRO_BLOCKS = 2;

type Stem = 'vocals' | 'drums' | 'bass' | 'other';
type Envelope = Float32Array | number[] | undefined;

/** Moyenne d'une enveloppe sur la fenêtre temporelle [startSec, endSec). Jamais NaN. */
function envelopeMean(
  env: Envelope,
  startSec: number,
  endSec: number,
  durationSec: number
): number {
  if (!env || env.length === 0) return 0;
  if (!(durationSec > 0)) return 0;
  const len = env.length;
  let i0 = Math.floor((startSec / durationSec) * len);
  let i1 = Math.floor((endSec / durationSec) * len);
  i0 = Math.max(0, Math.min(len, i0));
  i1 = Math.max(0, Math.min(len, i1));
  if (i1 <= i0) {
    // Fenêtre plus courte qu'un échantillon → on lit l'échantillon le plus proche.
    const idx = Math.min(len - 1, Math.max(0, i0));
    const v = env[idx];
    return Number.isFinite(v) ? v : 0;
  }
  let sum = 0;
  for (let i = i0; i < i1; i++) {
    const v = env[i];
    sum += Number.isFinite(v) ? v : 0;
  }
  return sum / (i1 - i0);
}

/** Normalise une série de moyennes brutes en 0..100 (max du stem → 100). Jamais NaN, toujours entier. */
function normalizeSeries(raw: number[]): number[] {
  let max = 0;
  for (const v of raw) if (Number.isFinite(v) && v > max) max = v;
  if (!(max > 0)) return raw.map(() => 0);
  return raw.map((v) => {
    if (!Number.isFinite(v)) return 0;
    const n = (v / max) * 100;
    // ALC-298 : le backend Rust attend un u8 (`BarEnergyBlock`), un flottant le faisait échouer.
    return Math.round(Math.max(0, Math.min(100, n)));
  });
}

/** Tag déterministe d'un bloc (voir la table de priorité en tête de fichier). */
function classifyBlock(
  levels: { vocals: number; drums: number; bass: number; other: number },
  index: number,
  prevGlobal: number,
  maxGlobal: number
): string {
  const { vocals, drums, bass, other } = levels;
  const instruments = (drums + bass + other) / 3;
  const global = (vocals + drums + bass + other) / 4;

  // 1. silence : voix et instruments bas.
  if (vocals < LOW && instruments < LOW) return 'silence';
  // 2. climax : énergie globale maximale (et non trivialement basse).
  if (global >= HIGH && global >= maxGlobal - EPS) return 'climax';
  // 3. break : creux marqué après un pic.
  if (prevGlobal >= HIGH && global <= prevGlobal * 0.5) return 'break';
  // 4. intro-calme : premiers blocs encore calmes.
  if (index < INTRO_BLOCKS && global < MID) return 'intro-calme';
  // 5. vocal-nu : voix forte, instruments faibles.
  if (vocals >= HIGH && instruments < MID) return 'vocal-nu';
  // 6. groove-inst : instruments seuls.
  if (vocals < MID && instruments >= MID) return 'groove-inst';
  // 7. couplet-vocal : voix plus rythme.
  if (vocals >= MID) return 'couplet-vocal';
  // Repli déterministe.
  return instruments >= MID ? 'groove-inst' : 'couplet-vocal';
}

/**
 * Calcule la carte énergétique d'une piste par blocs de `blockBars` mesures (défaut 8),
 * plafonnée à 24 blocs. Piste vide ou plus courte qu'une mesure → tableau vide.
 */
export function computeBarEnergyMap(params: BarEnergyParams): BarEnergyBlock[] {
  const bpm = Number.isFinite(params.bpm) && params.bpm > 0 ? params.bpm : DEFAULT_BPM;
  const durationSec = params.durationSec;
  if (!Number.isFinite(durationSec) || durationSec <= 0) return [];

  const blockBars =
    Number.isFinite(params.blockBars) && (params.blockBars as number) > 0
      ? Math.floor(params.blockBars as number)
      : DEFAULT_BLOCK_BARS;

  const barSec = (60 / bpm) * 4;
  const totalBars = Math.floor(durationSec / barSec);
  if (totalBars < 1) return [];

  const blockCount = Math.min(MAX_BLOCKS, Math.ceil(totalBars / blockBars));

  const stems: Stem[] = ['vocals', 'drums', 'bass', 'other'];
  const envelopes: Record<Stem, Envelope> = {
    vocals: params.stemEnvelopes?.vocals ?? params.fallbackEnvelope,
    drums: params.stemEnvelopes?.drums ?? params.fallbackEnvelope,
    bass: params.stemEnvelopes?.bass ?? params.fallbackEnvelope,
    other: params.stemEnvelopes?.other ?? params.fallbackEnvelope,
  };

  // Bornes temporelles (et mesures) de chaque bloc.
  const windows: { barStart: number; barEnd: number; startSec: number; endSec: number }[] = [];
  for (let i = 0; i < blockCount; i++) {
    const barStart = Math.max(1, Math.round(i * blockBars + 1));
    const barEnd = Math.max(1, Math.round(Math.min((i + 1) * blockBars, totalBars)));
    windows.push({
      barStart,
      barEnd,
      startSec: (barStart - 1) * barSec,
      endSec: barEnd * barSec,
    });
  }

  // Moyennes brutes par stem puis normalisation 0..100.
  const rawByStem: Record<Stem, number[]> = { vocals: [], drums: [], bass: [], other: [] };
  for (const stem of stems) {
    for (const w of windows) {
      rawByStem[stem].push(envelopeMean(envelopes[stem], w.startSec, w.endSec, durationSec));
    }
  }
  const levelByStem: Record<Stem, number[]> = {
    vocals: normalizeSeries(rawByStem.vocals),
    drums: normalizeSeries(rawByStem.drums),
    bass: normalizeSeries(rawByStem.bass),
    other: normalizeSeries(rawByStem.other),
  };

  // Énergie globale par bloc (pour climax / break).
  const globalEnergy: number[] = [];
  for (let i = 0; i < blockCount; i++) {
    globalEnergy.push(
      (levelByStem.vocals[i] + levelByStem.drums[i] + levelByStem.bass[i] + levelByStem.other[i]) / 4
    );
  }
  let maxGlobal = 0;
  for (const g of globalEnergy) if (g > maxGlobal) maxGlobal = g;

  const blocks: BarEnergyBlock[] = [];
  for (let i = 0; i < blockCount; i++) {
    const levels = {
      vocals: levelByStem.vocals[i],
      drums: levelByStem.drums[i],
      bass: levelByStem.bass[i],
      other: levelByStem.other[i],
    };
    const prevGlobal = i > 0 ? globalEnergy[i - 1] : 0;
    blocks.push({
      barStart: windows[i].barStart,
      barEnd: windows[i].barEnd,
      drums: levels.drums,
      bass: levels.bass,
      other: levels.other,
      vocals: levels.vocals,
      tag: classifyBlock(levels, i, prevGlobal, maxGlobal),
    });
  }

  return blocks;
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-412 — plages chantées réelles (`vocalSpans`), résolution d'UNE mesure.
//
// La carte par blocs de 8 mesures ne dit pas OÙ la voix s'arrête : le Chef d'Orchestre plaçait donc ses
// relais et ses mutes au milieu d'une phrase (« effet guillotine ») et faisait entrer B sur un trou
// vocal de 10 à 15 s. `computeVocalSpans` mesure l'énergie du seul stem `vocals` mesure par mesure et
// rend les intervalles RÉELLEMENT chantés — c'est ce que le prompt reçoit pour placer ses coupures
// ENTRE deux plages, jamais dedans.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════

/** Plage chantée réelle d'une piste — mesures entières 1-indexées, `endBar` inclusif. */
export interface VocalSpan {
  /** Première mesure chantée de la plage (>= 1). */
  startBar: number;
  /** Dernière mesure chantée de la plage (>= startBar). */
  endBar: number;
}

/** Seuil d'activité vocale d'une mesure (échelle 0..100, pic vocal → 100). */
export const VOCAL_ACTIVITY_THRESHOLD = 18;
/** Plafond du nombre de plages transmises au Chef d'Orchestre (compacité du prompt). */
export const MAX_VOCAL_SPANS = 32;
/** Micro-respirations refermées entre deux plages (en mesures). */
export const VOCAL_MICRO_BREATH_BARS = 1;

/**
 * Plages chantées réelles d'une piste, à la résolution d'**une mesure** (`barSec = (60 / bpm) * 4`).
 *
 * - L'énergie du stem `vocals` (`stemEnvelopes.vocals`) est moyennée mesure par mesure puis normalisée
 *   0..100 (pic vocal → 100, jamais NaN) ; une mesure est « chantée » à partir de
 *   [`VOCAL_ACTIVITY_THRESHOLD`] (18/100).
 * - Les mesures chantées contiguës sont regroupées en intervalles, les micro-respirations de
 *   [`VOCAL_MICRO_BREATH_BARS`] mesure(s) ou moins étant refermées (une respiration courte ne coupe pas
 *   une phrase).
 * - `[]` si l'enveloppe `vocals` est absente, vide, de durée nulle ou silencieuse — jamais d'erreur.
 * - Plafonné à [`MAX_VOCAL_SPANS`] plages (les premières, ordre chronologique).
 */
export function computeVocalSpans(params: BarEnergyParams): VocalSpan[] {
  const bpm = Number.isFinite(params.bpm) && params.bpm > 0 ? params.bpm : DEFAULT_BPM;
  const durationSec = params.durationSec;
  if (!Number.isFinite(durationSec) || durationSec <= 0) return [];
  // Seul le stem `vocals` compte : le repli `fallbackEnvelope` (waveform globale) ne dit rien de la voix.
  const env = params.stemEnvelopes?.vocals;
  if (!env || env.length === 0) return [];

  const barSec = (60 / bpm) * 4;
  const totalBars = Math.floor(durationSec / barSec);
  if (totalBars < 1) return [];

  const raw: number[] = [];
  for (let bar = 1; bar <= totalBars; bar++) {
    raw.push(envelopeMean(env, (bar - 1) * barSec, bar * barSec, durationSec));
  }
  const levels = normalizeSeries(raw); // 0..100, entiers, pic → 100
  const sung = levels.map((v) => v >= VOCAL_ACTIVITY_THRESHOLD);
  if (!sung.some(Boolean)) return []; // enveloppe silencieuse

  // Referme les micro-respirations (trou de <= VOCAL_MICRO_BREATH_BARS mesure(s) entre deux plages).
  for (let i = 1; i < sung.length - 1; i++) {
    if (sung[i]) continue;
    let j = i;
    while (j < sung.length && !sung[j]) j++;
    if (sung[i - 1] && j < sung.length && j - i <= VOCAL_MICRO_BREATH_BARS) {
      for (let k = i; k < j; k++) sung[k] = true;
    }
    i = j;
  }

  // Regroupe les mesures chantées contiguës en intervalles 1-indexés.
  const spans: VocalSpan[] = [];
  let start = -1;
  for (let i = 0; i < sung.length; i++) {
    if (sung[i] && start < 0) start = i;
    if (start >= 0 && (!sung[i] || i === sung.length - 1)) {
      const end = sung[i] ? i : i - 1;
      spans.push({ startBar: start + 1, endBar: end + 1 });
      start = -1;
    }
  }

  return spans.slice(0, MAX_VOCAL_SPANS);
}
