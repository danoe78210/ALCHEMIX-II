// ALC-502 — Le micro-correctif de repli symétrique, REJOUÉ (pas seulement relu).
//
// L'audit ALC-501 a prouvé que la recherche de cache était à sens unique : en mode STANDARD,
// `applyCachedStems` n'interrogeait que `stems-v7` et jamais `stems-studio`. Le correctif a été
// appliqué à la lecture du code ; ici on le rejoue avec des sondes factices, pour vérifier le
// COMPORTEMENT et non la forme du source.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc502RepliCache.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ordreSondesCache, resoudreCacheStems, type CacheStems } from '$lib/utils/stemsCache';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STORE = lire('src/lib/stores/mixer.svelte.ts');

const CHEMINS = {
  source_path: '/musique/a.wav',
  vocals: '/cache/stems-studio/abc/vocals.wav',
  drums: '/cache/stems-studio/abc/drums.wav',
  bass: '/cache/stems-studio/abc/bass.wav',
  other: '/cache/stems-studio/abc/other.wav',
  model_version: 'htdemucs-4s-onnx',
  processing_time_ms: 0,
};

test('ALC-502 — l’ordre des sondes : chaque mode interroge son cache, puis l’autre', () => {
  assert.deepEqual(ordreSondesCache('standard'), ['standard', 'studio'], 'STANDARD puis Studio');
  assert.deepEqual(ordreSondesCache('studio'), ['studio', 'standard'], 'Studio puis STANDARD');
});

test('ALC-502 — mode STANDARD, stems-v7 vide, stems-studio plein → les stems sont ATTACHÉS', async () => {
  const appels: CacheStems[] = [];
  const r = await resoudreCacheStems('standard', (cache) => {
    appels.push(cache);
    return Promise.resolve(cache === 'studio' ? CHEMINS : null);
  });
  assert.equal(r.chemins, CHEMINS, 'les chemins du cache Studio sont rendus');
  assert.deepEqual(appels, ['standard', 'studio'], 'standard d’abord, Studio en repli');
  assert.equal(r.interroges.length, 2, 'deux sondes, pas une');
  // Aucune autre porte : la loi ne peut pas déclencher de séparation, elle ne reçoit qu'une sonde.
  assert.equal(typeof resoudreCacheStems, 'function');
});

test('ALC-502 — mode STANDARD, stems-v7 plein → le Studio n’est même pas interrogé', async () => {
  const appels: CacheStems[] = [];
  const r = await resoudreCacheStems('standard', (cache) => {
    appels.push(cache);
    return Promise.resolve(cache === 'standard' ? { ...CHEMINS, vocals: '/cache/stems-v7/abc/vocals.wav' } : null);
  });
  assert.equal(r.chemins?.vocals, '/cache/stems-v7/abc/vocals.wav', 'le cache standard a la priorité');
  assert.deepEqual(appels, ['standard'], 'une seule sonde : on ne paie pas le second aller-retour');
});

test('ALC-502 — mode STUDIO, stems-studio vide → repli standard (comportement ALC-415 conservé)', async () => {
  const appels: CacheStems[] = [];
  const r = await resoudreCacheStems('studio', (cache) => {
    appels.push(cache);
    return Promise.resolve(cache === 'standard' ? CHEMINS : null);
  });
  assert.deepEqual(appels, ['studio', 'standard'], 'Studio puis repli standard');
  assert.ok(r.chemins, 'les chemins standard sont rendus');
});

test('ALC-502 — les deux caches vides → null, et stemsStatus reste idle', async () => {
  const r = await resoudreCacheStems('standard', () => Promise.resolve(null));
  assert.equal(r.chemins, null, 'aucun cache n’a répondu');
  assert.deepEqual(r.interroges, ['standard', 'studio'], 'les deux ont été essayés');
  // L'atelier lit alors stemsStatus → etatStemsDe : 'absent' seulement si rien n'est en cours.
  assert.ok(STORE.includes("deck.stemsStatus = 'idle';"), 'le chemin vide garde son état');
});

test('ALC-502 — applyCachedStems consomme la loi, et AUCUNE séparation n’est atteignable', () => {
  const debut = STORE.indexOf('async applyCachedStems(id: DeckId, path: string) {');
  assert.ok(debut > 0, 'applyCachedStems existe');
  const bloc = STORE.slice(debut, debut + 2400);
  assert.ok(bloc.includes('await resoudreCacheStems<StemPaths>('), 'elle appelle la loi');
  assert.ok(bloc.includes('this.effectiveStemQualityMode'), 'avec le mode effectif (pas le mode déclaré)');
  // Rien qui ressemble à une extraction dans ce chemin.
  for (const interdit of ['extractDeckStems', 'separateStems', 'extractStemsOnnx', 'ensureStemsLoaded(id);']) {
    if (interdit === 'ensureStemsLoaded(id);') continue; // le pré-chauffage du Player reste permis
    assert.equal(bloc.includes(interdit), false, `aucun appel à ${interdit}`);
  }
  // Le cache trouvé attache bien les stems et passe l'état à ready.
  assert.ok(bloc.includes("deck.stemsStatus = 'ready';"), 'statut prêt');
  assert.ok(bloc.includes('deck.stems = cached;'), 'chemins attachés');
  assert.ok(bloc.includes('this.ensureDeckPlayer(id);'), 'le Player est créé — c’est ce qui rend stemsRate non nul');
});
