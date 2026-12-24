/**
 * ALC-414 — « cette platine produit-elle RÉELLEMENT du son ? »
 *
 * Le halo lumineux d'une platine suivait son seul `transport` : une platine sans aucun stem audible
 * (mutes DJ, veto de partition, volume à zéro, crossfader de l'autre côté) restait donc allumée comme
 * si elle jouait — l'interface mentait. Cette loi PURE (aucun WebAudio, aucun store, testable sous
 * `node --test`) répond à la seule question qui compte pour l'affichage : du son sort-il, oui ou non ?
 */

export type AudibilityStem = 'vocals' | 'drums' | 'bass' | 'other';

export interface DeckAudibilityInput {
  /** Transport de la platine — seul `playing` peut être audible. */
  transport: 'stopped' | 'paused' | 'playing';
  /** Volume du canal en dB (plancher de silence à `AUDIBILITY_SILENT_DB`). */
  volumeDb: number;
  /** Gain de crossfader effectif (0..1). */
  crossfaderGain: number;
  /** Dosage d'arrangement optionnel en dB (ALT-364) — il se MULTIPLIE au gain, ne l'écrase jamais. */
  arrangementTrimDb?: number;
  /** Mutes EFFECTIFS des stems (geste DJ + veto de partition confondus). */
  stemMutes?: Partial<Record<AudibilityStem, boolean>>;
  /** Les 4 stems sont-ils réellement montés sur cette platine (sinon le fichier EST le mix complet) ? */
  stemsReady?: boolean;
  /** Stems à considérer (défaut : les quatre) — une platine « vocal only » n'a que `vocals`. */
  stems?: readonly AudibilityStem[];
}

/** Plancher de silence : au niveau ou en deçà, le gain du canal est strictement nul. */
export const AUDIBILITY_SILENT_DB = -24;
/** En deçà de ce gain linéaire (≈ −34 dB), la platine est muette à l'oreille. */
export const AUDIBILITY_MIN_LINEAR = 0.02;
const AUDIBILITY_STEMS: readonly AudibilityStem[] = ['vocals', 'drums', 'bass', 'other'];

/** dB → amplitude linéaire (0 si non fini ou ≤ plancher de silence). */
function dbToLinearClamped(db: number, floorDb: number): number {
  if (!Number.isFinite(db) || db <= floorDb) return 0;
  return Math.pow(10, db / 20);
}

/**
 * Rend `true` UNIQUEMENT si la platine joue ET qu'au moins un stem peut s'entendre :
 * transport `playing`, gains ouverts (volume × crossfader × dosage d'arrangement) et au moins un stem
 * non muté lorsque les stems sont montés. Une platine dont les quatre stems sont muets, dont le
 * crossfader est à zéro ou dont le volume est coupé n'est JAMAIS annoncée comme audible.
 */
export function isDeckAudiblyPlaying(input: DeckAudibilityInput): boolean {
  if (input.transport !== 'playing') return false;
  const volume = dbToLinearClamped(input.volumeDb, AUDIBILITY_SILENT_DB);
  if (volume <= 0) return false;
  const cross = Number.isFinite(input.crossfaderGain)
    ? Math.min(1, Math.max(0, input.crossfaderGain))
    : 0;
  if (cross <= 0) return false;
  const trimDb = Number.isFinite(input.arrangementTrimDb) ? (input.arrangementTrimDb as number) : 0;
  const trim = dbToLinearClamped(trimDb, AUDIBILITY_SILENT_DB);
  if (trim <= 0) return false;
  if (volume * cross * trim < AUDIBILITY_MIN_LINEAR) return false;
  // Fichier non séparé : le mix complet joue (aucun mute de stem à consulter).
  if (input.stemsReady !== true) return true;
  const mutes = input.stemMutes ?? {};
  const considered = input.stems && input.stems.length ? input.stems : AUDIBILITY_STEMS;
  return considered.some((stem) => mutes[stem] !== true);
}
