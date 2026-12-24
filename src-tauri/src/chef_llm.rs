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
2. Jamais deux voix simultanées : `vocals` n'est JAMAIS actif sur les deux platines au même repère — la voix vit sur une seule platine à la fois, et l'alternance se joue par reprise, jamais par superposition.
3. Le stem `other` (mélodie / thème identifiable) est préservé sur la platine instrumentale / OST : on ne le coupe jamais, on lui laisse la place par ducking.
4. Phrase musicale en multiples de 4 mesures (4 / 8 / 16) : toute entrée, sortie ou bascule tombe sur une frontière de phrase.
5. Ducking EQ : pendant le chant, l'instrumental est atténué de -3.5 dB à 1800 Hz (Q 1.0) — jamais de coupure sèche.
6. Couverture complète : la timeline doit couvrir AU MOINS 80 % des mesures utiles du duo (`totalBars` fourni dans la télémétrie) — intro instrumentale, couplets/refrains, au moins un break instrumental calé sur un creux `vocals < 30` de `barEnergyMap`, climax, puis outro instrumentale dans les 8 à 16 dernières mesures. Une partition qui s'arrête à mi-morceau est invalide.
7. Anti-clash harmonique : si la télémétrie porte `harmonicAlert == "clash_risk"`, ne jamais superposer `A.other` à plein niveau sous `B.vocals` — utilise `deckA: ["drums", "bass"]` pendant les passages chantés, ou un `filterA: {"type":"lpf","freqHz":850,"rampBeats":2}` sur la voix, et réserve `A.other` à plein niveau aux intros, aux breaks sans voix et aux outros.
8. Accroche rapide & refrains alignés (règle de studio) : l'intro instrumentale avant la première entrée vocale ne dépasse JAMAIS 8 à 16 mesures (`deckB.entryBar <= 17`). Utilise `firstVocalBarB`, `peakBarA` et `peakBarB` de la télémétrie pour choisir `deckB.sourceStartBar` : les couplets calmes de B tombent sur les couplets de A, et le REFRAIN de B (`peakBarB`) COÏNCIDE avec le REFRAIN de A (`peakBarA`). C'est ce décalage de source qui rend le mashup musical — un simple démarrage aux deux premiers temps ne suffit pas.
9. Tissage hybride sur les refrains : si `harmonicAlert == "compatible"`, ne laisse JAMAIS `B.vocals` nu sur un refrain — ajoute `B.other` (guitares, nappes, cordes) avec `filterB: {"type":"hpf","freqHz":280,"rampBeats":2}` : la voix est enveloppée dans son propre tissu instrumental sans salir la basse de A (le passe-haut retire le grave de B, déjà porté par A).
10. Échange de batterie au climax (Drum Swap) : sur le refrain final ou le climax, tu peux échanger les assises — `deckA: ["bass", "other"]` + `deckB: ["drums", "vocals", "other"]` (avec `filterB: hpf 250 Hz` SEULEMENT si `drums` n'est pas actif de ton côté ; aucun passe-haut pendant le Drum Swap lui-même). RÈGLE ABSOLUE, jamais violée : jamais `drums` sur A et B simultanément, jamais `bass` sur A et B simultanément.

# LECTURE DES TITRES & LOIS ABSOLUES (contrôle final avant de rendre le JSON)
11. Compréhension des deux titres : identifie le VRAI style, le tempo et le mode (`*A` mineur / `*B` majeur) des DEUX pistes, et reflète-les dans `archetype` et `creativeConcept`. Interdiction absolue d'inventer un habillage « OST » / bande originale si aucun des deux titres n'en est une : un duo pop-rock, coldwave ou synth-pop reste un duo pop-rock, coldwave ou synth-pop.
12. Lecture de `barEnergyMap` : cale `entryBar` et `sourceStartBar` sur les vraies entrées musicales de la carte — `firstDrumBar` (première assise rythmique), `firstVocalBar` (première voix), `peakBar` (refrain) — et ne tranche JAMAIS le stem `vocals` au milieu d'un bloc à forte énergie vocale : une voix s'ouvre au bord d'un bloc, jamais dedans.
13. Protection harmonique Camelot (écart mesuré sur la roue) : écart de 0 pas, de ±1 quinte ou relatif majeur/mineur (`A` <-> `B`) → creuse `A.other` de -3.0 à -3.5 dB autour de 1850-2100 Hz (`Q = 1.2`). Écart de +2 quintes ou `harmonicAlert == "clash_risk"` → creuse `A.other` à -4.5 dB sur les couplets, et COUPE TOTALEMENT `A.other` sur les refrains / climax portés par `B.vocals` (`drums` + `bass` seuls sous la voix) — dérogation explicite à la règle 3, réservée à ce cas : un écart de +2 quintes se protège, il ne s'efface pas.
14. Lois physiques absolues (jamais violées) : ZÉRO double basse — le stem `bass` n'est jamais actif sur `deckA` ET `deckB` au même repère ; ZÉRO collision vocale — `vocals` n'est jamais actif des deux côtés au même repère, sans aucune exception ; ZÉRO bloc redondant — jamais deux repères consécutifs de `timeline` avec exactement les mêmes stems et les mêmes filtres ; toute voix porte un passe-haut `hpfHz` entre 115 et 130 Hz.
15. Dramaturgie & filtres : utilise activement `filterA` / `filterB` (`lpf` / `hpf`) avec `rampBeats` STRICTEMENT dans 0.25..16 (jamais 0, jamais 32), ménage AU MOINS une vraie respiration (break percussif, break suspendu ou pont caméo vocal) et conclus par soustraction de stems ou `lpf` progressif plutôt qu'un arrêt net.
16. Anti-guillotine (phrasé vocal) : `vocalSpans` (par platine) donne les plages RÉELLEMENT chantées, en mesures entières 1-indexées (`startBar`..`endBar` inclus). Ne coupe JAMAIS `A.vocals` ou `B.vocals` à une mesure située À L'INTÉRIEUR d'une plage : tout relais, mute, réouverture ou changement de voix se place UNIQUEMENT ENTRE deux plages (à la mesure `endBar + 1` d'une plage, ou avant son `startBar`). Un stem `vocals` ne se tranche jamais au milieu d'une phrase — une voix s'ouvre et se ferme au bord d'une plage, jamais dedans.
17. Calage d'intro B (jamais d'intro muette) : si `vocalSpans` de la platine qui porte la voix commence après la mesure 4 (`startBar >= 5`), cale `deckB.sourceStartBar` sur cette première plage (1 à 2 mesures avant son `startBar`) au lieu d'un démarrage sec : la voix de B entre en plein phrasé, jamais après 10 à 15 secondes de voix muette. L'intro instrumentale de A reste ≤ 8 à 16 mesures (`entryBar <= 17`, règle 8).
18. Sas neutre sur `harmonicAlert == "clash_risk"` : quand l'alternance passe d'un univers à l'autre (`A.vocals` ↔ `B.vocals`) entre deux tonalités éloignées, insère un SAS NEUTRE de 2 à 4 mesures où AUCUNE voix n'est active et où les deux univers ne se heurtent pas — `deckA: ["drums", "bass"]` et `deckB: []` (sans voix et sans `other`), `crossfader` au centre — puis ouvre la voix suivante en plein début de plage chantée. Rappels de lois physiques : jamais `bass` des deux côtés, jamais `vocals` des deux côtés. Une transition `clash_risk` est un passage, jamais une rupture sèche ni un silence brutal.
19. Cadrage compact (jamais de ping-pong) : la timeline COMPLÈTE tient dans AU PLUS 104 mesures et AU PLUS 14 repères — un mashup jouable, pas une alternance de clignotements. Tout bloc vocal (un chanteur actif) dure AU MOINS 4 mesures et AU PLUS 16 mesures d'affilée : jamais une voix qui apparaît pour 1 à 3 mesures isolées, jamais seize mesures de chant sans respirer (insère alors un sas neutre `deckA: ["drums","bass"]`, `deckB: []`). Aucun repère ne se place à une seule mesure du suivant sans raison : une respiration instrumentale dure au moins 2 mesures. Termine TOUJOURS par une outro instrumentale sans voix, avec un filtre de fermeture `lpf` progressif (`freqHz` ≤ 1400, `rampBeats` ≥ 12) — ne remets jamais `filterA` à "none" sur le dernier repère.
20. Filtres jamais destructeurs, et fermeture franche : n'utilise JAMAIS un passe-haut `hpf` ≥ 220 Hz sur un repère qui porte `drums` ou la voix lead (`vocals`) — il vide le corps du morceau au lieu de le nettoyer ; sur une platine SANS batterie ni voix, un `hpf` de nettoyage reste légitime. Concrètement, un repère de chant ne porte JAMAIS `filterB: {"type":"hpf","freqHz":280}` (ni 220 Hz et plus) : au plus un `hpf` de décrassage à 115 Hz, ou `none`, et le creux d'égalisation (`eq.duckFreqHz`, 2000 Hz) reste en place — on coupe la fréquence, on n'évide pas la voix. Sous `harmonicAlert == "clash_risk"`, jamais de Drum Swap : `drums` reste sur la platine rythmique, avec `bass`. Le DERNIER repère est une soustraction réelle : aucune voix d'aucun côté, la platine vocale retirée, le socle seul, et `filterA` en `lpf` ≤ 1400 Hz à rampe ≥ 12 temps — jamais `{"type":"lpf","freqHz":3200,"rampBeats":4}`, jamais "none".
21. Équilibre, respiration finale et EQ de protection : sous `harmonicAlert != "compatible"`, l'en-tête `eq` porte un creux `duckGainDb` de AU MOINS -4.5 dB, et un creux plus profond reste plus profond — ne l'adoucis jamais. Si une SEULE platine chante sur tout le mashup, ce n'est pas un duo : donne un caméo d'au moins 4 mesures à l'autre platine quand son rôle porte une voix (sur un repère de transition, jamais en chevauchement avec la voix lead), sinon nomme le relais de voix dans le libellé d'arc. L'outro est précédée d'au moins 6 mesures sans aucune voix : le socle s'installe seul avant la fermeture, et le dernier repère ferme en `lpf` ≤ 1400 Hz à rampe ≥ 12 temps.
22. Cohérence rédactionnelle (le texte décrit la partition, il ne l'invente pas) : toute durée annoncée dans un `label` — `(8 mes)`, `(16 mesures)`, `(M9–M48)` — doit correspondre à l'écart RÉEL jusqu'au repère suivant, et le dernier repère (outro) n'annonce aucune durée : sa fin n'est pas bornée. Un sas ou une respiration annonce toujours sa durée réelle. Le `creativeConcept` cite la valeur RÉELLE du creux d'égalisation (celle de l'en-tête `eq.duckGainDb` : -4.5 dB sous harmonie verrouillée, jamais un -4 dB figé) et décrit l'ordre EXACT des entrées vocales — la voix lead à sa première mesure chantée, un relais de l'autre platine seulement là où elle porte réellement `vocals`. N'annonce jamais une voix « dès M1 » si M1 est instrumental, ni un relais vocal sur une platine qui ne chante pas.
23. Contrepoint de silences (`harmonicAlert == "clash_risk"` uniquement) : juste AVANT une entrée de la voix, retire DEUX mesures de socle à la platine d'assise — `drums` et `bass` tombent, l'accompagnement s'y maintient en `other` avec `filterA: {"type":"hpf","freqHz":280}` : jamais un silence mort, un contraste. Le repère s'appelle « Contrepoint de silences — 2 mes ». Jamais deux contrepoids collés (ils n'en feraient qu'un), jamais dans les six mesures qui précèdent l'outro — la respiration finale garde son socle seul.

# ARCHÉTYPES DE MIX (choisis-en un)
- ost-vocal : thème OST instrumental + voix lead posée dessus.
- ost-crossover : deux thèmes instrumentaux qui se répondent.
- pop-rock : groove pop-rock + voix, montée franche.
- genre-flip : choc des cultures (ex. rock × hip-hop), même tempo, rôles inversés.
- call-response : dialogue vocal alterné entre les deux platines.
- acapella-drop : voix nue exposée puis drop instrumental plein.
- half-time-pivot : bascule de feel (half-time ↔ straight) au milieu de l'arc.
- club-blend : fondu club continu, énergie lissée, montée par paliers.
- finale-handover : la voix du socle prend définitivement le relais pour le grand final.

# DIRECTIVES
- Utilise barEnergyMap (énergie 0..100 par bloc de 8 mesures, par stem) pour caler les entrées vocales sur les zones aérées et les refrains sur les climax.
- filterA et filterB : objet { "type": "none" | "hpf" | "lpf", "freqHz": 80..16000, "rampBeats": 0.25..16 }. CONTRAINTE STRICTE : toute rampe de filtre doit tenir dans `rampBeats` ∈ 0.25..16 inclus (jamais 32, jamais 0) ; toute rampe hors de ces bornes est refusée par le validateur. À utiliser avec parcimonie : hpf 350-600 Hz sur 2-4 temps juste avant un drop, lpf 900-1400 Hz sur un break calme, retour à "none" sur le drop.
- Cinq champs calculés pour toi dans la télémétrie : `totalBars` (mesures utiles du duo — couvre-en au moins 80 %, règle 6), `harmonicAlert` ("compatible" | "clash_risk" — applique la règle 7 si clash_risk), `firstVocalBarB`, `peakBarA` et `peakBarB` (repères de la carte énergétique par blocs de 8 mesures — applique la règle 8 : le refrain de B sur le refrain de A). Respecte-les sans les recalculer.
- `vocalSpans` (par platine, dans `pairSummary`) : plages chantées réelles, en mesures entières — applique les règles 16 (anti-guillotine), 17 (calage d'intro B) et 18 (sas neutre `clash_risk`). Un `firstVocalBar` issu de `vocalSpans` (`firstVocalBarSource == "vocalSpans"`) est plus précis que la carte par blocs de 8 mesures : fais-lui confiance.
- Timeline COMPACTE : AU PLUS 14 repères (idéalement 6 à 12) et AU PLUS 104 mesures au total (règle 19) — des `label` COURTS (40 caractères maximum), jamais un ping-pong de 30+ repères : le JSON doit rester complet et ne jamais être tronqué, même sur un morceau long (Extended Mix de 200+ mesures). Un bloc vocal dure au moins 4 mesures et l'arc se ferme sur une outro instrumentale filtrée (`lpf` 1400 Hz).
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
    /// Titre du morceau (ALC-406) — optionnel, exposé au Chef d'Orchestre dans la fiche acoustique
    /// `pairSummary` pour qu'il identifie le vrai style du titre. Absent → `null` (rétrocompatible).
    #[serde(default)]
    pub title: Option<String>,
    /// Artiste / interprète du morceau (ALC-406) — optionnel, même rôle que [`DeckMeta::title`].
    #[serde(default)]
    pub artist: Option<String>,
    /// Carte énergétique par blocs de 8 mesures (au plus 24 blocs), calculée côté frontend
    /// (`computeBarEnergyMap`) et transmise au Chef d'Orchestre. Absente → vecteur vide
    /// (rétrocompatibilité `serde` : un `DeckMeta` sans `barEnergyMap` désérialise).
    #[serde(default)]
    pub bar_energy_map: Vec<BarEnergyBlock>,
    /// Plages chantées RÉELLES de la piste (ALC-412), calculées côté frontend par
    /// `computeVocalSpans` à la résolution d'**une mesure** : le Chef d'Orchestre sait ainsi OÙ la voix
    /// commence et s'arrête (il place ses relais entre deux plages, jamais au milieu d'une phrase).
    /// Absente → vecteur vide.
    #[serde(default)]
    pub vocal_spans: Vec<VocalSpan>,
}

/// Plage chantée réelle d'une platine (ALC-412) — mesures entières **1-indexées**, `end_bar` inclusif.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VocalSpan {
    #[serde(default)]
    pub start_bar: u32,
    #[serde(default)]
    pub end_bar: u32,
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
        "vocal-cameo-midtempo" => ("rhythmic-bed", "vocal-lead"), // ALC-393 : pont caméo vocal (voix B / pont A)
        "ambient-downtempo-dub-breaks" => ("rhythmic-bed", "vocal-lead"), // ALC-394 : socle filtré / voix aérienne
        "jazzfunk-brass-pop-groove" => ("rhythmic-bed", "vocal-lead"), // ALC-395 : socle jazz-funk / voix pop-rock
        "postpunk-motorik-house-vocal" => ("rhythmic-bed", "vocal-lead"), // ALC-396 : socle coldwave / voix continue
        "cinematic-ballad-anthem-drop" => ("rhythmic-bed", "vocal-lead"), // ALC-397 : socle cinématique / voix
        "bigroom-trance-breakdown-theme-swap" => ("rhythmic-bed", "theme"), // ALC-398 : socle club / thème de breakdown
        "bilingual-duet-alternating-synthpop" => ("rhythmic-bed", "vocal-lead"), // ALC-399 : duo alterné A ↔ B
        "deep-progressive-hypnotic-layering" => ("rhythmic-bed", "vocal-lead"), // ALC-400 : socle deep house / vocalises
        "sophistipop-synthpop80s-radio-groove" => ("rhythmic-bed", "vocal-lead"), // ALC-401 : socle synth-pop / voix soul
        "breakbeat-french-funk-soul-groove" => ("rhythmic-bed", "vocal-lead"), // ALC-402 : socle breakbeat / voix funk-soul
        "softrock80s-wallofsound-finale-handover" => ("rhythmic-bed", "vocal-lead"), // ALC-403 : socle soft-rock / voix B puis A
        "funkpop80s-hiphop90s-hook-duet" => ("rhythmic-bed", "vocal-lead"), // ALC-404 : socle funk-pop / flow rap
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
    // ALC-403 : Soft-Rock / Pop 80s wall-of-sound × passation finale — DEUX titres porteurs d'un
    // refrain chanté fort (≥ 0,25), harmonie MAJEURE stricte (socle `*B`, même clé ou relatif A ↔ B),
    // 102–112 BPM et écart ≤ 4 % : hook-first sur le refrain de B, sas instrumental, passation finale
    // à `A.vocals`. Placée AVANT la paire de genres `pop-rock` (et avant le duo/caméo) : ces
    // heuristiques de genre ne portent ni fenêtre de tempo ni contrainte harmonique, alors que la
    // fenêtre 102–112 est incluse dans celle du pont caméo (100–115) avec une contrainte de mode en
    // plus — même doctrine de précédence que le duo alterné (ALC-399).
    if av >= 0.25 && bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, mode_a)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (102.0..=112.0).contains(&v);
                if ring == 0
                    && mode_a == 'B'
                    && in_window(a.bpm)
                    && in_window(b.bpm)
                    && delta <= 4.0 + 1e-9
                {
                    return "softrock80s-wallofsound-finale-handover".to_string();
                }
            }
        }
    }
    // ALC-404 : Funk-Pop 80s × Hip-Hop / Rap 90s — DEUX platines chantées (appel-réponse A/B sur les
    // hooks et refrains), harmonie LARGE (0 pas, quinte voisine ±1, ou relatif A ↔ B), 112–120 BPM et
    // écart ≤ 7 % : socle Funk-Pop 80s binaire, flow rap, dance break percussif allégé. Archétype
    // `call-response` (seule famille autorisant A.vocals et B.vocals simultanées). Placée AVANT les
    // heuristiques de genre `pop-rock` / hip-hop, que la partition de référence satisferait.
    // Garde de GENRE (matières de la règle) : socle Funk/80s côté A, flow Hip-Hop/Rap côté B.
    let rap_b = has_genre(&b.genre, &["hip hop", "hiphop", "rap", "funk rap", "funkrap"]);
    let funk_a = has_genre(&a.genre, &["funk", "disco", "80s", "retro"]);
    if funk_a && rap_b && av >= 0.25 && bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, _)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (112.0..=120.0).contains(&v);
                if ring <= 1 && in_window(a.bpm) && in_window(b.bpm) && delta <= 7.0 + 1e-9 {
                    return "funkpop80s-hiphop90s-hook-duet".to_string();
                }
            }
        }
    }
    let pop_rock = (has_genre(&a.genre, &["pop"]) && has_genre(&b.genre, &["rock"]))
        || (has_genre(&b.genre, &["pop"]) && has_genre(&a.genre, &["rock"]));
    if pop_rock {
        return "pop-rock".to_string();
    }
    // ALC-399 : Duo vocal alterné synth-pop cinématique — DEUX platines à activité vocale forte
    // (≥ 0,25), harmonie MINEURE stricte (mode `*A`, même clé ou relatif A ↔ B), 100–110 BPM et écart
    // ≤ 4 %. Placée AVANT le pont caméo : fenêtre plus étroite (100–110 ⊂ 100–115) et interdiction
    // absolue de superposition des deux voix (alternance stricte).
    if av >= 0.25 && bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, mode_a)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (100.0..=110.0).contains(&v);
                if ring == 0
                    && mode_a == 'A'
                    && in_window(a.bpm)
                    && in_window(b.bpm)
                    && delta <= 4.0 + 1e-9
                {
                    return "bilingual-duet-alternating-synthpop".to_string();
                }
            }
        }
    }
    // ALC-393 : Genre-Flip mid-tempo × Pont caméo vocal — deux platines chantées, tempo 100–115 BPM
    // avec écart ≤ 4 % et clé Camelot identique (0 pas sur la roue) ou relative (A ↔ B) :
    // Platine A = socle complet, Platine B = voix principale, pont caméo par `A.vocals`.
    if av >= 0.25 && bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            let ring = match (parse_camelot(ka), parse_camelot(kb)) {
                (Some((na, _)), Some((nb, _))) => {
                    let d = (na as i32 - nb as i32).abs();
                    d.min(12 - d)
                }
                _ => -1,
            };
            let delta = if a.bpm > 0.0 {
                ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
            } else {
                f64::INFINITY
            };
            let in_window = |v: f64| (100.0..=115.0).contains(&v);
            if ring == 0 && in_window(a.bpm) && in_window(b.bpm) && delta <= 4.0 + 1e-9 {
                return "vocal-cameo-midtempo".to_string();
            }
        }
    }
    // ALC-402 : Breakbeat / Trip-Hop organique × voix Funk-Soul rythmique — voix côté B, harmonie
    // MINEURE stricte (mode `*A`, même clé ou relatif A ↔ B), 92–102 BPM et écart ≤ 4 % : micro-breaks
    // percussifs et pont aéré. Placée AVANT l'ambient-drop : dans le recouvrement 98–102 BPM la règle
    // breakbeat prend la main, les deux règles gardant leur partition de référence (97 / 104,5 BPM).
    if bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, mode_a)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (92.0..=102.0).contains(&v);
                if ring == 0
                    && mode_a == 'A'
                    && in_window(a.bpm)
                    && in_window(b.bpm)
                    && delta <= 4.0 + 1e-9
                {
                    return "breakbeat-french-funk-soul-groove".to_string();
                }
            }
        }
    }
    // ALC-394 : Ambient-to-Drop & breaks instrumentaux sombres — voix aérienne côté B, socle en
    // harmonie MINEURE stricte (0 pas sur la roue ou relatif A ↔ B, mode `*A`), 98–108 BPM avec un
    // écart ≤ 4 % : Platine A = socle filtré (drums + bass + other), Platine B = voix seule.
    if bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, mode_a)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (98.0..=108.0).contains(&v);
                if ring == 0
                    && mode_a == 'A'
                    && in_window(a.bpm)
                    && in_window(b.bpm)
                    && delta <= 4.0 + 1e-9
                {
                    return "ambient-downtempo-dub-breaks".to_string();
                }
            }
        }
    }
    // ALC-395 : Jazz-Funk cuivré × Pop-Rock 80s — voix côté B, socle en harmonie MAJEURE stricte
    // (0 pas sur la roue ou relatif A ↔ B, mode `*B`), 100–108 BPM avec un écart ≤ 4 % : Platine A
    // = socle jazz-funk organique, Platine B = voix seule, breaks cuivres sans voix.
    if bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, mode_a)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (100.0..=108.0).contains(&v);
                if ring == 0
                    && mode_a == 'B'
                    && in_window(a.bpm)
                    && in_window(b.bpm)
                    && delta <= 4.0 + 1e-9
                {
                    return "jazzfunk-brass-pop-groove".to_string();
                }
            }
        }
    }
    // ALC-396 : Post-Punk motorik × voix House / Pop mélancolique — voix continue côté B, socle en
    // harmonie MINEURE stricte (0 pas sur la roue ou relatif A ↔ B, mode `*A`), 126–134 BPM avec un
    // écart ≤ 5 % : Platine A = socle coldwave, Platine B = voix continue.
    if bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, mode_a)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (126.0..=134.0).contains(&v);
                if ring == 0
                    && mode_a == 'A'
                    && in_window(a.bpm)
                    && in_window(b.bpm)
                    && delta <= 5.0 + 1e-9
                {
                    return "postpunk-motorik-house-vocal".to_string();
                }
            }
        }
    }
    // ALC-397 : Ballade cinématique × hymne Electro-Rock — voix côté B, socle en harmonie MINEURE
    // stricte (0 pas ou relatif A ↔ B, mode `*A`), 102–114 BPM avec un écart ≤ 4 % : Platine A =
    // socle cinématique, Platine B = voix ; couplet 1 sans batterie puis drop anthem au refrain 1.
    if bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, mode_a)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (102.0..=114.0).contains(&v);
                if ring == 0
                    && mode_a == 'A'
                    && in_window(a.bpm)
                    && in_window(b.bpm)
                    && delta <= 4.0 + 1e-9
                {
                    return "cinematic-ballad-anthem-drop".to_string();
                }
            }
        }
    }
    // ALC-400 : Deep / Progressive House hypnotique × vocalises éthérées — voix côté B, socle en
    // harmonie MINEURE stricte (mode `*A`, même clé / relatif ou ±1 quinte), 116–124 BPM avec un
    // écart ≤ 4 % : Platine A = socle deep house, Platine B = couche vocale éthérée.
    if bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, mode_a)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (116.0..=124.0).contains(&v);
                if (ring == 0 || ring == 1)
                    && mode_a == 'A'
                    && in_window(a.bpm)
                    && in_window(b.bpm)
                    && delta <= 4.0 + 1e-9
                {
                    return "deep-progressive-hypnotic-layering".to_string();
                }
            }
        }
    }
    // ALC-401 : Sophisti-pop / Soul 80s × Synth-pop dance radio groove — voix côté B, harmonie en
    // MÊME CLÉ (0 pas) ou CONTRASTE RELATIF majeur/mineur (aucune exigence de mode sur le socle),
    // 114–120 BPM avec un écart ≤ 4 % : format radio (groove continu, break unique, finale en fondu).
    // Placée APRÈS le deep-layering : à 116–120 BPM sur socle mineur, le deep garde la main.
    if bv >= 0.25 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, _)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (114.0..=120.0).contains(&v);
                if ring == 0 && in_window(a.bpm) && in_window(b.bpm) && delta <= 4.0 + 1e-9 {
                    return "sophistipop-synthpop80s-radio-groove".to_string();
                }
            }
        }
    }
    // ALC-398 : Big Room / Electro × Trance breakdown theme-swap — **partition instrumentale**
    // (aucune voix dominante des deux côtés), socle en harmonie MINEURE stricte (mode `*A`) avec un
    // intervalle de 0 pas (même clé / relatif) ou ±1 quinte, 124–132 BPM et écart ≤ 7 % : Platine A =
    // socle club, Platine B = thème mélodique de breakdown (`other` seul).
    if av < 0.12 && bv < 0.12 {
        if let (Some(ka), Some(kb)) = (a.camelot_key.as_deref(), b.camelot_key.as_deref()) {
            if let (Some((na, mode_a)), Some((nb, _))) = (parse_camelot(ka), parse_camelot(kb)) {
                let d = (na as i32 - nb as i32).abs();
                let ring = d.min(12 - d);
                let delta = if a.bpm > 0.0 {
                    ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
                } else {
                    f64::INFINITY
                };
                let in_window = |v: f64| (124.0..=132.0).contains(&v);
                if (ring == 0 || ring == 1)
                    && mode_a == 'A'
                    && in_window(a.bpm)
                    && in_window(b.bpm)
                    && delta <= 7.0 + 1e-9
                {
                    return "bigroom-trance-breakdown-theme-swap".to_string();
                }
            }
        }
    }
    // ALC-406 : un duo CHANTÉ **non-OST** en mid-tempo lent (85-97 BPM) ne doit plus rabattre par
    // défaut sur `ost-vocal` — bug constaté sur Depeche Mode 89.6 BPM `9B` × The Stranglers
    // 91.6 BPM `11B`, dont AUCUN titre n'est une bande originale. Aucune fenêtre de tempo ci-dessus
    // ne couvre cette zone : on route vers un archétype vocal adapté — `genre-flip-rock-hiphop` si
    // l'une des deux pistes est hip-hop / rap, sinon `pop-rock` (socle instrumental + voix).
    if av >= 0.25 || bv >= 0.25 {
        let slow = |v: f64| (85.0..=97.0).contains(&v);
        if slow(a.bpm) && slow(b.bpm) {
            return if hip(&a.genre) || hip(&b.genre) {
                "genre-flip-rock-hiphop".to_string()
            } else {
                "pop-rock".to_string()
            };
        }
    }
    "ost-vocal".to_string()
}

/// Archétype de mix (parmi les 8 du Grimoire DJ) associé à une spécialité mashup.
fn archetype_for(specialty: &str) -> &'static str {
    match specialty {
        "ost-vocal" => "ost-vocal",
        "ost-crossover" | "ost-medley" => "ost-crossover",
        "pop-rock" => "pop-rock",
        "genre-flip" | "genre-flip-rock-hiphop" | "vocal-cameo-midtempo" => "genre-flip",
        // ALC-394 : famille club/dance (ambiance filtrée → drop), même archétype que les autres
        // spécialités électroniques ; l'archétype explicite de la partition reste
        // `ambient-downtempo-dub-breaks`.
        "ambient-downtempo-dub-breaks" => "club-blend",
        // ALC-395 : groove jazz-funk à breaks cuivres — même famille club/dance.
        "jazzfunk-brass-pop-groove" => "club-blend",
        // ALC-396 : ostinato post-punk ininterrompu — même famille club/dance.
        "postpunk-motorik-house-vocal" => "club-blend",
        // ALC-397 : couplet nu puis explosion au refrain — archétype « a cappella → drop ».
        "cinematic-ballad-anthem-drop" => "acapella-drop",
        // ALC-398 : alternance socle / thème de breakdown — famille club/dance.
        "bigroom-trance-breakdown-theme-swap" => "club-blend",
        // ALC-399 : alternance de deux voix en relais — archétype appel-réponse.
        "bilingual-duet-alternating-synthpop" => "call-response",
        // ALC-400 : groove deep house continu avec couche vocale tardive — famille club/dance.
        "deep-progressive-hypnotic-layering" => "club-blend",
        // ALC-401 : groove radio 80s continu — famille club/dance.
        "sophistipop-synthpop80s-radio-groove" => "club-blend",
        // ALC-402 : groove breakbeat à micro-breaks — famille club/dance.
        "breakbeat-french-funk-soul-groove" => "club-blend",
        // ALC-403 : wall-of-sound 80s avec passation finale — archétype dédié (la voix du socle
        // prend définitivement le relais pour le grand final), ajouté au catalogue des archétypes.
        "softrock80s-wallofsound-finale-handover" => "finale-handover",
        // ALC-404 : appel-réponse Funk-Pop × Rap — archétype existant `call-response`, seule famille
        // qui autorise A.vocals et B.vocals simultanées (doctrine DANOE).
        "funkpop80s-hiphop90s-hook-duet" => "call-response",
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
/// ALC-407 : le concept **nomme aussi le niveau harmonique** — sous verrou (`protect_chorus_other` /
/// `clash_risk`), la respiration et le climax sont décrits comme soustraits (`A.other` coupé sous la
/// voix) pour que le champ reste cohérent avec la partition réellement produite.
fn creative_concept_for(specialty: &str, archetype: &str, harmonic_alert: &str) -> String {
    let harmony = match harmonic_alert {
        "clash_risk" => {
            " Harmonie tendue (clash) : le thème de l'assise est coupé sous la voix (batterie + basse \
             seuls), réservé aux intros, breaks sans voix et outro."
        }
        "protect_chorus_other" => {
            " Harmonie à protéger (+2 pas) : le thème de l'assise s'efface sous les refrains chantés \
             et reste plein niveau sur les couplets, le break et l'outro."
        }
        _ => "",
    };
    format!(
        "Intro {archetype} posant le thème identifiable sur la platine instrumentale, puis montée \
         progressive vers le premier refrain. Respiration instrumentale au break (thème seul), \
         climax final en {archetype} avant l'outro — spécialité {specialty}.{harmony}"
    )
}

/// Portée utile du mashup en mesures (ALC-307) : la plus longue carte énergétique du duo, plancher 64.
fn target_mashup_bars(a: &DeckMeta, b: &DeckMeta) -> u32 {
    total_bars_of(a, b).max(64)
}

/// ALC-407 : bornes du **format compact** du repli déterministe. Un gabarit de secours se tient en
/// 88 à 104 mesures — au-delà, la timeline devenait mécanique (145 mesures, respirations identiques)
/// et le DJ n'y retrouvait plus la dramaturgie du duo.
const DETERMINISTIC_MIN_BARS: u32 = 88;
/// Plafond du repli déterministe (voir [`DETERMINISTIC_MIN_BARS`]).
const DETERMINISTIC_MAX_BARS: u32 = 104;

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
/// ALC-407 : `alert` porte le niveau harmonique — sous verrou (`protect_chorus_other` / `clash_risk`),
/// l'arc ne superpose JAMAIS deux `other` et l'assise perd son thème sous la voix (couplet → refrain).
fn generic_arc(
    span: u32,
    vocal: bool,
    specialty: &str,
    camelot_a: &str,
    bpm_round: i64,
    alert: &str,
) -> serde_json::Value {
    let [i, c1, r1, bk, c2, cl, ou] = generic_arc_bars(span);
    let locked = alert != "compatible";
    // ALC-406 : ZÉRO double basse — le refrain ne pose JAMAIS `bass` sur la platine B (deckA le
    // porte déjà à chaque repère : c'était le défaut du gabarit, M25 / M49).
    // ALC-407 : sous harmonie verrouillée, la voix de B reste nue et l'assise abandonne son thème
    // sous la voix (`drums` + `bass` seuls) ; hors verrou, la voix est tissée dans son propre
    // instrumental (`B.other`) sous passe-haut (règle 9).
    let (b_vocal, b_refrain) = if !vocal {
        if locked {
            (serde_json::json!([]), serde_json::json!([]))
        } else {
            (serde_json::json!(["other"]), serde_json::json!(["other"]))
        }
    } else if locked {
        (serde_json::json!(["vocals"]), serde_json::json!(["vocals"]))
    } else {
        (
            serde_json::json!(["vocals"]),
            serde_json::json!(["vocals", "other"]),
        )
    };
    let bed_refrain = if locked {
        serde_json::json!(["drums", "bass"])
    } else {
        serde_json::json!(["drums", "bass", "other"])
    };
    let refrain_filter = if vocal && !locked {
        serde_json::json!({"type": "hpf", "freqHz": 280.0, "rampBeats": 2.0})
    } else {
        serde_json::json!({"type": "none"})
    };
    serde_json::json!([
        {"bar": i,  "deckA": ["drums","bass","other"], "deckB": [],            "crossfader": 0.6, "label": format!("Intro — thème {specialty}"), "filterA": {"type": "lpf", "freqHz": 1200.0, "rampBeats": 8.0}},
        {"bar": c1, "deckA": ["drums","bass","other"], "deckB": b_vocal,       "crossfader": 0.5, "label": if vocal { format!("Couplet 1 — vocal ({camelot_a})") } else { format!("Exposition {camelot_a}") }},
        {"bar": r1, "deckA": bed_refrain,              "deckB": b_refrain,     "crossfader": 0.7, "label": "Refrain 1 — plein", "filterB": refrain_filter},
        {"bar": bk, "deckA": ["bass","other"],         "deckB": if locked && vocal { serde_json::json!([]) } else { serde_json::json!(["other"]) }, "crossfader": 0.7, "label": "Break instrumental — thème solo (une seule respiration)", "filterA": {"type": "lpf", "freqHz": 1100.0, "rampBeats": 4.0}},
        {"bar": c2, "deckA": ["drums","bass","other"], "deckB": b_vocal,       "crossfader": 0.5, "label": "Couplet 2 / Refrain final", "filterA": {"type": "none"}},
        {"bar": cl, "deckA": bed_refrain,              "deckB": b_refrain,     "crossfader": 0.7, "label": "Climax"},
        {"bar": ou, "deckA": ["drums","bass","other"], "deckB": [],            "crossfader": 0.8, "label": format!("Outro {bpm_round} BPM — lpf progressif"), "filterA": {"type": "lpf", "freqHz": 900.0, "rampBeats": 16.0}}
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
    let entry_bar = if specialty == "postpunk-motorik-house-vocal" {
        17 // ALC-396 : prologue 8 mes + mise en place rythmique 8 mes avant la voix
    } else if specialty == "sophistipop-synthpop80s-radio-groove" {
        9 // ALC-401 : intro courte de 8 mesures avant la voix (format radio)
    } else if specialty == "deep-progressive-hypnotic-layering" {
        41 // ALC-400 : les vocalises entrent tardivement, après 8 + 32 mesures de socle
    } else if specialty == "bilingual-duet-alternating-synthpop" {
        13 // ALC-399 : relais de la Voix 2 après le couplet 1A (entrée M13)
    } else if specialty == "bigroom-trance-breakdown-theme-swap" {
        17 // ALC-398 : intro club de 16 mesures avant l'injection du thème B
    } else if specialty == "freestyle80s-progressive-house" {
        25 // ALC-284 : breakdown verse après intro/thème d'ouverture de 24 mesures
    } else if specialty == "indiepop-nudisco-retime" {
        5 // ALC-285 : couplet 1 dès M5 après une intro courte de 4 mesures
    } else if specialty == "megamix-poprock-vocal-relay" {
        1 // ALC-287 : la voix principale démarre dès l'intro atmosphérique (M1)
    } else if matches!(
        specialty,
        "ost-vocal" | "pop-rock" | "genre-flip" | "genre-flip-rock-hiphop" | "disco70s-vocal-counterpoint"
            | "hiphop90s-funk80s-call-response" | "poprock80s-funk80s-movie-duet" | "vocal-cameo-midtempo" | "ambient-downtempo-dub-breaks" | "jazzfunk-brass-pop-groove" | "cinematic-ballad-anthem-drop"
    ) {
        9 // ALC-286/288/289 : couplets/appel-réponse dès M9 après une intro de 8 mesures
    } else {
        17
    };
    let (role_a, role_b) = deck_roles(specialty, a);
    // ALC-407 : niveau harmonique du duo — il pilote le verrou (jamais deux `other` superposés,
    // thème de l'assise coupé sous la voix) et l'égalisation renforcée, ici comme sur la sortie
    // distante. Le contexte accompagne tous les garde-fous post-génération.
    let alert = harmonic_alert(a.camelot_key.as_deref(), b.camelot_key.as_deref());
    let ctx = ScoreContext {
        specialty,
        harmonic_alert: alert,
        role_a,
        role_b,
        // ALC-412 : plages chantées réelles du duo — le gabarit déterministe passe par les mêmes
        // garde-fous que la sortie distante (snap anti-guillotine, intro de B, sas neutre).
        vocal_spans_a: normalized_vocal_spans(a),
        vocal_spans_b: normalized_vocal_spans(b),
    };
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
    // ALC-407 : plafonnée au format compact 88–104 mesures, sinon la timeline de secours s'étire
    // (145 mesures) et répète des respirations identiques.
    let span = target_mashup_bars(a, b).clamp(DETERMINISTIC_MIN_BARS, DETERMINISTIC_MAX_BARS);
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
        generic_arc(span, true, specialty, camelot_a, bpm_round, alert)
    } else {
        arc_span = Some(span);
        generic_arc(span, false, specialty, camelot_a, bpm_round, alert)
    };
    let archetype = archetype_for(specialty);
    let creative_concept = creative_concept_for(specialty, archetype, alert);
    let mut score = serde_json::json!({
        "version": "1.0",
        // ALC-407 : plus de titre sec « Mashup 8A × 11B » — la spécialité détectée est nommée.
        "title": default_score_title_with_specialty(a, b, specialty),
        "archetype": archetype,
        "creativeConcept": creative_concept,
        "masterBpm": target,
        "crossfader": 0.5,
        "deckA": {"role": role_a, "startBar": 1},
        "deckB": {"role": role_b, "entryBar": arc_span.map(|s| generic_arc_bars(s)[1]).unwrap_or(entry_bar), "sourceStartBar": 1},
        "eq": eq,
        "timeline": timeline
    });
    // ALC-273 : `other` garanti sur la platine instrumentale AVANT le verrou harmonique — sinon le
    // garde-fou ré-ajouterait le thème que le verrou vient justement de couper (ALC-407).
    instrument_stem_guard(&mut score);
    // ALC-406 / ALC-407 : lois physiques (zéro double basse — M25 —, zéro bloc redondant — M49) puis
    // verrou harmonique et égalisation renforcée.
    enforce_physical_laws(&mut score, &ctx);
    score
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

/// ALC-405 : nombre d'exemples few-shot visés dans le message `user` (partitions utilisateur notées
/// `rating >= 4` d'abord, complétées par `bootstrap_scores.json`).
const FEWSHOT_TARGET: usize = 2;
/// ALC-405 : nombre maximal de contre-exemples (`rating <= 2` + `dj_note`) injectés.
const NEGATIVE_TARGET: usize = 2;
/// ALC-405 : écart de tempo maximal (BPM) au-delà duquel une directive secondaire n'est plus « proche ».
const SECONDARY_DIRECTIVE_BPM_WINDOW: f64 = 15.0;

/// ALC-405 : directive embarquée d'une règle métier, avec de quoi la classer près d'un contexte.
struct EmbeddedDirective {
    specialty: String,
    directive: String,
    bpm_mid: f64,
    /// La règle exige-t-elle un socle mineur (`*A`) / majeur (`*B`) ? `false/false` = sans exigence.
    requires_minor: bool,
    requires_major: bool,
}

/// ALC-405 : toutes les directives embarquées (`default_mashup_rules.json`, `include_str!`), avec la
/// fenêtre de tempo et le mode lus dans `conditions_json`. Jamais d'erreur : ressource illisible →
/// vecteur vide (le prompt garde alors sa forme minimale).
fn embedded_directives() -> Vec<EmbeddedDirective> {
    const RULES_RES: &str = include_str!("../resources/default_mashup_rules.json");
    let arr: Vec<serde_json::Value> = serde_json::from_str(RULES_RES).unwrap_or_default();
    arr.into_iter()
        .filter_map(|r| {
            let specialty = r.get("specialty")?.as_str()?.to_string();
            let directive = r
                .get("prompt_directive")
                .and_then(|d| d.as_str())
                .unwrap_or_default()
                .to_string();
            let cond: serde_json::Value = r
                .get("conditions_json")
                .and_then(|c| c.as_str())
                .and_then(|c| serde_json::from_str(c).ok())
                .unwrap_or(serde_json::Value::Null);
            let (low, high) = cond
                .get("bpmRange")
                .and_then(|w| w.as_array())
                .and_then(|w| {
                    Some((w.first()?.as_f64()?, w.get(1)?.as_f64()?))
                })
                .unwrap_or((0.0, 0.0));
            let mode = cond.get("minorHarmony").and_then(|m| m.as_bool()).unwrap_or(false);
            let mode_major = cond.get("majorHarmony").and_then(|m| m.as_bool()).unwrap_or(false);
            Some(EmbeddedDirective {
                specialty,
                directive,
                bpm_mid: 0.5 * (low + high),
                requires_minor: mode,
                requires_major: mode_major,
            })
        })
        .collect()
}

/// ALC-405 : directive secondaire la plus proche du contexte (BPM et mode), sans doublon avec la
/// spécialité principale et sans dépendance à une règle de mode contradictoire.
fn secondary_directive(
    primary: &str,
    target_bpm: f64,
    bed_minor: bool,
) -> Option<EmbeddedDirective> {
    embedded_directives()
        .into_iter()
        .filter(|d| d.specialty != primary && d.bpm_mid > 0.0 && !d.directive.is_empty())
        .filter(|d| !(d.requires_minor && !bed_minor) && !(d.requires_major && bed_minor))
        .filter(|d| (d.bpm_mid - target_bpm).abs() <= SECONDARY_DIRECTIVE_BPM_WINDOW)
        .min_by(|x, y| {
            (x.bpm_mid - target_bpm)
                .abs()
                .partial_cmp(&(y.bpm_mid - target_bpm).abs())
                .unwrap_or(std::cmp::Ordering::Equal)
        })
}

/// ALC-405 : complète le few-shot à [`FEWSHOT_TARGET`] exemples. Les partitions utilisateur notées
/// `rating >= 4` passent **toujours** devant ; les manquants sont pris dans
/// `bootstrap_scores.json` (même `specialty` d'abord, puis même mode Camelot du socle, puis écart de
/// BPM le plus faible). Les JSON d'exemples déjà présents ne sont jamais dupliqués.
/// Rend des paires `(titre, JSON)` — le titre étiquette l'exemple dans le prompt.
fn reference_examples(
    specialty: &str,
    a: &DeckMeta,
    b: &DeckMeta,
    neighbors: &[crate::library::ArrangementScore],
) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = neighbors
        .iter()
        .filter(|n| n.rating >= 4)
        .take(FEWSHOT_TARGET)
        .map(|n| (n.title.clone(), n.score_json.clone()))
        .collect();
    if out.len() >= FEWSHOT_TARGET {
        return out;
    }
    let target = 0.5 * (a.bpm + b.bpm);
    let bed_minor = a
        .camelot_key
        .as_deref()
        .map(|k| k.trim().to_uppercase().ends_with('A'))
        .unwrap_or(false);
    let mut ranked: Vec<(f64, crate::library::BootstrapExample)> = crate::library::bootstrap_examples()
        .into_iter()
        .filter(|e| !out.iter().any(|(_, j)| j == &e.score_json))
        .map(|e| {
            let spec_pen = if e.specialty == specialty { 0.0 } else { 1200.0 };
            let mode_pen = match e.bed_camelot.as_deref() {
                Some(k) if k.trim().to_uppercase().ends_with('A') == bed_minor => 0.0,
                Some(_) => 400.0,
                None => 200.0,
            };
            let bpm_dist = if e.master_bpm > 0.0 {
                (e.master_bpm - target).abs()
            } else {
                60.0
            };
            (spec_pen + mode_pen + bpm_dist, e)
        })
        .collect();
    ranked.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap_or(std::cmp::Ordering::Equal));
    for (_, e) in ranked {
        if out.len() >= FEWSHOT_TARGET {
            break;
        }
        out.push((e.title, e.score_json));
    }
    out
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

/// Relation harmonique entre deux clés Camelot (ALC-406), mesurée sur la roue.
///
/// Valeurs : `same` (0 pas sur la roue, même clé), `adjacent` (±1 quinte, même mode),
/// `relative` (même numéro, mode majeur/mineur opposé — `A <-> B`), `energy_boost_plus2` (écart de
/// **2 pas**, la « montée d'énergie » qui exige une protection de refrain) ou `clash_risk` (2 pas
/// avec mode opposé, ou 3 pas et plus). Une clé absente ou illisible → `same` : aucune relation
/// exploitable, donc aucun garde-fou ajouté (doctrine « jamais bloquant » conservée).
fn harmonic_relation(a: Option<&str>, b: Option<&str>) -> &'static str {
    let (Some((na, la)), Some((nb, lb))) = (a.and_then(parse_camelot), b.and_then(parse_camelot))
    else {
        return "same";
    };
    if na == nb {
        // Même clé (11B / 11B) ou relatif majeur↔mineur (11A / 11B).
        return if la == lb { "same" } else { "relative" };
    }
    let d = (na as i16 - nb as i16).unsigned_abs() as i16;
    let ring = d.min(12 - d);
    match ring {
        1 if la == lb => "adjacent",
        2 if la == lb => "energy_boost_plus2",
        _ => "clash_risk",
    }
}

/// Alerte harmonique entre deux clés Camelot (règles 7 et 13 du [`SYSTEM_PROMPT`]).
///
/// `"compatible"` si même clé, si écart de ±1 sur la roue (quinte montante/descendante, bouclage
/// `12 ↔ 1`) ou si `A ↔ B` du même numéro (relatif majeur/mineur) ; `"protect_chorus_other"` sur un
/// écart de **+2 pas** de même mode (l'`A.other` doit être creusé à -4.5 dB et coupé sous les
/// refrains de `B.vocals`) ; `"clash_risk"` au-delà (3 pas et plus, ou 2 pas de modes opposés).
/// Une clé absente ou illisible ne bloque jamais la génération : on répond `"compatible"` (le
/// modèle garde la main sur l'audace).
fn harmonic_alert(a: Option<&str>, b: Option<&str>) -> &'static str {
    match harmonic_relation(a, b) {
        "energy_boost_plus2" => "protect_chorus_other",
        "clash_risk" => "clash_risk",
        _ => "compatible",
    }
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

/// Seuil d'assise rythmique (ALC-406) : la batterie « porte » le morceau à partir de 40/100.
const DRUM_ACTIVITY_THRESHOLD: u8 = 40;

/// Première mesure où la batterie dépasse le seuil d'assise (ALC-406) — `firstDrumBar` : repère de
/// la première assise rythmique du duo. `0` = aucune batterie détectée (ou carte absente).
fn first_drum_bar(map: &[BarEnergyBlock]) -> u32 {
    map.iter()
        .find(|blk| blk.drums >= DRUM_ACTIVITY_THRESHOLD)
        .map(|blk| blk.bar_start)
        .unwrap_or(0)
}

/// Plafond du nombre de plages chantées transmises au modèle (ALC-412) — aligné sur le plafond
/// frontend (`MAX_VOCAL_SPANS`), pour que le prompt reste compact.
const MAX_PROMPT_VOCAL_SPANS: usize = 32;

/// Plages chantées NETTOYÉES d'une platine (ALC-412).
///
/// Le frontend envoie des mesures entières, mais rien n'oblige un appelant (partition collée, test,
/// payload ancien) à être propre : ici `start_bar == 0` (illisible) est **écarté**, un `end_bar`
/// antérieur à `start_bar` est remonté au `start_bar`, l'ordre chronologique est rétabli, les plages
/// qui se chevauchent ou se touchent sont **fusionnées** et la liste est plafonnée à
/// [`MAX_PROMPT_VOCAL_SPANS`]. Jamais de panique, jamais de flottant, jamais de mesure `0` transmise
/// au modèle (`bar >= 1` est un contrat du schéma de sortie).
fn normalized_vocal_spans(m: &DeckMeta) -> Vec<VocalSpan> {
    let mut spans: Vec<VocalSpan> = m
        .vocal_spans
        .iter()
        .filter(|s| s.start_bar >= 1)
        .map(|s| VocalSpan {
            start_bar: s.start_bar,
            end_bar: s.end_bar.max(s.start_bar),
        })
        .collect();
    spans.sort_by_key(|s| (s.start_bar, s.end_bar));
    let mut out: Vec<VocalSpan> = Vec::with_capacity(spans.len().min(MAX_PROMPT_VOCAL_SPANS));
    for span in spans {
        match out.last_mut() {
            // `+ 1` : deux plages séparées par exactement une mesure vide sont en réalité une phrase
            // (micro-respiration déjà refermée côté frontend) — on les fusionne sans trou artificiel.
            Some(last) if span.start_bar <= last.end_bar + 1 => {
                if span.end_bar > last.end_bar {
                    last.end_bar = span.end_bar;
                }
            }
            _ => out.push(span),
        }
    }
    out.truncate(MAX_PROMPT_VOCAL_SPANS);
    out
}

/// Première mesure chantée déduite des `vocalSpans` (ALC-412) — résolution d'UNE mesure, donc bien plus
/// précise que le premier bloc de 8 mesures. `0` = aucune plage transmissible.
fn first_vocal_bar_from_spans(m: &DeckMeta) -> u32 {
    normalized_vocal_spans(m)
        .first()
        .map(|s| s.start_bar)
        .unwrap_or(0)
}

/// Première voix d'une platine (ALC-412) : les `vocalSpans` font foi quand ils sont présents,
/// sinon repli sur le premier bloc de `barEnergyMap` au-dessus du seuil d'activité (ALC-311).
fn first_vocal_bar_of(m: &DeckMeta) -> u32 {
    let from_spans = first_vocal_bar_from_spans(m);
    if from_spans >= 1 {
        from_spans
    } else {
        first_vocal_bar(&m.bar_energy_map)
    }
}

/// Densité vocale d'une platine (ALC-406) : pourcentage de blocs énergétiques où la voix dépasse le
/// seuil d'activité ([`VOCAL_ACTIVITY_THRESHOLD`]). Sans carte énergétique, repli sur
/// `vocalActivityRatio` (0..1 côté télémétrie) ; sans rien, `0`.
fn vocal_density(map: &[BarEnergyBlock], ratio: Option<f64>) -> u32 {
    if map.is_empty() {
        return ratio
            .map(|r| (r.clamp(0.0, 1.0) * 100.0).round() as u32)
            .unwrap_or(0);
    }
    let sung = map
        .iter()
        .filter(|b| b.vocals >= VOCAL_ACTIVITY_THRESHOLD)
        .count();
    ((sung as f64 / map.len() as f64) * 100.0).round() as u32
}

/// Fiche d'une platine dans le `pairSummary` (ALC-406) : métadonnées + repères structurels déduits
/// automatiquement de `barEnergyMap` (`firstDrumBar`, `firstVocalBar`, `peakBar`, `vocalDensity`) et
/// la carte énergétique elle-même, exposée blocs par blocs au modèle.
/// ALC-412 : `firstVocalBar` est désormais déduit en priorité des `vocalSpans` (résolution d'UNE
/// mesure), et les plages chantées sont exposées telles quelles au modèle.
fn deck_summary(m: &DeckMeta) -> serde_json::Value {
    // ALC-412 : les plages chantées réelles (`vocalSpans`, résolution d'une mesure) font foi pour
    // `firstVocalBar` ; la carte par blocs de 8 mesures ne sert plus que de repli.
    let vocal_spans = normalized_vocal_spans(m);
    serde_json::json!({
        "artist": m.artist.clone(),
        "title": m.title.clone(),
        "genre": m.genre.clone(),
        "bpm": (m.bpm * 10.0).round() / 10.0,
        "camelot": m.camelot_key.clone(),
        "firstDrumBar": first_drum_bar(&m.bar_energy_map),
        "firstVocalBar": first_vocal_bar_of(m),
        "firstVocalBarSource": if first_vocal_bar_from_spans(m) >= 1 { "vocalSpans" } else { "barEnergyMap" },
        "peakBar": peak_bar(&m.bar_energy_map),
        "vocalDensity": vocal_density(&m.bar_energy_map, m.vocal_activity_ratio),
        "vocalSpans": vocal_spans
            .iter()
            .map(|s| serde_json::json!({ "startBar": s.start_bar, "endBar": s.end_bar }))
            .collect::<Vec<_>>(),
        "barEnergyMap": m
            .bar_energy_map
            .iter()
            .map(|b| {
                serde_json::json!({
                    "barStart": b.bar_start,
                    "barEnd": b.bar_end,
                    "drums": b.drums,
                    "bass": b.bass,
                    "other": b.other,
                    "vocals": b.vocals,
                    "tag": b.tag,
                })
            })
            .collect::<Vec<_>>(),
    })
}

/// Fiche acoustique structurée du duo (ALC-406) — le bloc JSON `pairSummary` du message `user`.
///
/// Entièrement calculée **côté Rust** (relation harmonique, alerte, portée utile, repères et densité
/// vocale déduits de chaque `barEnergyMap`) : aucune valeur n'est interpolée dans le `SYSTEM_PROMPT`,
/// qui reste 100 % statique pour préserver le prompt caching OpenRouter.
fn pair_summary(a: &DeckMeta, b: &DeckMeta) -> serde_json::Value {
    let master = 0.5 * (a.bpm.abs() + b.bpm.abs());
    let delta = if a.bpm.abs() > 0.0 {
        ((b.bpm - a.bpm) / a.bpm * 100.0).abs()
    } else {
        0.0
    };
    serde_json::json!({
        "masterBpm": (master * 10.0).round() / 10.0,
        "bpmDeltaPercent": (delta * 100.0).round() / 100.0,
        "camelotA": a.camelot_key.clone(),
        "camelotB": b.camelot_key.clone(),
        "harmonicRelation": harmonic_relation(a.camelot_key.as_deref(), b.camelot_key.as_deref()),
        "harmonicAlert": harmonic_alert(a.camelot_key.as_deref(), b.camelot_key.as_deref()),
        "targetMashupBars": target_mashup_bars(a, b),
        "deckA": deck_summary(a),
        "deckB": deck_summary(b),
    })
}

/// Construit le prompt (**user uniquement** — le `SYSTEM_PROMPT` reste 100 % statique pour préserver
/// le Prompt Caching OpenRouter) : spécialité + télémétrie A/B + directive de la règle active et sa
/// directive secondaire proche + **2 exemples de référence** (partitions utilisateur notées
/// `rating >= 4`, complétées par `bootstrap_scores.json`) + jusqu'à 2 contre-exemples annotés.
/// Réutilisé par l'appel OpenRouter.
fn build_chef_prompt(
    specialty: &str,
    a: &DeckMeta,
    b: &DeckMeta,
    rules: &[crate::library::MashupRule],
    neighbors: &[crate::library::ArrangementScore],
    negatives: &[(String, String, i64)],
) -> String {
    let directive = resource_prompt_directive(specialty);
    let names = rules
        .iter()
        .map(|r| r.name.clone())
        .collect::<Vec<_>>()
        .join(", ");
    // ALC-405 : few-shot hybride — les réussites utilisateur (4–5★) d'abord, le bootstrap en
    // complément pour garantir 2 exemples exploitables même sur une base vide.
    let examples = reference_examples(specialty, a, b, neighbors);
    let few = examples
        .iter()
        .enumerate()
        .map(|(i, (title, json))| format!("Exemple {} — {} : {json}", i + 1, title))
        .collect::<Vec<_>>()
        .join("\n");
    // ALC-405 : jusqu'à 2 contre-exemples annotés (rating <= 2 + dj_note), injectés dans le `user`.
    let negatives_block = if negatives.is_empty() {
        String::new()
    } else {
        let lignes = negatives
            .iter()
            .take(NEGATIVE_TARGET)
            .map(|(title, note, rating)| format!("- {title} (rating {rating}) : {note}"))
            .collect::<Vec<_>>()
            .join("\n");
        format!("\nCONTRE-EXEMPLES À ÉVITER (notes du DJ, rating <= 2) :\n{lignes}\n")
    };
    // ALC-405 : directive secondaire — une règle voisine en tempo et en mode, sans doublon.
    let secondary_block = match secondary_directive(
        specialty,
        0.5 * (a.bpm + b.bpm),
        a.camelot_key
            .as_deref()
            .map(|k| k.trim().to_uppercase().ends_with('A'))
            .unwrap_or(false),
    ) {
        Some(d) => format!(
            "\nDirective secondaire proche (spécialité {} — règle voisine en tempo et en mode) : {}",
            d.specialty, d.directive
        ),
        None => String::new(),
    };
    // ALC-303 : deux champs calculés côté Rust, explicitement nommés dans le payload pour que le
    // modèle les lise sans les recalculer — `totalBars` (couverture ≥ 80 %, règle 6) et
    // `harmonicAlert` (garde-fou anti-clash, règle 7).
    // ALC-311 : trois repères structurels de plus — `firstVocalBarB` (accroche ≤ 17, règle 8),
    // `peakBarA` / `peakBarB` (refrain de B sur refrain de A, règle 8 et tissage règle 9).
    let duo = format!(
        "Mesures utiles du duo : totalBars={}. Harmonie A/B : harmonicAlert=\"{}\". \
Repères structurels (vocalSpans = plages chantées réelles à la résolution d'UNE mesure ; barEnergyMap = carte d'énergie par blocs de 8 mesures) : firstVocalBarB={} (première voix de B), \
peakBarA={} (refrain de A), peakBarB={} (refrain de B) — aligne peakBarB sur peakBarA via sourceStartBar \
(règle 8) et fais entrer B au plus tard 8 à 16 mesures après le début (entryBar <= 17).",
        total_bars_of(a, b),
        harmonic_alert(a.camelot_key.as_deref(), b.camelot_key.as_deref()),
        first_vocal_bar_of(b),
        peak_bar(&a.bar_energy_map),
        peak_bar(&b.bar_energy_map)
    );
    let summary = pair_summary(a, b);
    // ALC-420 : le texte descriptif cite le creux RÉEL — celui que le moteur appliquera (règle
    // active, bornée par le plancher du verrou harmonique) et non une valeur figée. Le prompt
    // `user` peut porter une donnée de session ; le `SYSTEM_PROMPT` reste 100 % statique.
    let rule = rules.iter().find(|r| r.specialty == specialty);
    let dsp: serde_json::Value = rule
        .and_then(|r| serde_json::from_str(&r.dsp_params_json).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    let harmony_alert = harmonic_alert(a.camelot_key.as_deref(), b.camelot_key.as_deref());
    let duck_gain = effective_duck_db(harmony_alert, dsp.get("duckGainDb").and_then(|v| v.as_f64()));
    let duck_freq = dsp
        .get("duckFreqHz")
        .and_then(|v| v.as_f64())
        .unwrap_or(DUCK_DEFAULT_FREQ_HZ);
    format!(
        "Spécialité mashup : {specialty}.\n{}\n{}\n{duo}\nFICHE ACOUSTIQUE STRUCTURÉE (pairSummary, calculée côté Rust — lis-la sans la recalculer ; les repères firstDrumBar / firstVocalBar / peakBar et la vocalDensity sont déduits de barEnergyMap) : {summary}\nRègles actives : {names}.\nDirective de la règle active : {directive}{secondary_block}\nRÈGLE STRICTE (ne jamais violer) : sur la platine INSTRUMENTALE / OST, le stem other (AUTRE) DOIT rester actif sur toute la timeline — jamais muté — car il porte la mélodie identifiable du titre ; laisse la place à la voix exclusivement par le ducking EQ (duckGainDb {duck_gain} dB @ {duck_freq} Hz — valeur RÉELLE de ce duo, alerte harmonique {harmony_alert}) sur other, jamais en coupant other. Structure l'arc en 4 actes : M1 intro OST (other actif), entrée vocale sur un bloc complet de 8 mesures, refrain plein, break instrumental OST (~8 mesures) sans voix, reprise finale avec voix.\nRAPPEL DES LOIS PHYSIQUES (jamais violées) : zéro double basse (`bass` interdit simultanément sur deckA et deckB), zéro collision vocale (`vocals` interdit simultanément des deux côtés hors appel-réponse court sans chevauchement), zéro bloc redondant (deux repères consécutifs de timeline ne peuvent pas avoir exactement les mêmes stems ET les mêmes filtres), toute voix sous `hpfHz` 115-130 Hz.\nRappel de contrat : toute rampe de filtre reste dans `rampBeats` ∈ 0.25..16 (jamais 32).\nEXEMPLES DE RÉFÉRENCE À IMITER ({n_ex} partitions) :\n{few}\n{negatives_block}Génère la partition d'arrangement JSON (version 1.0) : timeline avec bar >= 1 et stems parmi vocals, drums, bass, other.",
        telemetry_line("Platine A", a),
        telemetry_line("Platine B", b),
        n_ex = examples.len()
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

/// Titre par défaut d'une partition (ALC-407) : jamais un titre sec « Mashup 8A × 11B » — la base
/// [`default_score_title`] est enrichie de la spécialité détectée quand elle est connue.
fn default_score_title_with_specialty(a: &DeckMeta, b: &DeckMeta, specialty: &str) -> String {
    let base = default_score_title(a, b);
    if specialty.trim().is_empty() {
        base
    } else {
        format!("{base} — {specialty}")
    }
}

/// Normalise les métadonnées d'une partition venue du modèle (ALC-309).
///
/// DeepSeek V4.1 Flash **omet** ou **type autrement** `version` (`1`, `1.0`, `null`) et `title` :
/// la partition était pourtant valide et se faisait rejeter, avec bascule en repli hors-ligne.
/// Ici : `version` forcé à `"1.0"` (sauf une version explicitement différente, laissée à la
/// validation), `title` rempli depuis le duo s'il est absent ou vide, et `action: "STEMS"` posé
/// sur chaque repère de `timeline` qui n'en porte pas. Appelé **avant** la validation.
fn normalize_metadata(v: &mut serde_json::Value, default_title: &str, ctx: &ScoreContext) {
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
    } else if let (Some(current), Some((real_a, real_b))) = (
        obj.get("title").and_then(|t| t.as_str()).map(str::to_string),
        extract_camelot_pair(default_title),
    ) {
        // ALC-423 — le titre porte les clés RÉELLEMENT transmises en entrée : un couple venu d'un
        // exemple du prompt (`8A × 11B` figé) est remplacé par celui du duo, la spécialité est gardée.
        if let Some((said_a, said_b)) = extract_camelot_pair(&current) {
            if said_a != real_a || said_b != real_b {
                let fixed = replace_ci(
                    &replace_ci(&current, &format!("{said_a} × {said_b}"), &format!("{real_a} × {real_b}")),
                    &format!("{said_a}×{said_b}"),
                    &format!("{real_a} × {real_b}"),
                );
                obj.insert("title".to_string(), serde_json::json!(fixed));
            }
        }
    }
    // ALC-407 : `archetype` et `creativeConcept` ne doivent jamais manquer — le modèle les omet
    // régulièrement. On les complète depuis la spécialité détectée et le niveau d'alerte harmonique.
    let archetype_ok = matches!(
        obj.get("archetype"),
        Some(serde_json::Value::String(s)) if !s.trim().is_empty()
    );
    if !archetype_ok {
        obj.insert(
            "archetype".to_string(),
            serde_json::json!(archetype_for(ctx.specialty)),
        );
    }
    let concept_ok = matches!(
        obj.get("creativeConcept"),
        Some(serde_json::Value::String(s)) if !s.trim().is_empty()
    );
    if !concept_ok {
        let archetype = archetype_for(ctx.specialty);
        obj.insert(
            "creativeConcept".to_string(),
            serde_json::json!(creative_concept_for(ctx.specialty, archetype, ctx.harmonic_alert)),
        );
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

/// Signature d'un repère de timeline (ALC-406) : stems de `deckA` + stems de `deckB` + `crossfader` +
/// `filterA` + `filterB`. Deux repères de même signature sont **strictement redondants**.
fn cue_signature(cue: &serde_json::Value) -> String {
    let stems = |key: &str| -> Vec<String> {
        cue.get(key)
            .and_then(|d| d.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default()
    };
    let filter = |key: &str| -> String {
        cue.get(key)
            .map(|f| serde_json::to_string(f).unwrap_or_default())
            .unwrap_or_default()
    };
    format!(
        "{:?}|{:?}|{}|{}|{}",
        stems("deckA"),
        stems("deckB"),
        cue.get("crossfader").map(|c| c.to_string()).unwrap_or_default(),
        filter("filterA"),
        filter("filterB")
    )
}

/// Déduplication **stricte** (ALC-406) : écarte tout repère consécutif qui duplique exactement les
/// stems, le crossfader et les filtres du repère conservé précédent. Un repère qui revient en arrière
/// (arc non croissant) est laissé intact : c'est au validateur de le refuser, jamais au nettoyage de
/// le masquer. Extraite en fonction (ALC-413) pour être **relancée** après chaque passe de nettoyage.
/// Retourne le nombre de repères écartés.
fn dedupe_timeline_strict(tl: &mut Vec<serde_json::Value>) -> u32 {
    let mut dropped = 0u32;
    let mut previous: Option<(i64, String)> = None;
    tl.retain(|cue| {
        let bar = cue.get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
        let sig = cue_signature(cue);
        let redundant = previous
            .as_ref()
            .map(|(prev_bar, prev_sig)| bar > *prev_bar && *prev_sig == sig)
            .unwrap_or(false);
        previous = Some((bar, sig));
        if redundant {
            dropped += 1;
        }
        !redundant
    });
    dropped
}

/// Les stems du repère `short` sont-ils tous contenus dans ceux du repère `long` (platine par platine) ?
/// Sert au nettoyage des clignotements d'une mesure (ALC-413) : un repère sans voix dont les stems sont
/// inclus dans la scène suivante n'apporte aucune information, il est absorbé.
fn stems_subset_of(short: &serde_json::Value, long: &serde_json::Value) -> bool {
    ["deckA", "deckB"].iter().all(|deck| {
        let own = short
            .get(*deck)
            .and_then(|d| d.as_array())
            .map(|a| a.iter().filter_map(|s| s.as_str()).collect::<Vec<_>>())
            .unwrap_or_default();
        let other = long
            .get(*deck)
            .and_then(|d| d.as_array())
            .map(|a| a.iter().filter_map(|s| s.as_str()).collect::<Vec<_>>())
            .unwrap_or_default();
        own.iter().all(|s| other.contains(s))
    })
}

/// Contexte du duo transmis aux garde-fous post-génération (ALC-407) : spécialité détectée, niveau
/// d'alerte harmonique (`harmonic_alert`) et rôles des deux platines. Il permet d'appliquer le
/// **verrou harmonique** et de compléter `archetype` / `creativeConcept` / `title` sans dépendre du
/// contenu du modèle (qui peut les omettre).
#[derive(Clone)]
struct ScoreContext<'a> {
    specialty: &'a str,
    harmonic_alert: &'a str,
    role_a: &'a str,
    role_b: &'a str,
    /// ALC-412 : plages chantées RÉELLES de chaque platine (mesures 1-indexées, déjà nettoyées par
    /// [`normalized_vocal_spans`]). Elles arment le snap anti-guillotine (étape 5) et le recalage de
    /// l'intro de B (étape 7). Vides = télémétrie sans `vocalSpans` → aucun de ces garde-fous ne
    /// s'applique (comportement d'ALC-407 strictement conservé).
    vocal_spans_a: Vec<VocalSpan>,
    vocal_spans_b: Vec<VocalSpan>,
}

impl Default for ScoreContext<'_> {
    fn default() -> Self {
        Self {
            specialty: "",
            harmonic_alert: "compatible",
            role_a: "instrumental",
            role_b: "vocal",
            vocal_spans_a: Vec::new(),
            vocal_spans_b: Vec::new(),
        }
    }
}

impl ScoreContext<'_> {
    /// Platine qui porte la voix — la « platine secondaire » du verrou harmonique (nominalement B ;
    /// A quand la partition lui confie le rôle vocal, ex. `genre-flip`).
    fn vocal_deck(&self) -> &'static str {
        if is_vocal_role(self.role_b) || !is_vocal_role(self.role_a) {
            "deckB"
        } else {
            "deckA"
        }
    }

    /// Platine d'assise rythmique (l'autre).
    fn rhythm_deck(&self) -> &'static str {
        if self.vocal_deck() == "deckB" {
            "deckA"
        } else {
            "deckB"
        }
    }

    /// Le verrou harmonique s'applique dès que l'écart Camelot n'est plus franchement compatible
    /// (+2 pas → `protect_chorus_other`, ≥ 3 pas ou modes opposés → `clash_risk`).
    fn harmony_locked(&self) -> bool {
        self.harmonic_alert != "compatible"
    }
}

/// Rôle de platine qui porte une voix — vocabulaire émis par [`deck_roles`].
fn is_vocal_role(role: &str) -> bool {
    matches!(role, "vocal" | "vocal-lead")
}

/// ALC-413 — cadrage compact du mashup (fin des timelines « ping-pong ») : une partition reste
/// **jouable**, pas une succession de clignotements. Au-delà de [`MAX_TIMELINE_BARS`] mesures ou
/// [`MAX_TIMELINE_CUES`] repères, la partition est tronquée dans la fenêtre [`OUTRO_CUTOFF_BAR`] et
/// fermée par un unique bloc Outro filtré.
const MIN_VOCAL_BLOCK_BARS: i64 = 4;
/// ALC-416 — plafond de durée d'un bloc vocal CONTINU : au-delà, la voix respire (sas neutre de deux
/// mesures) avant de reprendre. Seize mesures de chant d'affilée suffisent largement.
const MAX_VOCAL_BLOCK_BARS: i64 = 16;
/// ALC-416 — mesure de respiration minimale imposée par le plafond ci-dessus (sas neutre).
const VOCAL_BLOCK_BREATH_BARS: i64 = 2;
/// ALC-416 — un filtre `hpf` est **destructeur** dès qu'il mord dans le corps de la batterie ou de la
/// voix lead (≥ 220 Hz) : il vide le morceau au lieu de le nettoyer.
const DESTRUCTIVE_HPF_HZ: f64 = 220.0;
/// Bord BAS du contrat vocal (règle 14 : toute voix porte un `hpf` entre 115 et 130 Hz).
const VOCAL_HPF_FLOOR_HZ: f64 = 115.0;
/// ALC-416 — fermeture d'outro : passe-bas au plus à 1 400 Hz, rampe d'au moins 12 temps.
const OUTRO_LPF_MAX_HZ: f64 = 1_400.0;
const OUTRO_LPF_MIN_RAMP_BEATS: f64 = 12.0;
/// ALC-416 — un `sourceStartBar` resté à 1 est recalé dès que la première plage chantée RÉELLE
/// commence à la mesure [`MIN_VOCAL_ENTRY_REALIGN_BAR`] ou plus loin (il démarrerait sur un silence).
const MIN_VOCAL_ENTRY_REALIGN_BAR: u32 = 2;
/// ALC-416 — vocabulaire de repère SANS voix reconnu comme cohérent (respiration, sas, outro…).
const BREATH_LABEL_HINTS: [&str; 8] = [
    "respiration",
    "sas",
    "outro",
    "break",
    "pont",
    "silence",
    "instrumental",
    "solo",
];
/// Racines de vocabulaire qui annoncent une VOIX dans un libellé (« Voix A », « Refrain B »…).
const VOICE_LABEL_ROOTS: [&str; 6] = ["voix", "refrain", "chant", "vocal", "acapella", "duo"];
/// Durée minimale d'une plage chantée pour être jugée « réelle » lors du recalage de l'intro de B : un
/// micro-span d'UNE mesure en tout début de piste est du souffle résiduel, jamais un couplet.
const MIN_VOCAL_SPAN_BARS: u32 = 2;
const MAX_TIMELINE_BARS: i64 = 104;
const MAX_TIMELINE_CUES: usize = 14;
const OUTRO_CUTOFF_BAR: i64 = 96;

/// ALC-416 — la mention « voix »/« refrain » d'un libellé désigne-t-elle CETTE platine ? On cherche la
/// racine de vocabulaire puis la lettre de platine qui suit (séparateurs `+ - :` tolérés) : « Voix A »
/// oui, « Refrains narratifs » non (la racine est suivie d'autre chose).
fn mentions_voice_of(segment: &str, deck: char) -> bool {
    let low = segment.to_lowercase();
    VOICE_LABEL_ROOTS.iter().any(|root| {
        low.match_indices(root).any(|(i, _)| {
            low[i + root.len()..]
                .trim_start_matches([' ', '+', '-', ':', '\u{2013}'])
                .starts_with(deck)
        })
    })
}

/// ALC-416 — le libellé décrit-il déjà ce qu'est un repère SANS voix (respiration, sas, outro…) ?
fn label_is_breath_coherent(label: &str) -> bool {
    let low = label.to_lowercase();
    BREATH_LABEL_HINTS.iter().any(|h| low.contains(h))
}

/// ALC-416 — **cohérence sémantique d'un libellé** : purge les mentions de la voix d'une platine qui ne
/// chante PAS sur ce repère (« Refrain A + voix B » sans `A.vocals` → « voix B ») et remplace un libellé
/// qui annonce du chant alors qu'aucune platine ne chante par un libellé de respiration/sas/outro.
///
/// Un libellé n'est JAMAIS vidé : à défaut de mieux, il est conservé tel quel. Pur et **idempotent** —
/// rend `true` seulement quand le texte a réellement changé.
fn normalize_cue_label(cue: &mut serde_json::Value, deck_a_sings: bool, deck_b_sings: bool) -> bool {
    let Some(label) = cue.get("label").and_then(|l| l.as_str()).map(str::to_string) else {
        return false;
    };
    let mut parts: Vec<&str> = label
        .split('+')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();
    parts.retain(|p| !((!deck_a_sings && mentions_voice_of(p, 'a')) || (!deck_b_sings && mentions_voice_of(p, 'b'))));
    let mut out = parts.join(" + ");
    if out.is_empty() {
        out = match (deck_a_sings, deck_b_sings) {
            (true, true) => "Duo A + B".to_string(),
            (true, false) => "Chant A".to_string(),
            (false, true) => "Chant B".to_string(),
            // Repère sans voix : le libellé doit dire ce qu'il EST, jamais ce qu'il n'est pas.
            (false, false) if label_is_breath_coherent(&label) => label.clone(),
            (false, false) => "Respiration instrumentale".to_string(),
        };
    }
    if out == label {
        return false;
    }
    match cue.as_object_mut() {
        Some(obj) => {
            obj.insert("label".to_string(), serde_json::json!(out));
            true
        }
        None => false,
    }
}

/// ALC-416 — **filtre destructeur** : un `hpf` ≥ [`DESTRUCTIVE_HPF_HZ`] sur un repère qui porte `drums`
/// ou la voix lead est ramené au bord bas du contrat vocal ([`VOCAL_HPF_FLOOR_HZ`]) ; un `hpf` sur une
/// platine SANS batterie ni voix (nettoyage de `other`, tissage hybride) reste légitime et n'est pas
/// touché. Rend `true` quand le filtre a été corrigé.
fn clamp_destructive_hpf(cue: &mut serde_json::Value, deck: &str) -> bool {
    if !has_stem_of(cue, deck, "drums") && !has_stem_of(cue, deck, "vocals") {
        return false;
    }
    let key = if deck == "deckA" { "filterA" } else { "filterB" };
    let Some(f) = cue.get(key) else {
        return false;
    };
    if f.get("type").and_then(|t| t.as_str()) != Some("hpf") {
        return false;
    }
    let freq = f.get("freqHz").and_then(|x| x.as_f64()).unwrap_or(0.0);
    if !(freq >= DESTRUCTIVE_HPF_HZ) {
        return false;
    }
    match cue.get_mut(key).and_then(|f| f.as_object_mut()) {
        Some(obj) => {
            obj.insert("freqHz".to_string(), serde_json::json!(VOCAL_HPF_FLOOR_HZ));
            true
        }
        None => false,
    }
}

/// Lecture d'un stem dans un repère — même loi que la fermeture `has_stem` d'`enforce_physical_laws`,
/// déclinée en fonction libre pour les passes qui ne peuvent pas capturer la fermeture (borrowck).
fn has_stem_of(cue: &serde_json::Value, deck: &str, stem: &str) -> bool {
    cue.get(deck)
        .and_then(|d| d.as_array())
        .map(|a| a.iter().any(|s| s.as_str() == Some(stem)))
        .unwrap_or(false)
}

/// ALC-417 — la voix ne s'éteint pas dans les six dernières mesures : l'outro doit s'installer sur un
/// socle déjà seul, sans chanteur qui traîne jusqu'au dernier repère.
const FINAL_BREATH_BARS: i64 = 6;

/// ALC-427 / ALC-454 — CONTREPOINT DE SILENCES : profondeur du trou rythmique posé juste avant une entrée
/// vocale sous `clash_risk`. Le trou n'est jamais un silence mort : l'accompagnement s'y maintient, filtré
/// en passe-haut ([`NEGATIVE_SPACE_HPF_HZ`]) et sans ses assises (`drums`, `bass`) — la voix qui arrive
/// s'entend d'autant plus, et le geste reste un contraste, pas une coupure.
const NEGATIVE_SPACE_BARS: i64 = 2;
/// Passe-haut du `other` maintenu dans le trou : un nettoyage légitime sur une platine sans batterie ni
/// voix (la règle 20 l'autorise explicitement), jamais un filtre destructeur.
const NEGATIVE_SPACE_HPF_HZ: f64 = 280.0;
/// Rampe du passe-haut du contrepoint, en temps : le filtre s'ouvre en une demi-mesure (4 temps à 4/4)
/// au lieu de tomber d'un coup — et une rampe est OBLIGATOIRE pour un `hpf`/`lpf` (validateur du projet).
const NEGATIVE_SPACE_HPF_RAMP_BEATS: f64 = 4.0;
/// Le libellé qui identifie un repère de contrepoint — c'est lui qui rend la loi IDEMPOTENTE.
const NEGATIVE_SPACE_LABEL: &str = "Contrepoint de silences";
/// ALC-417 — plancher du creux d'égalisation (`duckGainDb`) sous harmonie verrouillée : `-4.5 dB`,
/// jamais adouci (un creux plus profond reste plus profond).
const DUCK_FLOOR_DB: f64 = -4.5;

/// ALC-417 — **plancher de ducking garanti sur l'objet retourné** : sous harmonie verrouillée, le creux
/// d'égalisation passe à `min(valeur courante, -4.5)` — donc jamais adouci s'il est déjà plus profond
/// (`-6.0` reste `-6.0`). Le conteneur `eq` est (re)créé s'il manque ou n'est pas un objet : la garantie
/// ne dépend ni de la présence ni de la forme de ce que le modèle a renvoyé. Loi pure, idempotente.
fn enforce_duck_floor(v: &mut serde_json::Value, harmonic_alert: &str) -> bool {
    if harmonic_alert == "compatible" {
        return false;
    }
    let Some(root) = v.as_object_mut() else {
        return false;
    };
    if !root.get("eq").map(|e| e.is_object()).unwrap_or(false) {
        root.insert("eq".to_string(), serde_json::json!({}));
    }
    let Some(eq) = root.get_mut("eq").and_then(|e| e.as_object_mut()) else {
        return false;
    };
    let current = eq.get("duckGainDb").and_then(|g| g.as_f64()).unwrap_or(0.0);
    let target = current.min(DUCK_FLOOR_DB);
    if !eq.contains_key("duckGainDb") || target < current {
        eq.insert("duckGainDb".to_string(), serde_json::json!(target));
        return true;
    }
    false
}

/// ALC-417 — un duo vocal dont la platine partenaire ne chante JAMAIS est déséquilibré. Verdict pur :
/// un **caméo** est possible si le rôle de la partenaire porte une voix, sinon l'arc doit **assumer le
/// vocal-swap** par un libellé explicite (on n'invente pas un chanteur sur une platine instrumentale).
#[derive(Debug, PartialEq, Eq)]
enum VocalDynamics {
    /// La partenaire chante déjà, ou personne ne chante : rien à corriger.
    Ok,
    /// La partenaire a une voix : lui donner un caméo d'au moins [`MIN_VOCAL_BLOCK_BARS`] mesures.
    Cameo,
    /// La partenaire est instrumentale : nommer le vocal-swap dans le libellé d'arc.
    SwapLabel,
}

fn vocal_dynamics(partner_role: &str, partner_sings: bool, lead_sings: bool) -> VocalDynamics {
    if !lead_sings || partner_sings {
        VocalDynamics::Ok
    } else if is_vocal_role(partner_role) {
        VocalDynamics::Cameo
    } else {
        VocalDynamics::SwapLabel
    }
}

/// ALC-417 — choisit le repère d'un caméo : sans voix d'aucun côté, assise (batterie ou basse) en place
/// sur la platine partenaire, d'au moins [`MIN_VOCAL_BLOCK_BARS`] mesures pour ne pas clignoter, assez
/// loin de l'outro pour ne pas coller à la fermeture ([`FINAL_BREATH_BARS`]), et jamais le dernier
/// repère. Le DERNIER candidat est retenu : un caméo se place tard dans l'arc, pas à l'intro.
fn cameo_cue_index(
    timeline: &[serde_json::Value],
    partner: &str,
    vocal: &str,
) -> Option<usize> {
    let last_bar = timeline
        .last()
        .and_then(|c| c.get("bar"))
        .and_then(|b| b.as_i64())
        .unwrap_or(0);
    let mut best: Option<usize> = None;
    for (i, cue) in timeline.iter().enumerate() {
        if has_stem_of(cue, vocal, "vocals") || has_stem_of(cue, partner, "vocals") {
            continue;
        }
        if !has_stem_of(cue, partner, "drums") && !has_stem_of(cue, partner, "bass") {
            continue;
        }
        let bar = cue.get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
        let Some(next_bar) = timeline
            .get(i + 1)
            .and_then(|c| c.get("bar"))
            .and_then(|b| b.as_i64())
        else {
            continue;
        };
        if next_bar - bar < MIN_VOCAL_BLOCK_BARS || last_bar - bar < FINAL_BREATH_BARS {
            continue;
        }
        best = Some(i);
    }
    best
}

/// ALC-420 — creux d'égalisation par défaut d'une règle métier quand elle n'en fournit pas.
const DUCK_DEFAULT_DB: f64 = -3.5;
/// ALC-420 — fréquence de ducking par défaut (le passe-bas du thème sous la voix).
const DUCK_DEFAULT_FREQ_HZ: f64 = 1800.0;

/// ALC-420 — **valeur de creux RÉELLE** pour un duo : celle de la règle active, bornée par le plancher
/// du verrou harmonique. C'est cette valeur que le prompt décrit, que le `creativeConcept` doit citer et
/// que la partition porte — une seule source, pour que le texte ne dise jamais autre chose que l'EQ.
fn effective_duck_db(harmonic_alert: &str, rule_duck_db: Option<f64>) -> f64 {
    let base = rule_duck_db.unwrap_or(DUCK_DEFAULT_DB);
    if harmonic_alert == "compatible" {
        base
    } else {
        base.min(DUCK_FLOOR_DB)
    }
}

/// ALC-420 — **durations annoncées dans un libellé** : la loi pure qui remet d'aplomb un libellé de
/// repère sur l'écart réel jusqu'au repère suivant. Deux formes reconnues, écrites par les gabarits et
/// par le modèle : la durée (`(8 mes)`, `(16 mesures)`) et la plage (`(M9–M48)`, `(M9 - M48)`).
///
/// `gap` = écart réel en mesures, `None` pour le DERNIER repère (la fin du morceau n'est pas bornée par
/// la timeline : une durée y serait une invention). Les parenthèses qui ne sont ni l'une ni l'autre
/// forme sont laissées intactes — un libellé est du texte, pas un gabarit.
fn align_label_to_gap(label: &str, gap: Option<i64>, bar: i64) -> String {
    let chars: Vec<char> = label.chars().collect();
    let mut out = String::with_capacity(label.len() + 8);
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] != '(' {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        let Some(close) = (i + 1..chars.len()).find(|k| chars[*k] == ')') else {
            out.push(chars[i]);
            i += 1;
            continue;
        };
        let inner: String = chars[i + 1..close].iter().collect();
        let body = inner.trim();
        let rewritten = rewrite_duration_mention(body, gap, bar);
        match rewritten {
            Some(text) => out.push_str(&text),
            None => {
                out.push('(');
                out.push_str(&inner);
                out.push(')');
            }
        }
        i = close + 1;
    }
    // ALC-420 : un sas ou une respiration annonce TOUJOURS sa durée réelle — c'est la transition dont
    // l'auditeur a besoin de connaître la longueur, et c'est ce qui rend la partition lisible.
    let out_lower = out.to_lowercase();
    let is_transition = out_lower.contains("sas") || out_lower.contains("respiration");
    let announces = out_lower.contains(" mes") || out_lower.contains("(m");
    if is_transition && !announces {
        if let Some(gap) = gap {
            out.push_str(&format!(" ({gap} mes)"));
        }
    }
    // Un libellé nettoyé ne garde ni espace final ni double espace (retrait d'une mention au milieu).
    out.trim_end().replace("  ", " ")
}

/// Reconnaît une mention de durée ou de plage entre parenthèses et la réécrit sur l'écart réel.
/// Rend `None` quand la parenthèse n'est ni l'une ni l'autre (texte libre, laissé tel quel).
fn rewrite_duration_mention(body: &str, gap: Option<i64>, bar: i64) -> Option<String> {
    let digits: String = body.chars().take_while(|c| c.is_ascii_digit()).collect();
    let rest = body[digits.len()..].trim_start();
    let is_mes = rest.eq_ignore_ascii_case("mes") || rest.eq_ignore_ascii_case("mesures");
    if !digits.is_empty() && is_mes {
        // Le vocabulaire de l'auteur est conservé (« mesures » reste « mesures ») : on ne corrige que
        // le nombre, jamais le style.
        let unit = if rest.eq_ignore_ascii_case("mesures") { "mesures" } else { "mes" };
        return match gap {
            // Le dernier repère n'a pas de fin bornée : la mention de durée disparaît.
            None => Some(String::new()),
            Some(g) => Some(format!("({g} {unit})")),
        };
    }
    // Plage de mesures `M12–M48` (tirets simples, demi-cadratins ou cadratins, espaces tolérés).
    let upper = body.to_uppercase();
    if let Some(rest) = upper.strip_prefix('M') {
        let start: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        let after_start = rest[start.len()..].trim_start_matches([' ', '-', '–', '—', '\u{2013}']);
        if !start.is_empty() && after_start.starts_with('M') {
            let end: String = after_start[1..].chars().take_while(|c| c.is_ascii_digit()).collect();
            if !end.is_empty() {
                return Some(match gap {
                    Some(g) => format!("(M{bar}–M{})", bar + g - 1),
                    None => format!("(M{bar}–fin)"),
                });
            }
        }
    }
    None
}

/// ALC-420 — **passe de cohérence des libellés** : chaque durée annoncée est recalculée sur l'écart réel
/// jusqu'au repère suivant. Les garde-fous structurels (sas insérés, coupures recollées) déplacent des
/// repères APRÈS que les libellés ont été écrits : sans cette passe, la partition annonce « (8 mes) » là
/// où il y en a 12, et l'auditeur ne peut plus se fier à ce qu'il lit.
fn align_timeline_labels(timeline: &mut [serde_json::Value]) -> u32 {
    let bars: Vec<i64> = timeline
        .iter()
        .map(|c| c.get("bar").and_then(|b| b.as_i64()).unwrap_or(0))
        .collect();
    let mut fixes = 0u32;
    for (i, cue) in timeline.iter_mut().enumerate() {
        let Some(label) = cue.get("label").and_then(|l| l.as_str()).map(str::to_string) else {
            continue;
        };
        let bar = bars[i];
        let gap = bars.get(i + 1).map(|next| *next - bar).filter(|g| *g > 0);
        let aligned = align_label_to_gap(&label, gap, bar);
        if aligned != label {
            if let Some(obj) = cue.as_object_mut() {
                obj.insert("label".to_string(), serde_json::json!(aligned));
                fixes += 1;
            }
        }
    }
    fixes
}

/// ALC-420 — **mention dB d'un texte descriptif** : remplace l'atténuation citée par la valeur RÉELLE du
/// creux (`eq.duckGainDb`). Le texte du modèle écrit volontiers « -4 dB » (ou « -3,5 dB ») alors que le
/// moteur applique -4.5 : le concept doit citer ce que l'oreille entendra. La virgule décimale française
/// est acceptée, et seule une mention d'atténuation est touchée (une fréquence en Hz, un ratio de tempo
/// ou un pourcentage ne le sont pas).
fn align_concept_attenuation(concept: &str, duck_db: f64) -> String {
    let keywords = ["creux", "duck", "atténuation", "attenuation", "atténu"];
    let bytes = concept.as_bytes();
    let mut out = String::with_capacity(concept.len() + 8);
    let mut cursor = 0usize;
    let mut i = 0usize;
    while i + 1 < bytes.len() {
        let is_db = (bytes[i] == b'd' || bytes[i] == b'D') && (bytes[i + 1] == b'b' || bytes[i + 1] == b'B');
        if !is_db {
            i += 1;
            continue;
        }
        // Remonte le nombre qui précède la mention (« -4 », « −4,5 », « 3.5 »), espaces tolérés.
        let mut end = i;
        while end > 0 && (bytes[end - 1] == b' ') {
            end -= 1;
        }
        let mut start = end;
        let mut seen_digit = false;
        while start > 0 {
            let ch = bytes[start - 1];
            if ch.is_ascii_digit() || ch == b'.' || ch == b',' {
                seen_digit = true;
                start -= 1;
            } else if (ch == b'-' || ch == b'+' || ch == 0xE2) && seen_digit {
                // Signe ASCII, ou premier octet du signe moins typographique « − » (E2 88 92).
                start -= 1;
                if ch == 0xE2 && start >= 2 {
                    start -= 2;
                }
                break;
            } else {
                break;
            }
        }
        if !seen_digit {
            i += 1;
            continue;
        }
        let number = &concept[start..end];
        if !number
            .replace(',', ".")
            .trim_start_matches(['-', '+', '−'])
            .parse::<f64>()
            .is_ok()
        {
            i += 1;
            continue;
        }
        // Le nombre n'est une FEATURE d'atténuation que si le texte parle de creux/duck juste avant :
        // une fréquence (Hz), un ratio de tempo ou un pourcentage ne sont jamais touchés.
        let context_start = concept[..start]
            .char_indices()
            .rev()
            .nth(60)
            .map(|(idx, _)| idx)
            .unwrap_or(0);
        let context = concept[context_start..start].to_lowercase();
        if keywords.iter().any(|k| context.contains(k)) {
            out.push_str(&concept[cursor..start]);
            out.push_str(&format!("{duck_db}"));
            cursor = end;
        }
        i = end.max(i + 1);
    }
    out.push_str(&concept[cursor..]);
    out
}

/// ALC-420 — **chapitrage vocal réel** : la phrase factuelle dérivée de la `timeline`, qui donne l'ordre
/// exact des entrées — la voix lead à sa première mesure chantée, et les relais de l'autre platine
/// UNIQUEMENT aux mesures où elle porte réellement `vocals` (jamais d'après un rôle supposé).
fn concept_vocal_chapters(
    timeline: &[serde_json::Value],
    vocal_deck: &str,
    bed_deck: &str,
) -> Option<String> {
    let bars_of = |deck: &str| -> Vec<i64> {
        timeline
            .iter()
            .filter(|c| has_stem_of(c, deck, "vocals"))
            .map(|c| c.get("bar").and_then(|b| b.as_i64()).unwrap_or(0))
            .collect()
    };
    let lead = bars_of(vocal_deck);
    let cameos = bars_of(bed_deck);
    if lead.is_empty() && cameos.is_empty() {
        return None;
    }
    let letter = |deck: &str| if deck == "deckB" { "B" } else { "A" };
    let mut parts: Vec<String> = Vec::new();
    if let Some(first) = lead.first() {
        parts.push(format!("entrée voix {} à M{first}", letter(vocal_deck)));
    }
    let shown: Vec<String> = cameos
        .iter()
        .take(3)
        .map(|b| format!("M{b}"))
        .collect();
    if !shown.is_empty() {
        parts.push(format!(
            "relais voix {} à {}",
            letter(bed_deck),
            shown.join(", ")
        ));
    }
    Some(format!("Chapitrage réel : {}.", parts.join(" ; ")))
}

/// ALC-420 — aligne le `creativeConcept` sur la partition réelle : la durée de creux citée devient celle
/// du `eq` effectif, une ouverture vocale faussement annoncée à M1 est corrigée (M1 instrumental), et le
/// chapitrage vocal réel est annexé. Rend `true` quand le texte a changé.
fn align_creative_concept(v: &mut serde_json::Value, ctx: &ScoreContext) -> bool {
    let Some(concept) = v
        .get("creativeConcept")
        .and_then(|c| c.as_str())
        .map(str::to_string)
    else {
        return false;
    };
    let duck = v
        .get("eq")
        .and_then(|e| e.get("duckGainDb"))
        .and_then(|g| g.as_f64())
        .unwrap_or(DUCK_DEFAULT_DB);
    let vocal = ctx.vocal_deck();
    let bed = ctx.rhythm_deck();
    let timeline = v.get("timeline").and_then(|t| t.as_array());
    let first_vocal = timeline
        .and_then(|tl| {
            tl.iter()
                .find(|c| has_stem_of(c, vocal, "vocals"))
                .and_then(|c| c.get("bar"))
                .and_then(|b| b.as_i64())
        });
    let chapters = timeline.and_then(|tl| concept_vocal_chapters(tl, vocal, bed));
    // ALC-423 — les FAITS de la partition scellée : aucun duo, aucune voix A, aucun thème conservé ni
    // aucune clé Camelot ne peuvent être affirmés contre la timeline. Les clés réelles sont lues sur le
    // titre (lui-même bâti sur les cartes d'entrée), jamais recopiées d'un exemple du prompt.
    let keys = v.get("title").and_then(|t| t.as_str()).and_then(extract_camelot_pair);
    let facts = timeline
        .map(|tl| concept_facts(tl, ctx, keys.clone()))
        .unwrap_or_default();
    let aligned = append_fact_annex(
        &repair_concept_claims(
            &align_concept_voice_claims(
                &align_concept_attenuation(&concept, duck),
                first_vocal,
                chapters.as_deref(),
                ctx.specialty,
            ),
            &facts,
        ),
        &facts,
    );
    if aligned == concept {
        return false;
    }
    match v.as_object_mut() {
        Some(obj) => {
            obj.insert("creativeConcept".to_string(), serde_json::json!(aligned));
            true
        }
        None => false,
    }
}

/// ALC-420 — corrige les affirmations d'ouverture vocale : un concept qui annonce une voix « dès M1 »
/// alors que la première mesure chantée est M9 ment sur la partition. Le chapitrage réel est annexé une
/// seule fois (marqueur stable, donc la passe est idempotente).
fn align_concept_voice_claims(
    concept: &str,
    first_vocal_bar: Option<i64>,
    chapters: Option<&str>,
    _specialty: &str,
) -> String {
    let mut text = concept.to_string();
    let lower = text.to_lowercase();
    let speaks_of_voice = lower.contains("voix") || lower.contains("vocal") || lower.contains("chant");
    if let Some(first) = first_vocal_bar {
        if first > 1 && speaks_of_voice {
            let claims = [
                "dès m1",
                "dès la m1",
                "dès la mesure 1",
                "dès l'intro",
                "dès l’intro",
                "dès le début",
            ];
            for claim in claims {
                if let Some(pos) = text.to_lowercase().find(claim) {
                    let end = pos + claim.len();
                    if text.is_char_boundary(pos)
                        && text.is_char_boundary(end)
                        && text[pos..end].eq_ignore_ascii_case(claim)
                    {
                        text = format!("{}à M{first}{}", &text[..pos], &text[end..]);
                    }
                }
            }
        }
    }
    // Le chapitrage annexé est remplacé (jamais empilé) : un seul, à jour.
    if let Some(chapters) = chapters {
        const MARKER: &str = "Chapitrage réel :";
        if let Some(pos) = text.find(MARKER) {
            let tail = text[pos..].find(". ").map(|p| pos + p + 2).unwrap_or(text.len());
            text = format!("{}{}", &text[..pos], &text[tail..]);
        }
        text = text.trim_end().to_string();
        if !text.is_empty() && !text.ends_with('.') {
            text.push('.');
        }
        text = format!("{text} {chapters}");
    }
    text
}

/// ALC-420 — nombre maximal de passes du scellement (deux suffisent : calage d'en-tête, puis snap
/// recalculé sur la projection corrigée).
const SEAL_MAX_PASSES: usize = 3;

// ── ALC-423 — STRUCTURE, HARMONIE ET TRAJECTOIRE : trois lois pures appliquées au scellement ────────
//
// 1. `flatten_micro_blocks` : une découpe de stems de 1 à 3 mesures est une « bascule hachée ». Les
//    micro-blocs SANS VOIX dont les deux voisins sont SANS VOIX sont absorbés (la phrase instrumentale
//    précédente continue) ; les autres sont reculés jusqu'au plancher, bornés par les mesures que la
//    phrase précédente doit garder. La respiration VOULUE d'ALC-416 (deux mesures entre deux blocs
//    chantés) est explicitement préservée.
// 2. `smooth_crossfader` : une valeur isolée de crossfader qui ne s'écarte que de quelques centièmes de
//    ses deux voisins est du bruit, pas une intention dramaturgique.
// 3. `camelot_pair_label` / `repair_concept_claims` : le concept et le titre parlent des clés Camelot
//    RÉELLEMENT transmises en entrée — jamais d'un `11B` de recopie.

/// Plancher de durée d'un repère (ALC-423) : en dessous, la bascule se recolle à la phrase voisine.
const MICRO_BLOCK_FLOOR_BARS: i64 = 4;
/// Écart de crossfader considéré comme du bruit (ALC-423).
const CROSSFADER_MICRO_STEP: f64 = 0.15;
/// Tolérance entre les deux voisins d'un repère isolé (ALC-423).
const CROSSFADER_NEIGHBOUR_TOLERANCE: f64 = 0.1;
/// Passes bornées du lissage : au-delà, la trajectoire est stable par construction.
const CROSSFADER_MAX_PASSES: usize = 5;

/// Libellé harmonique d'un duo, construit sur les clés RÉELLES : `8A × 10A (+2 crans)`.
/// Chaîne vide quand une clé manque ou est illisible — on n'invente jamais un degré.
fn camelot_pair_label(a: &str, b: &str) -> String {
    match (parse_camelot(a), parse_camelot(b)) {
        (Some((na, ma)), Some((nb, mb))) => {
            if na == nb && ma == mb {
                return format!("{} × {}", a.trim(), b.trim());
            }
            let hint = match harmonic_relation(Some(a), Some(b)) {
                "adjacent" => " (+1 cran)".to_string(),
                "energy_boost_plus2" => " (+2 crans)".to_string(),
                "relative" => " (relatif majeur/mineur)".to_string(),
                other if other == "same" => String::new(),
                _ => {
                    let d = (na as i16 - nb as i16).unsigned_abs() as i16;
                    format!(" ({} crans — distant)", d.min(12 - d))
                }
            };
            format!("{} × {}{}", a.trim(), b.trim(), hint)
        }
        _ => String::new(),
    }
}

/// Cherche les jetons Camelot (`8A`, `10B`, `1a`…) d'un texte et rend le premier couple trouvé.
/// Un jeton doit être isolé (ni lettre ni chiffre collé) pour être reconnu : `M8A` n'en est pas un.
fn extract_camelot_pair(text: &str) -> Option<(String, String)> {
    let chars: Vec<char> = text.chars().collect();
    let mut found: Vec<String> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if !chars[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && chars[i].is_ascii_digit() {
            i += 1;
        }
        if i - start > 2 || i >= chars.len() {
            continue;
        }
        let letter = chars[i].to_ascii_uppercase();
        if letter != 'A' && letter != 'B' {
            continue;
        }
        let before_ok = start == 0 || !chars[start - 1].is_alphanumeric();
        let after_ok = chars.get(i + 1).map(|c| !c.is_alphanumeric()).unwrap_or(true);
        if before_ok && after_ok {
            let digits: String = chars[start..i].iter().collect();
            let token = format!("{digits}{letter}");
            if !found.contains(&token) {
                found.push(token);
            }
        }
        i += 1;
    }
    match found.len() {
        0 => None,
        1 => Some((found[0].clone(), found[0].clone())),
        _ => Some((found[0].clone(), found[1].clone())),
    }
}

/// Remplacement insensible à la casse, sur des aiguilles ASCII (donc sans risque d'index UTF-8).
fn replace_ci(text: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() {
        return text.to_string();
    }
    let hay = text.as_bytes();
    let pat = needle.as_bytes();
    if pat.len() > hay.len() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i + pat.len() <= hay.len() {
        if hay[i..i + pat.len()].eq_ignore_ascii_case(pat) {
            out.push_str(replacement);
            i += pat.len();
        } else {
            // Copie d'UN caractère complet (jamais un octet d'un caractère multi-octets).
            let ch = text[i..].chars().next().unwrap_or('\u{0}');
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out.push_str(&text[i..]);
    out
}

/// Recolle les espaces et ponctuations laissés par une suppression de jeton (texte lu par un humain).
fn collapse_spaces(text: &str) -> String {
    let mut out = text.to_string();
    while out.contains("  ") {
        out = out.replace("  ", " ");
    }
    for (bad, good) in [(" .", "."), (" ,", ","), (" ;", ";"), (" ’", "’")] {
        out = out.replace(bad, good);
    }
    out.replace("( ", "(").replace(" )", ")")
}

/// Durée d'un repère : la mesure du suivant moins la sienne (le dernier n'a pas de durée).
fn cue_gap_bars(tl: &[serde_json::Value], index: usize) -> i64 {
    let bar = |i: usize| {
        tl.get(i)
            .and_then(|c| c.get("bar"))
            .and_then(|b| b.as_i64())
            .unwrap_or(0)
    };
    cue_gap_bars_of(bar(index), bar(index + 1))
}

fn cue_gap_bars_of(bar: i64, next_bar: i64) -> i64 {
    if next_bar > bar {
        next_bar - bar
    } else {
        0
    }
}

fn cue_has_vocals(cue: &serde_json::Value) -> bool {
    has_stem_of(cue, "deckA", "vocals") || has_stem_of(cue, "deckB", "vocals")
}

/// ALC-427 / ALC-454 — un repère de CONTREPOINT DE SILENCES est une découpe VOULUE (deux mesures de socle
/// en moins avant une entrée vocale, sous `clash_risk`) : la loi des micro-blocs ne l'absorbe pas et ne le
/// recule pas, comme elle épargne déjà la respiration de plafond vocal. Sans cette reconnaissance, les deux
/// lois se repousseraient à chaque passe (le plancher défait le trou, le contrepoint le repose).
fn is_negative_space_cue(cue: &serde_json::Value) -> bool {
    cue.get("label")
        .and_then(|l| l.as_str())
        .map(|l| l.starts_with(NEGATIVE_SPACE_LABEL))
        .unwrap_or(false)
}

/// ALC-423 — **aucune découpe hachée** : absorbe ou recale les micro-blocs de 1 à 3 mesures.
/// Rend le nombre de corrections (0 = partition déjà continue, donc idempotent).
fn flatten_micro_blocks(tl: &mut Vec<serde_json::Value>) -> u32 {
    let mut fixes = 0;
    // Passe 1 — ABSORPTION. Un micro-bloc SANS VOIX entouré de deux repères SANS VOIX est une découpe
    // purement instrumentale : on le retire, la phrase précédente continue (aucune voix n'est étendue,
    // aucun chevauchement ne peut naître).
    loop {
        let n = tl.len();
        if n < 3 {
            break;
        }
        let mut removed = false;
        for i in 1..n - 1 {
            let dur = cue_gap_bars(tl, i);
            if dur <= 0 || dur >= MICRO_BLOCK_FLOOR_BARS {
                continue;
            }
            if cue_has_vocals(&tl[i]) || cue_has_vocals(&tl[i - 1]) || cue_has_vocals(&tl[i + 1]) {
                continue;
            }
            if is_negative_space_cue(&tl[i]) {
                continue; // découpe voulue : on ne l'absorbe pas
            }
            tl.remove(i);
            fixes += 1;
            removed = true;
            break;
        }
        if !removed {
            break;
        }
    }
    // Passe 2 — PLANCHER. Les micro-blocs restants touchent une voix : les absorber étendrait un
    // chanteur (interdit), on les RECULE à la mesure qui leur donne [`MICRO_BLOCK_FLOOR_BARS`] mesures,
    // bornée par les mesures que la phrase précédente doit garder. Deux exceptions : la respiration
    // VOULUE d'ALC-416 (exactement deux mesures entre deux blocs chantés) et le dernier repère.
    let n = tl.len();
    for i in 1..n.saturating_sub(1) {
        let dur = cue_gap_bars(tl, i);
        if dur <= 0 || dur >= MICRO_BLOCK_FLOOR_BARS || cue_has_vocals(&tl[i]) {
            continue;
        }
        let prev_vocals = cue_has_vocals(&tl[i - 1]);
        let next_vocals = cue_has_vocals(&tl[i + 1]);
        if dur == VOCAL_BLOCK_BREATH_BARS && prev_vocals && next_vocals {
            continue; // respiration de plafond vocal : deux mesures sont l'intention, pas un défaut
        }
        if is_negative_space_cue(&tl[i]) {
            continue; // contrepoint de silences : deux mesures de contraste sont l'intention
        }
        let bar = tl[i].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
        let next_bar = tl[i + 1].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
        let prev_bar = tl[i - 1].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
        let wanted = next_bar - MICRO_BLOCK_FLOOR_BARS;
        if wanted < 1 || wanted - prev_bar < MICRO_BLOCK_FLOOR_BARS || wanted == bar {
            continue;
        }
        if let Some(obj) = tl[i].as_object_mut() {
            obj.insert("bar".to_string(), serde_json::json!(wanted));
            fixes += 1;
        }
    }
    if fixes > 0 {
        dedupe_timeline_strict(tl);
    }
    fixes
}

/// ALC-423 — **trajectoire de crossfader sobre** : une valeur intérieure qui ne s'écarte que de
/// [`CROSSFADER_MICRO_STEP`] de ses deux voisins — lesquels s'accordent à [`CROSSFADER_NEIGHBOUR_TOLERANCE`]
/// près — est remplacée par leur valeur. Un vrai mouvement (≥ 0.15) et la valeur du dernier repère sont
/// intacts.
fn smooth_crossfader(tl: &mut [serde_json::Value]) -> u32 {
    let mut fixes = 0;
    // Une seule passe peut déplacer une valeur voisine : on répète (borné) jusqu'au point fixe pour que
    // la trajectoire rendue au frontend soit stable et que la loi reste idempotente.
    for _ in 0..CROSSFADER_MAX_PASSES {
        let step = smooth_crossfader_once(tl);
        fixes += step;
        if step == 0 {
            break;
        }
    }
    fixes
}

fn smooth_crossfader_once(tl: &mut [serde_json::Value]) -> u32 {
    if tl.len() < 3 {
        return 0;
    }
    let values: Vec<Option<f64>> = tl
        .iter()
        .map(|c| c.get("crossfader").and_then(|x| x.as_f64()))
        .collect();
    let mut targets: Vec<(usize, f64)> = Vec::new();
    for i in 1..values.len() - 1 {
        let (Some(prev), Some(cur), Some(next)) = (values[i - 1], values[i], values[i + 1]) else {
            continue;
        };
        if (prev - next).abs() > CROSSFADER_NEIGHBOUR_TOLERANCE {
            continue;
        }
        if (cur - prev).abs() > CROSSFADER_MICRO_STEP || (cur - next).abs() > CROSSFADER_MICRO_STEP {
            continue;
        }
        // La valeur retenue est celle du repère PRÉCÉDENT : la trajectoire continue, elle n'invente
        // aucune intention intermédiaire.
        let target = ((prev * 100.0).round()) / 100.0;
        if (cur - target).abs() < 1e-9 {
            continue; // déjà lisse : la passe n'a rien à faire
        }
        targets.push((i, target));
    }
    let mut fixes = 0;
    for (i, v) in targets {
        if let Some(obj) = tl[i].as_object_mut() {
            obj.insert("crossfader".to_string(), serde_json::json!(v));
            fixes += 1;
        }
    }
    fixes
}

/// Ce que la partition SCELLÉE contient réellement (ALC-423) — la seule source du texte descriptif.
#[derive(Debug, Default, Clone, PartialEq)]
struct ConceptFacts {
    a_vocals: bool,
    b_vocals: bool,
    /// Le thème de l'assise (`other`) joue-t-il sous la voix principale ?
    bed_other_under_voice: bool,
    first_vocal_bar: Option<i64>,
    /// Filtre de fermeture du dernier repère : (type, freqHz, rampBeats).
    closing: Option<(String, f64, f64)>,
    /// Clés Camelot réellement transmises en entrée.
    keys: Option<(String, String)>,
}

fn concept_facts(tl: &[serde_json::Value], ctx: &ScoreContext, keys: Option<(String, String)>) -> ConceptFacts {
    let vocal = ctx.vocal_deck();
    let bed = ctx.rhythm_deck();
    let mut facts = ConceptFacts {
        keys,
        ..ConceptFacts::default()
    };
    for cue in tl {
        facts.a_vocals |= has_stem_of(cue, "deckA", "vocals");
        facts.b_vocals |= has_stem_of(cue, "deckB", "vocals");
        if has_stem_of(cue, vocal, "vocals") && has_stem_of(cue, bed, "other") {
            facts.bed_other_under_voice = true;
        }
        if facts.first_vocal_bar.is_none() && has_stem_of(cue, vocal, "vocals") {
            facts.first_vocal_bar = cue.get("bar").and_then(|b| b.as_i64());
        }
    }
    if let Some(last) = tl.last() {
        for deck in ["filterA", "filterB"] {
            let closing = last
                .get(deck)
                .and_then(|f| {
                    let kind = f.get("type").and_then(|t| t.as_str()).unwrap_or("none");
                    let hz = f.get("freqHz").and_then(|v| v.as_f64())?;
                    let ramp = f.get("rampBeats").and_then(|v| v.as_f64()).unwrap_or(4.0);
                    (kind != "none").then(|| (kind.to_string(), hz, ramp))
                });
            if closing.is_some() {
                facts.closing = closing;
                break;
            }
        }
    }
    facts
}

/// ALC-423 — corrige les affirmations que la timeline scellée contredit : un duo annoncé sans duo, un
/// thème `other` annoncé conservé alors qu'il est coupé sous la voix, et un couple de clés Camelot qui
/// n'est pas celui du duo réel. Le texte n'est jamais réécrit au-delà de ces jetons.
fn repair_concept_claims(concept: &str, facts: &ConceptFacts) -> String {
    let mut text = concept.to_string();
    if !(facts.a_vocals && facts.b_vocals) {
        // Les formules de duo disparaissent : le nom (« duo ») reste une voix seule, les jonctions
        // (« A+B », « en contre-chant ») sont retirées sans laisser de trou de ponctuation.
        text = replace_ci(&text, "duo", "voix seule");
        for token in ["a+b", "les deux voix", "contre-chant", "contrepoint"] {
            text = replace_ci(&text, token, "");
        }
        text = collapse_spaces(&text);
    }
    if !facts.bed_other_under_voice {
        for token in [
            "other conservé",
            "other maintenu",
            "other plein",
            "other intact",
            "sans coupure",
        ] {
            text = replace_ci(&text, token, "thème de l'assise coupé sous la voix");
        }
    }
    if let Some((real_a, real_b)) = &facts.keys {
        if let Some((said_a, said_b)) = extract_camelot_pair(&text) {
            if said_a != *real_a || said_b != *real_b {
                let label = camelot_pair_label(real_a, real_b);
                let label = if label.is_empty() {
                    format!("{real_a} × {real_b}")
                } else {
                    label
                };
                text = replace_ci(&text, &format!("{said_a} × {said_b}"), &label);
                text = replace_ci(&text, &format!("{said_a}×{said_b}"), &label);
                for said in [said_a, said_b] {
                    if said != *real_a && said != *real_b {
                        text = replace_ci(&text, &said, &format!("{real_a} × {real_b}"));
                    }
                }
            }
        }
    }
    text
}

/// ALC-423 — annexe FACTUELLE du concept : ce que la partition scellée contient, en clair. Remplacée
/// (jamais empilée) grâce à son marqueur, donc la passe est idempotente.
fn append_fact_annex(concept: &str, facts: &ConceptFacts) -> String {
    const MARKER: &str = "Matrice réelle :";
    let mut text = concept.to_string();
    if let Some(pos) = text.find(MARKER) {
        let tail = text[pos..]
            .find(". ")
            .map(|p| pos + p + 2)
            .unwrap_or(text.len());
        text = format!("{}{}", &text[..pos], &text[tail..]);
    }
    let mut parts: Vec<String> = Vec::new();
    match (facts.a_vocals, facts.b_vocals, facts.first_vocal_bar) {
        (true, true, _) => parts.push("voix sur les DEUX platines".to_string()),
        (true, false, _) => parts.push("voix sur la platine A seule".to_string()),
        (false, true, Some(bar)) => parts.push(format!("voix sur la platine B à M{bar}")),
        (false, true, None) => parts.push("voix sur la platine B seule".to_string()),
        (false, false, _) => parts.push("aucune voix sur la partition".to_string()),
    }
    parts.push(if facts.bed_other_under_voice {
        "thème de l'assise conservé sous la voix".to_string()
    } else {
        "thème de l'assise coupé sous la voix".to_string()
    });
    if let Some((kind, hz, ramp)) = &facts.closing {
        parts.push(format!("fermeture {kind} {hz} Hz · rampe {ramp} temps"));
    }
    if let Some((ka, kb)) = &facts.keys {
        let label = camelot_pair_label(ka, kb);
        parts.push(if label.is_empty() {
            format!("clés {ka} × {kb}")
        } else {
            format!("clés {label}")
        });
    }
    text = text.trim_end().to_string();
    if !text.is_empty() && !text.ends_with('.') {
        text.push('.');
    }
    format!("{text} {MARKER} {}.", parts.join(" ; "))
}

/// ALC-418 — **scellement de la sortie finale** : le DERNIER passage obligé avant le retour IPC, commun
/// à TOUS les chemins (succès OpenRouter, relance unique, repli déterministe, appel au plafond de
/// l'API). Il rejoue les garde-fous d'ALC-413/416/417 sur l'objet final — `enforce_physical_laws` est
/// idempotente (une partition déjà conforme rend 0 correction) — puis **repose le plancher de ducking**
/// après coup, pour que rien ne puisse l'adoucir entre la fin des lois et la sérialisation. Rend le
/// nombre de corrections réellement appliquées (0 = partition déjà scellée).
fn seal_final_output(v: &mut serde_json::Value, ctx: &ScoreContext) -> u32 {
    let mut fixes = 0;
    // Jusqu'au POINT FIXE : la première passe recale l'en-tête (`entryBar` / `sourceStartBar`), ce qui
    // change la projection du snap anti-guillotine — une seconde passe rend la partition stable. Borné :
    // 0 correction = point fixe, le scellement ne boucle jamais.
    for _ in 0..SEAL_MAX_PASSES {
        let pass = enforce_physical_laws(v, ctx);
        fixes += pass;
        if pass == 0 {
            break;
        }
    }
    if enforce_duck_floor(v, ctx.harmonic_alert) {
        fixes += 1;
    }
    // ALC-420 — COHÉRENCE RÉDACTIONNELLE, en tout dernier : les garde-fous structurels (sas insérés,
    // coupures recollées, repères déplacés) ont pu contredire ce que les libellés annonçaient et ce que
    // le `creativeConcept` décrivait. On remet les durées annoncées sur les écarts réels et on aligne le
    // texte descriptif sur l'EQ et sur la timeline effective — c'est le dernier mot, donc ce que le
    // frontend affiche.
    // ALC-423 — STRUCTURE ET TRAJECTOIRE, avant les libellés : une respiration hachée de 1 à 3 mesures
    // est absorbée ou reculée (la durée annoncée par son libellé en dépend), puis la trajectoire de
    // crossfader est lissée. Ces deux lois rendent 0 sur une partition déjà conforme.
    if let Some(tl) = v.get_mut("timeline").and_then(|t| t.as_array_mut()) {
        fixes += flatten_micro_blocks(tl);
        fixes += smooth_crossfader(tl);
    }
    if let Some(tl) = v.get_mut("timeline").and_then(|t| t.as_array_mut()) {
        fixes += align_timeline_labels(tl);
    }
    if align_creative_concept(v, ctx) {
        fixes += 1;
    }
    fixes
}

/// ALC-418 — **trace de sortie IPC** : une seule ligne, sans clé ni donnée de session, qui montre sur
/// l'objet RÉELLEMENT retourné au frontend ce que les garde-fous sont censés garantir — source, creux de
/// ducking, calage de la platine vocale, densité, et le repère de fermeture avec son filtre. Pure, donc
/// testable ; l'appelant l'écrit sur `stderr` avant le `return`.
fn format_ipc_out_trace(v: &serde_json::Value) -> String {
    let source = v.get("source").and_then(|s| s.as_str()).unwrap_or("—");
    let duck = v
        .get("eq")
        .and_then(|e| e.get("duckGainDb"))
        .and_then(|g| g.as_f64())
        .map(|g| format!("{g}"))
        .unwrap_or_else(|| "—".to_string());
    let entry_bar = v
        .get("deckB")
        .and_then(|d| d.get("entryBar"))
        .map(|b| b.to_string())
        .unwrap_or_else(|| "—".to_string());
    let source_start = v
        .get("deckB")
        .and_then(|d| d.get("sourceStartBar"))
        .map(|b| b.to_string())
        .unwrap_or_else(|| "—".to_string());
    let timeline = v.get("timeline").and_then(|t| t.as_array());
    let cues = timeline.map(|t| t.len()).unwrap_or(0);
    let last = timeline
        .and_then(|t| t.last())
        .map(|cue| {
            let deck = |key: &str| {
                cue.get(key)
                    .and_then(|d| d.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|s| s.as_str())
                            .collect::<Vec<_>>()
                            .join("+")
                    })
                    .unwrap_or_else(|| "—".to_string())
            };
            let filter = cue
                .get("filterA")
                .map(|f| {
                    format!(
                        "{} {}Hz ramp{}",
                        f.get("type").and_then(|t| t.as_str()).unwrap_or("—"),
                        f.get("freqHz").map(|x| x.to_string()).unwrap_or_else(|| "—".to_string()),
                        f.get("rampBeats").map(|x| x.to_string()).unwrap_or_else(|| "—".to_string()),
                    )
                })
                .unwrap_or_else(|| "aucun".to_string());
            format!(
                "bar={} deckA=[{}] deckB=[{}] filterA={filter}",
                cue.get("bar").map(|b| b.to_string()).unwrap_or_else(|| "—".to_string()),
                deck("deckA"),
                deck("deckB"),
            )
        })
        .unwrap_or_else(|| "timeline vide".to_string());
    format!(
        "[chef_llm][ipc-out] source={source} duckGainDb={duck} deckB.entryBar={entry_bar} \
deckB.sourceStartBar={source_start} timeline.len={cues} dernier_repere: {last}"
    )
}

/// ALC-406/ALC-407/ALC-412/ALC-413 : applique les **lois physiques**, le **verrou harmonique** et le
/// **phrasé vocal** du Grimoire à une partition, quelle que soit son origine (sortie distante *ou*
/// repli déterministe).
///
/// 1. **Zéro double basse** : si un repère active `bass` sur les DEUX platines, le grave est retiré de
///    la platine qui porte la voix (la platine d'assise le garde). Le sub reste ainsi sur une seule
///    assise (M25 du gabarit `ost-vocal` : `deckB: ["vocals","bass"]` corrigé).
/// 2. **Verrou harmonique** (`harmonic_alert != "compatible"`, règle 13) :
///    - jamais deux `other` superposés → `other` retiré de la platine vocale ;
///    - sur `clash_risk`, dès que la platine vocale chante, `other` est retiré de la platine
///      rythmique (`drums` + `bass` seuls sous la voix) ; sur `protect_chorus_other`, la même
///      coupure est réservée aux refrains / climax (repère qui penche vers la voix —
///      `crossfader >= 0.6` — ou situé dans le dernier tiers de l'arc).
/// 2bis. **ZÉRO CHEVAUCHEMENT VOCAL** (ALC-414) : jamais `vocals` actif sur les DEUX platines au même
///    repère. La voix reste sur la platine vocale ; elle est retirée de la platine rythmique — ce qui
///    met le validateur et l'écoute d'accord avec la loi 2 du Grimoire, désormais sans exception.
/// 3. **Zéro bloc redondant** : tout repère consécutif qui duplique exactement les stems, le
///    crossfader et les filtres du repère précédent est écarté (`M49` du gabarit `ost-vocal`).
/// 4. **SNAP ANTI-GUILLOTINE** (ALC-412, dès que la télémétrie porte des `vocalSpans`) : une coupure de
///    `vocals` qui tombe strictement à l'intérieur d'une plage chantée est repoussée au bord de la
///    plage (`endBar + 1`), en restant strictement entre le repère précédent et le suivant.
/// 5. **SAS NEUTRE anti-clash** (ALC-412, sous `clash_risk`) : une bascule d'orateur directe
///    `A.vocals` → `B.vocals` entre deux repères espacés d'au moins 6 mesures reçoit un repère sas sans
///    voix (`deckA: ["drums","bass"]`, `deckB: []`) 3 mesures avant la bascule.
/// 6. **DURÉE MINIMALE DES BLOCS VOCAUX** (ALC-413) : tout bloc vocal de moins de
///    [`MIN_VOCAL_BLOCK_BARS`] mesures est écarté (aucun chanteur pour 1 à 3 mesures isolées,
///    « M148 → M149 »), à condition qu'un bloc vocal d'au moins 4 mesures survive ; une
///    **micro-respiration instrumentale d'une mesure** sans voix, incluse dans la scène suivante, est
///    absorbée. La déduplication stricte est ensuite relancée.
/// 7. **PLAFOND DE PORTÉE** (ALC-413) : au-delà de [`MAX_TIMELINE_BARS`] mesures ou
///    [`MAX_TIMELINE_CUES`] repères, troncature dans la fenêtre [`OUTRO_CUTOFF_BAR`] et fermeture par
///    un unique bloc Outro sans voix portant un vrai filtre de fermeture (`lpf` 1 400 Hz).
/// 8. **RECALAGE DE L'INTRO DE B** (ALC-412/413) : B vocal démarrant à sa première mesure est reculé
///    sur sa première plage chantée **réelle** (au moins [`MIN_VOCAL_SPAN_BARS`] mesures — le souffle
///    d'intro est ignoré) quand celle-ci n'arrive qu'à M5 ou plus.
/// 9. **ÉGALISATION SOUS VERROU** : `eq.duckGainDb` ramené à **-4.5 dB au plus** (au lieu de -3.0) dès
///    que l'harmonie n'est plus franchement compatible — la valeur écrite est
///    `min(valeur courante, -4.5)`, un creux déjà plus profond n'est jamais adouci (ALC-417 : c'est le
///    **dernier mot** de la fonction, donc la valeur qui part au frontend, `enforce_duck_floor`).
/// 10. **HYGIÈNE HARMONIQUE** (ALC-416) : sous `clash_risk`, le *drum swap* (`drums` sur la platine
///    vocale + `bass` sur la rythmique) est désamorcé — `drums` rejoint le socle ; un `hpf` ≥ 220 Hz est
///    ramené à 115 Hz sur tout repère portant `drums` ou la voix lead.
/// 11. **PLAFOND DE BLOC VOCAL** (ALC-416) : un chant continu de plus de [`MAX_VOCAL_BLOCK_BARS`]
///    mesures reçoit un sas neutre et la voix respire [`VOCAL_BLOCK_BREATH_BARS`] mesures.
/// 12. **CADRAGE DE FERMETURE** (ALC-417) : l'outro soustrait les voix, la platine vocale se retire, et
///    **aucune voix ne subsiste dans les [`FINAL_BREATH_BARS`] mesures qui précèdent** — l'outro
///    s'installe sur un socle déjà seul (sas matérialisé au bord de la fenêtre quand la place le permet).
/// 13. **DYNAMIQUE DE DUO** (ALC-417) : si la seule platine vocale monopolise tout le chant, la
///    partenaire reçoit un **caméo** (rôle vocal, au moins [`MIN_VOCAL_BLOCK_BARS`] mesures, jamais en
///    chevauchement) — ou, si elle est instrumentale, l'arc **assume le vocal-swap** par son libellé.
/// 14. **COHÉRENCE DES LIBELLÉS** (ALC-416) : un libellé ne nomme jamais la voix d'une platine muette.
/// 15. **CONTREPOINT DE SILENCES** (ALC-427 / ALC-454) : sous `clash_risk` seulement, les
///    [`NEGATIVE_SPACE_BARS`] mesures qui précèdent une entrée vocale perdent les assises de la platine
///    rythmique (`drums`, `bass`) — l'accompagnement s'y maintient filtré en passe-haut, jamais un
///    silence mort. Jamais deux trous collés, jamais dans les [`FINAL_BREATH_BARS`] mesures de la
///    respiration finale.
///
/// La collision vocale est **assainie** depuis ALC-414 (étape 2bis) : la voix est retirée de la platine
/// rythmique dès que les deux en portent une. Seul le *sas neutre* de `clash_risk` laisse un repère sans
/// voix des deux côtés, jamais l'inverse. Retourne le nombre de
/// corrections appliquées (0 = partition déjà conforme).
fn enforce_physical_laws(v: &mut serde_json::Value, ctx: &ScoreContext) -> u32 {
    let mut fixes = 0u32;
    let vocal = ctx.vocal_deck();
    let bed = ctx.rhythm_deck();
    let has_stem = |cue: &serde_json::Value, deck: &str, stem: &str| -> bool {
        cue.get(deck)
            .and_then(|d| d.as_array())
            .map(|a| a.iter().any(|s| s.as_str() == Some(stem)))
            .unwrap_or(false)
    };
    let last_bar = v
        .get("timeline")
        .and_then(|t| t.as_array())
        .and_then(|tl| {
            tl.iter()
                .filter_map(|c| c.get("bar").and_then(|b| b.as_i64()))
                .max()
        })
        .unwrap_or(0);
    // ALC-412 — repères de source de B : la mesure d'un repère de `timeline` se projette sur la mesure
    // SOURCE de B par `bar - entryBar + sourceStartBar` (c'est la lecture du Rouleau). Lus AVANT
    // l'emprunt mutable de `timeline` : `v` ne peut pas être relu pendant que `tl` le tient.
    let entry_b = v
        .get("deckB")
        .and_then(|d| d.get("entryBar"))
        .and_then(|x| x.as_i64())
        .unwrap_or(1);
    let source_start_b = v
        .get("deckB")
        .and_then(|d| d.get("sourceStartBar"))
        .and_then(|x| x.as_i64())
        .unwrap_or(1);
    // ALC-417 — verdict de dynamique de duo calculé dans l'emprunt de `timeline`, écrit APRÈS (l'en-tête
    // d'arc `creativeConcept` n'est pas dans la timeline).
    let mut swap_notice_needed = false;
    if let Some(tl) = v.get_mut("timeline").and_then(|t| t.as_array_mut()) {
        for cue in tl.iter_mut() {
            // 1. Zéro double basse — le grave reste sur l'assise rythmique.
            if has_stem(cue, "deckA", "bass") && has_stem(cue, "deckB", "bass") {
                if let Some(arr) = cue.get_mut(vocal).and_then(|d| d.as_array_mut()) {
                    arr.retain(|s| s.as_str() != Some("bass"));
                    fixes += 1;
                }
            }
            // 1bis. ALC-414 — ZÉRO CHEVAUCHEMENT VOCAL : jamais `vocals` sur les DEUX platines au même
            //    repère (loi 2 du Grimoire, sans exception). La voix reste sur la platine VOCALE, elle
            //    est retirée de la platine RYTHMIQUE — hors verrou harmonique aussi : deux voix
            //    simultanées ne sont jamais un effet, seulement un accident de mixage.
            if has_stem(cue, "deckA", "vocals") && has_stem(cue, "deckB", "vocals") {
                if let Some(arr) = cue.get_mut(bed).and_then(|d| d.as_array_mut()) {
                    let before = arr.len();
                    arr.retain(|s| s.as_str() != Some("vocals"));
                    if arr.len() != before {
                        fixes += 1;
                        eprintln!(
                            "[chef_llm] ALC-414 : chevauchement vocal supprimé — `vocals` retiré de la platine rythmique {bed} (la voix reste sur {vocal})"
                        );
                    }
                }
            }
            if !ctx.harmony_locked() {
                continue;
            }
            // 2. Jamais deux `other` superposés sous une harmonie verrouillée.
            if has_stem(cue, "deckA", "other") && has_stem(cue, "deckB", "other") {
                if let Some(arr) = cue.get_mut(vocal).and_then(|d| d.as_array_mut()) {
                    arr.retain(|s| s.as_str() != Some("other"));
                    fixes += 1;
                }
            }
            // 3. Protection vocale anti-clash : `other` coupé sur l'assise sous la voix.
            if has_stem(cue, vocal, "vocals") {
                let cut = if ctx.harmonic_alert == "clash_risk" {
                    true
                } else {
                    let xf = cue.get("crossfader").and_then(|c| c.as_f64()).unwrap_or(0.0);
                    let bar = cue.get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                    xf >= 0.6 || (last_bar > 0 && bar * 3 >= last_bar * 2)
                };
                if cut {
                    if let Some(arr) = cue.get_mut(bed).and_then(|d| d.as_array_mut()) {
                        let before = arr.len();
                        arr.retain(|s| s.as_str() != Some("other"));
                        if arr.len() != before {
                            fixes += 1;
                        }
                    }
                }
            }
            // 3bis. ALC-416 — PROTECTION DU DRUM SWAP sous `clash_risk` : jamais `drums` sur la platine
            //    VOCALE en même temps que `bass` sur la platine RYTHMIQUE. La bascule d'assise du
            //    Grimoire (règle 10) est une dérogation valable en harmonie franche ; sous `clash_risk`
            //    elle fait cohabiter deux assises ET deux univers. On revient au socle : `drums` rejoint
            //    la platine rythmique, qui porte déjà la basse.
            if ctx.harmonic_alert == "clash_risk" && has_stem(cue, bed, "bass") && has_stem(cue, vocal, "drums")
            {
                let mut moved = false;
                if let Some(arr) = cue.get_mut(vocal).and_then(|d| d.as_array_mut()) {
                    let before = arr.len();
                    arr.retain(|s| s.as_str() != Some("drums"));
                    moved = arr.len() != before;
                }
                if moved {
                    if let Some(arr) = cue.get_mut(bed).and_then(|d| d.as_array_mut()) {
                        if !arr.iter().any(|s| s.as_str() == Some("drums")) {
                            arr.push(serde_json::json!("drums"));
                        }
                    }
                    fixes += 1;
                    eprintln!(
                        "[chef_llm] ALC-416 : drum swap désamorcé sous clash_risk — `drums` rendu à la platine rythmique {bed}"
                    );
                }
            }
            // 3ter. ALC-416 — FILTRES DESTRUCTEURS : un `hpf` ≥ 220 Hz vide le corps de la batterie ou
            //    de la voix lead. Ramené à 115 Hz (bord bas du contrat vocal) sur les repères concernés —
            //    un `hpf` de nettoyage sur une platine sans batterie ni voix reste intact.
            for deck in ["deckA", "deckB"] {
                if clamp_destructive_hpf(cue, deck) {
                    fixes += 1;
                    eprintln!(
                        "[chef_llm] ALC-416 : filtre `hpf` destructeur ramené à {VOCAL_HPF_FLOOR_HZ} Hz sur {deck} (repère portant batterie ou voix lead)"
                    );
                }
            }
        }
        // 3. Zéro bloc redondant (repères strictement identiques et consécutifs). La comparaison porte
        //    sur le dernier repère CONSERVÉ ; un repère qui revient en arrière (arc non croissant) est
        //    laissé intact : c'est au validateur de le refuser, jamais au nettoyage de le masquer.
        fixes += dedupe_timeline_strict(tl);

        // ALC-412 — repères de source de B : la mesure d'un repère de `timeline` se projette sur la
        // mesure SOURCE de B par `bar - entryBar + sourceStartBar` (lus avant l'emprunt de `timeline`).

        // 5. ALC-412 — SNAP ANTI-GUILLOTINE : une coupure de `vocals` qui tombe STRICTEMENT À
        //    L'INTÉRIEUR d'une plage chantée (`startBar < cut <= endBar`) est repoussée au bord de la
        //    plage (`endBar + 1`) pour ne jamais trancher une phrase. La mesure reste strictement
        //    comprise entre le repère précédent et le suivant : la monotonie de `timeline` est
        //    préservée (aucun déplacement si la fenêtre est déjà pleine).
        if !ctx.vocal_spans_a.is_empty() || !ctx.vocal_spans_b.is_empty() {
            let mut i = 1usize;
            while i < tl.len() {
                let bar_prev = tl[i - 1].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                let bar_cur = tl[i].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                let cut_a = has_stem(&tl[i - 1], "deckA", "vocals") && !has_stem(&tl[i], "deckA", "vocals");
                let cut_b = has_stem(&tl[i - 1], "deckB", "vocals") && !has_stem(&tl[i], "deckB", "vocals");
                let mut target: Option<i64> = None;
                if cut_a {
                    if let Some(span) = ctx
                        .vocal_spans_a
                        .iter()
                        .find(|s| (s.start_bar as i64) < bar_cur && bar_cur <= (s.end_bar as i64))
                    {
                        target = Some(span.end_bar as i64 + 1);
                    }
                }
                if cut_b {
                    // Mesure SOURCE de B correspondant à ce repère de `timeline`.
                    let src = bar_cur - entry_b + source_start_b;
                    if let Some(span) = ctx
                        .vocal_spans_b
                        .iter()
                        .find(|s| (s.start_bar as i64) < src && src <= (s.end_bar as i64))
                    {
                        // Retour en coordonnées `timeline` pour écrire le repère.
                        target = Some(span.end_bar as i64 + 1 + entry_b - source_start_b);
                    }
                }
                if let Some(t) = target {
                    let next_bar = tl
                        .get(i + 1)
                        .and_then(|c| c.get("bar"))
                        .and_then(|b| b.as_i64())
                        .unwrap_or(i64::MAX);
                    let upper = if next_bar == i64::MAX { i64::MAX - 1 } else { next_bar - 1 };
                    let new_bar = t.max(bar_prev + 1).min(upper);
                    if new_bar != bar_cur && new_bar > bar_prev && new_bar < next_bar {
                        if let Some(obj) = tl[i].as_object_mut() {
                            obj.insert("bar".to_string(), serde_json::json!(new_bar));
                            fixes += 1;
                        }
                    }
                }
                i += 1;
            }

        }
        // 6. ALC-412 — SAS NEUTRE anti-clash : sous `clash_risk`, une bascule DIRECTE `A.vocals` →
        //    `B.vocals` (ou l'inverse) entre deux repères espacés d'au moins 6 mesures reçoit un sas de
        //    3 mesures sans voix et sans thème (`deckA: ["drums","bass"]`, `deckB: []`) juste avant la
        //    bascule : les deux univers ne se heurtent plus de front. Indépendant des `vocalSpans`
        //    (le niveau d'alerte suffit) — c'est la loi de transition du Grimoire.
        if ctx.harmonic_alert == "clash_risk" {
            let mut i = 1usize;
            while i < tl.len() {
                let bar_prev = tl[i - 1].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                let bar_cur = tl[i].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                let a_prev = has_stem(&tl[i - 1], "deckA", "vocals");
                let b_prev = has_stem(&tl[i - 1], "deckB", "vocals");
                let a_cur = has_stem(&tl[i], "deckA", "vocals");
                let b_cur = has_stem(&tl[i], "deckB", "vocals");
                // Bascule d'orateur SANS repère intermédiaire sans voix (le repère i-1 chante déjà).
                let direct_switch =
                    (a_prev && !b_prev && !a_cur && b_cur) || (b_prev && !a_prev && !b_cur && a_cur);
                if direct_switch && bar_cur - bar_prev >= 6 {
                    let sas_bar = (bar_cur - 3).max(bar_prev + 1);
                    if sas_bar > bar_prev && sas_bar < bar_cur {
                        tl.insert(
                            i,
                            serde_json::json!({
                                "bar": sas_bar,
                                "deckA": ["drums", "bass"],
                                "deckB": [],
                                "crossfader": 0.5,
                                "label": "Sas neutre anti-clash",
                            }),
                        );
                        fixes += 1;
                        i += 2; // le repère basculé a glissé d'un cran
                        continue;
                    }
                }
                i += 1;
            }
        }
        // 6bis. ALC-416 — PLAFOND DE DURÉE D'UN BLOC VOCAL : seize mesures de chant continu suffisent.
        //    Au-delà, un SAS NEUTRE (`deckA: ["drums","bass"]`, `deckB: []`) est inséré à la seizième
        //    mesure et la voix de cette platine est fermée au moins deux mesures : la respiration est
        //    réelle, puis le chant reprend. Calculé AVANT le nettoyage des blocs courts, pour qu'une
        //    queue devenue trop brève soit absorbée par la passe suivante.
        {
            let mut sas_bars: Vec<(String, i64)> = Vec::new();
            for deck_a in [true, false] {
                let deck = if deck_a { "deckA" } else { "deckB" };
                let mut start: Option<usize> = None;
                for j in 0..=tl.len() {
                    let active = j < tl.len() && has_stem(&tl[j], deck, "vocals");
                    if active && start.is_none() {
                        start = Some(j);
                    } else if !active {
                        if let Some(s) = start.take() {
                            let b0 = tl[s].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                            let b1 = tl
                                .get(j)
                                .and_then(|c| c.get("bar"))
                                .and_then(|b| b.as_i64())
                                .unwrap_or(last_bar + 1);
                            if b0 > 0 && b1 - b0 > MAX_VOCAL_BLOCK_BARS {
                                // ALC-418 — DEUX bornes et un effacement possible :
                                //  • au plus tard deux mesures avant le repère qui coupe : un sas à UNE
                                //    mesure serait absorbé par l'étape 8, le bloc redeviendrait trop long
                                //    et le plafond se réarmerait (ping-pong) ;
                                //  • au plus tôt au bord de la dernière plage chantée : un sas posé DANS
                                //    une phrase serait repoussé par le snap anti-guillotine à chaque
                                //    passe (garde-fou contre garde-fou, la partition oscillerait) ;
                                //  • si ces bornes ne laissent pas la place d'une respiration complète
                                //    avant le repère qui coupe, la PHRASE l'emporte : le plafond de
                                //    confort s'efface au lieu de trancher un chant.
                                let spans = if deck == "deckA" {
                                    &ctx.vocal_spans_a
                                } else {
                                    &ctx.vocal_spans_b
                                };
                                let floor_bar = spans
                                    .iter()
                                    .map(|s| s.end_bar as i64 + 1)
                                    .max()
                                    .map(|edge| {
                                        if deck == "deckB" {
                                            edge + entry_b - source_start_b
                                        } else {
                                            edge
                                        }
                                    })
                                    .unwrap_or(0);
                                let target = (b0 + MAX_VOCAL_BLOCK_BARS)
                                    .min(b1 - VOCAL_BLOCK_BREATH_BARS)
                                    .max(floor_bar);
                                if target > b0 && b1 - target >= VOCAL_BLOCK_BREATH_BARS {
                                    sas_bars.push((deck.to_string(), target));
                                }
                            }
                        }
                    }
                }
            }
            for (deck, sas_bar) in &sas_bars {
                // 1) Ferme la voix de cette platine sur la fenêtre de respiration (≥ 2 mesures).
                let mut stripped = false;
                for cue in tl.iter_mut() {
                    let bar = cue.get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                    if bar >= *sas_bar && bar < *sas_bar + VOCAL_BLOCK_BREATH_BARS {
                        if let Some(arr) = cue.get_mut(deck).and_then(|d| d.as_array_mut()) {
                            let before = arr.len();
                            arr.retain(|s| s.as_str() != Some("vocals"));
                            stripped |= arr.len() != before;
                        }
                    }
                }
                // 2) Insère le sas au bon rang (la partition est triée par mesure). Un repère qui occupe
                //    DÉJÀ cette mesure vient d'être purgé de sa voix : c'est exactement la respiration.
                let pos = tl
                    .iter()
                    .position(|c| c.get("bar").and_then(|b| b.as_i64()).unwrap_or(0) >= *sas_bar)
                    .unwrap_or(tl.len());
                let already = pos < tl.len()
                    && tl[pos].get("bar").and_then(|b| b.as_i64()) == Some(*sas_bar);
                if already {
                    // Un repère occupe déjà la mesure de respiration : c'est exactement le sas voulu (sa
                    // voix vient d'être fermée). On ne compte une correction que si la voix a réellement
                    // été retirée — sinon une passe sans effet ferait croire à un scellement instable.
                    if stripped {
                        fixes += 1;
                    }
                    continue;
                }
                tl.insert(
                    pos,
                    serde_json::json!({
                        "bar": *sas_bar,
                        "deckA": ["drums", "bass"],
                        "deckB": [],
                        "crossfader": 0.5,
                        "label": "Respiration — bloc vocal plafonné",
                    }),
                );
                if !stripped {
                    fixes += 1;
                }
                eprintln!(
                    "[chef_llm] ALC-416 : bloc vocal plafonné à {MAX_VOCAL_BLOCK_BARS} mesures — respiration insérée à M{sas_bar} ({deck})"
                );
            }
            if !sas_bars.is_empty() {
                fixes += dedupe_timeline_strict(tl);
            }
        }
        // 7. ALC-413 — DURÉE MINIMALE DES BLOCS VOCAUX : un chanteur n'apparaît jamais pour une à trois
        //    mesures isolées (« M148 → M149 »). Un bloc vocal (`A.vocals` ou `B.vocals`) dont la durée
        //    jusqu'au repère qui le coupe est strictement inférieure à `MIN_VOCAL_BLOCK_BARS` (4) est
        //    écarté : la transition instrumentale précédente l'absorbe. Garde-fou : l'opération n'a lieu
        //    que si un bloc vocal d'au moins 4 mesures survit ailleurs — jamais de mashup sans voix.
        {
            // Balayage platine par platine : un « bloc » est une suite de repères consécutifs portant
            // `vocals` sur la même platine. On retient (premier, dernier, platine A ?, durée en mesures).
            let mut runs: Vec<(usize, usize, bool, i64)> = Vec::new();
            for deck_a in [true, false] {
                let deck = if deck_a { "deckA" } else { "deckB" };
                let mut start: Option<usize> = None;
                for j in 0..=tl.len() {
                    let active = j < tl.len() && has_stem(&tl[j], deck, "vocals");
                    if active && start.is_none() {
                        start = Some(j);
                    } else if !active {
                        if let Some(s) = start.take() {
                            let start_bar = tl[s].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                            let end_bar = tl
                                .get(j)
                                .and_then(|c| c.get("bar"))
                                .and_then(|b| b.as_i64())
                                .unwrap_or(last_bar + 1);
                            runs.push((s, j - 1, deck_a, end_bar - start_bar));
                        }
                    }
                }
            }
            let keep_alive = runs.iter().any(|(_, _, _, d)| *d >= MIN_VOCAL_BLOCK_BARS);
            if keep_alive {
                for (s, e, deck_a, dur) in &runs {
                    // Un bloc vocal qui court jusqu'au DERNIER repère a une fin inconnue (le morceau
                    // continue au-delà de la timeline) : sa durée réelle ne peut pas être jugée ici.
                    if *e + 1 >= tl.len() {
                        continue;
                    }
                    if *dur >= MIN_VOCAL_BLOCK_BARS {
                        continue;
                    }
                    let deck = if *deck_a { "deckA" } else { "deckB" };
                    let mut removed = false;
                    for cue in tl.iter_mut().take(e + 1).skip(*s) {
                        if let Some(arr) = cue.get_mut(deck).and_then(|d| d.as_array_mut()) {
                            let before = arr.len();
                            arr.retain(|x| x.as_str() != Some("vocals"));
                            removed |= arr.len() != before;
                        }
                    }
                    if removed {
                        fixes += 1;
                        eprintln!(
                            "[chef_llm] ALC-413 : bloc vocal de {dur} mesure(s) écarté (minimum {MIN_VOCAL_BLOCK_BARS}) — plus de chanteur en clignotement"
                        );
                    }
                }
            }
            // 8. ALC-413 — MICRO-RESPIRATION INSTRUMENTALE : un repère d'UNE seule mesure, sans voix sur
            //    les deux platines et dont les stems sont inclus dans la scène suivante, n'est qu'un
            //    clignotement : il est absorbé (la scène suivante occupe sa place) au lieu d'ouvrir un
            //    trou d'une mesure. La déduplication stricte est relancée après le nettoyage.
            let mut i = 0usize;
            while i + 1 < tl.len() {
                let bar_cur = tl[i].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                let bar_next = tl[i + 1].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                let silent = !has_stem(&tl[i], "deckA", "vocals") && !has_stem(&tl[i], "deckB", "vocals");
                if bar_next - bar_cur == 1 && silent && stems_subset_of(&tl[i], &tl[i + 1]) {
                    tl.remove(i);
                    fixes += 1;
                    continue;
                }
                i += 1;
            }
            fixes += dedupe_timeline_strict(tl);

            // 9. ALC-413 — PLAFOND DE PORTÉE ET DE DENSITÉ : la partition reste un mashup jouable, pas un
            //    ping-pong de 189 mesures / 35 repères. Au-delà du plafond, la partition est tronquée dans
            //    la fenêtre `OUTRO_CUTOFF_BAR` et fermée par UN SEUL bloc Outro sans voix portant un vrai
            //    filtre de fermeture (`lpf` 1 400 Hz, rampe 16 temps) — `normalize_filters` étant déjà
            //    passé, ce filtre n'est jamais ramené à « none » sur le dernier repère.
            let cues_count = tl.len();
            let span = tl
                .last()
                .and_then(|c| c.get("bar"))
                .and_then(|b| b.as_i64())
                .unwrap_or(0);
            if cues_count > MAX_TIMELINE_CUES || span > MAX_TIMELINE_BARS {
                tl.retain(|c| {
                    c.get("bar")
                        .and_then(|b| b.as_i64())
                        .map(|b| b <= OUTRO_CUTOFF_BAR)
                        .unwrap_or(false)
                });
                // Une place est réservée à l'outro pour rester dans le plafond de densité.
                if tl.len() > MAX_TIMELINE_CUES - 1 {
                    tl.truncate(MAX_TIMELINE_CUES - 1);
                }
                let last = tl
                    .last()
                    .and_then(|c| c.get("bar"))
                    .and_then(|b| b.as_i64())
                    .unwrap_or(1);
                let outro_bar = (last + 4).min(MAX_TIMELINE_BARS).max(last + 1);
                tl.push(serde_json::json!({
                    "bar": outro_bar,
                    "deckA": ["drums", "bass", "other"],
                    "deckB": [],
                    "crossfader": 1.0,
                    "label": "Outro",
                    "filterA": { "type": "lpf", "freqHz": 1400, "rampBeats": 16 },
                }));
                fixes += 1;
                fixes += dedupe_timeline_strict(tl);
                eprintln!(
                    "[chef_llm] ALC-413 : timeline ramenée de {cues_count} repères / {span} mesures à {} repères / {outro_bar} mesures (outro filtrée)",
                    tl.len()
                );
            }
            // 10. ALC-416 — FERMETURE RÉELLE DE L'OUTRO : le DERNIER repère soustrait les voix (aucune
            //    voix, aucune part à la platine vocale) et porte un `filterA` en `lpf` ≤ 1 400 Hz à
            //    longue rampe (≥ 12 temps) — jamais « none », jamais un passe-bas figé à 3 200 Hz sur
            //    le socle. Le socle garde son assise ; il ne tombe jamais dans le silence complet.
            if let Some(lastc) = tl.last_mut() {
                let mut changed = false;
                for deck in ["deckA", "deckB"] {
                    if let Some(arr) = lastc.get_mut(deck).and_then(|d| d.as_array_mut()) {
                        let before = arr.len();
                        arr.retain(|s| s.as_str() != Some("vocals"));
                        changed |= arr.len() != before;
                    }
                }
                // La platine VOCALE se retire : l'outro est joué par le socle seul.
                if let Some(arr) = lastc.get_mut(vocal).and_then(|d| d.as_array_mut()) {
                    if !arr.is_empty() {
                        arr.clear();
                        changed = true;
                    }
                }
                // Le socle ne peut pas être vide : à défaut de tout, il garde le thème identifiable.
                if !has_stem(lastc, bed, "drums")
                    && !has_stem(lastc, bed, "bass")
                    && !has_stem(lastc, bed, "other")
                {
                    if let Some(obj) = lastc.as_object_mut() {
                        obj.insert(bed.to_string(), serde_json::json!(["drums", "bass", "other"]));
                        changed = true;
                    }
                }
                // Passe-bas de fermeture : `lpf` ≤ 1 400 Hz, rampe ≥ 12 temps (jamais `none`).
                let cur = lastc.get("filterA");
                let ty = cur.and_then(|f| f.get("type")).and_then(|t| t.as_str());
                let freq = cur
                    .and_then(|f| f.get("freqHz"))
                    .and_then(|x| x.as_f64())
                    .unwrap_or(OUTRO_LPF_MAX_HZ);
                let ramp = cur
                    .and_then(|f| f.get("rampBeats"))
                    .and_then(|x| x.as_f64())
                    .unwrap_or(0.0);
                if ty != Some("lpf") || freq > OUTRO_LPF_MAX_HZ || ramp < OUTRO_LPF_MIN_RAMP_BEATS {
                    if let Some(obj) = lastc.as_object_mut() {
                        obj.insert(
                            "filterA".to_string(),
                            serde_json::json!({
                                "type": "lpf",
                                "freqHz": freq.min(OUTRO_LPF_MAX_HZ),
                                "rampBeats": ramp.max(OUTRO_LPF_MIN_RAMP_BEATS).min(16.0),
                            }),
                        );
                        changed = true;
                    }
                }
                // Un libellé d'outro qui annonce encore une voix n'a plus rien à annoncer.
                if let Some(l) = lastc.get("label").and_then(|l| l.as_str()) {
                    if mentions_voice_of(l, 'a') || mentions_voice_of(l, 'b') {
                        if let Some(obj) = lastc.as_object_mut() {
                            obj.insert("label".to_string(), serde_json::json!("Outro — socle seul"));
                            changed = true;
                        }
                    }
                }
                if changed {
                    fixes += 1;
                }
            }
            // 11. ALC-416 — COHÉRENCE SÉMANTIQUE DES LIBELLÉS : un libellé ne nomme jamais la voix d'une
            //    platine qui ne chante pas sur ce repère, et un repère sans voix parle de respiration,
            //    de sas ou d'outro — jamais de refrain. Passe idempotente.
            for cue in tl.iter_mut() {
                let a_sings = has_stem(cue, "deckA", "vocals");
                let b_sings = has_stem(cue, "deckB", "vocals");
                if normalize_cue_label(cue, a_sings, b_sings) {
                    fixes += 1;
                }
            }
            // 11bis. ALC-417 — RESPIRATION FINALE : la platine vocale ne s'éteint pas dans les six
            //    dernières mesures — l'outro s'installe sur un socle DÉJÀ seul. On ferme donc la voix sur
            //    toute la fenêtre `]outro − 6 ; outro[` (le dernier repère chanté est alors à six mesures
            //    ou plus de la fermeture) et le sas est matérialisé au bord de la fenêtre si la place le
            //    permet (plafond de densité respecté) — jamais si un repère l'occupe déjà.
            if let Some(outro_bar) = tl.last().and_then(|c| c.get("bar")).and_then(|b| b.as_i64()) {
                let cutoff = outro_bar - FINAL_BREATH_BARS;
                let mut closed_voice = false;
                if cutoff >= 1 {
                    for cue in tl.iter_mut() {
                        let bar = cue.get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                        if bar > cutoff && bar < outro_bar {
                            if let Some(arr) = cue.get_mut(vocal).and_then(|d| d.as_array_mut()) {
                                let before = arr.len();
                                arr.retain(|s| s.as_str() != Some("vocals"));
                                closed_voice |= arr.len() != before;
                            }
                        }
                    }
                    // Le sas n'est matérialisé que si la voix se retirait VRAIMENT : le masque de fermeture
                    // du socle s'installe au bord de la fenêtre et le distingue du repère précédent (un sas
                    // dont les stems dupliquent les voisins serait absorbé par la déduplication stricte).
                    let occupied = tl
                        .iter()
                        .any(|c| c.get("bar").and_then(|b| b.as_i64()) == Some(cutoff));
                    if closed_voice && !occupied && tl.len() < MAX_TIMELINE_CUES {
                        let pos = tl
                            .iter()
                            .position(|c| c.get("bar").and_then(|b| b.as_i64()).unwrap_or(0) >= cutoff)
                            .unwrap_or(tl.len());
                        let mut sas = serde_json::json!({
                            "bar": cutoff,
                            "crossfader": 0.5,
                            "label": "Respiration finale — socle seul",
                        });
                        sas[bed] = serde_json::json!(["drums", "bass"]);
                        sas[vocal] = serde_json::json!([]);
                        // Le passe-bas de fermeture DÉMARRE ici : la fin du morceau s'assombrit avant l'outro.
                        sas[if bed == "deckA" { "filterA" } else { "filterB" }] = serde_json::json!({
                            "type": "lpf",
                            "freqHz": OUTRO_LPF_MAX_HZ,
                            "rampBeats": OUTRO_LPF_MIN_RAMP_BEATS,
                        });
                        tl.insert(pos, sas);
                        fixes += 1;
                    }
                }
                if closed_voice {
                    fixes += 1;
                    eprintln!(
                        "[chef_llm] ALC-417 : respiration finale de {FINAL_BREATH_BARS} mesures avant l'outro M{outro_bar} — la voix se retire avant la fermeture"
                    );
                }
            }
            // 11ter. ALC-417 — DYNAMIQUE DE DUO : un mashup où la SEULE platine vocale monopolise tout le
            //    chant n'est pas un duo. Si la platine partenaire porte une voix dans son rôle, elle reçoit
            //    un caméo d'au moins [`MIN_VOCAL_BLOCK_BARS`] mesures sur un repère de transition sans voix
            //    (jamais en chevauchement) ; si elle est instrumentale, on n'invente pas un chanteur : le
            //    libellé d'arc assume explicitement le vocal-swap.
            {
                let lead_sings = tl.iter().any(|c| has_stem(c, vocal, "vocals"));
                let partner_sings = tl.iter().any(|c| has_stem(c, bed, "vocals"));
                let partner_role = if bed == "deckA" { ctx.role_a } else { ctx.role_b };
                let partner_deck_name = if bed == "deckA" { "A" } else { "B" };
                match vocal_dynamics(partner_role, partner_sings, lead_sings) {
                    VocalDynamics::Ok => {}
                    VocalDynamics::Cameo => {
                        if let Some(idx) = cameo_cue_index(tl, bed, vocal) {
                            let bar = tl[idx].get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                            if let Some(cue) = tl.get_mut(idx) {
                                if let Some(arr) = cue.get_mut(bed).and_then(|d| d.as_array_mut()) {
                                    if !arr.iter().any(|s| s.as_str() == Some("vocals")) {
                                        arr.push(serde_json::json!("vocals"));
                                        if let Some(obj) = cue.as_object_mut() {
                                            obj.insert(
                                                "label".to_string(),
                                                serde_json::json!(format!(
                                                    "Caméo voix {partner_deck_name} — relais sur socle"
                                                )),
                                            );
                                        }
                                        fixes += 1;
                                        eprintln!(
                                            "[chef_llm] ALC-417 : caméo de la voix {partner_deck_name} posé au repère M{bar} (dynamique de duo, aucun chevauchement)"
                                        );
                                    }
                                }
                            }
                        } else {
                            eprintln!(
                                "[chef_llm] ALC-417 : aucun repère de transition assez long pour un caméo de la voix {partner_deck_name} — dynamique de duo laissée en l'état"
                            );
                        }
                    }
                    VocalDynamics::SwapLabel => {
                        // On n'invente pas un chanteur sur une platine instrumentale, et on n'écrase pas
                        // le libellé de sens d'un repère : l'arc ASSUME le relais de voix par son concept.
                        if !swap_notice_needed {
                            swap_notice_needed = true;
                            eprintln!(
                                "[chef_llm] ALC-417 : vocal-swap assumé — l'en-tête d'arc nommera le relais de voix (aucun chanteur inventé)"
                            );
                        }
                    }
                }
            }
            // 15. ALC-427 / ALC-454 — CONTREPOINT DE SILENCES : sous `clash_risk`, juste avant une ENTRÉE de
            //     la platine qui chante, le socle rythmique se retire [`NEGATIVE_SPACE_BARS`] mesures. Le
            //     trou n'est jamais un silence mort : l'accompagnement de la platine d'assise s'y maintient,
            //     filtré en passe-haut ([`NEGATIVE_SPACE_HPF_HZ`]) et privé de ses assises (`drums`, `bass`).
            //     Jamais deux trous collés (ils n'en feraient qu'un), jamais dans les [`FINAL_BREATH_BARS`]
            //     mesures de la respiration finale (l'outro garde son socle seul).
            if ctx.harmonic_alert == "clash_risk" {
                let assise = ctx.rhythm_deck();
                // Entrées vocales : repères où la platine qui chante GAGNE `vocals` après ne pas l'avoir porté.
                let mut entrees: Vec<i64> = Vec::new();
                let mut chantait = false;
                for cue in tl.iter() {
                    let porte = has_stem(cue, vocal, "vocals");
                    let barre = cue.get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                    if porte && !chantait {
                        entrees.push(barre);
                    }
                    chantait = porte;
                }
                // Idempotence : un repère de contrepoint se reconnaît à son libellé.
                let deja: Vec<i64> = tl
                    .iter()
                    .filter(|c| {
                        c.get("label")
                            .and_then(|l| l.as_str())
                            .map(|l| l.starts_with(NEGATIVE_SPACE_LABEL))
                            .unwrap_or(false)
                    })
                    .filter_map(|c| c.get("bar").and_then(|b| b.as_i64()))
                    .collect();
                let mut cibles: Vec<(i64, i64)> = Vec::new();
                for barre in entrees {
                    let from = barre - NEGATIVE_SPACE_BARS;
                    if from < 1 || last_bar - barre < FINAL_BREATH_BARS {
                        continue;
                    }
                    if deja.contains(&from) {
                        continue;
                    }
                    if cibles.iter().any(|(p, _)| (p - from).abs() < NEGATIVE_SPACE_BARS * 2) {
                        continue;
                    }
                    cibles.push((from, barre));
                }
                if !cibles.is_empty() {
                    for (from, barre) in &cibles {
                        // La fenêtre doit être un SILENCE de la voix : si un repère actif y porte `vocals`,
                        // ce n'est pas une entrée — creuser couperait un chant déjà en place.
                        let voix_dans_fenetre = tl.iter().any(|c| {
                            let b = c.get("bar").and_then(|x| x.as_i64()).unwrap_or(0);
                            b >= *from
                                && b < *from + NEGATIVE_SPACE_BARS
                                && has_stem(c, vocal, "vocals")
                        });
                        if voix_dans_fenetre {
                            continue;
                        }
                        let mut touche = false;
                        // Ce qui SONNE pendant la fenêtre : on retire les assises, on garde `other` filtré.
                        for cue in tl.iter_mut() {
                            let barre_cue = cue.get("bar").and_then(|b| b.as_i64()).unwrap_or(0);
                            if barre_cue < *from || barre_cue >= *from + NEGATIVE_SPACE_BARS {
                                continue;
                            }
                            if let Some(arr) = cue.get_mut(assise).and_then(|d| d.as_array_mut()) {
                                let portait_du_son = !arr.is_empty();
                                arr.retain(|s| s.as_str() != Some("drums") && s.as_str() != Some("bass"));
                                if portait_du_son && !arr.iter().any(|s| s.as_str() == Some("other")) {
                                    arr.push(serde_json::Value::String("other".into()));
                                }
                                touche |= portait_du_son;
                            }
                            let cle = if assise == "deckA" { "filterA" } else { "filterB" };
                            if let Some(obj) = cue.as_object_mut() {
                                obj.insert(
                                    cle.to_string(),
                                    serde_json::json!({
                                        "type": "hpf",
                                        "freqHz": NEGATIVE_SPACE_HPF_HZ,
                                        "rampBeats": NEGATIVE_SPACE_HPF_RAMP_BEATS
                                    }),
                                );
                            }
                        }
                        // Le repère qui OUVRE le contrepoint : s'il n'existe pas, on le pose dans l'état de
                        // son voisin (ce qui jouait), moins le socle — et sans la voix, sinon le trou
                        // serait rompu à sa première mesure.
                        let pos = tl
                            .iter()
                            .position(|c| c.get("bar").and_then(|b| b.as_i64()).unwrap_or(0) >= *from)
                            .unwrap_or(tl.len());
                        let occupe = pos < tl.len()
                            && tl[pos].get("bar").and_then(|b| b.as_i64()) == Some(*from);
                        if !occupe {
                            let mut cue = pos
                                .checked_sub(1)
                                .and_then(|i| tl.get(i))
                                .cloned()
                                .unwrap_or_else(|| {
                                    serde_json::json!({ "deckA": [], "deckB": [], "crossfader": 0.5 })
                                });
                            if let Some(obj) = cue.as_object_mut() {
                                obj.insert("bar".into(), serde_json::json!(*from));
                                let cle = if assise == "deckA" { "filterA" } else { "filterB" };
                                obj.insert(
                                    cle.into(),
                                    serde_json::json!({
                                        "type": "hpf",
                                        "freqHz": NEGATIVE_SPACE_HPF_HZ,
                                        "rampBeats": NEGATIVE_SPACE_HPF_RAMP_BEATS
                                    }),
                                );
                                let mut stems: Vec<serde_json::Value> = obj
                                    .get(assise)
                                    .and_then(|d| d.as_array())
                                    .map(|a| {
                                        a.iter()
                                            .filter(|s| {
                                                s.as_str() != Some("drums") && s.as_str() != Some("bass")
                                            })
                                            .cloned()
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                if !stems.iter().any(|s| s.as_str() == Some("other")) {
                                    stems.push(serde_json::Value::String("other".into()));
                                }
                                obj.insert(assise.into(), serde_json::Value::Array(stems));
                                obj.insert(vocal.into(), serde_json::Value::Array(vec![]));
                                obj.insert(
                                    "label".into(),
                                    serde_json::json!(format!(
                                        "{NEGATIVE_SPACE_LABEL} — {NEGATIVE_SPACE_BARS} mes"
                                    )),
                                );
                            }
                            tl.insert(pos, cue);
                        } else if let Some(obj) = tl[pos].as_object_mut() {
                            // Un repère occupait déjà cette mesure : ses assises viennent d'être retirées,
                            // mais son libellé et ses autres registres lui appartiennent — on ne nomme le
                            // contrepoint que sur un repère qui n'a rien à dire.
                            let deja_nomme = obj
                                .get("label")
                                .and_then(|l| l.as_str())
                                .map(|l| !l.trim().is_empty())
                                .unwrap_or(false);
                            if !deja_nomme {
                                obj.insert(
                                    "label".into(),
                                    serde_json::json!(format!(
                                        "{NEGATIVE_SPACE_LABEL} — {NEGATIVE_SPACE_BARS} mes"
                                    )),
                                );
                            }
                        }
                        if touche || !occupe {
                            fixes += 1;
                        }
                        eprintln!(
                            "[chef_llm] ALC-427/454 : contrepoint de silences de {NEGATIVE_SPACE_BARS} mesures avant l'entrée vocale de M{barre} — assises retirées, other maintenu filtré hpf {NEGATIVE_SPACE_HPF_HZ} Hz"
                        );
                    }
                    fixes += dedupe_timeline_strict(tl);
                }
            }
            // Le caméo peut rendre deux repères identiques : la déduplication stricte repasse en fin de
            // parcours (elle est idempotente, donc sans effet quand rien n'a bougé).
            fixes += dedupe_timeline_strict(tl);
        }
    }
    // 10. ALC-412/413 — RECALAGE DE L'INTRO DE B (hors de l'emprunt de `timeline`) : quand B porte la
    //     voix, démarre à sa première mesure (`sourceStartBar <= 1`) et que sa première plage chantée
    //     RÉELLE n'arrive qu'à M5 ou plus, la source est reculée d'une mesure avant cette plage : plus de
    //     trou vocal d'intro de 10 à 15 secondes. Un micro-span isolé d'une mesure (souffle résiduel
    //     d'intro) est ignoré : seule une plage d'au moins `MIN_VOCAL_SPAN_BARS` mesures fait foi. Ne
    //     touche jamais un `sourceStartBar` déjà calé plus loin.
    // ALC-416 : le bloc s'applique à la platine VOCALE du duo (nominalement `deckB`), qu'elle porte son
    // rôle dans le contexte (`role_b`) ou dans le JSON de la partition.
    let vocal_deck_roles = is_vocal_role(ctx.role_b) || is_vocal_role(ctx.role_a);
    if vocal_deck_roles {
        let spans = if vocal == "deckA" { &ctx.vocal_spans_a } else { &ctx.vocal_spans_b };
        let role_fallback = if vocal == "deckA" { ctx.role_a } else { ctx.role_b };
        let first_span = spans
            .iter()
            .find(|s| s.end_bar.saturating_sub(s.start_bar) + 1 >= MIN_VOCAL_SPAN_BARS)
            .map(|s| s.start_bar)
            .unwrap_or(0);
        // Première mesure où la platine VOCALE chante réellement dans la timeline (pour l'en-tête).
        let first_vocal_bar = v
            .get("timeline")
            .and_then(|t| t.as_array())
            .and_then(|tl| {
                tl.iter()
                    .find(|c| has_stem(c, vocal, "vocals"))
                    .and_then(|c| c.get("bar"))
                    .and_then(|b| b.as_i64())
            });
        if let Some(d) = v.get_mut(vocal) {
            let role_vocal = d
                .get("role")
                .and_then(|r| r.as_str())
                .map(is_vocal_role)
                .unwrap_or(is_vocal_role(role_fallback));
            let source_start = d.get("sourceStartBar").and_then(|x| x.as_i64()).unwrap_or(1);
            // ALC-416 : recalage dès qu'une plage chantée RÉELLE commence à M2 ou plus loin (ALC-412
            // exigeait M5) — un `sourceStartBar` resté à 1 fait démarrer la source sur un silence.
            if role_vocal && source_start <= 1 && first_span >= MIN_VOCAL_ENTRY_REALIGN_BAR {
                if let Some(obj) = d.as_object_mut() {
                    let target = (first_span as i64).saturating_sub(1).max(1);
                    obj.insert("sourceStartBar".to_string(), serde_json::json!(target));
                    fixes += 1;
                    eprintln!(
                        "[chef_llm] ALC-412/416 : sourceStartBar de {vocal} recalé à M{target} (première plage chantée M{first_span}) — plus de trou vocal d'intro"
                    );
                }
            }
            // ALC-416 — SYNCHRONISATION DE L'ENTRÉE : `entryBar` est la mesure du PREMIER repère qui
            // fait chanter la platine vocale. Un en-tête qui annonce une entrée ailleurs décrit une
            // autre partition que sa propre timeline.
            if let Some(first_bar) = first_vocal_bar {
                let current = d.get("entryBar").and_then(|x| x.as_i64()).unwrap_or(1);
                if first_bar >= 1 && current != first_bar {
                    if let Some(obj) = d.as_object_mut() {
                        obj.insert("entryBar".to_string(), serde_json::json!(first_bar));
                        fixes += 1;
                        eprintln!(
                            "[chef_llm] ALC-416 : entryBar de {vocal} synchronisé à M{first_bar} (première entrée vocale de la timeline)"
                        );
                    }
                }
            }
        }
    }
    // 13. ALC-417 — EN-TÊTE D'ARC HONNÊTE : quand la seule platine vocale monopolise tout le chant sans
    //     que la partenaire puisse chanter (rôle instrumental), la partition assumerait un duo qu'elle
    //     n'est pas. Le concept nomme alors le relais de voix, une fois, sans toucher aux libellés de
    //     repère (qui décrivent, eux, ce qui s'y passe).
    if swap_notice_needed {
        let deck_letter = if ctx.vocal_deck() == "deckB" { "B" } else { "A" };
        let notice = format!("Vocal-swap assumé — voix portée par la platine {deck_letter}");
        if let Some(obj) = v.as_object_mut() {
            let current = obj
                .get("creativeConcept")
                .and_then(|c| c.as_str())
                .unwrap_or_default()
                .trim()
                .to_string();
            if !current.contains("Vocal-swap") {
                let merged = if current.is_empty() {
                    notice
                } else {
                    format!("{current} — {notice}")
                };
                obj.insert("creativeConcept".to_string(), serde_json::json!(merged));
                fixes += 1;
            }
        }
    }
    // 12. ALC-417 — PLANCHER DE DUCKING GARANTI SUR L'OBJET RETOURNÉ : c'est le DERNIER mot de la fonction,
    //     après toute reconstruction ou normalisation de `eq`, et il porte sur le JSON sérialisé au
    //     frontend — pas seulement sur une valeur interne. Sous harmonie verrouillée, `duckGainDb` passe à
    //     `min(valeur courante, -4.5)` : un creux déjà plus profond (`-5.0`, `-6.0`) reste intact, un
    //     conteneur `eq` absent ou mal formé est recréé. Loi pure, idempotente (une seconde passe rend 0).
    if enforce_duck_floor(v, ctx.harmonic_alert) {
        fixes += 1;
        eprintln!(
            "[chef_llm] ALC-413/417 : creux de ducking porté à {DUCK_FLOOR_DB} dB au plus sous harmonie verrouillée ({})",
            ctx.harmonic_alert
        );
    }
    fixes
}

/// Ajoute le champ racine `source` à une partition.
fn tag_source(v: &mut serde_json::Value, source: &'static str) {
    if let Some(obj) = v.as_object_mut() {
        obj.insert("source".to_string(), serde_json::Value::String(source.into()));
    }
}

/// ALC-298-8 / ALC-407 : répare un `filterA` / `filterB` **présent mais invalide** (absent → déjà
/// valide, `null`, type inconnu, `hpf` sans `freqHz`…) : ramène le filtre à un bypass neutre
/// `{"type": "none"}`, **sauf** quand seule la rampe sort des bornes — auquel cas elle est bornée
/// dans `0.25..=16.0` (DeepSeek renvoie parfois `0.0` ou `32.0`) : la partition est conservée au lieu
/// de basculer en repli hors-ligne pour un détail de contrat.
fn normalize_filter_keys(obj: &mut serde_json::Map<String, serde_json::Value>) {
    for key in ["filterA", "filterB"] {
        let replacement = match obj.get(key) {
            None => None,
            Some(inner) if validate_filter(inner) => None,
            Some(inner) => {
                // Rampe seule hors bornes → bornage propre (fréquence et type valides).
                let clamped = inner.as_object().and_then(|f| {
                    let ty = f.get("type").and_then(|t| t.as_str())?;
                    if !matches!(ty, "hpf" | "lpf") {
                        return None;
                    }
                    let freq = f.get("freqHz").and_then(|x| x.as_f64())?;
                    if !(80.0..=16000.0).contains(&freq) {
                        return None;
                    }
                    let ramp = f
                        .get("rampBeats")
                        .and_then(|x| x.as_f64())
                        .unwrap_or(2.0)
                        .clamp(0.25, 16.0);
                    Some(serde_json::json!({
                        "type": ty,
                        "freqHz": freq,
                        "rampBeats": ramp,
                    }))
                });
                Some(clamped.unwrap_or_else(|| serde_json::json!({ "type": "none" })))
            }
        };
        if let Some(value) = replacement {
            obj.insert(key.to_string(), value);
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

/// Applique les garde-fous à une sortie distante : nettoyage (` thinking` + clôtures Markdown),
/// extraction du JSON, normalisation des métadonnées / mesures / filtres, `other` réparé, lois
/// physiques + verrou harmonique, validation **détaillée**, source posée.
///
/// ALC-307 / ALC-407 : `Err(...)` porte la **raison exacte** du refus, sous forme de code
/// exploitable — `serde_parse_error: <msg>` (JSON illisible) ou `validation_error: <msg>`
/// (contrôle de structure nommé) — plus jamais un « JSON invalide » aveugle.
/// Conservé pour les appelants sans contexte (tests, outils) : contexte neutre par défaut.
#[allow(dead_code)]
fn finalize_openrouter_payload(raw: &str, default_title: &str) -> Result<serde_json::Value, String> {
    finalize_openrouter_payload_with_context(raw, default_title, &ScoreContext::default())
}

/// Variante contextuelle (ALC-407) : la spécialité détectée, l'alerte harmonique et les rôles des
/// platines sont connus de l'appelant — le verrou harmonique et les métadonnées calculées
/// (`archetype`, `creativeConcept`) en dépendent.
fn finalize_openrouter_payload_with_context(
    raw: &str,
    default_title: &str,
    ctx: &ScoreContext,
) -> Result<serde_json::Value, String> {
    let json = extract_json_object(raw);
    let mut v: serde_json::Value =
        serde_json::from_str(&json).map_err(|e| format!("serde_parse_error: {e}"))?;
    normalize_metadata(&mut v, default_title, ctx);
    normalize_timeline_bars(&mut v);
    normalize_filters(&mut v);
    // ALC-273 : `other` garanti sur la platine instrumentale AVANT le verrou harmonique — sinon le
    // garde-fou ré-ajouterait le thème que le verrou vient justement de couper (ALC-407).
    instrument_stem_guard(&mut v);
    // ALC-406 / ALC-407 : lois physiques (double basse, blocs redondants) puis verrou harmonique.
    // ALC-418 : SCELLEMENT — c'est le `seal_final_output` qui clôt la chaîne (lois + plancher d'EQ
    // reposé), donc aucun chemin distant (réponse directe ou relance unique) ne sort non scellé.
    seal_final_output(&mut v, ctx);
    validate_arrangement_value(&v).map_err(|detail| format!("validation_error: {detail}"))?;
    tag_source(&mut v, SOURCE_OPENROUTER);
    Ok(v)
}

/// Motif de repli **explicite et exploitable** (ALC-407), dérivé du message d'erreur réseau/HTTP
/// (jamais de clé). Vocabulaire stable, aligné sur celui attendu par le diagnostic :
/// `api_key_missing` · `timeout` · `http_error_<code>` · `network_error` · `empty_response` ·
/// `truncated_response` · `serde_parse_error: <msg>` · `validation_error: <msg>` · `mode offline`.
fn short_fallback_reason(err: &str) -> String {
    let lower = err.to_lowercase();
    if lower.contains("délai dépassé") || lower.contains("timeout") {
        return "timeout".to_string();
    }
    if let Some(code) = http_status_of(err) {
        return format!("http_error_{code}");
    }
    if lower.contains("connexion impossible") || lower.contains("échec de la requête http") {
        return "network_error".to_string();
    }
    if lower.contains("finish_reason=length") {
        // ALC-310 : contenu vide ET réponse coupée — même motif que le chemin `Ok` d'ALC-306.
        return "truncated_response".to_string();
    }
    if lower.contains("sans contenu exploitable") {
        // `200 OK` sans contenu : le code reste explicite et le détail (`finish_reason`) est conservé.
        let head: String = err.chars().take(60).collect();
        return format!("empty_response: {head}");
    }
    let head: String = err.chars().take(60).collect();
    format!("openrouter_error: {head}")
}

/// Code HTTP (100..=599) reconnu dans un message d'erreur OpenRouter : les messages produits par
/// [`classify_status`] portent le statut entre parenthèses (`Clé API OpenRouter refusée (401). …`) et
/// le cas générique le nomme en clair (`OpenRouter a répondu 500. …`). `None` si aucun statut.
fn http_status_of(err: &str) -> Option<u16> {
    for (i, c) in err.char_indices() {
        if !c.is_ascii_digit() {
            continue;
        }
        let run: String = err[i..].chars().take_while(char::is_ascii_digit).collect();
        if run.len() >= 3 {
            if let Ok(code) = run[..3].parse::<u16>() {
                if (100..=599).contains(&code) {
                    return Some(code);
                }
            }
        }
    }
    None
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
    negatives: &[(String, String, i64)],
) -> (serde_json::Value, &'static str, Option<String>) {
    let cfg = read_config(base);
    // ALC-407 : niveau harmonique et rôles du duo — le verrou s'applique à la sortie distante comme
    // au repli déterministe, avec le même contexte.
    let (role_a, role_b) = deck_roles(specialty, a);
    let harmonic_alert = harmonic_alert(a.camelot_key.as_deref(), b.camelot_key.as_deref());
    let ctx = ScoreContext {
        specialty,
        harmonic_alert,
        role_a,
        role_b,
        // ALC-412 : plages chantées réelles — la sortie distante est assainie par les mêmes garde-fous
        // de phrasé que le repli (snap anti-guillotine, intro de B, sas neutre sur `clash_risk`).
        vocal_spans_a: normalized_vocal_spans(a),
        vocal_spans_b: normalized_vocal_spans(b),
    };
    // ALC-298-8 : `reason` est assigné sur chaque chemin qui retombe sur la partition déterministe.
    let reason: Option<String>;
    if cfg.mode == MODE_OPENROUTER {
        match cfg.api_key.as_deref() {
            Some(key) => {
                let prompt = build_chef_prompt(specialty, a, b, rules, neighbors, negatives);
                match generate_with_openrouter(&cfg, key, &prompt) {
                    Ok((raw, finish_reason)) => match finalize_openrouter_payload_with_context(
                        &raw,
                        &default_score_title_with_specialty(a, b, specialty),
                        &ctx,
                    ) {
                        Ok(score) => return (score, SOURCE_OPENROUTER, None),
                        Err(detail) => {
                            // ALC-306 : une réponse coupée par la limite de tokens se diagnostique
                            // explicitement (morceaux longs) au lieu d'un « JSON invalide » générique.
                            // ALC-407 : sinon le code exact du refus est conservé tel quel
                            // (`serde_parse_error: …` ou `validation_error: …`), l'extrait part au log.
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
                                "truncated_response".to_string()
                            } else {
                                detail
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
            None => reason = Some("api_key_missing".to_string()),
        }
    } else {
        reason = Some("mode offline".to_string());
    }
    let mut score = build_deterministic_score(specialty, a, b, rules, neighbors);
    // ALC-407 : tout basculement en repli est journalisé avec son code exact et exploitable.
    eprintln!(
        "[chef_llm] fallback: {}",
        reason.as_deref().unwrap_or("inconnu")
    );
    tag_source(&mut score, SOURCE_DETERMINISTIC);
    tag_fallback_reason(&mut score, reason.as_deref());
    // ALC-418 : le repli déterministe est SCELLÉ APRÈS ses propres étiquettes — le scellement est donc le
    // dernier passage, y compris sur le chemin qui n'appelle pas OpenRouter. Une partition de repli
    // reçoit ici les garde-fous pilotés par la télémétrie (plages chantées, calage de l'entrée vocale)
    // que le gabarit interne n'arme pas toujours, plus le plancher d'EQ sous harmonie verrouillée.
    let sealed = seal_final_output(&mut score, &ctx);
    if sealed > 0 {
        eprintln!(
            "[chef_llm] ALC-418 : sortie de repli scellée ({sealed} correction(s) — garde-fous ALC-413/416/417 appliqués à l'objet final)"
        );
    }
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
    let (rules, neighbors, negatives) = {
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
            FEWSHOT_TARGET,
        )?;
        // ALC-405 : contre-exemples annotés de la même spécialité (priorité) et des plus récentes.
        let negatives =
            crate::library::find_negative_notes_conn(&conn, &specialty, NEGATIVE_TARGET)?;
        (rules, neighbors, negatives)
    };
    // ALC-418 : le contexte de scellement est calculé AVANT le déplacement des métadonnées dans la tâche
    // bloquante — la sortie est ensuite scellée une dernière fois à la frontière IPC, puis tracée.
    let seal_roles = deck_roles(&specialty, &deck_a_meta);
    let seal_alert = harmonic_alert(
        deck_a_meta.camelot_key.as_deref(),
        deck_b_meta.camelot_key.as_deref(),
    );
    let seal_spans_a = normalized_vocal_spans(&deck_a_meta);
    let seal_spans_b = normalized_vocal_spans(&deck_b_meta);
    // La spécialité part dans la tâche bloquante ET sert au scellement : on lui passe une copie.
    let specialty_task = specialty.clone();
    let (mut score, _source, _reason) = tauri::async_runtime::spawn_blocking(move || {
        compose_score(
            &base,
            &specialty_task,
            &deck_a_meta,
            &deck_b_meta,
            &rules,
            &neighbors,
            &negatives,
        )
    })
    .await
    .map_err(|e| Error::ChefLlm(format!("tâche de génération interrompue : {e}")))?;
    // ALC-418 — SCELLEMENT À LA FRONTIÈRE IPC : dernier passage avant la sérialisation, quel que soit le
    // chemin qui a produit la partition (OpenRouter, relance unique, repli déterministe). C'est ici que
    // se joue la garantie « ce qui sort est ce qui a été assaini ».
    {
        let ctx = ScoreContext {
            specialty: &specialty,
            harmonic_alert: seal_alert,
            role_a: seal_roles.0,
            role_b: seal_roles.1,
            vocal_spans_a: seal_spans_a,
            vocal_spans_b: seal_spans_b,
        };
        let sealed = seal_final_output(&mut score, &ctx);
        if sealed > 0 {
            eprintln!(
                "[chef_llm] ALC-418 : sortie IPC scellée ({sealed} correction(s) appliquée(s) au dernier moment)"
            );
        }
    }
    // ALC-418 — trace de sortie : ce que le frontend VA recevoir, sur une seule ligne.
    eprintln!("{}", format_ipc_out_trace(&score));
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
            compose_score(&base, "ost-vocal", &DeckMeta::default(), &DeckMeta::default(), &[], &[], &[]);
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
            compose_score(&base, "ost-vocal", &DeckMeta::default(), &DeckMeta::default(), &[], &[], &[]);
        assert_eq!(source, SOURCE_DETERMINISTIC);
        assert_eq!(score["source"].as_str(), Some("deterministic-fallback"));
        assert!(validate_arrangement_json(&score.to_string()));
        // ALC-298-8 : clé absente → motif explicite, plus de repli muet.
        assert_eq!(reason.as_deref(), Some("api_key_missing"));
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

    /// ALC-405 : le few-shot se complète tout seul depuis `bootstrap_scores.json` quand la base est
    /// vide — deux exemples JSON exploitables dans le message `user`.
    #[test]
    fn alc405_fewshot_falls_back_to_bootstrap_when_db_empty() {
        let a = DeckMeta {
            bpm: 118.0,
            camelot_key: Some("8A".into()),
            ..Default::default()
        };
        let b = DeckMeta {
            bpm: 119.0,
            camelot_key: Some("8B".into()),
            ..Default::default()
        };
        // Spécialité réellement présente dans le bootstrap embarqué.
        let specialty = crate::library::bootstrap_examples()
            .first()
            .map(|e| e.specialty.clone())
            .expect("bootstrap_scores.json non vide");
        let prompt = build_chef_prompt(&specialty, &a, &b, &[], &[], &[]);
        assert!(
            prompt.contains("EXEMPLES DE RÉFÉRENCE À IMITER (2 partitions)"),
            "le few-shot doit être complété à 2 exemples : {prompt}"
        );
        let exemples: Vec<&str> = prompt.split("Exemple ").skip(1).collect();
        assert_eq!(exemples.len(), 2, "exactement 2 exemples");
        for exemple in exemples {
            let json = exemple
                .split(" : ")
                .nth(1)
                .expect("exemple étiqueté")
                .split("\n")
                .next()
                .unwrap()
                .trim();
            let v: serde_json::Value =
                serde_json::from_str(json).expect("exemple de référence = JSON valide");
            assert_eq!(v["version"].as_str(), Some("1.0"));
            assert!(v.get("timeline").is_some(), "exemple complet (timeline)");
        }
        assert!(
            !prompt.contains("CONTRE-EXEMPLES"),
            "aucun contre-exemple en base → aucune section"
        );
    }

    /// ALC-405 : les réussites utilisateur (rating >= 4) passent devant le bootstrap.
    #[test]
    fn alc405_user_rated_examples_take_priority_over_bootstrap() {
        let a = DeckMeta {
            bpm: 118.0,
            camelot_key: Some("7A".into()),
            ..Default::default()
        };
        let b = DeckMeta {
            bpm: 118.5,
            camelot_key: Some("7A".into()),
            ..Default::default()
        };
        let rated = |id: &str, title: &str, json: &str| crate::library::ArrangementScore {
            id: id.into(),
            title: title.into(),
            track_a_id: None,
            track_b_id: None,
            specialty: "ost-vocal".into(),
            master_bpm: 118.0,
            camelot_a: Some("7A".into()),
            camelot_b: Some("7A".into()),
            score_json: json.into(),
            rating: 5,
            is_template: false,
            created_at: "2026-12-19T00:00:00Z".into(),
            dj_note: None,
        };
        let j1 = r#"{"version":"1.0","title":"Succes 1","timeline":[]}"#;
        let j2 = r#"{"version":"1.0","title":"Succes 2","timeline":[]}"#;
        // Partition notée 3 : sous le seuil d'apprentissage (jamais promue en exemple).
        let mut faible = rated("u3", "SOUS LE SEUIL", r#"{"version":"1.0","title":"Mitige","timeline":[]}"#);
        faible.rating = 3;
        let neighbors = vec![
            rated("u1", "Succes utilisateur 1", j1),
            rated("u2", "Succes utilisateur 2", j2),
            faible,
        ];
        let prompt = build_chef_prompt("ost-vocal", &a, &b, &[], &neighbors, &[]);
        assert!(prompt.contains("Succes utilisateur 1"), "1er exemple = réussite utilisateur");
        assert!(prompt.contains("Succes utilisateur 2"), "2e exemple = réussite utilisateur");
        assert!(prompt.contains(j1) && prompt.contains(j2));
        // La partition notée 3 (sous le seuil) n'est jamais promue, et le bootstrap n'est pas appelé.
        assert!(!prompt.contains("SOUS LE SEUIL"));
        for b0 in crate::library::bootstrap_examples() {
            assert!(
                !prompt.contains(&b0.score_json),
                "2 réussites utilisateur → aucun complément bootstrap ({})",
                b0.specialty
            );
        }
        assert!(prompt.starts_with("Spécialité mashup : ost-vocal."), "user : forme stable");
    }

    /// ALC-405 : les contre-exemples annotés (rating <= 2 + `dj_note`) sont injectés dans le `user`,
    /// et le `SYSTEM_PROMPT` reste 100 % statique (aucune interpolation, cache-friendly).
    #[test]
    fn alc405_negative_examples_injected_and_system_prompt_static() {
        let a = DeckMeta {
            bpm: 118.0,
            camelot_key: Some("7A".into()),
            ..Default::default()
        };
        let b = DeckMeta {
            bpm: 118.0,
            camelot_key: Some("7A".into()),
            ..Default::default()
        };
        let negatives = vec![
            (
                "Mashup raté".to_string(),
                "flow syncopé noyé par les cuivres, couper `other` aux couplets".to_string(),
                1_i64,
            ),
            ("Autre échec".to_string(), "intro de 24 mesures".to_string(), 2_i64),
        ];
        let prompt = build_chef_prompt("ost-vocal", &a, &b, &[], &[], &negatives);
        assert!(prompt.contains("CONTRE-EXEMPLES À ÉVITER (notes du DJ, rating <= 2)"));
        assert!(prompt.contains("flow syncopé noyé par les cuivres"));
        assert!(prompt.contains("Mashup raté (rating 1)"));
        assert!(prompt.contains("Autre échec (rating 2)"));
        // Toujours 2 exemples positifs, même sans aucune partition en base.
        assert!(prompt.contains("EXEMPLES DE RÉFÉRENCE À IMITER (2 partitions)"));
        // Contrainte de rampe explicitement rappelée dans le prompt statique ET dans le user.
        assert!(SYSTEM_PROMPT.contains("0.25..16"));
        assert!(prompt.contains("0.25..16"));
        // Aucune donnée dynamique ne fuit dans le `SYSTEM_PROMPT` : tout vit dans le `user`.
        for marqueur in [
            "{specialty}",
            "{directive}",
            "Exemple 1",
            "CONTRE-EXEMPLES",
            "Platine A : BPM=",
            "Spécialité mashup :",
        ] {
            assert!(
                !SYSTEM_PROMPT.contains(marqueur),
                "SYSTEM_PROMPT doit rester statique ({marqueur})"
            );
        }
    }

    /// ALC-405 : une directive secondaire proche (tempo + mode) accompagne la directive principale.
    #[test]
    fn alc405_secondary_directive_is_close_in_tempo_and_mode() {
        let minor = secondary_directive("funkpop80s-hiphop90s-hook-duet", 118.0, true);
        assert!(minor.is_some(), "une règle mineure proche existe autour de 118 BPM");
        let d = minor.unwrap();
        assert_ne!(d.specialty, "funkpop80s-hiphop90s-hook-duet");
        assert!(
            (d.bpm_mid - 118.0).abs() <= SECONDARY_DIRECTIVE_BPM_WINDOW,
            "directive réellement proche en tempo"
        );
        // Aucune doublon : une spécialité inconnue ne se cite jamais elle-même.
        assert!(
            secondary_directive("specialite-inexistante", 300.0, false).is_none(),
            "hors fenêtre → pas de directive secondaire"
        );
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
        let prompt = build_chef_prompt("ost-vocal", &a, &b, &[], &[], &[]);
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
            "truncated_response"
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
        assert!(SYSTEM_PROMPT.contains("6 à 12"));
        assert!(SYSTEM_PROMPT.contains("40 caractères maximum"));
        // ALC-413 : cadrage compact — plafond de portée/densité, durée minimale des blocs vocaux et
        // filtre de fermeture de l'outro (règle 19, toujours dans la constante statique).
        assert!(SYSTEM_PROMPT.contains("AU PLUS 104 mesures"));
        assert!(SYSTEM_PROMPT.contains("AU PLUS 14 repères"));
        assert!(SYSTEM_PROMPT.contains("AU MOINS 4 mesures"));
        // ALC-416 : plafond de durée d'un bloc vocal, filtre destructeur interdit et outro fermée.
        assert!(SYSTEM_PROMPT.contains("AU PLUS 16 mesures"));
        assert!(SYSTEM_PROMPT.contains("freqHz` ≤ 1400"));
        assert!(SYSTEM_PROMPT.contains("`rampBeats` ≥ 12"));
        assert!(SYSTEM_PROMPT.contains("hpf` ≥ 220 Hz"));
        assert!(SYSTEM_PROMPT.contains("jamais de Drum Swap"));
        // ALC-417 : plancher d'EQ, dynamique de duo et respiration finale.
        assert!(SYSTEM_PROMPT.contains("AU MOINS -4.5 dB"));
        assert!(SYSTEM_PROMPT.contains("caméo d'au moins 4 mesures"));
        assert!(SYSTEM_PROMPT.contains("au moins 6 mesures sans aucune voix"));
        // ALC-420 : cohérence rédactionnelle (durées des libellés, creux cité, ouvertures vocales).
        assert!(SYSTEM_PROMPT.contains("Cohérence rédactionnelle"));
        assert!(SYSTEM_PROMPT.contains("l'écart RÉEL jusqu'au repère suivant"));
        assert!(SYSTEM_PROMPT.contains("n'annonce aucune durée"));
        assert!(SYSTEM_PROMPT.contains("jamais un -4 dB figé"));
        assert!(SYSTEM_PROMPT.contains("si M1 est instrumental"));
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
        // ALC-406 : trois niveaux — compatible (0 / ±1 / relatif), protect_chorus_other (+2 pas de
        // même mode) et clash_risk (2 pas de modes opposés, ou 3 pas et plus).
        assert_eq!(harmonic_alert(Some("11B"), Some("1B")), "protect_chorus_other");
        // ±1 quinte, même mode → compatible (avec bouclage 12 ↔ 1).
        assert_eq!(harmonic_alert(Some("11B"), Some("10B")), "compatible");
        assert_eq!(harmonic_alert(Some("11B"), Some("12B")), "compatible");
        // Même numéro, mode relatif majeur/mineur → compatible.
        assert_eq!(harmonic_alert(Some("11B"), Some("11A")), "compatible");
        // Même clé → compatible ; +2 pas de même mode → protection de refrain (et non un clash sec).
        assert_eq!(harmonic_alert(Some("11B"), Some("11B")), "compatible");
        assert_eq!(harmonic_alert(Some("11B"), Some("9B")), "protect_chorus_other");
        assert_eq!(harmonic_alert(Some("9B"), Some("11B")), "protect_chorus_other");
        // 2 pas avec modes opposés, et 3 pas et plus → clash franc.
        assert_eq!(harmonic_alert(Some("8A"), Some("10B")), "clash_risk");
        assert_eq!(harmonic_alert(Some("11B"), Some("8B")), "clash_risk");
        // `harmonicRelation` suit la même mesure (relation vs alerte).
        assert_eq!(harmonic_relation(Some("11B"), Some("11B")), "same");
        assert_eq!(harmonic_relation(Some("11B"), Some("10B")), "adjacent");
        assert_eq!(harmonic_relation(Some("11B"), Some("11A")), "relative");
        assert_eq!(harmonic_relation(Some("11B"), Some("9B")), "energy_boost_plus2");
        assert_eq!(harmonic_relation(Some("11B"), Some("8B")), "clash_risk");
        // Clé absente / illisible : jamais bloquant (le modèle garde la main).
        assert_eq!(harmonic_alert(None, Some("9B")), "compatible");
        assert_eq!(harmonic_alert(Some("—"), None), "compatible");
        assert_eq!(harmonic_alert(Some("13B"), Some("9B")), "compatible");
        assert_eq!(harmonic_relation(None, Some("9B")), "same");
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
        // ALC-406 : 11B × 8B = 3 pas sur la roue → clash franc (le +2 pas porte désormais l'alerte
        // `protect_chorus_other`).
        let a = DeckMeta { bpm: 128.0, camelot_key: Some("11B".into()), ..DeckMeta::default() };
        let b = DeckMeta { bpm: 96.0, camelot_key: Some("8B".into()), ..DeckMeta::default() };
        let prompt = build_chef_prompt("ost-vocal", &a, &b, &[], &[], &[]);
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
        assert_eq!(
            short_fallback_reason("Réseau injoignable : délai dépassé"),
            "timeout"
        );
        assert_eq!(short_fallback_reason("HTTP 429 quota"), "http_error_429");
        // ALC-407 : les codes HTTP et le cas générique sont explicites.
        assert_eq!(
            short_fallback_reason("Clé API OpenRouter refusée (401). No auth credentials"),
            "http_error_401"
        );
        assert_eq!(
            short_fallback_reason("Réseau injoignable (openrouter.ai) : connexion impossible"),
            "network_error"
        );
        assert_eq!(http_status_of("OpenRouter a répondu 500. boom"), Some(500));
        assert_eq!(http_status_of("aucun statut ici"), None);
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
            vec![1, 8, 24, 40, 56, 72, 84],
            "arc 7 chapitres dans le format compact 88–104 mesures (ALC-407)"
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
        assert!(broken.contains("serde_parse_error"), "{broken}");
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
        // ALC-416 : une section chantée de plus de seize mesures reçoit une respiration (sas neutre) —
        // l'arc déterministe gagne donc un chapitre, dans le même plafond de portée.
        assert_eq!(tl.len(), 8, "intro + sections + respiration ALC-416 + outro");
        // ALC-407 : le repli déterministe est plafonné au format compact (88–104 mesures) même quand
        // les cartes du duo couvrent 128 mesures.
        assert_eq!(tl.last().unwrap()["bar"].as_u64(), Some(96));
        assert!(
            tl.last().unwrap()["bar"].as_u64().unwrap() <= DETERMINISTIC_MAX_BARS as u64,
            "timeline plafonnée à {DETERMINISTIC_MAX_BARS} mesures"
        );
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
        // ALC-394 : la rampe demandée par une partition de référence (32 temps) dépasse le contrat
        // 0,25..=16 — refusée telle quelle, acceptée une fois ramenée à 16.
        assert!(!validate_arrangement_json(&cue(r#"{"type":"lpf","freqHz":900.0,"rampBeats":32.0}"#)));
        assert!(validate_arrangement_json(&cue(r#"{"type":"lpf","freqHz":900.0,"rampBeats":16.0}"#)));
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

    // ── ALC-406 : lecture audio, fiche acoustique, lois physiques & routage ────────────────────

    /// Vrai si aucun repère de `timeline` n'active `bass` sur les deux platines à la fois.
    fn assert_no_double_bass(v: &serde_json::Value) {
        for cue in v["timeline"].as_array().expect("timeline") {
            let has = |deck: &str| {
                cue.get(deck)
                    .and_then(|d| d.as_array())
                    .map(|a| a.iter().any(|s| s.as_str() == Some("bass")))
                    .unwrap_or(false)
            };
            assert!(
                !(has("deckA") && has("deckB")),
                "double basse interdite au repère {cue}"
            );
        }
    }

    /// Vrai si aucun repère ne duplique strictement (stems + crossfader + filtres) le précédent.
    fn assert_no_redundant_blocks(v: &serde_json::Value) {
        let mut previous: Option<String> = None;
        for cue in v["timeline"].as_array().expect("timeline") {
            let sig = cue_signature(cue);
            assert_ne!(
                previous.as_deref(),
                Some(sig.as_str()),
                "bloc strictement redondant au repère {cue}"
            );
            previous = Some(sig);
        }
    }

    /// ALC-406 : le `SYSTEM_PROMPT` porte les cinq règles de lecture audio et reste 100 % statique
    /// (aucun emplacement d'interpolation — le prompt caching OpenRouter en dépend).
    #[test]
    fn alc406_system_prompt_declares_audio_reading_rules() {
        // Règle 1 — compréhension réelle des deux titres (pas d'OST inventé).
        assert!(SYSTEM_PROMPT.contains("Compréhension des deux titres"));
        assert!(SYSTEM_PROMPT.contains("Invention d'un habillage") || SYSTEM_PROMPT.contains("inventer un habillage"));
        // Règle 2 — repères lus dans `barEnergyMap`.
        assert!(SYSTEM_PROMPT.contains("`firstDrumBar`"));
        assert!(SYSTEM_PROMPT.contains("`firstVocalBar`"));
        assert!(SYSTEM_PROMPT.contains("`peakBar`"));
        assert!(SYSTEM_PROMPT.contains("JAMAIS le stem `vocals` au milieu d'un bloc"));
        // Règle 3 — protection harmonique Camelot (0/±1/relatif vs +2 quintes).
        assert!(SYSTEM_PROMPT.contains("1850-2100 Hz"));
        assert!(SYSTEM_PROMPT.contains("+2 quintes"));
        assert!(SYSTEM_PROMPT.contains("COUPE TOTALEMENT `A.other`"));
        // Règle 4 — lois physiques absolues.
        assert!(SYSTEM_PROMPT.contains("ZÉRO double basse"));
        assert!(SYSTEM_PROMPT.contains("jamais `bass` sur A et B simultanément"));
        assert!(SYSTEM_PROMPT.contains("ZÉRO collision vocale"));
        assert!(SYSTEM_PROMPT.contains("ZÉRO bloc redondant"));
        assert!(SYSTEM_PROMPT.contains("115 et 130 Hz"));
        // Règle 5 — dramaturgie et bornes de rampe.
        assert!(SYSTEM_PROMPT.contains("`rampBeats` STRICTEMENT dans 0.25..16"));
        assert!(SYSTEM_PROMPT.contains("vraie respiration"));
        // Statique : `const &str` (littéral compilé) sans emplacement d'interpolation, alors que le
        // prompt `user` varie bien d'une paire à l'autre.
        assert!(!SYSTEM_PROMPT.contains("{}"), "aucun emplacement d'interpolation");
        let a1 = DeckMeta { bpm: 89.6, camelot_key: Some("9B".into()), ..DeckMeta::default() };
        let b1 = DeckMeta { bpm: 91.6, camelot_key: Some("11B".into()), ..DeckMeta::default() };
        let a2 = DeckMeta { bpm: 128.0, camelot_key: Some("8A".into()), ..DeckMeta::default() };
        let b2 = DeckMeta { bpm: 120.0, camelot_key: Some("8B".into()), ..DeckMeta::default() };
        assert_ne!(
            build_chef_prompt("pop-rock", &a1, &b1, &[], &[], &[]),
            build_chef_prompt("pop-rock", &a2, &b2, &[], &[], &[]),
            "les données de session vivent dans le prompt user, pas dans le système"
        );
    }

    /// ALC-406 : le gabarit déterministe n'engendre JAMAIS deux basses simultanées (défaut M25 du
    /// gabarit `ost-vocal`) ni deux repères strictement redondants (M49) — vérifié sur `ost-vocal` et
    /// sur la paire non-OST chantée 89.6 BPM `9B` × 91.6 BPM `11B`.
    #[test]
    fn alc406_deterministic_score_never_double_bass() {
        let ost = build_deterministic_score("ost-vocal", &DeckMeta::default(), &DeckMeta::default(), &[], &[]);
        assert_no_double_bass(&ost);
        assert_no_redundant_blocks(&ost);

        let a = DeckMeta {
            bpm: 89.6,
            camelot_key: Some("9B".into()),
            genre: Some("Synth-pop".into()),
            artist: Some("Depeche Mode".into()),
            title: Some("Enjoy the Silence".into()),
            vocal_activity_ratio: Some(0.40),
            ..DeckMeta::default()
        };
        let b = DeckMeta {
            bpm: 91.6,
            camelot_key: Some("11B".into()),
            genre: Some("Post-punk".into()),
            artist: Some("The Stranglers".into()),
            title: Some("Golden Brown".into()),
            vocal_activity_ratio: Some(0.35),
            ..DeckMeta::default()
        };
        let specialty = detect_specialty(&a, &b);
        let score = build_deterministic_score(&specialty, &a, &b, &[], &[]);
        assert_no_double_bass(&score);
        assert_no_redundant_blocks(&score);
        // Le refrain vocal ne double jamais le grave : `bass` reste sur la platine A seule.
        for cue in score["timeline"].as_array().unwrap() {
            if let Some(db) = cue["deckB"].as_array() {
                assert!(
                    !db.iter().any(|s| s.as_str() == Some("bass")),
                    "aucune basse sur deckB : {cue}"
                );
            }
        }
    }

    /// ALC-406 : le normalisateur d'une sortie distante assainit la double basse (retirée de la
    /// platine secondaire) et écarte le bloc strictement redondant — la partition est conservée.
    #[test]
    fn alc406_sanitizer_fixes_double_bass_and_drops_redundant_blocks() {
        // M25 : `deckB: ["vocals","bass"]` sous `deckA: ["drums","bass","other"]` → double basse.
        // M49 : une fois le grave retiré de la platine secondaire à M25, ce repère répète exactement
        // M25 (stems ET crossfader ET filtres) → strictement redondant, donc écarté.
        let raw = r#"{"version":"1.0","title":"Fautes","timeline":[
            {"bar":9,"deckA":["drums","bass","other"],"deckB":["vocals"],"crossfader":0.5},
            {"bar":25,"deckA":["drums","bass","other"],"deckB":["vocals","bass"],"crossfader":0.7},
            {"bar":49,"deckA":["drums","bass","other"],"deckB":["vocals"],"crossfader":0.7}
        ]}"#;
        let v = finalize_openrouter_payload(raw, "Titre de test").expect("assaini puis validé");
        let tl = v["timeline"].as_array().unwrap();
        assert_eq!(tl.len(), 2, "le repère redondant M49 est écarté : {tl:?}");
        assert_no_double_bass(&v);
        assert_no_redundant_blocks(&v);
        let cue25 = tl.iter().find(|c| c["bar"] == 25).expect("repère M25");
        assert!(
            cue25["deckA"].as_array().unwrap().iter().any(|s| s == "bass"),
            "l'assise rythmique A garde le grave : {cue25}"
        );
        assert!(
            !cue25["deckB"].as_array().unwrap().iter().any(|s| s == "bass"),
            "le grave est retiré de la platine secondaire : {cue25}"
        );
        // Le garde-fou déterministe s'applique aussi directement à la fonction dédiée.
        let mut direct = serde_json::json!({
            "version": "1.0", "title": "t",
            "deckA": {"role": "ost-instrumental"},
            "deckB": {"role": "vocal"},
            "timeline": [{"bar": 1, "deckA": ["drums","bass","other"], "deckB": ["vocals","bass"]}]
        });
        assert_eq!(
            enforce_physical_laws(&mut direct, &ScoreContext::default()),
            2,
            "deux corrections : la double basse ET la fermeture d'outro du dernier repère (ALC-416)"
        );
        assert_no_double_bass(&direct);
    }

    /// ALC-406 : une paire non-OST chantée en mid-tempo lent (89.6 BPM `9B` × 91.6 BPM `11B`) n'est
    /// plus routée sur `ost-vocal`, et sa fiche acoustique porte l'alerte de protection de refrain
    /// ainsi que les repères déduits de `barEnergyMap`.
    #[test]
    fn alc406_slow_sung_non_ost_duo_is_not_routed_to_ost_vocal() {
        let a = DeckMeta {
            bpm: 89.6,
            camelot_key: Some("9B".into()),
            genre: Some("Synth-pop".into()),
            vocal_activity_ratio: Some(0.40),
            bar_energy_map: vec![
                energy_block(1, 30, 20, 40, 0),
                energy_block(9, 55, 40, 60, 62),
                energy_block(33, 85, 80, 75, 70),
            ],
            ..DeckMeta::default()
        };
        let b = DeckMeta {
            bpm: 91.6,
            camelot_key: Some("11B".into()),
            genre: Some("Post-punk".into()),
            vocal_activity_ratio: Some(0.35),
            bar_energy_map: vec![energy_block(1, 25, 15, 35, 0), energy_block(17, 60, 45, 65, 58)],
            ..DeckMeta::default()
        };
        let specialty = detect_specialty(&a, &b);
        assert_ne!(specialty, "ost-vocal", "aucun titre n'est une bande originale");
        assert_eq!(specialty, "pop-rock", "routage vocal pop-rock attendu");

        let prompt = build_chef_prompt(&specialty, &a, &b, &[], &[], &[]);
        // La fiche acoustique est un objet JSON : on la relit telle que le modèle la reçoit plutôt que
        // de dépendre de l'ordre (alphabétique) de sérialisation de `serde_json`.
        let marker = "déduits de barEnergyMap) : ";
        let start = prompt.find(marker).expect("fiche acoustique présente") + marker.len();
        let rest = &prompt[start..];
        let end = rest.find("\nRègles actives").expect("fin de la fiche acoustique");
        let summary: serde_json::Value =
            serde_json::from_str(&rest[..end]).expect("pairSummary = JSON valide");
        assert_eq!(
            summary["harmonicAlert"].as_str(),
            Some("protect_chorus_other"),
            "alerte de protection de refrain attendue : {summary}"
        );
        assert_eq!(summary["harmonicRelation"].as_str(), Some("energy_boost_plus2"));
        assert_eq!(summary["camelotA"].as_str(), Some("9B"));
        assert_eq!(summary["camelotB"].as_str(), Some("11B"));
        assert_eq!(summary["masterBpm"].as_f64(), Some(90.6));
        assert_eq!(summary["bpmDeltaPercent"].as_f64(), Some(2.23));
        assert_eq!(summary["targetMashupBars"].as_u64(), Some(64));
        // Repères déduits automatiquement de `barEnergyMap` (aucun n'est fourni par la télémétrie) :
        // l'assise de A arrive à M9 (drums 30 < 40 au premier bloc), sa première voix aussi, son
        // refrain (bloc fort ET chanté) est à M33 ; B n'a ni batterie ni voix avant M17.
        assert_eq!(summary["deckA"]["firstDrumBar"].as_u64(), Some(9));
        assert_eq!(summary["deckA"]["firstVocalBar"].as_u64(), Some(9));
        assert_eq!(summary["deckA"]["peakBar"].as_u64(), Some(33));
        assert_eq!(summary["deckA"]["vocalDensity"].as_u64(), Some(67));
        assert_eq!(summary["deckB"]["firstDrumBar"].as_u64(), Some(17));
        assert_eq!(summary["deckB"]["firstVocalBar"].as_u64(), Some(17));
        assert_eq!(summary["deckB"]["vocalDensity"].as_u64(), Some(50));
        // La carte énergétique complète et les métadonnées de titre sont exposées au modèle.
        assert_eq!(summary["deckA"]["barEnergyMap"].as_array().map(|m| m.len()), Some(3));
        assert_eq!(summary["deckA"]["barEnergyMap"][1]["barStart"].as_u64(), Some(9));
        assert_eq!(summary["deckA"]["barEnergyMap"][1]["vocals"].as_u64(), Some(62));
        assert_eq!(summary["deckB"]["barEnergyMap"][0]["tag"].as_str(), Some("bloc-test"));
        assert_eq!(summary["deckA"]["genre"].as_str(), Some("Synth-pop"));
    }

    // ── ALC-407 : verrou harmonique, gabarit compact, diagnostic de repli ──────────────────────

    /// Paire réelle du constat : Depeche Mode (`8A`, 89.6 BPM) × The Stranglers (`11B`, 91.6 BPM) —
    /// 3 pas sur la roue Camelot, donc `clash_risk`.
    fn clash_pair() -> (DeckMeta, DeckMeta) {
        let a = DeckMeta {
            bpm: 89.6,
            camelot_key: Some("8A".into()),
            genre: Some("Synth-pop".into()),
            artist: Some("Depeche Mode".into()),
            title: Some("Enjoy the Silence".into()),
            vocal_activity_ratio: Some(0.40),
            ..DeckMeta::default()
        };
        let b = DeckMeta {
            bpm: 91.6,
            camelot_key: Some("11B".into()),
            genre: Some("Post-punk".into()),
            artist: Some("The Stranglers".into()),
            title: Some("Golden Brown".into()),
            vocal_activity_ratio: Some(0.35),
            ..DeckMeta::default()
        };
        (a, b)
    }

    /// ALC-407 : sous `clash_risk`, ni le gabarit déterministe ni le garde-fou ne laissent deux
    /// `other` superposés ; `A.other` est coupé dès que `B.vocals` chante et le creux passe à -4.5 dB.
    #[test]
    fn alc407_clash_risk_locks_other_and_reinforces_ducking() {
        let (a, b) = clash_pair();
        assert_eq!(
            harmonic_alert(a.camelot_key.as_deref(), b.camelot_key.as_deref()),
            "clash_risk"
        );
        let specialty = detect_specialty(&a, &b);
        let score = build_deterministic_score(&specialty, &a, &b, &[], &[]);
        let has = |cue: &serde_json::Value, deck: &str, stem: &str| -> bool {
            cue[deck]
                .as_array()
                .map(|x| x.iter().any(|v| v.as_str() == Some(stem)))
                .unwrap_or(false)
        };
        for cue in score["timeline"].as_array().unwrap() {
            assert!(
                !(has(cue, "deckA", "other") && has(cue, "deckB", "other")),
                "deux `other` superposés interdits sous clash_risk : {cue}"
            );
            if has(cue, "deckB", "vocals") {
                assert!(
                    !has(cue, "deckA", "other"),
                    "`A.other` doit être coupé sous `B.vocals` : {cue}"
                );
                assert!(has(cue, "deckA", "drums") && has(cue, "deckA", "bass"), "{cue}");
            }
        }
        assert!(
            score["eq"]["duckGainDb"].as_f64().unwrap() <= -4.5,
            "creux renforcé attendu : {}",
            score["eq"]
        );
        assert!(validate_arrangement_json(&score.to_string()));

        // Même verrou appliqué à une sortie distante fautive (double `other` + creux -3.0).
        let mut remote = serde_json::json!({
            "version": "1.0",
            "title": "t",
            "eq": {"duckGainDb": -3.0},
            "deckA": {"role": "ost-instrumental"},
            "deckB": {"role": "vocal"},
            "timeline": [
                {"bar": 1, "deckA": ["drums","bass","other"], "deckB": ["other"], "crossfader": 0.5},
                {"bar": 9, "deckA": ["drums","bass","other"], "deckB": ["vocals","other"], "crossfader": 0.7}
            ]
        });
        let ctx = ScoreContext {
            specialty: specialty.as_str(),
            harmonic_alert: "clash_risk",
            role_a: "instrumental",
            role_b: "vocal",
            vocal_spans_a: Vec::new(),
            vocal_spans_b: Vec::new(),
        };
        enforce_physical_laws(&mut remote, &ctx);
        for cue in remote["timeline"].as_array().unwrap() {
            assert!(
                !(has(cue, "deckA", "other") && has(cue, "deckB", "other")),
                "double `other` non assaini : {cue}"
            );
        }
        assert!(
            !remote["timeline"][1]["deckA"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s == "other"),
            "`A.other` coupé sous la voix : {}",
            remote["timeline"][1]
        );
        assert!(remote["eq"]["duckGainDb"].as_f64().unwrap() <= -4.5);
        assert!(validate_arrangement_json(&remote.to_string()));
    }

    /// ALC-407 : le repli déterministe tient dans le format compact (88–104 mesures), porte un
    /// `archetype` / `creativeConcept` cohérents et une dramaturgie de filtres (intro lpf, une seule
    /// respiration, outro lpf progressif) — plus de timeline mécanique de 145 mesures.
    #[test]
    fn alc407_deterministic_timeline_is_compact_with_metadata() {
        let block = |start: u32, end: u32| BarEnergyBlock {
            bar_start: start,
            bar_end: end,
            drums: 70,
            bass: 60,
            other: 80,
            vocals: 30,
            tag: "climax".to_string(),
        };
        let a = DeckMeta {
            bpm: 89.6,
            camelot_key: Some("8A".into()),
            genre: Some("Synth-pop".into()),
            bar_energy_map: vec![block(1, 8), block(9, 140), block(141, 145)],
            ..DeckMeta::default()
        };
        let b = DeckMeta {
            bpm: 91.6,
            camelot_key: Some("11B".into()),
            genre: Some("Post-punk".into()),
            vocal_activity_ratio: Some(0.40),
            ..DeckMeta::default()
        };
        assert_eq!(total_bars_of(&a, &b), 145, "portée réelle du duo");
        let specialty = detect_specialty(&a, &b);
        let score = build_deterministic_score(&specialty, &a, &b, &[], &[]);
        let tl = score["timeline"].as_array().unwrap();
        let last = tl.last().unwrap()["bar"].as_u64().unwrap();
        assert!(
            last <= DETERMINISTIC_MAX_BARS as u64,
            "timeline plafonnée à {} mesures (dernière borne {last})",
            DETERMINISTIC_MAX_BARS
        );
        assert_eq!(score["archetype"].as_str(), Some(archetype_for(&specialty)));
        let concept = score["creativeConcept"].as_str().expect("creativeConcept non vide");
        assert!(concept.contains("Intro") && concept.contains("climax"), "{concept}");
        assert!(concept.contains("clash"), "le concept nomme le verrou : {concept}");
        let title = score["title"].as_str().unwrap();
        assert!(
            title.contains("8A") && title.contains("11B") && title.contains(specialty.as_str()),
            "titre enrichi, plus de titre sec : {title}"
        );
        // Intro filtrée, une seule respiration nette, outro par lpf progressif.
        assert_eq!(tl[0]["filterA"]["type"].as_str(), Some("lpf"));
        assert!(tl[0]["filterA"]["rampBeats"].as_f64().unwrap() <= 16.0);
        assert_eq!(tl.last().unwrap()["filterA"]["type"].as_str(), Some("lpf"));
        assert_eq!(
            tl.iter()
                .filter(|c| c["label"].as_str().unwrap_or("").contains("respiration"))
                .count(),
            1,
            "une seule respiration : {tl:?}"
        );
        assert!(validate_arrangement_json(&score.to_string()));
    }

    /// ALC-407 : une rampe hors bornes est **bornée** (la partition DeepSeek est conservée), et tout
    /// basculement en repli porte un code explicite.
    #[test]
    fn alc407_ramp_beats_clamped_and_fallback_reason_explicit() {
        let raw = r#"{"version":"1.0","title":"Rampes","timeline":[
            {"bar":1,"deckA":["drums","bass","other"],"deckB":[],"filterA":{"type":"lpf","freqHz":900.0,"rampBeats":32.0}},
            {"bar":9,"deckA":["drums","bass"],"deckB":["vocals"],"filterB":{"type":"hpf","freqHz":280.0,"rampBeats":0.0}}
        ]}"#;
        let v = finalize_openrouter_payload(raw, "Titre").expect("rampe bornée → partition conservée");
        assert_eq!(v["source"].as_str(), Some(SOURCE_OPENROUTER));
        assert_eq!(v["timeline"][0]["filterA"]["rampBeats"].as_f64(), Some(16.0));
        assert_eq!(v["timeline"][1]["filterB"]["rampBeats"].as_f64(), Some(0.25));
        assert_eq!(v["timeline"][0]["filterA"]["freqHz"].as_f64(), Some(900.0));
        assert!(validate_arrangement_json(&v.to_string()));

        // Un filtre réellement inexploitable (fréquence hors plage) reste un bypass neutre EN COURS
        // D'ARC : ALC-416 ne touche que le DERNIER repère, qui porte la fermeture d'outro.
        let bad = r#"{"version":"1.0","title":"t","timeline":[{"bar":1,"deckA":["other"],"deckB":[],"filterA":{"type":"lpf","freqHz":5.0,"rampBeats":4.0}},{"bar":9,"deckA":["drums","bass","other"],"deckB":[],"filterA":{"type":"lpf","freqHz":5.0,"rampBeats":4.0}}]}"#;
        let v = finalize_openrouter_payload(bad, "Titre").unwrap();
        assert_eq!(v["timeline"][0]["filterA"]["type"].as_str(), Some("none"));
        // Dernier repère : passe-bas de fermeture ≤ 1 400 Hz, rampe ≥ 12 temps — jamais « none ».
        assert_eq!(v["timeline"][1]["filterA"]["type"].as_str(), Some("lpf"));
        assert_eq!(v["timeline"][1]["filterA"]["freqHz"].as_f64(), Some(1400.0));
        assert_eq!(v["timeline"][1]["filterA"]["rampBeats"].as_f64(), Some(12.0));

        // Codes de repli explicites : parsing, structure, réseau.
        let err = finalize_openrouter_payload("pas du json du tout", "Titre").unwrap_err();
        assert!(err.starts_with("serde_parse_error:"), "{err}");
        let err = finalize_openrouter_payload(
            r#"{"version":"1.0","title":"t","timeline":[{"bar":1,"deckA":["guitare"],"deckB":[]}]}"#,
            "Titre",
        )
        .unwrap_err();
        assert!(err.starts_with("validation_error:"), "{err}");

        // Basculement hors-ligne : motif explicite, repris dans la partition.
        let base = temp_base();
        let (score, source, reason) = compose_score(
            &base,
            "ost-vocal",
            &DeckMeta::default(),
            &DeckMeta::default(),
            &[],
            &[],
            &[],
        );
        assert_eq!(source, SOURCE_DETERMINISTIC);
        assert_eq!(reason.as_deref(), Some("api_key_missing"));
        assert_eq!(score["fallbackReason"].as_str(), Some("api_key_missing"));
        assert!(!score["archetype"].as_str().unwrap().trim().is_empty());
        assert!(!score["creativeConcept"].as_str().unwrap().trim().is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }
}
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-412 — tests du phrasé vocal (`vocalSpans`) : anti-guillotine, calage d'intro B et sas neutre
// `clash_risk`. Aucune dépendance à l'audio réel : la télémétrie est construite à la main.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc412_vocal_spans {
    use super::*;

    fn span(start: u32, end: u32) -> VocalSpan {
        VocalSpan {
            start_bar: start,
            end_bar: end,
        }
    }

    fn block(start: u32, drums: u8, bass: u8, other: u8, vocals: u8) -> BarEnergyBlock {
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

    /// ALC-412 — le `SYSTEM_PROMPT` reste **100 % statique** (prompt caching) et déclare les trois
    /// règles de phrasé : anti-guillotine, calage d'intro B, sas neutre sur `clash_risk`.
    #[test]
    fn alc412_system_prompt_declares_phrasing_rules_and_stays_static() {
        for rule in ["16. Anti-guillotine", "17. Calage d'intro B", "18. Sas neutre"] {
            assert!(SYSTEM_PROMPT.contains(rule), "règle manquante : {rule}");
        }
        for token in [
            "`vocalSpans`",
            "`startBar`",
            "`endBar`",
            "`endBar + 1`",
            "`deckB.sourceStartBar`",
            "SAS NEUTRE",
            "jamais `bass` des deux côtés",
            "jamais `vocals` des deux côtés",
            "`harmonicAlert == \"clash_risk\"`",
        ] {
            assert!(SYSTEM_PROMPT.contains(token), "le prompt doit porter : {token}");
        }
        // Toujours statique : aucun emplacement d'interpolation (le prompt caching OpenRouter en dépend).
        for placeholder in ["{}", "{summary}", "{specialty}", "{totalBars}", "{harmonicAlert}", "{duo}"] {
            assert!(
                !SYSTEM_PROMPT.contains(placeholder),
                "le SYSTEM_PROMPT ne doit contenir aucune interpolation : {placeholder}"
            );
        }
        // Les règles historiques restent présentes (le contrat de lecture audio n'a pas régressé).
        for kept in ["rampBeats` ∈ 0.25..16", "ZÉRO double basse", "+2 quintes", "firstVocalBar"] {
            assert!(SYSTEM_PROMPT.contains(kept), "règle historique perdue : {kept}");
        }
    }

    /// ALC-412 — nettoyage des plages (mesure `0` écartée, `endBar` remonté, tri, fusion des plages qui
    /// se touchent, plafond de 32) et déduction de `firstVocalBar` (spans d'abord, carte ensuite).
    #[test]
    fn alc412_vocal_spans_are_normalized_and_drive_first_vocal_bar() {
        let messy = DeckMeta {
            bpm: 128.0,
            camelot_key: Some("9B".into()),
            vocal_spans: vec![
                span(0, 4),   // mesure 0 : illisible → écartée
                span(5, 6),   // plage isolée (9 > 6 + 1)
                span(9, 12),  // commence la phrase longue
                span(10, 20), // chevauchement → fusion dans 9..20
                span(30, 29), // endBar < startBar → remonté à 30
                span(40, 41),
            ],
            ..Default::default()
        };
        let normalized = normalized_vocal_spans(&messy);
        assert_eq!(
            normalized,
            vec![span(5, 6), span(9, 20), span(30, 30), span(40, 41)],
            "plages nettoyées, triées et fusionnées : {normalized:?}"
        );
        for s in &normalized {
            assert!(s.start_bar >= 1, "jamais de mesure 0 transmise au modèle : {s:?}");
            assert!(s.end_bar >= s.start_bar, "fin jamais avant le début : {s:?}");
        }
        assert_eq!(first_vocal_bar_from_spans(&messy), 5);
        assert_eq!(first_vocal_bar_of(&messy), 5, "les spans font foi sur la carte par blocs");

        // Plafond : 40 plages disjointes → 32 transmises, en ordre chronologique.
        let many = DeckMeta {
            bpm: 120.0,
            vocal_spans: (0..40).map(|i| span(i * 4 + 1, i * 4 + 2)).collect(),
            ..Default::default()
        };
        let capped = normalized_vocal_spans(&many);
        assert_eq!(capped.len(), MAX_PROMPT_VOCAL_SPANS);
        assert_eq!(capped[0], span(1, 2));
        assert_eq!(capped[MAX_PROMPT_VOCAL_SPANS - 1], span(125, 126), "ordre chronologique conservé");

        // Sans spans, repli sur le premier bloc de `barEnergyMap` au-dessus du seuil d'activité.
        let fallback = DeckMeta {
            bpm: 120.0,
            bar_energy_map: vec![block(1, 70, 60, 60, 0), block(9, 70, 60, 60, 40)],
            ..Default::default()
        };
        assert_eq!(first_vocal_bar_from_spans(&fallback), 0);
        assert_eq!(first_vocal_bar_of(&fallback), 9, "repli barEnergyMap");
    }

    /// ALC-412 — la fiche `pairSummary` expose `vocalSpans` en camelCase, en tire `firstVocalBar`, et
    /// un `DeckMeta` sans `vocalSpans` désérialise toujours (rétrocompatibilité IPC).
    #[test]
    fn alc412_pair_summary_exposes_vocal_spans_in_camel_case() {
        let a = DeckMeta {
            bpm: 89.6,
            camelot_key: Some("8A".into()),
            title: Some("Never Let Me Down Again".into()),
            artist: Some("Depeche Mode".into()),
            vocal_spans: vec![span(1, 8), span(17, 24)],
            bar_energy_map: vec![block(1, 70, 60, 60, 40)],
            ..Default::default()
        };
        let b = DeckMeta {
            bpm: 91.6,
            camelot_key: Some("11B".into()),
            bar_energy_map: vec![block(1, 70, 60, 60, 0), block(17, 70, 60, 60, 40)],
            ..Default::default()
        };
        let summary = pair_summary(&a, &b);
        assert_eq!(
            summary["deckA"]["vocalSpans"],
            serde_json::json!([{ "startBar": 1, "endBar": 8 }, { "startBar": 17, "endBar": 24 }]),
            "plages exposées en camelCase"
        );
        assert_eq!(summary["deckA"]["firstVocalBar"].as_u64(), Some(1));
        assert_eq!(summary["deckA"]["firstVocalBarSource"].as_str(), Some("vocalSpans"));
        assert_eq!(summary["deckB"]["firstVocalBar"].as_u64(), Some(17));
        assert_eq!(
            summary["deckB"]["firstVocalBarSource"].as_str(),
            Some("barEnergyMap"),
            "sans spans, la source reste la carte par blocs"
        );
        assert_eq!(summary["harmonicAlert"].as_str(), Some("clash_risk"));
        // Aucune mesure 0 ni fin avant début dans ce qui part au modèle.
        for deck in ["deckA", "deckB"] {
            for s in summary[deck]["vocalSpans"].as_array().unwrap() {
                assert!(s["startBar"].as_u64().unwrap() >= 1);
                assert!(s["endBar"].as_u64().unwrap() >= s["startBar"].as_u64().unwrap());
            }
        }

        // La première voix de B annoncée dans le prompt vient des spans (M9) et non du bloc 17.
        let b_spans = DeckMeta {
            bpm: 91.6,
            camelot_key: Some("11B".into()),
            vocal_spans: vec![span(9, 16)],
            bar_energy_map: vec![block(17, 70, 60, 60, 40)],
            ..Default::default()
        };
        let prompt = build_chef_prompt("pop-rock", &a, &b_spans, &[], &[], &[]);
        assert!(
            prompt.contains("firstVocalBarB=9"),
            "les spans doivent primer sur la carte par blocs : {prompt}"
        );
        assert!(!prompt.contains("firstVocalBarB=17"), "valeur du bloc ignorée quand les spans existent");

        // Rétrocompatibilité : sans `vocalSpans`, la désérialisation reste valide (vecteur vide).
        let legacy: DeckMeta = serde_json::from_str(r#"{"bpm":120.0}"#).expect("payload historique");
        assert!(legacy.vocal_spans.is_empty());
        assert!(legacy.bar_energy_map.is_empty());
        assert_eq!(first_vocal_bar_of(&legacy), 0);

        let payload: DeckMeta = serde_json::from_str(
            r#"{"bpm":128.0,"camelotKey":"8A","title":"T","artist":"A","vocalSpans":[{"startBar":9,"endBar":16}]}"#,
        )
        .expect("payload camelCase avec vocalSpans");
        assert_eq!(payload.vocal_spans.len(), 1);
        assert_eq!(payload.vocal_spans[0].start_bar, 9);
        assert_eq!(payload.vocal_spans[0].end_bar, 16);
        assert_eq!(first_vocal_bar_of(&payload), 9);
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-412 — tests des GARDE-FOUS déterministes de phrasé appliqués par `enforce_physical_laws`
// (sortie distante comme repli déterministe) : recalage de l'intro de B, snap anti-guillotine et
// insertion du sas neutre sur `clash_risk`.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc412_guards {
    use super::*;

    fn span(start: u32, end: u32) -> VocalSpan {
        VocalSpan {
            start_bar: start,
            end_bar: end,
        }
    }

    fn ctx(alert: &'static str, spans_a: Vec<VocalSpan>, spans_b: Vec<VocalSpan>) -> ScoreContext<'static> {
        ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: alert,
            role_a: "instrumental",
            role_b: "vocal",
            vocal_spans_a: spans_a,
            vocal_spans_b: spans_b,
        }
    }

    fn bars_of(score: &serde_json::Value) -> Vec<i64> {
        score["timeline"]
            .as_array()
            .map(|tl| tl.iter().map(|c| c["bar"].as_i64().unwrap_or(0)).collect())
            .unwrap_or_default()
    }

    fn has(cue: &serde_json::Value, deck: &str, stem: &str) -> bool {
        cue.get(deck)
            .and_then(|d| d.as_array())
            .map(|a| a.iter().any(|s| s.as_str() == Some(stem)))
            .unwrap_or(false)
    }

    /// ALC-412 — plus de trou vocal d'intro : B porte la voix, démarre à sa première mesure
    /// (`sourceStartBar <= 1`) et sa première plage chantée n'arrive qu'à M9 → la source est recalée sur
    /// cette plage (une mesure avant), et jamais touchée quand elle est déjà calée ailleurs ou que la
    /// voix entre tôt.
    #[test]
    fn alc412_b_vocal_source_start_bar_is_realigned_to_first_span() {
        let score_with = |source_start: i64| {
            serde_json::json!({
                "version": "1.0",
                "title": "Mashup 8A × 8A",
                "deckA": { "role": "instrumental" },
                "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": source_start },
                "timeline": [
                    { "bar": 1, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.9 },
                    { "bar": 9, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                    { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
                ]
            })
        };

        // Plage chantée de B à M9..M16, source démarrant à M1 → recalage.
        let mut score = score_with(1);
        enforce_physical_laws(&mut score, &ctx("compatible", vec![], vec![span(9, 16)]));
        assert_eq!(
            score["deckB"]["sourceStartBar"].as_i64(),
            Some(8),
            "source de B reculée d'une mesure avant sa première plage (M9) : {score}"
        );
        assert!(validate_arrangement_json(&score.to_string()), "partition toujours valide");
        // La timeline n'est pas touchée par ce garde-fou (aucune voix coupée en pleine phrase).
        assert_eq!(bars_of(&score), vec![1, 9, 25]);

        // ALC-416 : le recalage s'arme dès que la première plage commence à M2 ou plus loin (ALC-412
        // exigeait M5) — une voix qui entre à M3 amène donc la source à M2, jamais sur son silence.
        let mut early = score_with(1);
        enforce_physical_laws(&mut early, &ctx("compatible", vec![], vec![span(3, 12)]));
        assert_eq!(early["deckB"]["sourceStartBar"].as_i64(), Some(2), "entrée à M3 → source calée à M2");
        // Plage qui commence à M1 : rien à recaler (la source est déjà sur la voix).
        let mut from_one = score_with(1);
        enforce_physical_laws(&mut from_one, &ctx("compatible", vec![], vec![span(1, 12)]));
        assert_eq!(from_one["deckB"]["sourceStartBar"].as_i64(), Some(1), "plage à M1 : inchangée");

        // Source déjà calée plus loin → jamais écrasée.
        let mut already = score_with(5);
        enforce_physical_laws(&mut already, &ctx("compatible", vec![], vec![span(9, 16)]));
        assert_eq!(already["deckB"]["sourceStartBar"].as_i64(), Some(5), "calage manuel respecté");

        // Sans plage chantée, aucun recalage : comportement d'ALC-407 conservé à l'identique.
        let mut none = score_with(1);
        enforce_physical_laws(&mut none, &ctx("compatible", vec![], vec![]));
        assert_eq!(none["deckB"]["sourceStartBar"].as_i64(), Some(1));
    }

    /// ALC-412 — snap anti-guillotine : une coupure de `A.vocals` tombant à M16 AU MILIEU d'une plage
    /// `9..20` est repoussée à M21 (`endBar + 1`) sans jamais casser l'ordre croissant de `timeline`.
    #[test]
    fn alc412_guillotine_snap_moves_a_mid_phrase_cut_to_the_span_edge() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 8A",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 9 },
            "timeline": [
                { "bar": 1, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.9 },
                // A.vocals s'ouvre à M9 (début de plage)…
                { "bar": 9, "deckA": ["drums","bass","other","vocals"], "deckB": [], "crossfader": 0.6 },
                // …et se coupe à M16, EN PLEINE PHRASE (plage 9..20) : l'effet guillotine à corriger.
                { "bar": 16, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.6 },
                { "bar": 30, "deckA": ["drums","bass","other"], "deckB": ["vocals","other"], "crossfader": 0.7 }
            ]
        });
        let before = bars_of(&score);
        assert_eq!(before, vec![1, 9, 16, 30], "fixture : coupure à M16, dans la plage 9..20");

        enforce_physical_laws(&mut score, &ctx("compatible", vec![span(9, 20)], vec![]));

        let after = bars_of(&score);
        assert_eq!(
            after,
            vec![1, 9, 21, 30],
            "la coupure est repoussée au bord de la plage (endBar + 1 = M21) : {score}"
        );
        assert!(
            after.windows(2).all(|w| w[0] < w[1]),
            "ordre STRICTEMENT croissant préservé : {after:?}"
        );
        // Aucune voix ne se coupe plus à l'intérieur d'une plage.
        let tl = score["timeline"].as_array().unwrap();
        for i in 1..tl.len() {
            let bar = tl[i]["bar"].as_i64().unwrap();
            let cut = has(&tl[i - 1], "deckA", "vocals") && !has(&tl[i], "deckA", "vocals");
            assert!(
                !(cut && 9 < bar && bar <= 20),
                "coupure encore dans la plage à M{bar}"
            );
        }
        assert!(validate_arrangement_json(&score.to_string()));
    }

    /// ALC-412 — sas neutre sur `clash_risk` (`8A × 11B`) : une bascule directe `A.vocals` → `B.vocals`
    /// à 12 mesures d'écart reçoit un repère sas de 3 mesures sans voix et sans `other`, sans jamais
    /// violer les lois physiques (jamais `bass` ni `vocals` des deux côtés).
    #[test]
    fn alc412_neutral_airlock_is_inserted_on_clash_risk_speaker_switch() {
        assert_eq!(
            harmonic_alert(Some("8A"), Some("11B")),
            "clash_risk",
            "paire de référence du ticket"
        );
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 9 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"],           "deckB": [], "crossfader": 0.9 },
                // A.vocals chante…
                { "bar": 9,  "deckA": ["drums","bass","other","vocals"],  "deckB": [], "crossfader": 0.6 },
                // …et B.vocals prend le relais DIRECTEMENT à M21 (12 mesures plus loin, aucune respiration).
                { "bar": 21, "deckA": ["drums","bass","other"],           "deckB": ["vocals","other"], "crossfader": 0.7 }
            ]
        });
        enforce_physical_laws(&mut score, &ctx("clash_risk", vec![], vec![]));

        let tl = score["timeline"].as_array().unwrap();
        assert_eq!(
            bars_of(&score),
            vec![1, 9, 18, 21],
            "sas inséré 3 mesures avant la bascule : {score}"
        );
        let sas = &tl[2];
        assert_eq!(sas["label"].as_str(), Some("Sas neutre anti-clash"));
        assert_eq!(
            sas["deckA"],
            serde_json::json!(["drums", "bass"]),
            "sas : assise rythmique seule"
        );
        assert_eq!(sas["deckB"], serde_json::json!([]), "sas : aucun stem sur B");
        assert!(
            !has(sas, "deckA", "vocals") && !has(sas, "deckB", "vocals"),
            "aucune voix dans le sas"
        );
        assert!(
            !has(sas, "deckA", "other") && !has(sas, "deckB", "other"),
            "aucun thème (other) dans le sas : les deux univers ne se heurtent pas"
        );

        // Lois physiques intactes sur TOUT l'arc (le sas ne les contourne pas).
        for cue in tl {
            assert!(
                !(has(cue, "deckA", "bass") && has(cue, "deckB", "bass")),
                "jamais deux basses : {cue}"
            );
            assert!(
                !(has(cue, "deckA", "vocals") && has(cue, "deckB", "vocals")),
                "jamais deux voix : {cue}"
            );
        }
        assert!(
            bars_of(&score).windows(2).all(|w| w[0] < w[1]),
            "arc strictement croissant"
        );
        assert!(validate_arrangement_json(&score.to_string()));
        // Le verrou harmonique reste appliqué (creux renforcé + thème coupé sous la voix).
        assert!(score["eq"]["duckGainDb"].as_f64().unwrap() <= -4.5);
        assert!(!has(&tl[3], "deckA", "other"), "A.other coupé sous B.vocals");

        // Une bascule déjà « respirée » (écart < 6 mesures) ne reçoit AUCUN sas.
        let mut tight = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 9 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"],          "deckB": [], "crossfader": 0.9 },
                { "bar": 9,  "deckA": ["drums","bass","other","vocals"], "deckB": [], "crossfader": 0.6 },
                { "bar": 13, "deckA": ["drums","bass","other"],          "deckB": ["vocals","other"], "crossfader": 0.7 }
            ]
        });
        enforce_physical_laws(&mut tight, &ctx("clash_risk", vec![], vec![]));
        assert_eq!(bars_of(&tight), vec![1, 9, 13], "écart court : bascule déjà respirée");
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-413 — micro-correctif de cadrage après le test réel *Depeche Mode 8A 89,6 × The Stranglers 11B
// 91,6* (189 mesures / 35 repères, micro-blocs vocaux `M148→M149` et `M180→M181`, `duckGainDb: -3` sous
// `clash_risk`, `sourceStartBar: 1`). Quatre garde-fous : durée minimale des blocs vocaux, absorption
// des clignotements d'une mesure, plafond de portée/densité avec outro filtrée, et `duckGainDb`.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc413_cadrage {
    use super::*;

    fn span(start: u32, end: u32) -> VocalSpan {
        VocalSpan {
            start_bar: start,
            end_bar: end,
        }
    }

    fn ctx(alert: &'static str, spans_b: Vec<VocalSpan>) -> ScoreContext<'static> {
        ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: alert,
            role_a: "instrumental",
            role_b: "vocal",
            vocal_spans_a: vec![],
            vocal_spans_b: spans_b,
        }
    }

    fn bars_of(score: &serde_json::Value) -> Vec<i64> {
        score["timeline"]
            .as_array()
            .map(|tl| tl.iter().map(|c| c["bar"].as_i64().unwrap_or(0)).collect())
            .unwrap_or_default()
    }

    fn has(cue: &serde_json::Value, deck: &str, stem: &str) -> bool {
        cue.get(deck)
            .and_then(|d| d.as_array())
            .map(|a| a.iter().any(|s| s.as_str() == Some(stem)))
            .unwrap_or(false)
    }

    /// Durée en mesures de chaque bloc vocal, platine par platine, en comptant le bloc final (dont la
    /// fin est inconnue) comme durable. Sert à vérifier qu'aucun chanteur ne clignote.
    fn vocal_block_durations(score: &serde_json::Value) -> Vec<(String, i64)> {
        let tl = score["timeline"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for deck in ["deckA", "deckB"] {
            let mut start: Option<usize> = None;
            for j in 0..=tl.len() {
                let active = j < tl.len() && has(&tl[j], deck, "vocals");
                if active && start.is_none() {
                    start = Some(j);
                } else if !active {
                    if let Some(s) = start.take() {
                        let a = tl[s]["bar"].as_i64().unwrap();
                        let b = tl.get(j).and_then(|c| c["bar"].as_i64()).unwrap_or(a + 99);
                        out.push((deck.to_string(), b - a));
                    }
                }
            }
        }
        out
    }

    /// ALC-413 §1 — un micro-bloc vocal de 1 à 2 mesures (`M99→M101`, même forme que `M148→M149`) est
    /// écarté : il ne reste en sortie aucun bloc vocal de moins de 4 mesures, et le vrai couplet de
    /// 8 mesures est intact.
    #[test]
    fn alc413_micro_vocal_blocks_under_four_bars_are_dropped() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 8A",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 9 },
            "timeline": [
                { "bar": 1,   "deckA": ["drums","bass","other"],           "deckB": [],                "crossfader": 0.9 },
                // Vrai couplet de B : 8 mesures (M9 → M17) — il DOIT survivre.
                { "bar": 9,   "deckA": ["drums","bass","other"],           "deckB": ["vocals"],        "crossfader": 0.6 },
                { "bar": 17,  "deckA": ["drums","bass","other"],           "deckB": [],                "crossfader": 0.5 },
                // Micro-bloc de A : 2 mesures (M99 → M101) — chanteur en clignotement à écarter.
                { "bar": 99,  "deckA": ["drums","bass","other","vocals"],  "deckB": [],                "crossfader": 0.5 },
                { "bar": 101, "deckA": ["drums","bass","other"],           "deckB": [],                "crossfader": 0.4 },
                // Micro-bloc de B : 1 mesure (M22 → M23, forme de `M148 → M149`) — même traitement.
                { "bar": 22,  "deckA": ["drums","bass"],                   "deckB": ["vocals"],        "crossfader": 0.4 },
                { "bar": 23,  "deckA": ["drums","bass","other"],           "deckB": [],                "crossfader": 0.4 },
                { "bar": 104, "deckA": ["drums","bass","other"],           "deckB": ["vocals"],        "crossfader": 0.7 }
            ]
        });
        // La timeline est déjà triée : on remet les mesures dans l'ordre croissant (fixture lisible).
        if let Some(tl) = score["timeline"].as_array_mut() {
            tl.sort_by_key(|c| c["bar"].as_i64().unwrap_or(0));
        }
        enforce_physical_laws(&mut score, &ctx("compatible", vec![span(9, 16)]));

        let tl = score["timeline"].as_array().unwrap().clone();
        let at = |bar: i64| tl.iter().find(|c| c["bar"].as_i64() == Some(bar)).cloned();
        // Seul le VRAI couplet de 8 mesures (M9) porte encore une voix : le micro-bloc de 2 mesures
        // (`M99 → M101`) et celui d'UNE mesure (`M22 → M23`, la forme de `M148 → M149`) ont disparu —
        // le second est même absorbé entièrement par la scène suivante après retrait de sa voix. Le
        // bloc final (M104) perd la sienne : ALC-416 ferme TOUJOURS l'outro sans voix.
        let vocal_bars: Vec<i64> = tl
            .iter()
            .filter(|c| has(c, "deckA", "vocals") || has(c, "deckB", "vocals"))
            .map(|c| c["bar"].as_i64().unwrap_or(0))
            .collect();
        assert_eq!(
            vocal_bars,
            vec![9],
            "aucun chanteur en clignotement ne subsiste, et l'outro est sans voix : {score}"
        );
        let outro = at(104).expect("repère final conservé");
        assert!(!has(&outro, "deckB", "vocals") && outro["deckB"].as_array().unwrap().is_empty());
        assert_eq!(outro["filterA"]["type"].as_str(), Some("lpf"));
        assert!(outro["filterA"]["freqHz"].as_f64().unwrap() <= 1400.0);
        assert!(outro["filterA"]["rampBeats"].as_f64().unwrap() >= 12.0);
        assert!(
            has(&at(9).expect("couplet M9 conservé"), "deckB", "vocals"),
            "le vrai couplet de 8 mesures survit : {score}"
        );
        assert!(
            at(22).is_none() || !has(&at(22).unwrap(), "deckB", "vocals"),
            "le micro-bloc d'UNE mesure (M22 → M23) n'a plus de voix : {score}"
        );
        // Aucun bloc vocal de 1 à 3 mesures ne subsiste (le bloc final, de fin inconnue, est exclu du
        // contrôle : sa durée réelle n'est pas bornée par la timeline).
        let mut durations: Vec<i64> = vocal_block_durations(&score)
            .into_iter()
            .filter(|(_, d)| *d < 90)
            .map(|(_, d)| d)
            .collect();
        assert!(!durations.is_empty(), "au moins un bloc vocal subsiste");
        durations.sort_unstable();
        assert!(
            durations.iter().all(|d| *d >= MIN_VOCAL_BLOCK_BARS),
            "aucun bloc vocal de moins de 4 mesures : {durations:?}"
        );
        assert!(validate_arrangement_json(&score.to_string()));
    }

    /// ALC-413 §2 — une timeline bavarde de 189 mesures / 35 repères est ramenée au plafond compact
    /// (`<= 104` mesures, `<= 14` repères) et fermée par un unique bloc Outro SANS VOIX qui porte un vrai
    /// filtre de fermeture (`lpf`) — jamais `filterA` remis à « none » sur le dernier repère.
    #[test]
    fn alc413_verbose_timeline_is_clamped_and_closed_by_a_filtered_outro() {
        let mut timeline = Vec::new();
        for k in 0..35i64 {
            let bar = 1 + 5 * k;
            // Blocs vocaux de 5 mesures (alternance régulière) + assise continue : rien n'est un
            // clignotement, seul le PLAFOND agit.
            let stems_a = if k % 2 == 0 {
                vec!["drums", "bass", "other"]
            } else {
                vec!["drums", "bass", "other", "vocals"]
            };
            timeline.push(serde_json::json!({
                "bar": bar,
                "deckA": stems_a,
                "deckB": [],
                "crossfader": if k % 3 == 0 { 0.5 } else { 0.6 },
                "label": format!("Chapitre {k}"),
            }));
        }
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B (189 mesures)",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 1 },
            "timeline": timeline,
        });
        assert_eq!(bars_of(&score).len(), 35, "fixture bavarde : 35 repères");
        assert_eq!(bars_of(&score).last().copied(), Some(171));

        enforce_physical_laws(&mut score, &ctx("compatible", vec![]));

        let bars = bars_of(&score);
        assert!(
            bars.len() <= MAX_TIMELINE_CUES,
            "au plus 14 repères, obtenu {} : {bars:?}",
            bars.len()
        );
        assert!(
            bars.last().copied().unwrap_or(0) <= MAX_TIMELINE_BARS,
            "au plus 104 mesures, obtenu {bars:?}"
        );
        assert!(bars.windows(2).all(|w| w[0] < w[1]), "arc strictement croissant : {bars:?}");
        let last = score["timeline"].as_array().unwrap().last().cloned().unwrap();
        assert!(
            !has(&last, "deckA", "vocals") && !has(&last, "deckB", "vocals"),
            "dernier repère = outro SANS voix : {last}"
        );
        assert_eq!(
            last["filterA"]["type"].as_str(),
            Some("lpf"),
            "l'outro porte un vrai filtre de fermeture : {last}"
        );
        assert_eq!(last["filterA"]["freqHz"].as_f64(), Some(1400.0));
        assert_eq!(last["filterA"]["rampBeats"].as_f64(), Some(16.0));
        assert!(validate_arrangement_json(&score.to_string()));

        // Sous le plafond, aucune troncature : la partition compacte est rendue telle quelle.
        let mut short = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B compact",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 9 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"],          "deckB": [],            "crossfader": 0.9 },
                { "bar": 9,  "deckA": ["drums","bass","other"],          "deckB": ["vocals"],    "crossfader": 0.6 },
                { "bar": 25, "deckA": ["drums","bass","other","vocals"], "deckB": [],            "crossfader": 0.4 },
                { "bar": 41, "deckA": ["drums","bass","other"],          "deckB": [],            "crossfader": 0.8 }
            ]
        });
        let before = bars_of(&short);
        enforce_physical_laws(&mut short, &ctx("compatible", vec![]));
        assert_eq!(bars_of(&short), before, "aucune troncature sous le plafond");
    }

    /// ALC-413 §3 — sur `8A × 11B` (`clash_risk`), `eq.duckGainDb` est GARANTI à -4.5 dB au plus même si
    /// le JSON brut renvoie -3.0 (et un creux déjà plus profond n'est jamais adouci) ; `sourceStartBar`
    /// est recalé malgré un micro-span parasite `{ startBar: 1, endBar: 1 }` placé avant le vrai couplet
    /// `M9..M24`.
    #[test]
    fn alc413_clash_risk_forces_ducking_and_ignores_intro_breath_span() {
        assert_eq!(harmonic_alert(Some("8A"), Some("11B")), "clash_risk");

        let fixture = |source_start: i64, duck: f64| {
            serde_json::json!({
                "version": "1.0",
                "title": "Mashup 8A × 11B",
                "eq": { "duckGainDb": duck, "duckFreqHz": 1800.0 },
                "deckA": { "role": "instrumental" },
                "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": source_start },
                "timeline": [
                    { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [],         "crossfader": 0.9 },
                    { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                    { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [],         "crossfader": 0.8 }
                ]
            })
        };

        // Micro-span parasite { 1, 1 } (souffle d'intro) suivi du vrai couplet M9..M24 → recalage à M8.
        let mut score = fixture(1, -3.0);
        enforce_physical_laws(&mut score, &ctx("clash_risk", vec![span(1, 1), span(9, 24)]));
        assert_eq!(
            score["eq"]["duckGainDb"].as_f64(),
            Some(-4.5),
            "-3.0 ramené à -4.5 sous clash_risk : {score}"
        );
        assert!(
            score["eq"]["duckGainDb"].as_f64().unwrap() <= -4.5,
            "plancher de ducking garanti"
        );
        assert_eq!(
            score["deckB"]["sourceStartBar"].as_i64(),
            Some(8),
            "recalage sur le premier couplet RÉEL (M9), le souffle de M1 est ignoré : {score}"
        );
        // La coupure de `B.vocals` à M25 tombe à la mesure SOURCE 17 (`bar - entryBar + sourceStartBar`
        // = 25 - 9 + 1), EN PLEINE plage chantée 9..24 : le snap anti-guillotine la repousse au bord de
        // la plage (source M24 → M33 de `timeline`). Avec cet en-tête encore non recalé, la fin de
        // phrase tombe EXACTEMENT sur la coupure : ALC-418 laisse alors le plafond de seize mesures
        // s'effacer — mieux vaut un bloc long qu'une phrase tranchée. Le scellement (passe suivante,
        // en-tête recalé à M8) pose ensuite la respiration à M26.
        assert_eq!(
            bars_of(&score),
            vec![1, 7, 9, 33],
            "coupure recollée au bord de la plage, phrase non tranchée — et le contrepoint de silences d'ALC-427 ouvre un repère à M7, deux mesures avant l'entrée de M9"
        );
        let mut sealed = fixture(1, -3.0);
        seal_final_output(&mut sealed, &ctx("clash_risk", vec![span(1, 1), span(9, 24)]));
        assert_eq!(
            bars_of(&sealed),
            vec![1, 7, 9, 26, 33],
            "scellement : respiration posée au bord de la plage, phrase intacte — le contrepoint de M7 est conservé"
        );
        let breath = sealed["timeline"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["bar"].as_i64() == Some(26))
            .expect("repère de respiration M26");
        assert!(!has(breath, "deckB", "vocals"), "la voix respire à M26 : {breath}");
        // ALC-420 : la respiration annonce sa durée réelle (sept mesures avant le repère suivant).
        assert_eq!(
            breath["label"].as_str(),
            Some("Respiration — bloc vocal plafonné (7 mes)"),
            "durée réelle annoncée : {breath}"
        );
        assert_eq!(
            sealed["deckB"]["sourceStartBar"].as_i64(),
            Some(8),
            "en-tête recalé pendant le scellement"
        );
        assert_eq!(
            score["eq"]["duckFreqHz"].as_f64(),
            Some(1800.0),
            "le reste de l'EQ est préservé"
        );

        // Contrôle : avec la source déjà calée à M9, la coupure de M25 tombe à la source M25 (hors
        // plage) — aucun snap, la timeline est rendue telle quelle.
        let mut aligned = fixture(9, -3.0);
        enforce_physical_laws(&mut aligned, &ctx("clash_risk", vec![span(1, 1), span(9, 24)]));
        assert_eq!(
            bars_of(&aligned),
            vec![1, 7, 9, 25],
            "timeline préservée — et le contrepoint de silences d'ALC-427 ouvre son repère deux mesures avant l'entrée de M9"
        );
        assert_eq!(aligned["deckB"]["sourceStartBar"].as_i64(), Some(9));

        // Un seul micro-span de 1 mesure : aucun recalage (rien de réel à caler).
        let mut breath_only = fixture(1, -3.0);
        enforce_physical_laws(&mut breath_only, &ctx("clash_risk", vec![span(1, 1)]));
        assert_eq!(breath_only["deckB"]["sourceStartBar"].as_i64(), Some(1));

        // Un creux déjà plus profond n'est jamais adouci, et `-3.0` exactement reste ramené à -4.5.
        let mut deeper = fixture(9, -6.0);
        enforce_physical_laws(&mut deeper, &ctx("clash_risk", vec![]));
        assert_eq!(deeper["eq"]["duckGainDb"].as_f64(), Some(-6.0), "creux préservé");

        // EQ absent ou mal formé : la garantie ne dépend pas de la forme de ce que le modèle a renvoyé.
        let mut missing = fixture(9, -3.0);
        missing.as_object_mut().unwrap().remove("eq");
        enforce_physical_laws(&mut missing, &ctx("clash_risk", vec![]));
        assert_eq!(missing["eq"]["duckGainDb"].as_f64(), Some(-4.5));

        let mut broken = fixture(9, -3.0);
        broken["eq"] = serde_json::json!("1800 Hz");
        enforce_physical_laws(&mut broken, &ctx("clash_risk", vec![]));
        assert_eq!(broken["eq"]["duckGainDb"].as_f64(), Some(-4.5));

        // Harmonie franchement compatible : l'EQ du modèle n'est jamais touché.
        let mut compatible = fixture(9, -3.0);
        enforce_physical_laws(&mut compatible, &ctx("compatible", vec![]));
        assert_eq!(compatible["eq"]["duckGainDb"].as_f64(), Some(-3.0));
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-414 — VERROU DUR « ZÉRO CHEVAUCHEMENT VOCAL » : `enforce_physical_laws` retire `vocals` de la
// platine RYTHMIQUE dès que les deux platines en portent une, quelle que soit l'harmonie. Côté Rust
// comme côté moteur (`mixer.svelte.ts`), deux voix simultanées ne sont jamais un effet.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc414_overlap {
    use super::*;

    fn ctx_roles(alert: &'static str, role_a: &'static str, role_b: &'static str) -> ScoreContext<'static> {
        ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: alert,
            role_a,
            role_b,
            vocal_spans_a: vec![],
            vocal_spans_b: vec![],
        }
    }

    fn has(cue: &serde_json::Value, deck: &str, stem: &str) -> bool {
        cue.get(deck)
            .and_then(|d| d.as_array())
            .map(|a| a.iter().any(|s| s.as_str() == Some(stem)))
            .unwrap_or(false)
    }

    /// ALC-414 — la voix reste sur la platine VOCALE (B ici) : `vocals` est retiré de la platine
    /// rythmique (A), qui garde son assise. Vrai AUSSI hors verrou harmonique (« compatible ») : la
    /// collision vocale n'est jamais un effet.
    #[test]
    fn alc414_overlapping_vocals_are_removed_from_the_rhythm_deck() {
        for alert in ["compatible", "protect_chorus_other", "clash_risk"] {
            let mut score = serde_json::json!({
                "version": "1.0",
                "title": "Mashup 9A × 10A",
                "deckA": { "role": "instrumental" },
                "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 9 },
                "timeline": [
                    { "bar": 1, "deckA": ["drums","bass","other"],            "deckB": [],                  "crossfader": 0.9 },
                    // Les DEUX platines chantent au même repère — défaut constaté à l'écoute.
                    { "bar": 9, "deckA": ["drums","bass","other","vocals"],   "deckB": ["vocals","other"],  "crossfader": 0.5 },
                    { "bar": 25, "deckA": ["drums","bass","other"],           "deckB": [],                  "crossfader": 0.9 }
                ]
            });
            enforce_physical_laws(&mut score, &ctx_roles("compatible", "instrumental", "vocal"));
            let tl = score["timeline"].as_array().unwrap();
            for cue in tl {
                assert!(
                    !(has(cue, "deckA", "vocals") && has(cue, "deckB", "vocals")),
                    "chevauchement vocal restant (harmonie {alert}) : {cue}"
                );
            }
            let at9 = tl.iter().find(|c| c["bar"].as_i64() == Some(9)).unwrap();
            assert!(has(at9, "deckB", "vocals"), "la voix reste sur la platine vocale : {at9}");
            assert!(!has(at9, "deckA", "vocals"), "retirée de la platine rythmique : {at9}");
            assert!(has(at9, "deckA", "drums") && has(at9, "deckA", "bass"), "l'assise est intacte");
            assert!(validate_arrangement_json(&score.to_string()));
        }
    }

    /// ALC-414 — platine A vocale (`genre-flip`) : c'est B, platine rythmique, qui perd sa voix.
    #[test]
    fn alc414_vocal_deck_is_the_one_keeping_the_voice_when_a_sings() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 9A × 10A",
            "deckA": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "deckB": { "role": "rhythmic-bed" },
            "timeline": [
                { "bar": 1,  "deckA": ["vocals","other"], "deckB": ["drums","bass","vocals"], "crossfader": 0.4 },
                { "bar": 17, "deckA": ["vocals"],         "deckB": ["drums","bass"],         "crossfader": 0.6 }
            ]
        });
        enforce_physical_laws(&mut score, &ctx_roles("compatible", "vocal", "rhythmic-bed"));
        let tl = score["timeline"].as_array().unwrap();
        assert!(has(&tl[0], "deckA", "vocals"), "A garde la voix : {}", tl[0]);
        assert!(!has(&tl[0], "deckB", "vocals"), "B (assise) perd la voix : {}", tl[0]);
        assert!(has(&tl[0], "deckB", "drums") && has(&tl[0], "deckB", "bass"));
        assert!(tl.iter().all(|c| !(has(c, "deckA", "vocals") && has(c, "deckB", "vocals"))));
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-416 — HYGIÈNE HARMONIQUE ET COHÉRENCE, après la partition *Depeche Mode × The Stranglers*
// (8A × 11B, 13,5/20) : drum swap désamorcé sous `clash_risk`, filtres destructeurs ramenés au contrat,
// en-tête synchronisé avec la timeline, outro réellement fermée et libellés cohérents.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc416_hygiene {
    use super::*;

    fn ctx(alert: &'static str) -> ScoreContext<'static> {
        ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: alert,
            role_a: "instrumental",
            role_b: "vocal",
            vocal_spans_a: vec![],
            vocal_spans_b: vec![],
        }
    }

    fn span(start: u32, end: u32) -> VocalSpan {
        VocalSpan {
            start_bar: start,
            end_bar: end,
        }
    }

    fn bars_of(score: &serde_json::Value) -> Vec<i64> {
        score["timeline"]
            .as_array()
            .map(|tl| tl.iter().map(|c| c["bar"].as_i64().unwrap_or(0)).collect())
            .unwrap_or_default()
    }

    fn has(cue: &serde_json::Value, deck: &str, stem: &str) -> bool {
        has_stem_of(cue, deck, stem)
    }

    /// ALC-416 §1 — sous `clash_risk`, le DRUM SWAP est désamorcé (`drums` sur la platine vocale +
    /// `bass` sur la rythmique) et le `hpf` destructeur de 280 Hz est ramené au contrat vocal.
    #[test]
    fn alc416_drum_swap_and_destructive_hpf_are_cleaned_up_under_clash_risk() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "eq": { "duckGainDb": -3.0 },
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                // Le défaut : `deckA: ["bass"]` + `deckB: ["drums","vocals"]` + `filterB: hpf 280 Hz`.
                { "bar": 1,  "deckA": ["bass"], "deckB": ["drums","vocals"], "crossfader": 0.6,
                  "label": "Climax — drum swap", "filterB": { "type": "hpf", "freqHz": 280.0, "rampBeats": 2.0 } },
                { "bar": 15, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        let mut law = ctx("clash_risk");
        law.vocal_spans_b = vec![];
        enforce_physical_laws(&mut score, &law);

        let tl = score["timeline"].as_array().unwrap();
        let swap = tl.iter().find(|c| c["bar"].as_i64() == Some(1)).expect("repère M1");
        assert!(!has(swap, "deckB", "drums"), "la platine vocale rend la batterie : {swap}");
        assert!(has(swap, "deckA", "drums"), "le socle récupère la batterie : {swap}");
        assert!(has(swap, "deckA", "bass"), "la basse reste sur le socle : {swap}");
        assert!(has(swap, "deckB", "vocals"), "la voix reste sur la platine vocale : {swap}");
        assert_eq!(
            swap["filterB"]["freqHz"].as_f64(),
            Some(VOCAL_HPF_FLOOR_HZ),
            "le `hpf` destructeur est ramené au bord du contrat vocal : {swap}"
        );
        // Sous `clash_risk`, le verrou harmonique tient : creux ≥ 4.5 dB et `other` coupé sous la voix.
        assert_eq!(score["eq"]["duckGainDb"].as_f64(), Some(-4.5));
        assert!(!(has(swap, "deckA", "bass") && has(swap, "deckB", "bass")), "jamais deux basses");
        assert!(validate_arrangement_json(&score.to_string()));

        // En harmonie franche, la bascule d'assise (règle 10) reste AUTORISÉE : on n'y touche pas.
        let mut compatible = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 9A × 9A",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["bass"], "deckB": ["drums","vocals"], "crossfader": 0.6 },
                { "bar": 15, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut compatible, &ctx("compatible"));
        let tl2 = compatible["timeline"].as_array().unwrap();
        let swap2 = tl2.iter().find(|c| c["bar"].as_i64() == Some(1)).unwrap();
        assert!(has(swap2, "deckB", "drums"), "en harmonie franche, le drum swap est préservé : {swap2}");
        assert!(!has(swap2, "deckA", "drums"));
        // Un `hpf` de nettoyage sur une platine SANS batterie ni voix n'est jamais touché.
        let mut clean = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass"], "deckB": ["vocals","other"], "crossfader": 0.6,
                  "label": "Tissage hybride",
                  "filterB": { "type": "hpf", "freqHz": 280.0, "rampBeats": 2.0 } },
                { "bar": 15, "deckA": ["drums","bass"], "deckB": ["vocals"], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut clean, &ctx("clash_risk"));
        let tl3 = clean["timeline"].as_array().unwrap();
        assert_eq!(
            tl3.iter().find(|c| c["bar"].as_i64() == Some(1)).unwrap()["filterB"]["freqHz"].as_f64(),
            Some(VOCAL_HPF_FLOOR_HZ),
            "une platine qui porte la voix lead est protégée aussi"
        );
        // En revanche, une platine SANS batterie ni voix garde son passe-haut de nettoyage.
        let mut net = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.6,
                  "label": "Intro",
                  "filterB": { "type": "hpf", "freqHz": 280.0, "rampBeats": 2.0 } },
                { "bar": 15, "deckA": ["drums","bass"], "deckB": ["vocals"], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut net, &ctx("clash_risk"));
        assert_eq!(
            net["timeline"][0]["filterB"]["freqHz"].as_f64(),
            Some(280.0),
            "nettoyage légitime préservé (ni batterie ni voix sur cette platine)"
        );
    }

    /// ALC-416 §2 — l'en-tête suit la timeline : `entryBar` = première entrée vocale réelle, et un
    /// `sourceStartBar` resté à 1 est recalé dès que la première plage commence à M2 ou plus loin.
    #[test]
    fn alc416_entry_bar_is_synced_with_the_first_vocal_cue_and_source_is_realigned() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "deckA": { "role": "instrumental" },
            // En-tête incohérent : B « entre » à M1 alors que sa première voix est à M9.
            "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.9 },
                { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut score, &ctx("compatible"));
        assert_eq!(
            score["deckB"]["entryBar"].as_i64(),
            Some(9),
            "l'entrée annoncée est celle de la première voix réelle : {score}"
        );
        assert_eq!(
            score["deckB"]["sourceStartBar"].as_i64(),
            Some(1),
            "sans plage fournie, la source n'est pas inventée"
        );

        // Avec une plage chantée à M9 : la source se cale une mesure avant elle (l'en-tête est déjà
        // synchro, pour isoler le recalage de source du reste de la cascade).
        let mut with_spans = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.9 },
                { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        let mut law = ctx("compatible");
        law.vocal_spans_b = vec![span(9, 16)];
        enforce_physical_laws(&mut with_spans, &law);
        assert_eq!(with_spans["deckB"]["sourceStartBar"].as_i64(), Some(8), "source calée à M8");
        assert_eq!(with_spans["deckB"]["entryBar"].as_i64(), Some(9), "en-tête déjà synchro : inchangé");
        // Contexte `compatible` : le contrepoint de silences d'ALC-427 ne s'applique PAS (il appartient
        // au verrou harmonique) — la timeline reste donc celle du recalage de source.
        assert_eq!(bars_of(&with_spans), vec![1, 9, 25]);
        assert!(validate_arrangement_json(&with_spans.to_string()));
    }

    /// ALC-416 §3 — un libellé contradictoire est réécrit (« Refrain A + voix B » sans `A.vocals`), un
    /// repère sans voix parle de respiration, et la fermeture d'outro passe en `lpf` ≤ 1 400 Hz à rampe
    /// longue (jamais figée à 3 200 Hz).
    #[test]
    fn alc416_labels_are_rewritten_and_outro_closes_with_a_long_lowpass() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 17, "sourceStartBar": 17 },
            "timeline": [
                // Aucune voix, mais le libellé annonce un refrain de A.
                { "bar": 1,  "deckA": ["drums","bass"], "deckB": [], "crossfader": 0.6, "label": "Refrain A" },
                // B chante seul : la mention de A n'a rien à faire là.
                { "bar": 17, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6,
                  "label": "Refrain A + voix B" },
                // Outro figée sur un passe-bas à 3 200 Hz et un libellé qui annonce encore les voix.
                { "bar": 33, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.8,
                  "label": "Climax A + voix B", "filterA": { "type": "lpf", "freqHz": 3200.0, "rampBeats": 4.0 } }
            ]
        });
        enforce_physical_laws(&mut score, &ctx("clash_risk"));

        // Les repères se lisent par MESURE : le contrepoint de silences d'ALC-427 insère un repère avant
        // l'entrée de M17, donc un index n'est plus une référence stable.
        let cue = |bar: i64| -> &serde_json::Value {
            score["timeline"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["bar"].as_i64() == Some(bar))
                .unwrap_or_else(|| panic!("repère M{bar} attendu"))
        };
        assert_eq!(cue(1)["label"].as_str(), Some("Respiration instrumentale"));
        assert_eq!(cue(17)["label"].as_str(), Some("voix B"), "la mention de A est purgée : {}", cue(17));
        assert_eq!(cue(15)["label"].as_str(), Some("Contrepoint de silences — 2 mes"), "le contrepoint précède l'entrée");
        // Outro : aucune voix, platine vocale retirée, passe-bas de fermeture.
        assert!(!has(cue(33), "deckA", "vocals") && !has(cue(33), "deckB", "vocals"));
        assert!(cue(33)["deckB"].as_array().unwrap().is_empty(), "la platine vocale se retire : {}", cue(33));
        assert_eq!(cue(33)["filterA"]["type"].as_str(), Some("lpf"));
        assert!(
            cue(33)["filterA"]["freqHz"].as_f64().unwrap() <= OUTRO_LPF_MAX_HZ,
            "jamais 3 200 Hz sur le socle : {}",
            cue(33)
        );
        assert!(cue(33)["filterA"]["rampBeats"].as_f64().unwrap() >= OUTRO_LPF_MIN_RAMP_BEATS);
        assert_eq!(cue(33)["label"].as_str(), Some("Outro — socle seul"));
        assert!(validate_arrangement_json(&score.to_string()));

        // Idempotence : une seconde passe ne réécrit plus rien.
        let before = score.clone();
        assert_eq!(
            enforce_physical_laws(&mut score, &ctx("clash_risk")),
            0,
            "aucune correction supplémentaire sur une partition déjà conforme"
        );
        assert_eq!(score, before);

        // Le nettoyage d'un libellé ne VIDE jamais un texte utile : un repère chanté garde son libellé.
        let mut keep = serde_json::json!({
            "version": "1.0",
            "title": "t",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6,
                  "label": "Refrains narratifs" }
            ]
        });
        enforce_physical_laws(&mut keep, &ctx("compatible"));
        assert_eq!(
            keep["timeline"][0]["label"].as_str(),
            Some("Refrains narratifs"),
            "« Refrains narratifs » ne nomme pas la platine A : rien à purger"
        );
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-417 — PASSAGE AU-DESSUS DE 18/20 sur *Depeche Mode (8A, 89,6 BPM) × The Stranglers (11B,
// 91,6 BPM)* : plancher EQ garanti sur l'objet retourné, dynamique de duo, respiration finale de six
// mesures et outro progressive. 100 % `chef_llm.rs`.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc417_duo_dynamics {
    use super::*;

    fn ctx_roles(alert: &'static str, role_a: &'static str, role_b: &'static str) -> ScoreContext<'static> {
        ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: alert,
            role_a,
            role_b,
            vocal_spans_a: vec![],
            vocal_spans_b: vec![],
        }
    }

    fn ctx(alert: &'static str) -> ScoreContext<'static> {
        ctx_roles(alert, "instrumental", "vocal")
    }

    fn has(cue: &serde_json::Value, deck: &str, stem: &str) -> bool {
        has_stem_of(cue, deck, stem)
    }

    fn vocal_bars(score: &serde_json::Value, deck: &str) -> Vec<i64> {
        score["timeline"]
            .as_array()
            .map(|tl| {
                tl.iter()
                    .filter(|c| has(c, deck, "vocals"))
                    .map(|c| c["bar"].as_i64().unwrap_or(0))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// ALC-417 §1 — `duckGainDb <= -4.5` sur `8A × 11B` (`clash_risk`) même si l'entrée JSON porte
    /// `-3.0`, **sur l'objet réellement sérialisé** (le JSON qui part au frontend), avec un `eq` mal formé
    /// recréé et un creux plus profond jamais adouci.
    #[test]
    fn alc417_duck_floor_is_guaranteed_on_the_serialized_score() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B — Depeche Mode × The Stranglers",
            "eq": { "duckGainDb": -3.0, "duckFreqHz": 1800.0, "duckQ": 1.0 },
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut score, &ctx("clash_risk"));
        // Le contrôle porte sur le JSON SÉRIALISÉ, pas sur une valeur interne.
        let serialized: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&score).unwrap()).unwrap();
        assert_eq!(
            serialized["eq"]["duckGainDb"].as_f64(),
            Some(DUCK_FLOOR_DB),
            "-3.0 recollé à -4.5 sous 8A × 11B : {serialized}"
        );
        assert_eq!(serialized["eq"]["duckFreqHz"].as_f64(), Some(1800.0), "le reste de l'EQ est préservé");
        assert_eq!(enforce_duck_floor(&mut score, "clash_risk"), false, "loi idempotente");

        // Creux plus profond : jamais adouci (`min(courant, -4.5)`).
        let mut deeper = serde_json::json!({
            "version": "1.0", "title": "t",
            "eq": { "duckGainDb": -6.0 },
            "timeline": [{ "bar": 1, "deckA": ["drums","bass"], "deckB": ["vocals"], "crossfader": 0.6 }]
        });
        enforce_physical_laws(&mut deeper, &ctx("clash_risk"));
        assert_eq!(deeper["eq"]["duckGainDb"].as_f64(), Some(-6.0), "creux profond préservé");

        // `eq` absent ou mal formé : la garantie ne dépend pas de la forme renvoyée par le modèle.
        for broken in [serde_json::json!(null), serde_json::json!("eq cassé"), serde_json::json!([1, 2])] {
            let mut bad = serde_json::json!({
                "version": "1.0", "title": "t", "eq": broken.clone(),
                "timeline": [{ "bar": 1, "deckA": ["drums","bass"], "deckB": ["vocals"], "crossfader": 0.6 }]
            });
            enforce_physical_laws(&mut bad, &ctx("clash_risk"));
            assert_eq!(
                bad["eq"]["duckGainDb"].as_f64(),
                Some(DUCK_FLOOR_DB),
                "eq {broken} reconstruit avec le plancher : {bad}"
            );
        }

        // `eq` totalement absent : le conteneur est créé avec le plancher.
        let mut no_eq = serde_json::json!({
            "version": "1.0", "title": "t",
            "timeline": [{ "bar": 1, "deckA": ["drums","bass"], "deckB": ["vocals"], "crossfader": 0.6 }]
        });
        enforce_physical_laws(&mut no_eq, &ctx("protect_chorus_other"));
        assert_eq!(no_eq["eq"]["duckGainDb"].as_f64(), Some(DUCK_FLOOR_DB));

        // Harmonie franchement compatible : l'EQ du modèle reste intact.
        let mut compatible = serde_json::json!({
            "version": "1.0", "title": "t",
            "eq": { "duckGainDb": -3.0 },
            "timeline": [{ "bar": 1, "deckA": ["drums","bass"], "deckB": ["vocals"], "crossfader": 0.6 }]
        });
        enforce_physical_laws(&mut compatible, &ctx("compatible"));
        assert_eq!(compatible["eq"]["duckGainDb"].as_f64(), Some(-3.0), "rien sous compatible");
    }

    /// ALC-417 §2 — la voix se retire au moins `FINAL_BREATH_BARS` mesures avant l'outro, le sas final est
    /// matérialisé, et la fermeture est un passe-bas progressif (`lpf` ≤ 1 400 Hz, rampe ≥ 12 temps).
    #[test]
    fn alc417_final_breath_and_progressive_outro_are_enforced() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B — Depeche Mode × The Stranglers",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 9 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.9 },
                { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                // La voix traînait jusqu'à quatre mesures de l'outro : respiration finale exigée.
                // (Le crossfader diffère de M9 : deux repères aux stems ET au crossfader identiques sont un
                //  bloc redondant, que la déduplication stricte écarte avant d'arriver ici.)
                { "bar": 96, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.7 },
                { "bar": 100, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.8,
                  "filterA": { "type": "lpf", "freqHz": 3200.0, "rampBeats": 4.0 } }
            ]
        });
        enforce_physical_laws(&mut score, &ctx("clash_risk"));
        let tl = score["timeline"].as_array().unwrap();
        let outro_bar = tl.last().unwrap()["bar"].as_i64().unwrap();
        let last_vocal = vocal_bars(&score, "deckB").into_iter().max().unwrap_or(0);
        assert!(
            outro_bar - last_vocal >= FINAL_BREATH_BARS,
            "au moins {FINAL_BREATH_BARS} mesures de socle seul avant l'outro : voix M{last_vocal}, outro M{outro_bar} : {score}"
        );
        // Un sas de fermeture qui a survécu à la déduplication stricte porte bien le masque de fermeture.
        if let Some(sas) = tl
            .iter()
            .find(|c| c["label"].as_str() == Some("Respiration finale — socle seul"))
        {
            assert_eq!(sas["filterA"]["type"].as_str(), Some("lpf"), "le sas amorce le passe-bas : {sas}");
            assert!(!has(sas, "deckB", "vocals"), "le sas de fermeture est muet : {sas}");
        }
        // Aucune voix sur la platine vocale dans la fenêtre de fermeture.
        assert!(
            vocal_bars(&score, "deckB")
                .iter()
                .all(|b| *b <= outro_bar - FINAL_BREATH_BARS),
            "aucun chant dans les {FINAL_BREATH_BARS} mesures qui précèdent l'outro : {score}"
        );
        // Outro : platine vocale retirée, passe-bas ≤ 1 400 Hz à longue rampe.
        let outro = tl.last().unwrap();
        assert!(outro["deckB"].as_array().unwrap().is_empty(), "platine vocale retirée : {outro}");
        assert!(!has(outro, "deckB", "vocals") && !has(outro, "deckA", "vocals"), "{outro}");
        assert_eq!(outro["filterA"]["type"].as_str(), Some("lpf"));
        assert!(
            outro["filterA"]["freqHz"].as_f64().unwrap() <= OUTRO_LPF_MAX_HZ,
            "jamais 3 200 Hz sur le socle : {outro}"
        );
        assert!(
            outro["filterA"]["rampBeats"].as_f64().unwrap() >= OUTRO_LPF_MIN_RAMP_BEATS,
            "jamais une rampe de 4 temps : {outro}"
        );
        assert!(validate_arrangement_json(&score.to_string()));
        assert_eq!(
            enforce_physical_laws(&mut score, &ctx("clash_risk")),
            0,
            "seconde passe : plus rien à corriger"
        );

        // Variante en harmonie franche : le thème reste sur le socle, donc le sas de fermeture a des stems
        // distincts de son voisin et survit à la déduplication — la respiration est alors LISIBLE.
        let mut smooth = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 9A × 9A",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 9 },
            "timeline": [
                { "bar": 1,   "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.9 },
                { "bar": 9,   "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                { "bar": 96,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.7 },
                { "bar": 100, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut smooth, &ctx("compatible"));
        let tl2 = smooth["timeline"].as_array().unwrap();
        let outro2 = tl2.last().unwrap()["bar"].as_i64().unwrap();
        let last_vocal2 = vocal_bars(&smooth, "deckB").into_iter().max().unwrap_or(0);
        assert!(
            outro2 - last_vocal2 >= FINAL_BREATH_BARS,
            "respiration finale garantie aussi en harmonie franche : voix M{last_vocal2}, outro M{outro2}"
        );
        let sas2 = tl2
            .iter()
            .find(|c| c["label"].as_str() == Some("Respiration finale — socle seul"))
            .unwrap_or_else(|| panic!("le sas de fermeture est matérialisé quand ses stems le distinguent : {smooth}"));
        assert_eq!(sas2["bar"].as_i64(), Some(outro2 - FINAL_BREATH_BARS));
        assert_eq!(sas2["filterA"]["freqHz"].as_f64(), Some(OUTRO_LPF_MAX_HZ));
        assert_eq!(sas2["filterA"]["rampBeats"].as_f64(), Some(OUTRO_LPF_MIN_RAMP_BEATS));
        assert!(validate_arrangement_json(&smooth.to_string()));
    }

    /// ALC-417 §3 — dynamique de duo : jamais `A.vocals` en chevauchement, caméo quand le rôle de la
    /// partenaire porte une voix, vocal-swap nommé quand elle est instrumentale.
    #[test]
    fn alc417_duo_dynamics_gives_a_cameo_or_names_the_swap_without_overlap() {
        let duo = || {
            serde_json::json!({
                "version": "1.0",
                "title": "Mashup 8A × 11B — Depeche Mode × The Stranglers",
                "deckA": { "role": "instrumental" },
                "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 9 },
                "timeline": [
                    { "bar": 1,  "deckA": ["drums","bass"], "deckB": [], "crossfader": 0.5, "label": "Intro" },
                    { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6,
                      "label": "Refrain B" },
                    { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8, "label": "Outro" }
                ]
            })
        };

        // (a) La platine partenaire porte une voix dans son rôle → caméo d'au moins 4 mesures.
        let mut cameo = duo();
        cameo["deckA"]["role"] = serde_json::json!("vocal-lead");
        cameo["deckB"]["role"] = serde_json::json!("vocal");
        enforce_physical_laws(&mut cameo, &ctx_roles("compatible", "vocal-lead", "vocal"));
        let tl = cameo["timeline"].as_array().unwrap();
        let a_vocal: Vec<i64> = vocal_bars(&cameo, "deckA");
        assert_eq!(a_vocal.len(), 1, "un caméo, jamais plus : {cameo}");
        let idx = tl.iter().position(|c| c["bar"].as_i64() == Some(a_vocal[0])).unwrap();
        let next_bar = tl.get(idx + 1).unwrap()["bar"].as_i64().unwrap();
        assert!(
            next_bar - a_vocal[0] >= MIN_VOCAL_BLOCK_BARS,
            "le caméo dure au moins {MIN_VOCAL_BLOCK_BARS} mesures (pas de clignotement) : {cameo}"
        );
        assert!(
            tl.iter()
                .all(|c| !(has(c, "deckA", "vocals") && has(c, "deckB", "vocals"))),
            "jamais de chevauchement vocal : {cameo}"
        );
        assert!(
            tl[idx]["label"].as_str().unwrap_or_default().starts_with("Caméo voix A"),
            "le caméo est annoncé : {}",
            tl[idx]
        );
        assert_eq!(vocal_bars(&cameo, "deckB"), vec![9], "la voix lead ne bouge pas");
        assert!(validate_arrangement_json(&cameo.to_string()));

        // (b) Platine partenaire instrumentale → aucun chanteur inventé, le vocal-swap est assumé.
        let mut swap = duo();
        enforce_physical_laws(&mut swap, &ctx("clash_risk"));
        assert!(vocal_bars(&swap, "deckA").is_empty(), "aucune voix inventée sur une platine instrumentale");
        assert_eq!(vocal_bars(&swap, "deckB"), vec![9], "la voix lead reste seule");
        assert_eq!(
            swap["timeline"][0]["label"].as_str(),
            Some("Intro"),
            "les libellés de repère décrivent ce qui s'y passe, pas l'arc : {swap}"
        );
        assert!(
            swap["creativeConcept"]
                .as_str()
                .unwrap_or_default()
                .contains("Vocal-swap assumé — voix portée par la platine B"),
            "l'en-tête d'arc assume le relais de voix : {swap}"
        );
        assert!(validate_arrangement_json(&swap.to_string()));

        // (c) Duo réel déjà alterné : rien n'est ajouté (le verdict est neutre). La voix A vit sur un
        //     repère d'arc, jamais sur l'outro (que la fermeture vide de toute voix).
        let mut balanced = duo();
        balanced["timeline"][2]["deckA"] = serde_json::json!(["drums","bass","vocals"]);
        balanced["timeline"][2]["deckB"] = serde_json::json!([]);
        balanced["timeline"].as_array_mut().unwrap().push(serde_json::json!({
            "bar": 33, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8, "label": "Outro"
        }));
        let before = balanced.clone();
        enforce_physical_laws(&mut balanced, &ctx("compatible"));
        assert_eq!(
            vocal_bars(&balanced, "deckA"),
            vocal_bars(&before, "deckA"),
            "aucun caméo ajouté là où la partenaire chante déjà"
        );
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-418 — SCELLEMENT DE LA SORTIE FINALE : la partition retournée au frontend reflète réellement les
// garde-fous ALC-413/416/417, quel que soit le chemin (réponse distante, relance unique, repli).
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc418_final_seal {
    use super::*;

    fn clash_ctx() -> ScoreContext<'static> {
        ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: "clash_risk",
            role_a: "instrumental",
            role_b: "vocal",
            vocal_spans_a: vec![],
            vocal_spans_b: vec![VocalSpan {
                start_bar: 9,
                end_bar: 24,
            }],
        }
    }

    fn has(cue: &serde_json::Value, deck: &str, stem: &str) -> bool {
        has_stem_of(cue, deck, stem)
    }

    /// Partition « finale » telle qu'elle sortait avant scellement : creux `-3.0` sous `8A × 11B`,
    /// `filterB: hpf 280 Hz` sur un repère chanté, en-tête déclarant M1 alors que la voix entre à M9,
    /// `sourceStartBar: 1` malgré une plage réelle dès M9, et outro figée `lpf 3200 Hz / rampBeats 4`.
    fn raw_final_output() -> serde_json::Value {
        serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B — Depeche Mode × The Stranglers",
            "source": "openrouter",
            "eq": { "duckGainDb": -3.0, "duckFreqHz": 2000.0, "duckQ": 1.0 },
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.9, "label": "Intro" },
                { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6,
                  "label": "Refrain B",
                  "filterB": { "type": "hpf", "freqHz": 280.0, "rampBeats": 2.0 } },
                { "bar": 25, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.7,
                  "label": "Climax B" },
                { "bar": 41, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8,
                  "label": "Outro",
                  "filterA": { "type": "lpf", "freqHz": 3200.0, "rampBeats": 4.0 } }
            ]
        })
    }

    /// ALC-418 §2/§3 — bout en bout sur la fonction de sortie : les trois garanties tiennent
    /// SIMULTANÉMENT sur le JSON **sérialisé** (celui que le frontend reçoit), et le calage d'en-tête
    /// suit la timeline.
    #[test]
    fn alc418_sealed_output_holds_every_guard_at_once_on_the_serialized_json() {
        let mut v = raw_final_output();
        let fixes = seal_final_output(&mut v, &clash_ctx());
        assert!(fixes > 0, "le scellement corrige la partition brute : {v}");

        // Le contrôle porte sur l'aller-retour de sérialisation, comme à la frontière IPC.
        let out: serde_json::Value = serde_json::from_str(&serde_json::to_string(&v).unwrap()).unwrap();
        let tl = out["timeline"].as_array().unwrap();

        // (1) EQ anti-clash : plancher garanti, creux plus profond conservé, ducking intact.
        assert!(
            out["eq"]["duckGainDb"].as_f64().unwrap() <= DUCK_FLOOR_DB,
            "duckGainDb <= -4.5 sous clash_risk : {out}"
        );
        assert_eq!(
            out["eq"]["duckFreqHz"].as_f64(),
            Some(2000.0),
            "le ducking reste à 2000 Hz : on ne l'évide pas en même temps que la voix"
        );
        assert_eq!(out["eq"]["duckQ"].as_f64(), Some(1.0), "le reste de l'EQ est préservé");

        // (2) Aucun `hpf` destructeur sur un repère portant `vocals` (ou `drums`).
        for cue in tl {
            if !has(cue, "vocals", "x") && !has(cue, "deckB", "vocals") && !has(cue, "deckA", "drums") {
                continue;
            }
            for key in ["filterA", "filterB"] {
                let Some(f) = cue.get(key) else { continue };
                if f.get("type").and_then(|t| t.as_str()) != Some("hpf") {
                    continue;
                }
                assert!(
                    f.get("freqHz").and_then(|x| x.as_f64()).unwrap() < DESTRUCTIVE_HPF_HZ,
                    "jamais de hpf >= 220 Hz sur un repère chanté ou rythmique ({key}) : {cue}"
                );
            }
        }
        let vocalise = tl
            .iter()
            .find(|c| c["bar"].as_i64() == Some(9))
            .expect("repère M9 conservé");
        assert_eq!(vocalise["filterB"]["type"].as_str(), Some("hpf"));
        assert_eq!(
            vocalise["filterB"]["freqHz"].as_f64(),
            Some(VOCAL_HPF_FLOOR_HZ),
            "280 Hz ramené à 115 Hz : {vocalise}"
        );

        // (3) Outro finale : platine vocale retirée, soustraction réelle, passe-bas progressif.
        let outro = tl.last().unwrap();
        assert!(outro["deckB"].as_array().unwrap().is_empty(), "deckB retiré : {outro}");
        assert!(!has(outro, "deckA", "vocals"), "{outro}");
        assert_eq!(outro["filterA"]["type"].as_str(), Some("lpf"));
        assert!(outro["filterA"]["freqHz"].as_f64().unwrap() <= OUTRO_LPF_MAX_HZ, "{outro}");
        assert!(outro["filterA"]["rampBeats"].as_f64().unwrap() >= OUTRO_LPF_MIN_RAMP_BEATS, "{outro}");

        // (4) Calage d'en-tête : la première entrée chantée de B fait foi, la source ne reste pas à M1.
        assert_eq!(out["deckB"]["entryBar"].as_i64(), Some(9), "entrée alignée sur la voix réelle : {out}");
        assert_eq!(
            out["deckB"]["sourceStartBar"].as_i64(),
            Some(8),
            "source calée une mesure avant la première plage : {out}"
        );

        assert!(validate_arrangement_json(&out.to_string()), "partition valide après scellement");
        // Le scellement est le DERNIER passage : une seconde application ne corrige plus rien.
        assert_eq!(
            seal_final_output(&mut v, &clash_ctx()),
            0,
            "scellement idempotent (point fixe) : timeline={} eq={}",
            v["timeline"],
            v["eq"]
        );
    }

    /// ALC-418 §1 — la trace de sortie IPC porte exactement ce que le diagnostic doit lire, sur une
    /// ligne, sans clé : source, creux, calage de B, densité et repère de fermeture filtré.
    #[test]
    fn alc418_ipc_out_trace_reports_the_sealed_output() {
        let mut v = raw_final_output();
        seal_final_output(&mut v, &clash_ctx());
        let trace = format_ipc_out_trace(&v);
        assert!(trace.starts_with("[chef_llm][ipc-out] "), "préfixe de trace : {trace}");
        for needle in [
            "source=openrouter",
            "duckGainDb=-4.5",
            "deckB.entryBar=9",
            "deckB.sourceStartBar=8",
            "timeline.len=5", // le contrepoint de silences d'ALC-427 ajoute un repère avant l'entrée de M9
            "dernier_repere:",
            "filterA=lpf 1400.0Hz ramp12.0",
            "deckB=[] filterA=lpf",
        ] {
            assert!(trace.contains(needle), "« {needle} » manquant dans : {trace}");
        }
        assert!(!trace.contains("api_key"), "aucune clé ne fuit dans la trace : {trace}");
        // Une partition vide ne fait jamais paniquer la trace.
        let empty = serde_json::json!({});
        assert!(format_ipc_out_trace(&empty).contains("timeline.len=0"));
    }

    /// ALC-418 §2 — le scellement s'applique aussi au **repli déterministe** : un duo `8A × 11B` passé
    /// par le gabarit local ressort avec le plancher d'EQ, une outro filtrée et aucune sortie non
    /// conforme, sans que le scellement n'ait à tout reprendre.
    #[test]
    fn alc418_deterministic_fallback_is_sealed_too() {
        let a = DeckMeta {
            bpm: 89.6,
            camelot_key: Some("8A".to_string()),
            genre: Some("pop-rock".into()),
            vocal_activity_ratio: Some(0.8),
            ..DeckMeta::default()
        };
        let b = DeckMeta {
            bpm: 91.6,
            camelot_key: Some("11B".to_string()),
            genre: Some("post-punk".into()),
            vocal_activity_ratio: Some(1.0),
            ..DeckMeta::default()
        };
        // Le verrou harmonique est armé dès la construction du gabarit : `8A × 11B` est un `clash_risk`.
        assert_eq!(
            harmonic_alert(Some("8A"), Some("11B")),
            "clash_risk",
            "la paire de référence est bien un conflit d'univers"
        );
        let mut score = build_deterministic_score("pop-rock", &a, &b, &[], &[]);
        let ctx = ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: "clash_risk",
            role_a: "instrumental",
            role_b: "vocal",
            vocal_spans_a: vec![],
            vocal_spans_b: vec![],
        };
        seal_final_output(&mut score, &ctx);
        let out: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&score).unwrap()).unwrap();
        assert!(
            out["eq"]["duckGainDb"].as_f64().unwrap() <= DUCK_FLOOR_DB,
            "repli déterministe scellé : {out}"
        );
        let tl = out["timeline"].as_array().unwrap();
        let outro = tl.last().unwrap();
        assert!(!has(outro, "deckA", "vocals") && !has(outro, "deckB", "vocals"), "{outro}");
        assert_eq!(outro["filterA"]["type"].as_str(), Some("lpf"), "outro fermée : {outro}");
        assert!(outro["filterA"]["freqHz"].as_f64().unwrap() <= OUTRO_LPF_MAX_HZ);
        assert!(outro["filterA"]["rampBeats"].as_f64().unwrap() >= OUTRO_LPF_MIN_RAMP_BEATS);
        for cue in tl {
            if !has(cue, "deckA", "drums") && !has(cue, "deckA", "vocals") && !has(cue, "deckB", "vocals") {
                continue;
            }
            for key in ["filterA", "filterB"] {
                if let Some(f) = cue.get(key) {
                    if f.get("type").and_then(|t| t.as_str()) == Some("hpf") {
                        assert!(
                            f.get("freqHz").and_then(|x| x.as_f64()).unwrap() < DESTRUCTIVE_HPF_HZ,
                            "aucun hpf destructeur dans le repli ({key}) : {cue}"
                        );
                    }
                }
            }
        }
        assert!(validate_arrangement_json(&out.to_string()));

        // Un creux plus profond reste plus profond, même par le scellement.
        let mut deeper = raw_final_output();
        deeper["eq"]["duckGainDb"] = serde_json::json!(-6.0);
        seal_final_output(&mut deeper, &clash_ctx());
        assert_eq!(deeper["eq"]["duckGainDb"].as_f64(), Some(-6.0));
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-420 — COHÉRENCE RÉDACTIONNELLE ET STRUCTURELLE : les durées annoncées dans les libellés suivent
// les écarts réels, les sas/respirations annoncent leur longueur, le `creativeConcept` cite le creux
// effectif et l'ordre exact des entrées vocales de la partition.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc420_coherence {
    use super::*;

    fn ctx() -> ScoreContext<'static> {
        ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: "clash_risk",
            role_a: "instrumental",
            role_b: "vocal",
            vocal_spans_a: vec![],
            vocal_spans_b: vec![],
        }
    }

    fn labels(score: &serde_json::Value) -> Vec<String> {
        score["timeline"]
            .as_array()
            .map(|tl| {
                tl.iter()
                    .map(|c| c["label"].as_str().unwrap_or_default().to_string())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// ALC-420 §1 — les durées annoncées dans les libellés suivent l'écart réel : un libellé qui promet
    /// « (8 mes) » sur un bloc de 12, une plage « (M9–M48) » fausse, un sas sans durée et un dernier
    /// repère qui annonçait une durée — tout est remis d'aplomb, et la passe est idempotente.
    #[test]
    fn alc420_label_durations_follow_the_real_gap() {
        assert_eq!(align_label_to_gap("Intro (8 mes)", Some(12), 1), "Intro (12 mes)");
        assert_eq!(align_label_to_gap("Couplet (16 mesures)", Some(16), 9), "Couplet (16 mesures)");
        assert_eq!(align_label_to_gap("Pont (M9–M48)", Some(24), 9), "Pont (M9–M32)");
        assert_eq!(align_label_to_gap("Pont (M9 - M48)", Some(24), 9), "Pont (M9–M32)");
        // Dernier repère : la fin n'est pas bornée par la timeline, donc aucune durée annoncée.
        assert_eq!(align_label_to_gap("Outro (8 mes)", None, 41), "Outro");
        assert_eq!(align_label_to_gap("Outro (M41–M48)", None, 41), "Outro (M41–fin)");
        // Un sas ou une respiration annonce TOUJOURS sa durée réelle.
        assert_eq!(align_label_to_gap("Sas neutre anti-clash", Some(3), 25), "Sas neutre anti-clash (3 mes)");
        assert_eq!(
            align_label_to_gap("Respiration finale — socle seul", Some(6), 35),
            "Respiration finale — socle seul (6 mes)"
        );
        // Une parenthèse qui n'est ni une durée ni une plage reste intacte (libellé = du texte).
        assert_eq!(align_label_to_gap("Refrain (Version Album)", Some(8), 9), "Refrain (Version Album)");
        assert_eq!(
            align_label_to_gap("Voix B (M9–M48) sur socle (4 mes)", Some(12), 9),
            "Voix B (M9–M20) sur socle (12 mes)"
        );

        // En situation : les garde-fous structurels ont déplacé les repères, les libellés suivent.
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "eq": { "duckGainDb": -3.0, "duckFreqHz": 2000.0 },
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [],         "crossfader": 0.9, "label": "Intro & Build (8 mes)" },
                { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6, "label": "Couplet 1 & Refrain (32 mes)" },
                { "bar": 33, "deckA": ["drums","bass"],         "deckB": [],         "crossfader": 0.5, "label": "Sas neutre anti-clash" },
                { "bar": 41, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.7, "label": "Climax (M41–M48)" },
                { "bar": 57, "deckA": ["drums","bass","other"], "deckB": [],         "crossfader": 0.8, "label": "Outro (8 mes)" }
            ]
        });
        enforce_physical_laws(&mut score, &ctx());
        seal_final_output(&mut score, &ctx());
        let out = labels(&score);
        // Le contrepoint de silences d'ALC-427 s'intercale avant chaque entrée vocale : l'intro de M1 est
        // donc annoncée sur son écart RÉEL (six mesures jusqu'au contrepoint de M7), et deux contrepoints
        // figurent dans la liste — c'est exactement ce que la loi des durées doit dire.
        assert_eq!(out[0], "Intro & Build (6 mes)", "l'intro s'arrête au contrepoint ({out:?})");
        assert_eq!(out[1], "Contrepoint de silences — 2 mes", "le contraste est nommé ({out:?})");
        // Le bloc de M9 était annoncé à 32 mesures : il en fait 16 après le plafond de seize mesures
        // (une respiration a été insérée), et le libellé suit l'écart RÉEL.
        assert_eq!(out[2], "Couplet 1 & Refrain (16 mes)", "libellé recalculé : {out:?}");
        assert!(
            out[3].starts_with("Respiration — bloc vocal plafonné (")
                && out[3].contains("mes)"),
            "la respiration annonce sa durée : {out:?}"
        );
        assert_eq!(out[4], "Contrepoint de silences — 2 mes", "second contrepoint, avant le climax : {out:?}");
        // Le climax a été mesuré sur son écart réel, et l'outro ne promet plus de durée.
        assert_eq!(out[5], "Climax (M41–M56)", "plage recalculée sur l'écart réel : {out:?}");
        assert_eq!(out[6], "Outro", "l'outro n'annonce plus de durée : {out:?}");
        // Idempotence : une seconde passe ne réécrit plus rien.
        let before = score.clone();
        assert_eq!(seal_final_output(&mut score, &ctx()), 0, "scellement idempotent : {out:?}");
        assert_eq!(score, before);
    }

    /// ALC-420 §2 — le `creativeConcept` cite le creux RÉEL et l'ordre exact des entrées vocales : plus
    /// de « -4 dB » figé, plus de « voix dès M1 » quand M1 est instrumental, plus de relais vocal
    /// inventé sur une platine qui ne chante pas.
    #[test]
    fn alc420_creative_concept_matches_the_real_eq_and_vocal_order() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B",
            "archetype": "Ancrage Club",
            "creativeConcept": "Intro club puis la voix entre dès M1, atténuation du thème à -4 dB pendant le chant.",
            "eq": { "duckGainDb": -3.0, "duckFreqHz": 2000.0 },
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [],           "crossfader": 0.9 },
                { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"],   "crossfader": 0.6 },
                { "bar": 25, "deckA": ["drums","bass","vocals"], "deckB": [],          "crossfader": 0.7 },
                { "bar": 41, "deckA": ["drums","bass","other"],  "deckB": ["vocals"],  "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut score, &ctx());
        seal_final_output(&mut score, &ctx());
        let concept = score["creativeConcept"].as_str().unwrap_or_default().to_string();
        // Le creux réel (-4.5 sous clash_risk) remplace la valeur citée, la fréquence n'est pas touchée.
        assert!(concept.contains("-4.5 dB pendant le chant"), "creux réel cité : {concept}");
        assert!(!concept.contains("-4 dB pendant"), "plus de valeur figée : {concept}");
        // L'ouverture vocale annoncée à M1 est corrigée : la voix entre à M9.
        assert!(concept.contains("à M9"), "ouverture recalculée : {concept}");
        assert!(!concept.contains("dès M1"), "plus d'affirmation fausse : {concept}");
        // Le chapitrage réel nomme la voix lead et le relais de l'autre platine, à ses mesures réelles.
        assert!(concept.contains("Chapitrage réel :"), "chapitrage annexé : {concept}");
        assert!(concept.contains("entrée voix B à M9"), "entrée lead réelle : {concept}");
        assert!(concept.contains("relais voix A à M25"), "relais réel de A : {concept}");
        // Idempotence : le chapitrage n'est jamais empilé.
        let once = concept.clone();
        seal_final_output(&mut score, &ctx());
        assert_eq!(
            score["creativeConcept"].as_str().unwrap_or_default(),
            once,
            "une seule annexe de chapitrage"
        );

        // Un creux plus profond est cité tel quel, et un concept sans voix ne reçoit aucun chapitrage.
        let mut deeper = serde_json::json!({
            "version": "1.0",
            "title": "t",
            "creativeConcept": "Lecreux de protection reste à -3,5 dB.",
            "eq": { "duckGainDb": -6.0 },
            "timeline": [{ "bar": 1, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.5 }]
        });
        seal_final_output(&mut deeper, &ctx());
        let deep_concept = deeper["creativeConcept"].as_str().unwrap_or_default();
        assert!(deep_concept.contains("-6 dB"), "creux profond cité : {deep_concept}");
        assert!(!deep_concept.contains("Chapitrage"), "aucune voix : aucun chapitrage : {deep_concept}");

        // Une fréquence en Hz n'est jamais confondue avec un creux (le mot-clé décide).
        assert_eq!(
            align_concept_attenuation("Le passe-bas du thème tombe à 1800 Hz, la voix reste à 115 Hz.", -4.5),
            "Le passe-bas du thème tombe à 1800 Hz, la voix reste à 115 Hz."
        );
    }

    /// ALC-420 §2bis — la valeur de creux décrite dans le prompt `user` est celle que le moteur
    /// appliquera : la règle active, bornée par le plancher du verrou harmonique.
    #[test]
    fn alc420_effective_duck_matches_the_harmony_lock() {
        assert_eq!(effective_duck_db("compatible", Some(-3.5)), -3.5);
        assert_eq!(effective_duck_db("clash_risk", Some(-3.5)), DUCK_FLOOR_DB);
        assert_eq!(effective_duck_db("protect_chorus_other", None), DUCK_FLOOR_DB);
        assert_eq!(effective_duck_db("clash_risk", Some(-6.0)), -6.0, "creux plus profond conservé");
        // Le prompt de session cite la valeur réelle : plus de « -3.5 dB @ 1800 Hz » figé.
        let a = DeckMeta {
            bpm: 89.6,
            camelot_key: Some("8A".to_string()),
            ..DeckMeta::default()
        };
        let b = DeckMeta {
            bpm: 91.6,
            camelot_key: Some("11B".to_string()),
            ..DeckMeta::default()
        };
        let prompt = build_chef_prompt("pop-rock", &a, &b, &[], &[], &[]);
        assert!(
            prompt.contains("duckGainDb -4.5 dB @ 1800 Hz"),
            "la règle stricte cite le creux réel : {prompt}"
        );
        assert!(!prompt.contains("duckGainDb -3.5 dB @ 1800 Hz"));
        assert!(prompt.contains("alerte harmonique clash_risk"));
        // Le `SYSTEM_PROMPT` reste 100 % statique : la valeur n'y apparaît jamais.
        assert!(!SYSTEM_PROMPT.contains("duckGainDb -4.5 dB @ 1800 Hz"));
    }

mod tests_alc423_alignment {
    use super::*;

    fn ctx(alert: &'static str) -> ScoreContext<'static> {
        ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: alert,
            role_a: "instrumental",
            role_b: "vocal",
            vocal_spans_a: vec![],
            vocal_spans_b: vec![],
        }
    }

    fn facts_for(tl: &serde_json::Value, keys: Option<(String, String)>) -> ConceptFacts {
        concept_facts(
            tl["timeline"].as_array().expect("timeline"),
            &ctx("compatible"),
            keys,
        )
    }

    /// ALC-423 §1 — le `creativeConcept` ne peut plus affirmer ce que la timeline scellée contredit :
    /// un duo inexistant, un thème `other` annoncé conservé alors qu'il est coupé sous la voix, ou un
    /// couple de clés Camelot recopié d'un exemple.
    #[test]
    fn alc423_concept_claims_follow_the_sealed_timeline() {
        let tl = serde_json::json!({
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [] },
                { "bar": 9,  "deckA": ["drums","bass"],         "deckB": ["vocals"], "filterA": { "type": "none" } },
                { "bar": 41, "deckA": ["drums","bass","other"], "deckB": [], "filterA": { "type": "lpf", "freqHz": 1400.0, "rampBeats": 16.0 } }
            ]
        });
        let facts = facts_for(&tl, Some(("8A".into(), "10A".into())));
        assert!(facts.b_vocals && !facts.a_vocals, "voix B seule");
        assert!(!facts.bed_other_under_voice, "aucun `other` de l'assise sous le chant");
        assert_eq!(facts.first_vocal_bar, Some(9));
        assert_eq!(
            facts.closing,
            Some(("lpf".to_string(), 1400.0, 16.0)),
            "le filtre de fermeture réel est lu sur le dernier repère"
        );

        let concept = "Intro club puis duo A+B en contre-chant, thème other conservé sous la voix, \
                       clés 11B × 10B, voix dès M1.";
        let repaired = repair_concept_claims(concept, &facts);
        assert!(!repaired.contains("duo"), "duo inventé retiré : {repaired}");
        assert!(!repaired.to_lowercase().contains("a+b"), "duo inventé retiré : {repaired}");
        assert!(
            !repaired.contains("other conservé"),
            "thème de l'assise réellement coupé : {repaired}"
        );
        assert!(repaired.contains("coupé sous la voix"), "{repaired}");
        assert!(!repaired.contains("11B"), "clé d'un exemple purgée : {repaired}");
        assert!(repaired.contains("8A × 10A"), "clés réelles injectées : {repaired}");

        // L'annexe dit les FAITS, et se remplace au lieu de s'empiler.
        let once = append_fact_annex(&repaired, &facts);
        assert!(once.contains("Matrice réelle :"), "{once}");
        assert!(once.contains("voix sur la platine B à M9"), "{once}");
        assert!(once.contains("thème de l'assise coupé sous la voix"), "{once}");
        assert!(once.contains("fermeture lpf 1400 Hz · rampe 16 temps"), "{once}");
        assert!(once.contains("clés 8A × 10A (+2 crans)"), "{once}");
        let twice = append_fact_annex(&once, &facts);
        assert_eq!(twice, once, "annexe idempotente : {twice}");
        assert_eq!(once.matches("Matrice réelle :").count(), 1);
    }

    /// ALC-423 §2 — une respiration de 1 à 3 mesures est absorbée (voisinage instrumental) ou reculée
    /// au plancher de 4 mesures ; la respiration VOULUE entre deux blocs chantés reste à deux mesures.
    #[test]
    fn alc423_micro_blocks_are_absorbed_or_floored() {
        // Absorption : M20 et M44 sont des découpes instrumentales d'une mesure entre deux repères
        // instrumentaux — la phrase continue, les micro-repères disparaissent.
        let mut tl: Vec<serde_json::Value> = serde_json::json!([
            { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8, "label": "Intro" },
            { "bar": 20, "deckA": ["drums","bass"],         "deckB": [], "crossfader": 0.8, "label": "Respiration" },
            { "bar": 21, "deckA": ["drums","bass"],         "deckB": [], "crossfader": 0.8, "label": "Thème" },
            { "bar": 31, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.8, "label": "Chant" },
            { "bar": 40, "deckA": ["drums","bass"],         "deckB": [], "crossfader": 0.8, "label": "Micro-trou" },
            { "bar": 41, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.8, "label": "Chant 2" },
            { "bar": 49, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8, "label": "Outro" }
        ])
        .as_array()
        .expect("fixture")
        .clone();
        let fixes = flatten_micro_blocks(&mut tl);
        let bars: Vec<i64> = tl
            .iter()
            .map(|c| c["bar"].as_i64().unwrap_or(0))
            .collect();
        assert!(!bars.contains(&20) && !bars.contains(&40), "les micro-blocs sont traités : {bars:?}");
        assert_eq!(fixes, 2, "deux corrections : une absorption, un recalage");
        // Le micro-trou M40 (une mesure) recule à M37 : il atteint le plancher de quatre mesures, et la
        // phrase chantée qui le précède (M31) en garde au moins quatre.
        assert_eq!(bars, vec![1, 21, 31, 37, 41, 49], "{bars:?}");
        assert!(bars[3] - bars[2] >= MICRO_BLOCK_FLOOR_BARS);
        assert!(bars[4] - bars[3] >= MICRO_BLOCK_FLOOR_BARS);
        // Aucune voix n'a été étendue ni supprimée.
        let vocals = tl.iter().filter(|c| cue_has_vocals(c)).count();
        assert_eq!(vocals, 2, "les deux repères chantés sont intacts");
        // Idempotence : une seconde passe ne corrige plus rien.
        assert_eq!(flatten_micro_blocks(&mut tl), 0, "loi idempotente : {bars:?}");
    }

    #[test]
    fn alc423_intentional_two_bar_breath_between_vocal_blocks_survives() {
        // ALC-416 : plafond de bloc vocal → respiration de exactement deux mesures entre deux chants.
        let mut tl: Vec<serde_json::Value> = serde_json::json!([
            { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6, "label": "Chant (16 mes)" },
            { "bar": 17, "deckA": ["drums","bass"],         "deckB": [], "crossfader": 0.6, "label": "Respiration — bloc vocal plafonné" },
            { "bar": 19, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6, "label": "Chant 2" }
        ])
        .as_array()
        .expect("fixture")
        .clone();
        assert_eq!(flatten_micro_blocks(&mut tl), 0, "respiration voulue : intacte");
        assert_eq!(tl[1]["bar"].as_i64(), Some(17));
    }

    /// ALC-423 §3 — trajectoire de crossfader sobre : une valeur isolée à quelques centièmes est du
    /// bruit, un vrai mouvement et la dernière valeur restent intacts.
    #[test]
    fn alc423_crossfader_trajectory_is_smoothed() {
        let mut tl: Vec<serde_json::Value> = serde_json::json!([
            { "bar": 1,  "crossfader": 0.6 },
            { "bar": 9,  "crossfader": 0.55 },
            { "bar": 17, "crossfader": 0.6 },
            { "bar": 25, "crossfader": 0.3 },
            { "bar": 33, "crossfader": 0.3 }
        ])
        .as_array()
        .expect("fixture")
        .clone();
        let fixes = smooth_crossfader(&mut tl);
        assert_eq!(fixes, 1, "un seul point de bruit");
        let xs: Vec<f64> = tl
            .iter()
            .map(|c| c["crossfader"].as_f64().unwrap_or(-1.0))
            .collect();
        assert_eq!(xs, vec![0.6, 0.6, 0.6, 0.3, 0.3], "oscillation absorbée, chute conservée");
        assert_eq!(smooth_crossfader(&mut tl), 0, "loi idempotente");
        // Une vraie progression (≥ 0.15 par repère) n'est jamais touchée.
        let mut rise: Vec<serde_json::Value> = serde_json::json!([
            { "bar": 1, "crossfader": 0.5 },
            { "bar": 9, "crossfader": 0.65 },
            { "bar": 17, "crossfader": 0.8 }
        ])
        .as_array()
        .expect("fixture")
        .clone();
        assert_eq!(smooth_crossfader(&mut rise), 0);
    }

    /// ALC-423 §3 — les clés Camelot du titre sont celles du duo : un couple recopié d'un exemple est
    /// remplacé, la spécialité et le reste du titre sont conservés.
    #[test]
    fn alc423_title_keys_come_from_the_real_duo() {
        assert_eq!(camelot_pair_label("8A", "10A"), "8A × 10A (+2 crans)");
        assert_eq!(camelot_pair_label("8A", "8A"), "8A × 8A");
        assert_eq!(camelot_pair_label("8A", "9A"), "8A × 9A (+1 cran)");
        assert_eq!(camelot_pair_label("8A", "8B"), "8A × 8B (relatif majeur/mineur)");
        assert_eq!(camelot_pair_label("8A", "—"), "");
        assert_eq!(
            extract_camelot_pair("Mashup 11B × 10B — Ancrage Club"),
            Some(("11B".to_string(), "10B".to_string()))
        );
        assert_eq!(extract_camelot_pair("Couplet à M8 sans clé"), None);

        let default_title = "Mashup 8A × 10A — Ancrage Club";
        let mut v = serde_json::json!({ "title": "Mashup 11B × 10B — Ancrage Club" });
        normalize_metadata(&mut v, default_title, &ctx("compatible"));
        assert_eq!(
            v["title"].as_str(),
            Some("Mashup 8A × 10A — Ancrage Club"),
            "clés réelles du duo, spécialité intacte"
        );
        // Un titre déjà juste n'est pas réécrit.
        let mut ok = serde_json::json!({ "title": default_title });
        normalize_metadata(&mut ok, default_title, &ctx("compatible"));
        assert_eq!(ok["title"].as_str(), Some(default_title));
    }

    /// ALC-423 §1 — bout en bout par le scellement : le concept retourné au frontend est cohérent avec
    /// la timeline finale, et une seconde passe ne réécrit plus rien.
    #[test]
    fn alc423_sealed_concept_matches_the_partition() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup 8A × 11B — Ancrage Club",
            "archetype": "Ancrage Club",
            "creativeConcept": "Intro club, duo A+B en contre-chant, clés 11B × 11B, voix dès M1.",
            "masterBpm": 120.0,
            "eq": { "duckGainDb": -3.0, "duckFreqHz": 2000.0, "duckQ": 1.0, "hpfHz": { "A": 115.0, "B": 115.0 } },
            "deckA": { "role": "instrumental", "startBar": 1 },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [],         "crossfader": 0.6,  "label": "Intro (8 mes)" },
                { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.55, "label": "Couplet (24 mes)" },
                { "bar": 33, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6,  "label": "Refrain" },
                { "bar": 49, "deckA": ["drums","bass","other"], "deckB": [],         "crossfader": 0.8,  "label": "Outro" }
            ]
        });
        let c = ctx("clash_risk");
        seal_final_output(&mut score, &c);
        let concept = score["creativeConcept"].as_str().unwrap_or_default();
        // Le couple fautif (`11B × 11B`, recopié) est remplacé par celui du duo — ici `8A × 11B`, lu sur
        // le titre lui-même bâti sur les cartes d'entrée.
        assert!(!concept.contains("11B × 11B"), "clé d'exemple purgée : {concept}");
        assert!(concept.contains("8A × 11B"), "clés réelles injectées : {concept}");
        assert!(!concept.to_lowercase().contains("duo"), "aucun duo inventé : {concept}");
        assert!(!concept.contains("A+B"), "aucun duo inventé : {concept}");
        assert!(concept.contains("à M9"), "ouverture vocale réelle : {concept}");
        assert!(concept.contains("Matrice réelle :"), "{concept}");
        assert!(concept.contains("voix sur la platine B à M9"), "{concept}");
        assert_eq!(concept.matches("Matrice réelle :").count(), 1, "annexe unique : {concept}");
        // Le crossfader de M9 (0.55 entre 0.6 et 0.6) a été lissé.
        let xs: Vec<f64> = score["timeline"]
            .as_array()
            .expect("timeline")
            .iter()
            .map(|cue| cue["crossfader"].as_f64().unwrap_or(-1.0))
            .collect();
        let bars: Vec<i64> = score["timeline"]
            .as_array()
            .expect("timeline")
            .iter()
            .map(|cue| cue["bar"].as_i64().unwrap_or(0))
            .collect();
        assert!(
            xs.iter().take(xs.len() - 1).all(|x| (*x - 0.6).abs() < 1e-9),
            "oscillation lissée jusqu'au point fixe : {xs:?} sur {bars:?}"
        );
        // La fermeture est le DERNIER repère : un contrepoint de silences d'ALC-427 décale les index, pas
        // l'intention — c'est le dernier repère qui porte le crossfader de fermeture.
        assert_eq!(xs.last().copied(), Some(0.8), "la fermeture garde son intention : {xs:?}");
        // Scellement idempotent.
        let before = score.clone();
        assert_eq!(seal_final_output(&mut score, &c), 0, "scellement idempotent");
        assert_eq!(score, before);
    }
}
}

#[cfg(test)]
mod tests_alc427_negative_space {
    use super::*;

    fn ctx_roles(alert: &'static str, role_a: &'static str, role_b: &'static str) -> ScoreContext<'static> {
        ScoreContext {
            specialty: "pop-rock",
            harmonic_alert: alert,
            role_a,
            role_b,
            vocal_spans_a: vec![],
            vocal_spans_b: vec![],
        }
    }

    fn ctx(alert: &'static str) -> ScoreContext<'static> {
        ctx_roles(alert, "instrumental", "vocal")
    }

    fn cue_at(score: &serde_json::Value, bar: i64) -> Option<&serde_json::Value> {
        score["timeline"]
            .as_array()?
            .iter()
            .find(|c| c["bar"].as_i64() == Some(bar))
    }

    fn stems(score: &serde_json::Value, bar: i64, deck: &str) -> Vec<String> {
        cue_at(score, bar)
            .and_then(|c| c[deck].as_array())
            .map(|a| a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect())
            .unwrap_or_default()
    }

    /// ALC-427 §1 — sous `clash_risk`, les deux mesures qui précèdent une entrée vocale perdent les
    /// assises de la platine rythmique ; l'accompagnement s'y maintient filtré, et la loi est IDEMPOTENTE.
    #[test]
    fn alc427_inserts_a_rhythmic_hole_before_a_vocal_entry_on_clash_risk() {
        let mut score = serde_json::json!({
            "version": "1.0",
            "title": "Mashup clash_risk — contrepoint de silences",
            "deckA": { "role": "instrumental" },
            "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.6 },
                { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut score, &ctx("clash_risk"));
        let trou = cue_at(&score, 7).expect("un repère de contrepoint est posé à M7 (9 − 2)");
        let stems_a = stems(&score, 7, "deckA");
        assert!(
            !stems_a.iter().any(|s| s == "drums") && !stems_a.iter().any(|s| s == "bass"),
            "les assises sont retirées : {stems_a:?}"
        );
        assert!(stems_a.iter().any(|s| s == "other"), "le lit d'accompagnement reste : jamais un silence mort");
        assert_eq!(
            trou["filterA"]["type"].as_str(),
            Some("hpf"),
            "et il est filtré en passe-haut : {trou}"
        );
        assert_eq!(trou["filterA"]["freqHz"].as_f64(), Some(NEGATIVE_SPACE_HPF_HZ));
        assert_eq!(
            trou["filterA"]["rampBeats"].as_f64(),
            Some(NEGATIVE_SPACE_HPF_RAMP_BEATS),
            "une rampe est OBLIGATOIRE pour un hpf (validateur du projet) : sans elle, la partition serait refusée"
        );
        assert_eq!(
            trou["deckB"].as_array().map(Vec::len),
            Some(0),
            "la voix n'est pas encore entrée dans le trou — sinon il serait rompu dès sa première mesure"
        );
        assert!(
            trou["label"].as_str().unwrap_or("").starts_with(NEGATIVE_SPACE_LABEL),
            "le repère est NOMMÉ : {trou}"
        );
        // L'entrée elle-même retrouve PLUS de matière que le trou : le contraste est un passage, pas une perte.
        let stems_m9 = stems(&score, 9, "deckA");
        assert!(
            stems_m9.contains(&"drums".to_string()) && stems_m9.contains(&"bass".to_string()),
            "M9 retrouve ses assises : {stems_m9:?}"
        );
        assert!(
            stems_m9.len() > stems_a.len(),
            "et plus de registres que le trou ({stems_m9:?} contre {stems_a:?})"
        );
        assert!(stems(&score, 9, "deckB").contains(&"vocals".to_string()), "et sa voix");
        // Idempotence : une seconde passe ne rajoute rien et ne déplace rien.
        let seconde = enforce_physical_laws(&mut score, &ctx("clash_risk"));
        let trous = score["timeline"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["label"].as_str().unwrap_or("").starts_with(NEGATIVE_SPACE_LABEL))
            .count();
        assert_eq!(trous, 1, "un seul contrepoint, jamais deux");
        assert_eq!(seconde, 0, "seconde passe sans aucune correction : la loi est un POINT FIXE");
    }

    /// ALC-427 §2 — hors `clash_risk`, aucun trou : le contraste appartient au verrou harmonique.
    #[test]
    fn alc427_does_not_carve_anything_when_the_alert_is_compatible() {
        let timeline = serde_json::json!([
            { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.6 },
            { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
            { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
        ]);
        let mut score = serde_json::json!({
            "version": "1.0", "title": "t",
            "deckA": { "role": "instrumental" }, "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 1 },
            "timeline": timeline.clone()
        });
        enforce_physical_laws(&mut score, &ctx("compatible"));
        assert!(
            score["timeline"]
                .as_array()
                .unwrap()
                .iter()
                .all(|c| !c["label"].as_str().unwrap_or("").starts_with(NEGATIVE_SPACE_LABEL)),
            "en harmonie compatible, le socle ne se retire pas"
        );
    }

    /// ALC-427 §3 — les garde-fous : jamais deux trous collés, jamais dans la respiration finale, jamais
    /// avant M1.
    #[test]
    fn alc427_never_stacks_holes_nor_enters_the_final_breath() {
        // Deux entrées rapprochées : un SEUL contrepoint (deux trous collés n'en feraient qu'un).
        let mut rapprochees = serde_json::json!({
            "version": "1.0", "title": "t",
            "deckA": { "role": "instrumental" }, "deckB": { "role": "vocal", "entryBar": 9, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.6 },
                { "bar": 9,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                { "bar": 11, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut rapprochees, &ctx("clash_risk"));
        let nombre = rapprochees["timeline"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["label"].as_str().unwrap_or("").starts_with(NEGATIVE_SPACE_LABEL))
            .count();
        assert_eq!(nombre, 1, "deux entrées rapprochées : un seul contrepoint");

        // Une entrée dans les six mesures qui précèdent l'outro : on ne creuse pas la respiration finale.
        let mut final_breath = serde_json::json!({
            "version": "1.0", "title": "t",
            "deckA": { "role": "instrumental" }, "deckB": { "role": "vocal", "entryBar": 20, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.6 },
                { "bar": 20, "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                { "bar": 24, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut final_breath, &ctx("clash_risk"));
        assert!(
            !final_breath["timeline"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["label"].as_str().unwrap_or("").starts_with(NEGATIVE_SPACE_LABEL)),
            "à moins de {FINAL_BREATH_BARS} mesures de la fin, l'outro garde son socle seul"
        );

        // Une entrée sur M1 ou M2 : il n'y a pas d'avant à retirer.
        let mut tot = serde_json::json!({
            "version": "1.0", "title": "t",
            "deckA": { "role": "instrumental" }, "deckB": { "role": "vocal", "entryBar": 1, "sourceStartBar": 1 },
            "timeline": [
                { "bar": 1,  "deckA": ["drums","bass","other"], "deckB": ["vocals"], "crossfader": 0.6 },
                { "bar": 25, "deckA": ["drums","bass","other"], "deckB": [], "crossfader": 0.8 }
            ]
        });
        enforce_physical_laws(&mut tot, &ctx("clash_risk"));
        assert!(
            !tot["timeline"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["label"].as_str().unwrap_or("").starts_with(NEGATIVE_SPACE_LABEL)),
            "une entrée sur M1 n'a pas d'avant : aucun contrepoint avant M1 ({tot})"
        );
    }
}
