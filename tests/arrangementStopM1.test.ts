// ALC-350 : « ARRÊT M1 » — renommage réaliste de l'ancienne action `STOP & M1` et remise à zéro
// INTÉGRALE (lecture, têtes de lecture, modulations, compteurs et affichage) sur `M1` / `00:00`,
// la partition restant chargée pour une relance propre en un clic.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementStopM1.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');
const VIEW = read('../src/lib/components/BeatgridView.svelte');
// ALC-351 : compteur de partition + bouton ARRÊT M1 ont migré vers 03 • ORGUE.
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const VZKEY = read('../src/lib/components/VzKey.svelte');
const LAUNCH = read('../src/lib/utils/arrangementLaunch.ts');

/** Corps de l'action publique `ARRÊT M1`. */
const ACTION = MIXER.slice(MIXER.indexOf('stopAndRewindToM1() {'), MIXER.indexOf('traceArrangement(step: string'));
/** Corps de l'arrêt (couvre aussi les callbacks d'annulation). */
const STOP = MIXER.slice(MIXER.indexOf('stopArrangementScore(rewind = false) {'), MIXER.indexOf('private rewindArrangementToStart()'));
/** Corps de la remise à zéro complète. */
const REWIND = MIXER.slice(MIXER.indexOf('private rewindArrangementToStart() {'), MIXER.indexOf('stopAndRewindToM1() {'));

test('ALC-350 : l’action publique s’appelle `stopAndRewindToM1` et reste l’unique porte', () => {
  assert.ok(MIXER.includes('stopAndRewindToM1() {'), 'nom public demandé par le ticket');
  // L'ancien nom survit comme alias deleguant : aucun appelant existant ne casse.
  const alias = MIXER.slice(MIXER.indexOf('stopAndRewindArrangementScore() {'), MIXER.indexOf('traceArrangement(step: string'));
  assert.ok(alias.includes('this.stopAndRewindToM1();'), 'alias branché sur la même action');
  assert.equal(MIXER.split('this.stopArrangementScore(true)').length - 1, 1, 'un seul chemin d’arrêt + remise à zéro (aucun autre appelant ne rembobine)');
  // Sans partition, aucun effet (jamais d’état incohérent à zéro alors que rien n'est chargé).
  assert.ok(ACTION.includes('if (!this.activeArrangementScore) return;'), 'garde sur la partition chargée');
});

test('ALC-350 : la lecture s’arrête immédiatement, sans boucle ni relais survivant', () => {
  assert.ok(STOP.includes('this._arrLaunchGen++;'), 'lancement en vol invalidé');
  assert.ok(STOP.includes('this.startingArrangement = false;'), 'état transitoire « Démarrage… » relâché');
  assert.ok(STOP.includes('cancelAnimationFrame(this._arrangementRaf)'), 'boucle d’arrangement annulée');
  assert.ok(STOP.includes('window.clearTimeout(this._arrBEntryTimer)'), 'entrée différée de la platine B annulée');
  assert.ok(STOP.includes('this.arrangementScorePlaying = false;'), 'état de lecture de partition à l’arrêt');
  assert.ok(STOP.includes("for (const id of ['A', 'B'] as DeckId[]) this.getPlayer(id)?.setVocalPocket(false);"), 'relais vocal relâché (Vocal Pocket)');
  assert.ok(STOP.includes('this.releaseSequenceModulations();'), 'modulations de séquence libérées');
  assert.ok(STOP.includes('this.clearArrangementFilters();'), 'filtres d’arrangement levés');
  assert.ok(STOP.includes('this._arrAppliedKey = \'\';'), 'clé d’application invalidée');
  assert.ok(STOP.includes('if (rewind) this.rewindArrangementToStart();'), 'enchaîne sur la remise à zéro');
});

test('ALC-350 : les deux platines reviennent à l’origine de la partition (M1 / 00:00)', () => {
  assert.ok(REWIND.includes('this.getPlayer(id)?.pause();'), 'pause propre (contexte audio gardé chaud)');
  assert.ok(REWIND.includes("this.setTransport(id, 'stopped');"), 'transport explicitement à l’arrêt (tête à 00:00)');
  assert.ok(REWIND.includes('this.getDeck(id).elapsedSeconds = t;'), 'compteur de platine replacé sur l’ancre de départ');
  assert.ok(REWIND.includes('this.getPlayer(id)?.seek(t);'), 'tête de lecture réellement déplacée');
  const targets = REWIND.slice(REWIND.indexOf('const targets'), REWIND.indexOf('for (const [id, pos] of targets)'));
  assert.ok(targets.includes("['A', this.arrangementStartPosA]") && targets.includes("['B', this.arrangementStartPosB]"), 'les DEUX platines, ancres enregistrées au lancement');
  assert.ok(REWIND.includes('const t = Number.isFinite(pos) && pos > 0 ? pos : 0;'), 'ancre assainie : jamais NaN ni négatif');
});

test('ALC-350 : compteurs, section et horloge reviennent à M1 / 00:00', () => {
  assert.ok(REWIND.includes('this.arrangementBarNow = returnBar;'), 'mesure courante = mesure de retour (M1 par défaut)');
  assert.ok(REWIND.includes('const returnBar = this.arrangementReturnBar;'), 'lue depuis la partition active');
  assert.ok(REWIND.includes('this.arrangementCurrentCueLabel = initState.cue?.label ?? arrangementFirstSectionLabel(score);'), 'libellé de section = 1re de la timeline');
  assert.ok(REWIND.includes('this.crossfader ='), 'crossfader du repère de retour rétabli');
  assert.ok(REWIND.includes('this.applyArrangementStems(initState, SEQUENCE_SOFT_RAMP_MS);'), 'stems de la 1re section rétablis (rampe douce)');
  assert.ok(REWIND.includes('this.resetGlobalMixClock();'), 'chrono du mix (`mixElapsedSeconds`) remis à 00:00');
  assert.ok(MIXER.includes('globalMixElapsedSeconds = $state(0);'), 'le champ d’horloge du mix existe et part de zéro');
  assert.ok(MIXER.includes('if (playing) this.globalMixElapsedSeconds += 1;'), 'le tick n’incrémente QUE si une platine joue → 00:00 reste affiché');
  assert.ok(VIEW.includes('formatMixClock(mixerStore.globalMixElapsedSeconds)'), 'le bandeau affiche cette horloge en m:ss (tabular-nums)');
});

test('ALC-350 : la partition reste chargée et le Rouleau se recale sur M1', () => {
  const cleared = MIXER.split('activeArrangementScore = null').length - 1;
  assert.equal(cleared, 1, 'un seul point d’effacement possible (action dédiée `clearArrangementScore`)');
  assert.ok(!STOP.includes('activeArrangementScore = null') && !REWIND.includes('activeArrangementScore = null'), 'ARRÊT M1 n’efface jamais la partition');
  assert.ok(MIXER.includes('this.arrangementStartPosA = 0;'), 'les ancres ne sont effacées qu’avec la partition');
  // Recalage visuel : compteur, tête et fenêtre du Rouleau lisent `arrangementBarNow` (M1 après l’arrêt).
  assert.ok(ROLL.includes('const axisBar = mixerStore.arrangementBarNow;'), 'Rouleau : mesure de partition lue');
  // ALC-361 : le rouleau a une barre de lecture FIXE ; l'ARRÊT M1 ramène le papier (et donc la
  // partition) sous elle — la position est lue sur l'axe affiché, jamais sur la durée du morceau.
  assert.ok(ROLL.includes('<RollPlayhead x={readLinePos} lit={litKeys.size > 0} />'), 'Rouleau : barre de lecture fixe');
  assert.ok(ROLL.includes('const viewStartEff = $derived(') && ROLL.includes('orguePaperTransform(viewStartEff, pxPerBar)'), 'papier ramené sous la barre de lecture');
  assert.ok(MIXER.includes('this.arrangementPlayheadBar = returnBar;'), 'ARRÊT M1 replace aussi la tête de lecture à la mesure de retour');
  assert.ok(ORGAN.includes('const axisBar = mixerStore.arrangementBarNow;'), 'bandeau : même mesure de partition');
  assert.ok(ORGAN.includes('M{rollMeasure} / M{rollAxis}</span>'), 'compteur `M<n> / M<axe>` remis à M1 / M1…');
  assert.ok(REWIND.includes("'ARRÊT M1',"), 'trace nommée « ARRÊT M1 » (anneau + journal)');
  assert.ok(REWIND.includes('chrono à 0 — partition conservée'), 'la trace atteste la partition conservée');
});

test('ALC-350 : le bouton est réaliste, accessible et jamais tronqué', () => {
  assert.ok(ORGAN.includes('>ARRÊT M1</VzKey>'), 'libellé court et réaliste');
  assert.ok(ORGAN.includes('icon="stop"'), 'icône Material Symbols « stop » (arrêt net, non ambigu)');
  assert.ok(ORGAN.includes('ariaLabel="Arrêter et revenir à M1"'), 'nom accessible exact');
  assert.ok(ORGAN.includes('title={`ARRÊT M1 — Arrêter la lecture et revenir à la mesure M'), 'infobulle explicite');
  assert.ok(ORGAN.includes('(00:00), prêt à relancer en un clic`}'), 'l’infobulle annonce 00:00 et la relance');
  assert.ok(ORGAN.includes('disabled={!arrScore}'), 'désactivé tant qu’aucune partition n’est chargée');
  assert.ok(ORGAN.includes('reason="Charger ou créer une partition pour pouvoir revenir à M1"'), 'raison lisible quand désactivé');
  assert.ok(ORGAN.includes('pressed={arrRunning || !arrAtStart}'), 'LED allumée en lecture ou tête avancée');
  // ALC-352/359 : la rangée de lecture + arrêt vit dans la ligne 1 de l'Orgue. ALC-359 (contrôle en
  // app réelle) : la colonne de lecture est bornée par SON CONTENU (`minmax(min-content, 1fr)`) —
  // en `minmax(0, 1fr)` la touche descendait sous son libellé et ARRÊT M1 recouvrait la fin du texte
  // (« ÉCOUTE » à 1366×768, « ÉCOUTER LA PARTIT » à 1920×1080).
  assert.ok(ORGAN.includes('class="vz-organ-main"'), 'conteneur dédié de lecture + arrêt');
  assert.ok(/\.vz-organ-fix \{ display: flex; flex: 0 0 auto; \}/.test(ORGAN), 'le bouton d’arrêt ne comprime pas le bouton de lecture');
  // Le composant de touche porte les invariants demandés (type, états, mise en forme).
  assert.ok(VZKEY.includes('type="button"'), 'type="button" (aucune soumission de formulaire)');
  assert.ok(VZKEY.includes('white-space: nowrap;'), '`whitespace-nowrap`');
  assert.ok(VZKEY.includes('font-variant-numeric: tabular-nums;'), '`tabular-nums`');
  for (const state of ['hover', 'active', 'focus-visible', "aria-disabled='true'", 'aria-pressed']) {
    assert.ok(VZKEY.includes(state), `état « ${state} » géré par VzKey`);
  }
  assert.ok(VZKEY.includes('if (!disabled) onclick?.(e);'), 'un bouton désactivé ne déclenche rien');
  // Le libellé historique ne subsiste nulle part dans le code vivant.
  for (const [name, src] of [['BeatgridView', VIEW], ['ArrangementRoll', ROLL], ['mixer', MIXER], ['arrangementLaunch', LAUNCH]] as const) {
    assert.ok(!src.includes('STOP & M'), `${name} : plus aucune référence à « STOP & M »`);
  }
});
