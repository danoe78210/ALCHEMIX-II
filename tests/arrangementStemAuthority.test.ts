// ALC-368 : le REPÈRE du Rouleau est l'AUTORITÉ FINALE des gains. Un stem absent du bloc courant est
// silencieux — même si l'alternance, le relais vocal, un preset ou un override DJ tentent de le rouvrir.
// Exerce le VRAI store : trame de partition ET seek explicite.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementStemAuthority.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

function fakePlayer() {
  const calls = new Map<string, number[]>();
  // Toute méthode non listée devient un no-op (le store appelle beaucoup de méthodes du Player) ;
  // `then` reste absent pour que l'objet ne soit jamais pris pour un thenable.
  const target = {
    position: 0,
    paused: false,
    calls,
    lastGain(stem: string) {
      const list = calls.get(stem) ?? [];
      return list.length ? list[list.length - 1] : null;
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
    setStemComplementHighPass() {},
    setVocalPocket() {},
    setMashupRole() {},
    setArrangementFilter() {},
    setPlaybackRate() {},
    updateDynamicOrchestralDucking() {},
    getStemEnvelopes: () => ({ vocals: [1] }),
    stemGainValue: () => null,
    isStemModeActive: () => true,
    hasStemsLoaded: () => true,
    isPlaybackReady: () => true,
    resumeContext: async () => 'running',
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

test('ALC-368 — VOIX B : coupée au bloc vide, rouverte au bloc suivant, sur trame ET sur seek', async () => {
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
  for (const id of ['A', 'B'] as const) {
    Object.assign(store.getDeck(id), {
      filePath: `${id}.wav`, stemsStatus: 'ready', baseBpm: 120, durationSeconds: 300, pitchPercent: 0,
    });
  }
  const dt = store.getDeck('B');
  // Partition alternée : B chante (M1), B est VIDE (M3), B chante de nouveau (M5).
  store.activeArrangementScore = {
    version: 1, title: 'Blocs alternés', masterBpm: 120,
    timeline: [
      { bar: 1, deckA: ['other'], deckB: ['vocals'] },
      { bar: 3, deckA: ['other'], deckB: [] },
      { bar: 5, deckA: ['other'], deckB: ['vocals'] },
    ],
  } as any;
  store.ensureStemsLoaded = async () => {};
  store.prepareDeckPlayback = async (id) => {
    const p = (id === 'A' ? a : b) as any;
    store.registerPlayer(id, p);
    p.seek(store.getDeck(id).elapsedSeconds);
    return p;
  };

  try {
    await store.launchArrangementScore();
    frame();
    // Bloc M1 : la voix B est écrite dans le repère → audible.
    assert.equal(dt.stemMutes.vocals, false, 'M1 : B.vocals non mutée');
    assert.ok((b.lastGain('vocals') ?? 0) > 0, 'M1 : gain B.vocals audible');

    // Franchissement du bloc VIDE (M3 à 4 s) : la voix doit tomber.
    a.position = 4.2;
    frame();
    assert.equal(store.arrangementBarNow, 3, 'la barre dorée est sur M3');
    assert.equal(dt.stemMutes.vocals, true, 'M3 : B.vocals mutée par le repère');
    assert.equal(b.lastGain('vocals'), 0, 'M3 : gain B.vocals à zéro');

    // Un automate rouvre la voix B : le veto du repère tient (autorité finale).
    dt.stemMutes.vocals = false;
    store.applyStemMutes('B', 15);
    assert.equal(b.lastGain('vocals'), 0, 'repère vide : aucune réouverture possible');
    // …et l'ouverture de complément (openGain) ne perce pas non plus.
    dt.stemMutes.vocals = false;
    store.setStemComplement('B', 'vocals', 0.8, 90);
    store.applyStemMutes('B', 15);
    assert.equal(b.lastGain('vocals'), 0, 'ni par une ouverture de complément');

    // Bloc suivant (M5 à 8 s) : la voix revient.
    a.position = 8.4;
    frame();
    assert.equal(store.arrangementBarNow, 5, 'la barre dorée est sur M5');
    assert.equal(dt.stemMutes.vocals, false, 'M5 : B.vocals rouverte par le repère');
    assert.ok((b.lastGain('vocals') ?? 0) > 0, 'M5 : gain B.vocals audible de nouveau');

    // SEEK explicite : le repère est appliqué DANS LE MÊME GESTE (pas de fenêtre de 16 ms).
    store.seek('A', 4.2 - store.deckA.elapsedSeconds);
    assert.equal(dt.stemMutes.vocals, true, 'seek vers M3 : B.vocals mutée immédiatement');
    assert.equal(b.lastGain('vocals'), 0, 'seek vers M3 : gain à zéro sans attendre la trame');

    // Fin de partition : le veto est lâché, le DJ retrouve ses quatre stems.
    store.stopArrangementScore();
    dt.stemMutes.vocals = false;
    store.applyStemMutes('B', 15);
    assert.ok((b.lastGain('vocals') ?? 0) > 0, 'hors partition : aucun veto résiduel');
  } finally {
    store.stopArrangementScore();
  }
});
