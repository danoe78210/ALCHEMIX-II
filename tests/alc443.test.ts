// ALC-443 : les formes d'onde ne se lisent plus dans le moteur audio (décodage de ~250 Mo par platine,
// plus d'une minute d'attente et des clics sans effet) mais DIRECTEMENT dans les fichiers de stems, qui
// sont des WAV PCM 16 bits stéréo écrits par le dépôt (`write_wav_stereo_i16`). On vérifie ici la loi de
// lecture — et pas seulement sa présence : fichiers synthétiques, forme attendue, formats refusés.
// Lancement : node --import ./tests/loader.mjs --test tests/alc443.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { STEM_ENVELOPE_BINS, envelopeFromWavBytes, parseWavPcm16 } from '$lib/audio/stemEnvelope';
import { normalizeSampleClip, shiftLane, type SampleClip } from '$lib/audio/stemMix';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');

/** Fabrique un WAV minimal en mémoire — en-tête RIFF/fmt/data puis des trames 16 bits. */
function wavBytes(
  samples: number[],
  opts: { channels?: number; bits?: number; rate?: number; format?: number } = {},
): ArrayBuffer {
  const channels = opts.channels ?? 2;
  const bits = opts.bits ?? 16;
  const rate = opts.rate ?? 44100;
  const format = opts.format ?? 1;
  const bytesPerSample = Math.max(1, bits / 8);
  const frames = Math.floor(samples.length / channels);
  const dataLen = frames * channels * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataLen);
  const v = new DataView(buf);
  const put = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  put(0, 'RIFF');
  v.setUint32(4, 36 + dataLen, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, format, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * channels * bytesPerSample, true);
  v.setUint16(32, channels * bytesPerSample, true);
  v.setUint16(34, bits, true);
  put(36, 'data');
  v.setUint32(40, dataLen, true);
  for (let i = 0; i < frames * channels; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    if (bits === 16) v.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return buf;
}

const clip = (over: Partial<SampleClip> = {}): SampleClip =>
  normalizeSampleClip({
    id: 'a-voc',
    deck: 'A',
    stem: 'vocals',
    label: 'V1',
    sourceStartBar: 1,
    durationBars: 8,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    ...over,
  });

test('ALC-443 — l’en-tête d’un WAV PCM 16 bits se lit, et sa forme suit l’amplitude', () => {
  const samples: number[] = [];
  for (let f = 0; f < 1024; f += 1) {
    const v = f < 512 ? 0.8 : 0.2;
    samples.push(v, v); // stéréo : les deux canaux
  }
  const bytes = wavBytes(samples);
  const fmt = parseWavPcm16(bytes);
  assert.ok(fmt, 'l’en-tête est reconnu');
  assert.equal(fmt!.channels, 2, 'stéréo');
  assert.equal(fmt!.sampleRate, 44100, '44,1 kHz — le format que le dépôt écrit');
  assert.equal(fmt!.dataOffset, 44, 'le canal de données suit l’en-tête');
  assert.equal(fmt!.dataLength, 1024 * 4, '1024 trames stéréo 16 bits');
  const env = envelopeFromWavBytes(bytes);
  assert.ok(env, 'l’enveloppe est rendue');
  // ALC-460 : la finesse demandée est de 8192 tranches, bornée par le nombre de trames du fichier —
  // ce WAV de test ne porte que 1024 trames, donc une tranche par trame.
  assert.equal(env!.length, Math.min(STEM_ENVELOPE_BINS, 1024), 'la finesse est bornée par les trames disponibles');
  assert.equal(env![0], 1, 'normalisée par le maximum : la partie forte vaut 1');
  assert.ok(Math.abs(env![env!.length - 1] - 0.25) < 0.01, 'la partie faible vaut 0,2 / 0,8 = 0,25');
  assert.equal(env![100], 1, 'les premières tranches sont fortes');
  assert.ok(Math.abs(env![600] - 0.25) < 0.01, 'la bascule de niveau tombe au milieu du fichier (trame 512)');
  assert.ok(env!.every((v) => v >= 0 && v <= 1), 'une amplitude reste dans 0..1');
});

test('ALC-443 — la loi est bien une CRÊTE par tranche, pas une moyenne', () => {
  const samples: number[] = [];
  for (let f = 0; f < 1024; f += 1) samples.push(f === 100 ? 0.9 : 0.1, f === 100 ? 0.9 : 0.1);
  const env = envelopeFromWavBytes(wavBytes(samples))!;
  assert.equal(env[100], 1, 'la tranche qui contient la pointe monte à 1 (une moyenne l’aurait noyée)');
  assert.ok(Math.abs(env[10] - 0.1 / 0.9) < 0.01, 'les tranches calmes restent proportionnelles');
});

test('ALC-443 — tout ce qui n’est pas un WAV PCM 16 bits est REFUSÉ (repli, jamais d’invention)', () => {
  assert.equal(parseWavPcm16(new ArrayBuffer(2)), null, 'fichier trop court pour porter un en-tête');
  assert.equal(envelopeFromWavBytes(new Uint8Array(200).buffer), null, 'ni RIFF ni WAVE');
  const flottant = wavBytes([0.5, 0.5], { bits: 32 });
  assert.equal(parseWavPcm16(flottant), null, 'un autre format d’échantillon n’est pas deviné');
  const nonPcm = wavBytes([0.5, 0.5], { format: 3 });
  assert.equal(parseWavPcm16(nonPcm), null, 'un codec non PCM est refusé');
  const mono = parseWavPcm16(wavBytes([0.5, 0.5], { channels: 1 }));
  assert.ok(mono && mono.channels === 1, 'un stem mono reste lisible (les canaux ne sont pas supposés)');
});

test('ALC-443 — la vue tire ses tracés des FICHIERS et ne prépare plus rien à l’ouverture', () => {
  assert.ok(
    MODAL.includes("import { loadStemEnvelope } from '$lib/audio/stemEnvelope';"),
    'la loi de lecture est importée',
  );
  assert.match(
    MODAL,
    /const env = await loadStemEnvelope\(path\);[\s\S]{0,200}?fileEnvelopes = \{ \.\.\.fileEnvelopes, \[key\]: env \};/,
    'chaque stem lu remplit le cache d’affichage et redessine',
  );
  assert.match(
    MODAL,
    /const fromFile = fileEnvelopes\[`\$\{clip\.deck\}:\$\{clip\.stem\}`\] \?\? null;[\s\S]{0,200}?const env = \(fromFile \?\? player\?\.getStemEnvelopes\(\)/,
    'le tracé prend l’enveloppe du FICHIER d’abord, celle du moteur ensuite',
  );
  assert.ok(
    MODAL.includes("const cibles: ('A' | 'B')[] = [];"),
    'plus aucune préparation lourde à l’ouverture : les formes d’onde n’en dépendent plus',
  );
});

test('ALC-443 — l’axe de temps appartient aux SOURCES, il ne se rééchelonne plus sous les doigts', () => {
  assert.match(
    MODAL,
    /const totalBars = \$derived\.by\(\(\) => \{[\s\S]{0,300}?for \(const c of clips\) n = Math\.max\(n, Math\.ceil\(c\.sourceStartBar \+ c\.durationBars\)\);/,
    'la longueur de séquence se prend d’abord sur l’étendue SOURCE des clips (stable sous le geste)',
  );
  assert.match(
    MODAL,
    /const totalBars = \$derived\.by\(\(\) => \{[\s\S]{0,900}?sampleClipBarsFromSeconds\(seconds, bpm\)/,
    'et sur la durée des sources quand elle est connue (voie encore vide)',
  );
  const bloc = MODAL.slice(MODAL.indexOf('const totalBars = $derived.by(() => {'));
  const fin = bloc.indexOf('});');
  // L'invariant est précis : l'axe ne doit JAMAIS regarder la POSITION des clips (leur étendue en
  // séquence) — c'est elle qui bougeait au déplacement et faisait glisser toutes les formes d'onde.
  // L'étendue SOURCE, elle, est stable : la lire est la garantie que le geste ne rééchelonne rien.
  const corps = bloc.slice(0, fin);
  assert.ok(!corps.includes('sampleClipEndBar('), 'l’axe ne lit jamais la fin d’un clip en SÉQUENCE');
  assert.ok(!corps.includes('targetStartBar'), 'ni aucune position de séquence : seules les références stables');
  // Preuve par la loi : une voie poussée à droite est bornée par la séquence, pas par elle-même.
  const avant = [clip({ id: 'a1', targetStartBar: 1 }), clip({ id: 'a2', targetStartBar: 60 })];
  const borne = shiftLane(avant, 'A', 'vocals', 4, { snapBars: 4, maxBar: 100 });
  assert.deepEqual(
    borne.map((c) => c.targetStartBar),
    [5, 64],
    'la voie avance tant qu’elle reste dans la séquence',
  );
  const borneExacte = shiftLane(avant, 'A', 'vocals', 60, { snapBars: 4, maxBar: 100 });
  assert.deepEqual(
    borneExacte.map((c) => c.targetStartBar),
    [33, 92],
    'un déplacement trop grand est BORNÉ à la séquence : la voie s’arrête au bord, elle ne disparaît pas',
  );
  assert.equal(
    Math.max(...borneExacte.map((c) => c.targetStartBar + c.durationBars)),
    100,
    'et elle s’arrête EXACTEMENT au bord',
  );
  const colle = [clip({ id: 'a1', targetStartBar: 60 }), clip({ id: 'a2', targetStartBar: 92 })];
  assert.equal(
    shiftLane(colle, 'A', 'vocals', 8, { snapBars: 4, maxBar: 100 }),
    colle,
    'une voie déjà au bord ne bouge plus : même référence, la vue le dit',
  );
});

test('ALC-443 — le bouton M dit UNE vérité (ce qu’on entend), et la console grandit', () => {
  // ALC-472 : le VOYANT lit désormais la couche EFFICACE (`soundingStemMute`), celle du gain réellement
  // appliqué — l'incident du 22 déc. 10h07 montrait « MUET » sur une voix qui s'entendait, parce que le
  // voyant lisait le mute manuel pendant que la partition rouvrait le registre. Le mute manuel reste lu,
  // mais pour NOMMER la divergence, pas pour peindre l'état.
  assert.match(
    MODAL,
    /function laneMutes\(laneKey: string\): boolean \{[\s\S]{0,700}?return mixerStore\.soundingStemMute\(l\.deck, l\.stem\);/,
    'le voyant dit ce qui SONNE (gain effectif), pas le seul mute manuel',
  );
  assert.match(
    MODAL,
    /function laneManualMute\(laneKey: string\): boolean \{[\s\S]{0,300}?return l \? !!deckState\(l\.deck\)\.stemMutes\[l\.stem\] : false;/,
    'le mute manuel est lu à part, pour NOMMER l’écart quand les deux couches divergent',
  );
  assert.ok(
    !/function laneMutes[\s\S]{0,700}?l\.clips\.every/.test(MODAL),
    'et il ne dépend plus du mute des clips (deux vérités pour un bouton se contredisent)',
  );
  assert.ok(MODAL.includes('width: 34px; height: 34px;'), 'les touches de voie font 34 × 34 px');
  assert.ok(MODAL.includes('const LANE_HEAD_WIDTH = 268;'), 'et leur colonne s’élargit en conséquence');
  assert.ok(MODAL.includes('flex: 1 1 86px; min-height: 86px;'), 'la rangée porte l’en-tête complet (identité · console · gain)');
});
