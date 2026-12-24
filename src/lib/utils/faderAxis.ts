/**
 * ALC-377 — LOI UNIQUE DU CURSEUR (faders verticaux et horizontaux).
 *
 * Un fader de console ne ment pas : la position du capot, la valeur affichée et le point touché
 * doivent sortir de la MÊME fraction. Cette loi la calcule une fois, dans le bon sens.
 *
 * Convention verticale : 0 = bas du rail (valeur minimale), 1 = haut (valeur maximale).
 * C'est le sens physique du potentiomètre — pas le sens de lecture de l'écran, où Y croît
 * vers le bas. La conversion (1 − y) est donc faite ici, jamais dans un composant.
 */

export type FaderOrientation = 'horizontal' | 'vertical';

/** Rectangle minimal d'un rail (compatible DOMRect, sans dépendre du DOM). */
export interface RailRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/**
 * Fraction 0..1 du point touché sur le rail.
 * - horizontal : de gauche (0) à droite (1) ;
 * - vertical : du bas (0) au haut (1).
 * Un rail dégénéré (largeur ou hauteur nulle) renvoie 0 plutôt que `NaN`/`Infinity`.
 */
export function pointerFraction(
  clientX: number,
  clientY: number,
  rect: RailRect,
  orientation: FaderOrientation = 'horizontal'
): number {
  if (orientation === 'vertical') {
    if (!(rect.height > 0)) return 0;
    return clamp01(1 - (clientY - rect.top) / rect.height);
  }
  if (!(rect.width > 0)) return 0;
  return clamp01((clientX - rect.left) / rect.width);
}

/** Position du capot en pourcentage (0 = bas/gauche, 100 = haut/droite), bornée. */
export function faderCapPercent(fraction: number): number {
  return clamp01(fraction) * 100;
}

/** Valeur continue : `fraction` projetée sur `[min, max]`, arrondie à `step` décimales. */
export function faderValueAt(
  fraction: number,
  min: number,
  max: number,
  decimals = 1
): number {
  const v = min + clamp01(fraction) * (max - min);
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

/**
 * Fraction d'une valeur dans `[min, max]` — pour poser le capot depuis l'état (et non depuis la souris).
 * Sert aux dérivées `volumeNormalized` / `pitchNormalized` : même loi que la saisie, donc aucun
 * écart possible entre ce qu'on voit et ce qu'on entend.
 */
export function fractionOfValue(value: number, min: number, max: number): number {
  if (!(max > min)) return 0;
  return clamp01((value - min) / (max - min));
}

/** Sens annoncé aux lecteurs d'écran (obligatoire sur `role="slider"`). */
export function ariaOrientation(orientation: FaderOrientation): FaderOrientation {
  return orientation;
}

/**
 * ALC-428 — LOI UNIQUE DU POTENTIOMÈTRE ROTATIF.
 *
 * Mêmes principes que la loi du curseur : la position de l'index, la valeur affichée et le geste
 * sortent de la MÊME fraction. La course est circulaire (−135° à +135°, 270° de débattement), donc
 * identique sur le papier et au doigt ; seule la lecture de la fraction change (glissement vertical,
 * molette, flèches) — jamais la conversion fraction → valeur.
 */
export type PotTaper = 'linear' | 'fader';

/** Débattement total en degrés (270° : butée à −135°, butée à +135°, neutre en haut). */
export const POT_SWEEP_DEG = 270;
/** Course verticale (px) pour parcourir toute l'échelle au glissement — sensibilité de cabine. */
export const POT_DRAG_PIXELS = 140;

/** Angle de l'index pour une fraction 0..1 : −135° (min) → 0° (neutre) → +135° (max). */
export function potAngleDeg(fraction: number): number {
  return -POT_SWEEP_DEG / 2 + clamp01(fraction) * POT_SWEEP_DEG;
}

/** Fraction après un glissement vertical : vers le HAUT on augmente (sens physique). */
export function potDragFraction(startFraction: number, startY: number, currentY: number, precision = 1): number {
  const f = Number.isFinite(startFraction) ? startFraction : 0;
  const p = Number.isFinite(precision) && precision > 0 ? precision : 1;
  const dy = (Number.isFinite(startY) ? startY : 0) - (Number.isFinite(currentY) ? currentY : 0);
  return clamp01(f + (dy / POT_DRAG_PIXELS) * p);
}

/**
 * TAPER VOLUME (ALC-260-1) : la course d'un fader de console n'est pas linéaire — 0,0 dB tombe
 * exactement au milieu, la moitié gauche descend vers la coupure (−24 dB) et la droite monte à +6 dB.
 * Un potentiomètre de volume DOIT suivre cette loi, sinon le neutre n'est plus visible au centre.
 */
export function faderTaperValue(fraction: number): number {
  const f = clamp01(fraction);
  return f < 0.5 ? -24 + (f / 0.5) * 24 : (f - 0.5) * 12;
}

/** Inverse exact du taper volume (0,0 dB → 0,5). */
export function faderTaperFraction(db: number): number {
  if (!Number.isFinite(db)) return 0.5;
  if (db <= 0) return clamp01((db + 24) / 24 / 2);
  return clamp01(0.5 + db / 12);
}

/** Fraction d'une valeur selon le taper (linéaire ou volume), bornée. */
export function potFractionOfValue(value: number, min: number, max: number, taper: PotTaper = 'linear'): number {
  if (taper === 'fader') return faderTaperFraction(value);
  return fractionOfValue(value, min, max);
}

/** Valeur d'une fraction selon le taper, arrondie à `decimals` (jamais deux lois d'arrondi). */
export function potValueAt(fraction: number, min: number, max: number, taper: PotTaper = 'linear', decimals = 1): number {
  const f = 10 ** Math.max(0, Math.min(6, Math.round(decimals)));
  const raw = taper === 'fader' ? faderTaperValue(fraction) : min + clamp01(fraction) * (max - min);
  const bounded = Math.min(Math.max(raw, Math.min(min, max)), Math.max(min, max));
  return Math.round(bounded * f) / f;
}

/** Fraction du point neutre : 0,0 dB / 0 % (là où la micro-LED centrale s'allume). */
export function potNeutralFraction(min: number, max: number, taper: PotTaper = 'linear'): number {
  return potFractionOfValue(taper === 'fader' ? 0 : Math.min(Math.max(0, min), max), min, max, taper);
}

/**
 * Le potentiomètre est-il au neutre ? Le critère est la valeur AFFICHÉE, pas une distance de course :
 * la micro-LED s'allume quand l'écran dit exactement 0,0 dB / 0,0 % — jamais à côté du chiffre.
 */
export function potIsAtNeutral(value: number, decimals = 1, eps = 0): boolean {
  if (!Number.isFinite(value)) return false;
  const d = Math.max(0, Math.min(6, Math.round(decimals)));
  const half = 10 ** -d / 2;
  return Math.abs(value) <= half + Math.max(0, eps);
}

/** Pas de molette : fin par défaut, ×5 avec Maj (même geste que les flèches). */
export function potWheelStep(step: number, coarse = false): number {
  const s = Number.isFinite(step) && step > 0 ? step : 0.5;
  return coarse ? s * 5 : s;
}

/** Angles (degrés) de la couronne de graduations, du minimum au maximum. */
export function potTickAngles(count = 11): number[] {
  const n = Math.max(2, Math.min(41, Math.round(count)));
  return Array.from({ length: n }, (_, i) => potAngleDeg(i / (n - 1)));
}

/** Ce que le lecteur d'écran annonce : la valeur ET son unité, jamais un arrondi menteur. */
export function potAriaValueText(value: number, unit = '', decimals = 1, neutralWord = 'neutre'): string {
  if (!Number.isFinite(value)) return 'indisponible';
  const d = Math.max(0, Math.min(6, Math.round(decimals)));
  const v = value.toFixed(d);
  const sign = value > 0 ? '+' : '';
  const base = `${sign}${v}${unit ? ` ${unit}` : ''}`;
  return Math.abs(value) < 10 ** -d / 2 ? `${base} (${neutralWord})` : base;
}

