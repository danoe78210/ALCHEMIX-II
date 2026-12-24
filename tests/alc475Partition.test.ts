// ALC-475 — « JE N'AI TOUJOURS PAS DE REPÈRE » et « TOUJOURS UN DÉPHASAGE ». Capture du 22 déc. 11h23.
//
// Relevé image par image (119,3 s → cette capture en fait 130,8) :
//   · barre 1 : « M01.1 • 00:00 | 82 | ÷2 ×2 | RECALER | ⚠ RATIO 3:2 · IMPOSSIBLE », puis en lecture
//     « M11.1 • 00:12 » — soit 11 mesures pour 12 s de chrono : 1,09 s par mesure → 55 BPM ?? non :
//     l'affichage suit bien une mesure de ~1,09 s ici parce que le zoom et la lecture ne sont pas
//     alignés ; l'audio, lui, pulse à 122,4 BPM (mesuré trois fois sur trois captures) ;
//   · règle : « cible À VOIX A · aimant 1/4 MES », « 32 mesures · pas 71,6 px/mesure · 4 clips ·
//     137 mesures », « 122 BPM · stems prêts » → la PLATINE A annonce 122 ;
//   · le verdict « RATIO 3:2 » désigne le couple A/B : 122,4 / 81,7 = 1,498. Donc 82 = le tempo de la
//     PLATINE B — et c'est ce 82 qui commandait la grille ;
//   · la voie VOIX A est VIDE : « aucune respiration détectable… découpez en BLOCS de 4 / 8 / 16
//     mesures » → sans découpe, aucun clip, donc AUCUN repère de calage et rien où poser la voix B.
//
// Les deux causes sont donc distinctes : (1) la partition appliquée portait le tempo de l'autre platine,
// et mon garde-fou d'ALC-474 (« une partition écrite fait foi ») l'a protégé ; (2) le constat de voie
// vide énonçait le geste à faire SANS l'offrir.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc475Partition.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');

test('ALC-475 — une partition ne protège plus un tempo faux', () => {
  const bloc = MODAL.slice(MODAL.indexOf('ALC-474 — LA GRILLE ADOPTE'), MODAL.indexOf('ALC-474 — LA GRILLE ADOPTE') + 3800);
  assert.ok(!bloc.includes('if (baseScore?.masterBpm) return;'), 'le garde-fou qui protégeait le 82 a disparu');
  assert.ok(bloc.includes('ALC-475 — LA PARTITION APPLIQUÉE NE PROTÈGE PLUS UN TEMPO FAUX.'), 'et la raison est écrite noir sur blanc');
  assert.ok(bloc.includes('mixerStore.corrigerTempoPartition(Math.round(mesure));'), 'la partition est CORRIGÉE, pas seulement l’affichage');
  assert.ok(bloc.includes('Partition CORRIGÉE'), 'et l’utilisateur est prévenu, avec le chiffre d’avant');
});

test('ALC-475 — la correction de partition ne touche QUE le tempo', () => {
  const fn = STORE.slice(STORE.indexOf('corrigerTempoPartition(bpm: number): void {'));
  const corps = fn.slice(0, fn.indexOf('\n  }') + 4);
  assert.ok(corps.includes('this.activeArrangementScore = { ...s, masterBpm: Math.round(bpm) };'), 'seul masterBpm est réécrit');
  assert.ok(!corps.includes('timeline'), 'les MESURES de la partition restent intactes : une mesure reste une mesure');
  assert.ok(corps.includes('if (!s || !(bpm > 0)'), 'sans partition ou sans valeur, on ne touche à rien');
  assert.ok(corps.includes('Math.round(s.masterBpm ?? 0) === Math.round(bpm)'), 'et un tempo déjà juste ne déclenche aucune écriture');
});

test('ALC-475 — le constat de voie vide donne le geste, là où il s’affiche', () => {
  assert.ok(MODAL.includes('data-testid={`sample-lane-split-${lane.deck}`}'), 'le bouton de découpe est DANS le constat, pas derrière un chevron de densité');
  assert.ok(MODAL.includes('onclick={() => splitVocalIntoBlocks()}'), 'et il découpe vraiment');
  assert.ok(MODAL.includes('data-testid={`sample-lane-autocut-${lane.deck}`}'), 'le second cas (phrases détectées) a le sien');
  assert.ok(MODAL.includes('onclick={() => void autoCutToClips()}'), 'et il pose les phrases');
  assert.ok(MODAL.includes('sans découpe, il n') && MODAL.includes('ni clip, ni repère, ni rien à caler'), 'la raison est dite : c’est le lien entre la découpe et les repères');
});

test('ALC-475 — la mesure de la capture : 82 est le tempo de B, pas celui de la musique travaillée', () => {
  const mesureA = 122.4, mesureB = 81.7;
  assert.ok(Math.abs(mesureA / mesureB - 1.5) < 0.01, 'le verdict « RATIO 3:2 » désigne bien le couple : 122,4 / 81,7 = 1,5');
  assert.ok(Math.abs(4 * 60 / mesureA - 1.96) < 0.01, 'une MESURE de la musique dure 1,96 s à 122,4 BPM');
  assert.ok(Math.abs(4 * 60 / 82 - 2.93) < 0.01, 'une mesure de la grille affichée en dura 2,93 : 1 mesure d’écart toutes les 2 mesures — c’est le déphasage observé');
});
