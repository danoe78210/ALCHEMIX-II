// ALC-447 — HISTORIQUE D'ÉDITION (annuler / rétablir), lois pures.
//
// Pourquoi une loi séparée : l'annulation d'un montage doit être EXACTE, et sa justesse ne se lit pas dans
// un composant. Trois règles s'y jouent, chacune vérifiable seule :
//   · une RAFALE de gestes identiques (flèches maintenues, curseur tiré) forme UNE entrée — et l'état
//     conservé est le PLUS ANCIEN de la rafale, celui d'avant le premier pas, sinon l'annulation ramène
//     l'utilisateur au milieu de son geste ;
//   · la profondeur est bornée (les plus vieilles entrées tombent) ;
//   · annuler/rétablir échangent les deux piles sans jamais perdre l'état courant : rétablir doit rendre
//     exactement ce qu'on venait d'annuler.
//
// L'état est générique : ici ce sont les clips de l'éditeur, mais la loi ne connaît que le type `T`.

export interface HistoryEntry<T> {
  /** Ce que l'utilisateur reconnaîtra dans l'infobulle : « déplacement de V3 ». */
  label: string;
  /** L'état COMPLET avant l'opération — une copie, jamais une référence partagée. */
  state: T;
  /** Horodatage de la dernière fusion de rafale (ms epoch). */
  at: number;
}

export interface HistoryPushOptions {
  /** Fenêtre de fusion d'une rafale de gestes identiques (défaut 700 ms). */
  coalesceMs?: number;
  /** Profondeur maximale de l'historique (défaut 100 entrées). */
  max?: number;
  /** Horodatage injectable (bancs d'essai). */
  now?: number;
}

/**
 * Empile un point de retour AVANT une opération. Une rafale de gestes de même libellé dans la fenêtre de
 * fusion ne crée pas de nouvelle entrée : on rafraîchit seulement l'horodatage, ce qui CONSERVE l'état le
 * plus ancien de la rafale — exactement celui d'avant le geste.
 */
export function pushHistory<T>(
  stack: readonly HistoryEntry<T>[],
  label: string,
  state: T,
  options: HistoryPushOptions = {}
): HistoryEntry<T>[] {
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now();
  const coalesceMs = Math.max(0, Number.isFinite(options.coalesceMs) ? Number(options.coalesceMs) : 700);
  const max = Math.max(1, Math.round(Number.isFinite(options.max) ? Number(options.max) : 100));
  const last = stack[stack.length - 1];
  if (last && last.label === label && now - last.at < coalesceMs) {
    return [...stack.slice(0, -1), { ...last, at: now }];
  }
  const next = [...stack, { label, state, at: now }];
  return next.length > max ? next.slice(next.length - max) : next;
}

export interface HistoryStep<T> {
  /** La pile d'annulation après l'opération. */
  stack: HistoryEntry<T>[];
  /** La pile opposée, qui reçoit l'état courant. */
  peer: HistoryEntry<T>[];
  /** L'état à réinstaller. */
  state: T;
  /** Le libellé de ce qu'on vient d'annuler (ou de rétablir), pour le dire à l'utilisateur. */
  label: string;
}

/** Annule : rend l'état de la dernière entrée et dépose l'état courant dans la pile opposée. */
export function undoHistory<T>(stack: readonly HistoryEntry<T>[], current: T, now = Date.now()): HistoryStep<T> | null {
  const last = stack[stack.length - 1];
  if (!last) return null;
  return {
    stack: stack.slice(0, -1),
    peer: [{ label: last.label, state: current, at: now }],
    state: last.state,
    label: last.label,
  };
}

/** Rétablit : opération symétrique, pour que rétablir rende EXACTEMENT ce qu'on venait d'annuler. */
export function redoHistory<T>(redoStack: readonly HistoryEntry<T>[], current: T, now = Date.now()): HistoryStep<T> | null {
  const last = redoStack[redoStack.length - 1];
  if (!last) return null;
  return {
    stack: [{ label: last.label, state: current, at: now }],
    peer: redoStack.slice(0, -1),
    state: last.state,
    label: last.label,
  };
}
