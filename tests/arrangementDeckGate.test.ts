// ALC-370 — COUPE-CIRCUIT AUDIO ABSOLU et RECALAGE M1.
// Bug observé : en mode mono / « Vocal Only », traverser un bloc où la platine n'a aucun stem
// allumait le bouton M sans couper un seul décibel (aucun GainNode de stem n'existe dans ce mode) ;
// et un lancement à M1 pouvait démarrer sur une position résiduelle (01:15).
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementDeckGate.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

function fakePlayer(stemMode = true) {
  const calls = new Map<string, number[]>();
  const gates: boolean[] = [];
  const target = {
    position: 0,
    paused: false,
    gates,
    lastGain(stem: string) {
      const list = calls.get(stem) ?? [];
      return list.length ? list[list.length - 1] : null;
    },
    lastGate() {
      return gates.length ? gates[gates.length - 1] : null;
    },
    seek(t: number) { this.position = t; },
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; },
    record(stem: string, gain: number) {
      const list = calls.get(stem) ?? [];
      list.push(gain);
      calls.set(stem, list);
    },
    setStemVolume(stem: string, gain: number) { this.record(stem, gain); },
    setStemGain(stem: string, gain: number) { this.record(stem, gain); },
    setDeckGate(open: boolean) { gates.push(open); },
    setStemComplementHighPass() {},
    setVocalPocket() {},
    setMashupRole() {},
    setArrangementFilter() {},
    setPlaybackRate() {},
    setVocalOnlyStems() {},
    setSource() {},
    resume: async () => {},
    resumeContext: async () => 'running',
    updateDynamicOrchestralDucking() {},
    getStemEnvelopes: () => ({ vocals: [1] }),
    stemGainValue: () => null,
    isStemModeActive: () => stemMode,
    hasStemsLoaded: () => true,
    isPlaybackReady: () => true,
    trace() {},
  };
  return new Proxy(target, {
    get(o, k) {
      if (k === 'then') return undefined;
      if (k in o) return Reflect.get(o, k);
      return () => {};
    },
  });
}

async function harness(positionA: number, deckAExtra: Record<string, unknown> = {}) {
  const rune = Object.assign((x: unknown) => x, { raw: (x: unknown) => x, by: (fn: Function) => fn() });
  Object.assign(globalThis, { $state: rune, $derived: rune });
  const { mixerStore: store } = await import('$lib/stores/mixer.svelte');
  const frames = new Map<number, FrameRequestCallback>();
  let seq = 0;
  Object.assign(globalThis, {
    window: { setInterval: () => 1, clearInterval() {}, clearTimeout() {}, setTimeout },
    requestAnimationFrame(fn: FrameRequestCallback) { frames.set(++seq, fn); return seq; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  });
  const frame = () => { const batch = [...frames.values()]; frames.clear(); for (const fn of batch) fn(0); };
  const a = fakePlayer();
  const b = fakePlayer();
  Object.assign(store.getDeck('A'), {
    filePath: 'A.wav', stemsStatus: 'ready', baseBpm: 120, durationSeconds: 300, pitchPercent: 0,
    elapsedSeconds: positionA,
  }, deckAExtra);
  Object.assign(store.getDeck('B'), {
    filePath: 'B.wav', stemsStatus: 'ready', baseBpm: 120, durationSeconds: 300, pitchPercent: 0,
    elapsedSeconds: 0,
  });
  store.ensureStemsLoaded = async () => {};
  store.prepareDeckPlayback = async (id) => {
    const p = (id === 'A' ? a : b) as any;
    store.registerPlayer(id, p);
    p.seek(store.getDeck(id).elapsedSeconds);
    return p;
  };
  return { store, a, b, frame };
}

test('ALC-370 §1 — loi de la porte : bloc vide ou tout muté → fermée, hors partition → ouverte', async () => {
  const { deckGateOpen, arrangementBlockStems } = await import('$lib/utils/deckGate');
  assert.deepEqual(arrangementBlockStems({ vocals: true, drums: true, bass: false, other: true }), ['bass'], 'les stems du bloc sont ceux que le veto ne coupe pas');
  assert.deepEqual(arrangementBlockStems({}), [], 'aucun veto → bloc réellement vide');
  assert.equal(arrangementBlockStems(undefined), null, 'état non résolu → inconnu, jamais « vide »');

  const open = { inArrangement: true, blockStems: ['vocals'], mutes: {} };
  assert.equal(deckGateOpen(open), true, 'bloc avec voix → porte ouverte');
  assert.equal(deckGateOpen({ inArrangement: true, blockStems: [], mutes: {} }), false, 'bloc vide → porte FERMÉE');
  assert.equal(deckGateOpen({ inArrangement: true, blockStems: ['vocals'], mutes: { vocals: true } }), false, 'tout muté → fermée');
  assert.equal(deckGateOpen({ inArrangement: true, blockStems: ['vocals', 'bass'], mutes: { vocals: true } }), true, 'la basse suffit à garder la porte ouverte');
  assert.equal(deckGateOpen({ inArrangement: false, blockStems: [], mutes: {} }), true, 'hors partition, le DJ garde la main');
  assert.equal(deckGateOpen({ inArrangement: true, blockStems: null, mutes: {} }), true, 'jamais de coupure sur une ignorance');
});

test('ALC-370 §1 — la porte coupe le flux RÉEL dans les deux modes (stem ET mono/Vocal Only)', async () => {
  const { store, b, frame } = await harness(0);
  store.activeArrangementScore = {
    version: 1, title: 'Alternance M1/M9/M17/M25', masterBpm: 120,
    timeline: [
      { bar: 1, deckA: ['other'], deckB: [] },
      { bar: 9, deckA: ['other'], deckB: ['vocals'] },
      { bar: 17, deckA: ['other'], deckB: [] },
      { bar: 25, deckA: ['other'], deckB: ['vocals'] },
    ],
  } as any;
  try {
    await store.launchArrangementScore();
    frame();
    // M1 : B est vide sur le rouleau → la porte est FERMÉE (aucun stem n'est joué).
    assert.equal(store.arrangementBarNow, 1, 'tête sur M1');
    assert.equal(b.lastGate(), false, 'M1 : porte B fermée sur un bloc vide');

    // Le mode de lecture ne change RIEN : la porte est demandée fermée même en mono.
    Object.assign(b, { isStemModeActive: () => false });
    frame();
    assert.equal(b.lastGate(), false, 'M1 en mono / Vocal Only : porte toujours fermée (le mute de stem ne pourrait rien couper)');

    // M9 (32 s à 120 BPM) : la voix entre → la porte s'ouvre.
    const a = store.getPlayer('A') as any;
    a.position = 16.2; // 120 BPM → 2 s par mesure : M9 = 16 s
    frame();
    assert.equal(store.arrangementBarNow, 9, 'tête sur M9');
    assert.equal(b.lastGate(), true, 'M9 : porte B ouverte');

    // M17 : bloc vide de nouveau → fermée.
    a.position = 32.2; // M17 = 32 s
    frame();
    assert.equal(store.arrangementBarNow, 17, 'tête sur M17');
    assert.equal(b.lastGate(), false, 'M17 : porte B refermée');

    // M25 : dernier bloc chanté → ouverte.
    a.position = 48.2; // M25 = 48 s
    frame();
    assert.equal(store.arrangementBarNow, 25, 'tête sur M25');
    assert.equal(b.lastGate(), true, 'M25 : porte B rouverte');

    // Fin de partition : la porte est rendue au DJ (ouverte), jamais laissée fermée.
    store.stopArrangementScore();
    Object.assign(b, { isStemModeActive: () => true });
    store.applyStemMutes('B', 15);
    assert.equal(b.lastGate(), true, 'hors partition : porte ouverte');
  } finally {
    store.stopArrangementScore();
  }
});

test('ALC-370 §2 — lancement à M1 : Deck A recalé sur l’ancre, jamais sur 01:15 résiduel', async () => {
  const { arrangementAnchorSec } = await import('$lib/utils/deckGate');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: 0, gridOffsetMs: 75000 }), 0, 'l’offset de grille résiduel est ignoré');
  // ALC-371 : un downbeat TARDIF (> 8 s) n'est plus une ancre fiable — intro acoustique sans grosse
  // caisse, silence d'encodage ou levée très tardive — et l'ancre retombe sur 00:00 (offset borné).
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: 12.5, gridOffsetMs: 75000 }), 8, 'downbeat tardif borné, jamais 12,5 s ni 75 s');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: 79, gridOffsetMs: null }), 0, 'les 79 s de Greensleeves ne déplacent plus M1');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: 0.79, gridOffsetMs: 75000 }), 0.79, 'un petit silence d’encodage est corrigé, lui');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: null, gridOffsetMs: 2500 }), 2.5, 'sans downbeat connu, l’offset de grille sert de repli');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: null, gridOffsetMs: null }), 0, 'rien de connu → origine');

  // Store réel : Deck A traînait à 75 s (01:15) avec un offset de grille résiduel.
  const { store, a, frame } = await harness(75, { firstDownbeatSeconds: 0, gridOffsetMs: 75000 });
  store.activeArrangementScore = {
    version: 1, title: 'Départ propre', masterBpm: 120,
    timeline: [{ bar: 1, deckA: ['other'], deckB: [] }],
  } as any;
  try {
    await store.launchArrangementScore();
    frame();
    assert.equal(store.getDeck('A').elapsedSeconds, 0, 'l’état du Deck A est recalé sur M1');
    assert.equal(a.position, 0, 'le lecteur A est seeké sur M1 avant play()');
    assert.ok(store.arrangementStartPosA === 0, 'l’ancre « ARRÊT M1 » vaut 0');
  } finally {
    store.stopArrangementScore();
  }
});
