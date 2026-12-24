// ALC-408 : tests `node --test` de l'Étape 1 « Auto-Match Vocal » (inspirée de Matchering / UVR6) —
// profil PUR d'égalisation et de mise à niveau RMS (`computeVocalMatchProfile`), bornage strict des
// trois corrections, repli neutre, et réinitialisation propre à 0 dB côté chaîne WebAudio (`Player`).
// Lancement : node --import ./tests/loader.mjs --test tests/vocalMatch.test.ts
//
// Aucun navigateur : le contexte WebAudio est mocké (mêmes conventions que tests/glueReverb.test.ts) et
// les enveloppes sont de simples tableaux d'amplitude — la loi testée est pure, donc réellement exécutée.

import { test } from 'node:test';
import assert from 'node:assert/strict';

/** Enveloppe constante d'amplitude `amp` (ce que `Player.computeEnvelope` produit : 512 bins 0..1). */
function env(amp: number, length = 512): Float32Array {
  return Float32Array.from({ length }, () => amp);
}

function param(initial: number) {
  return {
    value: initial,
    cancelScheduledValues() {},
    setValueAtTime(v: number) {
      this.value = v;
    },
    setTargetAtTime(v: number) {
      // Le mock applique la cible immédiatement : le lissage WebAudio n'est pas mesurable ici.
      this.value = v;
    },
  };
}

function biquad() {
  return { label: 'biquad', type: 'peaking', frequency: param(0), Q: param(1), gain: param(0), connect() {}, disconnect() {} };
}

function ctxWith() {
  const ctx: any = {
    sampleRate: 48000,
    state: 'running',
    currentTime: 0,
    destination: { name: 'destination' },
    createGain: () => ({ label: 'gain', gain: param(1), connect() {}, disconnect() {} }),
    createBiquadFilter: () => biquad(),
    createAnalyser: () => ({ label: 'analyser', fftSize: 1024, connect() {}, getByteTimeDomainData() {} }),
    createMediaElementSource: () => ({ connect() {}, disconnect() {} }),
    createBufferSource: () => ({
      buffer: null,
      playbackRate: param(1),
      detune: param(0),
      connect() {},
      disconnect() {},
      start() {},
      stop() {},
    }),
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  return ctx;
}

/** Prépare un `Player` sur contexte mocké (aucun nœud réel créé hors `loadStems`). */
async function makePlayer(id: string) {
  const { Player } = await import('$lib/audio/player');
  const ctx = ctxWith();
  const audio: any = {
    paused: true,
    currentTime: 0,
    playbackRate: 1,
    muted: false,
    src: '',
    addEventListener() {},
    pause() {},
    play: () => Promise.resolve(),
    removeAttribute() {},
    load() {},
  };
  (globalThis as any).AudioContext = function () {
    return ctx;
  };
  (globalThis as any).document = { createElement: () => audio };
  (globalThis as any).window = { setInterval: () => 1, clearInterval() {} };
  return new Player(id);
}

test('ALC-408 : le profil Auto-Match reste borné sur des cas extrêmes (voix trop faible / trop forte)', async () => {
  const { computeVocalMatchProfile, VOCAL_MATCH } = await import('$lib/audio/stemMix');

  // Lit instrumental « plein » (drums/bass/other à 0,5 → ≈ −1,25 dBFS RMS après sommation des puissances).
  const bed = [env(0.5), env(0.5), env(0.5)];

  // 1. Voix TRÈS FAIBLE (0,01 → −40 dBFS) : trim saturé en HAUT, chaleur saturée en HAUT.
  const weak = computeVocalMatchProfile(bed, env(0.01));
  assert.equal(weak.gainTrimDb, VOCAL_MATCH.gainTrimDbMax, 'trim borné à +4.5 dB');
  assert.equal(weak.warmthDb, VOCAL_MATCH.warmthDbMax, 'voix maigre → chaleur bornée à +2.0 dB');
  assert.equal(weak.presenceShelfDb, VOCAL_MATCH.presenceDbMin, 'lit dense → brillance bornée à −3.0 dB');

  // 2. Voix TRÈS FORTE (1,0 → 0 dBFS) face à un lit ténu (0,02 → ≈ −29,2 dBFS) : trim et chaleur au PLANCHER.
  const quietBed = [env(0.02), env(0.02), env(0.02)];
  const strong = computeVocalMatchProfile(quietBed, env(1));
  assert.equal(strong.gainTrimDb, VOCAL_MATCH.gainTrimDbMin, 'trim borné à −4.5 dB');
  assert.equal(strong.warmthDb, VOCAL_MATCH.warmthDbMin, 'voix dominante → chaleur bornée à −3.0 dB');
  assert.ok(
    strong.presenceShelfDb > VOCAL_MATCH.presenceDbMin && strong.presenceShelfDb <= VOCAL_MATCH.presenceDbMax,
    `lit aéré → brillance remontée mais bornée (${strong.presenceShelfDb})`
  );

  // 3. Balayage : AUCUNE valeur ne sort jamais de ses bornes, quelle que soit l'amplitude.
  for (let i = 1; i <= 60; i++) {
    const amp = i / 60;
    const p = computeVocalMatchProfile(bed, env(amp));
    assert.ok(
      p.gainTrimDb >= VOCAL_MATCH.gainTrimDbMin && p.gainTrimDb <= VOCAL_MATCH.gainTrimDbMax,
      `gainTrimDb borné (${amp} → ${p.gainTrimDb})`
    );
    assert.ok(
      p.presenceShelfDb >= VOCAL_MATCH.presenceDbMin && p.presenceShelfDb <= VOCAL_MATCH.presenceDbMax,
      `presenceShelfDb borné (${amp} → ${p.presenceShelfDb})`
    );
    assert.ok(
      p.warmthDb >= VOCAL_MATCH.warmthDbMin && p.warmthDb <= VOCAL_MATCH.warmthDbMax,
      `warmthDb borné (${amp} → ${p.warmthDb})`
    );
  }
});

test('ALC-408 : signal silencieux ou enveloppe absente → profil NEUTRE (aucune correction inventée)', async () => {
  const { computeVocalMatchProfile, VOCAL_MATCH_NEUTRAL, envelopeRmsDb } = await import('$lib/audio/stemMix');

  assert.deepEqual(computeVocalMatchProfile(null, null), VOCAL_MATCH_NEUTRAL, 'aucune enveloppe');
  assert.deepEqual(computeVocalMatchProfile([], env(0.5)), VOCAL_MATCH_NEUTRAL, 'lit vide');
  assert.deepEqual(computeVocalMatchProfile([env(0.5)], null), VOCAL_MATCH_NEUTRAL, 'voix absente');
  assert.deepEqual(computeVocalMatchProfile([env(0.5)], new Float32Array(0)), VOCAL_MATCH_NEUTRAL, 'voix vide');
  assert.deepEqual(computeVocalMatchProfile([env(0.5)], env(0)), VOCAL_MATCH_NEUTRAL, 'voix silencieuse (0)');
  assert.deepEqual(
    computeVocalMatchProfile([env(0), env(0)], env(0.5)),
    VOCAL_MATCH_NEUTRAL,
    'lit silencieux'
  );
  assert.deepEqual(
    computeVocalMatchProfile([new Float32Array([Number.NaN, Number.NaN])], env(0.5)),
    VOCAL_MATCH_NEUTRAL,
    'enveloppes non finies'
  );
  // Le profil neutre rendu est bien une COPIE (jamais la constante partagée).
  const neutral = computeVocalMatchProfile(null, null);
  assert.notEqual(neutral, VOCAL_MATCH_NEUTRAL, 'copie indépendante');
  assert.deepEqual(Object.keys(neutral).sort(), ['gainTrimDb', 'presenceShelfDb', 'warmthDb']);

  // Niveau RMS d'une enveloppe constante : 20·log10(amplitude).
  assert.ok(Math.abs(envelopeRmsDb(env(0.5)) - 20 * Math.log10(0.5)) < 1e-9);
  assert.equal(envelopeRmsDb(null), -Infinity);
});

test('ALC-408 : niveau calé sur la cible, brillance et chaleur cohérentes avec le lit', async () => {
  const { computeVocalMatchProfile } = await import('$lib/audio/stemMix');
  const bed = [env(0.5), env(0.5), env(0.5)]; // ≈ −1,25 dBFS

  // Voix à 0,6 (≈ −4,44 dBFS) : la voix est ~3,2 dB SOUS le lit → trim positif non saturé.
  const p = computeVocalMatchProfile(bed, env(0.6));
  assert.equal(p.gainTrimDb, 3.188, 'trim = cible − niveau voix');
  assert.equal(p.warmthDb, 0.797, 'chaleur = 0,25 × déficit');
  assert.equal(p.presenceShelfDb, -3, 'lit dense → aucune brillance ajoutée');

  // Cible explicite : le trim suit `targetRmsDb`, jamais le lit (ici −6 dBFS, sans saturation).
  const targeted = computeVocalMatchProfile(bed, env(0.6), -6);
  assert.equal(targeted.gainTrimDb, -1.563, 'cible −6 dBFS appliquée');
  assert.equal(
    computeVocalMatchProfile(bed, env(0.6), -10).gainTrimDb,
    -4.5,
    'une cible lointaine est bornée à −4.5 dB'
  );

  // Chaleur : une voix plus FORTE que le lit est éclaircie (anti-boue), bornée à −3 dB.
  const loud = computeVocalMatchProfile(bed, env(0.95));
  assert.equal(loud.warmthDb, -0.201, 'voix au-dessus du lit → chaleur négative');
  assert.equal(loud.gainTrimDb, -0.804, 'voix au-dessus du lit → trim négatif');
  assert.ok(loud.warmthDb >= -3 && loud.gainTrimDb >= -4.5, 'bornes respectées');
});

test('ALC-408 : `resetVocalMatch()` ramène les trois nœuds à 0 dB (et n’écrase jamais le fader du DJ)', async () => {
  const { VOCAL_MATCH, VOCAL_MATCH_NEUTRAL } = await import('$lib/audio/stemMix');
  const p = await makePlayer('B');

  assert.equal(p.hasVocalMatch(), false, 'la chaîne naît avec le stem `vocals` (loadStems)');
  assert.deepEqual(p.vocalMatchProfile(), VOCAL_MATCH_NEUTRAL, 'repos : neutre strict');

  // Nœuds factices injectés à la place de la chaîne réelle (créée par `loadStems`, hors test Node).
  const warmth = { gain: param(0) };
  const presence = { gain: param(0) };
  const trim = { gain: param(1) };
  (p as any).vocalMatch = { warmth, presence, trim };

  const profile = { gainTrimDb: 4.5, presenceShelfDb: 3.5, warmthDb: 2 };
  p.setVocalMatch(profile);
  assert.equal(warmth.gain.value, 2, 'chaleur appliquée (lowshelf 250 Hz)');
  assert.equal(presence.gain.value, 3.5, 'brillance appliquée (peaking 3,2 kHz)');
  assert.equal(Number(trim.gain.value.toFixed(4)), Number(Math.pow(10, 4.5 / 20).toFixed(4)), 'trim = +4.5 dB en gain linéaire');
  assert.deepEqual(p.vocalMatchProfile(), profile);
  assert.equal(VOCAL_MATCH.rampSeconds, 0.08, 'rampe anti-clic de 80 ms');

  // Idempotence : un profil identique ne reprogramme rien (boucle 60 fps).
  (warmth.gain as any).value = 123;
  p.setVocalMatch(profile);
  assert.equal(warmth.gain.value, 123, 'aucune reprogrammation à profil inchangé');

  // Réinitialisation : retour EXACT au neutre sur les trois nœuds.
  p.resetVocalMatch();
  assert.equal(warmth.gain.value, 0, 'chaleur relâchée à 0 dB');
  assert.equal(presence.gain.value, 0, 'brillance relâchée à 0 dB');
  assert.equal(trim.gain.value, 1, 'trim relâché à ×1 (0 dB)');
  assert.deepEqual(p.vocalMatchProfile(), VOCAL_MATCH_NEUTRAL, 'état remis au neutre');

  // Le fader / mute du DJ vit sur `stemGains.vocals` : le profil n'y touche JAMAIS.
  const djFader = { gain: param(0.42) };
  (p as any).stemGains = { vocals: djFader, drums: { gain: param(1) }, bass: { gain: param(1) }, other: { gain: param(1) } };
  p.setVocalMatch({ gainTrimDb: -4.5, presenceShelfDb: -3, warmthDb: -3 });
  assert.equal(djFader.gain.value, 0.42, 'le fader du DJ reste intact');
  p.resetVocalMatch();
  assert.equal(djFader.gain.value, 0.42, 'le fader du DJ survit aussi à la réinitialisation');
  assert.equal(trim.gain.value, 1);

  // Profil absent / non fini : repli neutre sur la valeur fautive, jamais NaN dans la chaîne.
  p.setVocalMatch({ gainTrimDb: Number.NaN, presenceShelfDb: 1, warmthDb: 1 });
  assert.equal(trim.gain.value, 1, 'trim non fini → 0 dB (×1)');
  assert.equal(warmth.gain.value, 1, 'les autres bandes suivent le profil demandé');
  p.setVocalMatch(null);
  assert.deepEqual(p.vocalMatchProfile(), VOCAL_MATCH_NEUTRAL, 'profil absent → neutre');
  assert.equal(warmth.gain.value, 0);
  assert.equal(presence.gain.value, 0);
  assert.equal(trim.gain.value, 1);
});

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-414 — Auto-Match Vocal calibré sur le CHANT RÉEL : les silences (intro, breaks, respirations)
// ne diluent plus la mesure, et le plafond de trim passe de +4.5 à +9.0 dB (rattrapage d'un écart de
// 10 à 12 dB entre un master moderne et la voix d'un *extended mix*).
// ═══════════════════════════════════════════════════════════════════════════════════════════════════

test('ALC-414 : le RMS vocal est mesuré sur les trames ACTIVES — les silences ne noient plus la voix', async () => {
  const { computeVocalMatchProfile, envelopeActiveRmsDb, envelopeRmsDb, VOCAL_MATCH } = await import(
    '$lib/audio/stemMix'
  );
  const { envelopeRmsDb: flat } = await import('$lib/audio/stemMix');

  // Voix INTERMITTENTE : chant à 0,8 sur 20 % des trames, silence à 0,05 sur le reste (intro + breaks).
  const intermittent = new Float32Array(100);
  for (let i = 0; i < intermittent.length; i++) intermittent[i] = i < 20 ? 0.8 : 0.05;
  const active = envelopeActiveRmsDb(intermittent);
  assert.ok(
    active > flat(intermittent),
    `le chant mesuré sur ses trames actives est plus fort que la moyenne diluée (${active} > ${flat(intermittent)})`
  );
  assert.ok(
    Math.abs(active - 20 * Math.log10(0.8)) < 0.2,
    `les trames actives rendent le niveau du CHANT (${active} ≈ −1,94 dBFS)`
  );
  // L'écart est bien celui qui faussait le profil : plusieurs dB de dilution.
  assert.ok(flat(intermittent) < 20 * Math.log10(0.8) - 3);

  // Une enveloppe CONSTANTE (100 % au pic) rend exactement la mesure « à plat » : aucun changement de
  // comportement sur les cas déjà couverts.
  const constant = env(0.5);
  assert.equal(envelopeActiveRmsDb(constant), envelopeRmsDb(constant));

  // Bornes de la loi : silence strict, enveloppe absente, ratio neutre (≤ 0 ou non fini) → mesure à plat.
  assert.equal(envelopeActiveRmsDb(env(0)), -Infinity);
  assert.equal(envelopeActiveRmsDb(null), -Infinity);
  assert.equal(envelopeActiveRmsDb(new Float32Array(0)), -Infinity);
  assert.equal(envelopeActiveRmsDb(constant, 0), envelopeRmsDb(constant));
  assert.equal(envelopeActiveRmsDb(constant, Number.NaN), envelopeRmsDb(constant));
  // Un pic ISOLÉ entouré de silence ne rend jamais -Infinity : sa trame fait foi.
  const spike = new Float32Array([0, 0, 0.9, 0, 0]);
  assert.ok(Math.abs(envelopeActiveRmsDb(spike) - 20 * Math.log10(0.9)) < 1e-6);
  assert.equal(VOCAL_MATCH.activeFrameRatio, 0.25);

  // Le profil utilise la mesure ACTIVE : sur ce même matériel, il ne se croit plus en face d'une voix
  // deux fois plus faible qu'elle ne l'est.
  const bed = [env(0.5), env(0.5), env(0.5)];
  const p = computeVocalMatchProfile(bed, intermittent);
  // Même matériel mesuré « à plat » : la voix y paraît plus faible, donc le trim y serait plus haut.
  const naive = computeVocalMatchProfile(bed, env(0.36));
  assert.ok(p.gainTrimDb <= naive.gainTrimDb, `profil actif (${p.gainTrimDb}) ≤ profil dilué (${naive.gainTrimDb})`);
});

test('ALC-414 : plafond de trim relevé à +9.0 dB — un écart de master à extended mix est rattrapé', async () => {
  const { computeVocalMatchProfile, VOCAL_MATCH } = await import('$lib/audio/stemMix');

  assert.equal(VOCAL_MATCH.gainTrimDbMax, 9.0, 'plafond relevé de +4.5 à +9.0 dB');
  assert.equal(VOCAL_MATCH.gainTrimDbMin, -4.5, 'le plancher est inchangé');

  // Lit master moderne (drums+bass+other à 0,7 → ≈ +0,68 dBFS) face à une voix d'extended mix à 0,06
  // (≈ −24,4 dBFS) : l'écart réel est d'environ 25 dB → le trim sature au NOUVEAU plafond, jamais au
  // plancher, et le limiteur du bus vocal (player.ts) rattrape les crêtes.
  const loudBed = [env(0.7), env(0.7), env(0.7)];
  const weak = computeVocalMatchProfile(loudBed, env(0.06));
  assert.equal(weak.gainTrimDb, 9.0, 'trim saturé à +9.0 dB (et non plus +4.5)');
  // Sur ce cas, l'ancien plafond aurait bridé la correction de près de 5 dB : c'était la voix « trop faible ».
  assert.ok(weak.gainTrimDb - 4.5 >= 4.4, 'gain de correction supplémentaire ≈ +4.5 dB');
  // Balayage : la borne haute tient sur toute la plage, y compris aux extrêmes.
  for (const amp of [0.001, 0.005, 0.01, 0.02, 0.05, 0.1]) {
    const p = computeVocalMatchProfile(loudBed, env(amp));
    assert.ok(
      p.gainTrimDb >= VOCAL_MATCH.gainTrimDbMin && p.gainTrimDb <= VOCAL_MATCH.gainTrimDbMax,
      `trim borné (${amp} → ${p.gainTrimDb})`
    );
  }
});
