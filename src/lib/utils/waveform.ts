/**
 * ALC-491 — LOI PURE DE RENDU D'ENVELOPPE.
 *
 * Le canvas ne calcule rien : il peint. Le découpage d'une enveloppe en colonnes est une RÈGLE — elle
 * se teste sans canvas, sans audio et sans navigateur, et elle est la même pour les pics et pour le RMS.
 *
 * `waves` vient du cache partagé (`loadStemWaves`) : une seule lecture disque par (chemin, finesse),
 * quel que soit le nombre de tracés.
 */

import type { StemWaves } from '$lib/audio/stemEnvelope';

/** Une colonne de rendu : la crête (pic) et la valeur efficace (RMS), toutes deux dans [0, 1]. */
export interface EnvelopeColumn {
  peak: number;
  rms: number;
}

/**
 * Découpe une enveloppe en `columns` colonnes sur la fenêtre [from, to] (fractions de l'enveloppe).
 *
 * - Une fenêtre vide ou inversée rend `columns` colonnes à zéro : l'appelant garde son repli.
 * - Chaque colonne prend le MAXIMUM des bins qu'elle couvre : réduire une forme d'onde ne doit jamais
 *   faire disparaître une crête, sinon l'écran mentirait sur le signal.
 * - Le RMS est moyenné en énergie (racine de la moyenne des carrés), pas en amplitude : c'est la même
 *   grandeur que celle mesurée à la source.
 */
export function envelopeColumns(
  waves: StemWaves | null | undefined,
  from: number,
  to: number,
  columns: number,
): EnvelopeColumn[] {
  const n = Math.max(1, Math.floor(columns));
  const vide = (): EnvelopeColumn[] => Array.from({ length: n }, () => ({ peak: 0, rms: 0 }));
  if (!waves || !waves.peaks?.length || !waves.rms?.length) return vide();

  const total = Math.min(waves.peaks.length, waves.rms.length);
  const a = Math.max(0, Math.min(1, Number.isFinite(from) ? from : 0));
  const b = Math.max(0, Math.min(1, Number.isFinite(to) ? to : 1));
  if (b <= a) return vide();

  const debut = a * total;
  const fin = b * total;
  const largeur = (fin - debut) / n;
  if (!(largeur > 0)) return vide();

  const out: EnvelopeColumn[] = [];
  // ALC-504 — EFFET DE PEIGNE. Quand l'écran a plus de colonnes que la fenêtre n'a de bins
  // (`largeur < 1`), l'ancienne boucle répétait le MÊME bin sur plusieurs colonnes : chaque barre
  // avait la même hauteur que sa voisine, d'où un escalier taillé à la hache. On interpole alors
  // linéairement au centre de la colonne — la silhouette suit le signal au lieu de le recopier.
  if (largeur < 1) {
    const lire = (t: number): number => {
      const i = Math.max(0, Math.min(total - 1, t));
      const i0 = Math.floor(i);
      const i1 = Math.min(total - 1, i0 + 1);
      const f = i - i0;
      return (waves!.peaks![i0] ?? 0) * (1 - f) + (waves!.peaks![i1] ?? 0) * f;
    };
    const lireRms = (t: number): number => {
      const i = Math.max(0, Math.min(total - 1, t));
      const i0 = Math.floor(i);
      const i1 = Math.min(total - 1, i0 + 1);
      const f = i - i0;
      return (waves!.rms![i0] ?? 0) * (1 - f) + (waves!.rms![i1] ?? 0) * f;
    };
    for (let c = 0; c < n; c++) {
      const centre = debut + (c + 0.5) * largeur;
      out.push({ peak: lire(centre), rms: lireRms(centre) });
    }
    return out;
  }
  for (let c = 0; c < n; c++) {
    const i0 = Math.floor(debut + c * largeur);
    const i1 = Math.max(i0 + 1, Math.floor(debut + (c + 1) * largeur));
    let peak = 0;
    let somme = 0;
    let compte = 0;
    for (let i = i0; i < i1 && i < total; i++) {
      if (i < 0) continue;
      const p = waves.peaks[i] ?? 0;
      const r = waves.rms[i] ?? 0;
      if (p > peak) peak = p;
      somme += r * r;
      compte += 1;
    }
    out.push({ peak, rms: compte > 0 ? Math.sqrt(somme / compte) : 0 });
  }
  return out;
}

/** Hauteur en pixels d'une colonne, bornée à la zone de dessin (jamais hors cadre). */
export function columnHeight(valeur: number, hauteur: number): number {
  const v = Number.isFinite(valeur) ? Math.max(0, Math.min(1, valeur)) : 0;
  return Math.max(0, Math.min(hauteur, v * hauteur));
}

/** Le facteur de netteté du canvas, borné à 3 comme le veut le contrat de rendu du projet. */
export function pixelRatio(device: number): number {
  return Math.max(1, Math.min(3, Number.isFinite(device) ? device : 1));
}

/**
 * ALC-504 — CALIBRATION PAR REGISTRE.
 *
 * Une normalisation plate écrasait la Platine B (quatre registres au même niveau apparent : la voix,
 * déjà forte, paraissait partout, et le reste s'écrasait) ou laissait la Platine A en bâtons
 * presque plats. Chaque registre a sa dynamique propre : on ramène son maximum visible vers une
 * CIBLE propre au registre, avec un GAIN PLAFONNÉ — sans quoi un souffle de silence deviendrait
 * une montagne.
 */
export const CIBLES_REGISTRE: Record<string, number> = {
  vocals: 0.86,
  drums: 0.96,
  bass: 0.9,
  other: 0.8,
};

export function calibrerColonnes(
  colonnes: readonly EnvelopeColumn[],
  cible = 0.9,
  gainMax = 6,
): EnvelopeColumn[] {
  if (!colonnes.length) return [];
  let max = 0;
  for (const c of colonnes) if (c.peak > max) max = c.peak;
  // Silence réel : aucune amplification — on ne fabrique pas de signal à partir de rien.
  if (!(max > 1e-4)) return colonnes.map(() => ({ peak: 0, rms: 0 }));
  const gain = Math.min(gainMax, Math.max(1, cible / max));
  const borne = (v: number) => Math.max(0, Math.min(1, v * gain));
  return colonnes.map((c) => ({ peak: borne(c.peak), rms: borne(c.rms) }));
}

/** Contraste transitoire vs fond : rapport crête/RMS, borné à [0,1]. */
export function indiceTransitoire(c: EnvelopeColumn): number {
  const p = Number.isFinite(c.peak) ? c.peak : 0;
  const r = Number.isFinite(c.rms) ? c.rms : 0;
  if (p <= 1e-4) return 0;
  return Math.max(0, Math.min(1, (p - r) / p));
}
