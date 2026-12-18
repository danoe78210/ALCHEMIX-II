// ALC-316 : tests `node --test` des garde-fous du démarrage de partition — « stems non montés dans le
// Player avant le clic » et remontée d'erreur de `play()` — plus l'assainissement des offsets de départ.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementLaunchGuards.test.ts
//
// Les décisions testables vivent dans le module PUR `src/lib/utils/arrangementLaunch.ts`. Le `Player`
// est exercé avec un `AudioContext` mocké : c'est le seul moyen de vérifier, hors navigateur, qu'un
// démarrage sans aucun buffer décodé LÈVE au lieu de ne rien faire (cause du blocage silencieux).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ARRANGEMENT_LAUNCH_CANCELLED,
  arrangementEngineMissingMessage,
  arrangementLaunchFailure,
  arrangementLaunchPrecheck,
  arrangementLaunchSettled,
  arrangementStemsMissingMessage,
  sanitizeArrangementPosition,
} from '$lib/utils/arrangementLaunch';
import {
  ARRANGEMENT_TRACE_STEPS,
  arrangementTraceErrorLine,
  arrangementTraceLine,
  arrangementTraceLog,
  arrangementTraceStamp,
  arrangementTraceSummary,
  pushArrangementTrace,
} from '$lib/utils/arrangementTrace';

function param(initial = 0) {
  return {
    value: initial,
    cancelScheduledValues() {},
    setValueAtTime() {},
    setTargetAtTime() {},
    exponentialRampToValueAtTime() {},
    linearRampToValueAtTime() {},
  };
}

function node(extra: Record<string, unknown> = {}) {
  return { connect() {}, disconnect() {}, ...extra };
}

function makeContext() {
  const ctx: any = {
    sampleRate: 48000,
    state: 'running',
    currentTime: 1,
    destination: node(),
    createGain: () => node({ gain: param(1) }),
    createBiquadFilter: () =>
      node({ type: 'peaking', frequency: param(0), Q: param(0), gain: param(0) }),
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
  return ctx;
}

function makeAudio() {
  return {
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
}

/** Installe les globals WebAudio/DOM nécessaires à un `new Player(...)` hors navigateur. */
function installPlayerGlobals() {
  const ctx = makeContext();
  const audio = makeAudio();
  (globalThis as any).AudioContext = function () {
    return ctx;
  };
  (globalThis as any).document = { createElement: () => audio };
  (globalThis as any).window = { setInterval: () => 1, clearInterval() {} };
  return { ctx, audio };
}

test('le premier seek de partition conserve son calage avant loadedmetadata', async () => {
  const { Player } = await import('$lib/audio/player');
  const { audio } = installPlayerGlobals();
  const p = new Player('A');
  audio.duration = Number.NaN;
  p.seek(78);
  assert.equal(p.position, 78);
  audio.duration = 80;
  p.seek(120);
  assert.equal(p.position, 80);
});

test('ALC-316 : stems non montés dans le Player → le démarrage LÈVE au lieu de rester silencieux', async () => {
  const { Player } = await import('$lib/audio/player');
  installPlayerGlobals();

  // 1) Mode stems ACTIF sans aucun buffer décodé : `play()` doit lever — sinon la position retomberait
  //    sur l'élément <audio> immobile (compteurs et Rouleau figés à 00:00, sans erreur).
  const p = new Player('A');
  assert.equal(p.hasStemsLoaded(), false, 'aucun stem monté avant le clic');
  p.setStemMode(true);
  await assert.rejects(() => p.play(), /mode stems actif mais aucun stem décodé/);

  // 2) `playStems` sans buffer décodable : aucun nœud créé → on lève explicitement
  //    (au lieu d'un `stemPlaying = false` muet qui fige la tête de lecture).
  const p2 = new Player('B');
  p2.setStemMode(false);
  await assert.rejects(() => p2.playStems(0), /aucun stem démarré \(deck B\)/);

  // 3) Les motifs affichés nomment la platine fautive, et l'état transitoire est relâché dans TOUS les
  //    cas (contrat de sortie du lancement) : la fenêtre « Démarrage… » ne peut plus rester ouverte.
  assert.match(arrangementStemsMissingMessage('A'), /Stems non montés sur la platine A/);
  assert.match(arrangementEngineMissingMessage('B'), /Platine B : moteur audio indisponible/);
  assert.match(ARRANGEMENT_LAUNCH_CANCELLED, /Démarrage annulé avant la lecture/);
  for (const playing of [true, false]) assert.equal(arrangementLaunchSettled(playing).starting, false);

  // 4) Aucun `return` muet en amont : les pré-conditions produisent toujours un motif (une seule ou
  //    aucune platine chargée → message explicite, jamais un abandon silencieux).
  assert.match(arrangementLaunchPrecheck({ hasA: false, hasB: true }) ?? '', /Chargez les deux platines/);
  assert.match(arrangementLaunchPrecheck({ hasA: true, hasB: false }) ?? '', /Chargez les deux platines/);
  assert.match(arrangementLaunchPrecheck({ hasA: false, hasB: false }) ?? '', /Chargez les deux platines/);
  assert.equal(arrangementLaunchPrecheck({ hasA: true, hasB: true }), null, 'les deux platines chargées → feu vert');

  // 5) Offsets de départ : jamais `NaN`/`Infinity` (tempos très éloignés → calcul de phase dégénéré),
  //    sinon la boucle de partition et les compteurs restent bloqués à 00:00 sans erreur levée.
  assert.equal(sanitizeArrangementPosition(Number.NaN), 0);
  assert.equal(sanitizeArrangementPosition(Number.POSITIVE_INFINITY), 0);
  assert.equal(sanitizeArrangementPosition(Number.NEGATIVE_INFINITY), 0);
  assert.equal(sanitizeArrangementPosition(-4), 0);
  assert.equal(sanitizeArrangementPosition('abc'), 0);
  assert.equal(sanitizeArrangementPosition(undefined), 0);
  assert.equal(sanitizeArrangementPosition(12.5), 12.5, 'une position valide passe inchangée');
});


test('ALC-317 : un clic sur ▶ Écouter la partition laisse TOUJOURS une trace et libère ses états', () => {
  // 1) Chaque étape documentée du chemin produit une ligne lisible : un clic ne peut plus se terminer
  //    en silence total (ni console, ni interface) sans qu'une trace le montre.
  for (const step of ARRANGEMENT_TRACE_STEPS) {
    const line = arrangementTraceLine(step, 'détail de test');
    assert.ok(line.includes(step), `étape tracée : ${step}`);
    assert.match(line, /^\d{2}:\d{2}:\d{2}\.\d{3} /, 'horodatage court en tête de ligne');
    assert.ok(!line.includes('\n'), 'une trace = une seule ligne');
  }
  assert.match(arrangementTraceStamp(0), /^\d{2}:\d{2}:\d{2}\.\d{3}$/);
  assert.ok(!arrangementTraceLine('launch:OK', '   ').includes('→'), 'un détail vide n’ajoute pas de flèche');

  // 2) Anneau de diagnostic : la plus récente en tête, taille bornée, aucun doublon empilé.
  let ring: string[] = [];
  for (let i = 1; i <= 20; i++) ring = pushArrangementTrace(ring, 'ligne ' + i, 12);
  assert.equal(ring.length, 12, 'anneau borné à 12 lignes');
  assert.equal(ring[0], 'ligne 20', 'la plus récente en tête');
  assert.equal(ring[11], 'ligne 9', 'les plus anciennes sont évincées');
  ring = pushArrangementTrace(ring, 'ligne 20');
  assert.equal(ring.filter((l) => l === 'ligne 20').length, 1, 'pas de doublon consécutif');
  assert.equal(arrangementTraceSummary([]), 'aucune trace');
  assert.equal(arrangementTraceSummary(ring).split('\n').length, 12, 'l’infobulle porte l’anneau complet');

  // 3) Échec de `play()` : motif nommé, trace d’erreur préfixée, état transitoire libéré (aucune
  //    partition « en cours » fantôme, aucun clic sans explication).
  const echec = arrangementLaunchFailure(new Error('play() refusé par le moteur audio'));
  assert.match(echec.arrangementError, /play\(\) refusé/);
  const ligneErr = arrangementTraceErrorLine('launch:échec', echec.arrangementError);
  assert.match(ligneErr, /^\[ARR-LAUNCH-ERR\] \d{2}:\d{2}:\d{2}\.\d{3} launch:échec → play\(\) refusé/);
  const apresEchec = pushArrangementTrace(ring, '⚠ ' + arrangementTraceLine('launch:échec', echec.arrangementError));
  assert.ok(apresEchec.length > 0 && apresEchec[0].startsWith('⚠ '), 'l’échec laisse une trace visible, en tête');
  assert.equal(arrangementLaunchSettled(false).starting, false, 'startingArrangement libéré après échec');
  assert.equal(arrangementLaunchSettled(false).playing, false, 'aucune lecture fantôme après échec');

  // 4) Annulation : elle est tracée elle aussi (jamais un retour muet), et libère les mêmes états.
  assert.match(arrangementTraceLine('launch:annulé', ARRANGEMENT_LAUNCH_CANCELLED), /launch:annulé → Démarrage annulé/);
  assert.equal(arrangementLaunchSettled(false).starting, false);

  // 5) La journalisation console ne doit jamais lever (environnement sans console = pas de blocage).
  arrangementTraceLog(arrangementTraceLine('launch:OK', 'test'));
  arrangementTraceLog('trace d’erreur', true);
});
