// ALC-352 : contrats de la passe « lecture de partition » — l'horloge du moteur alimente vraiment la
// télémétrie, M1 est collé au bord, le Crossfader Master reste visible en 03 • ORGUE, le garde-fou
// harmonique nomme le demi-ton, et une voix qui ne respire jamais est signalée.
// Lancement : node --import ./tests/loader.mjs --test tests/orgueLectureEtHarmonie.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { orgueReadLineAt, orgueViewStart, orguePaperTransform, orguePxPerBar, ORGUE_READ_LINE_RATIO } from '$lib/components/orgue/orgueAdapter';
import { mashupClashVerdict } from '$lib/audio/stemMix';
import { vocalBreathAudit, VOCAL_BREATH_MAX_RUN_BARS } from '$lib/utils/vocalBreath';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');
const CENTER = read('../src/lib/components/MixerCenter.svelte');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');

test('ALC-352 — la partition lit son horloge sur le LECTEUR à chaque trame (compteurs, tête, suivi)', () => {
  assert.ok(MIXER.includes('private syncArrangementClock(): number {'), 'horloge dédiée');
  const fn = MIXER.slice(MIXER.indexOf('private syncArrangementClock(): number {'), MIXER.indexOf('private arrangementTick() {'));
  assert.ok(fn.includes("const p = this.getPlayer('A');") && fn.includes("const live = p && d.transport === 'playing' ? p.position : Number.NaN;"), 'position lue sur le lecteur, jamais sur une valeur figée');
  assert.ok(fn.includes('if (Number.isFinite(live) && live >= 0) d.elapsedSeconds = live;'), 'la platine A est mise à jour');
  assert.ok(fn.includes("const pB = this.getPlayer('B');") && fn.includes('dB.elapsedSeconds = liveB;'), 'la platine B aussi (entrée différée)');
  // Le tick de la partition consomme cette horloge AVANT de calculer la mesure.
  const tick = MIXER.slice(MIXER.indexOf('private arrangementTick() {'));
  assert.ok(tick.includes('const posA = this.syncArrangementClock();'), 'le tick lit l’horloge du moteur');
  assert.ok(tick.indexOf('syncArrangementClock()') < tick.indexOf('scoreBarAtPosition(posA'), 'la mesure découle de cette position');
  // Conséquence : le compteur, la tête, l’enveloppe de ducking et le suivi partagent la même position.
  assert.ok(MIXER.includes('this.arrangementPlayheadBar = scorePositionBar(posA, this._arrDownbeatA, barDur);'), 'tête et compteur sur la même position');
});

test('ALC-366 — l’orgue défile DÈS M1 : la mesure est sous la barre fixe, aucune phase d’amorce', () => {
  const AXIS = 96, VISIBLE = 16, AXIS_W = 800;
  const per = orguePxPerBar(AXIS_W, VISIBLE);
  const readLine = AXIS_W * ORGUE_READ_LINE_RATIO;
  const margin = VISIBLE * ORGUE_READ_LINE_RATIO;
  // ① À M1 la mesure tombe EXACTEMENT sous la barre de lecture fixe.
  assert.ok(Math.abs(orgueViewStart(1, AXIS, VISIBLE, { follow: true }) - (1 - margin)) < 1e-9, 'bord gauche = 1 − fenêtre × ratio');
  assert.ok(Math.abs(orguePaperTransform(orgueViewStart(1, AXIS, VISIBLE, { follow: true }), per) - readLine) < 1e-6, 'marge d’amorce = fenêtre × ratio, en pixels : M1 sous la barre');
  // ② Vitesse CONSTANTE : la mesure lue est toujours celle de la barre, à toute mesure.
  for (const bar of [1, 1.25, 2, 12, 40, 95]) {
    const s = orgueViewStart(bar, AXIS, VISIBLE, { follow: true });
    assert.ok(Math.abs(bar - s - margin) < 1e-9, `M${bar} : la barre lit toujours la mesure courante`);
  }
  // ③ Le défilement démarre à la PREMIÈRE trame : le bord gauche recule dès que la tête avance.
  const s0 = orgueViewStart(1, AXIS, VISIBLE, { follow: true });
  assert.ok(orgueViewStart(1.01, AXIS, VISIBLE, { follow: true }) > s0, 'la fenêtre avance dès la première trame');
  assert.ok(orguePaperTransform(orgueViewStart(1.01, AXIS, VISIBLE, { follow: true }), per) < orguePaperTransform(s0, per), 'aucune immobilité au départ : le ruban défile');
  // ④ La tête reste collée à la barre fixe en SUIVI (le chemin sans suivi garde sa tête voyageante).
  assert.ok(ROLL.includes('? orgueReadLinePx(axisW)'), 'le Rouleau fixe la tête sur la barre en SUIVI');
});

test('ALC-352 — le Crossfader Master reste rendu sous 03 • ORGUE (seul le panneau MIXAGE s’efface)', () => {
  const organIf = CENTER.indexOf("mixerStore.centerView !== 'organ'");
  assert.ok(organIf > 0, 'condition d’effacement présente');
  const cross = CENTER.indexOf('<CrossfaderBar');
  const titleEnd = CENTER.indexOf('data-testid="mix-block-title"');
  // Les deux blocs conditionnels encadrent le bandeau SANS l'inclure.
  const firstOpen = CENTER.lastIndexOf('{#if', titleEnd);
  const firstClose = CENTER.indexOf('{/if}', titleEnd);
  assert.ok(firstOpen > 0 && firstClose > titleEnd, 'l’intitulé est bien conditionnel');
  assert.ok(cross > firstClose, 'le Crossfader Master est HORS de la condition d’effacement');
  const automixOpen = CENTER.lastIndexOf('{#if', CENTER.indexOf('data-testid="mix-block-automix"'));
  assert.ok(automixOpen > cross, 'les réglages AUTO-MIX sont, eux, conditionnels');
});

test('ALC-352 — états lisibles : platines réellement chargées, cartouche muet pendant la génération', () => {
  assert.ok(ROLL.includes("'Platines A et B chargées — générer la partition ou coller un JSON depuis la barre de l’Orgue'"), 'texte « A et B chargées »');
  assert.ok(ROLL.includes('`Platine ${mixerStore.deckA.filePath ? \'A\' : \'B\'} chargée'), 'texte « une seule platine chargée »');
  assert.ok(ROLL.includes("'Charger les platines A et B : la partition s’écrit ensuite dans la barre de l’Orgue'"), 'texte « rien de chargé »');
  assert.ok(ROLL.includes("{#if !(score && chapters.length) && !isGenerating}"), 'le cartouche vide disparaît pendant la génération IA');
  // Pistes muettes : filet seul, plus de pavé ambigu.
  assert.ok(ROLL.includes('.vz-perf.a.off { background: transparent;'), 'creux A sans fond');
  assert.ok(ROLL.includes('.vz-perf.b.off { background: transparent;'), 'creux B sans fond (plus de pavés bleu sombre)');
});

test('ALC-352 — garde-fou harmonique : le demi-ton est nommé et conseillé, jamais « transposé »', () => {
  const semitone = mashupClashVerdict({ camelotA: '8A', camelotB: '1A', bpmA: 96, bpmB: 96 });
  assert.equal(semitone.severity, 'clash');
  assert.equal(semitone.interval, 'un demi-ton', 'distance HUMAINE nommée');
  assert.equal(semitone.semitone, true, 'drapeau dédié');
  assert.match(semitone.reason, /un demi-ton/, 'le motif porte la distance réelle');
  assert.ok(semitone.advice && /PITCH ne transpose pas/.test(semitone.advice), 'conduite honnête (aucune transposition inventée)');
  // Triton : également signalé.
  const tritone = mashupClashVerdict({ camelotA: '8A', camelotB: '2A', bpmA: 96, bpmB: 96 });
  assert.equal(tritone.interval, 'un triton');
  assert.equal(tritone.semitone, true);
  // Voisinage / même clé / relatif : aucun garde-fou déclenché.
  for (const k of ['8A', '9A', '8B']) {
    const v = mashupClashVerdict({ camelotA: '8A', camelotB: k, bpmA: 96, bpmB: 96 });
    assert.equal(v.semitone, false, `${k} : pas de demi-ton`);
    assert.equal(v.advice, null, `${k} : aucune conduite imposée`);
  }
});

test('ALC-352 — une voix qui ne respire jamais est signalée (loi pure + pastille)', () => {
  const long = [
    { bar: 1, deckA: ['vocals'], deckB: [] },
    { bar: 40, deckA: ['vocals'], deckB: [] },
    { bar: 80, deckA: [], deckB: [] },
  ];
  const audit = vocalBreathAudit(long as any);
  assert.equal(audit.longestRun, 79, 'bloc vocal de M1 à M79');
  assert.equal(audit.needsBreath, true);
  assert.equal(audit.runStartBar, 1);
  assert.equal(audit.runEndBar, 79);

  const withBreath = [
    { bar: 1, deckA: ['vocals'], deckB: [] },
    { bar: 9, deckA: ['other'], deckB: [] },
    { bar: 13, deckA: ['vocals'], deckB: [] },
    { bar: 21, deckA: [], deckB: ['vocals'] },
    { bar: 29, deckA: [], deckB: [] },
  ];
  const ok = vocalBreathAudit(withBreath as any);
  assert.equal(ok.needsBreath, false, 'deux phrases séparées par une respiration');
  assert.equal(ok.runs, 2, 'deux suites vocales');
  assert.ok(VOCAL_BREATH_MAX_RUN_BARS > 0);
  // Aucune voix / timeline vide : pas de défaut, aucune exception.
  assert.equal(vocalBreathAudit([]).needsBreath, false);
  assert.equal(vocalBreathAudit(null).needsBreath, false);
  assert.equal(vocalBreathAudit([{ bar: 1, deckA: ['drums'], deckB: [] }] as any).needsBreath, false);

  // La pastille n'apparaît que si l'audit le dit, et elle ne coupe rien.
  assert.ok(ROLL.includes('data-testid="roll-breath-warn"') && ROLL.includes('{#if breathAudit.needsBreath}'), 'pastille conditionnelle');
  assert.ok(ROLL.includes('vocalBreathAudit(score?.timeline ?? [])'), 'audit lu sur la timeline écrite');
});
