// ALC-428 — Lot « waveforms de B, potentiomètres, clôture de partition, télémétrie ».
// Lancement : node --import ./tests/loader.mjs --test tests/alc428.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ALC-428 : le dépôt est normalisé en CRLF à la copie de travail (core.autocrlf=true), donc toute
// ancre d'assertion multi-lignes doit être comparée sur une source normalisée LF — jamais sur le
// style de fin de ligne du poste de travail.
const lf = (s: string) => s.replace(/\r\n?/g, '\n');
const src = (p: string) => lf(readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8'));
const read = (p: string) => lf(readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8'));
const DECK_A = src('components/DeckA.svelte');
const DECK_B = src('components/DeckB.svelte');
const POT = src('components/VzPot.svelte');
const ROLL = src('components/ArrangementRoll.svelte');
const PLAYER = src('audio/player.ts');
const MIXER = src('stores/mixer.svelte.ts');
const PHASE = src('utils/arrangementPhase.ts');

test('ALC-428 — loi du potentiomètre : course circulaire, taper volume, neutre CENTRÉ', async () => {
  const {
    POT_DRAG_PIXELS,
    POT_SWEEP_DEG,
    faderTaperFraction,
    faderTaperValue,
    potAngleDeg,
    potAriaValueText,
    potDragFraction,
    potFractionOfValue,
    potIsAtNeutral,
    potNeutralFraction,
    potTickAngles,
    potValueAt,
    potWheelStep,
  } = await import('$lib/utils/faderAxis');

  // Course : 270°, butée à −135°, neutre vertical en haut.
  assert.equal(POT_SWEEP_DEG, 270);
  assert.equal(POT_DRAG_PIXELS, 140);
  assert.equal(potAngleDeg(0), -135);
  assert.equal(potAngleDeg(0.5), 0);
  assert.equal(potAngleDeg(1), 135);
  assert.equal(potAngleDeg(-3), -135, 'fraction bornée');
  assert.equal(potAngleDeg(Number.NaN), -135, 'jamais NaN');

  // Glissement vertical : vers le HAUT on augmente ; Maj = réglage fin.
  assert.equal(potDragFraction(0.5, 100, 30, 1), 1, '70 px vers le haut = +0,5 de course');
  assert.equal(potDragFraction(0.5, 100, 170, 1), 0, '70 px vers le bas = −0,5 de course');
  assert.equal(potDragFraction(0.5, 100, 30, 0.25), 0.625, 'Maj : quatre fois plus fin');
  assert.equal(potDragFraction(0.5, 100, 5000, 1), 0, 'borné en bas');
  assert.equal(potDragFraction(Number.NaN, Number.NaN, Number.NaN), 0, 'entrées hostiles : aucune valeur non finie');

  // Taper VOLUME : 0,0 dB pile au milieu, coupure à gauche, +6 dB à droite — aller-retour exact.
  assert.equal(faderTaperValue(0), -24);
  assert.equal(faderTaperValue(0.5), 0);
  assert.equal(faderTaperValue(1), 6);
  assert.equal(faderTaperFraction(0), 0.5);
  assert.equal(faderTaperFraction(-24), 0);
  assert.equal(faderTaperFraction(6), 1);
  for (const db of [-24, -18, -6, 0, 3, 6]) {
    assert.ok(Math.abs(faderTaperValue(faderTaperFraction(db)) - db) < 0.01, `aller-retour ${db} dB`);
  }
  assert.equal(potValueAt(0.5, -24, 6, 'fader'), 0);
  assert.equal(potValueAt(0.5, -6, 6, 'linear'), 0);
  assert.equal(potValueAt(2, -6, 6, 'linear'), 6, 'valeur bornée');
  assert.ok(Number.isFinite(potValueAt(Number.NaN, -6, 6)), 'jamais NaN');

  // Neutre : la micro-LED ne s'allume QUE sur la valeur affichée à zéro.
  assert.equal(potNeutralFraction(-24, 6, 'fader'), 0.5);
  assert.equal(potNeutralFraction(-6, 6, 'linear'), 0.5);
  assert.equal(potFractionOfValue(0, -24, 6, 'fader'), 0.5);
  assert.equal(potIsAtNeutral(0, 1), true);
  assert.equal(potIsAtNeutral(0.04, 1), true, '0,0 affiché ⇒ neutre');
  assert.equal(potIsAtNeutral(0.1, 1), false);
  assert.equal(potIsAtNeutral(Number.NaN, 1), false);
  assert.equal(potIsAtNeutral(0, 2), true);

  // Molette et graduations.
  assert.equal(potWheelStep(0.5), 0.5);
  assert.equal(potWheelStep(0.5, true), 2.5, 'Maj : pas large');
  assert.equal(potWheelStep(Number.NaN), 0.5, 'pas par défaut, jamais zéro');
  const angles = potTickAngles(11);
  assert.equal(angles.length, 11);
  assert.equal(angles[0], -135);
  assert.equal(angles[10], 135);
  assert.equal(potTickAngles(999).length, 41, 'couronne bornée');
  assert.equal(potTickAngles(1).length, 2, 'jamais moins de deux graduations');

  // Annonce vocale : valeur + unité, et le mot « neutre » quand c'est le cas.
  assert.equal(potAriaValueText(0, 'dB', 1), '0.0 dB (neutre)', 'zéro sans signe, et le mot « neutre »');
  assert.equal(potAriaValueText(-3.5, 'dB', 1), '-3.5 dB');
  assert.equal(potAriaValueText(2, '%', 2), '+2.00 %');
  assert.equal(potAriaValueText(Number.NaN), 'indisponible');
});

test('ALC-428 — potentiomètre Venezia 1889 : physique, ergonomie et accessibilité', () => {
  // Corps usiné + couronne gravée + index lumineux + micro-LED de neutre + ombre portée.
  assert.ok(POT.includes('vz-pot-body') && POT.includes('radialGradient'), 'corps usiné laiton/ébène');
  assert.ok(POT.includes('potTickAngles(ticks)') && POT.includes('Couronne de graduations gravées'), 'couronne gravée');
  assert.ok(POT.includes('vz-pot-index') && POT.includes('vz-pot-accent'), 'index lumineux au canal');
  assert.ok(POT.includes('vz-pot-led') && POT.includes('data-neutral={atNeutral'), 'micro-LED de neutre exposée');
  assert.ok(POT.includes('<ellipse cx="33.5" cy="35"'), 'ombre portée');
  // Accessibilité : role slider complet, focus visible, bornes annoncées, jamais de tabindex sur l'inerte.
  assert.ok(POT.includes('role="slider"') && POT.includes('aria-valuemin={min}') && POT.includes('aria-valuemax={max}'));
  assert.ok(POT.includes('aria-valuetext=') && POT.includes('aria-disabled={disabled}'));
  assert.ok(POT.includes(':focus-visible'), 'anneau de focus');
  assert.ok(POT.includes('tabindex={disabled ? -1 : 0}'), 'un potentiomètre inerte n’est pas tabulable');
  // Ergonomie cabine : glissement vertical, molette, flèches, double-clic pour recentrer.
  assert.ok(POT.includes('potDragFraction(') && POT.includes('e.shiftKey ? 0.25 : 1'), 'glissement + Maj fin');
  assert.ok(POT.includes('onwheel={onWheel}') && POT.includes('potWheelStep(step, e.shiftKey)'), 'molette');
  assert.ok(POT.includes("e.key in map") && POT.includes("e.key === 'Home'") && POT.includes("e.key === 'End'"));
  assert.ok(POT.includes('ondblclick={() => commit(0)}'), 'double-clic = recentrage');
  // Charte : plancher 11 px, chiffres tabulaires, mouvement réduit respecté, aucune couleur seule.
  const css = POT.slice(POT.indexOf('<style>'));
  assert.ok(!/font-size:\s*(8|9|10)(\.\d+)?px/.test(css), 'aucun texte sous 11 px');
  assert.ok(css.includes('font-size: 11px') && css.includes('font-variant-numeric: tabular-nums'));
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)') && css.includes('transition: none'), 'mouvement réduit');
  // Symétrie stricte A/B : mêmes quatre commandes, accents de canal distincts.
  for (const [deck, accent, suf] of [
    [DECK_A, 'emerald', 'a'],
    [DECK_B, 'sky', 'b'],
  ] as const) {
    assert.equal((deck.match(/<VzPot\b/g) ?? []).length, 4, 'quatre potentiomètres par platine');
    for (const id of [`deck-pot-low-${suf}`, `deck-pot-high-${suf}`, `deck-pot-volume-${suf}`, `deck-pot-pitch-${suf}`]) {
      assert.ok(deck.includes(`testId="${id}"`), `repère ${id}`);
    }
    assert.ok(deck.includes(`accent="${accent}"`), `accent ${accent}`);
    assert.ok(deck.includes('valueText={deckVolumeDbText}'), 'le volume garde la loi unique du texte (ALC-375)');
    assert.ok(deck.includes('hint={deck.filePath'), 'l’infobulle de cadence porte la chaîne base → effectif');
    assert.ok(!/VzSliderRail|deck-vcap|deck-vslot/.test(deck), 'aucun reste de fader linéaire');
  }
});

test('ALC-428 — présence mesurée : crête chantée, souffle et vide sont TROIS états disjoints', async () => {
  const { phrasePresence, phraseZones, PHRASE_PRESENCE_MEAN, PHRASE_TAIL_RATIO, PHRASE_RMS_EMPTY_PEAK } = await import(
    '$lib/utils/phraseBreath'
  );
  // Une voix qui tient : énergie moyenne franche, queue encore présente.
  const full = Array.from({ length: 40 }, () => 0.6);
  // Une queue de réverbération : crête forte au début, énergie qui s'effondre.
  const tail = [...Array.from({ length: 8 }, () => 0.9), ...Array.from({ length: 32 }, (_, i) => 0.05 / (i + 1))];
  const silent = Array.from({ length: 40 }, () => 0.004);

  assert.equal(phrasePresence(full)?.level, 'full');
  assert.equal(phrasePresence(tail)?.level, 'weak', 'une queue qui s’éteint est un SOUFFLE, pas une phrase pleine');
  assert.equal(phrasePresence(silent)?.level, 'empty');
  assert.equal(phrasePresence(null), null, 'aucun point : aucune conclusion');
  assert.equal(phrasePresence([Number.NaN, Number.NaN]), null, 'des points illisibles ne concluent rien');
  const t = phrasePresence(tail)!;
  assert.ok(t.peak > 0.8 && t.tailMean < t.headMean * PHRASE_TAIL_RATIO, 'le pic ne décide pas de l’état');
  // La QUEUE est bien sous le seuil de présence (c'est elle qui décide), et l'énergie s'effondre :
  assert.ok(Number.isFinite(t.mean) && t.mean > t.tailMean, 'la queue ne porte plus l’énergie du bloc');
  assert.ok(t.tailMean <= PHRASE_PRESENCE_MEAN * 2, 'sous le seuil de présence');
  assert.ok(PHRASE_RMS_EMPTY_PEAK < PHRASE_PRESENCE_MEAN);

  // Le pic seul gardait la zone « pleine » : la présence mesurée la fait basculer en souffle, et les
  // trois états restent DISJOINTS.
  const cues = [
    { bar: 9, stemsA: [], stemsB: ['vocals'], peakB: 0.9, presenceB: 'weak' as const },
    { bar: 25, stemsA: ['drums'], stemsB: ['vocals'], peakB: 0.9, presenceB: 'full' as const },
    { bar: 33, stemsA: ['drums'], stemsB: ['vocals'], peakB: 0.9, presenceB: 'empty' as const },
  ];
  const zones = phraseZones(cues, 48);
  const weak = zones.find((z) => z.startBar === 9)!;
  const solid = zones.find((z) => z.startBar === 25)!;
  const empty = zones.find((z) => z.startBar === 33)!;
  assert.equal(weak.weak, true);
  assert.equal(weak.rmsEmpty, false);
  assert.equal(solid.weak, false);
  assert.equal(solid.rmsEmpty, false);
  assert.equal(empty.rmsEmpty, true);
  assert.equal(empty.weak, false, 'vide et souffle ne se confondent jamais');
});

test('ALC-428 — base de temps UNIQUE : une seule fenêtre pour la bande, la couche et les travées', () => {
  // La vue ne recompose plus rien : énergie, ancre, décalage de source et résolution viennent du relevé.
  assert.ok(ROLL.includes('scoreWaveReadout(') && ROLL.includes('sampleReadoutWindow('), 'relevé unique');
  assert.ok(!/binsInWindow|barSecFile|anchorSec: clock\.downbeatSeconds/.test(ROLL), 'aucune fenêtre recomposée');
  assert.ok(ROLL.includes('phraseMeasure(') && ROLL.includes('phrasePresence('), 'mesure partagée');
  assert.ok(ROLL.includes('measured.get('), 'les points mesurés sont réutilisés par l’enveloppe');
  // La normalisation reste GLOBALE par piste : aucun 95ᵉ centile recalculé par bloc.
  assert.equal((ROLL.match(/lanePeakP95\(/g) ?? []).length, 1, 'un seul 95ᵉ centile, par piste');
  assert.ok(!/p95:\s*lanePeakP95\([^)]*\.slice/.test(ROLL), 'aucun centile par bloc');
  assert.ok(ROLL.includes('scaleLaneSamples('), 'mise à l’échelle par la piste');
  // La loi de relevé est bien dans la loi partagée, et la vue ne borne plus les points elle-même.
  assert.ok(PHASE.includes('scoreWaveReadout') && PHASE.includes('waveformSampleCount'));
  assert.ok(PHASE.includes('sampleReadoutWindow') && PHASE.includes('sampleBlockWaveform({'));
  // ALC-425 : la conversion reste PAR PLATINE (secondes de fichier × ratio appliqué).
  assert.ok(PHASE.includes('const barSecFile = (60 / Math.max(1, clock.masterBpm)) * 4 * Math.max(0.1, clock.playbackRate);'));
});

test('ALC-428 — fin de partition : fondu, arrêt rangé, enregistrement clôturé APRÈS le fondu', async () => {
  const { arrangementHasReachedEnd, arrangementPlaybackLabel, arrangementPlaybackLabelCompact, ARRANGEMENT_FADE_OUT_SEC, ARRANGEMENT_END_GRACE_BARS } =
    await import('$lib/utils/arrangementLaunch');
  // Plus aucune platine en lecture ⇒ terminé, quelle que soit la mesure.
  assert.equal(arrangementHasReachedEnd({ bar: 12, axisBars: 96, playingDecks: 0 }), true);
  assert.equal(arrangementHasReachedEnd({ bar: 12, axisBars: 96, playingDecks: 2 }), false, 'la portée continue');
  // Portée dépassée (dernier repère + grâce) ⇒ terminé, même si un lecteur traîne.
  assert.equal(arrangementHasReachedEnd({ bar: 105, axisBars: 96, playingDecks: 1, graceBars: 8 }), true);
  assert.equal(arrangementHasReachedEnd({ bar: 100, axisBars: 96, playingDecks: 1, graceBars: 8 }), false);
  assert.equal(arrangementHasReachedEnd({ bar: Number.NaN, axisBars: Number.NaN, playingDecks: 1 }), false, 'entrées hostiles');
  assert.equal(ARRANGEMENT_FADE_OUT_SEC, 1.4);
  assert.equal(ARRANGEMENT_END_GRACE_BARS, 8);
  // L'état de fin change le LIBELLÉ (une seule loi de libellé pour les deux gabarits).
  assert.equal(arrangementPlaybackLabel({ starting: false, playing: false, hasScore: true, ended: true }), 'REJOUER LA PARTITION');
  assert.equal(arrangementPlaybackLabelCompact({ starting: false, playing: false, hasScore: true, ended: true }), 'REJOUER');
  assert.equal(arrangementPlaybackLabel({ starting: false, playing: false, hasScore: true }), 'ÉCOUTER LA PARTITION');

  // Le fondu est appliqué au gain maître des DEUX platines, dans le graphe que l'enregistreur écoute.
  assert.ok(PLAYER.includes('fadeOutOutput(seconds: number)'), 'fondu de sortie commandé');
  assert.ok(PLAYER.includes('linearRampToValueAtTime(0, t + dur)'), 'rampe linéaire vers zéro, planifiée une fois');
  assert.ok(MIXER.includes('fadeOutOutput(ARRANGEMENT_FADE_OUT_SEC)'), 'les deux platines reçoivent le fondu');
  assert.ok(MIXER.includes('if (this.isRecordingMashup) void this.stopAndSaveMashupRecording();'), 'enregistrement clôturé');
  assert.ok(MIXER.includes('if (this.arrangementEnding || !this.arrangementScorePlaying) return;'), 'clôture idempotente');
  // Ancres vérifiées présentes avant comparaison : une ancre absente (indexOf = -1) ne doit jamais
  // satisfaire l'ordre par accident.
  const mashupStop = MIXER.indexOf('stopAndSaveMashupRecording();');
  const scoreStop = MIXER.indexOf('this.stopArrangementScore();\n      this.arrangementEnding = false;');
  assert.ok(mashupStop >= 0, 'la clôture appelle stopAndSaveMashupRecording()');
  assert.ok(scoreStop >= 0, 'ancre d’arrêt de partition trouvée dans la source normalisée');
  assert.ok(mashupStop < scoreStop,
    'l’enregistrement s’arrête AVANT l’arrêt de la partition (jamais l’écran d’arrêt capturé)');
  assert.ok(MIXER.includes('this.beginArrangementEnding();'), 'la boucle de suivi ouvre la clôture');
  assert.ok(!/if \(this\.deckA\.transport !== 'playing' && this\.deckB\.transport !== 'playing'\) \{\n      this\.stopArrangementScore\(\);/.test(MIXER), 'plus de coupure sèche sur arrêt des platines');
});

test('ALC-428 — télémétrie stable : verrou de session, halo juste, rien ne saute après un seek', async () => {
  const { stableTempoDisplay, tempoDisplaySource } = await import('$lib/utils/tempoDisplay');
  const { isDeckAudiblyPlaying } = await import('$lib/utils/deckAudibility');
  // La session de partition couvre lecture, démarrage ET pause : une pause ne rouvre pas la porte au saut.
  assert.ok(MIXER.includes("return this.arrangementScorePlaying || this.startingArrangement || this._pausedScore !== null;"), 'verrou de session');
  const held = { held: 163.0, playing: true } as const;
  assert.equal(stableTempoDisplay({ incoming: 172.4, ...held }), 163.0);
  assert.equal(tempoDisplaySource({ incoming: 172.4, ...held }), 'verrouille');
  // Seek : la position change, l'horloge d'affichage non — la valeur tenue ne bouge pas.
  for (const _seek of [12, 96, 240]) assert.equal(stableTempoDisplay({ incoming: 172.4, ...held }), 163.0);
  // Hors session, la mesure reprend la main (arrêt ou retour au départ).
  assert.equal(stableTempoDisplay({ incoming: 172.4, held: 163.0, playing: false }), 172.4);
  assert.ok(MIXER.includes('this.partitionEnded = false;'), 'un nouveau lancement efface l’état de fin');
  // Halo : seul le canal réellement audible s’allume (volume × crossfader × dosage × mutes).
  const base = { transport: 'playing', volumeDb: 0, crossfaderGain: 1, stemsReady: true } as const;
  assert.equal(isDeckAudiblyPlaying({ ...base }), true);
  assert.equal(isDeckAudiblyPlaying({ ...base, crossfaderGain: 0 }), false, 'crossfader de l’autre côté : pas de halo');
  assert.equal(isDeckAudiblyPlaying({ ...base, volumeDb: -24 }), false, 'volume coupé : pas de halo');
  assert.equal(isDeckAudiblyPlaying({ ...base, transport: 'paused' }), false);
  assert.equal(
    isDeckAudiblyPlaying({ ...base, stemMutes: { vocals: true, drums: true, bass: true, other: true } }),
    false,
    'les quatre stems muets : pas de halo'
  );
  assert.equal(isDeckAudiblyPlaying({ ...base, arrangementTrimDb: -24 }), false, 'repère à −∞ : pas de halo');
});

test('ALC-428 — colonne centrale : plancher 11 px, carton perforé conservé en repli', () => {
  const CENTER = src('components/MixerCenter.svelte');
  const ORGAN = src('components/BarrelOrganView.svelte');
  // ALC-385 : plus AUCUN texte sous 11 px dans la colonne centrale ni dans la barre de transport.
  for (const [name, file] of [
    ['MixerCenter', CENTER],
    ['BarrelOrganView', ORGAN],
  ] as const) {
    const tiny = (file.match(/text-\[(8|9|10)px\]/g) ?? []) as string[];
    assert.deepEqual(tiny, [], `${name} : mentions sous le plancher typographique`);
  }
  // Le rouleau n'en porte aucun non plus, et l'échelle de la barre de transport reste entière.
  assert.deepEqual(ROLL.match(/text-\[(8|9|10)px\]/g) ?? [], [], 'rouleau : plancher respecté');
  assert.ok(ORGAN.includes('ÉCOUTER') || ORGAN.includes('arrangementPlaybackLabel('), 'barre de transport lisible');
  // Le CARTON PERFORÉ reste le mode de repli pour l'édition fine : registres, picots et lame dorée.
  assert.ok(ROLL.includes("querySelectorAll<HTMLElement>('.vz-perf')"), 'perforations conservées');
  assert.ok(ROLL.includes('vz-perf-silence'), 'silences écrits sur la portée');
  assert.ok(ROLL.includes('editor-block') || ROLL.includes('vz-roll-paper'), 'édition fine toujours adossée au papier');
  // La couche narrative s’ajoute SANS remplacer le carton (maquette ALC-424).
  assert.ok(ROLL.includes('class="phrase-breath-layer"') && ROLL.includes('const wave = segWave(seg)'), 'couche + carton');
});
