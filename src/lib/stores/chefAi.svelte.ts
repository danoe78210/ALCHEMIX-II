// ALC-270 / OpenRouter : état réactif de l'IA Chef d'Orchestre.
// Une seule source de vérité front pour la configuration persistée côté Rust
// (`%LOCALAPPDATA%\AlcheMixII\openrouter_config.json`), l'état du test de connexion et
// l'ouverture de la modale de configuration. **Aucune clé en clair n'est conservée ici** :
// `keyHint` est déjà masqué par le backend, la saisie reste locale au composant et n'est
// transmise qu'à `saveChefAiConfig`.

import {
  getChefAiConfig,
  saveChefAiConfig,
  testOpenrouterConnection,
  suggestCreativeMashups,
  DEFAULT_CHEF_AI_MODEL,
} from '$lib/ipc/client';
import type {
  ChefAiMode,
  OpenRouterTestResult,
  OpenRouterTestStatus,
  OracleCandidate,
  OracleCreativeResponse,
  OracleTrackRef,
} from '$lib/ipc/client';

const OFFLINE_MODE: ChefAiMode = 'offline';

/** Normalise le mode renvoyé par le backend (valeur inconnue → `openrouter`). */
function normalizeMode(raw: string): ChefAiMode {
  return raw === OFFLINE_MODE ? OFFLINE_MODE : 'openrouter';
}

export const chefAiState = $state({
  /** Modale de configuration ouverte. */
  open: false,
  /** Configuration déjà lue depuis le backend (évite un aller-retour IPC par clic). */
  loaded: false,
  loading: false,
  /** `true` si une clé OpenRouter est enregistrée (clé jamais exposée). */
  configured: false,
  /** Indice masqué par le backend (5 premiers + … + 4 derniers), `null` sans clé. */
  keyHint: null as string | null,
  model: DEFAULT_CHEF_AI_MODEL,
  mode: 'openrouter' as ChefAiMode,
  /** État du test de connexion (null = jamais testé depuis l'ouverture). */
  testResult: null as OpenRouterTestResult | null,
  testStatus: null as OpenRouterTestStatus | null,
  testing: false,
  saving: false,
  error: null as string | null,
});

function applyConfig(view: {
  configured: boolean;
  keyHint: string | null;
  model: string;
  mode: string;
}): void {
  chefAiState.configured = view.configured;
  chefAiState.keyHint = view.keyHint;
  chefAiState.model = view.model || DEFAULT_CHEF_AI_MODEL;
  chefAiState.mode = normalizeMode(view.mode);
  chefAiState.loaded = true;
}

/** Relit la configuration persistée. Silencieux si le backend est indisponible (dev/tests). */
export async function loadChefAiConfig(force = false): Promise<void> {
  if (chefAiState.loading || (chefAiState.loaded && !force)) return;
  chefAiState.loading = true;
  chefAiState.error = null;
  try {
    applyConfig(await getChefAiConfig());
  } catch (err) {
    chefAiState.error = err instanceof Error ? err.message : String(err);
  } finally {
    chefAiState.loading = false;
  }
}

/** Ouvre la modale et garantit que la configuration est chargée. */
export function openChefAiModal(): void {
  chefAiState.open = true;
  chefAiState.testResult = null;
  chefAiState.testStatus = null;
  void loadChefAiConfig();
}

export function closeChefAiModal(): void {
  chefAiState.open = false;
  chefAiState.testResult = null;
  chefAiState.testStatus = null;
  chefAiState.error = null;
}

/**
 * Persiste modèle + mode (+ clé si `apiKey` est fournie non vide).
 * Une clé absente ou vide conserve la clé déjà enregistrée côté Rust.
 */
export async function persistChefAiConfig(
  apiKey?: string,
  model?: string,
  mode?: ChefAiMode
): Promise<boolean> {
  if (chefAiState.saving) return false;
  chefAiState.saving = true;
  chefAiState.error = null;
  try {
    const view = await saveChefAiConfig({
      apiKey,
      model: model ?? chefAiState.model,
      mode: mode ?? chefAiState.mode,
    });
    applyConfig(view);
    return true;
  } catch (err) {
    chefAiState.error = err instanceof Error ? err.message : String(err);
    return false;
  } finally {
    chefAiState.saving = false;
  }
}

/**
 * Teste la connexion OpenRouter. `test_openrouter_connection` ne prend aucun argument :
 * la configuration courante (clé saisie incluse) est d'abord persistée, puis testée.
 */
export async function runChefAiConnectionTest(
  apiKey?: string,
  model?: string,
  mode?: ChefAiMode
): Promise<void> {
  if (chefAiState.testing) return;
  chefAiState.testing = true;
  chefAiState.testResult = null;
  chefAiState.testStatus = null;
  try {
    const saved = await persistChefAiConfig(apiKey, model, mode);
    if (!saved) return;
    const result = await testOpenrouterConnection();
    chefAiState.testResult = result;
    chefAiState.testStatus = result.status;
  } catch (err) {
    chefAiState.testResult = {
      ok: false,
      status: 'network',
      model: chefAiState.model,
      message: err instanceof Error ? err.message : String(err),
    };
    chefAiState.testStatus = 'network';
  } finally {
    chefAiState.testing = false;
  }
}

// ── Oracle Créatif IA (commande `suggest_creative_mashups`) ───────────────────────────────────
// État dédié au panneau « ORACLE CRÉATIF IA » de la Librairie. Aucune clé n'est stockée ici :
// seul le verdict {source, model, suggestions} renvoyé par le backend est conservé.

export const oracleState = $state({
  /** Appel IPC en cours (verrouille le bouton refresh). */
  oracleLoading: false,
  /** Dernière erreur lisible (réseau, IPC, config) — `null` si aucun échec. */
  oracleError: null as string | null,
  /** Top 5 argumenté reçu du backend — `null` tant qu'aucune analyse n'a abouti. */
  oracleResult: null as OracleCreativeResponse | null,
  /** Identifiant de la piste de référence du dernier résultat (invalidation). */
  oracleReferenceId: null as number | null,
});

/**
 * Déclare la piste de référence courante. Un changement d'identifiant invalide immédiatement
 * `oracleResult` : aucun Top 5 ne survit à un changement de platine de référence.
 */
export function setOracleReference(trackId: number | null): void {
  if (oracleState.oracleReferenceId === trackId) return;
  oracleState.oracleReferenceId = trackId;
  oracleState.oracleResult = null;
  oracleState.oracleError = null;
}

/** Vide le panneau (bouton close) sans toucher à la configuration. */
export function clearOracleResult(): void {
  oracleState.oracleResult = null;
  oracleState.oracleError = null;
}

/**
 * Interroge l'Oracle Créatif (DeepSeek V4.1 Flash côté Rust, repli déterministe hors-ligne).
 * Les erreurs sont capturées dans `oracleError` — jamais relancées vers le composant.
 */
export async function runOracleSuggestions(
  reference: OracleTrackRef,
  candidates: OracleCandidate[]
): Promise<boolean> {
  if (oracleState.oracleLoading) return false;
  oracleState.oracleReferenceId = reference.id;
  oracleState.oracleLoading = true;
  oracleState.oracleError = null;
  try {
    oracleState.oracleResult = await suggestCreativeMashups(reference, candidates);
    return true;
  } catch (err) {
    oracleState.oracleResult = null;
    oracleState.oracleError = err instanceof Error ? err.message : String(err);
    return false;
  } finally {
    oracleState.oracleLoading = false;
  }
}