// ALC-370 — COUPE-CIRCUIT AUDIO ABSOLU d'une platine de l'Orgue.
//
// Deux trous laissaient une platine audible alors que le rouleau la montrait coupée :
//  • en mode STEMS, le veto du repère (`_arrangementMutes`) écrit `eff = 0` sur un GainNode de stem,
//    mais plusieurs automates (compléments, relais vocal, presets) rouvrent ces mêmes nœuds ;
//  • en mode MONO / « Vocal Only », il n'y a AUCUN GainNode de stem : muter `vocals` ne coupe rien
//    du tout (la platine est un seul flux), et le bouton M s'allumait sans le moindre effet audible.
//
// Une seule porte ferme les deux : un GainNode `deckGate` en aval de tout (mono comme stems) et en
// amont de l'analyseur. Cette loi dit quand elle doit être fermée. Elle est PURE (aucun état, aucun
// nœud WebAudio) pour être vérifiée sous `node --test` sans DOM ni AudioContext.

/** Noms de stems qu'une platine peut porter (ordre stable, identique au Player). */
export const DECK_GATE_STEMS = ['vocals', 'drums', 'bass', 'other'] as const;

/**
 * Stems EFFECTIVEMENT présents dans le bloc courant, déduits du veto du repère.
 * Le veto encode « absent → true » : un stem non coupé est un stem joué.
 * `undefined` (partition non encore résolue) rend `null` — on ne coupe jamais sur une ignorance.
 */
export function arrangementBlockStems(veto: Partial<Record<string, boolean>> | undefined): string[] | null {
  if (!veto || (veto as Record<string, unknown>).__absent === true) return null;
  const keys = Object.keys(veto);
  if (!keys.length) return [];
  return DECK_GATE_STEMS.filter((s) => veto[s] !== true);
}

export interface DeckGateInput {
  /** La partition dicte-t-elle les gains en ce moment ? Hors partition, la porte reste ouverte. */
  inArrangement: boolean;
  /** Stems présents dans le bloc courant ; `null` = état non résolu (ne pas couper). */
  blockStems: readonly string[] | null;
  /** Mutismes EFFECTIFS de la platine (ceux que le moteur applique, pas la seule intention). */
  mutes: Partial<Record<string, boolean>>;
}

/**
 * La porte de la platine doit-elle être OUVERTE ?
 *  • hors partition → toujours ouverte (le DJ garde la main) ;
 *  • bloc non résolu → ouverte (jamais de coupure sur une ignorance) ;
 *  • bloc VIDE sur le rouleau → fermée, quel que soit le mode de lecture ;
 *  • tous les stems du bloc mutés → fermée (rien à faire passer de toute façon).
 */
export function deckGateOpen(input: DeckGateInput): boolean {
  if (!input.inArrangement) return true;
  const block = input.blockStems;
  if (!block) return true;
  if (block.length === 0) return false;
  return block.some((s) => input.mutes[s] !== true);
}

/**
 * ALC-370 — ANCRAGE de la mesure 1 d'une platine.
 *
 * `firstBeatSecOf` (arrangementPhase) privilégie l'offset de GRILLE (`gridOffsetMs`) : c'est le bon
 * choix pour aligner deux platines en phase, mais PAS pour décider où commence la partition. Un offset
 * de grille peut être un reste de geste (scrub, recalage précédent) : il ne doit jamais faire démarrer
 * la lecture à `01:15` quand la partition commence à M1. L'ancre M1 suit donc le DÉBUT MUSICAL réel
 * (`firstDownbeatSeconds`), et ne retombe sur l'offset de grille que s'il n'y a pas de downbeat connu.
 */
/**
 * ALC-371 : borne de l'ancre AUTOMATIQUE. Un downbeat détecté au-delà de 8 s n'est plus un « début de
 * morceau » : c'est une intro acoustique sans grosse caisse (Greensleeves et ses 79 s), un silence
 * d'encodage ou une levée très tardive. Sauter là ferait démarrer `M1` en plein milieu du titre — le
 * bug « Platine A démarre à 01:19 alors que le rouleau affiche M1 ».
 * En deçà de 8 s, l'ancre reste utile : elle cale `M1` sur le premier temps fort et supprime le
 * silence d'encodage (0,79 s typiquement).
 */
export const MAX_AUTO_DOWNBEAT_ANCHOR_SEC = 8;

export function arrangementAnchorSec(deck: { firstDownbeatSeconds?: number | null; gridOffsetMs?: number | null }): number {
  const fdb = deck.firstDownbeatSeconds;
  if (Number.isFinite(fdb) && (fdb as number) >= 0 && (fdb as number) <= MAX_AUTO_DOWNBEAT_ANCHOR_SEC) {
    return Math.max(0, (fdb as number));
  }
  // Downbeat absent OU trop tardif (> 8 s) : on part de 00:00. Le repli sur l'offset de grille est
  // lui aussi borné — un offset résiduel de scrub ne doit jamais décider du départ.
  const grid = deck.gridOffsetMs;
  if (Number.isFinite(grid) && (grid as number) > 0) return Math.min(MAX_AUTO_DOWNBEAT_ANCHOR_SEC, Math.max(0, (grid as number) / 1000));
  return 0;
}
