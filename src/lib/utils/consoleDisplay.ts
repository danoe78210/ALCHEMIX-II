/**
 * ALC-354 : lois pures d'affichage de la console — horloge honnête, statut audio, écart de tempo
 * et compatibilité harmonique, pilotage des stems par piste.
 *
 * Toutes les fonctions sont PURES et sans état : elles sont éprouvées en tests Node et consommées par
 * `consoleState.svelte.ts` (état réactif unique) et par les composants. Aucune valeur n'est inventée :
 * une donnée absente donne un état explicite (`--:--`, `INACTIF`), jamais une valeur figée ambiguë.
 */
import { affinityFrom, harmonicIntervalText, intervalFrom, parseCamelot, relationFrom, verdictFrom } from '$lib/audio/harmony';
// ALC-356 : les noms de registres viennent de la table centralisée (`stemIcons.ts`), plus d'un
// `Record` local qui divergeait (« Instrumental » d'un côté, « Instru » de l'autre).
import { stemLabel } from '$lib/utils/stemIcons';

/** Horloge de repli quand aucun temps n'est disponible (platine vide, moteur non connecté). */
export const IDLE_CLOCK = '--:--';

/** `mm:ss` d'un temps en secondes ; `IDLE_CLOCK` si la valeur est absente ou incohérente. */
export function clockFromSeconds(seconds: number | null | undefined): string {
  if (!Number.isFinite(seconds) || (seconds as number) < 0) return IDLE_CLOCK;
  const total = Math.floor(seconds as number);
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/** `mm:ss` d'un temps en millisecondes ; `IDLE_CLOCK` si la valeur est absente. */
export function clockFromMs(ms: number | null | undefined): string {
  if (!Number.isFinite(ms) || (ms as number) < 0) return IDLE_CLOCK;
  return clockFromSeconds((ms as number) / 1000);
}

/** Statut du moteur audio, tel qu'affiché à l'opérateur. */
export type AudioStatus = 'connected' | 'idle' | 'error';

/**
 * Statut dérivé, dans cet ordre de priorité : panne > inactivité > connexion. Un moteur qui n'a
 * aucune piste chargée est `idle` même s'il est prêt : l'écran ne doit pas annoncer « connecté »
 * quand rien ne peut sonner.
 */
export function audioStatusOf(input: { lastError: string | null; anyLoaded: boolean }): AudioStatus {
  if (input.lastError) return 'error';
  if (!input.anyLoaded) return 'idle';
  return 'connected';
}

/** Écart de tempo et relation harmonique entre les deux platines. */
export interface DeckSyncGap {
  /** Tempo effectif des deux platines (0 si inconnu). */
  bpmA: number;
  bpmB: number;
  /** Écart de tempo signé (B − A), en BPM. */
  deltaBpm: number;
  /** Rattrapage relatif appliqué à B pour rejoindre A, en % (`+5,37 %` = B doit être tirée). */
  ratePct: number;
  /** Les deux platines portent une mesure de tempo. */
  known: boolean;
  /** Écart « verrouillé » : ≤ 0,15 BPM, même seuil que le store (`isBpmLocked`). */
  locked: boolean;
  keyA: string;
  keyB: string;
  /** Affinité harmonique 0..100 (lois de la Roue), 0 si une clé manque. */
  affinity: number;
  /** Verdict de la Roue — EXACTEMENT celui rendu par `verdictFrom` (aucun calcul parallèle). */
  verdict: { icon: string; text: string; cls: string } | null;
  /** Libellé d'intervalle COMPLET (`ÉCART DE 5 QUINTES (un demi-ton)`) — convention + distance humaine. */
  interval: string | null;
  /** ALC-364 : distance humaine seule, en majuscules, pour la forme courte écran (`UN DEMI-TON`). */
  intervalShort: string | null;
  /** Vrai si la superposition est dissonante (écart ≥ 3 quintes, hors relatif). */
  dissonant: boolean;
}

/** Seuil de verrouillage du tempo, identique à `mixerStore.isBpmLocked`. */
export const BPM_LOCK_TOLERANCE = 0.15;

/**
 * Écart de tempo et compatibilité harmonique A ↔ B. Réutilise les lois de `harmony.ts`
 * (`parseCamelot`, `relationFrom`, `verdictFrom`, `intervalFrom`, `affinityFrom`) : le verdict affiché
 * sur la console est donc mot pour mot celui de la vue 01 • CAMELOT.
 */
export function deckSyncGap(a: { bpm: number; key: string }, b: { bpm: number; key: string }): DeckSyncGap {
  const bpmA = Number.isFinite(a.bpm) && a.bpm > 0 ? a.bpm : 0;
  const bpmB = Number.isFinite(b.bpm) && b.bpm > 0 ? b.bpm : 0;
  const known = bpmA > 0 && bpmB > 0;
  const deltaBpm = known ? bpmB - bpmA : 0;
  const ratePct = known ? ((bpmA - bpmB) / bpmB) * 100 : 0;
  // ALC-354 : `parseCamelot('')` rend une clé par DÉFAUT (1A) — sans garde, une platine vide
  // produirait un verdict harmonique fictif. Une clé absente d'un côté vaut donc « pas de relation ».
  const keyA = (a.key || '').trim().toUpperCase();
  const keyB = (b.key || '').trim().toUpperCase();
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const verdict = verdictFrom(rel);
  const interval = intervalFrom(rel);
  return {
    bpmA,
    bpmB,
    deltaBpm,
    ratePct,
    known,
    locked: known && Math.abs(deltaBpm) <= BPM_LOCK_TOLERANCE,
    keyA,
    keyB,
    affinity: affinityFrom(rel),
    verdict: verdict ? { icon: verdict.icon, text: verdict.text, cls: verdict.cls } : null,
    interval: interval ? interval.label : null,
    // ALC-364 : l'écran dit la distance RÉELLE (un demi-ton) ; le compte de pas de la roue reste dans la
    // forme complète (infobulle et nom accessible).
    intervalShort: rel && !rel.rel && rel.ring > 0 ? harmonicIntervalText(rel.ring).toUpperCase() : null,
    dissonant: !!rel && !rel.rel && rel.ring >= 3,
  };
}

/** Signe explicite devant un nombre (`+4,90` / `−4,90`) — l'opérateur lit le sens d'un coup. */
export function signed(n: number, digits = 2): string {
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(digits)}`;
}

/**
 * Libellé court et complet de l'écart de tempo :
 * « A 96.2 ↔ B 91.3 · écart −4.90 BPM · rattrapage +5.37 % » — chaque valeur est nommée, donc plus de
 * `Δ BPM : -4.90` sans dire de quoi il est l'écart.
 */
export function syncGapText(g: DeckSyncGap): string {
  if (!g.known) return 'EN ATTENTE DE PISTE';
  if (g.locked) return `A ${g.bpmA.toFixed(1)} ↔ B ${g.bpmB.toFixed(1)} · TEMPOS ALIGNÉS ✓`;
  return `A ${g.bpmA.toFixed(1)} ↔ B ${g.bpmB.toFixed(1)} · écart ${signed(g.deltaBpm)} BPM · rattrapage ${signed(g.ratePct)} %`;
}

/**
 * Indicateur harmonique de la console : « 8A ↔ 1A · ÉCART DE 5 QUINTES · ⚠ ÉCART HARMONIQUE IMPORTANT ».
 * Le verdict est celui de la Roue (lois `harmony.ts`), jamais un second calcul.
 */
export function harmonyIndicatorText(g: DeckSyncGap): string {
  if (!g.keyA || !g.keyB) return 'CLÉS INDISPONIBLES';
  const head = `${g.keyA} ↔ ${g.keyB}`;
  const mid = g.interval ?? 'RELATION INCONNUE';
  return g.verdict ? `${head} · ${mid} · ${g.verdict.icon} ${g.verdict.text}` : `${head} · ${mid}`;
}

/**
 * Forme COURTE de l'indicateur — celle qui tient réellement à l'écran en 1366×768 :
 * « 8A ↔ 1A · ÉCART DE 5 QUINTES · ⚠ ». Le verdict COMPLET reste porté par
 * `harmonyIndicatorText` (infobulle + nom accessible), jamais perdu : l'écran n'affiche qu'un
 * libellé de la longueur disponible, au lieu de se faire couper en plein mot.
 */
export function harmonyBadgeText(g: DeckSyncGap): string {
  if (!g.keyA || !g.keyB) return 'CLÉS INDISPONIBLES';
  const head = `${g.keyA} ↔ ${g.keyB}`;
  const mid = g.intervalShort ?? g.interval ?? 'RELATION INCONNUE';
  return g.verdict ? `${head} · ${mid} · ${g.verdict.icon}` : `${head} · ${mid}`;
}

/**
 * Pilote d'un registre : trois états lisibles, un seul cycle déterministe (aucune surprise).
 * `audible` → `muted` → `solo` → `audible`.
 */
export const STEM_KEYS = ['vocals', 'drums', 'bass', 'other'] as const;
export type StemKey = (typeof STEM_KEYS)[number];
export type StemControlState = 'audible' | 'muted' | 'solo';

export type StemMuteMap = Record<StemKey, boolean>;

export function mutedStemMap(): StemMuteMap {
  return { vocals: false, drums: false, bass: false, other: false };
}

/** État affiché d'un registre : `solo` quand lui seul est audible, `muted` quand il est muet. */
export function stemControlState(mutes: StemMuteMap, stem: StemKey): StemControlState {
  const others = STEM_KEYS.filter((s) => s !== stem);
  if (others.every((s) => mutes[s]) && !mutes[stem]) return 'solo';
  return mutes[stem] ? 'muted' : 'audible';
}

/** Libellé accessible d'un registre, lisible par un lecteur d'écran (jamais un sigle nu). */
export function stemControlLabel(stem: StemKey, state: StemControlState): string {
  const states: Record<StemControlState, string> = {
    audible: 'audible',
    muted: 'muette',
    solo: 'en solo',
  };
  return `${stemLabel(stem)} — ${states[state]}`;
}

/**
 * Cycle déterministique d'un registre. `solo` rend le registre SEUL audible (les trois autres sont
 * muets), `muted` le coupe, `audible` remet tout le monde audible — sans jamais toucher aux gains.
 */
/**
 * ALC-368 : PILOTES DIRECTS d'un registre. Le cycle implicite (audible → muette → solo) est remplacé,
 * dans la colonne du Rouleau, par deux boutons EXPLICITES `M` et `S` : ces lois les rendent idempotentes
 * — poser deux fois le même mute ne change rien, et le résultat ne dépend jamais de l'ordre des clics.
 *
 * Le `solo` reste encodé dans la seule carte des mutismes (aucun état parallèle) : « en solo » signifie
 * « les trois autres sont muets ». Relâcher un solo remet tout le monde audible.
 */
export function muteStemControl(mutes: StemMuteMap, stem: StemKey, muted: boolean): StemMuteMap {
  return { ...mutedStemMap(), ...mutes, [stem]: !!muted };
}

/**
 * ALC-510 — LES VETOS QU'UN SOLO INDUIT, ET CEUX QU'IL DOIT RENDRE.
 *
 * Un solo referme trois registres : ce sont des vetos INDUITS, pas des décisions du DJ. Les confondre
 * avec des mutes manuels produisait deux fautes symétriques :
 *   · à l'armement, on marquait aussi le registre SOLO lui-même (veto inutile) ;
 *   · au désarmement, on effaçait TOUS les vetos — y compris un mute manuel posé avant le solo.
 *
 * Cette loi ne rend que la DIFFÉRENCE à appliquer :
 *   armer   → true pour les trois autres, uniquement s'ils n'étaient pas déjà coupés à la main ;
 *   désarmer→ false pour ces mêmes trois, jamais pour ceux qui l'étaient avant le solo.
 */
export function vetosSolo(
  stem: StemKey,
  avant: Partial<Record<StemKey, boolean>>,
  arme: boolean,
): Partial<Record<StemKey, boolean>> {
  const out: Partial<Record<StemKey, boolean>> = {};
  for (const s of STEM_KEYS) {
    if (s === stem) continue;
    if (avant[s] === true) continue; // coupé à la main avant le solo : on n'y touche pas
    out[s] = arme;
  }
  return out;
}

export function soloStemControl(mutes: StemMuteMap, stem: StemKey, solo: boolean): StemMuteMap {
  if (!solo) return mutedStemMap();
  const next = mutedStemMap();
  for (const s of STEM_KEYS) next[s] = s !== stem;
  return next;
}

/** ALC-368 : bornes du volume individuel d'un registre, en dB (0 dB = unité, aucun gain caché). */
export const STEM_GAIN_DB_MIN = -24;
export const STEM_GAIN_DB_MAX = 6;

/** dB → multiplicateur linéaire borné (la source de vérité reste `stemGains`, en 0..1). */
export function stemGainFromDb(db: number): number {
  const d = Number.isFinite(db) ? Math.max(STEM_GAIN_DB_MIN, Math.min(STEM_GAIN_DB_MAX, db)) : 0;
  return Math.pow(10, d / 20);
}

/** Multiplicateur linéaire → dB, borné et jamais `-Infinity` (un gain nul affiche le plancher). */
export function stemGainDb(gain: number): number {
  const g = Number.isFinite(gain) && gain > 0 ? gain : 0;
  if (g <= 0) return STEM_GAIN_DB_MIN;
  return Math.max(STEM_GAIN_DB_MIN, Math.min(STEM_GAIN_DB_MAX, 20 * Math.log10(g)));
}

/** Affichage signé d'un volume de registre (« +0,0 dB » / « −6,0 dB »), en français. */
export function stemGainDbText(db: number): string {
  const d = stemGainDb(stemGainFromDb(db));
  const txt = d.toFixed(1).replace('-', '−').replace('.', ',');
  return `${d >= 0 ? '+' : ''}${txt} dB`;
}

/**
 * ALC-375 : TEXTE DU VOLUME D'UNE PLATINE, en dB — la seule unité autorisée pour un volume.
 * `−∞ dB` à la coupure (≤ −24 dB), sinon la valeur signée à une décimale, virgule française.
 * Loi PURE : le bandeau bas, les deux platines et les tests lisent la même chaîne — plus de `%`
 * à côté d'un `dB` pour la même grandeur.
 */
export function deckVolumeDbText(db: number): string {
  const v = Number.isFinite(db) ? db : -Infinity;
  if (v <= -24) return '−∞ dB';
  const d = Math.max(-24, Math.min(6, v));
  const txt = d.toFixed(1).replace('-', '−').replace('.', ',');
  return `${d >= 0 ? '+' : ''}${txt} dB`;
}

export function cycleStemControl(mutes: StemMuteMap, stem: StemKey): StemMuteMap {
  const state = stemControlState(mutes, stem);
  const next: StemMuteMap = { ...mutes };
  if (state === 'audible') {
    next[stem] = true;
    return next;
  }
  if (state === 'muted') {
    for (const s of STEM_KEYS) next[s] = true;
    next[stem] = false;
    return next;
  }
  for (const s of STEM_KEYS) next[s] = false;
  return next;
}

/** Nom lisible d'un registre (français, pour les infobulles et les états vides). */
export function stemDisplayName(stem: StemKey): string {
  return stemLabel(stem);
}

/**
 * ALC-516 — L'ÉCART DE TEMPO N'A RIEN À DIRE QUAND RIEN NE JOUE.
 *
 * La barre globale affichait « A 96.2 ↔ B 91.3 · écart −4.90 BPM · rattrapage +5.37 % » même avec les
 * deux platines à l'arrêt et aucune partition appliquée : un chiffre exact, mais qui décrit une
 * situation qui n'existe pas — et qui se lit comme une alerte.
 *
 * Règle : si AUCUNE platine ne joue ET qu'aucun montage n'est appliqué, l'écart est HORS LECTURE.
 * Dès qu'une platine joue, ou qu'une partition est chargée, le chiffre redevient utile et revient.
 */
export function ecartHorsLecture(e: {
  transportA: string;
  transportB: string;
  partition: boolean;
}): boolean {
  if (e.partition) return false;
  return e.transportA !== 'playing' && e.transportB !== 'playing';
}

export const ECART_HORS_LECTURE_LABEL = 'ÉCART — HORS LECTURE · aucun montage appliqué';
