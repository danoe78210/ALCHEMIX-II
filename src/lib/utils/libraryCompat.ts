// ALC-275-1 : logique PURE de référence & tri d'affinité de la Librairie — testable sous `node --test`.
// Source de vérité de la platine de référence : l'onglet COMPATIBLE B doit TOUJOURS prendre la platine B
// comme référence (filtrage ET tri), jamais la platine A.

export type CompatFilter = 'all' | 'compatA' | 'compatB' | 'duos' | 'radar';
export type CompatSide = 'A' | 'B';

/** Ligne minimale portant les affinités A/B nécessaires au tri par référence. */
export interface LibraryAffinityRow {
  affA: number | null;
  affB: number | null;
  loaded: boolean;
}

/**
 * Platine de référence selon le filtre actif :
 * COMPATIBLE B → plaine B (si chargée) ; COMPATIBLE A / TOUS / DUOS → platine A (repli B si A vide).
 */
export function resolveReferenceSide(
  filter: CompatFilter,
  deckALoaded: boolean,
  deckBLoaded: boolean
): CompatSide {
  const prefer: CompatSide = filter === 'compatB' ? 'B' : 'A';
  if (prefer === 'B' && deckBLoaded) return 'B';
  if (deckALoaded) return 'A';
  return 'B';
}

/** Affinité effective d'une ligne pour la platine de référence (COMPATIBLE B → `affB`). */
export function affinityForSide(
  affA: number | null,
  affB: number | null,
  side: CompatSide
): number | null {
  return side === 'B' ? (affB ?? affA) : (affA ?? affB);
}

/**
 * Trie les lignes par affinité (descendante, sauf `dirM = -1`) **vs la platine de référence du filtre**,
 * puis pousse les pistes déjà chargées (SUR PLATINE A/B) en bas de liste — jamais un score vs la
 * mauvaise platine, jamais un morceau déjà chargé mélangé aux vrais partenaires.
 */
export function sortLibraryRows<R extends LibraryAffinityRow>(
  rows: R[],
  filter: CompatFilter,
  deckALoaded: boolean,
  deckBLoaded: boolean,
  dirM: 1 | -1
): R[] {
  const side = resolveReferenceSide(filter, deckALoaded, deckBLoaded);
  const arr = [...rows];
  // Tri stable natif : à affinité égale, l'ordre d'origine (lignes `visibleRows`) est conservé.
  arr.sort(
    (a, b) =>
      ((affinityForSide(a.affA, a.affB, side) ?? -1) - (affinityForSide(b.affA, b.affB, side) ?? -1)) * dirM
  );
  const loaded = arr.filter((r) => r.loaded);
  if (loaded.length > 0) {
    const rest = arr.filter((r) => !r.loaded);
    arr.length = 0;
    arr.push(...rest, ...loaded);
  }
  return arr;
}