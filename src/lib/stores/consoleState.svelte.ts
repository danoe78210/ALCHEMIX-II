/**
 * ALC-354 : ÉTAT RÉACTIF UNIQUE DE LA CONSOLE.
 *
 * Exigence 3 de la mission d'audit : exposer en UN seul endroit `isPlaying`, `currentTimeMs`, `bpmA`,
 * `bpmB`, `keyA`, `keyB`, `vuLevelA`, `vuLevelB` et `audioStatus` — les afficheurs (en-tête, timecodes,
 * vu-mètres, indicateurs de compatibilité) lisent tous cet objet, jamais des valeurs dispersées ni des
 * copies figées. Aucune logique audio n'est modifiée : tout est dérivé du store existant, en lecture.
 *
 * Les valeurs absentes sont rendues comme ABSENTES (`null`, `--:--`, `INACTIF`) : un afficheur ne peut
 * donc plus présenter une valeur ambiguë comme si elle était vivante.
 */
import { mixerStore, type DeckId, type DeckState } from '$lib/stores/mixer.svelte';
import {
  audioStatusOf,
  clockFromSeconds,
  cycleStemControl,
  deckSyncGap,
  muteStemControl,
  soloStemControl,
  stemGainDb,
  stemGainFromDb,
  harmonyBadgeText,
  harmonyIndicatorText,
  stemControlState,
  stemDisplayName,
  syncGapText,
  type AudioStatus,
  type DeckSyncGap,
  type StemControlState,
  type StemKey,
  type StemMuteMap,

  vetosSolo, // ALC-510 : vetos induits par un solo
} from '$lib/utils/consoleDisplay';
import { UI_LABELS } from '$lib/utils/uiLabels';

class ConsoleState {
  /** Vraie si AU MOINS une platine lit — un seul état d'écoute pour toute la console. */
  get isPlaying(): boolean {
    return mixerStore.deckA.transport === 'playing' || mixerStore.deckB.transport === 'playing';
  }

  /** Platine qui pilote l'horloge maîtresse (celle qui joue, sinon A). */
  get masterDeck(): DeckId {
    return mixerStore.deckA.transport === 'playing' ? 'A' : mixerStore.deckB.transport === 'playing' ? 'B' : 'A';
  }

  /** Temps courant de la platine maîtresse en millisecondes, `null` si rien n'est chargé. */
  get currentTimeMs(): number | null {
    const d = this.deckOf(this.masterDeck);
    if (!d.filePath) return null;
    return Math.max(0, (d.elapsedSeconds || 0) * 1000);
  }

  /** Horloge maîtresse en `mm:ss`, `--:--` quand rien ne peut sonner (aucune valeur figée). */
  get currentClock(): string {
    const d = this.deckOf(this.masterDeck);
    return d.filePath ? clockFromSeconds(d.elapsedSeconds || 0) : UI_LABELS.idleClock;
  }

  get bpmA(): number {
    return mixerStore.deckA.filePath ? mixerStore.effectiveBpmA : 0;
  }

  get bpmB(): number {
    return mixerStore.deckB.filePath ? mixerStore.effectiveBpmB : 0;
  }

  get keyA(): string {
    return mixerStore.deckA.filePath ? mixerStore.deckA.camelotKey || '' : '';
  }

  get keyB(): string {
    return mixerStore.deckB.filePath ? mixerStore.deckB.camelotKey || '' : '';
  }

  /** Niveau RMS de la Platine A en dB, `null` si aucune piste n'est chargée. */
  get vuLevelA(): number | null {
    return mixerStore.deckA.filePath ? mixerStore.rmsDbA : null;
  }

  /** Niveau RMS de la Platine B en dB, `null` si aucune piste n'est chargée. */
  get vuLevelB(): number | null {
    return mixerStore.deckB.filePath ? mixerStore.rmsDbB : null;
  }

  /** Horloge d'une platine en `mm:ss` — `--:--` si elle est vide. */
  deckClock(id: DeckId): string {
    const d = this.deckOf(id);
    return d.filePath ? clockFromSeconds(d.elapsedSeconds || 0) : UI_LABELS.idleClock;
  }

  /** Vrai si la platine joue réellement. */
  deckPlaying(id: DeckId): boolean {
    return this.deckOf(id).transport === 'playing';
  }

  /** Statut du moteur audio : panne > inactivité > connexion. */
  get audioStatus(): AudioStatus {
    return audioStatusOf({
      lastError: mixerStore.deckA.lastError ?? mixerStore.deckB.lastError ?? null,
      anyLoaded: !!(mixerStore.deckA.filePath || mixerStore.deckB.filePath),
    });
  }

  /** Libellé du statut audio (français, jamais un code brut). */
  get audioStatusLabel(): string {
    return {
      connected: UI_LABELS.statusConnected,
      idle: UI_LABELS.statusIdle,
      error: UI_LABELS.statusError,
    }[this.audioStatus];
  }

  /** Écart de tempo + compatibilité harmonique des deux platines (lois de la Roue réutilisées). */
  get syncGap(): DeckSyncGap {
    return deckSyncGap({ bpm: this.bpmA, key: this.keyA }, { bpm: this.bpmB, key: this.keyB });
  }

  /** Libellé nommé de l'écart — « A 96.2 ↔ B 91.3 · écart −4.90 BPM · rattrapage +5.37 % ». */
  get syncGapLabel(): string {
    return syncGapText(this.syncGap);
  }

  /** Indicateur de compatibilité harmonique — même verdict que la vue 01 • CAMELOT. */
  get harmonyLabel(): string {
    return harmonyIndicatorText(this.syncGap);
  }

  /** Forme courte affichée à l'écran (`8A ↔ 1A · ÉCART DE 5 QUINTES · ⚠`) — le verdict complet
   *  reste dans `harmonyLabel` pour l'infobulle et le nom accessible. */
  get harmonyBadge(): string {
    return harmonyBadgeText(this.syncGap);
  }

  /** Vrai si au moins une des deux platines peut lire (sinon l'écart n'a pas de sens). */
  get syncKnown(): boolean {
    return this.syncGap.known;
  }

  /** Vrai si les clés des deux platines sont exploitables. */
  get harmonyKnown(): boolean {
    return !!(this.keyA && this.keyB);
  }

  // ── Registres par piste : état affiché et cycle Solo / Mute (aucune écriture de gain) ───────────

  /** Vrai si la platine a réellement des stems à piloter. */
  stemsAvailable(id: DeckId): boolean {
    const d = this.deckOf(id);
    return d.stemsStatus === 'ready' || !!d.stems;
  }

  /** Carte des mutismes d'une platine (source unique : `deck.stemMutes`). */
  stemMutes(id: DeckId): StemMuteMap {
    return this.deckOf(id).stemMutes as StemMuteMap;
  }

  /** État affiché d'un registre : `audible` | `muted` | `solo`. */
  stemState(id: DeckId, stem: StemKey): StemControlState {
    return stemControlState(this.stemMutes(id), stem);
  }

  /** Forme courte de l'état d'un registre, seule (« audible », « muette », « en solo ») — pour les
   *  surfaces qui portent DÉJÀ le nom du registre (sélecteur de la vue Orgue) : sans cela, un
   *  `aria-label` affichait deux fois le même nom (« Voix (Platine A) — Voix — audible »). */
  stemControlStateLabel(state: StemControlState): string {
    return { audible: 'audible', muted: 'muette', solo: 'en solo' }[state];
  }

  /** Libellé accessible d'un registre (« Voix — muette »). */
  stemLabel(id: DeckId, stem: StemKey): string {
    const state = this.stemState(id, stem);
    return `${stemDisplayName(stem)} — ${this.stemControlStateLabel(state)}`;
  }

  /**
   * ALC-368 : pose DIRECTE du mute d'un registre — les boutons `M` de la colonne du Rouleau remplacent
   * le cycle implicite. Idempotent, et il passe par la SEULE voie autorisée du store (`applyStemMutes`,
   * rampe de 15 ms) : aucune écriture de gain depuis l'interface.
   */
  setStemMute(id: DeckId, stem: StemKey, muted: boolean): void {
    const d = this.deckOf(id);
    if (!this.stemsAvailable(id)) return;
    d.stemMutes = muteStemControl(d.stemMutes as StemMuteMap, stem, muted) as DeckState['stemMutes'];
    mixerStore.noterMuteManuel(id, stem, muted); // ALC-505 : veto manuel opposé aux automates
    mixerStore.applyStemMutes(id);
  }

  /** ALC-368 : pose DIRECTE du solo (« lui seul audible ») ; le relâcher remet tout le monde audible. */
  /** ALC-510 : l'état des vetos AVANT le solo, par platine — pour ne rendre que ce que le solo a pris. */
  private _avantSolo: Record<DeckId, { stem: StemKey; avant: Partial<Record<StemKey, boolean>> } | null> = {
    A: null,
    B: null,
  };

  setStemSolo(id: DeckId, stem: StemKey, solo: boolean): void {
    const d = this.deckOf(id);
    if (!this.stemsAvailable(id)) return;
    // L'état d'avant le solo est figé à l'ARMEMENT : c'est lui qui distingue un veto induit d'un mute
    // manuel explicite.
    const avant = solo ? { ...mixerStore.mutesManuels[id] } : (this._avantSolo[id]?.avant ?? {});
    d.stemMutes = soloStemControl(d.stemMutes as StemMuteMap, stem, solo) as DeckState['stemMutes'];
    // ALC-510 : seuls les vetos INDUITS par le solo sont posés (armement) puis levés (désarmement).
    for (const [k, v] of Object.entries(vetosSolo(stem, avant, solo))) {
      mixerStore.noterMuteManuel(id, k as StemKey, v as boolean);
    }
    this._avantSolo[id] = solo ? { stem, avant } : null;
    mixerStore.setSoloArme(id, solo ? stem : null); // ALC-511 : la cause du mute devient affichable
    mixerStore.applyStemMutes(id);
  }

  /** Volume individuel d'un registre, en dB (0 dB = unité). */
  stemGainDb(id: DeckId, stem: StemKey): number {
    return stemGainDb(this.deckOf(id).stemGains[stem] ?? 1);
  }

  /** ALC-368 : volume individuel d'un registre, en dB — rampe de 15 ms, aucun clic. */
  setStemGainDb(id: DeckId, stem: StemKey, db: number): void {
    const d = this.deckOf(id);
    d.stemGains = { ...d.stemGains, [stem]: stemGainFromDb(db) };
    mixerStore.applyStemMutes(id);
  }

  /**
   * Cycle déterministe audible → muette → solo → audible, en passant par la SEULE voie autorisée du
   * store (`applyStemMutes`, rampe de 15 ms) : aucune écriture directe de gain depuis l'interface.
   */
  cycleStem(id: DeckId, stem: StemKey): void {
    const d = this.deckOf(id);
    if (!this.stemsAvailable(id)) return;
    const next = cycleStemControl(d.stemMutes as StemMuteMap, stem);
    d.stemMutes = next as DeckState['stemMutes'];
    mixerStore.noterMuteManuel(id, stem, !!d.stemMutes[stem]); // ALC-505
    mixerStore.applyStemMutes(id);
  }

  /** Remet tous les registres d'une platine audibles (bouton « TOUT »). */
  resetStems(id: DeckId): void {
    const d = this.deckOf(id);
    d.stemMutes = { vocals: false, drums: false, bass: false, other: false };
    // ALC-505 : « TOUT » lève les vetos manuels — le geste dit que rien n'est coupé à la main.
    for (const k of ['vocals', 'drums', 'bass', 'other'] as const) mixerStore.noterMuteManuel(id, k, false);
    mixerStore.applyStemMutes(id);
  }

  private deckOf(id: DeckId): DeckState {
    return id === 'A' ? mixerStore.deckA : mixerStore.deckB;
  }
}

export const consoleState = new ConsoleState();
