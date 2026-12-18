// ALC-348 : prise en compte RÉELLE d'une partition collée/éditée via `{ } CODE JSON` puis APPLIQUER.
// Deux lois pures portent la décision et la fidélité :
//  - `resolveArrangementImport` (src/lib/utils/arrangementImport.ts) : valide, refuse sans écraser ;
//  - `scoreChapterBounds` / `scoreStructureChips` (rollDisplay.ts) : ce que le Rouleau doit montrer.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementImportFidelity.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  isBlankArrangementText,
  resolveArrangementImport,
  validateArrangementText,
} from '$lib/utils/arrangementImport';
import {
  cueVoiceTurnLabel,
  scoreChapterBounds,
  scoreStructureChips,
  shortChapterLabel,
  VOICE_TURN_LABELS,
} from '$lib/utils/rollDisplay';
import { arrangementBarSeconds, serializeArrangementScore } from '$lib/audio/stemMix';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const MODAL = read('../src/lib/components/ArrangementEditorModal.svelte');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');

/** Partition collée : alternance A/B avec deux respirations, sans aucun chevauchement vocal. */
const PASTED = {
  version: '1.0',
  title: 'Greensleeves × Street Spirit — collage manuel',
  masterBpm: 96.2,
  timeline: [
    { bar: 1, label: 'Intro instrumentale A', deckA: ['drums', 'bass', 'other'], deckB: [], crossfader: 0.5, action: 'STEMS' },
    { bar: 9, label: 'Tour 1 — voix A sur socle', deckA: ['vocals', 'drums', 'bass', 'other'], deckB: [], crossfader: 0.4, action: 'STEMS' },
    { bar: 17, label: 'Réponse — voix B sur socle A', deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], crossfader: 0.6, action: 'STEMS' },
    { bar: 25, label: 'Respiration instrumentale A', deckA: ['drums', 'bass', 'other'], deckB: [], crossfader: 0.4, action: 'STEMS' },
    { bar: 33, label: 'Réponse finale — voix B sur socle A', deckA: ['drums', 'bass', 'other'], deckB: ['vocals', 'drums'], crossfader: 0.6, action: 'STEMS' },
  ],
};
const PASTED_TEXT = JSON.stringify(PASTED, null, 2);

test('ALC-348 : un JSON valide est appliqué, et le Rouleau suit EXACTEMENT ses repères', () => {
  const verdict = resolveArrangementImport(PASTED_TEXT, null);
  assert.equal(verdict.ok, true, verdict.error ?? '');
  assert.equal(verdict.error, null);
  assert.equal(verdict.keepPrevious, false);
  assert.ok(verdict.score, 'partition appliquée');
  if (!verdict.score) return;

  // Titre et tempo conservés tels quels (aucune valeur inventée).
  assert.equal(verdict.score.title, PASTED.title);
  assert.equal(verdict.score.masterBpm, 96.2);
  assert.equal(verdict.score.timeline.length, PASTED.timeline.length);

  // Bornes du Rouleau = mesures et libellés du JSON, avec durée réelle (nextCue − 1) et dernier bloc fini.
  const bounds = scoreChapterBounds(verdict.score.timeline, { totalBars: 248 });
  assert.deepEqual(bounds.map((b) => b.bar), PASTED.timeline.map((c) => c.bar));
  assert.deepEqual(bounds.map((b) => b.label), PASTED.timeline.map((c) => c.label));
  assert.deepEqual(bounds.map((b) => b.endBar), [8, 16, 24, 32, 40], 'durée réelle, dernier bloc borné (33 + 8 − 1)');
  assert.deepEqual(bounds.map((b) => b.bars), [8, 8, 8, 8, 8]);

  // Stems : le rôle de voix suit `deckA` / `deckB` du JSON, aucune superposition vocale.
  assert.deepEqual(bounds.map((b) => b.turn), [
    VOICE_TURN_LABELS.breath,
    VOICE_TURN_LABELS.vocalA,
    VOICE_TURN_LABELS.vocalB,
    VOICE_TURN_LABELS.breath,
    VOICE_TURN_LABELS.vocalB,
  ]);
  const hasVocals = (s: readonly string[]) => s.includes('vocals');
  for (const [i, c] of PASTED.timeline.entries()) {
    assert.equal(hasVocals(c.deckA) && hasVocals(c.deckB), false, `chevauchement vocal au repère ${i + 1}`);
  }
  // Libellés courts lisibles (jamais un mot amputé, toujours la première entité du libellé) et
  // libellés entiers conservés dans l'infobulle.
  const shorts = bounds.map((b) => shortChapterLabel(b.label));
  for (const [i, s] of shorts.entries()) {
    assert.ok(s && s.endsWith('…'), `ellipse attendue : ${s}`);
    assert.ok(s.length <= 19, `libellé court trop long : ${s}`);
    const firstWord = (bounds[i].label ?? '').split(' ')[0];
    assert.ok(s.startsWith(firstWord), `premier mot conservé (« ${firstWord} ») : ${s}`);
  }
  assert.equal(shortChapterLabel('Respiration instrumentale A')?.startsWith('Respiration'), true);
  assert.equal(shortChapterLabel('Intro'), 'Intro', 'un libellé court reste intact');

  // STRUCTURE du Rouleau : les repères de la PARTITION (jamais un plan OST résiduel).
  const chips = scoreStructureChips(bounds, arrangementBarSeconds(verdict.score.masterBpm));
  assert.deepEqual(chips.map((c) => c.id), ['sc-1', 'sc-9', 'sc-17', 'sc-25', 'sc-33']);
  assert.deepEqual(chips.map((c) => c.kind), ['intro', 'vocal', 'vocal', 'respiration', 'final']);
  assert.deepEqual(chips.map((c) => c.instrumental), [true, false, false, true, false]);
  assert.deepEqual(chips.map((c) => c.transition), ['open', 'fade', 'fade', 'breath', 'close']);
  assert.deepEqual(chips.map((c) => c.turn), bounds.map((b) => b.turn));
  // Horloges en secondes issues du tempo maître du JSON (96,2 BPM → 2,4948 s par mesure).
  assert.ok(Math.abs(chips[1].startSeconds - 8 * arrangementBarSeconds(96.2)) < 1e-9, 'M9 commence bien à 8 mesures');
  assert.ok(chips[4].endSeconds > chips[3].endSeconds, 'bornes croissantes');
});

test('ALC-348 : un JSON invalide est REFUSÉ sans écraser la partition active', () => {
  const previous = resolveArrangementImport(PASTED_TEXT, null).score;
  assert.ok(previous, 'partition active de référence');

  // JSON tronqué (cas réel d'un copier-coller incomplet).
  const broken = PASTED_TEXT.slice(0, 120);
  const refused = resolveArrangementImport(broken, previous);
  assert.equal(refused.ok, false);
  assert.equal(refused.score, null, 'aucun score partiel');
  assert.equal(refused.keepPrevious, true, 'la partition active reste en place');
  assert.ok(refused.error && refused.error.length > 0, `motif explicite attendu : ${refused.error}`);

  // Schéma invalide (repère sans mesure) et texte vide.
  const badSchema = resolveArrangementImport(JSON.stringify({ version: '1.0', title: 'T', timeline: [{ label: 'sans bar' }] }), previous);
  assert.equal(badSchema.ok, false);
  assert.equal(badSchema.score, null);
  assert.equal(badSchema.keepPrevious, true);
  const empty = resolveArrangementImport('   \n  ', previous);
  assert.equal(empty.ok, false);
  assert.equal(empty.keepPrevious, true);
  assert.match(empty.error ?? '', /vide/i);

  // Sans partition active, un refus n'a rien à conserver — mais reste un refus.
  const noPrevious = resolveArrangementImport(broken, null);
  assert.equal(noPrevious.ok, false);
  assert.equal(noPrevious.score, null);
  assert.equal(noPrevious.keepPrevious, false);

  // Le verdict sans état dit la même chose, et rend le score validé (un seul passage par le parseur).
  assert.equal(isBlankArrangementText('  '), true);
  assert.equal(isBlankArrangementText(PASTED_TEXT), false);
  const ok = validateArrangementText(PASTED_TEXT);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.score?.timeline.map((c) => c.bar), [1, 9, 17, 25, 33]);
  const ko = validateArrangementText(broken);
  assert.equal(ko.ok, false);
  assert.equal(ko.score, null);
});

test('ALC-348 : le store applique, purge les résidus et remet la partition au début', () => {
  const fn = MIXER.slice(MIXER.indexOf('importArrangementScoreText(rawText: string)'), MIXER.indexOf('private applyArrangementStems'));
  assert.ok(fn.includes('resolveArrangementImport(rawText, this.activeArrangementScore)'), 'verdict délégué à la loi pure');
  assert.ok(fn.includes('if (!verdict.ok || !verdict.score)') && fn.includes('return { ok: false, error: verdict.error }'), 'refus sans écrasement');
  assert.ok(fn.includes('this.releaseSequenceModulations();'), 'aucun plan résiduel (alternance, écho, doublage, ducking, structure OST)');
  assert.ok(fn.includes('this.clearArrangementFilters();'), 'filtres de la partition précédente levés');
  assert.ok(fn.includes('this.activeArrangementScore = verdict.score;'), 'partition remplacée intégralement');
  assert.ok(fn.includes('this.arrangementBarNow = this.arrangementReturnBar;'), 'compteur remis au début de la nouvelle partition');
  assert.ok(fn.includes('arrangementFirstSectionLabel(this.activeArrangementScore)'), 'section affichée = 1re de la nouvelle timeline');
  assert.ok(fn.includes('this.resetGlobalMixClock();'), 'chrono global remis à zéro');
  assert.ok(fn.includes('this._arrAppliedKey = \'\''), 'clé d’application invalidée → stems réappliqués');
  assert.ok(!fn.includes('this.activeArrangementScore = null'), 'jamais d’effacement silencieux');
});

test('ALC-348 : la modale soumet le texte VIVANT du champ et reste ouverte si le JSON est refusé', () => {
  assert.ok(MODAL.includes('bind:this={jsonEl}'), 'champ JSON accessible par référence');
  assert.ok(MODAL.includes('function currentJsonText(): string') && MODAL.includes('return jsonEl?.value ?? jsonText;'), 'texte lu vivant au clic');
  assert.ok(MODAL.includes('const current = currentJsonText();') && MODAL.includes('mixerStore.importArrangementScoreText(current)'), 'APPLIQUER soumet le texte du champ');
  assert.ok(MODAL.includes('jsonText = current;'), 'état réaligné sur le texte réellement soumis');
  // Refus : motif affiché sous le champ JSON ET dans le pied, modale non refermée.
  const apply = MODAL.slice(MODAL.indexOf('function applyToBeatgrid()'), MODAL.indexOf('function applyToBeatgrid()') + 1600);
  assert.ok(apply.includes('jsonError = r.error;') && apply.includes('openError = r.error;'), 'validation locale du texte');
  assert.ok(apply.includes('if (!applied.ok) {') && apply.includes('jsonError = applied.error;'), 'refus du store remonté au champ');
  assert.equal(apply.includes('open = false;'), true, 'succès → fermeture');
  assert.ok(apply.indexOf('if (!applied.ok) {') < apply.indexOf('open = false;'), 'la fermeture n’a lieu qu’après un import accepté');
});

test('ALC-348 : le Rouleau tire sa STRUCTURE de la partition, plus d’un plan résiduel', () => {
  assert.ok(ROLL.includes('scoreStructureChips(bounds, scoreBarSec)'), 'repères de STRUCTURE lus depuis la partition');
  assert.ok(ROLL.includes('scoreChapterBounds(score.timeline as RollCueLike[], { totalBars })'), 'bornes de la partition appliquée');
  assert.ok(ROLL.includes('arrangementBarSeconds(score?.masterBpm ?? 0)'), 'horloges au tempo maître de la partition');
  assert.ok(ROLL.includes('const structHiddenCount = $derived(Math.max(0, stuctureChips.length - structFit));'), 'compteur `+N` accordé aux repères RÉELLEMENT affichés');
  assert.ok(!ROLL.includes('Math.max(0, mixerStore.ostChapters.length - structFit)'), 'plus de compteur sur un plan qui n’est pas affiché');
});
