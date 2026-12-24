// ALC-479 — v3 : purge du mille-feuille d'alertes et horloge maître unique.
//
// Ce que la v3 supprime, mesuré : trois bandeaux empilés dans le corps de l'éditeur
// (`mutes-not-heard`, `tempo-recalibration`, `sample-voices-muted`) pouvaient s'afficher EN MÊME TEMPS et
// dire trois choses voisines. Ce qu'elle unifie : le CLIC de la vue Beatgrid battait sur `effectiveBpmA`
// (tempo de la platine) pendant que la grille lisait le tempo maître — deux horloges pour un écran.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc479V3.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const VIEW = lire('src/lib/components/BeatgridView.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');
const MARKUP = MODAL.slice(MODAL.lastIndexOf('</script>'), MODAL.indexOf('<style>'));

test('ALC-479 — UN SEUL bandeau d’état, et une priorité écrite une fois', () => {
  assert.ok(MARKUP.includes('data-testid="sample-state-banner"'), 'un seul emplacement de bandeau');
  assert.equal((MARKUP.match(/class="ealert[" ]/g) ?? []).length, 1, 'une seule zone d’alerte dans le corps');
  assert.ok(MARKUP.includes('data-testid={etatMontage.testid}'), 'un seul bouton, dont l’identifiant dépend du cas');
  const loi = MODAL.slice(MODAL.indexOf('const etatMontage = $derived.by<'), MODAL.indexOf('const tempoConflict = $derived('));
  const ordre = [
    loi.indexOf('if (vocalMutedA && vocalMutedB)'),
    loi.indexOf('if (mutesPasAuSon.length)'),
    loi.indexOf('if (tempoConflict && !conflictAck)'),
  ];
  assert.ok(ordre.every((x) => x > 0), 'les trois cas existent');
  assert.ok(ordre[0] < ordre[1] && ordre[1] < ordre[2], 'du plus grave au moins grave');
  assert.ok(loi.includes("label: 'RÉTABLIR LES DEUX VOIX'") && loi.includes("label: 'APPLIQUER ET ÉCOUTER'") && loi.includes("label: 'COMPRIS'"), 'un libellé par cas');
});

test('ALC-479 — les trois anciens bandeaux ne sont plus des zones, seulement des cas', () => {
  for (const id of ['mutes-not-heard', 'tempo-recalibration', 'sample-voices-muted']) {
    assert.ok(!MARKUP.includes(`data-testid="${id}"`), `plus de zone ${id} dans le corps`);
  }
  assert.ok(MODAL.includes("testid: 'mutes-not-heard-apply'"), 'le geste « appliquer et écouter » reste');
  assert.ok(MODAL.includes("testid: 'sample-voices-unmute'"), 'le geste « rétablir les deux voix » reste');
  assert.ok(MODAL.includes("testid: 'tempo-recalibration-ack'"), 'l’acquittement du recalage reste');
});

test('ALC-479 — une seule horloge maître pour la grille, le compteur, la tête et le CLIC', () => {
  assert.match(STORE, /masterBpmNow = \$derived\(/, 'la loi de l’horloge maître est dans le store');
  const loi = STORE.slice(STORE.indexOf('masterBpmNow = $derived('), STORE.indexOf('masterBpmNow = $derived(') + 300);
  assert.ok(loi.includes('this.activeArrangementScore?.masterBpm'), 'la partition écrite d’abord');
  assert.ok(loi.includes('this.effectiveBpmA > 0'), 'sinon la mesure de la platine A');
  assert.ok(loi.includes(': 120'), 'sinon le repli 120 BPM');
  assert.match(VIEW, /const clicBpm = \$derived\(mixerStore\.masterBpmNow\);/, 'le CLIC de la vue bat sur cette horloge');
  assert.match(MODAL, /const bar = arrangementBarSeconds\(seqBpm\);/, 'l’éditeur bat sur la même chaîne (partition → mesure)');
  assert.ok(!VIEW.includes('const clicBpm = $derived(mixerStore.effectiveBpmA'), 'plus de seconde horloge dans la vue');
});

test('ALC-479 — le relevé diagnostic reste en lecture seule, sans double comptage', () => {
  const fn = MODAL.slice(MODAL.indexOf('async function copierDiagnostic'), MODAL.indexOf('async function recalerGrilleSurLaPlatine'));
  const LOI = lire('src/lib/utils/diagnostic.ts');
  for (const champ of ['rate:', 'stemsRate:', 'clipWindows:', 'counter:']) {
    assert.ok(fn.includes(champ) || MODAL.includes(champ), `le relevé porte ${champ}`);
  }
  assert.ok(LOI.includes('driftPct'), 'et la loi calcule l’écart déclaré/entendu');
  assert.ok(LOI.includes('heardBpm'), 'avec le tempo réellement entendu');
  assert.equal((fn.match(/counter: \{/g) ?? []).length, 1, 'un seul compteur dans le relevé');
  assert.equal((fn.match(/clipWindows: fenetres/g) ?? []).length, 1, 'une seule liste de fenêtres');
  assert.ok(!/toggleMashupPlayPause|stopMashupToZero|setPlaybackRate/.test(fn), 'aucune écriture');
});
