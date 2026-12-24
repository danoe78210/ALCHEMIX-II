// ALC-371 — COURBES AUDIO RÉELLES dans les blocs du rouleau + garde-fou de l'ancre M1 + dB complet.
// Lancement : node --import ./tests/loader.mjs --test tests/rollWaveform.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8');
const ROLL = src('components/ArrangementRoll.svelte');

test('ALC-371 §1 — fenêtre temporelle d’un bloc : M1 = ancre, une mesure = barSec', async () => {
  const { blockSourceWindow } = await import('$lib/utils/rollWaveform');
  // Départ à M1 : la fenêtre commence EXACTEMENT sur l'ancre de la platine.
  assert.deepEqual(blockSourceWindow({ bar: 1, bars: 8, anchorSec: 0.79, barSec: 2 }), { startSec: 0.79, endSec: 16.79 });
  // Un bloc de 8 mesures à partir de M9 (120 BPM → 2 s/mesure) : 16 s → 32 s.
  assert.deepEqual(blockSourceWindow({ bar: 9, bars: 8, anchorSec: 0, barSec: 2 }), { startSec: 16, endSec: 32 });
  // Un `startBar > 1` explicite décale bien la fenêtre.
  assert.deepEqual(blockSourceWindow({ bar: 5, bars: 4, anchorSec: 0, barSec: 2 }), { startSec: 8, endSec: 16 });
  // Jamais de fenêtre négative ni inversée.
  assert.deepEqual(blockSourceWindow({ bar: 1, bars: 0, anchorSec: 0, barSec: 2 }), { startSec: 0, endSec: 0 });
  assert.equal(blockSourceWindow({ bar: 1, bars: 4, anchorSec: -5, barSec: NaN }).startSec, 0, 'entrées aberrantes ramenées à l’origine');
});

test('ALC-371 §1 — échantillonnage : silence plat, voix pleine, hors-piste honnête', async () => {
  const { sampleEnvelopeWindow } = await import('$lib/utils/rollWaveform');
  // Enveloppe de test : 100 bins pour 100 s — silence dans la première moitié, plein ensuite.
  const env = Array.from({ length: 100 }, (_, i) => (i < 50 ? 0 : 1));
  const silence = sampleEnvelopeWindow(env, 100, 0, 10, 8);
  assert.equal(silence.length, 8, '8 points demandés');
  assert.ok(silence.every((v) => v === 0), 'fenêtre de silence → silhouette plate');
  const plein = sampleEnvelopeWindow(env, 100, 60, 70, 8);
  assert.ok(plein.every((v) => v === 1), 'fenêtre chantée → amplitude pleine');
  const hors = sampleEnvelopeWindow(env, 100, 200, 210, 8);
  assert.ok(hors.every((v) => v === 0), 'au-delà de la piste : zéro, jamais du signal inventé');
  assert.deepEqual(sampleEnvelopeWindow(null, 100, 0, 10, 8), [], 'sans enveloppe, aucune courbe');
  assert.deepEqual(sampleEnvelopeWindow(env, 0, 0, 10, 8), [], 'durée inconnue → aucune courbe');
  // Le Float32Array du Player est accepté tel quel (même contrat que `number[]`).
  assert.equal(sampleEnvelopeWindow(new Float32Array([0.5, 0.5]), 10, 0, 10, 4).length, 4);
});

test('ALC-371 §1 — chemin SVG : silhouette mirroir, bornée, fermée', async () => {
  const { waveformPath, waveformPointCount, ROLL_WAVE_MAX_POINTS } = await import('$lib/utils/rollWaveform');
  const plat = waveformPath([0, 0, 0]);
  assert.ok(plat.startsWith('M0.00,50.00L50.00,50.00L100.00,50.00'), 'silence → fil central');
  assert.ok(plat.endsWith('Z'), 'silhouette fermée');
  const plein = waveformPath([1]);
  assert.ok(plein.includes('50.00,4.00') && plein.includes('50.00,96.00'), 'amplitude 1 → ±46 % autour du centre');
  assert.equal(waveformPath([]), '', 'aucun point → aucun chemin');
  assert.ok(!waveformPath([Number.NaN, 5]).includes('NaN'), 'valeurs non finies neutralisées');
  assert.equal(waveformPointCount(90), 30, '≈ 1 point tous les 3 px');
  assert.equal(waveformPointCount(99999), ROLL_WAVE_MAX_POINTS, 'plafond de points');
  assert.equal(waveformPointCount(0), 24, 'plancher de points');
});

test('ALC-371 §1 — le rouleau DESSINE la courbe dans la perforation, sans rAF', () => {
  assert.ok(ROLL.includes("from '$lib/utils/rollWaveform'"), 'les lois pures sont importées');
  // ALC-374 : un `<path>` unique de barres verticales par bloc.
  assert.ok(ROLL.includes('{@const wave = segWave(seg)}') && ROLL.includes('d={wave.d}'), 'silhouette SVG par bloc (un seul path)');
  assert.ok(ROLL.includes('preserveAspectRatio="none"'), 'étirée aux bornes du bloc, quel que soit le zoom');
  assert.ok(ROLL.includes("mixerStore.getPlayer(id)?.getStemEnvelopes()"), 'source réelle : enveloppe par stem');
  assert.ok(ROLL.includes('d.waveformPeaks ?? []'), 'repli mono / Vocal Only : enveloppe globale de la platine');
  assert.ok(ROLL.includes("d.stemsStatus === 'ready'"), 'les stems ne sont lus que si la séparation est prête');
  // ALC-373 : une seule loi d'échantillonnage — `sampleBlockWaveform` applique bar→sourceSec→bin.
  // ALC-428 : la vue ne recompose plus la fenêtre — elle lit un RELEVÉ (horloge de la platine,
  // décalage de source, résolution) et l'échantillonne par la loi. La formule bar→sourceSec→bin reste
  // dans `rollWaveform`, appelée une seule fois, pour toutes les couches.
  const PHASE_SRC = src('utils/arrangementPhase.ts');
  assert.ok(
    ROLL.includes('scoreWaveReadout(') && ROLL.includes('sampleReadoutWindow('),
    'alignement temporel par la loi pure'
  );
  assert.ok(
    PHASE_SRC.includes('sampleBlockWaveform({') && PHASE_SRC.includes('nativeDurationSeconds: readout.nativeDurationSeconds'),
    'la loi d’échantillonnage est appelée au même endroit pour toutes les couches'
  );
  assert.ok(!/sampleBlockWaveform\(\{/.test(ROLL), 'aucune fenêtre recomposée dans la vue');
  // ALC-428 : la largeur du bloc entre dans le RELEVÉ, qui en déduit la résolution par la loi unique.
  assert.ok(ROLL.includes('widthPx: (seg.bars / axis) * paperW'), 'points proportionnels à la largeur du bloc');
  // Aucune boucle d'animation ajoutée : la courbe suit l'état, pas le temps.
  assert.ok(!/setInterval|requestAnimationFrame/.test(ROLL.slice(ROLL.indexOf('function segWave'), ROLL.indexOf('function scrubRatio'))), 'aucun timer dans le tracé des courbes');
  // Clip aux bords arrondis : la fente porte déjà `overflow: hidden` + `border-radius: 15px`.
  assert.ok(ROLL.includes('.vz-perf-wave {') && ROLL.includes('border-radius: 15px;') && ROLL.includes('overflow: hidden;'), 'silhouette clippée au rayon de la fente');
});

test('ALC-371 §2 — ancre M1 bornée à 8 s : plus de départ à 01:19', async () => {
  const { arrangementAnchorSec, MAX_AUTO_DOWNBEAT_ANCHOR_SEC } = await import('$lib/utils/deckGate');
  assert.equal(MAX_AUTO_DOWNBEAT_ANCHOR_SEC, 8, 'garde-fou publié');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: 79, gridOffsetMs: null }), 0, 'intro acoustique de 79 s → 00:00');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: 79, gridOffsetMs: 79000 }), 8, 'offset de grille lui aussi borné');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: 0.79, gridOffsetMs: null }), 0.79, 'silence d’encodage corrigé');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: 8, gridOffsetMs: null }), 8, 'la borne elle-même reste valable');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: 8.01, gridOffsetMs: null }), 0, 'au-delà, retour à zéro');
  assert.equal(arrangementAnchorSec({ firstDownbeatSeconds: null, gridOffsetMs: 60000 }), 8, 'grille seule : bornée à 8 s');
});

test('ALC-371 §3 — « +0,0 dB » ne peut plus être rogné', () => {
  assert.ok(ROLL.includes('.vz-reg-db { flex: 0 0 auto; min-width: 3.7em;'), 'largeur réservée à la valeur');
  assert.ok(ROLL.includes('.vz-reg-gain { flex: 1 1 0%; min-width: 44px; width: 44px;'), 'le curseur garde une cible visible');
  assert.ok(ROLL.includes('--orgue-head-w: 9.5rem;'), 'colonne élargie à 152 px pour porter des cibles de 24 px');
  assert.ok(ROLL.includes('{stemGainDbText(consoleState.stemGainDb(row.deck, row.stem))}'), 'la valeur affichée reste « +0,0 dB » (helper de la loi)');
});

test('ALC-372 §1 — Platine B parallèle depuis M1 : la fenêtre de M9 colle à elapsedSeconds (zéro décalage)', async () => {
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
  const mk = () => {
    const t: any = { position: 0, seek(v: number) { t.position = v; }, play() { return Promise.resolve(); }, pause() {},
      setDeckGate() {}, setStemVolume() {}, setStemGain() {}, setStemComplementHighPass() {}, setVocalPocket() {},
      setMashupRole() {}, setArrangementFilter() {}, setPlaybackRate() {}, setVocalOnlyStems() {}, setSource() {},
      resume: async () => {}, resumeContext: async () => 'running',
      getStemEnvelopes: () => ({ vocals: [1] }), stemGainValue: () => null,
      isStemModeActive: () => true, hasStemsLoaded: () => true, isPlaybackReady: () => true, trace() {} };
    return new Proxy(t, { get: (o, k) => (k === 'then' ? undefined : k in o ? Reflect.get(o, k) : () => {}) });
  };
  const a = mk(), b = mk();
  for (const id of ['A', 'B'] as const) {
    Object.assign(store.getDeck(id), {
      filePath: `${id}.wav`, stemsStatus: 'ready', baseBpm: 120, durationSeconds: 300, pitchPercent: 0, elapsedSeconds: 0,
      firstDownbeatSeconds: id === 'A' ? 0 : 4, gridOffsetMs: null,
    });
  }
  // Partition : B joue en PARALLÈLE depuis M1, sa voix entre seulement à M9 (entryBar = 9).
  store.activeArrangementScore = {
    version: 1, title: 'B parallèle, voix à M9', masterBpm: 120,
    timeline: [
      { bar: 1, deckA: ['other'], deckB: [] },
      { bar: 9, deckA: ['other'], deckB: ['vocals'] },
    ],
    deckB: { entryBar: 9 },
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
    const clockB = store.rollClockFor('B')!;
    assert.equal(clockB.downbeatSeconds, 4, 'ancre de B = son downbeat réel, PAS 4 + (entryBar-1)×mesure');
    // M1 : la courbe commence exactement là où Deck B est réellement seekée.
    assert.equal(store.arrangementSourceSecAtBar('B', 1), 4, 'M1 → 4 s (position réelle de B au départ)');
    assert.equal(store.getDeck('B').elapsedSeconds, 4, 'Deck B démarre à 4 s, en parallèle de A');
    // M9 (8 mesures plus loin à 120 BPM = 16 s) : la fenêtre du bloc est 20 s → 36 s, pas 0 → 16 s.
    assert.equal(store.arrangementSourceSecAtBar('B', 9), 20, 'M9 → 20 s (et non 04 s + entryBar)');
    const win = (await import('$lib/utils/rollWaveform')).blockSourceWindow({
      bar: 9, bars: 8, anchorSec: clockB.downbeatSeconds, barSec: clockB.barSeconds,
    });
    assert.deepEqual(win, { startSec: 20, endSec: 36 }, 'bloc M9–M17 : 20 s → 36 s dans le fichier de B');
    // La position attendue au même instant si B jouait depuis M1 : 4 + 16 = 20 s → coïncidence exacte.
    assert.equal(win.startSec, 4 + 16, 'zéro décalage avec l’audio réel de B à M9');
    // Et l’axe de A reste indépendant : 0 → 16 s pour le même bloc.
    assert.equal(store.arrangementSourceSecAtBar('A', 9), 16, 'A garde son propre axe (ancre 0 s)');
  } finally {
    store.stopArrangementScore();
  }
});

test('ALC-372 §2 — deux blocs contigus gardent la même échelle (aucune marche d’escalier)', async () => {
  const { normalizeEnvelopeGlobal, sampleEnvelopeWindow } = await import('$lib/utils/rollWaveform');
  // Enveloppe NON normalisée (pics arbitraires jusqu’à 10) : c’est le cas du repli `waveformPeaks`.
  const brute = Array.from({ length: 200 }, (_, i) => (i < 100 ? 2 : 10));
  const env = normalizeEnvelopeGlobal(brute)!;
  assert.ok(Math.max(...Array.from(env, (v) => Number(v))) <= 1.0001, 'ramenée à 0..1 sur le max GLOBAL');
  // Bloc A = [50, 100) et bloc B = [100, 150) : même échelle de part et d’autre de la frontière 100.
  const blocA = sampleEnvelopeWindow(env, 200, 50, 100, 24);
  const blocB = sampleEnvelopeWindow(env, 200, 100, 150, 24);
  assert.ok(Math.abs(blocA[blocA.length - 1] - 0.2) < 1e-6, 'fin du bloc A : 2/10 = 0,2 (tolérance float32)');
  assert.ok(Math.abs(blocB[0] - 1) < 1e-6, 'début du bloc B : 10/10 = 1');
  // Aucune normalisation LOCALE : le bloc calme ne remonte pas à 1.
  assert.ok(Math.max(...blocA) <= 0.21, 'le bloc calme reste calme (pas de remise à l’échelle par bloc)');
  // Une enveloppe déjà dans 0..1 est rendue TELLE QUELLE (aucune dérive, aucune copie inutile).
  const deja = new Float32Array([0, 0.5, 1]);
  assert.equal(normalizeEnvelopeGlobal(deja), deja, 'enveloppe déjà normalisée : inchangée');
  assert.equal(normalizeEnvelopeGlobal(null), null, 'sans enveloppe : null');
});

test('ALC-373 §1 — B VOIX reste sur `vocals` en mode mono / Vocal Only (jamais B INSTRU)', async () => {
  const { projectCueStemsForVocalOnly } = await import('$lib/utils/rollWaveform');
  const { scoreRegisterRows, scoreChapterBounds } = await import('$lib/utils/rollDisplay');
  // Loi de projection : `vocals` est PRÉSERVÉ, un repère purement instrumental se réduit au silence.
  assert.deepEqual(projectCueStemsForVocalOnly(['vocals']), ['vocals'], 'la voix reste la voix');
  assert.deepEqual(projectCueStemsForVocalOnly(['vocals', 'other', 'drums']), ['vocals'], 'aucun stem dérivé de la voix');
  assert.deepEqual(projectCueStemsForVocalOnly(['other']), [], 'pas de proxy trompeur sur une platine non séparée');
  assert.deepEqual(projectCueStemsForVocalOnly([]), [], 'liste vide → silence');

  // Affichage : les bornes projetées ne peuplent QUE la piste VOIX de B.
  const rows = scoreRegisterRows(scoreChapterBounds([{ bar: 1, deckA: ['other'], deckB: ['vocals'] }], { totalBars: 32 }));
  const actives = rows.flatMap((r) => (r.segments.some((s) => s.active) ? [`${r.deck}:${r.stem}`] : []));
  assert.deepEqual(actives.sort(), ['A:other', 'B:vocals'], 'bloc sur B VOIX uniquement — B BATT/BASSE/INSTRU vides');
  assert.ok(!actives.includes('B:other'), 'jamais de bloc sur B INSTRU');

  // Le rouleau passe bien par CETTE loi (une seule vérité, pas une copie locale).
  assert.ok(ROLL.includes('projectCueStemsForVocalOnly((cue as RollCueLike).deckB)'), 'la vue projette les repères de B');
  assert.ok(ROLL.includes("from '$lib/utils/rollWaveform'"), 'loi importée, pas réimplémentée');

  // Moteur : sur une platine vocal-only, seuls `vocals` sont ouverts.
  const rune = Object.assign((x: unknown) => x, { raw: (x: unknown) => x, by: (fn: Function) => fn() });
  Object.assign(globalThis, { $state: rune, $derived: rune });
  const { mixerStore: store } = await import('$lib/stores/mixer.svelte');
  Object.assign(globalThis, {
    window: { setInterval: () => 1, clearInterval() {}, clearTimeout() {}, setTimeout },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
  });
  const mk = () => {
    const t: any = { position: 0, seek() {}, play() { return Promise.resolve(); }, pause() {}, setDeckGate() {},
      setStemVolume() {}, setStemGain() {}, setStemComplementHighPass() {}, setVocalPocket() {}, setMashupRole() {},
      setArrangementFilter() {}, setPlaybackRate() {}, setVocalOnlyStems() {}, setSource() {}, resume: async () => {},
      resumeContext: async () => 'running', getStemEnvelopes: () => null, stemGainValue: () => null,
      isStemModeActive: () => false, hasStemsLoaded: () => true, isPlaybackReady: () => true, trace() {} };
    return new Proxy(t, { get: (o, k) => (k === 'then' ? undefined : k in o ? Reflect.get(o, k) : () => {}) });
  };
  const a = mk(), b = mk();
  Object.assign(store.getDeck('A'), { filePath: 'A.wav', stemsStatus: 'ready', baseBpm: 96.2, durationSeconds: 250, pitchPercent: 0 });
  // Platine B « (vocal only) » : aucune séparation, jamais `stemsStatus === 'ready'`.
  Object.assign(store.getDeck('B'), { filePath: 'B (vocal only).wav', trackTitle: 'Thom Yorke (vocal only)',
    stemsStatus: 'none', baseBpm: 96.2, durationSeconds: 250, pitchPercent: 0 });
  store.activeArrangementScore = { version: 1, title: 'Vocal only', masterBpm: 96.2,
    timeline: [{ bar: 1, deckA: ['other'], deckB: ['vocals'] }] } as any;
  store.ensureStemsLoaded = async () => {};
  store.prepareDeckPlayback = async (id) => {
    const p = (id === 'A' ? a : b) as any;
    store.registerPlayer(id, p);
    return p;
  };
  try {
    assert.equal(store.deckIsVocalOnly('B'), true, 'la platine est bien reconnue vocal-only');
    await store.launchArrangementScore();
    const m = store.getDeck('B').stemMutes;
    assert.equal(m.vocals, false, 'VOIX B ouverte');
    assert.equal(m.other, true, 'INSTRU B fermée — le bloc ne se joue pas sur `other`');
    assert.equal(m.drums, true, 'BATT B fermée');
    assert.equal(m.bass, true, 'BASSE B fermée');
  } finally {
    store.stopArrangementScore();
  }
});

test('ALC-373 §2 — identité stricte tête dorée ↔ pic, avec playbackRate ≠ 1', async () => {
  const { barToSourceSeconds, sourceSecToBinIndex, sampleBlockWaveform } =
    await import('$lib/utils/rollWaveform');
  const params = { anchorSec: 0, masterBpm: 96.2, effectivePlaybackRate: 1.053 };
  // Durée NATIVE du fichier : jamais multipliée ni divisée par le ratio.
  const nativeDuration = 250;
  const peaks = Array.from({ length: 1000 }, () => 0);
  peaks[84] = 1; // pic placé à 21,06 s : 21,06 / 250 × 1000 = 84,24 → bin 84
  assert.equal(sourceSecToBinIndex(21.06, nativeDuration, peaks.length), 84, 'index du pic vocal');

  // Mesure où la tête dorée affiche 21,06 s : 1 + 21,06 / (2,4948 × 1,053) = 9,0166
  const bar = 1 + 21.06 / ((60 / 96.2) * 4 * 1.053);
  assert.ok(Math.abs(bar - 9.0166) < 0.001, `mesure attendue ≈ 9,02 (${bar})`);
  assert.ok(Math.abs(barToSourceSeconds(bar, params) - 21.06) < 0.05, 'barToSourceSeconds rend 21,06 s à 0,05 s près');
  // …et sans le ratio, la même mesure pointerait 1,05 s plus tôt : c'est la dérive corrigée.
  assert.ok(Math.abs(barToSourceSeconds(bar, { ...params, effectivePlaybackRate: 1 }) - 21.06) > 0.9, 'le ratio change réellement la position');

  // Échantillonnage du bloc M9–M17 : le pic apparaît dans les toutes premières colonnes.
  const block = sampleBlockWaveform({ startBar: 9, endBar: 17, sampleCount: 96, envelope: peaks,
    nativeDurationSeconds: nativeDuration, ...params });
  const firstLoud = block.findIndex((v) => v > 0.5);
  assert.ok(firstLoud >= 0 && firstLoud <= 2, `pic vocal trouvé dès la colonne ${firstLoud} (≤ 1 bin de tolérance)`);
  // Hors plage : silence plat, jamais de bouclage.
  assert.equal(sourceSecToBinIndex(-1, nativeDuration, 1000), -1, 'avant le début du fichier');
  assert.equal(sourceSecToBinIndex(250, nativeDuration, 1000), -1, 'au-delà de la durée native');
  assert.ok(sampleBlockWaveform({ startBar: 1, endBar: 2, sampleCount: 8, envelope: peaks,
    nativeDurationSeconds: nativeDuration, anchorSec: 300, masterBpm: 96.2, effectivePlaybackRate: 1.053 })
    .every((v) => v === 0), 'bloc hors piste → zéro');
});

test('ALC-373 §3 — continuité aux frontières : aucun saut d’échelle à M9', async () => {
  const { sampleBlockWaveform, normalizeEnvelopeGlobal } = await import('$lib/utils/rollWaveform');
  // M1–M9 fort (1), M9–M17 faible (0,2) : la frontière doit être NETTE, pas normalisée à l'échelle 1.
  // 1 s par bin sur 250 s : la frontière M9 (16 s à 120 BPM) tombe sur le bin 16.
  const peaks = Array.from({ length: 250 }, (_, i) => (i < 16 ? 1 : 0.2));
  const env = normalizeEnvelopeGlobal(peaks)!;
  const params = { anchorSec: 0, masterBpm: 120, effectivePlaybackRate: 1, nativeDurationSeconds: 250, envelope: env };
  const a = sampleBlockWaveform({ ...params, startBar: 1, endBar: 9, sampleCount: 48 });
  const b = sampleBlockWaveform({ ...params, startBar: 9, endBar: 17, sampleCount: 48 });
  // ALC-392 : l'interpolation linéaire adoucit la frontière — le bloc fort n'est plus « exactement 1
  // partout », mais il RESTE à l'échelle globale (aucune remise à 1 par bloc, aucun saut d'échelle).
  assert.ok(a.filter((v) => Math.abs(v - 1) < 1e-6).length >= Math.ceil(a.length * 0.8), 'bloc fort à l’échelle globale (1) sur l’essentiel du bloc');
  assert.ok(a.every((v) => v <= 1 + 1e-6), 'aucune valeur au-dessus de 1');
  assert.ok(b.filter((v) => Math.abs(v - 0.2) < 1e-6).length >= Math.ceil(b.length * 0.8), 'bloc faible à 0,2 — aucune remise à 1 par bloc');
  assert.ok(Math.max(...b) < Math.min(...a) + 1e-9, 'aucun saut d’échelle entre les deux blocs');
  assert.ok(b.every((v) => v < a[0]), 'la frontière M9 est franche : pas de marche d’escalier artificielle');
});

const ROLL_WAVE_MAX_AMPLITUDE = 0.7;

test('ALC-374 §C.3 — barres 1,5 px en UN SEUL <path> par bloc, amplitude bornée à 0,70', async () => {
  const { waveformBarsPath, ROLL_WAVE_MAX_AMPLITUDE, scaleLaneSamples } = await import('$lib/utils/rollWaveform');
  const amps = [0, 0.2, 0.35, 0.7, 0.7, 0.1, 0, 0.5];
  const d = waveformBarsPath(amps);
  // Une commande par colonne NON muette (les colonnes à 0 ne dessinent rien).
  const bars = d.match(/M[\d.]+ [\d.]+V[\d.]+/g) ?? [];
  assert.equal(bars.length, 6, 'une barre par colonne audible (6 sur 8), les deux silences restent vides');
  assert.ok(!d.includes('NaN'), 'aucune coordonnée invalide');
  // Sommet borné : demi-hauteur = 0,70 × 100 / 2 = 35 → y ∈ [15 ; 85].
  for (const m of bars) {
    const [, y1, y2] = m.match(/M[\d.]+ ([\d.]+)V([\d.]+)/)!;
    assert.ok(Number(y1) >= 15 - 1e-6 && Number(y2) <= 85 + 1e-6, `barre bornée (${y1}→${y2})`);
  }
  assert.equal(waveformBarsPath([]), '', 'aucun point → aucun tracé');
  assert.equal(ROLL_WAVE_MAX_AMPLITUDE, 0.7, 'plafond publié');
  // Le rendu du rouleau : un path, un stroke de 1,5 px non mis à l'échelle, rendering crisp.
  assert.ok(ROLL.includes('vector-effect="non-scaling-stroke"') && ROLL.includes('stroke-width="1.5"') && ROLL.includes('shape-rendering="crispEdges"'), 'traits non mis à l’échelle et nets');
  assert.ok(!/<rect/.test(ROLL.slice(ROLL.indexOf('class="vz-perf-wave'), ROLL.indexOf('class="vz-perf-wave') + 800)), 'aucun <rect> individuel : DOM léger en vue GLOBAL');
  // Compression sqrt : un passage discret reste visible, un passage fort ne sature pas.
  const scaled = scaleLaneSamples([0, 0.25, 1, 4], 1);
  assert.ok(scaled[1] > 0 && scaled[1] < scaled[2] && scaled[2] <= ROLL_WAVE_MAX_AMPLITUDE, 'échelle monotone et bornée');
  assert.equal(scaled[3], ROLL_WAVE_MAX_AMPLITUDE, 'au-delà du p95 : plafonné, jamais 100 %');
});

test('ALC-374 §A/B — horloge CONTINUE sur l’axe du score + badge d’ancre', () => {
  // ALC-374 : l'horloge lit la position fractionnaire, plus la mesure entière.
  assert.ok(ROLL.includes('mixerStore.arrangementPlayheadBar') && ROLL.includes('const frac = Number.isFinite('), 'horloge sur la position fractionnaire');
  assert.ok(!/const seconds = usable \? Math.max\(0, \(playMeasure - 1\) \* scoreBarSec\)/.test(ROLL), 'plus de temps quantifié à la mesure');
  // Badge compact, insécable, chiffres tabulaires.
  assert.ok(ROLL.includes('data-testid="roll-anchor"') && ROLL.includes('{anchorBadge.text}'), 'badge d’ancre affiché');
  assert.ok(ROLL.includes('title={anchorBadge.title}') && ROLL.includes('Calage M1 →'), 'infobulle complète');
  assert.ok(ROLL.includes('M1 @ ${clockFromSeconds'), 'forme compacte « M1 @ 00:04 »');
  assert.ok(/\.vz-roll-anchor \{[\s\S]*?white-space: nowrap;[\s\S]*?font-variant-numeric: tabular-nums;/.test(ROLL), 'jamais tronqué, chiffres tabulaires');
});

test('ALC-374 §C.4/A INSTRU — une seule source et un seul 95ᵉ centile par piste', async () => {
  const { lanePeakP95 } = await import('$lib/utils/rollWaveform');
  // Une entrée par piste est construite HORS de la boucle de rendu : la source et l'échelle sont
  // résolues une fois, donc deux blocs contigus ne peuvent plus diverger (cause des deux échelles
  // observées sur A INSTRU).
  assert.ok(ROLL.includes('const lanes: Record<string, { source: ArrayLike<number>; p95: number; proxy: boolean }> = {}'), 'cache par piste');
  assert.ok(ROLL.includes('for (const stem of ['), 'les quatre pistes sont résolues une fois');
  assert.ok(ROLL.includes('lanes[stem] = { source, p95: lanePeakP95(source), proxy: !(stemEnv && stemEnv.length) }'), 'source ET p95 posés ensemble');
  assert.ok(ROLL.includes('const lane = data.lanes[seg.stem]') && !ROLL.includes('data.stems?.[seg.stem]'), 'le rendu ne choisit plus de source : il lit la piste');
  // Le 95ᵉ centile ignore un pic isolé : une piste avec un unique pic fort garde une échelle utile.
  const p = Array.from({ length: 100 }, () => 0.1);
  p[99] = 10;
  assert.ok(lanePeakP95(p) <= 0.2, `p95 robuste au pic isolé (${lanePeakP95(p)})`);
  // Mode mono : la piste VOIX seule porte une enveloppe de repli, les trois autres sont vides.
  assert.ok(ROLL.includes("if (!lane || (lane.proxy && seg.stem !== 'vocals')) return { d: '', proxy: false };"), 'repli mono réservé à VOIX');
  assert.ok(ROLL.includes('{wave.proxy ? \' proxy\' : \'\'}'), 'teinte distincte pour une enveloppe de repli');
});

test('ALC-374 §C.4/A INSTRU — continuité < 1 % à la frontière M9 sur une même piste', async () => {
  const { sampleBlockWaveform, scaleLaneSamples, lanePeakP95 } = await import('$lib/utils/rollWaveform');
  // Piste A INSTRU : signal STABLE (0,5 partout) mais tableau NON normalisé — c'est exactement le cas
  // où deux blocs divergeaient (deux sources ou deux échelles). Une seule piste = un seul p95.
  const source = Array.from({ length: 250 }, () => 0.5);
  const p95 = lanePeakP95(source);
  const params = {
    envelope: source,
    nativeDurationSeconds: 250,
    anchorSec: 0,
    masterBpm: 120,
    effectivePlaybackRate: 1,
  };
  const blockA = scaleLaneSamples(sampleBlockWaveform({ ...params, startBar: 1, endBar: 9, sampleCount: 32 }), p95);
  const blockB = scaleLaneSamples(sampleBlockWaveform({ ...params, startBar: 9, endBar: 17, sampleCount: 32 }), p95);
  assert.equal(blockA.length, 32, 'bloc A rendu');
  assert.equal(blockB.length, 32, 'bloc B rendu');
  const lastA = blockA[blockA.length - 1];
  const firstB = blockB[0];
  const gap = Math.abs(lastA - firstB) / Math.max(1e-9, Math.max(lastA, firstB));
  assert.ok(gap < 0.01, `écart à la frontière M9 = ${(gap * 100).toFixed(3)} % (< 1 %)`);
  // Et aucune colonne ne dépasse le plafond : la saturation observée sur A INSTRU est impossible.
  for (const v of [...blockA, ...blockB]) {
    assert.ok(v <= ROLL_WAVE_MAX_AMPLITUDE + 1e-9, `amplitude bornée (${v})`);
  }
});

test('ALC-375 — BLOQUANT : un registre coupé ne dessine ni pavé ni courbe', () => {
  // La courbe n'est plus affichée sur un registre coupé par le repère ou muet : la condition de rendu
  // porte `cutByScore` ET l'état de piste. Sans elle, la piste montrait un fantôme gris (grayscale
  // d'une piste mute) qui se lisait « il y a du contenu ici » alors que `deckGate` est fermé.
  // ALC-390 : la condition porte désormais l'état DU BLOC (`seg.active`) et l'état de piste — plus
  // `cutByScore`, qui décrivait le bloc courant et effaçait la voix sur des mesures où elle chante.
  assert.ok(ROLL.includes("{#if wave.d && seg.active && laneState !== 'muted' && !seg.breath}"), 'courbe conditionnée à l’état réel du BLOC et de la piste');
  assert.ok(!ROLL.includes("!cutByScore"), 'la courbe ne dépend plus de l’état du registre au bloc courant');
  assert.ok(!ROLL.includes("{cutByScore ? ' cut' : ''}"), 'la classe `cut` ne se pose plus sur chaque perforation');
  assert.ok(ROLL.includes('data-cut={cutByScore'), 'la marque `cut` reste disponible sur la COLONNE du registre');
  // ALC-390 : le cadre rouge et l'absence de remplissage restent, mais SUR LE BLOC MUET seulement.
  assert.ok(/\.vz-perf\.a\.off\.cut,\s*\.vz-perf\.b\.off\.cut\s*\{\s*background: transparent;/.test(ROLL), 'un bloc muet n’a plus de remplissage');
  assert.ok(!/\.vz-perf\.cut \.vz-perf-wave\s*\{\s*display: none; \}/.test(ROLL), 'la courbe d’un bloc écrit n’est plus effacée par la marque de coupure');
  assert.ok(ROLL.includes('rgba(181, 72, 58, 0.42)'), 'filet oxblood de 1 px : le signal « coupé », et rien d’autre');
});

test('ALC-375 — une seule unité de volume : la loi `deckVolumeDbText`', async () => {
  const { deckVolumeDbText } = await import('$lib/utils/consoleDisplay');
  assert.equal(deckVolumeDbText(0), '+0,0 dB', 'zéro signé, virgule française');
  assert.equal(deckVolumeDbText(-6), '−6,0 dB', 'signe moins typographique');
  assert.equal(deckVolumeDbText(3), '+3,0 dB', 'positif signé');
  assert.equal(deckVolumeDbText(-24), '−∞ dB', 'coupure annoncée, pas un nombre');
  assert.equal(deckVolumeDbText(-40), '−∞ dB', 'au-delà de la coupure : même état');
  assert.equal(deckVolumeDbText(Number.NaN), '−∞ dB', 'valeur non finie : coupure, jamais « NaN dB »');
  assert.equal(deckVolumeDbText(9), '+6,0 dB', 'borne haute tenue');
});
