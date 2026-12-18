//! IA **Chef d'Orchestre** — moteur distant OpenRouter (ALC-270 → migration OpenRouter).
//!
//! ## Configuration (`%LOCALAPPDATA%\AlcheMixII\openrouter_config.json`)
//!
//! ```json
//! { "apiKey": "sk-or-v1-…", "model": "deepseek/deepseek-v4.1-flash", "mode": "openrouter" }
//! ```
//!
//! - `apiKey` est **optionnel** ; le fichier est écrit de façon atomique (`.tmp` puis `rename`) et lu
//!   de façon **tolérante** : fichier absent ou JSON corrompu → valeurs par défaut, jamais de panic.
//! - `model` par défaut : [`DEFAULT_MODEL`]. `mode` : [`MODE_OPENROUTER`] ou [`MODE_OFFLINE`].
//! - La clé n'est **jamais** renvoyée au frontend ni journalisée : `get_chef_ai_config` n'expose
//!   qu'un indice masqué (`sk-or-...a1b2`).
//!
//! ## Commandes IPC (arguments et champs en camelCase)
//!
//! - `get_chef_ai_config` → [`ChefAiConfigView`] `{ configured, keyHint, model, mode }`
//! - `save_chef_ai_config(apiKey?, model, mode)` → [`ChefAiConfigView`] (clé conservée si `apiKey`
//!   absent ou vide)
//! - `test_openrouter_connection` → [`OpenRouterTestResult`] `{ ok, status, model, message }`
//!   (`status` : `ok` | `invalid_key` | `unknown_model` | `not_configured` | `network` |
//!   `insufficient_credits` | `rate_limited` | `http_error`)
//! - `generate_chef_arrangement_score(deckAMeta, deckBMeta)` → `String` (JSON de partition, signature
//!   de retour **inchangée**)
//!
//! ## Indicateur de source
//!
//! Le retour de `generate_chef_arrangement_score` reste une `String` JSON (contrat existant
//! inchangé). La source réellement utilisée est donc exposée **dans la partition elle-même**, via le
//! champ racine `"source"` :
//!
//! - `"source": "openrouter"` — partition produite par l'API OpenRouter (après validation) ;
//! - `"source": "deterministic-fallback"` — repli déterministe (mode `offline`, clé absente, échec
//!   réseau ou réponse non conforme).
//!
//! Les propriétés de la partition sont inchangées par ailleurs ; les consommateurs qui ignorent les
//! champs inconnus restent compatibles.
//!
//! ## Garde-fous (jamais contournés)
//!
//! Toute sortie — distante ou déterministe — passe par [`validate_arrangement_json`] (JSON structuré,
//! `version` 1.0, timeline non vide à barres croissantes) puis par [`instrument_stem_guard`] (le stem
//! `other` reste actif sur la platine instrumentale / OST).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::error::Error;
use crate::library::LibraryState;

/// Nom du fichier de configuration dans le répertoire de données de l'application.
pub const CONFIG_FILENAME: &str = "openrouter_config.json";
/// Modèle OpenRouter par défaut (exact).
pub const DEFAULT_MODEL: &str = "deepseek/deepseek-v4.1-flash";
/// Mode « appel HTTP à OpenRouter ».
pub const MODE_OPENROUTER: &str = "openrouter";
/// Mode « hors-ligne » : le repli déterministe est forcé, aucun appel réseau.
pub const MODE_OFFLINE: &str = "offline";
/// Endpoint de complétion chat d'OpenRouter.
pub const OPENROUTER_CHAT_URL: &str = "https://openrouter.ai/api/v1/chat/completions";
/// Origine OpenRouter (envoyée en `HTTP-Referer`).
pub const OPENROUTER_REFERER: &str = "https://alchemix.local";
/// Titre applicatif (envoyé en `X-Title`).
pub const OPENROUTER_TITLE: &str = "AlcheMix II";
/// Source : partition produite par l'API OpenRouter.
pub const SOURCE_OPENROUTER: &str = "openrouter";
/// Source : partition produite par le générateur déterministe (repli).
pub const SOURCE_DETERMINISTIC: &str = "deterministic-fallback";

/// Timeout de la complétion Chef d'Orchestre (Grimoire + `barEnergyMap` + partition JSON complète).
/// ALC-298-8 : volontairement au-delà du minimum de 45 s — un timeout court provoquait un repli
/// déterministe silencieux alors que la clé OpenRouter était valide.
const CHAT_TIMEOUT: Duration = Duration::from_secs(90);
/// Timeout du test de connexion (requête volontairement minuscule).
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

/// Client HTTP partagé (User-Agent identifiable, aucun en-tête de clé par défaut).
static HTTP: LazyLock<reqwest::blocking::Client> = LazyLock::new(|| {
    reqwest::blocking::Client::builder()
        .user_agent("AlcheMixII/1.0 (https://alchemix.local)")
        .build()
        .expect("client HTTP Chef d'Orchestre")
});

/// System prompt **statique** du Chef d'Orchestre — « Grimoire DJ AlcheMix II ».
///
/// Bloc volontairement **constant** (aucune valeur variable : ni BPM, ni date, ni identifiant) afin
/// de maximiser le *prompt caching* côté OpenRouter. Toute donnée de session (télémétrie, spécialité,
/// partitions de référence) vit dans le prompt `user` construit par [`build_chef_prompt`].
const SYSTEM_PROMPT: &str = r#"Tu es le Chef d'Orchestre DJ d'AlcheMix II. À partir de la télémétrie des platines A/B, des directives des règles métier actives et des partitions de référence, tu génères UNIQUEMENT la partition d'arrangement JSON valide au format MashupArrangementScore (version 1.0). Aucun texte hors du JSON.

# GRIMOIRE DJ — LOIS ACOUSTIQUES (jamais violées)
1. Jamais deux sub-basses simultanées : les stems drums et bass ne vivent que sur UNE seule platine à la fois (la platine rythmique).
2. Jamais deux voix principales simultanées, sauf appel-réponse volontaire entre les deux platines.
3. Le stem `other` (mélodie / thème identifiable) est préservé sur la platine instrumentale / OST : on ne le coupe jamais, on lui laisse la place par ducking.
4. Phrase musicale en multiples de 4 mesures (4 / 8 / 16) : toute entrée, sortie ou bascule tombe sur une frontière de phrase.
5. Ducking EQ : pendant le chant, l'instrumental est atténué de -3.5 dB à 1800 Hz (Q 1.0) — jamais de coupure sèche.
6. Couverture complète : la timeline doit couvrir AU MOINS 80 % des mesures utiles du duo (`totalBars` fourni dans la télémétrie) — intro instrumentale, couplets/refrains, au moins un break instrumental calé sur un creux `vocals < 30` de `barEnergyMap`, climax, puis outro instrumentale dans les 8 à 16 dernières mesures. Une partition qui s'arrête à mi-morceau est invalide.
7. Anti-clash harmonique : si la télémétrie porte `harmonicAlert == "clash_risk"`, ne jamais superposer `A.other` à plein niveau sous `B.vocals` — utilise `deckA: ["drums", "bass"]` pendant les passages chantés, ou un `filterA: {"type":"lpf","freqHz":850,"rampBeats":2}` sur la voix, et réserve `A.other` à plein niveau aux intros, aux breaks sans voix et aux outros.
8. Accroche rapide & refrains alignés (règle de studio) : l'intro instrumentale avant la première entrée vocale ne dépasse JAMAIS 8 à 16 mesures (`deckB.entryBar <= 17`). Utilise `firstVocalBarB`, `peakBarA` et `peakBarB` de la télémétrie pour choisir `deckB.sourceStartBar` : les couplets calmes de B tombent sur les couplets de A, et le REFRAIN de B (`peakBarB`) COÏNCIDE avec le REFRAIN de A (`peakBarA`). C'est ce décalage de source qui rend le mashup musical — un simple démarrage aux deux premiers temps ne suffit pas.
9. Tissage hybride sur les refrains : si `harmonicAlert == "compatible"`, ne laisse JAMAIS `B.vocals` nu sur un refrain — ajoute `B.other` (guitares, nappes, cordes) avec `filterB: {"type":"hpf","freqHz":280,"rampBeats":2}` : la voix est enveloppée dans son propre tissu instrumental sans salir la basse de A (le passe-haut retire le grave de B, déjà porté par A).
10. Échange de batterie au climax (Drum Swap) : sur le refrain final ou le climax, tu peux échanger les assises — `deckA: ["bass", "other"]` + `deckB: ["drums", "vocals", "other"]` (avec `filterB: hpf 250 Hz` SEULEMENT si `drums` n'est pas actif de ton côté ; aucun passe-haut pendant le Drum Swap lui-même). RÈGLE ABSOLUE, jamais violée : jamais `drums` sur A et B simultanément, jamais `bass` sur A et B simultanément.

# ARCHÉTYPES DE MIX (choisis-en un)
- ost-vocal : thème OST instrumental + voix lead posée dessus.
- ost-crossover : deux thèmes instrumentaux qui se répondent.
- pop-rock : groove pop-rock + voix, montée franche.
- genre-flip : choc des cultures (ex. rock × hip-hop), même tempo, rôles inversés.
- call-response : dialogue vocal alterné entre les deux platines.
- acapella-drop : voix nue exposée puis drop instrumental plein.
- half-time-pivot : bascule de feel (half-time ↔ straight) au milieu de l'arc.
- club-blend : fondu club continu, énergie lissée, montée par paliers.

# DIRECTIVES
- Utilise barEnergyMap (énergie 0..100 par bloc de 8 mesures, par stem) pour caler les entrées vocales sur les zones aérées et les refrains sur les climax.
- filterA et filterB : objet { "type": "none" | "hpf" | "lpf", "freqHz": 80..16000, "rampBeats": 0.25..16 }. À utiliser avec parcimonie : hpf 350-600 Hz sur 2-4 temps juste avant un drop, lpf 900-1400 Hz sur un break calme, retour à "none" sur le drop.
- Cinq champs calculés pour toi dans la télémétrie : `totalBars` (mesures utiles du duo — couvre-en au moins 80 %, règle 6), `harmonicAlert` ("compatible" | "clash_risk" — applique la règle 7 si clash_risk), `firstVocalBarB`, `peakBarA` et `peakBarB` (repères de la carte énergétique par blocs de 8 mesures — applique la règle 8 : le refrain de B sur le refrain de A). Respecte-les sans les recalculer.
- Timeline COMPACTE : entre 6 et 12 chapitres au total, et des `label` COURTS (40 caractères maximum) — le JSON doit rester complet et ne jamais être tronqué, même sur un morceau long (Extended Mix de 200+ mesures).
- Structure l'arc en 4 actes : intro (thème instrumental), montée, respiration (break), climax, puis outro.

# SCHÉMA DE SORTIE (ordre imposé)
La partition commence par "archetype" (chaîne, un des archétypes ci-dessus), puis "creativeConcept" (chaîne, 2 phrases en français décrivant intro, montée, respiration et climax), puis "timeline" (bar >= 1, stems parmi vocals, drums, bass, other). Ne produis aucun texte hors du JSON."#;

/// Température de la complétion de partition (raisonnement musical mesuré, sortie JSON forcée).
const CHEF_TEMPERATURE: f64 = 0.3;

// ── Configuration ────────────────────────────────────────────────────────────────────────────────

/// Configuration persistée dans `openrouter_config.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRouterConfig {
    /// Clé API OpenRouter (jamais renvoyée en clair par l'IPC).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    /// Modèle demandé (`deepseek/deepseek-v4.1-flash` par défaut).
    #[serde(default = "default_model")]
    pub model: String,
    /// `openrouter` (appel HTTP) ou `offline` (repli déterministe forcé).
    #[serde(default = "default_mode")]
    pub mode: String,
}

impl Default for OpenRouterConfig {
    fn default() -> Self {
        Self {
            api_key: None,
            model: default_model(),
            mode: default_mode(),
        }
    }
}

fn default_model() -> String {
    DEFAULT_MODEL.to_string()
}

fn default_mode() -> String {
    MODE_OPENROUTER.to_string()
}

impl OpenRouterConfig {
    /// Normalise une configuration lue sur disque : modèle vide → défaut, mode inconnu →
    /// `openrouter`, clé vide → `None`. Ne panique jamais.
    fn normalize(&mut self) {
        let model = self.model.trim().to_string();
        self.model = if model.is_empty() { default_model() } else { model };
        let mode = self.mode.trim().to_ascii_lowercase();
        self.mode = if mode == MODE_OFFLINE {
            MODE_OFFLINE.to_string()
        } else {
            MODE_OPENROUTER.to_string()
        };
        self.api_key = self
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty())
            .map(str::to_string);
    }

    /// Vrai si une clé est enregistrée.
    fn is_configured(&self) -> bool {
        self.api_key.is_some()
    }
}

/// Vue IPC de la configuration — **ne contient jamais la clé**, seulement un indice masqué.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChefAiConfigView {
    pub configured: bool,
    /// Indice masqué (`sk-or-...a1b2`) ou `null` si aucune clé.
    pub key_hint: Option<String>,
    pub model: String,
    pub mode: String,
}

/// Résultat du test de connexion OpenRouter.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRouterTestResult {
    pub ok: bool,
    /// `ok` | `invalid_key` | `unknown_model` | `not_configured` | `network` |
    /// `insufficient_credits` | `rate_limited` | `http_error`
    pub status: String,
    pub model: String,
    /// Diagnostic lisible (jamais la clé).
    pub message: String,
}

// ── Chemins (fonctions pures testables, `base` injecté) ─────────────────────────────────────────

fn config_path(base: &Path) -> PathBuf {
    base.join(CONFIG_FILENAME)
}

/// Répertoire de base : `%LOCALAPPDATA%\AlcheMixII` (repli sur `app_data_dir()`).
fn local_base(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local).join("AlcheMixII");
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

/// Lecture tolérante : absent, illisible, ou JSON corrompu → configuration par défaut.
fn read_config(base: &Path) -> OpenRouterConfig {
    let Ok(text) = std::fs::read_to_string(config_path(base)) else {
        return OpenRouterConfig::default();
    };
    let mut cfg = match serde_json::from_str::<OpenRouterConfig>(&text) {
        Ok(cfg) => cfg,
        Err(_) => {
            eprintln!("[chef-orchestre] {CONFIG_FILENAME} illisible, configuration par défaut");
            OpenRouterConfig::default()
        }
    };
    cfg.normalize();
    cfg
}

/// Écriture atomique `.tmp` → `rename` (aucun fichier de configuration partiel).
fn write_config(base: &Path, cfg: &OpenRouterConfig) -> Result<(), Error> {
    std::fs::create_dir_all(base).map_err(Error::Io)?;
    let mut normalized = cfg.clone();
    normalized.normalize();
    let text = serde_json::to_string_pretty(&normalized)
        .map_err(|e| Error::ChefLlm(format!("sérialisation de la configuration : {e}")))?;
    let tmp = base.join(format!("{CONFIG_FILENAME}.tmp"));
    {
        let mut file = std::fs::File::create(&tmp).map_err(Error::Io)?;
        file.write_all(text.as_bytes()).map_err(Error::Io)?;
        file.flush().map_err(Error::Io)?;
    }
    std::fs::rename(&tmp, config_path(base)).map_err(Error::Io)
}

/// Indice masqué de la clé : au plus 5 caractères de tête + 4 de queue. Une clé trop courte est
/// entièrement masquée.
fn mask_key(key: &str) -> Option<String> {
    let k = key.trim();
    if k.is_empty() {
        return None;
    }
    let chars: Vec<char> = k.chars().collect();
    if chars.len() < 16 {
        return Some("••••".to_string());
    }
    let head: String = chars[..5].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    Some(format!("{head}...{tail}"))
}

fn config_view(cfg: &OpenRouterConfig) -> ChefAiConfigView {
    ChefAiConfigView {
        configured: cfg.is_configured(),
        key_hint: cfg.api_key.as_deref().and_then(mask_key),
        model: cfg.model.clone(),
        mode: cfg.mode.clone(),
    }
}

/// Applique une sauvegarde : `api_key` `None`/vide conserve la clé existante.
fn apply_save(
    existing: &OpenRouterConfig,
    api_key: Option<String>,
    model: &str,
    mode: &str,
) -> Result<OpenRouterConfig, Error> {
    let mode_norm = mode.trim().to_ascii_lowercase();
    if mode_norm != MODE_OPENROUTER && mode_norm != MODE_OFFLINE {
        return Err(Error::InvalidInput(format!(
            "Mode IA inconnu : « {mode} » (attendu : {MODE_OPENROUTER} ou {MODE_OFFLINE})"
        )));
    }
    let model_norm = model.trim();
    let api_key = api_key
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .map(str::to_string)
        .or_else(|| existing.api_key.clone());
    let mut cfg = OpenRouterConfig {
        api_key,
        model: if model_norm.is_empty() {
            existing.model.clone()
        } else {
            model_norm.to_string()
        },
        mode: mode_norm,
    };
    cfg.normalize();
    Ok(cfg)
}

// ── Commandes IPC ────────────────────────────────────────────────────────────────────────────────

/// Configuration courante (clé masquée uniquement).
#[tauri::command]
pub fn get_chef_ai_config(app: tauri::AppHandle) -> Result<ChefAiConfigView, Error> {
    Ok(config_view(&read_config(&local_base(&app))))
}

/// Enregistre la configuration. `api_key` `None` ou vide → la clé existante est conservée.
#[tauri::command]
pub fn save_chef_ai_config(
    app: tauri::AppHandle,
    api_key: Option<String>,
    model: String,
    mode: String,
) -> Result<ChefAiConfigView, Error> {
    let base = local_base(&app);
    let existing = read_config(&base);
    let cfg = apply_save(&existing, api_key, &model, &mode)?;
    write_config(&base, &cfg)?;
    Ok(config_view(&cfg))
}

/// Test de connexion léger : `chat/completions` avec `max_tokens: 1`.
#[tauri::command]
pub async fn test_openrouter_connection(
    app: tauri::AppHandle,
) -> Result<OpenRouterTestResult, Error> {
    let cfg = read_config(&local_base(&app));
    tauri::async_runtime::spawn_blocking(move || probe_openrouter(&cfg))
        .await
        .map_err(|e| Error::ChefLlm(format!("test de connexion interrompu : {e}")))
}

fn probe_openrouter(cfg: &OpenRouterConfig) -> OpenRouterTestResult {
    let Some(key) = cfg.api_key.as_deref() else {
        return OpenRouterTestResult {
            ok: false,
            status: "not_configured".to_string(),
            model: cfg.model.clone(),
            message: "Aucune clé OpenRouter enregistrée — le Chef d'Orchestre reste en mode \
                      déterministe."
                .to_string(),
        };
    };
    if cfg.mode == MODE_OFFLINE {
        return OpenRouterTestResult {
            ok: false,
            status: "not_configured".to_string(),
            model: cfg.model.clone(),
            message: "Mode hors-ligne actif : aucun appel réseau n'est effectué.".to_string(),
        };
    }
    let body = serde_json::json!({
        "model": cfg.model,
        "messages": [{ "role": "user", "content": "ping" }],
        "max_tokens": 1
    });
    let request = ureq::post(OPENROUTER_CHAT_URL)
        .timeout(PROBE_TIMEOUT)
        .set("Authorization", &format!("Bearer {key}"))
        .set("HTTP-Referer", OPENROUTER_REFERER)
        .set("X-Title", OPENROUTER_TITLE)
        .set("Content-Type", "application/json");
    let payload = body.to_string();
    let (status, text) = match request.send_string(&payload) {
        Ok(resp) => (resp.status(), resp.into_string().unwrap_or_default()),
        // ureq 2 remonte les statuts >= 400 en `Err(Status)` : c'est là que vit la classification.
        Err(ureq::Error::Status(code, resp)) => (code, resp.into_string().unwrap_or_default()),
        Err(ureq::Error::Transport(t)) => {
            let label = match t.kind() {
                ureq::ErrorKind::Dns => "résolution DNS impossible",
                ureq::ErrorKind::ConnectionFailed => "connexion impossible",
                ureq::ErrorKind::Io => "délai dépassé ou connexion interrompue",
                _ => "échec de la requête HTTP",
            };
            return OpenRouterTestResult {
                ok: false,
                status: "network".to_string(),
                model: cfg.model.clone(),
                message: format!("Réseau injoignable (openrouter.ai) : {label}"),
            };
        }
    };
    let (code, message) = classify_status(status, &text, &cfg.model);
    OpenRouterTestResult {
        ok: code == "ok",
        status: code.to_string(),
        model: cfg.model.clone(),
        message,
    }
}

// ── HTTP OpenRouter ─────────────────────────────────────────────────────────────────────────────

/// POST `chat/completions`. Retourne `(statut HTTP, corps)` ou un message d'erreur réseau.
/// Le message d'erreur ne contient jamais la clé (elle ne vit que dans l'en-tête `Authorization`).
fn openrouter_post(
    key: &str,
    body: &serde_json::Value,
    timeout: Duration,
) -> Result<(u16, String), String> {
    let payload = body.to_string();
    let response = HTTP
        .post(OPENROUTER_CHAT_URL)
        .header("Authorization", format!("Bearer {key}"))
        .header("HTTP-Referer", OPENROUTER_REFERER)
        .header("X-Title", OPENROUTER_TITLE)
        .header("Content-Type", "application/json")
        .timeout(timeout)
        .body(payload)
        .send();
    match response {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let text = resp.text().unwrap_or_default();
            Ok((status, text))
        }
        Err(e) => Err(format!(
            "Réseau injoignable (openrouter.ai) : {}",
            network_error_label(&e)
        )),
    }
}

/// Message réseau lisible, sans URL complète ni secret.
fn network_error_label(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "délai dépassé".to_string()
    } else if e.is_connect() {
        "connexion impossible".to_string()
    } else {
        "échec de la requête HTTP".to_string()
    }
}

/// Traduit `(statut HTTP, corps)` en `(code lisible, message)`. Jamais de clé dans le message.
fn classify_status(status: u16, body: &str, model: &str) -> (&'static str, String) {
    let api_msg = api_error_message(body);
    match status {
        200..=299 => ("ok", format!("Connexion OpenRouter établie (modèle {model}).")),
        401 | 403 => (
            "invalid_key",
            format!("Clé API OpenRouter refusée ({status}). {api_msg}"),
        ),
        402 => (
            "insufficient_credits",
            format!("Crédit OpenRouter insuffisant ({status}). {api_msg}"),
        ),
        404 => (
            "unknown_model",
            format!("Modèle inconnu sur OpenRouter : {model}. {api_msg}"),
        ),
        429 => (
            "rate_limited",
            format!("Limite de requêtes OpenRouter atteinte ({status}). {api_msg}"),
        ),
        400 if body.to_ascii_lowercase().contains("model") => (
            "unknown_model",
            format!("Modèle refusé par OpenRouter : {model}. {api_msg}"),
        ),
        _ => (
            "http_error",
            format!("OpenRouter a répondu {status}. {api_msg}"),
        ),
    }
}

/// Extrait `error.message` d'une réponse d'erreur OpenRouter (tronquée).
fn api_error_message(body: &str) -> String {
    let msg = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| {
            v.get("error")
                .and_then(|e| e.get("message"))
                .and_then(|m| m.as_str())
                .map(str::to_string)
        })
        .or_else(|| {
            let flat = body.trim();
            (!flat.is_empty()).then(|| flat.chars().take(160).collect())
        })
        .unwrap_or_default();
    msg.chars().take(200).collect()
}

/// Extraction **tolérante** du texte d'une réponse `chat/completions` (ALC-310).
///
/// 1. `choices[0].message.content` chaîne non vide → rendue telle quelle ;
/// 2. `content` sous forme de tableau de blocs `[{"type":"text","text":"…"}]` → les champs `text`
///    sont concaténés ;
/// 3. `content` vide ou `null` → recherche dans `choices[0].message.reasoning` puis
///    `message.reasoning_content` d'un objet JSON `{ … }` contenant `"timeline"` (DeepSeek V4.1
///    raisonneur peut y placer la partition).
///
/// `None` = aucun contenu exploitable (déclenche la relance unique puis, en dernier recours, le repli).
fn extract_openrouter_text(body: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let message = v.get("choices")?.as_array()?.first()?.get("message")?;

    if let Some(content) = message.get("content") {
        let direct = match content {
            serde_json::Value::String(s) => Some(s.clone()),
            serde_json::Value::Array(parts) => {
                let text = parts
                    .iter()
                    .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                    .collect::<Vec<_>>()
                    .join("");
                Some(text)
            }
            _ => None,
        };
        if let Some(text) = direct {
            if !text.trim().is_empty() {
                return Some(text);
            }
        }
    }

    // Secours : la partition a pu être écrite dans le canal de raisonnement.
    for key in ["reasoning", "reasoning_content"] {
        let Some(raw) = message.get(key).and_then(|r| r.as_str()) else {
            continue;
        };
        if let Some(json) = json_object_with_timeline(raw) {
            return Some(json);
        }
    }
    None
}

/// Extrait un objet JSON `{ … }` d'un texte libre **si** cet objet contient une clé `timeline`
/// (ALC-310). Plusieurs candidats sont essayés (chaque `{` du texte, jusqu'au dernier `}`) : le
/// raisonnement d'un modèle raisonneur contient souvent des brouillons JSON avant la réponse. `None`
/// si aucun candidat ne porte de `timeline` — un brouillon sans partition ne doit pas être pris pour
/// une réponse.
fn json_object_with_timeline(raw: &str) -> Option<String> {
    let end = raw.rfind('}')?;
    for (start, _) in raw.char_indices().filter(|(_, c)| *c == '{') {
        if start > end {
            break;
        }
        let candidate = &raw[start..=end];
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(candidate) {
            if v.get("timeline").is_some() {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

/// Clés de `choices[0].message` (ALC-310) — diagnostic console quand aucune relance n'a rien donné :
/// savoir si le modèle a répondu en `reasoning_content`, en `tool_calls`, ou rien du tout.
fn message_keys_of_first_choice(body: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else {
        return Vec::new();
    };
    let Some(message) = v
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|c| c.first())
        .and_then(|c| c.get("message"))
        .and_then(|m| m.as_object())
    else {
        return Vec::new();
    };
    let mut keys: Vec<String> = message.keys().cloned().collect();
    keys.sort();
    keys
}

/// Compatibilité : ancien nom d'`extract_openrouter_text`, utilisé aussi par l'Oracle Créatif.
fn extract_completion(body: &str) -> Option<String> {
    extract_openrouter_text(body)
}

/// `finish_reason` de `choices[0]` — `Some("length")` signale une réponse COUPÉE par `max_tokens`.
///
/// ALC-306 : sans ce diagnostic, une partition tronquée en plein JSON (morceau long, Extended Mix)
/// était indistinguable d'une sortie vraiment non conforme et retombait en repli déterministe muet.
fn completion_finish_reason(body: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    v.get("choices")?
        .as_array()?
        .first()?
        .get("finish_reason")?
        .as_str()
        .map(|s| s.to_string())
}

/// Retire les éventuelles clôtures Markdown et isole l'objet JSON (du premier `{` au dernier `}`).
///
/// ALC-298-8 : certaines réponses encadrent le JSON d'un ` ```json ` (voire d'un préambule ou d'un
/// commentaire après l'accolade) ; un ` ``` ` resté en tête faisait échouer `serde_json::from_str`,
/// donc la partition était rejetée et le repli déterministe prenait le relais silencieusement.
///
/// ALC-307 : on retire **d'abord** tout bloc de raisonnement ` thinking…</think>` (mono ou multi-ligne)
/// — DeepSeek V4.1 en émet parfois malgré `response_format: json_object` — puis on isole la
/// sous-chaîne entre le premier `{` et le dernier `}`, ce qui élimine préambule et postambule.
fn strip_think_blocks(raw: &str) -> String {
    // ALC-307 : DeepSeek V4.1 encapsule parfois son raisonnement dans des balises think, malgre
    // `response_format: json_object`. Les balises (et tout leur contenu) sont retirees AVANT
    // toute extraction de JSON. Elles sont composees ici pour rester lisibles sans ambiguite.
    let open_tag = format!("{}{}{}", '<', "think", '>');
    let close_tag = format!("{}{}{}", '<', "/think", '>');
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    loop {
        let Some(start) = rest.find(&open_tag) else { break };
        out.push_str(&rest[..start]);
        let Some(rel) = rest[start..].find(&close_tag) else {
            // Bloc ouvert non referme (reponse coupee) : on jette tout le reste.
            return out;
        };
        rest = &rest[start + rel + close_tag.len()..];
    }
    out.push_str(rest);
    out
}


fn extract_json_object(raw: &str) -> String {
    let without_think = strip_think_blocks(raw);
    // Puis les clôtures Markdown, où qu'elles soient : en tête, en fin, ou sur la même ligne.
    let without_fences = without_think
        .replace("```json", " ")
        .replace("```JSON", " ")
        .replace("```", " ");
    let text = without_fences.trim();
    match (text.find('{'), text.rfind('}')) {
        (Some(start), Some(end)) if end > start => text[start..=end].to_string(),
        _ => text.trim().to_string(),
    }
}

/// Plafond de tokens de la complétion de partition.
///
/// ALC-306 : la requête n'en portait AUCUN, donc le modèle appliquait son défaut et une partition
/// couvrant un morceau long (Extended Mix, 200+ mesures) pouvait être coupée en plein JSON —
/// `finish_reason: "length"` — puis rejetée comme « JSON invalide ».
///
/// ALC-308 : 3000 tokens restaient insuffisants parce qu'une **partie du budget partait dans le
/// raisonnement interne** de DeepSeek V4.1 Flash (`reasoning_tokens`), d'où une coupure avant la fin
/// du JSON. Le plafond passe à 6000 **et** le raisonnement est borné (`reasoning.effort: "low"`) :
/// c'est le couple qui garantit une partition complète, pas le seul relèvement du plafond.
const CHEF_MAX_TOKENS: u32 = 6000;

/// Effort de raisonnement demandé à OpenRouter.
///
/// ALC-308 demandait `effort: "low"` pour ne pas brûler le budget en réflexion interne. ALC-310 a
/// montré l'effet pervers : combiné à `response_format: json_object`, ce réglage peut faire revenir un
/// `200 OK` avec `message.content` **vide ou nul** (le texte partant du côté raisonnement), donc
/// « Réponse OpenRouter sans contenu exploitable ». Le raisonnement est désormais **désactivé** dans
/// le payload par défaut ; `max_tokens` reste à 6000.
const CHEF_REASONING_ENABLED: bool = false;

/// Corps de la requête `chat/completions` d'une partition — fonction PURE (testable sans réseau).
fn chef_request_body(cfg: &OpenRouterConfig, prompt: &str) -> serde_json::Value {
    serde_json::json!({
        "model": cfg.model,
        "messages": [
            { "role": "system", "content": SYSTEM_PROMPT },
            { "role": "user", "content": prompt }
        ],
        "temperature": CHEF_TEMPERATURE,
        "max_tokens": CHEF_MAX_TOKENS,
        "reasoning": { "enabled": CHEF_REASONING_ENABLED },
        "response_format": { "type": "json_object" }
    })
}

/// Corps **minimaliste** utilisé par la relance unique d'ALC-310 : ni `response_format`, ni
/// `reasoning` — les deux réglages soupçonnés de faire revenir un `content` vide. Fonction PURE.
fn chef_request_body_plain(cfg: &OpenRouterConfig, prompt: &str) -> serde_json::Value {
    serde_json::json!({
        "model": cfg.model,
        "messages": [
            { "role": "system", "content": SYSTEM_PROMPT },
            { "role": "user", "content": prompt }
        ],
        "temperature": CHEF_TEMPERATURE,
        "max_tokens": CHEF_MAX_TOKENS
    })
}

/// Résumé `usage` d'une réponse OpenRouter (ALC-308) pour le diagnostic de troncature :
/// `prompt=… completion=… reasoning=…`, `?` pour un compteur absent, chaîne vide si `usage` manque.
fn completion_usage_summary(body: &str) -> String {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else {
        return String::new();
    };
    let Some(usage) = v.get("usage") else {
        return String::new();
    };
    let n = |key: &str| {
        usage
            .get(key)
            .and_then(|x| x.as_u64())
            .map(|x| x.to_string())
            .unwrap_or_else(|| "?".to_string())
    };
    format!(
        "usage prompt={} completion={} reasoning={}",
        n("prompt_tokens"),
        n("completion_tokens"),
        n("reasoning_tokens")
    )
}

/// Appel complet du modèle pour une partition (température [`CHEF_TEMPERATURE`], sortie JSON forcée).
///
/// Renvoie `(contenu, finish_reason)`. Le `finish_reason` (ALC-306) permet de distinguer une réponse
/// **tronquée** par la limite de tokens (`"length"`) d'une réponse réellement non conforme.
fn generate_with_openrouter(
    cfg: &OpenRouterConfig,
    key: &str,
    prompt: &str,
) -> Result<(String, Option<String>), String> {
    let body = chef_request_body(cfg, prompt);
    match openrouter_post(key, &body, CHAT_TIMEOUT) {
        Err(message) => Err(message),
        Ok((status, text)) => {
            if !(200..=299).contains(&status) {
                let (_, message) = classify_status(status, &text, &cfg.model);
                return Err(message);
            }
            let finish = completion_finish_reason(&text);
            if let Some(content) = extract_openrouter_text(&text) {
                log_truncation_once(&content, &finish, &text);
                return Ok((content, finish));
            }
            // ALC-310 : `200 OK` sans contenu exploitable (le couple `response_format` + `reasoning`
            // peut faire revenir `content: ""` ou `null`). Une SEULE relance, payload minimaliste
            // (sans `response_format` ni `reasoning`) : on renonce au mode JSON forcé plutôt que de
            // basculer directement en repli déterministe.
            eprintln!(
                "[chef_llm] réponse 200 sans contenu exploitable (finish_reason={}, modèle={}) — \
                 relance unique sans response_format/reasoning",
                finish.as_deref().unwrap_or("?"),
                cfg.model
            );
            let plain = chef_request_body_plain(cfg, prompt);
            match openrouter_post(key, &plain, CHAT_TIMEOUT) {
                Err(message) => Err(message),
                Ok((status, text)) => {
                    if !(200..=299).contains(&status) {
                        let (_, message) = classify_status(status, &text, &cfg.model);
                        return Err(message);
                    }
                    let finish = completion_finish_reason(&text);
                    match extract_openrouter_text(&text) {
                        Some(content) => {
                            log_truncation_once(&content, &finish, &text);
                            Ok((content, finish))
                        }
                        None => {
                            let keys = message_keys_of_first_choice(&text);
                            eprintln!(
                                "[chef_llm] relance sans contenu exploitable — finish_reason={}, \
                                 modèle={}, clés message=[{}]",
                                finish.as_deref().unwrap_or("?"),
                                cfg.model,
                                keys.join(", ")
                            );
                            Err(format!(
                                "Réponse sans contenu exploitable (finish_reason={})",
                                finish.as_deref().unwrap_or("?")
                            ))
                        }
                    }
                }
            }
        }
    }
}

/// Journalise une troncature et, à défaut, la longueur du contenu obtenu (ALC-308 / ALC-310) : garder
/// une trace de ce que le modèle a réellement produit, y compris quand tout se termine bien.
fn log_truncation_once(content: &str, finish: &Option<String>, raw: &str) {
    if finish.as_deref() == Some("length") {
        eprintln!(
            "[chef_llm] réponse tronquée (finish_reason=length) — {}",
            completion_usage_summary(raw)
        );
    } else if content.len() < 40 {
        eprintln!(
            "[chef_llm] contenu inhabituellement court ({} caractères) — {}",
            content.len(),
            completion_usage_summary(raw)
        );
    }
}

// ── Télémétrie des platines ─────────────────────────────────────────────────────────────────────

/// Métadonnées d'une platine transmises à la génération IA (télémétrie A/B).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckMeta {
    pub bpm: f64,
    pub camelot_key: Option<String>,
    pub genre: Option<String>,
    pub vocal_activity_ratio: Option<f64>,
    pub drums_energy: Option<f64>,
    /// Carte énergétique par blocs de 8 mesures (au plus 24 blocs), calculée côté frontend
    /// (`computeBarEnergyMap`) et transmise au Chef d'Orchestre. Absente → vecteur vide
    /// (rétrocompatibilité `serde` : un `DeckMeta` sans `barEnergyMap` désérialise).
    #[serde(default)]
    pub bar_energy_map: Vec<BarEnergyBlock>,
}

/// Désérialiseur Serde tolérant pour les niveaux d'énergie d'un [`BarEnergyBlock`].
///
/// ALC-298 : le frontend pouvait envoyer un flottant (`2.18276`) pour un niveau déclaré `u8`, ce qui
/// faisait échouer `generate_chef_arrangement_score` avec `invalid type: floating point, expected u8`.
/// Ce visiteur accepte un entier **ou** un flottant JSON, l'arrondit et le borne dans `0..=100`.
fn deserialize_u8_clamped<'de, D>(deserializer: D) -> Result<u8, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct ClampedU8;

    impl serde::de::Visitor<'_> for ClampedU8 {
        type Value = u8;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("un entier ou un flottant entre 0 et 100")
        }

        fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<u8, E> {
            Ok(u8::try_from(v.min(100)).unwrap_or(100))
        }

        fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<u8, E> {
            Ok(u8::try_from(v.clamp(0, 100)).unwrap_or(0))
        }

        fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<u8, E> {
            if !v.is_finite() {
                return Ok(0);
            }
            Ok(v.round().clamp(0.0, 100.0) as u8)
        }
    }

    deserializer.deserialize_any(ClampedU8)
}

/// Carte énergétique d'un bloc de 8 mesures d'une platine (0..=100 par stem).
///
/// Champ optionnel de [`DeckMeta::bar_energy_map`] : il sert au Chef d'Orchestre à caler les entrées
/// vocales sur les zones aérées et les refrains sur les climax. `tag` qualifie l'ambiance du bloc.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarEnergyBlock {
    /// Mesure de début du bloc (inclus).
    pub bar_start: u32,
    /// Mesure de fin du bloc (inclus).
    pub bar_end: u32,
    /// Énergie percussions (0..=100).
    #[serde(deserialize_with = "deserialize_u8_clamped")]
    pub drums: u8,
    /// Énergie basse (0..=100).
    #[serde(deserialize_with = "deserialize_u8_clamped")]
    pub bass: u8,
    /// Énergie stem `other` / instrumental (0..=100).
    #[serde(deserialize_with = "deserialize_u8_clamped")]
    pub other: u8,
    /// Énergie voix (0..=100).
    #[serde(deserialize_with = "deserialize_u8_clamped")]
    pub vocals: u8,
    /// Étiquette d'ambiance : silence | intro-calme | vocal-nu | groove-inst | couplet-vocal |
    /// break | climax.
    pub tag: String,
}

/// Rôle « platine » dérivé de la spécialité (decks A/B du `MashupArrangementScore`).
/// ALC-282 : `genre-flip` — platine A = rhythm/groove (Hip-Hop) OU vocal selon le genre réel des decks.
fn deck_roles(specialty: &str, a: &DeckMeta) -> (&'static str, &'static str) {
    match specialty {
        "ost-crossover" => ("rhythm", "theme"),
        "ost-medley" => ("instrumental", "theme"),
        "pop-rock" => ("instrumental", "vocal"),
        "genre-flip-rock-hiphop" => ("rhythmic-bed", "vocal-lead"), // ALC-283 : Final Countdown × Boom-Bap
        "funk80s-electro-house" => ("rhythmic-bed", "vocal-lead"), // ALC-283 : Ghostbusters × Electro-House
        "freestyle80s-progressive-house" => ("rhythmic-bed", "vocal-lead"), // ALC-284 : Shannon × Progressive House
        "indiepop-nudisco-retime" => ("rhythmic-bed", "vocal-lead"), // ALC-285 : As It Was × Nu-Disco Retime
        "disco70s-vocal-counterpoint" => ("rhythmic-bed", "vocal-lead"), // ALC-286 : Souchon × Gloria Gaynor & Bee Gees
        "megamix-poprock-vocal-relay" => ("rhythmic-bed", "vocal-lead"), // ALC-287 : MMMBop × Alejandro Megamix
        "hiphop90s-funk80s-call-response" => ("rhythmic-bed", "vocal-lead"), // ALC-288 : Men in Black × Ghostbusters
        "poprock80s-funk80s-movie-duet" => ("rhythmic-bed", "vocal-lead"), // ALC-289 : Ghostbusters × Power of Love
        "genre-flip" => {
            let hip = |g: &Option<String>| -> bool {
                g.as_deref().map(|s| {
                    let l = s.to_lowercase();
                    ["hip", "hop", "rap", "boom", "bap", "trap", "drill", "rnb", "r&b"]
                        .iter()
                        .any(|k| l.contains(k))
                }).unwrap_or(false)
            };
            if hip(&a.genre) { ("rhythm", "vocal") } else { ("vocal", "rhythm") }
        }
        _ => ("ost-instrumental", "vocal"),
    }
}

/// Détecte la spécialité mashup à partir de la télémétrie A/B (heuristique dérivée des règles).
fn detect_specialty(a: &DeckMeta, b: &DeckMeta) -> String {
    let av = a.vocal_activity_ratio.unwrap_or(0.5);
    let bv = b.vocal_activity_ratio.unwrap_or(0.5);
    let ost = |g: &Option<String>| -> bool {
        g.as_deref().map(|s| {
            let l = s.to_lowercase();
            l.contains("ost")
                || l.contains("cinéma")
                || l.contains("cinema")
                || l.contains("soundtrack")
                || l.contains("score")
        }).unwrap_or(false)
    };
    let a_ost = ost(&a.genre);
    let b_ost = ost(&b.genre);
    let a_low = av < 0.12;
    let b_low = bv < 0.12;
    if (a_low && b_low) && (a_ost || b_ost) {
        // Double instrumental / cinéma → medley (deux OST pures) sinon crossover.
        return if a_ost && b_ost { "ost-medley" } else { "ost-crossover" }.to_string();
    }
    if (a_low != b_low) && (a_ost || b_ost) {
        return "ost-vocal".to_string();
    }
    let has_genre = |g: &Option<String>, names: &[&str]| -> bool {
        g.as_deref().map(|s| {
            let l = s.to_lowercase();
            names.iter().any(|n| l.contains(n))
        }).unwrap_or(false)
    };
    // ALC-282 Genre-Flip : une piste Hip-Hop/Rap/Boom-Bap + une piste Rock/Pop.
    let hip = |g: &Option<String>| -> bool {
        has_genre(g, &["hip", "hop", "rap", "boom", "bap", "trap", "drill", "rnb", "r&b"])
    };
    let pr = |g: &Option<String>| -> bool { has_genre(g, &["pop", "rock"]) };
    // ALC-289 : Pop-Rock 80s × Funk-Pop 80s (Duet en Appel-Réponse) — AVANT indiepop/disco70/megamix
    // (conflit Funk-Pop × Pop-Rock qui matcherait sinon plusieurs autres branches).
    let funk80mov = |g: &Option<String>| -> bool {
        has_genre(g, &["funk", "dance pop", "dancepop", "disco"])
    };
    let poprock80mov = |g: &Option<String>| -> bool {
        has_genre(g, &["pop rock", "poprock", "arena rock", "soundtrack", "80s"])
    };
    if (funk80mov(&a.genre) && poprock80mov(&b.genre)) || (funk80mov(&b.genre) && poprock80mov(&a.genre)) {
        return "poprock80s-funk80s-movie-duet".to_string();
    }
    // ALC-284 : Freestyle / Dance-Pop 80s × Progressive House / Festival House — AVANT funk80s
    // (conflit possible progressif house × disco/80s).
    let prog_house = |g: &Option<String>| -> bool {
        has_genre(g, &["progressive", "festival", "big room", "trance", "progressive house"])
    };
    let freestyle80 = |g: &Option<String>| -> bool {
        has_genre(g, &["freestyle", "post disco", "postdisco", "dance pop", "dancepop", "80s"])
    };
    if (prog_house(&a.genre) && freestyle80(&b.genre)) || (prog_house(&b.genre) && freestyle80(&a.genre)) {
        return "freestyle80s-progressive-house".to_string();
    }
    // ALC-285 : Indie/Synth-Pop Vocal × Nu-Disco / Funk-Pop Orchestral (Retime 120 BPM) — AVANT
    // funk80s (conflit Funk-Pop × Nu-Disco qui matcherait électro × funk80s).
    let nudisco = |g: &Option<String>| -> bool {
        has_genre(g, &["nudisco", "nu disco", "disco house", "discohouse", "funk pop", "funkpop", "disco"])
    };
    let indiepop = |g: &Option<String>| -> bool {
        has_genre(g, &["indie", "synth pop", "synthpop", "pop"])
    };
    if (nudisco(&a.genre) && indiepop(&b.genre)) || (nudisco(&b.genre) && indiepop(&a.genre)) {
        return "indiepop-nudisco-retime".to_string();
    }
    // ALC-286 : Disco Symphonique 70s × Chanson / Pop Narrative — APRÈS indiepop (Funk-Pop × Nu-Disco
    // déjà routé), AVANT funk80s-electro-house (conflit disco).
    let disco70 = |g: &Option<String>| -> bool {
        has_genre(g, &["disco", "symphonic", "funk"])
    };
    let chanson70 = |g: &Option<String>| -> bool {
        has_genre(g, &["chanson", "pop", "variete", "variété"])
    };
    if (disco70(&a.genre) && chanson70(&b.genre)) || (disco70(&b.genre) && chanson70(&a.genre)) {
        return "disco70s-vocal-counterpoint".to_string();
    }
    // ALC-287 : Megamix Pop-Rock Mid-Tempo à Relais Vocaux & Appel-Réponse — AVANT pop-rock
    // (conflit paire Pop-Rock × Pop qui matcherait sinon pop-rock).
    let poprock_mid = |g: &Option<String>| -> bool {
        has_genre(g, &["pop rock", "poprock", "teen pop", "teenpop", "funk pop", "funkpop"])
    };
    let vocalpop_mid = |g: &Option<String>| -> bool {
        has_genre(g, &["electropop", "dance pop", "dancepop", "pop", "rock"])
    };
    if (poprock_mid(&a.genre) && vocalpop_mid(&b.genre)) || (poprock_mid(&b.genre) && vocalpop_mid(&a.genre)) {
        return "megamix-poprock-vocal-relay".to_string();
    }
    // ALC-288 : Hip-Hop / Funk-Rap 90s × Funk-Pop 80s (Appel-Réponse & Couplets Rap) — AVANT
    // genre-flip (conflit Hip-Hop × Pop/Funk qui matcherait sinon genre-flip-rock-hiphop).
    let hiphop90 = |g: &Option<String>| -> bool {
        has_genre(g, &["hip hop", "hiphop", "rap", "funk rap", "funkrap"])
    };
    let funk80hook = |g: &Option<String>| -> bool {
        has_genre(g, &["funk", "disco", "dance pop", "dancepop", "80s"])
    };
    if (hiphop90(&a.genre) && funk80hook(&b.genre)) || (hiphop90(&b.genre) && funk80hook(&a.genre)) {
        return "hiphop90s-funk80s-call-response".to_string();
    }
    // ALC-283 : Funk/Pop 80s × Electro-House / Nu-Disco (ray disparités électro vs 80s).
    let electh = |g: &Option<String>| -> bool {
        has_genre(g, &["electro", "house", "nu disco", "indie dance", "dance"])
    };
    let funk80 = |g: &Option<String>| -> bool { has_genre(g, &["funk", "disco", "80s"]) };
    if (electh(&a.genre) && funk80(&b.genre)) || (electh(&b.genre) && funk80(&a.genre)) {
        return "funk80s-electro-house".to_string();
    }
    let genre_flip = (hip(&a.genre) && pr(&b.genre)) || (hip(&b.genre) && pr(&a.genre));
    if genre_flip {
        return "genre-flip-rock-hiphop".to_string();
    }
    let pop_rock = (has_genre(&a.genre, &["pop"]) && has_genre(&b.genre, &["rock"]))
        || (has_genre(&b.genre, &["pop"]) && has_genre(&a.genre, &["rock"]));
    if pop_rock {
        return "pop-rock".to_string();
    }
    "ost-vocal".to_string()
}

/// Archétype de mix (parmi les 8 du Grimoire DJ) associé à une spécialité mashup.
fn archetype_for(specialty: &str) -> &'static str {
    match specialty {
        "ost-vocal" => "ost-vocal",
        "ost-crossover" | "ost-medley" => "ost-crossover",
        "pop-rock" => "pop-rock",
        "genre-flip" | "genre-flip-rock-hiphop" => "genre-flip",
        "hiphop90s-funk80s-call-response"
        | "megamix-poprock-vocal-relay"
        | "poprock80s-funk80s-movie-duet"
        | "disco70s-vocal-counterpoint" => "call-response",
        "funk80s-electro-house" | "freestyle80s-progressive-house" | "indiepop-nudisco-retime" => {
            "club-blend"
        }
        _ => "ost-vocal",
    }
}

/// Concept créatif (2 phrases FR : intro, montée, respiration, climax) pour une spécialité.
fn creative_concept_for(specialty: &str, archetype: &str) -> String {
    format!(
        "Intro {archetype} posant le thème identifiable sur la platine instrumentale, puis montée \
         progressive vers le premier refrain. Respiration instrumentale au break (thème OST seul), \
         climax final en {archetype} avant l'outro — spécialité {specialty}."
    )
}

/// Portée utile du mashup en mesures (ALC-307) : la plus longue carte énergétique du duo, plancher 64.
fn target_mashup_bars(a: &DeckMeta, b: &DeckMeta) -> u32 {
    total_bars_of(a, b).max(64)
}

/// Bornes (multiples de 4 mesures) de l'arc générique réparti sur TOUTE la portée `span` :
/// intro, couplet 1, refrain 1, break, couplet 2, climax, outro. La dernière borne laisse 8 mesures
/// d'outro avant la fin. Remplace l'arc figé `M1..M41` qui laissait la fin du morceau sans partition.
fn generic_arc_bars(span: u32) -> [u32; 7] {
    let span = span.max(64);
    let round4 = |x: f32| -> u32 { (((x / 4.0).round() as i64).max(1) * 4) as u32 };
    let b1 = round4(span as f32 * 0.10).max(4);
    let b2 = round4(span as f32 * 0.28).max(b1 + 8);
    let b3 = round4(span as f32 * 0.46).max(b2 + 8);
    let b4 = round4(span as f32 * 0.62).max(b3 + 8);
    let b5 = round4(span as f32 * 0.80).max(b4 + 8);
    let b6 = round4(span as f32 * 0.94).max(b5 + 8);
    [1, b1, b2, b3, b4, b5, b6]
}

/// Arc générique 7 chapitres (intro → couplet 1 → refrain 1 → break → couplet 2 → climax → outro)
/// réparti sur la portée réelle du duo (ALC-307). `vocal` = la platine B porte la voix.
fn generic_arc(span: u32, vocal: bool, specialty: &str, camelot_a: &str, bpm_round: i64) -> serde_json::Value {
    let [i, c1, r1, bk, c2, cl, ou] = generic_arc_bars(span);
    let b_vocal = if vocal { serde_json::json!(["vocals"]) } else { serde_json::json!(["other"]) };
    let b_refrain = if vocal { serde_json::json!(["vocals", "bass"]) } else { serde_json::json!(["other"]) };
    serde_json::json!([
        {"bar": i,  "deckA": ["drums","bass","other"], "deckB": [],            "crossfader": 0.6, "label": format!("Intro — thème {specialty}")},
        {"bar": c1, "deckA": ["drums","bass","other"], "deckB": b_vocal,       "crossfader": 0.5, "label": if vocal { format!("Couplet 1 — vocal ({camelot_a})") } else { format!("Exposition {camelot_a}") }},
        {"bar": r1, "deckA": ["drums","bass","other"], "deckB": b_refrain,     "crossfader": 0.7, "label": "Refrain 1 — plein"},
        {"bar": bk, "deckA": ["bass","other"],         "deckB": ["other"],     "crossfader": 0.7, "label": "Break instrumental — thème solo", "filterA": {"type": "lpf", "freqHz": 1100.0, "rampBeats": 4.0}},
        {"bar": c2, "deckA": ["drums","bass","other"], "deckB": b_vocal,       "crossfader": 0.5, "label": "Couplet 2 / Refrain final", "filterA": {"type": "none"}},
        {"bar": cl, "deckA": ["drums","bass","other"], "deckB": b_refrain,     "crossfader": 0.7, "label": "Climax"},
        {"bar": ou, "deckA": ["drums","bass","other"], "deckB": [],            "crossfader": 0.8, "label": format!("Outro {bpm_round} BPM")}
    ])
}

/// Construit une partition d'arrangement valide « MashupArrangementScore » (déterministe) à partir
/// de la spécialité, des règles actives et des partitions voisines. Utilisée en mode `offline`, sans
/// clé, en échec réseau, ou si la réponse du modèle ne passe pas les garde-fous.
fn build_deterministic_score(
    specialty: &str,
    a: &DeckMeta,
    b: &DeckMeta,
    rules: &[crate::library::MashupRule],
    _neighbors: &[crate::library::ArrangementScore],
) -> serde_json::Value {
    let target = (a.bpm.abs().max(1.0) + b.bpm.abs().max(1.0)) * 0.5;
    let entry_bar = if specialty == "freestyle80s-progressive-house" {
        25 // ALC-284 : breakdown verse après intro/thème d'ouverture de 24 mesures
    } else if specialty == "indiepop-nudisco-retime" {
        5 // ALC-285 : couplet 1 dès M5 après une intro courte de 4 mesures
    } else if specialty == "megamix-poprock-vocal-relay" {
        1 // ALC-287 : la voix principale démarre dès l'intro atmosphérique (M1)
    } else if matches!(
        specialty,
        "ost-vocal" | "pop-rock" | "genre-flip" | "genre-flip-rock-hiphop" | "disco70s-vocal-counterpoint"
            | "hiphop90s-funk80s-call-response" | "poprock80s-funk80s-movie-duet"
    ) {
        9 // ALC-286/288/289 : couplets/appel-réponse dès M9 après une intro de 8 mesures
    } else {
        17
    };
    let (role_a, role_b) = deck_roles(specialty, a);
    // Règles actives → paramètres DSP (creux, ducking, hpf) injectés dans l'EQ de la partition.
    let rule = rules.iter().find(|r| r.specialty == specialty);
    let dsp: serde_json::Value = rule
        .and_then(|r| serde_json::from_str(&r.dsp_params_json).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    let duck_freq = dsp.get("duckFreqHz").and_then(|v| v.as_f64()).unwrap_or(1800.0);
    let duck_gain = dsp.get("duckGainDb").and_then(|v| v.as_f64()).unwrap_or(-3.5);
    let hpf_a: i64 = if matches!(specialty, "ost-vocal" | "ost-crossover" | "ost-medley") { 140 } else { 20 };
    let eq = serde_json::json!({
        "duckTarget": if role_b == "vocal" { "A.other" } else { "none" },
        "duckFreqHz": duck_freq,
        "duckGainDb": duck_gain,
        "duckQ": dsp.get("duckQ").and_then(|v| v.as_f64()).unwrap_or(1.0),
        "hpfHz": {"A": hpf_a}
    });
    let bpm_round = (a.bpm.abs().max(1.0) + b.bpm.abs().max(1.0)) as i64;
    let camelot_a = a.camelot_key.as_deref().unwrap_or("—");
    // ALC-273 : arc musical en 4 actes — le stem `other` (AUTRE) de la platine instrumentale/OST DOIT
    // rester actif sur toute la timeline (il porte la mélodie identifiable du titre) ; seul un break
    // percussif ponctuel retire drums/bass, jamais `other`. La voix (deck B, rôle "vocal") entre sur
    // un bloc de 8 mesures.
    let vocal_voice = role_b == "vocal";
    let vocal_lead = role_b == "vocal-lead";
    // ALC-307 : portée utile du mashup (mesures des cartes énergétiques) — l'arc générique s'y répartit.
    let span = target_mashup_bars(a, b);
    let mut arc_span: Option<u32> = None;
    let timeline = if specialty == "genre-flip-rock-hiphop" {
        // ALC-283 : Europe - The Final Countdown × Boom-Bap — entrée voix M9, climax hybride M47
        // (réintroduction du stem other vocal), outro beat seul M68.
        serde_json::json!([
            {"bar": 1,              "deckA": ["drums","bass","other"], "deckB": [],                "crossfader": 0.7, "label": "Intro Beat Boom-Bap (8 mes)"},
            {"bar": 9,              "deckA": ["drums","bass","other"], "deckB": ["vocals"],         "crossfader": 0.55, "label": "Couplet 1 + Pré-refrain"},
            {"bar": 23,             "deckA": ["drums","bass","other"], "deckB": ["vocals"],         "crossfader": 0.55, "label": "Refrain 1 Épuré (Acapella × Beat)"},
            {"bar": 31,             "deckA": ["drums","bass","other"], "deckB": ["vocals"],         "crossfader": 0.55, "label": "Pont Heading for Venus"},
            {"bar": 47,             "deckA": ["drums","bass","other"], "deckB": ["vocals","other"], "crossfader": 0.7,  "label": "Climax Final + Retour Riff Synthé"},
            {"bar": 68,             "deckA": ["drums","bass","other"], "deckB": [],                "crossfader": 0.8,  "label": "Outro Beat Seul"}
        ])
    } else if specialty == "funk80s-electro-house" {
        // ALC-283 : Ray Parker Jr. - Ghostbusters × Electro-House — break harmonique other SEUL
        // (M17-M24), Drop 1 / Pont / Drop 2 Climax (32 mes), outro électro 16 mes.
        serde_json::json!([
            {"bar": 1,              "deckA": ["drums","bass","other"], "deckB": [],        "crossfader": 0.6, "label": "Intro & Build-up 1 Electro (16 mes)"},
            {"bar": 17,             "deckA": ["other"],               "deckB": ["vocals"], "crossfader": 0.5, "label": "Break Harmonique + Accroche Vocale"},
            {"bar": 25,             "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.55, "label": "Drop 1 — Couplets 1 & 2"},
            {"bar": 41,             "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.55, "label": "Pont Synthé & Build-up 2"},
            {"bar": 57,             "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.7,  "label": "Drop 2 — Climax Final (32 mes)"},
            {"bar": 89,             "deckA": ["drums","bass","other"], "deckB": [],        "crossfader": 0.8,  "label": "Outro Electro Seule (16 mes)"}
        ])
    } else if specialty == "freestyle80s-progressive-house" {
        // ALC-284 : Shannon - Let the Music Play × Progressive House — Breakdown Verse / Drop Chorus :
        // intro/thème 24 mes, breakdown other seul (M25, M79), drops pleins (M47, M97), solos lead
        // sans voix (M63, M113), climax instrumental + outro DJ.
        serde_json::json!([
            {"bar": 1,   "deckA": ["drums","bass","other"], "deckB": [],        "crossfader": 0.6,  "label": "Intro & Thème Instrumental (24 mes)"},
            {"bar": 25,  "deckA": ["other"],               "deckB": ["vocals"], "crossfader": 0.5,  "label": "Breakdown 1 + Couplet 1"},
            {"bar": 47,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6,  "label": "Drop 1 + Refrain 1 (16 mes)"},
            {"bar": 63,  "deckA": ["drums","bass","other"], "deckB": [],        "crossfader": 0.7,  "label": "Solo Lead Instrumental (16 mes)"},
            {"bar": 79,  "deckA": ["other"],               "deckB": ["vocals"], "crossfader": 0.5,  "label": "Breakdown 2 + Couplet 2"},
            {"bar": 97,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.7,  "label": "Drop 2 + Refrain 2 (16 mes)"},
            {"bar": 113, "deckA": ["drums","bass","other"], "deckB": [],        "crossfader": 0.8,  "label": "Climax Instrumental & Outro DJ"}
        ])
    } else if specialty == "indiepop-nudisco-retime" {
        // ALC-285 : Harry Styles - As It Was × Nu-Disco — intro courte 4 mes, couplet groove léger
        // M5, refrain 1 cordes disco M19, solo thème cordes & cuivres 8 mes sans voix M28,
        // couplet 2 / refrain 2 M36, pont narratif & climax M59, outro guitare claire 8 mes M85.
        serde_json::json!([
            {"bar": 1,   "deckA": ["drums","bass","other"], "deckB": [],        "crossfader": 0.6,  "label": "Intro Rhodes & Pizzicato (4 mes)"},
            {"bar": 5,   "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.55, "label": "Couplet 1 & Pré-refrain (Groove léger)"},
            {"bar": 19,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6,  "label": "Refrain 1 + Cordes Disco"},
            {"bar": 28,  "deckA": ["drums","bass","other"], "deckB": [],        "crossfader": 0.7,  "label": "Solo Thème Cordes & Cuivres (8 mes)"},
            {"bar": 36,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.55, "label": "Couplet 2 & Refrain 2"},
            {"bar": 59,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.7,  "label": "Pont Narratif & Climax Final"},
            {"bar": 85,  "deckA": ["drums","bass","other"], "deckB": [],        "crossfader": 0.8,  "label": "Outro Guitare Claire (8 mes)"}
        ])
    } else if specialty == "disco70s-vocal-counterpoint" {
        // ALC-286 : Alain Souchon × Gloria Gaynor & Bee Gees — intro piano/cordes 8 mes, couplets
        // narratifs M9-M48, solo cuivres & cordes 8 mes sans voix M49, reprise M57, pont vocal HOOK
        // avec vocals sur la platine Disco (contrepoint) M65, climax deux voix 24 mes M73, outro fondu M97.
        serde_json::json!([
            {"bar": 1,   "deckA": ["drums","bass","other"],            "deckB": [],        "crossfader": 0.6,  "label": "Intro Piano & Cordes Disco (8 mes)"},
            {"bar": 9,   "deckA": ["drums","bass","other"],            "deckB": ["vocals"], "crossfader": 0.55, "label": "Couplets & Refrains Narratifs (M9–M48)"},
            {"bar": 49,  "deckA": ["drums","bass","other"],            "deckB": [],        "crossfader": 0.7,  "label": "Solo Cuivres & Cordes Disco (8 mes)"},
            {"bar": 57,  "deckA": ["drums","bass","other"],            "deckB": ["vocals"], "crossfader": 0.55, "label": "Reprise Couplet Final"},
            {"bar": 65,  "deckA": ["drums","bass","other","vocals"],   "deckB": [],        "crossfader": 0.65, "label": "Pont Vocal Hook (8 mes)"},
            {"bar": 73,  "deckA": ["drums","bass","other","vocals"],   "deckB": ["vocals"], "crossfader": 0.7,  "label": "Climax Contrapuntique Deux Voix (24 mes)"},
            {"bar": 97,  "deckA": ["drums","bass","other"],            "deckB": [],        "crossfader": 0.8,  "label": "Outro Disco en Fondu (8 mes)"}
        ])
    } else if specialty == "megamix-poprock-vocal-relay" {
        // ALC-287 : Hanson × Lady Gaga — Megamix Pop-Rock à relais vocaux & appel-réponse :
        // intro atmosphérique (monologue B), installation groove, relais vocaux alternés A/B,
        // break rythmique (scratch chop), climax appel-réponse deux voix, outro groove.
        serde_json::json!([
            {"bar": 1,   "deckA": [],                           "deckB": ["other","vocals"], "crossfader": 0.4,  "label": "Intro Atmosphérique & Monologue (8 mes)"},
            {"bar": 9,   "deckA": ["drums","bass","other"],      "deckB": [],                 "crossfader": 0.6,  "label": "Installation Groove Pop-Rock (8 mes)"},
            {"bar": 17,  "deckA": ["drums","bass","other","vocals"], "deckB": [],            "crossfader": 0.6,  "label": "Relais Vocal 1 sur Platine A (8 mes)"},
            {"bar": 25,  "deckA": ["drums","bass","other"],      "deckB": ["vocals"],         "crossfader": 0.6,  "label": "Pré-refrain & Refrain 1 Platine B (16 mes)"},
            {"bar": 41,  "deckA": ["drums","bass","other","vocals"], "deckB": [],            "crossfader": 0.6,  "label": "Relais Vocal 2 & Pont Platine A (30 mes)"},
            {"bar": 71,  "deckA": ["drums","bass","other"],      "deckB": [],                 "crossfader": 0.7,  "label": "Break Rythmique / Scratch Chop (16 mes)"},
            {"bar": 87,  "deckA": ["drums","bass","other","vocals"], "deckB": ["vocals"],    "crossfader": 0.75, "label": "Climax Megamix Appel-Réponse (16 mes)"},
            {"bar": 103, "deckA": ["drums","bass","other"],      "deckB": [],                 "crossfader": 0.8,  "label": "Outro Groove Pop-Rock"}
        ])
    } else if specialty == "hiphop90s-funk80s-call-response" {
        // ALC-288 : Will Smith × Ray Parker Jr. — installation groove, refrain croisé en
        // appel-réponse B+A, couplets rap de la platine A seuls (vocal B coupé), pont vocal croisé,
        // break chorégraphique, refrain croisé & coda duel final.
        serde_json::json!([
            {"bar": 1,   "deckA": ["drums","bass","other"],            "deckB": [],            "crossfader": 0.6,  "label": "Intro Groove Funky MIB (8 mes)"},
            {"bar": 9,   "deckA": ["drums","bass","other","vocals"],   "deckB": ["vocals"],    "crossfader": 0.65, "label": "Refrain Croisé Appel-Réponse (16 mes)"},
            {"bar": 25,  "deckA": ["drums","bass","other","vocals"],   "deckB": [],            "crossfader": 0.6,  "label": "Couplets Rap 1 & 2 Platine A (40 mes)"},
            {"bar": 65,  "deckA": ["drums","bass","other","vocals"],   "deckB": ["vocals"],    "crossfader": 0.7,  "label": "Pont Dialogue Vocal Croisé (8 mes)"},
            {"bar": 73,  "deckA": ["drums","bass","other","vocals"],   "deckB": [],            "crossfader": 0.7,  "label": "Break Chorégraphique Dance (8 mes)"},
            {"bar": 81,  "deckA": ["drums","bass","other","vocals"],   "deckB": ["vocals"],    "crossfader": 0.75, "label": "Refrain Croisé & Coda Duel Final"}
        ])
    } else if specialty == "poprock80s-funk80s-movie-duet" {
        // ALC-289 : Ray Parker Jr. × Huey Lewis — intro groove + hook shout (deckA), couplet 1
        // Pop-Rock isolé, break hooks vocaux A, couplet 2 / refrains en appel-réponse, solo
        // guitare croisé B.other sur le groove A, bridge & climax duel final, outro fondu.
        serde_json::json!([
            {"bar": 1,   "deckA": ["drums","bass","other","vocals"], "deckB": [],            "crossfader": 0.6,  "label": "Intro Groove Funk-Pop + Hook Shout (8 mes)"},
            {"bar": 9,   "deckA": ["drums","bass","other"],            "deckB": ["vocals"],    "crossfader": 0.55, "label": "Couplet 1 Pop-Rock Isolé (16 mes)"},
            {"bar": 25,  "deckA": ["drums","bass","other","vocals"], "deckB": [],            "crossfader": 0.6,  "label": "Break Hooks Vocaux Platine A (8 mes)"},
            {"bar": 33,  "deckA": ["drums","bass","other","vocals"], "deckB": ["vocals"],    "crossfader": 0.65, "label": "Couplet 2 & Refrains Appel-Réponse (32 mes)"},
            {"bar": 65,  "deckA": ["drums","bass","other"],            "deckB": ["other"],     "crossfader": 0.7,  "label": "Solo Guitare Rock × Groove Funk (16 mes)"},
            {"bar": 81,  "deckA": ["drums","bass","other","vocals"], "deckB": ["vocals"],    "crossfader": 0.75, "label": "Bridge & Climax Duel Final (24 mes)"},
            {"bar": 105, "deckA": ["drums","bass","other"],            "deckB": [],            "crossfader": 0.8,  "label": "Outro Funk-Pop en Fondu (8 mes)"}
        ])
    } else if vocal_voice || vocal_lead {
        // ALC-307 : arc générique réparti sur TOUTE la portée du duo (7 chapitres) au lieu de M1..M41.
        arc_span = Some(span);
        generic_arc(span, true, specialty, camelot_a, bpm_round)
    } else {
        arc_span = Some(span);
        generic_arc(span, false, specialty, camelot_a, bpm_round)
    };
    let archetype = archetype_for(specialty);
    let creative_concept = creative_concept_for(specialty, archetype);
    serde_json::json!({
        "version": "1.0",
        "title": format!("IA Chef d'Orchestre — {specialty}"),
        "archetype": archetype,
        "creativeConcept": creative_concept,
        "masterBpm": target,
        "crossfader": 0.5,
        "deckA": {"role": role_a, "startBar": 1},
        "deckB": {"role": role_b, "entryBar": arc_span.map(|s| generic_arc_bars(s)[1]).unwrap_or(entry_bar), "sourceStartBar": 1},
        "eq": eq,
        "timeline": timeline
    })
}

/// `prompt_directive` de la règle canonique pour une spécialité (source `resources/default_mashup_rules.json`).
fn resource_prompt_directive(specialty: &str) -> String {
    const RULES_RES: &str = include_str!("../resources/default_mashup_rules.json");
    serde_json::from_str::<serde_json::Value>(RULES_RES)
        .ok()
        .and_then(|v| v.as_array().cloned().unwrap_or_default().into_iter().find(
            |r| r.get("specialty").and_then(|s| s.as_str()) == Some(specialty),
        ))
        .and_then(|r| r.get("prompt_directive").and_then(|p| p.as_str()).map(String::from))
        .unwrap_or_default()
}

fn telemetry_line(id: &str, m: &DeckMeta) -> String {
    format!(
        "{id} : BPM={:.1}, camelot={}, genre={}, vocalsRms={}, drumsRms={}, otherRms=—",
        m.bpm,
        m.camelot_key.as_deref().unwrap_or("—"),
        m.genre.as_deref().unwrap_or("—"),
        m.vocal_activity_ratio.map(|v| format!("{v:.3}")).unwrap_or_else(|| "—".into()),
        m.drums_energy.map(|v| format!("{v:.3}")).unwrap_or_else(|| "—".into())
    )
}

/// Décompose une clé Camelot (`"11B"`, `"8A"`…) en (numéro `1..=12`, mode `'A' | 'B'`).
/// Tolère les espaces et la casse ; toute autre forme (dont le repli `"—"`) → `None`.
fn parse_camelot(key: &str) -> Option<(u8, char)> {
    let t = key.trim().to_ascii_uppercase();
    let mut chars = t.chars().rev();
    let mode = chars.next()?;
    if mode != 'A' && mode != 'B' {
        return None;
    }
    let number: String = chars.collect::<String>().chars().rev().collect();
    let n: u8 = number.trim().parse().ok()?;
    if (1..=12).contains(&n) {
        Some((n, mode))
    } else {
        None
    }
}

/// Alerte harmonique entre deux clés Camelot (règle 7 du [`SYSTEM_PROMPT`]).
///
/// `"compatible"` si même clé, si écart de ±1 sur la roue (quinte montante/descendante, bouclage
/// `12 ↔ 1`) ou si `A ↔ B` du même numéro (relatif majeur/mineur) ; `"clash_risk"` dès que l'écart
/// atteint **2 quintes ou plus** sans lien de relatif. Une clé absente ou illisible ne bloque
/// jamais la génération : on répond `"compatible"` (le modèle garde la main sur l'audace).
fn harmonic_alert(a: Option<&str>, b: Option<&str>) -> &'static str {
    let (Some((na, la)), Some((nb, lb))) = (a.and_then(parse_camelot), b.and_then(parse_camelot))
    else {
        return "compatible";
    };
    if na == nb {
        // Même clé (11B / 11B) ou relatif majeur↔mineur (11A / 11B).
        return "compatible";
    }
    let step = (na as i16 - nb as i16).rem_euclid(12);
    if la == lb && (step == 1 || step == 11) {
        return "compatible"; // ±1 quinte sur la roue Camelot
    }
    "clash_risk"
}

/// `totalBars` : nombre total de mesures **utiles** du duo, lu sur les cartes énergétiques des deux
/// platines (dernière mesure couverte par l'une ou l'autre). Sans carte énergétique, retourne 0 —
/// le prompt indique alors au modèle qu'il ne dispose pas de la couverture mesurée.
fn total_bars_of(a: &DeckMeta, b: &DeckMeta) -> u32 {
    let last = |m: &DeckMeta| m.bar_energy_map.iter().map(|blk| blk.bar_end).max().unwrap_or(0);
    last(a).max(last(b))
}

/// Seuil d'activité vocale d'un bloc (ALC-311) : la voix « chante » à partir de 25/100.
const VOCAL_ACTIVITY_THRESHOLD: u8 = 25;
/// Seuil d'énergie instrumentale d'un « pic majeur » (refrain) : moyenne drums/bass/other ≥ 70/100.
const PEAK_ENERGY_THRESHOLD: u32 = 70;

/// Énergie instrumentale moyenne d'un bloc (`drums`, `bass`, `other`) — la voix ne compte pas : un
/// refrain instrumental (OST) doit compter comme un pic au même titre qu'un refrain chanté.
fn instrumental_energy(block: &BarEnergyBlock) -> u32 {
    (block.drums as u32 + block.bass as u32 + block.other as u32) / 3
}

/// Première mesure où la voix dépasse le seuil d'activité (ALC-311) — `firstVocalBarB` : repère
/// d'accroche, le modèle doit faire entrer B tôt (`entryBar <= 17`). `0` = aucune voix détectée.
fn first_vocal_bar(map: &[BarEnergyBlock]) -> u32 {
    map.iter()
        .find(|blk| blk.vocals >= VOCAL_ACTIVITY_THRESHOLD)
        .map(|blk| blk.bar_start)
        .unwrap_or(0)
}

/// Mesure de début du **premier pic d'énergie majeur** (refrain) d'une carte (ALC-311).
///
/// Priorité : un bloc fort **et chanté** (le refrain d'un mashup est presque toujours chanté), sinon
/// un bloc fort tout court (refrain instrumental), sinon le bloc le plus énergique de la carte.
/// `0` quand la carte est vide ou nulle part énergique — le modèle retombe alors sur sa propre
/// lecture de `barEnergyMap`.
fn peak_bar(map: &[BarEnergyBlock]) -> u32 {
    if let Some(blk) = map.iter().find(|b| {
        instrumental_energy(b) >= PEAK_ENERGY_THRESHOLD && b.vocals >= VOCAL_ACTIVITY_THRESHOLD
    }) {
        return blk.bar_start;
    }
    if let Some(blk) = map
        .iter()
        .find(|b| instrumental_energy(b) >= PEAK_ENERGY_THRESHOLD)
    {
        return blk.bar_start;
    }
    map.iter()
        .max_by_key(|b| instrumental_energy(b))
        .map(|b| if instrumental_energy(b) > 0 { b.bar_start } else { 0 })
        .unwrap_or(0)
}

/// Construit le prompt (user) : spécialité + télémétrie A/B + directive de la règle active + les 2
/// partitions de référence (apprentissage contextuel immédiat). Réutilisé par l'appel OpenRouter.
fn build_chef_prompt(
    specialty: &str,
    a: &DeckMeta,
    b: &DeckMeta,
    rules: &[crate::library::MashupRule],
    neighbors: &[crate::library::ArrangementScore],
) -> String {
    let directive = resource_prompt_directive(specialty);
    let names = rules
        .iter()
        .map(|r| r.name.clone())
        .collect::<Vec<_>>()
        .join(", ");
    let few = neighbors
        .iter()
        .map(|n| n.score_json.clone())
        .collect::<Vec<_>>()
        .join("\n\n");
    // ALC-303 : deux champs calculés côté Rust, explicitement nommés dans le payload pour que le
    // modèle les lise sans les recalculer — `totalBars` (couverture ≥ 80 %, règle 6) et
    // `harmonicAlert` (garde-fou anti-clash, règle 7).
    // ALC-311 : trois repères structurels de plus — `firstVocalBarB` (accroche ≤ 17, règle 8),
    // `peakBarA` / `peakBarB` (refrain de B sur refrain de A, règle 8 et tissage règle 9).
    let duo = format!(
        "Mesures utiles du duo : totalBars={}. Harmonie A/B : harmonicAlert=\"{}\". \
Repères structurels (carte énergétique, blocs de 8 mesures) : firstVocalBarB={} (première voix de B), \
peakBarA={} (refrain de A), peakBarB={} (refrain de B) — aligne peakBarB sur peakBarA via sourceStartBar \
(règle 8) et fais entrer B au plus tard 8 à 16 mesures après le début (entryBar <= 17).",
        total_bars_of(a, b),
        harmonic_alert(a.camelot_key.as_deref(), b.camelot_key.as_deref()),
        first_vocal_bar(&b.bar_energy_map),
        peak_bar(&a.bar_energy_map),
        peak_bar(&b.bar_energy_map)
    );
    format!(
        "Spécialité mashup : {specialty}.\n{}\n{}\n{duo}\nRègles actives : {names}.\nDirective de la règle active : {directive}\nRÈGLE STRICTE (ne jamais violer) : sur la platine INSTRUMENTALE / OST, le stem other (AUTRE) DOIT rester actif sur toute la timeline — jamais muté — car il porte la mélodie identifiable du titre ; laisse la place à la voix exclusivement par le ducking EQ (duckGainDb -3.5 dB @ 1800 Hz) sur other, jamais en coupant other. Structure l'arc en 4 actes : M1 intro OST (other actif), entrée vocale sur un bloc complet de 8 mesures, refrain plein, break instrumental OST (~8 mesures) sans voix, reprise finale avec voix.\nPartitions de référence (les plus proches) :\n{few}\nGénère la partition d'arrangement JSON (version 1.0) : timeline avec bar >= 1 et stems parmi vocals, drums, bass, other.",
        telemetry_line("Platine A", a),
        telemetry_line("Platine B", b)
    )
}

/// Bornes d'un filtre de platine : `type` ∈ {none, hpf, lpf}, `freqHz` ∈ 80..=16000,
/// `rampBeats` ∈ 0.25..=16. `type: "none"` = bypass neutre (freqHz / rampBeats alors optionnels).
fn validate_filter(v: &serde_json::Value) -> bool {
    let Some(obj) = v.as_object() else {
        return false;
    };
    match obj.get("type").and_then(|t| t.as_str()) {
        Some("none") => true,
        Some("hpf") | Some("lpf") => {
            let freq = obj.get("freqHz").and_then(|f| f.as_f64());
            let ramp = obj.get("rampBeats").and_then(|r| r.as_f64());
            match (freq, ramp) {
                (Some(f), Some(r)) => (80.0..=16000.0).contains(&f) && (0.25..=16.0).contains(&r),
                _ => false,
            }
        }
        _ => false,
    }
}

/// Vrai si `filterA` / `filterB` sont absents ou bien formés (bornés) sur le conteneur donné.
/// Un conteneur sans filtre reste valide.
fn filters_ok(container: &serde_json::Value) -> bool {
    ["filterA", "filterB"].iter().all(|key| match container.get(key) {
        None => true,
        Some(v) => validate_filter(v),
    })
}

/// Valide la structure minimale d'un `MashupArrangementScore` (version 1.0, titre, timeline non vide
/// à arc structuré — barres croissantes —, stems connus, filtres `filterA`/`filterB` bornés s'ils
/// sont présents). Retourne `false` sinon : c'est le filet qui décide de garder la sortie du modèle
/// ou de basculer sur le repli déterministe.
/// Contrôle détaillé de la structure d'un `MashupArrangementScore` — renvoie la **raison exacte**
/// du refus (ALC-307) : fini le booléen muet qui forçait un `fallbackReason` générique.
fn validate_arrangement_value(v: &serde_json::Value) -> Result<(), String> {
    if v.get("version").and_then(|x| x.as_str()) != Some("1.0") {
        return Err("version ≠ \"1.0\"".to_string());
    }
    if v.get("title").is_none() {
        return Err("champ « title » manquant".to_string());
    }
    let Some(timeline) = v.get("timeline").and_then(|x| x.as_array()) else {
        return Err("champ « timeline » manquant ou non tableau".to_string());
    };
    if timeline.is_empty() {
        return Err("timeline vide (au moins 1 repère attendu)".to_string());
    }
    if !filters_ok(v) {
        return Err("filterA/filterB racine hors bornes".to_string());
    }
    const VALID: [&str; 4] = ["vocals", "drums", "bass", "other"];
    let stems_ok = |stem: &serde_json::Value| -> bool {
        stem.as_array()
            .map(|a| a.iter().all(|s| s.as_str().map(|x| VALID.contains(&x)).unwrap_or(false)))
            .unwrap_or(false)
    };
    // Arc structuré : repères croissants (bar >= 1, jamais de retour en arrière).
    let mut previous_bar = 0i64;
    for (i, c) in timeline.iter().enumerate() {
        let bar = c.get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
        if bar < 1 {
            return Err(format!("repère {i} : « bar » < 1 (ou non entier)"));
        }
        if bar < previous_bar {
            return Err(format!("repère {i} : mesure {bar} < {previous_bar} (arc non croissant)"));
        }
        previous_bar = bar;
        if let Some(f) = c.get("filterA") {
            if !validate_filter(f) {
                return Err(format!("repère {i} : filterA hors bornes"));
            }
        }
        if let Some(f) = c.get("filterB") {
            if !validate_filter(f) {
                return Err(format!("repère {i} : filterB hors bornes"));
            }
        }
        if !stems_ok(&c.get("deckA").cloned().unwrap_or_else(|| serde_json::json!([]))) {
            return Err(format!("repère {i} : stems deckA inconnus"));
        }
        if !stems_ok(&c.get("deckB").cloned().unwrap_or_else(|| serde_json::json!([]))) {
            return Err(format!("repère {i} : stems deckB inconnus"));
        }
    }
    Ok(())
}

/// Filet booléen conservé pour les appelants/tests qui n'ont besoin que du verdict, sans le détail
/// (le détail exact est porté par [`validate_arrangement_value`]).
#[allow(dead_code)]
fn validate_arrangement_json(json: &str) -> bool {
    match serde_json::from_str::<serde_json::Value>(json) {
        Ok(v) => validate_arrangement_value(&v).is_ok(),
        Err(_) => false,
    }
}

/// Titre par défaut d'une partition (ALC-309), dérivé du duo quand le modèle l'omet :
/// `Mashup <clé A> × <clé B>` si les deux tonalités sont connues, sinon les BPM arrondis.
fn default_score_title(a: &DeckMeta, b: &DeckMeta) -> String {
    let key_a = a.camelot_key.as_deref().map(str::trim).filter(|k| !k.is_empty());
    let key_b = b.camelot_key.as_deref().map(str::trim).filter(|k| !k.is_empty());
    match (key_a, key_b) {
        (Some(ka), Some(kb)) => format!("Mashup {ka} × {kb}"),
        _ => format!(
            "Mashup {} × {} BPM",
            a.bpm.round().max(0.0) as i64,
            b.bpm.round().max(0.0) as i64
        ),
    }
}

/// Normalise les métadonnées d'une partition venue du modèle (ALC-309).
///
/// DeepSeek V4.1 Flash **omet** ou **type autrement** `version` (`1`, `1.0`, `null`) et `title` :
/// la partition était pourtant valide et se faisait rejeter, avec bascule en repli hors-ligne.
/// Ici : `version` forcé à `"1.0"` (sauf une version explicitement différente, laissée à la
/// validation), `title` rempli depuis le duo s'il est absent ou vide, et `action: "STEMS"` posé
/// sur chaque repère de `timeline` qui n'en porte pas. Appelé **avant** la validation.
fn normalize_metadata(v: &mut serde_json::Value, default_title: &str) {
    let Some(obj) = v.as_object_mut() else {
        return;
    };
    let version_needs_fix = match obj.get("version") {
        None | Some(serde_json::Value::Null) => true,
        // `1` / `1.0` renvoyés en nombre : même version, type différent.
        Some(serde_json::Value::Number(_)) => true,
        Some(serde_json::Value::String(s)) => {
            let s = s.trim();
            s.is_empty() || s == "1"
        }
        Some(_) => false,
    };
    if version_needs_fix {
        obj.insert("version".to_string(), serde_json::json!("1.0"));
    }
    let title_ok = matches!(
        obj.get("title"),
        Some(serde_json::Value::String(s)) if !s.trim().is_empty()
    );
    if !title_ok {
        obj.insert("title".to_string(), serde_json::json!(default_title));
    }
    if let Some(timeline) = obj.get_mut("timeline").and_then(|t| t.as_array_mut()) {
        for cue in timeline.iter_mut() {
            let Some(cue_obj) = cue.as_object_mut() else {
                continue;
            };
            let action_ok = matches!(
                cue_obj.get("action"),
                Some(serde_json::Value::String(s)) if !s.trim().is_empty()
            );
            if !action_ok {
                cue_obj.insert("action".to_string(), serde_json::json!("STEMS"));
            }
        }
    }
}

/// Normalise les repères de la timeline : `bar` accepté **entier ou flottant arrondi (≥ 1)**, ce que
/// DeepSeek renvoie parfois (`"bar": 1.0`) et qui faisait échouer `as_i64()` (ALC-307).
fn normalize_timeline_bars(v: &mut serde_json::Value) {
    let Some(timeline) = v.get_mut("timeline").and_then(|t| t.as_array_mut()) else {
        return;
    };
    for cue in timeline.iter_mut() {
        let Some(obj) = cue.as_object_mut() else {
            continue;
        };
        let rounded = match obj.get("bar") {
            Some(serde_json::Value::Number(n)) => n.as_f64().map(|f| f.round().max(1.0) as u64),
            _ => None,
        };
        if let Some(bar) = rounded {
            obj.insert("bar".to_string(), serde_json::json!(bar));
        }
    }
}

/// Premiers caractères utiles d'une sortie nettoyée, pour le diagnostic `fallbackReason`
/// (jamais de clé, jamais de dump complet : 120 caractères suffisent à reconnaître le modèle fautif).
fn snippet(raw: &str, max: usize) -> String {
    let flat = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    flat.chars().take(max).collect()
}

/// ALC-273 : garde-fou déterministe — garantit que la platine INSTRUMENTALE (celle qui ne porte pas la
/// voix, `role != "vocal"`) conserve le stem `other` (AUTRE) sur CHAQUE repère de la timeline : la
/// mélodie / le thème identifiable du titre ne doit JAMAIS être muet. Seul un break percussif ponctuel
/// peut retirer `drums`/`bass`, jamais `other`.
fn instrument_stem_guard(v: &mut serde_json::Value) {
    // Lit le rôle de deckA AVANT de prendre l'emprunt mutable sur `timeline` (évite E0502).
    let role_a = v
        .get("deckA")
        .and_then(|d| d.get("role").and_then(|r| r.as_str()))
        .unwrap_or("instrumental")
        .to_string();
    let Some(tl) = v.get_mut("timeline").and_then(|t| t.as_array_mut()) else {
        return;
    };
    // Platine instrumentale = celle qui ne porte PAS la voix.
    let key = if role_a == "vocal" { "deckB" } else { "deckA" };
    for cue in tl.iter_mut() {
        let arr = if let Some(arr) = cue.get_mut(key).and_then(|s| s.as_array_mut()) {
            arr
        } else {
            cue[key] = serde_json::json!([]);
            // get_mut vient d'être assigné : refetch sûr.
            cue.get_mut(key).and_then(|s| s.as_array_mut()).unwrap()
        };
        if !arr.iter().any(|s| s.as_str() == Some("other")) {
            arr.push(serde_json::Value::String("other".into()));
        }
    }
}

// ── Composition d'une partition (OpenRouter → garde-fous → repli) ───────────────────────────────

/// Ajoute le champ racine `source` à une partition.
fn tag_source(v: &mut serde_json::Value, source: &'static str) {
    if let Some(obj) = v.as_object_mut() {
        obj.insert("source".to_string(), serde_json::Value::String(source.into()));
    }
}

/// ALC-298-8 : ramène un `filterA` / `filterB` **présent mais invalide** (absent → déjà valide, `null`,
/// type inconnu, `hpf` sans `freqHz`…) à un bypass neutre `{"type": "none"}`. Un détail non critique du
/// modèle ne doit plus faire perdre toute la partition (donc plus de repli déterministe silencieux).
fn normalize_filter_keys(obj: &mut serde_json::Map<String, serde_json::Value>) {
    for key in ["filterA", "filterB"] {
        let invalid = obj
            .get(key)
            .map(|inner| !validate_filter(inner))
            .unwrap_or(false);
        if invalid {
            obj.insert(
                key.to_string(),
                serde_json::json!({ "type": "none" }),
            );
        }
    }
}

/// Applique [`normalize_filter_keys`] au niveau racine **et** à chaque repère de la timeline.
fn normalize_filters(v: &mut serde_json::Value) {
    if let Some(obj) = v.as_object_mut() {
        normalize_filter_keys(obj);
    }
    if let Some(tl) = v.get_mut("timeline").and_then(|t| t.as_array_mut()) {
        for cue in tl.iter_mut() {
            if let Some(obj) = cue.as_object_mut() {
                normalize_filter_keys(obj);
            }
        }
    }
}

/// Ajoute le champ racine `fallbackReason` (optionnel : absent quand l'appel OpenRouter a réussi).
/// Équivalent d'un `#[serde(skip_serializing_if = "Option::is_none")]` sur la `String` JSON retournée.
fn tag_fallback_reason(v: &mut serde_json::Value, reason: Option<&str>) {
    if let (Some(obj), Some(reason)) = (v.as_object_mut(), reason) {
        if !reason.is_empty() {
            obj.insert(
                "fallbackReason".to_string(),
                serde_json::Value::String(reason.to_string()),
            );
        }
    }
}

/// Applique les garde-fous à une sortie distante : JSON extrait, filtres normalisés, validé, `other`
/// réparé, source posée. `None` si la sortie ne passe pas `validate_arrangement_json` → repli.
/// Applique les garde-fous à une sortie distante : nettoyage (` thinking` + clôtures Markdown),
/// extraction du JSON, normalisation des mesures et des filtres, validation **détaillée**, `other`
/// réparé, source posée.
///
/// ALC-307 : `Err(détail)` porte la **raison exacte** du refus (erreur `serde_json` ou contrôle de
/// structure nommé) — plus jamais un « JSON invalide » aveugle.
fn finalize_openrouter_payload(raw: &str, default_title: &str) -> Result<serde_json::Value, String> {
    let json = extract_json_object(raw);
    let mut v: serde_json::Value =
        serde_json::from_str(&json).map_err(|e| format!("serde_json : {e}"))?;
    normalize_metadata(&mut v, default_title);
    normalize_timeline_bars(&mut v);
    normalize_filters(&mut v);
    validate_arrangement_value(&v)?;
    instrument_stem_guard(&mut v);
    tag_source(&mut v, SOURCE_OPENROUTER);
    Ok(v)
}

/// Motif de repli court et lisible, dérivé du message d'erreur réseau/HTTP (jamais de clé).
fn short_fallback_reason(err: &str) -> String {
    let lower = err.to_lowercase();
    let reason = if lower.contains("délai dépassé") || lower.contains("timeout") {
        "timeout OpenRouter".to_string()
    } else if err.contains("429") {
        "HTTP 429 (quota)".to_string()
    } else if lower.contains("connexion impossible") {
        "réseau OpenRouter injoignable".to_string()
    } else if lower.contains("finish_reason=length") {
        // ALC-310 : contenu vide ET réponse coupée — même motif que le chemin `Ok` d'ALC-306.
        "Réponse tronquée (max_tokens atteint)".to_string()
    } else {
        let head: String = err.chars().take(60).collect();
        head
    };
    reason
}

/// Compose la partition et renvoie `(partition, source utilisée, motif de repli)`.
///
/// `openrouter` + clé présente → appel HTTP ; tout échec (réseau, statut, JSON invalide) ou mode
/// `offline` / clé absente → partition déterministe, avec le motif exact du repli (`fallbackReason`).
fn compose_score(
    base: &Path,
    specialty: &str,
    a: &DeckMeta,
    b: &DeckMeta,
    rules: &[crate::library::MashupRule],
    neighbors: &[crate::library::ArrangementScore],
) -> (serde_json::Value, &'static str, Option<String>) {
    let cfg = read_config(base);
    // ALC-298-8 : `reason` est assigné sur chaque chemin qui retombe sur la partition déterministe.
    let reason: Option<String>;
    if cfg.mode == MODE_OPENROUTER {
        match cfg.api_key.as_deref() {
            Some(key) => {
                let prompt = build_chef_prompt(specialty, a, b, rules, neighbors);
                match generate_with_openrouter(&cfg, key, &prompt) {
                    Ok((raw, finish_reason)) => match finalize_openrouter_payload(
                        &raw,
                        &default_score_title(a, b),
                    ) {
                        Ok(score) => return (score, SOURCE_OPENROUTER, None),
                        Err(detail) => {
                            // ALC-306 : une réponse coupée par la limite de tokens se diagnostique
                            // explicitement (morceaux longs) au lieu d'un « JSON invalide » générique.
                            // ALC-307 : sinon on porte la raison EXACTE + l'extrait nettoyé.
                            let truncated = finish_reason.as_deref() == Some("length");
                            let extrait = snippet(&extract_json_object(&raw), 120);
                            if truncated {
                                eprintln!(
                                    "[chef_llm] réponse tronquée (max_tokens atteint), \
                                     repli déterministe"
                                );
                            } else {
                                eprintln!(
                                    "[chef_llm] sortie OpenRouter refusée ({detail}) — extrait : \
                                     {extrait}"
                                );
                            }
                            reason = Some(if truncated {
                                "Réponse tronquée (max_tokens atteint)".to_string()
                            } else {
                                format!("JSON invalide ({detail}) : {extrait}")
                            });
                        }
                    },
                    Err(e) => {
                        eprintln!(
                            "[chef-orchestre] OpenRouter indisponible, repli déterministe : {e}"
                        );
                        reason = Some(short_fallback_reason(&e));
                    }
                }
            }
            // Clé absente malgré le mode OpenRouter : cas fréquent d'un repli « silencieux ».
            None => reason = Some("clé OpenRouter absente".to_string()),
        }
    } else {
        reason = Some("mode offline".to_string());
    }
    let mut score = build_deterministic_score(specialty, a, b, rules, neighbors);
    instrument_stem_guard(&mut score); // ALC-273 : filet même sur la sortie déterministe.
    tag_source(&mut score, SOURCE_DETERMINISTIC);
    tag_fallback_reason(&mut score, reason.as_deref());
    (score, SOURCE_DETERMINISTIC, reason)
}

/// Génère la partition d'arrangement du Chef d'Orchestre. Retour **inchangé** : la `String` JSON de
/// la partition (qui porte désormais le champ racine `source`).
///
/// Le verrou SQLite est relâché avant l'appel réseau, lui-même exécuté hors du thread IPC.
#[tauri::command]
pub async fn generate_chef_arrangement_score(
    app: tauri::AppHandle,
    deck_a_meta: DeckMeta,
    deck_b_meta: DeckMeta,
) -> Result<String, Error> {
    let base = local_base(&app);
    let specialty = detect_specialty(&deck_a_meta, &deck_b_meta);
    let (rules, neighbors) = {
        let state = app.state::<LibraryState>();
        let conn = state
            .0
            .lock()
            .map_err(|e| Error::Library(format!("Catalogue verrouillé : {e}")))?;
        let rules = crate::library::list_active_rules_conn(&conn, &specialty)?;
        let neighbors = crate::library::find_similar_score_conn(
            &conn,
            &specialty,
            deck_a_meta.bpm,
            deck_b_meta.bpm,
            2,
        )?;
        (rules, neighbors)
    };
    let (score, _source, _reason) = tauri::async_runtime::spawn_blocking(move || {
        compose_score(&base, &specialty, &deck_a_meta, &deck_b_meta, &rules, &neighbors)
    })
    .await
    .map_err(|e| Error::ChefLlm(format!("tâche de génération interrompue : {e}")))?;
    serde_json::to_string(&score).map_err(|e| Error::ChefLlm(format!("sérialisation score : {e}")))
}

// ── Oracle Créatif (Top 5 de duos mashup) ───────────────────────────────────────────────────────
//
// ## Contrat IPC (arguments et champs en camelCase)
//
// `suggest_creative_mashups(reference, candidates)` → [`OracleCreativeResponse`]
// `{ source, model, suggestions[] }` où `source` vaut `openrouter` (modèle) ou
// `deterministic-fallback` (mode `offline`, clé absente, échec réseau, JSON non conforme).
//
// ## Anti-hallucination
//
// Toute sortie du modèle est passée par [`sanitize_oracle_suggestions`] : seuls les `trackId`
// réellement présents dans `candidates` sont conservés, les doublons sont fusionnés (score le plus
// haut), `creativityScore` est borné à `0..=100`, la liste est tronquée à 5. Une liste vide après
// nettoyage déclenche le repli déterministe — sauf si `candidates` est vide, auquel cas la réponse
// est vide (jamais de panic).

/// Nombre maximal de candidats transmis au modèle (entrée tronquée avant tout traitement).
const ORACLE_MAX_CANDIDATES: usize = 30;
/// Nombre maximal de suggestions retournées.
const ORACLE_MAX_SUGGESTIONS: usize = 5;
/// Température de la complétion Oracle (créativité mesurée).
const ORACLE_TEMPERATURE: f64 = 0.45;
/// Timeout de la complétion Oracle.
const ORACLE_TIMEOUT: Duration = Duration::from_secs(60);

/// System prompt **stable** (cache-friendly : aucun identifiant de piste, aucune donnée variable).
const ORACLE_SYSTEM_PROMPT: &str = "Tu es le Directeur Artistique et DJ mashup d'AlcheMix II. \
À partir d'une piste de référence et d'une liste de candidats compatibles (fournie en JSON, chacun \
avec son identifiant `id`), propose jusqu'à 5 duos mashup variés et argumentés. Utilise EXCLUSIVEMENT \
les identifiants `id` présents dans la liste de candidats : n'invente jamais de piste, d'artiste ni \
d'identifiant. Varie les catégories : \"club-safe\" (Valeur sûre Club), \"genre-flip\" (Choc des \
cultures), \"narrative\" (Dialogue / Appel-Réponse), \"wildcard\" (Audace / Pivot). Chaque proposition \
doit expliquer concrètement le geste de mix (clé Camelot, ratio de tempo, rôle des stems) en français. \
Réponds UNIQUEMENT en JSON valide, sans texte hors du JSON, au format exact : \
{\"suggestions\":[{\"trackId\":123,\"category\":\"club-safe\",\"badgeLabel\":\"Valeur sûre Club\",\
\"archetype\":\"Ancrage Club\",\"roleRef\":\"ancrage rythmique\",\"roleCandidate\":\"voix lead\",\
\"pitch\":\"...\",\"creativityScore\":72}]}";

/// Référence de piste transmise à l'Oracle (camelCase sur le fil IPC).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleTrackRef {
    pub id: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub genre: String,
    #[serde(default)]
    pub camelot_key: String,
    #[serde(default)]
    pub bpm: f64,
    #[serde(default)]
    pub duration_sec: u32,
}

/// Candidat compatible déjà scoré par la Librairie (camelCase sur le fil IPC).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleCandidate {
    pub id: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub genre: String,
    #[serde(default)]
    pub camelot_key: String,
    #[serde(default)]
    pub bpm: f64,
    #[serde(default)]
    pub duration_sec: u32,
    /// Score technique de compatibilité (0..=100, fourni par la Librairie).
    #[serde(default)]
    pub technical_score: u32,
    #[serde(default)]
    pub key_label: String,
    #[serde(default)]
    pub tempo_label: String,
    #[serde(default)]
    pub is_validated_duo: bool,
}

/// Une suggestion de duo mashup.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleSuggestion {
    /// Identifiant du **candidat** retenu (jamais la référence).
    pub track_id: i64,
    /// `club-safe` | `genre-flip` | `narrative` | `wildcard`.
    #[serde(default)]
    pub category: String,
    /// Libellé français de la catégorie (`Valeur sûre Club`, …).
    #[serde(default)]
    pub badge_label: String,
    /// Nom de l'archétype de mix (ex. `Ancrage Club`).
    #[serde(default)]
    pub archetype: String,
    /// Rôle de la piste de référence.
    #[serde(default)]
    pub role_ref: String,
    /// Rôle du candidat.
    #[serde(default)]
    pub role_candidate: String,
    /// Argumentaire de mix (français).
    #[serde(default)]
    pub pitch: String,
    /// Score de créativité borné à `0..=100`.
    #[serde(default)]
    pub creativity_score: u32,
}

/// Réponse de l'Oracle Créatif.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleCreativeResponse {
    /// `openrouter` ou `deterministic-fallback`.
    pub source: String,
    /// Modèle configuré (jamais la clé).
    pub model: String,
    pub suggestions: Vec<OracleSuggestion>,
}

/// Répertoire de configuration sans `AppHandle` (même emplacement que `local_base`).
fn local_base_from_env() -> PathBuf {
    std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("AlcheMixII")
}

/// (badge FR, archétype) d'une catégorie de suggestion.
fn oracle_badge(category: &str) -> (&'static str, &'static str) {
    match category {
        "genre-flip" => ("Choc des cultures", "Culture Clash"),
        "narrative" => ("Dialogue / Appel-Réponse", "Duo Narratif"),
        "wildcard" => ("Audace / Pivot", "Pivot Radical"),
        _ => ("Valeur sûre Club", "Ancrage Club"),
    }
}

fn norm_genre(g: &str) -> String {
    g.trim().to_lowercase()
}

/// Vrai si les genres des deux pistes sont réellement différents (ni identiques ni inclus l'un dans
/// l'autre) — base du « choc des cultures ».
fn genre_contrast(reference: &OracleTrackRef, candidate: &OracleCandidate) -> bool {
    let a = norm_genre(&reference.genre);
    let b = norm_genre(&candidate.genre);
    !a.is_empty() && !b.is_empty() && a != b && !a.contains(&b) && !b.contains(&a)
}

/// Ratio de tempo candidat / référence (1.0 si l'un des deux BPM est inconnu).
fn tempo_ratio(reference: &OracleTrackRef, candidate: &OracleCandidate) -> f64 {
    if reference.bpm > 0.0 && candidate.bpm > 0.0 {
        candidate.bpm / reference.bpm
    } else {
        1.0
    }
}

/// Écart minimal du ratio aux pivots classiques ×2, ÷2, ×1.5 (et ×1/1.5).
fn tempo_pivot_distance(ratio: f64) -> f64 {
    [2.0, 0.5, 1.5, 1.0 / 1.5]
        .iter()
        .map(|p| (ratio - p).abs())
        .fold(f64::INFINITY, f64::min)
}

/// Rôles (référence, candidat) dérivés des genres : la piste Hip-Hop/Rap porte la voix, l'autre le
/// groove — heuristique alignée sur `deck_roles`.
fn oracle_roles(reference: &OracleTrackRef, candidate: &OracleCandidate) -> (String, String) {
    let hip = |g: &str| {
        let l = norm_genre(g);
        ["hip", "hop", "rap", "boom", "bap", "trap", "rnb", "r&b"]
            .iter()
            .any(|k| l.contains(k))
    };
    let groove = "ancrage rythmique (drums/bass)".to_string();
    let voice = "voix lead (acapella)".to_string();
    if hip(&reference.genre) && !hip(&candidate.genre) {
        (voice, groove)
    } else if hip(&candidate.genre) && !hip(&reference.genre) {
        (groove, voice)
    } else {
        (groove, voice)
    }
}

/// Score de créativité déterministe (0..=100) : score technique pondéré + bonus de geste de mix.
fn deterministic_creativity(category: &str, candidate: &OracleCandidate, reference: &OracleTrackRef) -> u32 {
    let tech = candidate.technical_score.min(100) as f64;
    let raw = match category {
        "genre-flip" => tech * 0.7 + if genre_contrast(reference, candidate) { 28.0 } else { 10.0 },
        "narrative" => tech * 0.72 + 22.0,
        "wildcard" => tech * 0.5 + 38.0,
        _ => tech,
    };
    (raw.round().clamp(0.0, 100.0)) as u32
}

/// Argumentaire français déterministe (aucune donnée inventée : titre, clé, tempo réels).
fn deterministic_pitch(
    category: &str,
    reference: &OracleTrackRef,
    candidate: &OracleCandidate,
) -> String {
    let key_ref = if reference.camelot_key.is_empty() { "—" } else { reference.camelot_key.as_str() };
    let key_cand = if candidate.camelot_key.is_empty() { "—" } else { candidate.camelot_key.as_str() };
    let ratio = tempo_ratio(reference, candidate);
    let reason = match category {
        "genre-flip" => {
            "Le contraste de genre crée un choc culturel mémorable sans casser la grille rythmique."
        }
        "narrative" => {
            "Le repivot de tempo installe un dialogue appel-réponse entre les deux refrains."
        }
        "wildcard" => {
            "Pari créatif : la divergence de tempo force un pivot audacieux, candidat au moment fort du set."
        }
        _ => "Compatibilité harmonique et tempo immédiatement mixable — valeur sûre en club.",
    };
    format!(
        "« {} » ({key_ref}) × « {} » ({key_cand}) : ratio de tempo ×{ratio:.2}, {}. {reason}",
        reference.title,
        candidate.title,
        candidate.tempo_label
    )
}

/// Construit une suggestion complète à partir d'un candidat et d'une catégorie.
fn oracle_suggestion(
    category: &str,
    reference: &OracleTrackRef,
    candidate: &OracleCandidate,
) -> OracleSuggestion {
    let (badge, archetype) = oracle_badge(category);
    let (role_ref, role_candidate) = oracle_roles(reference, candidate);
    OracleSuggestion {
        track_id: candidate.id,
        category: category.to_string(),
        badge_label: badge.to_string(),
        archetype: archetype.to_string(),
        role_ref,
        role_candidate,
        pitch: deterministic_pitch(category, reference, candidate),
        creativity_score: deterministic_creativity(category, candidate, reference),
    }
}

/// Indice du meilleur candidat non utilisé selon `score` (jamais de panic, NaN → ordre stable).
fn pick_best(
    candidates: &[OracleCandidate],
    used: &[usize],
    score: impl Fn(&OracleCandidate) -> f64,
) -> Option<usize> {
    candidates
        .iter()
        .enumerate()
        .filter(|(i, _)| !used.contains(i))
        .max_by(|(_, a), (_, b)| {
            score(a)
                .partial_cmp(&score(b))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(i, _)| i)
}

/// Ajoute la suggestion du candidat `idx` (s'il existe et n'est pas déjà pris) à `out`.
fn push_oracle_slot(
    out: &mut Vec<OracleSuggestion>,
    used: &mut Vec<usize>,
    category: &str,
    reference: &OracleTrackRef,
    candidates: &[OracleCandidate],
    idx: Option<usize>,
) {
    if let Some(i) = idx {
        if i < candidates.len() && !used.contains(&i) {
            used.push(i);
            out.push(oracle_suggestion(category, reference, &candidates[i]));
        }
    }
}

/// Repli déterministe : jusqu'à 5 candidats diversifiés — meilleur score global, meilleur contraste
/// de genre, meilleur pivot de tempo (×2 / ÷2 / ×1.5), duo déjà validé, puis audace / pivot.
/// Aucun appel réseau, aucune panique ; `candidates` vide → liste vide.
fn build_deterministic_oracle_suggestions(
    reference: &OracleTrackRef,
    candidates: &[OracleCandidate],
) -> Vec<OracleSuggestion> {
    let mut used: Vec<usize> = Vec::new();
    let mut out: Vec<OracleSuggestion> = Vec::new();

    // 1. Valeur sûre Club — meilleur score technique global.
    let best = pick_best(candidates, &used, |c| c.technical_score as f64);
    push_oracle_slot(&mut out, &mut used, "club-safe", reference, candidates, best);

    // 2. Duo déjà validé (Valeur sûre Club, archétype « Duo Déjà Validé »).
    let validated = pick_best(candidates, &used, |c| {
        if c.is_validated_duo {
            c.technical_score as f64 + 1000.0
        } else {
            f64::NEG_INFINITY
        }
    })
    .filter(|i| candidates[*i].is_validated_duo);
    if let Some(i) = validated {
        match out.iter_mut().find(|s| s.track_id == candidates[i].id) {
            Some(existing) => existing.archetype = "Duo Déjà Validé".to_string(),
            None => {
                used.push(i);
                let mut suggestion = oracle_suggestion("club-safe", reference, &candidates[i]);
                suggestion.archetype = "Duo Déjà Validé".to_string();
                out.push(suggestion);
            }
        }
    }

    // 3. Choc des cultures — meilleur score parmi les genres réellement contrastés.
    let contrast = pick_best(candidates, &used, |c| {
        if genre_contrast(reference, c) {
            c.technical_score as f64 + 1000.0
        } else {
            c.technical_score as f64
        }
    })
    .filter(|i| genre_contrast(reference, &candidates[*i]));
    push_oracle_slot(&mut out, &mut used, "genre-flip", reference, candidates, contrast);

    // 4. Dialogue / Appel-Réponse — meilleur pivot de tempo (×2, ÷2, ×1.5).
    let pivot = pick_best(candidates, &used, |c| {
        -(tempo_pivot_distance(tempo_ratio(reference, c)) * 200.0) + c.technical_score as f64 / 10.0
    })
    .filter(|i| tempo_pivot_distance(tempo_ratio(reference, &candidates[*i])) < 0.5);
    push_oracle_slot(&mut out, &mut used, "narrative", reference, candidates, pivot);

    // 5. Audace / Pivot — plus forte divergence de tempo restante.
    let wild = pick_best(candidates, &used, |c| {
        (tempo_ratio(reference, c) - 1.0).abs() * 100.0 + (100.0 - c.technical_score.min(100) as f64)
    });
    push_oracle_slot(&mut out, &mut used, "wildcard", reference, candidates, wild);

    // Complément : meilleurs scores restants, en Valeur sûre Club.
    while out.len() < ORACLE_MAX_SUGGESTIONS {
        let next = pick_best(candidates, &used, |c| c.technical_score as f64);
        match next {
            Some(i) => {
                push_oracle_slot(&mut out, &mut used, "club-safe", reference, candidates, Some(i))
            }
            None => break,
        }
    }

    out.truncate(ORACLE_MAX_SUGGESTIONS);
    out
}

/// Prompt (user) de l'Oracle : référence + candidats sérialisés, consigne de sortie stricte.
fn build_oracle_prompt(reference: &OracleTrackRef, candidates: &[OracleCandidate]) -> String {
    let ref_line = serde_json::to_string(reference).unwrap_or_default();
    let cand_lines = candidates
        .iter()
        .map(|c| serde_json::to_string(c).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "Piste de référence : {ref_line}\n\
         Candidats compatibles ({n} maximum) — un objet JSON par ligne :\n{cand_lines}\n\
         Propose jusqu'à 5 duos (trackId issu de la liste ci-dessus uniquement), catégories variées, \
         avec badgeLabel, archetype, roleRef, roleCandidate, pitch en français et creativityScore 0..100. \
         Réponds en JSON : {{\"suggestions\":[...]}}.",
        n = ORACLE_MAX_SUGGESTIONS
    )
}

/// Appel du modèle pour l'Oracle (température 0.45, sortie JSON forcée).
fn generate_oracle_with_openrouter(
    cfg: &OpenRouterConfig,
    key: &str,
    prompt: &str,
) -> Result<String, String> {
    let body = serde_json::json!({
        "model": cfg.model,
        "messages": [
            { "role": "system", "content": ORACLE_SYSTEM_PROMPT },
            { "role": "user", "content": prompt }
        ],
        "temperature": ORACLE_TEMPERATURE,
        "response_format": { "type": "json_object" }
    });
    match openrouter_post(key, &body, ORACLE_TIMEOUT) {
        Err(message) => Err(message),
        Ok((status, text)) => {
            if !(200..=299).contains(&status) {
                let (_, message) = classify_status(status, &text, &cfg.model);
                return Err(message);
            }
            extract_completion(&text).ok_or_else(|| {
                "Réponse OpenRouter sans contenu exploitable (choices vide)".to_string()
            })
        }
    }
}

/// Nettoyage anti-hallucination d'une sortie modèle : seuls les `trackId` connus de `candidates`
/// sont conservés, doublons fusionnés (score le plus haut), `creativityScore` borné à `0..=100`,
/// liste triée par score décroissant puis tronquée à 5. `None` si la sortie est inexploitable ou
/// vide après filtrage.
fn sanitize_oracle_suggestions(raw: &str, candidates: &[OracleCandidate]) -> Option<Vec<OracleSuggestion>> {
    let json = extract_json_object(raw);
    let value: serde_json::Value = serde_json::from_str(&json).ok()?;
    let list = value.get("suggestions")?.as_array()?;
    let mut out: Vec<OracleSuggestion> = Vec::new();
    for item in list {
        let Ok(suggestion) = serde_json::from_value::<OracleSuggestion>(item.clone()) else {
            continue; // entrée malformée ignorée, jamais d'échec global
        };
        if !candidates.iter().any(|c| c.id == suggestion.track_id) {
            continue; // identifiant inventé : rejeté
        }
        let mut suggestion = suggestion;
        suggestion.creativity_score = suggestion.creativity_score.min(100);
        match out.iter_mut().find(|x| x.track_id == suggestion.track_id) {
            Some(existing) => {
                if suggestion.creativity_score > existing.creativity_score {
                    *existing = suggestion;
                }
            }
            None => out.push(suggestion),
        }
    }
    out.sort_by(|a, b| b.creativity_score.cmp(&a.creativity_score));
    out.truncate(ORACLE_MAX_SUGGESTIONS);
    (!out.is_empty()).then_some(out)
}

/// Compose la réponse de l'Oracle et renvoie `(source, suggestions)`.
///
/// `openrouter` + clé → appel HTTP ; tout échec (réseau, statut, JSON invalide, filtrage vide) ou
/// mode `offline` / clé absente → repli déterministe. `candidates` vide → réponse vide, sans panic.
fn compose_oracle_suggestions(
    base: &Path,
    reference: &OracleTrackRef,
    candidates: &[OracleCandidate],
) -> (String, Vec<OracleSuggestion>) {
    let trimmed: Vec<OracleCandidate> = candidates
        .iter()
        .take(ORACLE_MAX_CANDIDATES)
        .cloned()
        .collect();
    if trimmed.is_empty() {
        return (SOURCE_DETERMINISTIC.to_string(), Vec::new());
    }
    let cfg = read_config(base);
    if cfg.mode == MODE_OPENROUTER {
        if let Some(key) = cfg.api_key.as_deref() {
            let prompt = build_oracle_prompt(reference, &trimmed);
            match generate_oracle_with_openrouter(&cfg, key, &prompt) {
                Ok(raw) => match sanitize_oracle_suggestions(&raw, &trimmed) {
                    Some(suggestions) => return (SOURCE_OPENROUTER.to_string(), suggestions),
                    None => eprintln!(
                        "[oracle-créatif] réponse OpenRouter non conforme (aucun trackId connu), \
                         repli déterministe"
                    ),
                },
                Err(e) => eprintln!(
                    "[oracle-créatif] OpenRouter indisponible, repli déterministe : {e}"
                ),
            }
        }
    }
    (
        SOURCE_DETERMINISTIC.to_string(),
        build_deterministic_oracle_suggestions(reference, &trimmed),
    )
}

/// Oracle Créatif : Top 5 argumenté de duos mashup depuis les candidats compatibles.
///
/// L'appel réseau est exécuté hors du thread IPC ; aucune erreur bloquante (repli déterministe).
#[tauri::command]
pub async fn suggest_creative_mashups(
    reference: OracleTrackRef,
    candidates: Vec<OracleCandidate>,
) -> Result<OracleCreativeResponse, Error> {
    let base = local_base_from_env();
    let model = read_config(&base).model;
    let (source, suggestions) = tauri::async_runtime::spawn_blocking(move || {
        compose_oracle_suggestions(&base, &reference, &candidates)
    })
    .await
    .map_err(|e| Error::ChefLlm(format!("tâche Oracle interrompue : {e}")))?;
    Ok(OracleCreativeResponse {
        source,
        model,
        suggestions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    /// Répertoire de travail unique par test (les tests s'exécutent en parallèle).
    fn temp_base() -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("alchemix_chef_{}_{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const TEST_KEY: &str = "sk-or-v1-0123456789abcdef0123456789abcdef01a1b2";

    // ── Configuration : persistance, masquage, tolérance ────────────────────────────────────────

    #[test]
    fn config_roundtrip_persists_camel_case_json() {
        let base = temp_base();
        let cfg = OpenRouterConfig {
            api_key: Some(TEST_KEY.to_string()),
            model: DEFAULT_MODEL.to_string(),
            mode: MODE_OFFLINE.to_string(),
        };
        write_config(&base, &cfg).unwrap();
        assert!(config_path(&base).exists());
        assert!(
            !base.join(format!("{CONFIG_FILENAME}.tmp")).exists(),
            "le .tmp doit être renommé"
        );

        let raw = std::fs::read_to_string(config_path(&base)).unwrap();
        assert!(raw.contains("\"apiKey\""), "persistance camelCase : {raw}");
        assert!(raw.contains("\"model\"") && raw.contains("\"mode\""));

        assert_eq!(read_config(&base), cfg);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn default_config_is_deepseek_v4_flash_openrouter() {
        let base = temp_base();
        let cfg = read_config(&base); // fichier absent → défauts, pas de panic
        assert_eq!(cfg.model, "deepseek/deepseek-v4.1-flash");
        assert_eq!(cfg.mode, MODE_OPENROUTER);
        assert!(cfg.api_key.is_none());
        assert!(!cfg.is_configured());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn corrupted_config_falls_back_to_defaults_without_panic() {
        let base = temp_base();
        std::fs::write(config_path(&base), b"{ ceci n'est pas du json ").unwrap();
        let cfg = read_config(&base);
        assert_eq!(cfg.model, DEFAULT_MODEL);
        assert_eq!(cfg.mode, MODE_OPENROUTER);
        assert!(cfg.api_key.is_none());

        // Mode inconnu → openrouter ; modèle vide → défaut ; clé blanche → None.
        std::fs::write(
            config_path(&base),
            br#"{"model":"","mode":"matrix","apiKey":"  "}"#,
        )
        .unwrap();
        let cfg = read_config(&base);
        assert_eq!(cfg.model, DEFAULT_MODEL);
        assert_eq!(cfg.mode, MODE_OPENROUTER);
        assert!(cfg.api_key.is_none());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn save_with_none_or_empty_key_keeps_existing_key() {
        let base = temp_base();
        let first = apply_save(
            &OpenRouterConfig::default(),
            Some(TEST_KEY.into()),
            DEFAULT_MODEL,
            MODE_OPENROUTER,
        )
        .unwrap();
        write_config(&base, &first).unwrap();

        // api_key = None → clé existante conservée.
        let existing = read_config(&base);
        let kept = apply_save(&existing, None, "openai/gpt-4o-mini", MODE_OFFLINE).unwrap();
        assert_eq!(kept.api_key.as_deref(), Some(TEST_KEY));
        assert_eq!(kept.model, "openai/gpt-4o-mini");
        assert_eq!(kept.mode, MODE_OFFLINE);
        write_config(&base, &kept).unwrap();

        // api_key vide → clé existante conservée aussi.
        let existing = read_config(&base);
        let kept2 = apply_save(&existing, Some("   ".into()), DEFAULT_MODEL, MODE_OPENROUTER).unwrap();
        assert_eq!(kept2.api_key.as_deref(), Some(TEST_KEY));

        // Clé réellement fournie → remplacée.
        let other = "sk-or-v1-fffffffffffffffffffffffffffffffffff";
        let replaced = apply_save(&existing, Some(other.into()), DEFAULT_MODEL, MODE_OPENROUTER).unwrap();
        assert_eq!(replaced.api_key.as_deref(), Some(other));
        assert_ne!(replaced.api_key.as_deref(), Some(TEST_KEY));

        // Mode invalide → refus explicite (aucune écriture).
        assert!(apply_save(&existing, None, DEFAULT_MODEL, "cloud").is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn key_hint_masks_key_and_never_leaks_it() {
        let cfg = OpenRouterConfig {
            api_key: Some(TEST_KEY.to_string()),
            model: DEFAULT_MODEL.to_string(),
            mode: MODE_OPENROUTER.to_string(),
        };
        let view = config_view(&cfg);
        let hint = view.key_hint.clone().expect("indice attendu");
        assert_eq!(hint, "sk-or...a1b2", "masque type sk-or-...a1b2 : {hint}");
        assert!(!hint.contains(TEST_KEY));
        assert!(view.configured);

        let json = serde_json::to_string(&view).unwrap();
        assert!(!json.contains(TEST_KEY), "la clé ne doit jamais sortir par l'IPC : {json}");
        assert!(json.contains("\"keyHint\"") && json.contains("\"configured\""));
        assert!(!json.contains("\"apiKey\""), "aucun champ apiKey dans la vue IPC : {json}");

        // Clé courte → entièrement masquée.
        assert_eq!(mask_key("sk-or-1").as_deref(), Some("••••"));
        assert_eq!(mask_key(""), None);
        // Sans clé → keyHint null, configured false.
        let empty = config_view(&OpenRouterConfig::default());
        assert_eq!(empty.key_hint, None);
        assert!(!empty.configured);
    }

    // ── Repli déterministe et indicateur de source ─────────────────────────────────────────────

    #[test]
    fn fallback_when_mode_offline_has_explicit_source() {
        let base = temp_base();
        write_config(
            &base,
            &OpenRouterConfig {
                api_key: Some(TEST_KEY.into()),
                model: DEFAULT_MODEL.to_string(),
                mode: MODE_OFFLINE.to_string(),
            },
        )
        .unwrap();
        // Mode offline : aucun appel réseau même avec une clé présente.
        let (score, source, reason) =
            compose_score(&base, "ost-vocal", &DeckMeta::default(), &DeckMeta::default(), &[], &[]);
        assert_eq!(source, SOURCE_DETERMINISTIC);
        assert_eq!(score["source"].as_str(), Some("deterministic-fallback"));
        assert!(validate_arrangement_json(&score.to_string()), "le repli doit rester valide");
        assert!(!score.to_string().contains(TEST_KEY), "aucune clé dans la partition");
        // ALC-298-8 : le motif du repli est explicite dans la partition.
        assert_eq!(reason.as_deref(), Some("mode offline"));
        assert_eq!(score["fallbackReason"].as_str(), Some("mode offline"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn fallback_when_no_key_configured() {
        let base = temp_base(); // aucune config → ni clé ni réseau
        let (score, source, reason) =
            compose_score(&base, "ost-vocal", &DeckMeta::default(), &DeckMeta::default(), &[], &[]);
        assert_eq!(source, SOURCE_DETERMINISTIC);
        assert_eq!(score["source"].as_str(), Some("deterministic-fallback"));
        assert!(validate_arrangement_json(&score.to_string()));
        // ALC-298-8 : clé absente → motif explicite, plus de repli muet.
        assert_eq!(reason.as_deref(), Some("clé OpenRouter absente"));
        let _ = std::fs::remove_dir_all(&base);
    }

    // ── ALC-311 : repères structurels (firstVocalBarB / peakBarA / peakBarB) & règles 8-10 ─────

    fn energy_block(start: u32, drums: u8, bass: u8, other: u8, vocals: u8) -> BarEnergyBlock {
        BarEnergyBlock {
            bar_start: start,
            bar_end: start + 7,
            drums,
            bass,
            other,
            vocals,
            tag: "bloc-test".to_string(),
        }
    }

    #[test]
    fn structural_markers_report_first_vocal_and_peaks() {
        // A instrumentale (OST) : intro calme, puis pic instrumental au bloc 25 (aucune voix).
        let map_a = vec![
            energy_block(1, 40, 20, 60, 0),
            energy_block(9, 50, 30, 70, 0),
            energy_block(25, 90, 85, 80, 0),
            energy_block(41, 60, 40, 50, 0),
        ];
        // B chantée : silence, voix au bloc 17, refrain chanté au bloc 33 (fort ET chanté).
        let map_b = vec![
            energy_block(1, 30, 20, 40, 0),
            energy_block(9, 40, 25, 45, 5),
            energy_block(17, 55, 40, 60, 60),
            energy_block(33, 85, 80, 75, 70),
        ];

        assert_eq!(first_vocal_bar(&map_b), 17, "première voix de B (seuil 25)");
        assert_eq!(first_vocal_bar(&map_a), 0, "aucune voix sur A → 0");
        assert_eq!(peak_bar(&map_a), 25, "pic instrumental de A (≥ 70 d'énergie)");
        assert_eq!(
            peak_bar(&map_b),
            33,
            "refrain chanté privilégié (bloc 17 fort ? non : 51 d'énergie instrumentale)"
        );
        assert_eq!(peak_bar(&[]), 0, "carte vide → 0");

        // Repli : carte sans bloc « fort » → bloc le plus énergique ; tout à zéro → 0.
        let faible = vec![energy_block(1, 10, 10, 10, 0), energy_block(9, 40, 40, 30, 0)];
        assert_eq!(peak_bar(&faible), 9);
        assert_eq!(peak_bar(&[energy_block(1, 0, 0, 0, 0)]), 0);
        // Un bloc fort mais SANS voix n'est retenu que faute de refrain chanté.
        assert_eq!(peak_bar(&[energy_block(1, 80, 80, 80, 0)]), 1);
    }

    #[test]
    fn chef_prompt_injects_structural_markers_and_system_rules() {
        let a = DeckMeta {
            bpm: 128.0,
            camelot_key: Some("11B".into()),
            bar_energy_map: vec![energy_block(1, 40, 20, 60, 0), energy_block(25, 90, 85, 80, 0)],
            ..DeckMeta::default()
        };
        let b = DeckMeta {
            bpm: 96.0,
            camelot_key: Some("11B".into()),
            bar_energy_map: vec![
                energy_block(1, 30, 20, 40, 0),
                energy_block(17, 55, 40, 60, 60),
                energy_block(33, 85, 80, 75, 70),
            ],
            ..DeckMeta::default()
        };
        let prompt = build_chef_prompt("ost-vocal", &a, &b, &[], &[]);
        assert!(prompt.contains("firstVocalBarB=17"), "{prompt}");
        assert!(prompt.contains("peakBarA=25"), "{prompt}");
        assert!(prompt.contains("peakBarB=33"), "{prompt}");
        assert!(prompt.contains("harmonicAlert=\"compatible\""), "{prompt}");
        assert!(prompt.contains("entryBar <= 17"), "consigne d'accroche dans le payload");

        // Les règles 8 à 10 vivent dans le prompt SYSTÈME, statique (prompt caching).
        assert!(SYSTEM_PROMPT.contains("8. Accroche rapide"), "règle 8 présente");
        assert!(SYSTEM_PROMPT.contains("9. Tissage hybride"), "règle 9 présente");
        assert!(SYSTEM_PROMPT.contains("Drum Swap"), "règle 10 présente");
        assert!(
            SYSTEM_PROMPT.contains("jamais `drums` sur A et B simultanément"),
            "interdiction absolue du double drums"
        );
        assert!(
            SYSTEM_PROMPT.contains("jamais `bass` sur A et B simultanément"),
            "interdiction absolue de la double basse"
        );
        assert!(SYSTEM_PROMPT.contains("280"), "HPF de tissage B.other (règle 9)");
        let fin_brute = format!("{}{}", char::from(34), char::from(35));
        assert!(
            !SYSTEM_PROMPT.contains(&fin_brute),
            "aucune séquence ne doit terminer la chaîne brute SYSTEM_PROMPT"
        );
    }

    // ── ALC-310 : extraction tolérante & relance sans response_format / reasoning ──────────────

    #[test]
    fn extract_openrouter_text_handles_string_blocks_and_reasoning() {
        // 1. `content` chaîne standard.
        let s1 = r#"{"choices":[{"message":{"role":"assistant","content":"{\"version\":\"1.0\"}"},"finish_reason":"stop"}]}"#;
        assert_eq!(
            extract_openrouter_text(s1).as_deref(),
            Some("{\"version\":\"1.0\"}")
        );
        // 2. `content` en blocs `[{"type":"text","text":…}]` → concaténation.
        let s2 = r#"{"choices":[{"message":{"content":[{"type":"text","text":"{\"a\":"},{"type":"text","text":"1}"}]}}]}"#;
        assert_eq!(extract_openrouter_text(s2).as_deref(), Some("{\"a\":1}"));
        // 3. `content: null` avec la partition dans `reasoning_content`.
        let s3 = r#"{"choices":[{"message":{"content":null,"reasoning_content":"analyse … {\"version\":\"1.0\",\"timeline\":[{\"bar\":1}]} fin"}}]}"#;
        assert_eq!(
            extract_openrouter_text(s3).as_deref(),
            Some("{\"version\":\"1.0\",\"timeline\":[{\"bar\":1}]}")
        );
        // La clé `reasoning` est acceptée aussi, et un brouillon sans `timeline` est ignoré.
        let s4 = r#"{"choices":[{"message":{"content":"","reasoning":"brouillon {\"note\":\"sans partition\"} puis {\"title\":\"t\",\"timeline\":[]}"}}]}"#;
        assert_eq!(
            extract_openrouter_text(s4).as_deref(),
            Some("{\"title\":\"t\",\"timeline\":[]}")
        );
        // 4. `content` vide et aucun JSON exploitable ailleurs → None (déclenche la relance).
        assert_eq!(extract_openrouter_text(r#"{"choices":[{"message":{"content":""}}]}"#), None);
        assert_eq!(extract_openrouter_text(r#"{"choices":[{"message":{"content":"   "}}]}"#), None);
        assert_eq!(
            extract_openrouter_text(r#"{"choices":[{"message":{"content":null,"reasoning_content":"aucun objet ici"}}]}"#),
            None
        );
        assert_eq!(extract_openrouter_text(r#"{"choices":[]}"#), None);
        assert_eq!(extract_openrouter_text("pas du json"), None);

        // Compatibilité : l'ancien nom rend le même service (l'Oracle Créatif l'utilise aussi).
        assert_eq!(extract_completion(s1), extract_openrouter_text(s1));
    }

    #[test]
    fn message_keys_and_fallback_reason_cover_the_empty_content_case() {
        let body = r#"{"choices":[{"message":{"role":"assistant","content":null,"reasoning_content":"x"}}]}"#;
        assert_eq!(
            message_keys_of_first_choice(body),
            vec!["content".to_string(), "reasoning_content".to_string(), "role".to_string()],
            "clés triées, pour un diagnostic lisible"
        );
        assert!(message_keys_of_first_choice("{}").is_empty());
        assert!(message_keys_of_first_choice("pas du json").is_empty());

        // Contenu vide + réponse coupée → même motif court que le chemin `Ok` d'ALC-306.
        assert_eq!(
            short_fallback_reason("Réponse sans contenu exploitable (finish_reason=length)"),
            "Réponse tronquée (max_tokens atteint)"
        );
        // Sinon le motif porte bien le finish_reason (≤ 60 caractères conservés).
        let stop = short_fallback_reason("Réponse sans contenu exploitable (finish_reason=stop)");
        assert!(stop.contains("finish_reason=stop"), "{stop}");
    }

    #[test]
    fn plain_body_drops_response_format_and_reasoning() {
        let cfg = OpenRouterConfig {
            api_key: None,
            model: "deepseek/deepseek-v4.1-flash".to_string(),
            mode: MODE_OPENROUTER.to_string(),
        };
        let plain = chef_request_body_plain(&cfg, "Télémétrie de relance");
        assert_eq!(plain["max_tokens"].as_u64(), Some(6000), "plafond conservé");
        assert!(
            plain.get("response_format").is_none(),
            "la relance abandonne le mode JSON forcé (soupçonné de vider `content`)"
        );
        assert!(plain.get("reasoning").is_none(), "la relance ne demande aucun raisonnement");
        assert_eq!(plain["temperature"].as_f64(), Some(CHEF_TEMPERATURE));
        assert_eq!(plain["model"].as_str(), Some("deepseek/deepseek-v4.1-flash"));
        assert_eq!(plain["messages"][1]["content"].as_str(), Some("Télémétrie de relance"));
        assert_eq!(plain["messages"][0]["content"].as_str(), Some(SYSTEM_PROMPT));
    }

    // ── ALC-306 : plafond de tokens, diagnostic de troncature, prompt compact ──────────────────
    // ── ALC-308 : raisonnement borné (`effort: low`) et compteurs `usage` sur troncature ───────

    #[test]
    fn completion_usage_summary_reports_truncation_counters() {
        let body = r#"{"choices":[{"finish_reason":"length"}],"usage":{"prompt_tokens":1200,"completion_tokens":6000,"reasoning_tokens":5400}}"#;
        let summary = completion_usage_summary(body);
        assert!(summary.contains("prompt=1200"), "{summary}");
        assert!(summary.contains("completion=6000"), "{summary}");
        assert!(
            summary.contains("reasoning=5400"),
            "le budget de raisonnement doit être visible dans le diagnostic : {summary}"
        );
        // Compteur absent → `?` (jamais d'erreur) ; corps illisible ou sans `usage` → chaîne vide.
        assert!(completion_usage_summary(r#"{"usage":{"completion_tokens":9}}"#).contains("reasoning=?"));
        assert_eq!(completion_usage_summary("pas du json"), "");
        assert_eq!(completion_usage_summary("{}"), "");
    }

    // ── ALC-309 : normalisation des métadonnées de la sortie DeepSeek V4.1 ─────────────────────

    #[test]
    fn metadata_are_normalized_when_deepseek_omits_version() {
        // Sortie réelle du modèle : ni `version`, ni `title`, ni `action` sur les repères.
        let raw = r#"{"archetype":"club-vocal","timeline":[
            {"bar":1,"deckA":["drums","bass","other"],"deckB":[],"crossfader":0.5},
            {"bar":9,"deckA":["drums","bass","other"],"deckB":["vocals"],"crossfader":0.7}
        ]}"#;
        let v = finalize_openrouter_payload(raw, "Mashup 11B × 10B")
            .expect("partition sans « version » acceptée après normalisation (pas de repli)");
        assert_eq!(v["version"].as_str(), Some("1.0"), "version posée par la normalisation");
        assert_eq!(v["title"].as_str(), Some("Mashup 11B × 10B"));
        assert_eq!(v["timeline"][0]["action"].as_str(), Some("STEMS"));
        assert_eq!(v["timeline"][1]["action"].as_str(), Some("STEMS"));
        assert_eq!(v["source"].as_str(), Some("openrouter"));

        // `1.0` numérique, `1` numérique, `"1"` en chaîne : même version, type différent.
        for raw in [
            r#"{"version":1.0,"title":"t","timeline":[{"bar":1,"deckA":["other"],"deckB":[]}]}"#,
            r#"{"version":1,"title":"t","timeline":[{"bar":1,"deckA":["other"],"deckB":[]}]}"#,
            r#"{"version":"1","title":"t","timeline":[{"bar":1,"deckA":["other"],"deckB":[]}]}"#,
        ] {
            let v = finalize_openrouter_payload(raw, "Titre par défaut")
                .unwrap_or_else(|e| panic!("{raw} : {e}"));
            assert_eq!(v["version"].as_str(), Some("1.0"), "{raw}");
            assert_eq!(v["title"].as_str(), Some("t"), "titre fourni conservé : {raw}");
            assert_eq!(v["timeline"][0]["action"].as_str(), Some("STEMS"), "{raw}");
        }

        // `version: null` + `title` vide, puis `version` valide mais `title` absent.
        for raw in [
            r#"{"version":null,"title":"","timeline":[{"bar":1,"deckA":["other"],"deckB":[]}]}"#,
            r#"{"version":"1.0","timeline":[{"bar":1,"deckA":["other"],"deckB":[]}]}"#,
        ] {
            let v = finalize_openrouter_payload(raw, "Titre par défaut")
                .unwrap_or_else(|e| panic!("{raw} : {e}"));
            assert_eq!(v["version"].as_str(), Some("1.0"), "{raw}");
            assert_eq!(
                v["title"].as_str(),
                Some("Titre par défaut"),
                "titre vide, nul ou absent remplacé : {raw}"
            );
            assert_eq!(v["timeline"][0]["action"].as_str(), Some("STEMS"), "{raw}");
        }

        // Une version franchement différente reste refusée : la normalisation ne masque pas « 2.0 ».
        let v2 = finalize_openrouter_payload(
            r#"{"version":"2.0","title":"t","timeline":[{"bar":1,"deckA":["other"],"deckB":[]}]}"#,
            "t",
        );
        assert!(v2.is_err(), "version 2.0 explicitement rejetée");

        // Titre par défaut dérivé du duo : clés Camelot si présentes, sinon BPM arrondis.
        let a = DeckMeta { bpm: 128.0, camelot_key: Some("11B".into()), ..DeckMeta::default() };
        let b = DeckMeta { bpm: 124.0, camelot_key: Some("10B".into()), ..DeckMeta::default() };
        assert_eq!(default_score_title(&a, &b), "Mashup 11B × 10B");
        assert_eq!(
            default_score_title(&DeckMeta::default(), &DeckMeta::default()),
            "Mashup 0 × 0 BPM"
        );
    }

    #[test]
    fn chef_request_body_carries_max_tokens_and_system_prompt() {
        let cfg = OpenRouterConfig {
            api_key: None,
            model: "deepseek/deepseek-v4.1-flash".to_string(),
            mode: MODE_OPENROUTER.to_string(),
        };
        let body = chef_request_body(&cfg, "Télémétrie de test");
        assert_eq!(
            body["max_tokens"].as_u64(),
            Some(6000),
            "ALC-308 : plafond explicite relevé (le budget partait en raisonnement interne)"
        );
        assert_eq!(CHEF_MAX_TOKENS, 6000);
        assert_eq!(
            body["reasoning"]["enabled"].as_bool(),
            Some(false),
            "ALC-310 : raisonnement DÉSACTIVÉ (le couple response_format + effort low faisait revenir un content vide)"
        );
        assert_eq!(CHEF_REASONING_ENABLED, false);
        assert_eq!(body["response_format"]["type"].as_str(), Some("json_object"));
        assert_eq!(body["model"].as_str(), Some("deepseek/deepseek-v4.1-flash"));
        assert_eq!(body["messages"][0]["role"].as_str(), Some("system"));
        assert_eq!(
            body["messages"][0]["content"].as_str(),
            Some(SYSTEM_PROMPT),
            "le prompt système reste la constante statique (prompt caching)"
        );
        assert!(body["messages"][1]["content"]
            .as_str()
            .unwrap_or_default()
            .contains("Télémétrie de test"));
        // Le prompt système rappelle la compacité exigée pour ne jamais tronquer le JSON.
        assert!(SYSTEM_PROMPT.contains("6 et 12 chapitres"));
        assert!(SYSTEM_PROMPT.contains("40 caractères maximum"));
    }

    #[test]
    fn finish_reason_detects_truncation() {
        let truncated = r#"{"choices":[{"message":{"content":"{\"a\":"},"finish_reason":"length"}]}"#;
        assert_eq!(completion_finish_reason(truncated).as_deref(), Some("length"));

        let stopped = r#"{"choices":[{"message":{"content":"{}"},"finish_reason":"stop"}]}"#;
        assert_eq!(completion_finish_reason(stopped).as_deref(), Some("stop"));

        // Réponse sans champ, sans choix, ou corps illisible : aucun diagnostic, jamais de panique.
        assert_eq!(completion_finish_reason(r#"{"choices":[{"message":{}}]}"#), None);
        assert_eq!(completion_finish_reason(r#"{"choices":[]}"#), None);
        assert_eq!(completion_finish_reason("pas du json"), None);
    }

    // ── ALC-303 : alerte harmonique Camelot & mesures utiles du duo ─────────────────────────────

    #[test]
    fn harmonic_alert_flags_clash_and_accepts_neighbours() {
        // Écart de 10 sur la roue, même mode → clash.
        assert_eq!(harmonic_alert(Some("11B"), Some("1B")), "clash_risk");
        // ±1 quinte, même mode → compatible (avec bouclage 12 ↔ 1).
        assert_eq!(harmonic_alert(Some("11B"), Some("10B")), "compatible");
        assert_eq!(harmonic_alert(Some("11B"), Some("12B")), "compatible");
        // Même numéro, mode relatif majeur/mineur → compatible.
        assert_eq!(harmonic_alert(Some("11B"), Some("11A")), "compatible");
        // Même clé → compatible ; 2 quintes sans lien de relatif → clash.
        assert_eq!(harmonic_alert(Some("11B"), Some("11B")), "compatible");
        assert_eq!(harmonic_alert(Some("11B"), Some("9B")), "clash_risk");
        assert_eq!(harmonic_alert(Some("8A"), Some("10B")), "clash_risk");
        // Clé absente / illisible : jamais bloquant (le modèle garde la main).
        assert_eq!(harmonic_alert(None, Some("9B")), "compatible");
        assert_eq!(harmonic_alert(Some("—"), None), "compatible");
        assert_eq!(harmonic_alert(Some("13B"), Some("9B")), "compatible");
    }

    #[test]
    fn total_bars_reads_last_block_of_both_energy_maps() {
        let mut a = DeckMeta { bpm: 128.0, ..DeckMeta::default() };
        let mut b = DeckMeta { bpm: 96.0, ..DeckMeta::default() };
        assert_eq!(total_bars_of(&a, &b), 0, "sans carte énergétique → 0");
        a.bar_energy_map = vec![
            BarEnergyBlock { bar_start: 1, bar_end: 8, drums: 40, bass: 30, other: 50, vocals: 0, tag: "intro-calme".into() },
            BarEnergyBlock { bar_start: 9, bar_end: 16, drums: 70, bass: 60, other: 80, vocals: 0, tag: "groove-inst".into() },
        ];
        b.bar_energy_map = vec![
            BarEnergyBlock { bar_start: 1, bar_end: 8, drums: 0, bass: 0, other: 0, vocals: 65, tag: "vocal-nu".into() },
            BarEnergyBlock { bar_start: 9, bar_end: 24, drums: 20, bass: 20, other: 30, vocals: 75, tag: "couplet-vocal".into() },
        ];
        assert_eq!(total_bars_of(&a, &b), 24, "la plus longue couverture l'emporte");
    }

    #[test]
    fn chef_prompt_names_total_bars_and_harmonic_alert() {
        let a = DeckMeta { bpm: 128.0, camelot_key: Some("11B".into()), ..DeckMeta::default() };
        let b = DeckMeta { bpm: 96.0, camelot_key: Some("1B".into()), ..DeckMeta::default() };
        let prompt = build_chef_prompt("ost-vocal", &a, &b, &[], &[]);
        assert!(prompt.contains("totalBars=0"), "le payload doit nommer totalBars");
        assert!(
            prompt.contains("harmonicAlert=\"clash_risk\""),
            "le payload doit porter l'alerte harmonique : {prompt}"
        );
    }

    // ── ALC-298-8 : clôtures Markdown, filtres tolérants, motif de repli ──────────────────────────

    #[test]
    fn openrouter_payload_survives_markdown_fences_and_bad_filters() {
        let raw = "Voici la partition demandée :\n```json\n\
                   {\"version\":\"1.0\",\"title\":\"Test\",\"archetype\":\"Ancrage Club\",\
                   \"filterA\":null,\"filterB\":{\"type\":\"hpf\"},\
                   \"timeline\":[{\"bar\":1,\"deckA\":[\"other\"],\"deckB\":[\"vocals\"]}]}\n```\nBonne écoute.";
        let v = finalize_openrouter_payload(raw, "Titre de test")
            .expect("clôtures Markdown et filtres bancals ne doivent plus faire perdre la partition");
        assert_eq!(v["source"].as_str(), Some("openrouter"));
        // Filtres non critiques ramenés à un bypass neutre au lieu de tout rejeter.
        assert_eq!(v["filterA"]["type"].as_str(), Some("none"));
        assert_eq!(v["filterB"]["type"].as_str(), Some("none"));
        // Tout archétype non vide est conservé tel quel.
        assert_eq!(v["archetype"].as_str(), Some("Ancrage Club"));
        assert!(validate_arrangement_json(&v.to_string()));
    }

    #[test]
    fn openrouter_payload_left_without_filters_stays_valid() {
        let raw = r#"{"version":"1.0","title":"Sans filtres","timeline":[{"bar":1,"deckA":["other"],"deckB":["vocals"]}]}"#;
        let v = finalize_openrouter_payload(raw, "Titre de test").expect("partition sans filtres valide");
        assert!(v.get("filterA").is_none(), "un filtre absent reste absent");
        assert!(v.get("filterB").is_none());
    }

    #[test]
    fn fenced_json_only_payload_is_recovered() {
        // Cas extrême : la clôture et le JSON sur la même ligne.
        let raw = "```json{\"version\":\"1.0\",\"title\":\"Ligne unique\",\"timeline\":[{\"bar\":1,\"deckA\":[\"other\"],\"deckB\":[\"vocals\"]}]}```";
        let v = finalize_openrouter_payload(raw, "Titre de test").expect("clôtures collées au JSON");
        assert_eq!(v["title"].as_str(), Some("Ligne unique"));
    }

    #[test]
    fn fallback_reason_is_absent_when_openrouter_succeeds() {
        let mut score = serde_json::json!({"version":"1.0","title":"x","timeline":[]});
        tag_fallback_reason(&mut score, None);
        assert!(score.get("fallbackReason").is_none());

        // Court-circuit d'un message d'erreur réseau en motif lisible.
        assert_eq!(short_fallback_reason("Réseau injoignable : délai dépassé"), "timeout OpenRouter");
        assert_eq!(short_fallback_reason("HTTP 429 quota"), "HTTP 429 (quota)");
    }

    #[test]
    fn openrouter_payload_is_guarded_and_tagged() {
        // Sortie modèle : other manquant sur la platine instrumentale + clôture Markdown.
        let raw = "```json\n{\"version\":\"1.0\",\"title\":\"IA\",\"deckA\":{\"role\":\"ost-instrumental\"},\
                   \"deckB\":{\"role\":\"vocal\"},\"timeline\":[{\"bar\":1,\"deckA\":[\"drums\"],\"deckB\":[]},\
                   {\"bar\":9,\"deckA\":[\"drums\",\"bass\"],\"deckB\":[\"vocals\"]}]}\n```";
        let score = finalize_openrouter_payload(raw, "Titre de test").expect("sortie valide après extraction");
        assert_eq!(score["source"].as_str(), Some(SOURCE_OPENROUTER));
        for cue in score["timeline"].as_array().unwrap() {
            assert!(
                cue["deckA"].as_array().unwrap().iter().any(|s| s == "other"),
                "other doit être réparé sur la platine instrumentale : {cue}"
            );
        }
    }

    #[test]
    fn invalid_model_output_is_rejected_for_fallback() {
        assert!(finalize_openrouter_payload("désolé, je ne peux pas", "Titre de test").is_err());
        assert!(finalize_openrouter_payload(
            "{\"version\":\"2.0\",\"title\":\"x\",\"timeline\":[]}",
            "Titre de test"
        )
        .is_err());
        let descending = r#"{"version":"1.0","title":"x","timeline":[{"bar":9,"deckA":["other"],"deckB":[]},{"bar":1,"deckA":["other"],"deckB":[]}]}"#;
        assert!(finalize_openrouter_payload(descending, "Titre de test").is_err(), "arc non structuré refusé");
    }

    #[test]
    fn completion_and_status_parsing() {
        let ok_body = r#"{"choices":[{"message":{"role":"assistant","content":"{\"version\":\"1.0\"}"}}]}"#;
        assert_eq!(extract_completion(ok_body).as_deref(), Some("{\"version\":\"1.0\"}"));
        assert_eq!(extract_completion("{}"), None);

        assert_eq!(classify_status(200, "{}", DEFAULT_MODEL).0, "ok");
        assert_eq!(classify_status(401, "{}", "m").0, "invalid_key");
        assert_eq!(classify_status(404, "{}", "m").0, "unknown_model");
        assert_eq!(
            classify_status(400, "{\"error\":{\"message\":\"model not found\"}}", "m").0,
            "unknown_model"
        );
        assert_eq!(classify_status(429, "{}", "m").0, "rate_limited");
        let (_, msg) =
            classify_status(401, "{\"error\":{\"message\":\"No auth credentials found\"}}", "m");
        assert!(msg.contains("No auth credentials found"));
        assert!(msg.starts_with("Clé API OpenRouter refusée"));
    }

    // ── Partitions d'amorçage : validation + garde-fous ────────────────────────────────────────

    #[test]
    fn alc283_bootstrap_archetypes_validate_arrangement_json() {
        const BOOT: &str = include_str!("../resources/bootstrap_scores.json");
        let arr: serde_json::Value = serde_json::from_str(BOOT).expect("bootstrap_scores.json lisible");
        let items = arr.as_array().expect("doit être une liste de partitions");
        for sp in ["genre-flip-rock-hiphop", "funk80s-electro-house"] {
            let item = items
                .iter()
                .find(|v| v.get("specialty").and_then(|s| s.as_str()) == Some(sp))
                .unwrap_or_else(|| panic!("partition d'amorçage {sp} absente"));
            let score = item.get("score").cloned().unwrap_or_default();
            assert!(validate_arrangement_json(&score.to_string()), "{sp} : validation attendue");
            assert_eq!(score["version"].as_str(), Some("1.0"));
            assert_eq!(score["eq"]["duckTarget"].as_str(), Some("A.other"));
        }
    }

    #[test]
    fn alc284_bootstrap_freestyle80s_progressive_house_validates() {
        const BOOT: &str = include_str!("../resources/bootstrap_scores.json");
        let arr: serde_json::Value = serde_json::from_str(BOOT).expect("bootstrap_scores.json lisible");
        let items = arr.as_array().expect("liste de partitions");
        let item = items
            .iter()
            .find(|v| v.get("specialty").and_then(|s| s.as_str()) == Some("freestyle80s-progressive-house"))
            .expect("partition freestyle80s-progressive-house absente");
        let score = item.get("score").cloned().unwrap_or_default();
        assert!(validate_arrangement_json(&score.to_string()));
        assert_eq!(score["masterBpm"].as_f64(), Some(128.0));
        assert_eq!(score["deckB"]["entryBar"].as_i64(), Some(25));
        assert_eq!(score["eq"]["duckFreqHz"].as_i64(), Some(2000));
        let timeline = score["timeline"].as_array().expect("timeline non vide");
        assert_eq!(timeline.len(), 7);
        assert_eq!(timeline[1]["bar"], 25);
        assert_eq!(timeline[1]["deckA"][0].as_str(), Some("other"));
        assert_eq!(timeline[3]["bar"], 63);
        assert_eq!(timeline[3]["deckB"].as_array().map(|a| a.is_empty()), Some(true));
        assert_eq!(timeline[6]["bar"], 113);
    }

    #[test]
    fn alc285_bootstrap_indiepop_nudisco_retime_validates() {
        const BOOT: &str = include_str!("../resources/bootstrap_scores.json");
        let arr: serde_json::Value = serde_json::from_str(BOOT).expect("bootstrap_scores.json lisible");
        let items = arr.as_array().expect("liste de partitions");
        let item = items
            .iter()
            .find(|v| v.get("specialty").and_then(|s| s.as_str()) == Some("indiepop-nudisco-retime"))
            .expect("partition indiepop-nudisco-retime absente");
        let score = item.get("score").cloned().unwrap_or_default();
        assert!(validate_arrangement_json(&score.to_string()));
        assert_eq!(score["masterBpm"].as_f64(), Some(120.0));
        assert_eq!(score["deckB"]["entryBar"].as_i64(), Some(5));
        assert_eq!(score["eq"]["duckFreqHz"].as_i64(), Some(1900));
        assert_eq!(score["eq"]["duckGainDb"].as_f64(), Some(-3.0));
        let timeline = score["timeline"].as_array().expect("timeline non vide");
        assert_eq!(timeline.len(), 7);
        assert_eq!(timeline[0]["bar"], 1);
        assert_eq!(timeline[3]["bar"], 28);
        assert_eq!(timeline[3]["deckB"].as_array().map(|a| a.is_empty()), Some(true));
        assert_eq!(timeline[6]["bar"], 85);
    }

    #[test]
    fn alc286_bootstrap_disco70s_vocal_counterpoint_validates() {
        const BOOT: &str = include_str!("../resources/bootstrap_scores.json");
        let arr: serde_json::Value = serde_json::from_str(BOOT).expect("bootstrap_scores.json lisible");
        let items = arr.as_array().expect("liste de partitions");
        let item = items
            .iter()
            .find(|v| v.get("specialty").and_then(|s| s.as_str()) == Some("disco70s-vocal-counterpoint"))
            .expect("partition disco70s-vocal-counterpoint absente");
        let score = item.get("score").cloned().unwrap_or_default();
        assert!(validate_arrangement_json(&score.to_string()));
        assert_eq!(score["masterBpm"].as_f64(), Some(117.0));
        assert_eq!(score["deckB"]["entryBar"].as_i64(), Some(9));
        assert_eq!(score["eq"]["duckFreqHz"].as_i64(), Some(1950));
        let timeline = score["timeline"].as_array().expect("timeline non vide");
        assert_eq!(timeline.len(), 7);
        assert_eq!(timeline[2]["bar"], 49);
        assert_eq!(timeline[2]["deckB"].as_array().map(|a| a.is_empty()), Some(true));
        assert_eq!(timeline[5]["bar"], 73);
        let a73 = timeline[5]["deckA"].as_array().map(|a| a.iter().any(|s| s == "vocals"));
        assert_eq!(a73, Some(true), "À M73 le deckA doit porter le hook vocal (contrepoint)");
        assert_eq!(timeline[6]["bar"], 97);
    }

    #[test]
    fn alc287_bootstrap_megamix_poprock_vocal_relay_validates() {
        const BOOT: &str = include_str!("../resources/bootstrap_scores.json");
        let arr: serde_json::Value = serde_json::from_str(BOOT).expect("bootstrap_scores.json lisible");
        let items = arr.as_array().expect("liste de partitions");
        let item = items
            .iter()
            .find(|v| v.get("specialty").and_then(|s| s.as_str()) == Some("megamix-poprock-vocal-relay"))
            .expect("partition megamix-poprock-vocal-relay absente");
        let score = item.get("score").cloned().unwrap_or_default();
        assert!(validate_arrangement_json(&score.to_string()));
        assert_eq!(score["masterBpm"].as_f64(), Some(105.0));
        assert_eq!(score["deckB"]["entryBar"].as_i64(), Some(1));
        assert_eq!(score["eq"]["duckFreqHz"].as_i64(), Some(2050));
        let timeline = score["timeline"].as_array().expect("timeline non vide");
        assert_eq!(timeline.len(), 8);
        assert_eq!(timeline[0]["bar"], 1);
        assert_eq!(timeline[0]["deckA"].as_array().map(|a| a.is_empty()), Some(true));
        assert_eq!(timeline[5]["bar"], 71);
        assert_eq!(timeline[5]["deckB"].as_array().map(|a| a.is_empty()), Some(true));
        assert_eq!(timeline[6]["bar"], 87);
        let a87 = timeline[6]["deckA"].as_array().map(|a| a.iter().any(|s| s == "vocals"));
        assert_eq!(a87, Some(true), "À M87 le deckA doit porter le hook vocal (appel-réponse)");
        assert_eq!(timeline[7]["bar"], 103);
    }

    #[test]
    fn alc288_bootstrap_hiphop90s_funk80s_call_response_validates() {
        const BOOT: &str = include_str!("../resources/bootstrap_scores.json");
        let arr: serde_json::Value = serde_json::from_str(BOOT).expect("bootstrap_scores.json lisible");
        let items = arr.as_array().expect("liste de partitions");
        let item = items
            .iter()
            .find(|v| v.get("specialty").and_then(|s| s.as_str()) == Some("hiphop90s-funk80s-call-response"))
            .expect("partition hiphop90s-funk80s-call-response absente");
        let score = item.get("score").cloned().unwrap_or_default();
        assert!(validate_arrangement_json(&score.to_string()));
        assert_eq!(score["masterBpm"].as_f64(), Some(108.0));
        assert_eq!(score["deckB"]["entryBar"].as_i64(), Some(9));
        assert_eq!(score["eq"]["duckFreqHz"].as_i64(), Some(2000));
        let timeline = score["timeline"].as_array().expect("timeline non vide");
        assert_eq!(timeline.len(), 6);
        assert_eq!(timeline[1]["bar"], 9);
        let a9 = timeline[1]["deckA"].as_array().map(|a| a.iter().any(|s| s == "vocals"));
        assert_eq!(a9, Some(true), "À M9 le deckA doit porter le chant (appel-réponse)");
        assert!(timeline[1]["deckB"].as_array().map(|a| a.iter().any(|s| s == "vocals")).unwrap_or(false));
        assert_eq!(timeline[2]["bar"], 25);
        assert_eq!(timeline[2]["deckB"].as_array().map(|a| a.is_empty()), Some(true));
        assert_eq!(timeline[5]["bar"], 81);
        assert!(timeline[5]["deckB"].as_array().map(|a| a.iter().any(|s| s == "vocals")).unwrap_or(false));
    }

    #[test]
    fn alc289_bootstrap_poprock80s_funk80s_movie_duet_validates() {
        const BOOT: &str = include_str!("../resources/bootstrap_scores.json");
        let arr: serde_json::Value = serde_json::from_str(BOOT).expect("bootstrap_scores.json lisible");
        let items = arr.as_array().expect("liste de partitions");
        let item = items
            .iter()
            .find(|v| v.get("specialty").and_then(|s| s.as_str()) == Some("poprock80s-funk80s-movie-duet"))
            .expect("partition poprock80s-funk80s-movie-duet absente");
        let score = item.get("score").cloned().unwrap_or_default();
        assert!(validate_arrangement_json(&score.to_string()));
        assert_eq!(score["masterBpm"].as_f64(), Some(120.0));
        assert_eq!(score["deckB"]["entryBar"].as_i64(), Some(9));
        assert_eq!(score["eq"]["duckFreqHz"].as_i64(), Some(1900));
        let timeline = score["timeline"].as_array().expect("timeline non vide");
        assert_eq!(timeline.len(), 7);
        assert_eq!(timeline[0]["bar"], 1);
        assert!(timeline[0]["deckA"].as_array().map(|a| a.iter().any(|s| s == "vocals")).unwrap_or(false));
        assert_eq!(timeline[3]["bar"], 33);
        assert!(timeline[3]["deckB"].as_array().map(|a| a.iter().any(|s| s == "vocals")).unwrap_or(false));
        assert_eq!(timeline[4]["bar"], 65);
        assert!(timeline[4]["deckB"].as_array().map(|a| a.iter().any(|s| s == "other")).unwrap_or(false));
        assert_eq!(timeline[5]["bar"], 81);
        assert_eq!(timeline[6]["bar"], 105);
    }

    #[test]
    fn deterministic_arc_keeps_other_on_instrumental() {
        // ALC-273 : la platine instrumentale conserve `other` à CHAQUE repère.
        // ALC-307 : l'arc générique est désormais réparti sur TOUTE la portée utile (plancher 64)
        // → 7 chapitres (intro, couplet 1, refrain 1, break, couplet 2, climax, outro), plus figé à M41.
        let a = DeckMeta::default();
        let b = DeckMeta::default();
        let score = build_deterministic_score("ost-vocal", &a, &b, &[], &[]);
        let tl = score.get("timeline").and_then(|t| t.as_array()).unwrap();
        let bars: Vec<i64> = tl
            .iter()
            .map(|c| c.get("bar").and_then(|x| x.as_i64()).unwrap())
            .collect();
        assert_eq!(
            bars,
            vec![1, 8, 16, 28, 40, 52, 60],
            "arc 7 chapitres réparti sur la portée utile de 64 mesures"
        );
        for cue in tl {
            let da = cue.get("deckA").and_then(|d| d.as_array()).unwrap();
            assert!(
                da.iter().any(|s| s.as_str() == Some("other")),
                "deckA doit conserver other à la barre {} — {da:?}",
                cue.get("bar").map(|b| b.to_string()).unwrap_or_default()
            );
        }
        let eq = score.get("eq").unwrap();
        assert_eq!(eq.get("duckTarget").and_then(|v| v.as_str()), Some("A.other"));
    }

    // ── ALC-307 : blindage du parsing DeepSeek V4.1 ──────────────────────────────────────────────

    #[test]
    fn strip_think_blocks_removes_reasoning_before_json() {
        // ALC-307 : les balises sont composées à l'exécution (mêmes pièces que la fonction) — le
        // test reste lisible et indépendant de tout littéral ambigu dans la source.
        let o = format!("{}{}{}", '<', "think", '>');
        let c = format!("{}{}{}", '<', "/think", '>');

        // Bloc mono-ligne : contenu retiré, ce qui précède conservé.
        assert_eq!(strip_think_blocks(&format!("a{o}brouillon{c}")), "a");
        // Bloc multi-lignes, texte conservé après la fermeture.
        assert_eq!(
            strip_think_blocks(&format!("avant  {o}raison\nsur 2 lignes{c}  après")),
            "avant    après"
        );
        // Deux blocs successifs : seul le raisonnement disparaît.
        assert_eq!(strip_think_blocks(&format!("{o}1{c}garde {o}2{c}fin")), "garde fin");
        // Bloc ouvert non refermé (réponse coupée) : tout ce qui suit est jeté.
        assert_eq!(strip_think_blocks(&format!("avant {o}raison sans fin")), "avant ");
        // Aucune balise : chaîne rendue telle quelle.
        assert_eq!(strip_think_blocks("pas de bloc"), "pas de bloc");

        // Le JSON est récupéré même entouré d'un raisonnement, d'un préambule et d'une clôture Markdown.
        let raw = format!(
            "Je réfléchis…\n{o}{{\"brouillon\": true}}\n étape 2{c}\n```json\n{{\"version\":\"1.0\"}}\n```\nVoilà."
        );
        assert_eq!(extract_json_object(&raw), "{\"version\":\"1.0\"}");
    }

    #[test]
    fn finalize_tolerates_optional_fields_and_float_bars() {
        // ALC-307 : champs optionnels absents (archetype, creativeConcept, eq, notes, sourceStartBar),
        // filterA/filterB à `null`, et `bar` flottant (1.0) — tout doit passer après normalisation.
        let raw = r#"{"version":"1.0","title":"Démo","timeline":[
            {"bar":1.0,"deckA":["other","drums"],"deckB":[],"filterA":null},
            {"bar":9.2,"deckA":["other"],"deckB":["vocals"],"filterB":""}
        ]}"#;
        let v = finalize_openrouter_payload(raw, "Titre de test").expect("tolérance des champs optionnels");
        assert_eq!(v["timeline"][0]["bar"].as_u64(), Some(1), "1.0 → 1");
        assert_eq!(v["timeline"][1]["bar"].as_u64(), Some(9), "9.2 → 9 (arrondi, ≥ 1)");
        assert_eq!(v["timeline"][0]["filterA"]["type"].as_str(), Some("none"));
        assert_eq!(v["timeline"][1]["filterB"]["type"].as_str(), Some("none"));
        assert_eq!(v["source"].as_str(), Some("openrouter"));
        assert!(validate_arrangement_json(&v.to_string()));
    }

    #[test]
    fn validation_detail_names_the_exact_failure() {
        let missing_title = serde_json::json!({"version": "1.0", "timeline": [{"bar": 1}]});
        let detail = validate_arrangement_value(&missing_title).unwrap_err();
        assert!(detail.contains("title"), "{detail}");

        let bad_version = serde_json::json!({"version": "2.0", "title": "t", "timeline": [{"bar": 1}]});
        assert!(validate_arrangement_value(&bad_version).unwrap_err().contains("version"));

        let zero_bar = serde_json::json!({
            "version": "1.0", "title": "t",
            "timeline": [{"bar": 0, "deckA": ["other"], "deckB": []}]
        });
        assert!(validate_arrangement_value(&zero_bar).unwrap_err().contains("bar"));

        let unknown_stem = serde_json::json!({
            "version": "1.0", "title": "t",
            "timeline": [{"bar": 1, "deckA": ["guitare"], "deckB": []}]
        });
        assert!(validate_arrangement_value(&unknown_stem).unwrap_err().contains("deckA"));

        // Et le rapport de `finalize` porte l'erreur serde exacte + l'extrait nettoyé.
        let broken = finalize_openrouter_payload("préambule { pas du json } fin", "Titre de test").unwrap_err();
        assert!(broken.contains("serde_json"), "{broken}");
        assert_eq!(snippet("a\n b\tc", 120), "a b c");
    }

    #[test]
    fn generic_arc_spreads_over_target_mashup_bars() {
        // Carte énergétique couvrant 128 mesures → l'arc doit aller jusqu'au bout, plus s'arrêter à M41.
        let block = |start: u32, end: u32| BarEnergyBlock {
            bar_start: start, bar_end: end, drums: 60, bass: 50, other: 70, vocals: 20,
            tag: "groove-inst".to_string(),
        };
        let a = DeckMeta {
            bpm: 128.0,
            camelot_key: Some("11B".into()),
            bar_energy_map: vec![block(1, 8), block(9, 120), block(121, 128)],
            ..DeckMeta::default()
        };
        assert_eq!(target_mashup_bars(&a, &DeckMeta::default()), 128);
        assert!(target_mashup_bars(&DeckMeta::default(), &DeckMeta::default()) >= 64, "plancher 64");

        let bars = generic_arc_bars(128);
        assert_eq!(bars, [1, 12, 36, 60, 80, 104, 120], "7 chapitres multiples de 4 mesures");
        assert!(bars[6] + 8 >= 128, "l'outro tient dans les 8 dernières mesures ({}..128)", bars[6]);

        let score = build_deterministic_score("ost-vocal", &a, &DeckMeta::default(), &[], &[]);
        let tl = score["timeline"].as_array().unwrap();
        assert_eq!(tl.len(), 7, "intro + 5 sections + outro");
        assert_eq!(tl.last().unwrap()["bar"].as_u64(), Some(120));
        // L'entrée vocale annoncée suit l'arc réel (couplet 1), plus un 9 figé.
        assert_eq!(score["deckB"]["entryBar"].as_u64(), Some(12));
        assert!(validate_arrangement_json(&score.to_string()));
    }

    #[test]
    fn guard_repairs_missing_other_on_instrumental() {
        // ALC-273 : un JSON généré qui coupe `other` sur la platine instrumentale est réparé.
        let mut v = serde_json::json!({
            "version": "1.0",
            "title": "t",
            "deckA": { "role": "ost-instrumental", "startBar": 1 },
            "deckB": { "role": "vocal", "entryBar": 9 },
            "timeline": [
                { "bar": 9, "deckA": ["drums","bass"], "deckB": ["vocals"] },
                { "bar": 25, "deckA": ["drums","bass","other"], "deckB": ["vocals","bass"] }
            ]
        });
        instrument_stem_guard(&mut v);
        let tl = v.get("timeline").and_then(|t| t.as_array()).unwrap();
        for cue in tl {
            let da = cue.get("deckA").and_then(|d| d.as_array()).unwrap();
            assert!(
                da.iter().any(|s| s.as_str() == Some("other")),
                "after guard deckA doit contenir other — {da:?}"
            );
        }
    }

    #[test]
    fn guard_targets_deck_b_when_deck_a_sings() {
        // ALC-273 : si la platine A porte la voix, la platine instrumentale est B → `other` garanti.
        let mut v = serde_json::json!({
            "version": "1.0",
            "title": "t",
            "deckA": { "role": "vocal" },
            "deckB": { "role": "instrumental" },
            "timeline": [{ "bar": 1, "deckA": ["vocals"], "deckB": ["drums"] }]
        });
        instrument_stem_guard(&mut v);
        assert!(v["timeline"][0]["deckB"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s == "other"));
    }

    // ── Oracle Créatif : anti-hallucination, repli déterministe, réponse vide ──────────────────

    fn oracle_ref() -> OracleTrackRef {
        OracleTrackRef {
            id: 1,
            title: "Reference Hit".into(),
            artist: "Ref Artist".into(),
            genre: "Pop".into(),
            camelot_key: "8B".into(),
            bpm: 120.0,
            duration_sec: 210,
        }
    }

    fn oracle_candidate(
        id: i64,
        genre: &str,
        bpm: f64,
        technical_score: u32,
        is_validated_duo: bool,
    ) -> OracleCandidate {
        OracleCandidate {
            id,
            title: format!("Candidate {id}"),
            artist: format!("Artist {id}"),
            genre: genre.into(),
            camelot_key: "8A".into(),
            bpm,
            duration_sec: 200,
            technical_score,
            key_label: "8A — A min".into(),
            tempo_label: format!("{bpm:.0} BPM"),
            is_validated_duo,
        }
    }

    fn oracle_candidates() -> Vec<OracleCandidate> {
        vec![
            oracle_candidate(21, "Pop", 120.0, 88, false),
            oracle_candidate(22, "Hip-Hop", 118.0, 74, true),
            oracle_candidate(23, "Disco", 60.0, 61, false),
            oracle_candidate(24, "Techno", 180.0, 55, false),
            oracle_candidate(25, "Pop", 121.0, 40, false),
        ]
    }

    #[test]
    fn oracle_rejects_invented_track_ids_dedupes_and_clamps_score() {
        let candidates = oracle_candidates();
        // Sortie modèle : un identifiant inventé (999), un doublon (21 ×2), un score hors bornes.
        let raw = r#"{"suggestions":[
            {"trackId":999,"category":"club-safe","badgeLabel":"Valeur sûre Club","archetype":"Ancrage Club","roleRef":"a","roleCandidate":"b","pitch":"inventé","creativityScore":80},
            {"trackId":21,"category":"club-safe","badgeLabel":"Valeur sûre Club","archetype":"Ancrage Club","roleRef":"a","roleCandidate":"b","pitch":"bas","creativityScore":40},
            {"trackId":21,"category":"genre-flip","badgeLabel":"Choc des cultures","archetype":"Culture Clash","roleRef":"a","roleCandidate":"b","pitch":"haut","creativityScore":900},
            {"trackId":22,"category":"narrative","badgeLabel":"Dialogue / Appel-Réponse","archetype":"Duo Narratif","roleRef":"a","roleCandidate":"b","pitch":"ok","creativityScore":55},
            {"trackId":23,"category":"wildcard","badgeLabel":"Audace / Pivot","archetype":"Pivot Radical","roleRef":"a","roleCandidate":"b","pitch":"ok","creativityScore":11}
        ]}"#;
        let out = sanitize_oracle_suggestions(raw, &candidates).expect("des suggestions valides restent");
        assert!(out.iter().all(|s| s.track_id != 999), "trackId inventé rejeté : {out:?}");
        assert_eq!(out.iter().filter(|s| s.track_id == 21).count(), 1, "déduplication : {out:?}");
        let kept = out.iter().find(|s| s.track_id == 21).unwrap();
        assert_eq!(kept.pitch, "haut", "le doublon au score le plus haut est conservé");
        assert_eq!(kept.creativity_score, 100, "creativityScore borné à 100");
        assert!(out.len() <= ORACLE_MAX_SUGGESTIONS);
        assert_eq!(out[0].track_id, 21, "tri par score décroissant");

        // Que des identifiants inventés → sortie inexploitable → repli.
        let invented = r#"{"suggestions":[{"trackId":4242,"category":"club-safe","creativityScore":90}]}"#;
        assert!(sanitize_oracle_suggestions(invented, &candidates).is_none());
        // JSON invalide / contenu non JSON → repli.
        assert!(sanitize_oracle_suggestions("désolé, je ne peux pas", &candidates).is_none());
        assert!(sanitize_oracle_suggestions("{\"suggestions\":[]}", &candidates).is_none());
    }

    #[test]
    fn oracle_deterministic_fallback_is_diversified_and_bounded() {
        let candidates = oracle_candidates();
        let out = build_deterministic_oracle_suggestions(&oracle_ref(), &candidates);
        assert!(!out.is_empty() && out.len() <= ORACLE_MAX_SUGGESTIONS, "5 max : {out:?}");

        let mut ids: Vec<i64> = out.iter().map(|s| s.track_id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), out.len(), "aucun doublon : {out:?}");
        assert!(ids.iter().all(|id| candidates.iter().any(|c| c.id == *id)), "ids réels uniquement");

        let categories: Vec<&str> = out.iter().map(|s| s.category.as_str()).collect();
        for expected in ["club-safe", "genre-flip", "narrative", "wildcard"] {
            assert!(categories.contains(&expected), "catégorie {expected} absente : {categories:?}");
        }
        for s in &out {
            assert!(s.creativity_score <= 100, "score borné : {s:?}");
            assert!(!s.pitch.is_empty() && s.pitch.contains("ratio de tempo"), "argumentaire : {s:?}");
            assert!(!s.badge_label.is_empty() && !s.role_ref.is_empty() && !s.role_candidate.is_empty());
        }
        // Duo déjà validé (id 22) présent et étiqueté.
        let validated = out.iter().find(|s| s.track_id == 22).expect("duo validé proposé");
        assert_eq!(validated.archetype, "Duo Déjà Validé");

        // Un seul candidat → une seule suggestion, aucune panique.
        let solo = build_deterministic_oracle_suggestions(&oracle_ref(), &candidates[..1]);
        assert_eq!(solo.len(), 1);
        assert!(build_deterministic_oracle_suggestions(&oracle_ref(), &[]).is_empty());
    }

    #[test]
    fn oracle_offline_mode_uses_deterministic_fallback_without_network() {
        let base = temp_base();
        write_config(
            &base,
            &OpenRouterConfig {
                api_key: Some(TEST_KEY.into()),
                model: DEFAULT_MODEL.to_string(),
                mode: MODE_OFFLINE.to_string(),
            },
        )
        .unwrap();
        let (source, suggestions) = compose_oracle_suggestions(&base, &oracle_ref(), &oracle_candidates());
        assert_eq!(source, SOURCE_DETERMINISTIC);
        assert!(!suggestions.is_empty());
        assert!(!suggestions.iter().any(|s| s.pitch.contains(TEST_KEY)));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn oracle_empty_candidates_yield_empty_response_without_panic() {
        let base = temp_base(); // ni clé ni réseau
        let (source, suggestions) = compose_oracle_suggestions(&base, &oracle_ref(), &[]);
        assert_eq!(source, SOURCE_DETERMINISTIC);
        assert!(suggestions.is_empty());

        let response = OracleCreativeResponse {
            source,
            model: DEFAULT_MODEL.to_string(),
            suggestions,
        };
        let json = serde_json::to_string(&response).unwrap();
        assert!(json.contains("\"source\"") && json.contains("\"suggestions\":[]"), "{json}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn oracle_payload_is_camel_case_and_never_leaks_key() {
        let candidates = oracle_candidates();
        let (source, suggestions) = compose_oracle_suggestions(&temp_base(), &oracle_ref(), &candidates);
        let response = OracleCreativeResponse {
            source,
            model: DEFAULT_MODEL.to_string(),
            suggestions,
        };
        let json = serde_json::to_string(&response).unwrap();
        for field in [
            "\"trackId\"",
            "\"category\"",
            "\"badgeLabel\"",
            "\"archetype\"",
            "\"roleRef\"",
            "\"roleCandidate\"",
            "\"pitch\"",
            "\"creativityScore\"",
            "\"source\"",
            "\"model\"",
        ] {
            assert!(json.contains(field), "champ camelCase absent : {field} — {json}");
        }
        assert!(!json.contains("\"track_id\"") && !json.contains("\"creativity_score\""), "{json}");
        assert!(!json.contains(TEST_KEY), "aucune clé dans la réponse : {json}");

        // Entrée IPC : camelCase → struct.
        let parsed: OracleCandidate = serde_json::from_str(
            r#"{"id":5,"title":"t","artist":"a","genre":"g","camelotKey":"8A","bpm":128.5,
                "durationSec":201,"technicalScore":77,"keyLabel":"8A","tempoLabel":"128 BPM",
                "isValidatedDuo":true}"#,
        )
        .unwrap();
        assert_eq!(parsed.camelot_key, "8A");
        assert_eq!(parsed.duration_sec, 201);
        assert_eq!(parsed.technical_score, 77);
        assert!(parsed.is_validated_duo);
    }

    // ── ALC-298 : désérialiseur tolérant des niveaux d'énergie (flottant → u8 borné) ────────────

    #[test]
    fn bar_energy_block_clamps_floating_point_levels() {
        // Le frontend envoyait un flottant (`2.18276`) pour un champ `u8` → la commande
        // `generate_chef_arrangement_score` échouait avec « expected u8 ». Un flottant doit
        // désormais être arrondi puis borné, sans erreur.
        let block: BarEnergyBlock = serde_json::from_str(
            r#"{"barStart":1,"barEnd":8,"drums":2.18276,"bass":100.0,"other":-3.5,"vocals":42.4,"tag":"intro-calme"}"#,
        )
        .expect("un niveau flottant ne doit plus faire échouer la désérialisation");

        assert_eq!(block.drums, 2);
        assert_eq!(block.bass, 100);
        assert_eq!(block.other, 0);
        assert_eq!(block.vocals, 42);
        assert_eq!(block.bar_start, 1);
        assert_eq!(block.bar_end, 8);

        // Les entiers JSON restent acceptés (rétrocompatibilité) et sont bornés à 100.
        let integers: BarEnergyBlock = serde_json::from_str(
            r#"{"barStart":9,"barEnd":16,"drums":80,"bass":255,"other":70,"vocals":0,"tag":"climax"}"#,
        )
        .unwrap();
        assert_eq!(integers.drums, 80);
        assert_eq!(integers.bass, 100);

        // Un DeckMeta complet portant des flottants se désérialise sans échec (chemin IPC réel).
        let deck: DeckMeta = serde_json::from_str(
            r#"{"bpm":120.0,"barEnergyMap":[{"barStart":1,"barEnd":8,"drums":2.18276,"bass":70.6,"other":90.2,"vocals":0.4,"tag":"intro-calme"}]}"#,
        )
        .expect("DeckMeta avec barEnergyMap flottant");
        assert_eq!(deck.bar_energy_map[0].drums, 2);
        assert_eq!(deck.bar_energy_map[0].bass, 71);
        assert_eq!(deck.bar_energy_map[0].other, 90);
        assert_eq!(deck.bar_energy_map[0].vocals, 0);
    }

    // ── Grimoire DJ : DeckMeta / barEnergyMap, bornage des filtres, partition déterministe ──────

    #[test]
    fn deck_meta_deserializes_with_and_without_bar_energy_map() {
        // Sans le champ → rétrocompatibilité serde (vecteur vide, pas d'erreur).
        let without: DeckMeta = serde_json::from_str(
            r#"{"bpm":128.0,"camelotKey":"8A","genre":"Pop","vocalActivityRatio":0.4,"drumsEnergy":0.7}"#,
        )
        .unwrap();
        assert!(without.bar_energy_map.is_empty());
        assert_eq!(without.bpm, 128.0);
        assert_eq!(without.camelot_key.as_deref(), Some("8A"));

        // Avec le champ complet (camelCase) → désérialisé bloc par bloc.
        let with: DeckMeta = serde_json::from_str(
            r#"{"bpm":120.0,"barEnergyMap":[
                {"barStart":1,"barEnd":8,"drums":80,"bass":70,"other":90,"vocals":0,"tag":"intro-calme"},
                {"barStart":9,"barEnd":16,"drums":95,"bass":90,"other":60,"vocals":85,"tag":"climax"}
            ]}"#,
        )
        .unwrap();
        assert_eq!(with.bar_energy_map.len(), 2);
        let first = &with.bar_energy_map[0];
        assert_eq!(first.bar_start, 1);
        assert_eq!(first.bar_end, 8);
        assert_eq!(first.drums, 80);
        assert_eq!(first.bass, 70);
        assert_eq!(first.other, 90);
        assert_eq!(first.vocals, 0);
        assert_eq!(first.tag, "intro-calme");
        assert_eq!(with.bar_energy_map[1].tag, "climax");

        // Sérialisation camelCase (barEnergyMap / barStart / barEnd).
        let json = serde_json::to_string(&with).unwrap();
        assert!(
            json.contains("\"barEnergyMap\"") && json.contains("\"barStart\"") && json.contains("\"barEnd\""),
            "{json}"
        );
    }

    #[test]
    fn validate_arrangement_json_bounds_filters() {
        let cue = |filter_a: &str| {
            format!(
                r#"{{"version":"1.0","title":"t","timeline":[{{"bar":1,"deckA":["drums","bass","other"],"deckB":[],"filterA":{filter_a}}}]}}"#
            )
        };
        // hpf puis lpf valides.
        assert!(validate_arrangement_json(&cue(r#"{"type":"hpf","freqHz":500.0,"rampBeats":2.0}"#)));
        assert!(validate_arrangement_json(&cue(r#"{"type":"lpf","freqHz":1200.0,"rampBeats":8.0}"#)));
        // type none = bypass neutre accepté.
        assert!(validate_arrangement_json(&cue(r#"{"type":"none"}"#)));
        // freqHz hors plage (0 et 99999) → refusé.
        assert!(!validate_arrangement_json(&cue(r#"{"type":"hpf","freqHz":0.0,"rampBeats":2.0}"#)));
        assert!(!validate_arrangement_json(&cue(r#"{"type":"lpf","freqHz":99999.0,"rampBeats":2.0}"#)));
        // rampBeats hors plage (0 et 99) → refusé.
        assert!(!validate_arrangement_json(&cue(r#"{"type":"hpf","freqHz":500.0,"rampBeats":0.0}"#)));
        assert!(!validate_arrangement_json(&cue(r#"{"type":"lpf","freqHz":1200.0,"rampBeats":99.0}"#)));
        // type inconnu → refusé.
        assert!(!validate_arrangement_json(&cue(r#"{"type":"bandpass","freqHz":500.0,"rampBeats":2.0}"#)));

        // Partition SANS filtres → reste valide.
        let no_filter =
            r#"{"version":"1.0","title":"t","timeline":[{"bar":1,"deckA":["drums","bass","other"],"deckB":[]}]}"#;
        assert!(validate_arrangement_json(no_filter));

        // filterB au niveau racine : borné accepté, hors plage refusé.
        let root_ok = r#"{"version":"1.0","title":"t","filterB":{"type":"lpf","freqHz":1000.0,"rampBeats":4.0},"timeline":[{"bar":1,"deckA":["other"],"deckB":[]}]}"#;
        assert!(validate_arrangement_json(root_ok));
        let root_bad = r#"{"version":"1.0","title":"t","filterB":{"type":"lpf","freqHz":10.0,"rampBeats":4.0},"timeline":[{"bar":1,"deckA":["other"],"deckB":[]}]}"#;
        assert!(!validate_arrangement_json(root_bad));
    }

    #[test]
    fn deterministic_score_has_archetype_concept_and_filtered_transition() {
        let score =
            build_deterministic_score("ost-vocal", &DeckMeta::default(), &DeckMeta::default(), &[], &[]);
        assert_eq!(score["archetype"].as_str(), Some("ost-vocal"));
        let concept = score["creativeConcept"].as_str().expect("creativeConcept présent");
        assert!(concept.contains("Intro") && concept.contains("climax"), "{concept}");
        // Au moins une transition filtrée propre (hpf/lpf) dans la timeline.
        let tl = score["timeline"].as_array().unwrap();
        let filtered = tl.iter().any(|c| {
            ["filterA", "filterB"].iter().any(|k| {
                c.get(k)
                    .and_then(|f| f.get("type"))
                    .and_then(|t| t.as_str())
                    .map(|t| t == "hpf" || t == "lpf")
                    .unwrap_or(false)
            })
        });
        assert!(filtered, "au moins une transition filtrée attendue : {tl:?}");
        // La partition déterministe reste valide (filtres bornés inclus).
        assert!(validate_arrangement_json(&score.to_string()));
    }
}