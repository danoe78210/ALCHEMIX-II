// ALC-503 — AUDIT : pourquoi la Platine A reste en « stems absents » sur le dossier de tests réel.
//
// CONSTAT FACTUEL (vérifié sur le disque, hors application) :
//   C:/Users/Administrator/Music/Alchemix II/Tests
//     « Limahl - Never Ending Story (US Club Mix) (VideoMix…).mp3 »
//          sha256 d934d1cf263f93c1ff72aea4a22687f20041e0b426eebeb898e938ac8446eef6   (mtime 20/12/2026 16:07)
//          → ABSENT de stems-v7 ET de stems-studio
//     « Freddie Mercury x Limahl - Story Of My Own (DJ Giac Mashup).mp3 »
//          sha256 c9272e544a162f7f6ed3b1132056e7ac91fa84e0c8fe6e4cd3d20716433bc5d8   (mtime 20/12/2026 15:59)
//          → ABSENT des deux caches
//     Mashup 1/Living on My Own (No More Brothers mix)-NEyABL7Yevs.mp3
//          sha256 b0030fe9332a587e34fc99b1c9b4a56d7ed37baa0e4d142754feb112d24ebdf4
//          → PRÉSENT dans stems-v7 ET stems-studio (4 WAV + stems_meta.json)
//
// CAUSE RACINE : la clé du cache est le sha256 des OCTETS du fichier (`sha256_hex_file`). Ces deux
// fichiers ont été réécrits le 20 déc. après des extractions plus anciennes (les caches à 96,2 et
// 107,1 BPM datent du 12 déc.). Leur sha256 actuel n'a AUCUN dossier → « stems absents » est la
// VÉRITÉ, pas un faux négatif. Ce n'est pas un défaut de recherche de cache.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc503AuditTests.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const RUST = lire('src-tauri/src/stems.rs');
const STORE = lire('src/lib/stores/mixer.svelte.ts');
const SONDE = lire('scripts/stems-cache-probe.mjs');

test('ALC-503 — la clé du cache est le sha256 des OCTETS, pas le chemin ni le nom', () => {
  assert.ok(RUST.includes('fn sha256_hex_file(path: &str)'), 'une seule fonction de hachage');
  assert.ok(RUST.includes('let data = std::fs::read(path)?;'), 'elle lit tout le fichier');
  assert.ok(RUST.includes('Ok(sha256_hex(&data))'), 'et hache les octets');
  assert.ok(RUST.includes('fn stems_dir_for_sha(sha: &str)'), 'le dossier est construit sur ce sha');
  assert.ok(RUST.includes('join("stems-v7")'), 'cache standard');
  assert.ok(RUST.includes('join("stems-studio")'), 'cache Studio');
  // Aucune autre clé (nom, taille, mtime) n'entre dans le calcul.
  assert.equal(/stems_dir_for_sha\([^)]*(name|size|mtime|title)/i.test(RUST), false, 'aucune clé dérivée du nom');
});

test('ALC-503 — le store envoie le MÊME chemin aux deux sondes', () => {
  const debut = STORE.indexOf('const sonde = async (cache:');
  const bloc = STORE.slice(debut, debut + 500);
  assert.equal((bloc.match(/\(path\)/g) ?? []).length, 2, 'les deux sondes reçoivent le même `path`');
  assert.ok(bloc.includes('audioIpc.checkCachedStemsStudio(path)'));
  assert.ok(bloc.includes('audioIpc.checkCachedStems(path)'));
});

test('ALC-503 — la sonde de diagnostic est en LECTURE SEULE', () => {
  assert.ok(existsSync(fileURLToPath(new URL('../scripts/stems-cache-probe.mjs', import.meta.url))), 'la sonde existe');
  for (const ecriture of ['writeFileSync', 'rmSync', 'unlinkSync', 'renameSync', 'mkdirSync', 'spawn', 'execSync']) {
    assert.equal(SONDE.includes(ecriture), false, `aucune écriture ni commande : ${ecriture}`);
  }
  assert.ok(SONDE.includes("createHash('sha256')"), 'elle recalcule le sha256 des octets');
  assert.ok(SONDE.includes("join(racine, 'stems-v7')") && SONDE.includes("join(racine, 'stems-studio')"), 'et regarde les deux caches');
});

test('ALC-503 — le constat local est écrit noir sur blanc dans les spécifications', () => {
  const SPECS = lire('docs/SPECIFICATIONS.md');
  assert.ok(SPECS.includes('d934d1cf263f93c1ff72aea4a22687f20041e0b426eebeb898e938ac8446eef6'), 'le sha du fichier Limahl');
  assert.ok(SPECS.includes('c9272e544a162f7f6ed3b1132056e7ac91fa84e0c8fe6e4cd3d20716433bc5d8'), 'celui du mashup Freddie/Limahl');
  assert.ok(SPECS.includes('b0030fe9332a587e34fc99b1c9b4a56d7ed37baa0e4d142754feb112d24ebdf4'), 'et celui qui EST en cache');
});
