// ALC-322 : tests `node --test` du JEU CROISÉ des stems entre platines (complément sur respiration),
// du ducking contextuel (activation / retour nominal / préservation de drums-bass / mutes manuels) et
// de la cohérence de `getStemMediaState()`, plus le dosage adaptatif de la réverbération partagée.
// Lancement : node --import ./tests/loader.mjs --test tests/crossDeckStems.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CONTEXTUAL_DUCK_TARGET_GAIN,
  GLUE_REVERB_MIN_WET,
  GLUE_REVERB_WET_CEILING,
  RESPIRATION_COMPLEMENT_GAIN,
  RESPIRATION_COMPLEMENT_HIGH_PASS_HZ,
  RESPIRATION_COMPLEMENT_HIGH_PASS_MAX_HZ,
  RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ,
  RESPIRATION_COMPLEMENT_OFFSET,
  computeContextualDuckWindows,
  computeRespirationComplements,
  contextualOtherGain,
  contextualStemGain,
  modifiedStemGain,
  respirationComplementAt,
  respirationComplementGain,
  reverbWetForTrack,
} from '$lib/audio/stemMix';

test('ALC-322 : la platine vocale prête son `other` pendant une respiration, et le DJ garde la main', () => {
  // Respiration détectée (16 mesures) + respiration trop courte (0,5 s) → une seule est jouée.
  const windows = [
    { startSeconds: 20, endSeconds: 36 },
    { startSeconds: 40, endSeconds: 40.5 },
  ];
  const comps = computeRespirationComplements(windows);
  assert.equal(comps.length, 1, `une respiration exploitable, obtenu ${JSON.stringify(comps)}`);
  assert.equal(comps[0].stem, 'other');
  assert.equal(comps[0].gain, RESPIRATION_COMPLEMENT_GAIN);
  assert.ok(comps[0].gain > 0 && comps[0].gain < 1, 'appui audible mais discret');
  assert.equal(comps[0].startSeconds, 20);
  assert.equal(comps[0].endSeconds, 36);
  assert.equal(respirationComplementAt(comps, 28)?.startSeconds, 20, 'complément actif pendant la respiration');
  assert.equal(respirationComplementAt(comps, 10), null, 'rien hors respiration');
  assert.equal(respirationComplementAt(comps, 36), null, 'borne haute exclusive');
  assert.deepEqual(computeRespirationComplements([]), []);
  assert.deepEqual(computeRespirationComplements(null), []);
  assert.deepEqual(computeRespirationComplements(undefined), []);
  // Gain borné, entrées dégénérées ignorées.
  assert.equal(computeRespirationComplements(windows, { gain: 5 })[0].gain, 1);
  assert.equal(computeRespirationComplements(windows, { gain: -3 })[0].gain, 0.01);
  assert.deepEqual(computeRespirationComplements([{ startSeconds: Number.NaN, endSeconds: 5 }]), []);

  // Loi croisée : un stem muet PAR UN PRESET s'ouvre (acapella → `other` muet, élément mélodique prêté).
  assert.equal(modifiedStemGain('other', true, 1, { openGain: RESPIRATION_COMPLEMENT_GAIN }), RESPIRATION_COMPLEMENT_GAIN);
  // Le mute MANUEL du DJ prime : l'automate ne rouvre jamais un stem que l'utilisateur vient de couper.
  assert.equal(modifiedStemGain('other', true, 1, { openGain: RESPIRATION_COMPLEMENT_GAIN }, { djOverride: true }), 0);
  // Complément refermé → le stem muet redevient muet.
  assert.equal(modifiedStemGain('other', true, 1, { openGain: null }), 0);
  assert.equal(modifiedStemGain('other', true, 1, {}), 0);
  assert.equal(modifiedStemGain('other', true, 1, null), 0);
  // Ducking + complément (deux platines distinctes) : produit borné, jamais > 1.
  const both = modifiedStemGain('other', false, 1, { factor: CONTEXTUAL_DUCK_TARGET_GAIN, openGain: RESPIRATION_COMPLEMENT_GAIN });
  assert.ok(both > 0 && both <= 1, `produit borné : ${both}`);
});

test('ALC-322 : ducking contextuel — activation sous voix, retour nominal, drums/bass et mutes préservés', () => {
  const segments = [
    { startSec: 0, endSec: 8, localCamelot: '8A', rmsMid: 0.30 },
    { startSec: 8, endSec: 20, localCamelot: '3B', rmsMid: 0.32 }, // modulation (5 quintes)
    { startSec: 20, endSec: 40, localCamelot: '8A', rmsMid: 0.30 },
  ];
  const windows = computeContextualDuckWindows({ segments, mainCamelot: '8A' });
  assert.equal(windows.length, 1);
  const win = respirationComplementAt([], 10) === null ? windows[0] : windows[0];
  // Activation : voix active ET fenêtre critique → `other` adouci, jamais coupé.
  assert.equal(contextualOtherGain(win, true), CONTEXTUAL_DUCK_TARGET_GAIN);
  assert.ok(contextualOtherGain(win, true) > 0);
  // Retour nominal : voix qui s'arrête, ou fenêtre qui se termine.
  assert.equal(contextualOtherGain(win, false), 1, 'fin de phrase vocale → mix nominal');
  assert.equal(contextualOtherGain(null, true), 1, 'fin de fenêtre → mix nominal');
  // drums/bass jamais atténués, `other` facteur appliqué, mute manuel respecté.
  assert.equal(contextualStemGain('drums', false, 1, CONTEXTUAL_DUCK_TARGET_GAIN), 1);
  assert.equal(contextualStemGain('bass', false, 0.9, CONTEXTUAL_DUCK_TARGET_GAIN), 0.9);
  assert.equal(contextualStemGain('vocals', false, 1, CONTEXTUAL_DUCK_TARGET_GAIN), 1);
  assert.equal(contextualStemGain('other', true, 1, CONTEXTUAL_DUCK_TARGET_GAIN), 0, 'mute DJ conservé');
  assert.equal(modifiedStemGain('other', false, 1, { factor: CONTEXTUAL_DUCK_TARGET_GAIN }), CONTEXTUAL_DUCK_TARGET_GAIN);
  // Un facteur d'orchestration ne « fuit » jamais sur les autres stems, même mal formé.
  assert.equal(modifiedStemGain('drums', false, 0.7, { factor: 0.2 }), 0.7);
  assert.equal(modifiedStemGain('other', false, 1, { factor: 0 }), 0.01, 'facteur borné au plancher');
  assert.equal(modifiedStemGain('other', false, 1, { factor: 4 }), 1, 'jamais amplifié au-delà du nominal');
});

test('ALC-322 : dosage adaptatif de la Shared Glue Reverb (jamais saturé, jamais asséché)', () => {
  const base = 0.1;
  // Piste sèche : le dosage nominal est conservé.
  assert.equal(reverbWetForTrack({ baseWet: base, midCongestionScore: 0, vocalActivityRatio: 0 }), base);
  // Piste déjà chargée en médiums (nappes, cordes) : queue réduite → moins d'empilement.
  const dense = reverbWetForTrack({ baseWet: base, midCongestionScore: 1, vocalActivityRatio: 1 });
  assert.ok(dense < base, `dosage réduit sur piste chargée (${dense} < ${base})`);
  assert.ok(dense >= GLUE_REVERB_MIN_WET, `plancher respecté (${dense} ≥ ${GLUE_REVERB_MIN_WET})`);
  // Monotone décroissant avec la charge.
  const a = reverbWetForTrack({ baseWet: base, midCongestionScore: 0.2, vocalActivityRatio: 0.2 });
  const b = reverbWetForTrack({ baseWet: base, midCongestionScore: 0.8, vocalActivityRatio: 0.8 });
  assert.ok(a >= b, 'plus la piste est chargée, moins on ajoute de queue');
  // Jamais au-delà du plafond du bus, jamais 0, jamais d'AUGMENTATION d'un dosage volontairement sec.
  assert.ok(reverbWetForTrack({ baseWet: 5, midCongestionScore: 0 }) <= GLUE_REVERB_WET_CEILING);
  assert.ok(reverbWetForTrack({ baseWet: 0.01, midCongestionScore: 1, vocalActivityRatio: 1 }) <= 0.01);
  assert.ok(reverbWetForTrack({ baseWet: Number.NaN, midCongestionScore: 0 }) >= GLUE_REVERB_MIN_WET);
  assert.equal(reverbWetForTrack({ baseWet: base, midCongestionScore: null, vocalActivityRatio: null }), base);
});

test('ALC-322 : `getStemMediaState()` reste cohérent à chaque ouverture/fermeture de complément', async () => {
  function param(initial = 0) {
    return {
      value: initial,
      cancelScheduledValues() {},
      setValueAtTime(v: number) {
        this.value = v;
      },
      setTargetAtTime(v: number) {
        this.value = v;
      },
      exponentialRampToValueAtTime(v: number) {
        this.value = v;
      },
      linearRampToValueAtTime(v: number) {
        this.value = v;
      },
    };
  }
  const node = (extra: Record<string, unknown> = {}) => ({ connect() {}, disconnect() {}, ...extra });
  const ctx: any = {
    sampleRate: 48000,
    state: 'running',
    currentTime: 1,
    destination: node(),
    createGain: () => node({ gain: param(1) }),
    createBiquadFilter: () => node({ type: 'peaking', frequency: param(0), Q: param(0), gain: param(0) }),
    createAnalyser: () => node({ fftSize: 1024, getByteTimeDomainData() {}, getFloatTimeDomainData() {} }),
    createMediaElementSource: () => node(),
    createBufferSource: () => node({ buffer: null, playbackRate: param(1), detune: param(0), start() {}, stop() {} }),
    createDynamicsCompressor: () =>
      node({ threshold: param(0), knee: param(0), ratio: param(1), attack: param(0), release: param(0) }),
    createBuffer: (channels: number, length: number, sampleRate: number) => ({
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: () => new Float32Array(length),
    }),
    createConvolver: () => node({ buffer: null }),
    decodeAudioData: () => Promise.resolve({ length: 0 }),
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  const audio = { paused: true, muted: false, currentTime: 0, duration: 0, playbackRate: 1, volume: 1, src: '', addEventListener() {}, removeEventListener() {}, pause() {}, play: () => Promise.resolve(), removeAttribute() {}, load() {} };
  (globalThis as any).AudioContext = function () {
    return ctx;
  };
  (globalThis as any).document = { createElement: () => ({ ...audio }) };
  (globalThis as any).window = { setInterval: () => 1, clearInterval() {} };

  const { Player } = await import('$lib/audio/player');
  const p = new Player('B');
  p.setStemMode(true);
  for (const s of ['vocals', 'drums', 'bass', 'other'] as const) {
    (p as any).stemGains[s] = { gain: param(1) };
    (p as any).stemEls[s] = { ...audio, paused: false };
    (p as any).stemDesiredGains[s] = 1;
  }
  // État initial du preset acapella : `other` muet, voix ouverte.
  p.setStemVolume('vocals', 1, 0);
  p.setStemVolume('other', 0, 0);
  let state = p.getStemMediaState();
  assert.equal(state.other.muted, true, 'element `other` muet au repos (preset acapella)');

  // Ouverture du complément pendant la respiration : le stem devient AUDIBLE (jamais muet alors que le
  // GainNode est ouvert) — c'est la cohérence `syncStemMediaState` demandée.
  p.setStemVolume('other', RESPIRATION_COMPLEMENT_GAIN, 120);
  assert.equal(p.stemGainValue('other'), RESPIRATION_COMPLEMENT_GAIN);
  state = p.getStemMediaState();
  assert.equal(state.other.muted, false, 'complément ouvert → élément NON muet');
  assert.equal(state.other.paused, false);
  assert.equal(state.vocals.muted, false, 'voix toujours audible pendant la respiration (fondu géré à part)');
  assert.equal(state.drums.muted, false, 'drums jamais touchés par le jeu croisé');
  assert.equal(state.bass.muted, false, 'bass jamais touchée par le jeu croisé');

  // Fermeture en fondu long : le mute n'est pas appliqué pendant la rampe (aucun clic, aucune coupure sèche).
  p.setStemVolume('other', 0, 120);
  assert.equal(p.getStemMediaState().other.muted, false, 'fondu en vol : élément encore audible');
  p.setStemVolume('other', 0, 0);
  assert.equal(p.getStemMediaState().other.muted, true, 'extinction nette : élément muet');
  // Le ducking contextuel (0,30) reste audible : il ne mute jamais le stem.
  p.setStemVolume('other', CONTEXTUAL_DUCK_TARGET_GAIN, 120);
  assert.equal(p.getStemMediaState().other.muted, false, 'stem adouci mais audible');

  // Glue Reverb : dosage adaptatif appliqué et dosage courant lisible (lecture seule).
  p.setGlueReverbWet(0.06);
  assert.equal(p.glueReverbWet(), 0.06, 'dosage adaptatif appliqué au bus partagé');
  p.setGlueReverbWet(9);
  assert.equal(p.glueReverbWet(), GLUE_REVERB_WET_CEILING, 'jamais au-delà du plafond du bus');
  p.setGlueReverbWet(0.1);
  assert.equal(p.glueReverbWet(), 0.1, 'retour au dosage nominal à l’arrêt');
});

// ALC-322 : scénario de recette — « pendant un mashup, couper un stem (dont `other` de la platine
// vocale) au milieu d'une respiration et confirmer que l'automate ne le rouvre pas, puis vérifier le
// retour au nominal complet à l'arrêt du mashup ». Le registre de modificateurs et les overrides DJ du
// store sont rejoués via la loi PURE `modifiedStemGain` (le store `.svelte.ts` n'est pas importable
// sous `node --test`) : c'est cette loi que `applyStemMutes` appelle, seul écrivain des gains.
test('ALC-322 : couper un stem au milieu d’une respiration — jamais de réouverture ; arrêt → nominal complet', () => {
  const comps = computeRespirationComplements([{ startSeconds: 20, endSeconds: 36 }]);
  const T_MID = 28; // plein milieu de la respiration

  const mods: Record<string, { factor?: number; openGain?: number | null }> = {};
  const djOverride: Record<string, boolean> = {};
  const muted: Record<string, boolean> = { other: false, drums: false }; // audibles avant la coupe
  const gain = (stem: string) =>
    modifiedStemGain(stem, !!muted[stem], 1, mods[stem] ?? null, { djOverride: !!djOverride[stem] });

  // 1) La boucle du fondeur ouvre le complément de la platine vocale pendant la respiration.
  const comp = respirationComplementAt(comps, T_MID);
  assert.equal(comp?.stem, 'other');
  mods.other = { openGain: comp!.gain };
  assert.equal(gain('other'), RESPIRATION_COMPLEMENT_GAIN, '`other` vocal prêté pendant la respiration');

  // 2) Le DJ coupe `other` en plein milieu : override posé, complément relâché.
  muted.other = true;
  djOverride.other = true;
  delete mods.other;
  assert.equal(gain('other'), 0, 'coupe nette — silence immédiat');

  // 3) La boucle repasse (60 fps) DANS LA MÊME respiration et réécrit le complément…
  mods.other = { openGain: comp!.gain };
  // …mais l’override DJ prime : le stem coupé reste SILENCIEUX, l’automate ne le rouvre pas.
  assert.equal(gain('other'), 0, 'l’automate ne rouvre JAMAIS un stem coupé par le DJ');
  // Le ducking contextuel d’ALC-321 (facteur multiplicatif) ne le rouvre pas davantage.
  mods.other = { ...mods.other, factor: CONTEXTUAL_DUCK_TARGET_GAIN };
  assert.equal(gain('other'), 0, 'ducking contextuel : pas de réouverture non plus');

  // Un stem coupé générique (drums) : l’override DJ le tient silencieux aussi.
  muted.drums = true;
  djOverride.drums = true;
  assert.equal(gain('drums'), 0);

  // 4) Fin de respiration : complément refermé → le stem coupé reste coupé.
  delete mods.other;
  assert.equal(gain('other'), 0);

  // 5) Arrêt du mashup (`releaseContextualDuck`) : registre de modificateurs vidé, override effacé —
  // il ne reste QUE la loi nominale (le mute du DJ reste un mute, c’est le nominal de l’utilisateur).
  mods.other = {};
  mods.drums = {};
  delete djOverride.other;
  delete djOverride.drums;
  assert.equal(gain('other'), 0, 'mute du DJ conservé : c’est le nominal');
  assert.equal(gain('drums'), 0);

  // 6) Le DJ rouvre : la loi nominale reprend, gain plein.
  muted.other = false;
  muted.drums = false;
  assert.equal(gain('other'), 1, 'retour au gain nominal complet');
  assert.equal(gain('drums'), 1);
});

test('ALC-322-2 : le gain du complément est RELATIF au tissu `other` restant de l’OST', () => {
  // Sans mesure exploitable (niveau absent, `other` vocal muet, mesure non finie) : plafond nominal —
  // aucune régression sur les fenêtres où l'app ne sait rien mesurer.
  assert.equal(respirationComplementGain({}), RESPIRATION_COMPLEMENT_GAIN);
  assert.equal(respirationComplementGain({ ostOtherRms: 0.2, vocalOtherRms: 0 }), RESPIRATION_COMPLEMENT_GAIN);
  assert.equal(respirationComplementGain({ ostOtherRms: 0, vocalOtherRms: 0.2 }), RESPIRATION_COMPLEMENT_GAIN);
  assert.equal(respirationComplementGain({ ostOtherRms: Number.NaN, vocalOtherRms: 0.2 }), RESPIRATION_COMPLEMENT_GAIN);
  // Tissu OST présent : le complément se place `RESPIRATION_COMPLEMENT_OFFSET` (−6 dB) SOUS lui.
  assert.equal(respirationComplementGain({ ostOtherRms: 0.2, vocalOtherRms: 0.4 }), RESPIRATION_COMPLEMENT_OFFSET * 0.5);
  // Jamais au-dessus du plafond nominal (thème OST très fort)…
  assert.equal(respirationComplementGain({ ostOtherRms: 1, vocalOtherRms: 0.01 }), RESPIRATION_COMPLEMENT_GAIN);
  // … jamais sous le plancher audible (thème OST quasi absent).
  assert.equal(respirationComplementGain({ ostOtherRms: 0.0001, vocalOtherRms: 1 }), 0.01);
  // Monotone : plus le tissu restant est fort, plus le complément peut être présent.
  assert.ok(
    respirationComplementGain({ ostOtherRms: 0.15, vocalOtherRms: 0.2 }) >
      respirationComplementGain({ ostOtherRms: 0.05, vocalOtherRms: 0.2 })
  );
  // CAS MESURÉ EN PROD (30 fenêtres réelles) : avec le gain FIXE, le complément dépassait le thème de
  // l'OST dans 11/30 fenêtres ; la loi relative le repasse SOUS lui sans avoir à le couper.
  const ostOther = 0.08;
  const vocOther = 0.5;
  assert.ok(RESPIRATION_COMPLEMENT_GAIN * vocOther > ostOther, 'gain fixe : le complément dépassait le tissu restant');
  const rel = respirationComplementGain({ ostOtherRms: ostOther, vocalOtherRms: vocOther });
  assert.ok(rel * vocOther <= ostOther * RESPIRATION_COMPLEMENT_OFFSET + 1e-9, 'gain relatif : le complément repasse dessous');
});

test('ALC-322-2 : le complément porte son gain mesuré ET son passe-haut de respiration', () => {
  const windows = [{ startSeconds: 20, endSeconds: 36 }];
  // Sans sondeur de niveau : comportement ALC-322 inchangé (0,35) + passe-haut annoncé sur la fenêtre.
  const nominal = computeRespirationComplements(windows);
  assert.equal(nominal[0].gain, RESPIRATION_COMPLEMENT_GAIN);
  assert.equal(nominal[0].highPassHz, RESPIRATION_COMPLEMENT_HIGH_PASS_HZ);
  // Avec les niveaux réels : un gain PAR FENÊTRE, chacun borné par le plafond nominal.
  const comps = computeRespirationComplements(
    [
      { startSeconds: 20, endSeconds: 36 },
      { startSeconds: 60, endSeconds: 80 },
    ],
    { ostOtherRmsAt: (w) => (w.startSeconds === 20 ? 0.2 : 0.001), vocalOtherRmsAt: () => 0.4 }
  );
  assert.equal(comps.length, 2);
  assert.equal(comps[0].gain, RESPIRATION_COMPLEMENT_OFFSET * 0.5);
  assert.equal(comps[1].gain, 0.01, 'un thème quasi absent ne rend pas le complément envahissant');
  assert.ok(comps.every((c) => c.gain > 0 && c.gain <= RESPIRATION_COMPLEMENT_GAIN));
  // Une sonde défaillante ne casse pas la fenêtre : retour au plafond nominal.
  const partial = computeRespirationComplements(windows, { ostOtherRmsAt: () => null, vocalOtherRmsAt: () => 0.3 });
  assert.equal(partial[0].gain, RESPIRATION_COMPLEMENT_GAIN);
  // Le complément reste trouvable à l'instant t et conserve son filtre.
  const at = respirationComplementAt(comps, 70);
  assert.equal(at?.startSeconds, 60);
  assert.equal(at?.highPassHz, RESPIRATION_COMPLEMENT_HIGH_PASS_HZ);
});

test('ALC-322-2 : `stemRms` mesure le niveau réel du stem, le passe-haut de complément est borné et idempotent', async () => {
  function param(initial = 0) {
    return {
      value: initial,
      cancelScheduledValues() {},
      setValueAtTime(v: number) { this.value = v; },
      setTargetAtTime(v: number) { this.value = v; },
    };
  }
  const node = (extra: Record<string, unknown> = {}) => ({ connect() {}, disconnect() {}, ...extra });
  const ctx: any = {
    sampleRate: 48000,
    state: 'running',
    currentTime: 1,
    destination: node(),
    createGain: () => node({ gain: param(1) }),
    createBiquadFilter: () => node({ type: 'peaking', frequency: param(0), Q: param(0), gain: param(0) }),
    createAnalyser: () => node({ fftSize: 1024, getByteTimeDomainData() {}, getFloatTimeDomainData() {} }),
    createMediaElementSource: () => node(),
    createBufferSource: () => node({ buffer: null, playbackRate: param(1), detune: param(0), start() {}, stop() {} }),
    createConvolver: () => node({ buffer: null }),
    decodeAudioData: () => Promise.resolve({ length: 0 }),
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  const audio = { paused: true, muted: false, currentTime: 0, duration: 0, playbackRate: 1, volume: 1, src: '', addEventListener() {}, removeEventListener() {}, pause() {}, play: () => Promise.resolve(), removeAttribute() {}, load() {} };
  (globalThis as any).AudioContext = function () { return ctx; };
  (globalThis as any).document = { createElement: () => ({ ...audio }) };
  (globalThis as any).window = { setInterval: () => 1, clearInterval() {} };

  const { Player } = await import('$lib/audio/player');
  const p = new Player('B');
  // Stem non chargé → aucune mesure inventée.
  assert.equal(p.stemRms('other', 0, 1), null);
  // Buffer synthétique : 1 s à 48 kHz, silence sur le premier quart puis amplitude 0,5 constante.
  const data = new Float32Array(48000);
  data.fill(0.5, 12000);
  (p as any).stemBuffers.other = { length: 48000, numberOfChannels: 1, sampleRate: 48000, getChannelData: () => data };
  assert.equal(p.stemRms('other', 0, 1), 0.433013, 'RMS réel du stem sur la fenêtre (silence + 0,5 sur 3/4)');
  assert.equal(p.stemRms('other', 0, 0.25), 0, 'fenêtre muette → 0');
  assert.equal(p.stemRms('other', 5, 6), 0.5, 'plage hors buffer bornée, jamais NaN');

  // Passe-haut de complément : nœud dédié (jamais `stemEq.hp`, partagé).
  const hp = { type: 'highpass', frequency: param(20) };
  (p as any).stemComplementHp.other = hp;
  assert.equal(p.setStemComplementHighPass('other', RESPIRATION_COMPLEMENT_HIGH_PASS_HZ), true);
  assert.equal(p.stemComplementHighPassHz('other'), RESPIRATION_COMPLEMENT_HIGH_PASS_HZ);
  assert.equal(hp.frequency.value, RESPIRATION_COMPLEMENT_HIGH_PASS_HZ, 'filtre réellement posé à 250 Hz');
  assert.equal(p.setStemComplementHighPass('other', RESPIRATION_COMPLEMENT_HIGH_PASS_HZ), false, 'idempotent (boucle 60 fps)');
  p.setStemComplementHighPass('other', 5);
  assert.equal(p.stemComplementHighPassHz('other'), RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ, 'jamais sous le repos');
  p.setStemComplementHighPass('other', 9000);
  assert.equal(p.stemComplementHighPassHz('other'), RESPIRATION_COMPLEMENT_HIGH_PASS_MAX_HZ, 'jamais un filtre téléphonique');
  p.setStemComplementHighPass('other', RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ, 0);
  assert.equal(hp.frequency.value, RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ, 'relâchement net hors respiration');
  assert.equal(p.setStemComplementHighPass('drums', RESPIRATION_COMPLEMENT_HIGH_PASS_HZ), false, 'stem sans nœud : no-op');
});
