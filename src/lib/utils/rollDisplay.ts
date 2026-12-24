// ALC-314 : affichage HUMAIN du Rouleau de Partition — module PUR, testable sous `node --test`.
//
// Le Rouleau parlait en sigles (`V`, `B`, `Bs`, `I`) : illisible pour un DJ amateur. On y écrit
// désormais des lignes de rôle (« Batterie + Basse + Instru », « Voix B », « Instru filtrée (LPF) »)
// et une phrase de conduite (« Maintenant : … • À M9 : … »), sans jamais exiger de survol souris.
//
// Tout est calculé ici sur des NOMBRES (durée, tempo, octave de grille) : ni store, ni runes, donc
// directement testable — les composants ne font que lire `mixerStore` et déléguer le formatage.

// ALC-356 : identité des registres (libellés, glyphes, accents) — une seule table pour tout le pupitre.
import { STEM_CONFIG } from '$lib/utils/stemIcons';

export type RollDeck = 'A' | 'B';

/**
 * ALC-347 : durée nominale d'un bloc, quand la partition ne dit pas où elle s'arrête (dernier repère
 * « fin ouverte »). Même valeur que l'éditeur de partition : les deux vues annoncent la même chose.
 */
export const ROLL_NOMINAL_CHAPTER_BARS = 8;

/**
 * ALC-430 (lot 2) — DURÉE DU DERNIER CHAPITRE. Le dernier repère n'est PAS suivi d'un autre : lui donner
 * la durée nominale d'un chapitre (8 mesures) coupait l'axe AVANT la fin réelle de la partition — la
 * mesure s'arrêtait à `M58` alors que l'audio continuait. On lui accorde le temps qu'il peut réellement
 * tenir, borné par deux choses mesurables : la durée EFFECTIVE des platines (`totalBars`, déjà passé par
 * les appelants) et ce plafond — au-delà, une partition n'est plus une partition mais un remplissage.
 */
export const ROLL_LAST_CHAPTER_SPAN_BARS = 32;

/** Durée réelle d'un dernier chapitre : ni la nominale (trop courte), ni le morceau entier (trop long). */
export function lastChapterSpanBars(totalBars: number, bar: number, cap = ROLL_LAST_CHAPTER_SPAN_BARS): number {
  const capBars = Number.isFinite(cap) && cap >= 1 ? Math.round(cap) : ROLL_LAST_CHAPTER_SPAN_BARS;
  const total = Number.isFinite(totalBars) && totalBars >= 1 ? Math.floor(totalBars) : null;
  const from = Number.isFinite(bar) && bar >= 1 ? Math.floor(bar) : 1;
  const untilEnd = total === null ? capBars : Math.max(1, total - from + 1);
  return Math.max(1, Math.min(capBars, untilEnd));
}

/** Libellés humains des stems HTDemucs (vocabulaire DJ, pas d'abréviation).
 *  ALC-356 : table dérivée de `stemIcons.ts` (une seule source d'identité et de libellés). */
export const STEM_LABELS: Record<string, string> = STEM_CONFIG.reduce(
  (acc, c) => ({ ...acc, [c.stem]: c.roleLabel }),
  {} as Record<string, string>
);

/**
 * ALC-347 (suite) : largeur en px d'un caractère du repère `M{bar}` tel que rendu dans le Rouleau
 * (monospace 700, 10 px, letter-spacing 0.06em ≈ 0,61 em par caractère) — mesurée sur l'app réelle.
 */
export const ROLL_BAR_CHAR_PX = 6.1;

/** Plancher de lisibilité du repère replié : en dessous, on masque le repère plutôt que de le tasser. */
export const ROLL_BAR_MIN_FONT_PX = 7;

/** Taille de base du repère de mesure (`M{bar}`), en px. */
export const ROLL_BAR_BASE_FONT_PX = 10;

/** Largeur prélevée par le bloc AVANT son contenu : padding 1px 2px + bordure gauche 1px. */
export const ROLL_CHAPTER_CHROME_PX = 5;

/** Mode d'affichage du repère de mesure d'un bloc, selon sa largeur RÉELLE à l'écran. */
export type ChapterBarMode = 'full' | 'digits' | 'hidden';

export interface ChapterBarLabel {
  mode: ChapterBarMode;
  /** Texte affiché : `M11` (full), `11` (digits) ou vide (hidden). */
  text: string;
  /** Taille de police à appliquer (`10` px en mode complet, réduite pour faire tenir les chiffres). */
  fontPx: number;
}

/**
 * ALC-347 (suite) : le repère `M{bar}` ne tient pas dans un bloc de 1–2 mesures à l'échelle d'une
 * partition entière (≈ 7,6 px par mesure pour 107 mesures sur 818 px). Le bloc le COUPAIT (overflow
 * hidden) et affichait un numéro AMPUTÉ (« M11 » → « M1 »), indiscernable de la mesure 1. Trois modes :
 * - `full`   : `M{bar}` tient à 10 px → repère complet (avec libellé court et tour de parole) ;
 * - `digits` : trop étroit pour le « M » mais les chiffres tiennent en réduisant un peu la police
 *   (bornée au plancher `ROLL_BAR_MIN_FONT_PX`) → « 11 » ;
 * - `hidden` : même les chiffres ne tiennent pas (bloc ≈ 1 mesure) → aucun repère (libellé entier et
 *   bornes toujours dans l'infobulle du bloc). Dans tous les cas : jamais un numéro amputé.
 */
export function chapterBarLabel(
  blockPx: number,
  bar: number,
  options: { charPx?: number; chromePx?: number; minFontPx?: number; baseFontPx?: number } = {}
): ChapterBarLabel {
  const charPx = Number.isFinite(options.charPx) && (options.charPx as number) > 0 ? (options.charPx as number) : ROLL_BAR_CHAR_PX;
  const chrome = Number.isFinite(options.chromePx) && (options.chromePx as number) >= 0 ? (options.chromePx as number) : ROLL_CHAPTER_CHROME_PX;
  const minFont = Number.isFinite(options.minFontPx) && (options.minFontPx as number) > 0 ? (options.minFontPx as number) : ROLL_BAR_MIN_FONT_PX;
  const baseFont = Number.isFinite(options.baseFontPx) && (options.baseFontPx as number) > 0 ? (options.baseFontPx as number) : ROLL_BAR_BASE_FONT_PX;
  const digits = String(Math.max(1, Math.floor(Number.isFinite(bar) ? bar : 1))).length;
  const content = Math.max(0, (Number.isFinite(blockPx) && blockPx > 0 ? blockPx : 0) - chrome);
  if (content >= (digits + 1) * charPx) {
    return { mode: 'full', text: `M${Math.max(1, Math.floor(bar))}`, fontPx: baseFont };
  }
  const minChar = (charPx * minFont) / baseFont;
  if (content >= digits * minChar) {
    const fitted = (baseFont * content) / (digits * charPx);
    const fontPx = Math.round(Math.max(minFont, Math.min(baseFont, fitted)) * 10) / 10;
    return { mode: 'digits', text: String(Math.max(1, Math.floor(bar))), fontPx };
  }
  return { mode: 'hidden', text: '', fontPx: baseFont };
}

/** Ordre d'énonciation stable : du bas du spectre vers le haut, voix en tête si elle existe. */
const STEM_ORDER = ['vocals', 'drums', 'bass', 'other'] as const;

/**
 * ALC-334 : libellé de la VOIX **explicite par platine** — `Voix A` / `Voix B`. Auparavant la platine
 * A rendait un « Voix » nu tandis que la B disait « Voix B » : le Rouleau ne pouvait donc jamais
 * afficher deux côtés distincts, et une alternance A ↔ B restait illisible (l'utilisateur ne voyait
 * que « Voix B », répété sur toutes les sections où la voix de B chante).
 */
export function voiceLabelFor(deck: RollDeck): string {
  return deck === 'B' ? 'Voix B' : 'Voix A';
}

/**
 * ALC-334 : libellés des TOURS DE PAROLE affichés sur le Rouleau — la respiration est nommée
 * explicitement (`Respiration`), jamais un tiret ambigu.
 */
export const VOICE_TURN_LABELS = {
  vocalA: 'Voix A',
  vocalB: 'Voix B',
  breath: 'Respiration',
} as const;

/** Fenêtre minimale d'un plan d'alternance (structure commune avec `CallResponsePlan`). */
export interface VoiceTurnWindow {
  speaker: 'A' | 'B';
  kind: 'vocal' | 'breath';
  startBar: number;
  endBar: number;
}

/**
 * ALC-334 — tour de parole À UNE MESURE donnée, tel que le Rouleau doit l'afficher : `Voix A`,
 * `Voix B` ou `Respiration`, `null` hors du plan. Lit le MÊME plan que l'audio exécute
 * (`vocalCallResponsePlan`, cf. ALC-330/331) : l'indicateur ne peut pas diverger de la lecture.
 */
export function voiceTurnLabelAtBar(
  plan: { windows: VoiceTurnWindow[] } | null | undefined,
  bar: number
): string | null {
  if (!plan || !plan.windows.length) return null;
  const b = Number.isFinite(bar) ? Math.max(1, Math.round(bar)) : 1;
  const w = plan.windows.find((x) => b >= x.startBar && b < x.endBar) ?? null;
  if (!w) return null;
  if (w.kind === 'breath') return VOICE_TURN_LABELS.breath;
  return w.speaker === 'B' ? VOICE_TURN_LABELS.vocalB : VOICE_TURN_LABELS.vocalA;
}

/**
 * ALC-334 — enchaînement lisible de l'alternance (`Voix A M1 · Respiration M9 · Voix B M17 …`),
 * borné à `max` tours : sert de résumé AU SURVOL (aucune hauteur ajoutée à la mise en page).
 */
export function alternationSummary(
  plan: { windows: VoiceTurnWindow[] } | null | undefined,
  max = 6
): string | null {
  if (!plan || !plan.windows.length) return null;
  const n = Math.max(1, Math.round(max));
  const parts = plan.windows.slice(0, n).map((w) => {
    const label = w.kind === 'breath' ? VOICE_TURN_LABELS.breath : w.speaker === 'B' ? VOICE_TURN_LABELS.vocalB : VOICE_TURN_LABELS.vocalA;
    return `${label} M${w.startBar}`;
  });
  return parts.join(' · ') + (plan.windows.length > n ? ' …' : '');
}

export interface StemsSummaryOptions {
  /** Platine concernée : sur B, la voix est annoncée « Voix B » (l'auditeur entend deux voix). */
  deck?: RollDeck;
  /** Filtre programmé par le Chef IA sur cette platine — annoté en fin de ligne. */
  filter?: 'none' | 'lpf' | 'hpf' | null;
  /** Libellé d'une platine muette (A : « Silence », B : « — »). */
  emptyLabel?: string;
}

/**
 * ALC-314 : ligne de rôle d'une platine.
 * - `['drums','bass','other']` → `'Batterie + Basse + Instru'`
 * - `['vocals']`              → `'Voix'`   (`['vocals']` sur B → `'Voix B'`)
 * - `['other']`               → `'Instru seule'`
 * - `['other']` + LPF         → `'Instru filtrée (LPF)'`
 * - `[]`                      → `'—'` (ou `emptyLabel` : `'Silence'` pour A)
 */
export function formatDeckStemsSummary(
  stems: readonly string[] | null | undefined,
  options: StemsSummaryOptions = {}
): string {
  const deck: RollDeck = options.deck ?? 'A';
  const known = STEM_ORDER.filter((s) => (stems ?? []).includes(s));
  const empty = options.emptyLabel ?? '—';
  if (!known.length) return empty;

  const onlyInstru = known.length === 1 && known[0] === 'other';
  const filter = options.filter && options.filter !== 'none' ? options.filter.toUpperCase() : null;

  if (onlyInstru && filter) return `Instru ${deck === 'A' ? 'filtrée' : 'filtré'} (${filter})`;
  if (onlyInstru) return deck === 'A' ? 'Instru seule' : 'Instru';

  const parts = known.map((s) => (s === 'vocals' ? voiceLabelFor(deck) : STEM_LABELS[s] ?? s));
  const core = parts.join(' + ');
  return filter ? `${core} (${filter})` : core;
}

/**
 * ALC-314 : phrase de conduite affichée EN PERMANENCE dans le sous-en-tête du Rouleau.
 * `formatRollCommentary('Intro instrumentale A', 1, 'Entrée Voix B', 9)`
 *   → `'Maintenant : Intro instrumentale A • À M9 : Entrée Voix B'`
 * Sans section suivante : `• Dernière section`. Sans libellé : repli sur le numéro de mesure.
 */
export function formatRollCommentary(
  currentLabel: string | null | undefined,
  currentBar: number,
  nextLabel: string | null | undefined,
  nextBar: number | null | undefined
): string {
  const bar = Number.isFinite(currentBar) && currentBar > 0 ? Math.round(currentBar) : 1;
  const title = currentLabel?.trim() ? currentLabel.trim() : `M${bar}`;
  const now = `Maintenant : ${title}`;
  if (nextLabel?.trim() && Number.isFinite(nextBar) && (nextBar ?? 0) > 0) {
    return `${now} • À M${Math.round(nextBar as number)} : ${nextLabel.trim()}`;
  }
  return `${now} • Dernière section`;
}

/** Durée d'un temps (secondes) : `60 / BPM`, octave de grille incluse, bornée au cas dégénéré. */
export function beatSecOf(bpm: number, gridOctave = 1): number {
  const b = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  const g = Number.isFinite(gridOctave) && gridOctave > 0 ? gridOctave : 1;
  const v = 60 / (b * g);
  return v > 0 && Number.isFinite(v) ? v : 0.5;
}

/** Mesures réellement lisibles sur une platine (durée / 4 temps). */
export function deckBarsOf(durationSeconds: number, beatSec: number): number {
  const d = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
  const bs = Number.isFinite(beatSec) && beatSec > 0 ? beatSec : 0.5;
  return Math.max(1, Math.floor(d / (4 * bs)));
}

/**
 * ALC-307/314/349 : échelle horizontale du Rouleau, partagée avec le bandeau d'action du Beatgrid —
 * le même compteur `M<n> / M<axe>` des deux côtés, jamais deux calculs divergents.
 *
 * Sans partition : panoramique complète du morceau. Avec une partition ACTIVE : l'axe est **sa propre
 * étendue** (`lastChapterEnd`) — aucun rembourrage, sinon la partition se tasserait dans une fraction
 * de la largeur et laisserait une zone vide artificielle à droite (constaté : 7 blocs finissant à M56
 * affichés sur un axe de 96 mesures, soit 42 % de largeur perdue). La largeur des platines ne sert plus
 * qu'au repli quand la timeline ne porte AUCUN repère exploitable (`lastChapterEnd <= 1`), et le morceau
 * reste la borne haute absolue.
 */
export function axisBarsForScore(opts: {
  lastChapterEnd: number;
  barsA: number;
  barsB: number;
  totalBars: number;
  hasScore: boolean;
}): number {
  const total = Math.max(1, Math.round(opts.totalBars || 1));
  if (!opts.hasScore) return total;
  const last = Math.max(1, Math.round(opts.lastChapterEnd || 1));
  const usable = Math.min(Math.max(1, opts.barsA || 1), Math.max(1, opts.barsB || 1));
  // Timeline exploitable : l'axe EST l'étendue de la partition (jamais un plancher inventé).
  if (last > 1) return Math.max(1, Math.min(total, last));
  // Timeline sans repère (`lastChapterEnd <= 1`) : repli sur la plus courte des deux platines.
  return Math.max(1, Math.min(total, usable));
}

/* ────────────────────────────────────────────────────────────────────────────────────────────────
   ALC-347 — cohérence Rouleau ↔ partition JSON.
   Le Rouleau affichait un dernier bloc étalé jusqu'à la fin du MORCEAU (durée inventée, parfois
   `M144+` sur un Extended Mix) et un tour de parole lu dans le plan d'alternance AUDIO, qui pouvait
   annoncer « Voix B » sur un repère où `deckB` est vide. Ces lois lisent la seule source de vérité :
   les repères `score.timeline`, leurs stems `vocals`, et une durée FINIE pour le dernier bloc.
   ──────────────────────────────────────────────────────────────────────────────────────────────── */

/** Repère minimal attendu d'une partition (`MashupArrangementScore.timeline[i]`). */
export interface RollCueLike {
  bar: number;
  label?: string | null;
  deckA?: readonly string[] | null;
  deckB?: readonly string[] | null;
  filterA?: { type?: string; freqHz?: number } | null;
  filterB?: { type?: string; freqHz?: number } | null;
}

/**
 * ALC-347 : rôle de VOIX d'un repère, lu sur les stems RÉELLEMENT présents dans ce repère :
 * `Voix A` / `Voix B` / `Voix A + B` (les deux chantent), `Respiration` (aucune voix mais un socle
 * instrumental joue), `Silence` (les deux platines sont coupées). Jamais un rôle déduit d'ailleurs :
 * un repère où `deckB` est `[]` ne peut pas annoncer `Voix B`.
 */
export function cueVoiceTurnLabel(
  deckA: readonly string[] | null | undefined,
  deckB: readonly string[] | null | undefined
): string | null {
  const a = deckA ?? [];
  const b = deckB ?? [];
  const va = a.includes('vocals');
  const vb = b.includes('vocals');
  if (va && vb) return 'Voix A + B';
  if (va) return voiceLabelFor('A');
  if (vb) return voiceLabelFor('B');
  if (a.length || b.length) return VOICE_TURN_LABELS.breath;
  return 'Silence';
}

/**
 * ALC-347 : libellé COURT et lisible d'un chapitre. Le Rouleau affichait `M1 • I_` : un mot coupé au
 * milieu par l'ellipse CSS. On tronque ici, proprement, sur une frontière de mot, et le libellé
 * complet reste disponible dans l'infobulle (`title`). Un libellé déjà court est rendu tel quel.
 */
export function shortChapterLabel(label: string | null | undefined, maxChars = 18): string | null {
  const raw = (label ?? '').trim().replace(/\s+/g, ' ');
  if (!raw) return null;
  const max = Number.isFinite(maxChars) && maxChars >= 4 ? Math.floor(maxChars) : 18;
  if (raw.length <= max) return raw;
  const cut = raw.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace >= Math.max(4, Math.floor(max / 2)) ? cut.slice(0, lastSpace) : cut;
  return `${head.trimEnd()}…`;
}

/**
 * ALC-347 : durée nominale d'un bloc « fin ouverte » — la durée TYPIQUE des blocs qui précèdent
 * (médiane), de sorte qu'un dernier bloc de 4 mesures en reçoive 4, et qu'un long bloc final ne
 * s'étale jamais jusqu'à la fin du morceau. Aucune durée connue → valeur de repli, bornée ≥ 1.
 */
export function nominalChapterBars(
  durations: readonly number[],
  fallback = ROLL_NOMINAL_CHAPTER_BARS
): number {
  const clean = durations.filter((d) => Number.isFinite(d) && d >= 1).map((d) => Math.round(d));
  if (!clean.length) {
    const f = Number.isFinite(fallback) && fallback >= 1 ? Math.round(fallback) : ROLL_NOMINAL_CHAPTER_BARS;
    return Math.max(1, f);
  }
  const sorted = [...clean].sort((a, b) => a - b);
  return Math.max(1, sorted[Math.floor(sorted.length / 2)]);
}

export interface ScoreChapterBound {
  /** Mesure de début du repère (toujours ≥ 1, entiers, ordre croissant, une seule entrée par mesure). */
  bar: number;
  /** Dernière mesure du bloc (≥ `bar`). Le dernier bloc est borné, jamais étalé au morceau entier. */
  endBar: number;
  /** Durée du bloc en mesures (`endBar − bar + 1`). */
  bars: number;
  /** Dernier repère de la partition : sa fin n'est pas connue, elle est NOMINALe (dite « fin ouverte »). */
  last: boolean;
  label: string | null;
  turn: string | null;
  /** ALC-348 : stems de la platine A du repère (fusionnés si la mesure est répétée dans le JSON). */
  stemsA: string[];
  /** ALC-348 : stems de la platine B du repère (fusionnés si la mesure est répétée dans le JSON). */
  stemsB: string[];
  /** Filtre de la platine A (`none` par défaut) — le dernier filtre NON neutre gagne à la fusion. */
  filterA: RollFilterType;
  /** Fréquence du filtre A en Hz (`0` quand aucun filtre) — sert à la pastille « HPF 280 ». */
  filterAFreqHz: number;
  /** Filtre de la platine B (`none` par défaut). */
  filterB: RollFilterType;
  /** Fréquence du filtre B en Hz (`0` quand aucun filtre). */
  filterBFreqHz: number;
}

/** Filtre programmé sur un repère, tel que le Rouleau l'annote. */
export type RollFilterType = 'none' | 'lpf' | 'hpf';

/** Filtre lu sur un repère `MashupArrangementScore` : un type inconnu vaut « aucun filtre ». */
function rollFilterOf(f?: { type?: string } | null): RollFilterType {
  return f?.type === 'lpf' || f?.type === 'hpf' ? f.type : 'none';
}

/** Fréquence d'un filtre de repère, bornée à 0 quand elle est absente ou absurde. */
function rollFilterFreqHz(f?: { freqHz?: number } | null): number {
  const hz = Number(f?.freqHz);
  return Number.isFinite(hz) && hz > 0 ? hz : 0;
}

/** Union ordonnée de deux listes de stems (aucun stem écrit ne disparaît à la fusion). */
function unionStems(a?: readonly string[] | null, b?: readonly string[] | null): string[] {
  const out: string[] = [];
  for (const s of [...(a ?? []), ...(b ?? [])]) if (s && !out.includes(s)) out.push(s);
  return out;
}

/**
 * ALC-347 : bornes des blocs du Rouleau, calculées sur les SEULS repères de la partition.
 * - une mesure = un bloc (les repères dupliqués sur la même mesure sont fusionnés, le premier gagne) ;
 * - un bloc va jusqu'à la mesure précédant le repère suivant (`nextCue.bar − 1`) ;
 * - le DERNIER bloc reçoit une durée finie (durée typique des blocs précédents) au lieu de courir
 *   jusqu'à la fin du morceau — c'est l'étalement `M144+`+tail de morceau qui était trompeur.
 */
export function scoreChapterBounds(
  cues: readonly RollCueLike[] | null | undefined,
  options: { totalBars?: number; nominalBars?: number; lastSpanBars?: number } = {}
): ScoreChapterBound[] {
  const raw = (cues ?? [])
    .filter((c) => c && Number.isFinite(c.bar))
    .map((c) => ({ ...c, bar: Math.max(1, Math.floor(c.bar)) }))
    .sort((a, b) => a.bar - b.bar);
  if (!raw.length) return [];

  // ALC-348 : une mesure répétée dans le JSON ne fait JAMAIS disparaître un stem écrit — les deux
  // entrées sont FUSIONNÉES (union des stems par platine, premier libellé non vide, dernier filtre non
  // neutre). Avant, la première entrée gagnait et la voix écrite dans la seconde était perdue.
  const byBar = new Map<number, RollCueLike>();
  for (const c of raw) {
    const prev = byBar.get(c.bar);
    if (!prev) {
      byBar.set(c.bar, c);
      continue;
    }
    byBar.set(c.bar, {
      bar: c.bar,
      label: (prev.label ?? '').trim() ? prev.label : c.label,
      deckA: unionStems(prev.deckA, c.deckA),
      deckB: unionStems(prev.deckB, c.deckB),
      filterA: rollFilterOf(prev.filterA) !== 'none' ? prev.filterA : c.filterA,
      filterB: rollFilterOf(prev.filterB) !== 'none' ? prev.filterB : c.filterB,
    });
  }
  const list = [...byBar.entries()].sort((a, b) => a[0] - b[0]).map(([bar, c]) => ({ bar, cue: c }));

  const durations: number[] = [];
  const out: ScoreChapterBound[] = [];
  list.forEach(({ bar, cue }, i) => {
    const next = list[i + 1];
    const nominal = nominalChapterBars(durations, options.nominalBars ?? ROLL_NOMINAL_CHAPTER_BARS);
    // ALC-430 (lot 2) : le DERNIER repère peut tenir la durée RÉELLE de la fin de partition
    // (`lastSpanBars`, bornée par la durée effective) au lieu de la nominale d'un chapitre — c'est
    // l'appelant qui l'active, la valeur par défaut reste la nominale (aucune garde déplacée).
    const endBar = next
      ? Math.max(bar, next.bar - 1)
      : bar +
        (options.lastSpanBars === undefined
          ? nominal - 1
          : lastChapterSpanBars(options.totalBars ?? Number.POSITIVE_INFINITY, bar, options.lastSpanBars) - 1);
    const bars = Math.max(1, endBar - bar + 1);
    durations.push(bars);
    const stemsA = unionStems(cue.deckA);
    const stemsB = unionStems(cue.deckB);
    out.push({
      bar,
      endBar,
      bars,
      last: !next,
      label: (cue.label ?? '').trim() || null,
      turn: cueVoiceTurnLabel(stemsA, stemsB),
      stemsA,
      stemsB,
      filterA: rollFilterOf(cue.filterA),
      filterAFreqHz: rollFilterFreqHz(cue.filterA),
      filterB: rollFilterOf(cue.filterB),
      filterBFreqHz: rollFilterFreqHz(cue.filterB),
    });
  });

  const total = Number.isFinite(options.totalBars) && (options.totalBars as number) >= 1 ? Math.floor(options.totalBars as number) : null;
  if (total !== null) {
    for (const c of out) c.endBar = Math.min(c.endBar, Math.max(c.bar, total));
    for (const c of out) c.bars = Math.max(1, c.endBar - c.bar + 1);
  }
  return out;
}

/**
 * ALC-347 : étendue réelle de la PARTITION (fin du dernier bloc, durée finie), bornée par le morceau —
 * la même valeur des deux côtés de l'écran (Rouleau et bandeau du Beatgrid), d'où un seul compteur
 * `M<n> / M<axe>` au lieu de deux échelles divergentes.
 */
export function scoreExtentBars(
  cues: readonly RollCueLike[] | null | undefined,
  totalBars: number,
  nominalBars = ROLL_NOMINAL_CHAPTER_BARS
): number {
  const total = Number.isFinite(totalBars) && totalBars >= 1 ? Math.floor(totalBars) : Number.POSITIVE_INFINITY;
  const bounds = scoreChapterBounds(cues, { nominalBars });
  if (!bounds.length) return 1;
  const end = bounds.reduce((m, c) => Math.max(m, c.endBar), 1);
  return Math.max(1, Math.min(total, end));
}

/**
 * ALC-430 (lot 2) — ÉTENDUE DE LA PARTITION **AVEC LA QUEUE RÉELLE** de son dernier repère.
 *
 * `scoreExtentBars` accorde au dernier bloc la durée nominale d'un chapitre (8 mesures) : l'axe du Rouleau
 * s'arrêtait donc à `M58` alors que la partition jouait encore. Ici le dernier repère tient la durée
 * qu'il peut réellement tenir — bornée par la durée EFFECTIVE des platines (`totalBars`) et par un
 * plafond (`ROLL_LAST_CHAPTER_SPAN_BARS`) — et les autres chapitres gardent la nominale.
 */
export function scoreExtentBarsWithTail(
  cues: readonly RollCueLike[] | null | undefined,
  totalBars: number,
  nominalBars = ROLL_NOMINAL_CHAPTER_BARS,
  lastSpanBars = ROLL_LAST_CHAPTER_SPAN_BARS
): number {
  const total = Number.isFinite(totalBars) && totalBars >= 1 ? Math.floor(totalBars) : Number.POSITIVE_INFINITY;
  const bounds = scoreChapterBounds(cues, { nominalBars, lastSpanBars, totalBars: Number.isFinite(total) ? total : undefined });
  if (!bounds.length) return 1;
  const end = bounds.reduce((m, c) => Math.max(m, c.endBar), 1);
  return Math.max(1, Math.min(Number.isFinite(total) ? total : end, end));
}

/**
 * ALC-348 : STRUCTURE affichée du Rouleau quand une PARTITION est active — les repères de la partition,
 * et eux seuls. Avant, la ligne STRUCTURE lisait les chapitres du plan OST (`ostChapters`), qui
 * pouvaient rester affichés après l'application d'une partition et contredire ses stems écrits.
 *
 * Le `kind` suit la même vérité que les rôles : une voix qui chante (`Voix A`, `Voix B`, `Voix A + B`)
 * donne `vocal`, une respiration ou un silence donne `respiration`, et les bornes sont nommées
 * `intro` (1er repère sans voix) / `final` (dernier repère) comme sur la ligne d'origine.
 */
export interface RollStructureChip {
  id: string;
  kind: 'intro' | 'vocal' | 'respiration' | 'chorus' | 'final';
  /** Tour de parole du repère (`Voix A` / `Voix B` / `Voix A + B` / `Respiration` / `Silence`). */
  turn: string | null;
  label: string;
  bar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Aucune voix sur ce repère : repère « instrumental » pour la réglette de transition. */
  instrumental: boolean;
  /** Transition qui amène ce repère (`chapters[i-1] → chapters[i]`), lue par `chapterTransitionKind`. */
  transition: RollStructureChipTransition;
}

export type RollStructureChipTransition = 'open' | 'fade' | 'breath' | 'close';

/** Transition d'un repère : ouverture au premier, fermeture au dernier, respiration si sans voix. */
export function scoreStructureTransition(
  chips: readonly { kind: string; instrumental?: boolean }[],
  index: number
): RollStructureChipTransition {
  if (!(index >= 0) || index >= chips.length) return 'fade';
  if (index === 0) return 'open';
  if (index === chips.length - 1) return 'close';
  return chips[index]?.instrumental || chips[index]?.kind === 'respiration' ? 'breath' : 'fade';
}

export function scoreStructureChips(
  bounds: readonly ScoreChapterBound[],
  barSec: number
): RollStructureChip[] {
  if (!bounds.length) return [];
  const perBar = Number.isFinite(barSec) && barSec > 0 ? barSec : 2;
  const last = bounds.length - 1;
  const chips: Omit<RollStructureChip, 'transition'>[] = bounds.map((b, i) => {
    const turn = b.turn;
    const sings = turn === 'Voix A' || turn === 'Voix B' || turn === 'Voix A + B';
    const instrumental = !sings;
    const label = b.label ?? `M${b.bar}`;
    const kind: RollStructureChip['kind'] =
      i === 0 && !sings
        ? 'intro'
        : i === last && i > 0
          ? 'final'
          : !sings
            ? 'respiration'
            : /refrain|chorus|climax/i.test(label)
              ? 'chorus'
              : 'vocal';
    return {
      id: `sc-${b.bar}`,
      kind,
      turn,
      label,
      bar: b.bar,
      endBar: b.endBar,
      startSeconds: (b.bar - 1) * perBar,
      endSeconds: b.endBar * perBar,
      instrumental,
    };
  });
  return chips.map((c, i) => ({ ...c, transition: scoreStructureTransition(chips, i) }));
}

/* ────────────────────────────────────────────────────────────────────────────────────────────────
   ALC-352 — Carton perforé de l'ORGUE DE BARBARIE : 8 registres (4 par platine).
   Le Rouleau devient une vraie partition d'orgue : une piste horizontale par registre, un picot par
   bloc où le stem est écrit, un CREUX là où il est muet. Les lois sont pures pour que la vue et les
   tests lisent la même vérité — aucune géométrie ni vocabulaire recalculés dans le composant.
   ──────────────────────────────────────────────────────────────────────────────────────────────── */

/** Les quatre registres d'un carton, dans l'ordre où ils sont écrits (voix en tête). */
export type RollRegisterLane = 'vocals' | 'drums' | 'bass' | 'other';

/** Registres et libellés courts : `VOIX · BATT · BASSE · INSTRU` (plus d'initiales cryptiques).
 *  ALC-356 : la table vient de `stemIcons.ts` (identité, nom complet, glyphe, accent) — `REGISTER_LEGEND`
 *  n'en garde que la forme attendue par le carton : `stem` + `short` + `full` + `icon`. */
export const REGISTER_LEGEND: readonly { stem: RollRegisterLane; short: string; full: string; icon: string }[] =
  STEM_CONFIG.map((c) => ({
    stem: c.stem as RollRegisterLane,
    short: c.short,
    full: c.label,
    icon: c.symbol,
  }));

/** Légende condensée d'une rangée de registres : `VOIX · BATT · BASSE · INSTRU`. */
export function registerLegendText(lanes: readonly { short: string }[] = REGISTER_LEGEND): string {
  return lanes.map((l) => l.short).join(' · ');
}

/**
 * ALC-353 : une entrée de légende — un registre, et s'il est RÉELLEMENT renseigné dans la partition.
 * `active` = au moins un bloc écrit ; `blocks` = les mesures de départ où la piste picote.
 */
export interface RegisterLegendLane {
  stem: RollRegisterLane;
  short: string;
  full: string;
  icon: string;
  active: boolean;
  blocks: number[];
}

/**
 * ALC-353 : légende PAR PLATINE des huit pistes du carton. Elle se lit sur la partition appliquée
 * (`stemsA` / `stemsB` de chaque borne), jamais sur une intention : une platine sans piste écrite
 * rend quatre registres `active: false`, ce qui permet d'afficher honnêtement « aucune piste ».
 */
export function registerLegendByDeck(bounds: readonly ScoreChapterBound[]): {
  A: RegisterLegendLane[];
  B: RegisterLegendLane[];
} {
  const build = (deck: 'A' | 'B'): RegisterLegendLane[] =>
    REGISTER_LEGEND.map((l) => {
      const blocks = bounds
        .filter((b) => (deck === 'A' ? b.stemsA : b.stemsB).includes(l.stem))
        .map((b) => b.bar);
      return { stem: l.stem, short: l.short, full: l.full, icon: l.icon, active: blocks.length > 0, blocks };
    });
  return { A: build('A'), B: build('B') };
}

/**
 * ALC-353 : libellé compact des registres RENSEIGNÉS d'une platine — `VOIX · INSTRU`, ou `—` quand
 * la platine ne porte aucune piste (nom entier, jamais abrégé en `INS`).
 */
export function legendActiveText(lanes: readonly RegisterLegendLane[]): string {
  const on = lanes.filter((l) => l.active);
  return on.length ? on.map((l) => l.short).join(' · ') : '—';
}

/** Un segment de registre : une travée du carton (un bloc de la partition) sur une piste. */
export interface RegisterSegment {
  /** Clé stable de rendu : `{deck}-{stem}-{bar}`. */
  key: string;
  bar: number;
  endBar: number;
  bars: number;
  deck: 'A' | 'B';
  stem: RollRegisterLane;
  /** Picot posé : le stem est écrit dans le repère (`stemsA`/`stemsB`, mesures répétées fusionnées). */
  active: boolean;
  /** Bloc muet sur les DEUX platines = respiration instrumentale du carton. */
  breath: boolean;
  /** Tour de parole du bloc (`Voix A`, `Voix B`, `Respiration`, `Silence`) — utile aux infobulles. */
  turn: string | null;
  filter: RollFilterType;
  label: string | null;
  last: boolean;
}

/**
 * ALC-352 : segments d'UN registre sur UNE platine — un segment par bloc de la partition, `active`
 * quand le stem est réellement écrit dans le repère. Les blocs muets sont rendus eux aussi (creux du
 * carton) pour que la grille reste graduée et que l'absence de stem soit VISIBLE, jamais ambiguë.
 */
export function scoreRegisterSegments(
  bounds: readonly ScoreChapterBound[] | null | undefined,
  deck: 'A' | 'B',
  stem: RollRegisterLane
): RegisterSegment[] {
  return (bounds ?? []).map((b) => {
    const stems = deck === 'A' ? b.stemsA : b.stemsB;
    return {
      key: `${deck}-${stem}-${b.bar}`,
      bar: b.bar,
      endBar: b.endBar,
      bars: b.bars,
      deck,
      stem,
      active: (stems ?? []).includes(stem),
      breath: !(b.stemsA ?? []).length && !(b.stemsB ?? []).length,
      turn: b.turn,
      filter: deck === 'A' ? b.filterA : b.filterB,
      label: b.label,
      last: b.last,
    };
  });
}

/** Rangée de registres : les 4 pistes d'une platine, dans l'ordre du carton. */
export interface RegisterRow {
  key: string;
  deck: 'A' | 'B';
  stem: RollRegisterLane;
  short: string;
  full: string;
  icon: string;
  segments: RegisterSegment[];
}

/**
 * ALC-352 : les HUIT pistes du carton, dans l'ordre d'affichage — Platine A (haut, émeraude) puis
 * Platine B (bas, bleu électrique), séparées par le filet de laiton du composant.
 */
export function scoreRegisterRows(bounds: readonly ScoreChapterBound[] | null | undefined): RegisterRow[] {
  const rows: RegisterRow[] = [];
  for (const deck of ['A', 'B'] as const) {
    for (const lane of REGISTER_LEGEND) {
      rows.push({
  key: `${deck}-${lane.stem}`,
  deck,
  stem: lane.stem,
  short: lane.short,
  full: lane.full,
  icon: lane.icon,
  segments: scoreRegisterSegments(bounds, deck, lane.stem),
      });
    }
  }
  return rows;
}

/* ───────────────────────────────────────────────────────────────────────────────────────────────────
 * ALC-357 : MINI-RUBAN PANORAMIQUE (scrubber) — la fenêtre visible du Rouleau.
 *
 * Le Rouleau reste une vue PANORAMIQUE (contrat ALC-300/347 : l'axe entier du morceau tient dans la
 * vue). La « barre de défilement » demandée est donc un RUBAN D'APERÇU : sa piste est l'axe entier,
 * son pouce est la fenêtre zoomée (`zoom` mesures) et sa position est l'état `start`. Toutes les lois
 * ci-dessous sont bornées : aucune position hors axe ne peut être produite, ce qui rend la
 * synchronisation entre la largeur de la piste, la largeur de la fenêtre et le défilement
 * indépendante du redimensionnement (tout est exprimé en mesures, puis converti en %).
 * ────────────────────────────────────────────────────────────────────────────────────────────────── */

/** Nombre de mesures réellement visibles dans la fenêtre — borné par l'axe et au moins 1. */
export function rollWindowBars(axis: number, zoom: number): number {
  const a = Math.max(1, Math.round(axis));
  const z = Math.max(1, Math.round(zoom));
  return Math.max(1, Math.min(a, z));
}

/** Mesure de DÉBUT de la fenêtre, bornée à `1 .. axis − windowBars + 1`. */
export function clampRollWindowStart(start: number, axis: number, windowBars: number): number {
  const a = Math.max(1, Math.round(axis));
  const w = Math.max(1, Math.min(a, Math.round(windowBars)));
  const max = Math.max(1, a - w + 1);
  const v = Number.isFinite(start) ? Math.round(start) : 1;
  return Math.max(1, Math.min(max, v));
}

/** Début de fenêtre qui place `measure` au CENTRE (ou au bord gauche quand `align = 'left'`). */
export function rollWindowStartFor(
  measure: number,
  axis: number,
  windowBars: number,
  align: 'center' | 'left' = 'center'
): number {
  const w = rollWindowBars(axis, windowBars);
  const raw = align === 'center' ? measure - (w - 1) / 2 : measure;
  return clampRollWindowStart(raw, axis, w);
}

/**
 * SUIVI de la tête de lecture : tant que la tête reste DANS la fenêtre, rien ne bouge (aucune
 * saccade, le ruban est stable) ; quand elle en sort, la fenêtre avance d'UNE PAGE — un suivage
 * continu recentrerait la vue à chaque mesure et rendrait le panoramique illisible.
 */
export function rollFollowStart(
  playMeasure: number,
  axis: number,
  windowBars: number,
  start: number,
  opts: { keepAhead?: number } = {}
): number {
  const w = rollWindowBars(axis, windowBars);
  const keepAhead = Math.max(0, Math.min(w - 1, opts.keepAhead ?? 0));
  const from = clampRollWindowStart(start, axis, w);
  const head = Math.max(1, Math.min(Math.max(1, Math.round(axis)), Math.round(playMeasure)));
  const lastVisible = from + w - 1 - keepAhead;
  if (head >= from && head <= lastVisible) return from;
  // La tête est sortie : on la ramène au CENTRE de la nouvelle page (défilement par page).
  return rollWindowStartFor(head, axis, w, 'center');
}

/** Géométrie du pouce : position et largeur en POURCENTAGE de l'axe (0..100). */
export function rollThumbGeometry(
  start: number,
  axis: number,
  windowBars: number
): { leftPct: number; widthPct: number; windowBars: number; start: number } {
  const a = Math.max(1, Math.round(axis));
  const w = rollWindowBars(a, windowBars);
  const from = clampRollWindowStart(start, a, w);
  return {
    leftPct: ((from - 1) / a) * 100,
    widthPct: (w / a) * 100,
    windowBars: w,
    start: from,
  };
}

/** Clic / glisser sur la piste : la fenêtre se CENTRE sur le point visé (ratio 0..1 de l'axe). */
export function rollStartFromRatio(ratio: number, axis: number, windowBars: number, grabOffset?: number): number {
  const a = Math.max(1, Math.round(axis));
  const w = rollWindowBars(a, windowBars);
  const r = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const measure = 1 + r * a;
  const raw = grabOffset == null ? measure - (w - 1) / 2 : measure - grabOffset;
  return clampRollWindowStart(raw, a, w);
}

/** Molette : déplace la fenêtre de `delta` mesures, bornée à l'axe. */
export function rollWheelStart(
  start: number,
  delta: number,
  axis: number,
  windowBars: number,
  step = 1
): number {
  const d = Number.isFinite(delta) ? delta : 0;
  const raw = start + d * Math.max(1, step);
  return clampRollWindowStart(raw, axis, windowBars);
}

/** Zone d'aperçu : travée de bloc et densité d'activité (registres posés / 8). */
export interface RollOverviewSpan {
  key: string;
  start: number;
  bars: number;
  intensity: number;
  active: number;
  label: string;
}

/**
 * Aperçu DISCRET des zones actives du ruban : une travée par bloc qui porte au moins un registre,
 * avec sa densité (registres actifs sur les huit) — jamais une barre décorative : un bloc sans
 * registre ne produit AUCUNE travée, et la densité vient du comptage réel.
 */
export function rollOverviewSpans(
  rows: readonly RegisterRow[] | null | undefined,
  axis: number
): RollOverviewSpan[] {
  const list = rows ?? [];
  const first = list[0];
  if (!first || !first.segments.length) return [];
  const a = Math.max(1, Math.round(axis));
  const total = list.length || 1;
  const spans: RollOverviewSpan[] = [];
  for (const seg of first.segments) {
    const active = list.filter((row) => row.segments.some((s) => s.bar === seg.bar && s.active)).length;
    if (active === 0) continue;
    const start = Math.max(1, Math.min(a, Math.round(seg.bar)));
    const bars = Math.max(1, Math.min(a - start + 1, Math.round(seg.bars)));
    const intensity = active / total;
    spans.push({
      key: `ov-${seg.bar}`,
      start,
      bars,
      intensity,
      active,
      label: `M${start}–M${start + bars - 1} · ${active} registre${active > 1 ? 's' : ''} sur ${total} posé${active > 1 ? 's' : ''}`,
    });
  }
  return spans;
}
