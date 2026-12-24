#!/usr/bin/env node
/**
 * ALC-503 — SONDE DE CACHE DES STEMS (lecture seule, ne calcule rien, ne réécrit rien).
 *
 * Répond en une commande à la question « pourquoi cette piste est-elle en stems absents ? » :
 * elle recalcule le sha256 des OCTETS du fichier — la clé exacte qu'utilise
 * `sha256_hex_file` (src-tauri/src/stems.rs) — puis regarde si un dossier de cache existe
 * dans `%LOCALAPPDATA%\\AlcheMixII\\stems-v7` (STANDARD) et `...\\stems-studio` (STUDIO).
 *
 * Usage :
 *   node scripts/stems-cache-probe.mjs "C/Users/.../piste.mp3" [autre.mp3 ...]
 *
 * Sortie par fichier : sha256, taille, date, et l'état de chaque cache (présent/absent + fichiers).
 * Aucune écriture disque, aucune extraction, aucune séparation.
 */

import { createHash } from 'node:crypto';
import { readFileSync, statSync, existsSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
if (!args.length) {
  console.error('Usage : node scripts/stems-cache-probe.mjs <fichier> [fichier ...]');
  process.exit(1);
}

/** Le dossier racine du cache — la même racine que `stems_root()` côté Rust. */
function racineCache() {
  const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(base, 'AlcheMixII');
}

/** sha256 des octets — identique à `sha256_hex_file`. */
function sha256Fichier(p) {
  try {
    const h = createHash('sha256');
    h.update(readFileSync(p));
    return h.digest('hex');
  } catch (e) {
    return { erreur: String(e.message ?? e) };
  }
}

const racine = racineCache();
const caches = [
  { nom: 'standard', dossier: join(racine, 'stems-v7') },
  { nom: 'studio', dossier: join(racine, 'stems-studio') },
];

for (const f of args) {
  const sha = sha256Fichier(f);
  let taille = '—';
  let date = '—';
  try {
    const st = statSync(f);
    taille = String(st.size);
    date = st.mtime.toISOString();
  } catch {}
  console.log(`\n${basename(f)}`);
  console.log(`  chemin  ${f}`);
  console.log(`  taille  ${taille} o   mtime ${date}`);
  if (typeof sha === 'object') {
    console.log(`  sha256  ERREUR — ${sha.erreur}`);
    continue;
  }
  console.log(`  sha256  ${sha}`);
  for (const c of caches) {
    const d = join(c.dossier, sha);
    if (!existsSync(d)) {
      console.log(`  ${c.nom.padEnd(8)} ABSENT — ${d}`);
      continue;
    }
    let fichiers = [];
    try { fichiers = readdirSync(d); } catch {}
    console.log(`  ${c.nom.padEnd(8)} PRÉSENT — ${d}`);
    console.log(`           ${fichiers.join(', ') || '(vide)'}`);
  }
}
console.log('\nRappel : la clé du cache est le sha256 des OCTETS. Un fichier ré-encodé, ré-étiqueté ou');
console.log('re-téléchargé change de sha256 → plus aucun cache → « stems absents » est alors la vérité.');
