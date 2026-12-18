// ALC-324 : galvanomètres VU-mètres — mesure de niveau RÉELLE (RMS/crête en dBFS) et balistique
// d'aiguille. Module PUR (aucun accès WebAudio/DOM) : testable sous `node --test`, partagé par
// `player.ts` (`read()`) et par les façades `DeckA.svelte` / `DeckB.svelte` (animation de l'aiguille).

/** Plancher d'affichage (dBFS) : silence et fin de séquence ramènent l'aiguille en butée gauche. */
export const METER_FLOOR_DB = -60;
/**
 * ALC-326 : butée GAUCHE de l'échelle (dBFS) — à la fois le point de repos de l'aiguille et le
 * plancher MUSICAL de l'affichage. Historiquement fixé à -20 dBFS, il servait aussi de plancher
 * d'affichage (`Math.max(METER_REST_DB, rms)`) : une musique écoutée à niveau modéré (RMS typique
 * -24…-18 dBFS) était donc écrasée sur -20 et l'aiguille restait collée à quelques degrés de la
 * butée — d'où des galvanomètres « quasi immobiles » pendant la lecture. Le plancher est désormais
 * -40 dBFS : l'échelle couvre une fenêtre MUSICALE utile et chaque dB du programme fait bouger
 * l'aiguille.
 */
export const METER_REST_DB = -40;
/** ALC-326 : ancien plancher d'affichage (compatibilité des appels / documentaire). */
export const METER_LEGACY_FLOOR_DB = -20;
/** ALC-326 : fenêtre musicale de l'échelle — `METER_REST_DB` (butée gauche) à `NEEDLE_MAX_DB` (+5). */
export const METER_SPAN_DB = 45;
/** ALC-326 : amplitude angulaire totale de l'aiguille (degrés). */
export const NEEDLE_SWING_DEG = 62;
/** ALC-326 : sensibilité de l'aiguille (degrés par dB) — ~1,38°/dB sur 45 dB. */
export const NEEDLE_DEG_PER_DB = NEEDLE_SWING_DEG / METER_SPAN_DB;
/** Plafond d'affichage (dBFS) : au-delà on sature l'échelle, jamais de rotation invalide. */
export const METER_CEIL_DB = 6;
/** Balistique : attaque rapide (l'aiguille bondit) / relâchement amorti (elle retombe mollement). */
export const METER_ATTACK_MS = 30;
export const METER_RELEASE_MS = 300;
/** Maintien de crête du témoin PEAK avant décroissance (ms) et vitesse de retombée (dB/s). */
export const PEAK_HOLD_MS = 1200;
export const PEAK_DECAY_DB_PER_S = 18.75;
/** Seuil d'allumage du témoin PEAK (dBFS). */
export const PEAK_THRESHOLD_DB = 0;
/** Butées angulaires de l'aiguille (degrés) pour l'échelle `[METER_REST_DB ; 5 dBFS]`. */
export const NEEDLE_MIN_DEG = -38;
export const NEEDLE_MAX_DB = 5;
export const NEEDLE_MAX_DEG = 24;

export interface MeterReading {
  /** Niveau RMS en dBFS (≤ `METER_FLOOR_DB` quand le signal est nul). */
  rms: number;
  /** Crête vraie en dBFS. */
  peak: number;
  /** Vrai si un échantillon atteint la saturation numérique (crête ≥ 1.0 pleine échelle). */
  clipped: boolean;
}

/**
 * ALC-324 — Mesure RÉELLE d'un tampon d'analyse : RMS, crête vraie et indicateur de saturation.
 * Accepte les échantillons flottants (`getFloatTimeDomainData`, résolution pleine) ou les octets
 * signés (`getByteTimeDomainData`, repli quand la plateforme ne fournit pas de flottants) : les deux
 * voies sont converties dans la même échelle [-1 ; 1] pour que le galvanomètre soit identique.
 * Aucun accès audio ici : la fonction reçoit un tableau, elle ne lit rien.
 */
export function readMeterSamples(samples: Float32Array | Uint8Array): MeterReading {
  const n = samples?.length ?? 0;
  if (!n) return { rms: METER_FLOOR_DB, peak: METER_FLOOR_DB, clipped: false };
  const isFloat = samples instanceof Float32Array;
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = isFloat ? (samples as Float32Array)[i] : ((samples as Uint8Array)[i] - 128) / 128;
    const a = Math.abs(v);
    sum += v * v;
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sum / n);
  return { rms: dbFromAmplitude(rms), peak: dbFromAmplitude(peak), clipped: peak >= 0.999 };
}

/** Amplitude linéaire → dBFS, bornée par le plancher d'affichage (jamais `-Infinity`, jamais NaN). */
export function dbFromAmplitude(amplitude: number): number {
  const a = Number.isFinite(amplitude) ? Math.abs(amplitude) : 0;
  if (a <= 1e-4) return METER_FLOOR_DB;
  return Math.max(METER_FLOOR_DB, Math.min(METER_CEIL_DB, 20 * Math.log10(a)));
}

/** dBFS → amplitude linéaire (borne haute 1.0 : la crête n'amplifie jamais). */
export function amplitudeFromDb(db: number): number {
  const v = Number.isFinite(db) ? db : METER_FLOOR_DB;
  if (v <= METER_FLOOR_DB) return 0;
  return Math.min(1, Math.pow(10, v / 20));
}

/**
 * ALC-324 — Balistique d'un galvanomètre : une seule étape d'amortissement exponentiel
 * (`1 − e^(−dt/τ)`), τ court à la montée (attaque franche) et long à la descente (relâchement
 * amorti). C'est la loi appliquée à 60 fps par les façades : la même pour l'angle d'aiguille et pour
 * le niveau moyen affiché, donc testable en dehors du navigateur.
 */
export function easeMeterValue(
  current: number,
  target: number,
  dtSeconds: number,
  opts?: { attackMs?: number; releaseMs?: number; floorDb?: number; ceilDb?: number }
): number {
  const attackMs = Number.isFinite(opts?.attackMs) ? Math.max(1, opts!.attackMs!) : METER_ATTACK_MS;
  const releaseMs = Number.isFinite(opts?.releaseMs) ? Math.max(1, opts!.releaseMs!) : METER_RELEASE_MS;
  const floor = Number.isFinite(opts?.floorDb) ? opts!.floorDb! : METER_FLOOR_DB;
  const ceil = Number.isFinite(opts?.ceilDb) ? opts!.ceilDb! : METER_CEIL_DB;
  const cur = clampDb(Number.isFinite(current) ? current : floor, floor, ceil);
  const tgt = clampDb(Number.isFinite(target) ? target : floor, floor, ceil);
  const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? Math.min(0.25, dtSeconds) : 1 / 60;
  const tau = (tgt > cur ? attackMs : releaseMs) / 1000;
  const next = cur + (tgt - cur) * (1 - Math.exp(-dt / tau));
  return clampDb(next, floor, ceil);
}

/** Borne une valeur en dB dans l'échelle d'affichage (évite toute rotation invalide). */
export function clampDb(db: number, floor = METER_FLOOR_DB, ceil = METER_CEIL_DB): number {
  if (!Number.isFinite(db)) return floor;
  return Math.max(floor, Math.min(ceil, db));
}

/**
 * Angle de l'aiguille (degrés) pour un niveau en dB : butée gauche à `METER_REST_DB` et moins,
 * échelle linéaire jusqu'à `NEEDLE_MAX_DB`, bornée des deux côtés — jamais de rotation aberrante
 * (`-Infinity`, `NaN`) même sur un niveau corrompu.
 */
export function needleAngleForDb(db: number, restDb = METER_REST_DB): number {
  const d = clampDb(Number.isFinite(db) ? db : restDb, METER_FLOOR_DB, METER_CEIL_DB);
  const span = Math.max(1, NEEDLE_MAX_DB - restDb);
  const deg = NEEDLE_MIN_DEG + ((d - restDb) * (NEEDLE_MAX_DEG - NEEDLE_MIN_DEG)) / span;
  return Math.max(NEEDLE_MIN_DEG, Math.min(NEEDLE_MAX_DEG, deg));
}

/**
 * ALC-324 — État du témoin PEAK : un pic ≥ seuil allume le témoin **et** (re)lance un maintien de
 * `holdSeconds` (1,2 s) ; pendant le maintien, le témoin reste allumé même si le niveau est déjà
 * retombé (c'est tout l'intérêt d'un témoin de crête) ; le niveau de maintien, lui, décroît à
 * `decayDbPerS` pour l'affichage. Fonction PURE : renvoie le nouvel état à mémoriser.
 */
export function nextPeakState(
  state: { holdDb: number; lit: boolean; holdLeftSeconds: number },
  peakDb: number,
  dtSeconds: number,
  opts?: { holdSeconds?: number; decayDbPerS?: number; thresholdDb?: number }
): { holdDb: number; lit: boolean; holdLeftSeconds: number } {
  const holdSeconds = Number.isFinite(opts?.holdSeconds) ? Math.max(0, opts!.holdSeconds!) : PEAK_HOLD_MS / 1000;
  const decay = Number.isFinite(opts?.decayDbPerS) ? Math.max(0, opts!.decayDbPerS!) : PEAK_DECAY_DB_PER_S;
  const threshold = Number.isFinite(opts?.thresholdDb) ? opts!.thresholdDb! : PEAK_THRESHOLD_DB;
  const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? Math.min(0.25, dtSeconds) : 1 / 60;
  const holdDb = clampDb(Number.isFinite(state?.holdDb) ? state.holdDb : METER_FLOOR_DB);
  const left = Math.max(0, Number.isFinite(state?.holdLeftSeconds) ? state!.holdLeftSeconds! : 0);
  const peak = clampDb(Number.isFinite(peakDb) ? peakDb : METER_FLOOR_DB);
  if (peak >= threshold) {
    return { holdDb: Math.max(holdDb, peak), lit: true, holdLeftSeconds: holdSeconds };
  }
  const remaining = Math.max(0, left - dt);
  return {
    holdDb: Math.max(METER_FLOOR_DB, holdDb - decay * dt),
    lit: remaining > 0,
    holdLeftSeconds: remaining,
  };
}

/** ALC-324 : état initial du témoin PEAK (aucun pic détecté). */
export function peakStateRest(): { holdDb: number; lit: boolean; holdLeftSeconds: number } {
  return { holdDb: METER_FLOOR_DB, lit: false, holdLeftSeconds: 0 };
}

/** ALC-324 : état de repos complet d'un galvanomètre (arrêt de lecture, fin de séquence). */
export function meterRestState(): { displayDb: number; holdDb: number; lit: boolean; angle: number } {
  return {
    displayDb: METER_REST_DB,
    holdDb: METER_FLOOR_DB,
    lit: false,
    angle: needleAngleForDb(METER_REST_DB),
  };
}

/** ALC-326 : zone musicale d'un niveau RMS, pour colorer l'aiguille et l'arc (lisibilité). */
export type MeterZone = 'quiet' | 'nominal' | 'hot' | 'clip';

/** ALC-326 : zone d'un niveau — `quiet` (< -30 dB), `nominal` (-30…-9), `hot` (-9…0), `clip` (≥ 0). */
export function meterZoneForDb(db: number): MeterZone {
  const d = Number.isFinite(db) ? db : METER_FLOOR_DB;
  if (d >= PEAK_THRESHOLD_DB) return 'clip';
  if (d >= -9) return 'hot';
  if (d >= -30) return 'nominal';
  return 'quiet';
}

/**
 * ALC-326 — Balayage ANGULAIRE réellement parcouru entre deux niveaux (degrés, valeur absolue) :
 * `needleTravelDeg(-24, -12)` = 16,6° environ. Sert de garde-fou de réactivité (une musique jouée
 * doit faire voyager l'aiguille de plusieurs degrés entre un passage calme et un fort).
 */
export function needleTravelDeg(dbLow: number, dbHigh: number): number {
  return Math.abs(needleAngleForDb(dbHigh) - needleAngleForDb(dbLow));
}

// ── ALC-327 : face du galvanomètre ALIGNÉE sur l'échelle RÉELLE de l'aiguille ────────────────────
//
// Après ALC-326, l'aiguille balaie `METER_REST_DB` (-40) → `NEEDLE_MAX_DB` (+5), mais la face
// imprimée du galvanomètre était restée graduée `-20 … +5` (marques posées par `justify-between`,
// donc également réparties). Résultat : la butée gauche (-40 dB) n'était pas graduée, la marque
// « -20 » collait au bord, et l'aiguille à -20 dBFS (déjà à 44 % du balayage) semblait « lire à
// côté » — le mouvement ne se lisait contre aucune marque juste. Ces deux helpers POSITIONNENT les
// graduations avec la MÊME loi linéaire que l'aiguille : la face et l'aiguille ne peuvent plus
// diverger.

/** ALC-327 : repère imprimé de la face — niveau (dBFS) et libellé. */
export interface GaugeTick {
  db: number;
  label: string;
}

/** ALC-327 : graduations couvrant toute l'échelle de l'aiguille, **butée incluse**. */
export const GAUGE_TICK_MARKS: readonly GaugeTick[] = [
  { db: METER_REST_DB, label: '-40' },
  { db: -30, label: '-30' },
  { db: -20, label: '-20' },
  { db: -12, label: '-12' },
  { db: -6, label: '-6' },
  { db: 0, label: '0' },
  { db: NEEDLE_MAX_DB, label: '+5 dB' },
];

/**
 * ALC-327 — Position 0..100 (%) d'une graduation sur la face, par la MÊME loi linéaire que
 * `needleAngleForDb` (`METER_REST_DB` → 0 %, `NEEDLE_MAX_DB` → 100 %). Une graduation et l'aiguille
 * pour le même niveau tombent donc au même endroit. Entrée non finie → butée gauche.
 */
export function needleSweepPct(db: number, restDb = METER_REST_DB): number {
  const span = Math.max(1, NEEDLE_MAX_DB - restDb);
  const d = clampDb(Number.isFinite(db) ? db : restDb, METER_FLOOR_DB, METER_CEIL_DB);
  return Math.max(0, Math.min(100, ((d - restDb) / span) * 100));
}
