// ALC-415 : tests `node --test` du MODE STUDIO — loi de sélection `standard` vs `studio` (utils
// stemQuality), mémoire du choix, crédit licence MDX-Net, et comportement du STORE : interrogation du
// disque, téléchargement 1-clic, désinstallation, repli sur le cache standard.
// Lancement : node --import ./tests/loader.mjs --test tests/stemQuality.test.ts

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { __setInvoke, __getCalls, __reset } from './mocks/tauri-core.mjs';
import {
  STEM_QUALITY_STORAGE_KEY,
  mdxDownloadLabel,
  isStemQualityMode,
  readStoredStemQualityMode,
  resolveStemQualityMode,
  stemQualityNeedsModel,
  stemsModelVersionIsStudio,
  storeStemQualityMode,
} from '$lib/utils/stemQuality';
import { THIRD_PARTY_LICENSES, thirdPartyLicenseById } from '$lib/data/thirdPartyLicenses';

// Runes Svelte 5 : shim IDENTITÉ installé avant tout import du store (convention du dépôt — le store
// `mixer.svelte.ts` n'est importable sous Node qu'avec `$state` / `$derived` présents sur `globalThis`).
const rune = Object.assign((x: unknown) => x, {
  raw: (x: unknown) => x,
  by: (fn: () => unknown) => fn(),
});
Object.assign(globalThis, { $state: rune, $derived: rune });

/** Faux `localStorage` (les tests `node --test` n'ont pas de DOM). */
function withFakeStorage(): { store: Map<string, string>; restore: () => void } {
  const store = new Map<string, string>();
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (store.has(k) ? (store.get(k) as string) : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  };
  return {
    store,
    restore: () => {
      if (previous === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

beforeEach(() => __reset());

test('ALC-415 : loi de sélection — STUDIO sans modèle retombe TOUJOURS en standard', () => {
  assert.equal(resolveStemQualityMode('studio', true), 'studio');
  assert.equal(resolveStemQualityMode('studio', false), 'standard', 'modèle absent → standard');
  assert.equal(resolveStemQualityMode('standard', true), 'standard');
  assert.equal(resolveStemQualityMode('standard', false), 'standard');

  assert.equal(stemQualityNeedsModel('studio', false), true, 'le panneau proposera le téléchargement');
  assert.equal(stemQualityNeedsModel('studio', true), false);
  assert.equal(stemQualityNeedsModel('standard', false), false);

  assert.equal(isStemQualityMode('studio'), true);
  assert.equal(isStemQualityMode('standard'), true);
  assert.equal(isStemQualityMode('STUDIO'), false, 'comparaison stricte, jamais devinée');
  assert.equal(isStemQualityMode(null), false);
  assert.equal(isStemQualityMode(undefined), false);
});

test('ALC-415 : provenance des stems — la version de modèle dit si le cache est STUDIO', () => {
  // Version écrite par le backend pour le cache Studio (ALC-409/410).
  assert.equal(stemsModelVersionIsStudio('htdemucs-4s-onnx+mdx-vocal+ensemble'), true);
  assert.equal(stemsModelVersionIsStudio('htdemucs-4s-onnx+mdx-vocal'), true);
  // Version standard : jamais de MDX-Net dans le marqueur.
  assert.equal(stemsModelVersionIsStudio('htdemucs-4s-onnx'), false);
  assert.equal(stemsModelVersionIsStudio(''), false);
  assert.equal(stemsModelVersionIsStudio(null), false);
  assert.equal(stemsModelVersionIsStudio(undefined), false);
});

test('ALC-415 : libellé de téléchargement — pourcentage ENTIER borné, échec explicite', () => {
  assert.equal(mdxDownloadLabel('idle', 0), 'TÉLÉCHARGER MODÈLE (67 MO)');
  assert.equal(mdxDownloadLabel('downloading', 0), 'TÉLÉCHARGEMENT 0%');
  assert.equal(mdxDownloadLabel('downloading', 42), 'TÉLÉCHARGEMENT 42%');
  assert.equal(mdxDownloadLabel('downloading', 100), 'TÉLÉCHARGEMENT 100%');
  assert.equal(mdxDownloadLabel('downloading', 3), 'TÉLÉCHARGEMENT 3%');
  assert.equal(mdxDownloadLabel('downloading', 300), 'TÉLÉCHARGEMENT 100%', 'jamais au-delà de 100 %');
  assert.equal(mdxDownloadLabel('downloading', -5), 'TÉLÉCHARGEMENT 0%');
  assert.equal(mdxDownloadLabel('downloading', Number.NaN), 'TÉLÉCHARGEMENT 0%');
  assert.equal(mdxDownloadLabel('error', 50), 'TÉLÉCHARGEMENT ÉCHOUÉ — RÉESSAYER');
});

test('ALC-415 : mémoire du choix — préférence persistée, stockage refusé jamais bloquant', () => {
  const fake = withFakeStorage();
  try {
    assert.equal(readStoredStemQualityMode(), null, 'aucun choix mémorisé au départ');
    storeStemQualityMode('studio');
    assert.equal(fake.store.get(STEM_QUALITY_STORAGE_KEY), 'studio');
    assert.equal(readStoredStemQualityMode(), 'studio');
    storeStemQualityMode('standard');
    assert.equal(readStoredStemQualityMode(), 'standard');
    // Une valeur inconnue en stockage n'est jamais interprétée de force.
    fake.store.set(STEM_QUALITY_STORAGE_KEY, 'STUDIO');
    assert.equal(readStoredStemQualityMode(), null);
  } finally {
    fake.restore();
  }
  // Stockage qui refuse d'écrire (mode privé / quota) : l'appel ne lève jamais.
  const refusing = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: () => {
      throw new Error('accès refusé');
    },
    setItem: () => {
      throw new Error('quota dépassé');
    },
  };
  storeStemQualityMode('studio');
  assert.equal(readStoredStemQualityMode(), null);
  if (refusing === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
  else (globalThis as { localStorage?: unknown }).localStorage = refusing;
});

test('ALC-415 : crédit licence — le modèle MDX-Net / UVR est enregistré sous licence MIT', () => {
  const entry = thirdPartyLicenseById('mdx-net-uvr');
  assert.ok(entry, 'le modèle vocal du Mode STUDIO est crédité');
  assert.equal(entry?.license, 'MIT');
  assert.match(entry?.name ?? '', /MDX-Net/);
  assert.match(entry?.authors ?? '', /KUIELab/);
  assert.match(entry?.authors ?? '', /Anjok07/);
  assert.match(entry?.notice ?? '', /ni développé, ni approuvé|Ultimate Vocal Remover/);
  assert.equal(thirdPartyLicenseById('inexistant'), null);
  assert.ok(THIRD_PARTY_LICENSES.every((e) => e.license && e.authors && e.source && e.notice));
});

// ── Comportement du STORE (état réactif + appels IPC) ─────────────────────────────────────────────

test('ALC-415 : le store reflète le DISQUE — statut interrogé, mode demandé vs mode effectif', async () => {
  const { mixerStore } = await import('$lib/stores/mixer.svelte');

  // Modèle absent sur disque → le mode effectif reste standard, même si l'utilisateur demande Studio.
  __setInvoke(async () => ({ installed: false, modelPath: 'C:\\models\\mdx_vocal.onnx', modelSizeBytes: 0 }));
  assert.equal(await mixerStore.refreshMdxModelStatus(), false);
  assert.equal(mixerStore.mdxModelInstalled, false);
  mixerStore.setStemQualityMode('studio');
  assert.equal(mixerStore.stemQualityMode, 'studio', 'le choix utilisateur est mémorisé tel quel');
  assert.equal(mixerStore.effectiveStemQualityMode, 'standard', 'mais jamais appliqué sans modèle');
  assert.equal(mixerStore.stemQualityNeedsModel, true);

  // Modèle installé (66,8 Mo) → Studio devient effectif, et le drapeau « télécharger » retombe.
  __setInvoke(async () => ({
    installed: true,
    modelPath: 'C:\\models\\mdx_vocal.onnx',
    modelSizeBytes: 66_800_000,
  }));
  assert.equal(await mixerStore.refreshMdxModelStatus(), true);
  assert.equal(mixerStore.mdxModelInstalled, true);
  assert.equal(mixerStore.effectiveStemQualityMode, 'studio');
  assert.equal(mixerStore.stemQualityNeedsModel, false);

  // Backend muet (commande absente du build) : jamais d'exception, on reste en standard.
  __setInvoke(async () => {
    throw new Error('commande inconnue');
  });
  assert.equal(await mixerStore.refreshMdxModelStatus(), false);
  assert.equal(mixerStore.mdxModelInstalled, false);
  assert.equal(mixerStore.effectiveStemQualityMode, 'standard');
});

test('ALC-415 : téléchargement 1-clic — progression réelle, bascule en STUDIO, échec sans mensonge', async () => {
  const { mixerStore } = await import('$lib/stores/mixer.svelte');

  // Succès : la progression est poussée par le canal, puis le mode bascule en Studio.
  let sent: ((p: number) => void) | null = null;
  __setInvoke(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd !== 'download_mdx_vocal_model') throw new Error(`commande inattendue: ${cmd}`);
    const ch = args?.onProgress as { onmessage: (p: number) => void };
    sent = ch.onmessage;
    sent(0.5);
    return { installed: true, modelPath: 'C:\\models\\mdx_vocal.onnx', modelSizeBytes: 66_800_000 };
  });
  assert.equal(await mixerStore.installMdxVocalModel(), true);
  assert.equal(mixerStore.mdxDownloadProgress, 100, 'progression ramenée à 100 % en fin de téléchargement');
  assert.equal(mixerStore.mdxDownloadStatus, 'idle');
  assert.equal(mixerStore.mdxDownloadError, null);
  assert.equal(mixerStore.mdxModelInstalled, true);
  assert.equal(mixerStore.stemQualityMode, 'studio', 'le Mode STUDIO s’active automatiquement');

  // Échec réseau : état d'erreur explicite, mode NON basculé, aucune exception propagée.
  mixerStore.setStemQualityMode('standard');
  __setInvoke(async () => {
    throw new Error('toutes les sources ont échoué');
  });
  assert.equal(await mixerStore.installMdxVocalModel(), false);
  assert.equal(mixerStore.mdxDownloadStatus, 'error');
  assert.equal(mixerStore.mdxDownloadProgress, 0);
  assert.match(mixerStore.mdxDownloadError ?? '', /échoué/);
  assert.equal(mixerStore.effectiveStemQualityMode, 'standard');

  // Téléchargement « réussi » mais modèle absent au bout du compte : jamais considéré comme installé.
  __setInvoke(async () => ({ installed: false, modelPath: 'x', modelSizeBytes: 0 }));
  assert.equal(await mixerStore.installMdxVocalModel(), false);
  assert.equal(mixerStore.mdxDownloadStatus, 'error');
  assert.equal(mixerStore.mdxModelInstalled, false);
});

test('ALC-415 : désinstallation — retour en Standard et statut vidé', async () => {
  const { mixerStore } = await import('$lib/stores/mixer.svelte');
  __setInvoke(async (cmd: string) => {
    if (cmd === 'uninstall_mdx_vocal_model') {
      return { installed: false, modelPath: 'C:\\models\\mdx_vocal.onnx', modelSizeBytes: 0 };
    }
    return { installed: true, modelPath: 'C:\\models\\mdx_vocal.onnx', modelSizeBytes: 66_800_000 };
  });
  await mixerStore.refreshMdxModelStatus();
  mixerStore.setStemQualityMode('studio');
  assert.equal(mixerStore.effectiveStemQualityMode, 'studio');

  assert.equal(await mixerStore.uninstallMdxVocalModel(), true);
  assert.equal(mixerStore.mdxModelInstalled, false);
  assert.equal(mixerStore.stemQualityMode, 'standard', 'on revient en standard');
  assert.equal(mixerStore.mdxDownloadError, null);
  assert.equal(mixerStore.mdxDownloadProgress, 0);
});

test('ALC-415 : séparation — STUDIO sans modèle n’appelle JAMAIS la commande Studio', async () => {
  const { mixerStore } = await import('$lib/stores/mixer.svelte');
  const deck = mixerStore.getDeck('A');
  deck.filePath = 'C:\\musique\\titre.flac';
  deck.stemsStatus = 'idle';
  deck.stems = null;
  mixerStore.setStemQualityMode('studio');
  __setInvoke(async () => ({ installed: false, modelPath: 'x', modelSizeBytes: 0 }));
  await mixerStore.refreshMdxModelStatus();

  __setInvoke(async () => ({
    sourcePath: 'C:\\musique\\titre.flac',
    vocals: 'v', drums: 'd', bass: 'b', other: 'o',
    modelVersion: 'htdemucs-4s-onnx',
    processingTimeMs: 1,
  }));
  __reset(); // l'interrogation du statut ne fait pas partie du contrat de la séparation
  await mixerStore.extractDeckStems('A');
  const cmds = __getCalls().map((c) => c.command);
  assert.deepEqual(cmds, ['separate_stems'], 'repli standard : la commande Studio n’est pas appelée');
  assert.equal(mixerStore.deckStemsAreStudio('A'), false);

  // Modèle installé + mode Studio → c'est bien la commande Studio qui part, et les stems sont marqués.
  __setInvoke(async (cmd: string) => {
    if (cmd === 'get_mdx_vocal_status') return { installed: true, modelPath: 'x', modelSizeBytes: 66_800_000 };
    return {
      sourcePath: 'C:\\musique\\titre.flac',
      vocals: 'v', drums: 'd', bass: 'b', other: 'o',
      modelVersion: 'htdemucs-4s-onnx+mdx-vocal+ensemble',
      processingTimeMs: 1,
    };
  });
  await mixerStore.refreshMdxModelStatus();
  await mixerStore.extractDeckStems('A');
  assert.ok(__getCalls().some((c) => c.command === 'separate_stems_studio'));
  assert.equal(mixerStore.deckStemsAreStudio('A'), true, 'les stems viennent du cache Studio');
  // La piste est déjà en Studio : « AFFINER VOIX » ne relance rien.
  __reset();
  assert.equal(await mixerStore.reextractDeckStemsStudio('A'), false);
  assert.ok(
    !__getCalls().some((c) => c.command === 'separate_stems_studio'),
    `aucune relance quand rien n’est à affiner (status=${deck.stemsStatus}, studio=${mixerStore.deckStemsAreStudio('A')})`
  );
});
