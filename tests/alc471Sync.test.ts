// ALC-471 — « CE QU'ON ENTEND N'EST PAS CE QU'ON VOIT » : l'incident du 22 déc. 09h04.
//
// Mesuré sur la capture (30 s, 2536×1396) : l'audio démarre à 2,0 s et sa pulsation est à 0,490 s —
// soit 122,4 BPM, très régulière (écarts 0,49/0,495 sur 25 attaques). L'interface, elle, affichait
// `M05.2 • 00:13` : 12,5 s de lecture pour 4,25 mesures = 2,93 s par mesure, soit 82 BPM.
// Rapport : 122,4 / 82 = 1,4935 → **exactement 3:2**.
//
// Trois causes, toutes vérifiées dans le code, toutes corrigées ici :
//  ① la garde de télémétrie rejetait un ratio ×1,5 (elle n'acceptait que 1 ±8 %, ×2, ÷2) : la mesure
//     des drums (122,4) était jetée au profit d'une référence d'étiquette (81,7) ;
//  ② la tête de lecture venait d'un compteur `setInterval` d'une seconde, sans rapport avec le son ;
//  ③ `Player.position` omettait le facteur de vitesse en mode stems (latent dès qu'une platine a du pitch).
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc471Sync.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  isTempoRatioConflict,
  isStemsTelemetryBpmAcceptable,
  tempoConflictLabel,
  resolveStemsTelemetryBpm,
} from '$lib/audio/stemMix';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const PLAYER = lire('src/lib/audio/player.ts');
const STORE = lire('src/lib/stores/mixer.svelte.ts');

// ── ① LA GARDE NE JETTE PLUS UNE MESURE SOUS PRÉTEXTE QU'ELLE EST « NON BINAIRE » ────────────────
test('ALC-471 — le rapport mesuré sur la capture (122,4 / 81,7) est reconnu comme 3:2', () => {
  const ratio = 122.4 / 81.7;
  assert.ok(Math.abs(ratio - 1.4986) < 0.001, `ratio ${ratio}`);
  assert.equal(isTempoRatioConflict(ratio), true, '×1,5 est un ratio MUSICAL, pas un cache biaisé');
  assert.equal(tempoConflictLabel(ratio), '3:2 (×1,5)');
  assert.equal(isTempoRatioConflict(1 / 1.5), true, 'le ÷1,5 aussi');
  assert.equal(tempoConflictLabel(0.6672), '2:3 (÷1,5)');
});

test('ALC-471 — un « à peu près 1,5 » n’est pas un 3:2 : la tolérance est serrée', () => {
  assert.equal(isTempoRatioConflict(1.4), false);
  assert.equal(isTempoRatioConflict(1.6), false);
  assert.equal(isTempoRatioConflict(1.25), false, 'le biais ×5/4 des vieux caches reste un biais');
  assert.equal(isTempoRatioConflict(0.8), false);
});

test('ALC-471 — la mesure des drums est désormais ACCEPTÉE face à une référence 3:2 plus basse', () => {
  assert.equal(isStemsTelemetryBpmAcceptable(122.4, 81.7), true);
  assert.equal(isStemsTelemetryBpmAcceptable(163.4, 130.3), false, 'le biais ×1,25 reste REJETÉ (garde d’origine)');
  assert.equal(isStemsTelemetryBpmAcceptable(104.2, 130.3), false, 'le biais ×0,8 aussi');
});

test('ALC-471 — la mesure n’est adoptée qu’APRÈS confirmation, et le conflit reste lisible', () => {
  const premier = resolveStemsTelemetryBpm(122.4, 81.7);
  assert.equal(premier.bpm, null, 'aucune écriture avant le recalcul de contrôle');
  assert.equal(premier.recompute, true);
  assert.deepEqual(premier.conflict, { ratio: 1.4982, measured: 122.4, reference: 81.7, label: '3:2 (×1,5)' });
  const confirme = resolveStemsTelemetryBpm(122.4, 81.7, { afterRecompute: true });
  assert.equal(confirme.bpm, 122.4, 'la grille se recale sur ce qui SONNE');
  assert.equal(confirme.conflict?.label, '3:2 (×1,5)', 'et l’interface peut le DIRE');
});

test('ALC-471 — le store conserve le conflit sur la platine, pour que l’interface l’annonce', () => {
  assert.match(STORE, /tempoConflict: \{ ratio: number; measured: number; reference: number; label: string \} \| null;/, 'champ d’état du conflit');
  assert.match(STORE, /deck\.tempoConflict = decided\.conflict;/, 'écrit depuis la décision de télémétrie');
  assert.match(STORE, /\{ afterRecompute: true \}/, 'le second passage est bien celui de la confirmation');
});

// ── ② LA TÊTE DE LECTURE LIT L'HORLOGE AUDIO ────────────────────────────────────────────────────
test('ALC-471 — la tête ne vient plus d’un compteur d’une seconde', () => {
  assert.ok(MODAL.includes('const positionAudio = mixerStore.deckA.elapsedSeconds > 0'), 'position du MOTEUR d’abord');
  assert.ok(MODAL.includes('? mixerStore.deckA.elapsedSeconds'), 'temps fichier du moteur');
  assert.ok(MODAL.includes(': mixerStore.globalMixElapsedSeconds;'), 'l’ancien compteur ne reste que comme repli');
  assert.match(MODAL, /return playheadBarFromElapsed\(positionAudio, arrangementBarSeconds\(bpmSonne\)\);/, 'même horloge, même tempo que l’audio');
});

test('ALC-471 — la mesure se déduit du tempo qui SONNE, le montage restant le repli', () => {
  assert.match(MODAL, /const bpmSonne = mixerStore\.effectiveBpmA > 0/, 'tempo effectif de la platine A');
  assert.match(MODAL, /mixerStore\.activeArrangementScore\?\.masterBpm \?\? seqBpm/, 'repli sur le montage');
});

test('ALC-471 — le recalage se DIT dans l’éditeur, et il est acquittable', () => {
  assert.ok(MODAL.includes("testid: 'tempo-recalibration-ack'"), 'bandeau de recalage');
  assert.ok(MODAL.includes('Tempo recalé sur ce qui sonne'), 'titre explicite');
  assert.ok(MODAL.includes('ce que vous voyez est ce que vous entendez'), 'la conséquence est écrite');
  assert.ok(MODAL.includes("testid: 'tempo-recalibration-ack'"), 'acquittement (bandeau unique ALC-479)');
  assert.ok(MODAL.includes('role="status"'), 'annoncé aux lecteurs d’écran');
  assert.match(MODAL, /const tempoConflict = \$derived\(mixerStore\.deckA\.tempoConflict \?\? mixerStore\.deckB\.tempoConflict \?\? null\)/, 'lu sur les deux platines');
});

// ── ③ LA POSITION AUDIO TIENT COMPTE DU FACTEUR DE VITESSE ──────────────────────────────────────
test('ALC-471 — la position des stems applique le facteur de vitesse', () => {
  assert.match(PLAYER, /private stemStartRate = 1;/, 'le facteur est mémorisé au démarrage');
  assert.match(PLAYER, /this\.stemStartRate = rate > 0 \? rate : 1;/, 'posé depuis la vitesse réellement appliquée');
  assert.match(
    PLAYER,
    /\* this\.stemStartRate;/,
    'et multiplié dans la position — sans lui, la tête avance à 1× pendant que l’audio avance à rate×'
  );
  assert.match(PLAYER, /this\.stemStartRate = 1;[\s\S]{0,60}?\}/, 'remis à 1 quand les stems sont démontés');
});