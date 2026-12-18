// Exécute les méthodes de transport du vrai store ; seuls WebAudio, les trames
// et les primitives réactives (inutile de monter une vue ici) sont remplacés.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('partition à froid : trame avant résolution de play, entrée vocale, pause, reprise et retour', async () => {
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
  function frame() {
    assert.ok(frames.size, 'trame de partition armée avant la résolution du play de B');
    const batch = [...frames.values()]; frames.clear(); for (const fn of batch) fn(0);
  }
  let release!: () => void;
  const cold = new Promise<void>(resolve => { release = resolve; });
  const makePlayer = (wait: boolean) => new Proxy({ position: 0, paused: false, pocket: false, role: '',
    seek(t: number) { this.position = t; }, pause() { this.paused = true; },
    play() { this.paused = false; return wait ? cold : Promise.resolve(); },
    setVocalPocket(v: boolean) { this.pocket = v; }, setMashupRole(v: string) { this.role = v; },
    resumeContext: async () => 'running', hasStemsLoaded: () => true, isPlaybackReady: () => true,
    getStemEnvelopes: () => ({ vocals: [1] }),
  }, { get: (o,k) => k === 'then' ? undefined : Reflect.get(o,k) ?? (() => {}) });
  const a = makePlayer(false), b = makePlayer(true);
  for (const id of ['A','B'] as const) Object.assign(store.getDeck(id), { filePath: id+'.wav', stemsStatus: 'ready', baseBpm: 120, durationSeconds: 240 });
  store.activeArrangementScore = { version: 1, title:'Test', masterBpm:120, eq:{duckTarget:'A.other',duckGainDb:-4}, timeline:[
    {bar:1, deckA:['other'], deckB:[], crossfader:0.3}, {bar:9,deckA:['other'],deckB:['vocals'],crossfader:0.7}
  ] } as any;
  store.ensureStemsLoaded = async () => {};
  store.prepareDeckPlayback = async id => { const p = id === 'A' ? a : b; store.registerPlayer(id,p as any); p.seek(store.getDeck(id).elapsedSeconds); return p as any; };
  const pending = store.launchArrangementScore();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(store.deckA.transport,'playing'); assert.equal(store.deckB.transport,'playing');
    a.position = store.arrangementStartPosA + 17; b.position = store.arrangementStartPosB + 17;
    frame(); assert.equal(store.isArrangementRunning,true,'l’état PLAY de la partition est actif dès le premier clic'); assert.equal(store.deckB.transport,'playing'); assert.equal(store.arrangementBarNow,9); assert.equal(store.deckB.elapsedSeconds,b.position);
    assert.ok((store.arrangementPlayheadBar ?? 0) > 9); assert.equal(store.crossfader,70);
    assert.equal(a.role,'ost-instrumental'); assert.equal(a.pocket,true);
    store.toggleArrangementPlayback();
    assert.equal(a.paused,true); assert.equal(b.paused,true); assert.equal(store.deckB.transport,'paused');
    release(); await pending; assert.equal(frames.size,0);
    const resumeA = a.position; await store.launchArrangementScore(); frame();
    assert.equal(a.position,resumeA); assert.equal(store.arrangementBarNow,9);
    store.stopAndRewindToM1(); assert.equal(store.deckA.transport,'stopped'); assert.equal(a.position,store.arrangementStartPosA);
  } finally { release(); store.stopArrangementScore(); }
});
