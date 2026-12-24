/**
 * ALC-500 — LES LOIS DE L'ATELIER WAVE STUDIO.
 *
 * Trois décisions qui ne dépendent ni du DOM ni du store, donc rejouables sous Node :
 *   · quand une platine est-elle VRAIMENT sans stems (et non « pas encore vérifiée ») ;
 *   · où tombe une coupe quand la lame est magnétique ;
 *   · comment le zoom garde sous le curseur la mesure qu'il désignait.
 */

/** Ce que l'atelier sait d'une platine côté stems. */
export interface EtatStemsEntree {
  filePath: string | null;
  stems: unknown | null;
  stemsStatus: 'idle' | 'separating' | 'ready' | 'error';
}

/**
 * L'état de stems d'une platine, du point de vue de l'ATELIER.
 *
 * Avant ce correctif, l'atelier concluait « stems absents » dès que `stems === null` — y compris
 * pendant que le cache était encore en cours de vérification, ou pendant une séparation : le repli
 * `.eflat` s'affichait alors qu'il n'y avait pas d'absence réelle.
 *
 *   'vide'        aucune piste chargée — rien à dire.
 *   'prets'       les chemins de stems sont là.
 *   'en_cours'    séparation en cours (l'état du store le dit) — pas une absence.
 *   'erreur'      la séparation a échoué — là, le repli est mérité.
 *   'absent'      piste chargée, aucun stem, et rien en cours : repli .eflat ASSUMÉ.
 */
export function etatStemsDe(d: EtatStemsEntree): 'vide' | 'prets' | 'en_cours' | 'erreur' | 'absent' {
  if (!d.filePath) return 'vide';
  if (d.stems) return 'prets';
  if (d.stemsStatus === 'separating') return 'en_cours';
  if (d.stemsStatus === 'error') return 'erreur';
  if (d.stemsStatus === 'ready') return 'prets';
  return 'absent';
}

export type AimantAtelier = 'OFF' | '1/4' | '1/2' | '1 MES' | '4 MES';

/**
 * LAME MAGNÉTIQUE — la mesure de coupe se cale sur la grille de l'aimant.
 *
 * `1/4` et `1/2` désignent un quart et une demi-mesure (4 temps par mesure) ; `1 MES` et `4 MES`
 * une et quatre mesures. La mesure d'origine est ramenée à la borne la plus proche, jamais sous 1.
 * `OFF` rend la mesure inchangée — l'aimant n'est jamais une contrainte cachée.
 */
export function aimanterBarre(barre: number, aimant: AimantAtelier): number {
  const pas = aimant === '1/4' ? 0.25 : aimant === '1/2' ? 0.5 : aimant === '1 MES' ? 1 : aimant === '4 MES' ? 4 : 0;
  const b = Number.isFinite(barre) ? barre : 1;
  if (pas <= 0) return b;
  const calcule = Math.round(b / pas) * pas;
  return Math.max(1, Math.round(calcule * 1000) / 1000);
}

/**
 * ZOOM CENTRÉ SUR LE CURSEUR.
 *
 * Quand on resserre la fenêtre, la mesure sous le pointeur doit RESTER sous le pointeur : sinon on
 * zoome vers le centre et la mesure qu'on regardait s'échappe. `delta > 0` resserre (moins de
 * mesures visibles), `delta < 0` élargit. La fenêtre reste bornée par la portée et par au moins
 * 4 mesures visibles.
 */
export function fenetreApresZoom(
  debut: number,
  fenetre: number,
  portee: number,
  barreSousCurseur: number,
  delta: number,
): { debut: number; fenetre: number } {
  const porteeSure = Math.max(1, Math.floor(portee));
  const f0 = Math.max(4, Math.min(porteeSure, Math.floor(fenetre)));
  const nouvelle = Math.max(4, Math.min(porteeSure, f0 + Math.round(delta)));
  const d0 = Math.max(1, Math.min(debut, Math.max(1, porteeSure - nouvelle + 1)));
  if (nouvelle === f0) return { debut: d0, fenetre: f0 };
  // Position relative du curseur dans la fenêtre avant (0 = bord gauche, 1 = bord droit).
  const rel = Math.min(1, Math.max(0, (barreSousCurseur - d0) / f0));
  const debut2 = Math.round(barreSousCurseur - rel * nouvelle);
  const borne = Math.max(1, Math.min(debut2, Math.max(1, porteeSure - nouvelle + 1)));
  return { debut: borne, fenetre: nouvelle };
}

/** L'état d'une PHRASE de mesures pour une platine (ALC-504). */
export type EtatPhrase = 'actif' | 'muet' | 'vide';

/**
 * ALC-504 — L'ÉTAT D'UNE PHRASE.
 *
 * Sous chaque platine, des cases identiques se lisaient comme un chapelet sans hiérarchie. Une
 * phrase a pourtant trois états nets, et un quatrième signe :
 *   · actif  : au moins un clip NOMMÉ (non muet) la traverse ;
 *   · muet   : elle est couverte, mais tout est muet ;
 *   · vide   : aucun clip ;
 *   · coupe  : une borne de clip tombe STRICTEMENT à l'intérieur de la phrase (un montage y a été
 *              taillé) — signalé à part, il ne change pas l'état.
 */
export function etatPhrase(
  clips: readonly { deck: string; targetStartBar: number; durationBars: number; muted: boolean }[],
  deck: 'A' | 'B',
  bars: readonly number[],
): { etat: EtatPhrase; coupe: boolean } {
  if (!bars.length) return { etat: 'vide', coupe: false };
  const debut = Math.min(...bars);
  const fin = Math.max(...bars) + 1; // borne exclusive
  let couvert = false;
  let actif = false;
  let coupe = false;
  for (const c of clips) {
    if (c.deck !== deck) continue;
    const d = c.targetStartBar;
    const f = c.targetStartBar + c.durationBars;
    const chevauche = d < fin - 1e-9 && f > debut + 1e-9;
    if (chevauche) {
      couvert = true;
      if (!c.muted) actif = true;
    }
    if (d > debut + 1e-9 && d < fin - 1e-9) coupe = true;
    if (f > debut + 1e-9 && f < fin - 1e-9) coupe = true;
  }
  return { etat: actif ? 'actif' : couvert ? 'muet' : 'vide', coupe };
}
