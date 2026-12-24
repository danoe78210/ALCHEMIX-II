// ALC-463 — DÉGRAISSAGE DE LA SURFACE : les huit retraits demandés, chacun vérifié par son ABSENCE,
// et chacun accompagné de la preuve que le geste reste accessible ailleurs.
//   1 LECTURE (faux transport) · 2 outil MUET · 3 barre de PLAGE permanente · 4 trois pré-écoutes
//   5 badge STRETCH · 6 champ titre en barre 1 · 7 rail de 5 boutons de zoom · 8 DÉCALER ◀ ▶
// Lancement : node --import ./tests/loader.mjs --test tests/alc463Slim.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');
const MARKUP = MODAL.slice(MODAL.lastIndexOf('</script>'), MODAL.indexOf('<style>'));
const CSS = MODAL.slice(MODAL.indexOf('<style>'));

// ── 1. UN SEUL TRANSPORT ────────────────────────────────────────────────────────────────────────
test('ALC-463 — « LECTURE » a disparu : un seul bouton joue le montage et sert de pause', () => {
  assert.ok(!MARKUP.includes('data-testid="sample-play"'), 'plus de bouton LECTURE séparé');
  assert.ok(!MODAL.includes('onclick={() => void mixerStore.toggleMashupPlayPause()}'), 'plus de transport parallèle dans la barre');
  assert.match(MODAL, /function playOrPauseMontage\(\): void \{[\s\S]{0,220}?mixerStore\.mashupTransportState === 'playing'[\s\S]{0,120}?toggleMashupPlayPause\(\);[\s\S]{0,120}?listenToMontage\(\);/, 'un seul geste : jouer le montage, ou mettre en pause');
  assert.match(MODAL, /data-testid="sample-listen"[\s\S]{0,400}?onclick=\{playOrPauseMontage\}/, 'le bouton d’écoute EST le transport');
  assert.match(MODAL, /e\.preventDefault\(\);\s*\n\s*playOrPauseMontage\(\);/, 'Espace pilote le même transport');
});

// ── 2. PLUS D'OUTIL MUET ────────────────────────────────────────────────────────────────────────
test('ALC-463 → ALC-478 — l’outil MUET est REVENU (Cahier v2) : bascule réversible, pas un mode destructif', () => {
  // RETOURNEMENT ASSUMÉ : ALC-463 l'avait retiré ; le Cahier des charges v2 en fait le 4e outil.
  assert.ok(MARKUP.includes('sample-tool-mute'), 'la touche MUET est de retour');
  assert.ok(MODAL.includes("mode === 'muet'"), 'et la branche muet du geste de clip');
  assert.ok(MODAL.includes("'4': 'muet'"), 'la touche 4 le sélectionne');
  assert.ok(MODAL.includes('toggleMute(clip);'), 'un clic BASCULE (réversible) — il ne supprime rien');
  assert.match(MODAL, /data-testid="sample-clipmenu-mute"/, 'mute par le menu du clip');
  assert.match(MODAL, /if \(e\.key === 'm'\) toggleLaneMute\(lane\);/, 'mute de la voie au clavier');
  assert.match(MODAL, /data-testid=\{`sample-deck-mute-\$\{lane\.deck\}`\}/, 'mute de platine en tête de groupe');
});

// ── 3. PLAGE CONTEXTUELLE ───────────────────────────────────────────────────────────────────────
test('ALC-463 — la barre de PLAGE n’existe qu’avec une plage', () => {
  assert.match(MODAL, /\{#if selection\}\s*\n?\s*<fieldset[\s\S]{0,200}?data-testid="sample-range-bar"/, 'sous condition');
  assert.match(MODAL, /data-testid="sample-range-empty"/, 'et une ligne explique comment en tracer une');
  assert.ok(!MODAL.includes("disabled={!selection}"), 'plus de barre grisée permanente');
});

// ── 4. UNE SEULE ÉCOUTE ─────────────────────────────────────────────────────────────────────────
test('ALC-463 — trois pré-écoutes sont devenues un seul « ÉCOUTER AUTOUR »', () => {
  assert.ok(!MARKUP.includes('data-testid="sample-preview"'), 'plus de PRÉ-ÉCOUTER');
  assert.ok(!MARKUP.includes('data-testid="sample-preview-cut"'), 'plus de LE RACCORD');
  assert.match(MODAL, /data-testid="sample-preview-join"[\s\S]{0,300}?ÉCOUTER AUTOUR/, 'un seul bouton, un seul libellé');
  assert.ok(!MODAL.includes('function previewSelection(') && !MODAL.includes('function previewCut('), 'les deux fonctions jumelles ont disparu');
  assert.match(MODAL, /function previewJoin\(\): void \{/, 'la pré-écoute autour du bord reste');
});

// ── 5. STRETCH RETIRÉ ───────────────────────────────────────────────────────────────────────────
test('ALC-463 → ALC-478 — le badge STRETCH est REVENU, verrouillé (role=img, jamais un bouton)', () => {
  // RETOURNEMENT ASSUMÉ : le Cahier v2 demande le badge dans la barre 1 — on le rend inerte.
  assert.ok(MODAL.includes('sample-stretch-badge'), 'le badge est de retour dans la barre 1');
  assert.ok(CSS.includes('.estretch'), 'avec son style dédié');
  assert.match(MODAL, /title="Tempo maître du montage[\s\S]{0,120}?STRETCH verrouillé/, 'l’information vit dans l’infobulle du BPM');
});

// ── 6. TITRE HORS DE LA BARRE ──────────────────────────────────────────────────────────────────
test('ALC-463 — le titre de partition vit dans le panneau, plus dans la barre de transport', () => {
  assert.ok(!MARKUP.slice(0, MARKUP.indexOf('class="etools"')).includes('class="etitle"'), 'plus de champ titre en barre 1');
  assert.match(MODAL, /data-testid="sample-title"/, 'il est dans le panneau du montage');
  assert.match(MODAL, /Le titre part avec la partition à <b>APPLIQUER AU BEATGRID<\/b>/, 'et la vue dit quand il est écrit');
  assert.ok(!CSS.includes('.etitle'), 'style du champ de barre retiré');
});

// ── 7. RAIL DE ZOOM RETIRÉ ─────────────────────────────────────────────────────────────────────
test('ALC-463 — les cinq boutons de zoom ont disparu, la molette et le panoramique restent', () => {
  assert.ok(!MARKUP.includes('sample-zoom-'), 'plus de rail de boutons');
  assert.match(MODAL, /data-testid="sample-pan-window"/, 'la fenêtre panoramique reste le repère de zoom');
  assert.match(MODAL, /const next = SAMPLE_CLIP_ZOOMS\[Math\.max\(0, Math\.min\(SAMPLE_CLIP_ZOOMS\.length - 1, i \+ \(e\.deltaY < 0 \? 1 : -1\)\)\)\];/, 'la molette parcourt toujours les paliers du projet');
  assert.match(MODAL, /Zoom · \{zoom === 'global' \? 'GLOBAL' : `\$\{zoom\} mesures`\}/, 'et le zoom actif est annoncé');
});

// ── 8. DÉCALER RETIRÉ ──────────────────────────────────────────────────────────────────────────
test('ALC-463 — les deux touches DÉCALER du tiroir ont disparu, le clavier reste', () => {
  assert.ok(!MODAL.includes('data-testid="sample-clip-back"') && !MODAL.includes('data-testid="sample-clip-fwd"'), 'plus de boutons de décalage');
  assert.match(MODAL, /nudgeClip\(clip, \(e\.key === 'ArrowRight' \? 1 : -1\) \* \(e\.shiftKey \? 4 : 1\)\)/, '← / → décalent toujours');
  assert.match(MODAL, /data-testid="sample-clip-position"/, 'le champ de position reste la voie exacte');
  assert.match(MODAL, /data-testid="sample-align-on-voice"/, 'et CALER SUR LA VOIX reste');
});

// ── BILAN DE SURFACE ───────────────────────────────────────────────────────────────────────────
test('ALC-463 — les huit retraits sont ceux du rapport, et aucun n’a emporté un geste unique', () => {
  const retraits = [
    'data-testid="sample-play"',
    'data-testid="sample-preview"',
    'data-testid="sample-preview-cut"',
    'data-testid="sample-clip-back"',
    'sample-zoom-',
    'class="etitle"',
  ];
  for (const r of retraits) assert.ok(!MARKUP.includes(r), `retiré de la vue : ${r}`);
  // Une ligne de raccourcis tient sur une ligne, et cite les gestes qui restent.
  const pied = MODAL.slice(MODAL.indexOf('data-testid="sample-keys"'), MODAL.indexOf('data-testid="sample-keys"') + 900);
  assert.ok(pied.includes('1 FLÈCHE · 2 CISEAU · 3 CLONER · 4 MUET'), 'le pied annonce de nouveau la touche 4 (ALC-478)');
  assert.ok(pied.includes('clic droit = menu du clip'), 'et il donne le geste de mute qui reste');
});