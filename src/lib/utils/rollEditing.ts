/**
 * ALC-368-11 (LOT 4) — ÉDITION DIRECTE DU ROULEAU : lois pures.
 *
 * Une partition est une liste de REPÈRES (`bar` + stems par platine) ; un repère court jusqu'au
 * suivant. Toutes les opérations d'édition passent par ces lois, jamais par une mutation directe
 * dans le composant : le Rouleau ne calcule ni bornes ni refus, il affiche le résultat.
 *
 * Règles invariables :
 *  - le premier repère est M1 et ne se déplace pas (la partition est ancrée au début du cylindre) ;
 *  - un repère occupe au moins 1 mesure, et ne peut pas passer par-dessus son voisin ;
 *  - une édition rend TOUJOURS une nouvelle liste (aucune mutation de l'état d'entrée) ;
 *  - un refus (déplacement impossible) rend `null`, jamais une valeur « corrigée en silence ».
 */

export interface CueLike {
  bar: number;
  deckA: string[];
  deckB: string[];
}

export type FollowMode = 'continu' | 'page';

export interface LoopRange {
  /** Première mesure de la boucle (incluse). */
  start: number;
  /** Dernière mesure de la boucle (incluse). */
  end: number;
}

/** Index du repère qui COUVRE la mesure donnée (`-1` si la liste est vide). */
export function cueIndexAt(timeline: readonly CueLike[], bar: number): number {
  if (timeline.length === 0) return -1;
  let idx = 0;
  for (let i = 0; i < timeline.length; i++) {
    if (timeline[i].bar <= bar) idx = i;
    else break;
  }
  return idx;
}

/** Dernière mesure couverte par le repère `i` (bornée par le repère suivant et par l'axe). */
export function cueEndBar(timeline: readonly CueLike[], i: number, axis: number): number {
  if (i < 0 || i >= timeline.length) return axis;
  const next = timeline[i + 1]?.bar;
  return Math.min(axis, (next ?? axis + 1) - 1);
}

/** Durée en mesures d'un repère. */
export function cueBarSpan(timeline: readonly CueLike[], i: number, axis: number): number {
  if (i < 0 || i >= timeline.length) return 0;
  return cueEndBar(timeline, i, axis) - timeline[i].bar + 1;
}

const clone = <T extends CueLike>(timeline: readonly T[]): T[] => timeline.map((c) => ({ ...c, deckA: [...c.deckA], deckB: [...c.deckB] }));

function sortByBar<T extends CueLike>(timeline: T[]): T[] {
  return timeline.slice().sort((a, b) => a.bar - b.bar);
}

/**
 * Poignée GAUCHE d'une perforation : déplace le repère lui-même.
 * Bornes : `prev.bar + 1` … `next.bar − 1`. Le premier repère (M1) est inamovible.
 */
export function resizeStart<T extends CueLike>(
  timeline: readonly T[],
  index: number,
  targetBar: number,
  axis: number
): T[] | null {
  if (index < 0 || index >= timeline.length) return null;
  if (index === 0) return null; // M1 est l'ancre du cylindre
  const t = clone(timeline);
  const floor = t[index - 1].bar + 1;
  const next = t[index + 1]?.bar;
  const ceiling = (next ?? axis + 1) - 1;
  const bar = Math.round(targetBar);
  if (bar <= floor || bar > ceiling) return null;
  if (bar === t[index].bar) return null;
  t[index].bar = bar;
  return sortByBar(t);
}

/**
 * Poignée DROITE d'une perforation : déplace la FRONTIÈRE, donc le repère suivant.
 * Sans repère suivant, le dernier bloc court jusqu'à la fin : le geste est refusé.
 */
export function resizeEnd<T extends CueLike>(
  timeline: readonly T[],
  index: number,
  targetEndBar: number,
  axis: number
): T[] | null {
  if (index < 0 || index + 1 >= timeline.length) return null;
  const t = clone(timeline);
  const floor = t[index].bar + 1;
  const ceiling = axis - 1;
  const end = Math.round(targetEndBar);
  if (end < floor || end > ceiling) return null;
  const nextBar = end + 1;
  if (nextBar === t[index + 1].bar) return null;
  t[index + 1].bar = nextBar;
  return sortByBar(t);
}

/** Vrai si aucun repère ne commence exactement à cette mesure (zone « vide » éditable). */
export function isEmptyBar(timeline: readonly CueLike[], bar: number): boolean {
  return !timeline.some((c) => c.bar === Math.round(bar));
}

/**
 * Création au clic sur une zone vide : insère un repère d'UNE mesure portant `deckA` / `deckB`.
 * Un repère existant à cette mesure est remplacé (ses stems deviennent ceux du modèle).
 */
export function addCueAt<T extends CueLike>(
  timeline: readonly T[],
  bar: number,
  template: Pick<CueLike, 'deckA' | 'deckB'>,
  axis: number
): T[] | null {
  const target = Math.round(bar);
  if (!(target >= 1) || target > axis) return null;
  const model = timeline[0];
  if (!model) return null;
  const existing = timeline.findIndex((c) => c.bar === target);
  if (existing >= 0) {
    const t = clone(timeline);
    t[existing].deckA = [...template.deckA];
    t[existing].deckB = [...template.deckB];
    return sortByBar(t);
  }
  const cue = { ...model, bar: target, deckA: [...template.deckA], deckB: [...template.deckB] } as T;
  return sortByBar([...clone(timeline), cue]);
}

/** Suppression : le premier repère (M1) ne peut pas être supprimé, il est l'ancre. */
export function removeCueAt<T extends CueLike>(
  timeline: readonly T[],
  bar: number,
  axis: number
): T[] | null {
  const target = Math.round(bar);
  const i = timeline.findIndex((c) => c.bar === target);
  if (i < 0) return null;
  if (i === 0) return null;
  return timeline.filter((_, k) => k !== i).map((c) => ({ ...c, deckA: [...c.deckA], deckB: [...c.deckB] }));
}

/** Boucle tracée à la souris : ordre rétabli, jamais moins d'une mesure, bornée à l'axe. */
export function loopFromDrag(a: number, b: number, axis: number): LoopRange {
  const lo = Math.max(1, Math.min(axis, Math.round(Math.min(a, b))));
  const hi = Math.max(1, Math.min(axis, Math.round(Math.max(a, b))));
  return { start: lo, end: Math.max(lo, hi) };
}

/** Recalage d'une boucle enregistrée (après changement de zoom, de partition ou d'axe). */
export function clampLoop(loop: LoopRange | null, axis: number): LoopRange | null {
  if (!loop) return null;
  const start = Math.max(1, Math.min(axis, Math.round(loop.start)));
  const end = Math.max(1, Math.min(axis, Math.round(loop.end)));
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

/**
 * Faut-il ramener la tête au début de la boucle ? Vrai seulement quand elle a DÉPASSÉ la fin
 * (une tête pile sur la dernière mesure de la boucle la joue encore).
 */
export function shouldLoopSeek(loop: LoopRange | null, bar: number): boolean {
  if (!loop) return false;
  return bar > loop.end + 1e-9;
}

/** Mode de suivi : bascule CONTINU ↔ PAR PAGE. */
export function followModeNext(mode: FollowMode): FollowMode {
  return mode === 'continu' ? 'page' : 'continu';
}

/**
 * Démarrage de fenêtre en mode PAR PAGE : la fenêtre avance d'une PAGE entière (et non d'une mesure),
 * alignée sur des pages de `width` mesures — jamais de demi-page, jamais hors axe.
 */
export function pageViewStart(
  viewStart: number,
  windowBars: number,
  axis: number,
  dir: -1 | 1,
  width = 1
): number {
  const w = Math.max(1, Math.round(windowBars));
  const step = w * Math.max(1, Math.round(width));
  const page = Math.floor(Math.max(0, viewStart) / step);
  const next = (page + (dir > 0 ? 1 : -1)) * step;
  const maxStart = Math.max(0, axis - w);
  return Math.max(0, Math.min(maxStart, next));
}
