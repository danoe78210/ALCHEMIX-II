#!/usr/bin/env node
// ALC-386 — Valide une partition MashupArrangementScore avec le VALIDATEUR RÉEL du moteur.
// Usage : node --import ./tests/loader.mjs scripts/validate_partition.mjs <fichier.json> [...]
// Sortie : « OK <fichier> — N repères, M mesures » ou « REFUS <fichier> — <erreur> » (code 1).
// Aucune paraphrase des règles : le verdict vient de `parseAndValidateArrangementScore`.
import { readFileSync } from 'node:fs';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Usage : node --import ./tests/loader.mjs scripts/validate_partition.mjs <fichier.json>');
  process.exit(2);
}

let failed = 0;
for (const file of files) {
  let raw = '';
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    console.log(`REFUS  ${file} — fichier illisible`);
    failed += 1;
    continue;
  }
  const res = parseAndValidateArrangementScore(raw);
  if (!res.ok) {
    console.log(`REFUS  ${file} — ${res.error}`);
    failed += 1;
    continue;
  }
  const s = res.score;
  const lastBar = s.timeline[s.timeline.length - 1]?.bar ?? 1;
  console.log(
    `OK     ${file} — ${s.timeline.length} repères, ${lastBar} mesures, ${s.masterBpm ?? '—'} BPM, archetype ${s.archetype ?? '—'}`
  );
}
process.exit(failed === 0 ? 0 : 1);
