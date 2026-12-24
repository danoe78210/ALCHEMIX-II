/**
 * ALC-476 — LE RELEVÉ DE DIAGNOSTIC DE L'ÉDITEUR.
 *
 * Pourquoi : chaque incident de novembre-décembre a coûté une vidéo de 2 minutes et une session entière
 * de lecture d'images (le 22 déc., quatre captures pour un seul décalage). Un relevé de vingt lignes
 * remplace la vidéo : on y lit le tempo maître, ceux des deux platines, le tempo écrit de la partition,
 * le libellé du rapport, le compteur et les fenêtres des clips — les mêmes valeurs que l'écran.
 *
 * Loi pure : aucune dépendance au DOM, aucun accès au store. L'appelant fournit ce qu'il affiche.
 */

import { sampleClipsFromArrangementScore, type MashupArrangementScore } from '$lib/audio/stemMix';

export interface DiagnosticClipWindow {
  deck: string;
  stem: string;
  from: number;
  to: number;
  sourceFrom: number;
  muted: boolean;
  /** La VOIE est silencieuse côté moteur (couche efficace) — distinct du mute du clip (montage). */
  silentLane: boolean;
}

export interface DiagnosticDeck {
  /** Tempo du FICHIER (détecté), indépendant de la vitesse demandée. */
  baseBpm: number;
  /** Vitesse demandée à la platine (%). */
  pitchPercent: number;
  /** Vitesse réellement appliquée par le moteur (`player.rate`) — 1 = tempo natif du fichier. */
  rate: number;
  /** Vitesse des sources stems au dernier lancement. */
  stemsRate?: number;
}

export interface DiagnosticInput {
  masterBpm: number;
  partitionMasterBpm: number | null;
  effectiveBpmA: number;
  effectiveBpmB: number;
  ratioLabel: string;
  transport: 'playing' | 'paused' | 'stopped';
  /** Ce que montre le compteur : `measure` est déjà la chaîne affichée (« M01.1 »). */
  counter: { bar: number; measure: string; elapsedSeconds: number };
  clipWindows: readonly DiagnosticClipWindow[];
  /** ALC-477 : les platines — tempo du fichier, vitesse demandée, vitesse jouée. */
  decks?: { A: DiagnosticDeck; B: DiagnosticDeck };
}

export interface DiagnosticPayload {
  bpm: { master: number; partition: number | null; effectiveA: number; effectiveB: number };
  decks?: { A: { base: number; pitchPercent: number; rate: number; stemsRate: number | null; heardBpm: number }; B: { base: number; pitchPercent: number; rate: number; stemsRate: number | null; heardBpm: number } };
  /** Écart entre le tempo DÉCLARÉ d'une platine et celui que son moteur joue (0 % = cohérent). */
  driftPct?: { A: number; B: number };
  ratioLabel: string;
  /**
   * ALC-490 : POURQUOI `bpm.partition` est nul. Un `null` sans explication se lit comme une panne
   * alors qu'il veut dire « aucun montage compilé ». Le relevé doit le dire lui-même.
   */
  partitionState: 'appliquée' | 'aucune';
  counter: { measure: string; bar: number; beat: number; elapsedSeconds: number; transport: string };
  clipWindows: { actives: number; muettes: number; enAttente: number; detail: string[] };
}

const fr1 = (n: number): number => (Number.isFinite(n) ? Number(n.toFixed(1)) : 0);
const wholeBars = (n: number): number => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0);

/** Le temps (1..4) dans la mesure, pour la lecture du compteur. */
export function beatInBar(bar: number): number {
  const b = Number.isFinite(bar) ? Math.max(1, bar) : 1;
  const within = b - Math.floor(b);
  return Math.min(4, Math.floor(within * 4 + 1e-9) + 1);
}

/** Construit le relevé — un objet, testable sans chaîne. */
export function buildDiagnosticObject(input: DiagnosticInput): DiagnosticPayload {
  const clips = input.clipWindows;
  const muettes = clips.filter((c) => c.muted).length;
  // « en attente » : le clip est muet dans le montage mais la VOIE sonne encore — l'écart que l'écran
  // nomme aussi (badge, hachures, pied de page). Un même mot pour une même chose.
  const enAttente = clips.filter((c) => c.muted && !c.silentLane).length;
  const detail = clips.map(
    (c) =>
      `${c.deck}:${c.stem} M${wholeBars(c.from)}→M${wholeBars(c.to)} (SRC M${wholeBars(c.sourceFrom)}) ${
        c.muted ? (c.silentLane ? 'muet' : 'muet·en_attente') : c.silentLane ? 'voie_muette' : 'actif'
      }`,
  );
  const decks = input.decks
    ? (['A', 'B'] as const).reduce((acc, k) => {
        const dk = input.decks![k];
        acc[k] = {
          base: fr1(dk.baseBpm),
          pitchPercent: fr1(dk.pitchPercent),
          rate: Number((Number.isFinite(dk.rate) ? dk.rate : 1).toFixed(3)),
          stemsRate: dk.stemsRate === undefined ? null : Number(dk.stemsRate.toFixed(3)),
          // Ce que le moteur fait entendre : tempo du fichier × vitesse réellement appliquée.
          heardBpm: fr1(dk.baseBpm * (Number.isFinite(dk.rate) ? dk.rate : 1)),
        };
        return acc;
      }, {} as NonNullable<DiagnosticPayload['decks']>)
    : undefined;
  const declared: Record<'A' | 'B', number> = { A: input.effectiveBpmA, B: input.effectiveBpmB };
  const driftPct = decks
    ? {
        A: Number(((decks.A.heardBpm / (declared.A || 1) - 1) * 100).toFixed(1)),
        B: Number(((decks.B.heardBpm / (declared.B || 1) - 1) * 100).toFixed(1)),
      }
    : undefined;
  return {
    ...(decks ? { decks, driftPct } : {}),
    bpm: {
      master: fr1(input.masterBpm),
      partition: input.partitionMasterBpm === null ? null : fr1(input.partitionMasterBpm),
      effectiveA: fr1(input.effectiveBpmA),
      effectiveB: fr1(input.effectiveBpmB),
    },
    ratioLabel: input.ratioLabel,
    partitionState: input.partitionMasterBpm === null ? 'aucune' : 'appliquée',
    counter: {
      measure: input.counter.measure,
      bar: wholeBars(input.counter.bar),
      beat: beatInBar(input.counter.bar),
      elapsedSeconds: fr1(input.counter.elapsedSeconds),
      transport: input.transport,
    },
    clipWindows: {
      actives: clips.length - muettes,
      muettes,
      enAttente,
      detail: detail.slice(0, 16), // un relevé lisible : 16 fenêtres au plus, jamais une avalanche
    },
  };
}

/**
 * ALC-490 — LES FENÊTRES DE CLIPS RÉELLES DU MONTAGE APPLIQUÉ.
 *
 * Le relevé de Wave Studio annonçait `clipWindows.actives: 0` alors qu'un montage était en place :
 * le tableau était construit VIDE, en dur. Ici la même source que l'éditeur —
 * `sampleClipsFromArrangementScore` — donc une seule vérité entre ce qui est monté et ce qui est dit.
 *
 * @param score          le montage appliqué (null = aucun montage → aucune fenêtre)
 * @param laneSilencieuse dit si la VOIE est muette côté moteur (couche efficace, ALC-472) —
 *                        distinct du mute du clip, qui est un geste de montage.
 */
export function clipWindowsFromScore(
  score: MashupArrangementScore | null | undefined,
  laneSilencieuse: (deck: string, stem: string) => boolean = () => false,
): DiagnosticClipWindow[] {
  if (!score) return [];
  return sampleClipsFromArrangementScore(score).map((c) => ({
    deck: c.deck,
    stem: c.stem,
    from: c.targetStartBar,
    to: c.targetStartBar + c.durationBars,
    sourceFrom: c.sourceStartBar,
    muted: c.muted === true,
    silentLane: laneSilencieuse(c.deck, c.stem),
  }));
}

/** Le texte JSON, indenté — « ~20 lignes », ce qu'on colle dans un message. */
export function buildDiagnosticJson(input: DiagnosticInput): string {
  return JSON.stringify(buildDiagnosticObject(input), null, 2);
}
