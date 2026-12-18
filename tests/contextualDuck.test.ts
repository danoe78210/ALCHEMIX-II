// ALC-321 : tests `node --test` du ducking CONTEXTUEL (fenêtres modulantes / denses) et de la
// non-régression des rampes douces + `syncStemMediaState` aux transitions de chapitres.
// Lancement : node --import ./tests/loader.mjs --test tests/contextualDuck.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CONTEXTUAL_DUCK_MID_RATIO,
  CONTEXTUAL_DUCK_MIN_SECONDS,
  CONTEXTUAL_DUCK_RAMP_MS,
  CONTEXTUAL_DUCK_TARGET_GAIN,
  VOCAL_POCKET_DB_BASE,
  VOCAL_POCKET_DB_CONTEXTUAL,
  buildArrangementChapters,
  computeContextualDuckWindows,
  contextualDuckWindowAt,
  contextualOtherGain,
  contextualStemGain,
  vocalPocketDepthDb,
} from '$lib/audio/stemMix';

/** Segments synthétiques : clé locale, énergie médium, bornes — comme `TrackSegment`. */
function seg(startSec: number, endSec: number, localCamelot: string, rmsMid: number) {
  return { startSec, endSec, localCamelot, rmsMid };
}

test('ALC-321 : `other` adouci (jamais coupé) sur fenêtre modulante ou dense, retour nominal sinon', () => {
  // Platine instrumentale en 8A. Les segments 3B (écart 5 quintes → dissonant) et 6B (ratio médium
  // élevé) sont critiques ; 8A/8B restent nominaux (même clé / relatif).
  const segments = [
    seg(0, 10, '8A', 0.30),
    seg(10, 20, '8B', 0.31), // relatif → non modulant
    seg(20, 32, '3B', 0.32), // MODULATION (5 quintes) → fenêtre critique (isolée par un segment nominal)
    seg(32, 36, '8A', 0.30), // retour nominal → sépare les deux fenêtres
    seg(36, 48, '8A', 0.95), // pic d'énergie médium → fenêtre critique
    seg(48, 60, '8A', 0.30),
  ];
  const windows = computeContextualDuckWindows({ segments, mainCamelot: '8A' });
  assert.equal(windows.length, 2, `deux fenêtres critiques attendues, obtenu ${JSON.stringify(windows)}`);
  assert.equal(windows[0].reason, 'modulation');
  assert.equal(windows[0].startSeconds, 20);
  assert.equal(windows[0].endSeconds, 32);
  assert.equal(windows[0].targetGain, CONTEXTUAL_DUCK_TARGET_GAIN);
  assert.equal(windows[0].localKey, '3B');
  assert.equal(windows[1].reason, 'density');
  assert.equal(windows[1].startSeconds, 36);
  assert.equal(windows[1].endSeconds, 48);

  // Le ducking n'agit QUE si une voix est active, et jamais à 0.
  const win = contextualDuckWindowAt(windows, 25);
  assert.ok(win, 'fenêtre active à 25 s (segment modulant)');
  assert.equal(contextualOtherGain(win, true), CONTEXTUAL_DUCK_TARGET_GAIN);
  assert.ok(contextualOtherGain(win, true) > 0, 'adoucissement, jamais une coupure');
  assert.ok(contextualOtherGain(win, true) >= 0.25 && contextualOtherGain(win, true) <= 0.35, 'cible 0,25–0,35');
  assert.equal(contextualOtherGain(win, false), 1, 'sans voix active, le mix reste nominal');
  assert.equal(contextualDuckWindowAt(windows, 5), null, 'intro : aucune fenêtre critique');
  assert.equal(contextualDuckWindowAt(windows, 33), null, 'segment nominal : aucune fenêtre');
  assert.equal(contextualOtherGain(contextualDuckWindowAt(windows, 50), true), 1, 'retour nominal ensuite');
  // Fenêtre active puis voix qui s'arrête → retour immédiat au nominal (aucun creux résiduel).
  assert.equal(contextualOtherGain(contextualDuckWindowAt(windows, 40), false), 1);

  // Loi de gain : drums/bass intacts, `other` adouci, et un stem muet reste muet.
  assert.equal(contextualStemGain('drums', false, 1, CONTEXTUAL_DUCK_TARGET_GAIN), 1);
  assert.equal(contextualStemGain('bass', false, 0.8, CONTEXTUAL_DUCK_TARGET_GAIN), 0.8);
  assert.equal(contextualStemGain('other', false, 1, CONTEXTUAL_DUCK_TARGET_GAIN), CONTEXTUAL_DUCK_TARGET_GAIN);
  assert.equal(contextualStemGain('other', true, 1, CONTEXTUAL_DUCK_TARGET_GAIN), 0, 'stem muet par le DJ : coupure nette');
  // Entrées dégénérées : jamais de gain négatif ni de division par zéro.
  assert.ok(contextualStemGain('other', false, 1, Number.NaN) > 0);
  assert.ok(contextualStemGain('other', false, 1, -5) > 0);
  assert.equal(contextualStemGain('other', false, Number.NaN, 1), 1);

  // Fenêtres trop courtes ignorées, absence de segments → aucune fenêtre, chevauchement fusionné.
  const short = computeContextualDuckWindows({ segments: [seg(0, 0.4, '3B', 0.9)], mainCamelot: '8A' });
  assert.equal(short.length, 0, `fenêtre < ${CONTEXTUAL_DUCK_MIN_SECONDS} s écartée`);
  assert.deepEqual(computeContextualDuckWindows({ segments: [], mainCamelot: '8A' }), []);
  assert.deepEqual(computeContextualDuckWindows({ segments: null, mainCamelot: '8A' }), []);
  const adjacent = computeContextualDuckWindows({
    segments: [seg(0, 10, '3B', 0.9), seg(10, 20, '3B', 0.9)],
    mainCamelot: '8A',
  });
  assert.equal(adjacent.length, 1, 'fenêtres contiguës fusionnées (une seule rampe)');
  assert.equal(adjacent[0].endSeconds, 20);
  // Sans clé principale, seule la densité peut déclencher (aucune modulation inventée).
  const densityOnly = computeContextualDuckWindows({ segments, mainCamelot: '' });
  assert.equal(densityOnly.length, 1);
  assert.equal(densityOnly[0].reason, 'density');
});

test('ALC-321 : rampes douces + `syncStemMediaState` cohérents, Vocal Pocket réduit sous ducking', async () => {
  // Mock WebAudio minimal : `setTargetAtTime` écrit la valeur cible pour que `stemGainValue`
  // (AudioParam.value) reflète l'état demandé — hors navigateur, c'est la seule lecture possible.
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
  const audio = {
    paused: true,
    muted: false,
    currentTime: 0,
    duration: 0,
    playbackRate: 1,
    volume: 1,
    src: '',
    addEventListener() {},
    removeEventListener() {},
    pause() {},
    play: () => Promise.resolve(),
    removeAttribute() {},
    load() {},
  };
  (globalThis as any).AudioContext = function () {
    return ctx;
  };
  (globalThis as any).document = { createElement: () => ({ ...audio }) };
  (globalThis as any).window = { setInterval: () => 1, clearInterval() {} };

  const { Player } = await import('$lib/audio/player');
  const p = new Player('A');
  p.setStemMode(true);
  const stems = ['vocals', 'drums', 'bass', 'other'] as const;
  for (const s of stems) (p as any).stemGains[s] = { gain: param(1) };
  for (const s of stems) (p as any).stemEls[s] = { ...audio };
  for (const s of stems) (p as any).stemDesiredGains[s] = 1;

  // 1) Ducking doux de `other` : bascule en rampe (120 ms), drums/bass intacts, stem audible.
  p.setStemVolume('other', CONTEXTUAL_DUCK_TARGET_GAIN, CONTEXTUAL_DUCK_RAMP_MS);
  assert.equal(p.stemGainValue('other'), CONTEXTUAL_DUCK_TARGET_GAIN);
  for (const s of ['vocals', 'drums', 'bass'] as const) {
    assert.equal(p.stemGainValue(s), 1, `${s} conserve son gain (le ducking ne touche que \`other\`)`);
  }
  assert.equal(p.getStemMediaState().other.muted, false, 'stem adouci mais AUDIBLE : jamais muet');
  // Le chemin lisse est celui d'ALC-312 : `setStemGainSmooth` aboutit au même gain.
  p.setStemGainSmooth('other', 1, CONTEXTUAL_DUCK_RAMP_MS);
  assert.equal(p.stemGainValue('other'), 1);
  // Extinction FONDUE : l'élément n'est pas coupé sèchement pendant la rampe (hold), alors qu'une
  // extinction NETTE (rampMs 0) mute immédiatement — non-régression ALC-249-1/ALC-320.
  p.setStemVolume('other', 0, CONTEXTUAL_DUCK_RAMP_MS);
  assert.equal(p.getStemMediaState().other.muted, false, 'fondu en vol : l’élément reste audible');
  p.setStemVolume('other', 0, 0);
  assert.equal(p.getStemMediaState().other.muted, true, 'extinction nette : élément muet');

  // 2) Vocal Pocket : profondeur nominale −3,5 dB, RÉDUITE à −2 dB quand `other` est déjà adouci.
  assert.equal(VOCAL_POCKET_DB_BASE, -3.5);
  assert.equal(VOCAL_POCKET_DB_CONTEXTUAL, -2.0);
  assert.equal(vocalPocketDepthDb(false), VOCAL_POCKET_DB_BASE);
  assert.equal(vocalPocketDepthDb(true), VOCAL_POCKET_DB_CONTEXTUAL);
  (p as any).vocalPocket = ctx.createBiquadFilter();
  p.setVocalPocket(true, vocalPocketDepthDb(false));
  assert.equal(p.vocalPocketActive, true);
  assert.equal(p.vocalPocketGainDb(), VOCAL_POCKET_DB_BASE);
  // Bascule contextuelle : profondeur réduite (les deux atténuations ne s'empilent pas).
  p.setVocalPocket(true, vocalPocketDepthDb(true));
  assert.equal(p.vocalPocketGainDb(), VOCAL_POCKET_DB_CONTEXTUAL);
  // Idempotence : réappliquer le même état ne change rien (boucle 60 fps du store).
  p.setVocalPocket(true, vocalPocketDepthDb(true));
  assert.equal(p.vocalPocketGainDb(), VOCAL_POCKET_DB_CONTEXTUAL);
  // Fin du mashup → relâchement à 0 dB (le mix n'est jamais creusé quand le chant s'arrête).
  p.setVocalPocket(false, vocalPocketDepthDb(true));
  assert.equal(p.vocalPocketGainDb(), 0);
  assert.equal(p.vocalPocketActive, false);
  // Profondeur bornée : jamais plus creux que −6 dB ni plus plat que −0,5 dB.
  p.setVocalPocket(true, -99);
  assert.equal(p.vocalPocketGainDb(), -6);
  p.setVocalPocket(true, 5);
  assert.equal(p.vocalPocketGainDb(), -0.5);
  p.setVocalPocket(false);

  // 3) Transitions de chapitres : la voix sort en fondu sur une respiration, l'instrumental garde son
  //    gain — le ducking contextuel ne dépend que de `other` (loi pure `contextualStemGain`).
  const chapters = buildArrangementChapters({
    ostBpm: 120,
    ostFirstDownbeatSeconds: 0,
    ostEntrySeconds: 16,
    vocalStartSeconds: 16,
    chorusEndSeconds: 120,
    bareOutroStartSeconds: 180,
    ostDurationSeconds: 200,
    breathingWindows: [{ startSeconds: 60, endSeconds: 68 }],
  });
  const resp = chapters.find((c) => c.kind === 'respiration');
  assert.ok(resp && resp.instrumental, 'une respiration instrumentale existe');
  const inResp = (t: number) => !!resp && t >= resp.startSeconds && t < resp.endSeconds;
  assert.equal(contextualStemGain('vocals', inResp(64), 1, 1), 0, 'voix coupée pendant la respiration');
  for (const t of [30, 64, 150]) {
    assert.equal(contextualStemGain('drums', false, 1, CONTEXTUAL_DUCK_TARGET_GAIN), 1, `drums stable à ${t} s`);
    assert.equal(contextualStemGain('bass', false, 1, CONTEXTUAL_DUCK_TARGET_GAIN), 1, `bass stable à ${t} s`);
  }
  assert.ok(CONTEXTUAL_DUCK_MID_RATIO > 1, 'seuil de densité au-dessus de la médiane');
});
