// ALC-424 — LOIS PURES DE LA COUCHE « PHRASE & SOUFFLE » DU ROULEAU.
//
// Le rouleau montre les repères de la partition (le « carton perforé ») : une travée pleine se lit comme
// une phrase pleine, alors qu'un stem vocal peut n'y porter AUCUN signal réel (bloc menteur) ou être
// coupé par le DJ. Cette couche lit la partition telle qu'elle est écrite et l'enveloppe réelle des
// stems vocaux, sur l'axe `1..axe` PARTAGÉ : aucune géométrie ni aucun libellé n'est recalculé dans le
// template, et le vocabulaire de rôle est celui du reste du pupitre.
//
// Aucune dépendance au DOM ni à WebAudio : tout est testable sous `node --test`.

import { formatMixClock } from '$lib/utils/wavEncoder'; // ALC-378 : le formateur d'horloge du projet, réutilisé

/** Hauteur de la bande (la valeur du gabarit Venezia 1889, partagée avec la feuille de style). */
export const PHRASE_LAYER_HEIGHT_PX = 54;

/** Plancher typographique du projet (ALC-385) : rien ne s'écrit plus petit. */
export const PHRASE_MIN_FONT_PX = 11;

/**
 * Sous ce pic (0..1), un bloc vocal ne porte aucun signal exploitable : la partition l'annonce chanté,
 * l'enveloppe réelle dit le contraire. Mesuré, jamais supposé — un pic inconnu (`null`) n'est JAMAIS
 * déclaré vide (pas d'enveloppe disponible ≠ silence).
 */
export const PHRASE_RMS_EMPTY_PEAK = 0.02;

/**
 * ALC-425 — SEUIL DE PRÉSENCE. Entre le plancher (« rien du tout ») et ce seuil, le bloc est RÉEL mais sa
 * crête est faible : queue de réverbération, fin de phrase soufflée, retombée (« Fade Into You »). Sans
 * cette distinction, une queue de voix se dessine comme un bloc bleu plein et la lame dorée paraît en
 * retard sur ce qu'on entend. La zone est alors marquée `weak` : même courbe, présence visuelle réduite.
 */
export const PHRASE_PRESENCE_PEAK = 0.34;

/** Largeur (en mesures) de la rampe de sas dessinée de part et d'autre d'une entrée/sortie vocale. */
export const PHRASE_SAS_BARS = 2;

/** Rôle de fonction d'une zone — le vocabulaire du pupitre, pas un sigle d'atelier. */
export type PhraseZoneRole = 'base' | 'vocal-a' | 'vocal-b' | 'breath' | 'outro';

export const PHRASE_ZONE_LABELS: Record<PhraseZoneRole, string> = {
  base: 'Socle',
  'vocal-a': 'Voix A',
  'vocal-b': 'Voix B',
  breath: 'Respiration',
  outro: 'Final',
};

export interface PhraseCueInput {
  bar: number;
  stemsA: readonly string[];
  stemsB: readonly string[];
  /** Pic RMS RÉEL du stem `vocals` de chaque platine sur la fenêtre du repère (`null` = inconnu). */
  peakA?: number | null;
  peakB?: number | null;
  /** Voix coupée par le DJ (bouton de mute / veto de partition) sur cette platine. */
  djMutedA?: boolean;
  djMutedB?: boolean;
  /**
   * ALC-428 : présence MESURÉE de la fenêtre vocale (`phrasePresence`). Elle prime sur le pic seul —
   * une queue de réverbération a une crête forte mais une énergie qui s'effondre, et c'est le `weak`
   * qui doit se voir. Sans elle, la loi retombe sur l'ancien critère par pic (documenté plus bas).
   */
  presenceA?: 'empty' | 'weak' | 'full' | null;
  presenceB?: 'empty' | 'weak' | 'full' | null;
  /** ALC-430 (lot 2) : sculpture MESURÉE de la fenêtre (profil), portée par la zone pour le rendu. */
  shapeA?: PhrasePresence['shape'] | null;
  shapeB?: PhrasePresence['shape'] | null;
}

export interface PhraseZone {
  role: PhraseZoneRole;
  label: string;
  /** Bornes INCLUSIVES, en mesures 1-indexées. */
  startBar: number;
  endBar: number;
  bars: number;
  stemsA: readonly string[];
  stemsB: readonly string[];
  /** Platine qui porte la voix dans cette zone (`null` = aucune). */
  vocalDeck: 'A' | 'B' | null;
  /** Bloc annoncé chanté dont l'enveloppe réelle ne porte rien d'exploitable. */
  rmsEmpty: boolean;
  /** Voix coupée par le DJ alors que la partition l'écrit. */
  djMuted: boolean;
  /** ALC-425 : voix réelle mais sous le seuil de présence (queue, retombée, souffle de fin). */
  weak: boolean;
  /**
   * ALC-430 (lot 2) — sculpture de la zone : `decay` (attaque puis retombée), `swell` (crescendo),
   * `bed` (nappe plate), `flat` (voix pleine). `null` quand aucune mesure n'a pu être faite.
   */
  shape: PhrasePresence['shape'] | null;
  /** Pic RMS mesuré de la voix de cette zone (`null` = aucune enveloppe disponible). */
  peak: number | null;
}

/** Platine qui chante dans un repère (les deux = celle dont la voix est écrite ; la première trouvée). */
export function vocalDeckOf(stemsA: readonly string[], stemsB: readonly string[]): 'A' | 'B' | null {
  if (stemsA.includes('vocals')) return 'A';
  if (stemsB.includes('vocals')) return 'B';
  return null;
}

/**
 * Rôle d'une zone : la voix prime, puis la fermeture (dernier repère), puis la respiration — un socle
 * sans thème (`other` coupé) est une respiration, un socle complet est l'assise.
 */
export function phraseZoneRole(input: {
  stemsA: readonly string[];
  stemsB: readonly string[];
  isLast: boolean;
}): PhraseZoneRole {
  const vocals = vocalDeckOf(input.stemsA, input.stemsB);
  if (vocals === 'B') return 'vocal-b';
  if (vocals === 'A') return 'vocal-a';
  if (input.isLast) return 'outro';
  return input.stemsA.includes('other') ? 'base' : 'breath';
}

/** Un pic mesuré sous le seuil est un bloc vide ; un pic inconnu ne l'est pas. */
export function isRmsEmpty(peak: number | null | undefined): boolean {
  return typeof peak === 'number' && Number.isFinite(peak) && peak <= PHRASE_RMS_EMPTY_PEAK;
}

export interface PhraseSpan {
  bar: number;
  bars: number;
  isLast: boolean;
}

/**
 * DÉCOUPE DE L'AXE : les travées réelles des repères sur `1..axe` — UNE seule définition, partagée par
 * la construction des zones et par l'échantillonnage des enveloppes (`bars` d'un repère = mesure du
 * suivant moins la sienne ; le dernier va jusqu'à l'axe). Les repères hors axe sont écartés.
 */
export function phraseCueSpans(cues: readonly { bar: number }[], axisBars: number): PhraseSpan[] {
  const axis = Number.isFinite(axisBars) ? Math.max(1, Math.floor(axisBars)) : 1;
  const bars = [...cues]
    .filter((c) => Number.isFinite(c.bar) && c.bar >= 1 && c.bar <= axis)
    .sort((a, b) => a.bar - b.bar);
  return bars.map((cue, i) => {
    const next = bars[i + 1];
    const start = Math.max(1, Math.round(cue.bar));
    const end = next ? Math.max(start, Math.round(next.bar) - 1) : axis;
    return { bar: start, bars: Math.max(1, end - start + 1), isLast: !next };
  });
}

/**
 * ZONES DE FONCTION SUR L'AXE `1..axe`. Chaque repère donne une zone qui court jusqu'à la mesure du
 * suivant moins une ; la dernière va jusqu'à l'axe. Les zones ne se chevauchent jamais et couvrent
 * l'axe sans trou (un repère hors axe est ignoré ; un premier repère après M1 est couvert par une zone
 * d'assise implicite, faute de quoi le rouleau afficherait un blanc à son origine).
 */
export function phraseZones(cues: readonly PhraseCueInput[], axisBars: number): PhraseZone[] {
  const axis = Number.isFinite(axisBars) ? Math.max(1, Math.floor(axisBars)) : 1;
  const spans = phraseCueSpans(cues, axis);
  if (!spans.length) return [];
  const byBar = new Map<number, PhraseCueInput>();
  for (const cue of cues) {
    const bar = Math.max(1, Math.round(cue.bar));
    if (!byBar.has(bar)) byBar.set(bar, cue);
  }
  const zones: PhraseZone[] = [];
  const makeZone = (
    cue: PhraseCueInput,
    startBar: number,
    endBar: number,
    isLast: boolean
  ): PhraseZone => {
    const role = phraseZoneRole({ stemsA: cue.stemsA, stemsB: cue.stemsB, isLast });
    const vocalDeck = vocalDeckOf(cue.stemsA, cue.stemsB);
    const peak = vocalDeck === 'A' ? cue.peakA : vocalDeck === 'B' ? cue.peakB : null;
    const muted = vocalDeck === 'A' ? !!cue.djMutedA : vocalDeck === 'B' ? !!cue.djMutedB : false;
    const measured = typeof peak === 'number' && Number.isFinite(peak);
    const presence = vocalDeck === 'A' ? cue.presenceA : vocalDeck === 'B' ? cue.presenceB : null;
    const shape = vocalDeck === 'A' ? (cue.shapeA ?? null) : vocalDeck === 'B' ? (cue.shapeB ?? null) : null;
    // ALC-428 : TROIS états disjoints, décidés par la présence MESURÉE quand elle est fournie.
    const empty = presence ? presence === 'empty' : isRmsEmpty(peak);
    const weak = presence
      ? presence === 'weak'
      : measured && !!vocalDeck && peak! > PHRASE_RMS_EMPTY_PEAK && peak! < PHRASE_PRESENCE_PEAK;
    return {
      role,
      label: PHRASE_ZONE_LABELS[role],
      startBar,
      endBar,
      bars: Math.max(1, endBar - startBar + 1),
      stemsA: cue.stemsA,
      stemsB: cue.stemsB,
      vocalDeck,
      rmsEmpty: empty,
      djMuted: muted,
      // Une voix absente n'est jamais « faible » : elle est vide (ou muette), et le hachurage le dit.
      weak: !empty && !!vocalDeck && weak,
      shape,
      peak: measured ? (peak as number) : null,
    };
  };
  const first = spans[0]!;
  if (first.bar > 1) {
    zones.push(
      makeZone({ bar: 1, stemsA: ['drums', 'bass', 'other'], stemsB: [], peakA: null }, 1, first.bar - 1, false)
    );
  }
  for (const span of spans) {
    const cue = byBar.get(span.bar) ?? { bar: span.bar, stemsA: [], stemsB: [] };
    zones.push(makeZone(cue, span.bar, span.bar + span.bars - 1, span.isLast));
  }
  return zones;
}

export interface PhraseSas {
  /** Mesure du milieu de la rampe (la bascule de voix elle-même). */
  bar: number;
  /** Nombre de mesures couvertes (centrée sur la bascule). */
  bars: number;
  kind: 'in' | 'out';
}

/**
 * SAS DE TRANSITION : une rampe est dessinée de part et d'autre de chaque entrée, sortie ou relais de
 * voix — la voix ne commence ni ne s'arrête sur une arête sèche. Aucun sas n'est inventé sur une zone
 * qui ne change pas de locuteur.
 */
export function phraseSasBands(zones: readonly PhraseZone[]): PhraseSas[] {
  const out: PhraseSas[] = [];
  for (let i = 1; i < zones.length; i++) {
    const prev = zones[i - 1]!;
    const cur = zones[i]!;
    if (prev.vocalDeck === cur.vocalDeck) continue;
    const startsVoice = prev.vocalDeck === null && cur.vocalDeck !== null;
    out.push({ bar: cur.startBar, bars: PHRASE_SAS_BARS, kind: startsVoice ? 'in' : 'out' });
    if (prev.vocalDeck !== null && cur.vocalDeck !== null && prev.vocalDeck !== cur.vocalDeck) {
      // Relais d'une platine à l'autre : la rampe de sortie EST celle d'entrée, on ne la double pas.
      continue;
    }
  }
  return out;
}

/**
 * ENVELOPPE MIROIR : la silhouette d'une phrase vocale, symétrique autour de sa ligne de base, en
 * coordonnées 0..1000 (le `viewBox` de la couche). Une phrase sans signal rend une chaîne vide — la
 * couche n'affiche alors qu'un hachurage, jamais une courbe inventée.
 */
export function mirroredEnvelopePath(points: readonly number[], amplitude = 0.42): string {
  const clean = points.map((p) => (Number.isFinite(p) ? Math.max(0, Math.min(1, p)) : 0));
  if (clean.length < 2 || clean.every((p) => p <= 0)) return '';
  const n = clean.length;
  const mid = 500;
  const half = 500 * Math.max(0.05, Math.min(0.49, amplitude));
  const xs = (i: number) => (i / (n - 1)) * 1000;
  const top = clean.map((p, i) => `${xs(i).toFixed(2)},${(mid - p * half).toFixed(2)}`);
  const bottom = clean
    .map((p, i) => `${xs(i).toFixed(2)},${(mid + p * half).toFixed(2)}`)
    .reverse();
  return `M ${top.join(' L ')} L ${bottom.join(' L ')} Z`;
}

/** Horloge d'une mesure — le formateur PARTAGÉ du projet (ALC-378), jamais une seconde formule. */
export function phraseClock(bar: number, secondsPerBar: number): string {
  const secPerBar = Number.isFinite(secondsPerBar) && secondsPerBar > 0 ? secondsPerBar : 0;
  return formatMixClock(Math.max(0, (Math.max(1, bar) - 1) * secPerBar));
}

/**
 * INFOBULLE de la couche : `M12 · 0:34 · Voix B` — la mesure, l'horloge, puis le rôle (et l'état réel
 * s'il contredit la partition). Toujours au moins [`PHRASE_MIN_FONT_PX`] dans la feuille de style.
 */
export function phraseTooltip(input: {
  bar: number;
  secondsPerBar: number;
  zone: PhraseZone | null | undefined;
}): string {
  const parts = [`M${Math.max(1, Math.round(input.bar))}`, phraseClock(input.bar, input.secondsPerBar)];
  const zone = input.zone;
  if (zone) {
    parts.push(zone.label);
    if (zone.rmsEmpty) parts.push('aucun signal réel');
    if (zone.djMuted) parts.push('voix coupée par le DJ');
  }
  return parts.join(' · ');
}

/** Zone active à une mesure donnée (`null` hors couverture). */
export function phraseZoneAt(zones: readonly PhraseZone[], bar: number): PhraseZone | null {
  const b = Math.round(bar);
  return zones.find((z) => b >= z.startBar && b <= z.endBar) ?? null;
}

/**
 * ALC-425 — POINTS DE CONTRÔLE D'UNE ZONE CHANTÉE : entrée, milieu, sortie. Ce sont les seuls instants où
 * la trace de calage est émise (jamais par trame) — de quoi mesurer l'écart entre l'horloge du rouleau et
 * le média sans noyer la console.
 */
export function phraseProbeBars(zone: PhraseZone): { bar: number; cause: string }[] {
  const mid = Math.round((zone.startBar + zone.endBar) / 2);
  const probes = [
    { bar: zone.startBar, cause: 'entree' },
    { bar: mid, cause: 'milieu' },
    { bar: zone.endBar, cause: 'sortie' },
  ];
  const seen = new Set<number>();
  return probes.filter((p) => (seen.has(p.bar) ? false : (seen.add(p.bar), true)));
}

/** Barres qu'occupe la marque d'attaque (la crête chantée se lit au début de la phrase). */
export const PHRASE_ATTACK_BARS = 1;

export interface PhraseMarkers {
  /** Attaque de phrase : début de la zone chantée et force mesurée (`peak`), `null` si aucune voix. */
  attack: { bar: number; bars: number; peak: number } | null;
  /**
   * Queue de réverbération / retombée : la zone est marquée `weak`, la marque couvre la FIN de la zone
   * (là où la phrase s'éteint). `null` quand la phrase se ferme franchement ou qu'aucune voix n'est écrite.
   */
  tail: { bar: number; bars: number } | null;
}

/**
 * ALC-426 — MARQUEURS D'UNE ZONE : où la phrase COMMENCE (attaque) et, si la voix s'éteint en queue de
 * réverbération, où elle DÉCLINE. Loi pure, dérivée des seuls états déjà calculés (`vocalDeck`, `peak`,
 * `weak`) : aucun état supplémentaire à deviner, et rien à marquer sur une zone sans voix.
 */
export function phraseMarkers(zone: PhraseZone): PhraseMarkers {
  if (!zone.vocalDeck) return { attack: null, tail: null };
  const attack =
    zone.peak !== null
      ? { bar: zone.startBar, bars: Math.min(PHRASE_ATTACK_BARS, zone.bars), peak: zone.peak }
      : null;
  if (!zone.weak) return { attack, tail: null };
  const tailBars = Math.max(1, Math.floor(zone.bars / 2));
  return { attack, tail: { bar: zone.endBar - tailBars + 1, bars: tailBars } };
}

/**
 * ALC-428 — PRÉSENCE MESURÉE D'UNE FENÊTRE VOCALE : crête, énergie MOYENNE et queue.
 *
 * Le pic d'un bloc dit ce qui a SONNÉ une fois (la consonne d'attaque) ; il ne dit pas si la voix
 * tient. Une queue de réverbération a donc une crête forte et une énergie qui s'effondre — c'est ce
 * que mesure cette loi, sur les points RÉELS de l'enveloppe, sans inventer de courbe sur un proxy.
 */
export const PHRASE_PRESENCE_MEAN = 0.05;
/** Rapport queue/tête sous lequel la voix ne « tient » plus : elle s'éteint (souffle). */
export const PHRASE_TAIL_RATIO = 0.5;

export interface PhrasePresence {
  peak: number;
  mean: number;
  tailMean: number;
  headMean: number;
  /** `empty` : quasi rien · `weak` : souffle, queue ou retombée · `full` : la voix tient. */
  level: 'empty' | 'weak' | 'full';
  /**
   * ALC-430 (lot 2) — SCULPTURE de la fenêtre, lue sur le PROFIL mesuré et non sur son seul niveau :
   *  · `decay`  : l'attaque porte l'énergie, la queue s'effondre (chant → réverbération dream-pop) ;
   *  · `swell`  : la voix monte, le maximum arrive après le premier tiers (crescendo, entrée en nappe) ;
   *  · `bed`    : profil plat et bas, la voix tient sans relief (nappe, tenue de respiration) ;
   *  · `flat`   : profil homogène au-dessus du seuil (voix pleine, sans attaque marquée).
   */
  shape: 'decay' | 'swell' | 'bed' | 'flat';
}

export function phrasePresence(points: readonly number[] | null | undefined): PhrasePresence | null {
  const vals = (points ?? []).filter((v) => Number.isFinite(v));
  if (!vals.length) return null;
  const n = vals.length;
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  const peak = vals.reduce((m, v) => (v > m ? v : m), 0);
  const third = Math.max(1, Math.floor(n / 3));
  const head = vals.slice(0, third);
  const tail = vals.slice(n - third);
  const headMean = head.reduce((a, b) => a + b, 0) / head.length;
  const tailMean = tail.reduce((a, b) => a + b, 0) / tail.length;
  const level: PhrasePresence['level'] =
    peak <= PHRASE_RMS_EMPTY_PEAK
      ? 'empty'
      : mean <= PHRASE_PRESENCE_MEAN || (tailMean <= headMean * PHRASE_TAIL_RATIO && tailMean <= PHRASE_PRESENCE_MEAN * 2)
        ? 'weak'
        : 'full';
  // Sculpture : le profil décide, jamais le niveau seul (deux fenêtres de même moyenne ne se lisent pas
  // de la même façon selon que l'énergie tombe ou monte).
  const mid = vals.slice(third, n - third);
  const midMean = mid.length ? mid.reduce((a, b) => a + b, 0) / mid.length : mean;
  // Profil PLAT (peu de relief entre le pic et la moyenne) : nappe si la voix ne porte pas (weak),
  // voix pleine si elle porte (full). Le relief décide de la forme, le niveau décide de la nature.
  const flatness = mean > 0 ? peak / mean : Number.POSITIVE_INFINITY;
  const shape: PhrasePresence['shape'] =
    level === 'empty'
      ? 'bed'
      : tailMean < headMean * PHRASE_TAIL_RATIO && midMean <= headMean
        ? 'decay'
        : midMean > headMean * 1.15 && peak > mean * 1.4
          ? 'swell'
          : flatness <= 1.35 && level !== 'full'
            ? 'bed'
            : 'flat';
  return { peak, mean, tailMean, headMean, level, shape };
}

/**
 * ALC-429 — ATTAQUES LOCALES (transitoires) D'UNE FENÊTRE VOCALE.
 *
 * Une queue de réverbération a une crête qu'on ne peut plus dater ; une attaque de chant, si : c'est un
 * MAXIMUM LOCAL franc qui tranche avec ses voisins. On les repère sur les points RÉELS (jamais sur une
 * enveloppe de repli, `lane.proxy`), pour que l'œil voie le début du chant se détacher de sa retombée.
 */
export const PHRASE_TRANSIENT_FLOOR = 0.35;
/** Espacement minimal (en points) entre deux attaques : une crête large ne se détecte pas deux fois. */
export const PHRASE_TRANSIENT_MIN_GAP = 3;
/** Jamais plus de traits que ça dans une fenêtre : au-delà, l'œil lit une barrière, pas des attaques. */
export const PHRASE_TRANSIENT_MAX = 6;

export interface PhraseTransient {
  /** Position relative 0..1 dans la fenêtre (le rendu la projette sur la largeur du bloc). */
  position: number;
  /** Force relative au pic de la fenêtre (1 = la crête du bloc). */
  strength: number;
}

export function phraseTransients(
  points: readonly number[] | null | undefined,
  floor = PHRASE_TRANSIENT_FLOOR
): PhraseTransient[] {
  const vals = (points ?? []).filter((v) => Number.isFinite(v));
  const n = vals.length;
  if (n < 3) return [];
  const peak = vals.reduce((m, v) => (v > m ? v : m), 0);
  if (!(peak > 0)) return [];
  const min = Math.max(0.05, Math.min(1, Number.isFinite(floor) ? floor : PHRASE_TRANSIENT_FLOOR)) * peak;
  const out: PhraseTransient[] = [];
  let lastKept = -Infinity;
  for (let i = 1; i < n - 1; i++) {
    const v = vals[i]!;
    if (v < min) continue;
    if (!(v > vals[i - 1]! && v >= vals[i + 1]!)) continue;
    if (i - lastKept < PHRASE_TRANSIENT_MIN_GAP) {
      // Deux crêtes trop proches : la plus forte gagne (jamais deux traits pour une seule attaque).
      const prev = out[out.length - 1];
      if (prev && v > prev.strength * peak) {
        prev.position = i / (n - 1);
        prev.strength = v / peak;
        lastKept = i;
      }
      continue;
    }
    out.push({ position: i / (n - 1), strength: v / peak });
    lastKept = i;
  }
  // Bornés et ordonnés par force : une fenêtre chargée ne devient jamais une barrière de traits.
  return out.sort((a, b) => b.strength - a.strength).slice(0, PHRASE_TRANSIENT_MAX).sort((a, b) => a.position - b.position);
}

