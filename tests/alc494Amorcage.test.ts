// ALC-494 — L'atelier s'ouvre à « 0 clips · 1 mesures » avec deux platines chargées.
//
// L'état vide était un cul-de-sac : `amorce()` ne lit que `mixerStore.activeArrangementScore`, donc
// tant qu'aucune partition n'a été appliquée, l'atelier n'a AUCUN clip — et sans clip, ni coupe, ni
// rognage, ni APPLIQUER. Charger deux platines ne changeait rien : la vue de lecture les connaît,
// l'atelier non.
//
// La réponse n'est pas de remplir l'atelier tout seul (un état vide reste légitime, et une trame
// inventée en silence serait pire que le vide) : c'est une ACTION explicite, `AMORCER UN MONTAGE`,
// qui demande la trame à la loi pure `amorceMontage`.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc494Amorcage.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  compileClipsToArrangementScore, serializeArrangementScore, type SampleClip,
} from '$lib/audio/stemMix';
import { amorceMontage, AMORCE_REGISTRES, montageBars } from '$lib/utils/clipEdit';
import { clipWindowsFromScore } from '$lib/utils/diagnostic';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');

const A = { deck: 'A' as const, durationSeconds: 240, bpm: 120, label: 'Titre A' };
const B = { deck: 'B' as const, durationSeconds: 180, bpm: 120, label: 'Titre B' };

test('ALC-494 — amorcerMonde : deux platines chargées → une trame A/B, un clip par registre', () => {
  const trame = amorceMontage([A, B]);
  assert.equal(trame.length, 8, '2 platines × 4 registres');
  assert.deepEqual(
    [...new Set(trame.map((c) => c.stem))].sort(),
    ['bass', 'drums', 'other', 'vocals'],
    'les quatre registres de l’atelier',
  );
  assert.equal(trame.filter((c) => c.deck === 'A').length, 4, '4 clips sur la platine A');
  assert.equal(trame.filter((c) => c.deck === 'B').length, 4, '4 clips sur la platine B');
  // Tout est posé à la mesure 1, sources à la mesure 1, aucun mute, aucun gain inventé.
  for (const c of trame) {
    assert.equal(c.targetStartBar, 1, 'la trame commence à la mesure 1');
    assert.equal(c.sourceStartBar, 1, 'et lit la source depuis son début');
    assert.equal(c.muted, false, 'rien n’est muet par défaut');
    assert.equal(c.gain, 0, 'aucun gain inventé');
    assert.equal(c.fadeInMs, 0, 'aucun fondu inventé');
    assert.equal(c.fadeOutMs, 0, 'aucun fondu inventé');
    assert.ok(c.durationBars > 0, 'une durée réelle');
  }
  assert.equal(trame[0].id, 'amorce-A-vocals', 'identifiant déterministe');
  // 240 s à 120 BPM = 120 mesures ; 180 s = 90 mesures. La portée suit la plus longue.
  assert.equal(trame.find((c) => c.deck === 'A')!.durationBars, 120, '240 s × 120 BPM / 60 / 4');
  assert.equal(trame.find((c) => c.deck === 'B')!.durationBars, 90, '180 s × 120 BPM / 60 / 4');
  // Convention du projet (`montageBars` = borne de fin EXCLUSIVE, la même que le relevé « M1→M17 »
  // pour un clip de 16 mesures) : 120 mesures de clip → portée 121.
  assert.equal(montageBars(trame), 121, 'la portée suit la platine la plus longue (fin exclusive)');
});

test('ALC-494 — une platine vide ne produit AUCUN clip : rien n’est inventé', () => {
  const vide = { deck: 'B' as const, durationSeconds: 0, bpm: 120, label: 'Titre B' };
  const trame = amorceMontage([A, vide]);
  assert.equal(trame.length, 4, 'seule la platine A produite');
  assert.equal(trame.every((c) => c.deck === 'A'), true, 'aucun clip sur la platine vide');

  // Durée non finie : ignorée aussi.
  assert.equal(amorceMontage([{ ...A, durationSeconds: Number.NaN }]).length, 0, 'NaN → aucun clip');
  // Aucune platine : l'atelier reste vide, et le dit.
  assert.deepEqual(amorceMontage([]), [], 'aucune platine → aucune trame');
});

test('ALC-494 — les bornes du projet sont respectées, jamais dépassées', () => {
  // Un morceau de 10 h à 120 BPM ferait 30 000 mesures : la loi borne à `EDIT_LIMITS.maxBars`.
  const enorm = amorceMontage([{ ...A, durationSeconds: 36000 }]);
  assert.ok(enorm.length > 0, 'la trame existe');
  assert.ok(enorm.every((c) => c.durationBars <= 1024), 'durée bornée par les limites du projet');
  // Un BPM absent retombe sur 120, sans NaN ni division par zéro.
  const sansBpm = amorceMontage([{ ...A, bpm: 0 }]);
  assert.equal(sansBpm.find((c) => c.deck === 'A')!.durationBars, 120, 'BPM 0 → repli 120');
  assert.equal(sansBpm.some((c) => !Number.isFinite(c.durationBars)), false, 'aucune valeur non finie');
});

test('ALC-494 — de 0 clip à une partition APPLIQUÉE : clipWindows.actives > 0', () => {
  // 1. On part de l'état vide : aucun clip, aucune partition.
  const zero: SampleClip[] = [];
  assert.equal(zero.length, 0);

  // 2. AMORCER UN MONTAGE : la loi construit la trame.
  const trame = amorceMontage([A, B]);
  assert.equal(trame.length, 8);

  // 3. APPLIQUER : l'atelier compile la trame, comme le fait `appliquer()`.
  const score = compileClipsToArrangementScore(trame, { masterBpm: 120 });
  assert.ok(score, 'la partition est compilée');

  // 4. La partition est sérialisable : c'est ce que l'atelier écrit dans le moteur.
  const texte = serializeArrangementScore(score);
  assert.ok(texte.length > 0, 'la partition se sérialise');
  assert.doesNotThrow(() => JSON.parse(texte), 'et se relit');

  // 5. Le diagnostic lit la MÊME source que l'éditeur : les fenêtres sont là.
  const fenetres = clipWindowsFromScore(score);
  const actives = fenetres.filter((f) => !f.muted && !f.silentLane);
  const muettes = fenetres.filter((f) => f.muted);
  assert.ok(actives.length > 0, 'clipWindows.actives > 0 après amorçage puis APPLIQUER');
  assert.equal(actives.length, 8, 'les 8 clips de la trame sont actifs');
  assert.equal(muettes.length, 0, 'aucun clip muet dans une trame amorcée');
});

test('ALC-494 — l’atelier propose l’action, il ne se remplit pas tout seul', () => {
  // L'action est là, avec son libellé explicite et son garde-fou.
  assert.ok(ATELIER.includes('testid="workshop-seed"'), 'la touche AMORCER UN MONTAGE existe');
  assert.ok(ATELIER.includes('AMORCER UN MONTAGE'), 'son libellé est explicite');
  assert.ok(ATELIER.includes('onclick={amorcer}'), 'elle appelle la loi, pas un effet de bord');
  assert.ok(ATELIER.includes('import') && ATELIER.includes('amorceMontage'), 'la loi est importée');
  // Elle vit DANS l'état vide : on ne la voit que là où elle a un sens.
  const vide = ATELIER.slice(ATELIER.indexOf('data-testid="workshop-empty"'));
  assert.ok(vide.includes('workshop-seed'), 'la touche est dans l’état vide');
  assert.ok(vide.includes('workshop-seed-hint'), 'avec sa ligne d’information');
  // L'ouverture ne déclenche JAMAIS d'amorçage : `amorce()` lit la partition appliquée, rien d'autre.
  const amorce = ATELIER.slice(ATELIER.indexOf('function amorce()'), ATELIER.indexOf('let historique'));
  assert.ok(amorce.includes('activeArrangementScore'), 'amorce() lit la partition appliquée');
  assert.equal(amorce.includes('amorceMontage'), false, 'et n’en invente pas');
  // Un garde-fou dit ce qui se passe sans platine chargée.
  assert.ok(ATELIER.includes('aucune platine chargée'), 'le cas « aucune platine » est dit à l’écran');
  // Le compteur « 0 clips · 1 mesures » lit la pile de l'historique : poser la trame le fait bouger.
  assert.ok(ATELIER.includes('{clips.length} clips · {portee} mesures'), 'le compteur lit le montage');
  assert.ok(ATELIER.includes('geste(trame,'), 'et la trame entre dans la pile undo/redo par geste()');
});

test('ALC-494 — la trame n’est pas un montage hermétique : la cohérence des registres est préservée', () => {
  const trame = amorceMontage([A]);
  // Chaque clip porte un libellé lisible, dérivé du titre de la platine.
  for (const r of AMORCE_REGISTRES) {
    const c = trame.find((x) => x.stem === r.key);
    assert.ok(c, `le registre ${r.key} est couvert`);
    assert.ok(c!.label.includes('Titre A'), 'le libellé nomme la platine');
    assert.ok(c!.label.includes(r.label), 'et le registre');
  }
});
