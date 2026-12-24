// ALC-469 — MÉTHODE ULTIME intégrée au BEATGRID : pitch réparti, demi-temps par platine, CLIC de travail.
// Contrat de VUE : chaque nouveau contrôle est présent, branché sur sa commande, et son indisponibilité
// est expliquée. Les lois sont testées à part (alc469PitchSplit.test.ts, alc466TempoVerdict.test.ts).
// Lancement : node --import ./tests/loader.mjs --test tests/alc469Beatgrid.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const VIEW = readFileSync(
  fileURLToPath(new URL('../src/lib/components/BeatgridView.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');

test('ALC-469 — la loi du pitch réparti est branchée sur les tempos EFFECTIFS', () => {
  assert.match(VIEW, /const pitchSplit = \$derived\(splitPitchMatch\(\{/, 'la vue lit la loi pure');
  assert.match(VIEW, /bpmA: mixerStore\.effectiveBpmA,/, 'tempo effectif de A');
  assert.match(VIEW, /bpmB: mixerStore\.effectiveBpmB,/, 'tempo effectif de B');
  assert.ok(VIEW.includes("import { tempoVerdict, splitPitchMatch } from '$lib/utils/tempo'"), 'la loi vient du module pur');
});

test('ALC-469 — APPLIQUER corrige les DEUX platines, pas une seule', () => {
  assert.ok(VIEW.includes("mixerStore.setDeckPitch('A', pitchSplit.pitchA);"), 'A reçoit sa part');
  assert.ok(VIEW.includes("mixerStore.setDeckPitch('B', pitchSplit.pitchB);"), 'B reçoit la sienne');
  const fn = VIEW.slice(VIEW.indexOf('function applySplitPitch'), VIEW.indexOf('let pitchNote'));
  assert.ok(fn.includes("if (needAB) return;"), 'rien ne s’applique sans les deux platines');
  assert.ok(fn.includes('flashConfirm()'), 'et le geste confirme');
});

test('ALC-469 — le demi-temps est PAR PLATINE et dit ce qu’il fait (Key Lock)', () => {
  for (const [id, half] of [['A', true], ['A', false], ['B', true], ['B', false]]) {
    assert.ok(VIEW.includes(`foldDeckTempo('${id}', ${half})`), `commande présente : ${id} ${half ? '÷2' : '×2'}`);
  }
  assert.ok(VIEW.includes('mixerStore.setDeckPitch(id, half ? -50 : 100);'), '÷2 = −50 %, ×2 = +100 % de vitesse');
  assert.ok(VIEW.includes('hauteur conservée'), 'et la vue DIT que la hauteur ne bouge pas');
  const bloc = VIEW.slice(VIEW.indexOf("foldDeckTempo('A', true)") - 400, VIEW.indexOf("foldDeckTempo('B', false)") + 200);
  assert.ok((bloc.match(/reason=/g) ?? []).length >= 4, 'chacune explique son indisponibilité (platines vides)');
});

test('ALC-469 — le CLIC existe dans la barre de transport, et il ne part pas dans le mix', () => {
  assert.ok(VIEW.includes('>CLIC</VzKey>'), 'la touche CLIC est dans la barre de transport');
  assert.ok(VIEW.includes('onclick={toggleClic}'), 'et branchée');
  assert.ok(VIEW.includes("import { Metronome } from '$lib/audio/metronome'"), 'le métronome vient du module audio de l’éditeur — même loi, pas une seconde');
  assert.match(VIEW, /function toggleClic\(\): void \{/, 'la commande existe');
  assert.ok(VIEW.includes('ne part jamais dans le mix'), 'l’infobulle dit qu’il ne sort pas du travail');
  assert.ok(VIEW.includes('onDestroy(() => {') && VIEW.includes('metronome.dispose();'), 'et il est libéré à la fermeture');
});

test('ALC-469 — le métronome suit le tempo de la platine A, avec le repli 120 BPM', () => {
  // ALC-479 (v3) : le CLIC ne suit plus la platine mais l'HORLOGE MAÎTRE — la même que la grille et le
  // compteur (partition écrite d'abord, sinon la mesure de la platine A, sinon 120).
  assert.match(VIEW, /const clicBpm = \$derived\(mixerStore\.masterBpmNow\);/, 'tempo du clic = horloge maître');
  assert.match(lire('src/lib/stores/mixer.svelte.ts'), /masterBpmNow = \$derived\(/, 'la loi de l\'horloge maître existe dans le store');
  assert.match(VIEW, /const barSeconds = \(60 \/ clicBpm\) \* 4;/, 'quatre temps par mesure, comme la grille');
});

test('ALC-469 — un seul héros par contexte : le pitch réparti monte en héros SEULEMENT s’il faut alerter', () => {
  assert.match(VIEW, /tier=\{pitchSplit\.transparent \? 'secondary' : 'hero'\}/, 'héros réservé au cas hors seuil');
  assert.ok(VIEW.includes('⚠ Pitch hors seuil de transparence'), 'et l’alerte est écrite, pas seulement colorée');
  assert.ok(VIEW.includes('data-testid="pitch-note"'), 'le compte rendu du geste est annoncé (role=status)');
});

test('ALC-469 — aucune règle métier dans la vue : la vue appelle, la loi décide', () => {
  const fn = VIEW.slice(VIEW.indexOf('function applySplitPitch'), VIEW.indexOf('const mashRunning'));
  assert.ok(!/Math\.log2|1200 \*/.test(fn), 'aucune transposition calculée dans le composant');
  assert.ok(!/bpmB \/ bpmA/.test(fn), 'aucun rapport calculé dans le composant');
});