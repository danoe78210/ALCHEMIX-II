// ALC-364 — CE QUE FAIT LA PARTITION, dit à l'écran. Deux surfaces l'affichent : l'en-tête de chaque
// platine (« ce morceau est-il coupé, socle, voix ? ») et le bandeau du Rouleau (« où en est-on, quels
// stems sonnent, le ducking est-il actif, quel filtre est posé ? »). Une seule loi pure pour les deux,
// donc aucune chance d'afficher deux versions différentes du même état.

/** Stems d'une platine → rôle lisible en trois mots, jamais un sigle technique. */
export function deckRoleLabel(stems: readonly string[] | null | undefined): string {
  const s = stems ?? [];
  const has = (k: string) => s.includes(k);
  if (!s.length) return 'COUPÉE PAR LA PARTITION';
  const voice = has('vocals');
  const rhythm = has('drums') || has('bass');
  const bed = has('other');
  if (voice && !rhythm && !bed) return 'VOIX SEULE';
  if (voice && (rhythm || bed)) return 'VOIX + SOCLE';
  if (rhythm && bed) return 'SOCLE COMPLET';
  if (bed) return 'SOCLE';
  if (rhythm) return 'RYTHME SEUL';
  return 'SONORE';
}

/** Filtre d'un repère → « LPF 900 » / « HPF 120 » / rien (bypass neutre). */
/**
 * ALC-364 : écriture d'un dosage d'arrangement (« −3 dB », « +1,5 dB ») — `null` à 0 dB, car un dosage
 * neutre ne doit rien dire à l'écran (règle de sobriété : on n'affiche que ce qui agit).
 */
export function arrangementGainText(db: number | null | undefined): string | null {
  if (typeof db !== 'number' || !Number.isFinite(db) || db === 0) return null;
  const sign = db > 0 ? '+' : '−';
  const v = Math.abs(db);
  const txt = Number.isInteger(v) ? String(v) : v.toFixed(1).replace('.', ',');
  return `${sign}${txt} dB`;
}

export function cueFilterLabel(f?: { type?: string; freqHz?: number } | null): string | null {
  if (!f || !f.type || f.type === 'none' || !Number.isFinite(f.freqHz)) return null;
  const hz = (f.freqHz as number) >= 1000 ? `${((f.freqHz as number) / 1000).toFixed(1).replace('.0', '')} k` : `${Math.round(f.freqHz as number)}`;
  return `${f.type.toUpperCase()} ${hz}`;
}

export interface ArrangementLiveInput {
  /** Mesure courante sur l'axe de la partition (entier affiché), `null` sans partition. */
  bar: number | null;
  /** Libellé du repère courant (`Vers 1 — entrée de la voix B …`), ou `null`. */
  label: string | null;
  stemsA: readonly string[];
  stemsB: readonly string[];
  filterA?: { type?: string; freqHz?: number } | null;
  /** ALC-364 : dosage de chaque platine, en dB (0 = neutre, rien à dire). */
  trimA?: number | null;
  trimB?: number | null;
  /** Filtre DÉJÀ mis en forme (« LPF 900 ») quand l'appelant le tient sous forme de pastille. */
  filterText?: string | null;
  /** Mode compact : on ne rappelle ni la mesure ni le libellé du repère (déjà affichés ailleurs). */
  compact?: boolean;
  /** État du ducking tel que le moteur le décide (`duckStateText` du store). */
  duckState?: string | null;
}

/**
 * Ligne d'état de la partition, en une phrase : « M6 · Vers 1 — entrée de la voix B · A socle · B voix ·
 * LPF 900 · ducking actif ». Chaque élément est LU, jamais supposé : un stem absent est dit absent, un
 * filtre non posé n'apparaît pas, et sans partition la ligne dit simplement qu'il n'y en a pas.
 */
export function arrangementStateLine(input: ArrangementLiveInput): string {
  if (input.bar == null) return 'Aucune partition active — générez-en une ou importez un JSON';
  const parts: string[] = [];
  if (!input.compact) {
    parts.push(`M${Math.max(1, Math.floor(input.bar))}`);
    if (input.label) parts.push(input.label);
  }
  const gA = arrangementGainText(input.trimA);
  const gB = arrangementGainText(input.trimB);
  parts.push(`A ${deckRoleLabel(input.stemsA).toLowerCase()}${gA ? ` ${gA}` : ''}`);
  parts.push(`B ${deckRoleLabel(input.stemsB).toLowerCase()}${gB ? ` ${gB}` : ''}`);
  const f = input.filterText ?? cueFilterLabel(input.filterA);
  if (f) parts.push(f);
  if (input.duckState) parts.push(input.duckState);
  return parts.join(' · ');
}
