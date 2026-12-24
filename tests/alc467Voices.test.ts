// ALC-467 — « LES DEUX VOIX SONT MUETTES » : l'état qui rend le mashup impossible est DIT.
// Constat de la capture du 21 déc. 21h20, à 135 s : VOIX A et VOIX B portaient toutes deux MUET.
// Lancement : node --import ./tests/loader.mjs --test tests/alc467Voices.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');
const MARKUP = MODAL.slice(MODAL.lastIndexOf('</script>'), MODAL.indexOf('<style>'));

test('ALC-467 — l’alerte n’existe QUE si les deux voix sont muettes', () => {
  // ALC-479 (v3) : la condition vit dans la loi de priorité `etatMontage`, un seul bandeau pour tous les états.
  assert.match(MODAL, /if \(vocalMutedA && vocalMutedB\) \{/, 'condition stricte sur les deux voix');
  assert.match(MODAL, /testid: 'sample-voices-unmute'/, 'le cas est présent dans la loi');
  assert.match(MODAL, /const vocalMutedA = \$derived\(laneMutes\('A:vocals'\)\);/, 'voix A lue sur la loi des mutes');
  assert.match(MODAL, /const vocalMutedB = \$derived\(laneMutes\('B:vocals'\)\);/, 'voix B aussi');
});

test('ALC-467 — le bandeau est annoncé (role=status) et dit pourquoi c’est grave', () => {
  assert.ok(MARKUP.includes('data-testid="sample-state-banner"') && MARKUP.includes('role="status"'), 'région de statut unique pour les lecteurs d’écran');
  assert.ok(MODAL.includes("icon: 'volume_off'"), 'icône Material, pas un emoji');
  assert.ok(MODAL.includes('il n’y a plus de mashup'), 'la conséquence est écrite');
});

test('ALC-467 — un seul geste répare : RÉTABLIR LES DEUX VOIX', () => {
  assert.ok(MODAL.includes("label: 'RÉTABLIR LES DEUX VOIX'"), 'bouton unique');
  assert.ok(MARKUP.includes('data-testid={etatMontage.testid}'), 'et un seul emplacement de bouton');
  assert.match(MODAL, /function unmuteBothVoices\(\): void \{[\s\S]{0,400}?for \(const deck of \['A', 'B'\] as const\)[\s\S]{0,220}?mixerStore\.toggleStemMute\(deck, 'vocals'\);/, 'il touche les deux platines et le store');
  assert.match(MODAL, /snapshot\('rétablir les deux voix'\);/, 'le geste est annulable (Ctrl+Z)');
});

test('ALC-467 — le rétablissement ne mute jamais RIEN d’autre', () => {
  const fn = MODAL.slice(MODAL.indexOf('function unmuteBothVoices'), MODAL.indexOf('function toggleLaneMute'));
  assert.ok(fn.includes("setLaneMuted(next, deck, 'vocals', false)"), 'seules les voix passent à false');
  assert.ok(!/setLaneMuted\([^)]*true\)/.test(fn), 'aucun registre n’est mis en sourdine');
});

test('ALC-467 — le bandeau ne coûte pas de hauteur quand il n’y a rien à dire', () => {
  assert.match(MODAL, /\{#if etatMontage\}/, 'rendu conditionnel unique');
  assert.match(MODAL, /\.ealert \{\s*\n\s*flex: 0 0 auto;/, 'et il ne comprime pas les pistes quand il est là');
});