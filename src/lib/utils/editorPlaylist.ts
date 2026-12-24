// ALC-458 — LOIS DE LA PLAYLIST (éditeur vocal & montage, aligné sur la précision de FL Studio).
//
// Pourquoi ce module existe : les gestes DIRECTS sur les clips (rognage, glissement interne, boucle,
// coupe 4-stems), la fenêtre de zoom panoramique, la hiérarchie de la grille, les colonnes de la forme
// d'onde (pics + RMS) et le métronome sont des DÉCISIONS, pas du dessin. Toutes sont écrites ici, sous
// forme de fonctions pures : testables sans DOM, sans Canvas et sans WebAudio. Le composant
// (`SampleEditorModal.svelte`) ne fait plus que les appeler — une seule vérité par règle.

import { SAMPLE_CLIP_ZOOMS, sampleClipEndBar, type SampleClip, type SampleClipZoom } from '$lib/audio/stemMix';

/** Bornes dures d'une fenêtre source (les mêmes planchers que le modèle de clip). */
export interface ClipWindowLimits {
  /** Durée minimale d'un clip (mesures) — le plancher de `SAMPLE_CLIP_LIMITS`. */
  minSegmentBars: number;
  /** Mesure 1 de la source : un rognage ne remonte jamais avant le début du morceau. */
  sourceStartBarFloor?: number;
}

/** Fenêtre source d'un clip : la seule chose qu'un rognage ou un glissement interne modifie. */
export interface ClipWindow {
  sourceStartBar: number;
  durationBars: number;
}

function round3(v: number): number {
  return Number((Math.round(v * 1000) / 1000).toFixed(3));
}

function finite(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * ROGNAGE d'un bord du clip (non destructif) : la borne de séquence ne bouge pas, seule la fenêtre
 * SOURCE change.
 * - bord GAUCHE : la source avance avec le bord (sinon la forme d'onde glisserait au lieu de se rogner) ;
 * - bord DROIT  : la source ne bouge pas, la durée se réduit.
 * Le plancher de durée est respecté à la mesure près ; jamais de valeur non finie ni de source < 1.
 */
export function trimClipWindow(
  clip: ClipWindow,
  edge: 'left' | 'right',
  deltaBars: number,
  limits: ClipWindowLimits
): ClipWindow {
  const floor = Math.max(1, finite(limits.sourceStartBarFloor, 1));
  const minBars = Math.max(0.001, finite(limits.minSegmentBars, 0.25));
  const d = finite(deltaBars, 0);
  const baseDuration = Math.max(minBars, finite(clip.durationBars, minBars));
  const baseSource = Math.max(floor, finite(clip.sourceStartBar, floor));
  if (edge === 'left') {
    // Rogner vers l'intérieur (d > 0) avance la source ; vers l'extérieur (d < 0) la recule, sans
    // jamais passer sous la mesure 1 — la durée gagne exactement ce que la source a cédé.
    const wanted = baseSource + d;
    const source = Math.max(floor, round3(wanted));
    const duration = round3(Math.max(minBars, baseDuration - (source - baseSource)));
    return { sourceStartBar: source, durationBars: duration };
  }
  const duration = round3(Math.max(minBars, baseDuration + d));
  return { sourceStartBar: baseSource, durationBars: duration };
}

/**
 * SLIP — glissement INTERNE : l'offset de lecture dans la source se décale, les bornes du clip sur la
 * séquence ne bougent pas. Le déplacement est borné à la matière réellement disponible
 * (`[1, sourceBars - durationBars + 1]`) : un slip ne fait jamais jouer du silence inventé.
 * `sourceBars <= 0` (durée de source inconnue) → aucun déplacement, la loi le dit en rendant l'entrée.
 */
export function slipClipWindow(clip: ClipWindow, deltaBars: number, sourceBars: number): ClipWindow {
  const duration = Math.max(0.001, finite(clip.durationBars, 0.001));
  const total = finite(sourceBars, 0);
  const d = finite(deltaBars, 0);
  const base = Math.max(1, finite(clip.sourceStartBar, 1));
  if (!(total > 0)) return { sourceStartBar: round3(base), durationBars: round3(duration) };
  const maxStart = Math.max(1, total - duration + 1);
  const wanted = Math.min(maxStart, Math.max(1, base + d));
  return { sourceStartBar: round3(wanted), durationBars: round3(duration) };
}

/** Nombre de matière disponible dans la source d'une platine, en mesures (0 = inconnue). */
export function sourceBarsOf(durationSeconds: number, bpm: number): number {
  const sec = finite(durationSeconds, 0);
  const beat = finite(bpm, 0);
  if (!(sec > 0) || !(beat > 0)) return 0;
  return (sec * beat) / 240;
}

/** « M09.1 » — mesure et temps, la notation d'un éditeur de montage (jamais des secondes seules). */
export function measureLabel(bar: number): string {
  const b = Math.max(1, finite(bar, 1));
  const whole = Math.floor(b + 1e-9);
  const beat = Math.min(4, Math.max(1, Math.floor((b - whole) * 4 + 1e-9) + 1));
  return `M${String(whole).padStart(2, '0')}.${beat}`;
}

/**
 * Infobulle de rognage en temps réel : « M09.1 → M17.1 • 8 mes. ». On lit les DEUX bornes du clip tel
 * qu'il sera après le geste — c'est ce qui manquait pour régler un bord à l'oreille comme à l'œil.
 */
export function clipEdgeReadout(window: ClipWindow, sequenceStartBar?: number): string {
  const duration = Math.max(0, finite(window.durationBars, 0));
  const sourceEnd = round3(Math.max(window.sourceStartBar, window.sourceStartBar + duration));
  const span = `${formatBars(duration)} mes.`;
  if (typeof sequenceStartBar === 'number' && Number.isFinite(sequenceStartBar)) {
    return `${measureLabel(sequenceStartBar)} → ${measureLabel(sequenceStartBar + duration)} • ${span}`;
  }
  return `${measureLabel(window.sourceStartBar)} → ${measureLabel(sourceEnd)} • ${span}`;
}

/** « 8 » / « 8.5 » — jamais « 8.00 » : une mesure ronde se lit sans décimale inutile. */
export function formatBars(bars: number): string {
  const v = Math.max(0, finite(bars, 0));
  const rounded = Math.round(v * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, '');
}

/**
 * HIÉRARCHIE DE LA GRILLE : ce que la règle et les pistes doivent tracer au zoom courant.
 * `accent` = 4 mesures (trait doré), `measure` = chaque mesure, `beat` = chaque temps.
 * La subdivision se resserre quand le pas grandit (0 = aucun trait de temps, illisible).
 */
export interface GridStride {
  accentEvery: number;
  seg: number;
  beatEvery: number;
}

export function gridStride(pxPerBar: number): GridStride {
  const px = finite(pxPerBar, 0);
  const seg = px >= 96 ? 0.25 : px >= 48 ? 0.5 : px >= 14 ? 1 : px >= 6 ? 2 : 4;
  return { accentEvery: 4, seg, beatEvery: px >= 32 ? 0.25 : 0 };
}

/** Un trait de grille est-il une MESURE (et non un temps) ? */
export function isMeasureBar(bar: number): boolean {
  return Math.abs(bar - Math.round(bar)) < 1e-6;
}

/** Un trait est-il un accent de 4 mesures (le trait doré) ? */
export function isAccentBar(bar: number, accentEvery = 4): boolean {
  if (!isMeasureBar(bar)) return false;
  const every = Math.max(1, Math.round(accentEvery));
  return (Math.round(bar) - 1) % every === 0;
}

/**
 * Colonnes de la forme d'onde : on ré-échantillonne pics ET RMS sur le nombre de colonnes utiles.
 * Le pic donne le transitoire (kick, caisse claire, attaque de syllabe), le RMS donne le corps.
 * Une colonne sans mesure vaut 0 — on n'invente jamais de signal.
 */
export interface WaveColumns {
  peaks: number[];
  rms: number[];
}

export function waveColumns(
  peaks: ArrayLike<number> | null | undefined,
  rms: ArrayLike<number> | null | undefined,
  columns: number
): WaveColumns {
  const n = Math.max(1, Math.min(2048, Math.round(finite(columns, 1))));
  const out: WaveColumns = { peaks: new Array(n).fill(0), rms: new Array(n).fill(0) };
  const read = (src: ArrayLike<number> | null | undefined, key: 'peaks' | 'rms'): void => {
    const len = src ? Number(src.length) || 0 : 0;
    if (!len) return;
    for (let i = 0; i < n; i++) {
      const a = Math.floor((len * i) / n);
      const b = Math.max(a + 1, Math.floor((len * (i + 1)) / n));
      let peak = 0;
      for (let j = a; j < b && j < len; j++) {
        const v = Math.abs(Number(src![j]));
        if (Number.isFinite(v) && v > peak) peak = v;
      }
      out[key][i] = Math.max(0, Math.min(1, peak));
    }
  };
  read(peaks, 'peaks');
  read(rms, 'rms');
  // Le corps ne dépasse jamais le pic : deux tracés qui se croisent mentiraient sur l'enveloppe.
  for (let i = 0; i < n; i++) if (out.rms[i] > out.peaks[i]) out.rms[i] = out.peaks[i];
  return out;
}

/**
 * FENÊTRE DE ZOOM PANORAMIQUE : la barre de défilement style Playlist.
 * Rend le rectangle (en %) de la partie visible sur toute la séquence — bornes garanties dans [0, 100].
 */
export interface PanWindow {
  leftPct: number;
  widthPct: number;
}

export function panWindow(viewStartBar: number, zoomBars: number, totalBars: number): PanWindow {
  const total = Math.max(1, finite(totalBars, 1));
  const span = Math.min(total, Math.max(0.25, finite(zoomBars, total)));
  const maxStart = Math.max(1, total - span + 1);
  const start = Math.min(maxStart, Math.max(1, finite(viewStartBar, 1)));
  const leftPct = ((start - 1) / total) * 100;
  const widthPct = (span / total) * 100;
  return {
    leftPct: Number(Math.max(0, leftPct).toFixed(4)),
    widthPct: Number(Math.min(100 - Math.max(0, leftPct), widthPct).toFixed(4)),
  };
}

/** Position de départ de la fenêtre après un glissement de la poignée du panoramique (en mesures). */
export function panStartFromDrag(
  grabStartBar: number,
  deltaBars: number,
  zoomBars: number,
  totalBars: number
): number {
  const total = Math.max(1, finite(totalBars, 1));
  const span = Math.min(total, Math.max(0.25, finite(zoomBars, total)));
  const maxStart = Math.max(1, total - span + 1);
  return round3(Math.min(maxStart, Math.max(1, finite(grabStartBar, 1) + finite(deltaBars, 0))));
}

/**
 * ZOOM CENTRÉ SOUS LE CURSEUR (`Ctrl + molette`) : la mesure sous le pointeur reste sous le pointeur.
 * `cursorBar` est la mesure visée, `windowStart` le début de la fenêtre avant le geste.
 */
export function panStartForZoom(
  cursorBar: number,
  fractionInWindow: number,
  nextZoomBars: number,
  totalBars: number
): number {
  const total = Math.max(1, finite(totalBars, 1));
  const span = Math.min(total, Math.max(0.25, finite(nextZoomBars, total)));
  const f = Math.min(1, Math.max(0, finite(fractionInWindow, 0.5)));
  const wanted = finite(cursorBar, 1) - f * span;
  const maxStart = Math.max(1, total - span + 1);
  return round3(Math.min(maxStart, Math.max(1, wanted)));
}

/**
 * GROUPE INST — quand une platine est REPLIÉE, ses trois registres instrumentaux forment une seule
 * grande piste. La loi rend les bandes à peindre, triées par registre puis par position, chacune
 * gardant l'identité de son clip : le repli est une VUE, il ne fusionne aucun clip.
 */
export interface InstBand {
  stem: SampleClip['stem'];
  clip: SampleClip;
}

const INST_STEM_ORDER: SampleClip['stem'][] = ['drums', 'bass', 'other'];

export function instBands(clips: readonly SampleClip[], deck: SampleClip['deck']): InstBand[] {
  const out: InstBand[] = [];
  for (const stem of INST_STEM_ORDER) {
    for (const clip of clips) {
      if (clip.deck === deck && clip.stem === stem) out.push({ stem, clip });
    }
  }
  return out.sort((a, b) => a.stem === b.stem ? a.clip.targetStartBar - b.clip.targetStartBar : 0);
}

/**
 * COUPE SYNCHRONISÉE 4-STEMS (`Maj + clic` au ciseau) : couper la voix ET son socle au même endroit.
 * Rend les clips à couper (tous les registres qui COUVRENT la mesure sur cette platine) — la découpe
 * elle-même reste `splitSampleClipAtBar`, appelée par le composant pour chaque clip retenu.
 */
export function clipsCrossingBar(
  clips: readonly SampleClip[],
  deck: SampleClip['deck'],
  bar: number,
  minSegmentBars: number
): SampleClip[] {
  const at = finite(bar, 0);
  const minBars = Math.max(0.001, finite(minSegmentBars, 0.25));
  return clips.filter(
    (c) =>
      c.deck === deck &&
      at > c.targetStartBar + minBars - 1e-9 &&
      at < sampleClipEndBar(c) - minBars + 1e-9
  );
}

/**
 * CLONER / BOUCLER une tranche sur la grille : N copies posées à intervalle régulier, à la suite de
 * la tranche. Les copies héritent du dosage et des fondus (c'est la MÊME tranche), et reçoivent un
 * identifiant et un libellé distincts. `maxBars` borne la séquence : on n'écrit pas au-delà.
 */
export function cloneTiles(
  clip: SampleClip,
  count: number,
  everyBars: number,
  maxBars: number
): SampleClip[] {
  const n = Math.max(0, Math.min(64, Math.round(finite(count, 0))));
  const every = Math.max(clip.durationBars, finite(everyBars, clip.durationBars));
  const limit = Math.max(1, finite(maxBars, 1));
  const out: SampleClip[] = [];
  for (let i = 1; i <= n; i++) {
    const target = round3(clip.targetStartBar + every * i);
    if (target + clip.durationBars - 1 > limit + 1e-9) break;
    out.push({
      ...clip,
      id: `${clip.id}•boucle${i}`,
      label: `${clip.label} ×${i + 1}`,
      targetStartBar: target,
    });
  }
  return out;
}

/**
 * MÉTRONOME : la loi du clic. Temps 1 plus AIGU et plus FORT (1000 Hz), temps 2 à 4 plus sourds
 * (750 Hz) — l'oreille localise le premier temps sans compter.
 */
export interface ClickTone {
  freqHz: number;
  gain: number;
  durMs: number;
}

export function clickTone(beatInBar: number): ClickTone {
  const beat = Math.round(finite(beatInBar, 1));
  const first = beat <= 1;
  return { freqHz: first ? 1000 : 750, gain: first ? 0.09 : 0.055, durMs: first ? 32 : 24 };
}

/**
 * Instants de clic à programmer dans une fenêtre [fromSec, toSec) de la pré-écoute, exprimés en
 * secondes depuis le début de la séquence. `barSeconds` est la durée d'une mesure (4 temps).
 */
export function clicksInWindow(
  barSeconds: number,
  fromSec: number,
  toSec: number,
  limit = 64
): { atSec: number; beatInBar: number }[] {
  const bar = finite(barSeconds, 0);
  const from = finite(fromSec, 0);
  const to = finite(toSec, 0);
  if (!(bar > 0) || !(to > from)) return [];
  const out: { atSec: number; beatInBar: number }[] = [];
  const beatSec = bar / 4;
  let index = Math.ceil(from / beatSec - 1e-9);
  for (let guard = 0; guard < 4096 && out.length < Math.max(1, limit); guard++) {
    const at = index * beatSec;
    if (at >= to - 1e-9) break;
    if (at >= from - 1e-9) out.push({ atSec: Number(at.toFixed(4)), beatInBar: (index % 4) + 1 });
    index += 1;
  }
  return out;
}

/**
 * ALC-459 : ZOOM SUR UN CLIP (double-clic). Un clip trop étroit en vue GLOBAL ne se vise pas à la
 * souris : le geste choisit la plus PETITE fenêtre qui le contient encore avec de l'air (1,6 ×), et
 * le centre du clip au centre de la fenêtre. Aucune fenêtre ne sort de la séquence.
 */
export interface ClipZoomWindow {
  zoom: SampleClipZoom;
  viewStartBar: number;
}

export function zoomWindowForClip(clipStartBar: number, clipBars: number, totalBars: number): ClipZoomWindow {
  const total = Math.max(1, finite(totalBars, 1));
  const start = Math.max(1, finite(clipStartBar, 1));
  const span = Math.max(0.25, finite(clipBars, 1));
  const wanted = span * 1.6;
  const numeric = (SAMPLE_CLIP_ZOOMS as readonly (number | 'global')[])
    .filter((z): z is number => typeof z === 'number')
    .slice()
    .sort((a, b) => a - b);
  const fit = numeric.find((z) => z >= wanted);
  const zoom: SampleClipZoom = fit !== undefined ? (fit as SampleClipZoom) : ('global' as SampleClipZoom);
  const zoomBars = zoom === 'global' ? total : (zoom as number);
  const centre = start + span / 2;
  const maxStart = Math.max(1, total - zoomBars + 1);
  const viewStartBar = round3(Math.min(maxStart, Math.max(1, centre - zoomBars / 2)));
  return { zoom, viewStartBar };
}

/**
 * ALC-459 : DÉFILEMENT HORIZONTAL (molette horizontale, Maj + molette). Le déplacement est converti
 * en mesures par le pas courant puis borné : la fenêtre ne sort jamais de la séquence.
 */
export function panByPixels(
  viewStartBar: number,
  deltaPx: number,
  pxPerBar: number,
  zoomBars: number,
  totalBars: number
): number {
  const px = Math.max(0.001, finite(pxPerBar, 1));
  const total = Math.max(1, finite(totalBars, 1));
  const span = Math.min(total, Math.max(0.25, finite(zoomBars, total)));
  const maxStart = Math.max(1, total - span + 1);
  const next = finite(viewStartBar, 1) + finite(deltaPx, 0) / px;
  return round3(Math.min(maxStart, Math.max(1, next)));
}

/**
 * ALC-460 : FENÊTRE D'ENVELOPPE — les indices [from, to) d'une enveloppe de fichier qui couvrent la
 * fenêtre SOURCE d'un clip. C'est ce qui permet de dessiner à la résolution RÉELLE du fichier (8192
 * tranches) au lieu d'un ré-échantillonnage à 192 points qui faisait des marches d'escalier.
 * `sourceBars <= 0` (durée inconnue) → fenêtre entière, jamais un index hors bornes.
 */
export interface EnvelopeWindow {
  from: number;
  to: number;
}

export function envelopeSlice(
  length: number,
  sourceStartBar: number,
  durationBars: number,
  sourceBars: number
): EnvelopeWindow {
  const n = Math.max(0, Math.round(finite(length, 0)));
  if (n === 0) return { from: 0, to: 0 };
  const total = finite(sourceBars, 0);
  const start = Math.max(1, finite(sourceStartBar, 1));
  const dur = Math.max(0, finite(durationBars, 0));
  if (!(total > 0)) return { from: 0, to: n };
  const from = Math.max(0, Math.min(n - 1, Math.floor(((start - 1) / total) * n)));
  const to = Math.max(from + 1, Math.min(n, Math.ceil(((start - 1 + dur) / total) * n)));
  return { from, to };
}

/**
 * ALC-460 : LE CLIP LE PLUS PROCHE PAR SON DÉBUT — la loi du calage « au même niveau ». Le geste
 * demandé par l'utilisateur (« mettre la voix B au niveau de la voix A ») ne doit pas se faire en
 * visant des clips de 130 mesures à la souris : on lit le début de phrase le plus proche de la
 * référence et on y pose le clip. À égalité, le premier dans l'ordre d'affichage (déterministe).
 */
export function nearestStart<T extends { targetStartBar: number }>(
  refs: readonly T[],
  bar: number
): T | null {
  const at = finite(bar, 0);
  let best: T | null = null;
  let dist = Infinity;
  for (const r of refs) {
    const d = Math.abs(finite(r.targetStartBar, 0) - at);
    if (d < dist) {
      dist = d;
      best = r;
    }
  }
  return best;
}

/**
 * ALC-462 : MESURE DE LA TÊTE DE LECTURE, déduite du chrono. La vidéo montre 48 s de lecture sans
 * qu'un seul trait ne bouge : sans partition ACTIVE, la vue lisait `activeArrangementScore.masterBpm`
 * (absent → 0 s par mesure → aucune position). La mesure se calcule ici, sur la durée de mesure qu'on
 * lui donne — celle du tempo maître de l'éditeur quand aucune partition n'est appliquée.
 */
export function playheadBarFromElapsed(elapsedSeconds: number, barSeconds: number): number | null {
  const bar = finite(barSeconds, 0);
  if (!(bar > 0)) return null;
  const sec = Math.max(0, finite(elapsedSeconds, 0));
  return Math.max(1, Number((sec / bar + 1).toFixed(4)));
}

/**
 * ALC-468 : LE DÉBUT DE LA VOIX, PAS LE BORD DU CLIP.
 *
 * Constat de la capture du 22 déc. 08h06 : « CALER SUR LA VOIX A » répondait fièrement
 * `« VOIX B » calé sur le début de la VOIX A (VOIX A) : M1` — et rien ne s'entendait, parce que la
 * voix A commence par ~4 mesures de SILENCE : le clip démarre en M1, la chanson en M5. La fonction
 * calait des BORDS de clips, jamais des voix.
 *
 * `firstAudibleOffsetBars` lit le premier instant AUDIBLE d'un tracé (deux tranches consécutives
 * au-dessus du seuil, pour qu'un pic isolé de bruit ne fasse pas office d'attaque), et `planVoiceAlign`
 * en déduit où poser le clip mobile pour que SA voix tombe sur CELLE de la référence — les silences
 * d'entrée des deux côtés étant ignorés.
 */
export function firstAudibleOffsetBars(
  peaks: readonly number[],
  durationBars: number,
  threshold = 0.12
): number | null {
  const duree = Number.isFinite(durationBars) && durationBars > 0 ? durationBars : 0;
  if (!duree || peaks.length < 2) return null;
  const seuil = Number.isFinite(threshold) && threshold > 0 ? threshold : 0.12;
  for (let i = 0; i < peaks.length - 1; i++) {
    const a = Number.isFinite(peaks[i]) ? peaks[i] : 0;
    const b = Number.isFinite(peaks[i + 1]) ? peaks[i + 1] : 0;
    if (a >= seuil && b >= seuil) return (i / peaks.length) * duree;
  }
  return null;
}

/** Le plan de calage d'une voix sur une autre : où poser le clip mobile, et de combien il était en retard. */
export interface VoiceAlignPlan {
  /** Mesure de séquence où poser le clip mobile (>= 1). */
  targetStartBar: number;
  /** Première mesure AUDIBLE de la référence (bord du clip si aucun son n'y est détecté). */
  refAudibleBar: number;
  /** Silences d'entrée, en mesures, de chaque côté. */
  refLeadBars: number;
  movLeadBars: number;
  /** Vrai si les DEUX tracés ont livré une attaque — sinon le calage se fait sur les bords. */
  audible: boolean;
}

export function planVoiceAlign(args: {
  ref: { startBar: number; durationBars: number; peaks: readonly number[] };
  mov: { startBar: number; durationBars: number; peaks: readonly number[] };
  threshold?: number;
}): VoiceAlignPlan {
  const seuil = args.threshold;
  const refLead = firstAudibleOffsetBars(args.ref.peaks, args.ref.durationBars, seuil);
  const movLead = firstAudibleOffsetBars(args.mov.peaks, args.mov.durationBars, seuil);
  const refStart = Number.isFinite(args.ref.startBar) ? args.ref.startBar : 1;
  const refLeadBars = refLead ?? 0;
  const movLeadBars = movLead ?? 0;
  const cible = refStart + refLeadBars - movLeadBars;
  return {
    targetStartBar: Number(Math.max(1, cible).toFixed(4)),
    refAudibleBar: Number((refStart + refLeadBars).toFixed(4)),
    refLeadBars: Number(refLeadBars.toFixed(4)),
    movLeadBars: Number(movLeadBars.toFixed(4)),
    audible: refLead !== null && movLead !== null,
  };
}
