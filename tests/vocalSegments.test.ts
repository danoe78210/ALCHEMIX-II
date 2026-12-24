// ALC-433 — SEGMENTS DE PAROLE : détection pure des phrases chantées (`VocalSegment`), fusion des
// micro-pauses, ignorance des résidus de séparation, quantification sur la grille musicale, mute et
// déplacement purs — plus le câblage réel du store (édition) et de la bande de l'éditeur de samples.
// Lancement : node --import ./tests/loader.mjs --test tests/vocalSegments.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const STORE = src('stores/mixer.svelte.ts');
const MODAL = src('components/SampleEditorModal.svelte');

const {
  VOCAL_SEGMENT_DEFAULTS,
  detectVocalSegments,
  moveVocalSegment,
  quantizeVocalSegments,
  toggleVocalSegmentMute,
  vocalSegmentAt,
  vocalSegmentBarSeconds,
  vocalSegmentMutedAt,
} = await import('$lib/audio/stemMix');

/** Enveloppe de 512 bins : fond plat (0.02) + créneaux [debut, fin] à l'amplitude donnée. */
const BINS = 512;
const DURATION = 120; // 120 s / 512 bins → 1 bin = 0,2344 s
const envelope = (spans: [number, number, number][], bins = BINS): Float32Array => {
  const a = new Float32Array(bins).fill(0.02);
  for (const [from, to, v] of spans) for (let i = from; i <= to && i < bins; i++) a[i] = v;
  return a;
};
const PHRASE_A: [number, number, number] = [40, 139, 0.6]; // 40 bins ≈ 9,375 s → 32,813 s
const PHRASE_B: [number, number, number] = [180, 259, 0.9]; // 180 bins ≈ 42,188 s → 60,938 s

test('ALC-433 — une phrase soutenue : bornes en secondes, crête mesurée, mesures quantifiées', () => {
  const segs = detectVocalSegments(envelope([PHRASE_A]), { durationSeconds: DURATION, bpm: 120, deck: 'B' });
  assert.equal(segs.length, 1, 'une seule phrase');
  const s = segs[0];
  assert.equal(s.id, 'V1', 'identifiant lisible et stable');
  assert.equal(s.deck, 'B', 'la platine est portée par le segment');
  assert.equal(s.muted, false, 'aucune phrase n’est coupée à la détection');
  assert.equal(s.peakRms, 0.6, 'crête RÉELLE mesurée dans la phrase');
  // Quantification : 120 BPM, 4 temps par mesure → 2 s par mesure.
  assert.equal(vocalSegmentBarSeconds(120), 2);
  assert.equal(s.startBar, 5, '9,375 s ≈ mesure 5');
  assert.equal(s.endBar, 17, '32,813 s mord sur la mesure 17');
  assert.ok(s.startSeconds > 9 && s.startSeconds < 9.5, `début mesuré : ${s.startSeconds}`);
  assert.ok(s.endSeconds > 32 && s.endSeconds < 33.5, `fin mesurée : ${s.endSeconds}`);
  assert.ok(s.endSeconds > s.startSeconds);
  // Sans tempo connu, aucune mesure n'est INVENTÉE : les bornes valent 0.
  const nu = detectVocalSegments(envelope([PHRASE_A]), { durationSeconds: DURATION });
  assert.equal(nu[0].startBar, 0);
  assert.equal(nu[0].endBar, 0);
  assert.equal(nu[0].startSeconds, s.startSeconds, 'les secondes ne dépendent pas du tempo');
});

test('ALC-433 — détection MULTI-PHRASES : ordonnée, disjointe, chacune sa crête', () => {
  const segs = detectVocalSegments(envelope([PHRASE_A, PHRASE_B]), { durationSeconds: DURATION, bpm: 120 });
  assert.equal(segs.length, 2, 'deux phrases séparées d’une vraie respiration');
  assert.deepEqual(segs.map((s) => s.id), ['V1', 'V2'], 'numérotation dans l’ordre de lecture');
  assert.ok(segs[0].endSeconds <= segs[1].startSeconds, 'aucun chevauchement');
  assert.deepEqual(segs.map((s) => s.peakRms), [0.6, 0.9], 'chaque crête est la sienne');
  // Une respiration plus longue que le seuil de fusion reste une frontière.
  const serre = detectVocalSegments(envelope([PHRASE_A, PHRASE_B]), { durationSeconds: DURATION, mergeGapSeconds: 1e6 });
  assert.equal(serre.length, 1, 'fusion totale demandée : une seule phrase');
  assert.equal(serre[0].peakRms, 0.9, 'la crête de la phrase fusionnée est la plus forte');
});

test('ALC-433 — fusion des micro-pauses et rejet des phrases trop brèves', () => {
  // 1 bin de creux (0,234 s) < 0,45 s → la phrase reste ENTIÈRE (une respiration ne coupe pas).
  const micro = detectVocalSegments(envelope([[40, 139, 0.6], [141, 239, 0.6]]), { durationSeconds: DURATION });
  assert.equal(micro.length, 1, 'micro-pause fusionnée');
  // 3 bins de creux (0,70 s) > 0,45 s → deux phrases.
  const large = detectVocalSegments(envelope([[40, 139, 0.6], [143, 239, 0.6]]), { durationSeconds: DURATION });
  assert.equal(large.length, 2, 'une pause franche sépare deux phrases');
  // La fusion est paramétrée : à 0, aucune fusion n’a lieu.
  const aucune = detectVocalSegments(envelope([[40, 139, 0.6], [141, 239, 0.6]]), { durationSeconds: DURATION, mergeGapSeconds: 0 });
  assert.equal(aucune.length, 2, 'fusion désactivée');
  // Phrase trop brève : rejetée par `minDurationSeconds`.
  const breve = envelope([[40, 42, 0.6]]); // 3 bins ≈ 0,70 s — le minimum pour OUVRIR une phrase
  assert.equal(detectVocalSegments(breve, { durationSeconds: DURATION, mergeGapSeconds: 0 }).length, 1, '0,70 s ≥ 0,35 s : gardée');
  assert.equal(detectVocalSegments(breve, { durationSeconds: DURATION, minDurationSeconds: 1 }).length, 0, '0,70 s < 1 s : rejetée');
  // Moins de trois bins soutenus : aucun créneau à ouvrir (le pic isolé, déjà vu plus haut).
  assert.equal(detectVocalSegments(envelope([[40, 41, 0.6]]), { durationSeconds: DURATION, mergeGapSeconds: 0 }).length, 0, '2 bins : trop bref pour ouvrir');
  // Le seuil de durée est celui des DÉFAUTS exportés : le test le cite au lieu de le recopier.
  assert.ok(VOCAL_SEGMENT_DEFAULTS.minDurationSeconds > 0 && VOCAL_SEGMENT_DEFAULTS.mergeGapSeconds > 0);
});

test('ALC-433 — ignorance des résidus : bruit de fond, pic isolé, vibrato, valeurs non finies', () => {
  // Fond plat : aucune phrase (le plancher anti-résidus écarte le bruit de séparation).
  assert.deepEqual(detectVocalSegments(envelope([]), { durationSeconds: DURATION }), []);
  assert.deepEqual(detectVocalSegments(new Float32Array(BINS).fill(0), { durationSeconds: DURATION }), [], 'silence absolu');
  // Micro-reste : 2 bins à 0,05, sous le plancher et sous l'attaque adaptative.
  assert.deepEqual(detectVocalSegments(envelope([[40, 41, 0.05]]), { durationSeconds: DURATION }), [], 'résidu ignoré');
  // PIC ISOLÉ : un seul bin fort ne fait pas une phrase (créneau soutenu exigé).
  assert.deepEqual(detectVocalSegments(envelope([[100, 100, 0.95]]), { durationSeconds: DURATION }), [], 'pic isolé ignoré');
  // Seuil ADAPTATIF : le relâchement vaut 60 % de l'attaque, elle-même 25 % du pic réel — un creux
  // tombé à la moitié du pic reste donc DE LA VOIX (c'est le garde-fou qui évite de hacher une phrase).
  const vibrato = detectVocalSegments(envelope([[40, 99, 0.6], [100, 100, 0.3], [101, 199, 0.6]]), { durationSeconds: DURATION });
  assert.equal(vibrato.length, 1, 'un vibrato ne coupe pas la phrase');
  // Et un vrai SILENCE soutenu (5 bins = 1,17 s > 0,45 s) est bien une respiration : deux phrases.
  const creux = detectVocalSegments(envelope([[40, 99, 0.6], [100, 104, 0.05], [105, 199, 0.6]]), { durationSeconds: DURATION });
  assert.equal(creux.length, 2, 'une respiration franche sépare deux phrases');
  // Le même silence, mais d'UN seul bin (0,234 s) : rattrapé par la fusion temporelle.
  const souffle = detectVocalSegments(envelope([[40, 99, 0.6], [100, 100, 0.05], [101, 199, 0.6]]), { durationSeconds: DURATION });
  assert.equal(souffle.length, 1, 'un souffle d’un bin ne coupe pas la phrase');
  // Valeurs non finies : comptées comme un creux, jamais propagées dans les bornes. UN bin corrompu
  // fait un trou de 0,234 s, rattrapé par la fusion — la phrase reste entière.
  const sale = envelope([PHRASE_A]);
  sale[60] = Number.NaN;
  const segs = detectVocalSegments(sale, { durationSeconds: DURATION });
  assert.equal(segs.length, 1, 'un bin corrompu ne coupe pas la phrase');
  for (const v of [segs[0].startSeconds, segs[0].endSeconds, segs[0].peakRms]) assert.ok(Number.isFinite(v), 'aucun NaN ne sort de la détection');
  // Deux bins corrompus font un trou FRANC (0,47 s) : quel que soit le découpage retenu, aucune
  // valeur non finie ne sort et toutes les bornes restent dans la source.
  const sale2 = envelope([PHRASE_A]);
  sale2[60] = Number.NaN;
  sale2[61] = Number.POSITIVE_INFINITY;
  const propres = detectVocalSegments(sale2, { durationSeconds: DURATION });
  assert.ok(propres.length >= 1, 'la voix reste détectée de part et d’autre du trou');
  for (const s of propres) {
    assert.ok(Number.isFinite(s.startSeconds) && Number.isFinite(s.endSeconds) && Number.isFinite(s.peakRms));
    assert.ok(s.startSeconds >= 0 && s.endSeconds <= DURATION, 'bornes dans la source');
  }
  // Entrées dégénérées : aucune phrase plutôt qu’une phrase inventée.
  assert.deepEqual(detectVocalSegments(null, { durationSeconds: DURATION }), []);
  assert.deepEqual(detectVocalSegments(envelope([PHRASE_A]), { durationSeconds: 0 }), [], 'durée inconnue');
  assert.deepEqual(detectVocalSegments(new Float32Array(2).fill(0.9), { durationSeconds: DURATION }), [], 'enveloppe trop courte');
  // Balayage : jamais plus de segments que le plafond exporté, et jamais un segment négatif.
  const many: [number, number, number][] = [];
  for (let i = 0; i < BINS - 6; i += 4) many.push([i, i + 1, 0.8]);
  const borne = detectVocalSegments(envelope(many), { durationSeconds: DURATION, mergeGapSeconds: 0, minDurationSeconds: 0 });
  assert.ok(borne.length <= VOCAL_SEGMENT_DEFAULTS.maxSegments, 'plafond de sécurité respecté');
  for (const s of borne) {
    assert.ok(s.startSeconds >= 0 && s.endSeconds <= DURATION, 'bornes dans la source');
    assert.ok(s.endSeconds > s.startSeconds, 'segment non dégénéré');
  }
});

test('ALC-433 — mute pur : seule la phrase visée change, la liste d’entrée n’est jamais modifiée', () => {
  const segs = detectVocalSegments(envelope([PHRASE_A, PHRASE_B]), { durationSeconds: DURATION, bpm: 120 });
  const avant = JSON.stringify(segs);
  const apres = toggleVocalSegmentMute(segs, 'V2');
  assert.deepEqual(apres.map((s) => s.muted), [false, true], 'seule V2 est coupée');
  assert.equal(JSON.stringify(segs), avant, 'la liste d’entrée est intacte (pure)');
  assert.deepEqual(apres.map((s) => s.id), ['V1', 'V2'], 'aucun ordre ni identifiant perdu');
  const retour = toggleVocalSegmentMute(apres, 'V2');
  assert.deepEqual(retour.map((s) => s.muted), [false, false], 'le mute se rebascule');
  const inconnu = toggleVocalSegmentMute(segs, 'V9');
  assert.deepEqual(inconnu.map((s) => [s.id, s.muted]), segs.map((s) => [s.id, s.muted]), 'identifiant inconnu : rien ne change');
  // Le veto de phrase lit EXACTEMENT la même vérité que la liste.
  assert.equal(vocalSegmentMutedAt(apres, 50), true, 'dans V2 coupée');
  assert.equal(vocalSegmentMutedAt(apres, 1), false, 'avant la première phrase, rien n’est coupé');
});

test('ALC-433 — le veto ne coupe QUE dans une phrase coupée : bornes de fin exclues', () => {
  const segs = toggleVocalSegmentMute(
    detectVocalSegments(envelope([PHRASE_A, PHRASE_B]), { durationSeconds: DURATION, bpm: 120 }),
    'V2'
  );
  const [v1, v2] = segs;
  assert.equal(vocalSegmentAt(segs, v1.startSeconds)?.id, 'V1', 'la borne de début appartient à la phrase');
  assert.equal(vocalSegmentAt(segs, v1.endSeconds), null, 'la borne de fin est EXCLUE');
  assert.equal(vocalSegmentMutedAt(segs, v1.startSeconds), false, 'V1 est ouverte');
  assert.equal(vocalSegmentMutedAt(segs, v2.startSeconds), true, 'V2 est coupée');
  // Entre deux phrases, aucune voix n’est coupée par un segment (il n’y a rien à couvrir).
  const entre = (v1.endSeconds + v2.startSeconds) / 2;
  assert.equal(vocalSegmentAt(segs, entre), null);
  assert.equal(vocalSegmentMutedAt(segs, entre), false, 'hors phrase, le veto n’agit pas');
  assert.equal(vocalSegmentMutedAt(segs, Number.NaN), false, 'instant non fini : aucun veto');
  assert.equal(vocalSegmentMutedAt(null, 1), false, 'aucun segment : aucun veto');
  assert.equal(vocalSegmentAt([], 5), null);
});

test('ALC-433 — déplacement pur : durée conservée, aimant, bornes basses, jamais de NaN', () => {
  const segs = detectVocalSegments(envelope([PHRASE_A, PHRASE_B]), { durationSeconds: DURATION, bpm: 120 });
  const [v1, v2] = segs;
  const duree = v1.endSeconds - v1.startSeconds;
  // Aimant d’une mesure (2 s à 120 BPM) : 30,4 s tombe sur la mesure la plus proche.
  const aimante = moveVocalSegment(segs, 'V1', 30.4, 2);
  assert.equal(aimante[0].startSeconds, 30, 'aimant sur la grille');
  assert.equal(Number((aimante[0].endSeconds - aimante[0].startSeconds).toFixed(3)), Number(duree.toFixed(3)), 'durée conservée au millième');
  assert.equal(aimante[1].startSeconds, v2.startSeconds, 'les autres phrases ne bougent pas');
  assert.equal(segs[0].startSeconds, v1.startSeconds, 'la liste d’entrée est intacte');
  // Sans aimant, la cible est prise telle quelle ; bornée à zéro si elle est négative.
  assert.equal(moveVocalSegment(segs, 'V1', 12.345)[0].startSeconds, 12.345);
  assert.equal(moveVocalSegment(segs, 'V1', -500)[0].startSeconds, 0, 'jamais de borne négative');
  assert.equal(moveVocalSegment(segs, 'V1', -500)[0].endSeconds, Number(duree.toFixed(3)), 'la durée ne devient pas négative');
  // Cible non finie : la phrase est rendue TELLE QUELLE (aucune valeur fabriquée).
  for (const cible of [Number.NaN, Number.POSITIVE_INFINITY]) {
    const out = moveVocalSegment(segs, 'V1', cible);
    assert.equal(out[0].startSeconds, v1.startSeconds, `cible ${cible} : segment inchangé`);
    assert.ok(Number.isFinite(out[0].endSeconds));
  }
  // Aimant invalide (0, négatif, non fini) : ignoré, jamais un déplacement à zéro.
  for (const snap of [0, -3, Number.NaN]) {
    assert.equal(moveVocalSegment(segs, 'V1', 20.4, snap)[0].startSeconds, 20.4, `aimant ${snap} ignoré`);
  }
  // Identifiant inconnu : aucune phrase touchée.
  const inconnu = moveVocalSegment(segs, 'V9', 10);
  assert.deepEqual(inconnu.map((s) => s.startSeconds), segs.map((s) => s.startSeconds));
});

test('ALC-433 — quantification : la mesure contient le début, la fin est arrondie au-dessus', () => {
  const base = detectVocalSegments(envelope([PHRASE_A]), { durationSeconds: DURATION, bpm: 0 }).map((s) => ({ ...s, startBar: 99, endBar: 1 }));
  const seconds = base[0].startSeconds;
  const quant = quantizeVocalSegments(base, { bpm: 120 });
  assert.equal(quant[0].startBar, Math.floor(seconds / 2) + 1, 'mesure qui CONTIENT le début');
  assert.ok(quant[0].endBar >= quant[0].startBar, 'jamais de fin avant le début');
  assert.equal(quant[0].startSeconds, seconds, 'la quantification ne déplace pas la phrase');
  // Sans tempo : les mesures retombent à zéro (aucun barème inventé).
  assert.deepEqual(quantizeVocalSegments(base, { bpm: 0 }).map((s) => [s.startBar, s.endBar]), [[0, 0]]);
  // Le décalage de grille de la platine décale bien le barème.
  const offset = quantizeVocalSegments(base, { bpm: 120, gridOffsetMs: 1000 });
  assert.ok(offset[0].startBar <= quant[0].startBar, 'une grille décalée d’une seconde ne recule pas les mesures');
});

test('ALC-433 — store : la détection est publiée, le veto passe par le SEUL écrivain des gains', () => {
  assert.match(STORE, /import\s*\{[\s\S]{0,2000}?detectVocalSegments,/, 'la loi est importée, jamais recopiée');
  assert.ok(STORE.includes('vocalSegmentsA = $state<VocalSegment[]>([])'), 'état réactif A exposé');
  assert.ok(STORE.includes('vocalSegmentsB = $state<VocalSegment[]>([])'), 'état réactif B exposé');
  assert.ok(/private _vocalSegments: Record<DeckId, VocalSegment\[\]>/.test(STORE), 'vérité NON réactive relue par le moteur');
  // Détection branchée sur l'arrivée RÉELLE de l'enveloppe (montage des stems), pas sur un minuteur.
  assert.ok(/await p\.loadStems\(paths\);[\s\S]{0,600}?this\.deriveVocalSegments\(id\);/.test(STORE), 'détection après montage des stems');
  assert.ok(/deriveVocalSegments\(id: DeckId\): number \{/.test(STORE), 'détection publique (bouton AUTO-DÉCOUPER)');
  assert.ok(STORE.includes("getStemEnvelopes()?.vocals"), 'la source est l’enveloppe réelle du stem VOIX');
  assert.ok(STORE.includes('mutedBefore.some((m) => m.startSeconds < s.endSeconds && s.startSeconds < m.endSeconds)'), 'un mute est reporté par RECOUVREMENT, jamais par rang');
  // Le veto : dans le seul écrivain des gains, et il ne coupe QUE la voix.
  assert.ok(STORE.includes("const phraseVeto = s === 'vocals' && vocalSegmentMutedAt(this._vocalSegments[id], d.elapsedSeconds || 0);"), 'veto de phrase dans applyStemMutes');
  assert.ok(/const veto = [\s\S]{0,1400}?const phraseVeto = [\s\S]{0,200}?const eff = veto \|\| phraseVeto/.test(STORE), 'le veto s’ajoute à celui du repère, sans le remplacer');
  // Une phrase coupée ne touche JAMAIS le mute manuel du DJ ni son fader.
  const bloc = STORE.slice(STORE.indexOf('const phraseVeto'), STORE.indexOf('const diag = Object.fromEntries'));
  assert.ok(!/stemMutes\[s\]\s*=/.test(bloc) && !/stemGains\[s\]\s*=/.test(bloc), 'aucune écriture dans les mutes/gains du DJ');
  // Automate du franchissement : idempotent par clé, et il s'arrête tout seul.
  assert.ok(STORE.includes('if (key === this._vocalSegFrameKey[id]) continue;'), 'aucune rampe relancée à chaque trame');
  assert.ok(STORE.includes('this._vocalSegRaf = keep ? requestAnimationFrame(() => this.tickVocalSegments()) : 0;'), 'l’automate s’arrête quand plus aucune phrase n’est coupée');
  // API d'édition demandée par le ticket.
  assert.ok(/setVocalSegmentMuted\(id: DeckId, segmentId: string, muted: boolean\): boolean/.test(STORE), 'setVocalSegmentMuted');
  assert.ok(/shiftVocalSegment\(id: DeckId, segmentId: string, deltaSeconds: number, snapSeconds\?: number\): boolean/.test(STORE), 'shiftVocalSegment');
  // Éjection : plus d'enveloppe → plus de phrase (aucun veto orphelin sur une piste déchargée).
  assert.ok(/p\?\.disposeStems\(\); \/\/ libère GainNode \/ EQ \/ buffers stems\.\n[\s\S]{0,300}?this\.deriveVocalSegments\(id\);/.test(STORE), 'purge à l’éjection');
});

test('ALC-433 — éditeur : les phrases deviennent des clips, mute et déplacement par la loi', () => {
  // ALC-437 : la bande de phrases à axe SOURCE a disparu — une phrase détectée devient un CLIP de la
  // voie voix, posé à sa mesure d'origine. Chaque phrase reste une cible : son mute est le mute du clip,
  // son déplacement est le glisser-déposer du clip.
  assert.ok(MODAL.includes('sampleClipsFromVocalSegments(segs'), 'chaque phrase devient un clip (loi pure)');
  assert.ok(MODAL.includes('mixerStore.deriveVocalSegments(deck)'), 'AUTO-DÉCOUPER recalcule les phrases de la platine');
  assert.ok(MODAL.includes('mixerStore.vocalSegments(deck)'), 'les phrases DÉTECTÉES sont lues pour les convertir');
  assert.ok(MODAL.includes('data-testid="sample-auto-cut-vocals"'), 'la touche de découpe automatique existe');
  assert.ok(MODAL.includes('aria-pressed={selected.muted}') && MODAL.includes('toggleMute(selected)'), 'clic = mute du clip (donc de la phrase)');
  assert.ok(MODAL.includes('function placeClip(') && MODAL.includes('function nudgeClip('), 'glisser-déposer et décalage de la phrase (voie = axe)');
  assert.ok(MODAL.includes('function toggleLaneMute(') && MODAL.includes('function toggleLaneSolo('), 'muet / solo de toute une voie');
  assert.ok(MODAL.includes("e.key === 'ArrowLeft'") && MODAL.includes('moveCursor(lane.key'), 'déplacement au clavier sur la voie');
  assert.ok(!MODAL.includes('function detectVocalSegments') && !MODAL.includes('function toggleVocalSegmentMute'), 'aucune loi dupliquée dans la vue');
  assert.ok(!MODAL.includes('data-testid="sample-segments"'), 'l’ancienne bande à axe source n’existe plus');
  // Charte : aucun texte sous 9 px (chrome) et le contenu au plancher de 11 px.
  assert.deepEqual(MODAL.match(/text-\[[6-8]px\]/g) ?? [], [], 'plancher utilitaire');
  assert.deepEqual(MODAL.match(/font-size: [6-8]px/g) ?? [], [], 'plancher CSS');
  // La grille de mesures est PEINTE par la feuille (aucun élément par mesure) et le clip porte son nom.
  assert.ok(MODAL.includes('repeating-linear-gradient(90deg, rgba(79,69,57,.28)'), 'grille de mesures peinte par le dégradé répété');
  assert.ok(MODAL.includes('aria-label={`${clip.label}, Platine ${clip.deck}'), 'nom accessible du clip (donc de la phrase)');
});
