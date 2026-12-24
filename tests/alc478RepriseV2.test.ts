// ALC-478 — CAHIER DES CHARGES v2 : 4e outil MUET, badge STRETCH verrouillé, 3 fixtures BPM,
// et parité relevé / moteur (driftPct).
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc478RepriseV2.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tempoVerdict } from '$lib/utils/tempo';
import { measureLabel } from '$lib/utils/editorPlaylist';
import { buildDiagnosticObject } from '$lib/utils/diagnostic';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');

// ─── Lot 1 : architecture d'écran ───────────────────────────────────────────────────────────────
test('ALC-478 — le 4e outil MUET est rétabli : exclusif, clavier 4, clic = bascule réversible', () => {
  assert.ok(MODAL.includes("let playlistTool = $state<'fleche' | 'ciseau' | 'cloner' | 'muet'>('fleche');"));
  assert.ok(MODAL.includes("data-testid=\"sample-tool-mute\""), 'le bouton MUET est dans la boîte à outils');
  assert.match(MODAL, /'4': 'muet',/, 'raccourci clavier 4');
  const fn = MODAL.slice(MODAL.indexOf('function clipPointerAction'), MODAL.indexOf('function clipPointerAction') + 800);
  assert.ok(fn.includes("if (mode === 'muet') {"), 'un clic en mode MUET agit');
  assert.ok(fn.includes('toggleMute(clip);'), 'et il BASCULE le mute (réversible, snapshot) — il ne supprime rien');
  assert.ok(MODAL.includes("Outil MUET : un clic sur un clip bascule son mute"), 'l’état est dit au changement d’outil');
});

test('ALC-478 — badge STRETCH 🔒 : un badge verrouillé dans la barre 1, pas une commande déguisée', () => {
  assert.ok(MODAL.includes('data-testid="sample-stretch-badge"'));
  const badge = MODAL.slice(MODAL.indexOf('data-testid="sample-stretch-badge"') - 400, MODAL.indexOf('data-testid="sample-stretch-badge"') + 200);
  assert.ok(badge.includes('<span') && badge.includes('role="img"'), 'sémantique de badge, pas de bouton');
  assert.ok(!badge.includes('<button'), 'aucun bouton dans le voisinage immédiat du badge');
  assert.ok(badge.includes('aria-label="Stretch verrouillé'), 'nom accessible');
  assert.ok(MODAL.includes('.estretch {'), 'style dédié (or #edbf7a)');
});

test('ALC-478 — ÷2 / ×2 restent bornés 40…300 BPM', () => {
  assert.ok(MODAL.includes('40 … 300 BPM'), 'le message de refus nomme les bornes');
  assert.ok(MODAL.includes('data-testid="sample-half-tempo"') && MODAL.includes('data-testid="sample-double-tempo"'));
});

// ─── Lot 3 / Lot 4 : 3 fixtures BPM ─────────────────────────────────────────────────────────────
test('ALC-478 fixture 1 — même tempo : JOUABLE, aucune action', () => {
  const v = tempoVerdict({ bpmA: 120, bpmB: 120 });
  assert.equal(v.ratio, '1:1');
  assert.equal(v.playable, true);
  assert.match(v.label, /MÊME TEMPO · JOUABLE/);
  assert.ok(Math.abs(v.targetDeltaPct) < 0.001);
});

test('ALC-478 fixture 2 — octave : ×2 et ÷2 sont des rapports JOUABLES', () => {
  const haut = tempoVerdict({ bpmA: 120, bpmB: 240 });
  assert.equal(haut.ratio, '2:1');
  assert.equal(haut.playable, true);
  assert.match(haut.label, /RATIO 2:1 · JOUABLE/);
  const bas = tempoVerdict({ bpmA: 120, bpmB: 60 });
  assert.equal(bas.ratio, '1:2');
  assert.equal(bas.playable, true);
  assert.match(bas.label, /RATIO 1:2 · JOUABLE/);
});

test('ALC-478 fixture 3 — écart fort 81,7 ↔ 139,1 : décision chiffrée, aucun ratio affirmé', () => {
  const v = tempoVerdict({ bpmA: 81.7, bpmB: 139.1 });
  assert.equal(v.ratio, '3:2', 'la meilleure relation reste 3:2 dans les données');
  assert.equal(v.playable, false, '13,5 % d’écart : hors tolérance de 3 %');
  // ALC-493 : pas de ratio affirmé hors tolérance — le libellé dit l'absence et la mesure réelle.
  assert.match(v.label, /AUCUN RAPPORT · 81,7 ↔ 139,1 · STRETCH ~\d+ % OU MESURES/);
  assert.match(v.detail, /meilleure relation reste 3:2/);
  assert.ok(Math.abs(v.targetDeltaPct - -11.7) < 0.5, `cible ${v.targetBpm} BPM sur B`);
});

// ─── Lot 4 : relevé — driftPct nul quand tout est cohérent, retour M01.1 après l'arrêt ──────────
test('ALC-478 — driftPct = 0 quand la vitesse jouée suit la vitesse demandée', () => {
  const o = buildDiagnosticObject({
    masterBpm: 82,
    partitionMasterBpm: null,
    effectiveBpmA: 82,
    effectiveBpmB: 139.1,
    ratioLabel: 'RATIO 3:2 · ÷2/×2 OU STRETCH ~12 %',
    transport: 'stopped',
    counter: { bar: 1, measure: 'M01.1', elapsedSeconds: 0 },
    clipWindows: [],
    decks: {
      A: { baseBpm: 122.4, pitchPercent: -33, rate: 0.67 },
      B: { baseBpm: 122.4, pitchPercent: 13.6, rate: 1.136 },
    },
  });
  assert.equal(o.counter.measure, 'M01.1', 'après ARRÊT, le compteur est revenu sur M01.1');
  assert.equal(o.counter.elapsedSeconds, 0);
  assert.equal(o.counter.transport, 'stopped');
  assert.ok(Math.abs(o.driftPct!.A) < 0.6, `drift A = ${o.driftPct!.A}`);
  assert.ok(Math.abs(o.driftPct!.B) < 0.6, `drift B = ${o.driftPct!.B}`);
});

test('ALC-478 — le retour M01.1 existe côté loi et côté store', () => {
  assert.equal(measureLabel(1), 'M01.1');
  assert.equal(measureLabel(0.2), 'M01.1', 'aucune mesure zéro');
  assert.ok(lire('src/lib/stores/mixer.svelte.ts').includes('stopMashupToZero()'));
});
