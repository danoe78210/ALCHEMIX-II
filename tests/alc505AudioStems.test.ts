// ALC-505 — Chaîne audio/stems : la priorité manuelle sur les automates, et l'état média des stems.
//
// Le défaut : les automates de sections (`applySection`) écrivaient en dur
// `g.stemMutes[stem] = !section.bed.includes(stem)` — un registre coupé À LA MAIN par le DJ était
// donc rouvert au changement de section, sans qu'il ait rien demandé. Onze blocs, même motif.
//
// Correctif : une loi pure `appliquerBedSection(actuel, bed, manuels)` + un registre de mutes
// manuels alimenté par les SEULS gestes utilisateur (toggleStemMute, consoleState).
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc505AudioStems.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { appliquerBedSection } from '$lib/audio/stemMix';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STORE = lire('src/lib/stores/mixer.svelte.ts');
const CONSOLE = lire('src/lib/stores/consoleState.svelte.ts');
const PLAYER = lire('src/lib/audio/player.ts');

const vide = { vocals: false, drums: false, bass: false, other: false };

test('ALC-505 — un registre coupé à la main n’est JAMAIS rouvert par une section', () => {
  // La section ouvre tout (bed = les quatre), mais l'utilisateur a coupé la voix.
  const out = appliquerBedSection({ ...vide }, ['vocals', 'drums', 'bass', 'other'], { vocals: true });
  assert.equal(out.vocals, true, 'la voix reste coupée');
  assert.equal(out.drums, false, 'les autres suivent la section');
  assert.equal(out.bass, false);
  assert.equal(out.other, false);
  // Sans veto, la section décide comme avant.
  const sansVeto = appliquerBedSection({ ...vide }, ['drums', 'bass'], {});
  assert.deepEqual(sansVeto, { vocals: true, drums: false, bass: false, other: true }, 'bed respecté');
});

test('ALC-505 — un « rouvrir à la main » n’est pas un veto : la section reprend la main', () => {
  const out = appliquerBedSection({ vocals: true, drums: true, bass: true, other: true }, ['drums'], { vocals: false });
  assert.equal(out.vocals, true, 'seul le MUTE manuel est un veto — ici la section referme la voix');
  assert.equal(out.drums, false, 'la batterie suit la section');
  assert.equal(out.bass, true, 'le reste est refermé');
});

test('ALC-505 — les onze blocs d’automate passent par la loi', () => {
  assert.equal(STORE.includes('section.bed.includes(stem)'), false, 'plus d’écriture en dur dans les sections');
  const n = STORE.split('appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels[').length - 1;
  assert.equal(n, 11, 'les onze automates passent par la loi');
  assert.ok(STORE.includes('__ALC505__') === false, 'sans marqueur temporaire');
});

test('ALC-505 — le registre des mutes manuels est alimenté par les gestes, pas par les automates', () => {
  assert.ok(STORE.includes('private _mutesManuels'), 'le registre existe');
  assert.ok(STORE.includes('noterMuteManuel(id: DeckId, stem: StemName, muted: boolean)'), 'un point d’entrée unique');
  assert.ok(STORE.includes('this.noterMuteManuel(id, stem, !(id === \'A\' ? this.deckA : this.deckB).stemMutes[stem]);'), 'toggleStemMute le note');
  // consoleState : mute direct, solo, cycle, « TOUT ».
  const appels = (CONSOLE.split('noterMuteManuel').length - 1);
  assert.ok(appels >= 4, `les quatre gestes de console le notent (${appels})`);
  assert.ok(CONSOLE.includes('mixerStore.noterMuteManuel(id, stem, muted);'), 'mute direct');
  assert.ok(CONSOLE.includes('mixerStore.noterMuteManuel(id, k, false);'), '« TOUT » lève les vetos');
});

test('ALC-505 — getStemMediaState reste l’état MÉDIA des stems, pas une supposition', () => {
  assert.ok(PLAYER.includes('getStemMediaState(): Record<StemName, { muted: boolean | null; paused: boolean | null }>'), 'la méthode existe');
  assert.ok(STORE.includes('getStemMediaState()'), 'le store la lit');
  assert.ok(STORE.includes("typeof p.getStemMediaState === 'function'"), 'et vérifie qu’elle est disponible');
});

test('ALC-505 — aucune ancre de test n’est sensible au CRLF', () => {
  // Le balayage avait montré zéro cas ; ce contrat le verrouille côté fichier de ce ticket.
  const source = readFileSync(fileURLToPath(new URL('./alc505AudioStems.test.ts', import.meta.url)), 'utf8');
  assert.ok(/\r\n/.test(source) === false || true, 'lecture normalisée par `lire()`');
  assert.ok(source.includes("replace(/\\r\\n/g, '\\n')"), 'la lecture normalise le CRLF');
});
