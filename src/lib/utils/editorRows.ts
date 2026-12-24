// ALC-385 — LOIS DE L'ÉDITEUR DE PARTITION (vues unifiées « 1 ligne = 1 bloc »).
// Tout ce qui décide de l'APPARENCE d'une rangée ou d'un segment de la mini-carte sort d'ici :
// des fonctions pures, testables sans DOM, consommées par `ArrangementEditorModal.svelte`.
// Aucune règle de couleur ou de forme n'est écrite deux fois (vue vs légende).

export type FilterValue = 'none' | 'hpf' | 'lpf';

/** Cycle du micro-bouton de filtre : Ø → ↗ HPF → ↘ LPF → Ø (un clic = un cran, jamais de menu). */
export function cycleFilterValue(value: FilterValue): FilterValue {
  if (value === 'none') return 'hpf';
  if (value === 'hpf') return 'lpf';
  return 'none';
}

/** Glyphe du filtre — le même dans le bouton, l'infobulle et la légende. */
export function filterGlyph(value: FilterValue): string {
  if (value === 'hpf') return '↗ HPF';
  if (value === 'lpf') return '↘ LPF';
  return 'Ø';
}

/** Nom complet pour `aria-label` / `title` : le glyphe ne doit jamais être la seule explication. */
export function filterName(value: FilterValue): string {
  if (value === 'hpf') return 'passe-haut — retire les basses';
  if (value === 'lpf') return 'passe-bas — adoucit l’aigu';
  return 'aucun filtre';
}

/**
 * Ce que porte un bloc, en une seule classification :
 * - `silence`      : les huit stems sont éteints — la rangée montre la trame SILENCE ;
 * - `instrumental` : aucune voix, mais au moins un instrument — c'est une RESPIRATION, et les
 *                    pastilles restent ÉDITABLES (un clic suffit à réactiver une voix) ;
 * - `voices`       : au moins une voix, sur A, sur B, ou les deux.
 */
export type BlockContent = 'silence' | 'instrumental' | 'voices';

export function blockContent(deckA: readonly string[], deckB: readonly string[]): BlockContent {
  if (deckA.length === 0 && deckB.length === 0) return 'silence';
  if (!deckA.includes('vocals') && !deckB.includes('vocals')) return 'instrumental';
  return 'voices';
}

/**
 * ALC-422 — RÔLE D'UN BLOC : la SEULE loi qui décide du badge. Elle est appelée par la rangée de la
 * table ET par la mini-carte du haut, si bien qu'un segment ne peut plus annoncer « Voix A » quand la
 * pastille `VOIX` de la platine A est éteinte (c'était l'écart constaté sur M65 : la mini-carte
 * retombait sur son état par défaut `a` faute de voix détectée).
 */
export type BlockRole = 'VOIX A' | 'VOIX B' | 'DUO' | 'RESP.' | 'SILENCE';
export type BlockRoleTone = 'a' | 'b' | 'duo' | 'resp' | 'sil';

export interface BlockRoleInfo {
  role: BlockRole;
  tone: BlockRoleTone;
  /** Marque compacte de la mini-carte : A, B, A+B, R (respiration), S (silence). */
  mark: string;
  /** Explication complète — jamais le badge seul (accessibilité et lisibilité). */
  title: string;
}

export function blockRoleInfo(
  deckA: readonly string[],
  deckB: readonly string[]
): BlockRoleInfo {
  const voiceA = deckA.includes('vocals');
  const voiceB = deckB.includes('vocals');
  if (voiceA && voiceB) {
    return { role: 'DUO', tone: 'duo', mark: 'A+B', title: 'Duo : les deux platines portent une voix' };
  }
  if (voiceA) {
    return { role: 'VOIX A', tone: 'a', mark: 'A', title: 'Voix seule sur la platine A' };
  }
  if (voiceB) {
    return { role: 'VOIX B', tone: 'b', mark: 'B', title: 'Voix seule sur la platine B' };
  }
  if (deckA.length === 0 && deckB.length === 0) {
    return { role: 'SILENCE', tone: 'sil', mark: 'S', title: 'Silence : les huit stems sont éteints — un clic sur une pastille réactive' };
  }
  return {
    role: 'RESP.',
    tone: 'resp',
    mark: 'R',
    title: 'Respiration instrumentale : aucune voix, les instruments jouent',
  };
}

/** Rôle seul, quand seul le libellé est nécessaire. */
export function blockRole(deckA: readonly string[], deckB: readonly string[]): BlockRole {
  return blockRoleInfo(deckA, deckB).role;
}

/** Le segment de mini-carte correspondant à un rôle — correspondance STRICTE, jamais un repli. */
export function segmentKindForRole(role: BlockRole): MapSegmentKind {
  if (role === 'SILENCE') return 'sil';
  if (role === 'RESP.') return 'x';
  if (role === 'DUO') return 'ab';
  return role === 'VOIX B' ? 'b' : 'a';
}

/** Nature d'un segment de la mini-carte — cinq états, jamais un dégradé implicite. */
export type MapSegmentKind = 'sil' | 'x' | 'a' | 'b' | 'ab';

export function mapSegmentKind(input: {
  breath: boolean;
  vocalsA: boolean;
  vocalsB: boolean;
  deckA?: readonly string[];
  deckB?: readonly string[];
}): MapSegmentKind {
  // ALC-422 — quand les listes de stems sont fournies (le chemin réel de la mini-carte), le segment est
  // DÉDUIT DU MÊME RÔLE QUE LA RANGÉE : un segment vert « Voix A » implique donc toujours une voix A
  // réelle, et l'instrumental sans voix prend l'état respiration.
  if (input.deckA && input.deckB) {
    return segmentKindForRole(blockRole(input.deckA, input.deckB));
  }
  if (input.vocalsA && input.vocalsB) return 'ab';
  if (input.vocalsA) return 'a';
  if (input.vocalsB) return 'b';
  return input.breath ? 'x' : 'a';
}

/** Légende de la mini-carte : une seule liste, celle que la carte dessine. */
export const MAP_LEGEND: { kind: MapSegmentKind; label: string }[] = [
  { kind: 'a', label: 'Voix A' },
  { kind: 'b', label: 'Voix B' },
  { kind: 'ab', label: 'Duo A+B' },
  { kind: 'x', label: 'Respiration' },
  { kind: 'sil', label: 'Silence' },
];

/**
 * ALC-422 — DÉTAIL D'UN FILTRE D'ARRANGEMENT, tel qu'il est réellement enregistré dans le JSON :
 * `1400 Hz · 16t` sous le micro-bouton, `Ø` quand il n'y a aucun filtre (ou que la garde a neutralisé
 * un passe-haut orphelin). Aucune valeur inventée : la fréquence et la rampe sont celles du bloc.
 */
export function filterDetail(
  type: FilterValue,
  freqHz?: number | null,
  rampBeats?: number | null
): string {
  if (type === 'none') return 'Ø';
  const hz = typeof freqHz === 'number' && Number.isFinite(freqHz) ? Math.round(freqHz) : null;
  const ramp = typeof rampBeats === 'number' && Number.isFinite(rampBeats) ? Math.round(rampBeats) : null;
  if (hz === null && ramp === null) return '—';
  return `${hz ?? '—'} Hz · ${ramp ?? '—'}t`;
}
