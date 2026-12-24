// ALC-426 — VERROU D'AFFICHAGE DU TEMPO (vue 03 • ORGUE / platines).
//
// Le BPM EFFECTIF d'une platine (`effectiveBpm = baseBpm × facteur de pitch`) est une donnée VIVANTE :
// l'analyseur de grille peut réécrire `baseBpm` en cours de lecture, et l'affichage sautait alors de
// 163,0 à 172,4 BPM sans qu'une seule seconde d'audio ait changé. Le SON, lui, ne bouge pas : la
// partition verrouille un tempo maître, et le pitch de chaque platine est figé au lancement.
//
// Ces lois ne touchent QUE ce qui est écrit à l'écran : la valeur verrouillée est celle qui sonne,
// tenue tant que la lecture dure ; hors lecture, la mesure redevient maîtresse.

/** Écart relatif (%) toléré entre la valeur tenue et la mesure avant de réécrire l'affichage. */
export const TEMPO_DISPLAY_TOLERANCE_PCT = 1.5;

export interface TempoDisplayInput {
  /** Valeur mesurée à l'instant (BPM effectif, facteur d'octave). */
  incoming: number;
  /** Valeur affichée jusqu'ici et encore valable pendant la lecture (`null` = aucune). */
  held: number | null;
  /** La partition (ou la platine) joue-t-elle en ce moment ? */
  playing: boolean;
  /** Tolérance relative en pour cent (défaut : [`TEMPO_DISPLAY_TOLERANCE_PCT`]). */
  tolerancePct?: number;
}

/**
 * Valeur à AFFICHER : pendant la lecture, une mesure qui s'écarte de la valeur tenue de plus que la
 * tolérance est ignorée au profit de la valeur tenue (celle qui sonne). Hors lecture, la mesure est
 * adoptée telle quelle — c'est elle qui prépare la prochaine lecture.
 */
export function stableTempoDisplay(input: TempoDisplayInput): number {
  const incoming = Number.isFinite(input.incoming) ? input.incoming : 0;
  const held = typeof input.held === 'number' && Number.isFinite(input.held) ? input.held : null;
  if (!input.playing || held === null || held <= 0) return incoming;
  if (incoming <= 0) return held;
  const tolerance = Number.isFinite(input.tolerancePct ?? NaN)
    ? Math.max(0, input.tolerancePct as number)
    : TEMPO_DISPLAY_TOLERANCE_PCT;
  const deltaPct = (Math.abs(incoming - held) / held) * 100;
  return deltaPct > tolerance ? held : incoming;
}

/** Origine de la valeur affichée — sert l'infobulle, jamais une couleur seule pour dire un état. */
export function tempoDisplaySource(input: TempoDisplayInput): 'mesure' | 'verrouille' {
  return stableTempoDisplay(input) === (Number.isFinite(input.incoming) ? input.incoming : 0)
    ? 'mesure'
    : 'verrouille';
}

/**
 * Facteur d'octave à afficher : même loi que le tempo (un repli ×2 / ÷2 en cours de lecture ferait
 * sauter la télémétrie). Le facteur est normalisé sur `1` quand il est illisible.
 */
export function stableOctaveFactor(input: TempoDisplayInput): number {
  const shown = stableTempoDisplay(input);
  return Number.isFinite(shown) && shown > 0 ? shown : 1;
}

/** Libellé compact `163.0 BPM` / `172.4 BPM`, `— BPM` sans mesure — toujours tabulaire à l'écran. */
export function tempoLabel(bpm: number, digits = 1): string {
  return Number.isFinite(bpm) && bpm > 0 ? `${bpm.toFixed(digits)} BPM` : '— BPM';
}

/** Libellé du facteur d'octave : `×1`, `×2`, `÷2` (jamais de flottant affiché). */
export function octaveFactorLabel(factor: number): string {
  const f = Number.isFinite(factor) && factor > 0 ? factor : 1;
  if (Math.abs(f - 2) < 1e-6) return '×2';
  if (Math.abs(f - 0.5) < 1e-6) return '÷2';
  if (Math.abs(f - 1) < 1e-6) return '×1';
  return f > 1 ? `×${f.toFixed(2)}` : `÷${(1 / f).toFixed(2)}`;
}
