// ALC-461 — DENSITÉ DE L'ÉDITEUR : console de voie escamotable par piste et interrupteur
// ESSENTIEL / COMPLET dans la barre 2. Deux états, un seul mémorisé (localStorage), réversible,
// et rien de perdu : l'état MUET / SOLO reste lisible, M / S au clavier restent actifs sur la voie
// survolée, le menu du clip et le menu des assistants portent les gestes quotidiens.
// Lancement : node --import ./tests/loader.mjs --test tests/alc461Density.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');
const CSS = MODAL.slice(MODAL.indexOf('<style>'));
const MARKUP = MODAL.slice(MODAL.lastIndexOf('</script>'), MODAL.indexOf('<style>'));

// ── 1. L'INTERRUPTEUR ────────────────────────────────────────────────────────────────────────────
test('ALC-461 — ESSENTIEL / COMPLET : un seul état, deux valeurs, mémorisé et réversible', () => {
  assert.match(MODAL, /let density = \$state<'essentiel' \| 'complet'>\('essentiel'\);/, 'ESSENTIEL par défaut');
  assert.match(MODAL, /const DENSITY_KEY = 'alchemix\.editor\.density';/, 'une seule clé de préférence');
  assert.match(MODAL, /function readDensity\(\): void \{[\s\S]{0,260}?localStorage\.getItem\(DENSITY_KEY\)/, 'la préférence est relue');
  assert.match(MODAL, /function setDensity\(next: 'essentiel' \| 'complet'\): void \{[\s\S]{0,200}?localStorage\.setItem\(DENSITY_KEY, next\)/, 'et réécrite à chaque bascule');
  assert.match(MODAL, /readDensity\(\); \/\/ ALC-461/, 'relue à l’ouverture de l’éditeur');
  for (const id of ['sample-density-essential', 'sample-density-full']) {
    assert.ok(MODAL.includes(`data-testid="${id}"`), `la bascule est atteignable : ${id}`);
  }
  assert.match(MODAL, /role="radiogroup" aria-label="Densité de l’éditeur"/, 'deux états exclusifs, annoncés');
  assert.match(MODAL, /aria-checked=\{density === 'essentiel'\}/, 'l’état est porté, pas deviné');
});

// ── 2. CONSOLE DE VOIE ESCAMOTABLE ──────────────────────────────────────────────────────────────
test('ALC-461 — la console d’une voie est DERRIÈRE un chevron, jamais permanente', () => {
  assert.match(MODAL, /function consoleOpenOf\(lane: Lane\): boolean \{\s*\n?\s*if \(density !== 'complet'\) return false;/, 'jamais en ESSENTIEL');
  assert.match(MODAL, /return openConsoles\[lane\.key\] !== false;/, 'en COMPLET la console est ouverte par défaut — le mode rend l’écran d’avant, pas une troisième variante');
  assert.match(MODAL, /function toggleConsole\(key: string\): void \{/, 'le chevron bascule');
  assert.match(MODAL, /data-testid=\{`sample-lane-console-\$\{lane\.key\}`\}[\s\S]{0,300}?aria-expanded=\{consoleOpenOf\(lane\)\}/, 'la touche annonce son état');
  assert.match(CSS, /\.echev \{\s*\n?\s*display: inline-grid; place-items: center; width: 24px; height: 24px;/, 'cible de 24 × 24 px (WCAG 2.2)');
  // Les quatre touches et le fader vivent DANS la condition, pas avant.
  const atConsole = MARKUP.indexOf('{#if consoleOpenOf(lane)}');
  const atLeft = MARKUP.indexOf('data-testid={`sample-lane-left-');
  const atGain = MARKUP.indexOf('data-testid={`sample-lane-gain-');
  assert.ok(atConsole > 0 && atLeft > atConsole && atGain > atConsole, 'console et gain sont bien repliés derrière la condition');
  assert.ok(
    !/class="echan"[\s\S]{0,80}?data-testid=\{`sample-lane-left-\$\{lane\.key\}`\}/.test(MARKUP.slice(0, atConsole + 5)),
    'aucun contrôle de console ne subsiste avant le chevron'
  );
});

test('ALC-461 — l’état MUET / SOLO reste visible sans ouvrir la console', () => {
  const atRow = MARKUP.indexOf('<span class="ehrow">');
  const atChev = MARKUP.indexOf('data-testid={`sample-lane-console-');
  const rowBlock = MARKUP.slice(atRow, atChev);
  assert.ok(rowBlock.includes('sample-lane-state-${lane.key}'), 'les pastilles sont dans la rangée du nom');
  assert.ok(rowBlock.includes('MUET') && rowBlock.includes('SOLO'), 'les deux états sont dessinés');
  assert.ok(
    rowBlock.indexOf('sample-lane-state-${lane.key}') < rowBlock.indexOf('MUET</span>') + 1,
    'et ils précèdent le chevron'
  );
});

// ── 3. RIEN DE PERDU ────────────────────────────────────────────────────────────────────────────
test('ALC-461 — la console rangée ne retire aucune commande : clavier, menu du clip, menu des assistants', () => {
  assert.match(MODAL, /if \(e\.key === 'm'\) toggleLaneMute\(lane\);/, 'M au clavier sur la voie survolée');
  assert.match(MODAL, /else toggleLaneSolo\(lane\);/, 'S au clavier aussi');
  assert.match(MODAL, /data-testid="sample-clipmenu-mute"/, 'le muté d’un clip reste à un clic droit');
  assert.match(MODAL, /data-testid=\{`sample-deck-mute-\$\{lane\.deck\}`\}/, 'et le muté de platine reste en tête de groupe');
  assert.match(MODAL, /class="echanbtn mute"[\s\S]{0,600}?toggleLaneMute\(lane\)/, 'la touche M existe toujours dans la console');
  assert.match(MODAL, /class="echanbtn solo"[\s\S]{0,600}?toggleLaneSolo\(lane\)/, 'la touche S aussi');
});

// ── 4. LE TIROIR EN MODE ESSENTIEL ─────────────────────────────────────────────────────────────
test('ALC-461 — la livraison et l’alignement sont rangés en ESSENTIEL, rendus en COMPLET', () => {
  const iIf = MARKUP.indexOf("{#if density === 'complet'}");
  const iLivrer = MARKUP.indexOf('data-testid="sample-deliver"');
  const iAlign = MARKUP.indexOf('data-testid="sample-align-table"');
  const iFin = MARKUP.indexOf('{/if}', iAlign);
  assert.ok(iIf > 0 && iLivrer > iIf && iAlign > iIf, 'les deux blocs sont sous la condition');
  assert.ok(iFin > iAlign, 'et la condition est refermée après eux');
  assert.ok(!MARKUP.slice(0, iIf).includes('data-testid="sample-deliver"'), 'aucun bloc de livraison hors condition');
  // Ce qui reste TOUJOURS disponible : la précision du clip.
  assert.match(MODAL, /data-testid="sample-preview-join"/, 'la pré-écoute du raccord reste dans le tiroir');
  assert.match(MODAL, /data-testid="sample-align-on-voice"/, 'de même que CALER SUR LA VOIX');
});

// ── 5. LE GAIN, CHIFFRÉ ────────────────────────────────────────────────────────────────────────
test('ALC-461 — huit voies × six contrôles rangés = 48 contrôles hors de l’écran par défaut', () => {
  // Ce que porte une console : ◀ ▶ M S (4 touches) + le fader + son relevé dB = 6 contrôles.
  const consoleControls = ['sample-lane-left-', 'sample-lane-right-', 'sample-lane-mute-', 'sample-lane-solo-', 'sample-lane-gain-', 'sample-lane-gain-db-'];
  const at = MARKUP.indexOf('{#if consoleOpenOf(lane)}');
  const fin = MARKUP.indexOf('{/if}', at);
  const bloc = MARKUP.slice(at, fin);
  for (const c of consoleControls) {
    assert.ok(bloc.includes(`data-testid={\`${c}\${lane.key}\`}`), `la console porte bien : ${c}`);
  }
  assert.equal(consoleControls.length * 8, 48, '48 contrôles sur huit voies');
  const chevrons = (MARKUP.match(/sample-lane-console-\$\{lane\.key\}/g) ?? []).length;
  assert.equal(chevrons, 1, 'un seul point d’entrée par voie, dessiné une fois dans la boucle');
});