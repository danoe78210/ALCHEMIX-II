// ALC-483 — ÉTAPE 5 : contrats du LOT C (DSP, interface, capture) après les Lots A et B.
//
// Les Lots A (Forgeron Système — src/lib/audio/player.ts) et B (Maître Horloger — FxRackView.svelte)
// ont été exécutés en parallèle sur des périmètres disjoints. Ce fichier vérifie ce qu'ils ont
// RÉELLEMENT laissé sur le disque — pas ce qu'ils ont déclaré.
//
// Le contrat de migration skeuomorphique du rack (28 → 0) vit dans tests/alc483RackFx.test.ts et
// reste inchangé : ce fichier-ci ne le duplique pas.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc483Etape5.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  FX_DELAY_DIVISIONS, STEM_TARGETS, DECK_TARGETS, DELAY_BEATS,
  autoActivatesOnAdjust, fxComplementaryBalance, fxDelaySeconds, fxEchoDelayClipped,
  fxRecordingFileName, defaultFxRackState,
} from '$lib/audio/fxRack';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const PLAYER = lire('src/lib/audio/player.ts');
const VUE = lire('src/lib/components/FxRackView.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');

test('ALC-483-A — Slot 01 : vrais types Web Audio, plage 80 Hz – 14 kHz, Q franc', () => {
  assert.ok(PLAYER.includes("s1.mode === 'HPF' ? 'highpass' : s1.mode === 'BPF' ? 'bandpass' : 'lowpass'"), 'les types sont ceux de la Web Audio API');
  assert.equal(/\.type = \(s1\.active \? s1\.mode/.test(PLAYER), false, 'plus de mode brut (« LPF ») passé au BiquadFilter');
  assert.ok(PLAYER.includes('Math.min(14000, this.ctx.sampleRate * 0.45, Math.max(80, s1.cutoff))'), 'plage 80 Hz–14 kHz avec marge sous Nyquist');
  assert.ok(PLAYER.includes('Math.min(12, Math.max(0.2, s1.resonance))'), 'Q borné, jamais nul');
});

test('ALC-483-A — Dry/Wet INDÉPENDANT par slot, balance complémentaire', () => {
  assert.ok(PLAYER.includes('const setMix = (dryGain: GainNode, wetGain: GainNode, mix: number) =>'), 'un mélangeur par slot');
  assert.ok(PLAYER.includes('setMix(this.filterMix.dry, this.filterMix.wet, s1.active ? s1.dryWet : 0)'), 'slot 01 a le sien');
  assert.ok(PLAYER.includes('setMix(this.colorMix.dry, this.colorMix.wet, tubeOn || flangOn ? s2.dryWet : 0)'), 'slot 02 a le sien');
  assert.ok(PLAYER.includes('setMix(this.dryGain, this.wetGain, s3.active ? s3.dryWet : 0)'), 'slot 03 a le sien');
  const b = fxComplementaryBalance(0.3);
  assert.ok(Math.abs(b.dry + b.wet - 1) < 1e-9, 'dry + wet === 1');
});

test('ALC-483-A — Slot 02 : atténuation d’entrée de la lampe (pas d’écrêtage brutal)', () => {
  assert.ok(PLAYER.includes('this.tubeInput.gain.setTargetAtTime(tubeOn ? 0.5 : 0, t, 0.02)'), '6 dB d’atténuation avant la courbe');
  assert.ok(PLAYER.includes('this.flangerInput.gain.setTargetAtTime(flangOn ? 1 : 0, t, 0.02)'), 'le flanger a sa propre entrée');
  assert.ok(PLAYER.includes('warmCurve('), 'la courbe tanh est conservée');
});

test('ALC-483-A — Slot 03 : délais sync, feedback filtré, réverbération mémoire, TAIL HOLD au bypass', () => {
  assert.deepEqual(FX_DELAY_DIVISIONS, ['1/4', '1/2', '3/4', '1 T'], 'les quatre divisions');
  assert.equal(DELAY_BEATS['1 T'], 2 / 3, '1 T = deux tiers de temps');
  assert.ok(fxDelaySeconds('1/4', 120) > 0, 'le délai se calcule au BPM');
  assert.ok(fxEchoDelayClipped('1/4', 400, true) >= 0.11, 'plancher anti-slapback respecté');
  assert.ok(PLAYER.includes('if (s3.active || s3.tailHold) {'), 'le feedback survit au bypass quand HOLD est armé');
  assert.ok(PLAYER.includes('if (!s3.active && s3.tailHold) {'), 'la traînée reste audible sur le signal direct');
  assert.ok(PLAYER.includes('fxReverbSend'), 'la réverbération est un send');
  assert.ok(PLAYER.includes('ConvolverNode') || PLAYER.includes('createConvolver'), 'réverbération synthétique en mémoire (convolver)');
});

test('ALC-483-A — Capture .WAV : post-fader, disponible dès l’arrêt', () => {
  assert.ok(PLAYER.includes('startFxRecording()') && PLAYER.includes('stopFxRecording()'), 'start/stop exposés');
  assert.ok(PLAYER.includes('getLastFxRecordingUrl()'), 'URL exposée au store');
  assert.ok(PLAYER.includes('this.analyser'), 'la capture passe par l’analyseur post-gain/post-fader');
  assert.ok(/WAV|wav/i.test(PLAYER.slice(PLAYER.indexOf('beginStereoCapture'), PLAYER.indexOf('beginStereoCapture') + 4000)), 'capture PCM → WAV');
  assert.ok(STORE.includes('players.forEach((p) => p.stopFxRecording());'), 'le store arrête');
  assert.ok(STORE.includes('players.find((p) => p.getLastFxRecordingUrl())?.getLastFxRecordingUrl()'), 'puis lit l’URL immédiatement');
  assert.equal(fxRecordingFileName('A', null).endsWith('.wav'), true, 'nom d’export en .wav');
});

test('ALC-483-B — Interface : matrice de routage et cibles complètes', () => {
  assert.deepEqual(DECK_TARGETS, ['A', 'B', 'MASTER'], 'A / B / MASTER');
  assert.deepEqual([...STEM_TARGETS], ['vocals', 'drums', 'bass', 'other', 'all'], 'les cinq cibles');
  for (const t of ['A', 'B', 'MASTER']) assert.ok(VUE.includes(t), `cible ${t} présente dans la vue`);
});

test('ALC-483-B — Badge d’auto-activation sur un slot inactif', () => {
  assert.equal(autoActivatesOnAdjust({ dryWet: 0.2 }), true, 'toucher un réglage active le slot (loi)');
  assert.equal(autoActivatesOnAdjust({ active: true }), false, 'un simple basculement ACTIF ne compte pas comme réglage');
  assert.ok(VUE.includes('INACTIF — CLIQUER POUR ACTIVER'), 'le badge est écrit');
  assert.ok(VUE.includes('data-testid="fx-autoactivate'), 'et il est identifiable');
});

test('ALC-483-B — VU-mètre : simulé, et il le DIT', () => {
  assert.ok(/simul/i.test(VUE), 'la vue dit que l’indicateur est simulé');
  assert.ok(VUE.includes('tabular-nums'), 'le compteur reste tabulaire');
  assert.ok(VUE.includes('REC STEM'), 'le bouton d’enregistrement est là');
  assert.ok(VUE.includes('ENVOYER VERS PAD LIVE'), 'et l’envoi Pad Live');
});

test('ALC-483-C — Le pont d’état store ↔ Player reste la seule autorité', () => {
  assert.ok(STORE.includes('fxRack: FxRackState = $state(defaultFxRackState());'), 'l’état vit dans le store');
  assert.ok(STORE.includes('syncFxToPlayers()'), 'un seul point de synchronisation');
  assert.ok(STORE.includes('applyFxRack(this.fxRack'), 'les Players reçoivent l’état');
  assert.ok(STORE.includes('setFxRecording(active: boolean)'), 'enregistrement piloté par le store');
  assert.ok(STORE.includes('sendLastFxRecordingToLivePad('), 'transfert Pad Live piloté par le store');
  const d = defaultFxRackState();
  assert.equal(d.slot1.active || d.slot2.active || d.slot3.active, false, 'aucun slot actif par défaut');
});
