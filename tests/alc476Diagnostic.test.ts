// ALC-476 — Incohérences d'affichage tempo / compteurs / mutes du Beatgrid, DIAGNOSTIC JSON, et
// cohérence du rapport 3:2 (122,4 / 81,7 BPM) — preuve opérationnelle de la Méthode Ultime.
//
// Relevé de la capture du 22 déc. 11h23 : barre 1 « 82 » (platines : A 81,7 · B 122,4), règle « 122 BPM ·
// stems prêts », verdict « RATIO 3:2 · IMPOSSIBLE » affiché en permanence, « MØ.00 » sur la lame, quatre
// voies hachurées contre « 1 muet(s) » au pied de page.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc476Diagnostic.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tempoVerdict } from '$lib/utils/tempo';
import { measureLabel } from '$lib/utils/editorPlaylist';
import { buildDiagnosticJson, buildDiagnosticObject, beatInBar } from '$lib/utils/diagnostic';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');

// ─── LOT 1 : source unique de vérité tempo & transport ──────────────────────────────────────────
test('ALC-476-1 — le verdict de tempo dit ce qu’il faut FAIRE, plus « IMPOSSIBLE »', () => {
  // A 81,7 · B 127 : le rapport 3:2 reste le meilleur candidat, mais l'écart (3,6 %) dépasse la
  // tolérance de 3 % — c'est le cas « hors tolérance » où l'ancien libellé disait IMPOSSIBLE.
  // (122,4 / 81,7 = 1,498 est, lui, jouable en 3:2 : l'écart au rapport n'est que de 0,1 %.)
  const v = tempoVerdict({ bpmA: 81.7, bpmB: 127 });
  // ALC-493 : le libellé dit l'ABSENCE de rapport (hors tolérance) et donne la mesure réelle.
  assert.match(v.label, /AUCUN RAPPORT · 81,7 ↔ 127,0 · STRETCH ~\d+ % OU MESURES/);
  assert.ok(!/IMPOSSIBLE/.test(v.label), 'le mot qui décourage a disparu du libellé');
  assert.match(v.detail, /meilleure relation reste 3:2/, 'la meilleure relation vit dans l’infobulle');
  assert.ok(Math.round(Math.abs(v.targetDeltaPct)) > 3, 'le pourcentage est celui du calcul, pas un chiffre décoratif');
  assert.equal(tempoVerdict({ bpmA: 81.7, bpmB: 122.4 }).playable, true, '122,4 / 81,7 = 1,498 : 3:2 jouable à 0,1 % près');
  // Un rapport jouable garde son libellé sobre.
  assert.match(tempoVerdict({ bpmA: 120, bpmB: 120.4 }).label, /MÊME TEMPO · JOUABLE/);
});

test('ALC-476-1 — un seul maître : la grille, la partition et la platine A parlent du même tempo', () => {
  const bloc = MODAL.slice(MODAL.indexOf('ALC-474 — LA GRILLE ADOPTE'), MODAL.indexOf('ALC-474 — LA GRILLE ADOPTE') + 3800);
  assert.ok(bloc.includes('const mesure = mixerStore.effectiveBpmA;'), 'la mesure de la platine A fait foi');
  assert.ok(bloc.includes('mixerStore.corrigerTempoPartition(Math.round(mesure));'), 'la partition est alignée sur elle');
  assert.ok(STORE.includes('corrigerTempoPartition(bpm: number): void {'), 'la méthode existe');
  assert.ok(!STORE.includes('timeline:'), 'et elle ne réécrit jamais les mesures');
});

test('ALC-476-1 — le compteur et la lame lisent la même notation (jamais de mesure zéro)', () => {
  assert.equal(measureLabel(1), 'M01.1');
  assert.equal(measureLabel(0), 'M01.1', 'sous M1, on affiche M01.1 : jamais M0.00');
  assert.equal(measureLabel(9.5), 'M09.3');
  assert.ok(MODAL.includes('`${measureLabel(bladeBar)} · ${bladePosition?.seconds}`'), 'la lame passe par la loi du compteur');
  assert.ok(!MODAL.includes('bladePosition?.measure'), 'l’ancienne notation « M0.00 » a quitté la lame');
  assert.ok(lire('src/lib/audio/stemMix.ts').includes('Math.max(1, Math.floor(b - o) + 1)'), 'et la loi refuse désormais la mesure zéro');
});

// ─── LOT 2 : réconciliation des compteurs & mutes ─────────────────────────────────────────────
test('ALC-476-2 — un vocabulaire unique : muet effectif compté, muet en attente nommé', () => {
  assert.ok(MODAL.includes('const mutedCount = $derived(lanes.filter((l) => mixerStore.soundingStemMute(l.deck, l.stem)).length);'));
  assert.match(MODAL, /const pendingMutedClips = \$derived\(\s*clips\.filter\(\(c\) => c\.muted && !mixerStore\.soundingStemMute\(c\.deck, c\.stem\)\)\.length,?\s*\);/);
  assert.ok(MODAL.includes('{mutedCount} muette{mutedCount > 1 ? \'s\' : \'\'}'), 'le pied dit « muette(s) » — le mot des badges');
  assert.ok(MODAL.includes('data-testid="sample-pending-mutes"'), 'et il nomme séparément ce qui n’est pas encore dans le son');
  assert.ok(MODAL.includes('class:attente={clip.muted && !mixerStore.soundingStemMute(clip.deck, clip.stem)}'), 'les hachures distinguent l’attente du silence effectif');
  assert.ok(MODAL.includes('.eclip.attente { border: 1px dashed #edbf7a; }'), 'attente = or de la charte, pas le même dessin');
});

test('ALC-476-2 — règle et pied de page comptent le même nombre de clips et de mesures', () => {
  const regle = MODAL.slice(MODAL.indexOf('{clipCount} clips') - 200, MODAL.indexOf('{clipCount} clips') + 200);
  const pied = MODAL.slice(MODAL.indexOf('data-testid="sample-summary-foot"'));
  assert.ok(regle.includes('{clipCount} clips'), 'la règle lit clipCount');
  assert.ok(pied.slice(0, 600).includes('{clipCount} clips'), 'le pied lit clipCount');
  assert.ok(regle.includes('{totalBars} mesures') && pied.slice(0, 600).includes('{totalBars} mesures'), 'et totalBars partout — même source, même nombre');
  assert.equal((MODAL.match(/\{clipCount\} clips/g) ?? []).length, 2, 'exactement deux affichages de clipCount, un par surface');
  assert.ok(MODAL.includes('data-testid={`sample-lane-split-${lane.deck}`}'), 'les gestes contextuels de VOIX A sont conservés');
  assert.ok(MODAL.includes('data-testid={`sample-lane-autocut-${lane.deck}`}'), 'les deux');
});

// ─── LOT 3 : le bouton DIAGNOSTIC ─────────────────────────────────────────────────────────────
const exemple = {
  masterBpm: 81.7,
  partitionMasterBpm: 82,
  effectiveBpmA: 81.7,
  effectiveBpmB: 122.4,
  ratioLabel: 'RATIO 3:2 · ÷2/×2 OU STRETCH ~33 %',
  transport: 'stopped' as const,
  counter: { bar: 1, measure: 'M01.1', elapsedSeconds: 0 },
  clipWindows: [
    { deck: 'A', stem: 'drums', from: 1, to: 33, sourceFrom: 1, muted: false, silentLane: false },
    { deck: 'A', stem: 'vocals', from: 1, to: 17, sourceFrom: 5, muted: true, silentLane: false },
    { deck: 'B', stem: 'vocals', from: 5, to: 21, sourceFrom: 1, muted: false, silentLane: false },
    { deck: 'B', stem: 'other', from: 1, to: 33, sourceFrom: 1, muted: true, silentLane: true },
  ],
};

test('ALC-476-3 — le relevé porte les cinq familles demandées, et il est lisible', () => {
  const o = buildDiagnosticObject(exemple);
  assert.equal(o.bpm.master, 81.7);
  assert.equal(o.bpm.partition, 82);
  assert.equal(o.bpm.effectiveA, 81.7);
  assert.equal(o.bpm.effectiveB, 122.4);
  assert.equal(o.ratioLabel, 'RATIO 3:2 · ÷2/×2 OU STRETCH ~33 %');
  assert.deepEqual(o.counter, { measure: 'M01.1', bar: 1, beat: 1, elapsedSeconds: 0, transport: 'stopped' });
  assert.equal(o.clipWindows.actives, 2);
  assert.equal(o.clipWindows.muettes, 2);
  assert.equal(o.clipWindows.enAttente, 1, 'un seul clip est muet sans que la voie le soit');
  assert.ok(o.clipWindows.detail[1].includes('muet·en_attente'), 'le langage du pied de page');
  assert.ok(o.clipWindows.detail[3].includes('muet'), 'et le muet effectif reste « muet »');
});

test('ALC-476-3 — ~20 lignes, et un relevé illisible ne déborde jamais', () => {
  const json = buildDiagnosticJson(exemple);
  const lignes = json.split('\n').length;
  assert.ok(lignes >= 14 && lignes <= 40, `relevé concis (${lignes} lignes)`);
  assert.equal(JSON.parse(json).bpm.master, 81.7, 'JSON valide');
  const gros = { ...exemple, clipWindows: Array.from({ length: 60 }, (_, i) => ({ ...exemple.clipWindows[0], from: i + 1 })) };
  assert.equal(buildDiagnosticObject(gros).clipWindows.detail.length, 16, '16 fenêtres au plus');
});

test('ALC-476-3 — le bouton est là, lecture seule, et n’altère ni l’audio ni le cadre', () => {
  assert.ok(MODAL.includes('data-testid="sample-diagnostic"'));
  const fn = MODAL.slice(MODAL.indexOf('async function copierDiagnostic'), MODAL.indexOf('async function recalerGrilleSurLaPlatine'));
  assert.ok(fn.includes('buildDiagnosticJson({'), 'il passe par la loi pure');
  assert.ok(fn.includes('navigator.clipboard.writeText(json)'), 'il copie');
  assert.ok(!/toggleMashupPlayPause|playStems|stopArrangementScore|setGain|mixerStore\.(?!effectiveBpm|soundingStemMute|mashupTransportState|globalMixElapsedSeconds|getPlayer)/.test(fn),
    'aucune écriture : ni transport, ni gain, ni lecture');
  assert.ok(fn.includes('await navigator.clipboard.writeText'), 'asynchrone mais sans await sur l’audio');
});

// ─── LOT 4 : scénario de mashup, de bout en bout sur les lois ─────────────────────────────────
test('ALC-476-4 — scénario : duo 3:2, décision de stretch, découpe, lecture, Stop-Zéro', () => {
  // 1. chargement : A 81,7 · B 122,4
  const v = tempoVerdict({ bpmA: 81.7, bpmB: 122.4 });
  assert.equal(v.ratio, '3:2');
  // 2. décision : ÷2 sur B (122,4 / 2 = 61,2) ou stretch ~33 %. On vérifie la cible écrite.
  const cible = Number((81.7 * 1.5).toFixed(2));
  assert.ok(Math.abs(cible - 122.55) < 0.01, 'la cible B du rapport 3:2');
  // 3. après stretch, le rapport redevient jouable et le verdict le dit
  const apres = tempoVerdict({ bpmA: 81.7, bpmB: cible });
  assert.equal(apres.playable, true);
  assert.match(apres.label, /JOUABLE/);
  // 4. découpe : les mesures se lisent sans ambiguïté, et le compteur suit
  assert.equal(measureLabel(1), 'M01.1');
  assert.equal(measureLabel(17), 'M17.1');
  assert.equal(beatInBar(9.5), 3);
  // 5. Stop-Zéro : barre 1 → M01.1, 0,00 s, transport arrêté
  const zero = buildDiagnosticObject({ ...exemple, transport: 'stopped', counter: { bar: 1, measure: 'M01.1', elapsedSeconds: 0 } });
  assert.equal(zero.counter.measure, 'M01.1');
  assert.equal(zero.counter.elapsedSeconds, 0);
  assert.equal(zero.counter.transport, 'stopped');
});

test('ALC-476-1 — les deux tempos mesurés sont distingués à l’écran, et le ratio reste une relation', () => {
  assert.ok(MODAL.includes('data-bpm-deck={lane.deck}'), 'chaque platine porte son tempo mesuré, identifié');
  assert.ok(MODAL.includes('sample-deck-bpm-${lane.deck}'), 'et il est testable');
  assert.ok(MODAL.includes(".edeckbpm[data-bpm-deck='A'] { color: #10b981; }"), 'A en émeraude');
  assert.ok(MODAL.includes(".edeckbpm[data-bpm-deck='B'] { color: #6cc4ff; }"), 'B en bleu');
  // Le verdict ne dit plus « panne » : le littéral n'existe plus dans la loi.
  const loi = lire('src/lib/utils/tempo.ts');
  assert.ok(!loi.includes(": 'IMPOSSIBLE'"), 'plus de « IMPOSSIBLE » dans la loi');
});
