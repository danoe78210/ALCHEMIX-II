// ALC-346bis — Orientation de lecture de l'aperçu de partition (« haut → bas » par défaut).
// Les MESURES de la chronologie (hauteurs, graduations, fenêtre visible) vivent dans
// `arrangementTimeline.ts` ; ici, seule la préférence d'affichage : loi pure, testable sous `node --test`.
import { arrangementBlockSpans, type ArrangementEditorBlock } from '$lib/audio/stemMix';

/** Sens de lecture de l'aperçu : la partition se lit en descendant (défaut) ou de gauche à droite. */
export type EditorOrientation = 'vertical' | 'horizontal';

/** Clé de mémorisation du choix de l'utilisateur (une préférence d'affichage, pas une donnée projet). */
export const PREVIEW_MODE_KEY = 'alchemix.arrangementEditor.orientation';

export function isOrientation(value: unknown): value is EditorOrientation {
  return value === 'vertical' || value === 'horizontal';
}

/**
 * Orientation retenue quand l'utilisateur n'a rien exprimé : au-delà de QUATRE blocs ou de 32 mesures,
 * la hauteur du panneau vaut mieux que sa largeur (une partition large ne montre que deux blocs).
 */
export function choosePreviewMode(blocks: ArrangementEditorBlock[]): EditorOrientation {
  const spans = arrangementBlockSpans(blocks);
  const total = spans.reduce((sum, span) => sum + span.bars, 0);
  return spans.length > 4 || total > 32 ? 'vertical' : 'horizontal';
}

/** Choix mémorisé, ou `null` si l'utilisateur n'a jamais tranché (stockage indisponible → `null`). */
export function readStoredPreviewMode(): EditorOrientation | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(PREVIEW_MODE_KEY);
    return isOrientation(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Mémorise le choix ; un stockage refusé (mode privé, quota) ne fait jamais échouer l'affichage. */
export function storePreviewMode(value: EditorOrientation): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PREVIEW_MODE_KEY, value);
  } catch {
    /* préférence non persistée : elle reste valable pour la session ouverte */
  }
}
