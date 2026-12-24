// ALC-447 (exécution des sous-tâches ALC-446 LOT 2 et LOT 5.1) : ANNULER / RÉTABLIR et « ÉCOUTER CE
// MONTAGE ». La loi d'historique est REJOUÉE ici (profondeur, fusion de rafale, réversibilité exacte),
// et la vue est vérifiée sur ce qui la rend utilisable : les points de retour existent à chaque opération,
// les deux commandes disent ce qu'elles annulent, et l'écoute ne ferme plus l'éditeur.
// Lancement : node --import ./tests/loader.mjs --test tests/alc447.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pushHistory, redoHistory, undoHistory, type HistoryEntry } from '$lib/utils/editHistory';
import { normalizeSampleClip, type SampleClip } from '$lib/audio/stemMix';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');

interface Etat {
  clips: SampleClip[];
  selectedId: string | null;
}

const clip = (id: string, targetStartBar = 1): SampleClip =>
  normalizeSampleClip({
    id,
    deck: 'A',
    stem: 'vocals',
    label: `V${id}`,
    sourceStartBar: 1,
    durationBars: 8,
    targetStartBar,
    muted: false,
    gain: 0,
  });

const etat = (bar: number): Etat => ({ clips: [clip('c1', bar)], selectedId: 'c1' });

test('ALC-447 — annuler rend l’état d’AVANT, à l’identique, et rétablir le rend tel qu’il était', () => {
  let stack: HistoryEntry<Etat>[] = [];
  let redo: HistoryEntry<Etat>[] = [];
  const avant = etat(1);
  // L'utilisateur déplace le clip de 8 mesures.
  stack = pushHistory(stack, 'déplacement de Vc1', avant, { now: 1000 });
  let courant = etat(9);

  const pas = undoHistory(stack, courant)!;
  assert.ok(pas, 'il y a bien quelque chose à annuler');
  assert.equal(pas.label, 'déplacement de Vc1', 'et l’opération est NOMMÉE');
  assert.deepEqual(pas.state, avant, 'l’état rendu est exactement celui d’avant le geste');
  // La loi ne COPY pas : c'est l'appelant qui fournit une copie (la vue le fait par `snapshotState()`),
  // et c'est ce qui est vérifié plus bas. En revanche la loi ne MUTE jamais rien : les piles sont neuves.
  assert.notEqual(pas.stack, stack, 'la pile d’annulation rendue est une nouvelle pile');
  assert.equal(stack.length, 1, 'et celle qu’on a passée n’est pas altérée');
  stack = pas.stack;
  redo = [...redo, ...pas.peer];

  const retour = redoHistory(redo, pas.state)!;
  assert.ok(retour, 'le rétablissement suit');
  assert.deepEqual(
    (retour.state as Etat).clips[0].targetStartBar,
    9,
    'rétablir rend EXACTEMENT le geste annulé',
  );
  assert.equal(
    (retour.state as Etat).clips[0].id,
    'c1',
    'et le clip reste celui qu’on suivait (aucun échange d’identité)',
  );
});

test('ALC-447 — une rafale de gestes identiques reste UNE entrée, et c’est l’état du DÉBUT qui revient', () => {
  let stack: HistoryEntry<Etat>[] = [];
  const debut = etat(1);
  // Dix pas de flèche en 400 ms : une seule entrée, et elle porte l'état d'avant le PREMIER pas.
  stack = pushHistory(stack, 'décalage de Vc1', debut, { now: 1000 });
  for (let i = 1; i <= 10; i += 1) {
    stack = pushHistory(stack, 'décalage de Vc1', etat(1 + i), { now: 1000 + i * 40 });
  }
  assert.equal(stack.length, 1, 'dix pas de flèche = une seule entrée d’historique');
  assert.deepEqual(stack[0].state, debut, 'et l’entrée porte l’état d’AVANT la rafale (pas celui du milieu)');
  // Au-delà de la fenêtre de fusion, un nouveau geste crée une entrée.
  stack = pushHistory(stack, 'décalage de Vc1', etat(12), { now: 6000 });
  assert.equal(stack.length, 2, 'un geste séparé dans le temps reste un geste distinct');
  // Un libellé différent ne fusionne jamais.
  stack = pushHistory(stack, 'coupe de Vc1', etat(13), { now: 6050 });
  assert.equal(stack.length, 3, 'un autre type d’opération ne fusionne pas avec un décalage');
});

test('ALC-447 — l’historique est BORNÉ : les entrées les plus vieilles tombent, jamais la plus récente', () => {
  let stack: HistoryEntry<Etat>[] = [];
  for (let i = 0; i < 5; i += 1) {
    stack = pushHistory(stack, `op ${i}`, etat(i + 1), { now: 1000 + i * 5000, max: 3 });
  }
  assert.equal(stack.length, 3, 'profondeur bornée à 3');
  assert.deepEqual(stack.map((e) => e.label), ['op 2', 'op 3', 'op 4'], 'les plus récentes sont conservées');
});

test('ALC-447 — annuler sans historique ne fait rien et le dit (jamais une erreur silencieuse)', () => {
  assert.equal(undoHistory([], etat(1), 1), null, 'pile vide : aucune étape');
  assert.equal(redoHistory([], etat(1), 1), null, 'pile de rétablissement vide : idem');
  assert.match(MODAL, /notice = 'Rien à annuler : aucune opération depuis l’ouverture\.';/, 'et la vue le dit');
  assert.match(MODAL, /notice = 'Rien à rétablir\.';/, 'dans les deux sens');
});

test('ALC-447 — chaque opération de montage dépose son point de retour, et il est NOMMÉ', () => {
  for (const marque of [
    'snapshot(`coupe de ${clip.label}`)',
    "snapshot(`${label} de ${clip.label}`)",
    'snapshot(`décalage de ${lane.label}`)',
    'snapshot(`suppression de ${clip.label}`)',
    'snapshot(`duplication de ${clip.label}`)',
    'snapshot(`muet de ${clip.label}`)',
    'snapshot(`muet de la voie ${lane.label}`)',
    'snapshot(`solo de la voie ${lane.label}`)',
    "snapshot('découpe de la voix en blocs')",
    "snapshot('découpe automatique des vocaux')",
    'snapshot(`fusion de ${selected.label}`)',
  ]) {
    assert.ok(MODAL.includes(marque), `point de retour présent et nommé : ${marque}`);
  }
  assert.ok(
    MODAL.includes('snapshot(`remplacement de la voix ${other}`)'),
    'et le geste du but (la voix qui cède la place) est annulable',
  );
  // L'état déposé est une COPIE, jamais la référence vivante : sans quoi l'annulation rendrait le présent.
  assert.match(
    MODAL,
    /const snapshotState = \(\): EditState => \(\{\s*clips: clips\.map\(\(c\) => structuredClone\(\$state\.snapshot\(c\)\) as SampleClip\),/,
    'on copie les clips au moment du point de retour',
  );
  // Une nouvelle opération invalide la pile de rétablissement (règle standard, et sans quoi on rétablit un état périmé).
  assert.match(MODAL, /undoStack = pushHistory\(undoStack, label, snapshotState\(\)\);\s*redoStack = \[\];/, 'le rétablissement est invalidé');
});

test('ALC-447 — les deux commandes sont accessibles, désactivées à bon escient et branchées au clavier', () => {
  assert.ok(
    MODAL.includes('data-testid="sample-undo"') && MODAL.includes('data-testid="sample-redo"'),
    'les deux commandes existent',
  );
  assert.ok(
    MODAL.includes('disabled={!undoStack.length}') && MODAL.includes('disabled={!redoStack.length}'),
    'elles sont désactivées quand il n’y a rien à faire — aucune cible morte',
  );
  assert.match(
    MODAL,
    /title=\{undoLabel \? `Annuler : \$\{undoLabel\} \(Ctrl\+Z\)`/,
    'l’infobulle dit CE QU’ON VA annuler, pas seulement « annuler »',
  );
  assert.match(
    MODAL,
    /if \(key === 'z' && !e\.shiftKey\) \{\s*e\.preventDefault\(\);\s*undoLast\(\);/,
    'Ctrl+Z annule',
  );
  assert.match(
    MODAL,
    /if \(\(key === 'z' && e\.shiftKey\) \|\| key === 'y'\) \{\s*e\.preventDefault\(\);\s*redoLast\(\);/,
    'Ctrl+Maj+Z et Ctrl+Y rétablissent',
  );
  assert.ok(
    MODAL.includes("if ((e.ctrlKey || e.metaKey) && !isTypingTarget(e.target)) {"),
    'et la garde de frappe protège les champs de saisie',
  );
  // ALC-460 : le pied ne récite plus la liste entière (mur de texte illisible) — il garde les gestes
  // essentiels sur une ligne, la liste complète passant dans l'infobulle.
  const pied = MODAL.slice(MODAL.indexOf('data-testid="sample-keys"'), MODAL.indexOf('data-testid="sample-keys"') + 900);
  assert.ok(
    pied.includes('Échap fermer') && pied.includes('Ctrl+Z annuler'),
    'le jeu de raccourcis reste AFFICHÉ dans le pied de l’éditeur',
  );
  assert.ok(pied.includes('title="Tous les gestes'), 'la liste complète est accessible en infobulle');
});

test('ALC-447 — « ÉCOUTER CE MONTAGE » lance la lecture SANS fermer l’éditeur', () => {
  assert.match(MODAL, /function listenToMontage\(\): void \{/, 'la commande existe');
  assert.match(
    MODAL,
    /function listenToMontage\(\): void \{[\s\S]{0,900}?const verdict = mixerStore\.importArrangementScoreText\(compiledJson\);/,
    'elle applique la partition compilée, comme APPLIQUER AU BEATGRID',
  );
  assert.match(
    MODAL,
    /function listenToMontage\(\): void \{[\s\S]{0,1200}?if \(mixerStore\.mashupTransportState !== 'playing'\) void mixerStore\.toggleMashupPlayPause\(\);/,
    'et elle LANCE la lecture',
  );
  const corps = MODAL.slice(MODAL.indexOf('function listenToMontage'));
  const fin = corps.indexOf('\n  }');
  assert.ok(!corps.slice(0, fin).includes('open = false'), 'sans fermer l’éditeur — c’est tout l’objet de la commande');
  assert.match(
    MODAL,
    /function applyToBeatgrid\(\): void \{[\s\S]{0,700}?open = false;/,
    'tandis qu’APPLIQUER AU BEATGRID ferme toujours (installer et revenir)',
  );
  assert.ok(MODAL.includes('data-testid="sample-listen"'), 'la commande est atteignable dans l’en-tête');
});
