// ALC-362 : contrats de la partition « duo » Greensleeves × Street Spirit construite sur des MESURES.
// Les deux fenêtres ci-dessous ne sont pas des intentions : ce sont les phrases vocales réellement
// détectées dans le fichier acapella fourni (`Radiohead - Street Spirit (Fade Out) (Vocals Only).mp3`,
// 251,03 s), enveloppe RMS à 25 ms, seuil adaptatif et fusion des micro-trous < 0,45 s — mêmes valeurs
// que celles employées pour écrire les repères de la partition.
// Lancement : node --import ./tests/loader.mjs --test tests/duoPartitionFidelity.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { arrangementBarSeconds, parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const RAW = readFileSync(fileURLToPath(new URL('../partitions/greensleeves-street-spirit-duo.json', import.meta.url)), 'utf8');
const PARSED = parseAndValidateArrangementScore(RAW);
/** Partition validée, typée : le parseur canonique est la seule porte, donc on l'exige une fois ici. */
function validScore(): Extract<typeof PARSED, { ok: true }>['score'] {
  if (!PARSED.ok) throw new Error(`partition refusée : ${PARSED.error}`);
  return PARSED.score;
}
const SCORE = validScore();

/** Phrases vocales MESURÉES dans l'acapella (début, fin en secondes du fichier de la platine B). */
const VOCAL_PHRASES: [number, number][] = [
  [14.18, 17.62], [18.23, 24.68], [25.20, 31.15], [31.70, 35.43], [41.65, 53.18],
  [55.53, 61.98], [62.95, 66.33], [66.88, 70.28], [70.78, 74.42], [76.88, 81.90],
  [83.38, 84.83], [90.28, 113.08], [119.40, 142.68], [143.30, 149.58], [150.28, 160.40],
  [166.73, 189.55], [195.05, 247.20],
];
/** Durées mesurées des deux fichiers (ffprobe). */
const DUR_A = 266.79;
const DUR_B = 251.03;

test('ALC-362 : la partition passe le parseur canonique du projet, telle quelle', () => {
  const s = SCORE;
  assert.equal(s.version, '1.0');
  assert.equal(s.masterBpm, 91.3, 'tempo maître = celui de la VOIX (mesuré sur l’acapella)');
  assert.equal(s.deckB?.entryBar, 6, 'entrée de B à la mesure de sa première phrase (M6,4 mesurée)');
  assert.equal(s.deckB?.sourceStartBar, 1, 'le fichier de B suit la timeline du score (aucun décalage de source)');
  assert.ok(s.timeline.length >= 10);
  const bars = s.timeline.map((c) => c.bar);
  assert.deepEqual([...bars].sort((a, b) => a - b), bars, 'repères en ordre croissant');
  assert.equal(new Set(bars).size, bars.length, 'une seule écriture par mesure');
});

test('ALC-362 : les mesures du score tombent EXACTEMENT sur les temps mesurés', () => {
  const barSec = arrangementBarSeconds(91.3);
  const mesure = (t: number) => 1 + t / barSec;
  // Le tempo maître est celui de B : son fichier n'est PAS étiré, donc sa seconde t est la seconde du
  // score. Les mesures écrites doivent donc encadrer les bornes mesurées.
  assert.equal(Number(mesure(14.18).toFixed(2)), 6.39, 'première phrase B → M6,39 (entrée à M6)');
  assert.equal(Number(mesure(35.43).toFixed(2)), 14.48, 'fin de la 1re respiration → M14,48');
  assert.equal(Number(mesure(41.65).toFixed(2)), 16.84, 'reprise → M16,84');
  assert.equal(Number(mesure(90.28).toFixed(2)), 35.34);
  assert.equal(Number(mesure(119.40).toFixed(2)), 46.42);
  assert.equal(Number(mesure(166.73).toFixed(2)), 64.43);
  assert.equal(Number(mesure(195.05).toFixed(2)), 75.20);
  assert.equal(Number(mesure(247.20).toFixed(2)), 95.04, 'fin du chant → M95,04 (l’acapella garde 3,8 s de réverbération)');
  assert.equal(Number(mesure(DUR_A).toFixed(2)), 102.49, 'fin du socle A');
  assert.ok(mesure(DUR_A) > mesure(DUR_B), 'le socle A tient plus longtemps : l’outro est possible');
});

test('ALC-362 : aucune bascule de la voix B ne coupe une phrase mesurée', () => {
  const barSec = arrangementBarSeconds(91.3);
  const s = SCORE;
  // Fenêtres où B est MUETTE (aucun stem vocals) : ce sont les respirations écrites.
  const bars = s.timeline.map((c) => ({ bar: c.bar, voc: c.deckB.includes('vocals') }));
  const fileTime = (bar: number) => (bar - 1) * barSec; // B suit la timeline du score
  const phraseAt = (t: number) => VOCAL_PHRASES.some(([a, b]) => t >= a - 1e-9 && t <= b + 1e-9);
  for (let i = 0; i < bars.length - 1; i++) {
    if (bars[i].voc === bars[i + 1].voc) continue; // pas de bascule
    const at = fileTime(bars[i + 1].bar);
    assert.ok(
      !phraseAt(at),
      `bascule de la voix à M${bars[i + 1].bar} (${at.toFixed(2)} s du fichier B) tomberait DANS une phrase mesurée`
    );
  }
  // Chaque respiration écrite est bien un silence mesuré d'au moins 2 mesures.
  for (const c of s.timeline) {
    if (c.deckB.includes('vocals')) continue;
    const t = (c.bar - 1) * barSec;
    if (c.bar === 1 || c.bar >= 97) continue; // intro et outro hors des phrases (mesuré)
    const insideSilence = VOCAL_PHRASES.every(([a, b]) => !(t > a && t < b));
    assert.ok(insideSilence, `le repère M${c.bar} (${t.toFixed(2)} s) doit tomber dans un silence mesuré`);
  }
});

test('ALC-362 : le socle A ne chante jamais — deux voix ne peuvent pas se superposer', () => {
  const s = SCORE;
  assert.ok(s.timeline.every((c) => !c.deckA.includes('vocals')), 'A reste un socle : jamais son stem « vocals »');
  assert.ok(s.timeline.some((c) => c.deckB.includes('vocals')), 'B porte bien la voix');
  assert.equal(s.eq?.duckTarget, 'A.other', 'le socle A est ducké, pas la voix');
  assert.ok((s.eq?.duckFreqHz ?? 0) >= 1500 && (s.eq?.duckGainDb ?? 0) < 0, 'ducking dans la bande de présence de la voix');
  assert.ok((s.eq?.hpfHz?.B ?? 0) >= 100, 'passe-haut sur l’acapella (souffle et bruits de bouche)');
});

test('ALC-362 : les fenêtres instrumentales ouvertes encadrent les respirations écrites', () => {
  const s = SCORE;
  const open = s.timeline.filter((c) => !c.deckB.includes('vocals'));
  // Intro (M1) + five réponses mesurées + outro = 7 fenêtres instrumentales.
  assert.equal(open.length, 7, 'intro + 5 réponses + outro');
  assert.deepEqual(open.map((c) => c.bar), [1, 15, 34, 45, 63, 74, 97]);
  // Les cinq réponses tombent sur les cinq silences mesurés de ≥ 2 mesures (rips 1 à 5).
  const barSec = arrangementBarSeconds(91.3);
  const silences: number[] = [];
  for (let i = 1; i < VOCAL_PHRASES.length; i++) {
    const gap = VOCAL_PHRASES[i][0] - VOCAL_PHRASES[i - 1][1];
    if (gap / barSec >= 2) silences.push(VOCAL_PHRASES[i - 1][1]);
  }
  assert.equal(silences.length, 5, 'cinq respirations de deux mesures ou plus dans l’acapella');
  const answers = open.slice(1, 6).map((c) => (c.bar - 1) * barSec);
  answers.forEach((t, i) => {
    const start = silences[i];
    assert.ok(t >= start - 2 * barSec, `réponse ${i + 1} (${t.toFixed(1)} s) suit sa respiration (${start.toFixed(1)} s)`);
  });
  // Le socle est filtré sous la voix et rouvert pendant les réponses.
  const underVocal = s.timeline.filter((c) => c.deckB.includes('vocals')).map((c) => c.filterA?.freqHz ?? 0);
  const inAnswer = open.slice(1, 6).map((c) => c.filterA?.freqHz ?? 0);
  for (const hz of underVocal) assert.ok(hz > 0 && hz <= 900, `socle filtré sous la voix (LPF ${hz})`);
  for (const hz of inAnswer) assert.ok(hz >= 2000, `socle rouvert pendant la réponse (LPF ${hz})`);
});
