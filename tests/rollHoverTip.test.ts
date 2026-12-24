// ALC-378 — INFOBULLE DE SURVOL du Rouleau : elle SUIT le curseur et annonce `M<n> · temps`.
// La mesure est lue par la MÊME loi que le clic (`orgueBarAtViewportX`) : l'infobulle ne peut pas
// annoncer autre chose que ce que le clic produira. Elle est décorative (aria-hidden) et ne sort
// jamais de l'axe (recalage de 10 px sur les bords).
// Lancement : node --import ./tests/loader.mjs --test tests/rollHoverTip.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { formatMixClock } from '$lib/utils/wavEncoder';
import { phraseClock } from '$lib/utils/phraseBreath';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte').replace(/\r\n/g, '\n');

test('ALC-378 : le survol lit la mesure par la loi du clic, pas par une seconde formule', () => {
  assert.match(ROLL, /import \{ formatMixClock \} from '\$lib\/utils\/wavEncoder'/);
  assert.match(ROLL, /function onAxisMove\(e: PointerEvent\)/);
  // même appel que le clic sur l'axe (orgueBarAtViewportX avec viewStartEff / pxPerBar / axis)
  assert.match(
    ROLL,
    /const bar = orgueBarAtViewportX\(xViewport\(e\), viewStartEff, pxPerBar, axis\);/
  );
  // la mesure est bornée à l'axe, jamais 0 ni au-delà de la dernière mesure
  assert.match(ROLL, /hoverBar = Math\.max\(1, Math\.min\(axis, Math\.round\(bar\)\)\);/);
});

test('ALC-378 : le temps vient du BPM réel du rouleau et du formateur partagé', () => {
  // ALC-424 : la mesure, l'horloge et le rôle viennent de la loi partagée de la couche « Phrase &
  // Souffle », alimentée par le `barSeconds` RÉEL du rouleau — la vue ne calcule plus rien.
  assert.match(ROLL, /secondsPerBar: mixerStore\.rollClock\?\.barSeconds \?\? 2\.5/);
  assert.match(ROLL, /phraseTooltip\(\{/);
  assert.match(ROLL, /zone: phraseZoneAt\(phraseLayer\.zones, hoverBar\)/);
  assert.match(ROLL, /import \{ formatMixClock \} from '\$lib\/utils\/wavEncoder'/);
  // Le formateur est bien celui du projet (MM:SS, puis HH:MM:SS), réutilisé par la loi de la couche.
  assert.equal(phraseClock(1, 2.5), '00:00');
  assert.equal(phraseClock(9, 2.5), '00:20');
  // le formateur est bien celui du projet (MM:SS, puis HH:MM:SS)
  assert.equal(formatMixClock(0), '00:00');
  assert.equal(formatMixClock(79.4), '01:19');
  assert.equal(formatMixClock(3671), '01:01:11');
});

test('ALC-378 : l’infobulle suit le curseur, ne sort pas de l’axe et reste décorative', () => {
  // suivi horizontal borné à 10 px des bords (une infobulle centrée ne doit pas être coupée)
  assert.match(
    ROLL,
    /hoverX = Math\.max\(10, Math\.min\(el\.clientWidth - 10, e\.clientX - el\.getBoundingClientRect\(\)\.left\)\);/
  );
  // rendu conditionnel, positionné par `left`, et jamais annoncé aux lecteurs d'écran
  assert.match(ROLL, /\{#if hoverBar !== null\}\n\s*<span class="vz-roll-tip" data-testid="organ-hover-tip" style="left:\{hoverX\}px;" aria-hidden="true">/);
  // l'axe porte un rôle explicite : pas de zone « interactive » fantôme
  assert.match(ROLL, /class="vz-roll-axis"\n\s*bind:this=\{axisRef\}\n\s*role="presentation"/);
  assert.match(ROLL, /onpointerleave=\{\(\) => \(hoverBar = null\)\}/);
  // style : laiton sur cuir, `pointer-events: none` (l'infobulle ne vole pas le clic)
  const tip = ROLL.slice(ROLL.indexOf('.vz-roll-tip {'), ROLL.indexOf('.vz-roll-axis {'));
  assert.ok(tip.includes('pointer-events: none;'), 'l’infobulle ne doit pas intercepter le clic');
  assert.ok(tip.includes('color: #c9a24a;'), 'laiton sur cuir (charte Venezia)');
  assert.ok(tip.includes('white-space: nowrap;'), 'jamais de retour à la ligne dans une infobulle');
});
