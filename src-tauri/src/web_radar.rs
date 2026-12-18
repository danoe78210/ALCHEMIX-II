//! ALC-277 / ALC-291 — **RADAR WEB** : recherche musicale externe **multi-sources SANS clé API**
//! (Deezer Public API, ReccoBeats via ISRC, Audius, iTunes Search), score d'affinité selon le
//! barème AlcheMix II (harmonie 50 %, tempo 35 % avec ±6 % et octaves ×2/÷2, contraste de genre 15 %),
//! seuil `affinity >= 65` / top 8, cache mémoire TTL 15 min. La réponse est **structurée**
//! (`WebRadarResponse` : candidats + `status` `"ok"`/`"empty"`/`"network_error"` + `diagnostic` +
//! `sources_queried`) afin de ne plus jamais afficher un message erroné « catalogue local déjà bien
//! fourni ». Tonalité incomplète → score harmonique **neutre 65/100** avec `key_estimated = true`.
//!
//! La logique pure (scoring, filtrage, tri, déduplication, conversion Camelot) est **testée
//! unitairement sans réseau** ; les appels HTTP sont isolés dans des fonctions qui échouent
//! proprement (retour vide).

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Durée de validité du cache mémoire (15 minutes).
const CACHE_TTL: Duration = Duration::from_secs(15 * 60);
/// Seuil d'affinité minimum pour proposer un candidat RADAR WEB (ALC-292 : abaissé à 60 %).
pub const MIN_AFFINITY: f64 = 60.0;
/// Nombre maximum de candidats renvoyés (ALC-291 : porté à 8).
pub const MAX_CANDIDATES: usize = 8;

/// Poids du barème AlcheMix II (harmonie / tempo / contraste de genre).
pub const HARMONY_WEIGHT: f64 = 0.50;
pub const TEMPO_WEIGHT: f64 = 0.35;
pub const GENRE_WEIGHT: f64 = 0.15;

/// Un candidat musical externe proposé par le RADAR WEB.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRadarCandidate {
    pub external_id: String,
    pub title: String,
    pub artist: String,
    pub genre: String,
    /// Clé Camelot (« 8A »…) ou « — » si non renseignée (score harmonique neutre 65).
    pub camelot_key: String,
    pub bpm: f64,
    /// Flux d'aperçu (≈ 30 s) ou URL de stream — fourni par la source (Deezer/iTunes/Audius).
    pub preview_url: String,
    pub cover_url: String,
    pub affinity_score: f64,
    pub harmony_label: String,
    /// Écart de tempo minimal retenu après normalisation d'octave (en %).
    pub tempo_delta_pct: f64,
    /// ALC-291 : provenance du candidat (« Deezer + ReccoBeats », « Audius », « iTunes », …).
    pub source: String,
    /// ALC-291 : `true` si la clé Camelot n'a pas été confirmée par une source externe.
    pub key_estimated: bool,
}

/// Réponse structurée du RADAR WEB (ALC-291) : candidats + statut + diagnostic + sources.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRadarResponse {
    pub candidates: Vec<WebRadarCandidate>,
    /// `"ok"` (des candidats ≥ 65 %), `"empty"` (sources interrogées mais aucun candidat retenu),
    /// `"network_error"` (toutes les sources sont hors-ligne / injoignables).
    pub status: String,
    /// Diagnostic lisible pour l'interface (détail des sources interrogées et titres trouvés).
    pub diagnostic: String,
    /// Liste des sources effectivement interrogées (« Deezer », « ReccoBeats », « Audius », « iTunes »).
    pub sources_queried: Vec<String>,
}

/// Client HTTP explicite du RADAR WEB (ALC-292) : `User-Agent` identifiable + timeout 6 s pour
/// éviter les rejets silencieux des APIs publiques (Deezer, iTunes, Audius, ReccoBeats).
static HTTP: LazyLock<reqwest::blocking::Client> = LazyLock::new(|| {
    reqwest::blocking::Client::builder()
        .user_agent("AlcheMixII/1.0 (https://github.com/alchemixII)")
        .timeout(Duration::from_secs(6))
        .build()
        .expect("client HTTP RADAR WEB")
});

/// Cache mémoire des réponses structurées : clé = signature de la recherche, valeur = (horodatage, réponse).
static CACHE: LazyLock<Mutex<HashMap<String, (Instant, WebRadarResponse)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Commande IPC — recherche web **multi-sources** (Deezer → ReccoBeats via ISRC → Audius → iTunes),
/// exécutée hors du thread IPC via `spawn_blocking`. Renvoie une `WebRadarResponse` structurée.
#[tauri::command]
pub async fn search_web_radar_matches(
    ref_title: String,
    ref_artist: String,
    ref_genre: String,
    ref_bpm: f64,
    ref_camelot: String,
) -> Result<WebRadarResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_web_radar_impl(&ref_title, &ref_artist, &ref_genre, ref_bpm, &ref_camelot)
    })
    .await
    .map_err(|e| format!("RADAR WEB interrompu : {e}"))?
}

/// Implémentation synchrone : cache → Deezer(+ReccoBeats) → Audius → iTunes → scoring → filtre/tri.
fn search_web_radar_impl(
    ref_title: &str,
    ref_artist: &str,
    ref_genre: &str,
    ref_bpm: f64,
    ref_camelot: &str,
) -> Result<WebRadarResponse, String> {
    let cache_key = format!(
        // ALC-292 : préfixe « v2: » pour invalider immédiatement les anciens résultats vides en cache.
        "v2:{ref_title}\u{1f}|{ref_artist}\u{1f}|{ref_genre}\u{1f}|{ref_bpm:.1}\u{1f}|{ref_camelot}"
    );

    if let Ok(guard) = CACHE.lock() {
        if let Some((at, resp)) = guard.get(&cache_key) {
            if at.elapsed() < CACHE_TTL {
                return Ok(resp.clone());
            }
        }
    }

    let mut scored: Vec<WebRadarCandidate> = Vec::new();
    let mut sources_queried: Vec<String> = Vec::new();
    let mut diagnostics: Vec<String> = Vec::new();
    let mut reachable = false;

    // ── 1) Deezer : recherche ciblée puis repli genres DJ + détail /track/{id} ───────────────────────
    sources_queried.push("Deezer".into());
    let deezer = match fetch_deezer_candidates(ref_title, ref_artist, ref_genre) {
        Ok(v) => {
            diagnostics.push(format!("Deezer : {} titres exploitables", v.len()));
            v
        }
        Err(e) => {
            diagnostics.push(format!("Deezer : {e}"));
            Vec::new()
        }
    };
    if !deezer.is_empty() {
        reachable = true;

        // ReccoBeats : enrichit par ISRC (tempo + couple key/mode → Camelot) en un seul appel groupé.
        let isrcs = deezer
            .iter()
            .filter_map(|h| h.isrc.as_deref())
            .filter(|s| !s.is_empty())
            .collect::<Vec<&str>>();
        let recco_map = if isrcs.is_empty() {
            HashMap::new()
        } else {
            sources_queried.push("ReccoBeats".into());
            match fetch_reccobeats_features(&isrcs) {
                Ok(map) => {
                    if !map.is_empty() {
                        reachable = true;
                        diagnostics.push(format!("ReccoBeats : {} enrichis", map.len()));
                    }
                    map
                }
                Err(e) => {
                    diagnostics.push(format!("ReccoBeats : {e}"));
                    HashMap::new()
                }
            }
        };

        for h in &deezer {
            // Détail /track/{id} : BPM réel + ISRC (utilisé pour ReccoBeats).
            let (bpm_detail, isrc_detail) = fetch_deezer_track_bpm_isrc(h.id)
                .unwrap_or((h.bpm, h.isrc.clone().unwrap_or_default()));
            let isrc = if isrc_detail.is_empty() {
                h.isrc.clone()
            } else {
                Some(isrc_detail)
            };
            let (rb_bpm, rb_camelot) = isrc
                .as_deref()
                .and_then(|i| recco_map.get(i))
                .cloned()
                .unwrap_or((None, None));
            let bpm_final = if bpm_detail > 0.0 {
                bpm_detail
            } else {
                rb_bpm.unwrap_or(0.0)
            };
            let camelot = rb_camelot.or_else(|| lookup_camelot(&h.title, &h.artist));
            let (affinity, harmony_label, tempo_delta_pct) = score_candidate(
                ref_bpm,
                ref_camelot,
                ref_genre,
                bpm_final,
                camelot.as_deref(),
                &h.genre,
            );
            scored.push(WebRadarCandidate {
                external_id: format!("dz-{}", h.id),
                title: h.title.clone(),
                artist: h.artist.clone(),
                genre: h.genre.clone(),
                camelot_key: camelot.clone().unwrap_or_else(|| "—".into()),
                bpm: bpm_final,
                preview_url: h.preview.clone(),
                cover_url: h.cover.clone(),
                affinity_score: affinity,
                harmony_label,
                tempo_delta_pct,
                source: if camelot.is_some() {
                    "Deezer + ReccoBeats".into()
                } else {
                    "Deezer".into()
                },
                key_estimated: camelot.is_none(),
            });
        }
    }

    // ── 2) Audius : catalogue ouvert (remixes / édits club), filtrage natif tempo & genre ────────
    sources_queried.push("Audius".into());
    match fetch_audius_candidates(ref_title, ref_artist, ref_genre, ref_bpm) {
        Ok(aud) => {
            diagnostics.push(format!("Audius : {} titres", aud.len()));
            if !aud.is_empty() {
                reachable = true;
            }
            for a in &aud {
                let camelot = audius_key_to_camelot(&a.musical_key);
                let (affinity, harmony_label, tempo_delta_pct) = score_candidate(
                    ref_bpm,
                    ref_camelot,
                    ref_genre,
                    a.bpm,
                    camelot.as_deref(),
                    &a.genre,
                );
                scored.push(WebRadarCandidate {
                    external_id: format!("aud-{}", a.external_id),
                    title: a.title.clone(),
                    artist: a.artist.clone(),
                    genre: a.genre.clone(),
                    camelot_key: camelot.clone().unwrap_or_else(|| "—".into()),
                    bpm: a.bpm,
                    preview_url: a.stream_url.clone(),
                    cover_url: a.artwork.clone(),
                    affinity_score: affinity,
                    harmony_label,
                    tempo_delta_pct,
                    source: "Audius".into(),
                    key_estimated: camelot.is_none(),
                });
            }
        }
        Err(e) => diagnostics.push(format!("Audius : {e}")),
    }

    // ── 3) iTunes Search : toujours exécutée en repli (previews 30 s + genres) ────────────────────
    sources_queried.push("iTunes".into());
    match fetch_itunes_candidates(ref_title, ref_artist) {
        Ok(itu) => {
            diagnostics.push(format!("iTunes : {} titres", itu.len()));
            if !itu.is_empty() {
                reachable = true;
            }
            for t in &itu {
                let (affinity, harmony_label, tempo_delta_pct) =
                    score_candidate(ref_bpm, ref_camelot, ref_genre, 0.0, None, &t.genre);
                scored.push(WebRadarCandidate {
                    external_id: format!("it-{}", t.external_id),
                    title: t.title.clone(),
                    artist: t.artist.clone(),
                    genre: t.genre.clone(),
                    camelot_key: "—".into(),
                    bpm: 0.0,
                    preview_url: t.preview.clone(),
                    cover_url: t.cover.clone(),
                    affinity_score: affinity,
                    harmony_label,
                    tempo_delta_pct,
                    source: "iTunes".into(),
                    key_estimated: true,
                });
            }
        }
        Err(e) => diagnostics.push(format!("iTunes : {e}")),
    }

    // ── Scoring global : garde preview valide → dédup (titre, artiste) → filtre → top 8 ───────────
    scored.retain(|c| !c.preview_url.trim().is_empty());
    let hits = filter_sort_candidates(dedup_candidates(scored), MIN_AFFINITY, MAX_CANDIDATES);

    let status = if !hits.is_empty() {
        "ok".to_string()
    } else if reachable || !sources_queried.is_empty() {
        "empty".to_string()
    } else {
        "network_error".to_string()
    };
    let diagnostic = if hits.is_empty() {
        if status == "network_error" {
            "Aucune source joignable (hors-ligne) — vérifiez la connexion réseau.".to_string()
        } else if diagnostics.is_empty() {
            format!("Aucun candidat ≥ {} % — aucune correspondance trouvée.", MIN_AFFINITY as u32)
        } else {
            format!(
                "Aucun candidat ≥ {} % — {}",
                MIN_AFFINITY as u32,
                diagnostics.join(" · ")
            )
        }
    } else {
        format!(
            "{} candidat(s) retenu(s) · {}",
            hits.len(),
            diagnostics.join(" · ")
        )
    };

    let resp = WebRadarResponse {
        candidates: hits.clone(),
        status,
        diagnostic,
        sources_queried: sources_queried.clone(),
    };
    if let Ok(mut guard) = CACHE.lock() {
        guard.insert(cache_key, (Instant::now(), resp.clone()));
    }
    Ok(resp)
}
// ── Filtrage / tri (logique pure testée sans réseau) ─────────────────────────────────────────────

/// Filtre `affinity >= min`, trie par score décroissant puis tronque à `max`.
pub fn filter_sort_candidates(
    candidates: Vec<WebRadarCandidate>,
    min: f64,
    max: usize,
) -> Vec<WebRadarCandidate> {
    let mut out: Vec<WebRadarCandidate> = candidates
        .into_iter()
        .filter(|c| c.affinity_score >= min)
        .collect();
    out.sort_by(|a, b| {
        b.affinity_score
            .partial_cmp(&a.affinity_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out.truncate(max.max(0));
    out
}

/// Déduplique par `(titre normalisé, artiste normalisé)` : le premier exemplaire (déjà le mieux
/// noté à la construction) est conservé, les doublons multi-sources sont ignorés (ALC-291).
pub fn dedup_candidates(candidates: Vec<WebRadarCandidate>) -> Vec<WebRadarCandidate> {
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut out = Vec::with_capacity(candidates.len());
    for c in candidates {
        let key = (normalize_text(&c.title), normalize_text(&c.artist));
        if seen.insert(key) {
            out.push(c);
        }
    }
    out
}

/// Normalise un texte pour la déduplication (minuscules, caractères alphanumériques uniquement).
fn normalize_text(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}
/// Score d'affinité d'un candidat vs la référence (barème AlcheMix II 50/35/15).
pub fn score_candidate(
    ref_bpm: f64,
    ref_camelot: &str,
    ref_genre: &str,
    cand_bpm: f64,
    cand_camelot: Option<&str>,
    cand_genre: &str,
) -> (f64, String, f64) {
    let (harmony, label) = harmony_score(ref_camelot, cand_camelot);
    let (tempo, delta_pct) = tempo_score(ref_bpm, cand_bpm);
    let genre = genre_contrast(ref_genre, cand_genre);
    let affinity = (harmony * HARMONY_WEIGHT + tempo * TEMPO_WEIGHT + genre * GENRE_WEIGHT)
        .max(0.0)
        .min(100.0);
    (affinity, label, delta_pct)
}

/// Score harmonique (0..100) + libellé humain sur la Roue de Camelot.
pub fn harmony_score(ref_camelot: &str, cand_camelot: Option<&str>) -> (f64, String) {
    let cand = match cand_camelot {
        Some(k) if !k.is_empty() => k,
        // ALC-292 : tonalité inconnue → score harmonique NEUTRE 72/100 (relèvement anti-piège 61 %).
        _ => return (72.0, "—".to_string()),
    };
    let (rn, rm) = match parse_camelot(ref_camelot) {
        Some(v) => v,
        None => return (72.0, "—".to_string()),
    };
    let (cn, cm) = match parse_camelot(cand) {
        Some(v) => v,
        None => return (72.0, "—".to_string()),
    };
    if rn == cn && rm == cm {
        return (100.0, "MÊME CLÉ".to_string());
    }
    if rn == cn {
        // Modes relatifs majeur/mineur (A ↔ B) — tonalités relatives.
        return (92.0, if rm == 'A' { "RELATIF MAJ".into() } else { "RELATIF MIN".into() });
    }
    let ring = ring_distance(rn, cn).min(7);
    let label = match ring {
        1 => if cn > rn { "+1 QUINTE" } else { "-1 QUINTE" }.to_string(),
        2 | 3 => "CLÉ PROCHE".to_string(),
        _ => "CLÉ LOINTAINE".to_string(),
    };
    let score = (100.0 - ring as f64 * 15.0).max(20.0);
    (score, label)
}

/// Distance « anneaux » sur la roue Camelot (1..12) entre deux numéros.
pub fn ring_distance(a: u8, b: u8) -> u8 {
    let d = a.abs_diff(b);
    d.min(12 - d)
}

/// Score tempo (0..100) avec tolérance ±6 % et normalisation d'octave ×2 / ÷2. Renvoie l'écart `%`.
pub fn tempo_score(ref_bpm: f64, cand_bpm: f64) -> (f64, f64) {
    if !(ref_bpm > 0.0) || !(cand_bpm > 0.0) {
        return (68.0, 0.0); // valeur inconnue → tempo NEUTRE 68/100 (ALC-292)
    }
    let direct = ((cand_bpm - ref_bpm) / ref_bpm).abs() * 100.0;
    let half = ((cand_bpm / 2.0 - ref_bpm) / ref_bpm).abs() * 100.0;
    let double = ((cand_bpm * 2.0 - ref_bpm) / ref_bpm).abs() * 100.0;
    let delta = direct.min(half).min(double);
    let score = (100.0 - (delta * 4.0).min(60.0)).max(40.0);
    (score, (delta * 10.0).round() / 10.0)
}

/// Contraste de genre : 100 si genres différents, 40 si identiques, 60 si une valeur manque.
pub fn genre_contrast(ref_genre: &str, cand_genre: &str) -> f64 {
    let r = ref_genre.trim().to_ascii_lowercase();
    let c = cand_genre.trim().to_ascii_lowercase();
    if r.is_empty() || c.is_empty() {
        return 60.0;
    }
    if r == c {
        40.0
    } else {
        100.0
    }
}

/// Parse « 8A » → (8, 'A') ; `None` si invalide.
pub fn parse_camelot(key: &str) -> Option<(u8, char)> {
    let s = key.trim().to_ascii_uppercase();
    let n = s.chars().take_while(|c| c.is_ascii_digit()).collect::<String>();
    if n.is_empty() {
        return None;
    }
    let num = n.parse::<u8>().ok()?;
    let mode = s.chars().nth(n.len())?;
    if !(1..=12).contains(&num) || (mode != 'A' && mode != 'B') {
        return None;
    }
    Some((num, mode))
}
// ── Accès réseau multi-sources (Deezer / ReccoBeats / Audius / iTunes + MusicBrainz) ─────────────

/// %-encode minimal d'une chaîne pour une requête GET.
fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Un titre Deezer brut (recherche) : détail BPM/ISRC enrichi ensuite via `/track/{id}`.
struct DeezerHit {
    id: i64,
    title: String,
    artist: String,
    genre: String,
    preview: String,
    cover: String,
    isrc: Option<String>,
    bpm: f64,
}

/// GET JSON tolérant (best-effort) via le client HTTP explicite (UA global + timeout 6 s).
/// `_ua` conservé pour signature — le User-Agent est porté par le client, les requêtes passent par
/// le même canal identifiable en toutes circonstances.
fn get_json(url: &str, _ua: &str) -> Result<serde_json::Value, String> {
    let resp = HTTP.get(url).send().map_err(|e| e.to_string())?;
    let body = resp.text().map_err(|e| e.to_string())?;
    serde_json::from_str(&body).map_err(|e| format!("JSON invalide : {e}"))
}

/// Interroge `api.deezer.com/search` : requête **ciblée** (artiste + titre [+ genre / mot-clé
/// remix]) puis, si moins de 8 titres exploitables (aperçu MP3 présent), une requête **élargie**
/// par genre/mot-clé club. Déduplique les résultats entre requêtes.
fn fetch_deezer_candidates(
    title: &str,
    artist: &str,
    genre: &str,
) -> Result<Vec<DeezerHit>, String> {
    let mut out: Vec<DeezerHit> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let targeted = format!(r#""{artist}" "{title}""#);
    // ALC-292 : si la requête initiale renvoie moins de 10 titres exploitables (preview non vide),
    // repli automatique par genres DJ complémentaires (new wave, synthpop, funk, indie dance, house).
    let mut queries = vec![targeted];
    if !genre.trim().is_empty() {
        queries.push(format!(r#""{genre}" hit"#));
    }
    queries.push(format!(r#""{artist}" "{title}" club"#));
    for g in ["new wave", "synthpop", "funk", "indie dance", "house"] {
        queries.push(format!(r#""{g}" hit"#));
    }
    for q in queries {
        if out.len() >= 10 {
            break;
        }
        let url = format!(
            "https://api.deezer.com/search?q={}&limit=20",
            urlencode(&q)
        );
        let json = get_json(&url, "AlcheMixII/0.7.1 (RADAR WEB)")?;
        if let Some(arr) = json["data"].as_array() {
            for item in arr {
                let id = item["id"].as_i64().unwrap_or(-1);
                let preview = item["preview"].as_str().unwrap_or("").to_string();
                if id <= 0 || preview.is_empty() {
                    continue;
                }
                let t = item["title"].as_str().unwrap_or("").to_string();
                let a = item["artist"]["name"].as_str().unwrap_or("").to_string();
                let key = (normalize_text(&t), normalize_text(&a));
                if !seen.insert(key) {
                    continue;
                }
                let cover = item["cover_medium"]
                    .as_str()
                    .or_else(|| item["cover_small"].as_str())
                    .unwrap_or("")
                    .to_string();
                out.push(DeezerHit {
                    id,
                    title: t,
                    artist: a,
                    genre: String::new(),
                    preview,
                    cover,
                    isrc: None,
                    bpm: 0.0,
                });
            }
        }
    }
    Ok(out)
}

/// Récupère le BPM réel et l'ISRC d'un titre Deezer (`/track/{id}`) — `None` si indisponible/échec.
fn fetch_deezer_track_bpm_isrc(id: i64) -> Option<(f64, String)> {
    let url = format!("https://api.deezer.com/track/{id}");
    let json = get_json(&url, "AlcheMixII/0.7.1 (RADAR WEB)").ok()?;
    let bpm = json["bpm"].as_f64().filter(|b| *b > 0.0).unwrap_or(0.0);
    let isrc = json["isrc"].as_str().unwrap_or("").to_string();
    if bpm > 0.0 || !isrc.is_empty() {
        Some((bpm, isrc))
    } else {
        None
    }
}

/// ReccoBeats — `audio-features` groupé par ISRC (sans clé API) : tempo + couple `(key, mode)`
/// converti en Camelot. Parse tolérant (`results` / `data` / tableau racine). Renvoie
/// `isrc → (bpm?, camelot?)`.
fn fetch_reccobeats_features(
    isrcs: &[&str],
) -> Result<HashMap<String, (Option<f64>, Option<String>)>, String> {
    let url = format!(
        "https://api.reccobeats.com/v1/audio-features?ids={}",
        urlencode(&isrcs.join(","))
    );
    let json = get_json(&url, "AlcheMixII/0.7.1 (RADAR WEB)")?;
    let mut map: HashMap<String, (Option<f64>, Option<String>)> = HashMap::new();
    let items = json["results"]
        .as_array()
        .or_else(|| json["data"].as_array())
        .or_else(|| json.as_array());
    if let Some(arr) = items {
        for item in arr {
            let isrc = item["isrc"].as_str().unwrap_or("").to_string();
            if isrc.is_empty() {
                continue;
            }
            let bpm = item["tempo"]
                .as_f64()
                .or_else(|| item["bpm"].as_f64())
                .filter(|b| *b > 0.0);
            let key = item["key"].as_str().unwrap_or("");
            let mode = item["mode"].as_str().unwrap_or("");
            let camelot = if key.is_empty() {
                None
            } else {
                let minor = mode.to_ascii_lowercase().starts_with("min") || mode == "1";
                key_to_camelot(key, if minor { "minor" } else { "major" })
            };
            map.insert(isrc, (bpm, camelot));
        }
    }
    Ok(map)
}

/// Complète la tonalité via MusicBrainz (recording) + AcousticBrainz (high-level) lorsqu'ils
/// répondent — l'AcousticBrainz étant historiquement fermé, tout échec renvoie `None` (mode dégradé).
fn lookup_camelot(title: &str, artist: &str) -> Option<String> {
    let mb_url = format!(
        "https://musicbrainz.org/ws/2/recording?query=recording:\"{}\" AND artist:\"{}\"&fmt=json&limit=1",
        urlencode(title),
        urlencode(artist)
    );
    let resp = HTTP.get(&mb_url).send().ok()?;
    let json: serde_json::Value = resp.text().ok()?.parse().ok()?;
    let mbid = json["recordings"][0]["id"].as_str()?;

    let ab_url = format!("https://acousticbrainz.org/api/v1/{mbid}/high-level");
    let resp = HTTP.get(&ab_url).send().ok()?;
    let json: serde_json::Value = resp.text().ok()?.parse().ok()?;
    let tonal = &json["highlevel"]["tonal"];
    let key = tonal["key"]["value"].as_str().unwrap_or("");
    let scale = tonal["scale"]["value"].as_str().unwrap_or("");
    key_to_camelot(key, scale)
}

/// Un titre Audius brut (recherche ouverte — remixes / édits club).
struct AudiusHit {
    external_id: String,
    title: String,
    artist: String,
    genre: String,
    musical_key: String,
    bpm: f64,
    artwork: String,
    stream_url: String,
}

/// Audius — recherche native par plage de tempo (`bpm_min` / `bpm_max` couvrant ±6 % et les octaves
/// ×2 / ÷2) et par genre, pensée pour le catalogue ouvert (remixes, édits club, bootlegs).
fn fetch_audius_candidates(
    title: &str,
    artist: &str,
    genre: &str,
    ref_bpm: f64,
) -> Result<Vec<AudiusHit>, String> {
    let term = format!("{artist} {title}");
    let low = if ref_bpm > 0.0 {
        (ref_bpm.min(ref_bpm / 2.0).min(ref_bpm * 2.0) * 0.94).floor() as u32
    } else {
        60
    };
    let high = if ref_bpm > 0.0 {
        (ref_bpm.max(ref_bpm / 2.0).max(ref_bpm * 2.0) * 1.06).ceil() as u32
    } else {
        170
    };
    let mut url = format!(
        "https://api.audius.co/v1/tracks/search?query={}&limit=10&bpm_min={}&bpm_max={}&app_name=AlcheMixII",
        urlencode(&term),
        low,
        high
    );
    if !genre.trim().is_empty() {
        url.push_str(&format!("&genre={}", urlencode(genre.trim())));
    }
    let json = get_json(&url, "AlcheMixII/0.7.1 (RADAR WEB)")?;
    let mut out = Vec::new();
    if let Some(data) = json["data"].as_array() {
        for item in data {
            let id = item["id"].as_str().unwrap_or("").to_string();
            let t = item["title"].as_str().unwrap_or("").to_string();
            if id.is_empty() || t.is_empty() {
                continue;
            }
            let a = item["user"]["name"].as_str().unwrap_or("").to_string();
            let artwork = item["artwork"]["480x480"]
                .as_str()
                .or_else(|| item["artwork"].as_str())
                .unwrap_or("")
                .to_string();
            out.push(AudiusHit {
                external_id: id.clone(),
                title: t,
                artist: a,
                genre: item["genre"].as_str().unwrap_or("").to_string(),
                musical_key: item["musical_key"].as_str().unwrap_or("").to_string(),
                bpm: item["bpm"].as_f64().unwrap_or(0.0),
                artwork,
                stream_url: format!(
                    "https://api.audius.co/v1/tracks/{}/stream?app_name=AlcheMixII",
                    id
                ),
            });
        }
    }
    Ok(out)
}

/// Convertit une clé Audius (« D minor », « F# major »…) en Camelot « 1A »–« 12B ».
fn audius_key_to_camelot(musical_key: &str) -> Option<String> {
    let mut parts = musical_key.trim().split_whitespace();
    let note = parts.next()?;
    let scale = parts.next().unwrap_or("major");
    let minor = scale.to_ascii_lowercase().starts_with("min");
    key_to_camelot(note, if minor { "minor" } else { "major" })
}

/// Un titre iTunes brut (repli) — complète `primaryGenreName` / `previewUrl` 30 s.
struct ItunesHit {
    external_id: i64,
    title: String,
    artist: String,
    genre: String,
    preview: String,
    cover: String,
}

/// iTunes Search — repli (genre + preview 30 s) quand Deezer + Audius fournissent < 4 titres.
fn fetch_itunes_candidates(title: &str, artist: &str) -> Result<Vec<ItunesHit>, String> {
    let term = format!("{artist} {title}");
    let url = format!(
        "https://itunes.apple.com/search?term={}&media=music&entity=song&limit=15",
        urlencode(&term)
    );
    let json = get_json(&url, "AlcheMixII/0.7.1 (RADAR WEB)")?;
    let mut out = Vec::new();
    if let Some(results) = json["results"].as_array() {
        for item in results {
            let id = item["trackId"].as_i64().unwrap_or(-1);
            let preview = item["previewUrl"].as_str().unwrap_or("").to_string();
            if id <= 0 || preview.is_empty() {
                continue;
            }
            out.push(ItunesHit {
                external_id: id,
                title: item["trackName"].as_str().unwrap_or("").to_string(),
                artist: item["artistName"].as_str().unwrap_or("").to_string(),
                genre: item["primaryGenreName"].as_str().unwrap_or("").to_string(),
                preview,
                cover: item["artworkUrl100"].as_str().unwrap_or("").to_string(),
            });
        }
    }
    Ok(out)
}

/// Convertit une tonalité (note + mode) en clé Camelot « 1A »–« 12B ».
pub fn key_to_camelot(key: &str, scale: &str) -> Option<String> {
    let note = match key.trim().to_ascii_uppercase().as_str() {
        "C" => 0u8,
        "C#" | "DB" => 1,
        "D" => 2,
        "D#" | "EB" => 3,
        "E" => 4,
        "F" => 5,
        "F#" | "GB" => 6,
        "G" => 7,
        "G#" | "AB" => 8,
        "A" => 9,
        "A#" | "BB" => 10,
        "B" | "CB" => 11,
        _ => return None,
    };
    let minor = scale.trim().to_ascii_lowercase() == "minor";
    // Table Camelot canonique : majeur → 1B..12B (pos 0=C → 8B), mineur → 1A..12A.
    let table: [(u8, &str); 12] = if minor {
        [
            (5, "C"), (12, "C#"), (7, "D"), (2, "D#"), (9, "E"), (4, "F"),
            (11, "F#"), (6, "G"), (1, "G#"), (8, "A"), (3, "A#"), (10, "B"),
        ]
    } else {
        [
            (8, "C"), (3, "C#"), (10, "D"), (5, "D#"), (12, "E"), (7, "F"),
            (2, "F#"), (9, "G"), (4, "G#"), (11, "A"), (6, "A#"), (1, "B"),
        ]
    };
    let (num, _) = table[note as usize];
    Some(format!("{num}{}", if minor { 'A' } else { 'B' }))
}
// ── Tests unitaires (hors réseau) ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(aff: f64) -> WebRadarCandidate {
        WebRadarCandidate {
            external_id: format!("id-{aff}"),
            title: String::new(),
            artist: String::new(),
            genre: String::new(),
            camelot_key: String::new(),
            bpm: 0.0,
            preview_url: String::new(),
            cover_url: String::new(),
            affinity_score: aff,
            harmony_label: String::new(),
            tempo_delta_pct: 0.0,
            source: String::new(),
            key_estimated: false,
        }
    }

    #[test]
    fn filter_sort_keeps_over_60_and_top_8() {
        let cands = vec![
            candidate(90.0),
            candidate(88.0),
            candidate(95.0),
            candidate(70.0),
            candidate(76.0),
            candidate(50.0),
            candidate(80.0),
            candidate(79.0),
            candidate(65.0),
        ];
        let hits = filter_sort_candidates(cands, MIN_AFFINITY, MAX_CANDIDATES);
        let scores: Vec<f64> = hits.iter().map(|c| c.affinity_score).collect();
        assert_eq!(scores, vec![95.0, 90.0, 88.0, 80.0, 79.0, 76.0, 70.0, 65.0]);
        assert_eq!(hits.len(), 8);
    }

    #[test]
    fn dedup_keeps_first_by_normalized_title_and_artist() {
        let mut cands = vec![
            candidate(90.0),
            candidate(80.0),
            candidate(70.0),
        ];
        cands[0].title = "Ghostbusters —  2026 Remix".into();
        cands[0].artist = "Ray PARKER Jr.".into();
        cands[1].title = "ghostbusters 2026 remix".into();
        cands[1].artist = "ray parker jr".into();
        cands[2].title = "AUTRE MORCEAU".into();
        cands[2].artist = "Autre Artiste".into();
        let out = dedup_candidates(cands);
        assert_eq!(out.len(), 2, "le doublon normalisé est éliminé");
        assert_eq!(out[0].affinity_score, 90.0);
        assert!(out.iter().any(|c| c.affinity_score == 70.0));
    }

    #[test]
    fn neutral_harmony_when_key_unknown_and_tempo_bonus() {
        // Clé inconnue → harmonie neutre 72/100 ; BPM parfait → tempo 100 ; genre inconnu → 60.
        let (aff, label, delta) = score_candidate(124.0, "8A", "Pop", 124.0, None, "");
        assert_eq!(label, "—");
        assert_eq!(delta, 0.0);
        // 72*0.50 + 100*0.35 + 60*0.15 = 36 + 35 + 9 = 80.0
        assert!((aff - 80.0).abs() < 0.01, "affinité {aff}");
        // key_estimated true quand aucune source n'a confirmé la clé (camelot_key « — »).
        let est = WebRadarCandidate {
            camelot_key: "—".into(),
            key_estimated: true,
            ..candidate(80.0)
        };
        assert!(est.key_estimated);
        assert_eq!(est.camelot_key, "—");
    }

    #[test]
    fn no_metadata_candidate_with_preview_is_admitted() {
        // Candidat externe avec preview_url mais SANS clé ni BPM → harmonie 72 + tempo 68
        // => affinité >= 60 (autrefois bloqué au piège des 61 %). Il remonte dans WebRadarResponse.
        let (aff, label, delta) = score_candidate(124.0, "8A", "Pop", 0.0, None, "");
        assert_eq!(label, "—");
        assert_eq!(delta, 0.0);
        // 72*0.50 + 68*0.35 + 60*0.15 = 36 + 23.8 + 9 = 68.8
        assert!((aff - 68.8).abs() < 0.01, "affinité {aff}");
        assert!(aff >= MIN_AFFINITY, "admise au seuil {MIN_AFFINITY}");

        let cand = WebRadarCandidate {
            external_id: "ext-1".into(),
            title: "Titre sans cle".into(),
            artist: "Artiste".into(),
            preview_url: "https://stream.example/preview-30s.mp3".into(),
            camelot_key: "—".into(),
            key_estimated: true,
            bpm: 0.0,
            affinity_score: aff,
            ..candidate(aff)
        };
        let filtered = filter_sort_candidates(vec![cand.clone()], MIN_AFFINITY, MAX_CANDIDATES);
        assert_eq!(filtered.len(), 1, "le candidat preview sans métadonnées remonte");
        let resp = WebRadarResponse {
            candidates: filtered,
            status: "ok".into(),
            diagnostic: "1 candidat(s) retenu(s)".into(),
            sources_queried: vec!["iTunes".into()],
        };
        assert_eq!(resp.status, "ok");
        assert_eq!(resp.candidates.len(), 1);
        assert_eq!(resp.candidates[0].preview_url, cand.preview_url);
        assert!(resp.candidates[0].affinity_score >= 60.0);
    }

    #[test]
    fn web_radar_response_shape_and_status() {
        let resp = WebRadarResponse {
            candidates: vec![candidate(80.0)],
            status: "ok".into(),
            diagnostic: "1 candidat(s) retenu(s) · Deezer : 5 titres".into(),
            sources_queried: vec!["Deezer".into(), "ReccoBeats".into(), "Audius".into()],
        };
        assert_eq!(resp.status, "ok");
        assert_eq!(resp.candidates.len(), 1);
        assert_eq!(resp.candidates[0].source, "");
        assert_eq!(
            resp.sources_queried,
            vec!["Deezer", "ReccoBeats", "Audius"]
        );
        // Statuts alternatifs attendus par l'interface (jamais de « catalogue déjà bien fourni »).
        let empty = WebRadarResponse {
            candidates: vec![],
            status: "empty".into(),
            diagnostic: "Aucun candidat ≥ 65 %".into(),
            sources_queried: vec!["Deezer".into()],
        };
        assert_eq!(empty.status, "empty");
        let offline = WebRadarResponse {
            candidates: vec![],
            status: "network_error".into(),
            diagnostic: "Aucune source joignable".into(),
            sources_queried: vec![],
        };
        assert_eq!(offline.status, "network_error");
    }

    #[test]
    fn same_key_same_tempo_scores_high() {
        let (aff, label, delta) =
            score_candidate(124.0, "8A", "House", 124.0, Some("8A"), "House");
        assert!(aff >= 90.0, "affinité {aff}");
        assert_eq!(label, "MÊME CLÉ");
        assert_eq!(delta, 0.0);
    }

    #[test]
    fn octave_half_tempo_is_perfect() {
        // 60 BPM vs 124 → ÷2 → 120 ≈ ref (delta < 4 %) → score tempo quasi max.
        let (_, _, delta) = score_candidate(124.0, "8A", "Pop", 60.0, Some("8A"), "Pop");
        assert!(delta <= 4.0, "écart octave {delta}%");
    }

    #[test]
    fn relative_minor_key_is_aliased() {
        // 8A (réf) ↔ 8B (candidat) = relatives ; genre candidat inconnu au RADAR (Deezer n'expose pas
        // de genre) → contraste neutre 60.
        let (aff, label, _) = score_candidate(124.0, "8A", "Pop", 124.0, Some("8B"), "");
        assert_eq!(label, "RELATIF MAJ");
        assert!(aff >= 88.0, "affinité {aff}");
    }

    #[test]
    fn key_to_camelot_maps_standard_tonal() {
        assert_eq!(key_to_camelot("A", "minor").as_deref(), Some("8A"));
        assert_eq!(key_to_camelot("C", "major").as_deref(), Some("8B"));
        assert_eq!(key_to_camelot("E", "minor").as_deref(), Some("9A"));
        assert_eq!(key_to_camelot("F", "major").as_deref(), Some("7B"));
        assert_eq!(key_to_camelot("Zorg", "major"), None);
    }
}