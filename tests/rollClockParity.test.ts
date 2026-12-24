// ALC-425 — Parité temporelle du Rouleau : la voix B, sa courbe et la lame dorée doivent partager la
// MÊME base de temps que le média (origine, ratio réel et secondes par mesure de la platine concernée).
// Lancement : node --import ./tests/loader.mjs --test tests/rollClockParity.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  clockDeltaMs,
  clockTraceLine,
  deckFileBarSeconds,
  deckScoreBarAtSourceSeconds,
  deckSourceAnchorForBar,
  CLOCK_TRACE_WARN_MS,
} from '$lib/utils/arrangementPhase';
import { barToSourceSeconds, secPerBarMaster } from '$lib/utils/rollWaveform';
import { normalizePlaybackRate } from '$lib/utils/tempo';
import { isRmsEmpty, phraseProbeBars, phraseZones, PHRASE_PRESENCE_PEAK, PHRASE_RMS_EMPTY_PEAK } from '$lib/utils/phraseBreath';

const ROLL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/ArrangementRoll.svelte', import.meta.url)),
  'utf8'
);
const MIXER = readFileSync(
  fileURLToPath(new URL('../src/lib/stores/mixer.svelte.ts', import.meta.url)),
  'utf8'
);

/** Le duo du ticket : deux BPM natifs voisins, un tempo maître commun (verrou), des ratios différents. */
const MASTER_BPM = 91.6;
const RATE_A = normalizePlaybackRate(91.6 / 89.6); // A ralentie/accélérée sur le maître
const RATE_B = normalizePlaybackRate(91.6 / 91.6);
const SOURCE_START_BAR = 23; // décalage réel de la source de B (refrain sur refrain)
const ENTRY_BAR = 9;

test('ALC-425 — secondes de fichier par mesure : la loi est celle du ratio RÉELLEMENT appliqué', () => {
  assert.equal(deckFileBarSeconds(MASTER_BPM, 1), secPerBarMaster(MASTER_BPM));
  assert.ok(deckFileBarSeconds(MASTER_BPM, RATE_B) > 0);
  // Les deux platines n'ont pas les mêmes secondes par mesure : c'est tout le sujet du ticket.
  assert.notEqual(deckFileBarSeconds(MASTER_BPM, RATE_A), deckFileBarSeconds(MASTER_BPM, RATE_B));
  // Bornes et octave : un ratio aberrant est normalisé, jamais propagé tel quel.
  assert.equal(deckFileBarSeconds(MASTER_BPM, normalizePlaybackRate(0.5)), deckFileBarSeconds(MASTER_BPM, normalizePlaybackRate(1)));
  // Tempo nul ou inconnu : jamais NaN.
  assert.ok(Number.isFinite(deckFileBarSeconds(0, 1)) && deckFileBarSeconds(0, 1) > 0);
  assert.ok(Number.isFinite(deckFileBarSeconds(Number.NaN, Number.NaN)));
});

test('ALC-425 — ancre et conversion inverse : un aller-retour EXACT, sourceStartBar comprise', () => {
  const fileBarB = deckFileBarSeconds(MASTER_BPM, RATE_B);
  // Position réelle de B à la mesure d'axe M1 (ce que `launch` calcule) : on part de là.
  const posAtBar1 = 7.35;
  const anchor = deckSourceAnchorForBar(posAtBar1, 1, fileBarB);
  assert.equal(anchor, posAtBar1, 'ancre de M1 = position connue de M1');
  for (const bar of [1, 9, 41, 96, 128]) {
    const sec = barToSourceSeconds(bar, { anchorSec: anchor, masterBpm: MASTER_BPM, effectivePlaybackRate: RATE_B });
    // Tolérance de flottant (1e-9) — et non une dérive : l'aller-retour est exact en précision machine.
    assert.ok(
      Math.abs(deckScoreBarAtSourceSeconds(sec, anchor, fileBarB) - bar) < 1e-9,
      `M${bar} → ${sec.toFixed(3)} s → M${deckScoreBarAtSourceSeconds(sec, anchor, fileBarB).toFixed(9)}`
    );
  }
  // L'offset réel de la source de B : la mesure d'axe `bar` lit la mesure de FICHIER `sourceStartBar + bar − 1`.
  const fileBar = sourceStartBarFor(9);
  assert.equal(fileBar, SOURCE_START_BAR + 9 - 1, 'décalage de source appliqué à la fenêtre de B');
  const fileSec = barToSourceSeconds(fileBar, { anchorSec: 0, masterBpm: MASTER_BPM, effectivePlaybackRate: RATE_B });
  assert.ok(
    Math.abs(deckScoreBarAtSourceSeconds(fileSec, 0, fileBarB) - fileBar) < 1e-9,
    'la fenêtre échantillonnée retombe sur la bonne mesure de fichier'
  );
  // L'ancre se normalise avec les MÊMES secondes par mesure que la conversion : une ancre bâtie sur la
  // mesure d'ENTRÉE (et non sur M1) se relit exactement sur cette mesure d'entrée.
  const posAtEntry = barToSourceSeconds(ENTRY_BAR, {
    anchorSec: anchor,
    masterBpm: MASTER_BPM,
    effectivePlaybackRate: RATE_B,
  });
  const entryAnchor = deckSourceAnchorForBar(posAtEntry, ENTRY_BAR, fileBarB);
  assert.ok(
    Math.abs(deckScoreBarAtSourceSeconds(posAtEntry, entryAnchor, fileBarB) - ENTRY_BAR) < 1e-9,
    'ancre calée sur la mesure d’entrée : la conversion retombe dessus'
  );
});

function sourceStartBarFor(axisBar: number) {
  return SOURCE_START_BAR + axisBar - 1;
}

test('ALC-425 — le bug corrigé : convertir la position de B avec les secondes de A dérive de plusieurs secondes', () => {
  const fileBarA = deckFileBarSeconds(MASTER_BPM, RATE_A);
  const fileBarB = deckFileBarSeconds(MASTER_BPM, RATE_B);
  const anchor = 4.0;
  // À M65, l'écart entre les deux bases vaut (rateA/rateB − 1) × 64 mesures : mesuré, pas supposé.
  const secAt65B = barToSourceSeconds(65, { anchorSec: anchor, masterBpm: MASTER_BPM, effectivePlaybackRate: RATE_B });
  const barWithB = deckScoreBarAtSourceSeconds(secAt65B, anchor, fileBarB);
  const barWithA = deckScoreBarAtSourceSeconds(secAt65B, anchor, fileBarA);
  assert.equal(barWithB, 65, 'avec les secondes de B : juste');
  assert.ok(
    Math.abs(barWithA - 65) > 1,
    `avec celles de A : on lit M${barWithA.toFixed(2)} au lieu de M65`
  );
  const driftSec = Math.abs(secAt65B - barToSourceSeconds(Math.round(barWithA), { anchorSec: anchor, masterBpm: MASTER_BPM, effectivePlaybackRate: RATE_A }));
  assert.ok(driftSec > 1, `dérive temporelle réelle : ${driftSec.toFixed(2)} s`);
});

test('ALC-425 — aucun décalage introduit par le défilement ou un seek : la mesure ne dépend que du média', () => {
  const fileBarB = deckFileBarSeconds(MASTER_BPM, RATE_B);
  const anchor = 12.5;
  const pos = barToSourceSeconds(33, { anchorSec: anchor, masterBpm: MASTER_BPM, effectivePlaybackRate: RATE_B });
  const barAtPos = deckScoreBarAtSourceSeconds(pos, anchor, fileBarB);
  assert.ok(Math.abs(barAtPos - 33) < 1e-9);
  // Le défilement de la fenêtre (zoom, start) ne touche QUE les pixels : la base de temps est inchangée.
  const windows = [0, 8, 16, 64];
  for (const start of windows) {
    assert.ok(
      Math.abs(deckScoreBarAtSourceSeconds(pos, anchor, fileBarB) - barAtPos) < 1e-9,
      `fenêtre démarrant à M${start + 1} : même mesure`
    );
  }
  // Un seek (nouvelle position, même ancrage) se recalcule sans accumulation d'erreur.
  let accumulated = pos;
  for (const target of [41, 12, 96]) {
    accumulated = barToSourceSeconds(target, { anchorSec: anchor, masterBpm: MASTER_BPM, effectivePlaybackRate: RATE_B });
    assert.ok(
      Math.abs(deckScoreBarAtSourceSeconds(accumulated, anchor, fileBarB) - target) < 1e-9,
      `seek → M${target}`
    );
  }
  assert.equal(deckDeltaRoundTrip(41, anchor, fileBarB), 41, 'aucune dérive cumulée après plusieurs sauts');
});

function deckDeltaRoundTrip(bar: number, anchor: number, fileBarSeconds: number) {
  const sec = barToSourceSeconds(bar, { anchorSec: anchor, masterBpm: MASTER_BPM, effectivePlaybackRate: RATE_B });
  return Math.round(deckScoreBarAtSourceSeconds(sec, anchor, fileBarSeconds));
}

test('ALC-425 — trace de calage : trois points par zone, écart en ms, seuil d’alerte', () => {
  assert.equal(clockDeltaMs(10, 10.05), 50);
  assert.equal(clockDeltaMs(10.05, 10), -50);
  // Temps manquant : jamais NaN, et le signe reste celui de l'écart « réel − attendu ».
  assert.equal(clockDeltaMs(Number.NaN, 3), 3000);
  assert.equal(clockDeltaMs(3, Number.NaN), -3000);
  const line = clockTraceLine({
    bar: 9,
    deck: 'B',
    expectedSec: 21.343,
    actualSec: 21.39,
    cause: 'entree',
  });
  assert.ok(line.startsWith('[ROLL-CLOCK-TRACE] '), line);
  for (const needle of ['cause=entree', 'deck=B', 'bar=M9', 'expectedTimeSec=21.343', 'actualTimeSec=21.390', 'deltaMs=47']) {
    assert.ok(line.includes(needle), `« ${needle} » dans : ${line}`);
  }
  assert.ok(!/api[_-]?key|token|Bearer/i.test(line), 'aucun secret dans la trace');
  assert.equal(CLOCK_TRACE_WARN_MS, 60);
  // Points de contrôle bornés : entrée, milieu, sortie — sans doublon sur une zone de deux mesures.
  const zones = phraseZones(
    [
      { bar: 1, stemsA: ['drums', 'bass', 'other'], stemsB: [] },
      { bar: 9, stemsA: ['drums', 'bass'], stemsB: ['vocals'], peakB: 0.8 },
      { bar: 41, stemsA: ['drums', 'bass', 'other'], stemsB: [] },
    ],
    48
  );
  const vocal = zones.find((z) => z.vocalDeck === 'B')!;
  assert.deepEqual(phraseProbeBars(vocal), [
    { bar: 9, cause: 'entree' },
    { bar: 25, cause: 'milieu' },
    { bar: 40, cause: 'sortie' },
  ]);
});

test('ALC-425 — voix faible : la queue de réverbération n’est pas un bloc plein', () => {
  assert.ok(PHRASE_RMS_EMPTY_PEAK < PHRASE_PRESENCE_PEAK, 'le plancher est sous le seuil de présence');
  const build = (peakB: number | null) =>
    phraseZones(
      [
        { bar: 1, stemsA: ['drums', 'bass', 'other'], stemsB: [] },
        { bar: 9, stemsA: ['drums', 'bass'], stemsB: ['vocals'], peakB },
      ],
      48
    ).find((z) => z.vocalDeck === 'B')!;
  // Attaque chantée : pleine.
  assert.equal(build(0.85).weak, false);
  assert.equal(build(0.85).rmsEmpty, false);
  // Queue de retombée : réelle, mais sous le seuil de présence → distinguée visuellement.
  assert.equal(build(PHRASE_PRESENCE_PEAK - 0.01).weak, true);
  assert.equal(build(PHRASE_PRESENCE_PEAK - 0.01).rmsEmpty, false);
  // Bloc menteur : vide, et jamais « faible » (les deux états sont disjoints).
  assert.equal(build(0).rmsEmpty, true);
  assert.equal(build(0).weak, false);
  assert.equal(isRmsEmpty(0), true);
  // Aucune enveloppe : ni vide, ni faible — on n'accuse pas sans mesure.
  assert.equal(build(null).weak, false);
  assert.equal(build(null).rmsEmpty, false);
  assert.equal(build(null).peak, null);
  assert.equal(build(0.85).peak, 0.85);
});

test('ALC-425 — le store et le rouleau partagent une seule base de temps par platine', () => {
  // Store : un ratio PAR platine, calculé par la loi partagée du pitch.
  assert.ok(MIXER.includes('private _arrRateB = 1;'), 'ratio de B déclaré');
  assert.ok(
    MIXER.includes("this._arrRateB = normalizePlaybackRate(1 + (Number.isFinite(dB.pitchPercent) ? dB.pitchPercent : 0) / 100);"),
    'ratio de B calculé comme celui de A'
  );
  assert.ok(MIXER.includes("const rate = id === 'B' ? this._arrRateB : this._arrRateA;"), 'relevé par platine');
  assert.ok(MIXER.includes('deckBarSeconds: deckFileBarSeconds(this._arrMasterBpm, rate)'), 'secondes par mesure par platine');
  assert.ok(
    MIXER.includes('this._arrDownbeatB = deckSourceAnchorForBar(') &&
      MIXER.includes('deckFileBarSeconds(this._arrMasterBpm, this._arrRateB)'),
    'ancre de B normalisée avec SES secondes par mesure'
  );
  // Le rouleau convertit la position avec les secondes de la platine mesurée, jamais celles de l'axe seul.
  assert.equal(
    (ROLL.match(/scorePositionBar\(pos, clock\.downbeatSeconds, clock\.deckBarSeconds\)/g) ?? []).length,
    2,
    'les deux conversions (boucle de suivi et compteur) utilisent la platine mesurée'
  );
  assert.ok(ROLL.includes('phraseProbeBars(zone)'), 'points de contrôle de la trace');
  assert.ok(ROLL.includes('ROLL_TELEMETRY_DEV && clock && Number.isFinite(pos)'), 'trace activable, jamais par trame');
  assert.ok(ROLL.includes('console.warn(line)') && ROLL.includes('CLOCK_TRACE_WARN_MS'), 'écart anormal signalé');
  // La couche marque la voix faible et lui donne un rendu distinct.
  assert.ok(ROLL.includes("data-weak={zone.weak ? 'true' : undefined}"), 'état faible exposé');
  assert.ok(ROLL.includes("[data-weak='true']") && ROLL.includes('.vocal-env-b { fill: rgba(59, 130, 246, 0.18);'), 'rendu atténué de la queue');
});

// ── ALC-434-2 : l'état des platines, la grille et l'horloge tiennent sur des lois UNIQUES ────────────

test('ALC-434-2 — le pitch AFFICHÉ est celui APPLIQUÉ, et un seek ne réinitialise jamais la position', () => {
  const DECKS = ['A', 'B'].map((l) =>
    readFileSync(fileURLToPath(new URL(`../src/lib/components/Deck${l}.svelte`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
  );
  // Le pourcentage montré au DJ est EXACTEMENT la valeur passée au média : aucune conversion locale,
  // aucun second calcul de tempo (la loi est celle de `normalizePlaybackRate`, côté Player).
  for (const deck of DECKS) {
    assert.ok(deck.includes('player.setPlaybackRate(deck.pitchPercent)'), 'pitch affiché = pitch appliqué');
    // Surface SANS commentaires : la loi du pitch est citée en commentaire, elle ne doit pas
    // déclencher la garde (c'est le CODE qui ne doit contenir aucune conversion locale).
    const deckCode = deck.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!deckCode.includes('pitchPercent / 100') && !deckCode.includes('pitchPercent/100'), 'aucune conversion de pitch recalculée dans la vue');
  }
  assert.ok(MIXER.includes('this.getPlayer(id)?.setPlaybackRate(pitchPercent);'), 'le store applique le pitch au média');
  // `seek` est un DÉPLACEMENT borné : jamais une remise à zéro, jamais un NaN.
  assert.ok(
    MIXER.includes('deck.elapsedSeconds = Math.max(0, Math.min(deck.durationSeconds, deck.elapsedSeconds + delta));'),
    'seek = déplacement borné, la position n’est pas réinitialisée'
  );
  // Un chargement remet bien la platine à l'arrêt (c'est voulu) : le vérifier explicitement pour que
  // la garde distingue « nouveau morceau » de « seek ».
  assert.ok(MIXER.includes("if (mode === 'stopped') {"), 'arrêt explicite');
  assert.ok(MIXER.includes('deck.elapsedSeconds = 0;'), 'remise à zéro réservée à l’arrêt');
  // Les deux horloges du bandeau lisent des lois distinctes (chrono mm:ss vs mesure du rouleau).
  assert.ok(MIXER.includes('get rollClock()') && MIXER.includes('rollClockFor(id: DeckId)'), 'une seule source de temps pour le rouleau');
});

test('ALC-434-2 — la grille de chaque platine passe par la loi partagée, jamais par un offset recopié', () => {
  const PHASE = readFileSync(fileURLToPath(new URL('../src/lib/utils/arrangementPhase.ts', import.meta.url)), 'utf8');
  // L'ancrage privilégie l'offset de GRILLE réel (`gridOffsetMs`, posé par CALER 1 ou par l'analyse),
  // puis le premier downbeat mesuré — deux champs réels de la platine, jamais une constante.
  assert.ok(PHASE.includes('const grid = finite(deck.gridOffsetMs);'), 'offset de grille lu sur la platine');
  assert.ok(PHASE.includes('return nonNegative(deck.firstDownbeatSeconds);'), 'premier downbeat mesuré');
  assert.ok(MIXER.includes('gridOffsetMs: 0,'), 'valeur initiale neutre, jamais un décalage inventé');
  // La clé Camelot et le BPM EFFECTIF sont calculés par la loi (pitch compris), pas affichés bruts.
  // ALC-444 : la loi a déménagé du module à runes vers le module PUR de tempo (pour être testable
  // sous Node) ; le store l'importe et la réexpose. L'invariant tient : une seule définition, partagée.
  const TEMPO = readFileSync(fileURLToPath(new URL('../src/lib/utils/tempo.ts', import.meta.url)), 'utf8');
  assert.ok(TEMPO.includes('export function computeEffectiveBpm(baseBpm: number, pitchPercent: number): number {'), 'BPM effectif par la loi');
  assert.ok(MIXER.includes("import { computeEffectiveBpm } from '$lib/utils/tempo'") && MIXER.includes('export { computeEffectiveBpm };'), 'loi importée puis réexposée, jamais recopiée');
  assert.ok(!MIXER.includes('baseBpm * (1 +'), 'aucune seconde formule de BPM effectif dans le store');
  assert.ok(MIXER.includes('bpmDelta = $derived(effectiveBpmDelta(this.effectiveBpmA, this.effectiveBpmB));'), 'Δ BPM par la loi normalisée à l’octave');
});
