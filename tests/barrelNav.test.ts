// ALC-205-4 / ALC-351 : tests `node --test` du Barillet Horloger à 7 crans (module pur `viewNav.ts`).
// Lancement :  node --import ./tests/loader.mjs --test tests/barrelNav.test.ts
// Le store (`mixer.svelte.ts`, runes + Tauri) n'est pas importable sous Node : on vérifie le
// CONTRAT exact du module pur (CENTER_MODULES ordonné + bouclage cyclique next/prev).
// Ordre officiel du carrousel : 01 CAMELOT → 02 LIBRAIRIE → 03 ORGUE → 04 BEATGRID → 05 STEMS IA → 06 RACK FX → 07 MIX LIVE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CENTER_MODULES,
  nextCenterModule,
  prevCenterModule,
  setCenterModule,
  moduleStepDelta,
} from '$lib/utils/viewNav';

test('ALC-351 : CENTER_MODULES contient exactement les 7 modules dans l ordre du Barillet', () => {
  assert.equal(CENTER_MODULES.length, 7, 'exactement 7 modules');
  assert.deepEqual(
    CENTER_MODULES.map((m) => m.id),
    ['camelot', 'library', 'organ', 'wave_studio', 'stems', 'fx_rack', 'live_mix'],
    'ordre exact 01..07'
  );
  assert.deepEqual(CENTER_MODULES.map((m) => m.index), ['01', '02', '03', '04', '05', '06', '07']);
  assert.equal(CENTER_MODULES[0].shortLabel, 'CAMELOT', '01 • CAMELOT');
  assert.equal(CENTER_MODULES[1].shortLabel, 'LIBRAIRIE', '02 • LIBRAIRIE');
  assert.equal(CENTER_MODULES[2].shortLabel, 'ORGUE', '03 • ORGUE');
  assert.equal(CENTER_MODULES[2].label, 'ORGUE DE BARBARIE');
  // ALC-480 : le crân 04 est WAVE STUDIO — le Beatgrid quitte la navigation visible.
  assert.equal(CENTER_MODULES[3].shortLabel, 'WAVE STUDIO', '04 • WAVE STUDIO');
  assert.equal(CENTER_MODULES[4].shortLabel, 'STEMS IA', '05 • STEMS IA');
  assert.equal(CENTER_MODULES[5].label, 'RACK FX', '06 • RACK FX');
  assert.equal(CENTER_MODULES[6].label, 'MIX LIVE', '07 • MIX LIVE');
});

test('ALC-351 : nextCenterModule avance cran par cran puis boucle 07 -> 01', () => {
  assert.equal(nextCenterModule('camelot'), 'library');
  assert.equal(nextCenterModule('library'), 'organ');
  assert.equal(nextCenterModule('organ'), 'wave_studio');
  assert.equal(nextCenterModule('wave_studio'), 'stems');
  assert.equal(nextCenterModule('stems'), 'fx_rack');
  assert.equal(nextCenterModule('fx_rack'), 'live_mix');
  assert.equal(nextCenterModule('live_mix'), 'camelot', '07 -> 01');
});

test('ALC-351 : prevCenterModule recule cran par cran puis boucle 01 -> 07', () => {
  assert.equal(prevCenterModule('camelot'), 'live_mix', '01 -> 07');
  assert.equal(prevCenterModule('live_mix'), 'fx_rack');
  assert.equal(prevCenterModule('fx_rack'), 'stems');
  assert.equal(prevCenterModule('stems'), 'wave_studio');
  assert.equal(prevCenterModule('wave_studio'), 'organ');
  assert.equal(prevCenterModule('organ'), 'library');
  assert.equal(prevCenterModule('library'), 'camelot');
});

test('ALC-205-4 : setCenterModule positionne la vue sur le module demande', () => {
  assert.equal(setCenterModule('wave_studio', 'organ'), 'organ');
  assert.equal(setCenterModule('camelot', 'live_mix'), 'live_mix');
});

test('ALC-206-3 : moduleStepDelta — pas adjacent +1/-1 + bouclage 07<->01', () => {
  assert.equal(moduleStepDelta('camelot', 'library'), 1);
  assert.equal(moduleStepDelta('library', 'camelot'), -1);
  assert.equal(moduleStepDelta('live_mix', 'camelot'), 1, '07 -> 01 : pas horaire +1');
  assert.equal(moduleStepDelta('camelot', 'live_mix'), -1, '01 -> 07 : pas anti-horaire -1');
});

test('ALC-206-3 : moduleStepDelta — ecart signe court pour un saut direct (rivet/raccourci)', () => {
  assert.equal(moduleStepDelta('camelot', 'organ'), 2, '01 -> 03 : +2 horaire');
  assert.equal(moduleStepDelta('organ', 'camelot'), -2, '03 -> 01 : -2 anti-horaire');
  // n = 7, borne courte = n >> 1 = 3 : +3 reste horaire, +4 bascule en -3.
  assert.equal(moduleStepDelta('camelot', 'wave_studio'), 3, '01 -> 04 : +3 (borne courte)');
  assert.equal(moduleStepDelta('camelot', 'stems'), -3, '01 -> 05 : 4 > 7/2 -> raccourci -3');
  assert.equal(moduleStepDelta('wave_studio', 'camelot'), -3, '04 -> 01 : -3 anti-horaire');
  assert.equal(moduleStepDelta('fx_rack', 'wave_studio'), -2, '06 -> 04 : -2');
});

test('ALC-206-3 : moduleStepDelta — hors Barillet (guide) renvoie 0', () => {
  assert.equal(moduleStepDelta('guide', 'camelot'), 0);
  assert.equal(moduleStepDelta('camelot', 'guide' as never), 0);
});
