// ALC-452 — RENDU HORS-LIGNE du mashup : on rejoue la PARTITION (registres, dosages, filtres, tempo) en
// mémoire, sans toucher au graphe audio vivant, puis on écrit un WAV. Le plan est calculé par la loi pure
// `planOfflineRender` ; ce module ne fait que l'EXÉCUTER — aucune décision musicale n'est prise ici.
//
// Ce qui est rejoué : les registres actifs par repère, leur dosage, leur filtre, et le tempo de la
// partition (vitesse de lecture par platine). Ce qui ne l'est pas : les traitements d'ÉCOUTE du moteur
// (réverbération de colle, Vocal Pocket, ducking d'écoute) — le fichier est le montage tel que la PARTITION
// le décrit, et l'interface le dit avant d'écrire.

import type { OfflineRenderPlan } from '$lib/audio/stemMix';
import type { StemName } from '$lib/audio/player';
import { encodeWav16Stereo } from '$lib/utils/wavEncoder';

export type OfflinePcm = Partial<Record<'A' | 'B', Partial<Record<StemName, AudioBuffer>>>>;

/** Rend la partition en mémoire. Lève quand le rendu n'est pas disponible (aucun contexte hors-ligne). */
export async function renderOfflinePlan(plan: OfflineRenderPlan, pcm: OfflinePcm, sampleRate = 44100): Promise<AudioBuffer> {
  if (!plan.entries.length) throw new Error('Aucune tranche à rendre : la partition ne porte aucun registre disponible.');
  const frames = Math.max(1, Math.ceil(plan.durationSeconds * sampleRate));
  const ctx = new OfflineAudioContext(2, frames, sampleRate);
  for (const e of plan.entries) {
    const buffer = pcm[e.deck]?.[e.stem];
    if (!buffer) continue;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = Math.max(0.25, Math.min(4, e.rate));
    let node: AudioNode = src;
    if (e.filter) {
      const biq = ctx.createBiquadFilter();
      biq.type = e.filter.type === 'hpf' ? 'highpass' : 'lowpass';
      biq.frequency.value = Math.max(20, Math.min(20000, e.filter.freqHz));
      src.connect(biq);
      node = biq;
    }
    const gain = ctx.createGain();
    gain.gain.value = e.gainDb === 0 ? 1 : Math.pow(10, e.gainDb / 20);
    node.connect(gain);
    gain.connect(ctx.destination);
    const duree = Math.min(e.durationSeconds, Math.max(0, buffer.duration - e.fromSeconds));
    if (duree <= 0) continue;
    src.start(e.atSeconds, e.fromSeconds, duree);
  }
  return ctx.startRendering();
}

/** Encode un AudioBuffer rendu en WAV 16 bits stéréo (l'encodeur du projet, loi unique). */
export function wavBlobFromBuffer(buffer: AudioBuffer): Blob {
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  const interleaved = new Float32Array(left.length * 2);
  for (let i = 0; i < left.length; i += 1) {
    interleaved[i * 2] = left[i];
    interleaved[i * 2 + 1] = right[i];
  }
  return encodeWav16Stereo(interleaved, buffer.sampleRate);
}

/** Le niveau crête MESURÉ du rendu, en dBFS — la vraie crête du fichier, jamais une estimation. */
export function peakDbOfBuffer(buffer: AudioBuffer): number {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i += 1) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
    }
  }
  return peak > 0 ? Math.round(20 * Math.log10(peak) * 10) / 10 : Number.NEGATIVE_INFINITY;
}
