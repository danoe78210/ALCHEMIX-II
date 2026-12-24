// ALC-344 : éditeur visuel de partition — helpers purs de construction (motifs, anti-chevauchement
// vocal, sérialisation) et contrat de la modale `ArrangementEditorModal.svelte`.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementEditor.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  arrangementBlocksFromTimeline,
  arrangementPresetTimeline,
  arrangementTimelineFromBlocks,
  buildEditedArrangementScore,
  buildPresetArrangementScore,
  enforceNoVocalOverlap,
  parseAndValidateArrangementScore,
  serializeArrangementScore,
  type ArrangementEditorBlock,
  type ArrangementTimelineCue,
} from '$lib/audio/stemMix';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const MODAL = read('../src/lib/components/ArrangementEditorModal.svelte');
// ALC-351 : l'entrée de l'éditeur de partition (Coller / Éditer + modale) a migré vers 03 • ORGUE.
const VIEW = read('../src/lib/components/BarrelOrganView.svelte');

const META = {
  titleA: 'Greensleeves',
  titleB: 'Street Spirit',
  bpmA: 96.24,
  bpmB: 74,
  camelotA: '8A',
  camelotB: '11B',
};

/** Deux platines chantent-elles en même temps dans un repère ? */
const overlaps = (deckA: string[], deckB: string[]) => deckA.includes('vocals') && deckB.includes('vocals');

test('motif « call-response » : tours alternés, respirations, jamais deux voix ensemble', () => {
  const score = buildPresetArrangementScore('call-response', META);
  assert.equal(score.version, '1.0');
  assert.equal(score.masterBpm, 96.2, 'masterBpm calé sur la platine A (arrondi au 1/10)');
  assert.ok(score.title.includes('Greensleeves') && score.title.includes('Street Spirit'), 'titre contextuel du duo');
  assert.ok(score.title.includes('Dialogue vocal alterné'), 'motif annoncé dans le titre');
  assert.ok(score.title.includes('8A') && score.title.includes('11B'), 'clés Camelot réelles');
  const tl = score.timeline;
  assert.ok(tl.every((c) => !overlaps(c.deckA, c.deckB)), 'aucune superposition vocale');
  const bTurns = tl.filter((c) => c.deckB.includes('vocals')).length;
  const aTurns = tl.filter((c) => c.deckA.includes('vocals') && c.deckB.length === 0).length;
  const breaths = tl.filter((c) => !c.deckA.includes('vocals') && !c.deckB.includes('vocals') && c.deckA.length > 0).length;
  assert.ok(bTurns >= 2, `tours de réponse B : ${bTurns}`);
  assert.ok(aTurns >= 2, `tours A : ${aTurns}`);
  assert.ok(breaths >= 3, `respirations instrumentales : ${breaths}`);
  // Le socle de A reste présent sous la voix de B (drums/bass/other), sans sa voix.
  for (const c of tl.filter((c) => c.deckB.includes('vocals'))) {
    assert.deepEqual(c.deckA, ['drums', 'bass', 'other'], 'socle instrumental sous la réponse de B');
  }
  assert.deepEqual(tl[tl.length - 1].deckA, [], 'sortie propre');
  assert.deepEqual(tl[tl.length - 1].deckB, []);
  assert.equal(score.deckB?.entryBar, tl.find((c) => c.deckB.includes('vocals'))?.bar);
});

test('motif « inst-a-voc-b » : intro instrumentale A puis voix B sur le socle', () => {
  const score = buildPresetArrangementScore('inst-a-voc-b', META);
  const tl = score.timeline;
  assert.deepEqual(tl[0].deckA, ['drums', 'bass', 'other'], 'intro purement instrumentale (8 mes)');
  assert.deepEqual(tl[0].deckB, []);
  assert.equal(tl[0].bar, 1);
  assert.ok(tl.every((c) => !overlaps(c.deckA, c.deckB)), 'aucune superposition vocale');
  const bEntries = tl.filter((c) => c.deckB.includes('vocals'));
  assert.ok(bEntries.length >= 1, 'B entre bien dans la partition');
  for (const c of bEntries) {
    assert.ok(!c.deckA.includes('vocals'), 'B chante sur le SOCLE A (sans la voix de A)');
    assert.deepEqual(c.deckA, ['drums', 'bass', 'other']);
  }
  assert.ok(tl.some((c) => c.deckA.includes('vocals')), 'A chante aussi (alternance)');
  assert.ok(tl.some((c) => c.deckA.length === 0 && c.deckB.length === 0), 'sortie propre');
});

test('motif « vocal-double-ab » : 1re séquence A, 2e séquence B, sans chevauchement', () => {
  const score = buildPresetArrangementScore('vocal-double-ab', META);
  const tl = score.timeline;
  assert.ok(tl.every((c) => !overlaps(c.deckA, c.deckB)), 'aucune superposition vocale');
  const firstIdx = tl.findIndex((c) => c.deckA.includes('vocals') || c.deckB.includes('vocals'));
  assert.ok(firstIdx >= 0, 'une séquence chantée existe');
  assert.ok(tl[firstIdx].deckA.includes('vocals'), '1re séquence portée par A');
  const secondIdx = tl.slice(firstIdx + 1).findIndex((c) => c.deckA.includes('vocals') || c.deckB.includes('vocals'));
  assert.ok(secondIdx >= 0, 'une deuxième séquence existe');
  assert.ok(tl[firstIdx + 1 + secondIdx].deckB.includes('vocals'), '2e séquence portée par B');
  assert.ok(tl.filter((c) => c.deckB.includes('vocals')).length >= 2, 'au moins deux séquences de B');
  // Le motif est valide pour le parseur canonique, sans passer par une étape supplémentaire.
  assert.equal(parseAndValidateArrangementScore(serializeArrangementScore(score)).ok, true);
});

test('entrées de télémétrie manquantes ou absurdes : jamais de valeur inventée', () => {
  const score = buildPresetArrangementScore('call-response', { titleA: '', titleB: '', bpmA: Number.NaN, bpmB: 0 });
  assert.equal(score.masterBpm, 120, 'repli 120 BPM quand A n’a pas de tempo mesuré');
  assert.ok(score.title.startsWith('Dialogue vocal alterné'), 'titre de repli sans morceau chargé');
  assert.ok(!score.title.includes('undefined'), 'aucun « undefined » dans le titre');
  assert.equal(arrangementPresetTimeline('call-response').length, score.timeline.length, 'motif stable');
});

test('enforceNoVocalOverlap : la platine prioritaire garde la parole, les autres stems intacts', () => {
  const source: ArrangementTimelineCue[] = [
    { bar: 1, deckA: ['drums', 'bass', 'other', 'vocals'], deckB: ['vocals'], crossfader: 0.5, label: 'Duo' },
    { bar: 9, deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], crossfader: 0.5, label: 'Réponse B' },
    { bar: 17, deckA: [], deckB: [], crossfader: 0.5, label: 'Sortie' },
  ];
  const keepA = enforceNoVocalOverlap(source, 'A');
  assert.deepEqual(keepA[0].deckB, [], 'la voix de B est retirée quand A chante');
  assert.deepEqual(keepA[0].deckA, ['drums', 'bass', 'other', 'vocals'], 'A garde sa voix et ses instruments');
  assert.deepEqual(keepA[1].deckB, ['vocals'], 'aucun chevauchement → repère inchangé');
  assert.deepEqual(keepA[1].deckA, ['drums', 'bass', 'other'], 'les stems hors voix ne sont jamais touchés');
  assert.deepEqual(keepA[2].deckA, keepA[2].deckB, 'repères vides inchangés');
  assert.ok(keepA.every((c) => !overlaps(c.deckA, c.deckB)), 'zéro chevauchement après application');

  const keepB = enforceNoVocalOverlap(source, 'B');
  assert.deepEqual(keepB[0].deckA, ['drums', 'bass', 'other'], 'priorité B : la voix de A cède, ses instruments restent');
  assert.deepEqual(keepB[0].deckB, ['vocals']);
  // Immutabilité : la timeline d'entrée n'est jamais modifiée en place.
  assert.deepEqual(source[0].deckA, ['drums', 'bass', 'other', 'vocals'], 'entrée intacte');
  assert.deepEqual(source[0].deckB, ['vocals'], 'entrée intacte');
});

test('cycle complet : blocs → JSON → parseur → blocs, sans perte', () => {
  const score = buildPresetArrangementScore('call-response', META);
  const json = serializeArrangementScore(score);
  assert.ok(json.startsWith('{\n  "version": "1.0"'), 'JSON indenté prêt à copier');
  const parsed = parseAndValidateArrangementScore(json);
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.error);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.score.timeline, score.timeline, 'timeline conservée à l’identique');
  assert.deepEqual(parsed.score.eq, score.eq, 'EQ conservée à l’identique (Vocal Pocket 2000 Hz / −3,0 dB / HPF 115 niché sous `hpfHz`)');
  assert.equal(parsed.score.eq?.hpfHz?.A, 115, 'le passe-haut reste sous la clé que le moteur lit (eq.hpfHz.A)');
  assert.equal(parsed.score.eq?.hpfHz?.B, 115);

  const blocks = arrangementBlocksFromTimeline(parsed.score.timeline);
  const back = arrangementTimelineFromBlocks(blocks);
  assert.deepEqual(back.map((c) => c.bar), score.timeline.map((c) => c.bar), 'mesures conservées');
  assert.deepEqual(back.map((c) => c.deckA), score.timeline.map((c) => c.deckA), 'stems A conservés');
  assert.deepEqual(back.map((c) => c.deckB), score.timeline.map((c) => c.deckB), 'stems B conservés');
  assert.deepEqual(back.map((c) => c.label), score.timeline.map((c) => c.label), 'libellés conservés');
  assert.deepEqual(back.map((c) => c.filterA?.type), score.timeline.map(() => 'none'), 'filtres par défaut neutres');
});

test('blocs édités : tri, bornes et filtre choisi sont appliqués au JSON final', () => {
  const blocks: ArrangementEditorBlock[] = [
    { bar: 17, label: 'Réponse Voix B', deckA: ['drums'], deckB: ['vocals'], filterA: 'hpf', filterB: 'none' },
    { bar: 1, label: '', deckA: ['drums', 'bass', 'other', 'vocals'], deckB: [], filterA: 'none', filterB: 'lpf' },
    { bar: 0, label: 'Mesure impossible', deckA: [], deckB: [], filterA: 'none', filterB: 'none' },
  ];
  const score = buildEditedArrangementScore(blocks, { ...META, masterBpm: 100, title: 'Ma partition' });
  assert.equal(score.title, 'Ma partition');
  assert.equal(score.masterBpm, 100);
  assert.deepEqual(score.timeline.map((c) => c.bar), [1, 1, 17], 'tri croissant, mesure < 1 ramenée à 1');
  assert.ok((score.timeline[0].label ?? '').length > 0, 'jamais de libellé vide (repli « M<mesure> » ou « Bloc n »)');
  assert.equal(score.timeline.find((c) => c.bar === 17)?.filterA?.type, 'hpf', 'filtre A appliqué');
  assert.equal(score.timeline.find((c) => c.bar === 1)?.filterB?.type, 'lpf', 'filtre B appliqué');
  assert.equal(score.deckB?.entryBar, 17, 'entryBar = première mesure où B chante');
  // Et le tout reste acceptable par le parseur (donc par « APPLIQUER AU BEATGRID »).
  assert.equal(parseAndValidateArrangementScore(serializeArrangementScore(score)).ok, true);
});

test('passe-haut de partition : forme nichée, valeur numérique des règles appliquée aux deux platines', () => {
  // Forme canonique (éditeur / partitions générées).
  const nested = parseAndValidateArrangementScore(
    JSON.stringify({ version: '1.0', title: 'T', timeline: [{ bar: 1, deckA: ['vocals'], deckB: [] }], eq: { duckTarget: 'A.other', hpfHz: { A: 115, B: 90 } } })
  );
  assert.equal(nested.ok, true);
  if (nested.ok) {
    assert.equal(nested.score.eq?.hpfHz?.A, 115);
    assert.equal(nested.score.eq?.hpfHz?.B, 90);
    assert.equal((nested.score.eq as Record<string, unknown>).A, undefined, 'plus d’étalement à la racine de `eq`');
  }
  // Forme « règle métier embarquée » : un nombre unique vaut pour les deux platines.
  const numeric = parseAndValidateArrangementScore(
    JSON.stringify({ version: '1.0', title: 'T', timeline: [{ bar: 1, deckA: ['vocals'], deckB: [] }], eq: { hpfHz: 115 } })
  );
  assert.equal(numeric.ok, true);
  if (numeric.ok) {
    assert.deepEqual(numeric.score.eq?.hpfHz, { A: 115, B: 115 }, '115 Hz réellement appliqué, plus de perte silencieuse');
  }
  // Valeur absurde : bornée, jamais NaN.
  const clamped = parseAndValidateArrangementScore(
    JSON.stringify({ version: '1.0', title: 'T', timeline: [{ bar: 1, deckA: [], deckB: [] }], eq: { hpfHz: -5 } })
  );
  assert.equal(clamped.ok, true);
  if (clamped.ok) assert.equal(clamped.score.eq?.hpfHz?.A, 20, 'borne basse 20 Hz');
});

test('modale : structure attendue, contrôles et câblage au Beatgrid', () => {
  // Fenêtre large, charte Venezia 1889, défilement interne uniquement.
  // ALC-422 : la fenêtre d'édition est agrandie (96 vw, 1600 px) et garde une hauteur bornée et bornée
  // par la fenêtre — le défilement reste interne à la liste.
  assert.ok(/height:\s*92vh/.test(MODAL) && /width:\s*96vw/.test(MODAL) && /max-width:\s*1600px/.test(MODAL), 'modale élargie et bornée en hauteur');
  assert.ok(MODAL.includes('linear-gradient(180deg, #171210, #120d0a 55%, #0f0b08)'), 'fond ébène de la charte');
  assert.ok(MODAL.includes('border: 1px solid rgba(237, 191, 122, 0.6)'), 'bordure laiton');
  assert.ok(MODAL.includes('role="dialog"') && MODAL.includes('aria-modal="true"') && MODAL.includes('aria-labelledby="vz-editor-title"'), 'dialogue accessible');
  assert.ok(MODAL.includes("if (e.key === 'Escape') open = false"), 'fermeture à la touche Échap');
  assert.ok(MODAL.includes('if (e.target === e.currentTarget) open = false'), 'fermeture au clic sur l’arrière-plan');
  assert.ok(MODAL.includes('class="vz-list"') && MODAL.includes('overflow-y: auto'), 'défilement interne à la liste des blocs (un seul)');
  // En-tête contextuel du duo + masterBpm + démarrage rapide + interrupteur anti-chevauchement.
  assert.ok(MODAL.includes('A · {meta.titleA || \'—\'}') && MODAL.includes('B · {meta.titleB || \'—\'}'), 'titres des deux platines');
  assert.ok(MODAL.includes('class="vz-ctx a"') && MODAL.includes('class="vz-ctx b"'), 'Platine A émeraude / Platine B bleu');
  assert.ok(MODAL.includes('{meta.bpmA > 0 ? meta.bpmA.toFixed(1) : \'—\'} BPM'), 'BPM et clé affichés');
  assert.ok(MODAL.includes('masterBpm = existing.masterBpm ?? meta.bpmA;'), 'masterBpm pré-rempli depuis A ou la partition active');
  assert.ok(MODAL.includes('mixerStore.activeArrangementScore'), 'pré-chargement de la partition active');
  assert.ok(MODAL.includes("applyPreset('call-response')") && MODAL.includes("applyPreset('inst-a-voc-b')") && MODAL.includes("applyPreset('vocal-double-ab')"), 'trois départs rapides');
  assert.ok(MODAL.includes('aria-label="Anti-chevauchement vocal"') && MODAL.includes('role="switch"') && MODAL.includes('aria-checked={antiOverlap}'), 'un seul interrupteur anti-chevauchement (le verdict séparé a disparu — ALC-385)');
  assert.ok(MODAL.includes('let antiOverlap = $state(true);'), 'actif par défaut');
  assert.ok(MODAL.includes("if (antiOverlap && stem === 'vocals' && !on)"), 'cochage de Voix → voix retirée de l’autre platine');
  // Blocs : pastilles A/B, filtre, ajout/suppression.
  assert.ok(MODAL.includes("data-testid={`pill-${row.deck}-${pill.stem}`}"), '4 pastilles par platine');
  assert.ok(MODAL.includes('Voix') && MODAL.includes('Batterie') && MODAL.includes('Basse') && MODAL.includes('Instru'), 'libellés des quatre stems');
  // ALC-385 : le menu devient un micro-bouton cyclique Ø → ↗ HPF → ↘ LPF (loi testée dans editorRows.test.ts).
  assert.ok(MODAL.includes('onclick={() => cycleFilter(i, row.deck)}') && MODAL.includes('filterGlyph(') && MODAL.includes('filterName('), 'filtre léger par platine, un clic = un cran');
  assert.ok(MODAL.includes('setBlockFilter(index, deck, cycleFilterValue(current as FilterValue))'), 'le cycle applique le même chemin d’écriture que l’ancien menu');
  assert.ok(MODAL.includes('Ajouter un bloc') && MODAL.includes("removeBlock(i)"), 'ajout et suppression de bloc');
  assert.ok(MODAL.includes('Mesure du bloc') && MODAL.includes('Libellé du bloc'), 'mesure et libellé éditables');
  // Aperçu JSON en direct + actions.
  assert.ok(MODAL.includes('data-testid="editor-json"') && MODAL.includes('onJsonInput(e.currentTarget.value)'), 'JSON éditable et resynchronisé');
  assert.ok(MODAL.includes('data-testid="editor-json-error"') && MODAL.includes('role="alert"'), 'validation instantanée visible');
  assert.ok(MODAL.includes('navigator.clipboard.writeText(jsonText)') && MODAL.includes("'JSON COPIÉ'"), 'copie avec confirmation visuelle');
  // ALC-348 : l'application soumet le TEXTE VIVANT du champ (et non un brouillon d'état), puis ferme.
  assert.ok(MODAL.includes('mixerStore.importArrangementScoreText(current)') && MODAL.includes('open = false;'), 'application au Beatgrid puis fermeture');
  // Bouton d'ouverture dans le Beatgrid, à côté de Coller Partition.
  assert.ok(VIEW.includes("import ArrangementEditorModal from './ArrangementEditorModal.svelte'"), 'composant importé');
  assert.ok(VIEW.includes('<ArrangementEditorModal bind:open={arrEditorOpen} />'), 'modale montée');
  // ALC-352 : le bouton compact a cédé la place au ZOOM ÉDITEUR (rail 1) — même modale, même câblage.
  // ALC-389 : ÉDITER devient une action SECONDAIRE (ivoire) ; le laiton est réservé à GÉNÉRER.
  assert.ok(VIEW.includes('>ÉDITER</VzKey>') && VIEW.includes('icon="edit_note"') && VIEW.includes('cap="ivory"'), 'bouton ÉDITER secondaire, matière ivoire');
  assert.ok(VIEW.includes('onclick={() => (arrEditorOpen = true)}'), 'zoom câblé sur la modale');
  assert.ok(VIEW.includes('title="ÉDITER — ouvrir l’éditeur précis de partition (une ligne par bloc)"'), 'infobulle d’édition explicite');
  assert.ok(VIEW.includes('let arrEditorOpen = $state(false);') && VIEW.includes('onclick={() => (arrEditorOpen = true)}'), 'ouverture câblée');
});
