// ALC-474 — « PAS DE REPÈRE PRÉCIS » et « PAS DE CORRESPONDANCE ENTRE L'AUDIO ET LE MONTAGE ».
// Capture du 22 déc. 10h52 (119,3 s, 2536×1396).
//
// Mesures, pas d'opinion :
//   · l'audio est SILENCIEUX de 0 à 67 s, puis joue de 68 à 119 s (lit basse/batterie entre 0,86 et
//     0,98 tout du long) — soit les deux tiers de la session passés à chercher un alignement sans
//     référence visuelle ET sans retour sonore ;
//   · autocorrélation de l'enveloppe de flux sur la partie musicale : battement 0,490 s → 122,4 BPM,
//     décalages dominants 0,49 / 0,98 / 1,48 (les harmoniques du même battement) ;
//   · À L'ÉCRAN, trois tempos pour une seule musique : barre 1 « 82 », règle « 122 BPM · stems prêts »,
//     panneau de précision « 129,1 BPM » — et le verdict « RATIO 3:2 · IMPOSSIBLE », que l'appli
//     refusait elle-même ;
//   · la voix B, à l'arrêt, commence à SEQ M5 (son étiquette le dit) alors que la voix A commence à M1 :
//     écart visible, mais aucun repère chiffré pour le fermer.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc474Repere.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');

test('ALC-474 — la grille ADOPTE le tempo mesuré au lieu de laisser deux chiffres se contredire', () => {
  const bloc = MODAL.slice(MODAL.indexOf('ALC-474 — LA GRILLE ADOPTE'), MODAL.indexOf('ALC-474 — LA GRILLE ADOPTE') + 3800);
  assert.ok(bloc.includes('if (tempoAdopte || masterBpmDraft !== null) return;'), 'un seul passage, et jamais par-dessus un ÷2/×2 demandé');
  assert.ok(bloc.includes('ALC-475 — LA PARTITION APPLIQUÉE NE PROTÈGE PLUS UN TEMPO FAUX.'), 'ALC-475 : la partition ne peut pas avoir raison contre la mesure');
  assert.ok(!bloc.includes('if (baseScore?.masterBpm) return;'), 'le garde-fou qui a laissé passer l’incident du 11h23 a bien disparu');
  assert.ok(bloc.includes('mixerStore.corrigerTempoPartition(Math.round(mesure));'), 'et la partition est corrigée, pas seulement l’affichage');
  assert.ok(bloc.includes("if (deckState('A').stemsStatus !== 'ready') return;"), 'sans mesure disponible, on ne devine pas');
  assert.ok(bloc.includes('if (mixerStore.arrangementScorePlaying) return;'), 'le DJ tient la barre : on ne touche pas');
  assert.ok(bloc.includes('masterBpmDraft = Math.round(mesure);'), 'la grille prend la mesure');
  assert.ok(bloc.includes('Grille branchée sur la MESURE'), 'et elle DIT ce qu’elle a fait');
});

test('ALC-474 — le tempo mesuré est celui que l’appli affiche DÉJÀ (une seule source)', () => {
  assert.match(MODAL, /function bpmOf\(deck: SampleClipDeck\): number \{[\s\S]{0,120}?mixerStore\.effectiveBpmA/, 'la règle lit le tempo effectif');
  const bloc = MODAL.slice(MODAL.indexOf('ALC-474 — LA GRILLE ADOPTE'), MODAL.indexOf('ALC-474 — LA GRILLE ADOPTE') + 3800);
  assert.ok(bloc.includes('const mesure = mixerStore.effectiveBpmA;'), 'et la réconciliation lit EXACTEMENT la même valeur : aucun troisième chiffre possible');
});

test('ALC-474 — les repères de voix sont visibles d’OUVERTURE', () => {
  assert.ok(MODAL.includes("let showGuides = $state(true);"), 'un repère qu’il faut chercher ne sert pas');
  assert.ok(MODAL.includes('ALC-445 : REPÈRES DE LA VOIX A'), 'les lignes de ALC-445 sont conservées');
  assert.ok(MODAL.includes("out.push({ bar: audibleStartBarOf(c), kind: 'start', label: c.label });"), 'et le début visé reste la première syllabe AUDIBLE');
});

test('ALC-474 — le repère est CHIFFRÉ, en direct, et il se ferme d’un geste', () => {
  assert.ok(MODAL.includes('const voixA0 = $derived('), 'la voix A de référence');
  assert.ok(MODAL.includes('const voixB0 = $derived('), 'la voix B à caler');
  assert.ok(MODAL.includes('const ecartVoixB = $derived(voixA0 && voixB0 ? audibleStartBarOf(voixB0) - audibleStartBarOf(voixA0) : null);'), 'l’écart se lit sur les débuts AUDIBLES, pas sur les bords de clip');
  const fn = MODAL.slice(MODAL.indexOf('function calerVoixBSurA'), MODAL.indexOf('ALC-445 : à moins d’une demi-mesure'));
  assert.ok(fn.includes("snapshot('caler la voix B sur la voix A (repère chiffré)');"), 'le geste est annulable');
  assert.ok(fn.includes('placeClip(voixB0.id, lane, voixB0.targetStartBar - avant);'), 'et il déplace la voix B de l’écart exact');
  assert.ok(fn.includes('son premier son audible tombe maintenant sur celui de la voix A'), 'il dit ce qu’il a fait');
  assert.ok(MODAL.includes('data-testid="sample-voice-gap"'), 'le repère chiffré est dans la barre d’outils, pas dans un tiroir');
  assert.ok(MODAL.includes("onclick={calerVoixBSurA}"), 'et il porte le geste');
});
