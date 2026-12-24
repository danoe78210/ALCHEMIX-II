// ALC-511 — ÉTAPE 6 : synchronisation continue et contrôle live.
//
// Ce que cette passe verrouille, avec des preuves et non des intentions :
//   1. la CAUSE d'un mute est calculable et hiérarchisée (solo > manuel > phrase > automate) ;
//   2. la lecture de cette cause est PURE : elle n'écrit rien, ne relance aucune rampe, aucun seek ;
//   3. aucun geste de mute/solo ne provoque de re-seek (le re-seek hache les phrases) ;
//   4. le tempo ne réécrit pas le playbackRate à chaque trame (stabilité de phase) ;
//   5. les sections ne rouvrent jamais un registre coupé à la main (ALC-505, toujours vrai) ;
//   6. l'écran DIT la cause, il ne la colore pas seulement.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc511Etape6.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  raisonMuteStem, RAISON_MUTE_CODE, RAISON_MUTE_TEXTE, appliquerBedSection,
} from '$lib/audio/stemMix';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STORE = lire('src/lib/stores/mixer.svelte.ts');
const CONSOLE = lire('src/lib/stores/consoleState.svelte.ts');
const VUE = lire('src/lib/components/StemsMixerView.svelte');

/** Extrait le corps d'une méthode de classe (accolades équilibrées), pour l'inspecter. */
function corps(source: string, signature: string): string {
  const i = source.indexOf(signature);
  assert.notEqual(i, -1, `signature introuvable : ${signature}`);
  const debut = source.indexOf('{', i);
  let depth = 0;
  for (let k = debut; k < source.length; k++) {
    if (source[k] === '{') depth++;
    else if (source[k] === '}') {
      depth--;
      if (depth === 0) return source.slice(debut, k + 1);
    }
  }
  throw new Error(`accolades non équilibrées pour ${signature}`);
}

test('ALC-511-1 — la cause d’un mute est hiérarchisée, la plus autoritaire d’abord', () => {
  assert.equal(raisonMuteStem({ mute: false }), 'aucune', 'audible : aucune cause');
  // Le SOLO passe AVANT le manuel : ALC-510 marque les trois autres comme vetos manuels pendant
  // le solo — sans cette priorité, l'écran afficherait « veto manuel » pour un simple solo.
  assert.equal(raisonMuteStem({ mute: true, soloArme: true, manuel: true, phraseCoupee: true }), 'solo', 'le solo gagne');
  assert.equal(raisonMuteStem({ mute: true, manuel: true, phraseCoupee: true }), 'manuel', 'puis le veto manuel');
  assert.equal(raisonMuteStem({ mute: true, phraseCoupee: true }), 'phrase', 'puis la phrase coupée');
  assert.equal(raisonMuteStem({ mute: true }), 'automate', 'sinon un automate — sans prétendre lequel');
});

test('ALC-511-2 — chaque cause a un CODE et une PHRASE : jamais une couleur seule', () => {
  assert.deepEqual(RAISON_MUTE_CODE, { aucune: '', solo: 'S·', manuel: 'M·', phrase: 'P·', automate: 'A·' });
  for (const k of ['solo', 'manuel', 'phrase', 'automate'] as const) {
    assert.ok(RAISON_MUTE_TEXTE[k].length > 8, `la cause ${k} est écrite en clair`);
  }
  assert.equal(RAISON_MUTE_TEXTE.aucune, 'audible');
});

test('ALC-511-3 — lire la cause n’écrit rien : ni rampe, ni seek, ni mute', () => {
  const r = corps(STORE, 'raisonMute(id: DeckId, stem: StemName): RaisonMute {');
  assert.equal(/\.seek\(/.test(r), false, 'aucun seek');
  assert.equal(/applyStemMutes|toggleStemMute|noterMuteManuel/.test(r), false, 'aucune écriture de mute');
  assert.equal(/setTargetAtTime|setValueAtTime/.test(r), false, 'aucune rampe AudioParam');
  // Et les helpers d'affichage ne font que lire.
  for (const sig of ['raisonMuteCode(id: DeckId, stem: StemName): string {', 'raisonMuteTexte(id: DeckId, stem: StemName): string {']) {
    const c = corps(STORE, sig);
    assert.ok(c.includes('this.raisonMute('), 'ils délèguent à la cause');
    assert.equal(/seek|applyStemMutes|setTargetAtTime/.test(c), false, 'et restent en lecture seule');
  }
});

test('ALC-511-4 — aucun geste de mute ou de solo ne provoque de re-seek', () => {
  for (const sig of [
    'applyStemMutes(id: DeckId, rampMs = 15) {',
    'setStemSolo(id: DeckId, stem: StemKey, solo: boolean): void {',
    'toggleStemMute(',
  ]) {
    const src = sig.startsWith('setStemSolo') ? CONSOLE : STORE;
    const c = corps(src, sig);
    assert.equal(/\.seek\(|currentTime\s*=/.test(c), false, `${sig} ne déplace pas la tête de lecture`);
  }
  // Le mute en lecture passe par une rampe douce, jamais par une coupure sèche.
  assert.ok(STORE.includes("this.applyStemMutes(id, this.getDeck(id).transport === 'playing' ? SEQUENCE_SOFT_RAMP_MS : 15);"),
    'en lecture : rampe SEQUENCE_SOFT_RAMP_MS ; à l’arrêt : 15 ms');
});

test('ALC-511-5 — le tempo ne réécrit pas le playbackRate à chaque trame (phase stable)', () => {
  const ecritures = (STORE.match(/setPlaybackRate\(/g) ?? []).length;
  assert.ok(ecritures <= 3, `peu d'écritures explicites (${ecritures}) : un changement de pitch, pas un automate`);
  // Aucune écriture de playbackRate dans les boucles d'animation.
  const boucles = (STORE.match(/private tick\w+\(/g) ?? []);
  assert.ok(boucles.length > 0, 'les boucles existent');
  for (const b of boucles) {
    const c = corps(STORE, b);
    assert.equal(/setPlaybackRate/.test(c), false, `${b} ne touche pas au tempo`);
    assert.equal(/\.seek\(/.test(c) && !/slice|skip|hotCue|fronti/i.test(c), false, `${b} ne seek pas sans raison nommée`);
  }
});

test('ALC-511-6 — une section ne rouvre jamais un registre coupé à la main (ALC-505)', () => {
  const manuels = { bass: true };
  const apres = appliquerBedSection({ vocals: false, drums: false, bass: false, other: false }, ['vocals', 'drums'], manuels);
  assert.equal(apres.bass, true, 'la basse reste coupée malgré la section');
  assert.equal(apres.other, true, 'et `other`, absent du lit, est refermé par la section');
  assert.equal(apres.vocals, false, 'les autres suivent la section');
  // Les onze sites de section passent bien les vetos de la platine concernée.
  const sites = (STORE.match(/appliquerBedSection\(g\.stemMutes, section\.bed, this\._mutesManuels\['A'\]\)/g) ?? []).length;
  assert.equal(sites, 11, `les ${sites} sections honorent les vetos manuels`);
});

test('ALC-511-7 — l’écran DIT la cause, il ne la colore pas seulement', () => {
  assert.ok(VUE.includes("mixerStore.raisonMuteCode('A', stem)"), 'la platine A affiche le code');
  assert.ok(VUE.includes("mixerStore.raisonMuteCode('B', stem)"), 'la platine B aussi');
  assert.ok(VUE.includes("title={mixerStore.raisonMuteTexte('A', stem)}"), 'et la cause en clair dans l’infobulle');
  assert.ok(VUE.includes('tabular-nums') && VUE.includes('whitespace-nowrap'), 'chiffres tabulaires, pas de retour à la ligne');
  // Les boutons M/S portent enfin un nom accessible.
  assert.ok(VUE.includes("aria-label={label + ' — couper (M)'}"), 'M nommé pour les lecteurs d’écran');
  assert.ok(VUE.includes("aria-label={label + ' — solo (S)'}"), 'S nommé aussi');
  assert.ok(VUE.includes("aria-pressed={muted('A', stem)}"), 'et l’état de mute est exposé');
});

test('ALC-511-8 — le solo publié par la console est bien celui que lit l’affichage', () => {
  assert.ok(CONSOLE.includes("mixerStore.setSoloArme(id, solo ? stem : null);"), 'la console publie le solo armé');
  assert.ok(STORE.includes('setSoloArme(id: DeckId, stem: StemName | null): void { this._soloArme[id] = stem; }'), 'le store le stocke');
  const r = corps(STORE, 'raisonMute(id: DeckId, stem: StemName): RaisonMute {');
  assert.ok(r.includes('soloArme: solo !== null && solo !== stem'), 'et le registre soloïfié n’est pas « refermé par le solo »');
});
