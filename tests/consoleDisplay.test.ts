// ALC-354 : lois pures d'affichage de la console — horloge honnête (IDLE explicite), statut du moteur
// audio, écart de tempo NOMMÉ, compatibilité harmonique (verdict de la Roue réutilisé) et pilotage des
// registres par piste (audible → muet → solo). Les valeurs d'écart sont celles de la capture du
// 15 déc. 2026 : Platine A Greensleeves 96,2 BPM / 8A, Platine B Street Spirit 91,3 BPM / 1A.
// Lancement : node --import ./tests/loader.mjs --test tests/consoleDisplay.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BPM_LOCK_TOLERANCE,
  audioStatusOf,
  clockFromMs,
  clockFromSeconds,
  cycleStemControl,
  deckSyncGap,
  harmonyBadgeText,
  harmonyIndicatorText,
  mutedStemMap,
  signed,
  stemControlLabel,
  stemControlState,
  stemDisplayName,
  syncGapText,
  type StemKey,
} from '$lib/utils/consoleDisplay';
import { verdictFrom, relationFrom, parseCamelot } from '$lib/audio/harmony';
import { UI_LABELS } from '$lib/utils/uiLabels';

test('ALC-354 : horloge honnête — une donnée absente vaut `--:--`, jamais une valeur figée', () => {
  assert.equal(clockFromSeconds(null), '--:--');
  assert.equal(clockFromSeconds(undefined), '--:--');
  assert.equal(clockFromSeconds(Number.NaN), '--:--');
  assert.equal(clockFromSeconds(-1), '--:--');
  assert.equal(clockFromMs(null), '--:--');
  assert.equal(clockFromMs(-5), '--:--');
  // Valeurs réelles lues dans la capture : 00:00 au départ, 00:42 après 45 s de lecture.
  assert.equal(clockFromSeconds(0), '00:00');
  assert.equal(clockFromSeconds(42), '00:42');
  assert.equal(clockFromMs(42_400), '00:42');
  assert.equal(clockFromSeconds(245), '04:05');
  assert.equal(clockFromSeconds(3599), '59:59');
  assert.equal(UI_LABELS.idleClock, '--:--');
});

test('ALC-354 : statut du moteur audio — panne > inactivité > connexion', () => {
  assert.equal(audioStatusOf({ lastError: null, anyLoaded: false }), 'idle');
  assert.equal(audioStatusOf({ lastError: null, anyLoaded: true }), 'connected');
  assert.equal(audioStatusOf({ lastError: 'Échec audio.play()', anyLoaded: true }), 'error');
  assert.equal(audioStatusOf({ lastError: 'Échec audio.play()', anyLoaded: false }), 'error', 'une panne prime sur l’inactivité');
});

test('ALC-354 : écart de tempo nommé — A 96.2 / B 91.3 (valeurs de la capture)', () => {
  const gap = deckSyncGap({ bpm: 96.2, key: '8A' }, { bpm: 91.3, key: '1A' });
  assert.equal(gap.known, true);
  assert.equal(gap.locked, false);
  assert.equal(Math.abs(gap.deltaBpm - -4.9) < 1e-9, true, 'écart signé = B − A');
  assert.equal(Math.abs(gap.ratePct - ((96.2 - 91.3) / 91.3) * 100) < 1e-9, true, 'rattrapage = (A − B) / B');
  assert.equal(gap.keyA, '8A');
  assert.equal(gap.keyB, '1A');
  const text = syncGapText(gap);
  assert.ok(text.includes('A 96.2 ↔ B 91.3'), `chaque tempo est nommé : ${text}`);
  assert.ok(text.includes('écart −4.90 BPM'), `l’écart porte son signe et son unité : ${text}`);
  assert.ok(text.includes('rattrapage +5.37 %'), `le rattrapage est explicité : ${text}`);
  assert.equal(signed(4.9), '+4.90');
  assert.equal(signed(-4.9), '−4.90');
  assert.equal(signed(0), '0.00');
});

test('ALC-354 : compatibilité harmonique = verdict MOT POUR MOT de la Roue (aucun calcul parallèle)', () => {
  const gap = deckSyncGap({ bpm: 96.2, key: '8A' }, { bpm: 91.3, key: '1A' });
  const wheel = verdictFrom(relationFrom(parseCamelot('8A'), parseCamelot('1A')));
  assert.ok(wheel);
  assert.deepEqual(gap.verdict, { icon: wheel.icon, text: wheel.text, cls: wheel.cls });
  assert.equal(gap.verdict?.text, 'ÉCART HARMONIQUE IMPORTANT', 'écart de 5 quintes → verdict d’écart');
  // ALC-364 : le libellé complet garde la convention de la roue ET dit la distance réelle.
  assert.equal(gap.interval, 'ÉCART DE 5 QUINTES (un demi-ton)');
  assert.equal(gap.intervalShort, 'UN DEMI-TON');
  assert.equal(gap.dissonant, true);
  assert.equal(gap.affinity, 30, 'affinité 100 − 5 × 14');
  const text = harmonyIndicatorText(gap);
  assert.ok(text.includes('8A ↔ 1A'), text);
  assert.ok(text.includes('⚠ ÉCART HARMONIQUE IMPORTANT'), text);
  // Cas favorable : même clé et relatif (la loi de la Roue décide, jamais un seuil local).
  const same = deckSyncGap({ bpm: 120, key: '8A' }, { bpm: 120, key: '8A' });
  assert.equal(same.verdict?.text, 'MIX HARMONIQUE OPTIMAL (MÊME CLÉ)');
  assert.equal(same.locked, true);
  assert.equal(syncGapText(same), 'A 120.0 ↔ B 120.0 · TEMPOS ALIGNÉS ✓');
  const rel = deckSyncGap({ bpm: 120, key: '8A' }, { bpm: 121, key: '8B' });
  assert.equal(rel.verdict?.text, 'MIX HARMONIQUE OPTIMAL (RELATIF)');
  assert.equal(Math.abs(gap.deltaBpm) <= BPM_LOCK_TOLERANCE, false);
});

test('ALC-354 : écarts absents ou clés manquantes restent EXPLICITES', () => {
  const none = deckSyncGap({ bpm: 0, key: '' }, { bpm: 0, key: '' });
  assert.equal(none.known, false);
  assert.equal(none.verdict, null);
  assert.equal(syncGapText(none), 'EN ATTENTE DE PISTE');
  assert.equal(harmonyIndicatorText(none), 'CLÉS INDISPONIBLES');
  const partial = deckSyncGap({ bpm: 96.2, key: '8A' }, { bpm: 0, key: '1A' });
  assert.equal(partial.known, false, 'un seul tempo ne fait pas un écart');
});

test('ALC-354 : un registre se pilote en trois états, par un cycle DÉTERMINISTE', () => {
  let mutes = mutedStemMap();
  assert.deepEqual(mutes, { vocals: false, drums: false, bass: false, other: false });
  assert.equal(stemControlState(mutes, 'vocals'), 'audible');

  const frozen = { ...mutes };
  mutes = cycleStemControl(mutes, 'vocals'); // audible → muet
  assert.deepEqual(frozen, { vocals: false, drums: false, bass: false, other: false }, 'la carte d’entrée n’est jamais modifiée');
  assert.deepEqual(mutes, { vocals: true, drums: false, bass: false, other: false });
  assert.equal(stemControlState(mutes, 'vocals'), 'muted');

  mutes = cycleStemControl(mutes, 'vocals'); // muet → solo (lui seul audible)
  assert.deepEqual(mutes, { vocals: false, drums: true, bass: true, other: true });
  assert.equal(stemControlState(mutes, 'vocals'), 'solo');
  assert.equal(stemControlState(mutes, 'drums'), 'muted');

  mutes = cycleStemControl(mutes, 'vocals'); // solo → audible (tout le monde revient)
  assert.deepEqual(mutes, { vocals: false, drums: false, bass: false, other: false });
  assert.equal(stemControlState(mutes, 'vocals'), 'audible');

  // Le cycle est identique pour tous les registres (aucune voie privilégiée).
  for (const stem of ['vocals', 'drums', 'bass', 'other'] as StemKey[]) {
    const m = cycleStemControl(mutedStemMap(), stem);
    assert.equal(m[stem], true, `${stem} se coupe au premier clic`);
  }
});

test('ALC-354 : chaque état de registre porte un libellé lisible (jamais un sigle nu)', () => {
  assert.equal(stemDisplayName('vocals'), 'Voix');
  assert.equal(stemDisplayName('drums'), 'Batterie');
  assert.equal(stemDisplayName('bass'), 'Basse');
  assert.equal(stemDisplayName('other'), 'Instrumental');
  assert.equal(stemControlLabel('vocals', 'audible'), 'Voix — audible');
  assert.equal(stemControlLabel('vocals', 'muted'), 'Voix — muette');
  assert.equal(stemControlLabel('vocals', 'solo'), 'Voix — en solo');
});

test('ALC-354 : contraste des textes secondaires ≥ 4,5:1 sur l’ébène (WCAG AA)', () => {
  const srgb = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const lum = (hex: string) => {
    const h = hex.replace('#', '');
    const [r, g, b] = [0, 2, 4].map((i) => srgb(parseInt(h.slice(i, i + 2), 16) / 255));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (fg: string, bg: string) => {
    const [l1, l2] = [lum(fg), lum(bg)].sort((a, b) => b - a);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const EBONY = '#120d0a';
  // `--vz-caption-strong` (app.css) : tout libellé LU de 8–9 px.
  const strong = ratio('#b9a68c', EBONY);
  assert.ok(strong >= 4.5, `--vz-caption-strong sur ébène = ${strong.toFixed(2)}:1 (≥ 4,5)`);
  // Noms de registre du carton (émeraude A / bleu B), passés à pleine opacité en ALC-354.
  const emerald = ratio('#6ee7b7', EBONY);
  const blue = ratio('#93c5fd', EBONY);
  assert.ok(emerald >= 4.5, `nom de registre A sur ébène = ${emerald.toFixed(2)}:1`);
  assert.ok(blue >= 4.5, `nom de registre B sur ébène = ${blue.toFixed(2)}:1`);
  // Mesure du ton HISTORIQUE des captions (#8f8271) : il atteignait tout juste le plancher AA — c'est
  // donc la TAILLE (7–8 px) et l'absence de marge, non un échec franc, qui nuisaient à la lecture.
  // Le ton renforcé laisse une marge confortable, et ce test empêche de retomber au ras du seuil.
  const legacy = ratio('#8f8271', EBONY);
  assert.ok(strong > legacy, `ton renforcé (${strong.toFixed(2)}:1) au-dessus du ton historique (${legacy.toFixed(2)}:1)`);
  assert.ok(legacy >= 4.5 && legacy < 7, `ton historique ${legacy.toFixed(2)}:1 — au ras du seuil, sans marge`);
  assert.ok(strong >= 7, `ton renforcé ${strong.toFixed(2)}:1 — marge de lecture confortable`);
});

// ALC-355 : l'indicateur affiché à l'écran est la forme COURTE (clé, intervalle, pictogramme) —
// mesurée nécessaire en 1366×768, où la forme longue se faisait couper en plein mot. Le verdict
// complet n'est jamais perdu : `harmonyIndicatorText` le porte pour l'infobulle et le nom accessible.
test('ALC-355 : indicateur harmonique — forme courte à l’écran, verdict complet en infobulle', () => {
  const g = deckSyncGap({ bpm: 96.2, key: '8A' }, { bpm: 91.3, key: '1A' });
  assert.equal(harmonyBadgeText(g), '8A ↔ 1A · UN DEMI-TON · ⚠', 'forme courte affichée : la distance RÉELLE entre les deux tonalités');
  assert.equal(
    harmonyIndicatorText(g),
    '8A ↔ 1A · ÉCART DE 5 QUINTES (un demi-ton) · ⚠ ÉCART HARMONIQUE IMPORTANT',
    'verdict complet conservé (infobulle + aria-label)'
  );
  assert.ok(harmonyBadgeText(g).length < harmonyIndicatorText(g).length, 'la forme écran tient en moins de place');
  // Sur des platines vides : aucun verdict fictif.
  const vide = deckSyncGap({ bpm: 0, key: '' }, { bpm: 0, key: '' });
  assert.equal(harmonyBadgeText(vide), 'CLÉS INDISPONIBLES');
  assert.equal(syncGapText(vide), 'EN ATTENTE DE PISTE');
});
