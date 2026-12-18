// ALC-311 : tests `node --test` du Bus Glue Master (`masterGlueBus` de `player.ts`).
// Lancement : node --import ./tests/loader.mjs --test tests/masterGlue.test.ts
// On vérifie le CONTRAT du bus : un seul compresseur par contexte, réglages exacts, et surtout
// l'Absence de régression quand le contexte ne fournit pas `createDynamicsCompressor` (moteur ancien
// ou mock de test) — la lecture ne doit jamais être bloquée.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { masterGlueBus, hasMasterGlue } from '$lib/audio/player';

interface FakeParam {
  value: number;
}

function makeGainNode(connections: unknown[]) {
  return {
    gain: { value: 1 },
    connect(target: unknown) {
      connections.push(target);
      return target;
    },
    disconnect() {},
  };
}

function makeContextWithCompressor(connections: unknown[]) {
  const compressor = {
    threshold: { value: 0 } as FakeParam,
    knee: { value: 0 } as FakeParam,
    ratio: { value: 1 } as FakeParam,
    attack: { value: 0 } as FakeParam,
    release: { value: 0 } as FakeParam,
    connect(target: unknown) {
      connections.push(target);
      return target;
    },
    disconnect() {},
  };
  const destination = { name: 'destination' };
  const ctx = {
    destination,
    createGain: () => makeGainNode(connections),
    createDynamicsCompressor: () => compressor,
  } as unknown as AudioContext;
  return { ctx, compressor, destination, connections };
}

test('ALC-311 : le Bus Glue insère UN compresseur doux sur la sortie master', () => {
  const { ctx, compressor, destination, connections } = makeContextWithCompressor([]);

  assert.equal(hasMasterGlue(ctx), false, 'aucun compresseur avant l’appel');

  const bus = masterGlueBus(ctx);
  assert.equal(hasMasterGlue(ctx), true, 'le bus porte un compresseur actif');
  assert.ok(bus.compressor, 'le compresseur est exposé');
  assert.deepEqual(
    bus.params,
    { threshold: -14, knee: 12, ratio: 2.0, attack: 0.015, release: 0.15 },
    'réglages exacts demandés par ALC-311'
  );

  // Réglages réellement posés sur les AudioParams du nœud.
  assert.equal(compressor.threshold.value, -14);
  assert.equal(compressor.knee.value, 12);
  assert.equal(compressor.ratio.value, 2.0);
  assert.equal(compressor.attack.value, 0.015);
  assert.equal(compressor.release.value, 0.15);

  // Chaînage : entrée → compresseur → destination.
  assert.deepEqual(connections, [compressor, destination], 'entrée → compresseur → destination');

  // Idempotence : jamais deux compressions en série pour le même contexte.
  const again = masterGlueBus(ctx);
  assert.equal(again, bus, 'le même bus est rendu au second appel');
  assert.equal(connections.length, 2, 'aucun nœud supplémentaire créé');
});

test('ALC-311 : contexte sans createDynamicsCompressor → relais transparent, jamais d’exception', () => {
  const connections: unknown[] = [];
  const destination = { name: 'destination' };
  const ctx = {
    destination,
    createGain: () => makeGainNode(connections),
  } as unknown as AudioContext;

  const bus = masterGlueBus(ctx);
  assert.equal(bus.compressor, null, 'pas de compresseur disponible');
  assert.equal(bus.params, null);
  assert.equal(hasMasterGlue(ctx), false);
  assert.deepEqual(connections, [destination], 'entrée → destination directement (lecture intacte)');
  assert.equal(masterGlueBus(ctx), bus, 'toujours idempotent');
});

test('ALC-311 : un compresseur défaillant ne casse pas la sortie master', () => {
  const connections: unknown[] = [];
  const destination = { name: 'destination' };
  const ctx = {
    destination,
    createGain: () => makeGainNode(connections),
    createDynamicsCompressor: () => {
      throw new Error('nœud indisponible');
    },
  } as unknown as AudioContext;

  const bus = masterGlueBus(ctx);
  assert.equal(bus.compressor, null, 'échec de création → repli transparent');
  assert.deepEqual(connections, [destination], 'la sortie master reste branchée');
});
