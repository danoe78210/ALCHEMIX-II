//! ALC-174 — Séparation IA locale des 4 Stems (HTDemucs / ONNX Runtime).
//!
//! 100 % local : modèle `htdemucs.onnx` (contraat `mix [1,2,segmentSamples]` onde brute planar
//! f32, sortie `sources [1,4,2,segmentSamples]` — STFT/iSTFT embarqués, opset 17) via `ort`.
//! Cache disque : `%LOCALAPPDATA%\AlcheMixII\stems\<sha256_du_fichier>\` (vocals/drums/bass/other.wav).

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

use ort::session::Session;
use ort::value::Tensor;
use sha2::{Digest, Sha256};

use crate::commands::StemPaths;
use crate::error::Error;

/// Fréquence de sortie normalisée (HTDemucs = 44,1 kHz).
const OUTPUT_RATE: u32 = 44_100;
/// Longueur de segment du modèle (repli). Confirmé par le gate : reshape [1,4,-1,343980]
/// → `smank/htdemucs-onnx` = **343 980** échantillons (7,8 s @44,1 kHz).
const SEGMENT: usize = 343_980;
/// Recouvrement des fenêtres glissantes (ALC-184-3 : 50 % → hop 50 %, Hann symétrique COLA) —
/// un chevauchement plus dense affine les masques de séparation sur les mix denses.
const HOP_RATIO: f32 = 0.50;

fn onx(e: impl std::fmt::Display) -> Error {
    Error::OnnxInference(e.to_string())
}

fn cache_root() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into());
    // ALC-175 : "stems-v2" invalide les caches ALC-174 étiquetés (mapping inversé) →
    // un recalcul propre avec le mapping canonique est forcé une fois pour chaque source.
    // ALC-179 : "stems-v3" invalide les caches v2 dont les WAV étaient TOUS silencieux
    // (garde overlap-add `w > 1e-3` vs wsum ~1e-5 → échantillons écrasés à 0.0).
    // ALC-180 : "stems-v4" invalide les caches v3 dont les WAV étaient sous-scalés ~0.26× car
    // `wsum` était accumulé DANS la boucle des stems (facteur 4) → division par 4 → quasi mutisme.
    // ALC-181 : "stems-v5" invalide les caches v4 dont l'en-tête WAV est invalide
    // (bitsPerSample=2 au lieu de 16 dans le chunk `fmt `) → les lecteurs honnorant l'en-tête
    // décodaient du PCM16 comme du 2-bit → bourdonnement/grondement saturé à pleine échelle.
    // ALC-184-3 : "stems-v6" invalide les caches v5 — overlap 50 % + Wiener soft-mask vocals
    // → régénération automatique des stems anti-bleed (Spaceman : guitares saturées/cymbales).
    // ALC-185-1 : "stems-v7" invalide les caches v6 — Wiener K(f) par bande + gate d'activité
    // vocale doux (intros sans chant) → régénération automatique (Bon Jovi - Livin' On A Prayer).
    Path::new(&base).join("AlcheMixII").join("stems-v7")
}
fn model_path() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into());
    Path::new(&base).join("AlcheMixII").join("models").join("htdemucs.onnx")
}
fn stems_dir_for_sha(sha: &str) -> PathBuf {
    cache_root().join(sha)
}

fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}
fn sha256_hex_file(path: &str) -> Result<String, Error> {
    let data = std::fs::read(path)?;
    Ok(sha256_hex(&data))
}

/// Session ONNX globale (chargée une seule fois) sous `Mutex<Option<Session>>` :
/// `Session::run(&mut self)` exige un accès mutable, satisfait sans recharger le modèle 304 Mo.
static SESSION: OnceLock<Mutex<Option<Session>>> = OnceLock::new();

fn build_session() -> Result<Session, Error> {
    let p = model_path();
    if !p.exists() {
        return Err(Error::OnnxInference("modèle htdemucs.onnx absent — téléchargement requis".into()));
    }
    let env = ort::init().with_name("alchemix-stems").build().map_err(onx)?;
    Session::builder(&env).map_err(onx)?.commit_from_file(&p).map_err(onx)
}

fn session_guard() -> Result<MutexGuard<'static, Option<Session>>, Error> {
    let m = SESSION.get_or_init(|| Mutex::new(None));
    let mut g = m.lock().map_err(|_| Error::OnnxInference("verrou session stems".into()))?;
    if g.is_none() {
        *g = Some(build_session()?);
    }
    Ok(g)
}

/// Longueur de segment effective : récupérée dynamiquement si possible (repli `SEGMENT`).
fn effective_segment(_sess: &Session) -> usize {
    // session.inputs() permet de lire la shape d'entrée (segmentSamples). On s'appuie sur le
    // repli constant tant que l'export htdemucs fixe cette dimension.
    SEGMENT
}

/// Vrai si les 4 WAV du cache existent et sont non vides.
fn cached_stem_paths(cache: &Path, source: &str) -> Option<StemPaths> {
    let mut paths = Vec::with_capacity(4);
    for n in ["vocals", "drums", "bass", "other"] {
        let p = cache.join(format!("{n}.wav"));
        if p.exists() && p.metadata().map(|m| m.len()).unwrap_or(0) > 44 {
            paths.push(p.to_string_lossy().into_owned());
        } else {
            return None;
        }
    }
    Some(StemPaths {
        source_path: source.to_string(),
        vocals: paths[0].clone(),
        drums: paths[1].clone(),
        bass: paths[2].clone(),
        other: paths[3].clone(),
        model_version: "htdemucs-4s-onnx".into(),
        processing_time_ms: 0,
    })
}

/// Retourne instantanément les stems déjà calculés (cache) pour un fichier, sinon `None`.
#[tauri::command]
pub fn check_cached_stems(path: String) -> Option<StemPaths> {
    let p = path.trim();
    if p.is_empty() {
        return None;
    }
    let Ok(sha) = sha256_hex_file(p) else {
        return None;
    };
    cached_stem_paths(&stems_dir_for_sha(&sha), p)
}

/// ALC-242 / ALC-243-1 : télémétrie HTDemucs d'un morceau (BPM sur drums, clé Camelot other+bass…).
/// ASYNC + spawn_blocking : le calcul (décodage des 4 WAV + FFT) ne doit JAMAIS bloquer le thread IPC
/// (cause racine du gel ÉTAPE 4/5 du pipeline AUTO-MASHUP quand `stems_meta.json` était absent).
#[tauri::command]
pub async fn stems_telemetry(
    path: String,
    reference_bpm: Option<f64>,
    force: Option<bool>,
) -> Option<crate::audio::StemsTelemetry> {
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || stems_meta_for_source(&path, reference_bpm, force))
        .await
        .ok()
        .flatten()
}

/// Assainit un préfixe de fichier pour Windows (interdit `< > : " / \ | ? *`, Ctrl, point).
/// ALC-177 : retourne toujours un nom non vide (repli `"stem"`).
fn sanitize_prefix(s: &str) -> String {
    let bad: &[char] = &['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
    let mut out: String = s
        .chars()
        .filter(|c| !bad.contains(c) && !c.is_control() && *c != '.')
        .collect();
    out = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let out = out.trim().to_string();
    if out.is_empty() {
        "stem".into()
    } else {
        out
    }
}

/// Copie les 4 WAV stems du cache vers un dossier utilisateur, renommés `<préfixe> - <stem>.wav`.
/// ALC-177 : renvoie la liste des 4 chemins exportés, ou une erreur explicite si le cache
/// (séparation) n'existe pas encore pour `file_path`.
#[tauri::command]
pub fn export_stems_to_folder(
    file_path: String,
    dest_dir: String,
    track_prefix: Option<String>,
) -> Result<Vec<String>, Error> {
    let p = file_path.trim();
    if p.is_empty() {
        return Err(Error::InvalidInput("chemin source vide".into()));
    }
    let cache = stems_dir_for_sha(&sha256_hex_file(p)?);
    let stems = cached_stem_paths(&cache, p).ok_or_else(|| {
        Error::NotFound(
            "aucun cache stems pour ce fichier — séparez d'abord les 4 stems".into(),
        )
    })?;
    let dest = PathBuf::from(dest_dir);
    std::fs::create_dir_all(&dest)?;
    let prefix = match track_prefix {
        Some(s) if !s.trim().is_empty() => sanitize_prefix(&s),
        _ => "stem".to_string(),
    };
    let mut exported = Vec::with_capacity(4);
    for (name, src) in [
        ("vocals", &stems.vocals),
        ("drums", &stems.drums),
        ("bass", &stems.bass),
        ("other", &stems.other),
    ] {
        let target = dest.join(format!("{prefix} - {name}.wav"));
        std::fs::copy(src, &target)?;
        exported.push(target.to_string_lossy().into_owned());
    }
    Ok(exported)
}

// ── Passe 2a : décodage (symphonia), resampling 44,1 kHz, export WAV ──
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// ALC-242 : fichier de télémétrie HTDemucs (BPM sur drums, clé Camelot sur other+bass, …),
/// écrit à côté des 4 WAV du cache.
const STEMS_META_FILENAME: &str = "stems_meta.json";

/// ALC-242 : exécute `audio::analyze_stems_telemetry` sur les 4 WAV d'un dossier de cache et
/// persiste le résultat dans `stems_meta.json` (recalcul idempotent, n'écrase rien si présent).
/// ALC-243-2 : `reference_bpm` borne le BPM drums (rejet des sauts non-binaires ×1.25).
/// ALC-319 : le BPM d'un `stems_meta.json` est-il COHÉRENT avec la référence de la piste ?
///
/// Tolérance élargie à **±12 %** et à ses **octaves binaires** (×2 / ÷2) : un cache au double ou à la
/// moitié du tempo analysé reste la MÊME grille (à l'octave près) et n'a pas à être recalculé. Les
/// accrochages **non binaires** restent tous refusés — ×1,25 (163,4 vs 130,3, cache v1), ×0,80,
/// ×1,33 (croche pointée), ×4/3 tombent hors des trois bandes et déclenchent recalcul / écrasement.
pub(crate) fn stems_meta_bpm_is_coherent(cached: Option<f64>, reference_bpm: f64) -> bool {
    if !reference_bpm.is_finite() || reference_bpm <= 0.0 {
        return true; // aucune référence exploitable → on ne juge pas (validé au prochain run)
    }
    let Some(b) = cached else { return false }; // bpm absent → à (re)calculer
    if !b.is_finite() || b <= 0.0 {
        return false;
    }
    const TOL: f64 = 0.12;
    // ALC-319 : borne INCLUSIVE (±12 %) — l'epsilon neutralise l'arrondi flottant qui, sinon,
    // rejetait un cache pile à +12 % (ex. 145 → 162,4 : (162,4-145)/145 = 0,12000000000000004).
    [1.0_f64, 2.0, 0.5].iter().any(|&oct| {
        let target = reference_bpm * oct;
        ((b - target).abs() / target) <= TOL + 1e-9
    })
}

fn ensure_stems_meta(dir: &Path, reference_bpm: f64) -> Result<(), Error> {
    let meta_path = dir.join(STEMS_META_FILENAME);
    if meta_path.exists() {
        // ALC-244-1 : si le cache est déjà à la version de schéma courante → lecture seule ;
        // sinon (stems_meta.json v1, BPM ×1,25 / mix 0.30 bass) on purge et recalcule proprement.
        if let Ok(bytes) = std::fs::read(&meta_path) {
            if let Ok(tel) = serde_json::from_slice::<crate::audio::StemsTelemetry>(&bytes) {
                if tel.telemetry_version >= 2 {
                    // ALC-253-1/ALC-319 : toute lecture d un stems_meta.json existant (v2) contrôle la
                    // COHÉRENCE du bpm (±12 % vs référence ET ses octaves ×2/÷2) ET la présence d un
                    // downbeat percussif STRICTEMENT positif.
                    let coherent = stems_meta_bpm_is_coherent(tel.bpm, reference_bpm);
                    let downbeat_ok = tel
                        .first_downbeat_seconds
                        .map_or(false, |d| d.is_finite() && d > 0.0);
                    if coherent && downbeat_ok {
                        return Ok(()); // cache sain (bpm cohérent + downbeat présent)
                    }
                    if coherent {
                        // Downbeat absent ou nul (ex. cache antérieur) → purge + recalcul complet :
                        // les grilles de calage de phase A/B en dépendent (ALC-253-1).
                        let _ = std::fs::remove_file(&meta_path);
                    } else if downbeat_ok {
                        // BPM biaisé (×1,25 …) mais downbeat exploitable → écrasement léger du seul bpm.
                        let mut corrected = tel;
                        corrected.bpm = Some((reference_bpm * 10.0).round() / 10.0);
                        let cbytes = serde_json::to_vec(&corrected).map_err(|e| {
                            Error::InvalidInput(format!("Sérialisation stems_meta.json impossible : {e}"))
                        })?;
                        std::fs::write(&meta_path, cbytes).map_err(|e| {
                            Error::InvalidInput(format!("Écriture stems_meta.json impossible : {e}"))
                        })?;
                        eprintln!(
                            "[STEMS] cache stems_meta.json au BPM biaisé corrigé → {:.1} (référence)",
                            reference_bpm
                        );
                        return Ok(());
                    } else {
                        // BPM biaisé ET downbeat absent : rien d exploitable à conserver → recalcul.
                        let _ = std::fs::remove_file(&meta_path);
                    }
                }
            }
        }
        let _ = std::fs::remove_file(&meta_path);
    }
    let tel = crate::audio::analyze_stems_telemetry(
        &dir.join("drums.wav"),
        &dir.join("bass.wav"),
        &dir.join("other.wav"),
        &dir.join("vocals.wav"),
        reference_bpm,
    )?;
    let bytes = serde_json::to_vec(&tel).map_err(|e| {
        Error::InvalidInput(format!("Sérialisation stems_meta.json impossible : {e}"))
    })?;
    std::fs::write(&meta_path, bytes).map_err(|e| {
        Error::InvalidInput(format!("Écriture stems_meta.json impossible : {e}"))
    })?;
    Ok(())
}

/// ALC-242/243-1 : télémétrie HTDemucs d'un morceau (lecture / recalcul du `stems_meta.json`).
/// `force` = true : purge le fichier erroné (ex. BPM ×1,25) puis recalcule proprement.
pub(crate) fn stems_meta_for_source(
    source_path: &str,
    reference_bpm: Option<f64>,
    force: bool,
) -> Option<crate::audio::StemsTelemetry> {
    let p = source_path.trim();
    if p.is_empty() {
        return None;
    }
    let Ok(sha) = sha256_hex_file(p) else {
        return None;
    };
    let dir = stems_dir_for_sha(&sha);
    if !dir.join("drums.wav").exists() {
        return None;
    }
    if force {
        let _ = std::fs::remove_file(dir.join(STEMS_META_FILENAME));
    }
    // Référence BPM : fournie par le frontend, sinon recalculée via l'analyse complète de la piste
    // (coûteux, mais réservé au chemin « metadonnées absentes / force »).
    let reference = reference_bpm.unwrap_or_else(|| {
        crate::audio::analyze(Path::new(p))
            .map(|a| a.bpm)
            .unwrap_or(0.0)
    });
    if let Err(e) = ensure_stems_meta(&dir, reference) {
        eprintln!("[STEMS] télémétrie indisponible ({e})");
        return None;
    }
    let bytes = std::fs::read(dir.join(STEMS_META_FILENAME)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Décode un fichier en stéréo f32 (canaux L/R séparés) au taux natif.
pub(crate) fn decode_planar(path: &Path) -> Result<(Vec<f32>, Vec<f32>, u32), Error> {
    let file = std::fs::File::open(path)
        .map_err(|_| Error::NotFound(path.display().to_string()))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let mut hint = Hint::new();
    hint.with_extension(ext);
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|_| Error::InvalidInput(format!("Format audio illisible : {}", path.display())))?;
    let format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| Error::InvalidInput("Aucune piste audio".into()))?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|_| Error::InvalidInput("Codec non pris en charge".into()))?;
    let mut left = Vec::new();
    let mut right = Vec::new();
    let mut rate = OUTPUT_RATE;
    let mut source = format;
    loop {
        match source.next_packet() {
            Err(_) => break,
            Ok(pkt) => {
                let Ok(decoded) = decoder.decode(&pkt) else { continue };
                let spec = *decoded.spec();
                rate = spec.rate;
                let ch = spec.channels.count();
                let n = decoded.capacity() as u64;
                let mut sb = SampleBuffer::<f32>::new(n, spec);
                sb.copy_interleaved_ref(decoded);
                let s = sb.samples();
                for frame in s.chunks(ch as usize) {
                    let a = frame[0];
                    let b = if ch >= 2 { frame[1] } else { frame[0] };
                    left.push(a);
                    right.push(b);
                }
            }
        }
    }
    Ok((left, right, rate))
}

/// Resampling linéaire simple → 44,1 kHz.
fn resample_to_44100(l: &[f32], r: &[f32], src_rate: u32) -> (Vec<f32>, Vec<f32>) {
    if src_rate == 0 || src_rate == OUTPUT_RATE {
        return (l.to_vec(), r.to_vec());
    }
    let ratio = src_rate as f64 / OUTPUT_RATE as f64;
    let out = (l.len() as f64 * OUTPUT_RATE as f64 / src_rate as f64).round().max(1.0) as usize;
    let mut lo = Vec::with_capacity(out);
    let mut ro = Vec::with_capacity(out);
    for i in 0..out {
        let fx = i as f64 * ratio;
        let i0 = fx.floor() as usize;
        let i1 = (i0 + 1).min(l.len().saturating_sub(1));
        let t = (fx - i0 as f64) as f32;
        lo.push(l[i0] + (l[i1] - l[i0]) * t);
        ro.push(r[i0] + (r[i1] - r[i0]) * t);
    }
    (lo, ro)
}

/// Écrit un WAV 16-bit PCM stéréo (planar L/R → entrelacé).
fn write_wav_stereo_i16(path: &Path, l: &[f32], r: &[f32], rate: u32) -> Result<(), Error> {
    let n = l.len().min(r.len());
    if n == 0 {
        return Err(Error::InvalidInput("piste vide (0 échantillon)".into()));
    }
    let mut h = Vec::with_capacity(44);
    h.extend_from_slice(b"RIFF");
    h.extend_from_slice(&(36 + (n as u32 * 4)).to_le_bytes());
    h.extend_from_slice(b"WAVE");
    h.extend_from_slice(b"fmt ");
    h.extend_from_slice(&16u32.to_le_bytes());
    h.extend_from_slice(&1u16.to_le_bytes());
    h.extend_from_slice(&2u16.to_le_bytes());
    h.extend_from_slice(&rate.to_le_bytes());
    h.extend_from_slice(&(rate * 4).to_le_bytes());
    h.extend_from_slice(&4u16.to_le_bytes());
    // ALC-181 : bitsPerSample du chunk `fmt ` doit être 16 (PCM16). Avant : 2 (valeur de canaux !)
    // → en-tête WAV invalide (bits=2) → tout consommateur honnorant l'en-tête (WebAudio
    // decodeAudioData, lecteurs système, éditeurs) décodait le PCM16 comme du 2-bit →
    // bourdonnement/grondement saturé continu à pleine échelle sur les stems réels (voix inaudible).
    h.extend_from_slice(&16u16.to_le_bytes());
    h.extend_from_slice(b"data");
    h.extend_from_slice(&(n as u32 * 4).to_le_bytes());
    let mut buf = h;
    buf.reserve(44 + n * 4);
    for i in 0..n {
        let v = |x: f32| (x.clamp(-1.0, 1.0) * 32767.0) as i16;
        buf.extend_from_slice(&v(l[i]).to_le_bytes());
        buf.extend_from_slice(&v(r[i]).to_le_bytes());
    }
    std::fs::write(path, buf)?;
    Ok(())
}

// ── Passe 2b : inférence ONNX (fenêtre 344064), overlap-add Hann 25 %, + separate_stems ──

/// Offset mémoire (ordre C, output [1,4,2,seg]) de la source s, canal c (0=L,1=R), échantillon i.
/// ALC-176 : fonction pure testée — garantit qu'aucun mélange de stride ne copie la voix
/// (indice 3 canonique HTDemucs) dans les mauvais WAV.
fn tensor_offset(s: usize, c: usize, i: usize, seg: usize) -> usize {
    s * (2 * seg) + c * seg + i
}

/// Applique un gain stéréo plan (mute si 0.0). ALC-176 : testé — gain nul → sortie strictement nulle.
#[cfg_attr(not(test), allow(dead_code))]
fn apply_gain(samples: &mut [f32], gain: f32) {
    for x in samples.iter_mut() {
        *x *= gain;
    }
}

/// Exécute le modèle sur une fenêtre planar [1,2,seg] → 4 stems stéréo entrelacés (len 2×seg).
fn run_window(sess: &mut Session, l: &[f32], r: &[f32], seg: usize) -> Result<[Vec<f32>; 4], Error> {
    // ALC-180 : le modèle htdemucs.onnx accepte l'entrée brute et reconstruit déjà la somme
    // des 4 sources ≈ mix (~0.5 pour une entrée d'amplitude 0.5). Aucune normalisation par
    // segment requise — la distorsion venait UNIQUEMENT du wsum accumulé par stem (facteur 4×).
    let mut inp = Vec::with_capacity(2 * seg);
    inp.extend_from_slice(l); // canal L (planar)
    inp.extend_from_slice(r); // canal R
    let tensor = Tensor::<f32>::from_array(([1usize, 2, seg], inp)).map_err(onx)?;
    let outputs = sess.run(ort::inputs![tensor]).map_err(onx)?;
    // ALC-176 : inspection réelle de la shape du tenseur retourné (preuve runtime, une seule fois).
    let (shape, data) = outputs[0].try_extract_tensor::<f32>().map_err(onx)?;
    static SHAPE_LOG: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    if SHAPE_LOG.get().is_none() {
        let _ = SHAPE_LOG.set(());
        eprintln!("[stems] output tensor shape = {:?}", shape);
    }
    // data = [1,4,2,seg] ordre C ; stem s, canal c → tensor_offset(s, c, i, seg).
    let mut stems: [Vec<f32>; 4] = std::array::from_fn(|_| Vec::with_capacity(2 * seg));
    for s in 0..4 {
        for i in 0..seg {
            stems[s].push(data[tensor_offset(s, 0, i, seg)]); // L
            stems[s].push(data[tensor_offset(s, 1, i, seg)]); // R
        }
    }
    Ok(stems)
}

/// Sépare un signal planar et écrit 4 WAV dans `dir` (recouvrement 25 %, Hann normalisé).
/// ALC-409 : la progression passe par un simple rappel — le Mode Studio peut ainsi la REMAPPER
/// (HTDemucs sur `0.0..0.6`, affinage MDX-Net sur `0.6..1.0`) sans dupliquer la boucle d'inférence.
fn run_separation(l: &[f32], r: &[f32], dir: &Path, prog: Option<&dyn Fn(f32)>, reference_bpm: f64) -> Result<(), Error> {
    let seg = effective_segment(&session_guard()?.as_ref().unwrap()); // repli constant
    let total = l.len().min(r.len());
    let hop = (seg as f32 * HOP_RATIO) as usize;
    let n_win = if total <= seg { 1 } else { (total - seg + hop - 1) / hop + 1 };

    let mut acc_l: [Vec<f32>; 4] = std::array::from_fn(|_| vec![0.0; total]);
    let mut acc_r: [Vec<f32>; 4] = std::array::from_fn(|_| vec![0.0; total]);
    let mut wsum = vec![0.0f32; total];

    let mut guard = session_guard()?;
    let sess = guard.as_mut().expect("session ONNX");

    for w in 0..n_win {
        let start = w * hop;
        let mut inl = vec![0.0f32; seg];
        let mut inr = vec![0.0f32; seg];
        let mut hann = vec![0.0f32; seg];
        for i in 0..seg {
            let src = start + i;
            if src < total {
                inl[i] = l[src];
                inr[i] = r[src];
            }
            hann[i] =
                0.5 * (1.0 - ((2.0 * std::f64::consts::PI * i as f64) / (seg as f64 - 1.0)).cos()) as f32;
        }
        let norm = hann.iter().sum::<f32>().max(1e-6);
        let hann: Vec<f32> = hann.into_iter().map(|x| x / norm).collect();

        let stems = run_window(sess, &inl, &inr, seg)?;
        for s in 0..4 {
            for i in 0..seg {
                let out = start + i;
                if out >= total {
                    break;
                }
                acc_l[s][out] += stems[s][i * 2] * hann[i];
                acc_r[s][out] += stems[s][i * 2 + 1] * hann[i];
            }
        }
        // ALC-180 : wsum doit être accumulé UNE fois par échantillon — PAS une fois par stem.
        // (Avant : placé dans la boucle `for s in 0..4`, il était multiplié par 4 → chaque stem
        //  divisé par 4 → somme ~0.26× → quasi mutisme + dégradation i16 → « bruit » en écoute.)
        for i in 0..seg {
            let out = start + i;
            if out >= total {
                break;
            }
            wsum[out] += hann[i];
        }
        if let Some(cb) = prog {
            cb(((w + 1) as f32 / n_win as f32).min(1.0));
        }
    }

    std::fs::create_dir_all(dir)?;
    // Retrouve l'amplitude exacte par stem (ratio acc/wsum, garde overlap-add ~1e-9).
    let mut norm_l: [Vec<f32>; 4] = std::array::from_fn(|_| vec![0.0; total]);
    let mut norm_r: [Vec<f32>; 4] = std::array::from_fn(|_| vec![0.0; total]);
    for s in 0..4 {
        for i in 0..total {
            let scale = if wsum[i] > 1e-9 { 1.0 / wsum[i] } else { 0.0 };
            norm_l[s][i] = acc_l[s][i] * scale;
            norm_r[s][i] = acc_r[s][i] * scale;
        }
    }
    // ALC-184-3 : Wiener soft-mask des vocals contre le bleed de other+drums (cymbales/guitares).
    let od_l: Vec<f32> = norm_l[2].iter().zip(&norm_l[0]).map(|(a, b)| a + b).collect();
    let od_r: Vec<f32> = norm_r[2].iter().zip(&norm_r[0]).map(|(a, b)| a + b).collect();
    let (voc_l, voc_r) = wiener_soft_mask(&norm_l[3], &norm_r[3], &od_l, &od_r, OUTPUT_RATE);
    norm_l[3] = voc_l;
    norm_r[3] = voc_r;
    // ALC-185-1 : gate d'activité vocale doux vs instrumental (drums+bass+other) — nettoie les
    // intros / ponts sans chant (talk-box, nappes synthétiques) sans couper les attaques de mots.
    let inst_l: Vec<f32> = norm_l[0].iter().zip(&norm_l[1]).zip(&norm_l[2]).map(|((a, b), c)| a + b + c).collect();
    let inst_r: Vec<f32> = norm_r[0].iter().zip(&norm_r[1]).zip(&norm_r[2]).map(|((a, b), c)| a + b + c).collect();
    let (vg_l, vg_r) = apply_vocal_gate(&norm_l[3], &norm_r[3], &inst_l, &inst_r, OUTPUT_RATE);
    norm_l[3] = vg_l;
    norm_r[3] = vg_r;
    // ALC-175 : ordre HTDemucs canonique [0=drums, 1=bass, 2=other, 3=vocals] (mapping vérifié).
    for (s, name) in ["drums", "bass", "other", "vocals"].iter().enumerate() {
        write_wav_stereo_i16(&dir.join(format!("{name}.wav")), &norm_l[s], &norm_r[s], OUTPUT_RATE)?;
    }
    // ALC-242 : télémétrie HTDemucs (BPM sur drums, clé Camelot sur other+bass, densité vocale,
    // encombrement médium) écrite dans `stems_meta.json` — best-effort, n'empêche jamais l'extraction.
    let _ = ensure_stems_meta(&dir, reference_bpm);
    if let Some(cb) = prog {
        cb(1.0);
    }
    Ok(())
}

/// Sépare une piste en 4 stems (ONNX local) ; lit d'abord le cache, sinon infère puis met en cache.
#[tauri::command]
pub async fn separate_stems(path: String, on_progress: tauri::ipc::Channel<f32>) -> Result<StemPaths, Error> {
    let p = path.trim().to_string();
    if p.is_empty() {
        return Err(Error::InvalidInput("Chemin audio requis pour l'inférence ONNX".into()));
    }
    let sha = sha256_hex_file(&p)?;
    let dir = stems_dir_for_sha(&sha);
    if let Some(sp) = cached_stem_paths(&dir, &p) {
        // ALC-242/243-1 : relecture d'un cache sans stems_meta.json → calcul en spawn_blocking
        // (ne bloque JAMAIS le thread IPC — cause racine du gel ÉTAPE 4/5 du pipeline).
        let d = dir.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let reference = crate::audio::analyze(Path::new(&p))
                .map(|a| a.bpm)
                .unwrap_or(0.0);
            let _ = ensure_stems_meta(&d, reference);
        })
        .await;
        return Ok(sp);
    }
    let pl = p.clone();
    let dl = dir.clone();
    let res = tauri::async_runtime::spawn_blocking(move || -> Result<(), Error> {
        let (l0, r0, rate) = decode_planar(Path::new(&pl))?;
        let (l, r) = resample_to_44100(&l0, &r0, rate);
        // ALC-243-2 : BPM de référence = analyse du MIX complet (ex. 131,2/126,7) — borne le BPM drums.
        let reference_bpm = if l.is_empty() || l.len() != r.len() {
            0.0
        } else {
            let mono: Vec<f32> = l.iter().zip(&r).map(|(a, b)| (a + b) * 0.5).collect();
            crate::audio::bpm_of_mono(&mono)
        };
        let cb = |p: f32| {
            let _ = on_progress.send(p);
        };
        run_separation(&l, &r, &dl, Some(&cb), reference_bpm)
    })
    .await
    .map_err(|e| Error::OnnxInference(format!("tâche stems interrompue : {e}")))?;
    res?;
    cached_stem_paths(&dir, &p)
        .ok_or_else(|| Error::OnnxInference("échec de la séparation (aucun WAV)".into()))
}

// ── ALC-184-3 : Wiener soft-mask anti-bleed sur le stem vocals ────────────────────────────
// Structure STFT : n_fft = 2048, hop = 1024 (50 %), fenêtre de Hann symétrique (COLA).
const MASK_FFT: usize = 2048;
const MASK_HOP: usize = 1024;
/// Agressivité du Wiener : si `e_other+drums > K × e_vocals` dans une bande → forte atténuation.
const MASK_K: f64 = 2.0;
/// Ordre p du Wiener soft-mask (1 = doux).
const MASK_P: f64 = 1.0;
const MASK_EPS: f64 = 1e-10;

/// Coefficient de suppression K(f) du Wiener selon la bande (ALC-185-1) :
/// sub-grave < 120 Hz → 4.0 (élimine les résidus grosse caisse / basse dans `vocals`) ;
/// cœur des formants vocaux 300–4200 Hz → 1.5 (préserve chaleur & intelligibilité de la voix) ;
/// aigu cymbales crash / charlestons > 6500 Hz → 3.5 (réduit le bleed métallique des refrains rock).
fn wiener_k_at(freq_hz: f64) -> f64 {
    if freq_hz < 120.0 {
        4.0
    } else if (300.0..=4200.0).contains(&freq_hz) {
        1.5
    } else if freq_hz > 6500.0 {
        3.5
    } else {
        MASK_K // bande médiane / transition → 2.0
    }
}

/// Gain Wiener paramétré : gain = e_v^P / (e_v^P + K·e_od^P). ≈1 si la voix domine, <1 sinon.
/// e_v == e_od == 0 → 1 (un passage silencieux reste silencieux).
fn wiener_gain_k(e_v: f64, e_od: f64, k: f64) -> f64 {
    if e_v + e_od <= MASK_EPS {
        return 1.0;
    }
    let num = e_v.powf(MASK_P);
    let den = num + k * e_od.powf(MASK_P);
    if den <= 0.0 { 1.0 } else { (num / den).min(1.0) }
}

/// STFT à chevauchement (Hann symétrique, 50 %, COLA) : atténue le résidu spectral de `vocals`
/// quand `other+drums` dominent localement (cymbales > ~7 kHz, guitares saturées) tout en
/// préservant les crêtes de la voix. Masque Wiener calculé en mono (voc vs other+drums) puis
/// appliqué à chaque canal L / R.
fn wiener_soft_mask(
    voc_l: &[f32],
    voc_r: &[f32],
    od_l: &[f32],
    od_r: &[f32],
    rate: u32,
) -> (Vec<f32>, Vec<f32>) {
    use rustfft::{num_complex::Complex, FftPlanner};
    let n = voc_l.len().min(voc_r.len()).min(od_l.len()).min(od_r.len());
    if n < MASK_FFT {
        return (voc_l[..n].to_vec(), voc_r[..n].to_vec());
    }
    let mut out_l = vec![0.0f32; n];
    let mut out_r = vec![0.0f32; n];
    let mut wsum = vec![0.0f32; n];
    let mut planner = FftPlanner::new();
    let fft = planner.plan_fft_forward(MASK_FFT);
    let ifft = planner.plan_fft_inverse(MASK_FFT);
    let hann: Vec<f64> = (0..MASK_FFT)
        .map(|i| 0.5 * (1.0 - (2.0 * std::f64::consts::PI * i as f64 / (MASK_FFT as f64 - 1.0)).cos()))
        .collect();
    let bin_hz = rate as f64 / MASK_FFT as f64;
    // Bandes fréquentielles (~1/3 d'octave) → masque doux en blocs.
    let nyq = MASK_FFT / 2;
    let mut bands: Vec<(usize, usize)> = Vec::new();
    let mut lo = 2usize;
    let mut guard = 0usize;
    while lo < nyq && guard < 64 {
        let hi = ((lo as f64 * 1.122) as usize).max(lo + 1).min(nyq);
        bands.push((lo, hi));
        lo = hi + 1;
        guard += 1;
    }
    bands.push((bands.last().map_or(2, |b| b.1), nyq));

    let mut pos = 0usize;
    while pos + MASK_FFT <= n {
        let mut bv: Vec<Complex<f32>> = vec![Complex::new(0.0, 0.0); MASK_FFT];
        let mut bo: Vec<Complex<f32>> = vec![Complex::new(0.0, 0.0); MASK_FFT];
        let mut bl: Vec<Complex<f32>> = vec![Complex::new(0.0, 0.0); MASK_FFT];
        let mut br: Vec<Complex<f32>> = vec![Complex::new(0.0, 0.0); MASK_FFT];
        for k in 0..MASK_FFT {
            let i = pos + k;
            let vo = ((voc_l[i] as f64) + (voc_r[i] as f64)) * 0.5;
            let oo = ((od_l[i] as f64) + (od_r[i] as f64)) * 0.5;
            bv[k] = Complex::new((vo * hann[k]) as f32, 0.0);
            bo[k] = Complex::new((oo * hann[k]) as f32, 0.0);
            bl[k] = Complex::new((voc_l[i] as f64 * hann[k]) as f32, 0.0);
            br[k] = Complex::new((voc_r[i] as f64 * hann[k]) as f32, 0.0);
        }
        fft.process(&mut bv);
        fft.process(&mut bo);
        fft.process(&mut bl);
        fft.process(&mut br);
        let mut masks = vec![1.0f64; bands.len()];
        for (bi, (blo, bhi)) in bands.iter().enumerate() {
            let mut ev = 0.0f64;
            let mut eo = 0.0f64;
            for b in *blo..*bhi {
                ev += bv[b].re.powf(2.0) as f64 + bv[b].im.powf(2.0) as f64;
                eo += bo[b].re.powf(2.0) as f64 + bo[b].im.powf(2.0) as f64;
            }
            // ALC-185-1 : coefficient de suppression K(f) dépendant de la bande (formants préservés).
            let cf = ((*blo + *bhi) as f64 * 0.5) * bin_hz;
            masks[bi] = wiener_gain_k(ev, eo, wiener_k_at(cf));
        }
        for k in 1..MASK_FFT / 2 {
            let band = bands.iter().position(|b| k >= b.0 && k < b.1).unwrap_or(bands.len() - 1);
            let m = masks[band] as f32;
            let km = MASK_FFT - k;
            bl[k] = Complex::new(bl[k].re * m, bl[k].im * m);
            bl[km] = Complex::new(bl[km].re * m, bl[km].im * m);
            br[k] = Complex::new(br[k].re * m, br[k].im * m);
            br[km] = Complex::new(br[km].re * m, br[km].im * m);
        }
        ifft.process(&mut bl);
        ifft.process(&mut br);
        let inv = 1.0 / MASK_FFT as f64;
        for k in 0..MASK_FFT {
            let i = pos + k;
            if i < n {
                out_l[i] += (bl[k].re as f64 * inv * hann[k]) as f32;
                out_r[i] += (br[k].re as f64 * inv * hann[k]) as f32;
                wsum[i] += (hann[k] * hann[k]) as f32;
            }
        }
        pos += MASK_HOP;
    }
    for i in 0..n {
        let w = wsum[i];
        // ALC-184-3 : ne normaliser QUE là où la fenêtre de reconstruction est bien posée
        // (COLA, wsum ~constante). Aux bords (wsum ≈ 0) on garde le vocal d'origine => aucune
        // inflation/épine spectrale (régression fidélité ALC-180 : pic 1.43 au lieu de 0.5).
        if w > 0.1 {
            out_l[i] /= w;
            out_r[i] /= w;
        } else {
            out_l[i] = voc_l[i];
            out_r[i] = voc_r[i];
        }
    }
    (out_l, out_r)
}

/// ALC-185-1 : gate d'activité vocale doux (anti-bleed des intros / ponts instrumentaux).
/// Trames lissées de 250 ms (attaque 20 ms, relâchement 100 ms) : si le RMS du stem `vocals`
/// est < GATE_RATIO (10 %) de l'énergie instrumentale (drums+bass+other), on applique une
/// atténuation douce `GATE_GAIN` (0.25 = -12 dB max, ALC-220 : jamais proche de 0) sans jamais
/// couper les attaques de mots.
fn apply_vocal_gate(
    voc_l: &[f32],
    voc_r: &[f32],
    inst_l: &[f32],
    inst_r: &[f32],
    rate: u32,
) -> (Vec<f32>, Vec<f32>) {
    const GATE_FRAME_MS: f64 = 250.0;
    const GATE_ATTACK_MS: f64 = 20.0;
    const GATE_RELEASE_MS: f64 = 100.0;
    const GATE_RATIO: f64 = 0.10;
    const GATE_GAIN: f32 = 0.25; // -12 dB max — ALC-220 : atténuation douce, jamais proche de 0

    let n = voc_l.len().min(voc_r.len()).min(inst_l.len()).min(inst_r.len());
    if n == 0 {
        return (voc_l.to_vec(), voc_r.to_vec());
    }
    let sr = rate.max(1) as f64;
    let frame = ((sr * GATE_FRAME_MS / 1000.0).round() as usize).max(1);
    let attack = (sr * GATE_ATTACK_MS / 1000.0).max(1.0); // constante de temps (échantillons)
    let release = (sr * GATE_RELEASE_MS / 1000.0).max(1.0);

    let mut out_l = vec![0.0f32; n];
    let mut out_r = vec![0.0f32; n];
    let mut gain = 1.0f64;
    let mut pos = 0usize;
    while pos < n {
        let end = (pos + frame).min(n);
        let mut sv = 0.0f64;
        let mut si = 0.0f64;
        for i in pos..end {
            sv += voc_l[i] as f64 * voc_l[i] as f64 + voc_r[i] as f64 * voc_r[i] as f64;
            si += inst_l[i] as f64 * inst_l[i] as f64 + inst_r[i] as f64 * inst_r[i] as f64;
        }
        let cnt = (end - pos) as f64;
        let rms_v = (sv / cnt.max(1.0)).sqrt();
        let rms_i = (si / cnt.max(1.0)).sqrt();
        let target = if rms_i > 1e-8 && rms_v < GATE_RATIO * rms_i {
            GATE_GAIN as f64
        } else {
            1.0
        };
        let time = if target < gain { release } else { attack };
        let a = 1.0 - (-1.0 / time).exp();
        for i in pos..end {
            gain += a * (target - gain);
            out_l[i] = voc_l[i] * gain as f32;
            out_r[i] = voc_r[i] * gain as f32;
        }
        pos = end;
    }
    (out_l, out_r)
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-409 — Étape 2 « Mode Studio » : passe vocale optionnelle **MDX-Net ONNX** (100 % Rust)
//
// Inspirée d'UVR6 : quand un modèle vocal MDX-Net est déposé dans `models\mdx_vocal.onnx`, la voix du
// mashup est ré-extraite par ce réseau (masque spectral sur la STFT du mix) au lieu du seul HTDemucs.
// Rien n'est obligatoire : sans modèle, tout retombe sur le pipeline HTDemucs standard, à l'identique.
// Le cache du Mode Studio vit dans un dossier FRÈRE (`stems-studio\`) — jamais le cache `stems-v7`.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════

use serde::Serialize;

/// Modèle vocal optionnel (export ONNX MDX-Net standard, ex. `UVR-MDX-NET-Voc_FT.onnx`).
const MDX_MODEL_FILENAME: &str = "mdx_vocal.onnx";
/// Sidecar JSON optionnel : `n_fft`, `hop_length`, `dim_f`, `dim_t`, `compensate`,
/// `ensemble_mdx_weight` (ALC-410).
const MDX_SIDECAR_FILENAME: &str = "mdx_vocal.json";
/// Version de modèle du cache Studio — distincte de `htdemucs-4s-onnx` (les deux caches coexistent).
/// ALC-410 : suffixée `+ensemble` depuis que la voix Studio est le résultat d'un ensembling spectral
/// MDX-Net × HTDemucs — un cache Studio antérieur porte une AUTRE recette et ne doit pas être servi.
const STUDIO_MODEL_VERSION: &str = "htdemucs-4s-onnx+mdx-vocal+ensemble";

/// Poids par défaut de l'ensembling (ALC-410) : 70 % MDX-Net + 30 % HTDemucs.
const MDX_ENSEMBLE_DEFAULT_WEIGHT: f32 = 0.70;
/// Taille de la FFT de l'ensembling spectral (ALC-410) — indépendante du modèle (`n_fft` du réseau).
const ENSEMBLE_FFT: usize = 2_048;
/// Pas temporel de l'ensembling spectral (ALC-410) : 50 % de recouvrement.
const ENSEMBLE_HOP: usize = 1_024;

/// Réglages spectraux d'un modèle MDX-Net (défauts standards `UVR-MDX-NET-Voc_FT`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MdxModelConfig {
    /// Taille de la FFT (fenêtre de Hann symétrique).
    pub n_fft: usize,
    /// Pas temporel de la STFT.
    pub hop_length: usize,
    /// Nombre de bins fréquentiels conservés (dimension `f` du tenseur).
    pub dim_f: usize,
    /// Nombre de trames par fenêtre d'inférence (dimension `t` du tenseur).
    pub dim_t: usize,
    /// Compensation d'amplitude appliquée à la sortie (1.035 nominal).
    pub compensate: f32,
    /// ALC-410 : part de MDX-Net dans l'ensembling spectral de la voix, bornée `0.0..=1.0`
    /// (`1.0` = MDX-Net pur, `0.0` = HTDemucs pur, `0.70` = 70 % MDX-Net + 30 % HTDemucs).
    pub ensemble_mdx_weight: f32,
}

impl Default for MdxModelConfig {
    fn default() -> Self {
        Self {
            n_fft: 6_144,
            hop_length: 1_024,
            dim_f: 3_072,
            dim_t: 256,
            compensate: 1.035,
            ensemble_mdx_weight: MDX_ENSEMBLE_DEFAULT_WEIGHT,
        }
    }
}

/// Dossier des modèles ONNX locaux (`%LOCALAPPDATA%\AlcheMixII\models`).
fn models_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into());
    Path::new(&base).join("AlcheMixII").join("models")
}
fn mdx_model_path() -> PathBuf {
    models_dir().join(MDX_MODEL_FILENAME)
}
/// Le modèle vocal optionnel est-il présent sur disque ?
fn mdx_model_available() -> bool {
    mdx_model_path().exists()
}

/// Config effective lue dans un dossier de modèles donné : sidecar si présent et lisible, sinon les
/// défauts standards. Les valeurs aberrantes (0, négatives, `dim_f` au-delà de `n_fft/2`) sont
/// écartées une à une — jamais de configuration inutilisable qui ferait échouer l'inférence.
fn mdx_config_from(dir: &Path) -> MdxModelConfig {
    let mut cfg = MdxModelConfig::default();
    let Ok(raw) = std::fs::read_to_string(dir.join(MDX_SIDECAR_FILENAME)) else {
        return cfg;
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
        eprintln!("[stems] sidecar {MDX_SIDECAR_FILENAME} illisible — défauts MDX-Net conservés");
        return cfg;
    };
    let uint = |key: &str| -> Option<usize> {
        v.get(key).and_then(|x| x.as_u64()).map(|x| x as usize).filter(|x| *x > 0)
    };
    if let Some(n) = uint("n_fft") {
        cfg.n_fft = n.max(2);
    }
    if let Some(h) = uint("hop_length") {
        cfg.hop_length = h;
    }
    if let Some(f) = uint("dim_f") {
        cfg.dim_f = f;
    }
    if let Some(t) = uint("dim_t") {
        cfg.dim_t = t;
    }
    if let Some(c) = v.get("compensate").and_then(|x| x.as_f64()) {
        if c.is_finite() && c > 0.0 {
            cfg.compensate = c as f32;
        }
    }
    // ALC-410 : part de MDX-Net dans l'ensembling — bornée STRICTEMENT dans `0.0..=1.0` (une valeur
    // hors bornes serait un poids absurde, pas une raison de perdre tout le sidecar).
    if let Some(w) = v.get("ensemble_mdx_weight").and_then(|x| x.as_f64()) {
        if w.is_finite() {
            cfg.ensemble_mdx_weight = (w as f32).clamp(0.0, 1.0);
        }
    }
    // Cohérence : `dim_f` ne peut pas dépasser la moitié de la FFT (bin de Nyquist exclu).
    cfg.dim_f = cfg.dim_f.min((cfg.n_fft / 2).max(1));
    cfg
}

/// Config effective du modèle installé.
fn mdx_config() -> MdxModelConfig {
    mdx_config_from(&models_dir())
}

/// Statut du modèle vocal optionnel (« Mode Studio »).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MdxVocalStatus {
    pub installed: bool,
    pub model_path: String,
    pub model_size_bytes: u64,
}

/// Statut du modèle MDX-Net — jamais bloquant, jamais d'erreur : un modèle absent est un état normal.
#[tauri::command]
pub fn get_mdx_vocal_status() -> MdxVocalStatus {
    let p = mdx_model_path();
    let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
    MdxVocalStatus {
        installed: size > 0,
        model_path: p.to_string_lossy().into_owned(),
        model_size_bytes: size,
    }
}

/// Session ONNX dédiée au modèle vocal — séparée de `SESSION` (HTDemucs) : les deux modèles peuvent
/// cohabiter, et le chargement du second n'invalide jamais le premier.
static MDX_SESSION: OnceLock<Mutex<Option<Session>>> = OnceLock::new();

// ── ALC-415 : MODE STUDIO — téléchargement 1-clic du modèle vocal MDX-Net (licence MIT) ────────────

/// Source PRIMAIRE : version publique UVR (dépôt de modèles d'Anjok07 / TRvlvr, licence MIT).
const MDX_MODEL_URL_PRIMARY: &str = "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx";
/// MIROIR de repli (Hugging Face) — même fichier, même nom, servi en cas d'erreur réseau/HTTP.
const MDX_MODEL_URL_MIRROR: &str = "https://huggingface.co/Politrees/UVR_resources/resolve/2a869610bcd09b95da793870049c26ae9492a57e/MDXNet_models/UVR-MDX-NET-Voc_FT.onnx";
/// Taille minimale de SÉCURITÉ : un fichier plus petit est une page d'erreur HTML, jamais un modèle.
pub const MDX_MODEL_MIN_BYTES: u64 = 50_000_000;
/// Taille ATTENDUE du modèle (66 762 490 octets, `Content-Length` VÉRIFIÉ des deux sources) — sert de
/// dénominateur quand le serveur n'annonce pas de taille : la progression reste BORNÉE (jamais un
/// pourcentage inventé au-delà de 1).
pub const MDX_MODEL_EXPECTED_BYTES: u64 = 66_762_490;
/// Suffixe du fichier de travail — renommé ATOMIQUEMENT une fois la taille validée.
pub const MDX_PART_SUFFIX: &str = ".part";
/// Délai de lecture par bloc (une connexion qui ne livre plus rien pendant 60 s est abandonnée) et
/// délai d'établissement de la connexion.
const MDX_DOWNLOAD_READ_TIMEOUT_SECS: u64 = 60;
const MDX_DOWNLOAD_CONNECT_TIMEOUT_SECS: u64 = 30;
/// Pas de progression minimal (en fraction) avant d'émettre sur le canal — évite d'inonder l'IPC.
const MDX_DOWNLOAD_PROGRESS_STEP: f32 = 0.005;

/// Chemin du fichier de travail (`mdx_vocal.onnx.part`) dans le dossier des modèles.
fn mdx_part_path() -> PathBuf {
    models_dir().join(format!("{MDX_MODEL_FILENAME}{MDX_PART_SUFFIX}"))
}

/// Loi PURE de progression : `received / total` si le serveur annonce une taille, sinon une estimation
/// BORNÉE sur [`MDX_MODEL_EXPECTED_BYTES`]. Toujours finie, toujours dans `0.0..=1.0`.
pub fn mdx_download_progress(received: u64, total: Option<u64>) -> f32 {
    let denom = match total {
        Some(t) if t > 0 => t,
        _ => MDX_MODEL_EXPECTED_BYTES,
    };
    let ratio = received as f64 / denom as f64;
    if !ratio.is_finite() {
        return 0.0;
    }
    ratio.clamp(0.0, 1.0) as f32
}

/// Loi PURE d'intégrité : le fichier reçu dépasse-t-il la taille de sécurité ?
pub fn mdx_model_size_is_valid(size: u64, min_bytes: u64) -> bool {
    size >= min_bytes
}

/// Supprime le fichier de travail s'il existe. Rend `true` quand un `.part` a effectivement été
/// supprimé — appelé sur CHAQUE chemin d'erreur : jamais de `.part` orphelin sur le disque.
pub fn discard_mdx_part(part: &Path) -> bool {
    match std::fs::remove_file(part) {
        Ok(()) => true,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => {
            eprintln!("[stems] ALC-415 : impossible de supprimer {part:?} ({e})");
            false
        }
    }
}

/// Valide la taille du fichier de travail puis le **renomme atomiquement** en modèle définitif.
///
/// Toute anomalie (fichier trop petit, lecture impossible, renommage refusé) supprime le `.part` et
/// rend une erreur explicite : on ne laisse JAMAIS derrière soi un modèle tronqué que la session
/// ONNX tenterait de charger.
pub fn promote_mdx_part(part: &Path, model: &Path, min_bytes: u64) -> Result<u64, Error> {
    let size = match std::fs::metadata(part) {
        Ok(m) => m.len(),
        Err(e) => {
            discard_mdx_part(part);
            return Err(Error::ModelDownload(format!(
                "fichier téléchargé illisible ({}): {e}",
                part.display()
            )));
        }
    };
    if !mdx_model_size_is_valid(size, min_bytes) {
        discard_mdx_part(part);
        return Err(Error::ModelDownload(format!(
            "fichier incomplet ou corrompu : {size} octets reçus, minimum {min_bytes} attendu"
        )));
    }
    if let Some(dir) = model.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if let Err(e) = std::fs::rename(part, model) {
        discard_mdx_part(part);
        return Err(Error::ModelDownload(format!(
            "installation du modèle refusée ({}): {e}",
            model.display()
        )));
    }
    Ok(size)
}

/// Réinitialise la session MDX en MÉMOIRE (`None`) : l'application prend en compte le nouveau modèle
/// sans redémarrage. Sans effet si la session n'a jamais été construite — elle le sera à la demande.
pub fn reset_mdx_session() {
    let m = MDX_SESSION.get_or_init(|| Mutex::new(None));
    match m.lock() {
        Ok(mut g) => *g = None,
        Err(_) => eprintln!("[stems] ALC-415 : verrou de session MDX-Net empoisonné — session inchangée"),
    }
}

/// Téléchargement SYNCHRONE (appelé dans `spawn_blocking`) : source primaire puis miroir, écriture en
/// streaming dans le `.part`, progression réelle, validation de taille, renommage atomique.
fn download_mdx_model_sync(on_progress: &dyn Fn(f32)) -> Result<MdxVocalStatus, Error> {
    let dir = models_dir();
    std::fs::create_dir_all(&dir).map_err(|e| {
        Error::ModelDownload(format!("dossier des modèles impossible à créer ({}): {e}", dir.display()))
    })?;
    let part = mdx_part_path();
    let model = mdx_model_path();
    discard_mdx_part(&part); // un reliquat d'une tentative interrompue ne doit jamais être concaténé

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(MDX_DOWNLOAD_CONNECT_TIMEOUT_SECS))
        .timeout_read(std::time::Duration::from_secs(MDX_DOWNLOAD_READ_TIMEOUT_SECS))
        .build();

    let mut errors: Vec<String> = Vec::new();
    for (label, url) in [("primaire", MDX_MODEL_URL_PRIMARY), ("miroir", MDX_MODEL_URL_MIRROR)] {
        on_progress(0.0);
        match stream_mdx_model(&agent, url, &part, on_progress) {
            Ok(()) => {
                let size = promote_mdx_part(&part, &model, MDX_MODEL_MIN_BYTES).map_err(|e| {
                    Error::ModelDownload(format!("{label} : {e}"))
                })?;
                reset_mdx_session();
                on_progress(1.0);
                eprintln!(
                    "[stems] ALC-415 : modèle vocal MDX-Net installé via la source {label} ({size} octets) — Mode Studio disponible"
                );
                return Ok(get_mdx_vocal_status());
            }
            Err(e) => {
                discard_mdx_part(&part);
                eprintln!("[stems] ALC-415 : source {label} en échec — {e}");
                errors.push(format!("{label} : {e}"));
            }
        }
    }
    Err(Error::ModelDownload(format!(
        "toutes les sources ont échoué ({})",
        errors.join(" | ")
    )))
}

/// Une source : ouverture, `Content-Length`, copie en blocs vers `part`, progression régulière.
fn stream_mdx_model(
    agent: &ureq::Agent,
    url: &str,
    part: &Path,
    on_progress: &dyn Fn(f32),
) -> Result<(), String> {
    let resp = agent
        .get(url)
        .set("User-Agent", "AlcheMixII/0.8 (+https://github.com/alchemix)")
        .call()
        .map_err(|e| format!("{e}"))?;
    let total: Option<u64> = resp
        .header("Content-Length")
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|v| *v > 0);
    let mut reader = resp.into_reader();
    let mut file = std::fs::File::create(part).map_err(|e| format!("création du fichier temporaire : {e}"))?;
    let mut buf = vec![0u8; 64 * 1024];
    let mut received: u64 = 0;
    let mut last_emitted = 0.0f32;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("lecture du flux : {e}"))?;
        if n == 0 {
            break;
        }
        std::io::Write::write_all(&mut file, &buf[..n]).map_err(|e| format!("écriture du fichier : {e}"))?;
        received += n as u64;
        let p = mdx_download_progress(received, total);
        if p - last_emitted >= MDX_DOWNLOAD_PROGRESS_STEP || p >= 1.0 {
            last_emitted = p;
            on_progress(p);
        }
    }
    std::io::Write::flush(&mut file).map_err(|e| format!("vidage du fichier : {e}"))?;
    drop(file);
    if received == 0 {
        return Err("flux vide (aucun octet reçu)".to_string());
    }
    Ok(())
}

/// ALC-415 : **téléchargement 1-clic du modèle vocal du Mode STUDIO** — crée le dossier des modèles,
/// tente la source primaire puis le miroir, écrit en streaming dans `mdx_vocal.onnx.part`, émet la
/// progression réelle (`0.0..=1.0`), valide la taille (`>= 50 Mo`), renomme atomiquement puis
/// réinitialise la session en mémoire. Rend le statut à jour.
#[tauri::command]
pub async fn download_mdx_vocal_model(
    on_progress: tauri::ipc::Channel<f32>,
) -> Result<MdxVocalStatus, Error> {
    let ch = on_progress.clone();
    tauri::async_runtime::spawn_blocking(move || download_mdx_model_sync(&|p| {
        let _ = ch.send(p);
    }))
    .await
    .map_err(|e| Error::ModelDownload(format!("tâche de téléchargement interrompue : {e}")))?
}

/// ALC-415 : supprime le modèle vocal du Mode STUDIO (fichier + fichier de travail) et vide la session
/// en mémoire. Idempotent : rendre un statut « non installé » est un succès, jamais une erreur.
pub fn uninstall_mdx_vocal_model_at(model: &Path, part: &Path) -> Result<bool, Error> {
    discard_mdx_part(part);
    match std::fs::remove_file(model) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(Error::ModelDownload(format!(
            "suppression du modèle refusée ({}): {e}",
            model.display()
        ))),
    }
}

#[tauri::command]
pub fn uninstall_mdx_vocal_model() -> Result<MdxVocalStatus, Error> {
    let removed = uninstall_mdx_vocal_model_at(&mdx_model_path(), &mdx_part_path())?;
    reset_mdx_session();
    eprintln!(
        "[stems] ALC-415 : modèle vocal MDX-Net {} — Mode Studio indisponible (repli HTDemucs standard)",
        if removed { "désinstallé" } else { "déjà absent" }
    );
    Ok(get_mdx_vocal_status())
}


/// Construit la session MDX-Net : fournisseur **DirectML** d'abord, repli **CPU** si l'enregistrement
/// du fournisseur DirectX 12 échoue (machine sans GPU compatible, moteur ancien) — jamais bloquant.
fn build_mdx_session() -> Result<Session, Error> {
    let p = mdx_model_path();
    if !p.exists() {
        return Err(Error::OnnxInference(format!(
            "modèle {MDX_MODEL_FILENAME} absent — Mode Studio indisponible (repli HTDemucs standard)"
        )));
    }
    let env = ort::init().with_name("alchemix-mdx-vocal").build().map_err(onx)?;
    // `with_execution_providers` rend un `Result<SessionBuilder, Error<SessionBuilder>>` (type d'erreur
    // distinct) : on passe par un petit adaptateur en `String` pour enchaîner proprement les deux essais.
    let try_eps = |eps: Vec<ort::ep::ExecutionProviderDispatch>| -> Result<Session, String> {
        Session::builder(&env)
            .map_err(|e| e.to_string())?
            .with_execution_providers(eps)
            .map_err(|e| e.to_string())?
            .commit_from_file(&p)
            .map_err(|e| e.to_string())
    };
    match try_eps(vec![
        ort::ep::DirectML::default().build(),
        ort::ep::CPU::default().build(),
    ]) {
        Ok(s) => Ok(s),
        Err(e) => {
            eprintln!("[stems] DirectML indisponible pour {MDX_MODEL_FILENAME} ({e}) — repli CPU");
            try_eps(vec![ort::ep::CPU::default().build()]).map_err(onx)
        }
    }
}

fn mdx_session_guard() -> Result<MutexGuard<'static, Option<Session>>, Error> {
    let m = MDX_SESSION.get_or_init(|| Mutex::new(None));
    let mut g = m.lock().map_err(|_| Error::OnnxInference("verrou session MDX-Net".into()))?;
    if g.is_none() {
        *g = Some(build_mdx_session()?);
    }
    Ok(g)
}

/// Fenêtre de Hann SYMÉTRIQUE (`n > 1`) — COLA pour tout recouvrement ≥ 50 %.
fn hann_window(n: usize) -> Vec<f32> {
    if n <= 1 {
        return vec![1.0; n];
    }
    (0..n)
        .map(|i| {
            0.5 * (1.0
                - ((2.0 * std::f64::consts::PI * i as f64) / (n as f64 - 1.0)).cos()) as f32
        })
        .collect()
}

/// ALC-409 : **STFT stéréo → tenseur planar `[1, 4, dim_f, dim_t]`** (`[L_re, L_im, R_re, R_im]`).
///
/// Fenêtre de Hann, `n_fft`, `hop_length` ; seuls les `dim_f` premiers bins fréquentiels sont
/// conservés (le modèle MDX-Net travaille sur la moitié basse du spectre) ; les trames au-delà du
/// signal sont **zéro-paddées**. Ordre mémoire C : plan `p`, bin `k`, trame `t` → `p*dim_f*dim_t + k*dim_t + t`.
pub fn stft_to_mdx_tensor(left: &[f32], right: &[f32], cfg: &MdxModelConfig) -> Vec<f32> {
    use rustfft::{num_complex::Complex, FftPlanner};
    let n_fft = cfg.n_fft.max(2);
    let hop = cfg.hop_length.max(1);
    let dim_f = cfg.dim_f.clamp(1, n_fft / 2);
    let dim_t = cfg.dim_t.max(1);
    let win = hann_window(n_fft);
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(n_fft);
    let mut scratch = vec![Complex::new(0.0f32, 0.0f32); fft.get_inplace_scratch_len()];
    let mut buf = vec![Complex::new(0.0f32, 0.0f32); n_fft];
    let mut out = vec![0.0f32; 4 * dim_f * dim_t];
    for t in 0..dim_t {
        let start = t * hop;
        for c in 0..2usize {
            let src = if c == 0 { left } else { right };
            for i in 0..n_fft {
                let s = start + i;
                let v = if s < src.len() { src[s] } else { 0.0 };
                buf[i] = Complex::new(v * win[i], 0.0);
            }
            fft.process_with_scratch(&mut buf, &mut scratch);
            let re_plane = 2 * c * dim_f * dim_t;
            let im_plane = (2 * c + 1) * dim_f * dim_t;
            for k in 0..dim_f {
                out[re_plane + k * dim_t + t] = buf[k].re;
                out[im_plane + k * dim_t + t] = buf[k].im;
            }
        }
    }
    out
}

/// ALC-409 : **tenseur MDX-Net → signal stéréo planar** par iSTFT + overlap-add normalisé.
///
/// Le spectre est complété par **symétrie hermitienne** (`X[n−k] = conj(X[k])`, signal réel) ; la
/// trame est reconstruite par FFT inverse, pondérée par la fenêtre d'analyse puis sommaire, et
/// **divisée par la somme des fenêtres au carré** (reconstruction exacte, quel que soit le pas) ;
/// `compensate` est appliqué en sortie. Le résultat est **tronqué à `target_len`** échantillons.
pub fn mdx_tensor_to_stereo(tensor: &[f32], cfg: &MdxModelConfig, target_len: usize) -> (Vec<f32>, Vec<f32>) {
    use rustfft::{num_complex::Complex, FftPlanner};
    let n_fft = cfg.n_fft.max(2);
    let hop = cfg.hop_length.max(1);
    let dim_f = cfg.dim_f.clamp(1, n_fft / 2);
    let dim_t = cfg.dim_t.max(1);
    let win = hann_window(n_fft);
    let mut planner = FftPlanner::<f32>::new();
    let ifft = planner.plan_fft_inverse(n_fft);
    let mut scratch = vec![Complex::new(0.0f32, 0.0f32); ifft.get_inplace_scratch_len()];
    let mut buf = vec![Complex::new(0.0f32, 0.0f32); n_fft];
    let out_len = if target_len > 0 { target_len } else { dim_t * hop + n_fft };
    let mut acc = [vec![0.0f32; out_len], vec![0.0f32; out_len]];
    let mut wsum = vec![0.0f32; out_len];
    let inv_n = 1.0 / n_fft as f32;
    for t in 0..dim_t {
        let start = t * hop;
        for c in 0..2usize {
            for slot in buf.iter_mut() {
                *slot = Complex::new(0.0, 0.0);
            }
            let re_plane = 2 * c * dim_f * dim_t;
            let im_plane = (2 * c + 1) * dim_f * dim_t;
            for k in 0..dim_f {
                let idx = k * dim_t + t;
                let re = tensor.get(re_plane + idx).copied().unwrap_or(0.0);
                let im = tensor.get(im_plane + idx).copied().unwrap_or(0.0);
                buf[k] = Complex::new(re, im);
                let mirror = n_fft - k;
                if k > 0 && mirror < n_fft {
                    buf[mirror] = Complex::new(re, -im);
                }
            }
            ifft.process_with_scratch(&mut buf, &mut scratch);
            for i in 0..n_fft {
                let s = start + i;
                if s >= out_len {
                    break;
                }
                acc[c][s] += buf[i].re * inv_n * win[i];
            }
        }
        for i in 0..n_fft {
            let s = start + i;
            if s >= out_len {
                break;
            }
            wsum[s] += win[i] * win[i];
        }
    }
    let comp = if cfg.compensate.is_finite() && cfg.compensate > 0.0 {
        cfg.compensate
    } else {
        1.0
    };
    // Seuil RELATIF (et non absolu) : une somme de fenêtres minuscule rend la division non
    // conditionnée (le bruit numérique de la FFT y est amplifié sans borne). Sous `1e-4 × wmax` — les
    // tout premiers / derniers échantillons d'une fenêtre de Hann symétrique — la sortie est posée à 0.
    // En pratique le pipeline réel ne perd rien : `refine_vocals_mdx_onnx` recouvre le signal à 50 %,
    // donc chaque échantillon utile est aussi couvert par une fenêtre où il est au CENTRE.
    let wmax = wsum.iter().copied().fold(0.0f32, f32::max);
    let floor = wmax * 1e-4;
    for c in 0..2usize {
        for i in 0..out_len {
            let w = wsum[i];
            acc[c][i] = if wmax > 0.0 && w > floor {
                acc[c][i] / w * comp
            } else {
                0.0
            };
        }
    }
    let [l, r] = acc;
    (l, r)
}

/// ALC-410 — **ensembling spectral pondéré** de la voix (inspiré de l'*Ensembling* d'UVR6).
///
/// Les deux sorties vocales du même mix — celle de HTDemucs (`ht_*`) et celle du réseau MDX-Net
/// (`mdx_*`) — sont fondues **dans le domaine spectral** : sur une STFT de Hann dédiée
/// (`n_fft = 2048`, `hop = 1024`, 50 % de recouvrement), la **magnitude** est interpolée
/// (`mag = w × mag_mdx + (1 − w) × mag_ht`) tandis que la **phase** reste celle du modèle dominant
/// (`mdx` si `w >= 0.5`, sinon `ht`), puis le signal est reconstruit par iSTFT + *overlap-add*
/// normalisé (même seuil **relatif** anti-amplification `1e-4 × max` que le Mode Studio). C'est la
/// phase — cohérente avec le modèle dominant — qui évite le « flanger » d'un simple fondu temporel,
/// et l'interpolation de magnitude qui efface les artefacts métalliques et les fuites résiduelles du
/// seul réseau. Poids `0.0` → HTDemucs exact, `1.0` → MDX-Net exact (aucune FFT dans ces deux cas).
/// La longueur commune est respectée à l'échantillon près ; la sortie est finie et bornée `-1.0..=1.0`.
pub fn ensemble_vocals_weighted(
    ht_l: &[f32],
    ht_r: &[f32],
    mdx_l: &[f32],
    mdx_r: &[f32],
    mdx_weight: f32,
) -> (Vec<f32>, Vec<f32>) {
    use rustfft::{num_complex::Complex, FftPlanner};
    let len = ht_l.len().min(mdx_l.len()).min(ht_r.len()).min(mdx_r.len());
    let w = if mdx_weight.is_finite() {
        mdx_weight.clamp(0.0, 1.0)
    } else {
        MDX_ENSEMBLE_DEFAULT_WEIGHT
    };
    // Cas dégénérés : un seul modèle à l'arrivée — restitution EXACTE, sans passer par la FFT.
    if w <= 0.0 {
        return (ht_l[..len].to_vec(), ht_r[..len].to_vec());
    }
    if w >= 1.0 {
        return (mdx_l[..len].to_vec(), mdx_r[..len].to_vec());
    }
    if len == 0 {
        return (Vec::new(), Vec::new());
    }

    let n_fft = ENSEMBLE_FFT;
    let hop = ENSEMBLE_HOP;
    let win = hann_window(n_fft);
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(n_fft);
    let ifft = planner.plan_fft_inverse(n_fft);
    let mut sc_f = vec![Complex::new(0.0f32, 0.0f32); fft.get_inplace_scratch_len()];
    let mut sc_i = vec![Complex::new(0.0f32, 0.0f32); ifft.get_inplace_scratch_len()];
    let inv_n = 1.0 / n_fft as f32;
    let phase_from_mdx = w >= 0.5;
    let n_frames = len.div_ceil(hop) + 1;
    let mut acc = [vec![0.0f32; len], vec![0.0f32; len]];
    let mut wsum = vec![0.0f32; len];
    // Deux tampons spectraux réutilisés d'une trame à l'autre (aucune allocation dans la boucle).
    let mut spec_a = vec![Complex::new(0.0f32, 0.0f32); n_fft];
    let mut spec_b = vec![Complex::new(0.0f32, 0.0f32); n_fft];
    let mut frame = vec![Complex::new(0.0f32, 0.0f32); n_fft];
    for t in 0..n_frames {
        let start = t * hop;
        for c in 0..2usize {
            let (a, b) = if c == 0 { (ht_l, mdx_l) } else { (ht_r, mdx_r) };
            for i in 0..n_fft {
                let s = start + i;
                let va = if s < a.len() { a[s] } else { 0.0 };
                let vb = if s < b.len() { b[s] } else { 0.0 };
                frame[i] = Complex::new(va * win[i], 0.0);
                spec_a[i] = frame[i];
                spec_b[i] = Complex::new(vb * win[i], 0.0);
            }
            fft.process_with_scratch(&mut spec_a, &mut sc_f);
            fft.process_with_scratch(&mut spec_b, &mut sc_f);
            // Magnitude interpolée + phase du modèle dominant, spectre hermitien (signal réel).
            for k in 0..=n_fft / 2 {
                let mag = w * spec_b[k].norm() + (1.0 - w) * spec_a[k].norm();
                let ph = if phase_from_mdx { spec_b[k].arg() } else { spec_a[k].arg() };
                let v = Complex::from_polar(mag, ph);
                frame[k] = v;
                let mirror = n_fft - k;
                if k > 0 && mirror != k && mirror < n_fft {
                    frame[mirror] = v.conj();
                }
            }
            ifft.process_with_scratch(&mut frame, &mut sc_i);
            for i in 0..n_fft {
                let s = start + i;
                if s >= len {
                    break;
                }
                acc[c][s] += frame[i].re * inv_n * win[i];
            }
        }
        for i in 0..n_fft {
            let s = start + i;
            if s >= len {
                break;
            }
            wsum[s] += win[i] * win[i];
        }
    }
    // Normalisation par la somme des fenêtres au carré, avec le seuil RELATIF validé en ALC-409 :
    // les tout premiers / derniers échantillons d'une fenêtre de Hann sont mal conditionnés.
    let wmax = wsum.iter().copied().fold(0.0f32, f32::max);
    let floor = wmax * 1e-4;
    for c in 0..2usize {
        for i in 0..len {
            let s = wsum[i];
            let v = if wmax > 0.0 && s > floor {
                acc[c][i] / s
            } else {
                0.0
            };
            // Garde-fou final : jamais de NaN/Inf, jamais de dépassement de la pleine échelle.
            acc[c][i] = if v.is_finite() { v.clamp(-1.0, 1.0) } else { 0.0 };
        }
    }
    let [l, r] = acc;
    (l, r)
}

/// Voix du cache HTDemucs standard (`vocals.wav`), rééchantillonnée à 44,1 kHz — entrée de
/// l'ensembling ALC-410.
fn decode_standard_vocals(dir: &Path) -> Result<(Vec<f32>, Vec<f32>), Error> {
    let (l, r, rate) = decode_planar(&dir.join("vocals.wav"))?;
    Ok(resample_to_44100(&l, &r, rate))
}

/// Dimensions `(dim_f, dim_t)` annoncées par le modèle — contrat `[1, 4, dim_f, dim_t]` vérifié.
/// Les dimensions dynamiques (`-1`) laissent la valeur de la configuration.
fn mdx_io_dims(sess: &Session, cfg: &MdxModelConfig) -> (usize, usize) {
    let mut dims = (cfg.dim_f.max(1), cfg.dim_t.max(1));
    if let Some(outlet) = sess.inputs().first() {
        if let ort::value::ValueType::Tensor { shape, .. } = outlet.dtype() {
            let s: Vec<i64> = shape.iter().copied().collect();
            if s.len() == 4 {
                if s[2] > 0 {
                    dims.0 = s[2] as usize;
                }
                if s[3] > 0 {
                    dims.1 = s[3] as usize;
                }
            } else {
                eprintln!("[stems] MDX-Net : entrée de rang {} (contrat [1,4,dim_f,dim_t] attendu) — config conservée", s.len());
            }
        }
    }
    dims
}

/// ALC-409 : **affinage vocal MDX-Net ONNX** — le mix stéréo entre, la voix affinée sort.
///
/// Le signal est découpé en fenêtres de `dim_t` trames avec **recouvrement 50 %** (overlap-add Hann
/// sur la dimension temporelle) ; chaque fenêtre est convertie en tenseur `[1,4,dim_f,dim_t]`, passée
/// au réseau, puis reconstruite par iSTFT. Les trames manquantes en fin de piste sont zéro-paddées et
/// le résultat est **tronqué à la longueur exacte** de l'entrée. `on_progress` reçoit `0.0..1.0`.
pub fn refine_vocals_mdx_onnx(
    left: &[f32],
    right: &[f32],
    on_progress: Option<&dyn Fn(f32)>,
) -> Result<(Vec<f32>, Vec<f32>), Error> {
    let total = left.len().min(right.len());
    if total == 0 {
        return Err(Error::InvalidInput("piste vide (0 échantillon)".into()));
    }
    let base = mdx_config();
    let mut guard = mdx_session_guard()?;
    let sess = guard
        .as_mut()
        .ok_or_else(|| Error::OnnxInference("session MDX-Net indisponible".into()))?;
    // Contrat de forme inspecté DYNAMIQUEMENT sur la session réelle.
    let (dim_f, dim_t) = mdx_io_dims(sess, &base);
    let cfg = MdxModelConfig {
        dim_f,
        dim_t,
        ..base
    };
    let hop = cfg.hop_length.max(1);
    let n_frames = total.div_ceil(hop) + 1;
    let hop_frames = (dim_t / 2).max(1);
    let n_win = if n_frames <= dim_t {
        1
    } else {
        (n_frames - dim_t).div_ceil(hop_frames) + 1
    };
    let win_samples = dim_t * hop;
    let block_win = hann_window(win_samples);
    let mut acc_l = vec![0.0f32; total];
    let mut acc_r = vec![0.0f32; total];
    let mut wsum = vec![0.0f32; total];
    for w in 0..n_win {
        let start = w * hop_frames * hop;
        let src_start = start.min(total);
        let tensor_in = stft_to_mdx_tensor(&left[src_start..], &right[src_start..], &cfg);
        let input = Tensor::<f32>::from_array(([1usize, 4, dim_f, dim_t], tensor_in)).map_err(onx)?;
        let outputs = sess.run(ort::inputs![input]).map_err(onx)?;
        let (shape, data) = outputs[0].try_extract_tensor::<f32>().map_err(onx)?;
        let expected = [1usize, 4, dim_f, dim_t];
        if shape.len() != 4 || shape.iter().zip(expected).any(|(a, b)| *a as usize != b) {
            return Err(Error::OnnxInference(format!(
                "sortie MDX-Net inattendue {shape:?} (contrat [1,4,{dim_f},{dim_t}] attendu)"
            )));
        }
        let (bl, br) = mdx_tensor_to_stereo(data, &cfg, win_samples);
        for i in 0..win_samples {
            let s = start + i;
            if s >= total {
                break;
            }
            acc_l[s] += bl[i] * block_win[i];
            acc_r[s] += br[i] * block_win[i];
            wsum[s] += block_win[i] * block_win[i];
        }
        if let Some(cb) = on_progress {
            cb(((w + 1) as f32 / n_win as f32).min(1.0));
        }
    }
    for i in 0..total {
        let w = wsum[i];
        let scale = if w > 1e-20 { 1.0 / w } else { 0.0 };
        acc_l[i] *= scale;
        acc_r[i] *= scale;
    }
    acc_l.truncate(total);
    acc_r.truncate(total);
    Ok((acc_l, acc_r))
}

// ── Cache isolé du Mode Studio ──────────────────────────────────────────────────────────────────

/// Racine du cache Studio : dossier **frère** de `stems-v7`, donc jamais partagé, jamais invalidé.
fn studio_cache_root() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into());
    Path::new(&base).join("AlcheMixII").join("stems-studio")
}
fn studio_stems_dir_for_sha(sha: &str) -> PathBuf {
    studio_cache_root().join(sha)
}

/// Variante de [`cached_stem_paths`] avec une version de modèle explicite (le Mode Studio se
/// distingue du cache HTDemucs standard jusque dans la partition retournée).
fn cached_stem_paths_versioned(cache: &Path, source: &str, version: &str) -> Option<StemPaths> {
    let mut paths = Vec::with_capacity(4);
    for n in ["vocals", "drums", "bass", "other"] {
        let p = cache.join(format!("{n}.wav"));
        if p.exists() && p.metadata().map(|m| m.len()).unwrap_or(0) > 44 {
            paths.push(p.to_string_lossy().into_owned());
        } else {
            return None;
        }
    }
    Some(StemPaths {
        source_path: source.to_string(),
        vocals: paths[0].clone(),
        drums: paths[1].clone(),
        bass: paths[2].clone(),
        other: paths[3].clone(),
        model_version: version.into(),
        processing_time_ms: 0,
    })
}

/// Cache du Mode Studio déjà calculé pour ce fichier, sinon `None` — symétrique de
/// [`check_cached_stems`], sur le dossier `stems-studio`.
#[tauri::command]
pub fn check_cached_stems_studio(path: String) -> Option<StemPaths> {
    let p = path.trim();
    if p.is_empty() {
        return None;
    }
    let Ok(sha) = sha256_hex_file(p) else {
        return None;
    };
    cached_stem_paths_versioned(&studio_stems_dir_for_sha(&sha), p, STUDIO_MODEL_VERSION)
}

/// ALC-409 : **Mode Studio** — HTDemucs (0.0..0.6) puis affinage vocal MDX-Net (0.6..1.0).
///
/// Le cache Studio est isolé (`stems-studio\<sha256>`), donc le cache HTDemucs standard reste intact
/// et réutilisable : ses `drums.wav` / `bass.wav` / `other.wav` sont repris tels quels. Si
/// `mdx_vocal.onnx` est absent, la voix du cache standard est reprise **sans erreur bloquante**.
#[tauri::command]
pub async fn separate_stems_studio(
    path: String,
    on_progress: tauri::ipc::Channel<f32>,
) -> Result<StemPaths, Error> {
    let p = path.trim().to_string();
    if p.is_empty() {
        return Err(Error::InvalidInput("Chemin audio requis pour le Mode Studio".into()));
    }
    let sha = sha256_hex_file(&p)?;
    let studio_dir = studio_stems_dir_for_sha(&sha);
    if let Some(sp) = cached_stem_paths_versioned(&studio_dir, &p, STUDIO_MODEL_VERSION) {
        return Ok(sp); // cache Studio déjà calculé → retour immédiat
    }
    let std_dir = stems_dir_for_sha(&sha);
    let mdx_available = mdx_model_available();
    let pl = p.clone();
    let sd = studio_dir.clone(); // le dossier Studio sert DANS la tâche bloquante ET au retour du cache
    let res = tauri::async_runtime::spawn_blocking(move || -> Result<(), Error> {
        // 1) HTDemucs standard (0.0..0.6) — cache standard PARTAGÉ, réutilisé tel quel s'il existe déjà
        // (helper commun avec le pont externe ALC-411 : même décodage, même séparation, même télémétrie).
        let (l, r) = {
            let cb = |q: f32| {
                let _ = on_progress.send(q * 0.6);
            };
            ensure_standard_cache(&pl, &std_dir, Some(&cb))?
        };
        std::fs::create_dir_all(&sd)?;
        // 2) Le socle instrumental est IDENTIQUE au cache standard (mêmes WAV, copiés).
        for n in ["drums", "bass", "other"] {
            std::fs::copy(std_dir.join(format!("{n}.wav")), sd.join(format!("{n}.wav")))?;
        }
        // 3) Voix : affinée par MDX-Net si le modèle est présent, sinon reprise standard (non bloquant).
        let vocals_out = sd.join("vocals.wav");
        if mdx_available {
            let cb = |q: f32| {
                let _ = on_progress.send(0.6 + 0.4 * q);
            };
            match refine_vocals_mdx_onnx(&l, &r, Some(&cb)) {
                Ok((vl, vr)) => {
                    // ALC-410 : ensembling spectral pondéré MDX-Net × HTDemucs. La voix affinée n'est
                    // plus écrite seule : elle est fondue (magnitude interpolée, phase du modèle
                    // dominant) avec celle du cache standard du MÊME morceau, ce qui efface les
                    // artefacts métalliques et les fuites résiduelles du seul réseau. Une voix
                    // standard illisible ne bloque rien : la sortie MDX-Net est conservée telle quelle.
                    let weight = mdx_config().ensemble_mdx_weight;
                    let (el, er) = match decode_standard_vocals(&std_dir) {
                        Ok((hl, hr)) => ensemble_vocals_weighted(&hl, &hr, &vl, &vr, weight),
                        Err(e) => {
                            eprintln!(
                                "[stems] ensembling impossible (voix HTDemucs illisible : {e}), \
                                 sortie MDX-Net conservée"
                            );
                            (vl, vr)
                        }
                    };
                    write_wav_stereo_i16(&vocals_out, &el, &er, OUTPUT_RATE)?
                }
                Err(e) => {
                    eprintln!("[stems] affinage MDX-Net impossible ({e}), repli HTDemucs standard");
                    std::fs::copy(std_dir.join("vocals.wav"), &vocals_out)?;
                }
            }
        } else {
            eprintln!("[stems] mdx_vocal.onnx absent, repli HTDemucs standard");
            std::fs::copy(std_dir.join("vocals.wav"), &vocals_out)?;
        }
        // Télémétrie : celle du cache standard (même socle) ; recalcul seulement si elle manque.
        if std::fs::copy(
            std_dir.join(STEMS_META_FILENAME),
            sd.join(STEMS_META_FILENAME),
        )
        .is_err()
        {
            let _ = ensure_stems_meta(&sd, 0.0);
        }
        let _ = on_progress.send(1.0);
        Ok(())
    })
    .await
    .map_err(|e| Error::OnnxInference(format!("tâche Studio interrompue : {e}")))?;
    res?;
    cached_stem_paths_versioned(&studio_dir, &p, STUDIO_MODEL_VERSION)
        .ok_or_else(|| Error::OnnxInference("échec du Mode Studio (aucun WAV)".into()))
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-411 — Étape 4 : **pont externe facultatif** vers `UVR_CLI.exe` (Ultimate Vocal Remover 6).
//
// Si l'utilisateur possède déjà UVR6 sur son PC, la séparation vocale peut être déléguée à ses modèles
// lourds (BS-RoFormer / Mel-Band RoFormer) — sans rien embarquer : aucun Python, aucun binaire livré,
// aucun réseau. Sans exécutable, tout retombe sur le Mode Studio (ALC-409/410) puis HTDemucs standard.
// Le cache du pont est un TROISIÈME dossier (`stems-external\`), à côté de `stems-v7` et `stems-studio`.
// Sécurité : jamais de shell (`cmd /C`) — `std::process::Command::new(cli)` avec des arguments typés,
// un dossier de travail isolé par morceau et une durée maximale bornée.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════

/// Configuration JSON optionnelle du pont externe (`%LOCALAPPDATA%\AlcheMixII\models\`).
const EXTERNAL_CONFIG_FILENAME: &str = "external_separator.json";
/// Version de modèle du cache externe — distincte de `htdemucs-4s-onnx` et de la version Studio.
const EXTERNAL_MODEL_VERSION: &str = "htdemucs-4s-onnx+uvr-external";
/// Nom du dossier de travail isolé, créé DANS le cache externe du morceau (jamais ailleurs).
const EXTERNAL_TMP_DIR: &str = "uvr-run";
/// Bornes de la durée maximale d'exécution du pont externe (secondes).
const EXTERNAL_TIMEOUT_MIN: u64 = 30;
const EXTERNAL_TIMEOUT_MAX: u64 = 1_800;
/// Durée maximale par défaut (secondes).
const EXTERNAL_TIMEOUT_DEFAULT: u64 = 600;
/// Nom de l'exécutable recherché automatiquement.
const EXTERNAL_CLI_FILENAME: &str = "UVR_CLI.exe";

/// Configuration du pont externe — 100 % optionnelle, tout champ absent retombe sur un défaut propre.
#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(default)]
pub struct ExternalSeparatorConfig {
    /// Chemin explicite vers `UVR_CLI.exe` ; `None` (ou chemin inexistant) → recherche automatique.
    #[serde(alias = "cliPath")]
    pub cli_path: Option<String>,
    /// Modèle vocal configuré côté UVR (ex. `BS-Roformer-Viperx-1297.ckpt`), passé tel quel.
    #[serde(alias = "modelName")]
    pub model_name: Option<String>,
    /// Durée maximale d'exécution, bornée dans `30..=1800` (défaut `600`).
    #[serde(alias = "timeoutSecs")]
    pub timeout_secs: u64,
    /// Arguments supplémentaires ajoutés **tels quels** après les arguments du pont.
    #[serde(alias = "extraArgs")]
    pub extra_args: Vec<String>,
}

impl Default for ExternalSeparatorConfig {
    fn default() -> Self {
        Self {
            cli_path: None,
            model_name: None,
            timeout_secs: EXTERNAL_TIMEOUT_DEFAULT,
            extra_args: Vec::new(),
        }
    }
}

impl ExternalSeparatorConfig {
    /// Nettoyage et bornage : `timeout_secs` ramené dans `30..=1800`, chaînes vides → `None`,
    /// arguments vides écartés. Une configuration absurde n'est jamais une raison d'échouer.
    pub fn normalized(mut self) -> Self {
        self.timeout_secs = self.timeout_secs.clamp(EXTERNAL_TIMEOUT_MIN, EXTERNAL_TIMEOUT_MAX);
        self.cli_path = self
            .cli_path
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.model_name = self
            .model_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.extra_args = self
            .extra_args
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        self
    }
}

/// Lit `external_separator.json` dans un dossier donné : fichier absent ou illisible → défauts
/// complets, jamais d'erreur bloquante (même tolérance que le sidecar MDX-Net).
fn external_config_from(dir: &Path) -> ExternalSeparatorConfig {
    let Ok(raw) = std::fs::read_to_string(dir.join(EXTERNAL_CONFIG_FILENAME)) else {
        return ExternalSeparatorConfig::default();
    };
    match serde_json::from_str::<ExternalSeparatorConfig>(&raw) {
        Ok(c) => c.normalized(),
        Err(e) => {
            eprintln!("[stems] {EXTERNAL_CONFIG_FILENAME} illisible ({e}) — défauts du pont externe conservés");
            ExternalSeparatorConfig::default()
        }
    }
}

/// Configuration effective du pont externe (dossier des modèles).
fn external_config() -> ExternalSeparatorConfig {
    external_config_from(&models_dir())
}

/// Emplacements usuels de `UVR_CLI.exe` sous Windows (dossier d'installation d'UVR6, puis PATH).
fn external_auto_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
    let sub = ["Ultimate Vocal Remover", "UltimateVocalRemover", "UVR"];
    for base in [env("ProgramFiles"), env("ProgramFiles(x86)"), env("ProgramW6432")]
        .into_iter()
        .flatten()
    {
        for s in sub {
            out.push(Path::new(&base).join(s).join(EXTERNAL_CLI_FILENAME));
        }
    }
    if let Some(local) = env("LOCALAPPDATA") {
        for s in ["Programs", "Programs\\Ultimate Vocal Remover", "AlcheMixII\\models"] {
            out.push(Path::new(&local).join(s).join(EXTERNAL_CLI_FILENAME));
        }
    }
    if let Some(home) = env("USERPROFILE") {
        out.push(Path::new(&home).join(EXTERNAL_CLI_FILENAME));
        out.push(Path::new(&home).join("UVR").join(EXTERNAL_CLI_FILENAME));
    }
    if let Some(path) = env("PATH") {
        for d in path.split(';').map(str::trim).filter(|d| !d.is_empty()) {
            out.push(Path::new(d).join(EXTERNAL_CLI_FILENAME));
        }
    }
    out
}

/// Résolution de l'exécutable : chemin explicite s'il désigne un FICHIER réel, sinon premier emplacement
/// usuel existant (dossier d'installation UVR6, `PATH`). Aucune création de chemin, aucune modification
/// du disque — c'est une pure lecture.
fn resolve_external_cli_in(cfg: &ExternalSeparatorConfig, candidates: &[PathBuf]) -> Option<PathBuf> {
    if let Some(p) = cfg.cli_path.as_deref() {
        let path = PathBuf::from(p);
        if path.is_file() {
            return Some(path);
        }
        eprintln!("[stems] external separator: {p} introuvable — recherche automatique de {EXTERNAL_CLI_FILENAME}");
    }
    candidates.iter().find(|c| c.is_file()).cloned()
}

/// Résolution de l'exécutable du pont externe sur la machine réelle.
fn resolve_external_cli(cfg: &ExternalSeparatorConfig) -> Option<PathBuf> {
    resolve_external_cli_in(cfg, &external_auto_candidates())
}

/// Statut du pont externe (« Pont UVR6 »).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSeparatorStatus {
    pub available: bool,
    pub cli_path: Option<String>,
    pub model_name: Option<String>,
}

/// Statut du pont externe — jamais bloquant : un `UVR_CLI.exe` absent est un état NORMAL.
#[tauri::command]
pub fn get_external_separator_status() -> ExternalSeparatorStatus {
    let cfg = external_config();
    let cli = resolve_external_cli(&cfg);
    ExternalSeparatorStatus {
        available: cli.is_some(),
        cli_path: cli.map(|p| p.to_string_lossy().into_owned()),
        model_name: cfg.model_name.clone(),
    }
}

/// Racine du cache externe : dossier FRÈRE de `stems-v7` et de `stems-studio` — jamais partagé.
fn external_cache_root() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into());
    Path::new(&base).join("AlcheMixII").join("stems-external")
}
fn external_stems_dir_for_sha(sha: &str) -> PathBuf {
    external_cache_root().join(sha)
}

/// ALC-411 — construction PURE des arguments du pont externe : le morceau en entrée, le dossier de
/// sortie isolé, la forme WAV demandée (PCM 16 bits), le stem unique `Vocals`, puis le modèle vocal
/// configuré et enfin les arguments supplémentaires de l'utilisateur, ajoutés **tels quels**. Aucun
/// passage par un shell : chaque argument est un élément de liste, jamais une ligne de commande.
pub fn build_external_cli_args(
    input_path: &Path,
    output_dir: &Path,
    cfg: &ExternalSeparatorConfig,
) -> Vec<String> {
    let mut args = vec![
        input_path.to_string_lossy().into_owned(),
        output_dir.to_string_lossy().into_owned(),
        "--output_format=WAV".to_string(),
        "--wav_type=PCM_16".to_string(),
        "--single_stem=Vocals".to_string(),
    ];
    if let Some(m) = cfg.model_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        args.push(format!("--model_name={m}"));
    }
    for x in &cfg.extra_args {
        let t = x.trim();
        if !t.is_empty() {
            args.push(t.to_string());
        }
    }
    args
}

/// ALC-411 — repérage PURE de la voix dans un dossier de sortie externe : `vocals.wav` d'abord, puis
/// tout `*.wav` dont le nom contient `vocal` (conventions `*vocal*.wav` / `*(Vocals)*.wav`, insensible
/// à la casse), en **écartant** les dérivés non vocaux (`no_vocals`, `instrumental`, `karaoke`).
/// Un niveau de sous-dossier est exploré (certaines versions d'UVR écrivent un dossier par stem).
pub fn locate_external_vocal_wav(output_dir: &Path) -> Option<PathBuf> {
    let mut dirs = vec![output_dir.to_path_buf()];
    if let Ok(rd) = std::fs::read_dir(output_dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                dirs.push(p);
            }
        }
    }
    let mut exact: Option<PathBuf> = None;
    let mut candidates: Vec<PathBuf> = Vec::new();
    for d in dirs {
        let Ok(rd) = std::fs::read_dir(&d) else {
            continue;
        };
        for e in rd.flatten() {
            let p = e.path();
            if !p.is_file() {
                continue;
            }
            let name = p
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if !name.ends_with(".wav") || name.contains("no_vocal") || name.contains("instrumental")
                || name.contains("karaoke")
            {
                continue;
            }
            if name == "vocals.wav" {
                exact = Some(p);
            } else if name.contains("vocal") {
                candidates.push(p);
            }
        }
    }
    exact.or_else(|| {
        candidates.sort();
        candidates.into_iter().next()
    })
}

/// ALC-411 — normalisation PURE de la voix externe : longueur calée sur le morceau (troncature ou
/// zéro-padding), valeurs non finies neutralisées, bornage `-1.0..=1.0`. Le moteur de mashup suppose
/// des stems alignés sur le mix : un WAV externe plus court ou plus long ne doit pas décaler la voix.
pub fn normalize_external_vocal(l: &[f32], r: &[f32], target_len: usize) -> (Vec<f32>, Vec<f32>) {
    let n = l.len().min(r.len()).min(target_len);
    let mut out_l = vec![0.0f32; target_len];
    let mut out_r = vec![0.0f32; target_len];
    for i in 0..n {
        out_l[i] = if l[i].is_finite() { l[i].clamp(-1.0, 1.0) } else { 0.0 };
        out_r[i] = if r[i].is_finite() { r[i].clamp(-1.0, 1.0) } else { 0.0 };
    }
    (out_l, out_r)
}

/// ALC-411 — garantit le cache HTDemucs standard (`stems-v7`) du morceau : séparation complète si elle
/// manque (le cache standard est PARTAGÉ, jamais écrasé), sinon rien. Rend le mix décodé à 44,1 kHz,
/// dont les passes suivantes (Mode Studio, pont externe) ont besoin pour la longueur et l'inférence.
fn ensure_standard_cache(
    source: &str,
    std_dir: &Path,
    on_progress: Option<&dyn Fn(f32)>,
) -> Result<(Vec<f32>, Vec<f32>), Error> {
    let (l0, r0, rate) = decode_planar(Path::new(source))?;
    let (l, r) = resample_to_44100(&l0, &r0, rate);
    if cached_stem_paths(std_dir, source).is_none() {
        let reference_bpm = if l.is_empty() || l.len() != r.len() {
            0.0
        } else {
            let mono: Vec<f32> = l.iter().zip(&r).map(|(a, b)| (a + b) * 0.5).collect();
            crate::audio::bpm_of_mono(&mono)
        };
        run_separation(&l, &r, std_dir, on_progress, reference_bpm)?;
    } else if let Some(cb) = on_progress {
        cb(1.0);
    }
    Ok((l, r))
}

/// ALC-411 — exécution du pont externe : **jamais de shell**, `Command::new(cli)` + arguments typés,
/// sorties redirigées vers un journal du dossier de travail (aucun blocage de tube possible), attente
/// bornée par `timeout_secs` avec `try_wait`, et `kill()` propre à l'échéance. `None` = échec propre
/// (spawn impossible, attente impossible, dépassement de délai) : l'appelant bascule alors en repli.
fn run_external_separator(
    cli: &Path,
    args: &[String],
    workdir: &Path,
    log_path: &Path,
    timeout_secs: u64,
) -> Option<std::process::ExitStatus> {
    let log = std::fs::File::create(log_path).ok()?;
    let log2 = log.try_clone().ok()?;
    let mut child = std::process::Command::new(cli)
        .args(args)
        .current_dir(workdir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::from(log))
        .stderr(std::process::Stdio::from(log2))
        .spawn()
        .ok()?;
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_secs(timeout_secs.max(EXTERNAL_TIMEOUT_MIN));
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) => {}
            Err(_) => return None,
        }
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            eprintln!(
                "[stems] external separator fallback: dépassement du délai de {timeout_secs} s — processus interrompu"
            );
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Cache du pont externe déjà calculé pour ce fichier, sinon `None` — symétrique de
/// [`check_cached_stems_studio`], sur le dossier `stems-external`.
#[tauri::command]
pub fn check_cached_stems_external(path: String) -> Option<StemPaths> {
    let p = path.trim();
    if p.is_empty() {
        return None;
    }
    let Ok(sha) = sha256_hex_file(p) else {
        return None;
    };
    cached_stem_paths_versioned(&external_stems_dir_for_sha(&sha), p, EXTERNAL_MODEL_VERSION)
}

/// ALC-411 — **pont externe** vers `UVR_CLI.exe` (UVR6 déjà installé par l'utilisateur) : la voix est
/// déléguée aux modèles lourds du pont (BS-RoFormer / Mel-Band RoFormer), le socle instrumental
/// (`drums` / `bass` / `other`) vient du cache HTDemucs standard partagé, et le résultat vit dans
/// `stems-external\<sha256>\`. Chaque échec (exécutable absent, code retour non nul, délai dépassé,
/// WAV vocal introuvable ou illisible) journalise sa raison et bascule **proprement** sur
/// `separate_stems_studio` — qui contient elle-même le repli HTDemucs standard. AlcheMix II reste donc
/// pleinement autonome, sans rien embarquer.
#[tauri::command]
pub async fn separate_stems_external(
    path: String,
    on_progress: tauri::ipc::Channel<f32>,
) -> Result<StemPaths, Error> {
    let p = path.trim().to_string();
    if p.is_empty() {
        return Err(Error::InvalidInput("Chemin audio requis pour le pont externe".into()));
    }
    let sha = sha256_hex_file(&p)?;
    let ext_dir = external_stems_dir_for_sha(&sha);
    if let Some(sp) = cached_stem_paths_versioned(&ext_dir, &p, EXTERNAL_MODEL_VERSION) {
        return Ok(sp); // cache externe déjà calculé → retour immédiat
    }
    let cfg = external_config();
    let Some(cli) = resolve_external_cli(&cfg) else {
        eprintln!(
            "[stems] external separator fallback: {EXTERNAL_CLI_FILENAME} introuvable — repli Mode Studio / HTDemucs standard"
        );
        return separate_stems_studio(p, on_progress).await;
    };
    let std_dir = stems_dir_for_sha(&sha);
    let pl = p.clone();
    let ed = ext_dir.clone();
    let sd = std_dir.clone();
    let cli_run = cli.clone();
    let cfg_run = cfg.clone();
    // `Channel` n'est pas `Copy` : le clone alimente la tâche bloquante, l'original reste au repli.
    let ch = on_progress.clone();
    let ran = tauri::async_runtime::spawn_blocking(move || -> Result<bool, Error> {
        // 1) Socle instrumental : cache HTDemucs standard partagé (0.0..0.5 de la progression).
        let cbp = |q: f32| {
            let _ = ch.send(q * 0.5);
        };
        let (mix_l, _mix_r) = ensure_standard_cache(&pl, &sd, Some(&cbp))?;
        let target_len = mix_l.len();
        std::fs::create_dir_all(&ed)?;
        // 2) Dossier de travail ISOLÉ, propre au morceau : ni le cache standard, ni le Studio n'y touchent.
        let tmp = ed.join(EXTERNAL_TMP_DIR);
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp)?;
        let args = build_external_cli_args(Path::new(&pl), &tmp, &cfg_run);
        let log = tmp.join("uvr_cli.log");
        let Some(status) = run_external_separator(&cli_run, &args, &tmp, &log, cfg_run.timeout_secs)
        else {
            eprintln!("[stems] external separator fallback: exécution impossible — {}", cli_run.display());
            return Ok(false);
        };
        if !status.success() {
            eprintln!(
                "[stems] external separator fallback: code retour {} (journal {})",
                status.code().map(|c| c.to_string()).unwrap_or_else(|| "inconnu".into()),
                log.display()
            );
            return Ok(false);
        }
        let Some(found) = locate_external_vocal_wav(&tmp) else {
            eprintln!(
                "[stems] external separator fallback: aucun WAV vocal dans {}",
                tmp.display()
            );
            return Ok(false);
        };
        let (vl, vr, rate) = match decode_planar(&found) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("[stems] external separator fallback: voix externe illisible ({e})");
                return Ok(false);
            }
        };
        let (vl, vr) = resample_to_44100(&vl, &vr, rate);
        let (vl, vr) = normalize_external_vocal(&vl, &vr, target_len);
        write_wav_stereo_i16(&ed.join("vocals.wav"), &vl, &vr, OUTPUT_RATE)?;
        // 3) Le reste du socle est IDENTIQUE au cache standard (mêmes WAV, copiés).
        for n in ["drums", "bass", "other"] {
            std::fs::copy(sd.join(format!("{n}.wav")), ed.join(format!("{n}.wav")))?;
        }
        if std::fs::copy(sd.join(STEMS_META_FILENAME), ed.join(STEMS_META_FILENAME)).is_err() {
            let _ = ensure_stems_meta(&ed, 0.0);
        }
        let _ = ch.send(1.0);
        Ok(true)
    })
    .await
    .map_err(|e| Error::OnnxInference(format!("tâche externe interrompue : {e}")))?;
    if !ran? {
        // Repli non bloquant : Mode Studio (ALC-409/410), qui contient lui-même le repli HTDemucs.
        return separate_stems_studio(p, on_progress).await;
    }
    // Succès : le dossier de travail isolé (et son journal) n'a plus d'utilité.
    let _ = std::fs::remove_dir_all(ext_dir.join(EXTERNAL_TMP_DIR));
    cached_stem_paths_versioned(&ext_dir, &p, EXTERNAL_MODEL_VERSION)
        .ok_or_else(|| Error::OnnxInference("échec du pont externe (aucun WAV)".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static G: Mutex<()> = Mutex::new(());

    /// ALC-179 : signal stéréo synthétique 2 s @44,1 kHz — sinusoïde 440 Hz d'amplitude 0.5
    /// (les deux canaux), tel que spécifié par le gate acoustique ALC-179-2.
    fn synth2s() -> (Vec<f32>, Vec<f32>) {
        let n = OUTPUT_RATE as usize * 2;
        let mut l = Vec::with_capacity(n);
        let mut r = Vec::with_capacity(n);
        for i in 0..n {
            let t = i as f32 / OUTPUT_RATE as f32;
            let v = 0.5 * (2.0 * std::f32::consts::PI * 440.0 * t).sin();
            l.push(v);
            r.push(v);
        }
        (l, r)
    }

    /// ALC-184-3 (TDD) : le Wiener soft-mask atténue un composant ~8 kHz dominant dans other+drums
/// (bleed cymbales / guitares saturées Spaceman) tout en préservant un formant 440 Hz de la voix.
#[test]
    fn wiener_mask_attenuates_bleed_preserves_formant() {
        let rate = OUTPUT_RATE as f32; // 44 100
        let n = rate as usize * 2;
        let pi = std::f32::consts::PI;
        let mut voc = vec![0.0f32; n];
        let mut od = vec![0.0f32; n];
        for i in 0..n {
            let t = i as f32 / rate;
            voc[i] = 0.5 * (2.0 * pi * 440.0 * t).sin() + 0.15 * (2.0 * pi * 8000.0 * t).sin();
            od[i] = 0.6 * (2.0 * pi * 8000.0 * t).sin(); // other+drums dominent à 8 kHz
        }
        let proj = |x: &[f32], f: f32| -> f64 {
            let ph = 2.0 * pi * f;
            let mut acc = 0.0f64;
            let mut den = 0.0f64;
            for (i, v) in x.iter().enumerate() {
                let s = (ph * (i as f32 / rate)).sin() as f64;
                acc += *v as f64 * s;
                den += s * s;
            }
            if den > 0.0 { acc / den } else { 0.0 }
        };
        let o_440 = proj(&voc, 440.0).abs();
        let o_8k = proj(&voc, 8000.0).abs();
        let (ml, _mr) = wiener_soft_mask(&voc, &voc, &od, &od, 44_100);
        let m_440 = proj(&ml, 440.0).abs();
        let m_8k = proj(&ml, 8000.0).abs();
        assert!(
            m_440 > 0.8 * o_440,
            "formant 440 Hz préserve (m={m_440:.3}, orig={o_440:.3})"
        );
        assert!(
            m_8k < 0.5 * o_8k,
            "bleed 8 kHz atténué (m={m_8k:.3}, orig={o_8k:.3})"
        );
        assert!(
            m_8k > 0.0,
            "le masque ne doit pas annuler totalement (pas de trou spectral brutal)"
        );
    }

    /// ALC-185-2 (TDD) : avec K(f) par bande, l'atténuation d'un composant à 8 kHz (cymbale crash,
/// K=3.5) est PLUS forte que celle d'un composant à 1 kHz (formant, K=1.5) à dominance égale du bleed.
#[test]
    fn wiener_band_k_attenuates_8k_more_than_1k() {
        let rate = OUTPUT_RATE as f32;
        let n = rate as usize * 2;
        let pi = std::f32::consts::PI;
        let mut voc = vec![0.0f32; n];
        let mut od = vec![0.0f32; n];
        for i in 0..n {
            let t = i as f32 / rate;
            voc[i] = 0.1 * (2.0 * pi * 1000.0 * t).sin() + 0.1 * (2.0 * pi * 8000.0 * t).sin();
            od[i] = 0.5 * (2.0 * pi * 1000.0 * t).sin() + 0.5 * (2.0 * pi * 8000.0 * t).sin();
        }
        let proj = |x: &[f32], f: f32| -> f64 {
            let ph = 2.0 * pi * f;
            let mut acc = 0.0f64;
            let mut den = 0.0f64;
            for (i, v) in x.iter().enumerate() {
                let s = (ph * (i as f32 / rate)).sin() as f64;
                acc += *v as f64 * s;
                den += s * s;
            }
            if den > 0.0 { acc / den } else { 0.0 }
        };
        let a1_orig = proj(&voc, 1000.0).abs();
        let a8_orig = proj(&voc, 8000.0).abs();
        let (ml, _) = wiener_soft_mask(&voc, &voc, &od, &od, OUTPUT_RATE);
        let a1 = proj(&ml, 1000.0).abs();
        let a8 = proj(&ml, 8000.0).abs();
        let r1 = a1 / a1_orig.max(1e-9);
        let r8 = a8 / a8_orig.max(1e-9);
        assert!(
            r8 < r1,
            "attenuation 8 kHz doit depasser celle 1 kHz (r8={r8:.4}, r1={r1:.4})"
        );
        assert!(r8 < 0.05, "cymbale 8 kHz fortement attenuee (r8={r8:.4})");
    }

    /// ALC-185-2 (TDD) : le gate d'activité vocale atténue un passage purement instrumental de
    /// faible ratio (gain ~0.25 = -12 dB max) tout en laissant passer une entrée vocale à gain
    /// unitaire (>= 0.95).
    #[test]
    fn vocal_gate_attenuates_instrumental_preserves_voice() {
        let rate = OUTPUT_RATE as f32;
        let sr = rate as usize;
        let n = sr * 2;
        let pi = std::f32::consts::PI;
        let mut voc = vec![0.0f32; n];
        let mut inst = vec![0.0f32; n];
        for i in 0..n {
            let t = i as f32 / rate;
            let s440 = (2.0 * pi * 440.0 * t).sin();
            if t < 1.0 {
                voc[i] = 0.5 * s440; // voix dominante
                inst[i] = 0.1 * (2.0 * pi * 60.0 * t).sin();
            } else {
                voc[i] = 0.05 * s440; // simple bleed
                inst[i] = 1.0 * (2.0 * pi * 220.0 * t).sin(); // instrumental fort
            }
        }
        let (out_l, _) = apply_vocal_gate(&voc, &voc, &inst, &inst, OUTPUT_RATE);
        let rms = |x: &[f32], a: usize, b: usize| -> f64 {
            let s: f64 = x[a..b].iter().map(|v| (*v as f64) * (*v as f64)).sum();
            (s / (b - a) as f64).sqrt()
        };
        let rin0 = rms(&voc, 0, sr);
        let rout0 = rms(&out_l, 0, sr);
        assert!(
            rout0 >= 0.95 * rin0,
            "voix preservee (rout={rout0:.3}, rin={rin0:.3})"
        );
        let lo = sr + sr / 2;
        let rin1 = rms(&voc, lo, n);
        let rout1 = rms(&out_l, lo, n);
        assert!(
            rout1 < 0.5 * rin1,
            "passage instrumental attenue (rout1={rout1:.3}, rin1={rin1:.3})"
        );
    }

    /// Gate ALC-174-1 : inférence ONNX réelle sur 2 s → 4 WAV non vides + rechargement cache.
    #[test]
    fn stems_2s_4_wavs_and_cache() {
        let _g = G.lock().unwrap();
        let tmp = std::env::temp_dir().join("alchemix-stems-2s");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let (l, r) = synth2s();
        let inwav = tmp.join("in.wav");
        write_wav_stereo_i16(&inwav, &l, &r, OUTPUT_RATE).unwrap();
        let sha = sha256_hex_file(inwav.to_str().unwrap()).unwrap();
        let cache = stems_dir_for_sha(&sha);
        let _ = std::fs::remove_dir_all(&cache);

        run_separation(&l, &r, &cache, None, 0.0).expect("séparation ONNX doit réussir");

        // ALC-181 : intégrité de l'en-tête WAV (régression bitsPerSample=2 → bourdonnement saturé).
        for name in ["drums", "bass", "other", "vocals"] {
            let h = std::fs::read(cache.join(format!("{name}.wav"))).unwrap();
            let u16at = |o: usize| u16::from_le_bytes([h[o], h[o + 1]]);
            assert_eq!(u16at(20), 1, "{name}.wav : audioFmt doit être PCM");
            assert_eq!(u16at(22), 2, "{name}.wav : doit être stéréo");
            assert_eq!(u16at(32), 4, "{name}.wav : blockAlign=4 (PCM16 stéréo)");
            assert_eq!(
                u16at(34),
                16,
                "{name}.wav : bitsPerSample=16 — régression en-tête ALC-181"
            );
        }

        // ALC-179 : GATE ACOUSTIQUE — une sortie silencieuse (échantillons ~0) doit faire échouer le test.
        // C'est exactement la régression réelle (garde overlap-add `w > 1e-3` vs wsum ~1e-5 → WAV à 0).
        // Mesure directe du PCM i16 (offset entête 44) : indépendante de symphonia, et conforme au
        // critère « > 1 600 en i16 » (0,05 × 32767 ≈ 1638). Un WAV silencieux → échec strict.
        let mut global_peak_i16: i64 = 0;
        for name in ["vocals", "drums", "bass", "other"] {
            let p = cache.join(format!("{name}.wav"));
            assert!(p.exists(), "{name} manquant dans le cache");
            let raw = std::fs::read(&p).unwrap_or_else(|_| panic!("{name}.wav doit être lisible"));
            assert!(raw.len() > 44, "{name} ne contient que l'entête WAV");
            let mut mx: i64 = 0;
            for chunk in raw[44..].chunks_exact(2) {
                let s = i16::from_le_bytes([chunk[0], chunk[1]]) as i64;
                mx = mx.max(s.abs());
            }
            global_peak_i16 = global_peak_i16.max(mx);
            eprintln!("[GATE] {name}.wav max_i16={mx}");
        }
        assert!(
            global_peak_i16 > 1600,
            "gate acoustique ALC-179 : stems SILENCIEUX (max_i16={global_peak_i16} ≤ 1600) — WAV ~0 malgré sortie modèle non nulle"
        );

        let re = check_cached_stems(inwav.to_str().unwrap().to_string());
        assert!(re.is_some(), "check_cached_stems doit retrouver les stems");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// ALC-181-2 — GATE de séparation multi-sources (remplace le test sinusoïdal trop permissif).
    /// Signal synthétique réaliste 7,8 s (kick 60 Hz pulsé + basse 110 Hz + formants vocaux modulés
    /// 300-2500 Hz + 4 zones de silence), séparation réelle via run_separation → 4 WAV :
    ///  ① en-tête WAV exact (PCM stéréo 44,1 kHz — bitsPerSample=16, régression ALC-181) ;
    ///  ② zones silencieuses → silence dans CHAQUE stem (rms < 0.005, aucun bourdonnement) ;
    ///  ③ kick 60 Hz majoritairement dans drums (bande sub 30-90 Hz > 0.4) ;
    ///  ④ basse 110 Hz majoritairement dans bass (bande low 90-180 Hz > 0.6) ;
    ///  ⑤ formants 400-2400 Hz majoritairement dans vocals/other.
    /// Journalise aussi le contrat I/O réel du modèle (1 entrée `mix`, 1 sortie `sources`).
    #[test]
    fn stems_multisource_separation_gate() {
        let _g = G.lock().unwrap();
        let sr = OUTPUT_RATE as usize;
        let seg = SEGMENT;
        let pi = std::f64::consts::PI;

        // ① Contrat I/O réel du modèle
        let mut guard = session_guard().unwrap();
        let sess = guard.as_mut().unwrap();
        eprintln!("[A181] === session.inputs() ===");
        for inp in sess.inputs() {
            eprintln!(
                "[A181]   in name={:?} tensor_type={:?} shape={:?}",
                inp.name(),
                inp.dtype().tensor_type(),
                inp.dtype().tensor_shape().map(|s| s.to_vec()),
            );
        }
        eprintln!("[A181] === session.outputs() ===");
        for out in sess.outputs() {
            eprintln!(
                "[A181]   out name={:?} tensor_type={:?} shape={:?}",
                out.name(),
                out.dtype().tensor_type(),
                out.dtype().tensor_shape().map(|s| s.to_vec()),
            );
        }

        // ③ Signal multi-sources réaliste (7,8 s = 1 fenêtre), stéréo L=R.
        let mut l = vec![0f32; seg];
        let mut r = vec![0f32; seg];
        // Zones silencieuses d'entrée : 0,0-0,5 s | 1,5-2,5 s | 4,0-5,0 s | 6,8-7,8 s
        let sil: [std::ops::Range<usize>; 4] =
            [0..sr / 2, (3 * sr / 2)..(5 * sr / 2), (4 * sr)..(5 * sr), (34 * sr / 5)..seg];
        for k in 0..6usize {
            // kick 60 Hz pulsé (0,5-1,5 s)
            let t0 = sr / 2 + k * (sr / 6);
            for i in 0..(sr / 8) {
                let t = i as f32 / sr as f32;
                let v = 0.5 * (-t * 30.0).exp() * (2.0 * pi as f32 * 60.0 * t).sin();
                if t0 + i < seg {
                    l[t0 + i] += v;
                    r[t0 + i] += v;
                }
            }
        }
        for i in (5 * sr / 2)..(4 * sr) {
            // basse 110 Hz continue (2,5-4,0 s)
            let t = i as f32 / sr as f32;
            let v = 0.3 * (2.0 * pi as f32 * 110.0 * t).sin();
            l[i] += v;
            r[i] += v;
        }
        for i in (5 * sr)..(34 * sr / 5) {
            // formants vocaux modulés 400-2400 Hz (5,0-6,8 s) : AM ~6 Hz + vibrato ~5 Hz
            let t = i as f32 / sr as f32;
            let am = 0.5 + 0.5 * (2.0 * pi as f32 * 6.0 * t).sin();
            let vib = 1.0 + 0.03 * (2.0 * pi as f32 * 5.0 * t).sin();
            let mut v = 0.0f32;
            for (f, a) in [(400.0f32, 0.5f32), (800.0, 0.4), (1200.0, 0.3), (1800.0, 0.25), (2400.0, 0.15)]
            {
                v += a * am * (2.0 * pi as f32 * f * vib * t).sin();
            }
            v *= 0.12;
            l[i] += v;
            r[i] += v;
        }
        let rms_f = |x: &[f32]| {
            (x.iter().map(|v| (*v as f64) * (*v as f64)).sum::<f64>() / x.len() as f64).sqrt()
        };
        eprintln!(
            "[A181] INPUT: max_abs={:.4} rms={:.4} rms_kick={:.3} rms_bass={:.3} rms_form={:.3}",
            l.iter().fold(0f32, |m, &x| m.max(x.abs())),
            rms_f(&l),
            rms_f(&l[sr / 2..(3 * sr / 2)]),
            rms_f(&l[5 * sr / 2..4 * sr]),
            rms_f(&l[5 * sr..34 * sr / 5]),
        );

        drop(guard);
        // Chemin de production exact : run_separation écrit les 4 WAV réels.
        let tmp = std::env::temp_dir().join(format!("alc181-ms-gate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        run_separation(&l, &r, &tmp, None, 0.0).unwrap();

        let read_itl = |p: &std::path::Path| -> Vec<f32> {
            let raw = std::fs::read(p).unwrap();
            let mut v = Vec::with_capacity((raw.len() - 44) / 2);
            for c in raw[44..].chunks_exact(2) {
                v.push(i16::from_le_bytes([c[0], c[1]]) as f32 / 32767.0);
            }
            v
        };
        let silrms = |st: &[f32], a: &std::ops::Range<usize>| {
            let mut s2 = 0.0f64;
            let mut c = 0usize;
            for i in a.clone() {
                if i * 2 + 1 < st.len() {
                    let x = st[2 * i] as f64;
                    let y = st[2 * i + 1] as f64;
                    s2 += x * x + y * y;
                    c += 2;
                }
            }
            (s2 / c.max(1) as f64).sqrt()
        };
        let mut bands_by_stem: Vec<[f64; 4]> = Vec::new();
        for (si, name) in ["drums", "bass", "other", "vocals"].iter().enumerate() {
            let p = tmp.join(format!("{name}.wav"));
            // ① Intégrité de l'en-tête WAV (régression ALC-181 : bitsPerSample valait 2 → bourdonnement).
            let h = std::fs::read(&p).unwrap();
            let u16at = |o: usize| u16::from_le_bytes([h[o], h[o + 1]]);
            let u32at = |o: usize| u32::from_le_bytes([h[o], h[o + 1], h[o + 2], h[o + 3]]);
            assert!(h.len() > 44, "{name}.wav : en-tête trop court");
            assert_eq!(u16at(20), 1, "{name}.wav : audioFmt doit être PCM");
            assert_eq!(u16at(22), 2, "{name}.wav : doit être stéréo");
            assert_eq!(u32at(24), OUTPUT_RATE as u32, "{name}.wav : taux 44,1 kHz attendu");
            assert_eq!(u16at(32), 4, "{name}.wav : blockAlign=4 (PCM16 stéréo)");
            assert_eq!(
                u16at(34),
                16,
                "{name}.wav : bitsPerSample=16 — régression en-tête ALC-181 (grondement saturé en écoute)"
            );
            let st = read_itl(&p);
            let sils = [
                silrms(&st, &sil[0]),
                silrms(&st, &sil[1]),
                silrms(&st, &sil[2]),
                silrms(&st, &sil[3]),
            ];
            // ② silence de l'entrée → silence du stem (zéro bourdonnement généré).
            assert!(
                sils[0] < 0.005 && sils[1] < 0.005 && sils[2] < 0.005 && sils[3] < 0.005,
                "{name}.wav : bruit généré dans les zones silencieuses rms=[{:.4},{:.4},{:.4},{:.4}]",
                sils[0], sils[1], sils[2], sils[3]
            );
            let bands = spectral_band_share(&st, sr);
            eprintln!(
                "[GATE] {} (index {si}): silence=[{:.4},{:.4},{:.4},{:.4}] bands[sub={:.3} low={:.3} form={:.3} rest={:.3}]",
                name, sils[0], sils[1], sils[2], sils[3], bands[0], bands[1], bands[2], bands[3],
            );
            bands_by_stem.push(bands);
        }
        let d = bands_by_stem[0]; // drums
        let b = bands_by_stem[1]; // bass
        let o = bands_by_stem[2]; // other
        let v = bands_by_stem[3]; // vocals
        // ③ kick 60 Hz → drums (bande sub 30-90 Hz prépondérante)
        assert!(
            d[0] > 0.4 && d[0] > b[0] && d[0] > o[0] && d[0] > v[0],
            "gate ALC-181 : kick 60 Hz mal routé (drums.sub={:.3}, bass.sub={:.3}, other.sub={:.3}, vocals.sub={:.3})",
            d[0], b[0], o[0], v[0]
        );
        // ④ basse 110 Hz → bass (bande low 90-180 Hz prépondérante)
        assert!(
            b[1] > 0.6 && b[1] > d[1] && b[1] > o[1] && b[1] > v[1],
            "gate ALC-181 : basse 110 Hz mal routée (bass.low={:.3})",
            b[1]
        );
        // ⑤ formants 400-2400 Hz → vocals/other (vs drums/bass)
        assert!(
            (o[2] + v[2]) > 1.5 * (d[2] + b[2]),
            "gate ALC-181 : formants vocaux mal routés (other.form={:.3}, vocals.form={:.3}, drums.form={:.3}, bass.form={:.3})",
            o[2], v[2], d[2], b[2]
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Répartition spectrale (magnitude²) d'un stem stéréo entrelacé [L,R,…] en 4 bandes :
    /// [0] sub 30-90 Hz (kick), [1] low 90-180 Hz (basse), [2] formants 300-2600 Hz (voix), [3] reste.
    /// Frames de 16384 éch. (Hann), hop 8192, FFT rustfft, mix mono. Parts normalisées (somme = 1).
    fn spectral_band_share(interleaved: &[f32], rate: usize) -> [f64; 4] {
        use rustfft::{num_complex::Complex, FftPlanner};
        const FFT: usize = 16384;
        const HOP: usize = 8192;
        let n = interleaved.len() / 2;
        if n < FFT {
            return [0.0; 4];
        }
        let mut mono: Vec<f64> = Vec::with_capacity(n);
        for i in 0..n {
            mono.push((interleaved[2 * i] as f64 + interleaved[2 * i + 1] as f64) * 0.5);
        }
        let mut hann = [0.0f64; FFT];
        for (i, h) in hann.iter_mut().enumerate() {
            *h = 0.5 * (1.0 - (2.0 * std::f64::consts::PI * i as f64 / (FFT as f64 - 1.0)).cos());
        }
        let mut planner = FftPlanner::new();
        let fft = planner.plan_fft_forward(FFT);
        let mut pow = vec![0.0f64; FFT / 2];
        let mut start = 0usize;
        while start + FFT <= n {
            let mut buf: Vec<Complex<f32>> = (0..FFT)
                .map(|k| Complex::new((mono[start + k] * hann[k]) as f32, 0.0))
                .collect();
            fft.process(&mut buf);
            for b in 0..FFT / 2 {
                let re = buf[b].re as f64;
                let im = buf[b].im as f64;
                pow[b] += re * re + im * im;
            }
            start += HOP;
        }
        let bin_hz = rate as f64 / FFT as f64;
        let mut bands = [0.0f64; 4];
        for (b, p) in pow.iter().enumerate() {
            let f = b as f64 * bin_hz;
            let idx = if (30.0..90.0).contains(&f) {
                0
            } else if (90.0..180.0).contains(&f) {
                1
            } else if (300.0..2600.0).contains(&f) {
                2
            } else {
                3
            };
            bands[idx] += p;
        }
        let total: f64 = bands.iter().sum();
        if total > 0.0 {
            for x in bands.iter_mut() {
                *x /= total;
            }
        }
        bands
    }
    // (Le test de diagnostic ALC-179-1 a été exécuté puis retiré après capture des faits.
    //  Le gate acoustique strict est ci-dessus.)

    /// ALC-180-1 : diagnostic de FIDÉLITÉ — somme des 4 WAV générés vs signal d'entrée.
    /// Lit le PCM i16 brut des WAV, somme les 4 stems par canal, compare au signal original
    /// par corrélation de Pearson + RMS + pic. Compare fenêtre UNIQUE (2 s) vs MULTI-fenêtres (10 s).
    fn wav_i16_stereo_to_f32(path: &std::path::Path) -> (Vec<f32>, Vec<f32>) {
        let raw = std::fs::read(path).unwrap();
        let mut l = Vec::new();
        let mut r = Vec::new();
        for chunk in raw[44..].chunks_exact(4) {
            let ls = i16::from_le_bytes([chunk[0], chunk[1]]) as f32 / 32767.0;
            let rs = i16::from_le_bytes([chunk[2], chunk[3]]) as f32 / 32767.0;
            l.push(ls);
            r.push(rs);
        }
        (l, r)
    }
    fn pearson(a: &[f32], b: &[f32]) -> f64 {
        let n = a.len().min(b.len());
        let ma = a[..n].iter().map(|x| *x as f64).sum::<f64>() / n as f64;
        let mb = b[..n].iter().map(|x| *x as f64).sum::<f64>() / n as f64;
        let mut num = 0.0;
        let mut da = 0.0;
        let mut db = 0.0;
        for i in 0..n {
            let x = a[i] as f64 - ma;
            let y = b[i] as f64 - mb;
            num += x * y;
            da += x * x;
            db += y * y;
        }
        num / (da * db).sqrt()
    }

    #[test]
    fn stems_reconstruction_fidelity_gate() {
        let _g = G.lock().unwrap();
        let sr = OUTPUT_RATE as usize;
        // Composite stéréo multi-fenêtres (10 s, ~2 fenêtres chevauchantes WOLA) : L=440 Hz/0.5, R=880 Hz/0.5.
        let n = sr * 10;
        let mut l = vec![0f32; n];
        let mut r = vec![0f32; n];
        for i in 0..n {
            let t = i as f32 / sr as f32;
            l[i] = 0.5 * (2.0 * std::f32::consts::PI * 440.0 * t).sin();
            r[i] = 0.5 * (2.0 * std::f32::consts::PI * 880.0 * t).sin();
        }
        let tmp = std::env::temp_dir().join("alchemix-fidelity-gate");
        let _ = std::fs::remove_dir_all(&tmp);
        run_separation(&l, &r, &tmp, None, 0.0).unwrap();
        let mut sl = vec![0f32; n];
        let mut srr = vec![0f32; n];
        for name in ["drums", "bass", "other", "vocals"] {
            let (dl, dr) = wav_i16_stereo_to_f32(&tmp.join(format!("{name}.wav")));
            for (i, v) in dl.iter().enumerate() {
                if i < n {
                    sl[i] += v;
                }
            }
            for (i, v) in dr.iter().enumerate() {
                if i < n {
                    srr[i] += v;
                }
            }
        }
        let pl = pearson(&sl, &l);
        let pr = pearson(&srr, &r);
        let cross = pearson(&sl, &r); // L_sum vs R_original → doit être < pl (canaux non permutés)
        let pk = sl.iter().fold(0.0f32, |a, &x| a.max(x.abs()));
        let pk_i16 = (pk * 32767.0) as i64;
        eprintln!(
            "[GATE] fidelity pearson_L={pl:.4} pearson_R={pr:.4} cross_LvsR={cross:.4} peak_L_sum={pk:.4} peak_i16={pk_i16}"
        );
        assert!(
            pl > 0.95 && pr > 0.95,
            "gate fidélité ALC-180 : pearson L={pl:.4} / R={pr:.4} ≤ 0.95 (séparation non fidèle)"
        );
        assert!(
            pk >= 0.35 && pk <= 0.65,
            "gate fidélité ALC-180 : pic de la somme={pk:.4} hors [0.35,0.65]"
        );
        assert!(
            pk_i16 >= 11400 && pk_i16 <= 21300,
            "gate fidélité ALC-180 : pic i16={pk_i16} hors [11400,21300]"
        );
        assert!(
            cross < pl,
            "gate fidélité ALC-180 : canaux L/R possiblement permutés (L_sum vs R_orig={cross:.4} ≥ L vs L_orig={pl:.4})"
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

#[cfg(test)]
mod tests_alc176_isolation {
    use super::{
        apply_gain, export_stems_to_folder, sha256_hex_file, stems_dir_for_sha, tensor_offset,
        write_wav_stereo_i16, OUTPUT_RATE,
    };

    /// ALC-176 : layout mémoire [1,4,2,seg] ordre C — la VOIX (indice 3 canonique HTDemucs)
    /// occupe les 2 derniers segments [6seg, 8seg) ; aucun chevauchement avec drums/bass/other.
    #[test]
    fn tensor_layout_offsets_htdemucs_voices_last() {
        let seg = 343_980usize;
        assert_eq!(tensor_offset(0, 0, 0, seg), 0); // drums L
        assert_eq!(tensor_offset(1, 0, 0, seg), 2 * seg); // bass L
        assert_eq!(tensor_offset(2, 0, 0, seg), 4 * seg); // other L
        assert_eq!(tensor_offset(3, 0, 0, seg), 6 * seg); // VOIX L
        assert_eq!(tensor_offset(3, 1, 0, seg), 7 * seg); // VOIX R (canal c=1 → +seg)
        assert_eq!(tensor_offset(3, 1, seg - 1, seg), 8 * seg - 1); // dernier échantillon VOIX R
    }

    /// ALC-176 : mute vocals (gain=0.0) → la sortie vocale est STRICTEMENT nulle (max abs == 0).
    #[test]
    fn mute_vocals_zeroes_output() {
        let mut vocals = vec![0.61f32; 8192]; // signal vocal non nul
        apply_gain(&mut vocals, 0.0);
        let max_abs = vocals.iter().fold(0.0f32, |m, &x| m.max(x.abs()));
        assert_eq!(max_abs, 0.0, "gain 0 doit donner une sortie strictement nulle");
        // Garde-fou : gain 1 laisse le signal intact.
        let mut kept = vec![0.25f32; 128];
        apply_gain(&mut kept, 1.0);
        assert_eq!(kept.iter().fold(0.0f32, |m, &x| m.max(x.abs())), 0.25);
    }

    /// ALC-177 : `export_stems_to_folder` copie les 4 WAV du cache et les renomme
    /// proprement (`<préfixe assaini> - <stem>.wav`) dans le dossier cible.
    #[test]
    fn export_stems_copies_4_wavs() {
        use std::path::Path;
        let tmp = std::env::temp_dir().join(format!("alchemix_export_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        // Cache stems factice (mêmes helpers que la séparation réelle).
        let src = tmp.join("in.wav");
        write_wav_stereo_i16(&src, &[0.0f32; 8], &[0.0f32; 8], OUTPUT_RATE).unwrap();
        let sha = sha256_hex_file(src.to_str().unwrap()).unwrap();
        let cache = stems_dir_for_sha(&sha);
        std::fs::create_dir_all(&cache).unwrap();
        for n in ["vocals", "drums", "bass", "other"] {
            let p = cache.join(format!("{n}.wav"));
            write_wav_stereo_i16(&p, &[0.1f32; 4], &[0.1f32; 4], OUTPUT_RATE).unwrap();
        }

        let dest = tmp.join("dest_out");
        // Préfixe volontairement « sale » pour tester l'assainissement Windows.
        let out = export_stems_to_folder(
            src.to_string_lossy().into(),
            dest.to_string_lossy().into(),
            Some("Artiste: Titre? - 01".into()),
        )
        .unwrap();
        assert_eq!(out.len(), 4);
        for (i, name) in ["vocals", "drums", "bass", "other"].iter().enumerate() {
            let expect = dest.join(format!("Artiste Titre - 01 - {name}.wav"));
            assert!(expect.exists(), "WAV exporté manquant : {name}");
            assert_eq!(Path::new(&out[i]), expect.as_path());
        }

        let _ = std::fs::remove_dir_all(&cache);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

#[cfg(test)]
mod tests_alc319_meta {
    use super::{
        ensure_stems_meta, stems_meta_bpm_is_coherent, write_wav_stereo_i16, OUTPUT_RATE,
        STEMS_META_FILENAME,
    };
    use crate::audio::StemsTelemetry;

    /// ALC-319 : cohérence du BPM d'un cache — octaves binaires acceptées, accrochages non binaires
    /// refusés (c'est ce qui distingue un cache v1 « 163,4 vs 130,3 » d'un vrai passage à l'octave).
    #[test]
    fn cache_bpm_coherence_accepts_binary_octaves_rejects_non_binary_ratios() {
        let reference = 130.3_f64;
        assert!(stems_meta_bpm_is_coherent(Some(130.3), reference)); // identique
        assert!(stems_meta_bpm_is_coherent(Some(129.0), reference)); // −1 % (arrondi du cache)
        assert!(stems_meta_bpm_is_coherent(Some(145.0), reference)); // +11,3 % (dans ±12 %)
        assert!(stems_meta_bpm_is_coherent(Some(260.6), reference)); // ×2
        assert!(stems_meta_bpm_is_coherent(Some(65.15), reference)); // ÷2
        assert!(!stems_meta_bpm_is_coherent(Some(162.9), reference), "×1,25 (cache v1) refusé");
        assert!(!stems_meta_bpm_is_coherent(Some(104.2), reference), "×0,80 refusé");
        assert!(!stems_meta_bpm_is_coherent(Some(173.3), reference), "×1,33 refusé");
        assert!(!stems_meta_bpm_is_coherent(None, reference), "bpm absent → recalcul");
        assert!(!stems_meta_bpm_is_coherent(Some(0.0), reference), "bpm nul → recalcul");
        assert!(!stems_meta_bpm_is_coherent(Some(f64::NAN), reference), "bpm NaN → recalcul");
        // Sans référence exploitable on ne juge pas (comportement ALC-253-1 conservé).
        assert!(stems_meta_bpm_is_coherent(Some(999.0), 0.0));
        assert!(stems_meta_bpm_is_coherent(None, f64::NAN));
    }

    /// ALC-319 : non-régression sur la dispersion RÉELLE des références BPM du poste — 10 morceaux
    /// (4 « Sources » de la librairie + 6 mashups archivés), BPM obtenus par `audio::analyze`.
    /// Confirme, pour chaque référence réelle : ±12 % (borne INCLUSIVE) et octaves ×2/÷2 acceptés ;
    /// accrochages NON binaires (×1,25 / ×0,80 / ×4/3 / ×2,5) et hors-tolérance refusés.
    #[test]
    fn cache_bpm_coherence_real_morceaux_spread() {
        const REFS: [f64; 10] = [145.0, 107.3, 91.6, 83.3, 83.2, 111.2, 129.7, 91.4, 120.1, 125.4];
        for r in REFS {
            assert!(stems_meta_bpm_is_coherent(Some(r), r), "réf {r} : identique accepté");
            assert!(stems_meta_bpm_is_coherent(Some(r * 1.119), r), "réf {r} : +11,9 % accepté");
            assert!(stems_meta_bpm_is_coherent(Some(r * 0.881), r), "réf {r} : −11,9 % accepté");
            assert!(stems_meta_bpm_is_coherent(Some(r * 1.12), r), "réf {r} : +12 % borne inclusive");
            assert!(stems_meta_bpm_is_coherent(Some(r * 2.0), r), "réf {r} : octave ×2 acceptée");
            assert!(stems_meta_bpm_is_coherent(Some(r / 2.0), r), "réf {r} : octave ÷2 acceptée");
            assert!(!stems_meta_bpm_is_coherent(Some(r * 1.25), r), "réf {r} : ×1,25 non binaire refusé");
            assert!(!stems_meta_bpm_is_coherent(Some(r * 0.80), r), "réf {r} : ×0,80 non binaire refusé");
            assert!(!stems_meta_bpm_is_coherent(Some(r * (4.0 / 3.0)), r), "réf {r} : ×4/3 refusé");
            assert!(!stems_meta_bpm_is_coherent(Some(r * 1.121), r), "réf {r} : +12,1 % hors tolérance");
            assert!(!stems_meta_bpm_is_coherent(Some(r * 2.5), r), "réf {r} : ×2,5 non binaire refusé");
        }
    }

    /// ALC-319 : `ensure_stems_meta` recalcule et écrase sur disque un cache au BPM biaisé ET sans
    /// downbeat ; le `stems_meta.json` réécrit doit porter un BPM dans la fenêtre fondamentale et un
    /// `first_downbeat_seconds` > 0 alors que le signal percussif démarre après 80 ms de silence.
    #[test]
    fn ensure_stems_meta_recomputes_biased_cache_and_writes_real_downbeat() {
        let sr = OUTPUT_RATE as usize;
        let seconds = 8.0_f64;
        let n = (sr as f64 * seconds) as usize;
        let bpm = 120.0_f64;
        let silence = 0.08_f64; // silence d'encodage initial
        let mut drums = vec![0.0f32; n];
        let mut bass = vec![0.0f32; n];
        let mut t = silence;
        while t + 0.3 < seconds {
            let i0 = (t * sr as f64) as usize;
            let dur = ((0.25 * sr as f64) as usize).min(n - i0);
            for i in 0..dur {
                let env = (-(i as f64) / (0.08 * sr as f64)).exp();
                let s55 = (2.0 * std::f64::consts::PI * 55.0 * i as f64 / sr as f64).sin();
                let s80 = (2.0 * std::f64::consts::PI * 80.0 * i as f64 / sr as f64).sin();
                drums[i0 + i] += (0.9 * env * s55) as f32;
                bass[i0 + i] += (0.6 * env * s80) as f32;
            }
            t += 60.0 / bpm;
        }
        // `other` : accord A mineur (220/261,6/329,6 Hz) — clé exploitable, aucun impact sur le BPM.
        let mut other = vec![0.0f32; n];
        for i in 0..n {
            let x = i as f64 / sr as f64;
            let v = (2.0 * std::f64::consts::PI * 220.0 * x).sin()
                + (2.0 * std::f64::consts::PI * 261.63 * x).sin()
                + (2.0 * std::f64::consts::PI * 329.63 * x).sin();
            other[i] = (0.25 * v) as f32;
        }
        let vocals = vec![0.0f32; n]; // instrumental → densité vocale nulle

        let dir = std::env::temp_dir().join(format!("alchemix_alc319_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        write_wav_stereo_i16(&dir.join("drums.wav"), &drums, &drums, OUTPUT_RATE).unwrap();
        write_wav_stereo_i16(&dir.join("bass.wav"), &bass, &bass, OUTPUT_RATE).unwrap();
        write_wav_stereo_i16(&dir.join("other.wav"), &other, &other, OUTPUT_RATE).unwrap();
        write_wav_stereo_i16(&dir.join("vocals.wav"), &vocals, &vocals, OUTPUT_RATE).unwrap();

        // Cache POISONNÉ : v2, BPM ×1,25 (150,0 pour un morceau à 120,0) et AUCUN downbeat.
        let poisoned = StemsTelemetry {
            bpm: Some(150.0),
            telemetry_version: 2,
            calibrated_at: "2026-01-01T00:00:00Z".to_string(),
            ..Default::default()
        };
        std::fs::write(
            dir.join(STEMS_META_FILENAME),
            serde_json::to_vec(&poisoned).unwrap(),
        )
        .unwrap();

        ensure_stems_meta(&dir, 120.0).unwrap();

        let bytes = std::fs::read(dir.join(STEMS_META_FILENAME)).unwrap();
        let tel: StemsTelemetry = serde_json::from_slice(&bytes).unwrap();
        let rewritten = tel.bpm.expect("le recalcul doit écrire un BPM");
        assert!(rewritten != 150.0, "le BPM biaisé ×1,25 doit avoir disparu");
        assert!(
            rewritten >= crate::audio::FUNDAMENTAL_LO_BPM && rewritten <= crate::audio::FUNDAMENTAL_HI_BPM,
            "BPM réécrit dans la fenêtre fondamentale 68-148, obtenu {rewritten}"
        );
        assert!((rewritten - bpm).abs() <= 12.0, "≈120 BPM attendu (±12), obtenu {rewritten:.2}");
        let downbeat = tel.first_downbeat_seconds.expect("downbeat réécrit");
        assert!(
            downbeat > 0.0 && (downbeat - silence).abs() < 0.05,
            "downbeat ≈0,080 s attendu (silence d'encodage ignoré), obtenu {downbeat:.3}"
        );
        assert_eq!(tel.telemetry_version, 2, "version de schéma conservée");

        // Second passage : le cache est désormais sain → idempotent (aucune réécriture nécessaire).
        let before = std::fs::read(dir.join(STEMS_META_FILENAME)).unwrap();
        ensure_stems_meta(&dir, 120.0).unwrap();
        let after = std::fs::read(dir.join(STEMS_META_FILENAME)).unwrap();
        assert_eq!(before, after, "cache cohérent → lecture seule (pas de recalcul)");

        // Troisième passage : downbeat effacé (0.0) → purge + recalcul complet, malgré un bpm cohérent.
        let mut cleared: StemsTelemetry = serde_json::from_slice(&before).unwrap();
        cleared.first_downbeat_seconds = Some(0.0);
        std::fs::write(
            dir.join(STEMS_META_FILENAME),
            serde_json::to_vec(&cleared).unwrap(),
        )
        .unwrap();
        ensure_stems_meta(&dir, 120.0).unwrap();
        let fixed: StemsTelemetry =
            serde_json::from_slice(&std::fs::read(dir.join(STEMS_META_FILENAME)).unwrap()).unwrap();
        assert!(
            fixed.first_downbeat_seconds.map_or(false, |d| d > 0.0),
            "downbeat nul → recalcul (les grilles de phase en dépendent)"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-409 — tests du « Mode Studio » MDX-Net : lois spectrales PURES, cache isolé, repli sûr.
// Aucun fichier `.onnx` requis : les tests n'exercent que la STFT/iSTFT, les chemins de cache et les
// contrats de configuration/statut (l'inférence réelle reste hors de portée d'un test unitaire).
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc409_mdx {
    use super::*;

    /// Signal stéréo synthétique déterministe : deux sinusoïdes + un soupçon de « bruit » reproductible.
    fn synth_stereo(len: usize) -> (Vec<f32>, Vec<f32>) {
        let mut l = Vec::with_capacity(len);
        let mut r = Vec::with_capacity(len);
        let mut seed = 0x2545_F491u32;
        for i in 0..len {
            let t = i as f32 / 44_100.0;
            let a = (2.0 * std::f32::consts::PI * 220.0 * t).sin() * 0.4;
            let b = (2.0 * std::f32::consts::PI * 440.0 * t).sin() * 0.3;
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let n = ((seed >> 8) as f32 / 16_777_216.0 - 0.5) * 0.02;
            l.push(a + n);
            r.push(b + n * 0.5);
        }
        (l, r)
    }

    fn rms(v: &[f32], from: usize, to: usize) -> f64 {
        let n = to.min(v.len()).saturating_sub(from);
        if n == 0 {
            return 0.0;
        }
        let s: f64 = v[from..from + n].iter().map(|x| (*x as f64) * (*x as f64)).sum();
        (s / n as f64).sqrt()
    }

    fn rms_err(a: &[f32], b: &[f32], from: usize, to: usize) -> f64 {
        let n = to.min(a.len()).min(b.len()).saturating_sub(from);
        if n == 0 {
            return 0.0;
        }
        let s: f64 = (from..from + n)
            .map(|i| {
                let d = (a[i] - b[i]) as f64;
                d * d
            })
            .sum();
        (s / n as f64).sqrt()
    }

    /// ALC-409 — le round-trip pur `stft_to_mdx_tensor` → `mdx_tensor_to_stereo` reconstruit le signal
    /// à la longueur EXACTE près, avec une erreur RMS négligeable (fenêtre de Hann COLA + division par
    /// la somme des fenêtres au carré).
    #[test]
    fn alc409_stft_istft_roundtrip_is_negligible_and_keeps_exact_length() {
        // Config réduite (la loi est identique) : le test reste rapide sans rien changer au contrat.
        let cfg = MdxModelConfig {
            n_fft: 1024,
            hop_length: 256,
            dim_f: 512,
            dim_t: 64,
            compensate: 1.0,
            ensemble_mdx_weight: MDX_ENSEMBLE_DEFAULT_WEIGHT,
        };
        let (l, r) = synth_stereo(16_384); // = dim_t × hop : les trames couvrent EXACTEMENT le signal
        let tensor = stft_to_mdx_tensor(&l, &r, &cfg);
        assert_eq!(tensor.len(), 4 * 512 * 64, "tenseur [1,4,dim_f,dim_t]");
        // Plan 0 = partie réelle de L ; plan 1 = son imaginaire ; plans 2/3 = R.
        assert!(
            tensor[..512 * 64].iter().any(|v| *v != 0.0),
            "le plan réel de L porte du signal"
        );

        let (rl, rr) = mdx_tensor_to_stereo(&tensor, &cfg, l.len());
        assert_eq!(rl.len(), l.len(), "longueur exacte préservée (L)");
        assert_eq!(rr.len(), r.len(), "longueur exacte préservée (R)");

        // Intérieur du signal : c'est le contrat RÉEL (les bords d'une fenêtre de Hann symétrique sont
        // mal conditionnés par construction — la division y amplifierait le bruit numérique de la FFT).
        let (from, to) = (cfg.n_fft, l.len() - cfg.n_fft);
        let e_l = rms_err(&rl, &l, from, to);
        let e_r = rms_err(&rr, &r, from, to);
        let ref_l = rms(&l, from, to);
        assert!(e_l < 1e-4, "erreur RMS intérieure L négligeable : {e_l} (référence {ref_l})");
        assert!(e_r < 1e-4, "erreur RMS intérieure R négligeable : {e_r}");
        assert!(e_l < ref_l * 1e-3, "erreur relative < 0,1 % : {e_l} / {ref_l}");
        // Aucune AMPLIFICATION numérique aux bords : le seuil relatif de normalisation borne la sortie.
        let peak_in = l.iter().fold(0.0f32, |m, x| m.max(x.abs()));
        let peak_out = rl.iter().fold(0.0f32, |m, x| m.max(x.abs()));
        assert!(
            peak_out <= peak_in * 1.5,
            "pas d'explosion numérique aux bords : crête {peak_out} vs entrée {peak_in}"
        );
        // Sur le signal entier, seule la bordure d'une fenêtre isolée est perdue — majorée par
        // √(2·n_fft / N) × l'amplitude RMS du signal (perte de bord, pas dégradation du signal).
        let full = rms_err(&rl, &l, 0, l.len());
        let edge_bound = ref_l * (2.0 * cfg.n_fft as f64 / l.len() as f64).sqrt() * 1.2;
        assert!(
            full < edge_bound,
            "erreur RMS globale dans la borne de bord ({full} < {edge_bound})"
        );

        // `compensate` est bien appliqué en sortie (facteur exact sur l'intérieur).
        let boosted = MdxModelConfig {
            compensate: 1.035,
            ..cfg
        };
        let (bl, _) = mdx_tensor_to_stereo(&tensor, &boosted, l.len());
        let ratio = rms(&bl, from, to) / ref_l.max(1e-9);
        assert!((ratio - 1.035).abs() < 1e-3, "compensation 1.035 appliquée : {ratio}");

        // Zéro-padding : une piste plus courte que `dim_t × hop` reste traitée sans panique.
        let (sl, sr) = synth_stereo(300);
        let short = stft_to_mdx_tensor(&sl, &sr, &cfg);
        assert_eq!(short.len(), tensor.len(), "trames manquantes zéro-paddées");
        let (ol, orr) = mdx_tensor_to_stereo(&short, &cfg, sl.len());
        assert_eq!((ol.len(), orr.len()), (300, 300));
    }

    /// ALC-409 — le cache du Mode Studio est STRICTEMENT séparé du cache HTDemucs standard, pour un
    /// même hash SHA-256 : ni écrasement, ni invalidation croisée.
    #[test]
    fn alc409_studio_cache_is_strictly_separated_from_standard() {
        let sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let std = stems_dir_for_sha(sha);
        let studio = studio_stems_dir_for_sha(sha);
        assert_ne!(std, studio, "deux dossiers distincts pour le même morceau");
        assert_eq!(std.file_name().unwrap(), sha);
        assert_eq!(studio.file_name().unwrap(), sha, "même hash, racine différente");
        assert_eq!(
            std.parent().unwrap().file_name().unwrap(),
            "stems-v7",
            "cache HTDemucs standard inchangé"
        );
        assert_eq!(
            studio.parent().unwrap().file_name().unwrap(),
            "stems-studio",
            "cache Studio isolé"
        );
        assert!(!studio.starts_with(&std), "le Studio n'est jamais un sous-dossier du standard");
        assert!(!std.starts_with(&studio));
        assert_ne!(STUDIO_MODEL_VERSION, "htdemucs-4s-onnx", "versions de modèle distinctes");

        // Un cache Studio vide n'est JAMAIS confondu avec un cache standard valide.
        let dir = std::env::temp_dir().join(format!("alchemix_mdx_cache_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(cached_stem_paths_versioned(&dir, "x.wav", STUDIO_MODEL_VERSION).is_none());
        for n in ["vocals", "drums", "bass", "other"] {
            std::fs::write(dir.join(format!("{n}.wav")), vec![0u8; 64]).unwrap();
        }
        let sp = cached_stem_paths_versioned(&dir, "x.wav", STUDIO_MODEL_VERSION)
            .expect("4 WAV non vides → cache Studio valide");
        assert_eq!(sp.model_version, STUDIO_MODEL_VERSION);
        assert_eq!(sp.vocals, dir.join("vocals.wav").to_string_lossy());
        assert_eq!(sp.source_path, "x.wav");
        // Le même dossier lu comme cache STANDARD porte une autre version de modèle.
        let as_std = cached_stem_paths_versioned(&dir, "x.wav", "htdemucs-4s-onnx").unwrap();
        assert_ne!(as_std.model_version, sp.model_version);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ALC-409 — le statut du modèle est sûr (aucune panique, chemins cohérents) et la configuration
    /// retombe sur les défauts standards MDX-Net quand le sidecar est absent, partiel ou illisible.
    #[test]
    fn alc409_status_is_safe_and_config_falls_back_to_standard_defaults() {
        let status = get_mdx_vocal_status();
        assert!(
            status.model_path.ends_with("mdx_vocal.onnx"),
            "chemin canonique du modèle : {}",
            status.model_path
        );
        let path = PathBuf::from(&status.model_path);
        assert_eq!(path.parent().unwrap().file_name().unwrap(), "models");
        assert_eq!(
            status.installed,
            path.exists() && status.model_size_bytes > 0,
            "installed suit la présence réelle du fichier"
        );
        if !status.installed {
            assert_eq!(status.model_size_bytes, 0);
            assert!(!mdx_model_available());
        }

        let dir = std::env::temp_dir().join(format!("alchemix_mdx_cfg_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // 1. Sidecar absent → défauts standards complets.
        let d = mdx_config_from(&dir);
        assert_eq!(d, MdxModelConfig::default());
        assert_eq!((d.n_fft, d.hop_length, d.dim_f, d.dim_t), (6_144, 1_024, 3_072, 256));
        assert!((d.compensate - 1.035).abs() < 1e-6);

        // 2. Sidecar complet → valeurs lues.
        std::fs::write(
            dir.join(MDX_SIDECAR_FILENAME),
            br#"{"n_fft":4096,"hop_length":512,"dim_f":2048,"dim_t":128,"compensate":1.02}"#,
        )
        .unwrap();
        let c = mdx_config_from(&dir);
        assert_eq!((c.n_fft, c.hop_length, c.dim_f, c.dim_t), (4_096, 512, 2_048, 128));
        assert!((c.compensate - 1.02).abs() < 1e-6);

        // 3. Sidecar partiel / aberrant → chaque valeur inutilisable retombe sur son défaut.
        std::fs::write(
            dir.join(MDX_SIDECAR_FILENAME),
            br#"{"n_fft":0,"hop_length":512,"dim_f":99999,"compensate":-1}"#,
        )
        .unwrap();
        let a = mdx_config_from(&dir);
        assert_eq!(a.n_fft, 6_144, "n_fft nul écarté → défaut");
        assert_eq!(a.hop_length, 512, "valeur saine conservée");
        assert_eq!(a.dim_f, 3_072, "dim_f > n_fft/2 ramené à la borne de Nyquist");
        assert!((a.compensate - 1.035).abs() < 1e-6, "compensate négatif écarté");

        // 4. JSON illisible → défauts complets, jamais de panique.
        std::fs::write(dir.join(MDX_SIDECAR_FILENAME), b"{ ceci n'est pas du json").unwrap();
        assert_eq!(mdx_config_from(&dir), MdxModelConfig::default());

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ALC-409 — sans `mdx_vocal.onnx`, l'ouverture de session échoue PROPREMENT (message explicite,
    /// aucune panique) : c'est le contrat qui autorise le repli HTDemucs standard non bloquant.
    #[test]
    fn alc409_absent_model_yields_clean_error_and_fallback_contract() {
        if mdx_model_available() {
            return; // modèle installé sur cette machine : le contrat d'absence n'est pas testable ici
        }
        let err = build_mdx_session().expect_err("modèle absent → Err, jamais de panique");
        let msg = err.to_string();
        assert!(msg.contains("mdx_vocal.onnx"), "{msg}");
        assert!(msg.contains("absent"), "{msg}");
        assert!(
            msg.contains("repli HTDemucs"),
            "le message annonce le repli : {msg}"
        );
        assert!(!get_mdx_vocal_status().installed);
        // Le statut reste interrogeable et cohérent APRÈS l'échec (aucun état corrompu).
        let again = get_mdx_vocal_status();
        assert!(!again.installed && again.model_size_bytes == 0);
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-410 — tests de l'ensembling spectral pondéré (Étape 3, inspirée de l'*Ensembling* d'UVR6).
// Aucun fichier `.onnx` requis : seule la loi PURE `ensemble_vocals_weighted` est exercée, plus la
// lecture du poids dans le sidecar. Les fréquences de test sont choisies SUR UN BIN de la STFT
// d'ensembling (`bin × 44100 / 2048`) pour que la mesure DFT soit sans fuite spectrale.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc410_ensemble {
    use super::*;

    const RATE: f64 = OUTPUT_RATE as f64;
    /// Fréquence exactement sur un bin de la STFT d'ensembling (`n_fft = 2048`).
    fn bin_freq(bin: usize) -> f64 {
        bin as f64 * RATE / ENSEMBLE_FFT as f64
    }
    /// Sinusoïde déterministe de fréquence exactement sur un bin.
    fn tone(freq: f64, amp: f32, len: usize) -> Vec<f32> {
        (0..len)
            .map(|i| amp * (2.0 * std::f64::consts::PI * freq * i as f64 / RATE).sin() as f32)
            .collect()
    }
    /// Amplitude (crête) de la composante `freq` d'un signal — DFT directe en f64, sans fuite.
    fn dft_mag(x: &[f32], freq: f64) -> f64 {
        let (mut re, mut im) = (0.0f64, 0.0f64);
        for (i, v) in x.iter().enumerate() {
            let ph = 2.0 * std::f64::consts::PI * freq * i as f64 / RATE;
            re += *v as f64 * ph.cos();
            im -= *v as f64 * ph.sin();
        }
        2.0 * (re * re + im * im).sqrt() / x.len() as f64
    }
    /// Intérieur du signal : hors des bords mal conditionnés d'une fenêtre de Hann.
    fn interior(x: &[f32]) -> &[f32] {
        &x[ENSEMBLE_FFT..x.len() - ENSEMBLE_FFT]
    }

    /// ALC-410 — les poids dégénérés restituent EXACTEMENT le modèle correspondant (aucune FFT, aucune
    /// altération d'échantillon) : `1.0` → MDX-Net pur, `0.0` → HTDemucs pur.
    #[test]
    fn alc410_degenerate_weights_restore_each_model_exactly() {
        let len = 5_000;
        let ht_l = tone(bin_freq(16), 0.5, len);
        let ht_r = tone(bin_freq(18), 0.4, len);
        let mdx_l = tone(bin_freq(20), 0.3, len);
        let mdx_r = tone(bin_freq(22), 0.2, len);

        let (l1, r1) = ensemble_vocals_weighted(&ht_l, &ht_r, &mdx_l, &mdx_r, 1.0);
        assert_eq!(l1, mdx_l, "poids 1.0 → MDX-Net pur, échantillon pour échantillon");
        assert_eq!(r1, mdx_r, "poids 1.0 → MDX-Net pur (canal R)");

        let (l0, r0) = ensemble_vocals_weighted(&ht_l, &ht_r, &mdx_l, &mdx_r, 0.0);
        assert_eq!(l0, ht_l, "poids 0.0 → HTDemucs pur, échantillon pour échantillon");
        assert_eq!(r0, ht_r, "poids 0.0 → HTDemucs pur (canal R)");

        // Un poids non fini retombe sur le défaut (0.70) au lieu de propager un NaN.
        let (lf, rf) = ensemble_vocals_weighted(&ht_l, &ht_r, &mdx_l, &mdx_r, f32::NAN);
        assert_eq!(lf.len(), len);
        assert!(lf.iter().all(|v| v.is_finite()) && rf.iter().all(|v| v.is_finite()));
        // Poids hors bornes : bornés, jamais rejetés.
        assert_eq!(ensemble_vocals_weighted(&ht_l, &ht_r, &mdx_l, &mdx_r, 4.0).0, mdx_l);
        assert_eq!(ensemble_vocals_weighted(&ht_l, &ht_r, &mdx_l, &mdx_r, -3.0).0, ht_l);
    }

    /// ALC-410 — le cœur du contrat : à `0.70`, une composante de **fuite** (bleed) présente seulement
    /// dans HTDemucs est nettement atténuée (≈ 30 % conservés), tandis qu'un **formant commun** aux deux
    /// modèles est préservé (la phase du modèle dominant évite tout « flanger »).
    #[test]
    fn alc410_ensemble_70_30_attenuates_ht_bleed_and_keeps_common_formant() {
        let len = 32_768;
        let f_formant = bin_freq(16); // ≈ 344,5 Hz — présent dans les DEUX modèles
        let f_bleed = bin_freq(372); // ≈ 8 010,4 Hz — fuite du SEUL HTDemucs

        let formant_ht = tone(f_formant, 0.5, len);
        let bleed_ht = tone(f_bleed, 0.4, len);
        let ht: Vec<f32> = formant_ht.iter().zip(&bleed_ht).map(|(a, b)| a + b).collect();
        let mdx = formant_ht.clone(); // même formant, même phase, aucune fuite à 8 kHz

        let (ol, orr) = ensemble_vocals_weighted(&ht, &ht, &mdx, &mdx, 0.70);
        assert_eq!(ol.len(), len, "longueur conservée");
        assert_eq!(orr.len(), len);

        let formant_ref = dft_mag(interior(&mdx), f_formant);
        let bleed_ref = dft_mag(interior(&ht), f_bleed);
        let formant_out = dft_mag(interior(&ol), f_formant);
        let bleed_out = dft_mag(interior(&ol), f_bleed);
        println!(
            "[ALC-410] formant {f_formant:.1} Hz : MDX {formant_ref:.5} → ensemble {formant_out:.5} \
             ({:.1} %) | fuite {f_bleed:.1} Hz : HT {bleed_ref:.5} → ensemble {bleed_out:.5} \
             ({:.1} % conservés)",
            formant_out / formant_ref.max(1e-12) * 100.0,
            bleed_out / bleed_ref.max(1e-12) * 100.0
        );

        // Formant commun : préservé (le poids ne l'atténue pas, il est dans les deux modèles).
        assert!(
            formant_out >= 0.90 * formant_ref,
            "formant commun préservé : {formant_out} vs référence {formant_ref}"
        );
        assert!(
            formant_out <= 1.10 * formant_ref,
            "formant commun non gonflé : {formant_out} vs référence {formant_ref}"
        );
        // Fuite HTDemucs seule : atténuée d'environ 70 % (30 % conservés), bornée des deux côtés.
        let ratio = bleed_out / bleed_ref.max(1e-12);
        assert!(
            ratio <= 0.45,
            "fuite 8 kHz nettement atténuée : ratio {ratio} (sortie {bleed_out}, HT {bleed_ref})"
        );
        assert!(
            ratio >= 0.15,
            "fuite 8 kHz bien dosée (≈ 30 %), pas annulée : ratio {ratio}"
        );
        // Et la fuite résiduelle reste très en dessous du formant.
        assert!(
            bleed_out < 0.5 * formant_out,
            "fuite résiduelle dominée par le formant : {bleed_out} vs {formant_out}"
        );

        // Symétrie des canaux : la loi est identique à gauche et à droite.
        assert_eq!(ol, orr, "canaux identiques en entrée → sorties identiques");
    }

    /// ALC-410 — longueur stéréo exacte, sortie toujours finie et bornée `-1.0..=1.0`, y compris sur des
    /// entrées corrompues (NaN / ±Inf) ou de longueurs différentes.
    #[test]
    fn alc410_lengths_preserved_and_output_always_finite_bounded() {
        let len_ht = 5_000;
        let len_mdx = 4_000;
        let ht = tone(bin_freq(16), 0.6, len_ht);
        let mdx = tone(bin_freq(16), 0.6, len_mdx);

        for w in [0.25f32, 0.49, 0.5, 0.70, 0.99] {
            let (l, r) = ensemble_vocals_weighted(&ht, &ht, &mdx, &mdx, w);
            assert_eq!(l.len(), len_mdx, "longueur commune = min(HT, MDX) (poids {w})");
            assert_eq!(r.len(), len_mdx);
            assert!(
                l.iter().chain(r.iter()).all(|v| v.is_finite()),
                "aucun NaN/Inf (poids {w})"
            );
            assert!(
                l.iter().chain(r.iter()).all(|v| v.abs() <= 1.0),
                "bornage -1.0..=1.0 (poids {w})"
            );
        }

        // Entrées corrompues : la sortie reste finie et bornée (les trames fautives sont neutralisées).
        let mut ht_bad = ht.clone();
        let mut mdx_bad = mdx.clone();
        ht_bad[100] = f32::NAN;
        ht_bad[300] = f32::NEG_INFINITY;
        mdx_bad[200] = f32::INFINITY;
        let (l, r) = ensemble_vocals_weighted(&ht_bad, &ht_bad, &mdx_bad, &mdx_bad, 0.70);
        assert_eq!(l.len(), len_mdx);
        assert!(
            l.iter().chain(r.iter()).all(|v| v.is_finite() && v.abs() <= 1.0),
            "entrées NaN/Inf → sortie finie et bornée"
        );

        // Signal saturant : le bornage s'applique réellement.
        let loud = vec![3.0f32; 8_192];
        let (l, _) = ensemble_vocals_weighted(&loud, &loud, &loud, &loud, 0.70);
        assert!(l.iter().all(|v| *v <= 1.0 && *v >= -1.0), "pleine échelle respectée");

        // Piste vide : aucune panique.
        let (e1, e2) = ensemble_vocals_weighted(&[], &[], &[], &[], 0.70);
        assert!(e1.is_empty() && e2.is_empty());
    }

    /// ALC-410 — le poids d'ensembling se lit dans `mdx_vocal.json`, borné strictement dans `0.0..=1.0`,
    /// et toute valeur inutilisable laisse le défaut `0.70` intact.
    #[test]
    fn alc410_sidecar_weight_is_read_and_clamped() {
        let dir = std::env::temp_dir().join(format!("alchemix_ens_cfg_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // Sidecar absent → défaut.
        assert_eq!(mdx_config_from(&dir).ensemble_mdx_weight, MDX_ENSEMBLE_DEFAULT_WEIGHT);
        assert!((MDX_ENSEMBLE_DEFAULT_WEIGHT - 0.70).abs() < 1e-6);

        let write = |body: &str| std::fs::write(dir.join(MDX_SIDECAR_FILENAME), body).unwrap();
        write(r#"{"ensemble_mdx_weight":0.35}"#);
        assert!((mdx_config_from(&dir).ensemble_mdx_weight - 0.35).abs() < 1e-6);
        write(r#"{"ensemble_mdx_weight":1.0}"#);
        assert!((mdx_config_from(&dir).ensemble_mdx_weight - 1.0).abs() < 1e-6);
        write(r#"{"ensemble_mdx_weight":1.7}"#);
        assert!((mdx_config_from(&dir).ensemble_mdx_weight - 1.0).abs() < 1e-6, "borné à 1.0");
        write(r#"{"ensemble_mdx_weight":-0.2}"#);
        assert!((mdx_config_from(&dir).ensemble_mdx_weight).abs() < 1e-6, "borné à 0.0");
        write(r#"{"ensemble_mdx_weight":"abc"}"#);
        assert!((mdx_config_from(&dir).ensemble_mdx_weight - 0.70).abs() < 1e-6, "type invalide → défaut");
        write(r#"{"n_fft":4096,"ensemble_mdx_weight":0.5}"#);
        let c = mdx_config_from(&dir);
        assert_eq!(c.n_fft, 4_096, "les autres clés du sidecar restent lues");
        assert!((c.ensemble_mdx_weight - 0.5).abs() < 1e-6);

        let _ = std::fs::remove_dir_all(&dir);
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-411 — tests du pont externe (Étape 4 : UVR_CLI.exe).
// Aucun `UVR_CLI.exe` n'est requis : les tests n'exercent que la configuration, la construction d'arguments,
// le repérage des sorties, la normalisation de la voix, l'isolation des caches et la sûreté du statut.
// Le processus externe lui-même n'est JAMAIS lancé par un test.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc411_external {
    use super::*;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("alchemix_ext_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// ALC-411 — la configuration du pont est 100 % optionnelle : défauts propres, `timeout_secs`
    /// borné dans `30..=1800`, chaînes vides neutralisées, JSON illisible sans conséquence.
    #[test]
    fn alc411_external_config_defaults_and_timeout_clamping() {
        let d = ExternalSeparatorConfig::default();
        assert_eq!(d.cli_path, None);
        assert_eq!(d.model_name, None);
        assert_eq!(d.timeout_secs, 600);
        assert!(d.extra_args.is_empty());
        assert_eq!(EXTERNAL_TIMEOUT_MIN, 30);
        assert_eq!(EXTERNAL_TIMEOUT_MAX, 1_800);

        // Bornage du délai.
        for (raw, expected) in [
            (0u64, 30u64),
            (5, 30),
            (29, 30),
            (30, 30),
            (900, 900),
            (1_800, 1_800),
            (4_000, 1_800),
            (u64::MAX, 1_800),
        ] {
            let c = ExternalSeparatorConfig {
                timeout_secs: raw,
                ..Default::default()
            }
            .normalized();
            assert_eq!(c.timeout_secs, expected, "timeout {raw} → {expected}");
        }

        // Nettoyage des chaînes et des arguments.
        let c = ExternalSeparatorConfig {
            cli_path: Some("   ".into()),
            model_name: Some("  BS-Roformer-Viperx-1297.ckpt  ".into()),
            timeout_secs: 600,
            extra_args: vec!["  ".into(), "--extra_flag".into(), String::new()],
        }
        .normalized();
        assert_eq!(c.cli_path, None, "chemin vide → None");
        assert_eq!(c.model_name.as_deref(), Some("BS-Roformer-Viperx-1297.ckpt"));
        assert_eq!(c.extra_args, vec!["--extra_flag".to_string()]);
        // Nettoyage idempotent.
        assert_eq!(c.clone().normalized(), c);

        // Lecture du fichier : absent → défauts ; illisible → défauts ; complet → valeurs lues.
        let dir = tmpdir("cfg");
        assert_eq!(external_config_from(&dir), ExternalSeparatorConfig::default());
        std::fs::write(dir.join(EXTERNAL_CONFIG_FILENAME), b"{ pas du json").unwrap();
        assert_eq!(external_config_from(&dir), ExternalSeparatorConfig::default());
        std::fs::write(
            dir.join(EXTERNAL_CONFIG_FILENAME),
            br#"{"cli_path":"C:\\UVR\\UVR_CLI.exe","model_name":"MelBand Roformer","timeout_secs":5,"extra_args":["--a"]}"#,
        )
        .unwrap();
        let c = external_config_from(&dir);
        assert_eq!(c.cli_path.as_deref(), Some("C:\\UVR\\UVR_CLI.exe"));
        assert_eq!(c.model_name.as_deref(), Some("MelBand Roformer"));
        assert_eq!(c.timeout_secs, 30, "délai borné depuis le fichier");
        assert_eq!(c.extra_args, vec!["--a".to_string()]);
        // Les clés camelCase sont acceptées (tolérance du fichier, comme les autres sidecars).
        std::fs::write(
            dir.join(EXTERNAL_CONFIG_FILENAME),
            br#"{"cliPath":"D:\\UVR\\UVR_CLI.exe","modelName":"BS-RoFormer","timeoutSecs":1200,"extraArgs":["--x","--y"]}"#,
        )
        .unwrap();
        let c = external_config_from(&dir);
        assert_eq!(c.cli_path.as_deref(), Some("D:\\UVR\\UVR_CLI.exe"));
        assert_eq!(c.model_name.as_deref(), Some("BS-RoFormer"));
        assert_eq!(c.timeout_secs, 1_200);
        assert_eq!(c.extra_args.len(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ALC-411 — arguments typés (jamais de ligne de commande) et repérage insensible à la casse du WAV
    /// vocal, qui doit écarter les dérivés non vocaux, plus la normalisation de la voix externe.
    #[test]
    fn alc411_cli_args_and_vocal_wav_detection() {
        let input = Path::new("C:/musique/titre source.wav");
        let out = Path::new("C:/cache/uvr-run");
        let base = ExternalSeparatorConfig::default();
        let a = build_external_cli_args(input, out, &base);
        assert_eq!(a[0], "C:/musique/titre source.wav", "morceau en premier positionnel");
        assert_eq!(a[1], "C:/cache/uvr-run", "dossier de sortie isolé en second positionnel");
        assert!(a.contains(&"--output_format=WAV".to_string()));
        assert!(a.contains(&"--wav_type=PCM_16".to_string()));
        assert!(a.contains(&"--single_stem=Vocals".to_string()));
        assert!(!a.iter().any(|x| x.starts_with("--model_name")), "aucun modèle configuré → pas d'option");

        let with_model = ExternalSeparatorConfig {
            model_name: Some("BS-Roformer-Viperx-1297.ckpt".into()),
            extra_args: vec!["--extra_a".into(), "--extra_b".into()],
            ..Default::default()
        }
        .normalized();
        let a2 = build_external_cli_args(input, out, &with_model);
        assert!(a2.contains(&"--model_name=BS-Roformer-Viperx-1297.ckpt".to_string()));
        // Les arguments supplémentaires sont ajoutés tels quels, APRÈS les arguments du pont.
        let pos_a = a2.iter().position(|x| x == "--extra_a").unwrap();
        let pos_b = a2.iter().position(|x| x == "--extra_b").unwrap();
        assert!(pos_a < pos_b && pos_b >= 5, "arguments utilisateur en fin de liste");
        // Aucun argument n'est concaténé en une seule chaîne (pas de shell).
        assert!(a2.iter().all(|x| !x.contains("&&") && !x.contains("|")));

        // Repérage du WAV vocal.
        let dir = tmpdir("wav");
        std::fs::write(dir.join("other.wav"), b"x").unwrap();
        assert!(locate_external_vocal_wav(&dir).is_none(), "aucun WAV vocal → None");
        std::fs::write(dir.join("no_vocals.wav"), b"x").unwrap();
        assert!(
            locate_external_vocal_wav(&dir).is_none(),
            "« no_vocals » est un dérivé NON vocal → écarté"
        );
        std::fs::write(dir.join("instrumental.wav"), b"x").unwrap();
        std::fs::write(dir.join("Track_(Vocals).WAV"), b"x").unwrap();
        let found = locate_external_vocal_wav(&dir).expect("convention (Vocals) détectée, casse ignorée");
        assert_eq!(found.file_name().unwrap(), "Track_(Vocals).WAV");
        // `vocals.wav` prime sur toute autre convention.
        std::fs::write(dir.join("Vocals.wav"), b"x").unwrap();
        let found = locate_external_vocal_wav(&dir).unwrap();
        assert_eq!(found.file_name().unwrap(), "Vocals.wav", "vocals.wav prioritaire");
        // Un dossier par stem est exploré aussi.
        let sub = tmpdir("wavsub");
        std::fs::create_dir_all(sub.join("vocals")).unwrap();
        std::fs::write(sub.join("vocals").join("vocals_vocals.wav"), b"x").unwrap();
        std::fs::write(sub.join("drums.wav"), b"x").unwrap();
        assert!(locate_external_vocal_wav(&sub).is_some(), "sous-dossier exploré");

        // Normalisation : longueur calée sur le morceau, valeurs non finies neutralisées, bornage.
        let l = vec![0.5f32, f32::NAN, 3.0, -2.0];
        let r = vec![0.25f32, 0.25, 0.25, 0.25];
        let (ol, orr) = normalize_external_vocal(&l, &r, 3);
        assert_eq!(ol.len(), 3, "troncature à la longueur du morceau");
        assert_eq!(ol[0], 0.5);
        assert_eq!(ol[1], 0.0, "NaN neutralisé");
        assert_eq!(ol[2], 1.0, "bornage à la pleine échelle");
        assert_eq!(orr, vec![0.25f32, 0.25, 0.25]);
        let (ol2, orr2) = normalize_external_vocal(&l, &r, 6);
        assert_eq!((ol2.len(), orr2.len()), (6, 6), "zéro-padding au-delà de la source");
        assert_eq!(&ol2[4..], &[0.0f32, 0.0]);
        let (ol3, orr3) = normalize_external_vocal(&l, &r, 0);
        assert!(ol3.is_empty() && orr3.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&sub);
    }

    /// ALC-411 — les TROIS caches (`stems-v7`, `stems-studio`, `stems-external`) sont strictement isolés
    /// pour un même SHA-256, et le statut du pont est sûr (jamais de panique, `available` cohérent).
    #[test]
    fn alc411_three_caches_are_separated_and_status_is_safe() {
        let sha = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
        let standard = stems_dir_for_sha(sha);
        let studio = studio_stems_dir_for_sha(sha);
        let external = external_stems_dir_for_sha(sha);
        for (a, b) in [(&standard, &studio), (&standard, &external), (&studio, &external)] {
            assert_ne!(a, b, "dossiers distincts pour le même morceau");
            assert!(!a.starts_with(b) && !b.starts_with(a), "aucun dossier imbriqué");
        }
        assert_eq!(standard.parent().unwrap().file_name().unwrap(), "stems-v7");
        assert_eq!(studio.parent().unwrap().file_name().unwrap(), "stems-studio");
        assert_eq!(external.parent().unwrap().file_name().unwrap(), "stems-external");
        assert_eq!(external.file_name().unwrap(), sha);
        // Trois versions de modèle distinctes : aucun cache ne peut être servi à la place d'un autre.
        assert_ne!(STUDIO_MODEL_VERSION, EXTERNAL_MODEL_VERSION);
        assert_ne!(EXTERNAL_MODEL_VERSION, "htdemucs-4s-onnx");
        assert_ne!(STUDIO_MODEL_VERSION, "htdemucs-4s-onnx");
        assert_eq!(EXTERNAL_TMP_DIR, "uvr-run", "dossier de travail isolé nommé");

        // Un cache externe vide n'est jamais pris pour un cache valide.
        let dir = tmpdir("cache");
        assert!(cached_stem_paths_versioned(&dir, "x.wav", EXTERNAL_MODEL_VERSION).is_none());
        for n in ["vocals", "drums", "bass", "other"] {
            std::fs::write(dir.join(format!("{n}.wav")), vec![0u8; 64]).unwrap();
        }
        let sp = cached_stem_paths_versioned(&dir, "x.wav", EXTERNAL_MODEL_VERSION).unwrap();
        assert_eq!(sp.model_version, EXTERNAL_MODEL_VERSION);
        assert_eq!(sp.vocals, dir.join("vocals.wav").to_string_lossy());
        let _ = std::fs::remove_dir_all(&dir);

        // Résolution de l'exécutable : chemin explicite existant, sinon emplacements usuels, sinon rien.
        let empty = ExternalSeparatorConfig::default();
        assert_eq!(
            resolve_external_cli_in(&empty, &[]),
            None,
            "aucun binaire configuré ni trouvé → None"
        );
        let bogus = ExternalSeparatorConfig {
            cli_path: Some("Z:\\chemin\\inexistant\\UVR_CLI.exe".into()),
            ..Default::default()
        }
        .normalized();
        assert_eq!(resolve_external_cli_in(&bogus, &[]), None, "chemin explicite absent → repli auto muet");

        let dir2 = tmpdir("cli");
        let fake = dir2.join(EXTERNAL_CLI_FILENAME);
        std::fs::write(&fake, b"MZ").unwrap();
        let explicit = ExternalSeparatorConfig {
            cli_path: Some(fake.to_string_lossy().into_owned()),
            ..Default::default()
        }
        .normalized();
        assert_eq!(resolve_external_cli_in(&explicit, &[]), Some(fake.clone()), "fichier réel reconnu");
        // L'emplacement usuel est retenu quand aucun chemin explicite n'est fourni.
        assert_eq!(resolve_external_cli_in(&empty, std::slice::from_ref(&fake)), Some(fake));
        // Un DOSSIER homonyme n'est jamais pris pour l'exécutable.
        let dir3 = tmpdir("dircase");
        std::fs::create_dir_all(dir3.join(EXTERNAL_CLI_FILENAME)).unwrap();
        assert_eq!(resolve_external_cli_in(&empty, &[dir3.join(EXTERNAL_CLI_FILENAME)]), None);

        // Statut : jamais de panique, `available` strictement cohérent avec la résolution réelle.
        let status = get_external_separator_status();
        let cfg = external_config();
        assert_eq!(status.available, resolve_external_cli(&cfg).is_some());
        assert_eq!(status.model_name, cfg.model_name);
        match status.cli_path {
            Some(p) => {
                assert!(status.available, "un chemin rendu implique available");
                assert!(p.to_lowercase().ends_with("uvr_cli.exe"), "chemin rendu : {p}");
                assert!(Path::new(&p).is_file());
            }
            None => assert!(!status.available, "aucun chemin rendu → available faux"),
        }
        let _ = std::fs::remove_dir_all(&dir2);
        let _ = std::fs::remove_dir_all(&dir3);
    }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-415 — MODE STUDIO officiel : téléchargement 1-clic du modèle vocal MDX-Net. Ces tests ne
// touchent JAMAIS le réseau : ils couvrent la loi de progression, la validation d'intégrité, le
// nettoyage du fichier de travail et la désinstallation, sur des chemins TEMPORAIRES.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════
#[cfg(test)]
mod tests_alc415_model_download {
    use super::*;

    /// Dossier temporaire UNIQUE par test (pid + compteur atomique), supprimé en sortie.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let p = std::env::temp_dir().join(format!("alchemix-alc415-{}-{tag}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&p);
            std::fs::create_dir_all(&p).expect("dossier temporaire");
            TempDir(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn write_bytes(p: &Path, n: usize) {
        std::fs::write(p, vec![7u8; n]).expect("écriture du fichier de test");
    }

    /// La progression est TOUJOURS finie et bornée : taille annoncée, taille absente, valeurs aberrantes.
    #[test]
    fn alc415_progress_is_always_finite_and_bounded() {
        // `Content-Length` connu : proportion exacte.
        assert!((mdx_download_progress(0, Some(100)) - 0.0).abs() < 1e-9);
        assert!((mdx_download_progress(50, Some(100)) - 0.5).abs() < 1e-9);
        assert!((mdx_download_progress(100, Some(100)) - 1.0).abs() < 1e-9);
        // Un serveur qui annonce TROP PETIT ne fait pas dépasser 1.0.
        assert!((mdx_download_progress(500, Some(100)) - 1.0).abs() < 1e-9);
        // `Content-Length` absent (ou nul) : estimation bornée sur la taille ATTENDUE du modèle.
        let half = (MDX_MODEL_EXPECTED_BYTES / 2) as u64;
        assert!((mdx_download_progress(half, None) - 0.5).abs() < 1e-3);
        assert!((mdx_download_progress(half, Some(0)) - 0.5).abs() < 1e-3);
        // Au-delà de la taille attendue : jamais plus de 1.0 (le modèle peut être plus gros).
        assert!((mdx_download_progress(MDX_MODEL_EXPECTED_BYTES * 3, None) - 1.0).abs() < 1e-9);
        assert_eq!(mdx_download_progress(u64::MAX, None), 1.0);
        // La borne de sécurité reste celle du ticket : 50 Mo.
        assert_eq!(MDX_MODEL_MIN_BYTES, 50_000_000);
        assert_eq!(MDX_PART_SUFFIX, ".part");
    }

    /// Intégrité : un fichier tronqué n'est JAMAIS promu, et le `.part` est nettoyé derrière lui.
    #[test]
    fn alc415_truncated_part_is_rejected_and_cleaned_up() {
        let dir = TempDir::new("trunc");
        let part = dir.path().join("mdx_vocal.onnx.part");
        let model = dir.path().join("mdx_vocal.onnx");

        // 1. Fichier trop petit (page d'erreur HTML typique) → refus explicite + `.part` supprimé.
        write_bytes(&part, 4_096);
        let err = promote_mdx_part(&part, &model, 8_192).expect_err("fichier tronqué refusé");
        assert!(matches!(err, Error::ModelDownload(_)), "erreur de téléchargement attendue : {err:?}");
        assert!(!part.exists(), "le .part est nettoyé après un échec");
        assert!(!model.exists(), "aucun modèle tronqué n'est installé");

        // 2. Limite exacte : `size == min` passe, `size == min - 1` échoue (borne inclusive).
        write_bytes(&part, 64);
        assert!(promote_mdx_part(&part, &model, 64).is_ok(), "taille minimale atteinte → installé");
        assert!(model.exists() && !part.exists(), "renommage atomique : le modèle définitif existe seul");
        assert_eq!(std::fs::metadata(&model).unwrap().len(), 64);

        // 3. `.part` ABSENT (téléchargement jamais commencé) → erreur propre, pas de panique.
        let missing = dir.path().join("absent.onnx.part");
        let err = promote_mdx_part(&missing, &model, 64).expect_err("part absent refusé");
        assert!(matches!(err, Error::ModelDownload(_)));
        assert!(model.exists(), "le modèle déjà installé n'est jamais détruit par un échec");

        // 4. `discard_mdx_part` est idempotent et ne ment jamais sur ce qu'il a fait.
        write_bytes(&part, 8);
        assert!(discard_mdx_part(&part), "un .part présent est supprimé");
        assert!(!discard_mdx_part(&part), "un .part absent ne rend pas true");

        // 5. `mdx_model_size_is_valid` : pure et bornée.
        assert!(mdx_model_size_is_valid(50_000_000, MDX_MODEL_MIN_BYTES));
        assert!(!mdx_model_size_is_valid(49_999_999, MDX_MODEL_MIN_BYTES));
        assert!(!mdx_model_size_is_valid(0, MDX_MODEL_MIN_BYTES));
    }

    /// Désinstallation : fichier supprimé, `.part` nettoyé, idempotence, jamais d'erreur sur l'absence.
    #[test]
    fn alc415_uninstall_removes_model_and_part_idempotently() {
        let dir = TempDir::new("uninstall");
        let part = dir.path().join("mdx_vocal.onnx.part");
        let model = dir.path().join("mdx_vocal.onnx");

        // Modèle absent : rendre `false` (déjà désinstallé) est un SUCCÈS, pas une erreur.
        assert_eq!(uninstall_mdx_vocal_model_at(&model, &part).ok(), Some(false));

        // Modèle + reliquat `.part` : les deux disparaissent.
        write_bytes(&model, 128);
        write_bytes(&part, 32);
        assert_eq!(uninstall_mdx_vocal_model_at(&model, &part).ok(), Some(true));
        assert!(!model.exists() && !part.exists(), "modèle ET fichier de travail supprimés");

        // Deuxième appel : idempotent.
        assert_eq!(uninstall_mdx_vocal_model_at(&model, &part).ok(), Some(false));

        // Le statut suit le disque : un modèle présent est « installé », sinon il ne l'est pas.
        write_bytes(&model, 256);
        let status = status_for(&model);
        assert!(status.installed && status.model_size_bytes == 256);
        std::fs::remove_file(&model).unwrap();
        let status = status_for(&model);
        assert!(!status.installed && status.model_size_bytes == 0 && status.model_path.ends_with("mdx_vocal.onnx"));

        // La réinitialisation de session est sans effet observable et ne bloque jamais (idempotente).
        reset_mdx_session();
        reset_mdx_session();
    }

    /// Statut calculé sur un chemin DONNÉ (même loi que `get_mdx_vocal_status`, sans toucher au disque réel).
    fn status_for(model: &Path) -> MdxVocalStatus {
        let size = std::fs::metadata(model).map(|m| m.len()).unwrap_or(0);
        MdxVocalStatus {
            installed: size > 0,
            model_path: model.to_string_lossy().into_owned(),
            model_size_bytes: size,
        }
    }
}
