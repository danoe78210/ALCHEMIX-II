// ALC-346 (suite) — CHRONOLOGIE VERTICALE de l'aperçu graphique du mashup.
//
// Une ligne par bloc, hauteur proportionnelle à la DURÉE RÉELLE (mesure du bloc suivant − la sienne),
// avec un plancher et un plafond de lisibilité ; moitiés Platine A / Platine B côte à côte ; gouttière
// gauche (mesure, durée, libellé) et règle de temps toutes les 4 mesures.
//
// Tout est calculé ici sur des NOMBRES (mesures, pixels) : ni store, ni runes, donc directement
// testable sous `node --test`. Le composant ne fait que rendre ce que ces lois produisent.

/** Plancher de hauteur d'une ligne : en dessous, le libellé et les pastilles deviennent illisibles. */
export const TIMELINE_ROW_MIN_PX = 34;
/** Plafond : au-delà, une longue intro mangerait tout l'écran et les autres blocs seraient hors champ. */
export const TIMELINE_ROW_MAX_PX = 120;
/** Gouttière entre deux lignes : elle compte dans la position, donc les graduations restent alignées. */
export const TIMELINE_ROW_GAP_PX = 3;
/**
 * Hauteur en dessous de laquelle une ligne passe en mode dense : sur UNE rangée (mesure · durée ·
 * libellé à gauche, capsule VOIX + couches + filtre à droite). Seuil mesuré sur le contenu le plus
 * chargé — capsule 22 px + 3 couches 19 px + badge de filtre 15 px + gouttières 6 px + bordure et
 * padding de ligne 6 px ≈ 74 px : en dessous, l'empilement vertical déborde et se fait rogner.
 */
export const TIMELINE_ROW_COMPACT_PX = 74;
/**
 * Hauteur à partir de laquelle la gouttière peut tout montrer : mesure, durée, heure de départ, le
 * libellé sur DEUX lignes (22 + 15 + 15 + 30 + 3 gouttières + 6 de bordure ≈ 92 px). En dessous, les
 * deux dernières informations se disputent la place et la seconde ligne du libellé est rognée.
 */
export const TIMELINE_ROW_ROOMY_PX = 92;
/** Règle de temps : une graduation toutes les 4 mesures. */
export const TIMELINE_RULER_EVERY_BARS = 4;
/** Toutes les 16 mesures, la graduation est majeure (repère de lecture). */
export const TIMELINE_RULER_MAJOR_BARS = 16;
/** Largeur de la gouttière de graduation (mesure seule), à gauche de la gouttière de texte. */
export const TIMELINE_RULER_WIDTH_PX = 36;

export interface TimelineSpanLike {
  index: number;
  bar: number;
  bars: number;
  label?: string;
  last?: boolean;
}

export interface VerticalTimelineRow {
  /** Index du BLOC d'origine : c'est lui qui porte la surbrillance partagée avec la liste de gauche. */
  index: number;
  bar: number;
  bars: number;
  label: string;
  last: boolean;
  /** Position et hauteur en pixels dans le canevas de la chronologie (hors défilement). */
  topPx: number;
  heightPx: number;
  compact: boolean;
}

export interface TimelineRulerTick {
  bar: number;
  topPx: number;
  major: boolean;
}

export interface VerticalTimeline {
  rows: VerticalTimelineRow[];
  ticks: TimelineRulerTick[];
  totalBars: number;
  totalPx: number;
  pxPerBar: number;
}

/** Hauteur d'une ligne : affine en mesures (la plus longue = plafond), puis bornée. */
export function timelineRowHeight(
  bars: number,
  pxPerBar: number,
  minPx = TIMELINE_ROW_MIN_PX,
  maxPx = TIMELINE_ROW_MAX_PX
): number {
  const b = Number.isFinite(bars) && bars > 0 ? bars : 1;
  const scale = Number.isFinite(pxPerBar) && pxPerBar > 0 ? pxPerBar : 0;
  const min = Number.isFinite(minPx) && minPx > 0 ? Math.round(minPx) : TIMELINE_ROW_MIN_PX;
  const max = Number.isFinite(maxPx) && maxPx >= min ? Math.round(maxPx) : Math.max(min, TIMELINE_ROW_MAX_PX);
  const raw = min + b * scale;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

/**
 * Chronologie verticale complète : lignes empilées dans l'ordre des mesures, graduations tous les
 * 4 mesures et hauteur totale du canevas. Une entrée vide rend une chronologie vide (jamais NaN).
 */
export function arrangementVerticalTimeline(
  spans: readonly TimelineSpanLike[],
  options: { minPx?: number; maxPx?: number; gapPx?: number } = {}
): VerticalTimeline {
  const min = Number.isFinite(options.minPx) && (options.minPx as number) > 0 ? Math.round(options.minPx as number) : TIMELINE_ROW_MIN_PX;
  const max = Number.isFinite(options.maxPx) && (options.maxPx as number) >= min ? Math.round(options.maxPx as number) : Math.max(min, TIMELINE_ROW_MAX_PX);
  const gap = Number.isFinite(options.gapPx) && (options.gapPx as number) >= 0 ? Math.round(options.gapPx as number) : TIMELINE_ROW_GAP_PX;

  const normalised = spans
    .filter((s) => s && Number.isFinite(s.bar) && Number.isFinite(s.bars))
    .map((s) => ({
      index: Number.isFinite(s.index) ? s.index : 0,
      bar: Math.max(1, Math.floor(s.bar)),
      bars: Math.max(1, Math.floor(s.bars)),
      label: (s.label ?? '').trim() || `M${Math.max(1, Math.floor(s.bar))}`,
      last: Boolean(s.last),
    }))
    .sort((a, b) => a.bar - b.bar || a.index - b.index);

  if (!normalised.length) {
    return { rows: [], ticks: [], totalBars: 0, totalPx: 0, pxPerBar: 0 };
  }

  const maxBars = normalised.reduce((m, s) => Math.max(m, s.bars), 1);
  const pxPerBar = maxBars > 0 ? (max - min) / maxBars : 0;

  const rows: VerticalTimelineRow[] = [];
  let top = 0;
  for (const s of normalised) {
    const heightPx = timelineRowHeight(s.bars, pxPerBar, min, max);
    rows.push({ ...s, topPx: top, heightPx, compact: heightPx < TIMELINE_ROW_COMPACT_PX });
    top += heightPx + gap;
  }
  const totalPx = top - gap;
  const totalBars = normalised.reduce((sum, s) => sum + s.bars, 0);

  return { rows, ticks: timelineRulerTicks(rows, totalBars), totalBars, totalPx, pxPerBar };
}

/** Position verticale d'une mesure absolue dans le canevas (interpolée dans la ligne qui la porte). */
export function timelineBarTopPx(rows: readonly VerticalTimelineRow[], bar: number): number | null {
  if (!rows.length || !Number.isFinite(bar)) return null;
  const b = Math.max(1, bar);
  for (const row of rows) {
    if (b >= row.bar && b < row.bar + row.bars) {
      const ratio = (b - row.bar) / row.bars;
      return row.topPx + ratio * row.heightPx;
    }
  }
  // Au-delà du dernier bloc : on écrase sur son pied, jamais une position inventée.
  const last = rows[rows.length - 1];
  if (b >= last.bar + last.bars) return last.topPx + last.heightPx;
  return rows[0].topPx;
}

/** Règle de temps : graduation tous les 4 mesures (majeure tous les 16), dans la portée réelle. */
export function timelineRulerTicks(
  rows: readonly VerticalTimelineRow[],
  totalBars: number,
  everyBars = TIMELINE_RULER_EVERY_BARS,
  majorBars = TIMELINE_RULER_MAJOR_BARS
): TimelineRulerTick[] {
  if (!rows.length) return [];
  const every = Number.isFinite(everyBars) && everyBars > 0 ? Math.floor(everyBars) : TIMELINE_RULER_EVERY_BARS;
  const majorEvery = Number.isFinite(majorBars) && majorBars > 0 ? Math.floor(majorBars) : TIMELINE_RULER_MAJOR_BARS;
  const first = rows[0].bar;
  const span = Number.isFinite(totalBars) && totalBars > 0 ? totalBars : rows.reduce((s, r) => s + r.bars, 0);
  const endBar = first + span;
  const ticks: TimelineRulerTick[] = [];
  for (let bar = Math.ceil(first / every) * every; bar < endBar; bar += every) {
    const topPx = timelineBarTopPx(rows, bar);
    if (topPx === null) continue;
    ticks.push({ bar, topPx: Math.round(topPx * 10) / 10, major: bar % majorEvery === 0 });
  }
  return ticks;
}

export interface TimelineVisibleWindow {
  firstVisible: number;
  lastVisible: number;
  hiddenAbove: number;
  hiddenBelow: number;
}

/**
 * Ce que l'écran montre réellement : lignes entièrement au-dessus, entièrement en dessous, et bornes
 * visibles. Sert au dégradé de fin et à l'indicateur « N blocs hors champ » — jamais une estimation.
 */
export function timelineVisibleWindow(
  rows: readonly VerticalTimelineRow[],
  scrollTop: number,
  viewportPx: number
): TimelineVisibleWindow {
  const top = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const height = Number.isFinite(viewportPx) ? Math.max(0, viewportPx) : 0;
  const bottom = top + height;
  let firstVisible = -1;
  let lastVisible = -1;
  let hiddenAbove = 0;
  let hiddenBelow = 0;
  let partialAbove = false;
  let partialBelow = false;
  rows.forEach((row, i) => {
    const rowTop = row.topPx;
    const rowBottom = row.topPx + row.heightPx;
    if (rowBottom <= top) {
      hiddenAbove++;
    } else if (rowTop >= bottom) {
      hiddenBelow++;
    } else {
      if (firstVisible < 0) firstVisible = i;
      lastVisible = i;
      if (rowTop < top) partialAbove = true;
      if (rowBottom > bottom) partialBelow = true;
    }
  });
  return {
    firstVisible,
    lastVisible,
    hiddenAbove: hiddenAbove + (partialAbove ? 1 : 0),
    hiddenBelow: hiddenBelow + (partialBelow ? 1 : 0),
  };
}