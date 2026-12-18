<script lang="ts">
  import { audioIpc } from '$lib/ipc/client';
  import RhythmKeyTelemetry from '$lib/components/RhythmKeyTelemetry.svelte';
  import { Player, mimeFromPath } from '$lib/audio/player';
  // ALC-324 : balistique d'aiguille et témoin PEAK — loi pure partagée avec le Player.
  import { GAUGE_TICK_MARKS, METER_FLOOR_DB, METER_REST_DB, NEEDLE_MAX_DB, easeMeterValue, meterZoneForDb, needleAngleForDb, needleSweepPct, nextPeakState, peakStateRest } from '$lib/utils/meterLevels';
  import MarqueeText from '$lib/components/MarqueeText.svelte';
  import HorologicalDrawer from '$lib/components/HorologicalDrawer.svelte'; // ALC-186-2
  // ALC-330 : normalisation PURE des tags ID3 (replis propres, aucun champ vide) — zéro modification Rust.
  import { formatTagRows, normalizeTrackTags, tagSummary } from '$lib/utils/trackTags';
  import VzSliderRail from '$lib/components/VzSliderRail.svelte'; // ALC-260-2
  import { pointerFraction } from '$lib/utils/faderAxis'; // ALC-377 : loi unique du curseur (vertical)
  import VzTip from '$lib/components/VzTip.svelte'; // ALC-255 WP15
  import MechanicalCounter from '$lib/components/MechanicalCounter.svelte'; // ALC-2xx hardware
  import { UI_LABELS } from '$lib/utils/uiLabels'; // ALC-368 : libellés unifiés, français intégral
  // ALC-356 : touches de stems issues de la table centralisée (identité, libellés, glyphes) et nom
  // accessible en toutes lettres via la loi des registres (`stemControlLabel`).
  import { stemKeyRows } from '$lib/utils/stemIcons';
  import { stemControlLabel, deckVolumeDbText } from '$lib/utils/consoleDisplay'; // ALC-375 : volume en dB
  import { deckRoleLabel } from '$lib/utils/arrangementLiveState'; // ALC-364 : rôle lisible du canal
  import { resolveArrangementStateAtBar } from '$lib/audio/stemMix'; // ALC-364 : même état que le moteur
  import { onMount, onDestroy } from 'svelte';
  import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
  import {
    computeEffectiveBpm,
    dbToLinear,
    formatTime,
    mixerStore,
    type DeckState,
  } from '$lib/stores/mixer.svelte';

  interface Props {
    deck: DeckState;
  }

  let { deck = $bindable() }: Props = $props();

  /**
   * ALC-364 : état de la partition POUR CE CANAL — lu par la loi pure `resolveArrangementStateAtBar`
   * sur la mesure courante (celle du compteur `M<n>`), donc le rôle affiché est exactement celui que le
   * moteur applique à cet instant. Sans partition : le dire, plutôt que d'afficher un rôle supposé.
   */
  const partitionRole = $derived.by(() => {
    const score = mixerStore.activeArrangementScore;
    if (!score) return { text: 'PARTITION : AUCUNE', title: 'aucune partition chargée' };
    const bar = Math.max(1, mixerStore.arrangementBarNow ?? 1);
    const st = resolveArrangementStateAtBar(score, bar);
    const stems = deck.id === 'A' ? st.stemsA : st.stemsB;
    return {
      text: `PARTITION : ${deckRoleLabel(stems)}`,
      title: `M${bar}${st.cue?.label ? ` · ${st.cue.label}` : ''} — ${deckRoleLabel(stems)}`,
    };
  });

  let showRemaining = $state(false);

  const effectiveBpm = $derived(computeEffectiveBpm(deck.baseBpm, deck.pitchPercent));
  const remainingSeconds = $derived(Math.max(0, deck.durationSeconds - deck.elapsedSeconds));
  const displayedTime = $derived(
    showRemaining ? `-${formatTime(remainingSeconds)}` : formatTime(deck.elapsedSeconds)
  );
  // ALC-260-1 : VOLUME CANAL centré — 0.0 dB exactement à 50 % du rail (gauche ≤ −24 → coupure, droite → +6 dB).
  const volumeNormalized = $derived(
    deck.volumeDb <= 0 ? ((deck.volumeDb + 24) / 24) * 50 : 50 + (deck.volumeDb / 6) * 50
  );
  // ALC-375 : volume en dB par la loi PARTAGÉE (`deckVolumeDbText`) — même unité, même signe et
  // même virgule que la colonne de registres et le bandeau bas. Plus de « 0.0 dB » ici, « +0,0 dB » là.
  const volumeDisplay = $derived(deckVolumeDbText(deck.volumeDb));
  const lowEqNormalized = $derived(((deck.lowEqDb + 6) / 12) * 100);
  const highEqNormalized = $derived(((deck.highEqDb + 6) / 12) * 100);
  const pitchNormalized = $derived(((deck.pitchPercent + 8) / 16) * 100);
  // ALC-102 : galvanomètre balistique — aiguille pilotée à 60 fps (attaque ~30 ms / relâchement ~300 ms).
  let displayDb = $state(-20); // niveau adouci (inertie balistique) pilotant l'aiguille
  let peakState = peakStateRest(); // ALC-324 : maintien de crête du témoin PEAK (1,2 s)
  let peakLit = $state(false);
  let clippedLit = $state(false); // ALC-324 : crête pleine échelle (saturation numérique)
  let reelAngleL = $state(0);
  let reelAngleR = $state(0);
  // ALC-324 : angle calculé par la loi pure (butée gauche au repos, butées bornées).
  const needleAngle = $derived(needleAngleForDb(displayDb, METER_REST_DB));
  // ALC-327 : zone musicale RÉELLE de l'aiguille (couleur) — `meterZoneForDb` n'était câblé nulle
  // part (défaut trouvé en vérifiant ALC-326) : l'aiguille ne changeait jamais d'aspect et son
  // mouvement ne se lisait pas. La couleur distingue à l'œil calme / nominal / chaud / saturation.
  const needleZone = $derived(meterZoneForDb(displayDb));
  const needleBarClass = $derived(
    needleZone === 'clip'
      ? 'bg-red-600'
      : needleZone === 'hot'
        ? 'bg-amber-600'
        : needleZone === 'nominal'
          ? 'bg-emerald-700'
          : 'bg-stone-500'
  );

  let player = $state<Player | null>(null);
  let meterRaf = 0;
  let needleRaf = 0;
  // ALC-186-2 : tiroirs horlogers escamotables (fermés par défaut, ouverture auto en extraction).
  let stemsDrawerOpen = $state(false);
  let metaDrawerOpen = $state(false);
  // ALC-260-2 : états de glissement — intensifie la lueur des micro-LEDs (80 ms) pendant le drag.
  let dragVol = $state(false);
  let dragPitch = $state(false);
  let dragLow = $state(false);
  let dragHigh = $state(false);
  const stemsActive = $derived(
    deck.stemsStatus === 'ready' || Object.values(deck.stemMutes).some(Boolean)
  );
  const stemsBadge = $derived(
    deck.stemsStatus === 'ready'
      ? '4 STEMS'
      : deck.stemsStatus === 'separating'
        ? `${deck.stemsProgress}%`
        : deck.stemsStatus === 'error'
          ? 'ERREUR'
          : deck.codec || '—'
  );
  // ALC-255 WP14 : fallback overlay du tiroir Stems si la hauteur sous la colonne est insuffisante.
  let stemsOverflow = $state(false);
  function updateStemsOverflow() {
    const h = window.innerHeight;
    // Fenêtres trop courtes (ex. 1366×768 sous l'en-tête) → superposition sans pousser les blocs.
    stemsOverflow = h < 820;
  }
  const metaBadge = $derived(deck.codec ? `${deck.codec} • ${(deck.sampleRate || '').split(' / ')[0]}` : '—');
  // ALC-255 WP13 : pastilles BPM / Clé permanentes sur la façade du tiroir ID3.
  const metaChips = $derived({
    bpm: deck.filePath ? `${effectiveBpm.toFixed(1)} BPM` : '--.- BPM',
    key: deck.filePath ? (deck.camelotKey || '--') : '--',
  });
  // ALC-330 : tags normalisés (titre déduit du nom de fichier si absent, replis explicites), affichés
  // dans le tiroir ID3 ; le résumé complet reste au `title` (aucune ligne ajoutée à la mise en page).
  const tags = $derived(
    normalizeTrackTags({
      title: deck.trackTitle,
      artist: deck.artist,
      album: deck.album,
      genre: deck.genre,
      year: deck.year,
      filePath: deck.filePath,
    })
  );
  const tagRows = $derived(formatTagRows(tags));
  const tagTitle = $derived(tagSummary(tags));
  // ALC-332 : piste marquée « (vocal only) » → aucune séparation de stems, seule l'indication VOIX.
  const vocalOnly = $derived(mixerStore.deckVocalOnlyVerdict(deck.id));
  $effect(() => {
    // ALC-186-2 : ouverture AUTOMATIQUE du tiroir STEMS dès que l'extraction démarre.
    if (deck.stemsStatus === 'separating') stemsDrawerOpen = true;
  });

  /**
   * ALC-352 : le galvanomètre lit le signal RÉEL de la platine, quel que soit celui qui a lancé la
   * lecture. Avant, la boucle de mesure ne démarrait que dans `startPlayer()` — donc après toute la
   * chaîne asynchrone (reprise du contexte, montage des stems, relecture de la source) et seulement
   * si c'est cette façade qui avait déclenché le transport. Au lancement d'une PARTITION, le store
   * pilote lui-même les deux platines : l'aiguille restait alors au repos pendant tout le démarrage.
   * La boucle est désormais posée au montage et ADOPTE le lecteur du store dès qu'il existe.
   */
  function readMeterFrame() {
    const p = player ?? mixerStore.getPlayer('A');
    if (p) {
      const { rms, peak, clipped } = p.read();
      mixerStore.setLevels('A', rms, peak, clipped); // ALC-324 : crête vraie + saturation
    }
    meterRaf = requestAnimationFrame(readMeterFrame);
  }

  async function startPlayer() {
    // ALC-192-2 : adopter un Player déjà préparé par le store (ex. Beatgrid ▶ LANCER A+B) — pas de doublon.
    if (!player) player = mixerStore.getPlayer('A');
    if (!player) {
      player = new Player('A');
      player.onTime = (c) => mixerStore.syncPlayback('A', c, 0);
      player.onDuration = (d) => mixerStore.syncPlayback('A', 0, d);
      mixerStore.registerPlayer('A', player);
    }
    await player.resume();
    // ALC-178 : rattache les stems CACHÉS au Player réel (créé lazyment) sinon PLAY joue le mono complet.
    await mixerStore.ensureStemsLoaded('A');
    if (deck.filePath && player.sourcePath !== deck.filePath) {
      try {
        const bytes = await audioIpc.readAudioFileBytes(deck.filePath);
        player.setSource(bytes, mimeFromPath(deck.filePath), deck.filePath);
      } catch (err) {
        deck.lastError = err instanceof Error ? err.message : 'Échec lecture fichier audio';
        console.error('[Player] chargement de la source échoué', err);
      }
    }
    player.setPlaybackRate(deck.pitchPercent);
    player.seek(deck.elapsedSeconds);
    cancelAnimationFrame(meterRaf);
    meterRaf = requestAnimationFrame(readMeterFrame);
    try {
      await player.play();
    } catch (err) {
      deck.lastError = err instanceof Error ? err.message : 'Échec audio.play()';
      console.error('[Player] audio.play a échoué', err);
    }
  }

  // ALC-184 : coupure gérée directement dans les branches EXPLICITES du $effect(deck.transport).
  // L'unique Player est créé dans startPlayer(), enregistré dans le store (registerPlayer) puis
  // réutilisé via getPlayer(id) — aucune instance locale orpheline ne tourne en parallèle.

  function seekDeck(delta: number) {
    const ne = mixerStore.seek(deck.id, delta);
    if (deck.transport === 'playing' && player) player.seek(ne);
  }

  // ALC-139-2 : fermeture propre AudioContext + révocation blob au POWER OFF.
  function handleShutdown() {
    player?.dispose();
  }

  function easeGalvanometer() {
    const dt = 1 / 60; // ~16,7 ms / frame
    const playing = deck.transport === 'playing';
    // ALC-324 : balistique PURE partagée — attaque 30 ms (l'aiguille bondit), relâchement 300 ms
    // (retour amorti), butée gauche `METER_REST_DB` dès que la platine ne joue plus.
    const target = playing ? Math.max(METER_REST_DB, mixerStore.rmsDbA) : METER_REST_DB;
    displayDb = easeMeterValue(displayDb, target, dt);

    // Maintien de crête PEAK : un pic ≥ 0 dBFS allume le témoin et arme 1,2 s de maintien, relancé par
    // tout pic suivant. À l'arrêt, le témoin retombe au repos (aucun voyant figé).
    peakState = nextPeakState(peakState, playing ? mixerStore.peakDbA : METER_FLOOR_DB, dt);
    peakLit = peakState.lit;

    // ALC-324 : voyant de saturation — crête pleine échelle détectée sur la platine en lecture.
    clippedLit = playing && mixerStore.clippedA;

    // Bobines : rotation rAF différentielle (débitrice accélère, réceptrice ralentit).
    if (playing) {
      const ratio = deck.durationSeconds > 0 ? Math.max(0, Math.min(1, deck.elapsedSeconds / deck.durationSeconds)) : 0;
      const base = 6;
      reelAngleL = (reelAngleL + base * (1 + 0.6 * (ratio - 0.5))) % 360;
      reelAngleR = (reelAngleR + base * (1 - 0.6 * (ratio - 0.5))) % 360;
    }

    needleRaf = requestAnimationFrame(easeGalvanometer);
  }

  // ALC-136 / ALC-184 : démarre/arrête la lecture selon le transport — branches explicites et réactives.
  $effect(() => {
    if (deck.transport === 'playing') {
      void startPlayer();
    } else if (deck.transport === 'paused') {
      cancelAnimationFrame(meterRaf);
      mixerStore.resetLevels('A');
      player?.pause();
    } else if (deck.transport === 'stopped') {
      cancelAnimationFrame(meterRaf);
      mixerStore.resetLevels('A');
      player?.stop();
    }
  });
  // ALC-132-4 / ALC-143 : LOW EQ (filtre grave lowshelf 120 Hz) + atténuation auto Smart Filter.
  $effect(() => {
    if (player) player.setLowShelf(deck.lowEqDb + mixerStore.smartFilterDb + mixerStore.autoBassA);
  });
  // ALC-143 : bande médium (peaking 900 Hz) — Smart Filter (0 dB hors conflit).
  $effect(() => {
    if (player) player.setMidBand(mixerStore.smartFilterDb);
  });
  // ALC-105-2/137-1 : gain maître = crossfader × volume (0 strict en butée min, τ 0.015 s).
  $effect(() => {
    if (!player) return;
    const volLin = deck.volumeDb <= -24 ? 0 : dbToLinear(deck.volumeDb);
    // ALC-364 : le DOSAGE d'arrangement se multiplie au gain maître (volume × crossfader) — il ne
    // l'écrase jamais, donc un repère peut accompagner un socle sans toucher au réglage du DJ.
    const trimDb = mixerStore.arrangementTrimDb(deck.id);
    const trimLin = trimDb <= -24 ? 0 : dbToLinear(trimDb);
    const g = (deck.id === 'A' ? mixerStore.gainCrossA : mixerStore.gainCrossB) * volLin * trimLin;
    player.setOutputGain(g);
  });
  // ALC-137-4 : égaliseur aigu (highshelf 3.2 kHz) en temps réel.
  $effect(() => {
    if (player) player.setHighShelf(deck.highEqDb);
  });
  // ALC-136 : pitch/tonalité — playbackRate = 1 + pitchPercent/100, preservesPitch = true.
  $effect(() => {
    if (player && deck.transport === 'playing') player.setPlaybackRate(deck.pitchPercent);
  });

  async function handleBrowseTrack() {
    // Sélecteur de fichiers audio via la commande Rust Tauri v2 `open_audio_file`
    const selected = await audioIpc.openAudioFile();
    if (selected) {
      await mixerStore.loadTrackFromPath(deck.id, selected);
    }
  }

  let unlistenDrag: (() => void) | undefined;

  // ALC-129-2 : glisser-déposer Tauri (tauri://drag-drop) pour charger une piste sur ce platine.
  onMount(() => {
    getCurrentWebviewWindow()
      .onDragDropEvent(async (event) => {
        if (event.payload.type === 'drop') {
          const path = event.payload.paths?.[0];
          if (path) await mixerStore.loadTrackFromPath(deck.id, path);
        }
      })
      .then((u) => (unlistenDrag = u))
      .catch(() => {});
    // ALC-102-2 : lance la boucle d'animation de l'aiguille (cancelAnim au démontage, sans fuite mémoire).
    needleRaf = requestAnimationFrame(easeGalvanometer);
    // ALC-352 : la mesure de niveau tourne dès le montage (elle adopte le lecteur du store).
    cancelAnimationFrame(meterRaf);
    meterRaf = requestAnimationFrame(readMeterFrame);
    window.addEventListener('alchemix:shutdown', handleShutdown);
    // ALC-255 WP14 : recalcul du mode d'ouverture du tiroir Stems au redimensionnement.
    updateStemsOverflow();
    window.addEventListener('resize', updateStemsOverflow);
  });
  onDestroy(() => {
    unlistenDrag?.();
    cancelAnimationFrame(needleRaf);
    cancelAnimationFrame(meterRaf);
    window.removeEventListener('alchemix:shutdown', handleShutdown);
    window.removeEventListener('resize', updateStemsOverflow);
    if (doorLatchTimer) clearTimeout(doorLatchTimer);
    mixerStore.registerPlayer('A', null);
    player?.dispose();
  });

  const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
  const pctFromEvent = (e: PointerEvent, el: HTMLElement) =>
    clamp01((e.clientX - el.getBoundingClientRect().left) / el.getBoundingClientRect().width);
  /** ALC-377 : lecture VERTICALE — 0 en bas, 1 en haut (le sens du potentiomètre, pas celui de l'écran). */
  const pctFromEventV = (e: PointerEvent, el: HTMLElement) =>
    pointerFraction(e.clientX, e.clientY, el.getBoundingClientRect(), 'vertical');
  function captureVol(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    dragVol = true;
    applyVol(e, el);
  }
  function applyVol(e: PointerEvent, el: HTMLElement) {
    // ALC-260-1 : 0.0 dB = centre (50 %) ; gauche −24 (coupure) → 0, droite 0 → +6 dB.
    const p = pctFromEventV(e, el);
    deck.volumeDb = Number((p < 0.5 ? -24 + (p / 0.5) * 24 : (p - 0.5) * 12).toFixed(1));
  }
  function moveVol(e: PointerEvent) {
    if ((e.buttons & 1) !== 0) applyVol(e, e.currentTarget as HTMLElement);
  }
  function capturePitch(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    dragPitch = true;
    applyPitch(e, el);
  }
  function applyPitch(e: PointerEvent, el: HTMLElement) {
    deck.pitchPercent = Number((-8 + pctFromEventV(e, el) * 16).toFixed(2)); // -8..+8 % (rail vertical)
  }
  function movePitch(e: PointerEvent) {
    if ((e.buttons & 1) !== 0) applyPitch(e, e.currentTarget as HTMLElement);
  }
  // ALC-139-1 : faders horizontaux EQ (LOW / HIGH) — drag + molette + double-clic reset.
  function applyLowEq(e: PointerEvent, el: HTMLElement) {
    deck.lowEqDb = Number((-6 + clamp01((e.clientX - el.getBoundingClientRect().left) / el.getBoundingClientRect().width) * 12).toFixed(1));
  }
  function captureLowEq(e: PointerEvent) {
    // ALC-169 : toute saisie manuelle du LOW EQ interrompt l'AUTO-MIX immédiatement.
    mixerStore.cancelAutoMix();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    dragLow = true;
    applyLowEq(e, el);
  }
  function moveLowEq(e: PointerEvent) {
    if ((e.buttons & 1) !== 0) applyLowEq(e, e.currentTarget as HTMLElement);
  }
  function onLowEqWheel(e: WheelEvent) {
    e.preventDefault();
    mixerStore.cancelAutoMix();
    deck.lowEqDb = Number(Math.max(-6, Math.min(6, deck.lowEqDb + (e.deltaY < 0 ? 0.5 : -0.5))).toFixed(1));
  }
  function captureHighEq(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    dragHigh = true;
    applyHighEq(e, el);
  }
  function applyHighEq(e: PointerEvent, el: HTMLElement) {
    deck.highEqDb = Number((-6 + clamp01((e.clientX - el.getBoundingClientRect().left) / el.getBoundingClientRect().width) * 12).toFixed(1));
  }
  function moveHighEq(e: PointerEvent) {
    if ((e.buttons & 1) !== 0) applyHighEq(e, e.currentTarget as HTMLElement);
  }
  function onHighEqWheel(e: WheelEvent) {
    e.preventDefault();
    deck.highEqDb = Number(Math.max(-6, Math.min(6, deck.highEqDb + (e.deltaY < 0 ? 0.5 : -0.5))).toFixed(1));
  }

  // ALC-2xx : impulsion de trappe cassette au chargement / éjection d'une piste.
  let doorLatching = $state(false);
  let doorLatchTimer: ReturnType<typeof setTimeout> | undefined;
  let doorLastPath: string | null | undefined = undefined;
  function pulseCassetteDoor() {
    if (doorLatchTimer) clearTimeout(doorLatchTimer);
    doorLatching = false;
    requestAnimationFrame(() => {
      doorLatching = true;
      doorLatchTimer = setTimeout(() => (doorLatching = false), 260);
    });
  }
  $effect(() => {
    const path = deck.filePath;
    if (doorLastPath !== undefined && path !== doorLastPath) pulseCassetteDoor();
    doorLastPath = path;
  });

</script>

<style>
  .tape-bridge { background-size: 200% 100%; }
  .tape-bridge.running { animation: tapeScroll 1.6s linear infinite; }
  @keyframes tapeScroll { from { background-position: 0 0; } to { background-position: 200% 0; } }
  /* ALC-255 WP14 : tiroir Stems IA ≤150px — couleur de canal via --acc / --chip-txt */
  .vz-stems-panel {
    /* ALC-275-2 : symétrie verticale A/B — hauteur identique verrouillée (--vz-stems-panel-h 142px),
       état EXTRAIRE STEMS (36px) ≡ état STEMS PRÊTS (16px) → bas des deux platines aligné au pixel. */
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 8px;
    height: var(--vz-stems-panel-h, 142px);
    min-height: var(--vz-stems-panel-h, 142px);
    max-height: var(--vz-stems-panel-h, 142px);
    padding: 10px 12px;
    box-sizing: border-box;
    background: linear-gradient(180deg, #1a1410, #120d0a);
    border: 1px solid var(--acc, #10b981);
    border-radius: 8px;
    box-shadow: inset 0 2px 8px rgba(0, 0, 0, 0.7);
  }
  /* ALC-256 WP21 : ligne de statut STEMS PRÊTS (16px) — remplace la barre "bouton désactivé" */
  .vz-stem-status {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 16px;
    color: var(--chip-txt, var(--vz-ch-a-text, #34d399));
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  .vz-stem-status-icon { font-size: 16px; flex: none; }
  .vz-stem-status-txt { line-height: 1; }
  .vz-stem-extract {
    position: relative;
    width: 100%;
    height: 36px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 1px solid var(--acc, #10b981);
    border-radius: var(--vz-radius, 6px);
    background: linear-gradient(180deg, var(--vz-key-top, #2b231d), var(--vz-key-bottom, #17120e));
    color: var(--chip-txt, var(--vz-ch-a-text, #34d399));
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
    transition: filter 140ms var(--vz-ease, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--vz-t-press, 80ms);
  }
  .vz-stem-extract:hover:not([aria-disabled='true']) { filter: brightness(1.08); }
  .vz-stem-extract:active:not([aria-disabled='true']) { transform: translateY(1px); }
  .vz-stem-extract[aria-disabled='true'] {
    cursor: not-allowed;
    filter: saturate(0.35);
    opacity: 0.55;
  }
  .vz-stem-extract .vz-icon { font-size: 16px; flex: none; }
  .vz-stem-extract .vz-label { position: relative; z-index: 1; }
  .vz-stem-progress {
    position: absolute;
    left: 1px;
    bottom: 1px;
    height: 3px;
    border-radius: 0 0 var(--vz-radius, 6px) var(--vz-radius, 6px);
    background: linear-gradient(90deg, var(--acc, #10b981), var(--chip-txt, #34d399));
    transition: width 120ms ease;
  }
  .vz-stem-loading { animation: vz-stem-breathe 1.6s var(--vz-ease, cubic-bezier(0.22, 1, 0.36, 1)) infinite; }
  @keyframes vz-stem-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.75; } }
  /* 4 touches stems latching 32px */
  .vz-stem-key {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    height: 36px;
    padding: 4px 2px;
    box-sizing: border-box;
    line-height: 1;
    border: 1px solid var(--vz-key-edge, #665643);
    border-radius: var(--vz-radius, 6px);
    background: transparent;
    color: var(--vz-text-mid, #b8a68a);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    cursor: pointer;
    transition: filter 140ms var(--vz-ease, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--vz-t-press, 80ms);
  }
  .vz-stem-key:hover:not([aria-disabled='true']) { filter: brightness(1.08); }
  .vz-stem-key:active:not([aria-disabled='true']) { transform: translateY(1px); }
  .vz-stem-key-on {
    /* ALC-276-3 : ACTIF — relief enfoncé (inset), bordure lumineuse du canal + halo LED */
    border-color: var(--acc, #10b981);
    color: var(--chip-txt, var(--vz-ch-a-text, #34d399));
    background: linear-gradient(180deg, #120d0a, #1d1611);
    box-shadow:
      inset 0 2px 6px rgba(0, 0, 0, 0.9),
      inset 0 -1px 0 rgba(255, 221, 176, 0.1),
      0 0 8px color-mix(in srgb, var(--acc, #10b981) 45%, transparent);
  }
  .vz-stem-key-disabled {
    cursor: not-allowed;
    color: #b8a68a; /* ≥3:1 même en désactivé (remplace --vz-text-disabled trop bas) */
    filter: saturate(0.45);
    opacity: 0.85;
    border-style: dashed;
  }
  /* ALC-256 WP21 : état muté (visible même en niveaux de gris).
     ALC-276-3 : MUTÉ — surface mate assombrie, texte atténué, LED éteinte (opacité unitaire). */
  .vz-stem-key-muted {
    border-color: #3d3328;
    background: #0c0908;
    color: #8a7c66;
    filter: saturate(0.5);
    opacity: 1;
    box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.8);
  }
  .vz-stem-key-muted .vz-stem-led {
    background: #241d17;
    border-color: #3d3328;
    box-shadow: inset 0 0 2px rgba(0, 0, 0, 0.9);
  }
  .vz-stem-led {
    position: absolute;
    top: 3px;
    right: 4px;
    width: 4px;
    height: 4px;
    border-radius: 9999px;
    background: #241d17;
    border: 1px solid #3d3328;
    box-shadow: inset 0 0 2px rgba(0, 0, 0, 0.9);
  }
  .vz-stem-key-on .vz-stem-led {
    background: var(--acc, #10b981);
    border-color: var(--acc, #10b981);
    box-shadow: 0 0 6px var(--acc, #10b981);
  }
  .vz-stem-icon { font-size: 16px; flex: none; }
  .vz-stem-label { line-height: 1; text-align: center; padding: 0 2px; }
  /* rail presets segmenté 2 positions */
  .vz-stem-preset {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 30px;
    width: 100%;
    border-radius: var(--vz-radius, 5px);
    background: transparent;
    border: 1px solid var(--vz-key-edge, #665643);
    color: var(--vz-text-mid, #b8a68a);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    cursor: pointer;
    transition: filter 140ms var(--vz-ease, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--vz-t-press, 80ms);
  }
  .vz-stem-preset:hover:not([aria-disabled='true']) { filter: brightness(1.08); }
  .vz-stem-preset:active:not([aria-disabled='true']) { transform: translateY(1px); }
  .vz-stem-preset[aria-pressed='true'] {
    border-color: var(--acc, #10b981);
    color: var(--chip-txt, var(--vz-ch-a-text, #34d399));
    background: linear-gradient(180deg, #120d0a, #1d1611);
  }
  .vz-stem-preset[aria-disabled='true'] { cursor: not-allowed; color: var(--vz-text-disabled, #7a6a55); filter: saturate(0.4); opacity: 0.6; }
  .vz-stem-preset .vz-stem-icon { font-size: 16px; }
  @media (prefers-reduced-motion: reduce) {
    .vz-stem-loading { animation: none; }
  }
  /* ALC-2xx : barre de transport — 6 touches piano encastrées (symétrie A/B au pixel). */
  .deck-transport-well {
    --acc: var(--vz-ch-a);
    display: grid;
    width: 100%;
    gap: 4px;
    padding: 5px;
  }
  .deck-key {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    height: 44px;
    min-width: 0;
    padding: 10px 2px 4px;
    font-size: 9px;
    letter-spacing: 0.04em;
    line-height: 1;
  }
  .deck-key::after {
    left: 50%;
    top: 4px;
    width: 4px;
    height: 4px;
    transform: translateX(-50%);
  }
  .deck-key-icon { font-size: 16px; line-height: 1; }
  .deck-key-label { line-height: 1; }

  /* ══ ALC-376 — CLUSTER DE TRANSPORT FAÇON CONSOLE (Venezia) ══════════════════════════════════
     Deux rangées : le transport sous le pouce (RECUL · AVANCE · LECTURE · ARRÊT), les actions de
     session à l'écart (CHARGER · ÉJECTER). Chaque rôle porte sa matière : cuir pour l'ARRÊT,
     laiton massif pour la LECTURE, capot en creux pour les sauts, ivoire pour la session. */
  .deck-transport-main {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 5px;
    align-items: end;
  }
  .deck-transport-session {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
    width: 62%;
    margin: 5px 0 0 auto;
  }
  /* — RECUL / AVANCE : capot en creux, on y accède au pouce mais moins souvent — */
  .deck-key[data-role='cue'] {
    height: 34px;
    padding: 4px 2px 3px;
    border-color: #2a1d12;
    color: #c9b79a;
    background: linear-gradient(180deg, #120d09, #1c140d);
    box-shadow:
      inset 0 3px 6px rgba(0, 0, 0, 0.95),
      inset 0 -1px 0 rgba(233, 200, 119, 0.1),
      0 1px 0 rgba(0, 0, 0, 0.5);
  }
  .deck-key[data-role='cue']::after { display: none; }
  .deck-key[data-role='cue'] .deck-key-icon { font-size: 13px; }
  .deck-key[data-role='cue'] .deck-key-label { font-size: 8px; }
  .deck-key[data-role='cue']:active {
    box-shadow: inset 0 4px 8px rgba(0, 0, 0, 0.98), inset 0 -1px 0 rgba(233, 200, 119, 0.05);
  }
  /* — LECTURE : capsule LAITON, cercle parfait, triangle gravé — */
  .deck-key[data-role='play'] {
    height: 56px;
    width: 56px;
    justify-self: center;
    padding: 0;
    border-radius: 50%;
    border: 1px solid #6b5222;
    color: #241a10;
    background:
      radial-gradient(150% 120% at 32% 12%, rgba(255, 255, 255, 0.55), rgba(255, 255, 255, 0) 44%),
      radial-gradient(circle at 50% 62%, #b98f3f 0 40%, transparent 42%),
      linear-gradient(180deg, #f8e3ab, #cfa851 55%, #8f6d31);
    box-shadow:
      inset 0 1px 0 rgba(255, 252, 235, 0.9),
      inset 0 -3px 6px rgba(0, 0, 0, 0.5),
      0 3px 5px rgba(0, 0, 0, 0.6);
  }
  .deck-key[data-role='play'] .deck-key-icon {
    font-size: 24px;
    filter: drop-shadow(0 1.5px 0 rgba(255, 246, 214, 0.45));
  }
  .deck-key[data-role='play']::after {
    top: 7px;
    width: 6px;
    height: 6px;
  }
  .deck-key[data-role='play']:active {
    transform: translateY(2px);
    box-shadow: inset 0 4px 8px rgba(0, 0, 0, 0.55), 0 1px 2px rgba(0, 0, 0, 0.5);
  }
  /* — ARRÊT : carré OXBLOOD — */
  .deck-key[data-role='stop'] {
    height: 44px;
    width: 44px;
    justify-self: center;
    padding: 0;
    border-radius: 6px;
    border: 1px solid #3a1a1c;
    color: #f2ddca;
    background:
      radial-gradient(150% 120% at 32% 12%, rgba(255, 255, 255, 0.28), rgba(255, 255, 255, 0) 44%),
      linear-gradient(180deg, #8e3a36, #5f2125 55%, #41171b);
    box-shadow:
      inset 0 1px 0 rgba(255, 205, 190, 0.45),
      inset 0 -3px 5px rgba(0, 0, 0, 0.55),
      0 3px 5px rgba(0, 0, 0, 0.6);
  }
  .deck-key[data-role='stop'] .deck-key-icon { font-size: 18px; }
  .deck-key[data-role='stop']::after { display: none; }
  .deck-key[data-role='stop']:active {
    transform: translateY(2px);
    box-shadow: inset 0 4px 8px rgba(0, 0, 0, 0.6), 0 1px 2px rgba(0, 0, 0, 0.5);
  }
  /* — CHARGER / ÉJECTER : petits capots ivoire, hors du cluster — */
  .deck-key[data-role='session'] {
    height: 28px;
    padding: 3px 2px 2px;
    border-color: #a2874f;
    color: #2a1d10;
    background: linear-gradient(180deg, #f8eeda, #e6d4ad 52%, #c9b184);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.8),
      0 2px 0 #a2874f,
      0 3px 5px rgba(0, 0, 0, 0.55);
  }
  .deck-key[data-role='session']::after { display: none; }
  .deck-key[data-role='session'] .deck-key-icon { font-size: 12px; }
  .deck-key[data-role='session'] .deck-key-label { font-size: 8px; letter-spacing: 0.06em; }
  .deck-key[data-role='session']:active {
    transform: translateY(2px);
    box-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.45), 0 0 0 rgba(0, 0, 0, 0);
  }
  /* Libellés des deux touches rondes : retirés à l'œil, conservés pour les lecteurs d'écran. */
  .deck-key[data-role='play'] .deck-key-label,
  .deck-key[data-role='stop'] .deck-key-label {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    border: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /* LOAD discret quand la platine est vide : accent canal + cabochon allumé. */
  .deck-key-armed { border-color: color-mix(in srgb, var(--acc) 55%, var(--vz-key-edge)); color: var(--acc); }
  .deck-key-armed::after {
    background:
      radial-gradient(circle at 34% 30%, rgba(255, 255, 255, 0.92) 0 1px, rgba(255, 255, 255, 0) 2px),
      radial-gradient(circle at 50% 55%, color-mix(in srgb, var(--acc) 88%, #fff 12%) 0%, var(--acc) 68%);
    box-shadow:
      inset 0 1px 1px rgba(255, 255, 255, 0.45),
      0 0 6px 1px color-mix(in srgb, var(--acc) 55%, transparent);
  }
  /* ══ ALC-377 — FADERS VERTICAUX (console) ══════════════════════════════════════════════════════
     Deux curseurs côte à côte, course ÉLASTIQUE : c'est eux qui absorbent la hauteur libre du
     panneau, jamais le cluster de transport. Plancher de 84 px pour rester utilisable à 768 px. */
  .deck-faders {
    display: flex;
    justify-content: center;
    align-items: stretch;
    gap: 46px;
    padding: 5px 8px 3px;
    flex: 1;
    min-height: 0;
  }
  .deck-vcol {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    min-width: 0;
    min-height: 0;
  }
  .deck-vlabel {
    font-size: 9px;
    line-height: 1;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #c9a24a;
    white-space: nowrap;
  }
  .deck-vslot {
    position: relative;
    width: 26px;
    flex: 1;
    /* 96 px de course minimale : la colonne de platine est en hauteur AUTO, `flex:1` ne donne
       rien sans espace libre — le plancher est donc la vraie course, et il égale à peu près
       la hauteur des deux anciens faders horizontaux empilés (aucun débordement à 768 px). */
    min-height: 96px;
    border-radius: 5px;
    border: 1px solid #241a11;
    background: linear-gradient(180deg, #0a0705, #171009);
    box-shadow:
      inset 0 2px 5px rgba(0, 0, 0, 0.9),
      inset 0 -1px 0 rgba(233, 200, 119, 0.1);
    cursor: ns-resize;
    touch-action: none;
    user-select: none;
  }
  .deck-vslot:focus-visible {
    outline: 2px solid #edbf7a;
    outline-offset: 2px;
  }
  .deck-vtrack {
    position: absolute;
    left: 50%;
    top: 9px;
    bottom: 9px;
    width: 3px;
    border-radius: 2px;
    transform: translateX(-50%);
    background: linear-gradient(180deg, #000, #2a1d12);
    box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.65);
  }
  .deck-vcap {
    position: absolute;
    left: 50%;
    width: 24px;
    height: 15px;
    border-radius: 3px;
    transform: translate(-50%, 50%);
    pointer-events: none;
    background: linear-gradient(180deg, #f0d79a, #c9a24a 45%, #8c6a2f);
    box-shadow:
      0 3px 6px rgba(0, 0, 0, 0.7),
      inset 0 1px 0 rgba(255, 246, 214, 0.7),
      inset 0 -2px 3px rgba(0, 0, 0, 0.45);
  }
  .deck-vindex {
    position: absolute;
    inset: 4px 6px;
    border-radius: 1px;
    background: repeating-linear-gradient(90deg, rgba(0, 0, 0, 0.42) 0 1px, transparent 1px 3px);
  }
  .deck-vvalue {
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
    font-size: 10px;
    line-height: 1;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  /* Faders horizontaux restants (EQ) : curseur est-ouest. */
  .deck-fader { cursor: ew-resize; }
  .deck-fader-cap { cursor: ew-resize; }
  /* Micro-sérigraphie discrète sur la baie cassette. */
  .deck-serial {
    position: absolute;
    right: 8px;
    bottom: 3px;
    z-index: 40;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 6px;
    letter-spacing: 0.18em;
    text-transform: uppercase;
    color: var(--vz-brass-lo);
    opacity: 0.6;
    pointer-events: none;
    white-space: nowrap;
  }
  @media (prefers-reduced-motion: reduce) {
    .vz-cassette-door.is-latching { animation: none; transform: none; }
  }
</style>

<div class="flex flex-col gap-space-xs bg-surface-container-low p-space-sm rounded-xl shadow-[0_12px_32px_rgba(0,0,0,0.9)] relative overflow-hidden" style="grid-column: span 3 / span 3;">
<!-- Deck Header Plate -->
<div class="flex items-center justify-between pb-space-sm bg-surface-container-high/60 px-space-sm py-space-xs rounded shadow-sm">
<div class="flex items-center gap-space-sm">
<span class="vz-jewel-lamp" data-tone="emerald" aria-hidden="true"></span>
<span class="text-[11px] tracking-wider font-bold text-on-surface uppercase" title={deck.channelSub}>{deck.channelTitle}</span>
</div>
</div>
<!-- Smoked Amber Cassette Bay with Emerald Glow Border -->
<div role="button" tabindex="0" onclick={() => handleBrowseTrack()} onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleBrowseTrack(); } }} class="cursor-pointer relative bg-[#0d0907] rounded-xl p-space-sm border border-emerald-500/40 shadow-[inset_0_4px_20px_rgba(0,0,0,0.98)] shadow-[0_0_24px_rgba(16,185,129,0.35)] flex flex-col gap-2 hover:shadow-[0_0_0_2px_#edbf7a]" style="box-shadow: rgba(16, 185, 129, 0.85) 0px 0px 20px, rgba(16, 185, 129, 0.55) 0px 0px 45px, rgba(16, 185, 129, 0.35) 0px 0px 70px, rgba(16, 185, 129, 0.45) 0px 0px 20px inset, rgba(0, 0, 0, 0.98) 0px 4px 20px inset; border-color: rgba(52, 211, 153, 0.9);">
{#if !deck.filePath}
<div class="font-label-sm text-[9px] uppercase tracking-widest text-primary/70 text-center animate-pulse py-1 pointer-events-none">CLIQUER OU GLISSER UN FICHIER AUDIO</div>
{/if}
  <!-- Deck A Top Header & Counter Bar -->
  <div class="flex items-center justify-between px-space-xs z-10 relative {deck.transport === 'playing' ? 'drop-shadow-[0_0_10px_rgba(16,185,129,0.5)]' : ''}">
    <div class="pointer-events-none absolute inset-0 rounded-sm" style="background:linear-gradient(135deg,rgba(255,255,255,0.05),transparent 45%);"></div>
    <div class="flex items-center gap-space-xs">
      <span class="vz-jewel-lamp" data-tone="emerald" aria-hidden="true"></span>
      <!-- ALC-364 : la place de l'ancien doublon de titre sert désormais à dire L'ÉTAT DE LA PARTITION
               pour ce canal — on lit ici, sans changer de vue, si ce morceau est coupé, socle ou voix. -->
      <span class="px-1.5 py-0.5 rounded bg-surface-container-highest border border-outline/40 font-mono text-[10px] uppercase tracking-wider whitespace-nowrap"
        data-testid="deck-partition-role"
        title={`État de la partition pour ce canal — ${partitionRole.title}`}>{partitionRole.text}</span>
    </div>
    <div class="flex items-center gap-2">
      <span class="px-1.5 py-0.5 rounded bg-emerald-950/80 border border-emerald-500/40 font-mono text-[10px] text-emerald-300 font-bold tracking-wider whitespace-nowrap shrink-0">{#if deck.filePath}{deck.camelotKey} • {effectiveBpm} BPM{:else}— • —.– BPM{/if}</span>
      <div class="flex items-center gap-[2px] bg-surface-container-highest px-space-sm py-0.5 rounded shadow-[inset_1px_1px_4px_rgba(0,0,0,0.9)] border border-surface-variant/40">
        <VzTip text="Basculer écoulé / restant">
          <button onclick={() => (showRemaining = !showRemaining)} aria-label="Basculer écoulé / restant"
            class="rounded-lg transition-[filter] duration-150 hover:brightness-110 focus-visible:outline-2 focus-visible:outline-primary">
            <MechanicalCounter value={displayedTime} accent="emerald" />
          </button>
        </VzTip>
      </div>
    </div>
  </div>

  <!-- Hyper-Realistic Audiophile Cassette Body (Type II Serenissima) -->
  <div class="vz-cassette-door relative w-full rounded-lg bg-gradient-to-b from-[#251e18] via-[#1a1410] to-[#130f0c] p-2.5 border border-[#4a3b2c]/60 shadow-[0_8px_20px_rgba(0,0,0,0.95)] overflow-hidden" class:is-latching={doorLatching}>
    <!-- Cassette Shell Glass Gloss & Texture Reflection -->
    <div class="absolute inset-0 bg-gradient-to-tr from-white/5 via-transparent to-white/10 pointer-events-none rounded-lg z-20"></div>
    <!-- ALC-172 : coque photographique HD (transparente sur fenêtre/bobines) superposée -->
    <img src="/assets/cassette-shell.png" alt="" class="pointer-events-none absolute inset-0 w-full h-full object-cover z-30" />
    
    <!-- Corner Screws (4 brass/metal screws) -->
    <div class="absolute top-1.5 left-1.5 w-2 h-2 rounded-full bg-[#8c7853] border border-[#2e261a] flex items-center justify-center shadow-inner z-20">
      <div class="w-1.5 h-[0.5px] bg-[#1a150e] rotate-45"></div>
    </div>
    <div class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#8c7853] border border-[#2e261a] flex items-center justify-center shadow-inner z-20">
      <div class="w-1.5 h-[0.5px] bg-[#1a150e] -rotate-12"></div>
    </div>
    <div class="absolute bottom-1.5 left-1.5 w-2 h-2 rounded-full bg-[#8c7853] border border-[#2e261a] flex items-center justify-center shadow-inner z-20">
      <div class="w-1.5 h-[0.5px] bg-[#1a150e] rotate-90"></div>
    </div>
    <div class="absolute bottom-1.5 right-1.5 w-2 h-2 rounded-full bg-[#8c7853] border border-[#2e261a] flex items-center justify-center shadow-inner z-20">
      <div class="w-1.5 h-[0.5px] bg-[#1a150e] rotate-30"></div>
    </div>

    <!-- Realistic Vintage Ivory / Beige Label Card -->
    <div class="relative bg-[#efe5cf] text-[#1c1611] rounded p-2 shadow-[inset_0_1px_3px_rgba(0,0,0,0.4)] border-2 border-[#10b981]/70 z-40 flex flex-col gap-1">
      <!-- Top Label Specifications -->
      <div class="flex items-center justify-between border-b border-[#c8b99d] pb-1">
        <div class="flex items-center gap-1.5">
          <span class="font-label-sm text-[10px] font-bold tracking-widest text-[#691807] uppercase font-mono">A</span>
          <span class="font-serif font-bold text-[11px] tracking-wide text-[#2b2219] truncate min-w-0 max-w-full" title={deck.artist}>{deck.artist ? deck.artist.toUpperCase() : 'SERENISSIMA'}</span>
          
        </div>
        <div class="flex items-center gap-2 text-[9px] font-mono text-[#544535]">
          
          
        </div>
      </div>

      <!-- Hand-inscribed Track Title Area -->
      <div class="flex items-center justify-between pt-0.5 px-0.5">
        <div class="min-w-0 flex-1 flex flex-col">
          <span class="text-[8px] font-mono uppercase text-[#73624f] leading-none">TITRE / OEUVRE</span>
          <MarqueeText text={deck.trackTitle || '—'} innerClass="font-serif font-bold text-[13px] text-[#1a140e] leading-tight tracking-tight" />
        </div>
        <div class="text-right">
          
          
        </div>
      </div>

      <!-- Transparent Center Spool Window & Rotating Magnetic Tape -->
      <div class="relative mt-1 mx-auto w-full h-20 bg-[#16120e] rounded border border-[#2b221a] shadow-[inset_0_3px_10px_rgba(0,0,0,0.9)] overflow-hidden flex items-center justify-around px-3">
        <!-- Glass glare line -->
        <div class="absolute inset-0 bg-gradient-to-b from-white/10 via-transparent to-black/40 pointer-events-none"></div>
        <!-- Scale markers on the glass window -->
        <div class="absolute top-1 inset-x-12 flex justify-between text-[7px] font-mono text-[#a89678]/50 pointer-events-none">
          <span>100</span>
          <span>50</span>
          <span>0</span>
          <span>50</span>
          <span>100</span>
        </div>

        <!-- Left Spool with 3-Prong Cog & Coiled Magnetic Tape Ribbon -->
        <div class="relative flex items-center justify-center">
          <!-- Thick Dark Brown Magnetic Tape Roll around Spool -->
          <div class="w-14 h-14 rounded-full bg-[#3d2211] border-2 border-[#5c351c] shadow-[inset_0_0_8px_rgba(0,0,0,0.8)] flex items-center justify-center">
            <!-- White Ivory 3-Prong Toothed Hub (Rotating, pilote par rAF différentielle) -->
            <div class="w-9 h-9 rounded-full bg-[#e8ded0] border border-[#8c7d68] flex items-center justify-center shadow-md" style="transform: rotate({reelAngleL}deg)">
              <!-- 3 Cog Teeth -->
              <div class="relative w-full h-full flex items-center justify-center">
                <div class="absolute w-1.5 h-7 bg-[#d4c7b2] rounded-xs"></div>
                <div class="absolute w-1.5 h-7 bg-[#d4c7b2] rounded-xs rotate-60"></div>
                <div class="absolute w-1.5 h-7 bg-[#d4c7b2] rounded-xs -rotate-60"></div>
                <div class="w-4 h-4 rounded-full bg-[#16120e] border border-[#786b59] flex items-center justify-center z-10">
                  <div class="w-2 h-2 rounded-full bg-[#d4c7b2]"></div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Center Magnetic Tape Bridge (défilement) + Tête de lecture (lueur) -->
        <div class="flex flex-col items-center justify-center w-16 z-10">
          <div class="w-12 h-3 bg-[#0a0705] rounded-xs border border-[#382b20] flex items-center p-0.5 shadow-inner overflow-hidden">
            <div class="tape-bridge h-1.5 w-full bg-gradient-to-r from-[#3e2111] via-[#522d17] to-[#3e2111] rounded-xs" class:running={deck.transport === 'playing'}></div>
          </div>
          <span class="vz-jewel-lamp mt-1.5" data-tone="emerald" data-on={deck.transport === 'playing' ? 'true' : 'false'} aria-label="Tête de lecture"></span>
        </div>

        <!-- Right Spool with 3-Prong Cog & Coiled Tape (Less Tape = Played Section) -->
        <div class="relative flex items-center justify-center">
          <div class="w-11 h-11 rounded-full bg-[#3d2211] border-2 border-[#5c351c] shadow-[inset_0_0_8px_rgba(0,0,0,0.8)] flex items-center justify-center">
            <!-- White Ivory 3-Prong Toothed Hub (Rotating, pilote par rAF différentielle) -->
            <div class="w-9 h-9 rounded-full bg-[#e8ded0] border border-[#8c7d68] flex items-center justify-center shadow-md" style="transform: rotate({reelAngleR}deg)">
              <div class="relative w-full h-full flex items-center justify-center">
                <div class="absolute w-1.5 h-7 bg-[#d4c7b2] rounded-xs"></div>
                <div class="absolute w-1.5 h-7 bg-[#d4c7b2] rounded-xs rotate-60"></div>
                <div class="absolute w-1.5 h-7 bg-[#d4c7b2] rounded-xs -rotate-60"></div>
                <div class="w-4 h-4 rounded-full bg-[#16120e] border border-[#786b59] flex items-center justify-center z-10">
                  <div class="w-2 h-2 rounded-full bg-[#d4c7b2]"></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Bottom Trapezoidal Cassette Head Cavity & Guide Rollers -->
      <div class="flex items-center justify-between px-3 pt-1 border-t border-[#c8b99d]">
        <span class="font-mono text-[7px] text-[#786955]">COMPACT CASSETTE</span>
        <div class="flex items-center gap-3">
          <div class="w-2 h-2 rounded-full bg-[#3d2f21] border border-[#7a6449] shadow-inner"></div>
          <div class="w-6 h-2 rounded-xs bg-[#241c14] border border-[#63503b]"></div>
          <div class="w-2 h-2 rounded-full bg-[#3d2f21] border border-[#7a6449] shadow-inner"></div>
        </div>
        <span class="font-mono text-[7px] text-[#786955]">MASTER POSITION</span>
      </div>
    <span class="deck-serial">MOTEUR ASSERVI • 2 TÊTES</span>
    </div>
  </div>
</div>
<!-- Realistic Ballistic Galvanometer VU Meter -->
<div class="bg-surface-container-high rounded-xl p-space-sm shadow-[0_6px_16px_rgba(0,0,0,0.85)] flex flex-col gap-space-xs relative overflow-hidden">
<div class="flex items-center justify-between px-space-xs">
<span class="font-label-sm text-label-sm text-outline uppercase tracking-wider">Acoustic Galvanometer • Deck A</span>
<div class="flex items-center gap-space-xs">
<!-- ALC-324 : témoin PEAK (maintien 1,2 s) ; bascule en CLIP rouge incandescent si la crête vraie
atteint la pleine échelle. -->
<span class="font-label-sm text-label-sm uppercase {peakLit || clippedLit ? 'text-error' : 'text-outline'}">{clippedLit ? UI_LABELS.meterClip : UI_LABELS.meterPeak}</span>
<span class="vz-jewel-lamp" data-on={peakLit || clippedLit ? 'true' : 'false'} data-clip={clippedLit ? 'true' : 'false'} style="--lamp: #f87171;" title={clippedLit ? 'Crête pleine échelle — risque de saturation numérique' : 'Témoin de crête (0 dBFS)'} aria-hidden="true"></span>
</div>
</div>
<!-- Gauge Parchment Faceplate with Glass Reflection -->
<div class="relative h-28 bg-[#f5ebd7] rounded-lg p-space-sm flex flex-col justify-between overflow-hidden shadow-[inset_0_2px_8px_rgba(0,0,0,0.7)] text-inverse-on-surface">
<!-- Glass Curvature Highlight -->
<div class="absolute inset-0 bg-gradient-to-b from-white/30 to-transparent pointer-events-none"></div>
<!-- ALC-327 : graduations ALIGNÉES sur l'échelle RÉELLE de l'aiguille (`METER_REST_DB` → `NEEDLE_MAX_DB`),
     posées par la MÊME loi linéaire (`needleSweepPct`) — butée gauche graduée incluse. Avant, les
     marques étaient figées `-20 … +5` et réparties uniformément : l'aiguille lisait à côté. -->
<div class="relative z-10 h-3 font-label-sm text-label-sm font-bold text-stone-800 font-mono" aria-hidden="true">
{#each GAUGE_TICK_MARKS as t, i (t.db)}
<span class="absolute top-1 {t.db >= NEEDLE_MAX_DB ? 'text-red-800' : t.db >= 0 ? 'text-amber-800' : ''}" style="left:{needleSweepPct(t.db)}%;transform:translateX({i === 0 ? '0' : i === GAUGE_TICK_MARKS.length - 1 ? '-100%' : '-50%'});">{t.label}</span>
{/each}
</div>
<!-- Curved Scale Arc (SVG) -->
<svg class="absolute inset-x-0 top-6 w-full h-12 text-stone-700" fill="none" viewBox="0 0 280 40">
<path d="M 20 38 Q 140 10 260 38" stroke="currentColor" stroke-dasharray="2 3" stroke-width="1.5"></path>
<path d="M 190 28 Q 225 22 260 38" stroke="#b91c1c" stroke-width="2.5"></path>
</svg>
<!-- Ballistic Galvanometer Needle Swing — ALC-327 : la rotation vit sur un calque INTERNE pour ne
     plus annuler le centrage horizontal (`-translate-x-1/2` était écrasé par le `transform` inline),
     et l'aiguille prend la couleur de sa zone musicale (`data-zone`). -->
<div class="absolute bottom-0 left-1/2 -translate-x-1/2 w-1 h-24 z-20 pointer-events-none">
<div class="w-1 h-full origin-bottom" data-zone={needleZone} data-testid="deck-a-needle" style="transform: rotate({needleAngle}deg);">
<div class="w-0.5 h-full mx-auto shadow-sm {needleBarClass}"></div>
</div>
</div>
<!-- Needle Pivot Coil Hub -->
<div class="absolute bottom-[-10px] left-1/2 -translate-x-1/2 w-9 h-9 rounded-full bg-stone-900 flex items-center justify-center z-30 shadow-[0_-2px_6px_rgba(0,0,0,0.6)]">
<div class="w-4 h-4 rounded-full bg-primary-container"></div>
</div>
<!-- Dial Subtext -->
<div class="relative z-10 flex justify-between font-label-sm text-label-sm text-stone-600 font-serif pt-6">
<span>NIVEAU ANALOGIQUE</span>
<span>100% MODULATION</span>
</div>
</div>
</div>
{#if deck.filePath}
  <!-- ALC-256 WP21 : Tiroir 1 — STEMS IA, grille 4 colonnes strictes, ligne statut STEMS PRÊTS 16px -->
  <HorologicalDrawer bind:open={stemsDrawerOpen} title="STEMS IA" subtitle="HTDemucs • local" badge={stemsBadge} active={stemsActive} accent="emerald" mode={stemsOverflow ? 'overlay' : 'flow'}>
    <div class="vz-stems-panel">
      <!-- ALC-332 : piste « (vocal only) » — AUCUNE séparation, AUCUN bouton d'extraction : la seule
           indication affichée est VOIX (pas de BATT / BASSE / AUTRE), sans alourdir la mise en page. -->
      {#if vocalOnly.vocalOnly}
        <div class="vz-stem-status" role="status" data-testid="stem-vocal-only" title={vocalOnly.reason}>
          <span class="material-symbols-outlined vz-stem-status-icon" aria-hidden="true">mic</span>
          <span class="vz-stem-status-txt">VOIX seule — aucune séparation</span>
        </div>
        <div class="grid grid-cols-1 w-full" data-testid="stem-vocal-only-key">
          <VzTip text="Piste (vocal only) : le fichier EST la voix — aucune séparation de stems n’est lancée">
            <button type="button" aria-pressed="true" aria-disabled="true" disabled class="vz-stem-key vz-stem-key-on w-full">
              <span class="vz-stem-led" aria-hidden="true"></span>
              <span class="material-symbols-outlined vz-stem-icon" aria-hidden="true">mic</span>
              <span class="vz-stem-label">VOIX</span>
            </button>
          </VzTip>
        </div>
      {:else}
      <!-- Ligne 1 : EXTRAIRE STEMS 36px / ligne de statut 16px quand prêt -->
      {#if deck.stemsStatus === 'ready'}
        <div class="vz-stem-status" role="status">
          <span class="material-symbols-outlined vz-stem-status-icon" aria-hidden="true">check_circle</span>
          <span class="vz-stem-status-txt">Stems prêts</span>
        </div>
      {:else}
        <VzTip text={deck.stemsStatus === 'separating' ? 'Extraction HTDemucs en cours…' : 'Lancer l’extraction des 4 stems (voix, batterie, basse, autre)'} block>
          <button type="button"
            onclick={() => mixerStore.extractDeckStems(deck.id)}
            disabled={!deck.filePath || deck.stemsStatus === 'separating'}
            aria-disabled={!deck.filePath || deck.stemsStatus === 'separating'}
            class="vz-stem-extract {deck.stemsStatus === 'separating' ? 'vz-stem-loading' : ''}">
            {#if deck.stemsStatus === 'separating'}
              <span class="material-symbols-outlined vz-icon">sync</span>
              <span class="vz-label">Extraction {deck.stemsProgress}%…</span>
              <span class="vz-stem-progress" style="width:{Math.max(0, Math.min(100, deck.stemsProgress))}%"></span>
            {:else}
              <span class="material-symbols-outlined vz-icon">bolt</span>
              <span class="vz-label">Extraire stems</span>
            {/if}
          </button>
        </VzTip>
      {/if}

      <!-- Ligne 2 : 4 stems latching, grille 4 colonnes strictes et égales (VOIX / BATT / BASSE / AUTRE) -->
      <div class="grid grid-cols-4 gap-1.5 w-full">
        {#each stemKeyRows() as [k, label, ico] (k)}
          {@const stem = k as 'vocals' | 'drums' | 'bass' | 'other'}
          {@const on = !deck.stemMutes[stem] && (deck.stemGains[stem] ?? 1) > 0.02}
          {@const ready = deck.stemsStatus === 'ready'}
          <VzTip text={ready ? `Clic = Mute • Clic droit / Alt+Clic = Solo (${label})` : 'Extraire d’abord les stems'}>
            <button type="button"
              onclick={() => mixerStore.hitStem(deck.id, stem)}
              oncontextmenu={(e) => { e.preventDefault(); mixerStore.soloStem(deck.id, stem); }}
              aria-pressed={on}
              aria-disabled={!ready}
              aria-label={stemControlLabel(stem, on ? 'audible' : 'muted')}
              disabled={!ready}
              class="vz-stem-key w-full {on ? 'vz-stem-key-on' : (ready && deck.stemMutes[stem] ? 'vz-stem-key-muted' : '')} {ready ? '' : 'vz-stem-key-disabled'}">
              <span class="vz-stem-led" aria-hidden="true"></span>
              <span class="material-symbols-outlined vz-stem-icon" aria-hidden="true">{ico}</span>
              <span class="vz-stem-label">{label}</span>
            </button>
          </VzTip>
        {/each}
      </div>

      <!-- Ligne 3 : presets grid-cols-2 (ACAPELLA mic / SANS VOIX mic_off) -->
      <div class="grid grid-cols-2 gap-1.5 w-full" role="group" aria-label="Préréglages stem">
        <VzTip text="Garder seulement la voix (tout le reste coupé)" block>
          <button type="button" onclick={() => mixerStore.setStemPreset(deck.id, 'acapella')} disabled={deck.stemsStatus !== 'ready'} aria-disabled={deck.stemsStatus !== 'ready'} aria-pressed={deck.stemsStatus === 'ready' && !deck.stemMutes.vocals && (deck.stemGains.drums ?? 1) <= 0.02 && (deck.stemGains.bass ?? 1) <= 0.02 && (deck.stemGains.other ?? 1) <= 0.02} class="vz-stem-preset" data-rail="a">
            <span class="material-symbols-outlined vz-stem-icon" aria-hidden="true">mic</span>
            <span>ACAPELLA</span>
          </button>
        </VzTip>
        <VzTip text="Garder l’instrumental (voix coupée)" block>
          <button type="button" onclick={() => mixerStore.setStemPreset(deck.id, 'instrumental')} disabled={deck.stemsStatus !== 'ready'} aria-disabled={deck.stemsStatus !== 'ready'} aria-pressed={deck.stemsStatus === 'ready' && deck.stemMutes.vocals} class="vz-stem-preset" data-rail="b">
            <span class="material-symbols-outlined vz-stem-icon" aria-hidden="true">mic_off</span>
            <span>SANS VOIX</span>
          </button>
        </VzTip>
      </div>
      {/if}
    </div>
  </HorologicalDrawer>
{/if}
<!-- ALC-137-4 : ÉGALISEUR ANALOGIQUE 2 bandes (LOW EQ / HIGH EQ) pleine largeur -->
<div class="bg-surface-container-high rounded-xl p-space-sm shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)]">
  <div class="flex items-center justify-between pb-1 border-b border-surface-variant/40 mb-1 px-space-xs">
    <span class="font-label-sm text-[9px] text-[#edbf7a] uppercase tracking-widest">ÉGALISEUR ANALOGIQUE</span>
    <span class="font-mono text-[8px] text-outline uppercase">LOW 120 Hz · HIGH 3.2 kHz</span>
  </div>
  <div class="flex flex-col gap-space-xs pt-1 px-space-xs">
    <div>
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="font-label-sm text-[9px] text-primary uppercase font-bold tracking-wider">FILTRE GRAVE • LOW EQ 120 Hz</span>
          {#if mixerStore.autoMixActive && mixerStore.autoBassA !== 0}
            <span class="flex items-center gap-1 text-[#edbf7a] font-label-sm text-[8px] font-bold tracking-widest uppercase animate-pulse shrink-0">✦ AUTO-EQ</span>
          {/if}
        </div>
        <span class="font-label-md text-[10px] text-primary font-mono font-bold">{deck.lowEqDb >= 0 ? '+' : ''}{deck.lowEqDb.toFixed(1)} dB</span>
      </div>
      <div class="vz-fader-slot deck-fader relative h-7 bg-surface-container-lowest rounded flex items-center px-space-sm shadow-[inset_0_2px_6px_rgba(0,0,0,0.95)] cursor-ew-resize touch-none select-none" role="slider" tabindex={0} aria-valuemin={-6} aria-valuemax={6} aria-valuenow={deck.lowEqDb} aria-label="Low EQ" onpointerdown={captureLowEq} onpointermove={moveLowEq} onpointerup={() => (dragLow = false)} onwheel={onLowEqWheel} ondblclick={() => (deck.lowEqDb = 0.0)}>
        <VzSliderRail value={lowEqNormalized / 100} accent="emerald" dragging={dragLow} ticks={[{ at: 0, label: '-6' }, { at: 0.5, label: '0 dB', lum: true }, { at: 1, label: '+6' }]} />
        <div class="w-full h-1 bg-surface-variant rounded-full"></div>
        <div class="vz-fader-cap deck-fader-cap absolute -translate-x-1/2 w-7 h-5 rounded flex items-center justify-center pointer-events-none" style="left:{lowEqNormalized}%;"><span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_#10b981]"></span></div>
      </div>
    </div>
    <div>
      <div class="flex items-center justify-between">
        <span class="font-label-sm text-[9px] text-tertiary uppercase font-bold tracking-wider">FILTRE AIGU • HIGH EQ 3.2 kHz</span>
        <span class="font-label-md text-[10px] text-tertiary font-mono font-bold">{deck.highEqDb >= 0 ? '+' : ''}{deck.highEqDb.toFixed(1)} dB</span>
      </div>
      <div class="vz-fader-slot deck-fader relative h-7 bg-surface-container-lowest rounded flex items-center px-space-sm shadow-[inset_0_2px_6px_rgba(0,0,0,0.95)] cursor-ew-resize touch-none select-none" role="slider" tabindex={0} aria-valuemin={-6} aria-valuemax={6} aria-valuenow={deck.highEqDb} aria-label="High EQ" onpointerdown={captureHighEq} onpointermove={moveHighEq} onpointerup={() => (dragHigh = false)} onwheel={onHighEqWheel} ondblclick={() => (deck.highEqDb = 0.0)}>
        <VzSliderRail value={highEqNormalized / 100} accent="emerald" dragging={dragHigh} ticks={[{ at: 0, label: '-6' }, { at: 0.5, label: '0 dB', lum: true }, { at: 1, label: '+6' }]} />
        <div class="w-full h-1 bg-surface-variant rounded-full"></div>
        <div class="vz-fader-cap deck-fader-cap absolute -translate-x-1/2 w-7 h-5 rounded flex items-center justify-center pointer-events-none" style="left:{highEqNormalized}%;"><span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_#10b981]"></span></div>
      </div>
    </div>
  </div>
</div>
<!-- Mechanical Spring-Loaded Playback Controls -->
<div class="bg-surface-container rounded-xl p-space-sm shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)]">
<!-- ALC-376 : cluster de console — transport sous le pouce (RECUL · AVANCE · LECTURE · ARRÊT),
     puis les actions de session (CHARGER · ÉJECTER) sur une rangée discrète, séparées physiquement. -->
<div class="vz-piano-well deck-transport-well" role="group" aria-label={UI_LABELS.deckTransportAria('A')}>
<div class="deck-transport-main">
<!-- REW : retour rapide -20 s (ALC-122-3) -->
<button onclick={() => seekDeck(-20)} disabled={!deck.filePath} class="vz-piano-key deck-key" data-channel="a" data-role="cue">
<span class="material-symbols-outlined deck-key-icon">fast_rewind</span>
<span class="deck-key-label">{UI_LABELS.deckRew}</span>
</button>
<!-- FFWD : avance rapide +20 s (ALC-122-3) -->
<button onclick={() => seekDeck(20)} disabled={!deck.filePath} class="vz-piano-key deck-key" data-channel="a" data-role="cue">
<span class="material-symbols-outlined deck-key-icon">fast_forward</span>
<span class="deck-key-label">{UI_LABELS.deckFfwd}</span>
</button>
<!-- PLAY : enclenché (aria-pressed) + cabochon allumé pendant la lecture -->
<button onclick={() => mixerStore.setTransport(deck.id, 'playing')} disabled={!deck.filePath} aria-pressed={deck.transport === 'playing'} class="vz-piano-key deck-key" data-channel="a" data-role="play">
<span class="material-symbols-outlined deck-key-icon">play_arrow</span>
<span class="deck-key-label">{UI_LABELS.transportPlay}</span>
</button>
<!-- STOP -->
<button onclick={() => { player?.stop(); mixerStore.stopDeck(deck.id); }} disabled={!deck.filePath} class="vz-piano-key deck-key" data-channel="a" data-role="stop">
<span class="material-symbols-outlined deck-key-icon">stop</span>
<span class="deck-key-label">{UI_LABELS.transportStop}</span>
</button>
</div>
<!-- actions de session : hors du cluster de transport, comme sur une vraie façade -->
<div class="deck-transport-session">
<!-- LOAD : charger une piste (ALC-129) — accent canal discret quand la platine est vide -->
<button onclick={handleBrowseTrack} class="vz-piano-key deck-key {!deck.filePath ? 'deck-key-armed' : ''}" data-channel="a" data-role="session">
<span class="material-symbols-outlined deck-key-icon">folder_open</span>
<span class="deck-key-label">{UI_LABELS.deckLoad}</span>
</button>
<!-- EJECT : décharge la piste (ALC-129) — désactivé tant que vide -->
<button onclick={() => mixerStore.eject(deck.id)} disabled={!deck.filePath} class="vz-piano-key deck-key" data-channel="a" data-role="session">
<span class="material-symbols-outlined deck-key-icon">eject</span>
<span class="deck-key-label">{UI_LABELS.deckEject}</span>
</button>
</div>
</div>
</div>
<!-- ALC-377 : FADERS VERTICAUX — deux curseurs de console côte à côte. La course est élastique
     (elle absorbe la hauteur libre du panneau), l'échelle est gravée à droite, la valeur sous le rail. -->
<div class="deck-faders bg-surface-container-high rounded-xl shadow-[0_4px_16px_rgba(0,0,0,0.75)]">
  <div class="deck-vcol">
    <span class="deck-vlabel">Volume</span>
    <div class="deck-vslot" role="slider" aria-orientation="vertical" tabindex={0} aria-valuemin={-24} aria-valuemax={6} aria-valuenow={deck.volumeDb} aria-label="Volume" data-testid="deck-volume-fader-a" onpointerdown={captureVol} onpointermove={moveVol} onpointerup={() => (dragVol = false)} ondblclick={() => (deck.volumeDb = 0.0)}>
      <VzSliderRail orientation="vertical" value={volumeNormalized / 100} accent="emerald" boost dragging={dragVol} ticks={[{ at: 0, label: '−∞' }, { at: 0.25, label: '−12' }, { at: 0.5, label: '0', lum: true }, { at: 0.75, label: '+3' }, { at: 1, label: '+6' }]} />
      <span class="deck-vtrack" aria-hidden="true"></span>
      <div class="deck-vcap" style="bottom: {volumeNormalized}%;"><span class="deck-vindex"></span></div>
    </div>
    <span class="deck-vvalue text-label-md text-emerald-400 font-mono font-bold tabular-nums">{volumeDisplay}</span>
  </div>
  <div class="deck-vcol">
    <span class="deck-vlabel">Cadence</span>
    <div class="deck-vslot" role="slider" aria-orientation="vertical" tabindex={0} aria-valuemin={-8} aria-valuemax={8} aria-valuenow={deck.pitchPercent} aria-label="Pitch" data-testid="deck-pitch-fader-a" onpointerdown={capturePitch} onpointermove={movePitch} onpointerup={() => (dragPitch = false)} ondblclick={() => (deck.pitchPercent = 0.0)}>
      <VzSliderRail orientation="vertical" value={pitchNormalized / 100} accent="emerald" dragging={dragPitch} ticks={[{ at: 0, label: '−8' }, { at: 0.25, label: '−4' }, { at: 0.5, label: '0', lum: true }, { at: 0.75, label: '+4' }, { at: 1, label: '+8' }]} />
      <span class="deck-vtrack" aria-hidden="true"></span>
      <div class="deck-vcap" style="bottom: {pitchNormalized}%;"><span class="deck-vindex"></span></div>
    </div>
    <span class="deck-vvalue text-label-md text-secondary font-mono font-bold" title={deck.filePath ? `Pitch ${deck.pitchPercent >= 0 ? '+' : ''}${deck.pitchPercent} % · ${deck.baseBpm.toFixed(1)} → ${effectiveBpm.toFixed(1)} BPM` : undefined}>{deck.pitchPercent >= 0 ? '+' : ''}{deck.pitchPercent}%</span>
  </div>
</div>
<!-- Télémétrie Rythme & Clef (ALC-128) : placée sous les 2 sliders, avant Info/Pochette -->
<RhythmKeyTelemetry deck={deck} />

<!-- ALC-186 : Tiroir 2 — MÉTADONNÉES & SPECS AUDIO (trappe horlogère) -->
<HorologicalDrawer bind:open={metaDrawerOpen} title="MÉTADONNÉES & SPECS AUDIO" badge={metaBadge} active={false} accent="emerald" direction="up" chips={metaChips} chipsId="alch-meta-chips-a">
<!-- ALC-189-2 / ALC-255 WP16 : grille 3 colonnes (88px pochette | 1fr infos | auto badge technique) -->
<div class="grid grid-cols-[88px_1fr_auto] gap-3 items-center p-3 bg-[#17120f] rounded-lg">
  <!-- Col 1 : pochette 88x88 (cadre laiton 1px, ombre interne) — OPUS décoratif supprimé WP16 -->
  <div class="w-[88px] h-[88px] rounded-[4px] overflow-hidden relative border border-[#8c6d3f]/60 shadow-[inset_0_2px_8px_rgba(0,0,0,0.6)]">
    {#if deck.coverUrl}
      <img class="w-full h-full object-cover" alt={deck.coverAlt} src={deck.coverUrl}>
    {:else}
      <div class="w-full h-full flex items-center justify-center bg-[#120d0a]"><span class="material-symbols-outlined text-[26px] text-outline">album</span></div>
    {/if}
  </div>
  <!-- Col 2 : infos compactes (ALC-330 : tags normalisés — replis propres, aucun champ vide) -->
  <div class="min-w-0" title={tagTitle}>
    <span class="font-label-sm text-[10px] text-outline uppercase tracking-wider block">INFORMATIONS</span>
    <span class="font-label-md text-[11px] text-on-surface font-bold leading-tight block truncate">{tags.title}</span>
    <span class="font-body-sm text-[9px] text-on-surface-variant block truncate" data-unknown={!tagRows[0].known}>Artiste : {tags.artist}</span>
    <span class="font-body-sm text-[9px] text-on-surface-variant block truncate" data-unknown={!tagRows[1].known}>Album : {tags.album}</span>
    <span class="font-body-sm text-[9px] text-on-surface-variant block truncate" data-unknown={!tagRows[2].known}>Genre : {tags.genre}</span>
    <span class="font-body-sm text-[9px] text-on-surface-variant block truncate" data-unknown={!tagRows[3].known}>Année : {tags.year}</span>
  </div>
  <!-- Col 3 : badge technique vertical (valeurs neutres, unités mid) -->
  <div class="flex flex-col gap-1.5 justify-center border-l border-[#4f4539]/40 pl-2">
    <div class="flex flex-col"><span class="font-label-sm text-[10px] text-outline uppercase">Format</span><span class="font-mono text-[10px] font-bold text-[#f3dfbd]">{deck.codec}</span></div>
    <div class="flex flex-col"><span class="font-label-sm text-[10px] text-outline uppercase">Échantillon</span><span class="font-mono text-[10px] font-bold text-[#f3dfbd]">{deck.sampleRate}</span></div>
    <div class="flex flex-col"><span class="font-label-sm text-[10px] text-outline uppercase">Débit</span><span class="font-mono text-[10px] font-bold text-[#f3dfbd]">{deck.bitrate}</span></div>
  </div>
</div>
</HorologicalDrawer>
</div>