// ALC-352 : contrats de la passe « 03 • ORGUE » — surcouches qui ne recouvrent JAMAIS la barre de
// commandes, galvanomètres reliés au signal réel dès le montage, et entrée différée de B rattrapée
// sur l'horloge réelle de A (plus de flottement voix / accompagnement).
// Lancement : node --import ./tests/loader.mjs --test tests/orgueOverlayAndMeters.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const DECK_A = read('../src/lib/components/DeckA.svelte');
const DECK_B = read('../src/lib/components/DeckB.svelte');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');

test('ALC-352 — aucune surcouche du rouleau ne recouvre la barre de transport / zoom', () => {
  const css = ORGAN.slice(ORGAN.indexOf('<style>'));
  // ① La barre est dans un plan SUPÉRIEUR à la scène du rouleau.
  const rail = css.slice(css.indexOf('.vz-organ-rail {'), css.indexOf('.vz-organ-block {'));
  assert.ok(rail.includes('position: relative;') && rail.includes('z-index: 3;'), 'barre au-dessus (plan 3)');
  // ② La scène du rouleau est ISOLÉE : ses surcouches restent dans son contexte d'empilement.
  const stage = css.slice(css.indexOf('.vz-organ-stage {'), css.indexOf('.vz-organ-sep'));
  assert.ok(stage.includes('isolation: isolate;') && stage.includes('z-index: 0;'), 'scène isolée (plan 0)');
  assert.ok(stage.includes('overflow: hidden;') && stage.includes('min-height: 0;'), 'scène bornée : aucun débordement hors de la vue');
  // ③ Espace de respiration entre la barre et la scène.
  assert.ok(/\.vz-organ-stage \{[\s\S]*?padding: 0\.25rem 0\.5rem 0;/.test(css), 'respiration sous la barre');
  assert.ok(ORGAN.includes('<div class="vz-organ-stage">'), 'la scène est le conteneur réel du Rouleau');
  // ④ Le pied de vue ne peut pas être recouvert lui non plus.
  assert.ok(/\.vz-organ-foot \{[\s\S]*?position: relative;[\s\S]*?z-index: 3;/.test(css), 'pied de vue au-dessus');
  // ⑤ Le Rouleau est lui aussi un contexte d'empilement : ses surcouches (aide, génération,
  //    cartouche vide) ne peuvent pas « remonter » par-dessus la barre.
  // ALC-368 : la scène porte en plus la palette Venezia sombre et les deux dégradés de bord ; elle
  // reste un contexte d'empilement FERMÉ (`isolation: isolate`), donc ces surcouches ne peuvent pas
  // remonter au-dessus de la barre de transport, qui vit dans un plan supérieur.
  assert.ok(/\.vz-roll \{[\s\S]*?z-index: 0;[\s\S]*?isolation: isolate;[\s\S]*?row-gap: 2px;/.test(ROLL), 'Rouleau isolé et espacé');
  // ALC-368 : le dégradé de courbure est un pseudo-élément du CONTENEUR rouleau (`::after`, z-index 5),
  // borné à droite de la colonne d'en-tête — il ne peut donc pas recouvrir la barre de transport.
  assert.ok(/\.vz-reg-stack::after \{[\s\S]*?left: var\(--orgue-head-w\);[\s\S]*?z-index: 5;/.test(ROLL), 'dégradé de courbure du cylindre, borné au papier');
  assert.ok(/\.vz-roll-head \{[\s\S]*?padding-block: 2px;/.test(ROLL), 'ligne de section : respiration avant la règle');
});

test('ALC-352 — la liste d’aide est bornée à la place réellement disponible (jamais par-dessus la barre)', () => {
  assert.ok(ROLL.includes('max: Math.max(96, Math.round(window.innerHeight - top - 8)),'), 'hauteur maximale calculée sous le bouton');
  assert.ok(ROLL.includes('max-height:${helpPos.max}px'), 'hauteur maximale appliquée à la liste');
  assert.ok(ROLL.includes('position: fixed;'), 'la liste échappe au rognage du corps');
  assert.ok(/\.vz-roll-help-list \{[\s\S]*?overflow-y: auto;/.test(ROLL), 'contenu défilable si la place manque');
});

test('ALC-352 — les galvanomètres lisent le signal réel dès le montage, quel que soit le lanceur', () => {
  for (const [deck, id] of [['A', DECK_A], ['B', DECK_B]] as const) {
    // ① La boucle de mesure démarre au montage et ADOPTE le lecteur du store (lancement par la
    //    partition, le Beatgrid ou la façade : le même galvanomètre réagit).
    assert.ok(id.includes(`const p = player ?? mixerStore.getPlayer('${deck}');`), `platine ${deck} : adopte le lecteur du store`);
    assert.ok(id.includes(`meterRaf = requestAnimationFrame(readMeterFrame);`), `platine ${deck} : boucle de mesure`);
    const mount = id.slice(id.indexOf('onMount(() => {'));
    assert.ok(mount.includes('meterRaf = requestAnimationFrame(readMeterFrame);'), `platine ${deck} : mesure dès le montage`);
    // ② Le niveau vient du signal RÉEL post-fader (RMS + crête vraie + saturation), jamais simulé.
    assert.ok(id.includes(`mixerStore.setLevels('${deck}', rms, peak, clipped);`), `platine ${deck} : niveaux réels`);
    assert.ok(id.includes('const { rms, peak, clipped } = p.read();'), `platine ${deck} : lecture de l’analyseur`);
    // ③ Retombée PROPRE à l'arrêt : butée gauche et voyants éteints.
    assert.ok(id.includes('cancelAnimationFrame(meterRaf);'), `platine ${deck} : la mesure s’arrête au stop`);
    assert.ok(id.includes(`mixerStore.resetLevels('${deck}');`), `platine ${deck} : retour au repos`);
    assert.ok(id.includes('? Math.max(METER_REST_DB, mixerStore.rmsDb' + deck), `platine ${deck} : cible = niveau mesuré en lecture, butée sinon`);
  }
});

test('ALC-352 — l’entrée différée de B est rattrapée sur l’horloge de A, puis B démarre à cette position', () => {
  const launch = MIXER.slice(MIXER.indexOf('if (launch.delayBSec > 0) {'), MIXER.indexOf('await pa.play();', MIXER.indexOf('if (launch.delayBSec > 0) {')));
  assert.ok(launch.includes('const entryPos = entryCatchUpPosition({'), 'position d’entrée recalculée');
  assert.ok(launch.includes('positionNow: pa.position,'), 'sur l’horloge RÉELLE de A');
  assert.ok(launch.includes('maxLeadSec: launch.delayBSec + barSecA,'), 'correction bornée à l’attente + une mesure');
  assert.ok(launch.indexOf('pb.seek(entryPos);') > 0, 'B est repositionnée avant de démarrer');
  assert.ok(launch.indexOf('dB.elapsedSeconds = entryPos;') > 0, 'la platine et le lecteur restent d’accord');
  assert.ok(launch.indexOf("this.traceArrangement(\n            'launch:entrée-B'") > 0 || launch.includes("'launch:entrée-B'"), 'rattrapage tracé (mesurable)');
  // Aucun `setTimeout` ne peut plus démarrer B sans ce rattrapage : la séquence est linéaire.
  assert.ok(launch.indexOf('entryCatchUpPosition') < launch.indexOf("this.setTransport('B', 'playing');"), 'rattrapage AVANT le démarrage de B');
});
