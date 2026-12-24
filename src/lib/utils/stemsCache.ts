/**
 * ALC-502 — LE REPLI DE CACHE DES STEMS, EN LOI PURE ET TESTABLE.
 *
 * Sorti de `applyCachedStems()` à la demande de l'audit ALC-501 : la décision « quel cache interroger,
 * dans quel ordre » ne doit pas être une affirmation dans un commentaire — elle doit se REJOUER.
 *
 *   mode STANDARD → ['standard', 'studio']   (le correctif ALC-501)
 *   mode STUDIO   → ['studio', 'standard']   (comportement ALC-415 conservé)
 *
 * `sonder` est la seule porte vers le disque : on lui passe la fonction qui interroge un cache. Aucune
 * séparation n'est possible ici — la loi ne connaît que deux sondes en lecture.
 */

export type CacheStems = 'standard' | 'studio';
export type ModeStems = 'standard' | 'studio';

/** L'ordre des sondes : chaque mode interroge son cache d'abord, puis l'autre. */
export function ordreSondesCache(mode: ModeStems): CacheStems[] {
  return mode === 'studio' ? ['studio', 'standard'] : ['standard', 'studio'];
}

/**
 * Rend le premier cache qui répond, ou `null` si les deux sont vides.
 * `sonder` reçoit le nom du cache et rend les chemins (ou null). Elle est appelée dans l'ordre de
 * `ordreSondesCache(mode)` — jamais plus loin que nécessaire.
 */
export async function resoudreCacheStems<T>(
  mode: ModeStems,
  sonder: (cache: CacheStems) => Promise<T | null>,
): Promise<{ chemins: T | null; interroges: CacheStems[] }> {
  const interroges: CacheStems[] = [];
  for (const cache of ordreSondesCache(mode)) {
    interroges.push(cache);
    const r = await sonder(cache);
    if (r) return { chemins: r, interroges };
  }
  return { chemins: null, interroges };
}
