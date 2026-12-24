import { invoke, Channel } from '@tauri-apps/api/core';

export interface TrackData {
  id: string;
  path: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  year: string;
  tagBpm: number;
  tagKey: string;
  serialCode: string;
  bpm: number;
  camelotKey: string;
  keyConfidence: number;
  durationSeconds: number;
  sampleRate: number;
  bitDepth: number;
  /** ALC-255 WP16 : débit binaire réel (kbps), `null` si lofty ne l'expose pas. */
  bitrateKbps: number | null;
  codec: string;
  waveformPeaks: number[];
  keyTimeline: KeySeg[];
  segments: TrackSegment[];
  coverData: string;
}

/** ALC-146 : segment sonore de la frise — bandes de fréquence normalisées, tempo et clé locaux. */
export interface TrackSegment {
  startSec: number;
  endSec: number;
  rmsLow: number;
  rmsMid: number;
  rmsHigh: number;
  localBpm: number;
  localCamelot: string;
}

/** ALC-144 : segment tonal (clé Camelot par fenêtre temporelle) pour la heatmap harmonique. */
export interface KeySeg {
  timeSeconds: number;
  camelotKey: string;
  confidence: number;
}

export interface TempoCamelot {
  bpm: number;
  camelotKey: string;
  camelotLabel: string;
  pitchPercent: number;
  effectiveBpm: number;
}

export interface StemPaths {
  sourcePath: string;
  vocals: string;
  drums: string;
  bass: string;
  other: string;
  modelVersion: string;
  processingTimeMs: number;
}

/**
 * ALC-415 : statut du modèle vocal optionnel du **Mode STUDIO** (MDX-Net ONNX, licence MIT), tel que
 * le rendent les commandes Rust `get_mdx_vocal_status` / `download_mdx_vocal_model` /
 * `uninstall_mdx_vocal_model` (Serde `rename_all = "camelCase"`).
 */
export interface MdxVocalStatus {
  /** Modèle présent sur disque (`%LOCALAPPDATA%\AlcheMixII\models\mdx_vocal.onnx`). */
  installed: boolean;
  /** Chemin canonique du modèle, même quand il est absent. */
  modelPath: string;
  /** Taille réelle du fichier (`0` si absent). */
  modelSizeBytes: number;
}

/** ALC-242 : télémétrie HTDemucs (BPM sur drums, clé Camelot sur other+bass, densité vocale…). */
export interface StemsTelemetry {
  bpm: number | null;
  camelotKey: string | null;
  camelotConfidence: number;
  vocalActivityRatio: number;
  midCongestionScore: number;
  drumsEnergy: number;
  firstDownbeatSeconds: number | null; // ALC-253-1 : downbeat percussif (kick) en secondes
  calibratedAt: string;
}

export interface IpcErrorPayload {
  code: string;
  message: string;
}

export class IpcError extends Error {
  readonly code: string;

  constructor(payload: IpcErrorPayload) {
    super(payload.message);
    this.code = payload.code;
  }
}

async function safeInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    if (typeof err === 'object' && err !== null && 'code' in err && 'message' in err) {
      throw new IpcError(err as IpcErrorPayload);
    }
    throw new IpcError({
      code: 'IPC_UNKNOWN',
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface AudioBytes {
  bytes: number[];
  mime: string;
  name: string;
}

export const audioIpc = {
  /**
   * Ouvre le sélecteur de fichiers système (commande Rust `open_audio_file`),
   * filtré sur les formats audio, et renvoie le chemin choisi (ou `null` si annulé).
   */
  openAudioFile(): Promise<string | null> {
    return safeInvoke<string | null>('open_audio_file');
  },
  loadAudioFile(path: string): Promise<TrackData> {
    return safeInvoke<TrackData>('load_audio_file', { path });
  },
  /** ALC-136-2 : lit les octets d'un fichier local (commande Rust) pour une URL blob: (Player). */
  readAudioFileBytes(path: string): Promise<number[]> {
    return safeInvoke<number[]>('read_audio_file_bytes', { path });
  },
  /** ALC-195-2 : lit un fichier en ArrayBuffer BRUT (invoke binaire `read_audio_file_raw`) — aucun JSON. */
  readAudioFileRaw(path: string): Promise<ArrayBuffer> {
    return invoke<ArrayBuffer>('read_audio_file_raw', { path });
  },
  /** ALC-139-2 : fermeture propre de l'application Tauri. */
  exitApp(): Promise<void> {
    return safeInvoke<void>('exit_app');
  },
  /** Expose en temps réel le BPM effectif et la clé Camelot (pont IPC ALC-006-3). */
  detectTempoCamelot(args: {
    baseBpm: number;
    pitchPercent: number;
    camelotKey?: string | null;
  }): Promise<TempoCamelot> {
    return safeInvoke<TempoCamelot>('detect_tempo_camelot', {
      baseBpm: args.baseBpm,
      pitchPercent: args.pitchPercent,
      camelotKey: args.camelotKey ?? null,
    });
  },
  extractStemsOnnx(path: string): Promise<StemPaths> {
    return safeInvoke<StemPaths>('extract_stems_onnx', { path });
  },
  /** ALC-174 : séparation 4 Stems (HTDemucs / ONNX local) avec progression. */
  separateStems(path: string, onProgress: Channel<number>): Promise<StemPaths> {
    return safeInvoke<StemPaths>('separate_stems', { path, onProgress });
  },
  /** ALC-174 : rechargement instantané des stems déjà calculés (cache disque). */
  checkCachedStems(path: string): Promise<StemPaths | null> {
    return safeInvoke<StemPaths | null>('check_cached_stems', { path });
  },
  /** ALC-409 : cache du Mode STUDIO (`stems-studio\<sha256>`) — jamais confondu avec le cache standard. */
  checkCachedStemsStudio(path: string): Promise<StemPaths | null> {
    return safeInvoke<StemPaths | null>('check_cached_stems_studio', { path });
  },
  /** ALC-409/ALC-410 : séparation en Mode STUDIO (HTDemucs puis affinage vocal MDX-Net + ensembling). */
  separateStemsStudio(path: string, onProgress: Channel<number>): Promise<StemPaths> {
    return safeInvoke<StemPaths>('separate_stems_studio', { path, onProgress });
  },
  /** ALC-415 : le modèle vocal du Mode STUDIO est-il installé (`%LOCALAPPDATA%\AlcheMixII\models`) ? */
  getMdxVocalStatus(): Promise<MdxVocalStatus> {
    return safeInvoke<MdxVocalStatus>('get_mdx_vocal_status');
  },
  /** ALC-415 : téléchargement 1-clic du modèle vocal (~66,8 Mo, licence MIT) — progression `0..1`. */
  downloadMdxVocalModel(onProgress: Channel<number>): Promise<MdxVocalStatus> {
    return safeInvoke<MdxVocalStatus>('download_mdx_vocal_model', { onProgress });
  },
  /** ALC-415 : désinstallation du modèle vocal (fichier + session mémoire) — idempotent. */
  uninstallMdxVocalModel(): Promise<MdxVocalStatus> {
    return safeInvoke<MdxVocalStatus>('uninstall_mdx_vocal_model');
  },
  /** ALC-177 : copie les 4 WAV stems du cache vers un dossier utilisateur, renommés <préfixe> - <stem>.wav. */
  exportStemsToFolder(filePath: string, destDir: string, trackPrefix: string | null): Promise<string[]> {
    return safeInvoke<string[]>('export_stems_to_folder', { filePath, destDir, trackPrefix });
  },
  /** ALC-242 / ALC-243 : télémétrie HTDemucs (lit `stems_meta.json` ; `referenceBpm` borne le BPM
   * drums et `force=true` purge/recalcule les métadonnées erronées — ex. biais ×1,25). */
  stemsTelemetry(path: string, referenceBpm?: number | null, force?: boolean): Promise<StemsTelemetry | null> {
    return safeInvoke<StemsTelemetry | null>('stems_telemetry', {
      path,
      referenceBpm: referenceBpm ?? null,
      force: force ?? false,
    });
  },
};

// ── ALC-165 : catalogue de la LIBRAIRIE (base SQLite locale, backend `library.rs`) ──────────────

/** Une piste du catalogue (Serde Rust `rename_all = "camelCase"`). */
export interface LibraryTrack {
  id: number;
  filePath: string;
  title: string;
  artist: string;
  genre: string;
  camelotKey: string;
  bpm: number;
  durationSec: number;
  addedAt: string;
  codec?: string;
  coverData?: string;
  /** ALC-290 : nom du dossier source importé, `null`/absent pour une archive individuelle. */
  sourceFolder?: string | null;
}

/** Piste fournie au catalogue (archivage depuis une Platine ou import de dossier). */
export interface LibraryTrackInput {
  filePath: string;
  title?: string | null;
  artist?: string | null;
  genre?: string | null;
  camelotKey?: string | null;
  bpm?: number | null;
  durationSec?: number | null;
  coverData?: string | null;
  /** ALC-290 : dossier source d'import — sa présence rafraîchit aussi `addedAt` (nouvelle vague). */
  sourceFolder?: string | null;
}

/** ALC-232 : payload d'édition manuelle des tags (tous les champs optionnels). */
export interface LibraryTrackTagPayload {
  title?: string | null;
  artist?: string | null;
  genre?: string | null;
  bpm?: number | null;
  camelotKey?: string | null;
  /** Réécrit aussi les tags embarqués du fichier audio (ID3 / Vorbis / MP4) via lofty. */
  writeToFile?: boolean;
}

/** Bilan d'un import de dossier (Serde camelCase). */
export interface LibraryImportReport {
  folderPath: string;
  found: number;
  inserted: number;
  updated: number;
  failed: number;
  totalTracks: number;
  elapsedMs: number;
}

/** Duo validé (paire non ordonnée, `trackAId < trackBId`). */
export interface ValidatedDuo {
  trackAId: number;
  trackBId: number;
  note: string;
  createdAt: string;
}

/** Progression d'un import, diffusée sur l'événement `library://scan`. */
export interface LibraryScanProgress {
  done: number;
  total: number;
  current: string;
}

export const libraryIpc = {
  listTracks(): Promise<LibraryTrack[]> {
    return safeInvoke<LibraryTrack[]>('library_list_tracks', {});
  },
  upsertTrack(track: LibraryTrackInput): Promise<LibraryTrack> {
    return safeInvoke<LibraryTrack>('library_upsert_track', { track });
  },
  importFolder(folderPath: string, replaceExisting?: boolean): Promise<LibraryImportReport> {
    return safeInvoke<LibraryImportReport>('library_import_folder', {
      folderPath,
      replaceExisting: replaceExisting ?? null,
    });
  },
  /**
   * ALC-290 : purge groupée sécurisée de la Librairie.
   * - `older_than_latest` : pistes antérieures à la dernière vague d'import ;
   * - `by_source` : pistes du dossier source ciblé.
   * Les ★ DUOS validés (`validated_duos`) ne sont JAMAIS supprimés. Renvoie le nombre de titres retirés.
   */
  purgeLibraryTracks(mode: 'older_than_latest' | 'by_source', sourceFolder?: string | null): Promise<number> {
    return safeInvoke<number>('library_purge_tracks', { mode, sourceFolder: sourceFolder ?? null });
  },
  deleteTrack(id: number): Promise<boolean> {
    return safeInvoke<boolean>('library_delete_track', { id });
  },
  toggleDuo(trackAId: number, trackBId: number): Promise<boolean> {
    return safeInvoke<boolean>('library_toggle_duo', { trackAId, trackBId });
  },
  listDuos(): Promise<ValidatedDuo[]> {
    return safeInvoke<ValidatedDuo[]>('library_list_duos', {});
  },
  /** ALC-166-4 : édition rapide des métadonnées (titre/genre Option) directement en base. */
  updateTrackMeta(id: number, title: string | null, genre: string | null): Promise<LibraryTrack> {
    return safeInvoke<LibraryTrack>('library_update_track_meta', { id, title, genre });
  },
  /** ALC-232 : édition complète des tags (title/artist/genre/bpm/camelotKey + réécriture fichier). */
  updateLibraryTrackTags(id: number, fields: LibraryTrackTagPayload): Promise<LibraryTrack> {
    return safeInvoke<LibraryTrack>('library_update_track_meta', {
      id,
      title: fields.title ?? null,
      artist: fields.artist ?? null,
      genre: fields.genre ?? null,
      bpm: fields.bpm ?? null,
      camelotKey: fields.camelotKey ?? null,
      writeToFile: fields.writeToFile ?? false,
    });
  },
  /** ALC-242 : rétro-alimentation automatique depuis `stems_meta.json` (ignorée si tags verrouillés). */
  applyStemsTelemetry(
    filePath: string,
    bpm: number | null,
    camelotKey: string | null
  ): Promise<LibraryTrack | null> {
    return safeInvoke<LibraryTrack | null>('library_apply_stems_telemetry', {
      filePath,
      bpm,
      camelotKey,
    });
  },
  // ALC-270 : IA Chef d'Orchestre — règles métier & partitions d'arrangement notées.
  listMashupRules(): Promise<MashupRule[]> {
    return safeInvoke<MashupRule[]>('list_mashup_rules', {});
  },
  upsertMashupRule(rule: MashupRuleInput): Promise<MashupRule> {
    return safeInvoke<MashupRule>('upsert_mashup_rule', { rule });
  },
  saveArrangementScore(score: ArrangementScoreInput): Promise<ArrangementScore> {
    return safeInvoke<ArrangementScore>('save_arrangement_score', { score });
  },
  listArrangementScores(trackAId?: string | null, trackBId?: string | null): Promise<ArrangementScore[]> {
    return safeInvoke<ArrangementScore[]>('list_arrangement_scores', {
      trackAId: trackAId ?? null,
      trackBId: trackBId ?? null,
    });
  },
  findSimilarArrangementScores(
    specialty: string,
    bpmA: number,
    bpmB: number,
    limit: number
  ): Promise<ArrangementScore[]> {
    return safeInvoke<ArrangementScore[]>('find_similar_arrangement_scores', {
      specialty,
      bpmA,
      bpmB,
      limit,
    });
  },
  exportTrainingDatasetJsonl(destPath: string): Promise<number> {
    return safeInvoke<number>('export_training_dataset_jsonl', { destPath });
  },
};

// ── ALC-270 / OpenRouter : IA Chef d'Orchestre (API distante + repli déterministe hors-ligne) ──

/** Mode de génération persisté dans `openrouter_config.json`. */
export type ChefAiMode = 'openrouter' | 'offline';

/** Verdict de `test_openrouter_connection` (camelCase, contrat backend figé). */
export type OpenRouterTestStatus =
  | 'ok'
  | 'invalid_key'
  | 'unknown_model'
  | 'not_configured'
  | 'network'
  | 'insufficient_credits'
  | 'rate_limited'
  | 'http_error';

/** Vue IPC de la configuration — ne contient JAMAIS la clé, seulement `keyHint` masqué. */
export interface ChefAiConfigView {
  configured: boolean;
  keyHint: string | null;
  model: string;
  mode: string;
}

/** Arguments de `save_chef_ai_config` (clé conservée si `apiKey` absent ou vide). */
export interface SaveChefAiConfigArgs {
  apiKey?: string;
  model: string;
  mode: string;
}

export interface OpenRouterTestResult {
  ok: boolean;
  status: OpenRouterTestStatus;
  model: string;
  message: string;
}

/** ALC-294 : bloc d'énergie par tranche de 8 mesures (carte énergétique d'une platine, niveaux 0..100). */
export interface BarEnergyBlock {
  /** Première mesure du bloc (1-indexé). */
  barStart: number;
  /** Dernière mesure du bloc (1-indexé, inclusif). */
  barEnd: number;
  drums: number;
  bass: number;
  other: number;
  vocals: number;
  /** Tag déterministe : silence | intro-calme | vocal-nu | groove-inst | couplet-vocal | break | climax. */
  tag: string;
}

/**
 * ALC-412 : plage chantée réelle d'une piste (résolution d'une mesure, mesures entières 1-indexées).
 * Calculée par `computeVocalSpans` (`$lib/utils/barEnergyMap`) et transmise au Chef d'Orchestre.
 */
export interface VocalSpan {
  /** Première mesure chantée de la plage (>= 1). */
  startBar: number;
  /** Dernière mesure chantée de la plage (>= startBar, inclusif). */
  endBar: number;
}

/**
 * ALC-294 : filtre d'arrangement d'une platine sur un repère de partition.
 * - `type` : `none` = bypass neutre ; `hpf` = passe-haut ; `lpf` = passe-bas.
 * - `freqHz` : fréquence de coupure (bornée 80..16000 Hz).
 * - `rampBeats` : durée de la rampe douce en temps (bornée 0.25..16).
 */
export interface ArrangementFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/**
 * ALC-294 : repère de partition d'arrangement — champs optionnels ajoutés par le Chef d'Orchestre IA.
 * Tous optionnels : une partition sauvegardée sans ces champs charge encore.
 */
export interface ArrangementTimelineEvent {
  bar: number;
  deckA?: string[];
  deckB?: string[];
  crossfader?: number;
  label?: string;
  /** Filtre de la platine A (`none` = bypass neutre). */
  filterA?: ArrangementFilter;
  /** Filtre de la platine B (`none` = bypass neutre). */
  filterB?: ArrangementFilter;
}

/**
 * ALC-294 : champs racine optionnels d'une partition d'arrangement (Chef d'Orchestre IA).
 * `archetype` puis `creativeConcept` précèdent la `timeline` dans la réponse du modèle.
 */
export interface ArrangementScoreExtras {
  archetype?: string;
  creativeConcept?: string;
  timeline?: ArrangementTimelineEvent[];
}

/** Télémétrie d'une platine transmise à `generate_chef_arrangement_score`. */
export interface DeckMetaInput {
  bpm: number;
  camelotKey?: string | null;
  genre?: string | null;
  vocalActivityRatio?: number | null;
  drumsEnergy?: number | null;
  /** ALC-294 : carte énergétique par blocs de 8 mesures (optionnelle — rétrocompatible). */
  barEnergyMap?: BarEnergyBlock[];
  /** ALC-406 : titre du morceau (optionnel) — le Chef d'Orchestre identifie le vrai style du titre. */
  title?: string | null;
  /** ALC-406 : artiste / interprète du morceau (optionnel). */
  artist?: string | null;
  /**
   * ALC-412 : plages RÉELLEMENT chantées de la piste, calculées par `computeVocalSpans`
   * (résolution d'une mesure, mesures entières >= 1). Optionnel et rétrocompatible : une platine
   * sans `vocalSpans` désérialise côté Rust sur un vecteur vide.
   */
  vocalSpans?: VocalSpan[];
}

export interface MashupRule {
  id: string;
  name: string;
  specialty: string;
  conditionsJson: string;
  dspParamsJson: string;
  enabled: boolean;
  updatedAt: string;
}

export interface MashupRuleInput {
  id: string;
  name: string;
  specialty: string;
  conditionsJson: string;
  dspParamsJson: string;
  enabled: boolean;
}

export interface ArrangementScore {
  id: string;
  title: string;
  trackAId: string | null;
  trackBId: string | null;
  specialty: string;
  masterBpm: number;
  camelotA: string | null;
  camelotB: string | null;
  scoreJson: string;
  rating: number;
  isTemplate: boolean;
  createdAt: string;
}

export interface ArrangementScoreInput {
  id?: string | null;
  title: string;
  trackAId?: string | null;
  trackBId?: string | null;
  specialty: string;
  masterBpm: number;
  camelotA?: string | null;
  camelotB?: string | null;
  scoreJson: string;
  rating: number;
  isTemplate?: boolean;
}

/** Réglage par défaut du modèle Chef d'Orchestre (contrat backend). */
export const DEFAULT_CHEF_AI_MODEL = 'deepseek/deepseek-v4.1-flash';

/** Lit la configuration OpenRouter persistée (clé masquée, jamais renvoyée en clair). */
export function getChefAiConfig(): Promise<ChefAiConfigView> {
  return safeInvoke<ChefAiConfigView>('get_chef_ai_config');
}

/** Persiste modèle + mode (+ clé si `apiKey` est fournie non vide). */
export function saveChefAiConfig(args: SaveChefAiConfigArgs): Promise<ChefAiConfigView> {
  const payload: SaveChefAiConfigArgs = { model: args.model, mode: args.mode };
  if (args.apiKey && args.apiKey.trim()) payload.apiKey = args.apiKey.trim();
  return safeInvoke<ChefAiConfigView>('save_chef_ai_config', {
    apiKey: payload.apiKey,
    model: payload.model,
    mode: payload.mode,
  });
}

/** Teste la connexion OpenRouter avec la configuration déjà persistée. */
export function testOpenrouterConnection(): Promise<OpenRouterTestResult> {
  return safeInvoke<OpenRouterTestResult>('test_openrouter_connection');
}

/**
 * Génère une partition d'arrangement.
 *
 * La `String` JSON retournée porte un champ racine `source` (`openrouter` | `deterministic-fallback`)
 * et, **uniquement en repli déterministe**, un champ optionnel `fallbackReason` (motif court :
 * `timeout OpenRouter`, `HTTP 429 (quota)`, `JSON invalide : …`, `mode offline`, `clé OpenRouter absente`).
 * ALC-298-8 : ce motif est affiché dans le Beatgrid à côté du badge de source.
 */
export function generateChefArrangementScore(
  a: DeckMetaInput,
  b: DeckMetaInput
): Promise<string> {
  return safeInvoke<string>('generate_chef_arrangement_score', { deckAMeta: a, deckBMeta: b });
}

// ── Oracle Créatif IA : commande Rust `suggest_creative_mashups` (chef_llm.rs, camelCase) ──────

/** Origine du Top 5 Oracle : appel OpenRouter réel ou repli déterministe local. */
export type OracleSource = 'openrouter' | 'deterministic-fallback';

/** Piste de référence (platine active) telle que consommée par l'Oracle. */
export interface OracleTrackRef {
  id: number;
  title: string;
  artist: string;
  genre: string;
  camelotKey: string;
  bpm: number;
  durationSec: number;
}

/** Candidat pré-scoré par `selectOracleCandidates` (mashupMatcher.ts). */
export interface OracleCandidate extends OracleTrackRef {
  technicalScore: number;
  keyLabel: string;
  tempoLabel: string;
  isValidatedDuo: boolean;
}

/** Suggestion argumentée proposée par le modèle (ou le repli déterministe). */
export interface OracleSuggestion {
  trackId: number;
  category: string;
  badgeLabel: string;
  archetype: string;
  roleRef: string;
  roleCandidate: string;
  pitch: string;
  creativityScore: number;
}

/** Réponse complète : jamais la clé API, seulement `source` + `model` + `suggestions`. */
export interface OracleCreativeResponse {
  source: OracleSource;
  model: string;
  suggestions: OracleSuggestion[];
}

/** Top 5 argumenté de duos mashup depuis la piste de référence et ses candidats compatibles. */
export function suggestCreativeMashups(
  reference: OracleTrackRef,
  candidates: OracleCandidate[]
): Promise<OracleCreativeResponse> {
  return safeInvoke<OracleCreativeResponse>('suggest_creative_mashups', { reference, candidates });
}

// ── ALC-277 : RADAR WEB — découverte musicale externe (Deezer preview 30 s / Wishlist SQLite) ──

/** Candidat externe proposé par le RADAR WEB (commande Rust `search_web_radar_matches`). */
export interface WebRadarCandidate {
  externalId: string;
  title: string;
  artist: string;
  genre: string;
  camelotKey: string;
  bpm: number;
  previewUrl: string;
  coverUrl: string;
  affinityScore: number;
  harmonyLabel: string;
  tempoDeltaPct: number;
  /** ALC-291 : provenance (« Deezer + ReccoBeats », « Audius », « Deezer », « iTunes »). */
  source: string;
  /** ALC-291 : `true` si la clé Camelot n'a pas été confirmée par une source externe. */
  keyEstimated: boolean;
}

/** ALC-291 : réponse structurée du RADAR WEB (candidats + statut + diagnostic + sources). */
export interface WebRadarResponse {
  candidates: WebRadarCandidate[];
  /** `"ok"`, `"empty"` ou `"network_error"` — supprime le faux message « catalogue déjà bien fourni ». */
  status: string;
  /** Diagnostic lisible (détail des sources interrogées et titres trouvés). */
  diagnostic: string;
  /** Liste des sources effectivement interrogées (« Deezer », « ReccoBeats », « Audius », « iTunes »). */
  sourcesQueried: string[];
}

/** Entrée persistée de la Wishlist (`wishlist_tracks`) — Serde Rust camelCase. */
export interface WishlistTrack {
  id: number;
  externalId: string;
  title: string;
  artist: string;
  genre: string;
  camelotKey: string;
  bpm: number;
  previewUrl: string;
  coverUrl: string;
  addedAt: string;
}

/** Payload de bascule wishlist (clés attendues par `WishlistTrackInput` côté Rust). */
export type WishlistCandidateInput = Pick<
  WebRadarCandidate,
  'externalId' | 'title' | 'artist' | 'genre' | 'camelotKey' | 'bpm' | 'previewUrl' | 'coverUrl'
>;

export const webRadarIpc = {
  searchWebRadarMatches(
    refTitle: string,
    refArtist: string,
    refGenre: string,
    refBpm: number,
    refCamelot: string
  ): Promise<WebRadarResponse> {
    return safeInvoke<WebRadarResponse>('search_web_radar_matches', {
      refTitle,
      refArtist,
      refGenre,
      refBpm,
      refCamelot,
    });
  },
  wishlistListTracks(): Promise<WishlistTrack[]> {
    return safeInvoke<WishlistTrack[]>('wishlist_list_tracks', {});
  },
  wishlistToggleTrack(candidate: WishlistCandidateInput): Promise<WishlistTrack[]> {
    return safeInvoke<WishlistTrack[]>('wishlist_toggle_track', { candidate });
  },
  wishlistLinkLocalFile(
    wishlistId: number,
    filePath: string,
    targetDeck: string | null
  ): Promise<LibraryTrack> {
    return safeInvoke<LibraryTrack>('wishlist_link_local_file', {
      wishlistId,
      filePath,
      targetDeck,
    });
  },
};
