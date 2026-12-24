/**
 * ALC-415 — **Mode STUDIO** : qualité de séparation des stems, et mémoire du choix.
 *
 * « Standard » = HTDemucs local (cache `stems-v7`), toujours disponible. « Studio » = HTDemucs **plus**
 * affinage vocal MDX-Net ONNX et ensembling pondéré (cache `stems-studio`), qui exige le modèle
 * `mdx_vocal.onnx` (~66,8 Mo, licence MIT) téléchargé à la demande.
 *
 * Ce module ne contient que la LOI : lecture/écriture de la préférence et résolution du mode
 * EFFECTIF. Aucun état Svelte, aucun accès réseau — donc testable sous `node --test`.
 */

export type StemQualityMode = 'standard' | 'studio';

/** Clé de persistance du choix utilisateur (une seule, jamais versionnée : le mode est un réglage). */
export const STEM_QUALITY_STORAGE_KEY = 'alchemix.stemQualityMode';

/** Libellés courts et complets du sélecteur — la charte n'affiche que des majuscules techniques. */
export const STEM_QUALITY_LABELS: Record<StemQualityMode, { short: string; full: string }> = {
  standard: { short: 'STD', full: 'Standard — HTDemucs local' },
  studio: { short: 'STUDIO', full: 'Studio — MDX-Net + ensembling (modèle requis)' },
};

/** Le mode demandé est-il valide ? (`null`, chaîne vide ou inconnue → non) */
export function isStemQualityMode(value: unknown): value is StemQualityMode {
  return value === 'standard' || value === 'studio';
}

/**
 * Loi de SÉLECTION : le mode effectif, sachant ce que l'utilisateur a demandé et ce qui est installé.
 * Demander `studio` sans modèle ne bascule JAMAIS en Studio : la séparation serait simplement
 * standard, autant le dire à l'écran plutôt que d'afficher un mode qui ne s'applique pas.
 */
export function resolveStemQualityMode(requested: StemQualityMode, modelInstalled: boolean): StemQualityMode {
  return requested === 'studio' && modelInstalled ? 'studio' : 'standard';
}

/** Le mode demandé est-il utilisable en l'état ? (sert à décider d'un téléchargement à proposer) */
export function stemQualityNeedsModel(requested: StemQualityMode, modelInstalled: boolean): boolean {
  return requested === 'studio' && !modelInstalled;
}

/** Après une installation réussie, le mode devient Studio (c'est ce que l'utilisateur demandait). */
export const STEM_QUALITY_AFTER_DOWNLOAD: StemQualityMode = 'studio';

/**
 * ALC-415 : les stems chargés viennent-ils du cache **STUDIO** ? Le marqueur est la version de modèle
 * inscrite dans `StemPaths.modelVersion` par le backend (`…+mdx-vocal+ensemble`). Sert au bouton
 * « AFFINER VOIX » : affiché quand la platine joue encore une séparation standard alors que le mode
 * Studio est actif et que le modèle est installé.
 */
export function stemsModelVersionIsStudio(modelVersion: string | null | undefined): boolean {
  return typeof modelVersion === 'string' && modelVersion.includes('mdx-vocal');
}

/** Préférence mémorisée, ou `null` si l'utilisateur n'a jamais tranché (stockage indisponible → `null`). */
export function readStoredStemQualityMode(): StemQualityMode | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STEM_QUALITY_STORAGE_KEY);
    return isStemQualityMode(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Mémorise le choix ; un stockage refusé (mode privé, quota) ne fait jamais échouer l'application. */
export function storeStemQualityMode(value: StemQualityMode): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STEM_QUALITY_STORAGE_KEY, value);
  } catch {
    /* préférence non persistée : elle reste valable pour la session ouverte */
  }
}

/** Texte du badge de statut du modèle (`progress` en POUR CENT, `0..100` — jamais un pourcentage inventé). */
export function mdxDownloadLabel(status: 'idle' | 'downloading' | 'error', progress: number): string {
  if (status === 'downloading') {
    const pct = Math.max(0, Math.min(100, Math.round(Number.isFinite(progress) ? progress : 0)));
    return `TÉLÉCHARGEMENT ${pct}%`;
  }
  if (status === 'error') return 'TÉLÉCHARGEMENT ÉCHOUÉ — RÉESSAYER';
  return 'TÉLÉCHARGER MODÈLE (67 MO)';
}
