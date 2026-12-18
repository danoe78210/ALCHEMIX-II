// ALC-364 : DOSAGE DES PLATINES, PARCOURS DÉBUTANT ET AIDE DES RACCOURCIS — contrats de la passe.
// Trois manques de « fonctionnement », pas de cosmétique : une partition ne pouvait pas doser un socle
// sous une voix, rien ne disait dans quel ordre faire les choses, et neuf raccourcis clavier réels
// n'étaient écrits nulle part à l'écran.
// Lancement : node --import ./tests/loader.mjs --test tests/parcoursEtDosage.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';
import { arrangementGainText, arrangementStateLine } from '$lib/utils/arrangementLiveState';
import { mashupPath, mashupPathSummary } from '$lib/utils/mashupPath';

const src = (rel: string) => readFileSync(fileURLToPath(new URL('../src/lib/' + rel, import.meta.url)), 'utf8');
const DECK_A = src('components/DeckA.svelte');
const DECK_B = src('components/DeckB.svelte');
const ROLL = src('components/ArrangementRoll.svelte');
const ORGAN = src('components/BarrelOrganView.svelte');
const MIXER = src('stores/mixer.svelte.ts');

/** Partition minimale valide : un repère, deux listes de stems. */
function scoreJson(root: Record<string, unknown>, cues: Record<string, unknown>[]) {
  return JSON.stringify({ version: '1.0', title: 'Essai', timeline: cues, ...root });
}
const CUE = { bar: 1, deckA: ['other'], deckB: ['vocals'] };

test('ALC-364 : le format porte un dosage par platine — racine (défaut) et repère (override)', () => {
  const r = parseAndValidateArrangementScore(scoreJson({ gainA: -3, gainB: 1.5 }, [CUE, { ...CUE, bar: 9, gainB: -6 }]));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.score.gainA, -3);
  assert.equal(r.score.gainB, 1.5);
  assert.equal(r.score.timeline[1].gainB, -6, 'le repère peut remplacer le défaut de la racine');
  assert.equal(r.score.timeline[0].gainA, undefined, 'un repère sans dosage le laisse absent (défaut racine appliqué)');
});

test('ALC-364 : un dosage hors bornes est ramené, jamais refusé ni inventé', () => {
  const r = parseAndValidateArrangementScore(scoreJson({ gainA: -30, gainB: 12 }, [CUE]));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.score.gainA, -24, 'plancher de dosage');
  assert.equal(r.score.gainB, 6, 'plafond de dosage');
  const half = parseAndValidateArrangementScore(scoreJson({}, [{ ...CUE, gainA: -3.26 }]));
  assert.equal(half.ok, true);
  if (half.ok) assert.equal(half.score.timeline[0].gainA, -3.5, 'arrondi au demi-dB');
  const junk = parseAndValidateArrangementScore(scoreJson({ gainA: 'fort' }, [{ ...CUE, gainB: null }]));
  assert.equal(junk.ok, true);
  if (junk.ok) {
    assert.equal(junk.score.gainA, undefined, 'une valeur illisible reste ABSENTE (aucun 0 dB fabriqué)');
    assert.equal(junk.score.timeline[0].gainB, undefined);
  }
});

test('ALC-364 : le dosage se dit sobrement et se lit dans la ligne d’état', () => {
  assert.equal(arrangementGainText(0), null, 'un dosage neutre ne dit rien');
  assert.equal(arrangementGainText(null), null);
  assert.equal(arrangementGainText(Number.NaN), null);
  assert.equal(arrangementGainText(-3), '−3 dB');
  assert.equal(arrangementGainText(1.5), '+1,5 dB');
  assert.equal(
    arrangementStateLine({ bar: 9, label: 'Refrain', stemsA: ['other'], trimA: -3, stemsB: ['vocals'], trimB: 1.5 }),
    'M9 · Refrain · A socle −3 dB · B voix seule +1,5 dB',
    'le dosage accompagne le rôle, dans la même puce'
  );
});

test('ALC-364 : le dosage est APPLIQUÉ au gain maître de chaque platine, jamais à la place', () => {
  for (const s of [DECK_A, DECK_B]) {
    assert.ok(s.includes('mixerStore.arrangementTrimDb(deck.id)'), 'dosage lu sur la platine concernée');
    assert.ok(s.includes('dbToLinear(trimDb)'), 'conversion en linéaire');
    assert.ok(/gainCross[AB]\) \* volLin \* trimLin/.test(s), 'le dosage MULTIPLIE volume × crossfader (il n’écrase aucun réglage)');
  }
  assert.ok(MIXER.includes('arrangementTrimDb(id: DeckId): number'), 'la loi du dosage vit dans le store');
  assert.ok(MIXER.includes("cue?.gainA ?? score.gainA"), 'repère courant d’abord, défaut de la racine ensuite');
  assert.ok(MIXER.includes('get arrangementCurrentCue()') && MIXER.includes('resolveArrangementStateAtBar(score, Math.max(1, this.arrangementBarNow ?? 1)).cue'), 'le repère courant vient de la MÊME loi que le compteur affiché');
});

test('ALC-364 : le parcours débutant valide les étapes DANS L’ORDRE', () => {
  const vide = mashupPath({ aLoaded: false, bLoaded: false, stemsReady: false, hasScore: false, playing: false });
  assert.equal(vide.now?.id, 'load');
  assert.equal(vide.steps[0].action, null, 'charger un morceau se fait sur la platine : aucune action ici');
  assert.equal(vide.steps[1].state, 'a-venir');

  const partiel = mashupPath({ aLoaded: true, bLoaded: false, stemsReady: false, hasScore: false, playing: false });
  assert.equal(partiel.now?.id, 'load', 'une seule platine chargée ne fait pas avancer le parcours');

  const charges = mashupPath({ aLoaded: true, bLoaded: true, stemsReady: false, hasScore: false, playing: false });
  assert.equal(charges.now?.id, 'separate');
  assert.equal(charges.now?.action, 'SÉPARER');

  const separe = mashupPath({ aLoaded: true, bLoaded: true, stemsReady: true, hasScore: false, playing: false });
  assert.equal(separe.now?.id, 'plan');

  const ecrit = mashupPath({ aLoaded: true, bLoaded: true, stemsReady: true, hasScore: true, playing: false });
  assert.equal(ecrit.now?.id, 'listen');
  assert.equal(ecrit.now?.action, 'ÉCOUTER');

  const fini = mashupPath({ aLoaded: true, bLoaded: true, stemsReady: true, hasScore: true, playing: true });
  assert.equal(fini.complete, true);
  assert.equal(fini.now, null);
  assert.equal(fini.steps.filter((s) => s.state === 'faite').length, 4);
  assert.ok(mashupPathSummary(fini).includes('Parcours terminé'));
  assert.ok(mashupPathSummary(charges).startsWith('Étape 2 sur 4 — SÉPARER LES VOIX'));

  // Le VERROU d'ordre : une partition écrite sans stems séparés laisse SÉPARER en étape courante.
  const incoherent = mashupPath({ aLoaded: true, bLoaded: true, stemsReady: false, hasScore: true, playing: false });
  assert.equal(incoherent.now?.id, 'separate', 'l’étape SÉPARER reste devant tant que les stems ne sont pas prêts');
  assert.equal(incoherent.complete, false, 'le parcours ne se dit jamais terminé par accident');
});

test('ALC-365 : le parcours d’étapes est retiré — les actions réelles vivent dans la barre unique', () => {
  // ALC-364 montait un bandeau de quatre étapes au-dessus du Rouleau ; ALC-365 le retire (épuration)
  // et garde les MÊMES actions réelles, chacune à UN seul endroit de la barre.
  assert.ok(!ORGAN.includes('<MashupPathStrip'), 'bandeau d’étapes démonté');
  assert.ok(!ORGAN.includes('SÉPARER LES VOIX') && !ORGAN.includes('CHARGER A ET B'), 'plus de numérotation d’étapes au-dessus du rouleau');
  assert.ok(ORGAN.includes('mixerStore.extractDeckStems(') === false, 'la séparation des stems n’est plus un bouton de cette vue (elle vit sur les platines)');
  assert.ok(ORGAN.includes('onclick={() => void genererChef()}'), 'GÉNÉRER PARTITION déclenche la génération réelle');
  assert.ok(ORGAN.includes('mixerStore.toggleArrangementPlayback()'), 'ÉCOUTER déclenche la lecture réelle');
  assert.ok(ORGAN.includes('mixerStore.stopAndRewindToM1()'), 'STOP M1 déclenche l’arrêt réel');
  // La loi du parcours reste testée plus haut : elle n'est plus rendue, elle n'est pas pour autant morte.
  assert.ok(mashupPath({ aLoaded: true, bLoaded: true, stemsReady: true, hasScore: true, playing: false }).now?.id === 'listen', 'la loi du parcours demeure exacte');
});

test('ALC-364 : les raccourcis clavier de la vue sont à l’écran, et ce sont ceux du code', () => {
  assert.ok(ROLL.includes('data-testid="roll-help"') && ROLL.includes('aria-expanded={helpOpen}'), 'bouton d’aide accessible, état annoncé');
  assert.ok(ROLL.includes('data-testid="roll-help-list"'), 'liste affichable');
  // Chaque raccourci annoncé existe dans le gestionnaire de touches de la vue (aucun raccourci inventé).
  for (const touche of ['Escape', 'ArrowLeft', 'ArrowRight', 'Enter', "'f'", "'F'", 'Home', "'+'", "' '", 'Spacebar']) {
    assert.ok(ROLL.includes(touche), `touche ${touche} réellement gérée`);
  }
  assert.ok(ROLL.includes("keys: 'Espace'") && ROLL.includes("keys: 'Échap'") && ROLL.includes("keys: '+ −'"), 'liste en français');
});
