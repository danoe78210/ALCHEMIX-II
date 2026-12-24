// ALC-313 : pré-conditions et remontée d'erreur du lancement `▶ EXÉCUTER` — module PUR, testable sous
// `node --test` (le store `*.svelte.ts` n'est pas importable : les runes ne compilent pas hors Svelte).
//
// Cause du bug « partition IA bloquée à 00:00 en silence » : le démarrage n'était encadré que d'un
// `try/finally`, sans `catch`. Un `play()` refusé (AudioContext encore suspendu, stem non monté,
// fichier absent) faisait donc remonter un rejet non capturé, laissant `arrangementScorePlaying`
// à `true` et le Fil de Laiton refermé, sans le moindre message. Les décisions testables vivent ici.

/** Couperet gestuel : les deux platines doivent être chargées AVANT d'exécuter une partition. */
export const ARRANGEMENT_LAUNCH_MISSING_DECKS =
  'Chargez les deux platines A et B avant d’exécuter la partition.';

/** Message de repli quand l'échec ne porte pas de motif exploitable. */
export const ARRANGEMENT_LAUNCH_GENERIC_ERROR =
  'Démarrage de la partition impossible (lecture refusée par la platine).';

/**
 * ALC-316 : motif d'un démarrage ANNULÉ avant la lecture (clic d'annulation, changement de vue…).
 * Même une annulation est nommée : c'est ce qui interdit un clic sans effet ni explication.
 */
export const ARRANGEMENT_LAUNCH_CANCELLED =
  'Démarrage annulé avant la lecture — appuyez de nouveau sur ▶ Écouter la partition.';

/** ALC-316 : stems absents/partiels dans le `Player` d'une platine — nomme la platine fautive. */
export function arrangementStemsMissingMessage(deck: string, vocalOnly = false): string {
  // ALC-333 : sur une piste « (vocal only) », il n'y a RIEN à extraire — réclamer une extraction
  // (« relancez l'extraction des stems ») serait un conseil impossible à suivre et un faux blocage.
  return vocalOnly
    ? `Piste (vocal only) de la platine ${deck} : la voix n’est pas chargée — rechargez le morceau puis ▶ Écouter la partition.`
    : `Stems non montés sur la platine ${deck} — relancez l’extraction des stems puis ▶ Écouter la partition.`;
}

/**
 * ALC-333 — LOI PURE DE DISPONIBILITÉ D'UNE PLATINE au lancement d'une partition : ce qui doit être
 * monté n'est pas « 4 stems » mais **ce que la piste porte réellement**. Une piste « (vocal only) »
 * n'a qu'un seul contenu (la voix) et joue en mono : exiger `drums`, `bass` et `other` bloquait le
 * lancement (`⚠ Stems non montés sur la platine B`) et réclamait une extraction inexistante.
 * Une platine normale reste strictement tenue aux 4 stems (aucun assouplissement).
 */
export function arrangementDeckReady(args: {
  vocalOnly?: boolean;
  stemsLoaded: boolean;
  playbackReady: boolean;
}): boolean {
  if (args.vocalOnly) return args.stemsLoaded || args.playbackReady;
  return args.stemsLoaded;
}

/** ALC-316 : aucun moteur audio pour cette platine (Player absent) — nomme la platine fautive. */
export function arrangementEngineMissingMessage(deck: string): string {
  return `Platine ${deck} : moteur audio indisponible — rechargez le morceau puis relancez la partition.`;
}

/**
 * ALC-316 : assainit une position de départ (secondes) — `NaN`, `Infinity`, négatif ou type inattendu
 * ramené à `0`. Avec deux tempos très éloignés (107.3 vs 165.0 BPM normalisé), une division par un
 * tempo nul produisait un offset non fini qui figeait ensuite les compteurs et la tête de lecture.
 */
export function sanitizeArrangementPosition(value: unknown): number {
  const v = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** État des deux platines au moment du clic. */
export interface ArrangementLaunchGuard {
  hasA: boolean;
  hasB: boolean;
}

/** `null` quand le lancement peut procéder, sinon le message à afficher dans le bandeau Chef IA. */
export function arrangementLaunchPrecheck(guard: ArrangementLaunchGuard): string | null {
  return guard.hasA && guard.hasB ? null : ARRANGEMENT_LAUNCH_MISSING_DECKS;
}

/** Motif d'échec lisible : message d'une `Error`, chaîne non vide passée telle quelle, sinon repli. */
export function arrangementLaunchErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return ARRANGEMENT_LAUNCH_GENERIC_ERROR;
}

/** Décision de nettoyage après un démarrage raté : aucune boucle rAF ne doit survivre. */
export interface ArrangementLaunchFailure {
  arrangementError: string;
  /** Toujours `false` : un échec ne laisse jamais l'état « en cours » derrière lui. */
  arrangementScorePlaying: false;
  /** Toujours vrai : l'appelant annule la boucle `requestAnimationFrame` de partition. */
  cancelRaf: true;
}

/**
 * Traduit un échec de démarrage en état propre pour le store : motif affiché + partition remise à
 * l'arrêt (le Fil de Laiton est refermé par le `finally` de `launchArrangementScore`) — donc jamais
 * de partition bloquée à `00:00` sans explication.
 */
export function arrangementLaunchFailure(err: unknown): ArrangementLaunchFailure {
  return {
    arrangementError: arrangementLaunchErrorMessage(err),
    arrangementScorePlaying: false,
    cancelRaf: true,
  };
}

// ── ALC-315 : l'état transitoire « Démarrage… » ne doit JAMAIS rester bloqué ─────────────────────

/** Garde-fou de temps sur la préparation des moteurs audio (montage des stems, reprise des contextes). */
export const ARRANGEMENT_PREPARE_TIMEOUT_MS = 8000;

/** Motif affiché quand la préparation dépasse le garde-fou — nomme l'étape en cause. */
export function arrangementPrepareTimeout(label: string, ms = ARRANGEMENT_PREPARE_TIMEOUT_MS): string {
  const human = ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms)} ms`;
  return `Préparation trop longue (${human}) : ${label} — appuyez de nouveau sur ▶ Écouter la partition.`;
}

/**
 * ALC-315 : borne une promesse de préparation. Sans ce garde-fou, un décodage de stems qui ne rend
 * jamais la main laissait le bouton sur « Démarrage… » pour toujours (`play()` jamais atteint, aucune
 * erreur levée) — le clic suivant devenait impossible.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  label: string,
  ms = ARRANGEMENT_PREPARE_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(arrangementPrepareTimeout(label, ms))), Math.max(1, ms));
  });
  try {
    return await Promise.race([promise, guard]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * ALC-315 : état de SORTIE de `launchArrangementScore` — l'état transitoire `starting` est **toujours**
 * libéré (`false`), et la partition ne reste « en lecture » que si le démarrage a réellement abouti.
 * C'est ce contrat, posé dans le `finally` du store, qui interdit un bouton figé sur « Démarrage… »
 * après une erreur, un timeout ou une annulation.
 */
export function arrangementLaunchSettled(playing: boolean): {
  starting: false;
  playing: boolean;
} {
  return { starting: false, playing: !!playing };
}

/** État du bouton de lecture : démarrage en cours, partition en lecture, ou repos. */
export interface ArrangementPlaybackState {
  starting: boolean;
  playing: boolean;
  hasScore: boolean;
  /** ALC-428 : la partition vient d'être clôturée (fondu + arrêt rangé) — la console propose de rejouer. */
  ended?: boolean;
}

/**
 * ALC-343 — Libellé de la PREMIÈRE section d'une partition (`timeline[0].label`), `null` si le repère
 * n'est pas nommé. C'est ce que le bandeau affiche après un « ARRÊT M1 » : la section active
 * redevient la première de la timeline, jamais un libellé résiduel de la mesure quittée.
 */
export function arrangementFirstSectionLabel(
  score: { timeline?: { label?: string }[] } | null | undefined
): string | null {
  const label = score?.timeline?.[0]?.label;
  return typeof label === 'string' && label.trim() ? label.trim() : null;
}

/** Tolérance (s) pour considérer la tête de lecture « au début » de la partition. */
export const ARRANGEMENT_AT_START_TOLERANCE_S = 0.05;

/**
 * ALC-342 — SOURCE UNIQUE de la mesure de retour d'une partition : sa propre mesure de départ
 * (`deckA.startBar`, M1 par défaut). Utilisée par « ⏹ ARRÊT M1 » et par la trace de remise à zéro.
 */
export function arrangementRewindBar(
  score: { deckA?: { startBar?: number } } | null | undefined
): number {
  const bar = score?.deckA?.startBar;
  return typeof bar === 'number' && Number.isFinite(bar) && bar >= 1 ? Math.floor(bar) : 1;
}

/** ALC-342 : la tête de lecture est-elle (encore) sur le point de départ de la partition ? */
export function arrangementIsAtStart(
  playheadSeconds: number,
  startSeconds: number,
  tolerance: number = ARRANGEMENT_AT_START_TOLERANCE_S
): boolean {
  const t = Number.isFinite(playheadSeconds) ? playheadSeconds : 0;
  const s = Number.isFinite(startSeconds) ? startSeconds : 0;
  const eps = Number.isFinite(tolerance) && tolerance >= 0 ? tolerance : ARRANGEMENT_AT_START_TOLERANCE_S;
  return t <= s + eps;
}

/**
 * ALC-315 : un clic sur le bouton de lecture pendant le démarrage ou la lecture **annule** : il n'est
 * jamais ignoré (c'était le second visage du bug « figé sur EN COURS… »).
 */
export function arrangementClickAction(state: Pick<ArrangementPlaybackState, 'starting' | 'playing'>): 'start' | 'cancel' {
  return state.starting || state.playing ? 'cancel' : 'start';
}

/**
 * Libellé du bouton de lecture, aligné sur l'état réel (jamais un libellé optimiste).
 * ALC-342 : la bascule est désormais EXPLICITE — lecture en cours → « PAUSE PARTITION », arrêt →
 * « ÉCOUTER LA PARTITION ». Le glyphe reste porté par l'icône Material Symbols du bouton
 * (`pause` / `play_arrow`), jamais dupliqué dans le texte.
 */
export function arrangementPlaybackLabel(state: ArrangementPlaybackState): string {
  if (state.starting) return 'Démarrage…';
  if (state.playing) return 'PAUSE PARTITION';
  // ALC-428 : après une clôture, la console propose de REJOUER — elle ne fait pas semblant de n'avoir
  // jamais rien joué.
  if (state.ended && state.hasScore) return 'REJOUER LA PARTITION';
  return state.hasScore ? 'ÉCOUTER LA PARTITION' : 'ÉCOUTER LA PARTITION (ABSENTE)';
}

/**
 * ALC-352b — même état, libellé COMPACT pour le gabarit étroit (vue de 643 px en 1366×768) : le
 * rail 2 ne peut pas porter « ÉCOUTER LA PARTITION » entier à côté d'ARRÊT M1, COLLER PARTITION et
 * du réglage IA sans rogner un libellé. Le mot-clé de tête est conservé et le nom accessible de la
 * touche (aria-label) reste, lui, le libellé complet — aucun libellé n'est jamais amputé.
 */
export function arrangementPlaybackLabelCompact(state: ArrangementPlaybackState): string {
  if (state.starting) return 'Démarrage…';
  if (state.playing) return 'PAUSE';
  if (state.ended && state.hasScore) return 'REJOUER';
  return state.hasScore ? 'ÉCOUTER' : 'ÉCOUTER (ABSENTE)';
}

/**
 * ALC-428 — LA PARTITION EST-ELLE ARRIVÉE À SON TERME ?
 *
 * Deux façons de finir, une seule clôture : la portée est dépassée (dernier repère + son étendue) ou
 * plus aucune platine ne joue alors que la partition était lancée. Loi PURE — la boucle de suivi ne
 * décide pas à l'œil dans quel cas elle se trouve, elle demande.
 */
export function arrangementHasReachedEnd(input: {
  /** Mesure courante de la partition (peut dépasser l'axe : elle est continue). */
  bar: number;
  /** Dernière mesure de la portée. */
  axisBars: number;
  /** Nombre de platines encore en lecture. */
  playingDecks: number;
  /** Grâce laissée après la dernière mesure avant de conclure (mesures). */
  graceBars?: number;
}): boolean {
  if (!Number.isFinite(input.playingDecks) || input.playingDecks <= 0) return true;
  const bar = Number.isFinite(input.bar) ? input.bar : 1;
  const axis = Number.isFinite(input.axisBars) ? Math.max(1, input.axisBars) : 1;
  const grace = Number.isFinite(input.graceBars ?? NaN) ? Math.max(0, input.graceBars as number) : 0;
  return bar > axis + grace;
}

/** Durée du fondu de clôture, en secondes — une seule valeur pour le son, l'affichage et les tests. */
export const ARRANGEMENT_FADE_OUT_SEC = 1.4;

/**
 * Grâce après le DERNIER repère : si aucune platine ne joue plus, la partition est finie tout de suite ;
 * sinon on laisse la portée s'achever au-delà du dernier repère avant de conclure.
 */
export const ARRANGEMENT_END_GRACE_BARS = 8;

