// ALC-472 — « LA VOIX B EST MARQUÉE MUET ALORS QU'ELLE EST ACTIVE », et la grille qui ne coïncide pas
// avec l'audio. Capture du 22 déc. 10h07 (73 s).
//
// Mesures faites sur la capture :
//   · audio — battement à 0,49/0,495 s sur 18 attaques consécutives → 122,4 BPM ; l'audio démarre à 5,6 s ;
//   · affichage — `M01.1 • 00:02` puis `M11.2 • 00:28` puis `M19.2 • 00:52` → 17,25 mesures en 50 s
//     = 2,90 s/mesure = 82,8 BPM ;
//   · interface — les QUATRE voies de la platine B portent un badge MUET, l'en-tête de platine aussi,
//     et le pied annonce « 3 muet(s) » : les badges ne comptent déjà pas la même chose que le résumé.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc472Truth.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');

// ── 1. LE VOYANT DIT CE QUI SONNE ───────────────────────────────────────────────────────────────
test('ALC-472 — le store publie le gain RÉELLEMENT appliqué (la seule vérité audible)', () => {
  assert.match(STORE, /soundingMutes = \$state<Record<DeckId, Partial<Record<StemName, boolean>>>>\(\{ A: \{\}, B: \{\} \}\);/, 'registre publié');
  assert.match(STORE, /soundingStemMute\(id: DeckId, stem: StemName\): boolean \{[\s\S]{0,160}?return this\.soundingMutes\[id\]\?\.\[stem\] === true;/, 'lecture par registre');
  assert.match(
    STORE,
    /this\.soundingMutes\[id\] = \{ \.\.\.this\.soundingMutes\[id\], \[s\]: !\(eff > 0\.001\) \};/,
    'écrit depuis `eff` — la valeur qui part au moteur, pas une reconstruction',
  );
});

test('ALC-472 — le voyant lit ce qui sonne, et NOMME l’autre couche quand elles divergent', () => {
  assert.match(MODAL, /function laneMutes\(laneKey: string\): boolean \{[\s\S]{0,700}?return mixerStore\.soundingStemMute\(l\.deck, l\.stem\);/, 'voyant = son');
  assert.match(MODAL, /function laneManualMute\(laneKey: string\): boolean \{[\s\S]{0,300}?return l \? !!deckState\(l\.deck\)\.stemMutes\[l\.stem\] : false;/, 'mute manuel lu à part');
  assert.match(MODAL, /function laneBadge\(laneKey: string\): 'muet' \| 'rouvert' \| 'partition' \| null \{/, 'trois états distincts');
  assert.ok(MODAL.includes("if (!sonne && manuel) return 'rouvert'"), 'muet manuel mais le son passe');
  assert.ok(MODAL.includes("if (sonne && !manuel) return 'partition'"), 'coupé par la partition');
  assert.ok(MODAL.includes('MUET·ROUVERT'), 'et le mot change, pas seulement la couleur');
  assert.ok(MODAL.includes('COUPÉ·PARTITION'), 'idem pour la coupure par la partition');
});

test('ALC-472 — le pied compte la MÊME vérité que les voyants', () => {
  assert.match(MODAL, /const mutedCount = \$derived\(lanes\.filter\(\(l\) => mixerStore\.soundingStemMute\(l\.deck, l\.stem\)\)\.length\);/, 'compte des registres silencieux');
  assert.ok(!MODAL.includes('const mutedCount = $derived(clips.filter((c) => c.muted).length);'), 'plus de compte des clips, qui ne disait pas la même chose');
});

// ── 2. MESURER PLUTÔT QUE DÉDUIRE ────────────────────────────────────────────────────────────────
test('ALC-472 — la commande de recalage MESURE le tempo réel de la platine', () => {
  assert.match(MODAL, /async function recalerGrilleSurLaPlatine\(\): Promise<void> \{/, 'la commande existe');
  assert.ok(MODAL.includes("await mixerStore.refreshTempoCamelot('A');"), 'elle demande une MESURE au moteur');
  assert.ok(MODAL.includes('masterBpmDraft = Math.round(mesure);'), 'et rebâtit la grille sur la mesure');
  assert.ok(MODAL.includes('data-testid="sample-regrid"'), 'touche présente dans la barre 1');
  assert.ok(MODAL.includes('Mesure CONFIRMÉE'), 'elle dit aussi quand elle confirme — un bouton muet laisse croire qu’il n’a rien fait');
  assert.ok(MODAL.includes('Grille RECALÉE'), 'et quand elle recale');
  assert.ok(MODAL.includes('Règle, durées de clip et tête de lecture suivent désormais ce que vous entendez'), 'la conséquence est écrite');
});

test('ALC-472 — le rapport mesuré de la capture est celui de la loi de tempo', () => {
  // 122,4 / 82,8 = 1,478 ; la relation musicale la plus proche est 3:2 (×1,5) — c'est elle que le
  // verdict affiche déjà (RATIO 3:2 · IMPOSSIBLE) : l'application SAIT nommer la relation, elle ne
  // savait pas la mesurer sur le fichier. D'où la commande RECALER, qui mesure.
  const ratio = 122.4 / 82.8;
  assert.ok(Math.abs(ratio - 1.4783) < 0.001, `ratio ${ratio}`);
  assert.ok(ratio > 1 && ratio < 2, 'un rapport non binaire, donc invisible pour les gardes d’octave');
});

// ── 3. CE QUI N'EST PAS FAIT, DIT FRANCHEMENT ───────────────────────────────────────────────────
test('ALC-472 — l’éditeur ne prétend pas détecter seul le décalage : il propose de le MESURER', () => {
  // Aucune bannière automatique de « grille décalée » : les deux nombres que l'éditeur lit viennent de
  // la même référence déclarée, il ne peut donc pas les confronter. La commande est explicite.
  assert.ok(!MODAL.includes('data-testid="grid-drift"'), 'pas de fausse détection automatique');
  assert.ok(MODAL.includes('le moteur mesure, il ne déduit pas'), 'et l’infobulle dit pourquoi la mesure vient du moteur');
});