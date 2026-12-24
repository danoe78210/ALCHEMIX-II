// ALC-136 : lecteur audio WebAudio réel par platine.
// Chaîne complète : MediaElementAudioSourceNode → BiquadFilterNode (lowshelf 120 Hz)
//                   → GainNode (volume × crossfader égal-puissance) → AnalyserNode → ctx.destination.
// Source chargée en URL blob: (aucun blocage CORS WebView2 asset://), révoquée à EJECT/rechargement.
// ALC-174-2 : couche STEMS additive (4 AudioBufferSourceNode synchronisés au même échantillon,
// chacun via son GainNode dédié, branchés dans la chaîne EQ partagée — Mute/Solo à latence zéro).

import { audioIpc } from '$lib/ipc/client';
import { normalizePlaybackRate } from '$lib/utils/tempo'; // ALC-212 : garde-fou octave playbackRate
import { encodeWav16Stereo } from '$lib/utils/wavEncoder';
import { fxEchoDelayClipped, fxComplementaryBalance, type FxRackState } from '$lib/audio/fxRack'; // ALC-213/218 : Rack FX
import { cleanVocalsSamples } from '$lib/utils/vocalClean'; // ALC-218 : propreté stem vocals
import { readMeterSamples } from '$lib/utils/meterLevels'; // ALC-324 : mesure RMS/crête réelle du galvanomètre
import { arrangementFilterChanged, normalizeArrangementFilter } from '$lib/utils/vocalRoute'; // ALC-421 : filtre d'arrangement idempotent
import { keyLockCompensationCents, VOCAL_POCKET_DB_BASE, RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ, RESPIRATION_COMPLEMENT_HIGH_PASS_MAX_HZ, vocalPolishSpec, VOCAL_POLISH, STEM_VOCAL_LOWPASS_HZ, vocalEchoProfileSpec, VOCAL_MATCH, VOCAL_MATCH_NEUTRAL, type VocalMatchProfile } from '$lib/audio/stemMix'; // ALC-235 : Key Lock · ALC-321 : Vocal Pocket · ALC-322-2 : passe-haut complément · ALC-328 : lissage vocal · ALC-336 : écho vocal A → B · ALC-408 : Auto-Match Vocal

export function mimeFromPath(path: string): string {
  const ext = (path.split('.').pop() || '').toLowerCase();
  const map: Record<string, string> = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    flac: 'audio/flac',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    aiff: 'audio/aiff',
    aif: 'audio/aiff',
    wma: 'audio/x-ms-wma',
  };
  return map[ext] || 'audio/mpeg';
}

export const STEM_NAMES = ['vocals', 'drums', 'bass', 'other'] as const;
export type StemName = (typeof STEM_NAMES)[number];

/** ALC-231 : rôle mashup WebAudio du canal — pilote le Dynamic Orchestral Ducking (peaking 1.8 kHz). */
export type MashupRole = 'none' | 'instrumental' | 'vocal' | 'ost-instrumental';

/**
 * Bus Glue Master (ALC-311) — compresseur doux inséré sur la sortie master d'un contexte audio :
 * `entrée → DynamicsCompressor → destination`, seuil −14 dB, genou 12 dB, ratio 2.0, attaque 15 ms,
 * relâchement 150 ms. Transparent sur les transitoires, il « colle » acoustiquement voix et
 * instrumental sans écraser la dynamique. Idempotent (`hasMasterGlue`), donc jamais deux
 * compressions en série. `compressor === null` = contexte sans `createDynamicsCompressor` (mocks des
 * tests unitaires, moteur ancien) : le bus est alors un simple relais transparent.
 *
 * NOTE d'architecture : dans ce dépôt, chaque `Player` possède SON AudioContext (`STOP` =
 * `ctx.suspend()`, coupure matérielle ALC-184) : il n'existe pas de nœud de sommation unique aux deux
 * platines. Le Bus Glue est donc posé sur la sortie master de CHAQUE platine — chaque piste est
 * soudée avant la sommation acoustique. Un bus réellement commun exigerait un contexte audio partagé,
 * incompatible avec le mute matériel actuel : ce point est signalé, pas contourné.
 */
export interface MasterGlueBus {
  input: GainNode;
  compressor: DynamicsCompressorNode | null;
  /** Réglages réellement appliqués (null si aucun compresseur disponible). */
  params: { threshold: number; knee: number; ratio: number; attack: number; release: number } | null;
}

/** Réglages du Bus Glue : souder sans écraser. */
const GLUE_PARAMS = { threshold: -14, knee: 12, ratio: 2.0, attack: 0.015, release: 0.15 } as const;

/**
 * ALC-414 : garde-fou de niveau du bus `vocals`, posé en aval du trim *Auto-Match Vocal* (dont le
 * plafond passe à +9.0 dB). Limiteur doux : transparent sous −2 dB, il ne rattrape que les crêtes —
 * jamais un « pompage » audible sur le corps de la voix.
 */
const VOCAL_BUS_LIMITER = { threshold: -2, knee: 0, ratio: 4, attack: 0.005, release: 0.08 } as const;

/**
 * Crée (ou non) le limiteur du bus vocal. Un contexte incomplet — celui des mocks de `node --test` —
 * rend `null` : l'appelant câble alors un relais DIRECT, jamais un échec de chargement des stems.
 */
function createVocalBusLimiter(ctx: AudioContext): DynamicsCompressorNode | null {
  try {
    const create = (ctx as AudioContext & { createDynamicsCompressor?: () => DynamicsCompressorNode })
      .createDynamicsCompressor;
    if (typeof create !== 'function') return null;
    const limiter = create.call(ctx) as DynamicsCompressorNode;
    setAudioParam(limiter.threshold, VOCAL_BUS_LIMITER.threshold);
    setAudioParam(limiter.knee, VOCAL_BUS_LIMITER.knee);
    setAudioParam(limiter.ratio, VOCAL_BUS_LIMITER.ratio);
    setAudioParam(limiter.attack, VOCAL_BUS_LIMITER.attack);
    setAudioParam(limiter.release, VOCAL_BUS_LIMITER.release);
    return limiter;
  } catch (err) {
    console.warn('[Player] Limiteur du bus vocal indisponible — relais direct', err);
    return null;
  }
}

const glueBuses = new WeakMap<AudioContext, MasterGlueBus>();

function setAudioParam(param: { value: number } | undefined, value: number) {
  if (param && typeof param === 'object') param.value = value;
}

/** Bus master (créé une seule fois par contexte) — voir [`MasterGlueBus`] pour la note d'architecture. */
export function masterGlueBus(ctx: AudioContext): MasterGlueBus {
  const existing = glueBuses.get(ctx);
  if (existing) return existing;

  const input = ctx.createGain();
  let bus: MasterGlueBus = { input, compressor: null, params: null };
  try {
    const create = (ctx as AudioContext & { createDynamicsCompressor?: () => DynamicsCompressorNode })
      .createDynamicsCompressor;
    if (typeof create === 'function') {
      const compressor = create.call(ctx) as DynamicsCompressorNode;
      setAudioParam(compressor.threshold, GLUE_PARAMS.threshold);
      setAudioParam(compressor.knee, GLUE_PARAMS.knee);
      setAudioParam(compressor.ratio, GLUE_PARAMS.ratio);
      setAudioParam(compressor.attack, GLUE_PARAMS.attack);
      setAudioParam(compressor.release, GLUE_PARAMS.release);
      input.connect(compressor);
      compressor.connect(ctx.destination);
      bus = { input, compressor, params: { ...GLUE_PARAMS } };
    } else {
      input.connect(ctx.destination); // pas de compression disponible → relais transparent
    }
  } catch (err) {
    // Un contexte incomplet (mock de test) ne doit JAMAIS empêcher la lecture : relais direct.
    console.warn('[Player] Bus Glue indisponible — sortie master en direct', err);
    try {
      input.disconnect();
    } catch {
      /* ignoré */
    }
    input.connect(ctx.destination);
    bus = { input, compressor: null, params: null };
  }
  glueBuses.set(ctx, bus);
  return bus;
}

/** Le contexte porte-t-il déjà un Bus Glue actif (ALC-311) ? */
export function hasMasterGlue(ctx: AudioContext): boolean {
  return glueBuses.get(ctx)?.compressor != null;
}

// ── ALC-312 : Shared Glue Reverb, Vocal Pocket & transitions douces ─────────────────────────────

/** Longueur de la réponse impulsionnelle synthétisée (sans fichier externe) : queue courte/moyenne. */
export const GLUE_REVERB_SECONDS = 1.4;
/** Dosage `wet` par défaut du bus de réverbération partagé (8-15 % : soude sans noyer). */
export const GLUE_REVERB_DEFAULT_WET = 0.1;
/** Plafond de sécurité du dosage (jamais une réverb de façade sur un mashup). */
export const GLUE_REVERB_MAX_WET = 0.3;
/** Niveau du send d'une platine vers la réverb partagée (avant le dosage `wet` du bus). */
export const GLUE_REVERB_SEND_LEVEL = 0.35;

/** Filtre du *Vocal Pocket* : peaking 2 kHz, Q 1.2, 0 dB au repos → −3.5 dB quand une voix chante.
 *  ALC-321 : la profondeur nominale vient du module pur (`VOCAL_POCKET_DB_BASE`, source unique) et
 *  peut être réduite (`vocalPocketDepthDb(true)` → −2 dB) quand `other` est déjà atténué par le
 *  ducking contextuel — sans empiler deux atténuations dans les mêmes mediums. */
export const VOCAL_POCKET_FREQ = 2000;
export const VOCAL_POCKET_Q = 1.2;
export const VOCAL_POCKET_DB = VOCAL_POCKET_DB_BASE;

/** Rampe des bascules de stems en lecture (50-120 ms : aucun clic, aucune bascule sèche). */
export const STEM_TRANSITION_RAMP_MS = 90;

export interface GlueReverbBus {
  input: GainNode;
  convolver: ConvolverNode | null;
  wet: GainNode | null;
  /** Faux quand le contexte ne fournit pas `createConvolver` (mocks de test, moteur ancien). */
  available: boolean;
}

const glueReverbs = new WeakMap<AudioContext, GlueReverbBus>();

/**
 * Réponse impulsionnelle stéréo **synthétisée en mémoire** (ALC-312) : bruit décorrélé par canal sous
 * une enveloppe de décroissance exponentielle — un espace court/moyen (~1,2-1,6 s) sans aucun fichier
 * externe à embarquer. Les 15 premières millisecondes sont fondues pour éviter un pic d'attaque.
 */
export function synthesizeGlueImpulse(ctx: BaseAudioContext, seconds = GLUE_REVERB_SECONDS): AudioBuffer {
  const sr = ctx.sampleRate || 48000;
  const len = Math.max(1, Math.floor(sr * Math.max(0.2, seconds)));
  const buffer = ctx.createBuffer(2, len, sr);
  const fadeIn = Math.floor(sr * 0.015);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let seed = 0x9e3779b9 ^ (ch + 1); // LCG déterministe : même IR d'une exécution à l'autre
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = (seed / 0xffffffff) * 2 - 1;
      const decay = Math.pow(1 - i / len, 2.2);
      const attack = i < fadeIn ? i / fadeIn : 1;
      data[i] = noise * decay * attack * 0.6;
    }
  }
  return buffer;
}

/**
 * Bus de réverbération partagé (« Shared Glue Reverb », ALC-312) : `entrée → Convolver → wet →
 * entrée du Bus Glue Master`, donc la réverbération est elle-même soudée par le compresseur master.
 * Créé **une seule fois par contexte** (`hasGlueReverb`), avec repli inactif si `createConvolver`
 * est absent ou en échec — la lecture n'est jamais bloquée par la réverbération.
 */
export function sharedGlueReverb(ctx: AudioContext): GlueReverbBus {
  const existing = glueReverbs.get(ctx);
  if (existing) return existing;

  const input = ctx.createGain();
  let bus: GlueReverbBus = { input, convolver: null, wet: null, available: false };
  try {
    const create = (ctx as AudioContext & { createConvolver?: () => ConvolverNode }).createConvolver;
    if (typeof create === 'function') {
      const convolver = create.call(ctx) as ConvolverNode;
      convolver.buffer = synthesizeGlueImpulse(ctx);
      const wet = ctx.createGain();
      wet.gain.value = GLUE_REVERB_DEFAULT_WET;
      input.connect(convolver);
      convolver.connect(wet);
      wet.connect(masterGlueBus(ctx).input);
      bus = { input, convolver, wet, available: true };
    }
  } catch (err) {
    console.warn('[Player] Shared Glue Reverb indisponible — bus inactif', err);
    try {
      input.disconnect();
    } catch {
      /* ignoré */
    }
    bus = { input, convolver: null, wet: null, available: false };
  }
  glueReverbs.set(ctx, bus);
  return bus;
}

/** Le contexte porte-t-il déjà une réverbération partagée active (ALC-312) ? */
export function hasGlueReverb(ctx: AudioContext): boolean {
  return glueReverbs.get(ctx)?.available === true;
}

/**
 * Libère le bus de réverbération partagé : débranche l'entrée, le convolver et le dosage, puis l'oublie
 * — appelé quand plus aucune platine ne s'en sert (ou par les tests, qui vérifient aussi le nettoyage).
 * Renvoie `true` si un bus a réellement été libéré.
 */
export function releaseGlueReverb(ctx: AudioContext): boolean {
  const bus = glueReverbs.get(ctx);
  if (!bus) return false;
  for (const node of [bus.wet, bus.convolver, bus.input]) {
    try {
      node?.disconnect();
    } catch {
      /* ignoré */
    }
  }
  glueReverbs.delete(ctx);
  return true;
}

export class Player {
  readonly ctx: AudioContext;
  /** ALC-182-3 : identifiant de platine ('A'|'B'), champ explicite (constructeur node-testable). */
  readonly id: string;
  private audio: HTMLAudioElement;
  private srcNode: MediaElementAudioSourceNode;
  private lowFilter: BiquadFilterNode;
  private midFilter: BiquadFilterNode; // ALC-143 : bande médium (Smart Filter)
  private highFilter: BiquadFilterNode;
  private outGain: GainNode;
  /**
   * ALC-370 : COUPE-CIRCUIT ABSOLU de la platine — true master, en AVAL de tout (mono comme stems)
   * et en AMONT de l'analyseur (donc du galvanomètre). C'est le seul point qui coupe réellement le
   * signal dans le mode mono / « Vocal Only », où aucun GainNode de stem n'existe.
   */
  private deckGate: GainNode;
  /** ALC-370 : dernier état DEMANDÉ à la porte (`null` = jamais pilotée). */
  private _deckGateOpen: boolean | null = null;
  private _deckGateRampPending = false;
  private analyser: AnalyserNode;
  private buf: Uint8Array<ArrayBuffer>;
  /** ALC-324 : tampon flottant (pleine résolution) pour la mesure RMS/crête du galvanomètre. */
  private floatBuf: Float32Array<ArrayBuffer>;
  private url: string | null = null;
  sourcePath: string | null = null;

  // ALC-174-2 : couche STEMS (additive, ne remplace jamais la source single-buffer ci-dessus).
  private stemBuffers: Partial<Record<StemName, AudioBuffer>> = {};
  private stemGains: Partial<Record<StemName, GainNode>> = {};
  /** ALC-249-1 : dernière GAIN CIBLE désirée par stem — source de vérité du mute média (un
   * `AudioParam.value` reste STALE après `setTargetAtTime`, on ne peut pas s'en servir pour
   * décider `el.muted` ; ici la cible reflète exactement `applyStemMutes` / fader / presets). */
  private stemDesiredGains: Record<StemName, number> = { vocals: 1, drums: 1, bass: 1, other: 1 };
  /** ALC-320 : instant (ms, `performance.now()`) avant lequel l'`<audio>` d'un stem ne doit PAS être
   * muté, car une extinction FONDUE est en vol : muter l'élément annulerait la rampe de gain et
   * produirait une coupure sèche à gain plein (respiration instrumentale, saut de pont). */ 
  private stemMuteNotBefore: Partial<Record<StemName, number>> = {};
  /** ALC-190-1 : enveloppe d'amplitude 512 bins (normalisée 0..1) par stem, pour le Beatgrid. */
  private stemEnvelopes: Partial<Record<StemName, Float32Array>> = {};
  /** ALC-182-2 : EQ doux du canal vocals (highpass 85 Hz + adoucissement > ~11 kHz). */
  private stemEq: Partial<Record<StemName, { hp?: BiquadFilterNode; lp?: BiquadFilterNode; pk?: BiquadFilterNode }>> = {};
  /** ALC-329/330 : bandes de renfort qualité du stem vocal (nasal + air + artefacts + présence), transparentes au repos. */
  private stemVocalsBands: {
    nasal: BiquadFilterNode;
    air: BiquadFilterNode;
    artifact: BiquadFilterNode;
    presence: BiquadFilterNode;
  } | null = null;
  /** ALC-322-2 : passe-haut DÉDIÉ au complément de respiration, par stem (transparent à 20 Hz au
   * repos) — nœud séparé de `stemEq.hp` pour ne JAMAIS interférer avec les filtres de séparation
   * spectrale (medley, Genre Flip, De-Harsh). */
  private stemComplementHp: Partial<Record<StemName, BiquadFilterNode>> = {};
  /** ALC-322-2 : dernière fréquence CIBLE du passe-haut de complément (idempotence de la boucle 60 fps). */
  private stemComplementHpTarget: Partial<Record<StemName, number>> = {};
  private stemNodes: AudioBufferSourceNode[] = [];
  /** ALC-246-1 : moteur 4 <audio> par stem — Key Lock NATIF (`preservesPitch`), la hauteur et le
   * timbre restent 100 % d'origine même quand `playbackRate ≠ 1` (jusqu'à ±10 % de tempo). */
  private stemEls: Partial<Record<StemName, HTMLAudioElement>> = {};
  private stemElSrcs: Partial<Record<StemName, MediaElementAudioSourceNode>> = {};
  private stemElUrls: Partial<Record<StemName, string>> = {};
  private stemMediaActive = false;
  /** ALC-252-1 : moteur stems EXCLUSIF AudioBufferSourceNode (échantillon-précis) — plus aucune
   * balise <audio>/createMediaElementSource : WebView2 bloque silencieusement plusieurs des 8
   * éléments simultanés (stems muets malgré el.play()). */
  /** Vrai si la couche stems est en cours de lecture (démarrée au même échantillon). */
  private stemPlaying = false;
  /**
   * ALC-183 : génération de lecture. Toute play()/playStems() relative à une génération annulée
   * (stop/pause survenus PENDANT le démarrage asynchrone) est avortée AVANT de lancer le moindre
   * node audio → une continuation $effect périmée ne peut plus relancer <audio>.play() (mono) ni
   * playStems() alors que le transport est au repos (régression ALC-182 « le mono revient »).
   */
  private _playGen = 0;
  /** ALC-175 : vrai dès que ≥1 stem est chargé → lecture exclusive stems (mono coupé). */
  private stemsReady = false;
  /** ALC-176 : VERROU DUR du mode stems — tant qu'il est actif, le <audio> mono ne peut
   *  JAMAIS produire de son : muted+paume+déconnecté, et play() n'atteint plus jamais audio.play(). */
  stemModeActive = false;
  /** ALC-175 : vrai quand srcNode (buffer mono) est déconnecté. */
  private monoDisconnected = false;
  /** Horloge synthétique en mode stems : origine ctx + offset de départ (le mono est en pause). */
  private stemStartCtx = 0;
  private stemStartOffset = 0;
  /**
   * ALC-471 : vitesse appliquée au média au moment du démarrage. Sans elle, la position rapportée
   * avançait à 1× pendant que l'audio avançait à `rate×` — l'écart exact que l'utilisateur voit entre
   * la tête de lecture et ce qu'il entend dès qu'une platine a du pitch.
   */
  private stemStartRate = 1;
  /** ALC-193-2 : position stems enregistrée à la pause (reprise synchronisée). */
  private stemOffsetSeconds = 0;
  /** ALC-231 : rôle mashup du canal (ducking orchestral dynamique). */
  private mashupRole: MashupRole = 'none';
  /** ALC-235 : Key Lock des stems — compensation de hauteur (detune) quand playbackRate ≠ 1. */
  keyLock = true;
  /** ALC-231 : filtre `peaking` 1 800 Hz inséré entre highFilter et outGain (rôle 'ost-instrumental'). */
  private ostDuckFilter: BiquadFilterNode | null = null;
  private ostDuckInChain = false;
  /** ALC-294 : filtre d'arrangement PAR PLATINE (hpf/lpf) — bypass neutre `allpass` par défaut. */
  private arrFilter: BiquadFilterNode | null = null;
  /** ALC-312 : filtre *Vocal Pocket* (peaking 2 kHz) sur le chemin du stem `other`. */
  private vocalPocket: BiquadFilterNode | null = null;
  /** ALC-312 : état demandé du pocket (lisible par les tests et le diagnostic). */
  private _vocalPocketActive = false;
  /** ALC-321 : profondeur visée du creux 2 kHz (−3,5 dB nominal, −2 dB quand `other` est déjà
   *  atténué par le ducking contextuel). */
  private _vocalPocketDb = VOCAL_POCKET_DB;
  /** ALC-312 : send de cette platine vers la réverbération partagée (créé au premier play réel). */
  private glueSend: GainNode | null = null;
  /** ALC-328 : lissage vocal actif sur cette platine (stem `vocals` en rôle `'vocal'`). */
  private _vocalPolishOn = false;
  /** ALC-329 : renfort qualité (creux nasal + shelf d'air) posé sur le vocal de cette platine. */
  private _vocalPolishTight = false;
  /** ALC-336 : profil spatial d'écho vocal actif sur le stem `vocals` de cette platine (Deck A). */
  private _vocalEchoOn = false;
  /**
   * ALC-408 : chaîne *Auto-Match Vocal* du stem `vocals` — chaleur (lowshelf 250 Hz), brillance
   * (peaking 3,2 kHz) et trim de niveau. Nœuds DISTINCTS de `stemGains.vocals` : le profil ne touche
   * jamais au mute ni au fader du DJ. `null` tant que le stem `vocals` n'est pas chargé.
   */
  private vocalMatch: { warmth: BiquadFilterNode; presence: BiquadFilterNode; trim: GainNode } | null = null;
  /** ALC-414 : limiteur du bus vocal (`null` quand le contexte n'en fournit pas — mocks de test). */
  private vocalLimiter: DynamicsCompressorNode | null = null;
  /** ALC-408 : profil *Auto-Match Vocal* appliqué (source de vérité de l'idempotence). */
  private _vocalMatchDb: VocalMatchProfile = { ...VOCAL_MATCH_NEUTRAL };
  /** ALC-408 : clé du dernier profil posé — évite de reprogrammer une rampe à chaque frame. */
  private _vocalMatchKey: string | null = null;
  private arrFilterInChain = false;
  /** ALC-421 : cible du filtre d'arrangement en vol (voir `setArrangementFilter`, idempotent). */
  private arrFilterState: { kind: 'none' | 'hpf' | 'lpf'; freqHz: number; rampBeats: number } | null = null;
  private tick: number | null = null;

  /** Callbacks pour synchroniser la position (ROLL) et la durée depuis l'élément <audio>. */
  onTime: ((current: number) => void) | null = null;
  onDuration: ((duration: number) => void) | null = null;
  /**
   * ALC-317 : canal de trace du moteur (chemin de lecture choisi, stems réellement démarrés, rejets) —
   * branché par le store sur l'anneau de diagnostic affiché dans l'interface. Jamais indispensable :
   * tout passe aussi par la console.
   */
  onTrace: ((line: string, isError?: boolean) => void) | null = null;

  /** Trace locale : renvoie au canal du store quand il est branché, sinon à la console. */
  private trace(line: string, isError = false) {
    if (this.onTrace) this.onTrace(line, isError);
    else if (isError) console.error(`[ARR-LAUNCH] deck=${this.id} ${line}`);
    else console.info(`[ARR-LAUNCH] deck=${this.id} ${line}`);
  }
  private _loop: [number, number] | null = null; // ALC-142 auto-loop quantifié [IN, OUT]

  /** ALC-142 : position de lecture courante (s) ; synthétique en mode stems (mono en pause). */
  get position(): number {
    // ALC-246-1 : en mode <audio> par stem, la position est celle de l'élément maître (temps fichier réel).
    if (this.stemMediaActive) {
      const m = this.stemMasterElement();
      if (m) return m.currentTime || 0;
    }
    if (this.stemPlaying) {
      // ALC-471 : la position est en TEMPS FICHIER — elle doit donc inclure le facteur de vitesse.
      // Sans `stemStartRate`, la position avançait à 1× pendant que l'audio avançait à `rate×` :
      // la tête de lecture et le son divergeaient d'autant, dès qu'une platine avait du pitch.
      return this.stemStartOffset + Math.max(0, this.ctx.currentTime - this.stemStartCtx) * this.stemStartRate;
    }
    return this.audio.currentTime || 0;
  }
  get duration(): number { return this.audio.duration || 0; }
  /**
   * ALC-477 — LA VITESSE RÉELLEMENT APPLIQUÉE À L'AUDIO.
   *
   * L'écart mesuré le 22 déc. (déclaré 82 BPM, entendu 122,4 BPM) ne peut pas être tranché sans ce
   * chiffre : `effectiveBpm` dit ce que l'interface croit, `rate` dit ce que le moteur joue. Exposé
   * pour le DIAGNOSTIC — lecture seule.
   */
  get rate(): number { return this.audio.playbackRate || 1; }
  /** Vitesse mémorisée à l'instant du dernier `playStems` (ce que les sources stems font vraiment). */
  get stemsRate(): number { return this.stemStartRate; }
  get loop(): [number, number] | null { return this._loop; }

  /** ALC-142 : boucle quantifiée sur la grille (T_beat = 60 / BPM effectif). */
  setQuantizedLoop(beats: number, bpmEffective: number) {
    const beatSec = 60 / (bpmEffective || 120);
    const t = this.audio.currentTime || 0;
    const inS = Math.floor(t / beatSec) * beatSec;
    this._loop = [inS, inS + beats * beatSec];
  }
  clearLoop() { this._loop = null; }

  // ALC-213 : sous-graphe Rack FX (canal maître) + enregistreur — inséré entre outGain et analyser.
  private fxIn!: GainNode;
  private fxReturn!: GainNode;
  private dryGain!: GainNode;
  private wetGain!: GainNode;
  private fxFilter!: BiquadFilterNode;
  private fxShaper!: WaveShaperNode;
  private flangerDelay?: DelayNode;
  private flangerLfo?: OscillatorNode;
  private flangerLfoGain?: GainNode;
  private fxDelay?: DelayNode;
  private fxDelayFeedback?: GainNode;
  private fxEchoDampen?: BiquadFilterNode;
  private fxReverb?: ConvolverNode;
  private fxReverbSend?: GainNode;
  private fxReverbGain?: GainNode;
  private filterMix!: { dry: GainNode; wet: GainNode };
  private colorMix!: { dry: GainNode; wet: GainNode };
  private tubeInput!: GainNode;
  private flangerInput!: GainNode;
  private echoInput!: GainNode;
  private recStop?: () => { samples: Float32Array; sampleRate: number } | null;
  private recUrl: string | null = null;
  private _fxBuilt = false;
  // ALC-226 : capture PCM WAV du Master post-crossfader (stéréo) pour l'enregistrement mashup.
  private wavStop?: () => { samples: Float32Array; sampleRate: number } | null;

  constructor(id: string) {
    this.id = id;
    // ALC-212 : sampleRate forcé à 48 kHz — les stems décodés (decodeAudioData) sont ré-échantillonnés
    // vers ctx.sampleRate automatiquement, sans aucune division de vitesse.
    this.ctx = new AudioContext({ sampleRate: 48000 });
    this.audio = document.createElement('audio');
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    // ALC-136/ALC-212 : la clé Camelot reste juste quand le playbackRate change (+ variantes navigateur).
    this.audio.preservesPitch = true;
    (this.audio as any).webkitPreservesPitch = true;
    (this.audio as any).mozPreservesPitch = true;
    // ALC-252-1 : moteur <audio>/createMediaElementSource ABANDONNÉ — WebView2 bloque silencieusement
    // plusieurs des 8 éléments <audio> simultanés (drums/bass/other de A et voix de B restent MUETS
    // malgré el.play()). Retour EXCLUSIF au moteur AudioBufferSourceNode échantillon-précis (100 %
    // d'audibilité dès ctx.resume(), synchro parfaite des 4 stems au même lâcher d'échantillon).

    this.lowFilter = this.ctx.createBiquadFilter();
    this.lowFilter.type = 'lowshelf';
    this.lowFilter.frequency.value = 120;
    this.lowFilter.gain.value = 0;

    // ALC-137-4 : égaliseur aigu (highshelf 3.2 kHz).
    this.highFilter = this.ctx.createBiquadFilter();
    this.highFilter.type = 'highshelf';
    this.highFilter.frequency.value = 3200;
    this.highFilter.gain.value = 0;

    // ALC-143 : bande médium (peaking ~900 Hz) — cible des atténuations du Smart Filter.
    this.midFilter = this.ctx.createBiquadFilter();
    this.midFilter.type = 'peaking';
    this.midFilter.frequency.value = 900;
    this.midFilter.Q.value = 0.7;
    this.midFilter.gain.value = 0;

    this.outGain = this.ctx.createGain();
    this.outGain.gain.value = 1;

    // ALC-370 : coupe-circuit true-master, ouvert à l'initialisation.
    this.deckGate = this.ctx.createGain();
    this.deckGate.gain.value = 1;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.buf = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
    this.floatBuf = new Float32Array(this.analyser.fftSize); // ALC-324 : mesure pleine résolution

    // Routage complet (ALC-136-1) : source → lowshelf → gain → analyser → destination.
    this.srcNode = this.ctx.createMediaElementSource(this.audio);
    this.srcNode.connect(this.lowFilter);
    this.lowFilter.connect(this.midFilter);
    this.midFilter.connect(this.highFilter);
    this.highFilter.connect(this.outGain);
    // Rack FX construit paresseusement (ensureFxGraph) pour ne pas créer de nœuds WebAudio au constructeur
    // (les tests unitaires mockent AudioContext sans createWaveShaper/createConvolver). Lecture standard intacte.
    // ALC-370 : outGain → deckGate → analyser. Le galvanomètre lit donc le signal APRÈS la porte :
    // quand elle se ferme, le VU-mètre retombe, ce qui est la preuve visuelle attendue.
    this.outGain.connect(this.deckGate);
    this.deckGate.connect(this.analyser);

    this.analyser.connect(masterGlueBus(this.ctx).input); // ALC-311 : Bus Glue master (au lieu de la destination nue)

    this.audio.addEventListener('timeupdate', () => {
      // ALC-142 : reboucle IN → OUT quand un auto-loop est actif.
      if (this._loop && this.audio.currentTime >= this._loop[1] - 0.02) {
        this.audio.currentTime = this._loop[0];
      }
      this.onTime?.(this.audio.currentTime ?? 0);
    });
    this.audio.addEventListener('loadedmetadata', () => this.onDuration?.(this.audio.duration ?? 0));
  }

  /** ALC-136-1 : réveil explicite de l'AudioContext (geste utilisateur = clic PLAY). */
  async resume(): Promise<void> {
    if (this.ctx.state === 'suspended') {
      try { await this.ctx.resume(); } catch { /* ignoré */ }
    }
  }

  /**
   * ALC-313 : reprise EXPLICITE du contexte dans le geste utilisateur, avec verdict.
   * Après un `stop()` la sortie est **suspendue matériellement** (ALC-184) : un `play()` lancé avant
   * la reprise peut rester muet. Renvoie l'état réel du contexte pour que l'appelant puisse signaler
   * un échec plutôt que de laisser une partition bloquée à `00:00` en silence.
   */
  async resumeContext(): Promise<AudioContextState> {
    if (this.ctx.state === 'suspended') {
      try { await this.ctx.resume(); } catch { /* ignoré — l'état est renvoyé à l'appelant */ }
    }
    return this.ctx.state;
  }

  /** ALC-313/333 : les stems ATTENDUS de ce Player sont-ils réellement montés ? */
  hasStemsLoaded(): boolean {
    const req = this.stemsRequired();
    return req.length > 0 && req.every((s) => this.stemBuffers[s] != null);
  }

  /**
   * ALC-333 : cette platine ne porte qu'une VOIX (piste « (vocal only) ») — elle se joue en mono et
   * n'aura jamais de `drums`/`bass`/`other`. Sert à ne plus exiger 4 stems là où il n'y en a qu'un
   * (aucune séparation n'est lancée sur ces pistes, cf. ALC-332).
   */
  private vocalOnlyStems = false;

  /** ALC-333 : déclare (ou retire) le mode « voix seule » de cette platine. Idempotent. */
  setVocalOnlyStems(enabled: boolean) {
    this.vocalOnlyStems = !!enabled;
  }

  /** ALC-333 : le mode « voix seule » est-il actif sur cette platine ? (diagnostic / tests) */
  isVocalOnlyStems(): boolean {
    return this.vocalOnlyStems;
  }

  /** ALC-333 : stems réellement ATTENDUS sur cette platine — `VOIX` seule en mode `(vocal only)`. */
  stemsRequired(): StemName[] {
    return this.vocalOnlyStems ? ['vocals'] : [...STEM_NAMES];
  }

  /**
   * ALC-315 : la platine peut-elle réellement produire du son ? (`<audio>` alimenté + contexte actif).
   * Un `play()` sur une platine sans source résout sans jamais avancer : l'appelant préfère un motif
   * explicite à un démarrage muet.
   */
  isPlaybackReady(): boolean {
    return !!this.sourcePath && this.ctx.state !== 'closed';
  }

  /** ALC-136-2 : charge les octets en URL blob: et assigne la source à l'élément <audio>. */
  setSource(bytes: ArrayBuffer | number[], mime: string, filePath: string) {
    const buf: ArrayBuffer = bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes).buffer as ArrayBuffer;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(new Blob([buf], { type: mime }));
    this.audio.src = this.url;
    this.sourcePath = filePath;
  }

  /** ALC-137-4 : égaliseur aigu (highshelf 3.2 kHz). */
  setHighShelf(dB: number) {
    this.highFilter.gain.setTargetAtTime(dB, this.ctx.currentTime, 0.08);
  }

  /** ALC-136 : filtre grave en temps réel (basses atténuées). */
  setLowShelf(dB: number) {
    this.lowFilter.gain.setTargetAtTime(dB, this.ctx.currentTime, 0.08);
  }

  /** ALC-143 : bande médium (peaking ~900 Hz) en temps réel — Smart Filter. */
  setMidBand(dB: number) {
    this.midFilter.gain.setTargetAtTime(dB, this.ctx.currentTime, 0.08);
  }

  /** ALC-231 : rôle mashup WebAudio courant du canal. */
  getMashupRole(): MashupRole {
    return this.mashupRole;
  }

  /** ALC-235 : état du Key Lock (compensation de hauteur sur les stems). */
  getKeyLock(): boolean {
    return this.keyLock;
  }

  /** ALC-235 : active/désactive le Key Lock (télémétrie + évolution live). */
  setKeyLock(on: boolean): void {
    this.keyLock = on;
  }

  /**
   * ALC-231 : affecte le rôle mashup du canal. En `'ost-instrumental'`, insère (une seule fois)
   * un filtre `peaking` à 1 800 Hz (Q = 1.0, gain 0 dB) entre `highFilter` et `outGain` — la cible
   * du Dynamic Orchestral Ducking (cordes/cuivres de l'OST). Tout autre rôle retire le filtre et
   * ramène immédiatement le gain à 0 dB (aucun creux résiduel).
   */
  setMashupRole(role: MashupRole) {
    this.mashupRole = role;
    if (role === 'ost-instrumental') {
      this.ensureOstDuckFilter();
      return;
    }
    this.removeOstDuckFilter();
  }

  /** Crée/câble le filtre peaking 1.8 kHz dans la chaîne partagée (idempotent). */
  private ensureOstDuckFilter() {
    if (this.ostDuckInChain) return;
    if (!this.ostDuckFilter) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'peaking';
      f.frequency.value = 1800;
      f.Q.value = 1.0;
      f.gain.value = 0;
      this.ostDuckFilter = f;
    }
    this.highFilter.disconnect(this.outGain);
    this.highFilter.connect(this.ostDuckFilter);
    this.ostDuckFilter.connect(this.outGain);
    this.ostDuckInChain = true;
    const t = this.ctx.currentTime;
    this.ostDuckFilter.gain.cancelScheduledValues(t);
    this.ostDuckFilter.gain.setTargetAtTime(0, t, 0.06);
  }

  /** Dé-câble proprement le filtre peaking (rôle != 'ost-instrumental'). */
  private removeOstDuckFilter() {
    if (!this.ostDuckInChain || !this.ostDuckFilter) return;
    try {
      this.ostDuckFilter.disconnect();
    } catch {
      /* déjà déconnecté */
    }
    this.ostDuckInChain = false;
    this.highFilter.connect(this.outGain);
    const t = this.ctx.currentTime;
    this.ostDuckFilter.gain.cancelScheduledValues(t);
    this.ostDuckFilter.gain.setValueAtTime(0, t);
  }

  /**
   * ALC-231 : Dynamic Orchestral Ducking — module en douceur le gain du creux à 1 800 Hz jusqu'à
   * **−4.5 dB** proportionnellement à l'amplitude instantanée (0..1) du stem vocal OPPOSÉ. Clause 9 :
   * **attaque rapide 15 ms** / **relâchement 90 ms** pour la respiration Call-and-Response (les
   * cordes/chœurs gonflent entre les vers). En rôle ≠ 'ost-instrumental', remet le gain à 0 dB.
   */
  updateDynamicOrchestralDucking(vocalEnvelopeValue: number, maxDuckDb = -4.5) {
    const f = this.ostDuckFilter;
    if (this.mashupRole !== 'ost-instrumental' || !f || !this.ostDuckInChain) {
      if (f && this.ostDuckInChain) {
        const t = this.ctx.currentTime;
        f.gain.cancelScheduledValues(t);
        f.gain.setTargetAtTime(0, t, 0.09); // relâchement 90 ms (clause 9)
      }
      return;
    }
    const v = Math.max(0, Math.min(1, Number.isFinite(vocalEnvelopeValue) ? vocalEnvelopeValue : 0));
    // ALC-235 : creux borné à [−6.5, 0] dB — amplifié à −6.5 dB (anti-collision dialogues)
    // quand l'OST présente un risque de dialogue résiduel, sinon −4.5 dB nominal.
    const depth = Math.min(0, Math.max(-6.5, Number.isFinite(maxDuckDb) ? maxDuckDb : -4.5));
    const targetDb = depth * v;
    const t = this.ctx.currentTime;
    f.gain.cancelScheduledValues(t);
    f.gain.setTargetAtTime(targetDb, t, 0.015); // attaque 15 ms (clause 9)
  }

  /** ALC-105/136/138 : gain maître = volume canal × crossfader égal-puissance. Application immédiate. */
  setOutputGain(g: number) {
    const target = Math.max(0, g); // 0 strict quand volume ou crossfader coupe le canal
    const t = this.ctx.currentTime;
    this.outGain.gain.cancelScheduledValues(t);
    this.outGain.gain.setValueAtTime(target, t);
  }

  /**
   * ALC-428 — FONDU DE SORTIE de fin de partition : rampe LINÉAIRE du gain maître vers zéro, planifiée
   * une seule fois. Elle est prise dans le graphe `outGain → deckGate → analyser`, donc l'enregistreur
   * de mashup l'entend : le fichier se termine en musique, jamais sur une coupure sèche.
   */
  fadeOutOutput(seconds: number): void {
    const dur = Number.isFinite(seconds) && seconds > 0 ? Math.min(10, seconds) : 1.4;
    const t = this.ctx.currentTime;
    const now = Math.max(0, this.outGain.gain.value);
    this.outGain.gain.cancelScheduledValues(t);
    this.outGain.gain.setValueAtTime(now, t);
    this.outGain.gain.linearRampToValueAtTime(0, t + dur);
  }

  /** ALC-136/ALC-212 : pitch/tonalité — playbackRate = 1 + pitchPercent/100, conserve la hauteur, garde-fou octave. */
  setPlaybackRate(pitchPercent: number) {
    const raw = 1 + pitchPercent / 100;
    // ALC-212 : garde-fou dur — un ratio ~0.5 (~0.52 de Julia) ou ~2.0 est normalisé ×2 / ÷2 puis borné à [0.75;1.35],
    // de sorte qu'un calage d'octave fautif ne peut JAMAIS ralentir/dénaturer la voix.
    const rate = normalizePlaybackRate(raw);
    const t = this.ctx.currentTime;
    this.audio.playbackRate = rate;
    // La hauteur tonale reste juste (ré-affirmée — certains navigateurs la réinitialisent).
    this.audio.preservesPitch = true;
    (this.audio as any).webkitPreservesPitch = true;
    (this.audio as any).mozPreservesPitch = true;
    // ALC-176 : en mode stems, pilote EXCLUSIVEMENT les 4 AudioBufferSourceNode.
    // ALC-235 : Key Lock — compensation de hauteur (detune) pour préserver la clé d'origine
    // quand le playbackRate ≠ 1 (ex. Club / fader CADENCE), sans effet « hélium ».
    const cents = this.keyLock ? keyLockCompensationCents(rate) : 0;
    for (const s of this.stemNodes) {
      s.playbackRate.setValueAtTime(rate, t);
      if (s.detune) s.detune.setValueAtTime(cents, t); // ALC-235 : Key Lock (défensif)
    }
    // ALC-246-1 : les <audio> par stem appliquent le même rate — hauteur NATIVELLEMENT préservée.
    for (const name of STEM_NAMES) {
      const el = this.stemEls[name];
      if (!el) continue;
      el.playbackRate = rate;
      el.preservesPitch = true;
      (el as any).webkitPreservesPitch = true;
      (el as any).mozPreservesPitch = true;
    }
  }

  /** ALC-213 : construit une seule fois le sous-graphe Rack FX (dry/wet) inséré entre outGain et analyser. */
  private ensureFxGraph(): void {
    if (this._fxBuilt) return;
    this._fxBuilt = true;
    this.dryGain = this.ctx.createGain();
    this.wetGain = this.ctx.createGain();
    this.wetGain.gain.value = 0;
    this.fxIn = this.ctx.createGain();
    this.fxReturn = this.ctx.createGain();
    this.fxFilter = this.ctx.createBiquadFilter();
    this.fxFilter.type = 'lowpass';
    this.fxFilter.frequency.value = 20000;
    this.fxFilter.Q.value = 0.707;
    this.fxShaper = this.ctx.createWaveShaper();
    this.fxShaper.curve = this.warmCurve(0);
    this.fxShaper.oversample = '2x';
    this.flangerDelay = this.ctx.createDelay(0.05);
    this.flangerDelay.delayTime.value = 0.002;
    this.flangerLfo = this.ctx.createOscillator();
    this.flangerLfo.frequency.value = 0.35;
    this.flangerLfoGain = this.ctx.createGain();
    this.flangerLfoGain.gain.value = 0;
    this.flangerLfo.connect(this.flangerLfoGain);
    this.flangerLfoGain.connect(this.flangerDelay.delayTime);
    this.flangerLfo.start();
    this.fxDelay = this.ctx.createDelay(4);
    this.fxDelay.delayTime.value = 0.25;
    this.fxDelayFeedback = this.ctx.createGain();
    this.fxDelayFeedback.gain.value = 0;
    this.fxEchoDampen = this.ctx.createBiquadFilter();
    this.fxEchoDampen.type = 'lowpass';
    this.fxEchoDampen.frequency.value = 4000;
    this.fxReverb = this.ctx.createConvolver();
    this.fxReverb.buffer = this.syntheticStereoReverb(2.2, this.ctx.sampleRate);
    this.fxReverbSend = this.ctx.createGain();
    this.fxReverbSend.gain.value = 0;
    this.fxReverbGain = this.ctx.createGain();
    this.fxReverbGain.gain.value = 0.8; // ALC-217 : réverb bien présente une fois dosée
    const makeMix = () => {
      const dry = this.ctx.createGain();
      const wet = this.ctx.createGain();
      wet.gain.value = 0;
      return { dry, wet };
    };
    const filtered = this.ctx.createGain();
    const colored = this.ctx.createGain();
    this.filterMix = makeMix();
    this.colorMix = makeMix();
    this.tubeInput = this.ctx.createGain();
    this.tubeInput.gain.value = 0; // Lampe : marge de 6 dB avant les bornes du WaveShaper.
    this.flangerInput = this.ctx.createGain();
    this.flangerInput.gain.value = 0;
    this.echoInput = this.ctx.createGain();
    this.echoInput.gain.value = 0;

    // Chaque slot mélange son effet avec sa propre entrée, sans traverser les effets bypassés.
    this.fxIn.connect(this.filterMix.dry).connect(filtered);
    this.fxIn.connect(this.fxFilter).connect(this.filterMix.wet).connect(filtered);
    filtered.connect(this.colorMix.dry).connect(colored);
    filtered.connect(this.tubeInput).connect(this.fxShaper).connect(this.colorMix.wet);
    filtered.connect(this.flangerInput).connect(this.flangerDelay).connect(this.colorMix.wet);
    this.colorMix.wet.connect(colored);
    colored.connect(this.dryGain);
    colored.connect(this.echoInput).connect(this.fxDelay);
    this.fxDelay.connect(this.fxEchoDampen);
    this.fxEchoDampen.connect(this.fxReturn);
    this.fxEchoDampen.connect(this.fxDelayFeedback).connect(this.fxDelay); // vraie boucle filtrée
    this.fxEchoDampen.connect(this.fxReverbSend); // send parallèle → réverb
    this.fxReverbSend.connect(this.fxReverb);
    this.fxReverb.connect(this.fxReverbGain);
    this.fxReverbGain.connect(this.fxReturn); // réverb → retour wet
    // ALC-370 : le rack s'insère AVANT la porte, qui reste la dernière étape avant l'analyseur :
    // outGain → slots 01/02 → dryGain ou écho/réverb → wetGain → deckGate → analyser.
    // Aucun second lien vers l'analyseur : la porte y est déjà branchée à la construction (+6 dB
    // garanti sinon).
    this.outGain.disconnect(this.deckGate);
    this.outGain.connect(this.fxIn);
    this.fxReturn.connect(this.wetGain);
    this.dryGain.connect(this.deckGate);
    this.wetGain.connect(this.deckGate);
  }

  /** ALC-213 : applique l'état du Rack FX (params DSP + dry/wet) sur ce canal — délai synchronisé au BPM. */
  applyFxRack(fx: FxRackState, bpm: number): void {
    this.ensureFxGraph();
    const t = this.ctx.currentTime;
    const s1 = fx.slot1, s2 = fx.slot2, s3 = fx.slot3;
    const setMix = (dryGain: GainNode, wetGain: GainNode, mix: number) => {
      const { dry, wet } = fxComplementaryBalance(mix);
      dryGain.gain.setTargetAtTime(dry, t, 0.03);
      wetGain.gain.setTargetAtTime(wet, t, 0.03);
    };
    // Slot 01 — marge sous Nyquist (10 % minimum), même à faible fréquence d'échantillonnage.
    this.fxFilter.type = s1.mode === 'HPF' ? 'highpass' : s1.mode === 'BPF' ? 'bandpass' : 'lowpass';
    this.fxFilter.frequency.setTargetAtTime(Math.min(14000, this.ctx.sampleRate * 0.45, Math.max(80, s1.cutoff)), t, 0.02);
    setMix(this.filterMix.dry, this.filterMix.wet, s1.active ? s1.dryWet : 0);
    this.fxFilter.Q.setTargetAtTime(s1.active ? Math.min(12, Math.max(0.2, s1.resonance)) : 0.707, t, 0.02);
    // Slot 02 — Saturation (tanh lampe chaude) / Flanger (LFO sur ligne de délai courte)
    const tubeOn = s2.active && s2.mode === 'LAMPE CHAUDE' && s2.drive > 0.001;
    if (tubeOn) this.fxShaper.curve = this.warmCurve(s2.drive);
    const flangOn = s2.active && s2.mode === 'FLANGER';
    this.tubeInput.gain.setTargetAtTime(tubeOn ? 0.5 : 0, t, 0.02);
    this.flangerInput.gain.setTargetAtTime(flangOn ? 1 : 0, t, 0.02);
    setMix(this.colorMix.dry, this.colorMix.wet, tubeOn || flangOn ? s2.dryWet : 0);
    this.flangerLfoGain?.gain.setTargetAtTime(flangOn ? 0.0014 * Math.min(1, Math.max(0, s2.modulate)) : 0, t, 0.02);
    // Slot 03 — Écho Bande Sync BPM + Réverbération + FIN D'ÉCHO (tailHold)
    // ALC-218 : plancher 110 ms (anti-slapback) — jamais de délai court qui « double » la voix.
    if (s3.active) this.fxDelay?.delayTime.setTargetAtTime(fxEchoDelayClipped(s3.division, bpm, true), t, 0.02);
    this.echoInput.gain.setTargetAtTime(s3.active ? 1 : 0, t, 0.02);
    if (s3.active || s3.tailHold) {
      const fb = Math.min(0.9, Math.max(0, s3.feedback)) * (s3.tailHold ? 1 : 0.35);
      this.fxDelayFeedback?.gain.setTargetAtTime(fb, t, 0.02);
      this.fxReverbSend?.gain.setTargetAtTime(Math.min(1, Math.max(0, s3.reverbMix)), t, 0.02);
    } else {
      this.fxDelayFeedback?.gain.setTargetAtTime(0, t, 0.02);
      this.fxReverbSend?.gain.setTargetAtTime(0, t, 0.02);
    }
    this.fxEchoDampen?.frequency.setTargetAtTime(Math.min(12000, Math.max(200, s3.dampen)), t, 0.02);
    setMix(this.dryGain, this.wetGain, s3.active ? s3.dryWet : 0);
    // En bypass avec HOLD, seule la traînée déjà engagée reste audible sur le signal direct.
    if (!s3.active && s3.tailHold) {
      this.wetGain.gain.setTargetAtTime(fxComplementaryBalance(s3.dryWet).wet, t, 0.03);
    }
  }

  /** Courbe de saturation « lampe chaude » (tanh) — identité si drive ≈ 0. */
  private warmCurve(drive: number): Float32Array<ArrayBuffer> {
    if (drive <= 0.001) {
      const id = new Float32Array(new ArrayBuffer(8));
      id[0] = -1;
      id[1] = 1;
      return id;
    }
    const n = 1024;
    const curve = new Float32Array(new ArrayBuffer(n * 4));
    const k = 1 + 4 * Math.min(1, Math.max(0, drive));
    const norm = Math.tanh(k);
    for (let i = 0; i < n; i++) {
      const v = (i / (n - 1)) * 2 - 1;
      curve[i] = v === 0 ? 0 : Math.tanh(k * v) / norm;
    }
    return curve;
  }

  /** Réverbération stéréo synthétique : impulsion de bruit à décroissance exponentielle. */
  private syntheticStereoReverb(seconds: number, sampleRate: number): AudioBuffer {
    const len = Math.max(1, Math.floor(sampleRate * seconds));
    const buf = this.ctx.createBuffer(2, len, this.ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let last = 0;
      for (let i = 0; i < len; i++) {
        const n = Math.random() * 2 - 1;
        const decay = Math.exp((-3.2 * i) / len);
        last = (last + decay * n) * 0.5;
        data[i] = ch === 1 ? last : last * 0.9;
      }
    }
    return buf;
  }

  /** ALC-213 : capture PCM du flux traité, après fader, Rack FX et porte de platine. */
  startFxRecording(): void {
    this.recStop?.();
    this.recStop = this.beginStereoCapture();
  }

  /** Finalise le WAV immédiatement pour le téléchargement et le Pad Live. */
  stopFxRecording(): string | null {
    if (!this.recStop) return this.recUrl;
    const stop = this.recStop;
    this.recStop = undefined;
    const cap = stop();
    if (this.recUrl) URL.revokeObjectURL(this.recUrl);
    this.recUrl = cap ? URL.createObjectURL(encodeWav16Stereo(cap.samples, cap.sampleRate)) : null;
    return this.recUrl;
  }

  /** ALC-213 : dernière URL d'enregistrement FX (null si aucune). */
  getLastFxRecordingUrl(): string | null {
    return this.recUrl;
  }

  /** ALC-226 : démarre une capture PCM indépendante pour l'enregistrement mashup. */
  startWavCapture(): void {
    this.wavStop?.();
    this.wavStop = this.beginStereoCapture();
  }

  stopWavCapture(): { samples: Float32Array; sampleRate: number } | null {
    const stop = this.wavStop;
    this.wavStop = undefined;
    return stop?.() ?? null;
  }

  private beginStereoCapture(): () => { samples: Float32Array; sampleRate: number } | null {
    const chunks: Float32Array[] = [];
    const sampleRate = this.ctx.sampleRate;
    const proc = this.ctx.createScriptProcessor(1024, 2, 2);
    proc.onaudioprocess = (e: AudioProcessingEvent) => {
      const left = e.inputBuffer.getChannelData(0);
      const right = e.inputBuffer.getChannelData(1);
      const stereo = new Float32Array(left.length * 2);
      for (let i = 0; i < left.length; i++) {
        stereo[2 * i] = left[i];
        stereo[2 * i + 1] = right[i];
      }
      chunks.push(stereo);
    };
    // Une sortie silencieuse garde le processeur actif sans doubler l'écoute du deck.
    const silent = this.ctx.createGain();
    silent.gain.value = 0;
    this.analyser.connect(proc).connect(silent).connect(this.ctx.destination);
    return () => {
      this.analyser.disconnect(proc);
      proc.onaudioprocess = null;
      proc.disconnect();
      silent.disconnect();
      if (!chunks.length) return null;
      const samples = new Float32Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) {
        samples.set(chunk, offset);
        offset += chunk.length;
      }
      return { samples, sampleRate };
    };
  }

  /** REW / FFWD / reprise : déplace la position de lecture (restart stems si en cours). */
  seek(seconds: number) {
    // Avant loadedmetadata, currentTime est la position de départ différée du média.
    const d = this.audio.duration;
    const requested = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
    const t = Number.isFinite(d) && d > 0 ? Math.min(d, requested) : requested;
    this.audio.currentTime = t;
    // ALC-246-1 : en mode <audio> par stem, repositionne chaque élément en continu (pas de re-seek haché).
    if (this.stemMediaActive) {
      for (const name of STEM_NAMES) {
        const el = this.stemEls[name];
        if (!el) continue;
        try {
          el.currentTime = t;
        } catch { /* ignore */ }
      }
      // ALC-249-1 : tout seek re-synchronise l'état média — un stem audible ne reste jamais muet.
      for (const name of STEM_NAMES) this.syncStemMediaState(name);
      this.stemStartOffset = t;
      return;
    }
    if (this.stemPlaying) {
      this.pauseStems();
      void this.playStems(t);
    }
  }

  async play(): Promise<void> {
    // ALC-183 : capture la génération de lecture. Si `stop()` / `pause()` survient pendant le
    // démarrage asynchrone (continuation $effect périmée), on ne lance AUCUNE source audio.
    const gen = this._playGen;
    await this.resume();
    if (gen !== this._playGen) return;
    console.log(
      `[STEMS-DEBUG] PLAY deck=${this.id} stemModeActive=${this.stemModeActive} stemsReady=${this.stemsReady} monoDisconnected=${this.monoDisconnected}`
    );
    if (gen !== this._playGen) return;
    if (this.stemModeActive) {
      // ALC-243-1 : zéro échec silencieux — si le verrou stems est actif sans aucun buffer décodé,
      // on lève une erreur explicite (remontée dans deck.lastError / bandeau) au lieu d'un silence.
      if (!this.stemsReady) {
        // ALC-317 : l'échec est tracé AVANT de lever — il reste lisible même sans console ouverte.
        this.trace('PLAY refusé — mode stems actif mais aucun stem décodé', true);
        throw new Error(`[Stems] mode stems actif mais aucun stem décodé (deck ${this.id}) — lecture impossible`);
      }
      this.trace(`PLAY → chemin STEMS (${STEM_NAMES.filter((s) => this.stemBuffers[s]).length} buffers décodés)`);
      await this.playStems(this.audio.currentTime || 0);
      return;
    }
    if (this.stemsReady && !this.stemModeActive) {
      // Marge de sécurité : buffers stems chargés sans verrou → on les joue quand même.
      this.trace('PLAY → chemin STEMS (buffers présents, verrou levé)');
      await this.playStems(this.audio.currentTime || 0);
      return;
    }
    // Mono : ne peut être déclenché que si le verrou stems est levé ET aucune génération annulée.
    if (gen !== this._playGen) {
      this.trace('PLAY abandonné — génération de lecture annulée entre-temps');
      return;
    }
    this.trace('PLAY → chemin MONO (<audio> complet)');
    try {
      await this.audio.play();
      this.trace('PLAY mono OK — l’élément <audio> avance');
    } catch (err) {
      // ALC-136-3 : aucune erreur audio silencieuse.
      this.trace(`PLAY mono REFUSÉ — ${err instanceof Error ? err.message : String(err)}`, true);
      console.error('[Player] audio.play a échoué', err);
      throw err;
    }
  }

  pause() {
    this._playGen++; // ALC-183 : invalide toute play()/playStems() en vol.
    // ALC-193-2 : mémorise la position stems courante AVANT la coupe, puis coupe MATÉRIELLEMENT :
    // arrêt/déconnexion des stemNodes + pause du mono + AudioContext.suspend() (aucun flux résiduel).
    this.stemOffsetSeconds = this.position;
    this.audio.pause();
    this.pauseStems();
    void this.ctx?.suspend?.();
  }

  // ── ALC-174-2 : couche STEMS additive (jamais à la place de la source single-buffer) ──

  /**
   * Charge les 4 buffers stems (read_audio_file_bytes → decodeAudioData), chacun via son GainNode
   * dédié branché dans la chaîne EQ partagée (LOW 120 → HIGH 3.2 → Volume → Crossfader).
   */
  async loadStems(paths: Partial<Record<StemName, string>>) {
    const wasActive = this.stemModeActive;
    this.disposeStems();
    this.stemModeActive = wasActive; // disposeStems ne reconnecte pas le mono si verrou actif.
    // ALC-193-1 : décodage des 4 WAV en PARALLÈLE (Promise.all) — fini le for-await séquentiel
    // qui gelait le 1er ▶ LANCER A + B pendant ~30 s sur 8 fichiers de ~62 Mo.
    // ALC-195-2 : lecture BINAIRE brute (ArrayBuffer natif, aucun JSON) + décodage direct.
    const _perfT0 = performance.now();
    await Promise.all(
      STEM_NAMES.map(async (name) => {
        const p = paths[name];
        if (!p) return;
        try {
          const buffer = await this.ctx.decodeAudioData(await audioIpc.readAudioFileRaw(p));
          const gain = this.ctx.createGain();
          gain.gain.value = 1;
          if (name === 'vocals') {
            // ALC-218 : nettoyage spectral OFF-LINE non destructif sur le buffer vocals — coupe-bas
            // propre (< 90 Hz), contrôle doux des sibilantes / fuites aiguës (> ~7 kHz) et atténuation
            // des silences sans chant. Réduit la brillance de la voix sans en dénaturer le timbre.
            for (let c = 0; c < buffer.numberOfChannels; c++) {
              const ch = buffer.getChannelData(c);
              ch.set(cleanVocalsSamples(ch, buffer.sampleRate));
            }
            // ALC-182-2 : EQ transparent NON destructif (renforcé) sur le canal vocals — coupe le
            // sub-vocal (< 80 Hz) et adoucit la zone > ~9 kHz (cymbales), sans ternir la voix.
            const hp = this.ctx.createBiquadFilter();
            hp.type = 'highpass';
            hp.frequency.value = 85;
            hp.Q.value = 0.7;
            const lp = this.ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.value = 11500;
            lp.Q.value = 0.5;
            // ALC-329 : deux bandes de renfort qualité, TRANSPARENTES au repos (gain 0) et posées
            // uniquement par `setVocalPolish(_, true)` — creux nasal (@1,8 kHz, duretés de la voix
            // nasale) et shelf d'air (@8 kHz, métal/sibilances résiduels). Hors du corps de la voix :
            // aucune bande utile (100 Hz – 8 kHz) n'est atténuée.
            const nasal = this.ctx.createBiquadFilter();
            nasal.type = 'peaking';
            nasal.frequency.value = VOCAL_POLISH.nasalNotchHz;
            nasal.Q.value = VOCAL_POLISH.nasalNotchQ;
            nasal.gain.value = 0;
            const air = this.ctx.createBiquadFilter();
            air.type = 'highshelf';
            air.frequency.value = VOCAL_POLISH.airShelfHz;
            air.gain.value = 0;
            // ALC-330 : creux des artefacts d'étirement/séparation (≈5 kHz) et léger appui de
            // présence (≈2,6 kHz, PLAFONNÉ) — transparents au repos, posés avec le renfort qualité.
            const artifact = this.ctx.createBiquadFilter();
            artifact.type = 'peaking';
            artifact.frequency.value = VOCAL_POLISH.artifactNotchHz;
            artifact.Q.value = VOCAL_POLISH.artifactNotchQ;
            artifact.gain.value = 0;
            const presence = this.ctx.createBiquadFilter();
            presence.type = 'peaking';
            presence.frequency.value = VOCAL_POLISH.presenceHz;
            presence.Q.value = VOCAL_POLISH.presenceQ;
            presence.gain.value = 0;
            gain.connect(hp);
            hp.connect(lp);
            lp.connect(nasal);
            nasal.connect(air);
            air.connect(artifact);
            artifact.connect(presence);
            presence.connect(this.lowFilter);
            // ALC-408 : chaîne *Auto-Match Vocal* en SORTIE du stem vocal — chaleur (lowshelf 250 Hz),
            // brillance (peaking 3,2 kHz) et trim de niveau, TOUS neutres au repos (0 dB / ×1). Nœuds
            // dédiés : le profil ne touche jamais `stemGains.vocals` (mute / fader du DJ intacts).
            const matchWarmth = this.ctx.createBiquadFilter();
            matchWarmth.type = 'lowshelf';
            matchWarmth.frequency.value = VOCAL_MATCH.warmthHz;
            matchWarmth.gain.value = 0;
            const matchPresence = this.ctx.createBiquadFilter();
            matchPresence.type = 'peaking';
            matchPresence.frequency.value = VOCAL_MATCH.presenceHz;
            matchPresence.Q.value = VOCAL_MATCH.presenceQ;
            matchPresence.gain.value = 0;
            const matchTrim = this.ctx.createGain();
            matchTrim.gain.value = 1;
            // ALC-414 : GARDE-FOU DE NIVEAU du bus vocal, en aval du trim Auto-Match. Le plafond du
            // profil passe à +9.0 dB : sans limiteur, une voix déjà chaude saturerait la sortie. Seuil
            // −2 dB / ratio 4 / attaque 5 ms / relâchement 80 ms — transparent tant que la voix reste
            // sous le seuil, il ne se déclenche que sur les crêtes. Contexte incomplet (mock de test)
            // → relais DIRECT, jamais d'échec de chargement de stems.
            const matchLimiter = createVocalBusLimiter(this.ctx);
            presence.connect(matchWarmth);
            matchWarmth.connect(matchPresence);
            matchPresence.connect(matchTrim);
            if (matchLimiter) {
              matchTrim.connect(matchLimiter);
              matchLimiter.connect(this.lowFilter);
            } else {
              matchTrim.connect(this.lowFilter);
            }
            this.vocalLimiter = matchLimiter;
            this.vocalMatch = { warmth: matchWarmth, presence: matchPresence, trim: matchTrim };
            this.applyVocalMatchToNodes(); // pose l'état mémorisé (profil peut-être déjà demandé)
            this.stemVocalsBands = { nasal, air, artifact, presence };
            this.stemEq[name] = { hp, lp };
          } else {
            // ALC-26x : sculpture spectrale (Crossover OST × OST & Medley) — HP 20 Hz + LP 20 kHz
            // transparents + peaking 0 dB pré-câblés en série, réglés via setStemBandFilter / setStemMidNotch.
            const hp = this.ctx.createBiquadFilter();
            hp.type = 'highpass';
            hp.frequency.value = 20;
            hp.Q.value = 0.7;
            const lp = this.ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.value = 20000;
            lp.Q.value = 0.5;
            const pk = this.ctx.createBiquadFilter();
            pk.type = 'peaking';
            pk.frequency.value = 1500;
            pk.Q.value = 1.0;
            pk.gain.value = 0; // transparent par défaut
            gain.connect(hp);
            hp.connect(lp);
            lp.connect(pk);
            // ALC-312 : le stem `other` (tissu instrumental) traverse le *Vocal Pocket* avant l'EQ de
            // canal — 0 dB au repos, −3.5 dB à 2 kHz dès qu'une voix chante (cf. setVocalPocket).
            let tail: BiquadFilterNode = pk;
            if (name === 'other') {
              const pocket = this.ctx.createBiquadFilter();
              pocket.type = 'peaking';
              pocket.frequency.value = VOCAL_POCKET_FREQ;
              pocket.Q.value = VOCAL_POCKET_Q;
              pocket.gain.value = this._vocalPocketActive ? this._vocalPocketDb : 0;
              pk.connect(pocket);
              tail = pocket;
              this.vocalPocket = pocket;
            }
            // ALC-322-2 : passe-haut DÉDIÉ au complément de respiration, en fin de chaîne du stem
            // (20 Hz au repos = transparent). Pendant la respiration, le complément `other` est filtré
            // à ~250 Hz : 40 % (médiane, mesuré) de l'énergie d'un `other` chanté vit sous 250 Hz,
            // exactement la bande de la basse/batterie de l'OST — c'est le doublon à retirer.
            const compHp = this.ctx.createBiquadFilter();
            compHp.type = 'highpass';
            compHp.frequency.value = RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ;
            compHp.Q.value = 0.7;
            tail.connect(compHp);
            compHp.connect(this.lowFilter);
            this.stemComplementHp[name] = compHp;
            this.stemEq[name] = { hp, lp, pk };
          }
          this.stemBuffers[name] = buffer;
          this.stemGains[name] = gain;
          this.stemEnvelopes[name] = this.computeEnvelope(buffer, 512);
          // ALC-252-1 : PLUS aucun <audio>/createMediaElementSource par stem (WebView2 les bloque
          // silencieusement) — seul le buffer AudioBufferSourceNode est créé (synchro parfaite).
        } catch (e) {
          console.error('[Stems] chargement impossible :', name, p, e);
        }
      })
    );
    this.stemsReady = STEM_NAMES.some((n) => !!this.stemBuffers[n]);
    if (this.stemsReady) {
      console.log(
        `[STEMS-PERF] loadStems deck=${this.id} → 4 WAV chargés+décodés en ${Math.round(performance.now() - _perfT0)} ms (objectif < 350 ms)`
      );
    }
  }

  /** Démarre les stems disponibles au MÊME échantillon (même `when`, même `offset`). */
  async playStems(currentTime: number) {
    // ALC-183 : avorte si stop/pause survient pendant le resume asynchrone (continuation $effect).
    const gen = this._playGen;
    // ALC-312 : premier play réel → le send vers la réverbération partagée est branché (jamais au
    // constructeur : les contextes mockés des tests n'ont pas `createConvolver`).
    this.ensureGlueReverb();
    // ALC-317 : entrée tracée (offsets, buffers réellement disponibles) — un clic ne peut plus
    //    aboutir ici sans laisser une ligne observable.
    this.trace(
      `playStems — offset=${Math.max(0, currentTime).toFixed(3)}s buffers=${STEM_NAMES.filter((s) => this.stemBuffers[s]).length}/4 modeStems=${this.stemModeActive}`
    );
    await this.resume();
    if (gen !== this._playGen) {
      this.trace('playStems abandonné — génération de lecture annulée');
      return;
    }
    // ALC-252-1 : moteur UNIQUE AudioBufferSourceNode (échantillon-précis) — plus aucune balise
    // <audio> par stem (WebView2 bloque silencieusement plusieurs des 8 éléments simultanés).
    // ALC-219 : UNICITÉ des sources stems. On arrête/détruit toute couche précédente AVANT d'en
    // créer une nouvelle : sinon les anciens AudioBufferSourceNode (toujours branchés) continuent
    // de jouer et un re-déclenchement (AUTO VOIX / AUTO-MIX / ré-entrée $effect / re-PLAY) empile
    // une 2e lecture → instrumental entendu EN DOUBLE. `pauseStems` couvre le cas vide.
    this.pauseStems();
    // ALC-252-1 : les 4 sources démarrent au MÊME instant futur (+15 ms) — synchronisation à
    // l'échantillon près entre drums/bass/other/vocals (zéro dérive, 100 % d'audibilité).
    const when = this.ctx.currentTime + 0.015;
    const offset = Math.max(0, currentTime);
    const rate = this.audio.playbackRate || 1;
    console.log(
      `[STEMS-DEBUG] playStems deck=${this.id} stemModeActive=${this.stemModeActive} gains=${JSON.stringify(
        Object.fromEntries(STEM_NAMES.map((s) => [s, this.stemGainValue(s)]))
      )}`
    );
    this.stemStartCtx = when;
    this.stemStartOffset = offset;
    this.stemStartRate = rate > 0 ? rate : 1; // ALC-471 : mémorisé pour la position

    this.stemNodes = [];
    // ALC-252-1 : applique les stemDesiredGains COURANTS dès la création des nœuds (setStemGain
    // immédiat : cancelScheduledValues + setValueAtTime) — mutes/volumes respectés au 1er échantillon.
    for (const name of STEM_NAMES) this.setStemGain(name, this.stemDesiredGains[name] ?? 1);
    // ALC-235 : compensation Key Lock (detune) des stems quand playbackRate ≠ 1.
    const cents = this.keyLock ? keyLockCompensationCents(rate) : 0;
    for (const name of STEM_NAMES) {
      const buffer = this.stemBuffers[name];
      const gain = this.stemGains[name];
      if (!buffer || !gain) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = rate;
      if (src.detune) src.detune.value = cents; // ALC-235 : Key Lock (défensif si node sans detune)
      src.connect(gain);
      src.start(when, offset);
      this.stemNodes.push(src);
    }
    // ALC-316 : aucun démarrage MUET — si aucun stem n'a pu être lancé (buffers absents ou
    //    indécodables), la position retomberait sur l'élément <audio> immobile : compteurs et tête de
    //    lecture figés à 00:00 sans la moindre erreur. On lève un motif explicite au lieu de ne rien faire.
    if (this.stemNodes.length === 0) {
      this.stemPlaying = false;
      this.trace(`playStems REFUSÉ — aucun stem démarré (buffers=${STEM_NAMES.filter((s) => this.stemBuffers[s]).length}/4)`, true);
      throw new Error(`[Stems] aucun stem démarré (deck ${this.id}) — buffers absents ou indécodables`);
    }
    this.stemPlaying = true;
    if (this.stemPlaying) this.startTicker();
    this.trace(`playStems OK — ${this.stemNodes.length} stem(s) démarré(s) à t=${offset.toFixed(3)}s, rate=${rate.toFixed(4)}`);
    // ALC-220 : diagnostic [STEMS-DEBUG] — gain de bout en bout du chemin vocals + état Rack FX.
    console.log(
      `[STEMS-DEBUG] playStems deck=${this.id} vocalsConnected=${!!(
        this.stemBuffers.vocals && this.stemGains.vocals && this.stemEq.vocals
      )} vocalsGain=${this.stemGainValue('vocals')} dryGain=${this.dryGain?.gain.value} wetGain=${this.wetGain?.gain.value} keyLock=${this.keyLock} rate=${rate.toFixed(4)} detune=${cents.toFixed(2)}`
    );
  }

  pauseStems() {
    this.stopTicker();
    if (this.stemMediaActive) {
      for (const name of STEM_NAMES) {
        const el = this.stemEls[name];
        if (!el) continue;
        try {
          el.pause();
        } catch { /* ignore */ }
      }
      this.stemMediaActive = false;
      this.stemPlaying = false;
    }
    if (this.stemNodes.length === 0) {
      this.stemPlaying = false;
      return;
    }
    for (const s of this.stemNodes) {
      try {
        s.stop();
        s.disconnect(); // ALC-184 : déconnecte aussi la source (aucun résidu dans le graphe).
      } catch {
        /* déjà arrêté / déconnecté */
      }
    }
    this.stemNodes = [];
    this.stemPlaying = false;
  }

  /** ALC-249-1 : re-synchronise l'<audio> d'un stem sur l'état réel de son GainNode — un stem
   * AUDIBLE (gain effectif > 0) ne doit JAMAIS rester `muted` ni en `volume < 1` (l'élément est
   * alors muet même si le GainNode est ouvert → silence total au franchissement d'ENTRÉE VOIX
   * quand un preset a figé `el.muted=true` avant la création des éléments). */
  private syncStemMediaState(name: StemName) {
    const el = this.stemEls[name];
    if (!el) return;
    const desired = this.stemDesiredGains[name] ?? 0;
    const audible = desired > 0.001;
    // ALC-320 : une extinction FONDUE en vol retient le mute de l'élément (le GainNode fait le
    // fondu) — `AudioParam.value` étant stale après `setTargetAtTime`, c'est l'échéance posée par
    // `setStemVolume` qui décide, et le ticker 200 ms applique le mute une fois la rampe retombée.
    const hold = this.stemMuteNotBefore[name] ?? 0;
    el.muted = !audible && !(hold > performance.now());
    if (audible && el.volume !== 1) el.volume = 1.0; // le GainNode reste la SEULE source de vérité
  }

  /** ALC-249-2 : état réel des 4 <audio> stems (muted/paused) du canal — consommé par le
   * `[AUDIO-WATCHDOG]` du store au franchissement d'ENTRÉE VOIX. */
  /**
   * ALC-452 : l'ÉCHANTILLON décodé d'un stem, pour un rendu HORS-LIGNE (export du mashup). Lecture seule :
   * on ne touche ni au graphe audio, ni à l'état de lecture. Rend `null` quand le stem n'est pas décodé —
   * l'appelant doit alors le DIRE, jamais rendre un silence à la place d'un stem.
   */
  stemBuffer(name: StemName): AudioBuffer | null {
    return this.stemBuffers[name] ?? null;
  }

  getStemMediaState(): Record<StemName, { muted: boolean | null; paused: boolean | null }> {
    const out = {} as Record<StemName, { muted: boolean | null; paused: boolean | null }>;
    for (const n of STEM_NAMES) {
      const el = this.stemEls[n];
      out[n] = el ? { muted: el.muted, paused: el.paused } : { muted: null, paused: null };
    }
    return out;
  }

  /**
   * ALC-312 : bascule de gain d'un stem en LECTURE avec rampe courte (`setTargetAtTime`, 90 ms par
   * défaut) — aucune bascule sèche ni clic aux frontières de la partition. Le `stop()` / `pause()`
   * garde le chemin NET ([`setStemGain`], latence zéro) : une coupure doit rester une coupure.
   */
  setStemGainSmooth(name: StemName, gain: number, rampMs = STEM_TRANSITION_RAMP_MS) {
    const target = Math.max(0, Number.isFinite(gain) ? gain : 0);
    const g = this.stemGains[name];
    if (g) {
      const t = this.ctx.currentTime;
      const tau = Math.max(0.001, (rampMs || STEM_TRANSITION_RAMP_MS) / 1000);
      try {
        g.gain.cancelScheduledValues(t);
        g.gain.setTargetAtTime(target, t, tau);
      } catch {
        g.gain.value = target; // contexte sans AudioParam programmable : au moins la cible
      }
    }
    this.stemDesiredGains[name] = target;
    this.syncStemMediaState(name);
  }

  /**
   * ALC-312 : *Vocal Pocket* dynamique — atténue doucement ~2 kHz du tissu instrumental (`other`)
   * quand une voix est active, pour dégager la présence vocale dans les refrains denses, puis relâche
   * à 0 dB. Rampe 50 ms : la voix ne « saute » jamais dans un creux spectral.
   */
  setVocalPocket(active: boolean, depthDb: number = VOCAL_POCKET_DB) {
    const depth = Number.isFinite(depthDb) ? Math.min(-0.5, Math.max(-6, depthDb)) : VOCAL_POCKET_DB;
    const changed = this._vocalPocketActive !== !!active || this._vocalPocketDb !== depth;
    this._vocalPocketActive = !!active;
    this._vocalPocketDb = depth;
    const f = this.vocalPocket;
    // ALC-321 : aucune reprogrammation si l'état ET la profondeur sont inchangés — la boucle 60 fps
    // du store peut appeler cette méthode à chaque frame sans relancer une rampe en continu.
    if (!f || !changed) return;
    const t = this.ctx.currentTime;
    try {
      f.gain.cancelScheduledValues(t);
      f.gain.setTargetAtTime(this._vocalPocketActive ? this._vocalPocketDb : 0, t, 0.05);
    } catch {
      f.gain.value = this._vocalPocketActive ? this._vocalPocketDb : 0;
    }
  }

  /** Le *Vocal Pocket* est-il demandé ? */
  get vocalPocketActive(): boolean {
    return this._vocalPocketActive;
  }

  /** Gain (dB) visé par le *Vocal Pocket* — lisible par les tests et la télémétrie. */
  vocalPocketGainDb(): number {
    return this._vocalPocketActive ? this._vocalPocketDb : 0;
  }

  /** Le filtre *Vocal Pocket* existe-t-il dans la chaîne (stem `other` chargé) ? */
  hasVocalPocket(): boolean {
    return this.vocalPocket != null;
  }

  /**
   * ALC-408 — *Auto-Match Vocal* : pose le profil d'adaptation (niveau + brillance + chaleur) sur le
   * stem `vocals` de CETTE platine. Trois nœuds DÉDIÉS (jamais `stemGains.vocals`) : le mute et le
   * fader du DJ restent maîtres. Rampe `setTargetAtTime(…, 0.08)` — aucun clic. Idempotent : un profil
   * inchangé ne reprogramme rien (la boucle 60 fps peut appeler la méthode à chaque trame).
   */
  setVocalMatch(profile: VocalMatchProfile | null | undefined) {
    const wanted = profile ?? VOCAL_MATCH_NEUTRAL;
    const target: VocalMatchProfile = {
      gainTrimDb: Number.isFinite(wanted.gainTrimDb) ? wanted.gainTrimDb : 0,
      presenceShelfDb: Number.isFinite(wanted.presenceShelfDb) ? wanted.presenceShelfDb : 0,
      warmthDb: Number.isFinite(wanted.warmthDb) ? wanted.warmthDb : 0,
    };
    const key = `${target.gainTrimDb}:${target.presenceShelfDb}:${target.warmthDb}`;
    if (key === this._vocalMatchKey) return; // idempotent
    this._vocalMatchKey = key;
    this._vocalMatchDb = target;
    this.applyVocalMatchToNodes();
  }

  /** ALC-408 : pose l'état mémorisé sur les nœuds (sans test d'idempotence). */
  private applyVocalMatchToNodes() {
    const nodes = this.vocalMatch;
    if (!nodes) return; // stem `vocals` non chargé : l'état reste mémorisé, rien à poser
    const t = this.ctx.currentTime;
    const ramp = (p: AudioParam, v: number) => {
      try {
        p.cancelScheduledValues(t);
        p.setTargetAtTime(v, t, VOCAL_MATCH.rampSeconds);
      } catch {
        p.value = v;
      }
    };
    ramp(nodes.warmth.gain, this._vocalMatchDb.warmthDb);
    ramp(nodes.presence.gain, this._vocalMatchDb.presenceShelfDb);
    ramp(nodes.trim.gain, Math.pow(10, this._vocalMatchDb.gainTrimDb / 20));
  }

  /** ALC-408 : retrait du profil — retour EXACT au neutre (`0 dB` partout, gain ×1), rampes douces. */
  resetVocalMatch() {
    this.setVocalMatch(VOCAL_MATCH_NEUTRAL);
  }

  /** ALC-408 : la chaîne *Auto-Match Vocal* existe-t-elle (stem `vocals` chargé) ? */
  hasVocalMatch(): boolean {
    return this.vocalMatch != null;
  }

  /** ALC-408 : profil actuellement appliqué — lecture seule (télémétrie, tests). */
  vocalMatchProfile(): VocalMatchProfile {
    return { ...this._vocalMatchDb };
  }

  /**
   * ALC-312 : branche le send de cette platine vers la réverbération partagée (créée au premier play
   * réel, jamais au constructeur : les mocks de test n'ont pas `createConvolver`). Idempotent.
   */
  private ensureGlueReverb() {
    if (this.glueSend) return;
    try {
      const bus = sharedGlueReverb(this.ctx);
      if (!bus.available) return;
      const send = this.ctx.createGain();
      send.gain.value = GLUE_REVERB_SEND_LEVEL;
      this.outGain.connect(send);
      send.connect(bus.input);
      this.glueSend = send;
    } catch (err) {
      console.warn('[Player] send Shared Glue Reverb indisponible', err);
    }
  }

  /** ALC-312 : débranche le send de la platine (libération / test du nettoyage). */
  detachGlueReverb() {
    if (!this.glueSend) return;
    try {
      this.glueSend.disconnect();
    } catch {
      /* ignoré */
    }
    this.glueSend = null;
  }

  /** Le send vers la réverbération partagée est-il branché ? */
  hasGlueReverbSend(): boolean {
    return this.glueSend != null;
  }

  /**
   * ALC-322 : dosage `wet` courant du bus de RÉVERBÉRATION PARTAGÉE (null si le bus n'est pas
   * disponible) — lecture seule, pour les tests et la télémétrie. Attention : `this.wetGain` est le
   * nœud wet du RACK FX, pas celui de la réverbération partagée ; on lit donc `bus.wet`.
   */
  glueReverbWet(): number | null {
    try {
      const bus = sharedGlueReverb(this.ctx);
      return bus.wet ? bus.wet.gain.value : null;
    } catch {
      return null;
    }
  }

  /**
   * ALC-312 : dosage `wet` de la réverbération partagée (0 → 0.3, défaut 0.10). Rampe 50 ms pour ne
   * jamais ajouter d'espace d'un coup ; valeur bornée, jamais un effet de façade.
   * ALC-322 : le dosage est piloté de façon ADAPTATIVE au lancement d'un mashup
   * (`reverbWetForTrack`) et restauré au nominal à l'arrêt.
   */
  setGlueReverbWet(wet: number) {
    const bus = sharedGlueReverb(this.ctx);
    const target = Math.max(0, Math.min(GLUE_REVERB_MAX_WET, Number.isFinite(wet) ? wet : GLUE_REVERB_DEFAULT_WET));
    if (!bus.wet) return;
    const t = this.ctx.currentTime;
    try {
      bus.wet.gain.cancelScheduledValues(t);
      bus.wet.gain.setTargetAtTime(target, t, 0.05);
    } catch {
      bus.wet.gain.value = target;
    }
  }

  /**
   * ALC-328 : lissage/enrobage du stem VOCAL (platine en rôle `'vocal'`) — passe-bas DOUX
   * (11 500 → 9 500 Hz, Q 0,5) qui arrondit les sibilances/artefacts métalliques HTDemucs, et
   * surcroît LÉGER d'envoi vers la réverbération partagée (×1,8 sur `glueSend` de CETTE platine —
   * jamais le `wet` du bus, qui a un seul écrivain, cf. ALC-322). Pose et retrait par rampe ;
   * `false` restaure EXACTEMENT le nominal (11,5 kHz, ×1). Idempotent. Hors rôle `'vocal'`, la
   * fonction ne touche à RIEN (aucun effet de façade sur une platine instrumentale).
   */
  setVocalPolish(enabled: boolean, reinforced = false, stretchRate = 1) {
    const spec = vocalPolishSpec(this.mashupRole, enabled, reinforced, stretchRate);
    const active = !!spec?.enabled;
    const tight =
      !!spec &&
      (spec.nasalGainDb !== 0 || spec.airGainDb !== 0 || spec.artifactGainDb !== 0 || spec.presenceGainDb !== 0);
    if (active === this._vocalPolishOn && tight === this._vocalPolishTight) return; // idempotent
    this._vocalPolishOn = active;
    this._vocalPolishTight = tight;
    const targetHz = spec ? spec.targetLowPassHz : STEM_VOCAL_LOWPASS_HZ;
    const q = spec ? spec.lowPassQ : VOCAL_POLISH.softLowPassQ;
    const t = this.ctx.currentTime;
    const lp = this.stemEq['vocals']?.lp;
    if (lp) {
      try {
        lp.Q.cancelScheduledValues(t);
        lp.Q.setTargetAtTime(q, t, 0.08);
        lp.frequency.cancelScheduledValues(t);
        lp.frequency.setTargetAtTime(targetHz, t, 0.08);
      } catch {
        lp.frequency.value = targetHz;
      }
    }
    // ALC-329 : renfort qualité du vocal (creux nasal + shelf d'air) — rampes, transparentes hors mode.
    const bands = this.stemVocalsBands;
    if (bands) {
      const ramp = (p: AudioParam, v: number) => {
        try {
          p.cancelScheduledValues(t);
          p.setTargetAtTime(v, t, VOCAL_POLISH.rampSeconds);
        } catch {
          p.value = v;
        }
      };
      ramp(bands.nasal.gain, spec ? spec.nasalGainDb : 0);
      ramp(bands.air.gain, spec ? spec.airGainDb : 0);
      // ALC-330 : artefacts de séparation (creux) et présence (bosse plafonnée).
      ramp(bands.artifact.gain, spec ? spec.artifactGainDb : 0);
      ramp(bands.presence.gain, spec ? spec.presenceGainDb : 0);
    }
    // Réverbération légère contrôlée : on dose l'ENVOI de cette platine (le bus reste partagé). ALC-329
    // borne le surcroît (`reverbSendFactorMax`) pour ne jamais noyer le texte chanté.
    if (active) this.ensureGlueReverb();
    if (this.glueSend) {
      const g = GLUE_REVERB_SEND_LEVEL * (spec ? spec.reverbSendFactor : 1);
      try {
        this.glueSend.gain.cancelScheduledValues(t);
        this.glueSend.gain.setTargetAtTime(g, t, VOCAL_POLISH.rampSeconds);
      } catch {
        this.glueSend.gain.value = g;
      }
    }
  }

  /** ALC-328 : retrait du lissage vocal (fin de séquence) — retour au nominal strict. */
  clearVocalPolish() {
    this.setVocalPolish(false);
  }

  /**
   * ALC-336 : profil spatial d'écho vocal sur le stem `vocals` (typiquement Deck A en réponse au
   * lead vocal du Deck B) — filtrage bande passante léger (HP 360 Hz / LP 3800 Hz, espace lointain)
   * et envoi dosé vers la *Shared Glue Reverb* (×1,55 sur `glueSend` de cette platine, sans toucher
   * le `wet` du bus partagé). `false` restaure EXACTEMENT le nominal (HP 85 Hz, LP 11 500 Hz, ×1).
   * Idempotent, rampes douces sans clic.
   */
  setVocalEchoProfile(enabled: boolean) {
    const active = !!enabled;
    if (active === this._vocalEchoOn) return; // idempotent
    this._vocalEchoOn = active;
    const spec = vocalEchoProfileSpec(active);
    const t = this.ctx.currentTime;
    const tau = Math.max(0.015, spec.rampMs / 1000 / 3);
    const eq = this.stemEq['vocals'];
    if (eq?.hp) {
      try {
        eq.hp.frequency.cancelScheduledValues(t);
        eq.hp.frequency.setTargetAtTime(spec.highPassHz, t, tau);
      } catch {
        eq.hp.frequency.value = spec.highPassHz;
      }
    }
    if (eq?.lp) {
      try {
        eq.lp.frequency.cancelScheduledValues(t);
        eq.lp.frequency.setTargetAtTime(spec.lowPassHz, t, tau);
      } catch {
        eq.lp.frequency.value = spec.lowPassHz;
      }
    }
    if (active) this.ensureGlueReverb();
    if (this.glueSend) {
      const g = GLUE_REVERB_SEND_LEVEL * spec.reverbSendFactor;
      try {
        this.glueSend.gain.cancelScheduledValues(t);
        this.glueSend.gain.setTargetAtTime(g, t, tau);
      } catch {
        this.glueSend.gain.value = g;
      }
    }
  }

  /** ALC-336 : retrait du profil spatial d'écho vocal (fin de séquence) — retour au nominal strict. */
  clearVocalEchoProfile() {
    this.setVocalEchoProfile(false);
  }

  /** ALC-336 : le profil d'écho vocal est-il actif sur cette platine ? (diagnostic / tests) */
  vocalEchoProfileActive(): boolean {
    return this._vocalEchoOn;
  }

  /** ALC-336 : fréquences courantes du filtre vocal (diagnostic / tests). */
  vocalEchoFilterFrequencies(): { hpHz: number; lpHz: number } | null {
    const eq = this.stemEq['vocals'];
    if (!eq?.hp || !eq?.lp) return null;
    return { hpHz: eq.hp.frequency.value, lpHz: eq.lp.frequency.value };
  }

  /** ALC-336 : gain courant d'envoi vers la *Shared Glue Reverb* (diagnostic / tests). */
  glueSendGainValue(): number | null {
    return this.glueSend ? this.glueSend.gain.value : null;
  }

  /** ALC-328 : le lissage vocal est-il actif sur cette platine ? (diagnostic / tests) */
  vocalPolishActive(): boolean {
    return this._vocalPolishOn;
  }

  /** ALC-329 : le renfort qualité (creux nasal + shelf d'air) est-il posé ? (diagnostic / tests) */
  vocalPolishReinforced(): boolean {
    return this._vocalPolishTight;
  }

  /** ALC-328 : coupure courante du passe-bas du stem vocal (Hz) — `null` si stem non monté. */
  vocalLowPassHz(): number | null {
    const lp = this.stemEq['vocals']?.lp;
    return lp ? lp.frequency.value : null;
  }

  /** ALC-329/330 : gains courants des bandes de renfort vocal (dB) — `null` si non montées. */
  vocalPolishBandGains(): { nasal: number; air: number; artifact: number; presence: number } | null {
    const b = this.stemVocalsBands;
    return b ? { nasal: b.nasal.gain.value, air: b.air.gain.value, artifact: b.artifact.gain.value, presence: b.presence.gain.value } : null;
  }

  /**
   * ALC-370 : COUPE-CIRCUIT de la platine — fondu court (15 ms par défaut) sur le gain `deckGate`,
   * en amont de l'analyseur. Fermé, la platine rend le silence dans TOUS les modes (4 stems comme
   * mono / Vocal Only) et le galvanomètre retombe ; ouvert, le signal reprend sans clic.
   * Idempotent : une porte déjà dans l'état demandé ne reprogramme aucune rampe.
   */
  setDeckGate(open: boolean, rampMs = 15) {
    const g = this.deckGate?.gain;
    if (!g) return;
    if (this._deckGateOpen === open && this._deckGateRampPending === false) return;
    const t = this.ctx.currentTime;
    const target = open ? 1 : 0;
    const tau = Math.max(0.001, (rampMs > 0 ? rampMs : 15) / 1000);
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(target, t + tau);
    this._deckGateOpen = open;
    this.trace(`GATE ${open ? 'ouvert' : 'fermé'} (${(tau * 1000).toFixed(0)} ms)`);
  }

  /** ALC-370 : état LOGIQUE demandé à la porte (preuve pour l'UI et les tests). */
  deckGateOpenRequested(): boolean | null {
    return this._deckGateOpen;
  }

  /** ALC-370 : valeur RÉELLE (AudioParam) du gain de la porte — preuve chiffrée. */
  deckGateValue(): number | null {
    return this.deckGate?.gain?.value ?? null;
  }

  /** ALC-175 : mute/solo déterministe (cancel + setValueAtTime, latence zéro). */
  setStemGain(name: StemName, gain: number) {
    const g = this.stemGains[name];
    if (g) {
      const t = this.ctx.currentTime;
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(Math.max(0, gain), t);
    }
    this.stemDesiredGains[name] = Math.max(0, Number.isFinite(gain) ? gain : 0); // ALC-249-1
    // ALC-248-1 / ALC-249-1 : mute strict + resync — jamais d'élément <audio> muet si gain > 0.
    this.syncStemMediaState(name);
  }

  /**
   * ALC-187-1 : volume individuel d'un stem (0.0 → 1.0) avec rampe douce
   * `setTargetAtTime` (défaut 15 ms — aucun clic audio au glissement de fader).
   * ALC-238-1 : `rampMs` optionnel (ex. 30 ms pour le gating inter-strophes).
   * Le store combine cet état avec `stemMutes` (effectiveGain = muted ? 0 : volume).
   */
  setStemVolume(name: StemName, volume: number, rampMs = 15) {
    const g = this.stemGains[name];
    if (g) {
      const t = this.ctx.currentTime;
      const v = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
      const tau = Math.max(0.001, (rampMs || 15) / 1000);
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(v, t, tau);
    }
    const target = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
    this.stemDesiredGains[name] = target; // ALC-249-1
    // ALC-320 : une extinction FONDUE LONGUE (rampMs ≥ 100 ms — la respiration instrumentale,
    // fondue 180 ms) n'est pas annulée par le mute immédiat de l'`<audio>` : l'élément reste
    // audible le temps que la rampe retombe (sinon la voix serait coupée sèche à gain plein, sans
    // aucun fondu). Les rampes courtes (< 100 ms : gate 60 ms, anti-clic de seek 15/30 ms, saut de
    // pont 40 ms — qui est suivi d'un seek immédiat) gardent le mute instantané, seule protection
    // contre le clic de re-coupe.
    const ramp = rampMs || 15;
    if (target > 0.001 || ramp < 100) delete this.stemMuteNotBefore[name];
    else this.stemMuteNotBefore[name] = performance.now() + ramp + 60;
    // ALC-248-1/ALC-249-1 : isolation stricte + resync — mute l'élément si gain ~ 0, et garantit
    // `muted=false` + `volume=1.0` pour tout stem réellement audible (aucun état stale au PLAY).
    this.syncStemMediaState(name);
  }

  /**
   * Crossover OST × OST — sculpture spectrale asymétrique (partage du médium) : creux dynamique sur un
   * stem (ex. `other` de la Platine Rythmique) via le filtre peaking pré-câblé `pk` (transparent 0 dB).
   * `Q = 1.0` ; gain borné à [‑6, 0] dB pour ouvrir une niche en 500 Hz – 4 kHz sans déplacer le timbre.
   */
  setStemMidNotch(name: StemName, freqHz: number, gainDb: number, q = 1.0) {
    const pk = this.stemEq[name]?.pk;
    if (!pk) return;
    const t = this.ctx.currentTime;
    pk.frequency.setValueAtTime(Math.max(20, Math.min(20000, Number.isFinite(freqHz) ? freqHz : 1500)), t);
    pk.Q.setValueAtTime(Number.isFinite(q) ? Math.max(0.1, Math.min(12, q)) : 1.0, t);
    pk.gain.setTargetAtTime(Math.max(-6, Math.min(0, Number.isFinite(gainDb) ? gainDb : 0)), t, 0.02);
  }

  /** Medley OST × OST — séparation spectrale complémentaire au climax : LPF (thème grave) / HPF (thème aigu). */
  setStemBandFilter(name: StemName, kind: 'highpass' | 'lowpass', freqHz: number) {
    const eq = this.stemEq[name];
    if (!eq) return;
    const t = this.ctx.currentTime;
    const f = Math.max(20, Math.min(20000, Number.isFinite(freqHz) ? freqHz : 1000));
    if (kind === 'highpass') {
      if (!eq.hp) {
        eq.hp = this.ctx.createBiquadFilter();
        eq.hp.connect(eq.lp ?? this.lowFilter);
      }
      eq.hp.type = 'highpass';
      eq.hp.frequency.setValueAtTime(f, t);
      eq.hp.Q.setValueAtTime(0.7, t);
    } else {
      if (!eq.lp) {
        eq.lp = this.ctx.createBiquadFilter();
        eq.lp.connect(eq.pk ?? this.stemGains[name] ?? this.lowFilter);
      }
      eq.lp.type = 'lowpass';
      eq.lp.frequency.setValueAtTime(f, t);
      eq.lp.Q.setValueAtTime(0.7, t);
    }
  }

  /**
   * ALC-322-2 — Passe-haut du COMPLÉMENT de respiration, sur un nœud dédié (jamais `stemEq.hp`,
   * partagé avec les filtres de séparation spectrale). `freqHz = 20` (repos) rend le filtre
   * transparent. Idempotent : la boucle 60 fps peut appeler la méthode à chaque trame sans relancer
   * une rampe. Rampe douce par défaut (120 ms) : aucun clic en entrant/sortant de la respiration.
   */
  setStemComplementHighPass(name: StemName, freqHz: number, rampMs = 120): boolean {
    const f = this.stemComplementHp[name];
    if (!f) return false;
    const target = Math.max(
      RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ,
      Math.min(RESPIRATION_COMPLEMENT_HIGH_PASS_MAX_HZ, Number.isFinite(freqHz) ? freqHz : RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ)
    );
    if (this.stemComplementHpTarget[name] === target) return false; // idempotent (boucle 60 fps)
    this.stemComplementHpTarget[name] = target;
    const t = this.ctx.currentTime;
    try {
      f.frequency.cancelScheduledValues(t);
      if (rampMs > 0) f.frequency.setTargetAtTime(target, t, Math.max(0.001, rampMs / 1000));
      else f.frequency.setValueAtTime(target, t);
    } catch {
      f.frequency.value = target; // contexte sans AudioParam programmable : au moins la cible
    }
    return true;
  }

  /** ALC-322-2 : fréquence courante CIBLE du passe-haut de complément (lecture seule, pour la trace). */
  stemComplementHighPassHz(name: StemName): number | null {
    return this.stemComplementHpTarget[name] ?? (this.stemComplementHp[name] ? RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ : null);
  }

  /**
   * ALC-322-2 — RMS RÉEL d'un stem sur une plage de TEMPS FICHIER `[t0, t1]` (secondes), canaux
   * moyennés, borné à la durée du buffer. Sert à poser le complément de respiration RELATIVEMENT au
   * tissu restant de l'OST (loi `respirationComplementGain`) : c'est la mesure qui remplace le gain
   * fixe. `null` si le stem n'est pas chargé ou si la plage est vide.
   */
  stemRms(name: StemName, t0: number, t1: number): number | null {
    const buffer = this.stemBuffers[name];
    if (!buffer || !(buffer.length > 0)) return null;
    const rate = buffer.sampleRate || this.ctx.sampleRate || 48000;
    const a = Math.max(0, Math.min(buffer.length - 1, Math.floor((Number.isFinite(t0) ? t0 : 0) * rate)));
    const b = Math.max(a + 1, Math.min(buffer.length, Math.ceil((Number.isFinite(t1) ? t1 : 0) * rate)));
    let sumSq = 0;
    let count = 0;
    try {
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = a; i < b; i++) sumSq += data[i] * data[i];
        count += b - a;
      }
    } catch {
      return null;
    }
    if (count <= 0) return null;
    return Number(Math.sqrt(sumSq / count).toFixed(6));
  }

  /**
   * ALC-294 : filtre d'arrangement PAR PLATINE (passe-haut / passe-bas) piloté par une rampe douce.
   * - `kind` : `'hpf'` (highpass) | `'lpf'` (lowpass) | `'none'` (bypass neutre `allpass`).
   * - `freqHz` : fréquence de coupure cible (bornée 80..16000 Hz).
   * - `rampBeats` : durée de la rampe en TEMPS (bornée 0..16), convertie en secondes via `bpm` ; la
   *   fréquence glisse en `exponentialRampToValueAtTime` (perceptuellement linéaire). `rampBeats = 0`
   *   applique le changement immédiatement.
   * - `'none'` remet immédiatement le filtre en `allpass` (amplitude unitaire = neutre, aucun creux).
   * Le nœud est inséré une seule fois dans la chaîne partagée `lowFilter → midFilter`, donc il filtre
   * aussi bien le mono que la couche stems, sans toucher aux mutes de stems.
   */
  setArrangementFilter(kind: 'none' | 'hpf' | 'lpf', freqHz: number, rampBeats: number, bpm: number): void {
    const f = this.ensureArrangementFilter();
    const t = this.ctx.currentTime;
    const beatSec = 60 / (Number.isFinite(bpm) && bpm > 0 ? bpm : 120);
    // ALC-421 : la cible est BORNÉE avant d'être comparée, et une cible IDENTIQUE à celle déjà en vol
    // n'est pas réécrite. Le filtre était réarmé à chaque repère : une rampe de 16 temps relancée à
    // chaque bascule repartait de la fréquence courante et n'atteignait jamais sa cible — c'est ce qui
    // modulait l'instrumental (les « ruptures de Deck A » autour de M35).
    const next = normalizeArrangementFilter(kind, freqHz, rampBeats);
    if (!arrangementFilterChanged(this.arrFilterState, next)) return;
    this.arrFilterState = next;
    const beats = next.rampBeats;
    const rampSec = beats * beatSec;
    const target = next.freqHz;
    f.frequency.cancelScheduledValues(t);
    if (kind === 'none') {
      // Bypass neutre : `allpass` ne modifie pas l'amplitude — aucun creux résiduel.
      f.type = 'allpass';
      f.frequency.setValueAtTime(target, t);
      return;
    }
    // `exponentialRampToValueAtTime` exige une valeur de départ strictement positive.
    const from = Number.isFinite(f.frequency.value) && f.frequency.value > 0 ? f.frequency.value : 1000;
    f.frequency.setValueAtTime(Math.max(20, from), t);
    f.type = kind === 'hpf' ? 'highpass' : 'lowpass';
    f.Q.setValueAtTime(0.707, t);
    if (rampSec > 0) f.frequency.exponentialRampToValueAtTime(target, t + rampSec);
    else f.frequency.setValueAtTime(target, t);
  }

  /** ALC-421 : cible de filtre d'arrangement DÉJÀ en vol (lecture seule, pour la trace et les tests). */
  arrangementFilterState(): { kind: 'none' | 'hpf' | 'lpf'; freqHz: number; rampBeats: number } | null {
    return this.arrFilterState;
  }

  /** ALC-421 : dosages dry/wet du rack FX (lecture seule — le diagnostic de routage vocal les cite). */
  fxBusGains(): { dry: number | null; wet: number | null } {
    return {
      dry: this.dryGain ? this.dryGain.gain.value : null,
      wet: this.wetGain ? this.wetGain.gain.value : null,
    };
  }

  /** Crée/câble (une seule fois) le filtre d'arrangement dans la chaîne partagée `lowFilter → midFilter`. */
  private ensureArrangementFilter(): BiquadFilterNode {
    if (!this.arrFilter) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'allpass';
      f.frequency.value = 1000;
      f.Q.value = 0.707;
      this.arrFilter = f;
    }
    if (!this.arrFilterInChain) {
      try {
        this.lowFilter.disconnect(this.midFilter);
      } catch {
        /* déjà déconnecté */
      }
      this.lowFilter.connect(this.arrFilter);
      this.arrFilter.connect(this.midFilter);
      this.arrFilterInChain = true;
    }
    return this.arrFilter;
  }

  disposeStems() {
    this.pauseStems();
    // ALC-246-1 : coupe les <audio> par stem + révoque leurs URL blob (aucune fuite mémoire).
    for (const [name, el] of Object.entries(this.stemEls) as [StemName, HTMLAudioElement][]) {
      try {
        el.pause();
        el.removeAttribute('src');
      } catch { /* ignoré */ }
      const url = this.stemElUrls[name];
      if (url) URL.revokeObjectURL(url);
    }
    this.stemEls = {};
    this.stemElSrcs = {};
    this.stemElUrls = {};
    this.stemMediaActive = false;
    for (const g of Object.values(this.stemGains)) {
      try {
        g?.disconnect();
      } catch {
        /* ignoré */
      }
    }
    this.stemGains = {};
    this.stemDesiredGains = { vocals: 1, drums: 1, bass: 1, other: 1 }; // ALC-249-1 : reset des cibles
    this.stemMuteNotBefore = {}; // ALC-320 : purge des échéances de mute différé (éléments libérés)
    // ALC-182-2 : coupe les nœuds de l'EQ vocals (évite les connexions mortes au rechargement).
    for (const eq of Object.values(this.stemEq)) {
      try {
        eq?.hp?.disconnect();
        eq?.lp?.disconnect();
        eq?.pk?.disconnect();
      } catch {
        /* ignoré */
      }
    }
    this.stemEq = {};
    this.stemVocalsBands = null; // ALC-329 : bandes de renfort vocal libérées avec les buffers
    // ALC-408 : la chaîne *Auto-Match Vocal* suit les buffers — profil remis au neutre au rechargement.
    this.vocalMatch = null;
    this.vocalLimiter = null;
    this._vocalMatchKey = null;
    this._vocalMatchDb = { ...VOCAL_MATCH_NEUTRAL };
    // ALC-322-2 : coupe aussi les passe-haut de complément (aucune connexion morte au rechargement).
    for (const f of Object.values(this.stemComplementHp)) {
      try {
        f?.disconnect();
      } catch {
        /* ignoré */
      }
    }
    this.stemComplementHp = {};
    this.stemComplementHpTarget = {};
    this.stemBuffers = {};
    this.stemEnvelopes = {};
    this.stemsReady = false;
    // ALC-176 : ne JAMAIS réactiver le mono tant que le verrou stemModeActive est levé.
    if (!this.stemModeActive) this.reconnectMono();
  }

  /**
   * ALC-176 : bascule EXCLUSIVE mono ↔ stems (verrou dur).
   * active=true → le buffer mono est PAUSE + MUTED + DÉCONNECTÉ ; aucun appel play/pause/seek
   * ne peut lui redonner du son tant que le verrou est levé. active=false → retour mono pur.
   */
  setStemMode(active: boolean) {
    this.stemModeActive = active;
    if (active) {
      try {
        this.audio.pause();
        this.audio.muted = true;
        if (!this.monoDisconnected) {
          this.srcNode.disconnect();
          this.monoDisconnected = true;
        }
      } catch {
        /* ignoré */
      }
    } else {
      this.audio.muted = false;
      this.reconnectMono();
    }
  }

  /** Preuve d'état pour la couche UI / tests : le mono <audio> est-il verrouillé off ? */
  isStemModeActive(): boolean {
    return this.stemModeActive;
  }

  /** ALC-178 : valeur RÉELLE (AudioParam.value) du GainNode d'un stem — diagnostic + preuves. */
  stemGainValue(name: StemName): number | null {
    return this.stemGains[name]?.gain.value ?? null;
  }

  /**
   * ALC-408 : enveloppe d'amplitude (512 bins, 0..1) d'un stem chargé — `null` s'il ne l'est pas.
   * Sert au calcul PURE du profil *Auto-Match Vocal* (`computeVocalMatchProfile`) sans exposer la
   * moindre donnée mutable de la platine.
   */
  stemEnvelope(name: StemName): Float32Array | null {
    return this.stemEnvelopes[name] ?? null;
  }

  /**
   * ALC-190-1 : enveloppe 512 bins (normalisée 0..1) par stem, lue par le Beatgrid.
   * Retourne `null` tant que les stems ne sont pas chargés (repli sur l'enveloppe globale).
   */
  getStemEnvelopes(): Record<StemName, Float32Array> | null {
    return Object.keys(this.stemEnvelopes).length
      ? (this.stemEnvelopes as Record<StemName, Float32Array>)
      : null;
  }

  /** ALC-190-1 : calcul léger (stride) de l'enveloppe d'amplitude normalisée d'un stem buffer. */
  private computeEnvelope(buffer: AudioBuffer, bins: number): Float32Array {
    const out = new Float32Array(Math.max(1, bins));
    const frames = buffer.length;
    const chs = buffer.numberOfChannels;
    if (frames <= 0) return out;
    // Fenêtres contiguës couvrant tout le buffer, sous-échantillonnées (stride) pour rester rapide.
    const step = Math.max(1, Math.floor(frames / out.length));
    const sub = Math.max(1, Math.floor(step / 16) || 1);
    for (let b = 0; b < out.length; b++) {
      const s0 = Math.min(frames - 1, b * step);
      const e0 = Math.min(frames, s0 + step);
      let peak = 0;
      for (let c = 0; c < chs; c++) {
        const data = buffer.getChannelData(c);
        for (let i = s0; i < e0; i += sub) {
          const a = Math.abs(data[i]);
          if (a > peak) peak = a;
        }
      }
      out[b] = peak;
    }
    let max = 0;
    for (let b = 0; b < out.length; b++) if (out[b] > max) max = out[b];
    if (max > 0) for (let b = 0; b < out.length; b++) out[b] /= max;
    return out;
  }

  private reconnectMono() {
    this.stopTicker();
    if (this.monoDisconnected) {
      try {
        this.srcNode.connect(this.lowFilter);
      } catch {
        /* ignoré */
      }
      this.monoDisconnected = false;
    }
  }

  /** Tick light (200 ms) pour onTime en mode stems (le <audio> mono est en pause). */
  private startTicker() {
    if (this.tick != null) return;
    this.tick = window.setInterval(() => {
      // ALC-246-1 : recalage de dérive des <audio> stems — si un stem s'écarte de plus de 5 ms
      // du stem maître (vocals/first), on le ramène doucement (jamais de seek audible à < 5 ms).
      if (this.stemMediaActive) {
        const master = this.stemMasterElement();
        if (master) {
          const ref = master.currentTime || 0;
          for (const name of STEM_NAMES) {
            const el = this.stemEls[name];
            if (!el || el === master) continue;
            const drift = (el.currentTime || 0) - ref;
            if (Math.abs(drift) > 0.005) {
              try {
                el.currentTime += drift;
              } catch { /* ignore */ }
            }
          }
        }
      }
      // ALC-320 : achève les extinctions FONDUES — le mute de l'`<audio>` est appliqué dès que la
      // rampe de gain est retombée (jamais au moment où elle est armée).
      for (const name of STEM_NAMES) {
        if (this.stemEls[name]) this.syncStemMediaState(name);
      }
      this.onTime?.(this.position);
    }, 200);
  }

  /** ALC-246-1 : élément <audio> maître des stems (priorité vocals, sinon premier chargé). */
  private stemMasterElement(): HTMLAudioElement | null {
    for (const name of STEM_NAMES) {
      const el = this.stemEls[name];
      if (el) return el;
    }
    return null;
  }

  private stopTicker() {
    if (this.tick != null) {
      window.clearInterval(this.tick);
      this.tick = null;
    }
  }

  /**
   * ALC-136 / ALC-182 : STOP total. En mode stems, le <audio> mono étant déjà verrouillé
   * muet (stemModeActive), il faut AUSSI arrêter les 4 AudioBufferSourceNode actifs — sinon
   * le STOP ne coupe pas le son et un re-PLAY empile une seconde couche auditive. Remet la
   * position à 0 et l'horloge synthétique stems à l'origine.
   */
  stop() {
    // ALC-183 : invalide toute lecture en vol (continuation $effect périmée) AVANT de couper.
    this._playGen++;
    // ALC-182 : arrête/détruit (et déconnecte) les stemNodes actifs, coupe le ticker, stemPlaying=false.
    this.pauseStems();
    this.audio.pause();
    this.audio.currentTime = 0;
    // ALC-183 : le mono <audio> RESTE verrouillé muet tant que le mode stems est actif (sinon
    // une continuation résiduelle pourrait le relancer → « le mono revient après STOP »).
    if (this.stemModeActive) this.audio.muted = true;
    // ALC-184 : coupure MATÉRIELLE — suspend tout l'AudioContext : aucun son ne peut sortir,
    // même d'un éventuel nœud orphelin non nettoyé. Un nouveau play()/playStems() réveille le
    // contexte via resume() (cf. this.resume()).
    void this.ctx?.suspend?.();
    // ALC-182 : origine de l'horloge stems remise à zéro → position() = 0 (et non la valeur
    // résiduelle du dernier morceau), cohérent avec elapsedSeconds = 0 posé par setTransport.
    this.stemStartOffset = 0;
    this.stemStartCtx = 0;
    this.stemStartRate = 1;
  }

  /**
   * ALC-183 : libère la source mono (URL blob + src) pour un EJECT / rechargement propre.
   * N'appelle PAS ctx.close() : le Player reste réutilisable pour la platine.
   */
  clearSource() {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.sourcePath = null;
    try {
      this.audio.removeAttribute('src');
      this.audio.load();
    } catch {
      /* ignoré */
    }
  }

  /**
   * ALC-136-3/ALC-324 : lecture des échantillons RÉELLEMENT joués (l'analyseur est placé APRÈS le
   * fader de canal, le Rack FX et le Bus Glue — donc bien « post-gain / post-fader », y compris en
   * lecture multi-stems) → RMS, crête vraie et saturation, en dBFS, via la loi pure
   * `readMeterSamples`. La voie flottante (pleine résolution) est privilégiée ; les octets signés
   * restent le repli quand la plateforme ne fournit pas `getFloatTimeDomainData`.
   */
  read(): { rms: number; peak: number; clipped: boolean } {
    try {
      if (this.floatBuf && typeof this.analyser.getFloatTimeDomainData === 'function') {
        this.analyser.getFloatTimeDomainData(this.floatBuf);
        return readMeterSamples(this.floatBuf);
      }
    } catch {
      /* repli octets ci-dessous */
    }
    this.analyser.getByteTimeDomainData(this.buf);
    return readMeterSamples(this.buf);
  }

  dispose() {
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.detachGlueReverb(); // ALC-312 : aucun send fantôme vers la réverbération partagée
    this.ctx.close().catch(() => {});
  }
}