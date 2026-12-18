// ALC-301 : store centralisé des tâches longues (`taskProgressStore`).
//
// Les runes Svelte 5 ne se compilent pas sous `node --test` : la logique vit donc dans le module
// pur `$lib/utils/taskProgress` (testé par `tests/taskProgress.test.ts`) et ce store ne fait que
// porter l'état réactif + déléguer chaque mutation. Une seule instance partagée par toute l'app.

import {
  activeTasks as deriveActiveTasks,
  endTask as removeTask,
  mirrorTask,
  primaryTask as derivePrimaryTask,
  startTask as addTask,
  updateTask as patchTask,
  type MirrorTaskSpec,
  type StartTaskInput,
  type TaskProgressEntry,
  type UpdateTaskPatch,
} from '$lib/utils/taskProgress';
import { untrack } from 'svelte';

class TaskProgressStore {
  /** Toutes les tâches en cours (aucune n'est terminée : elles sortent de la liste). */
  tasks = $state<TaskProgressEntry[]>([]);

  /** Identifiants déjà mirorés depuis un état réactif externe — `Set` NON réactif, jamais lu par
   *  un `$effect` avec suivi (voir `syncMirror`), donc aucune boucle de réactivité. */
  private mirrored = new Set<string>();

  /** Tâches en cours, la plus récente d'abord. */
  activeTasks = $derived(deriveActiveTasks(this.tasks));

  /** Tâche affichée sur le Fil de Laiton et dans le cartouche (`null` = aucune). */
  primaryTask = $derived(derivePrimaryTask(this.tasks));

  /** Nombre de tâches en cours. */
  count = $derived(this.tasks.length);

  /** Démarre (ou relance) une tâche et renvoie son identifiant. */
  startTask(input: StartTaskInput): string {
    this.tasks = addTask(this.tasks, input);
    return input.id;
  }

  /** Met à jour le libellé et/ou la progression d'une tâche en cours. */
  updateTask(id: string, patch: UpdateTaskPatch): void {
    this.tasks = patchTask(this.tasks, id, patch);
  }

  /** Termine une tâche (retrait de la liste). Appelée en `finally` : jamais de tâche fantôme. */
  endTask(id: string): void {
    this.tasks = removeTask(this.tasks, id);
  }

  /** Vidage défensif (démontage de l'application, garde-fou de test). */
  clearAll(): void {
    this.tasks = [];
  }

  /** Vrai si la tâche d'identifiant donné est en cours. */
  has(id: string): boolean {
    return this.tasks.some((t) => t.id === id);
  }

  /**
   * Pont depuis un état réactif EXTERNE (Analyse MIR, Extraction Stems…) : démarre la tâche au
   * premier passage actif, la met à jour ensuite (progression réelle, horodatage continu), la
   * retire quand la condition retombe. Démarre et retire sans jamais dépendre de la liste.
   *
   * `untrack` est essentiel : la liste courante est lue **hors suivi**, donc un `$effect` qui
   * appelle `syncMirror` ne dépend que de l'état externe observé — aucune boucle de réactivité.
   */
  syncMirror(id: string, active: boolean, spec: MirrorTaskSpec): void {
    const list = untrack(() => this.tasks);
    this.tasks = mirrorTask(this.mirrored, list, id, active, spec);
  }
}

/** Instance unique — importée par le Fil de Laiton et par les appelants des tâches longues. */
export const taskProgressStore = new TaskProgressStore();
