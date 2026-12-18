// ALC-348 — Verdict d'import d'une partition (`MashupArrangementScore`) collée ou éditée à la main.
// Une seule loi pure, consommée par le store (`importArrangementScoreText`) et par la modale
// `{ } CODE JSON` : un JSON invalide est REFUSÉ sans jamais toucher à la partition active, un JSON
// valide est retenu tel quel (mesures, libellés, stems, filtres), sans fusion partielle.
// Testable sous `node --test` (aucune rune, aucun store).

import { parseAndValidateArrangementScore, type MashupArrangementScore } from '$lib/audio/stemMix';

export interface ArrangementTextVerdict {
  ok: boolean;
  error: string | null;
  /** Partition validée — `null` dès que le texte est refusé (jamais un score partiel). */
  score: MashupArrangementScore | null;
}

export interface ArrangementImportOutcome extends ArrangementTextVerdict {
  /** Partition à appliquer — `null` quand l'import est refusé (jamais un score partiel). */
  score: MashupArrangementScore | null;
  /** Le refus doit-il laisser la partition EN PLACE intacte ? (`true` dès qu'une partition est active) */
  keepPrevious: boolean;
}

/** Texte vide ou blanc : rien à valider, et le dire plutôt que d'échouer sur un JSON tronqué. */
export function isBlankArrangementText(rawText: string | null | undefined): boolean {
  return !(rawText ?? '').trim();
}

/**
 * Valide un texte de partition SANS état : sert à activer/désactiver une action (« APPLIQUER AU
 * BEATGRID ») et à afficher un verdict local, avant tout effet de bord. Un seul passage par le
 * parseur canonique — le score validé est rendu avec le verdict, jamais reparsé ailleurs.
 */
export function validateArrangementText(rawText: string | null | undefined): ArrangementTextVerdict {
  if (isBlankArrangementText(rawText)) {
    return { ok: false, error: 'Partition vide : collez ou saisissez le JSON de la partition.', score: null };
  }
  const r = parseAndValidateArrangementScore((rawText ?? '').trim());
  return r.ok ? { ok: true, error: null, score: r.score } : { ok: false, error: r.error, score: null };
}

/**
 * Décide ce qu'il advient d'un texte de partition face à la partition ACTIVE :
 * - valide → `{ ok: true, score }` : le score remplace INTÉGRALEMENT le précédent ;
 * - invalide/vide → `{ ok: false, error, score: null, keepPrevious }` : la partition active est
 *   conservée telle quelle (aucun écrasement, aucun score partiel, aucun mélange de repères).
 */
export function resolveArrangementImport(
  rawText: string | null | undefined,
  previous: MashupArrangementScore | null | undefined
): ArrangementImportOutcome {
  const verdict = validateArrangementText(rawText);
  if (!verdict.ok || !verdict.score) {
    return { ok: false, error: verdict.error, score: null, keepPrevious: previous != null };
  }
  return { ok: true, error: null, score: verdict.score, keepPrevious: false };
}
