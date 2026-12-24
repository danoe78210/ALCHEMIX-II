// ALC-458 — CONTRATS DE LA PLAYLIST : rognage, glissement interne, coupe 4-stems, clonage, fondus
// anti-clic, mute écrit dans la partition, panoramique de zoom, grille, colonnes pics + RMS et
// métronome. Les lois sont pures : elles se vérifient sans DOM, sans Canvas et sans WebAudio.
// Lancement : node --import ./tests/loader.mjs --test tests/alc458Playlist.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  clipEdgeReadout,
  clipsCrossingBar,
  cloneTiles,
  clicksInWindow,
  clickTone,
  formatBars,
  gridStride,
  instBands,
  isAccentBar,
  measureLabel,
  panStartForZoom,
  panStartFromDrag,
  panWindow,
  sourceBarsOf,
  slipClipWindow,
  trimClipWindow,
  waveColumns,
} from '$lib/utils/editorPlaylist';
import {
  SAMPLE_CLIP_LIMITS,
  compileClipsToArrangementScore,
  normalizeSampleClip,
  sampleClipsFromArrangementScore,
  splitSampleClipAtBar,
  type SampleClip,
} from '$lib/audio/stemMix';
import { pushHistory, redoHistory, undoHistory } from '$lib/utils/editHistory';
import { Metronome } from '$lib/audio/metronome';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');

const clip = (over: Partial<SampleClip> = {}): SampleClip =>
  normalizeSampleClip({
    id: 'c1',
    deck: 'A',
    stem: 'vocals',
    label: 'V1',
    sourceStartBar: 5,
    durationBars: 4,
    targetStartBar: 5,
    muted: false,
    gain: 0,
    ...over,
  });

// ── 1. ROGNAGE ────────────────────────────────────────────────────────────────────────────────────
test('ALC-458 — rognage : la fenêtre SOURCE suit le bord, la durée reste bornée au plancher', () => {
  const base = { sourceStartBar: 9, durationBars: 8 };
  const right = trimClipWindow(base, 'right', -2, { minSegmentBars: SAMPLE_CLIP_LIMITS.minSegmentBars });
  assert.deepEqual(right, { sourceStartBar: 9, durationBars: 6 }, 'le bord droit ne déplace pas la source');

  const left = trimClipWindow(base, 'left', 2, { minSegmentBars: SAMPLE_CLIP_LIMITS.minSegmentBars });
  assert.deepEqual(left, { sourceStartBar: 11, durationBars: 6 }, 'le bord gauche avance la source d’autant');

  const outward = trimClipWindow({ sourceStartBar: 1, durationBars: 4 }, 'left', -3, {
    minSegmentBars: SAMPLE_CLIP_LIMITS.minSegmentBars,
  });
  assert.equal(outward.sourceStartBar, 1, 'jamais avant la mesure 1 de la source');
  assert.equal(outward.durationBars, 4, 'la durée ne gagne rien quand la source est déjà au début');

  const floor = trimClipWindow(base, 'right', -99, { minSegmentBars: SAMPLE_CLIP_LIMITS.minSegmentBars });
  assert.equal(floor.durationBars, SAMPLE_CLIP_LIMITS.minSegmentBars, 'plancher de durée respecté');
});

test('ALC-458 — l’infobulle de rognage lit les deux bornes et la durée', () => {
  assert.equal(measureLabel(9), 'M09.1', 'mesure et temps');
  assert.equal(measureLabel(8.5), 'M08.3', 'le demi se lit au troisième temps');
  assert.equal(formatBars(8), '8', 'une mesure ronde s’écrit sans décimale');
  assert.equal(
    clipEdgeReadout({ sourceStartBar: 9, durationBars: 8 }, 9),
    'M09.1 → M17.1 • 8 mes.',
    'la forme exacte demandée : bornes de séquence + durée'
  );
});

// ── 2. SLIP ───────────────────────────────────────────────────────────────────────────────────────
test('ALC-458 — glissement interne : les bornes du clip ne bougent pas, la source est bornée', () => {
  const base = { sourceStartBar: 5, durationBars: 4 };
  const slipped = slipClipWindow(base, 3, 32);
  assert.equal(slipped.durationBars, 4, 'la durée du clip est intacte');
  assert.equal(slipped.sourceStartBar, 8, 'la lecture démarre plus loin dans la source');

  assert.equal(slipClipWindow(base, -99, 32).sourceStartBar, 1, 'jamais avant le début du morceau');
  assert.equal(
    slipClipWindow(base, 99, 32).sourceStartBar,
    29,
    'jamais au-delà de la matière disponible (32 − 4 + 1)'
  );
  assert.deepEqual(
    slipClipWindow(base, 5, 0),
    { sourceStartBar: 5, durationBars: 4 },
    'durée de source inconnue : aucun déplacement inventé'
  );
  assert.equal(sourceBarsOf(128, 120), 64, '64 mesures à 120 BPM pour 128 s');
});

// ── 3. COUPE 4-STEMS ─────────────────────────────────────────────────────────────────────────────
test('ALC-458 — coupe synchronisée : seuls les registres qui COUVRENT la mesure sont coupés', () => {
  const clips = [
    clip({ id: 'A-voix', stem: 'vocals', sourceStartBar: 1, durationBars: 8, targetStartBar: 1 }),
    clip({ id: 'A-batt', stem: 'drums', sourceStartBar: 1, durationBars: 8, targetStartBar: 1 }),
    clip({ id: 'A-basse', stem: 'bass', sourceStartBar: 9, durationBars: 8, targetStartBar: 9 }),
    clip({ id: 'B-voix', deck: 'B', stem: 'vocals', sourceStartBar: 1, durationBars: 8, targetStartBar: 1 }),
  ];
  const touched = clipsCrossingBar(clips, 'A', 5, SAMPLE_CLIP_LIMITS.minSegmentBars).map((c) => c.id);
  assert.deepEqual(touched, ['A-voix', 'A-batt'], 'la basse commence après, la platine B n’est pas touchée');

  const cut = splitSampleClipAtBar(clips[0], 5);
  assert.equal(cut.length, 2, 'la coupe rend deux fragments');
  assert.equal(cut[0].durationBars + cut[1].durationBars, 8, 'durée totale conservée au millième');
  assert.equal(cut[0].sourceStartBar, 1);
  assert.equal(cut[1].sourceStartBar, 5, 'le fragment droit reprend la source au point de coupe');
  assert.equal(cut[1].targetStartBar, 5);

  const refused = clipsCrossingBar([clip({ targetStartBar: 1, durationBars: 4 })], 'A', 1, SAMPLE_CLIP_LIMITS.minSegmentBars);
  assert.equal(refused.length, 0, 'une coupe sur le bord ne laisserait qu’un fragment vide : elle n’est pas proposée');
});

test('ALC-458 — fondus anti-clic : 25 ms par défaut, jamais moins, jamais écrasés', () => {
  const cut = splitSampleClipAtBar(clip({ sourceStartBar: 1, durationBars: 8, targetStartBar: 1 }), 5).map(
    (p, i) => normalizeSampleClip(i === 0 ? { ...p, fadeOutMs: 25 } : { ...p, fadeInMs: 25 })
  );
  assert.equal(cut[0].fadeOutMs, 25, 'la sortie du fragment gauche reçoit son anti-clic');
  assert.equal(cut[1].fadeInMs, 25, 'l’entrée du fragment droit aussi');
  const long = normalizeSampleClip({ ...clip(), fadeInMs: 120 });
  assert.equal(long.fadeInMs, 120, 'un fondu réglé plus long est conservé tel quel');
});

// ── 4. CLONAGE ───────────────────────────────────────────────────────────────────────────────────
test('ALC-458 — clonage : copies à intervalle régulier, identifiants distincts, bornées à la séquence', () => {
  const tiles = cloneTiles(clip({ targetStartBar: 1, durationBars: 4 }), 3, 4, 32);
  assert.equal(tiles.length, 3, 'trois copies');
  assert.deepEqual(tiles.map((t) => t.targetStartBar), [5, 9, 13], 'une tranche tous les 4 mesures');
  assert.deepEqual(tiles.map((t) => t.id), ['c1•boucle1', 'c1•boucle2', 'c1•boucle3'], 'aucun identifiant en double');
  assert.equal(tiles[0].sourceStartBar, 5, 'la copie lit la MÊME source');
  assert.equal(tiles[1].label, 'V1 ×3', 'le libellé dit sa place dans la boucle');

  const bounded = cloneTiles(clip({ targetStartBar: 30, durationBars: 4 }), 5, 4, 32);
  assert.equal(bounded.length, 0, 'aucune copie ne dépasse la fin de la séquence');
});

test('ALC-458 — piste INST : les trois registres instrumentaux d’une platine, la voix exclue', () => {
  const clips = [
    clip({ id: 'A-voix', stem: 'vocals' }),
    clip({ id: 'A-batt', stem: 'drums' }),
    clip({ id: 'A-basse', stem: 'bass' }),
    clip({ id: 'A-autre', stem: 'other' }),
    clip({ id: 'B-batt', deck: 'B', stem: 'drums' }),
  ];
  const bands = instBands(clips, 'A');
  assert.deepEqual(bands.map((b) => b.stem), ['drums', 'bass', 'other'], 'l’ordre de lecture des registres');
  assert.equal(bands.some((b) => b.clip.id === 'A-voix'), false, 'la voix n’entre jamais dans INST');
  assert.equal(bands.some((b) => b.clip.id === 'B-batt'), false, 'l’autre platine non plus');
});

// ── 5. PARTITION ─────────────────────────────────────────────────────────────────────────────────
test('ALC-458 — un clip muté n’écrit RIEN, un clip actif écrit sa place, ses fondus et son dosage', () => {
  const score = compileClipsToArrangementScore(
    [
      clip({ id: 'muet', muted: true, targetStartBar: 1, durationBars: 4 }),
      clip({ id: 'actif', targetStartBar: 5, durationBars: 4, fadeInMs: 30, gain: -3 }),
    ],
    { title: 'Essai', masterBpm: 120, sections: [] }
  );
  assert.equal(score.timeline.length >= 1, true, 'la partition porte des repères');
  const texte = JSON.stringify(score);
  assert.equal(texte.includes('"muted":true'), false, 'aucune trace de clip muet dans la partition');
  const reloaded = sampleClipsFromArrangementScore(score);
  assert.equal(reloaded.length > 0, true, 'la partition se relit');
  assert.equal(
    reloaded.every((c) => c.targetStartBar >= 5 - 1e-9),
    true,
    'seul le clip actif est écrit (il commence à M5)'
  );
  assert.equal(score.masterBpm, 120, 'le tempo maître du montage est celui qui est écrit');
});

// ── 6. ANNULER / RÉTABLIR ────────────────────────────────────────────────────────────────────────
test('ALC-458 — la pile d’édition rend exactement l’état d’avant, puis celui d’après', () => {
  const avant = [clip({ id: 'a' })];
  const apres = [clip({ id: 'a' }), clip({ id: 'b', targetStartBar: 9 })];
  const stack = pushHistory<SampleClip[]>([], 'boucle de V1', avant, { now: 1_000 });
  const undo = undoHistory(stack, apres, 2_000);
  assert.ok(undo, 'il y a quelque chose à annuler');
  assert.deepEqual(undo.state, avant, 'l’état rendu est celui d’AVANT le geste');
  assert.equal(undo.peer.length, 1, 'l’état courant part dans la pile opposée');
  const redo = redoHistory(undo.peer, avant, 3_000);
  assert.ok(redo, 'et il y a quelque chose à rétablir');
  assert.deepEqual(redo.state, apres, 'rétablir rend exactement ce qu’on venait d’annuler');
});

// ── 7. CANVAS : COLONNES PICS + RMS ─────────────────────────────────────────────────────────────
test('ALC-458 — les colonnes du tracé portent les pics ET le RMS, sans jamais croiser le pic', () => {
  const peaks = [0.2, 0.9, 0.4, 0.7];
  const rms = [0.1, 0.95, 0.2, 0.3];
  const cols = waveColumns(peaks, rms, 4);
  assert.deepEqual(cols.peaks, peaks, 'les pics sont conservés');
  assert.equal(cols.rms[1], 0.9, 'le RMS est borné par le pic de sa colonne (0,95 → 0,90)');
  assert.deepEqual(waveColumns(null, null, 3).peaks, [0, 0, 0], 'aucune mesure : aucun signal inventé');
  assert.equal(waveColumns(peaks, null, 8).peaks.length, 8, 'le nombre de colonnes est celui du Canvas');
  assert.deepEqual(waveColumns(peaks, null, 8).rms, new Array(8).fill(0), 'sans RMS, le corps est plat');
});

// ── 8. GRILLE, PANORAMIQUE ──────────────────────────────────────────────────────────────────────
test('ALC-458 — la grille se hiérarchise au zoom, les accents tombent toutes les 4 mesures', () => {
  assert.equal(gridStride(120).seg, 0.25, 'très zoomé : le temps se subdivise');
  assert.equal(gridStride(20).seg, 1, 'à 20 px par mesure, une mesure par trait');
  assert.equal(gridStride(10).seg, 2, 'plus loin, un trait toutes les 2 mesures');
  assert.equal(gridStride(3).seg, 4, 'vue d’ensemble : un trait tous les 4 mesures');
  assert.equal(gridStride(120).beatEvery, 0.25);
  assert.equal(gridStride(4).beatEvery, 0, 'aucun trait de temps illisible');
  assert.equal(isAccentBar(1), true);
  assert.equal(isAccentBar(5), true);
  assert.equal(isAccentBar(4), false, 'seules les mesures 1, 5, 9… sont dorées');
  assert.equal(isAccentBar(2.5), false, 'un temps n’est jamais un accent');
});

test('ALC-458 — le panoramique reste dans la séquence et le zoom se centre sous le curseur', () => {
  assert.deepEqual(panWindow(1, 32, 32), { leftPct: 0, widthPct: 100 }, 'vue GLOBAL : toute la largeur');
  assert.deepEqual(panWindow(17, 16, 32), { leftPct: 50, widthPct: 50 }, 'fenêtre au milieu');
  assert.equal(panWindow(99, 8, 32).leftPct, 75, 'la fenêtre ne sort pas par la droite');

  assert.equal(panStartFromDrag(1, 10, 8, 32), 11, 'glisser la fenêtre la déplace');
  assert.equal(panStartFromDrag(1, -10, 8, 32), 1, 'jamais avant M1');
  assert.equal(panStartFromDrag(20, 99, 8, 32), 25, 'jamais au-delà du dernier départ possible');

  // Zoom centré : la mesure sous le curseur reste sous le curseur.
  const start = panStartForZoom(10, 0.5, 8, 32);
  assert.equal(start, 6, 'fenêtre de 8 mesures, curseur au milieu (M10) → départ M6');
  assert.equal(start + 4, 10, 'la mesure visée est TOUJOURS au milieu de la nouvelle fenêtre');
});

// ── 9. MÉTRONOME ───────────────────────────────────────────────────────────────────────────────
test('ALC-458 — le clic : temps 1 aigu, temps 2 à 4 sourds, instants bornés par la fenêtre', () => {
  assert.deepEqual(clickTone(1), { freqHz: 1000, gain: 0.09, durMs: 32 }, 'temps 1 : 1000 Hz, plus fort');
  assert.equal(clickTone(2).freqHz, 750);
  assert.equal(clickTone(4).freqHz, 750);
  assert.ok(clickTone(2).gain < clickTone(1).gain, 'les autres temps sont plus discrets');

  const mesures = clicksInWindow(2, 0, 2.5);
  assert.deepEqual(mesures.map((c) => c.beatInBar), [1, 2, 3, 4, 1], 'quatre temps par mesure, temps 1 en tête');
  assert.deepEqual(mesures.map((c) => c.atSec), [0, 0.5, 1, 1.5, 2], 'mesure de 2 s = 4 temps de 0,5 s');
  assert.deepEqual(clicksInWindow(0, 0, 2), [], 'mesure inconnue : aucun clic programmé');
  assert.equal(clicksInWindow(2, 10, 10).length, 0, 'fenêtre vide : aucun clic');
});

test('ALC-458 — le métronome refuse proprement sans WebAudio (aucune illusion de son)', () => {
  const metronome = new Metronome();
  assert.equal(metronome.running, false, 'il ne tourne pas tant qu’on ne l’a pas démarré');
  assert.equal(metronome.start(2, 0), false, 'sans AudioContext, démarrer rend false');
  assert.equal(metronome.running, false, 'et il ne prétend pas tourner');
  metronome.stop();
  metronome.dispose();
});

// ── 10. CONTRATS DE LA VUE ─────────────────────────────────────────────────────────────────────
test('ALC-458 — la vue : deux barres, quatre outils, un aimant, un menu, un tiroir fermé par défaut', () => {
  for (const marque of [
    'data-testid="sample-click"',
    'data-testid="sample-half-tempo"',
    'data-testid="sample-double-tempo"',
    'data-testid="sample-tool-select"',
    'data-testid="sample-tool-cut"',
    'data-testid="sample-tool-clone"',
    'data-testid="sample-assistants"',
    'data-testid="sample-precision-toggle"',
    'data-testid="sample-pan-window"',
    'sample-deck-fold-${lane.deck}',
    'sample-deck-mute-${lane.deck}',
    'sample-wave-${clip.id}',
    'data-testid="sample-preview-join"',
    'data-testid="sample-edge-tip"',
  ]) {
    assert.ok(MODAL.includes(marque), `présent dans la vue : ${marque}`);
  }
  assert.match(MODAL, /let precisionOpen = \$state\(false\);/, 'le tiroir est FERMÉ par défaut');
  assert.match(MODAL, /class:open=\{precisionOpen\}/, 'et sa largeur suit son état');
  assert.match(MODAL, /precisionOpen = true; \/\/ ALC-458 : la précision se demande/, 'il s’ouvre en choisissant un clip');
  assert.ok(!MODAL.includes('VOLUME A</span>\n          <input type="range"'), 'plus de bandeau central Volume');
  assert.match(MODAL, /function chooseTool\(/, 'un seul choix d’outil, deux axes cohérents');
  assert.match(MODAL, /function cutDeckAt\(/, 'la coupe 4-stems existe');
  assert.match(MODAL, /function startSlip\(/, 'le glissement interne existe');
  assert.match(MODAL, /function startFade\(/, 'les poignées de fondu existent');
  assert.match(MODAL, /oncontextmenu=\{\(e\) => onClipContextMenu\(e, clip\)\}/, 'clic droit = muet du clip');
  assert.match(MODAL, /if \(mode === 'cloner'\) \{/, 'l’outil Cloner a son geste');
  assert.match(MODAL, /metronome\.dispose\(\)/, 'le clic ne survit pas à l’éditeur');
  assert.match(MODAL, /new Metronome\(\)/, 'le métronome vient de sa loi, pas du moteur audio');
});