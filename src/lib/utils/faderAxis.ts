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
