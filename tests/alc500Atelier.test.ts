// ALC-500 — Réactivité et ergonomie de l'atelier, alignées sur un workflow de type FL Studio.
//
// Quatre décisions, chacune dans une loi pure rejouable sous Node :
//   · QUAND une platine est-elle vraiment sans stems (et non « pas encore vérifiée ») ;
//   · OÙ tombe une coupe quand la lame est magnétique ;
//   · COMMENT le zoom garde sous le curseur la mesure qu'il désignait ;
//   · un menu ASSISTANTS IA en `position: fixed`, hors de l'overflow de l'atelier.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc500Atelier.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { etatStemsDe, aimanterBarre, fenetreApresZoom } from '$lib/utils/atelier';
import { amorceMontage } from '$lib/utils/clipEdit';
import { compileClipsToArrangementScore } from '$lib/audio/stemMix';
import { clipWindowsFromScore, buildDiagnosticObject } from '$lib/utils/diagnostic';
import { measureLabel } from '$lib/utils/editorPlaylist';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');

test('ALC-500 — les stems se réconcilient AVANT de crier à l’absence', () => {
  // Absence réelle : piste chargée, aucun stem, rien en cours.
  assert.equal(etatStemsDe({ filePath: '/a.wav', stems: null, stemsStatus: 'idle' }), 'absent');
  // Séparation en cours : ce n'est PAS une absence — le repli .eflat serait prématuré.
  assert.equal(etatStemsDe({ filePath: '/a.wav', stems: null, stemsStatus: 'separating' }), 'en_cours');
  // Échec : là, le repli est mérité — mais il le dit comme un échec.
  assert.equal(etatStemsDe({ filePath: '/a.wav', stems: null, stemsStatus: 'error' }), 'erreur');
  // Stems présents : rien à signaler.
  assert.equal(etatStemsDe({ filePath: '/a.wav', stems: { vocals: 'v.wav' }, stemsStatus: 'ready' }), 'prets');
  // Statut « ready » sans chemins : on ne conclut pas à l'absence non plus.
  assert.equal(etatStemsDe({ filePath: '/a.wav', stems: null, stemsStatus: 'ready' }), 'prets');
  // Aucune piste : rien à dire.
  assert.equal(etatStemsDe({ filePath: null, stems: null, stemsStatus: 'idle' }), 'vide');
});

test('ALC-500 — l’atelier n’affiche le repli .eflat que sur absence RÉELLE', () => {
  assert.ok(ATELIER.includes("etatStemsDe(deckDe(d)) === 'absent' || etatStemsDe(deckDe(d)) === 'erreur'"), 'la condition passe par la loi');
  assert.equal(ATELIER.includes('deckDe(d).filePath && !deckDe(d).stems'), false, 'plus de test nu filePath && !stems');
  assert.ok(ATELIER.includes("etatStemsDe(deckDe(d)) === 'en_cours'"), 'l’attente est distinguée de l’absence');
  assert.ok(ATELIER.includes('workshop-stems-pending-'), 'et elle a son message');
  assert.ok(ATELIER.includes('séparation en échec — repli .eflat assumé'), 'l’échec se dit comme un échec');
});

test('ALC-500 — la lame magnétique cale la coupe sur la grille de l’aimant', () => {
  // OFF : rien ne bouge — l'aimant n'est jamais une contrainte cachée.
  assert.equal(aimanterBarre(3.37, 'OFF'), 3.37);
  // 1/4 : quart de mesure.
  assert.equal(aimanterBarre(3.37, '1/4'), 3.25);
  assert.equal(aimanterBarre(3.13, '1/4'), 3.25);
  // 1/2 : demi-mesure.
  assert.equal(aimanterBarre(3.37, '1/2'), 3.5);
  // 1 MES : la mesure entière.
  assert.equal(aimanterBarre(3.37, '1 MES'), 3);
  assert.equal(aimanterBarre(3.6, '1 MES'), 4);
  // 4 MES : la phrase entière.
  assert.equal(aimanterBarre(5.1, '4 MES'), 4);
  assert.equal(aimanterBarre(6.5, '4 MES'), 8);
  // Jamais sous la mesure 1, jamais NaN.
  assert.equal(aimanterBarre(0.1, '1 MES'), 1);
  assert.equal(aimanterBarre(Number.NaN, '1 MES'), 1);
});

test('ALC-500 — la coupe rapide `C` frappe sous le curseur, aimantée', () => {
  assert.ok(ATELIER.includes("e.key === 'c' || e.key === 'C'"), 'la touche C est câblée');
  assert.ok(ATELIER.includes('onmouseenter={() => (survol = { deck: d, bar })}'), 'la case sous le curseur est mémorisée');
  assert.ok(ATELIER.includes('const barre = aimanterBarre(survol.bar, aimant);'), 'la coupe passe par la lame magnétique');
  assert.ok(ATELIER.includes('COUPE 4-stems en M${barre} (lame ${aimant})'), 'et elle dit où elle a coupé');
  // Sans survol : on le dit, on ne coupe pas au hasard.
  assert.ok(ATELIER.includes('COUPE RAPIDE — survolez une mesure'), 'aucune coupe sans curseur');
  // La coupe ne peut venir que du survol : aucun autre chemin ne coupe en C.
  const blocC = ATELIER.slice(ATELIER.indexOf("e.key === 'c'"), ATELIER.indexOf("e.key === 'c'") + 600);
  assert.ok(blocC.includes('survol.bar'), 'le survol est la cible de la coupe');
});

test('ALC-500 — le zoom `Ctrl + Molette` reste centré sur le curseur', () => {
  // Fenêtre 16 mesures à partir de M1, curseur sur M5 : resserrer doit garder M5 sous le pointeur.
  const z = fenetreApresZoom(1, 16, 166, 5, -4);
  assert.equal(z.fenetre, 12, 'quatre mesures de moins (delta négatif)');
  assert.ok(z.debut <= 5 && 5 <= z.debut + z.fenetre, 'M5 reste dans la fenêtre');
  // Le bord gauche est borné à 1, le bord droit à la portée.
  const gauche = fenetreApresZoom(1, 16, 166, 1, -8);
  assert.equal(gauche.debut, 1, 'jamais avant M1');
  const droite = fenetreApresZoom(150, 16, 166, 166, 4);
  assert.ok(droite.debut + droite.fenetre - 1 <= 166, 'jamais après la portée');
  // Jamais moins de 4 mesures visibles.
  const mini = fenetreApresZoom(1, 4, 166, 2, -4);
  assert.equal(mini.fenetre, 4, 'plancher de 4 mesures');
  // Molette vers le bas (delta > 0) : la fenêtre s'ÉLARGIT.
  assert.equal(fenetreApresZoom(1, 8, 166, 4, 4).fenetre, 12, 'delta positif élargit');
  // Delta nul : aucune dérive.
  assert.deepEqual(fenetreApresZoom(10, 32, 166, 20, 0), { debut: 10, fenetre: 32 });
  // L'atelier câble la loi sur la molette avec Ctrl.
  assert.ok(ATELIER.includes('if (!e.ctrlKey) return;'), 'Ctrl est exigé');
  assert.ok(ATELIER.includes('fenetreApresZoom(debut, fenetre, Math.max(4, portee), barre, delta)'), 'la loi est appelée');
  assert.ok(ATELIER.includes('onwheel={molette}'), 'la molette est écoutée sur le corps du montage');
});

test('ALC-500 — le menu ASSISTANTS IA est en position: fixed, hors de l’overflow', () => {
  assert.ok(ATELIER.includes('testid="workshop-assistants"'), 'la touche du menu existe');
  assert.ok(ATELIER.includes('data-testid="workshop-assistants-panel"'), 'le panneau aussi');
  assert.ok(ATELIER.includes('role="menu"'), 'il est annoncé comme un menu');
  assert.ok(ATELIER.includes('class="fixed right-3 top-[78px] z-[60]'), 'il est FIXE : il ne peut pas être rogné');
  assert.ok(ATELIER.includes('aria-label="Assistants IA"'), 'avec son nom accessible');
  // Il est fermé par défaut, et ÉCHAP le referme avant de fermer l'atelier.
  assert.ok(ATELIER.includes('let assistants = $state(false);'), 'fermé par défaut');
  assert.ok(ATELIER.includes('if (assistants) { assistants = false; return; }'), 'ÉCHAP referme le menu d’abord');
  // Ses entrées sont des `menuitem`.
  assert.equal((ATELIER.match(/role="menuitem"/g) ?? []).length, 4, 'quatre entrées de menu');
});

test('ALC-500 — la boucle APPLIQUER → { } reste intacte après ces ajouts', () => {
  const trame = amorceMontage([
    { deck: 'A', durationSeconds: 240, bpm: 107.3, label: 'A' },
    { deck: 'B', durationSeconds: 240, bpm: 96.2, label: 'B', registres: ['vocals', 'drums', 'bass', 'other'] as const },
  ]);
  const score = compileClipsToArrangementScore(trame, { masterBpm: 107.3 });
  const payload = buildDiagnosticObject({
    masterBpm: 107.3, partitionMasterBpm: score.masterBpm ?? null,
    effectiveBpmA: 107.3, effectiveBpmB: 96.2, ratioLabel: '—',
    transport: 'stopped',
    counter: { bar: 1, measure: measureLabel(1), elapsedSeconds: 0 },
    clipWindows: clipWindowsFromScore(score),
    decks: {
      A: { baseBpm: 107.3, pitchPercent: 0, rate: 1 },
      B: { baseBpm: 96.2, pitchPercent: 0, rate: 1, stemsRate: 1 },
    },
  });
  assert.equal(payload.partitionState, 'appliquée');
  assert.equal(payload.clipWindows.actives, 8);
  assert.equal(payload.counter.measure, 'M01.1');
  assert.deepEqual(payload.driftPct, { A: 0, B: 0 });
});
