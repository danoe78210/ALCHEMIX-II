/**
 * ALC-470 (Méthode Ultime, NA7HANMUSIC) : RÉPARTITION DE LA CORRECTION DE TONALITÉ.
 *
 * Le tutoriel le dit mieux que moi : « Arc est en sol mineur, donc en principe je n'ai qu'à pitcher
 * l'a cappella de Fightback sur sol mineur — mais Fightback est en majeur, et je ne veux pas pitcher
 * l'a cappella de trois demi-tons vers le bas. J'ai donc monté Arc de DEUX demi-tons et descendu
 * Fightback d'UN SEUL » (100 cents = 1 demi-ton). C'est exactement une répartition : au lieu de faire
 * porter 3 demi-tons à une seule platine, on partage la correction, et chaque platine s'éloigne moins
 * de sa tonalité d'origine — donc moins de voix dénaturée.
 *
 * La loi cherche le couple de décalages (en demi-tons) qui amène les deux tonalités sur la MÊME clé en
 * minimisant le PLUS GRAND déplacement (et non la somme) : c'est la platine la plus éloignée qui décide
 * de la transparence du résultat.
 *
 * Elle ne calcule rien d'autre : l'APPLICATION d'un décalage de tonalité libre n'est pas exposée par le
 * moteur (le Key Lock compense le décalage de vitesse, il ne pose pas une transposition choisie). C'est
 * un calculateur — il dit quoi faire, en demi-tons et en cents.
 */

export interface KeySplitPlan {
  ok: boolean;
  fromA: string;
  fromB: string;
  /** Décalages à appliquer, en demi-tons (signés). */
  shiftA: number;
  shiftB: number;
  /** Tonalités atteintes, en notation Camelot. */
  toA: string;
  toB: string;
  /** Le plus grand des deux déplacements, en demi-tons — c'est lui qui décide de la transparence. */
  maxSemitones: number;
  /** Équivalent en cents du plus grand déplacement (100 cents = 1 demi-ton). */
  maxCents: number;
  threshold: number;
  transparent: boolean;
  alreadyCompatible: boolean;
  label: string;
  detail: string;
}

const SEARCH = 5; // au-delà de cinq demi-tons, ce n'est plus un mashup mais un exercice de style

const rot = (num: number, s: number): number => ((((num - 1 + s) % 12) + 12) % 12) + 1;

function parse(code: string): { num: number; mode: 'A' | 'B' } | null {
  const m = (code || '').toUpperCase().match(/(\d{1,2})([AB])/);
  if (!m) return null;
  const num = Math.min(12, Math.max(1, parseInt(m[1], 10) || 0));
  if (!num) return null;
  return { num, mode: m[2] === 'A' ? 'A' : 'B' };
}

const named = (num: number, mode: 'A' | 'B'): string => `${num}${mode}`;
const signed = (v: number): string => `${v >= 0 ? '+' : ''}${v}`;
const dt = (v: number): string => `${v} demi-ton${Math.abs(v) > 1 ? 's' : ''}`;

export function splitKeyMatch(args: {
  camelotA: string;
  camelotB: string;
  thresholdSemitones?: number;
}): KeySplitPlan {
  const thr = Number.isFinite(args.thresholdSemitones ?? NaN) ? Math.abs(args.thresholdSemitones as number) : 2;
  const a = parse(args.camelotA);
  const b = parse(args.camelotB);
  if (!a || !b) {
    return {
      ok: false, fromA: args.camelotA || '—', fromB: args.camelotB || '—', shiftA: 0, shiftB: 0,
      toA: '—', toB: '—', maxSemitones: 0, maxCents: 0, threshold: thr, transparent: false,
      alreadyCompatible: false, label: 'CLÉS · INDISPONIBLES',
      detail: 'Les deux tonalités ne sont pas lisibles : renseigner les clés des deux platines.',
    };
  }
  const alreadyCompatible = a.num === b.num; // même numéro Camelot = clé identique ou relative
  let best: { sa: number; sb: number } | null = null;
  let bestMax = Number.POSITIVE_INFINITY;
  let bestSum = Number.POSITIVE_INFINITY;
  for (let sa = -SEARCH; sa <= SEARCH; sa++) {
    for (let sb = -SEARCH; sb <= SEARCH; sb++) {
      if (rot(a.num, sa) !== rot(b.num, sb)) continue;
      const m = Math.max(Math.abs(sa), Math.abs(sb));
      const s = Math.abs(sa) + Math.abs(sb);
      // On minimise d'abord le PLUS GRAND déplacement, puis la somme — donc on partage plutôt que
      // d'écraser une seule platine.
      // À égalité de correction maximale (les deux répartitions « +2 / −1 » et « +1 / −2 » le sont),
      // on garde la PREMIÈRE trouvée en balayant sa puis sb : la platine A bouge le moins possible.
      if (m < bestMax || (m === bestMax && s < bestSum)) {
        bestMax = m;
        bestSum = s;
        best = { sa, sb };
      }
    }
  }
  if (!best) best = { sa: 0, sb: 0 };
  const shiftA = alreadyCompatible ? 0 : best.sa;
  const shiftB = alreadyCompatible ? 0 : best.sb;
  const toA = named(rot(a.num, shiftA), a.mode);
  const toB = named(rot(b.num, shiftB), b.mode);
  const maxSemitones = Math.max(Math.abs(shiftA), Math.abs(shiftB));
  const transparent = alreadyCompatible || maxSemitones <= thr;
  const label = alreadyCompatible
    ? `CLÉS ${named(a.num, a.mode)} · ${named(b.num, b.mode)} · COMPATIBLES`
    : `CLÉS RÉPARTIES · A ${signed(shiftA)} / B ${signed(shiftB)} demi-tons${transparent ? '' : ' · HORS SEUIL'}`;
  const detail = alreadyCompatible
    ? `Les deux tonalités sont déjà compatibles (${named(a.num, a.mode)} et ${named(b.num, b.mode)} : même numéro Camelot, clé identique ou relative). Aucune correction de tonalité à appliquer.`
    : `Tonalités ${named(a.num, a.mode)} et ${named(b.num, b.mode)} : la correction répartie est A ${signed(shiftA)} ${dt(shiftA)} et B ${signed(shiftB)} ${dt(shiftB)} — les deux se rejoignent sur ${toA}/${toB} (100 cents = 1 demi-ton, donc ${maxSemitones * 100} cents au plus sur une platine).${transparent ? '' : ` Au-delà de ${dt(thr)}, la correction s'entend : accepter un mashup plus lointain, ou choisir un autre duo.`}`;
  return {
    ok: true, fromA: named(a.num, a.mode), fromB: named(b.num, b.mode), shiftA, shiftB, toA, toB,
    maxSemitones, maxCents: maxSemitones * 100, threshold: thr, transparent, alreadyCompatible,
    label, detail,
  };
}
