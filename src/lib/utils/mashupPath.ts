/**
 * ALC-364 : PARCOURS DÉBUTANT EN QUATRE ÉTAPES — une seule loi pure, appliquée à la vue Orgue.
 *
 * Le constat de l'audit : rien à l'écran ne dit dans quel ordre faire les choses. Un DJ qui découvre
 * l'application voyait simultanément « ARRÊT M1 », « SEPARER », « GENERER », « IMPORTER JSON »,
 * « EFFACER », « ECOUTER » — soit douze commandes de même poids, sans hiérarchie. Ici, l'ordre est
 * écrit une fois : CHARGER → SÉPARER → PARTITION → ÉCOUTER, l'étape courante mise en avant.
 *
 * Aucune donnée inventée : les quatre indicateurs sont ceux du moteur (`deckA.filePath`,
 * `stemsStatus === 'ready'`, `activeArrangementScore`, `isArrangementRunning`).
 */

export type MashupStepId = 'load' | 'separate' | 'plan' | 'listen';

export interface MashupPathInput {
  aLoaded: boolean;
  bLoaded: boolean;
  /** Les stems des DEUX platines sont séparés (statut du moteur, pas une supposition). */
  stemsReady: boolean;
  /** Une partition est chargée (générée, collée ou importée). */
  hasScore: boolean;
  /** La partition tourne (elle a été lancée par la touche ÉCOUTER). */
  playing: boolean;
}

export interface MashupPathStep {
  id: MashupStepId;
  /** Numéro affiché (1 à 4). */
  index: number;
  label: string;
  /** Ce qu'il faut faire, dit à un débutant — sans jargon. */
  hint: string;
  state: 'faite' | 'maintenant' | 'a-venir';
  /** Libellé du bouton d'action de l'étape, ou `null` quand il n'y a rien à presser (charger un morceau se fait sur la platine). */
  action: string | null;
}

export interface MashupPathReport {
  steps: MashupPathStep[];
  /** L'étape courante (la première non faite), ou `null` quand tout est fait. */
  now: MashupPathStep | null;
  /** Tout est en place : la partition tourne. */
  complete: boolean;
}

/** Les quatre étapes, dans l'ordre, avec leur libellé et leur conseil — le seul endroit où l'ordre est écrit. */
const STEPS: readonly { id: MashupStepId; label: string; hint: string; action: string | null }[] = [
  {
    id: 'load',
    label: 'CHARGER A ET B',
    hint: 'ouvrez un morceau sur chaque platine (bouton de la platine)',
    action: null,
  },
  {
    id: 'separate',
    label: 'SÉPARER LES VOIX',
    hint: 'séparez les stems des deux morceaux : voix, batterie, basse, reste',
    action: 'SÉPARER',
  },
  {
    id: 'plan',
    label: 'ÉCRIRE LA PARTITION',
    hint: 'laissez l’IA écrire la partition, ou importez votre JSON',
    action: 'GÉNÉRER',
  },
  {
    id: 'listen',
    label: 'ÉCOUTER',
    hint: 'écoutez, puis ajustez un repère : le mashup se règle à l’oreille',
    action: 'ÉCOUTER',
  },
];

/**
 * État du parcours pour la situation réelle. Les étapes se valident dans l'ORDRE : une partition écrite
 * sans stems séparés ne fait pas avancer le parcours (l'étape SÉPARER reste l'étape courante), car c'est
 * l'ordre dans lequel le moteur peut effectivement jouer.
 */
export function mashupPath(input: MashupPathInput): MashupPathReport {
  const done: Record<MashupStepId, boolean> = {
    load: input.aLoaded && input.bLoaded,
    separate: input.stemsReady,
    plan: input.hasScore,
    listen: input.playing,
  };
  // Un verrou d'ordre : on ne peut pas atteindre une étape si la précédente n'est pas faite.
  const state: MashupStepId[] = [];
  for (const s of STEPS) {
    state.push(s.id);
    if (!done[s.id]) break;
  }
  const lastReached = state[state.length - 1];
  let nowAssigned = false;
  const steps: MashupPathStep[] = STEPS.map((s, i) => {
    const isDone = done[s.id] && state.includes(s.id);
    let st: MashupPathStep['state'];
    if (isDone) st = 'faite';
    else if (s.id === lastReached && !nowAssigned) {
      st = 'maintenant';
      nowAssigned = true;
    } else st = 'a-venir';
    return { id: s.id, index: i + 1, label: s.label, hint: s.hint, state: st, action: s.action };
  });
  const complete = STEPS.every((s) => done[s.id]);
  return {
    steps,
    now: complete ? null : (steps.find((s) => s.state === 'maintenant') ?? null),
    complete,
  };
}

/** Résumé en une ligne pour l'infobulle du parcours — dit où l'on en est, sans jargon. */
export function mashupPathSummary(report: MashupPathReport): string {
  if (report.complete) return 'Parcours terminé : A et B chargés, stems séparés, partition écrite et en écoute.';
  const n = report.now;
  if (!n) return 'Parcours en cours.';
  return `Étape ${n.index} sur ${STEPS.length} — ${n.label} : ${n.hint}.`;
}
