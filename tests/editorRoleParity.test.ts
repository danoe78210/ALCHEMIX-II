// ALC-422 — Éditeur de partition : le rôle d'un bloc, les pastilles de stems et les segments de la
// mini-carte décrivent la MÊME partition. Tout est vérifié par les lois pures partagées, plus des gardes
// de câblage sur la modale (aucun test ne dessine l'interface).
// Lancement : node --import ./tests/loader.mjs --test tests/editorRoleParity.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  blockRole,
  blockRoleInfo,
  filterDetail,
  mapSegmentKind,
  segmentKindForRole,
  type BlockRole,
} from '$lib/utils/editorRows';
import { arrangementBlocksFromTimeline, parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/ArrangementEditorModal.svelte', import.meta.url)),
  'utf8'
);

/** Les quatre pastilles, dans l'ordre de la table — la même liste que `STEM_PILLS`. */
const PILLS = ['vocals', 'drums', 'bass', 'other'] as const;

test('ALC-422 — cinq rôles, une seule loi, et le même verdict pour la table et la mini-carte', () => {
  // Le cas rapporté : un instrumental sans voix n'est plus étiqueté « voix » nulle part.
  assert.equal(blockRole(['drums', 'bass', 'other'], []), 'RESP.');
  assert.equal(mapSegmentKind({ breath: false, vocalsA: false, vocalsB: false, deckA: ['drums', 'bass', 'other'], deckB: [] }), 'x');

  assert.equal(blockRole(['vocals'], []), 'VOIX A');
  assert.equal(blockRole([], ['vocals']), 'VOIX B');
  assert.equal(blockRole(['vocals'], ['vocals']), 'DUO');
  assert.equal(blockRole([], []), 'SILENCE');

  // Correspondance STRICTE rôle ↔ segment : chaque rôle a SON état, et l'ensemble est clos.
  const cases: [BlockRole, string][] = [
    ['SILENCE', 'sil'],
    ['RESP.', 'x'],
    ['VOIX A', 'a'],
    ['VOIX B', 'b'],
    ['DUO', 'ab'],
  ];
  for (const [role, kind] of cases) {
    assert.equal(segmentKindForRole(role), kind, `${role} → ${kind}`);
  }
  for (const [deckA, deckB] of [
    [[], []],
    [['drums', 'bass', 'other'], []],
    [['vocals'], []],
    [[], ['vocals']],
    [['drums', 'vocals'], ['vocals']],
    [['drums'], ['bass', 'other']],
  ] as [string[], string[]][]) {
    const info = blockRoleInfo(deckA, deckB);
    const fromMap = mapSegmentKind({ breath: false, vocalsA: deckA.includes('vocals'), vocalsB: deckB.includes('vocals'), deckA, deckB });
    assert.equal(fromMap, segmentKindForRole(info.role), `même verdict pour ${JSON.stringify(deckA)} / ${JSON.stringify(deckB)}`);
    assert.ok(info.title.length > 10, 'chaque rôle s’explique en toutes lettres');
    assert.ok(info.mark.length > 0, 'chaque rôle a sa marque compacte');
  }

  // Les teintes : émeraude pour A, bleu pour B, ambre pour le duo, neutre ailleurs.
  assert.equal(blockRoleInfo(['vocals'], []).tone, 'a');
  assert.equal(blockRoleInfo([], ['vocals']).tone, 'b');
  assert.equal(blockRoleInfo(['vocals'], ['vocals']).tone, 'duo');
  assert.equal(blockRoleInfo(['other'], []).tone, 'resp');
  assert.equal(blockRoleInfo([], []).tone, 'sil');
});

test('ALC-422 — les pastilles VOIX/BATT/BASSE/INST reflètent deckA et deckB, case M65 comprise', () => {
  // La loi de la table : une pastille est allumée si et seulement si le stem est dans la liste du bloc.
  const pillsOn = (deck: readonly string[]) => PILLS.map((stem) => deck.includes(stem));

  // Cas rapporté (M65) : la platine A porte la voix ET trois instruments — les quatre pastilles doivent
  // être allumées, et le rôle doit être VOIX A (et non un segment vert sans pastille).
  const deckA65 = ['drums', 'bass', 'other', 'vocals'];
  assert.deepEqual(pillsOn(deckA65), [true, true, true, true], 'M65 : les quatre pastilles de A');
  assert.equal(blockRole(deckA65, []), 'VOIX A');
  assert.equal(mapSegmentKind({ breath: false, vocalsA: true, vocalsB: false, deckA: deckA65, deckB: [] }), 'a');

  // Et l'inverse, qui était le défaut : aucune voix → jamais de pastille VOIX allumée.
  const deckAInst = ['drums', 'bass', 'other'];
  assert.deepEqual(pillsOn(deckAInst), [false, true, true, true], 'instrumental : VOIX éteinte');
  assert.equal(mapSegmentKind({ breath: false, vocalsA: false, vocalsB: false, deckA: deckAInst, deckB: [] }), 'x');

  // Aller-retour par la vraie projection de la partition (aucune règle de couleur dans le test).
  const parsed = parseAndValidateArrangementScore(
    JSON.stringify({
      version: '1.0',
      title: 'Parité M65',
      masterBpm: 120,
      timeline: [
        { bar: 1, deckA: ['drums', 'bass', 'other'], deckB: [], label: 'Intro' },
        { bar: 35, deckA: ['drums', 'bass'], deckB: [], label: 'Sas' },
        { bar: 65, deckA: deckA65, deckB: [], label: 'Refrain A' },
      ],
    })
  );
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.error);
  if (!parsed.ok) return;
  const blocks = arrangementBlocksFromTimeline(parsed.score.timeline);
  const m65 = blocks.find((b) => b.bar === 65);
  assert.ok(m65, 'bloc M65 projeté');
  assert.deepEqual(pillsOn(m65.deckA), [true, true, true, true]);
  assert.equal(blockRole(m65.deckA, m65.deckB), 'VOIX A');
  const m35 = blocks.find((b) => b.bar === 35);
  assert.ok(m35);
  assert.equal(blockRole(m35.deckA, m35.deckB), 'RESP.', 'le sas reste une respiration, jamais une voix');
});

test('ALC-422 — le détail de filtre affiche la fréquence et la rampe réellement enregistrées', () => {
  assert.equal(filterDetail('none'), 'Ø', 'aucun filtre → un seul glyphe, rien à lire');
  assert.equal(filterDetail('none', 280, 2), 'Ø', 'ni fréquence ni rampe ne survivent à un Ø');
  assert.equal(filterDetail('lpf', 1400, 16), '1400 Hz · 16t');
  assert.equal(filterDetail('hpf', 115, 2), '115 Hz · 2t');
  assert.equal(filterDetail('lpf', 1400.4, 15.6), '1400 Hz · 16t', 'valeurs entières, jamais de flottant affiché');
  assert.equal(filterDetail('hpf'), '—', 'type sans mesure : tiret, jamais une valeur inventée');
  assert.equal(filterDetail('lpf', 1400), '1400 Hz · —t');
});

test('ALC-422 — la modale câble la loi partagée, la gouttière, le bandeau JSON et le détail de filtre', () => {
  // Une seule loi de rôle, appelée par la table ET par la mini-carte.
  assert.ok(MODAL.includes('blockRoleInfo(b.deckA, b.deckB)'), 'la rangée lit la loi de rôle');
  assert.ok(/roleOf\(span\.index\)/.test(MODAL), 'la mini-carte lit la même loi');
  assert.ok(MODAL.includes('data-role={role.role}'), 'le segment porte le rôle');
  assert.ok(MODAL.includes('data-testid={`role-${i}`}'), 'la rangée porte le badge de rôle');
  // Les badges génériques écrits en dur ont disparu du balisage.
  assert.ok(!/>RESP\.<\/span>/.test(MODAL), 'plus de « RESP. » figé dans le balisage');
  assert.ok(!/>SILENCE<\/span>/.test(MODAL), 'plus de « SILENCE » figé dans le balisage');

  // La mini-carte reçoit bien les listes de stems du bloc (correspondance stricte, pas des drapeaux dérivés).
  assert.ok(/deckA: blocks\[span\.index\]\?\.deckA, deckB: blocks\[span\.index\]\?\.deckB/.test(MODAL), 'le segment lit deckA/deckB du bloc');
  // Les pastilles sont projetées depuis la liste de stems de la platine.
  assert.ok(MODAL.includes('data-on={stemsOf(block, row.deck).includes(pill.stem)'), 'la pastille suit deckA/deckB');

  // Fenêtre agrandie, défilement strictement interne.
  assert.ok(MODAL.includes('max-width: 1600px') && MODAL.includes('width: 96vw'), 'fenêtre élargie');
  assert.ok(MODAL.includes('height: 92vh'), 'hauteur de fenêtre agrandie');
  assert.ok(/\.vz-list \{[\s\S]{0,200}scrollbar-gutter: stable/.test(MODAL), 'défilement interne sans saut de colonnes');
  assert.ok(MODAL.includes('minmax(240px, 1.4fr)'), 'colonne BLOC élargie');
  assert.ok(MODAL.includes('min-height: 66px'), 'lignes aérées');

  // Gouttière centrale et rails de platine.
  assert.ok(MODAL.includes('16px minmax(240px, 1fr)'), 'colonne de gouttière de 16 px entre A et B');
  assert.ok(MODAL.includes('class="vz-gut"'), 'la gouttière est matérialisée dans l’en-tête et dans chaque rangée');
  assert.ok(/\.vz-rail\.a \{ background: #10b981/.test(MODAL), 'rail émeraude pour A');
  assert.ok(/\.vz-rail\.b \{ background: #00a3ff/.test(MODAL), 'rail bleu pour B');
  assert.ok(/\.vz-deck-cell\.a \{[\s\S]{0,120}rgba\(16, 185, 129, 0\.06\)/.test(MODAL), 'fond teinté A');
  assert.ok(/\.vz-deck-cell\.b \{[\s\S]{0,120}rgba\(0, 163, 255, 0\.07\)/.test(MODAL), 'fond teinté B');

  // Bandeau des champs racines du JSON : les sept champs, lus en direct.
  const banner = MODAL.slice(MODAL.indexOf('vz-roots"'), MODAL.indexOf('vz-roots"') + 3000);
  for (const field of ['B.entryBar', 'B.sourceStartBar', 'duckGainDb', 'duckFreqHz', 'duckQ', 'hpfHz.A', 'hpfHz.B']) {
    assert.ok(banner.includes(field), `champ racine affiché : ${field}`);
  }
  assert.ok(MODAL.includes('mixerStore.activeArrangementScore'), 'les champs racines sont lus sur la partition active');
  // Détail de filtre sous chaque micro-bouton.
  assert.ok(MODAL.includes('vz-filter-detail') && MODAL.includes('filterInfoOf(i, '), 'le détail de filtre est calculé par la loi');
});
