// ALC-165-2 : resolveur `$lib` pour `node --test`.
// Node 26 dé-srtipe nativement les types TS ; il ne connait pas l'alias SvelteKit `$lib`.
// Ce loader mappe `$lib/...` vers `../src/lib/...` afin que le moteur pur soit testable
// hors du bundler (aucun import Svelte, aucun DOM).

import { register } from 'node:module';

// Node >= 20.6 : `--import` évalue ce module mais sans l'activer comme hooks.
// `register()` (self-hook) rend le resolveur `$lib` actif pour `node --test`.
// (Un simple avertissement de déprédation est émis sous Node 26 — sans impact sur les tests.)
register(import.meta.url);

export async function resolve(specifier, context, nextResolve) {
  if (typeof specifier === 'string' && specifier.startsWith('$lib/')) {
    let rel = specifier.slice('$lib/'.length);
    // l'import sans extension -> ajouter .ts pour l'ESM de-stripe de Node 26
    if (!/\.(ts|js|mjs|cjs)$/.test(rel)) rel += '.ts';
    const target = new URL('../src/lib/' + rel, import.meta.url);
    return nextResolve(target.href, context);
  }
  // ALC-272 : redirige le SDK Tauri vers un mock, pour que `src/lib/ipc/client.ts` soit
  // testable sous `node --test` sans WebView2 (espionnage des arguments `invoke`).
  if (specifier === '@tauri-apps/api/core') {
    const mock = new URL('./mocks/tauri-core.mjs', import.meta.url);
    return nextResolve(mock.href, context);
  }
  // ALC-428 : un import RELATIF sans extension (`./rollWaveform`) est résolu par le bundler, pas par
  // l'ESM de Node. Le loader applique la même règle que pour `$lib` : on ajoute `.ts` quand le
  // spécifieur est relatif et sans extension, sinon la loi partagée reste intestable hors bundler.
  if (typeof specifier === 'string' && /^\.\.?\//.test(specifier) && !/\.[a-z0-9]+$/i.test(specifier)) {
    const base = context.parentURL ? new URL(specifier, context.parentURL) : null;
    if (base) return nextResolve(base.href + '.ts', context);
  }
  return nextResolve(specifier, context);
}