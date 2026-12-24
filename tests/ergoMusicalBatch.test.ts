// ALC-426 — Lot ergonomique et musical (audit croisé Ergonome + Danoé) : stabilité de la télémétrie de
// Deck B, portée du Rouleau allégée, attaques/queues vocales repérées, score de risque musical.
// Lancement : node --import ./tests/loader.mjs --test tests/ergoMusicalBatch.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  octaveFactorLabel,
  stableOctaveFactor,
  stableTempoDisplay,
  tempoDisplaySource,
  tempoLabel,
  TEMPO_DISPLAY_TOLERANCE_PCT,
} from '$lib/utils/tempoDisplay';
import {
  camelotRingDistance,
  collisionRisk,
  densityRisk,
  musicalRiskScore,
  phraseDriftRisk,
  RISK_HIGH_THRESHOLD,
  RISK_MAX,
  RISK_MEDIUM_THRESHOLD,
  RISK_MIN,
  riskMeasuredCount,
  riskValueLabel,
  vocalOverlapBars,
  vocalSpansFromTimeline,
} from '$lib/utils/musicalRisk';
import { phraseMarkers, phraseZones } from '$lib/utils/phraseBreath';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');
const TELEMETRY = read('../src/lib/components/RhythmKeyTelemetry.svelte');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');

test('ALC-426 — Deck B : l’affichage du BPM ne saute plus pendant la lecture', () => {
  // En lecture, une mesure qui s'écarte de plus de la tolérance est ignorée au profit de la valeur tenue.
  const playing = { held: 163.0, playing: true } as const;
  assert.equal(stableTempoDisplay({ incoming: 172.4, ...playing }), 163.0, 'saut 163,0 → 172,4 absorbé');
  assert.equal(tempoDisplaySource({ incoming: 172.4, ...playing }), 'verrouille');
  // Une mesure COHÉRENTE (dans la tolérance) est adoptée : le verrou ne ment pas sur une vraie variation.
  assert.equal(stableTempoDisplay({ incoming: 164.0, ...playing }), 164.0, 'variation réelle adoptée');
  assert.equal(tempoDisplaySource({ incoming: 164.0, ...playing }), 'mesure');
  // Hors lecture, la mesure reprend toujours la main.
  assert.equal(stableTempoDisplay({ incoming: 172.4, held: 163.0, playing: false }), 172.4);
  // Aucune valeur tenue, ou tempo nul : jamais NaN, jamais un zéro affiché.
  assert.equal(stableTempoDisplay({ incoming: 172.4, held: null, playing: true }), 172.4);
  assert.equal(stableTempoDisplay({ incoming: 0, held: 163.0, playing: true }), 163.0, 'mesure nulle : on tient');
  assert.equal(stableTempoDisplay({ incoming: Number.NaN, held: 120, playing: true }), 120);
  assert.equal(stableTempoDisplay({ incoming: 120, held: Number.NaN, playing: true }), 120);
  assert.ok(Number.isFinite(stableTempoDisplay({ incoming: Number.NaN, held: null, playing: true })));
  // Tolérance explicite respectée, et facteur d'octave sous la même loi.
  assert.equal(stableTempoDisplay({ incoming: 101.4, held: 100, playing: true, tolerancePct: 0.5 }), 100);
  assert.equal(stableTempoDisplay({ incoming: 101.4, held: 100, playing: true }), 101.4);
  assert.equal(TEMPO_DISPLAY_TOLERANCE_PCT, 1.5);
  assert.equal(stableOctaveFactor({ incoming: 2, held: 1, playing: true }), 1, 'octave tenue en lecture');
  assert.equal(stableOctaveFactor({ incoming: 2, held: 1, playing: false }), 2);
  assert.equal(stableOctaveFactor({ incoming: 0, held: 0, playing: true }), 1, 'facteur illisible → ×1');
  assert.equal(octaveFactorLabel(2), '×2');
  assert.equal(octaveFactorLabel(0.5), '÷2');
  assert.equal(octaveFactorLabel(1), '×1');
  assert.equal(octaveFactorLabel(Number.NaN), '×1');
  assert.equal(tempoLabel(163.04), '163.0 BPM');
  assert.equal(tempoLabel(0), '— BPM');
  assert.equal(tempoLabel(Number.NaN), '— BPM');

  // Câblage : la vue lit la loi partagée, le store verrouille aux valeurs qui sonnent.
  assert.ok(TELEMETRY.includes('stableDisplayBpm({'), 'la télémétrie passe par la loi');
  assert.ok(TELEMETRY.includes('mixerStore.lockedBpmFor(deck.id)'), 'valeur tenue lue au store');
  assert.ok(TELEMETRY.includes('octaveFactorLabel(mixerStore.octaveFactorDisplayB)'), 'octave affichée et verrouillée');
  assert.ok(MIXER.includes('bpmDisplayFor(id: DeckId): number'), 'lecture par platine côté store');
  assert.ok(MIXER.includes('this._arrLockedBpmB = this.effectiveBpmB || target;'), 'verrou posé au lancement');
});

test('ALC-426 — portée du Rouleau : plus de `SILENCE` répété, un marqueur sobre à la place', () => {
  // Le mot n'est plus écrit sur chaque registre inactif…
  assert.ok(!ROLL.includes('>SILENCE<'), 'aucun libellé SILENCE répété');
  assert.ok(!/class="vz-perf-silence-txt"/.test(ROLL) || !ROLL.includes('SILENCE</span>'), 'le mot a disparu du rendu');
  // …la marque sobre le remplace, et l'information reste accessible.
  assert.ok(ROLL.includes("class=\"vz-perf-silence {row.deck === 'A' ? 'a' : 'b'}\""), 'marque de silence conservée');
  assert.ok(ROLL.includes('border-top: 1px dashed'), 'trait pointillé');
  assert.ok(ROLL.includes(".vz-perf-silence::after") && ROLL.includes('repeating-linear-gradient(90deg'), 'pulsation fine en fin de travée');
  assert.ok(
    ROLL.includes('ce registre ne joue rien (silence écrit par la partition)'),
    'l’information reste accessible en infobulle'
  );
  assert.ok(ROLL.includes('data-testid={`register-silence-${row.deck}-${row.stem}-${c.bar}`}'), 'marque repérable pour les tests');
  // Le texte restant est bien là où un événement musical existe (picots, libellés de repère).
  assert.ok(ROLL.includes('class="vz-roll-chapter-label"') && ROLL.includes('vz-perf'), 'les picots et libellés restent');
  // Plancher typographique du bloc de télémétrie (ALC-385) : plus rien sous 11 px.
  const tiny = TELEMETRY.match(/text-\[(8|9|10)px\]/g) ?? [];
  assert.deepEqual(tiny, [], 'aucun texte sous 11 px dans la télémétrie Rythme & Clé');
  assert.ok(TELEMETRY.includes('text-[11px]'), 'les mentions lisibles sont à 11 px minimum');
});

test('ALC-426 — Score de Risque Musical : trois indicateurs bornés, jamais de NaN', () => {
  // Collision : distance sur la roue, relative majeur/mineur comptée comme une marche douce.
  assert.equal(camelotRingDistance('8A', '8A'), 0);
  assert.equal(camelotRingDistance('8A', '8B'), 1);
  assert.equal(camelotRingDistance('8A', '10A'), 2);
  assert.equal(camelotRingDistance('8A', '2A'), 6);
  assert.equal(camelotRingDistance('8A', '—'), null);
  assert.equal(camelotRingDistance(null, '8A'), null);
  assert.equal(collisionRisk('8A', '8A').value, 0);
  assert.equal(collisionRisk('8A', '8A').level, 'faible');
  assert.equal(collisionRisk('8A', '14A').level, 'inconnu', 'clé illisible : jamais un zéro trompeur');
  assert.ok((collisionRisk('8A', '2A').value ?? 0) >= RISK_HIGH_THRESHOLD);
  assert.ok(collisionRisk('8A', '10A').detail.includes('2 crans'));
  // Une clé illisible n'est JAMAIS repliée sur une tonalité par défaut (`parseCamelot` le ferait).
  assert.equal(camelotRingDistance('', '8A'), null);
  assert.equal(camelotRingDistance('zz', '8A'), null);
  assert.equal(camelotRingDistance('13A', '8A'), null);

  // Dérive de phrasé : écart de tempo normalisé, saturation au seuil.
  assert.equal(phraseDriftRisk(91.6, 91.6).value, 0);
  assert.equal(phraseDriftRisk(163.0, 172.4).level, 'moyen', '5,5 % d’écart : tension réelle, encore lisible');
  assert.ok((phraseDriftRisk(163.0, 172.4).value ?? 0) > RISK_MEDIUM_THRESHOLD);
  assert.equal(phraseDriftRisk(160, 180).level, 'eleve', '11 % : la grille et le phrasé se décalent franchement');
  assert.equal(phraseDriftRisk(120, 0).level, 'inconnu');
  assert.equal(phraseDriftRisk(null, 120).level, 'inconnu');

  // Densité : recouvrement réel des plages chantées sur la portée.
  assert.equal(vocalOverlapBars([{ startBar: 9, endBar: 16 }], [{ startBar: 9, endBar: 16 }]), 8);
  assert.equal(vocalOverlapBars([{ startBar: 9, endBar: 16 }], [{ startBar: 17, endBar: 24 }]), 0);
  assert.equal(vocalOverlapBars([{ startBar: 9, endBar: 20 }], [{ startBar: 13, endBar: 16 }]), 4);
  assert.equal(vocalOverlapBars(null, null), 0);
  assert.equal(densityRisk([], [], 48).level, 'inconnu', 'aucune plage : densité non calculable');
  assert.equal(densityRisk([{ startBar: 1, endBar: 48 }], [{ startBar: 1, endBar: 48 }], 48).value, RISK_MAX);
  assert.equal(densityRisk([{ startBar: 1, endBar: 8 }], [], 48).value, 0);

  // Plages déduites de la timeline RÉELLE (repères consécutifs = une phrase).
  const spans = vocalSpansFromTimeline(
    [
      { bar: 9, deckB: ['vocals'] },
      { bar: 17, deckB: ['vocals'] },
      { bar: 25, deckB: [] },
      { bar: 33, deckB: ['vocals'], deckA: ['vocals'] },
    ],
    'B'
  );
  // Un repère dure jusqu'au suivant : la voix écrite à M9 (repère suivant M25) couvre M9..M24, et le
  // dernier repère va jusqu'à l'axe. Sans axe connu, il s'arrête sur sa propre mesure (durée non inventée).
  assert.deepEqual(spans, [
    { startBar: 9, endBar: 24 },
    { startBar: 33, endBar: 33 },
  ]);
  assert.deepEqual(
    vocalSpansFromTimeline(
      [{ bar: 9, deckB: ['vocals'] }, { bar: 17, deckB: ['vocals'] }, { bar: 25, deckB: [] }, { bar: 33, deckB: ['vocals'] }],
      'B',
      48
    ),
    [
      { startBar: 9, endBar: 24 },
      { startBar: 33, endBar: 48 },
    ]
  );
  assert.deepEqual(vocalSpansFromTimeline([{ bar: 33, deckB: [], deckA: ['vocals'] }], 'A'), [{ startBar: 33, endBar: 33 }]);
  assert.deepEqual(vocalSpansFromTimeline(null, 'A'), []);

  // Le score complet : borné, jamais NaN, même sur des entrées hostiles.
  const hostile = musicalRiskScore({ camelotA: '', camelotB: 'zz', bpmA: Number.NaN, bpmB: -4, spansA: null, spansB: undefined }, Number.NaN);
  for (const indicator of [hostile.collision, hostile.phraseDrift, hostile.density]) {
    assert.ok(indicator.value === null || (indicator.value >= RISK_MIN && indicator.value <= RISK_MAX && Number.isFinite(indicator.value)));
    assert.ok(indicator.detail.length > 8, 'chaque indicateur s’explique');
  }
  assert.equal(riskMeasuredCount(hostile), 0, 'aucune source : 0/3 mesurés, et on le dit');
  const full = musicalRiskScore(
    {
      camelotA: '8A',
      camelotB: '11B',
      bpmA: 91.6,
      bpmB: 89.6,
      spansA: [{ startBar: 33, endBar: 40 }],
      spansB: [{ startBar: 9, endBar: 48 }],
    },
    104
  );
  assert.equal(riskMeasuredCount(full), 3);
  assert.equal(riskValueLabel(full.collision), String(full.collision.value));
  assert.equal(riskValueLabel(collisionRisk(null, null)), '—');
  assert.ok(RISK_MEDIUM_THRESHOLD < RISK_HIGH_THRESHOLD);
});

test('ALC-426 — attaques et queues vocales : repères discrets, états d’ALC-425 intacts', () => {
  const zones = phraseZones(
    [
      { bar: 1, stemsA: ['drums', 'bass', 'other'], stemsB: [] },
      { bar: 9, stemsA: ['drums', 'bass'], stemsB: ['vocals'], peakB: 0.82 },
      { bar: 25, stemsA: ['drums', 'bass'], stemsB: ['vocals'], peakB: 0.12 },
      { bar: 41, stemsA: ['drums', 'bass', 'other'], stemsB: [] },
    ],
    48
  );
  const full = zones.find((z) => z.startBar === 9)!;
  const weak = zones.find((z) => z.startBar === 25)!;
  const inst = zones.find((z) => z.startBar === 1)!;
  assert.deepEqual(phraseMarkers(full).attack, { bar: 9, bars: 1, peak: 0.82 });
  assert.equal(phraseMarkers(full).tail, null, 'phrase pleine : aucune queue marquée');
  assert.ok(phraseMarkers(weak).attack, 'l’attaque d’une voix faible est marquée');
  assert.deepEqual(phraseMarkers(weak).tail, { bar: 33, bars: 8 }, 'queue de réverbération sur la fin de la zone');
  assert.equal(phraseMarkers(inst).attack, null, 'aucune voix : aucun repère inventé');
  assert.equal(phraseMarkers(inst).tail, null);
  // Les trois états d'ALC-425 restent disjoints.
  assert.equal(weak.weak, true);
  assert.equal(weak.rmsEmpty, false);
  assert.equal(full.weak, false);
  // Câblage dans le rouleau.
  assert.ok(ROLL.includes('phraseMarkers(zone)'), 'marqueurs calculés par la loi');
  assert.ok(ROLL.includes('class="phrase-attack {mark.deck === \'A\' ? \'a\' : \'b\'}"'), 'attaque rendue');
  assert.ok(ROLL.includes('class="phrase-tail {mark.deck === \'A\' ? \'a\' : \'b\'}"'), 'queue rendue');
  // Score de risque affiché près de la génération, à 11 px et en chiffres tabulaires.
  assert.ok(ORGAN.includes('data-testid="risk-score"'), 'score présent dans la vue 03');
  for (const id of ['risk-collision', 'risk-drift', 'risk-density']) {
    assert.ok(ORGAN.includes(`data-testid="${id}"`), `pastille ${id}`);
  }
  assert.ok(ORGAN.includes('musicalRiskScore(') && ORGAN.includes("mixerStore.bpmDisplayFor('B')"), 'télémétrie réelle');
  const css = ORGAN.slice(ORGAN.indexOf('.vz-risk {'));
  assert.ok(css.includes('font-size: 11px') && css.includes('font-variant-numeric: tabular-nums'), '11 px tabulaires');
  assert.ok(!/font-size:\s*(8|9|10)(\.\d+)?px/.test(css.slice(0, 1600)), 'aucun texte sous 11 px');
  assert.ok(ORGAN.includes('GÉNÉRER PARTITION'), 'le bouton de génération reste en action primaire');
});
test('ALC-426 — hiérarchie des commandes : transport primaire, compteur groupé, suppression isolée', () => {
  // Transport : la lecture porte le laiton (action primaire), ARRÊT M1 reste secondaire et lisible.
  assert.ok(ORGAN.includes("cap=\"brass\""), 'action primaire en laiton');
  assert.ok(ORGAN.includes('>ARRÊT M1</VzKey>') && ORGAN.includes("cap=\"ivory\""), 'ARRÊT M1 en action secondaire');
  assert.ok(ORGAN.includes('aria-label="Partition — génération et édition"'), 'les actions de partition sont groupées');
  // Les indicateurs forment UNE barre compacte (un seul conteneur), pas des badges dispersés.
  assert.equal((ORGAN.match(/class="vz-risk"/g) ?? []).length, 1, 'un seul groupe de pastilles');
  assert.ok(ORGAN.includes("class=\"vz-risk\" role=\"group\" aria-label=\"Score de risque musical\""), 'groupe nommé');
  // L'action destructive est séparée de SAUVER (pied de vue) et porte son propre repère.
  assert.ok(ORGAN.includes('data-testid="organ-effacer"'), 'suppression repérable');
  assert.ok(ORGAN.includes('séparés pour éviter un clic fatal'), 'séparation documentée dans la feuille de style');
  assert.ok(ORGAN.includes('onclick={() => mixerStore.clearArrangementScore()}'), 'effacement explicite');
  // Aucun texte de la vue ne passe sous le plancher typographique de 11 px dans les nouveaux blocs.
  const riskCss = ORGAN.slice(ORGAN.indexOf('.vz-risk {'), ORGAN.indexOf('.vz-organ-rail {'));
  assert.deepEqual(riskCss.match(/font-size:\s*(8|9|10)(\.\d+)?px/g) ?? [], [], 'pastilles ≥ 11 px');
});
