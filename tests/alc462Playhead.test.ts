// ALC-462 — LA TÊTE DE LECTURE EXISTE (capture du 21 déc. 20h45) : 48 s de lecture, clock qui avance
// de 00:08 à 00:48, et AUCUN trait ne bouge sur la règle ni sur les pistes. Cause : sans partition
// APPLIQUÉE, la durée de mesure de repli valait 0 → la mesure de tête était nulle.
// Lancement : node --import ./tests/loader.mjs --test tests/alc462Playhead.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { playheadBarFromElapsed } from '$lib/utils/editorPlaylist';
import { arrangementBarSeconds } from '$lib/audio/stemMix';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');

// ── 1. LA LOI ────────────────────────────────────────────────────────────────────────────────────
test('ALC-462 — la mesure de tête se déduit du chrono, à la mesure du tempo maître', () => {
  const bar82 = arrangementBarSeconds(82); // 2,927 s par mesure
  assert.ok(Math.abs(bar82 - 2.9268) < 0.001, 'la loi de durée de mesure du dépôt');
  assert.equal(playheadBarFromElapsed(0, bar82), 1, 'au départ, M1');
  assert.equal(playheadBarFromElapsed(bar82, bar82), 2, 'une mesure plus tard, M2');
  assert.equal(playheadBarFromElapsed(48, bar82), 17.4, '48 s à 82 BPM : M17,4 — la tête AVANCE (48 × 82 / 240 = 16,4 mesures)');
  assert.equal(playheadBarFromElapsed(0, 0), null, 'sans durée de mesure, aucune position inventée');
  assert.equal(playheadBarFromElapsed(-5, bar82), 1, 'un chrono négatif ne fait pas reculer avant M1');
  assert.equal(playheadBarFromElapsed(10, Number.NaN), null, 'une durée non finie ne fabrique pas de tête');
});

// ── 2. LE BRANCHEMENT ────────────────────────────────────────────────────────────────────────────
test('ALC-462 — le repli utilise le tempo MAÎTRE du montage, jamais 0', () => {
  assert.match(
    MODAL,
    /const bpmSonne = mixerStore\.effectiveBpmA > 0[\s\S]{0,240}?\(mixerStore\.activeArrangementScore\?\.masterBpm \?\? seqBpm\);/,
    'ALC-471 : sans platine porteuse de tempo, le montage reste la référence — jamais 0'
  );
  assert.match(
    MODAL,
    /return playheadBarFromElapsed\(positionAudio, arrangementBarSeconds\(bpmSonne\)\);/,
    'et le calcul passe par la loi pure'
  );
  assert.ok(
    !MODAL.includes('arrangementBarSeconds(mixerStore.activeArrangementScore?.masterBpm ?? 0)'),
    'plus aucun repli à 0 : c’était exactement le défaut'
  );
});

// ── 3. LE SUIVI ──────────────────────────────────────────────────────────────────────────────────
test('ALC-462 — la vue rejoint la tête quand elle sort de la fenêtre', () => {
  assert.match(MODAL, /ALC-462 : SUIVI DE LA LECTURE/, 'le suivi est écrit et nommé');
  assert.match(
    MODAL,
    /if \(bar >= viewStart && bar <= viewStart \+ zoomBars - 1\) return;[\s\S]{0,200}?viewStartBar = Math\.max\(1, Math\.min\(maxViewStart, Number\(\(bar - zoomBars \* 0\.15\)\.toFixed\(3\)\)\)\);/,
    'hors fenêtre, la vue se recale avec un quart de fenêtre d’avance'
  );
  assert.match(MODAL, /if \(bar === null \|\| zoom === 'global'\) return;/, 'la vue d’ensemble n’a rien à suivre');
  assert.match(MODAL, /if \(mixerStore\.mashupTransportState !== 'playing'\) return;/, 'à l’arrêt, la vue ne bouge pas toute seule');
});

// ── 4. LE PIÈGE DE L'OUTIL MUET ─────────────────────────────────────────────────────────────────
test('ALC-462 / ALC-463 → ALC-478 — l’outil MUET est de retour, en BASCULE réversible (Cahier v2)', () => {
  // Le Cahier des charges v2 rétablit le 4e outil. Le piège d'ALC-463 (mode destructif persistant)
  // est neutralisé autrement : un clic BASCULE le mute (snapshot → ANNULER), il ne supprime rien.
  assert.ok(MODAL.includes('data-testid="sample-tool-mute"'), 'la touche MUET est dans la barre d’outils');
  assert.ok(MODAL.includes("mode === 'muet'"), 'la branche « muet » existe dans le geste de clip');
  assert.ok(MODAL.includes("'4': 'muet'"), 'la touche 4 sélectionne l’outil');
  assert.ok(MODAL.includes('toggleMute(clip);'), 'et le geste est une bascule réversible');
  assert.ok(!MODAL.includes('sample-mute-tool-warning'), 'aucun bandeau d’alerte à maintenir');
  assert.match(MODAL, /data-testid="sample-clipmenu-mute"/, 'le mute d’un clip reste au clic droit');
  assert.match(MODAL, /if \(e\.key === 'm'\) toggleLaneMute\(lane\);/, 'et la touche M sur la voie survolée');
  assert.match(MODAL, /oncontextmenu=\{\(e\) => onClipContextMenu\(e, clip\)\}/, 'le clic droit appelle bien le menu');
});

// ── 5. LA POSITION DE REPRISE N'EST PAS UNE TÊTE MOBILE ─────────────────────────────────────────
test('ALC-464 / ALC-471 — en lecture, la position vient de l’AUDIO, pas de la position de reprise', () => {
  // `arrangementPlayheadBar` / `arrangementBarNow` ne sont écrits qu'au chargement et à l'ARRÊT M1 :
  // les lire comme la position courante figeait l'affichage à M1 pendant toute la lecture.
  // ALC-471 : cette position est celle du MOTEUR (temps fichier, facteur de vitesse compris) — le
  // compteur `setInterval` d'une seconde n'est plus la source (il donnait une tête qui sautait).
  assert.match(
    MODAL,
    /const enLecture = mixerStore\.mashupTransportState === 'playing';\s*\n?\s*if \(!enLecture && bar !== null && bar > 0\) return bar;/,
    "la position de reprise ne sert qu’à l’arrêt sur pause"
  );
  assert.ok(
    !/if \(bar !== null && bar > 0\) return bar;/.test(MODAL),
    'plus de retour immédiat sur la position de reprise (c’était la tête figée)'
  );
  assert.match(
    MODAL,
    /return playheadBarFromElapsed\(positionAudio, arrangementBarSeconds\(bpmSonne\)\);/,
    'ALC-471 : en lecture, la mesure se déduit de la POSITION AUDIO (temps fichier, vitesse comprise)',
  );
  assert.match(
    MODAL,
    /mixerStore\.activeArrangementScore\?\.masterBpm \?\? seqBpm/,
    'avec le tempo de la partition si elle existe, sinon celui du montage'
  );
});

test('ALC-464 — le transport porte un glyphe de LECTURE, pas un casque', () => {
  assert.match(MODAL, /\{mixerStore\.mashupTransportState === 'playing' \? 'pause' : 'play_arrow'\}/, 'triangle de lecture / barres de pause');
  assert.ok(!/\? 'pause' : 'headset'\}/.test(MODAL), 'plus d’icône casque pour un bouton de transport');
});
