// ALC-312 : tests `node --test` de la brique audio « naturel & lisibilité des mashups » :
// Shared Glue Reverb (création + nettoyage), Vocal Pocket dynamique et transitions douces de stems.
// Lancement : node --import ./tests/loader.mjs --test tests/glueReverb.test.ts
//
// Les contextes WebAudio sont mockés (aucun navigateur ici) : on vérifie le CONTRAT — nombre de nœuds,
// topologie, réglages exacts, idempotence et nettoyage — ainsi que les replis quand un contexte ne
// fournit pas `createConvolver`. Le filtre *Vocal Pocket* est créé dans `loadStems` (qui lit de vrais
// fichiers via l'IPC Tauri, hors de portée d'un test Node) : on injecte donc un nœud factice pour
// vérifier la commande `setVocalPocket`, et on teste les constantes du filtre réellement attendues.

import { test } from 'node:test';
import assert from 'node:assert/strict';

interface FakeNode {
  label: string;
  connect(target: FakeNode): FakeNode;
  disconnect(): void;
}

function param(initial: number) {
  return {
    value: initial,
    cancelScheduledValues() {},
    setValueAtTime(v: number) {
      this.value = v;
    },
    setTargetAtTime(v: number) {
      this.value = v; // le mock applique la cible immédiatement (le lissage WebAudio n'est pas testable)
    },
  };
}

function gainNode(connections: Array<[string, string]>): FakeNode & { gain: ReturnType<typeof param> } {
  const node = {
    label: 'gain',
    gain: param(1),
    connect(target: any) {
      connections.push(['gain->', target?.label ?? target?.name ?? '?']);
      return target;
    },
    disconnect() {
      connections.push(['gain', 'DISCONNECT']);
    },
  };
  return node as any;
}

function ctxWith(connections: Array<[string, string]>, opts: { convolver?: boolean; compressor?: boolean } = {}) {
  const ctx: any = {
    sampleRate: 48000,
    state: 'running',
    currentTime: 0,
    destination: { name: 'destination' },
    createGain: () => gainNode(connections),
    createBiquadFilter: () => ({
      label: 'biquad',
      type: 'peaking',
      frequency: param(0),
      Q: param(1),
      gain: param(0),
      connect(target: any) {
        connections.push(['biquad->', target?.label ?? '?']);
        return target;
      },
      disconnect() {},
    }),
    createAnalyser: () => ({ label: 'analyser', fftSize: 1024, connect() {}, getByteTimeDomainData() {} }),
    createMediaElementSource: () => ({ connect() {}, disconnect() {} }),
    createBufferSource: () => ({
      buffer: null,
      playbackRate: param(1),
      detune: param(0),
      connect() {},
      disconnect() {},
      start() {},
      stop() {},
    }),
    createBuffer: (channels: number, length: number, sampleRate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        getChannelData: (i: number) => data[i],
      };
    },
    decodeAudioData: () => Promise.resolve({ length: 0 }),
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  if (opts.convolver !== false) {
    ctx.createConvolver = () => ({
      label: 'convolver',
      buffer: null as AudioBuffer | null,
      connect(target: any) {
        connections.push(['convolver->', target?.label ?? '?']);
        return target;
      },
      disconnect() {
        connections.push(['convolver', 'DISCONNECT']);
      },
    });
  }
  if (opts.compressor) {
    ctx.createDynamicsCompressor = () => ({
      label: 'compressor',
      threshold: param(0),
      knee: param(0),
      ratio: param(1),
      attack: param(0),
      release: param(0),
      connect(target: any) {
        connections.push(['compressor->', target?.name ?? target?.label ?? '?']);
        return target;
      },
      disconnect() {},
    });
  }
  return ctx;
}

test('ALC-312 : la réponse impulsionnelle est synthétisée en mémoire (stéréo, décroissante, déterministe)', async () => {
  const { synthesizeGlueImpulse, GLUE_REVERB_SECONDS } = await import('$lib/audio/player');
  const connections: Array<[string, string]> = [];
  const ctx = ctxWith(connections);
  const ir = synthesizeGlueImpulse(ctx as AudioContext, GLUE_REVERB_SECONDS);

  assert.equal(ir.numberOfChannels, 2, 'stéréo');
  assert.equal(ir.length, Math.floor(48000 * GLUE_REVERB_SECONDS), 'durée exacte demandée');
  assert.equal(ir.sampleRate, 48000);

  const left = ir.getChannelData(0);
  const right = ir.getChannelData(1);
  assert.equal(left[0] === 0, true, 'fondu d’attaque : premier échantillon nul (0 ou -0)');
  const energy = (data: Float32Array, from: number, to: number) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += Math.abs(data[i]);
    return sum;
  };
  assert.ok(energy(left, 1000, 4000) > 0, 'la queue porte du signal');
  assert.ok(
    energy(left, left.length - 2000, left.length) < energy(left, 0, 2000),
    'la queue décroît (réverb courte/moyenne, pas de drone)'
  );
  assert.notDeepEqual(Array.from(left.slice(0, 64)), Array.from(right.slice(0, 64)), 'canaux décorrélés');

  const again = synthesizeGlueImpulse(ctx as AudioContext, GLUE_REVERB_SECONDS);
  assert.deepEqual(
    Array.from(again.getChannelData(0).slice(0, 256)),
    Array.from(left.slice(0, 256)),
    'IR déterministe : même signal d’une exécution à l’autre'
  );
});

test('ALC-312 : le bus de réverbération partagée est unique et correctement chaîné', async () => {
  const { sharedGlueReverb, hasGlueReverb, releaseGlueReverb, GLUE_REVERB_DEFAULT_WET } = await import(
    '$lib/audio/player'
  );
  const connections: Array<[string, string]> = [];
  const ctx = ctxWith(connections) as AudioContext;

  assert.equal(hasGlueReverb(ctx), false, 'aucun bus avant création');
  const bus = sharedGlueReverb(ctx);
  assert.equal(bus.available, true, 'bus actif (createConvolver disponible)');
  assert.ok(bus.convolver && bus.wet);
  assert.equal(bus.wet!.gain.value, GLUE_REVERB_DEFAULT_WET, 'dosage subtil par défaut (8-15 %)');
  assert.equal(bus.convolver!.buffer?.numberOfChannels, 2, 'IR stéréo chargée dans le convolver');
  assert.equal(hasGlueReverb(ctx), true);

  // Chaînage : entrée → convolver → wet → Bus Glue Master (jamais directement la destination nue).
  assert.ok(
    connections.some(([from, to]) => from === 'gain->' && to === 'convolver'),
    'entrée → convolver'
  );
  assert.ok(
    connections.some(([from, to]) => from === 'convolver->' && to === 'gain'),
    'convolver → wet (gain de dosage)'
  );

  assert.equal(sharedGlueReverb(ctx), bus, 'idempotent : un seul bus par contexte');

  // Nettoyage.
  assert.equal(releaseGlueReverb(ctx), true, 'libération effective');
  assert.equal(hasGlueReverb(ctx), false, 'plus de bus après libération');
  assert.equal(releaseGlueReverb(ctx), false, 'seconde libération sans effet');
  assert.ok(connections.some(([, to]) => to === 'DISCONNECT'), 'les nœuds ont été débranchés');
});

test('ALC-312 : contexte sans createConvolver → bus inactif, jamais d’exception', async () => {
  const { sharedGlueReverb, hasGlueReverb } = await import('$lib/audio/player');
  const connections: Array<[string, string]> = [];
  const ctx = ctxWith(connections, { convolver: false }) as AudioContext;

  const bus = sharedGlueReverb(ctx);
  assert.equal(bus.available, false, 'repli inactif (moteur ancien / mock)');
  assert.equal(bus.convolver, null);
  assert.equal(bus.wet, null);
  assert.equal(hasGlueReverb(ctx), false);
});

test('ALC-312 : le Vocal Pocket est commandé (0 dB au repos, −3.5 dB voix active)', async () => {
  const { Player, VOCAL_POCKET_FREQ, VOCAL_POCKET_Q, VOCAL_POCKET_DB } = await import('$lib/audio/player');
  const connections: Array<[string, string]> = [];
  const ctx = ctxWith(connections);
  const audio: any = {
    paused: true,
    currentTime: 0,
    playbackRate: 1,
    muted: false,
    src: '',
    addEventListener() {},
    pause() {},
    play: () => Promise.resolve(),
    removeAttribute() {},
    load() {},
  };
  (globalThis as any).AudioContext = function () {
    return ctx;
  };
  (globalThis as any).document = { createElement: () => audio };
  (globalThis as any).window = { setInterval: () => 1, clearInterval() {} };

  assert.equal(VOCAL_POCKET_FREQ, 2000, 'peaking à 2 kHz');
  assert.equal(VOCAL_POCKET_Q, 1.2);
  assert.equal(VOCAL_POCKET_DB, -3.5);

  const p = new Player('A');
  assert.equal(p.hasVocalPocket(), false, 'le filtre naît avec le stem `other` (loadStems)');
  assert.equal(p.vocalPocketActive, false, 'repos : aucun pocket demandé');
  assert.equal(p.vocalPocketGainDb(), 0, 'repos : 0 dB');

  // Nœud factice injecté à la place du filtre réel (créé par loadStems, hors portée d'un test Node).
  const stub = { gain: param(0) };
  (p as any).vocalPocket = stub;

  p.setVocalPocket(true);
  assert.equal(p.vocalPocketActive, true);
  assert.equal(p.vocalPocketGainDb(), VOCAL_POCKET_DB);
  assert.equal(stub.gain.value, VOCAL_POCKET_DB, 'atténuation active appliquée au filtre');

  p.setVocalPocket(false);
  assert.equal(p.vocalPocketActive, false);
  assert.equal(p.vocalPocketGainDb(), 0);
  assert.equal(stub.gain.value, 0, 'relâche à 0 dB');
  assert.equal(p.hasVocalPocket(), true, 'le filtre reste en place (insertion permanente)');
});

test('ALC-312 : transitions douces des stems + send de réverbération branché au premier play', async () => {
  const { Player, STEM_TRANSITION_RAMP_MS, GLUE_REVERB_SEND_LEVEL, GLUE_REVERB_MAX_WET } = await import(
    '$lib/audio/player'
  );
  const connections: Array<[string, string]> = [];
  const ctx = ctxWith(connections);
  const audio: any = {
    paused: true,
    currentTime: 0,
    playbackRate: 1,
    muted: false,
    src: '',
    addEventListener() {},
    pause() {},
    play: () => Promise.resolve(),
    removeAttribute() {},
    load() {},
  };
  (globalThis as any).AudioContext = function () {
    return ctx;
  };
  (globalThis as any).document = { createElement: () => audio };
  (globalThis as any).window = { setInterval: () => 1, clearInterval() {} };

  assert.equal(STEM_TRANSITION_RAMP_MS, 90, 'rampe en lecture dans la fenêtre 50-120 ms');

  const p = new Player('A');
  const smooth = { gain: param(1) };
  const hard = { gain: param(1) };
  (p as any).stemGains = { vocals: smooth, drums: hard, bass: hard, other: hard };

  // Rampe douce : la cible passe par `setTargetAtTime` (aucune bascule sèche).
  p.setStemGainSmooth('vocals', 0);
  assert.equal(smooth.gain.value, 0, 'gain lissé appliqué');
  assert.equal((p as any).stemDesiredGains.vocals, 0, 'état désiré suivi (0 = muté)');
  p.setStemGainSmooth('vocals', 1, 120);
  assert.equal(smooth.gain.value, 1);
  assert.equal((p as any).stemDesiredGains.vocals, 1);

  // Coupure NETTE conservée sur le chemin `setStemGain` (stop/pause) : valeur posée sans rampe.
  p.setStemGain('vocals', 0);
  assert.equal(hard.gain.value, 1, 'les autres stems ne bougent pas');
  assert.equal(smooth.gain.value, 0);

  // Send de réverbération : branché au premier `playStems`, jamais au constructeur.
  assert.equal(p.hasGlueReverbSend(), false, 'aucun send avant le premier play');
  (p as any).stemBuffers = { vocals: {}, drums: {}, bass: {}, other: {} };
  await p.playStems(0);
  assert.equal(p.hasGlueReverbSend(), true, 'send branché pendant la lecture réelle');
  assert.ok(
    connections.some(([from, to]) => from === 'gain->' && to === 'gain'),
    'le send rejoint l’entrée du bus de réverbération'
  );

  p.setGlueReverbWet(1); // borné au plafond de sécurité
  p.detachGlueReverb();
  assert.equal(p.hasGlueReverbSend(), false, 'send débranché (libération propre)');
  assert.ok(GLUE_REVERB_SEND_LEVEL > 0 && GLUE_REVERB_MAX_WET <= 0.3);
});
