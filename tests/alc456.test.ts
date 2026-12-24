// ALC-456 — HUIT CANAUX VISIBLES, ET UN RETOUR AUX STEMS INITIAUX.
// Deux défauts distincts : (1) la ligne de grille du panneau central était dimensionnée `auto`, donc
// le panneau grandissait avec son contenu et les voies du bas étaient rognées par le cadre plein écran
// au lieu de défiler dans `.elanes` ; (2) aucun moyen en un clic de repartir des 4 stems initiaux.
// Lancement : node --import ./tests/loader.mjs --test tests/alc456.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lf = (s: string) => s.replace(/\r\n?/g, '\n');
const MODAL = lf(readFileSync(fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)), 'utf8'));

test('ALC-456 — le panneau central est BORNÉ : le cadre ne laisse rien déborder et les voies défilent', () => {
  assert.match(MODAL, /\.ed \{[^}]*position: fixed; inset: 0[^}]*overflow: hidden;/, 'le cadre plein écran est borné');
  assert.match(MODAL, /\.ebody \{[^}]*grid-template-rows: minmax\(0, 1fr\)[^}]*overflow: hidden;/, 'la ligne du panneau central est bornée (jamais auto)');
  assert.match(MODAL, /\.elanes \{[^}]*flex: 1; min-height: 0; overflow: auto;/, 'la zone des voies garde son défilement interne');
  assert.match(MODAL, /\.erow\.evide \{ flex: 0 0 auto; min-height: 0; \}/, 'une voie vide ne réclame plus une hauteur pleine');
  // ALC-456-6 : une hauteur FIGÉE plus basse que l'en-tête de voie (identité + console 34 px + gain) le
  // faisait déborder hors de sa rangée — la bande compacte se dimensionne sur son CONTENU.
  assert.ok(
    !/\.erow\.evide \{[^}]*height: \d+px/.test(MODAL) && !/\.erow\.evide \{[^}]*flex: 0 0 \d+px/.test(MODAL),
    'la bande compacte n’est jamais une hauteur figée (elle rognait l’en-tête de la voie)',
  );
  assert.match(MODAL, /class:evide=\{!lane\.clips\.length\}/, 'la compacité suit l’état réel de la voie');
});

test('ALC-456 — filtre de voies : TOUS (huit) / ACTIFS, sans toucher aux lois', () => {
  assert.ok(MODAL.includes('data-testid="sample-lanes-all"') && MODAL.includes('data-testid="sample-lanes-active"'), 'les deux choix existent');
  assert.match(MODAL, /const visibleLanes = \$derived\(laneFilter === 'actifs' \? lanes\.filter\(\(l\) => l\.clips\.length > 0\) : lanes\);/, 'le filtre ne touche que l’affichage');
  assert.match(MODAL, /\{#each visibleLanes as lane \(lane\.key\)\}/, 'la frise itère les voies affichées');
  assert.match(MODAL, /TOUS \(\{lanes\.length\}\)/, 'le compte des voies est dit');
});

test('ALC-456 — RÉINITIALISER est une commande unique, protégée et annulable', () => {
  assert.ok(MODAL.includes('data-testid="sample-reset-initial"'), 'le bouton existe');
  assert.match(MODAL, /disabled=\{!initialClips\?\.length\}/, 'sans clips d’origine, la commande est indisponible (jamais un clic qui ne fait rien)');
  assert.match(MODAL, /onclick=\{resetToInitialStems\}/, 'et elle est branchée sur la fonction dédiée');
  const corps = MODAL.slice(MODAL.indexOf('function resetToInitialStems'), MODAL.indexOf('function placeSection'));
  const iSnap = corps.indexOf('snapshot(`réinitialisation aux ${base.length} clips d’origine`)');
  const iWrite = corps.indexOf('clips = structuredClone($state.snapshot(base));');
  assert.ok(iSnap > 0 && iWrite > iSnap, 'l’instantané est pris AVANT l’écriture — donc ANNULER ramène le montage');
  assert.match(corps, /selectedId = null;/, 'la sélection est levée');
  assert.match(corps, /selection = null;/, 'la plage est levée');
  // ALC-468 : le repérage manuel de calage a été retiré — il n'y a plus rien à effacer ici.
  assert.ok(!corps.includes('markers ='), 'plus de repères de calage à remettre à zéro');
  assert.match(corps, /cursors = \{\};/, 'les curseurs reviennent au début');
  assert.match(corps, /Montage réinitialisé aux 4 stems initiaux \(annulable avec ANNULER\)\./, 'le compte rendu est sobre et dit l’annulation');
  const iBase = corps.indexOf('if (!base || !base.length)');
  assert.ok(iBase > 0 && iBase < iSnap, 'un montage sans clips d’origine est REFUSÉ avant tout instantané');
});

test('ALC-456 — l’état initial est une copie PROFONDE prise à l’ouverture, jamais une référence partagée', () => {
  assert.match(MODAL, /let initialClips = \$state<SampleClip\[\] \| null>\(null\);/, 'l’état initial est déclaré');
  const captures = MODAL.match(/initialClips = structuredClone\(\$state\.snapshot\(clips\)\);/g) ?? [];
  assert.ok(captures.length >= 2, `l’état initial est figé au premier semis ET quand une platine devient prête ensuite (vu ${captures.length})`);
  assert.ok(!/initialClips = clips;/.test(MODAL), 'jamais une référence partagée avec les clips vivants');
  // ALC-456-6 : cloner directement un tableau `$state` JETTE (DataCloneError sur le proxy) et faisait
  // avorter l'effet de semis — l'état initial restait null et RÉINITIALISER naissait désactivé.
  assert.ok(
    !/structuredClone\((clips|base)\);/.test(MODAL),
    'on clone un instantané ($state.snapshot), jamais le proxy `$state` lui-même',
  );
  assert.match(MODAL, /clips = existing \? sampleClipsFromArrangementScore\(existing\) : seedClips\(\);/,
    'la source de vérité reste la partition active, sinon les stems séparés');
});
