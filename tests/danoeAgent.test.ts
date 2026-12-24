// ALC-386 — AGENT DANOE : contrat de sortie et lois acoustiques.
// Ce test ne vérifie pas « un fichier contient une chaîne » : il fait passer les partitions livrées
// par Danoe dans le VALIDATEUR RÉEL du moteur (`parseAndValidateArrangementScore`) et vérifie
// ensuite, sur l'objet retourné, les lois que Danoe ne viole jamais.
// Lancement : node --import ./tests/loader.mjs --test tests/danoeAgent.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';
import {
  OCTAVE_DOUBLE_MAX,
  OCTAVE_DOUBLE_MIN,
  OCTAVE_HALF_MAX,
  OCTAVE_HALF_MIN,
  PLAYBACK_RATE_MAX,
  PLAYBACK_RATE_MIN,
  TEMPO_NATIVE_WARN_PCT,
} from '$lib/utils/tempo';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const DOC = read('../docs/agents/danoe.md');
/** Prose normalisée : l'apostrophe droite et la typographique sont la même intention. */
const flat = (text: string) => text.replace(/[\u2019]/g, "'");
const EX_OST = read('../docs/agents/danoe.exemple.json');
const EX_CALL = read('../docs/agents/danoe.exemple-call-response.json');

function parse(raw: string) {
  const res = parseAndValidateArrangementScore(raw);
  assert.equal(res.ok, true, res.ok ? '' : `le moteur refuse la partition : ${res.error}`);
  if (!res.ok) throw new Error('inatteignable');
  return res.score;
}

for (const [nom, raw] of [
  ['OST × voix', EX_OST],
  ['appel-réponse', EX_CALL],
] as const) {
  test(`Danoe (${nom}) : la partition livrée passe le moteur SANS correction`, () => {
    const score = parse(raw);
    // Ce que le validateur conserve : version, titre, tempo, crossfader, platines, EQ, timeline.
    assert.equal(score.version, '1.0');
    assert.ok(score.title.length > 0);
    assert.ok((score.masterBpm ?? 0) > 0, 'tempo maître renseigné');
    assert.equal(score.crossfader, 0.5);
    assert.ok(score.deckA?.role && score.deckB?.role, 'les deux rôles sont déclarés');
    assert.ok((score.deckB?.entryBar ?? 999) <= 17, 'entrée vocale dans les 16 premières mesures (loi 8)');
    // Le passe-haut est lu sous sa forme NICHÉE : c'est la seule que le mixer lit.
    assert.ok(score.eq?.hpfHz && typeof score.eq.hpfHz === 'object', 'eq.hpfHz en { A, B }');
    assert.ok(score.timeline.length >= 6 && score.timeline.length <= 12, 'arc compact de 6 à 12 repères');
    // Les repères sont croissants et tombent sur des frontières de phrase (multiples de 4).
    for (let i = 1; i < score.timeline.length; i += 1) {
      assert.ok(score.timeline[i].bar > score.timeline[i - 1].bar, 'mesures strictement croissantes');
    }
    for (const cue of score.timeline) {
      assert.equal((cue.bar - 1) % 4, 0, `M${cue.bar} n'est pas une frontière de phrase (loi 4)`);
    }
    // Lois 1 et 10 : jamais deux sub-basses, jamais deux batteries.
    for (const cue of score.timeline) {
      assert.ok(!(cue.deckA.includes('drums') && cue.deckB.includes('drums')), `M${cue.bar} : drums des deux côtés`);
      assert.ok(!(cue.deckA.includes('bass') && cue.deckB.includes('bass')), `M${cue.bar} : bass des deux côtés`);
    }
  });
}

test('Danoe : l’appel-réponse n’est jamais un doublon de voix non déclaré', () => {
  const score = parse(EX_CALL);
  assert.equal(score.archetype, 'call-response', 'l’archétype déclare l’intention');
  const doubles = score.timeline.filter((c) => c.deckA.includes('vocals') && c.deckB.includes('vocals'));
  // Une seule superposition assumée — le climax — et c’est l’archétype qui l’autorise.
  assert.equal(doubles.length, 1, 'une seule superposition de voix');
  assert.equal(doubles[0].bar, 25, 'la superposition est le climax');
  // Hors climax, les voix s’alternent réellement (aucune mesure à deux voix).
  for (const cue of score.timeline) {
    if (cue.bar === 25) continue;
    assert.ok(!(cue.deckA.includes('vocals') && cue.deckB.includes('vocals')), `M${cue.bar} : deux voix sans intention`);
  }
});

test('Danoe : le tissu de B est filtré passe-haut quand il accompagne sa propre voix (loi 9)', () => {
  for (const raw of [EX_OST, EX_CALL]) {
    const score = parse(raw);
    const tissés = score.timeline.filter((c) => c.deckB.includes('vocals') && c.deckB.includes('other'));
    assert.ok(tissés.length > 0, 'au moins un refrain tissé dans la partition');
    for (const cue of tissés) {
      assert.equal(cue.filterB?.type, 'hpf', `M${cue.bar} : B.other sous B.vocals doit être filtré`);
      assert.ok((cue.filterB?.freqHz ?? 0) <= 300, `M${cue.bar} : passe-haut de tissage trop haut`);
      assert.ok((cue.deckA.includes('drums') || cue.deckA.includes('bass')), `M${cue.bar} : le grave reste porté par A`);
    }
  }
});

test('Danoe : le ducking est renseigné, borné, et jamais deux voix nues sur un instrumental', () => {
  for (const raw of [EX_OST, EX_CALL]) {
    const s = parse(raw);
    assert.equal(s.eq?.duckTarget, 'A.other', 'la place est faite au thème, pas à la voix');
    const freq = s.eq?.duckFreqHz ?? 0;
    const gain = s.eq?.duckGainDb ?? 0;
    assert.ok(freq >= 1800 && freq <= 2000, `fréquence de ducking hors du creux médium : ${freq}`);
    assert.ok(gain <= -3 && gain >= -4.5, `atténuation hors de la doctrine : ${gain} dB`);
    assert.ok((s.eq?.duckQ ?? 0) >= 1, 'Q du creux ≥ 1 (creux étroit, pas un trou)');
  }
});

test('Danoe : le document d’agent expose les dix lois, le contrat et les exemples', () => {
  // Les dix lois sont la colonne vertébrale : elles doivent être écrites, pas sous-entendues.
  for (const fragment of [
    'ne vivent que sur **une** platine à la fois',
    'Jamais deux voix principales ensemble',
    'multiples de 4 mesures',
    'Couverture ≥ 80 %',
    'hpf 280 Hz',
    'Drum Swap',
    'Aucun nombre inventé',
  ]) {
    assert.ok(DOC.includes(fragment), `loi absente du document : ${fragment}`);
  }
  // Le contrat de sortie nomme les bornes RÉELLES du validateur, pas des intentions.
  for (const borne of ['0.1..12', '−6.5..0', '0.25..16', '20..20000', '"1.0"']) {
    assert.ok(DOC.includes(borne), `borne du schéma absente : ${borne}`);
  }
  // Les deux exemples livrés sont cités, et le document dit qu’ils sont validés par le moteur.
  assert.ok(DOC.includes('danoe.exemple.json') && DOC.includes('danoe.exemple-call-response.json'));
  assert.ok(DOC.includes('parseAndValidateArrangementScore'), 'le validateur réel est nommé');
  // Frontière de preuve : Danoe ne prétend jamais avoir écouté sans télémétrie.
  assert.ok(DOC.includes('Aucun nombre inventé'), 'la frontière de preuve est écrite');
});

// ── Règles de goût (revue de sources du 18 déc. 2026) ─────────────────────────────────────────────
// La règle 11 (plage de cadence) ne vaut que si ses nombres sont CEUX DU MOTEUR : le test lit les
// constantes réelles de `tempo.ts` et les bornes réelles du fader de cadence, puis vérifie que le
// document dit la même chose. Une dérive du code ou du document fait rougir l'un des deux.

test('Danoe : les cinq règles de goût sont écrites (11 à 15)', () => {
  for (const règle of ['**11.', '**12.', '**13.', '**14.', '**15.']) {
    assert.ok(DOC.includes(règle), `règle de goût absente : ${règle}`);
  }
  for (const idée of [
    'Plage de cadence',
    'On étire la voix, jamais l’assise',
    'se TERMINE sur un downbeat',
    'Un drop se joue propre',
    'Retenue',
  ]) {
    assert.ok(flat(DOC).includes(flat(idée)), `formulation absente : ${idée}`);
  }
});

test('Danoe : la nuance chiffrée de la règle 11 est celle d’AlcheMix, pas un chiffre importé', () => {
  // 1. les constantes du moteur, lues à la source — pas recopiées dans le test
  assert.equal(PLAYBACK_RATE_MIN, 0.75);
  assert.equal(PLAYBACK_RATE_MAX, 1.35);
  assert.equal(TEMPO_NATIVE_WARN_PCT, 25);
  assert.equal(OCTAVE_DOUBLE_MIN, 0.44);
  assert.equal(OCTAVE_DOUBLE_MAX, 0.57);
  assert.equal(OCTAVE_HALF_MIN, 1.75);
  assert.equal(OCTAVE_HALF_MAX, 2.25);
  // 2. le document cite EXACTEMENT ces valeurs (aucun arrondi, aucune invention)
  for (const valeur of ['PLAYBACK_RATE_MIN = 0.75', 'PLAYBACK_RATE_MAX = 1.35', 'TEMPO_NATIVE_WARN_PCT = 25']) {
    assert.ok(DOC.includes(valeur), `constante non citée comme telle : ${valeur}`);
  }
  for (const valeur of ['0.44', '0.57', '1.75', '2.25']) {
    assert.ok(DOC.includes(valeur), `borne d’octave absente du document : ${valeur}`);
  }
  // 3. la plage de 8 % vient de la CONSOLE : le fader de cadence borne réellement −8 .. +8
  const deckA = read('../src/lib/components/DeckA.svelte');
  // ALC-428 : la cadence est un POTENTIOMÈTRE — bornes déclarées sur le pot de pitch, et le composant
  // les republie en `aria-valuemin`/`aria-valuemax` (les deux se lisent donc ensemble).
  const pitchAt = deckA.indexOf('testId="deck-pot-pitch-a"');
  const pitchBlock = deckA.slice(Math.max(0, pitchAt - 520), pitchAt + 40);
  assert.ok(/min=\{-8\}/.test(pitchBlock) && /max=\{8\}/.test(pitchBlock), 'le potentiomètre de cadence borne ±8 %');
  assert.ok(read('../src/lib/components/VzPot.svelte').includes('aria-valuemin={min}'), 'les bornes sont annoncées aux lecteurs d’écran');
  assert.ok(DOC.includes('`aria-valuemin`/`aria-valuemax`'), 'le document renvoie à la borne réelle');
  // 4. et la hiérarchie de décision est écrite : 8 % franc, 25 % étiré, au-delà refusé
  assert.ok(DOC.includes('mashup franc'), 'palier ≤ 8 % nommé');
  assert.ok(DOC.includes('**jamais sur la voix**'), 'palier 8-25 % interdit sur la voix');
  assert.ok(DOC.includes('**refusé**'), 'palier > 25 % refusé');
  // 5. l’octave n’est pas un étirement : la nuance doit être explicite
  assert.ok(flat(DOC).includes(flat('n’est **pas** un étirement')), 'confusion octave/étirement tranchée');
});

// ── Cas réel (18 déc. 2026) : Greensleeves × Street Spirit (acapella) ────────────────────────────
// L'analyse audio réelle (tempo par ACF dé-trendée + IOI, tonalité par chroma Krumhansl, RMS)
// a produit 96,2 BPM de travail, A mineur (8A) contre E majeur (12B) et un écart de niveau de
// +2,4 dB en faveur de l'acapella. La partition doit passer le moteur et respecter les lois.
test('Danoe (cas réel) : Greensleeves × Street Spirit passe le moteur et respecte les lois', () => {
  const raw = read('../docs/agents/danoe.partition-greensleeves-street-spirit.json');
  const score = parse(raw);
  assert.equal(score.archetype, 'ost-vocal');
  assert.equal(score.deckA?.role, 'theme');
  assert.equal(score.deckB?.role, 'vocal');
  assert.equal(score.deckB?.entryBar, 9, 'la voix entre sur la 9e mesure (loi 8)');
  assert.equal(score.eq?.duckTarget, 'A.other', 'la place est faite au thème');
  assert.ok((score.gainB ?? 0) < 0, 'acapella mesurée 2,4 dB au-dessus du lit : on la baisse de 2 dB');
  // lois 1 et 10 : jamais de sub-basses ni de batteries des deux côtés
  for (const cue of score.timeline) {
    assert.ok(!cue.deckB.includes('drums') && !cue.deckB.includes('bass'), `M${cue.bar} : l'acapella ne porte ni batterie ni basse`);
  }
  // une respiration et une outro nue : la voix se tait, le thème reste seul
  const silences = score.timeline.filter((c) => c.deckB.length === 0);
  assert.ok(silences.length >= 3, 'au moins trois moments sans voix (intro, respiration, outro)');
  assert.deepEqual(score.timeline[score.timeline.length - 1].deckA, ['other'], 'l’outro rend le thème seul');
  // arcs de 8 mesures : chaque repère tombe sur une frontière de 8
  for (const cue of score.timeline) assert.equal((cue.bar - 1) % 8, 0, `M${cue.bar} hors frontière de 8`);
});
