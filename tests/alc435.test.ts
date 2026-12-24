// ALC-435 : la vue Beatgrid / Mashup n'a plus qu'UNE commande de transport — ▶ LECTURE / ❚❚ PAUSE
// (une seule touche, ESPACE au clavier) et ■ ARRÊT (retour M1 / 00:00). Le test prouve les trois
// volets du contrat : la pause CONSERVE la position exacte en coupant les deux flux, la reprise repart
// de cette position (jamais de M1), et l'arrêt coupe tout, remet les deux platines et le chrono à zéro
// en CONSERVANT la partition chargée.
// Lancement : node --import ./tests/loader.mjs --test tests/alc435.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveArrangementStateAtBar, type MashupArrangementScore } from '$lib/audio/stemMix';
import { arrangementRewindBar } from '$lib/utils/arrangementLaunch';
import { UI_LABELS } from '$lib/utils/uiLabels';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');
const PLAYER = read('../src/lib/audio/player.ts');
const VIEW = read('../src/lib/components/BeatgridView.svelte');

/** Corps d'une méthode du store, borné par la déclaration suivante (les blocs `{`/`}` se comptent mal). */
function corpsStore(signature: string, jusquA: string): string {
  const i = MIXER.indexOf(signature);
  assert.ok(i > 0, `méthode absente : ${signature}`);
  const j = MIXER.indexOf(jusquA, i);
  assert.ok(j > i, `fin introuvable après : ${signature}`);
  return MIXER.slice(i, j);
}

const TOGGLE = corpsStore('async toggleMashupPlayPause()', '  stopMashupToZero() {');
const STOP_ZERO = corpsStore('  stopMashupToZero() {', '  /**\n   * ALC-317 : trace visible');
/** Loi de pause du mashup (ALC-196-2) — coupe les deux lecteurs sans toucher aux positions. */
const PAUSE = corpsStore('  pauseMashupLaunch()', '  // ALC-227');
/** Surface VISIBLE de la vue : commentaires retirés (un exemple en commentaire n'est pas un bouton). */
const VIEW_UI = VIEW.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('ALC-435-1 — LECTURE → PAUSE : les deux flux se coupent, la positions reste où elle est', () => {
  // La touche unique passe par la loi de pause de la vue Mashup dès qu'une platine joue.
  assert.ok(TOGGLE.includes("if (this.mashupTransportState === 'playing') {"), 'état de lecture détecté par la loi');
  assert.ok(TOGGLE.includes('this.pauseMashupLaunch();'), 'bascule vers la pause');
  // `pauseMashupLaunch` coupe LES DEUX lecteurs (pause WebAudio) et pose les transports à 'paused'.
  assert.equal((PAUSE.match(/\.pause\(\);/g) ?? []).length, 2, 'les deux lecteurs sont mis en pause');
  assert.ok(PAUSE.includes("this.setTransport('A', 'paused');") && PAUSE.includes("this.setTransport('B', 'paused');"), 'les deux transports passent à paused');
  // Le point clé : la pause ne remet RIEN à zéro — ni `stopped` (qui remet `elapsedSeconds` à 0), ni
  // coupure matérielle, ni remise à zéro du chrono. C'est ce qui rend la reprise identique.
  assert.ok(!PAUSE.includes('elapsedSeconds = 0'), 'aucune remise à zéro de position');
  assert.ok(!PAUSE.includes('stopDeck('), 'aucune coupure matérielle à la pause');
  assert.ok(!PAUSE.includes("'stopped'"), 'le transport n’est jamais « stopped » à la pause');
  assert.ok(!PAUSE.includes('resetGlobalMixClock'), 'le chrono global n’est pas remis à zéro à la pause');
  // Et le lecteur lui-même invalide toute programmation en vol (`_playGen`) sans déplacer la tête.
  const PAUSE_PLAYER = PLAYER.slice(PLAYER.indexOf('  pause() {'), PLAYER.indexOf('  pause() {') + 400);
  assert.ok(PAUSE_PLAYER.includes('this._playGen++'), 'play()/playStems() en vol invalidés');
  assert.ok(!/\.currentTime\s*=/.test(PAUSE_PLAYER) && !PAUSE_PLAYER.includes('seek(0)'), 'le lecteur ne se replace pas à zéro');
});

test('ALC-435-2 — PAUSE → LECTURE reprend depuis la position mise en pause, jamais depuis M1', () => {
  // Platines libres : la reprise emprunte `launchSimultaneous`, qui repose les stems puis repart de
  // `deck.elapsedSeconds` — la position figée par la pause, ou 0 seulement après un ARRÊT.
  assert.ok(TOGGLE.includes('await this.launchSimultaneous();'), 'reprise par la loi de lancement');
  const LAUNCH = corpsStore('  async launchSimultaneous()', '  /** ALC-196-2 : ⚡ ENTRÉE VOCALE AUTO');
  assert.ok(LAUNCH.includes("pa.seek(this.getDeck('A').elapsedSeconds);"), 'A repart de sa position courante');
  assert.ok(LAUNCH.includes("pb.seek(this.getDeck('B').elapsedSeconds);"), 'B repart de sa position courante');
  assert.ok(!LAUNCH.includes('seek(0)'), 'aucune reprise forcée à zéro');
  // Et `prepareDeckPlayback` repose la position sur le lecteur avant le play : la reprise est exacte.
  const PREP = corpsStore('  async prepareDeckPlayback(', '  /** ALC-225');
  assert.ok(PREP.includes('p.seek(d.elapsedSeconds);'), 'position reposée sur le lecteur');
  // Partition chargée : la reprise passe par le repère mémorisé (`_pausedScore`), pas par M1.
  assert.ok(TOGGLE.includes('this._pausedScore !== null'), 'une partition en pause est reprise, pas relancée');
  assert.ok(TOGGLE.includes('this.toggleArrangementPlayback();'), 'chemin unique de la partition');
  assert.ok(PAUSE.includes('this._pausedScore = mark;') || MIXER.includes('this._pausedScore = mark;'), 'position mémorisée à la pause');
  assert.ok(MIXER.includes('const mark = this._pausedScore;'), 'repère relu à la reprise');
});

test('ALC-435-3 — ARRÊT : tout se coupe, retour sur 00:00 / M1, partition CONSERVÉE', () => {
  assert.ok(STOP_ZERO.includes('this.stopDeck(id);'), 'coupure matérielle des deux platines');
  assert.ok(STOP_ZERO.includes("this.getPlayer(id)?.seek(0);"), 'têtes de lecture sur 00:00');
  assert.ok(STOP_ZERO.includes('this.resetGlobalMixClock();'), 'chrono global du mashup à zéro');
  // `stopDeck` coupe physiquement (`player.stop()` incrémente `_playGen`), puis `setTransport('stopped')`
  // remet la position à zéro : c'est le SEUL chemin qui remet les compteurs à zéro.
  const STOP_DECK = corpsStore('  stopDeck(id: DeckId) {', '  /** Navigation rapide ±20 s');
  assert.ok(STOP_DECK.includes('this.getPlayer(id)?.stop();'), 'arrêt matériel des sources');
  assert.ok(STOP_DECK.includes("this.setTransport(id, 'stopped');"), 'transport arrêté');
  assert.ok(MIXER.includes("if (mode === 'stopped') {\n      deck.elapsedSeconds = 0;"), 'la position ne tombe à zéro que sur « stopped »');
  const STOP_PLAYER = PLAYER.slice(PLAYER.indexOf('  stop() {'), PLAYER.indexOf('  stop() {') + 500);
  assert.ok(STOP_PLAYER.includes('this._playGen++'), 'programmation en vol invalidée');
  // Partition chargée : chemin unique ALC-342 (retour M1) et la partition n'est ni effacée ni déchargée.
  assert.ok(STOP_ZERO.includes('this.stopAndRewindToM1();'), 'retour M1 par le chemin unique');
  assert.ok(!STOP_ZERO.includes('clearArrangementScore'), 'la partition reste chargée');
  assert.ok(!STOP_ZERO.includes('activeArrangementScore = null'), 'aucun effacement de partition');
  const REWIND = MIXER.slice(MIXER.indexOf('  stopAndRewindToM1() {'), MIXER.indexOf('  /** Alias historique (ALC-342)'));
  assert.ok(REWIND.includes('this.stopArrangementScore(true);'), 'arrêt + rembobinage');
  assert.ok(!MIXER.slice(MIXER.indexOf('  stopArrangementScore(rewind = false) {'), MIXER.indexOf('  private rewindArrangementToStart()')).includes('activeArrangementScore = null'), 'la partition n’est pas effacée à l’arrêt');
});

test('ALC-435 — la barre est la SEULE commande de lancement et suit la charte d’état', () => {
  // Plus aucun bouton de lancement concurrent : ni « Lancer A + B », ni touche locale de bascule.
  assert.ok(!VIEW_UI.includes('Lancer A + B'), 'ancien bouton de lancement retiré (surface visible)');
  assert.ok(!VIEW.includes('function launchBoth'), 'ancien chemin de lancement retiré');
  assert.ok(!VIEW.includes('toggleLaunchPause'), 'ancienne bascule locale retirée');
  assert.equal((VIEW.match(/role="toolbar" aria-label="Transport du mashup"/g) ?? []).length, 1, 'une seule barre de transport');
  // Les deux touches : LECTURE/PAUSE (icône + coche + LED d'état) et ARRÊT.
  assert.ok(VIEW.includes("icon={mixerStore.startingArrangement ? 'progress_activity' : mixerStore.mashupTransportState === 'playing' ? 'pause' : 'play_arrow'}"), 'icône d’état du transport');
  assert.ok(VIEW.includes("UI_LABELS.transportPause : UI_LABELS.transportPlay"), 'libellés du dictionnaire');
  assert.ok(VIEW.includes('>{UI_LABELS.transportStop}</VzKey>'), 'touche d’arrêt libellée par le dictionnaire');
  assert.ok(VIEW.includes('onclick={() => mixerStore.stopMashupToZero()}'), 'arrêt branché sur la loi du store');
  assert.ok(VIEW.includes('onclick={masterPlayPause}'), 'lecture/pause branchée sur la loi du store');
  assert.ok(VIEW.includes('mixerStore.toggleMashupPlayPause()'), 'une seule loi de bascule');
  // Code couleur d'état de la charte : vert lecture, ambre pause, gris arrêté.
  assert.ok(VIEW.includes("'#3fb58a'") && VIEW.includes("'#c9a24a'") && VIEW.includes("'#6b6152'"), 'LED d’état verte / ambre / grise');
  // Clavier : ESPACE = Lecture/Pause, jamais dans un champ de saisie.
  assert.ok(VIEW.includes("(e.key === ' ' || e.key === 'Spacebar') && !isTypingTarget(e.target)"), 'ESPACE branché avec garde de frappe');
  assert.ok(VIEW.includes("el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true"), 'garde de frappe complète');
  assert.ok(VIEW.includes('e.preventDefault();\n      void mixerStore.toggleMashupPlayPause();'), 'ESPACE ne fait pas défiler la page');
  // Accessibilité : les deux touches annoncent leur action ; le panneau reste borné en hauteur.
  assert.ok(VIEW.includes('ariaLabel="Arrêter et revenir à M1 (00:00)"'), 'action nommée pour l’arrêt');
  assert.ok(VIEW.includes("ariaLabel={mixerStore.mashupTransportState === 'playing' ? 'Mettre la lecture en pause' : 'Lancer ou reprendre la lecture'}"), 'action nommée pour la bascule');
  assert.ok(VIEW.includes('role="toolbar"'), 'la barre est une barre d’outils identifiée');
  assert.ok(UI_LABELS.transportPlay === 'LECTURE' && UI_LABELS.transportPause === 'PAUSE' && UI_LABELS.transportStop === 'ARRÊT', 'vocabulaire du dictionnaire');
  assert.ok(VIEW.includes('h-screen overflow-hidden') || read('../src/routes/+page.svelte').includes('h-screen'), 'hauteur de page bornée');
});

test('ALC-435 — l’état de transport est une loi UNIQUE du store (aucune copie dans la vue)', () => {
  assert.ok(MIXER.includes("mashupTransportState = $derived<'playing' | 'paused' | 'stopped'>("), 'état dérivé unique');
  assert.ok(MIXER.includes("? 'playing'\n      : this.deckA.transport === 'paused' || this.deckB.transport === 'paused' || this._pausedScore !== null\n        ? 'paused'\n        : 'stopped'"), 'les trois états sont définis au même endroit');
  assert.ok(!/let transportState|const transportState/.test(VIEW), 'aucune copie locale de l’état');
  // Partition : le retour à M1 ramène bien la 1re section (stems et repère de la timeline scellée).
  const SCORE: MashupArrangementScore = {
    version: '1.0',
    title: 'Duo test',
    masterBpm: 96,
    crossfader: 0.5,
    deckA: { role: 'rhythm', startBar: 1 },
    deckB: { role: 'vocal', startBar: 1, entryBar: 9, sourceStartBar: 1 },
    timeline: [
      { bar: 1, deckA: ['drums', 'bass'], deckB: [], crossfader: 0.5, label: 'Tour 1' },
      { bar: 9, deckA: ['drums', 'bass'], deckB: ['vocals'], crossfader: 0.5, label: 'Réponse' },
    ],
  };
  const retour = arrangementRewindBar(SCORE);
  const etat = resolveArrangementStateAtBar(SCORE, retour);
  assert.equal(retour, 1, 'retour sur M1');
  assert.deepEqual(etat.stemsA, SCORE.timeline[0].deckA, 'stems de la 1re section rétablis');
  assert.deepEqual(etat.stemsB, SCORE.timeline[0].deckB, 'aucune voix résiduelle');
});
