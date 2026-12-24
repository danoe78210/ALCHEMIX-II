// ALC-468 — LE DÉBUT DE LA VOIX, PAS LE BORD DU CLIP.
//
// Cas de la capture du 22 déc. 08h06 : l'éditeur répondait
//   « « VOIX B » calé sur le début de la VOIX A (VOIX A) : M1. »
// et rien ne s'entendait — la voix A commence par ~4 mesures de silence (clip en M1, chant en M5).
// Les deux moyens identiques de calage ont été réduits à UN seul, et il lit la voix, pas le bord.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc468AlignVoice.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { firstAudibleOffsetBars, planVoiceAlign } from '$lib/utils/editorPlaylist';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');

/** Un tracé de `cols` colonnes : `silenceCols` colonnes muettes, puis du signal à 0,8. */
const trace = (cols: number, silenceCols: number): number[] =>
  Array.from({ length: cols }, (_, i) => (i < silenceCols ? 0.01 : 0.8));

// ── LA LOI ──────────────────────────────────────────────────────────────────────────────────────
test('ALC-468 — le premier instant AUDIBLE d’un tracé, pas son premier échantillon', () => {
  // 100 colonnes sur 8 mesures, les 50 premières muettes → la voix commence à 4 mesures.
  assert.equal(firstAudibleOffsetBars(trace(100, 50), 8), 4);
  assert.equal(firstAudibleOffsetBars(trace(100, 0), 8), 0, 'un tracé qui commence fort démarre à 0');
  assert.equal(firstAudibleOffsetBars([0.01, 0.01, 0.01], 8), null, 'du silence ne livre aucune attaque');
});

test('ALC-468 — un pic isolé de bruit ne fait pas office de début de voix', () => {
  const peaks = [0.01, 0.01, 0.9, 0.01, 0.01, 0.8, 0.8, 0.8];
  // Le pic seul en colonne 2 est ignoré : il faut DEUX colonnes consécutives au-dessus du seuil.
  assert.equal(firstAudibleOffsetBars(peaks, 8), (5 / 8) * 8, 'le début retenu est la colonne 5');
});

test('ALC-468 — garde-fous : tracé vide, durée nulle, valeurs non finies', () => {
  assert.equal(firstAudibleOffsetBars([], 8), null);
  assert.equal(firstAudibleOffsetBars([0.8, 0.8], 0), null);
  assert.equal(firstAudibleOffsetBars([NaN, 0.8, 0.8], 4), 4 / 3, 'NaN ne fait pas échouer la lecture');
});

test('ALC-468 — le cas de la capture : la voix B se pose sur la voix A, pas sur M1', () => {
  // VOIX A : un clip de M1 à M135, 134 mesures, avec ~4,4 mesures de silence au début (colonne 12 / 360).
  const plan = planVoiceAlign({
    ref: { startBar: 1, durationBars: 134, peaks: trace(360, 12) },
    mov: { startBar: 1, durationBars: 131, peaks: trace(348, 1) },
  });
  assert.ok(plan.audible, 'les deux tracés ont livré une attaque');
  // 12 colonnes muettes sur 360 pour 134 mesures → 4,47 mesures de silence d'entrée.
  assert.ok(plan.refAudibleBar > 5 && plan.refAudibleBar < 6, `début audible de A : M${plan.refAudibleBar}`);
  assert.ok(plan.targetStartBar > 4.5, `la cible n’est plus M1 — le défaut constaté (M${plan.targetStartBar})`);
  assert.ok(Math.abs(plan.targetStartBar - plan.refAudibleBar) < 0.5, 'B se pose là où sa voix tombe sur celle de A');
  assert.ok(plan.refLeadBars > 4 && plan.movLeadBars < 0.5, 'les silences d’entrée sont mesurés des deux côtés');
});

test('ALC-468 — le silence d’entrée de la VOIX B est compensé, sinon elle chanterait en retard', () => {
  const plan = planVoiceAlign({
    ref: { startBar: 1, durationBars: 100, peaks: trace(100, 20) }, // voix A à M3
    mov: { startBar: 10, durationBars: 100, peaks: trace(100, 10) }, // voix B à 1 mesure du clip
  });
  assert.equal(plan.refAudibleBar, 21, 'voix A en M21 (20 mesures de silence après M1)');
  assert.equal(plan.movLeadBars, 10, 'le clip B porte 10 mesures de silence avant sa voix');
  assert.equal(plan.targetStartBar, 11, 'le clip B recule de 10 mesures : sa VOIX tombe bien en M21');
});

test('ALC-468 — aucun son d’un côté : on le DIT au lieu d’inventer un calage', () => {
  const plan = planVoiceAlign({
    ref: { startBar: 5, durationBars: 8, peaks: [0, 0, 0, 0] },
    mov: { startBar: 1, durationBars: 8, peaks: trace(4, 0) },
  });
  assert.equal(plan.audible, false);
  assert.equal(plan.targetStartBar, 5, 'repli sur le bord du clip de référence');
  assert.equal(plan.refAudibleBar, 5);
});

// ── LA VUE : UN SEUL GESTE ─────────────────────────────────────────────────────────────────────
test('ALC-468 — un SEUL moyen de caler la voix B sur la voix A', () => {
  assert.ok(MODAL.includes('data-testid="sample-align-on-voice"'), 'le geste unique est présent');
  assert.ok(MODAL.includes('onclick={() => alignOnVoice()}'), 'et branché');
  for (const mort of ['sample-align-b-on-marker', 'sample-fit-b-in-window', 'alignVoiceBOnMarkerStart',
    'fitVoiceBInVoiceAWindow', 'sample-marker-place', 'markersOfLane']) {
    assert.ok(!MODAL.includes(mort), `le doublon a disparu : ${mort}`);
  }
});

test('ALC-468 — le geste calcule par la loi du plan, et annonce la mesure de la VOIX', () => {
  assert.ok(MODAL.includes('const plan = planVoiceAlign({'), 'la cible vient de la loi pure');
  assert.ok(MODAL.includes('placeClip(clip.id, lane, bestPlan.targetStartBar, `calage sur la voix ${refDeck}`, true);'), 'le placement passe par placeClip, en EXACT (ni aimant ni grille)');
  assert.ok(MODAL.includes('const target = exact'), 'placeClip sait poser au millième de mesure');
  assert.ok(MODAL.includes('sa voix tombe en M'), 'le compte rendu dit où tombe la VOIX');
  assert.ok(MODAL.includes('les silences d’entrée'), 'et pourquoi la mesure n’est pas celle du bord');
  assert.ok(MODAL.includes('aucune attaque détectée d’un côté'), 'le cas dégradé est annoncé, jamais silencieux');
});

test('ALC-468 — repères et aimant de la VOIX A pointent la même mesure que le calage', () => {
  assert.ok(MODAL.includes('out.push({ bar: audibleStartBarOf(c), kind: '), 'le repère DÉBUT suit la voix audible');
  assert.ok(MODAL.includes('label: `${c.deck} ${nom} (voix)`'), 'l’ancre d’aimant dit « (voix) » et non « (début) »');
  assert.ok(MODAL.includes('bar: audibleStartBarOf(c), label:'), 'et elle se pose sur la même mesure');
  assert.ok(MODAL.includes('const bords = sampleClipAnchors(clips.filter((c) => !estVoix(c))'), 'les voix sortent de la loi générique des bords');
});

test('ALC-468 — aucune analyse plus lourde qu’un affichage : les pics viennent du Canvas', () => {
  assert.ok(MODAL.includes('return clipWave(clip)?.peaks ?? [];'), 'les pics se lisent dans le même cache que le tracé');
  assert.ok(!MODAL.includes('audibleStartBarOf') || !/audibleStartBarOf[\s\S]{0,400}?getStemEnvelopes/.test(MODAL), 'aucun décodage audio déclenché par le calage');
});
