// ALC-443 : enveloppe d'amplitude d'un stem lue DIRECTEMENT dans le fichier WAV, sans décodage audio.
//
// Pourquoi cette loi existe : l'enveloppe n'existait qu'APRÈS décodage par le moteur audio
// (`decodeAudioData` + nettoyage vocal échantillon par échantillon, cf. ALC-441) — soit la lecture et le
// décodage de ~250 Mo par platine, et une minute d'attente avant la première forme d'onde. Or POUR DESSINER
// une forme d'onde, on n'a pas besoin du son : on a besoin de son amplitude par tranche. Les stems sont
// écrits par le dépôt en WAV PCM 16 bits stéréo à 44,1 kHz (`write_wav_stereo_i16`) : l'en-tête se lit,
// le canal de données s'échantillonne, et l'enveloppe tombe en une fraction de seconde — sans décodage,
// sans allocation de 250 Mo, sans bloquer le fil principal.
//
// La forme rendue est calculée par la MÊME loi que `Player.computeEnvelope` (fenêtres contiguës, crête
// sous-échantillonnée par canal, normalisation par le maximum) : l'affichage par fichier et l'affichage
// par buffer donnent la même courbe, sinon deux vérités coexisteraient pour un même tracé.

import { audioIpc } from '$lib/ipc/client';

/** Nombre de tranches d'une enveloppe de stem (même valeur que l'analyse du Player). */
/**
 * ALC-460 : la finesse de l'enveloppe de fichier passe de 512 à 8192 tranches. À 512, une séquence de
 * 132 mesures ne disposait que d'UNE tranche par 0,26 mesure : au-delà de 32 mesures de fenêtre, le
 * tracé ne pouvait plus montrer qu'un escalier — d'où des formes d'onde « simplistes ». 8192 tranches
 * coûtent 32 Ko par tableau (pics + RMS), soit 512 Ko pour les huit stems, et la lecture reste un seul
 * passage linéaire du WAV.
 */
export const STEM_ENVELOPE_BINS = 8192;

export interface WavPcm16Format {
  channels: number;
  sampleRate: number;
  dataOffset: number;
  /** Octets du canal de données (hors remplissage RIFF). */
  dataLength: number;
}

const ascii = (view: DataView, at: number): string =>
  String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

/**
 * Lit l'en-tête d'un WAV et rend la position du canal de données, ou `null` si le fichier n'est pas un
 * WAV PCM 16 bits (dans ce cas l'appelant garde le chemin décodé : on ne devine jamais une disposition).
 * Balayage des blocs RIFF : `fmt ` (format, canaux, fréquence, bits) et `data`.
 */
export function parseWavPcm16(bytes: ArrayBuffer): WavPcm16Format | null {
  if (bytes.byteLength < 44) return null;
  const view = new DataView(bytes);
  if (ascii(view, 0) !== 'RIFF' || ascii(view, 8) !== 'WAVE') return null;
  let at = 12;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataOffset = -1;
  let dataLength = 0;
  while (at + 8 <= bytes.byteLength) {
    const id = ascii(view, at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ') {
      if (body + 16 > bytes.byteLength) return null;
      const audioFormat = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
      if (audioFormat !== 1) return null; // PCM entier uniquement
    } else if (id === 'data') {
      dataOffset = body;
      dataLength = Math.min(size, bytes.byteLength - body);
      break; // le canal de données suit l'en-tête : rien à lire de plus
    }
    // Un bloc de taille impaire est suivi d'un octet de remplissage (spécification RIFF).
    at = body + size + (size % 2);
  }
  if (!channels || !sampleRate || bits !== 16 || dataOffset < 0 || dataLength < 4) return null;
  return { channels, sampleRate, dataOffset, dataLength };
}

/**
 * Enveloppe d'amplitude (0..1) d'un WAV PCM 16 bits — MÊME loi que `Player.computeEnvelope` :
 * fenêtres contiguës couvrant tout le canal, crête sous-échantillonnée (1 point sur 16 au plus),
 * puis normalisation par le maximum observé. Rend `null` si le fichier n'est pas exploitable.
 */
export function envelopeFromWavBytes(bytes: ArrayBuffer, bins = STEM_ENVELOPE_BINS): Float32Array | null {
  const fmt = parseWavPcm16(bytes);
  if (!fmt) return null;
  const frames = Math.floor(fmt.dataLength / (fmt.channels * 2));
  if (frames < 2) return null;
  const n = Math.max(1, Math.min(bins, frames));
  const out = new Float32Array(n);
  const view = new DataView(bytes);
  const step = Math.max(1, Math.floor(frames / n));
  const sub = Math.max(1, Math.floor(step / 16) || 1);
  const stride = fmt.channels * 2;
  const base = fmt.dataOffset;
  for (let b = 0; b < n; b++) {
    const s0 = Math.min(frames - 1, b * step);
    const e0 = Math.min(frames, s0 + step);
    let peak = 0;
    for (let i = s0; i < e0; i += sub) {
      // Crête sur TOUS les canaux : un stem stéréo se dessine sur son canal le plus fort.
      for (let c = 0; c < fmt.channels; c++) {
        const at = base + i * stride + c * 2;
        if (at + 1 >= base + fmt.dataLength) break;
        const v = Math.abs(view.getInt16(at, true)) / 32768;
        if (v > peak) peak = v;
      }
    }
    out[b] = peak;
  }
  let max = 0;
  for (let b = 0; b < n; b++) if (out[b] > max) max = out[b];
  if (max > 0) for (let b = 0; b < n; b++) out[b] /= max;
  return out;
}

/**
 * ALC-458 : les DEUX enveloppes d'un stem, lues en UN SEUL passage du fichier.
 * - `peaks` : crête par tranche — elle seule montre le transitoire (kick, caisse claire, attaque de
 *   syllabe) ;
 * - `rms`   : valeur efficace par tranche — elle seule montre le CORPS du son.
 * Les deux sont normalisées par la même crête, donc comparables entre elles et entre registres. Un
 * stem stéréo se lit sur son canal le plus fort, exactement comme `envelopeFromWavBytes`.
 */
export interface StemWaves {
  peaks: Float32Array;
  rms: Float32Array;
}

export function wavesFromWavBytes(bytes: ArrayBuffer, bins = STEM_ENVELOPE_BINS): StemWaves | null {
  const fmt = parseWavPcm16(bytes);
  if (!fmt) return null;
  const frames = Math.floor(fmt.dataLength / (fmt.channels * 2));
  if (frames < 2) return null;
  const n = Math.max(1, Math.min(bins, frames));
  const peaks = new Float32Array(n);
  const rms = new Float32Array(n);
  const view = new DataView(bytes);
  const step = Math.max(1, Math.floor(frames / n));
  const sub = Math.max(1, Math.floor(step / 16) || 1);
  const stride = fmt.channels * 2;
  const base = fmt.dataOffset;
  for (let b = 0; b < n; b++) {
    const s0 = Math.min(frames - 1, b * step);
    const e0 = Math.min(frames, s0 + step);
    let peak = 0;
    let sum = 0;
    let count = 0;
    for (let i = s0; i < e0; i += sub) {
      for (let c = 0; c < fmt.channels; c++) {
        const at = base + i * stride + c * 2;
        if (at + 1 >= base + fmt.dataLength) break;
        const v = view.getInt16(at, true) / 32768;
        const a = Math.abs(v);
        if (a > peak) peak = a;
        sum += v * v;
        count += 1;
      }
    }
    peaks[b] = peak;
    rms[b] = count > 0 ? Math.sqrt(sum / count) : 0;
  }
  let max = 0;
  for (let b = 0; b < n; b++) if (peaks[b] > max) max = peaks[b];
  if (max > 0) {
    for (let b = 0; b < n; b++) {
      peaks[b] /= max;
      rms[b] /= max;
    }
  }
  return { peaks, rms };
}

/** Cache mémoire : une enveloppe de fichier ne se relit pas à chaque rendu de clip. */
const cache = new Map<string, Float32Array | null>();
const pending = new Map<string, Promise<Float32Array | null>>();
const wavesCache = new Map<string, StemWaves>();
const wavesPending = new Map<string, Promise<StemWaves | null>>();

/**
 * Enveloppe d'un stem depuis son fichier — un seul accès disque par (chemin, finesse), les appels
 * concurrents partagent la même promesse. Toute erreur rend `null` : l'appelant garde son repli,
 * on n'invente jamais de signal.
 */
export function loadStemEnvelope(path: string, bins = STEM_ENVELOPE_BINS): Promise<Float32Array | null> {
  return loadStemWaves(path, bins).then((w) => w?.peaks ?? null);
}

/**
 * ALC-458 : les pics ET le RMS d'un stem, servis par le MÊME cache que `loadStemEnvelope` — un seul
 * accès disque par (chemin, finesse), jamais deux lectures du même WAV pour deux tracés.
 */
export function loadStemWaves(path: string, bins = STEM_ENVELOPE_BINS): Promise<StemWaves | null> {
  const key = `${bins}:${path}`;
  const known = wavesCache.get(key);
  if (known) return Promise.resolve(known);
  const inFlight = wavesPending.get(key);
  if (inFlight) return inFlight;
  const job = (async (): Promise<StemWaves | null> => {
    try {
      const bytes = await audioIpc.readAudioFileRaw(path);
      const waves = wavesFromWavBytes(bytes, bins);
      if (waves) wavesCache.set(key, waves);
      cache.set(key, waves?.peaks ?? null);
      return waves;
    } catch {
      cache.set(key, null);
      return null;
    } finally {
      wavesPending.delete(key);
    }
  })();
  wavesPending.set(key, job);
  return job;
}

/** Vide le cache (bancs d'essai et changement de bibliothèque). */
export function clearStemEnvelopeCache(): void {
  cache.clear();
  pending.clear();
  wavesCache.clear();
  wavesPending.clear();
}
