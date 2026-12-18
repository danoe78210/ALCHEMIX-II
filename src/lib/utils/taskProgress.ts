// ALC-301 : suivi centralisé des tâches longues (Analyse MIR, Extraction Stems, Chef d'Orchestre,
// Oracle Créatif, Import/Export). Logique **PURE** — testable sous `node --test`, car les runes
// Svelte 5 (`$state` / `$derived`) ne se compilent pas hors bundler (même convention que
// `viewNav.ts` / `beatgrid.ts`). Le store `taskProgress.svelte.ts` délègue ici.

/** Accent du Fil de Laiton : or vénitien, platine A (émeraude) ou platine B (bleu électrique). */
export type TaskAccent = 'gold' | 'deckA' | 'deckB';

export interface TaskProgressEntry {
  id: string;
  /** Libellé court, déjà normalisé (majuscules, jamais vide). */
  label: string;
  /** `0..100` si mesurable, `null` si indéterminé (balayage lumineux). */
  progress: number | null;
  accent: TaskAccent;
  /** Horodatage epoch (ms) du démarrage — sert au compteur `mm:ss` des tâches indéterminées. */
  startedAt: number;
}

export interface StartTaskInput {
  id: string;
  label: string;
  progress?: number | null;
  accent?: TaskAccent;
}

export interface UpdateTaskPatch {
  label?: string;
  progress?: number | null;
}

export const DEFAULT_ACCENT: TaskAccent = 'gold';

/** Borne une progression : nombre fini → arrondi `0..100`, toute autre valeur → `null`. */
export function clampProgress(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(Math.max(0, Math.min(100, value)));
}

/** Libellé normalisé : majuscules, espaces réduits ; jamais vide (repli explicite). */
function normalizeLabel(label: unknown): string {
  const text = typeof label === 'string' ? label.replace(/\s+/g, ' ').trim().toUpperCase() : '';
  return text.length > 0 ? text : 'TÂCHE EN COURS';
}

/**
 * Démarre une tâche. L'`id` est unique : relancer le même id **remplace** l'entrée et remet son
 * horodatage à jour (aucun doublon dans la liste).
 */
export function startTask(
  list: readonly TaskProgressEntry[],
  input: StartTaskInput,
  now: number = Date.now()
): TaskProgressEntry[] {
  const entry: TaskProgressEntry = {
    id: input.id,
    label: normalizeLabel(input.label),
    progress: clampProgress(input.progress ?? null),
    accent: input.accent ?? DEFAULT_ACCENT,
    startedAt: now,
  };
  return [...list.filter((t) => t.id !== entry.id), entry];
}

/** Met à jour le libellé et/ou la progression. `id` inconnu → liste inchangée (jamais de fantôme). */
export function updateTask(
  list: readonly TaskProgressEntry[],
  id: string,
  patch: UpdateTaskPatch
): TaskProgressEntry[] {
  return list.map((t) =>
    t.id !== id
      ? t
      : {
          ...t,
          label: patch.label !== undefined ? normalizeLabel(patch.label) : t.label,
          progress: patch.progress !== undefined ? clampProgress(patch.progress) : t.progress,
        }
  );
}

/** Termine une tâche (retrait). `id` inconnu → liste inchangée. */
export function endTask(list: readonly TaskProgressEntry[], id: string): TaskProgressEntry[] {
  return list.filter((t) => t.id !== id);
}

/**
 * Tâches en cours, la plus récente d'abord. À horodatage égal (deux démarrages dans la même
 * milliseconde), la plus récemment AJOUTÉE passe devant — tri stable et déterministe.
 */
export function activeTasks(list: readonly TaskProgressEntry[]): TaskProgressEntry[] {
  return list
    .map((t, index) => ({ t, index }))
    .sort((a, b) => b.t.startedAt - a.t.startedAt || b.index - a.index)
    .map(({ t }) => t);
}

/**
 * Tâche affichée sur le Fil de Laiton : la plus récente **déterminée** (celle qui affiche un vrai
 * pourcentage), sinon la plus récente (indéterminée, compteur `mm:ss`).
 */
export function primaryTask(list: readonly TaskProgressEntry[]): TaskProgressEntry | null {
  const sorted = activeTasks(list);
  if (sorted.length === 0) return null;
  return sorted.find((t) => t.progress !== null) ?? sorted[0];
}

/** Nombre de tâches en cours EN PLUS de la principale (pastille `+n`), jamais négatif. */
export function parallelExtraCount(list: readonly TaskProgressEntry[]): number {
  return Math.max(0, list.length - 1);
}

/** `00:07` — temps écoulé depuis le démarrage (jamais négatif, plafond d'affichage 99:59). */
export function formatElapsed(startedAt: number, now: number = Date.now()): string {
  const elapsed = Number.isFinite(startedAt) && Number.isFinite(now) ? now - startedAt : 0;
  const total = Math.max(0, Math.min(99 * 60 + 59, Math.floor(elapsed / 1000)));
  const mins = Math.floor(total / 60);
  return `${String(mins).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** `42%` si déterminé, `null` si indéterminé. */
export function formatPercent(progress: number | null): string | null {
  const value = clampProgress(progress);
  return value === null ? null : `${value}%`;
}

/** `title` listant toutes les tâches en cours (pour la pastille `+n`). */
export function tasksTitle(list: readonly TaskProgressEntry[]): string {
  const parts = activeTasks(list).map((t) => {
    const pct = formatPercent(t.progress);
    return pct ? `${t.label} · ${pct}` : `${t.label} · en cours`;
  });
  return parts.length === 0 ? 'Aucune tâche en cours' : `TÂCHES EN COURS : ${parts.join(' • ')}`;
}

export interface MirrorTaskSpec {
  label: string;
  accent?: TaskAccent;
  progress?: number | null;
}

/**
 * Applique une tâche **miroir** : pont entre un état réactif déjà existant (par ex.
 * `deck.isAnalyzing`, `deck.stemsStatus` / `deck.stemsProgress`) et la liste globale.
 *
 * - premier passage alors que la condition est vraie → `startTask` (l'horodatage démarre) ;
 * - passages suivants → `updateTask` (le libellé et la progression réels suivent, **l'horodatage
 *   n'est pas remis à zéro**, le compteur `mm:ss` reste continu) ;
 * - condition retombée → `endTask` ;
 * - condition fausse et tâche jamais mirorée → liste strictement inchangée.
 *
 * `mirrored` est un `Set` **non réactif** appartenant à l'appelant : il évite de relire la liste
 * des tâches depuis un `$effect` (aucune boucle de réactivité).
 */
export function mirrorTask(
  mirrored: Set<string>,
  list: readonly TaskProgressEntry[],
  id: string,
  active: boolean,
  spec: MirrorTaskSpec,
  now: number = Date.now()
): TaskProgressEntry[] {
  if (active) {
    if (mirrored.has(id)) {
      return updateTask(list, id, { label: spec.label, progress: spec.progress ?? null });
    }
    mirrored.add(id);
    return startTask(
      list,
      { id, label: spec.label, progress: spec.progress ?? null, accent: spec.accent },
      now
    );
  }
  if (!mirrored.has(id)) return [...list];
  mirrored.delete(id);
  return endTask(list, id);
}
