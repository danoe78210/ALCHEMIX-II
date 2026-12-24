// ALC-498 — La Platine A sans stems : quatre bandes muettes, aucune explication.
//
// Quand une platine est chargée SANS stems séparés (`DeckState.stems === null`, `stemsStatus` resté
// 'idle'), l'atelier dessinait quatre bandes `.eflat` et rien de plus : ça se lit comme une panne.
// Le repli était explicite dans WaveCanvas, mais son infobulle est invisible tant qu'on ne survole
// pas — l'écran, lui, ne disait rien.
//
// La réponse : DIRE l'absence, et PROPOSER l'action. Jamais la déclencher seule : une séparation
// lancée sans demande coûte des minutes de calcul et n'est pas ce que l'utilisateur a demandé.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc498StemsA.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { amorceMontage } from '$lib/utils/clipEdit';
import { compileClipsToArrangementScore } from '$lib/audio/stemMix';
import { clipWindowsFromScore } from '$lib/utils/diagnostic';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');

test('ALC-498 — une platine sans stems le DIT dans l’atelier', () => {
  assert.ok(ATELIER.includes('data-testid={`workshop-stems-absent-${d}`}'), 'un état d’absence existe');
  assert.ok(ATELIER.includes('stems absents — la platine joue le fichier entier'), 'et il le dit en clair');
  assert.ok(ATELIER.includes('repli .eflat'), 'avec la mention du repli');
  // ALC-500 : la condition ne compare plus `filePath && !stems` à la main — elle passe par la loi
  // `etatStemsDe`, qui distingue « absent » de « pas encore vérifié » et de « en cours ».
  assert.ok(ATELIER.includes("etatStemsDe(deckDe(d)) === 'absent'"), 'seulement sur une absence réelle');
  assert.ok(ATELIER.includes("etatStemsDe(deckDe(d)) === 'erreur'"), 'et sur un échec de séparation');
});

test('ALC-498 — l’extraction est une ACTION explicite, jamais un effet de bord', () => {
  assert.ok(ATELIER.includes('testid={`workshop-stems-extract-${d}`}'), 'la touche d’extraction existe');
  assert.ok(ATELIER.includes('onclick={() => void mixerStore.extractDeckStems(d)}'), 'elle appelle la séparation');
  // Aucun appel automatique : les seules occurrences sont des handlers (le bouton de la bande et les
  // deux entrées du menu ASSISTANTS IA, ALC-500) — jamais un montage ni un effet.
  const occurrences = ATELIER.split('extractDeckStems').length - 1;
  assert.equal(occurrences, 3, 'trois handlers, aucun appel automatique');
  assert.equal(/onMount\([^)]*extractDeckStems/.test(ATELIER), false, 'aucun appel au montage');
  assert.equal(/\$effect\([^)]*extractDeckStems/.test(ATELIER), false, 'aucun appel dans un effet');
  // La progression est montrée quand la séparation tourne.
  assert.ok(ATELIER.includes('stemsStatus === \'separating\''), 'l’état « en séparation » est lu');
  assert.ok(ATELIER.includes('workshop-stems-progress-'), 'et sa progression est affichée');
  assert.ok(ATELIER.includes('stemsProgress'), 'depuis le champ du store');
});

test('ALC-498 — les bandes lisent bien les chemins de la Platine A', () => {
  // `cheminStem` lit `DeckState.stems` — la source unique de vérité, sans re-séparation.
  assert.ok(ATELIER.includes('function cheminStem('), 'la résolution passe par une fonction');
  assert.ok(ATELIER.includes('return d.stems ? (d.stems[registre] ?? null) : null;'), 'elle lit DeckState.stems');
  assert.ok(ATELIER.includes("path={cheminStem(d, r.key)}"), 'et l’alimente au Canvas');
  // Le repli `.eflat` est porté par WaveCanvas, pas réécrit ici.
  assert.equal(ATELIER.includes('loadStemWaves('), false, 'aucune lecture disque directe dans l’atelier');
});

test('ALC-498 — Platine A sans stems, Platine B avec stems : la trame le respecte', () => {
  // A : pas de séparation → les quatre registres, chacun avec son repli .eflat.
  const a = { deck: 'A' as const, durationSeconds: 240, bpm: 120, label: 'A' };
  // B : quatre stems prêts.
  const b = {
    deck: 'B' as const, durationSeconds: 240, bpm: 120, label: 'B',
    registres: ['vocals', 'drums', 'bass', 'other'] as const,
  };
  const trame = amorceMontage([a, b]);
  assert.equal(trame.length, 8, 'les deux platines posent leurs clips');
  assert.equal(trame.filter((c) => c.deck === 'A').length, 4, 'A : quatre registres, repli .eflat');

  const score = compileClipsToArrangementScore(trame, { masterBpm: 120 });
  const fenetres = clipWindowsFromScore(score);
  const actives = fenetres.filter((f) => !f.muted && !f.silentLane);
  assert.equal(actives.length, 8, 'clipWindows.actives > 0 après APPLIQUER');
  assert.equal(fenetres.filter((f) => f.deck === 'A').length, 4, 'la Platine A reste présente au montage');
});

test('ALC-498 — Platine A avec UN SEUL stem (vocal only) : un seul clip, pas quatre', () => {
  const trame = amorceMontage([
    { deck: 'A', durationSeconds: 240, bpm: 120, label: 'A', registres: ['vocals'] as const },
  ]);
  assert.equal(trame.length, 1, 'un seul registre → un seul clip');
  assert.equal(trame[0].stem, 'vocals', 'celui qui existe');
});

test('ALC-498 — l’atelier ne re-sépare pas pour afficher : le chemin de lecture reste le cache partagé', () => {
  // Le rendu des bandes passe par WaveCanvas (cache `loadStemWaves`), pas par une extraction.
  assert.ok(ATELIER.includes('import WaveCanvas'), 'le Canvas est utilisé');
  assert.equal(ATELIER.includes('extractStemsOnnx'), false, 'aucune extraction ONNX dans l’atelier');
  assert.equal(ATELIER.includes('separateStems'), false, 'aucune séparation directe dans l’atelier');
});
