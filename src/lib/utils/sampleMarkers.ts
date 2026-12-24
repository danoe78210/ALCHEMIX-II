/**
 * ALC-455 — REPÈRES DE CALAGE VOCAL (Voix A → Voix B).
 *
 * Le modèle de montage d'AlcheMix II travaille en MESURES (`targetStartBar`, `sourceStartBar`,
 * `durationBars`), pas en secondes : la mesure est la seule unité qui traverse l'aimant, la grille
 * et les libellés de partition. Un repère en secondes créerait une SECONDE formule de temps à
 * côté de celle des clips — exactement la désynchronisation que la charte interdit. Les repères
 * sont donc posés en mesures ; les secondes affichées sont dérivées par la loi existante.
 *
 * Loi PURE (aucun état, aucun rune) : partagée par l'affichage et par les gestes, testée sous
 * `node --test` — aucune divergence possible entre ce que le rouleau montre et ce que le geste fait.
 */

export type VocalMarkerKind = 'start' | 'end' | 'cue';

/** Un repère de calage appartient à UNE voie (une platine + un stem) et vit à une mesure. */
export interface VocalMarker {
  id: string;
  /** Platine et stem de la voie qui PORTE le repère (ex. `A` + `vocals`). */
  deck: 'A' | 'B';
  stem: string;
  /** Mesure du repère (1 = première mesure de la séquence). */
  bar: number;
  kind: VocalMarkerKind;
  label?: string;
}

/** Ce à quoi ressemble une voie pour les lois ci-dessous (sous-ensemble structurel de `Lane`). */
export interface MarkerLaneLike {
  deck: 'A' | 'B';
  stem: string;
  /** Mesure de départ visée par chaque clip de la voie. */
  clips: Array<{ targetStartBar: number; durationBars: number }>;
}

export const VOCAL_MARKER_KINDS: readonly VocalMarkerKind[] = ['start', 'end', 'cue'] as const;

export const VOCAL_MARKER_LABELS: Record<VocalMarkerKind, string> = {
  start: 'DÉBUT',
  end: 'FIN',
  cue: 'REPÈRE',
};

/** Clé de lecture stable d'une voie (même clé que les voies de l'éditeur : `deck:stem`). */
export function markerLaneKey(marker: Pick<VocalMarker, 'deck' | 'stem'>): string {
  return `${marker.deck}:${marker.stem}`;
}

/**
 * Le repère d'un genre donné pour une voie — le DERNIER posé gagne (poser au curseur deux fois
 * au même endroit remplace, il n'empile pas deux repères contradictoires).
 * Rend `null` si la voie n'en a pas : l'appelant dit alors pourquoi le geste n'a pas eu lieu.
 */
export function markerOfKind(
  markers: readonly VocalMarker[],
  deck: 'A' | 'B',
  stem: string,
  kind: VocalMarkerKind
): VocalMarker | null {
  const found = markers
    .filter((m) => m.deck === deck && m.stem === stem && m.kind === kind)
    .sort((a, b) => a.bar - b.bar);
  return found.length ? found[found.length - 1] : null;
}

/** Paire DÉBUT/FIN d'une voie — `null` pour chacune des deux extrémités absentes. */
export function markerPair(
  markers: readonly VocalMarker[],
  deck: 'A' | 'B',
  stem: string
): { start: VocalMarker | null; end: VocalMarker | null } {
  return {
    start: markerOfKind(markers, deck, stem, 'start'),
    end: markerOfKind(markers, deck, stem, 'end'),
  };
}

/** Pose (ou remplace) un repère à une mesure : rend la liste, triée par mesure. */
export function placeVocalMarker(
  markers: readonly VocalMarker[],
  next: { deck: 'A' | 'B'; stem: string; bar: number; kind: VocalMarkerKind; label?: string },
  id: string
): VocalMarker[] {
  const bar = Number.isFinite(next.bar) ? Math.max(1, Math.round(next.bar)) : 1;
  const kept = markers.filter(
    (m) => !(m.deck === next.deck && m.stem === next.stem && m.kind === next.kind && m.bar === bar)
  );
  return [...kept, { id, deck: next.deck, stem: next.stem, bar, kind: next.kind, label: next.label }].sort(
    (a, b) => a.bar - b.bar
  );
}

/** Retire le repère d'une voie à une mesure (rend la liste inchangée si rien n'y est posé). */
export function removeVocalMarker(
  markers: readonly VocalMarker[],
  deck: 'A' | 'B',
  stem: string,
  bar: number
): VocalMarker[] {
  return markers.filter(
    (m) => !(m.deck === deck && m.stem === stem && m.bar === Math.round(bar))
  );
}

/** Mesure de départ VISÉE par une voie = celle de son clip le plus à gauche. `null` si vide. */
export function laneStartBar(lane: MarkerLaneLike): number | null {
  if (!lane.clips.length) return null;
  const bars = lane.clips.map((c) => c.targetStartBar).filter((b) => Number.isFinite(b));
  return bars.length ? Math.min(...bars) : null;
}

/** Mesure de FIN d'une voie = la plus à droite atteinte par ses clips. `null` si vide. */
export function laneEndBar(lane: MarkerLaneLike): number | null {
  if (!lane.clips.length) return null;
  const ends = lane.clips
    .map((c) => c.targetStartBar + c.durationBars)
    .filter((b) => Number.isFinite(b));
  return ends.length ? Math.max(...ends) : null;
}

/**
 * GESTE 1 — « ALIGNER LE DÉBUT DE CETTE VOIX SUR CE REPÈRE ».
 * Rend le décalage EN MESURES à appliquer à la voie pour que son clip le plus à gauche commence
 * pile sur `markerBar`. `null` quand le geste n'a pas de sens (voie vide, repère non fini) :
 * l'appelant annonce alors le refus au lieu de déplacer pour rien.
 */
export function alignLaneDeltaBars(lane: MarkerLaneLike, markerBar: number): number | null {
  const from = laneStartBar(lane);
  if (from === null || !Number.isFinite(markerBar)) return null;
  const delta = markerBar - from;
  return delta === 0 ? 0 : delta;
}

/**
 * GESTE 2 — « CADRER CETTE VOIX DANS LA FENÊTRE [début, fin] ».
 * Aligne l'entrée sur `startBar` puis compare la longueur de la voie à la fenêtre : `fits` dit si
 * elle tient, `overflowBars` de combien elle dépasse (0 = elle tient). Un repère de fin ABSENT ne
 * bloque pas le cadrage de l'entrée : la fenêtre est alors ouverte (`windowBars: null`).
 */
export interface FitResult {
  deltaBars: number;
  windowBars: number | null;
  laneBars: number;
  fits: boolean;
  overflowBars: number;
}

export function fitLaneToWindow(
  lane: MarkerLaneLike,
  startBar: number,
  endBar: number | null
): FitResult | null {
  const delta = alignLaneDeltaBars(lane, startBar);
  if (delta === null) return null;
  const start = laneStartBar(lane)!;
  const end = laneEndBar(lane)!;
  const laneBars = Math.max(0, end - start);
  if (endBar === null || !Number.isFinite(endBar)) {
    return { deltaBars: delta, windowBars: null, laneBars, fits: true, overflowBars: 0 };
  }
  const windowBars = Math.max(0, endBar - startBar);
  const overflowBars = Math.max(0, laneBars - windowBars);
  return { deltaBars: delta, windowBars, laneBars, fits: overflowBars === 0, overflowBars };
}

/** Phrase courte pour l'écran : une décimale, signe explicite, jamais « NaN mesure ». */
export function markerDeltaText(deltaBars: number): string {
  if (!Number.isFinite(deltaBars)) return 'décalage indéterminé';
  if (deltaBars === 0) return 'déjà alignée';
  return `${deltaBars > 0 ? '+' : ''}${Number(deltaBars.toFixed(2))} mesure(s)`;
}
