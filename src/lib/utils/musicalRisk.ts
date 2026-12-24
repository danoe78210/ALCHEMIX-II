// ALC-426 — SCORE DE RISQUE MUSICAL (audit croisé Ergonome + Danoé).
//
// Trois indicateurs lisibles AVANT de générer une partition, dérivés de la télémétrie DÉJÀ disponible :
// l'écart Camelot des deux tonalités, l'écart de tempo normalisé (octave repliée) et le recouvrement des
// plages chantées. Aucune donnée inventée : un indicateur dont la source manque est marqué « inconnu » et
// l'affichage montre `—`, jamais un zéro trompeur.
//
// Loi pure : bornée 0..100, jamais `NaN`, testable sans DOM ni store.

import { parseCamelot, type CamelotKey } from '$lib/audio/harmony';

/** Bornes du score, et seuils de lecture (faible / moyen / élevé). */
export const RISK_MIN = 0;
export const RISK_MAX = 100;
export const RISK_MEDIUM_THRESHOLD = 34;
export const RISK_HIGH_THRESHOLD = 67;

/** Écart de tempo normalisé (%) au-delà duquel la dérive de phrasé sature l'échelle. */
export const RISK_TEMPO_SATURATION_PCT = 12;

export type RiskLevel = 'faible' | 'moyen' | 'eleve';
export type RiskUnknown = 'inconnu';

export interface MusicalRiskInput {
  camelotA?: string | null;
  camelotB?: string | null;
  /** BPM EFFECTIFS des deux platines (octave normalisée). */
  bpmA?: number | null;
  bpmB?: number | null;
  /** Plages chantées réelles (mesures 1-indexées) — recouvrement = densité vocale. */
  spansA?: readonly { startBar: number; endBar: number }[] | null;
  spansB?: readonly { startBar: number; endBar: number }[] | null;
}

export interface MusicalRiskIndicator {
  /** Valeur bornée 0..100, ou `null` si la source manque (l'affichage écrit `—`). */
  value: number | null;
  level: RiskLevel | RiskUnknown;
  /** Explication en clair, pour l'infobulle : jamais un chiffre sans sa raison. */
  detail: string;
}

export interface MusicalRiskScore {
  collision: MusicalRiskIndicator;
  phraseDrift: MusicalRiskIndicator;
  density: MusicalRiskIndicator;
}

const clamp100 = (v: number): number => Math.max(RISK_MIN, Math.min(RISK_MAX, Math.round(v)));

function levelOf(value: number | null): RiskLevel | RiskUnknown {
  if (value === null) return 'inconnu';
  if (value >= RISK_HIGH_THRESHOLD) return 'eleve';
  if (value >= RISK_MEDIUM_THRESHOLD) return 'moyen';
  return 'faible';
}

/** Distance sur la roue Camelot (0..6) — `null` si une clé manque ou est illisible. */
/**
 * Clé Camelot LISIBLE ? `parseCamelot` ne rend jamais `null` (il replie sur `1B`) : sans ce contrôle,
 * une chaîne vide ou un brouillon (`"—"`, `"zz"`) serait lu comme une vraie tonalité et le score
 * annoncerait une collision calculée sur du vide. On exige la forme réelle `8A`, `11B`, `12a`.
 */
export function isReadableCamelot(key?: string | null): boolean {
  return typeof key === 'string' && /^\s*(1[0-2]|[1-9])\s*[ABab]\s*$/.test(key);
}

export function camelotRingDistance(a?: string | null, b?: string | null): number | null {
  if (!isReadableCamelot(a) || !isReadableCamelot(b)) return null;
  const pa = parseCamelot(a as string);
  const pb = parseCamelot(b as string);
  return camelotRingDistanceOf(pa, pb);
}

function camelotRingDistanceOf(pa: CamelotKey, pb: CamelotKey): number {
  const d = Math.abs(pa.num - pb.num);
  const ring = Math.min(d, 12 - d);
  // Même numéro mais mode opposé (relatif majeur/mineur) : la marche est réelle mais douce.
  if (ring === 0 && pa.mode !== pb.mode) return 1;
  return ring;
}

/**
 * COLLISION FRÉQUENTIELLE : distance sur la roue des tonalités. 0 cran = aucun risque ; 2 crans et
 * plus = les deux assises se marchent dessus sans protection ; au-delà de 4, la saturation est atteinte.
 */
export function collisionRisk(camelotA?: string | null, camelotB?: string | null): MusicalRiskIndicator {
  const distance = camelotRingDistance(camelotA, camelotB);
  if (distance === null) {
    return { value: null, level: 'inconnu', detail: 'Tonalités non renseignées sur les deux platines' };
  }
  const value = clamp100((distance / 4) * 100);
  return {
    value,
    level: levelOf(value),
    detail:
      distance === 0
        ? 'Même tonalité : aucun conflit harmonique attendu'
        : `${distance} cran${distance > 1 ? 's' : ''} sur la roue Camelot — protection harmonique à surveiller`,
  };
}

/**
 * DÉRIVE DE PHRASÉ : écart de tempo normalisé (octave repliée). Au-delà de
 * [`RISK_TEMPO_SATURATION_PCT`] %, l'échelle sature : c'est le seuil où la grille et le phrasé se
 * décalent assez pour s'entendre.
 */
export function phraseDriftRisk(bpmA?: number | null, bpmB?: number | null): MusicalRiskIndicator {
  const a = Number.isFinite(bpmA ?? NaN) && (bpmA as number) > 0 ? (bpmA as number) : null;
  const b = Number.isFinite(bpmB ?? NaN) && (bpmB as number) > 0 ? (bpmB as number) : null;
  if (a === null || b === null) {
    return { value: null, level: 'inconnu', detail: 'Tempo manquant sur l’une des platines' };
  }
  const deltaPct = (Math.abs(a - b) / Math.max(a, b)) * 100;
  const value = clamp100((deltaPct / RISK_TEMPO_SATURATION_PCT) * 100);
  return {
    value,
    level: levelOf(value),
    detail: `Écart de tempo normalisé : ${deltaPct.toFixed(1)} % (${a.toFixed(1)} vs ${b.toFixed(1)} BPM)`,
  };
}

/** Mesures où les deux platines chantent EN MÊME TEMPS — le seul vrai recouvrement. */
export function vocalOverlapBars(
  spansA?: readonly { startBar: number; endBar: number }[] | null,
  spansB?: readonly { startBar: number; endBar: number }[] | null
): number {
  const a = spansA ?? [];
  const b = spansB ?? [];
  let total = 0;
  for (const sa of a) {
    for (const sb of b) {
      const start = Math.max(sa.startBar, sb.startBar);
      const end = Math.min(sa.endBar, sb.endBar);
      if (end >= start) total += end - start + 1;
    }
  }
  return total;
}

/**
 * DENSITÉ : part de la portée où les deux voix se superposent. Aucune plage fournie = aucune densité
 * mesurable, et on l'annonce (`inconnu`) plutôt que d'écrire un zéro rassurant.
 */
export function densityRisk(
  spansA?: readonly { startBar: number; endBar: number }[] | null,
  spansB?: readonly { startBar: number; endBar: number }[] | null,
  axisBars?: number | null
): MusicalRiskIndicator {
  const bars = Number.isFinite(axisBars ?? NaN) && (axisBars as number) > 0 ? Math.round(axisBars as number) : null;
  const hasSpans = !!spansA?.length || !!spansB?.length;
  if (bars === null || !hasSpans) {
    return {
      value: null,
      level: 'inconnu',
      detail: 'Aucune plage chantée mesurée : densité non calculable',
    };
  }
  const overlap = vocalOverlapBars(spansA, spansB);
  const value = clamp100((overlap / bars) * 100);
  return {
    value,
    level: levelOf(value),
    detail:
      overlap === 0
        ? 'Aucun chevauchement vocal : les deux voix se relaient'
        : `${overlap} mesure${overlap > 1 ? 's' : ''} de chevauchement vocal sur ${bars}`,
  };
}

/** Les trois indicateurs, en une seule loi — l'affichage ne calcule rien lui-même. */
export function musicalRiskScore(input: MusicalRiskInput, axisBars?: number | null): MusicalRiskScore {
  return {
    collision: collisionRisk(input.camelotA, input.camelotB),
    phraseDrift: phraseDriftRisk(input.bpmA, input.bpmB),
    density: densityRisk(input.spansA, input.spansB, axisBars),
  };
}

/** Libellé court d'un indicateur : la valeur bornée, ou `—` quand la source manque. */
export function riskValueLabel(indicator: MusicalRiskIndicator): string {
  return indicator.value === null ? '—' : String(indicator.value);
}

/** Nombre d'indicateurs réellement mesurés (0..3) — « 2/3 mesurés » se dit, ne se devine pas. */
export function riskMeasuredCount(score: MusicalRiskScore): number {
  return [score.collision, score.phraseDrift, score.density].filter((i) => i.value !== null).length;
}

/**
 * Plages chantées d'UNE platine, déduites de la timeline d'une partition. Un repère dure JUSQU'AU repère
 * suivant : une voix écrite à M9 avec le repère suivant à M25 couvre donc M9..M24. Les plages qui se
 * touchent sont fusionnées. C'est la télémétrie réelle du JSON — le recouvrement mesuré est celui que la
 * partition jouera, jamais une estimation.
 */
export function vocalSpansFromTimeline(
  cues: readonly { bar: number; deckA?: readonly string[]; deckB?: readonly string[] }[] | null | undefined,
  deck: 'A' | 'B',
  axisBars?: number | null
): { startBar: number; endBar: number }[] {
  const axis = Number.isFinite(axisBars ?? NaN) && (axisBars as number) >= 1 ? Math.round(axisBars as number) : null;
  const sorted = (cues ?? [])
    .filter((c) => Number.isFinite(c.bar) && c.bar >= 1)
    .slice()
    .sort((a, b) => a.bar - b.bar);
  const spans: { startBar: number; endBar: number }[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cue = sorted[i]!;
    if (!(deck === 'A' ? cue.deckA : cue.deckB)?.includes('vocals')) continue;
    const start = cue.bar;
    const nextBar = sorted[i + 1]?.bar;
    // Fin RÉELLE : le repère suivant moins un, ou l'axe pour le dernier repère. Si aucune des deux
    // bornes n'est connue, la plage s'arrête sur sa propre mesure — on n'invente pas une durée.
    const end =
      nextBar !== undefined
        ? Math.max(start, nextBar - 1)
        : axis !== null
          ? Math.max(start, axis)
          : start;
    const last = spans[spans.length - 1];
    if (last && start <= last.endBar + 1) {
      last.endBar = Math.max(last.endBar, end);
    } else {
      spans.push({ startBar: start, endBar: end });
    }
  }
  return spans;
}
