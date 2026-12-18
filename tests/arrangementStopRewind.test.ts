// ALC-342 : transport de partition « STOP & M1 » — arrêt propre, retour des deux platines au début de
// la partition, partition conservée et relançable, bascule ÉCOUTER / PAUSE explicite.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementStopRewind.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ARRANGEMENT_AT_START_TOLERANCE_S,
  arrangementIsAtStart,
  arrangementPlaybackLabel,
  arrangementRewindBar,
} from '$lib/utils/arrangementLaunch';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');
// ALC-351 : contrôles de lecture de partition + ARRÊT M1 ont migré du Beatgrid vers 03 • ORGUE.
const VIEW = read('../src/lib/components/BarrelOrganView.svelte');

/** Corps du bloc de remise à zéro (méthode privée + action publique « STOP & M1 »). */
const REWIND_BLOCK = MIXER.slice(
  MIXER.indexOf('private rewindArrangementToStart()'),
  MIXER.indexOf('traceArrangement(step: string', MIXER.indexOf('private rewindArrangementToStart()'))
);

test('mesure de retour : M1 par défaut, `startBar` de la partition honoré', () => {
  assert.equal(arrangementRewindBar(null), 1, 'aucune partition → M1');
  assert.equal(arrangementRewindBar({}), 1, 'partition sans en-tête deckA → M1');
  assert.equal(arrangementRewindBar({ deckA: { startBar: 17 } }), 17, 'startBar explicite honoré');
  assert.equal(arrangementRewindBar({ deckA: { startBar: 1 } }), 1);
  // Entrées dégradées : jamais de valeur non entière ou absurde dans une position de lecture.
  assert.equal(arrangementRewindBar({ deckA: { startBar: 0 } }), 1);
  assert.equal(arrangementRewindBar({ deckA: { startBar: -4 } }), 1);
  assert.equal(arrangementRewindBar({ deckA: { startBar: Number.NaN } }), 1);
  assert.equal(arrangementRewindBar({ deckA: { startBar: 12.7 } }), 12);
});

test('témoin « tête au départ » : au départ vrai, dès que la tête avance faux', () => {
  assert.equal(ARRANGEMENT_AT_START_TOLERANCE_S, 0.05);
  const start = 12.4; // position de départ typique d'une partition (offsets de phase)
  assert.equal(arrangementIsAtStart(start, start), true, 'position exactement au départ');
  assert.equal(arrangementIsAtStart(start + 0.04, start), true, 'dans la tolérance');
  assert.equal(arrangementIsAtStart(start + 0.5, start), false, 'tête avancée : bouton à mettre en valeur');
  assert.equal(arrangementIsAtStart(0, 0), true);
  // Entrées non finies : jamais d'exception ; une ancre inconnue (NaN) vaut 0, donc une tête non nulle
  // n'est PAS annoncée « au départ » (aucun témoin allumé par accident).
  assert.equal(arrangementIsAtStart(Number.NaN, start), true, 'tête inconnue (0) ≈ départ lointain');
  assert.equal(arrangementIsAtStart(start, Number.NaN), false, 'ancre inconnue → pas de témoin mensonger');
  assert.equal(arrangementIsAtStart(start, start, 0), true, 'tolérance nulle acceptée');
  assert.equal(arrangementIsAtStart(start, start, -3), true, 'tolérance négative retombe sur la valeur par défaut');
});

test('bascule de libellé : ÉCOUTER à l’arrêt, PAUSE pendant la lecture', () => {
  assert.equal(arrangementPlaybackLabel({ starting: false, playing: false, hasScore: true }), 'ÉCOUTER LA PARTITION');
  assert.equal(arrangementPlaybackLabel({ starting: false, playing: true, hasScore: true }), 'PAUSE PARTITION');
  // L'état transitoire garde la priorité (le bouton reste annulable, jamais figé).
  assert.equal(arrangementPlaybackLabel({ starting: true, playing: true, hasScore: true }), 'Démarrage…');
});

test('action store : ARRÊT M1 arrête, libère les modulations et replace les deux têtes à M1', () => {
  // 1) Porte publique : une seule action, gardée par la présence d'une partition.
  assert.ok(MIXER.includes('stopArrangementScore(rewind = false) {'), 'signature rétrocompatible : rewind optionnel');
  const action = MIXER.slice(MIXER.indexOf('stopAndRewindToM1() {'), MIXER.indexOf('traceArrangement(step: string'));
  assert.ok(action.includes('if (!this.activeArrangementScore) return;'), 'sans partition, aucune action');
  assert.ok(action.includes('this.stopArrangementScore(true)'), 'délègue à l’arrêt + remise à zéro');
  // 2) L'arrêt lui-même : lecture coupée, automatisations libérées, partition CONSERVÉE.
  const stop = MIXER.slice(MIXER.indexOf('stopArrangementScore(rewind = false) {'), MIXER.indexOf('private rewindArrangementToStart()'));
  assert.ok(stop.includes('this.arrangementScorePlaying = false;'), 'état de lecture synchronisé à l’arrêt');
  assert.ok(stop.includes('this._arrAppliedKey = \'\';'), 'clé d’application invalidée');
  assert.ok(stop.includes('this.releaseSequenceModulations();'), 'modulations de séquence libérées');
  assert.ok(stop.includes('this.clearArrangementFilters();'), 'filtres d’arrangement levés');
  assert.ok(stop.includes('this.startingArrangement = false;'), 'état transitoire relâché');
  assert.ok(stop.includes('cancelAnimationFrame(this._arrangementRaf)'), 'boucle de partition annulée');
  assert.ok(!stop.includes('activeArrangementScore = null'), 'la partition n’est PAS effacée par l’arrêt');
  // 3) Remise à zéro : pause propre des deux platines, transport remis à l'arrêt, puis positions de départ.
  assert.ok(REWIND_BLOCK.length > 200, 'bloc de remise à zéro présent');
  assert.ok(REWIND_BLOCK.includes("if (!this.activeArrangementScore) return;"), 'garde sur la partition');
  assert.ok(REWIND_BLOCK.includes("this.getPlayer(id)?.pause();"), 'pause (aucune coupure sèche, contexte gardé chaud)');
  assert.ok(REWIND_BLOCK.includes("this.setTransport(id, 'stopped');"), 'transport explicitement à l’arrêt');
  assert.ok(REWIND_BLOCK.includes('this.getDeck(id).elapsedSeconds = t;'), 'compteur de platine replacé');
  assert.ok(REWIND_BLOCK.includes('this.getPlayer(id)?.seek(t);'), 'tête de lecture réellement déplacée');
  assert.ok(REWIND_BLOCK.includes("this.arrangementStartPosA"), 'ancre de départ de A utilisée');
  assert.ok(REWIND_BLOCK.includes("this.arrangementStartPosB"), 'ancre de départ de B utilisée');
  assert.ok(REWIND_BLOCK.includes('this.resetGlobalMixClock();'), 'chrono global du mix remis à zéro');
  assert.ok(REWIND_BLOCK.includes('this.arrangementCurrentCueLabel = initState.cue?.label ?? arrangementFirstSectionLabel(score);'), 'section active remise sur la 1re de la timeline (ALC-343/345)');
  assert.ok(!REWIND_BLOCK.includes('activeArrangementScore = null'), 'toujours pas d’effacement de la partition');
  // 4) Les deux ancres sont posées par le lancement, à partir des offsets assainis.
  const launchStart = MIXER.indexOf('sanitizeArrangementPosition(launch.posA)');
  const launch = MIXER.slice(
    launchStart,
    MIXER.indexOf('const [pa, pb] = await Promise.all', launchStart)
  );
  assert.ok(launch.includes('this.arrangementStartPosA = posA;') && launch.includes('this.arrangementStartPosB = posB;'), 'ancres posées au lancement');
  // 5) État réactif unique et honnête.
  assert.ok(MIXER.includes('get isArrangementRunning(): boolean {'), 'alias lisible exposé');
  assert.ok(MIXER.includes('return this.arrangementScorePlaying;'), 'une seule vérité pour « partition en cours »');
  assert.ok(MIXER.includes('get arrangementAtStart(): boolean {'), 'témoin « tête au départ » exposé');
  assert.ok(MIXER.includes('return arrangementIsAtStart(this.deckA.elapsedSeconds, this.arrangementStartPosA);'));
  // La partition ne peut être effacée que par l'action dédiée.
  assert.equal(MIXER.split('activeArrangementScore = null').length - 1, 1, 'un seul point d’effacement (clearArrangementScore)');
});

test('vue Étape 3 : bouton ARRÊT M1 et bascule ÉCOUTER / PAUSE présents, rangée compacte', () => {
  const organ = read('../src/lib/components/BarrelOrganView.svelte');
  assert.ok(organ.includes('class="vz-organ-main"') && organ.includes('aria-label="Transport de la partition"'), 'rangée d’arrêt dans le bloc TRANSPORT de la barre (ALC-365)');
  // ALC-350 : libellé réaliste, icône de retour au départ, nom accessible et état désactivé explicite.
  assert.ok(organ.includes('>ARRÊT M1</VzKey>'), 'libellé ARRÊT M1 (`whitespace-nowrap` par VzKey, jamais tronqué)');
  assert.ok(organ.includes('onclick={() => mixerStore.stopAndRewindToM1()}'), 'action branchée au bouton');
  assert.ok(organ.includes('icon="stop"'), 'icône Material Symbols `stop` (arrêt net)');
  assert.ok(organ.includes('pressed={arrRunning || !arrAtStart}'), 'mis en valeur en lecture ou tête avancée');
  assert.ok(organ.includes('ariaLabel="Arrêter et revenir à M1"'), 'nom accessible court et exact');
  assert.ok(organ.includes('disabled={!arrScore}'), 'désactivé sans partition (aria-disabled, focus conservé)');
  assert.ok(VIEW.includes('reason="Charger ou créer une partition pour pouvoir revenir à M1"'), 'raison annoncée quand désactivé');
  assert.ok(VIEW.includes('(00:00)'), 'l’infobulle annonce le retour à 00:00');
  // Bascule visuelle du bouton principal : pause en lecture, lecture à l'arrêt.
  assert.ok(VIEW.includes("? 'progress_activity' : arrRunning ? 'pause' : 'play_arrow'"), 'icône pause/play selon l’état réel');
  assert.ok(VIEW.includes('pressed={arrRunning}'), 'témoin actif pendant la lecture');
  assert.ok(VIEW.includes("playing: arrRunning,"), 'libellé alimenté par l’état unique du store');
  assert.ok(VIEW.includes('const arrRunning = $derived(mixerStore.isArrangementRunning);'), 'état dérivé unique');
  assert.ok(VIEW.includes('const arrAtStart = $derived(mixerStore.arrangementAtStart);'), 'témoin dérivé du store');
  // Aucun libellé figé en dur : le texte vient de la loi testée.
  assert.ok(!VIEW.includes('>Arrêter la partition<') && !VIEW.includes('>Écouter la partition<'), 'aucun libellé figé');
});
