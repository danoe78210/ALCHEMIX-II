// ALC-477 — Parité audio / interface : le relevé doit pouvoir DIRE ce que le moteur joue vraiment.
//
// Mesures de la capture 2026-12-22_20h16_11.mp4 (83,6 s) :
//   · autocorrélation de l'enveloppe (34→74 s), bande < 150 Hz : 0,490 s = 122,4 BPM (rapport 87:1
//     contre 0,732 s), même période dominante dans la bande 250–2 500 Hz ;
//   · interface : PLATINE A « 82 BPM · stems prêts » (émeraude), PLATINE B « 139 BPM · stems prêts »
//     (bleu), pastille « RATIO 3:2 · ÷2/×2 OU STRETCH ~12 % » (139/82 = 1,695, cible 123 ; écart 12 %) ;
//   · compteur : M05.1 à 00:11 → M15.2 à 00:41 → 10,1 mesures en 30 s = 2,97 s par mesure = 80,8 BPM.
//
// Trois tempos donc : 82 (grille et compteur), 139 (platines B déclarée), 122,4 (ce qui sonne).
// L'écart NE PEUT PAS être tranché sans deux chiffres que l'interface n'exposait pas : le tempo du
// FICHIER (`baseBpm`) et la vitesse réellement appliquée (`player.rate`). C'est ce que ce lot ajoute.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc477AudioParity.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildDiagnosticObject } from '$lib/utils/diagnostic';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const PLAYER = lire('src/lib/audio/player.ts');

const base = {
  masterBpm: 82,
  partitionMasterBpm: null as number | null,
  effectiveBpmA: 82,
  effectiveBpmB: 139,
  ratioLabel: 'RATIO 3:2 · ÷2/×2 OU STRETCH ~12 %',
  transport: 'playing' as const,
  counter: { bar: 11, measure: 'M11.1', elapsedSeconds: 12 },
  clipWindows: [],
};

test('ALC-477 — le relevé dit ce que le MOTEUR joue, pas seulement ce que l’interface croit', () => {
  // Cas mesuré : fichier à 122,4 BPM, vitesse déclarée −33 % (→ 82), mais le moteur reste à 1×.
  const o = buildDiagnosticObject({
    ...base,
    decks: {
      A: { baseBpm: 122.4, pitchPercent: -33, rate: 1, stemsRate: 1 },
      B: { baseBpm: 122.4, pitchPercent: 13.5, rate: 1, stemsRate: 1 },
    },
  });
  assert.ok(o.decks, 'le bloc platines est présent');
  assert.equal(o.decks!.A.base, 122.4, 'tempo du fichier');
  assert.equal(o.decks!.A.pitchPercent, -33, 'vitesse demandée');
  assert.equal(o.decks!.A.rate, 1, 'vitesse réellement appliquée par le moteur');
  assert.equal(o.decks!.A.heardBpm, 122.4, 'tempo entendu = fichier × vitesse réelle');
  assert.equal(o.decks!.A.stemsRate, 1, 'vitesse des sources stems au dernier lancement');
  // Déclaré 82, entendu 122,4 → +49,3 % : l'écart est CHIFFRÉ, plus supposé.
  assert.ok(Math.abs(o.driftPct!.A - 49.3) < 0.2, `driftPct A = ${o.driftPct!.A}`);
  assert.ok(Math.abs(o.driftPct!.B - -12.1) < 0.3, `driftPct B = ${o.driftPct!.B} (139 déclaré, 122,4 entendu)`);
});

test('ALC-477 — cohérent = écart nul : la vitesse appliquée suit la vitesse demandée', () => {
  const o = buildDiagnosticObject({
    ...base,
    decks: {
      A: { baseBpm: 122.4, pitchPercent: -33, rate: 0.67 },
      B: { baseBpm: 106.3, pitchPercent: 30.8, rate: 1.308 },
    },
  });
  assert.ok(Math.abs(o.driftPct!.A) < 0.5, 'A : déclaré 82, entendu 82');
  assert.ok(Math.abs(o.driftPct!.B) < 0.5, 'B : déclaré 139, entendu 139');
});

test('ALC-477 — le moteur EXPOSE sa vitesse (lecture seule), sans quoi l’écart reste invisible', () => {
  assert.ok(PLAYER.includes('get rate(): number { return this.audio.playbackRate || 1; }'), 'vitesse de l’élément');
  assert.ok(PLAYER.includes('get stemsRate(): number { return this.stemStartRate; }'), 'vitesse des sources stems');
  assert.ok(MODAL.includes("rate: mixerStore.getPlayer('A')?.rate ?? 1"), 'et l’éditeur la lit pour le diagnostic');
  assert.ok(MODAL.includes("baseBpm: deckState('A').baseBpm"), 'tempo du fichier également');
});

test('ALC-477 — le diagnostic reste lecture seule et garde sa forme', () => {
  const fn = MODAL.slice(MODAL.indexOf('async function copierDiagnostic'), MODAL.indexOf('async function recalerGrilleSurLaPlatine'));
  assert.ok(fn.includes('decks: {'), 'le bloc platines est transmis');
  assert.ok(!/setPlaybackRate|setPitch|toggleMashupPlayPause|stopMashupToZero/.test(fn), 'aucune écriture : ni vitesse, ni transport');
  assert.ok(MODAL.includes('data-testid="sample-diagnostic"'), 'le bouton existe toujours');
});
