/**
 * ALC-356 : CONFIGURATION CENTRALISÉE DES REGISTRES (STEMS) — une SEULE table pour l'identité interne,
 * le nom complet, les deux étiquettes de surface (carton perforé / touches de platine), le glyphe et
 * l'accent de thème. Elle remplace les trois tables qui divergeaient : `REGISTER_LEGEND` (rollDisplay),
 * le `Record<StemKey, string>` de `consoleDisplay` et les tableaux écrits en dur dans `DeckA/DeckB`.
 *
 * Convention : `label` est le NOM COMPLET, toujours celui de l'accessibilité (`aria-label`, `title`)
 * et de l'export ; les étiquettes courtes ne servent qu'à l'affichage du carton ou des touches.
 */
import type { StemKey } from '$lib/utils/consoleDisplay';

/** Identité interne d'un registre — jamais affichée, sert aux attributs `data-*` et aux tests. */
export type StemId = 'voix' | 'batt' | 'basse' | 'instru';

export interface StemConfig {
  /** Identité interne stable (`data-stem-id`). */
  id: StemId;
  /** Clé technique des mutes/gains du store (`deck.stemMutes`, `applyStemMutes`). */
  stem: StemKey;
  /** Nom complet — `aria-label`, `title`, export. */
  label: string;
  /** Étiquette du carton perforé (Rouleau + sélecteur de registres). */
  short: string;
  /** Étiquette des touches de stems des platines (vocabulaire du DJ, historique du pupitre). */
  deckShort: string;
  /** Étiquette des lignes de rôle du Rouleau (« Batterie + Basse + Instru ») — forme compacte. */
  roleLabel: string;
  /** Glyphe Material Symbols (déjà chargé par l'app ; pas d'SVG parallèle dont le trait divergerait). */
  symbol: string;
  /** Accent du thème sombre/doré, employé quand la platine n'impose pas sa couleur (émeraude A / bleu B). */
  accent: string;
}

/** Le carton perforé compte QUATRE registres par platine, voix en tête (ordre de lecture). */
export const STEM_CONFIG: readonly StemConfig[] = [
  { id: 'voix', stem: 'vocals', label: 'Voix', short: 'VOIX', deckShort: 'VOIX', roleLabel: 'Voix', symbol: 'mic', accent: '#f0cf8d' },
  { id: 'batt', stem: 'drums', label: 'Batterie', short: 'BATT', deckShort: 'BATT', roleLabel: 'Batterie', symbol: 'graphic_eq', accent: '#e0a860' },
  { id: 'basse', stem: 'bass', label: 'Basse', short: 'BASSE', deckShort: 'BASSE', roleLabel: 'Basse', symbol: 'waves', accent: '#c9a468' },
  { id: 'instru', stem: 'other', label: 'Instrumental', short: 'INSTRU', deckShort: 'AUTRE', roleLabel: 'Instru', symbol: 'piano', accent: '#b9a68c' },
] as const;

/** Accès par clé de store (`vocals`, `drums`, `bass`, `other`). */
const BY_KEY: Record<StemKey, StemConfig> = STEM_CONFIG.reduce(
  (acc, c) => ({ ...acc, [c.stem]: c }),
  {} as Record<StemKey, StemConfig>
);

/** Configuration d'un registre depuis la clé du store. */
export function stemConfig(stem: StemKey): StemConfig {
  return BY_KEY[stem];
}

/** Glyphe Material Symbols d'un registre. */
export function stemSymbol(stem: StemKey): string {
  return BY_KEY[stem].symbol;
}

/** NOM COMPLET d'un registre (« Voix », « Batterie », « Basse », « Instrumental »). */
export function stemLabel(stem: StemKey): string {
  return BY_KEY[stem].label;
}

/**
 * Nom accessible d'un registre pour une surface : « Voix », « Voix — Platine A », « Voix · carton ».
 * Une seule loi, pour qu'aucune surface n'invente sa variante.
 */
export function stemAriaLabel(stem: StemKey, opts: { deck?: 'A' | 'B'; surface?: 'carton' | 'platine' } = {}): string {
  const base = stemLabel(stem);
  if (opts.deck) return `${base} — Platine ${opts.deck}`;
  if (opts.surface === 'carton') return `${base} · carton perforé`;
  return base;
}

/** Libellé court du carton (`VOIX` / `BATT` / `BASSE` / `INSTRU`). */
export function stemShort(stem: StemKey): string {
  return BY_KEY[stem].short;
}

/** Table prête pour un `{#each}` de touches : `[stem, étiquette de touche, glyphe]`. */
export function stemKeyRows(): [StemKey, string, string][] {
  return STEM_CONFIG.map((c) => [c.stem, c.deckShort, c.symbol] as [StemKey, string, string]);
}
