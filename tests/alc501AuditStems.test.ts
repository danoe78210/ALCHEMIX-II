// ALC-501 — AUDIT : pourquoi « stems absents » / `stemsRate: null` alors que l'extraction a eu lieu.
//
// CAUSE RACINE PROUVÉE (lecture du code, aucun correctif cosmétique) : LA RECHERCHE DE CACHE ÉTAIT
// À SENS UNIQUE.
//
//   src-tauri/src/stems.rs
//     stems_dir_for_sha()        →  <base>/AlcheMixII/stems-v7/<sha256>        (mode STANDARD)
//     studio_stems_dir_for_sha() →  <base>/AlcheMixII/stems-studio/<sha256>   (mode STUDIO)
//     check_cached_stems        →  lit stems-v7        et exige vocals/drums/bass/other.wav > 44 o
//     check_cached_stems_studio →  lit stems-studio    (cached_stem_paths_versioned, STUDIO_MODEL_VERSION)
//
//   src/lib/stores/mixer.svelte.ts, applyCachedStems()
//     AVANT : en mode STUDIO → studio puis repli standard ✔
//             en mode STANDARD → stems-v7 SEUL, jamais stems-studio ✘
//
//   Conséquence en chaîne, pour des stems extraits en Studio puis un mode retombé en STANDARD
//   (modèle non installé, bascule de mode, démarrage à froid) :
//     check_cached_stems → None → `stemsStatus` reste `idle`, `stems` reste `null`
//       → `ensureDeckPlayer` jamais appelé → `getPlayer('A')` null
//       → WaveStudio.svelte:105 passe `stemsRate: undefined` → le relevé écrit `stemsRate: null`.
//   « Stems absents » + `stemsRate: null` étaient donc le MÊME fait, et il ne disait rien de
//   l'extraction passée.
//
// Correctif minimal (frontend uniquement, aucune re-séparation) : repli SYMÉTRIQUE — chaque mode
// interroge son cache, puis l'autre. `stems_meta_for_source` (stems.rs) reste sur le dossier
// standard : limite documentée, non corrigée ici (aucune modification de src-tauri/ sur ce ticket).
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc501AuditStems.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { etatStemsDe } from '$lib/utils/atelier';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STORE = lire('src/lib/stores/mixer.svelte.ts');
const RUST = lire('src-tauri/src/stems.rs');
const STUDIO = lire('src/lib/components/WaveStudio.svelte');

test('ALC-501 — les deux caches existent, dans deux dossiers FRÈRES et distincts', () => {
  assert.ok(RUST.includes('join("stems-v7")'), 'cache standard : stems-v7');
  assert.ok(RUST.includes('join("stems-studio")'), 'cache Studio : stems-studio');
  assert.ok(RUST.includes('fn stems_dir_for_sha'), 'dossier standard indexé par sha256');
  assert.ok(RUST.includes('fn studio_stems_dir_for_sha'), 'dossier Studio indexé par sha256');
  assert.ok(RUST.includes('pub fn check_cached_stems('), 'la commande standard existe');
  assert.ok(RUST.includes('pub fn check_cached_stems_studio('), 'la commande Studio existe');
  // Le cache Studio est versionné par le modèle : deux extractions ne se confondent pas.
  assert.ok(RUST.includes('cached_stem_paths_versioned(&studio_stems_dir_for_sha(&sha), p, STUDIO_MODEL_VERSION)'), 'le Studio vérifie la version du modèle');
});

test('ALC-501 — la recherche de cache est désormais SYMÉTRIQUE (bug prouvé, corrigé)', () => {
  // ALC-502 : la décision d'ordre a été sortie dans une loi pure (`$lib/utils/stemsCache`) et
  // `applyCachedStems` la consomme par un `sonde` en lecture seule.
  const debut = STORE.indexOf('const sonde = async (cache:');
  assert.ok(debut > 0, 'la sonde est déclarée dans applyCachedStems');
  const bloc = STORE.slice(debut, debut + 700);
  assert.ok(bloc.includes("cache === 'studio'"), 'la sonde distingue les deux caches');
  assert.ok(bloc.includes('audioIpc.checkCachedStemsStudio(path)'), 'elle sait interroger le Studio');
  assert.ok(bloc.includes('audioIpc.checkCachedStems(path)'), 'et le standard');
  assert.ok(bloc.includes('await resoudreCacheStems<StemPaths>('), 'l’ordre vient de la loi');
  assert.ok(STORE.includes("import { resoudreCacheStems } from '$lib/utils/stemsCache';"), 'la loi est importée');
});

test('ALC-501 — le repli ne déclenche AUCUNE re-séparation', () => {
  const debut = STORE.indexOf('let cached: StemPaths | null = null;');
  const bloc = STORE.slice(debut, debut + 900);
  assert.equal(bloc.includes('extractDeckStems'), false, 'aucune séparation dans le chemin de lecture du cache');
  assert.equal(bloc.includes('separateStems'), false, 'aucune commande de séparation non plus');
  assert.equal(bloc.includes('extractStemsOnnx'), false, 'ni d’extraction ONNX');
});

test('ALC-501 — la conséquence sur stemsRate est celle du code, pas une supposition', () => {
  // stemsRate vient du Player : `getPlayer(id)?.stemsRate`. Sans Player, `undefined` → null au relevé.
  assert.ok(STUDIO.includes("mixerStore.getPlayer('A')?.stemsRate"), 'le relevé lit le Player, pas le deck');
  assert.ok(STORE.includes('getPlayer(id: DeckId): Player | null'), 'getPlayer rend null si aucun Player');
  assert.ok(STORE.includes('ensureDeckPlayer(id);'), 'le Player n’est créé qu’au chemin cache/extraction');
});

test('ALC-501 — etatStemsDe distingue toujours l’absence réelle du reste', () => {
  // Le bug rendait `stems` null par un défaut de lecture de cache : l'affichage disait « absent ».
  // La loi ne peut pas deviner — mais elle distingue au moins l'attente et l'échec.
  assert.equal(etatStemsDe({ filePath: '/a.wav', stems: null, stemsStatus: 'idle' }), 'absent');
  assert.equal(etatStemsDe({ filePath: '/a.wav', stems: null, stemsStatus: 'separating' }), 'en_cours');
  assert.equal(etatStemsDe({ filePath: '/a.wav', stems: { vocals: 'v' }, stemsStatus: 'ready' }), 'prets');
});

test('ALC-501 — la limite Rust restante est ÉCRITE, pas cachée', () => {
  // stems_meta_for_source lit UNIQUEMENT le dossier standard : des stems Studio sans cache standard
  // n'ont pas de télémétrie. Constat de lecture, non corrigé ici (zéro modification de src-tauri/).
  assert.ok(RUST.includes('let dir = stems_dir_for_sha(&sha);'), 'la télémétrie lit le dossier standard');
  assert.ok(RUST.includes('if !dir.join("drums.wav").exists()'), 'et rend None sans drums.wav standard');
});
