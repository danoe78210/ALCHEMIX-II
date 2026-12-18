// ALC-325 : tests `node --test` de la normalisation d'octave du Deck B (BPM affiché ↔ BPM utilisé)
// et de la longueur d'intro instrumentale du profil OST × Rock.
// Lancement : node --import ./tests/loader.mjs --test tests/tempoOctaveDeckB.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeNormalizedTempoRatio,
  normalizeOctaveBpm,
  normalizePlaybackRate,
  octaveCoherence,
  PLAYBACK_RATE_MAX,
  PLAYBACK_RATE_MIN,
} from '$lib/utils/tempo';
import {
  OST_ENTRY_MAX_MEASURES,
  OST_INTRO_MAX_MEASURES_ROCK,
  computeContinuousOstMashupPlan,
  mashupClashVerdict,
  sequenceTeardownReset,
} from '$lib/audio/stemMix';

test('ALC-325 : une SEULE politique d’octave — 163,0 vs 96,2 → 81,5 (÷2), jamais 163', () => {
  // Le cas du ticket : rapport ×1,694 (croche pointée / triolet) — ALC-211 le laissait passer alors
  // qu'ALC-212 le repliait : l'affichage gardait 163,0 pendant que le moteur jouait 81,5.
  assert.equal(normalizeOctaveBpm(96.2, 163), 81.5, 'candidat replié ÷2');
  // La politique d'octave est la MÊME des deux côtés (l'affichage et le moteur lisent une seule valeur).
  const unified = computeNormalizedTempoRatio(163, 96.2).effectiveSourceBpm;
  assert.equal(normalizeOctaveBpm(96.2, 163), unified, 'normalizeOctaveBpm ≡ politique du moteur');
  // Bande intermédiaire ×1,5 (ratio 1,4–1,6) : repliée elle aussi une seule fois.
  assert.equal(normalizeOctaveBpm(100, 150), 75, '×1,5 → ÷2 → 75');
  assert.equal(normalizeOctaveBpm(150, 100), 200, '÷1,5 → ×2 → 200');
  // Multi-octaves : 240 vs 60 (×4) → replié jusqu'à 60.
  assert.equal(normalizeOctaveBpm(60, 240), 60, '×4 → ÷4 → 60');
  // Aucune régression sur les cas de la bande historique ni sur les tempos proches.
  assert.equal(normalizeOctaveBpm(86.3, 166.1), 83.05);
  assert.equal(normalizeOctaveBpm(120, 240), 120);
  assert.equal(normalizeOctaveBpm(90, 200), 100);
  assert.equal(normalizeOctaveBpm(140, 150), 150, 'ratio 1,071 : aucun repli');
  assert.equal(normalizeOctaveBpm(120, 120), 120);
  // Entrées dégénérées : jamais NaN, aucun calcul sur un tempo non positif.
  assert.equal(normalizeOctaveBpm(0, 163), 163);
  assert.equal(normalizeOctaveBpm(96.2, 0), 0);
  assert.ok(Number.isFinite(normalizeOctaveBpm(Number.NaN, 163)));
});

test('ALC-325 : verdict d’octave du Deck B — BPM brut, BPM joué, facteur et rapport croisé', () => {
  // ① Cas du ticket : B hors octave au-dessus de A.
  const v = octaveCoherence({ referenceBpm: 96.2, candidateBpm: 163 });
  assert.equal(v.rawBpm, 163);
  assert.equal(v.normalizedBpm, 81.5, 'BPM réellement utilisé par le moteur');
  assert.equal(v.folded, true);
  assert.equal(v.octaveFactor, 0.5, 'facteur appliqué au candidat : ÷2 (il était trop haut)');
  assert.equal(v.cross, '×2', 'relation musicale détectée : ×2');
  assert.ok(v.playedRatio >= PLAYBACK_RATE_MIN && v.playedRatio <= PLAYBACK_RATE_MAX, 'lecture dans le garde-fou');
  assert.ok(Math.abs(v.playedRatio - normalizePlaybackRate(96.2 / 81.5)) < 5e-4, 'lecture = ratio normalisé borné');
  assert.ok(v.note && v.note.includes('163') && v.note.includes('81.5'), `chip lisible : ${v.note}`);
  // ② B sous l'octave de A (demi-tempo) : B est doublé pour jouer (facteur 2), et la relation
  //    musicale lue est « B = A ÷2 » → le libellé de la chip l'annonce tel quel.
  const half = octaveCoherence({ referenceBpm: 163, candidateBpm: 86.3 });
  assert.equal(half.folded, true);
  assert.equal(half.octaveFactor, 2, 'facteur appliqué au candidat : ×2 (il était trop bas)');
  assert.equal(half.cross, '÷2', 'relation musicale lue : le Deck B est au demi-tempo de A');
  assert.equal(half.normalizedBpm, 172.6);
  // ③ Relation ×1,5 (ratio 1,5 exactement) : repliée et nommée ×1,5.
  const dotted = octaveCoherence({ referenceBpm: 100, candidateBpm: 150 });
  assert.equal(dotted.cross, '×1.5');
  assert.equal(dotted.normalizedBpm, 75);
  // ④ Tempos proches : AUCUN repli, aucune chip affichée, aucun avertissement.
  const near = octaveCoherence({ referenceBpm: 122, candidateBpm: 130 });
  assert.equal(near.folded, false);
  assert.equal(near.cross, '=');
  assert.equal(near.note, null);
  assert.equal(near.normalizedBpm, 130, 'BPM brut conservé quand l’octave est déjà la bonne');
  assert.equal(near.severe, false);
  // ⑤ Écart natif extrême mais non octave (107 vs 165) : replié (82,5) ET signalé comme sévère.
  const severe = octaveCoherence({ referenceBpm: 107, candidateBpm: 165 });
  assert.equal(severe.severe, true);
  assert.ok(severe.nativeDeltaPct > 25, `écart natif signalé (${severe.nativeDeltaPct} %)`);
  assert.ok(severe.playedRatio >= PLAYBACK_RATE_MIN && severe.playedRatio <= PLAYBACK_RATE_MAX);
  // ⑥ Coherence de la chip avec le calage réellement appliqué : le BPM normalisé reproduit
  //    exactement le playbackRate borné du moteur.
  for (const [ref, cand] of [[96.2, 163], [163, 86.3], [100, 150], [107, 165], [120, 120]] as Array<[number, number]>) {
    const c = octaveCoherence({ referenceBpm: ref, candidateBpm: cand });
    // La tolérance couvre l'arrondi au 1/10000 du ratio par le helper unique (ALC-212).
    assert.ok(Math.abs(c.playedRatio - normalizePlaybackRate(ref / c.normalizedBpm)) < 5e-4, `cohérence ${ref}/${cand}`);
  }
  // ⑦ Entrées non finies : aucune exception, verdict neutre.
  const bad = octaveCoherence({ referenceBpm: Number.NaN, candidateBpm: Number.NaN });
  assert.ok(Number.isFinite(bad.rawBpm) && Number.isFinite(bad.normalizedBpm));
});

test('ALC-325 : l’écart de tempo d’un duo simplement à l’octave n’est plus un « clash »', () => {
  // Avant : 163 vs 96,2 comptait 69 % d'écart (ratio brut) → allègement « clash » à tort.
  const octavePair = mashupClashVerdict({ camelotA: '8A', camelotB: '8A', bpmA: 96.2, bpmB: 163 });
  assert.notEqual(octavePair.severity, 'clash', 'un duo à l’octave ne déclenche plus le conflit maximal');
  assert.ok(octavePair.tempoDelta < 0.2, `écart mesuré après repli d’octave (${octavePair.tempoDelta})`);
  // L'écart RESIDUEL (18 % sur ce couple) reste une tension : le mix est allégé modérément.
  assert.equal(octavePair.severity, 'tension');
  // Un vrai décalage (148 vs 120, ratio 1,23 : aucune octave) reste un conflit franc.
  const real = mashupClashVerdict({ camelotA: '8A', camelotB: '8A', effectiveBpmA: 120, effectiveBpmB: 148 });
  assert.equal(real.severity, 'clash');
  assert.ok(real.tempoDelta > 0.23 && real.tempoDelta < 0.24);
  // Clés éloignées : verdict inchangé (aucune régression sur l’harmonie).
  const keyed = mashupClashVerdict({ camelotA: '8A', camelotB: '3A', bpmA: 120, bpmB: 122 });
  assert.equal(keyed.severity, 'clash');
});

test('ALC-325 : intro instrumentale bornée à 4 mesures quand le Deck secondaire porte une voix principale', () => {
  const bpm = 120;
  const measureSec = 4 * (60 / bpm); // 2 s
  const base = {
    ostBpm: bpm,
    vocalBpm: bpm,
    gridOffsetMs: 0,
    ostEntryHintSeconds: 60, // l'OST « voudrait » entrer à 1 min
    vocalStartHintSeconds: 40,
    ostDurationSeconds: 200,
    vocalDurationSeconds: 200,
    ostFirstDownbeatSeconds: 0.18,
    vocalFirstDownbeatSeconds: 0.42,
  };
  // ① Profil OST × Rock (voix principale) : plafond 4 mesures (~8 s à 120 BPM).
  const rock = computeContinuousOstMashupPlan({ ...base, introInstrumentalMaxMeasures: OST_INTRO_MAX_MEASURES_ROCK });
  assert.ok(rock.entryDelayMeasures <= OST_INTRO_MAX_MEASURES_ROCK, `délai ≤ 4 mesures (${rock.entryDelayMeasures})`);
  assert.ok(
    rock.ostEntrySeconds - 0.18 <= OST_INTRO_MAX_MEASURES_ROCK * measureSec + 1e-6,
    `entrée ≤ 8 s après le downbeat (${rock.ostEntrySeconds} s)`
  );
  assert.ok(rock.ostEntrySeconds < 12, `aucune intro interminable (${rock.ostEntrySeconds} s)`);
  // ② Profil standard (aucun plafond transmis) : plafond historique de 8 mesures conservé (ALC-320).
  const std = computeContinuousOstMashupPlan(base);
  assert.ok(std.entryDelayMeasures <= OST_ENTRY_MAX_MEASURES);
  assert.ok(std.entryDelayMeasures >= rock.entryDelayMeasures, 'le profil Rock entre au plus tôt');
  // ③ La quantification reste alignée sur les blocs de 4 mesures, et le joint vocal/phrase est préservé.
  const blocks = (rock.ostEntrySeconds - 0.18) / (16 * (60 / bpm));
  assert.equal(blocks, Math.round(blocks), `entrée sur la grille de 4 mesures (${blocks})`);
  assert.ok(rock.vocalStartSeconds >= 0.42 - 1e-6, 'le vocal reste ancré sur son downbeat');
  // ④ Plafond dégénéré : une valeur absurde ne casse pas le plan (au moins 1 mesure).
  const tiny = computeContinuousOstMashupPlan({ ...base, introInstrumentalMaxMeasures: -5 });
  assert.ok(Number.isFinite(tiny.ostEntrySeconds) && tiny.entryDelayMeasures >= 0);
  // ⑤ Non-régression fin de séquence : l'état canonique reste complet.
  const reset = sequenceTeardownReset({ reverbWet: 0.1 });
  assert.equal(reset.contextualDuckActive, false);
  assert.deepEqual(reset.stemModifiers, { A: {}, B: {} });
  assert.equal(reset.playing, false);
});
