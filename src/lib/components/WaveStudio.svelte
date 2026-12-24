<!--
  ALC-480 — WAVE STUDIO : la vue de LECTURE à trois colonnes.

  Pourquoi une vue de plus : l'ancien éditeur multipiste était un atelier de 5 281 lignes et 137
  contrôles — excellent pour MONTER, illisible pour ÉCOUTER. Wave Studio sépare les deux gestes :
    · trois colonnes — Platine A · vue de lecture · Platine B ;
    · au centre, ce qu'on fait 90 % du temps : LECTURE / PAUSE, STOP-ZÉRO, CLIC, et l'aperçu du montage ;
    · un seul bouton vers l'atelier : ÉDITER (FL STUDIO), qui ouvre l'atelier PROPRE à Wave Studio
      (`WaveStudioWorkshop.svelte`) en plein écran, et se referme sur APPLIQUER ou ÉCHAP.

  ALC-489 : cet atelier n'est plus `SampleEditorModal` et ne renvoie vers aucune autre vue.

  Le Beatgrid n'est ni modifié ni supprimé : il quitte simplement la navigation visible (le module 04 du
  Barillet devient WAVE STUDIO). Aucun renvoi automatique vers lui.
-->
<script lang="ts">
  import { buildDiagnosticJson, clipWindowsFromScore, type DiagnosticClipWindow } from '$lib/utils/diagnostic';
  import { measureLabel } from '$lib/utils/editorPlaylist';
  import { tempoVerdict } from '$lib/utils/tempo';
  import { Metronome } from '$lib/audio/metronome';
  import { arrangementBarSeconds } from '$lib/audio/stemMix';
  import WaveStudioWorkshop from './WaveStudioWorkshop.svelte'; // ALC-489 : l'atelier appartient à Wave Studio
  import WaveDeckColumn from './WaveDeckColumn.svelte';
  import { libraryIpc } from '$lib/ipc/client'; // ALC-485 : sauvegarde de la partition depuis Wave Studio
  import VzKey from './VzKey.svelte'; // ALC-481 : tout contrôle porte le socle skeuomorphique
  import { mixerStore } from '$lib/stores/mixer.svelte';
  import type { DeckId } from '$lib/stores/mixer.svelte';
  import type { StemName } from '$lib/audio/player';

  /** L'atelier plein écran — ouvert par le seul bouton ÉDITER (FL STUDIO). */
  let editionOuverte = $state(false);

  const etat = $derived(mixerStore.mashupTransportState);
  const enLecture = $derived(etat === 'playing');
  const clock = $derived(measureLabel(mixerStore.arrangementBarNow ?? 1));
  const chrono = $derived(mixerStore.globalMixElapsedSeconds);
  /**
   * ALC-495 — le bandeau arrondissait au entier (`82 BPM`) alors que les platines affichent `81,7` :
   * deux tempos pour la même horloge, à une ligne d'écart. On garde une décimale quand il y en a une,
   * et aucune quand le tempo est rond (120 et non 120,0).
   */
  const bpm = $derived(
    Number.isFinite(mixerStore.masterBpmNow)
      ? Number(mixerStore.masterBpmNow.toFixed(1)).toString().replace('.', ',')
      : '0',
  );
  /** ALC-484 : aucune piste chargée = aucun tempo à annoncer. Une constante de machine n'est pas une mesure. */
  const pisteChargee = $derived(Boolean(mixerStore.deckA.filePath || mixerStore.deckB.filePath));
  const verdict = $derived(tempoVerdict({ bpmA: mixerStore.effectiveBpmA, bpmB: mixerStore.effectiveBpmB }));

  /** Aperçu compact du montage : une tuile par repère de la partition, colorée par platine. */
  const reperes = $derived(
    (mixerStore.activeArrangementScore?.timeline ?? []).slice(0, 64).map((t) => ({
      bar: t.bar,
      a: (t.deckA?.length ?? 0) > 0,
      b: (t.deckB?.length ?? 0) > 0,
    })),
  );

  /** ALC-484 : les ÉTAPES D'ANCRAGE — le début de chaque groupe de 4 mesures du montage. */
  const ancres = $derived(reperes.filter((r) => (r.bar - 1) % 4 === 0).map((r) => r.bar));

  /** CLIC de travail — même horloge maître que la grille (ALC-479). */
  const metronome = new Metronome();
  let clic = $state(false);
  let note = $state<string | null>(null);
  function toggleClic(): void {
    clic = !clic;
    if (!clic) {
      metronome.stop();
      note = null;
      return;
    }
    const bar = arrangementBarSeconds(mixerStore.masterBpmNow);
    const pos = bar > 0 ? mixerStore.globalMixElapsedSeconds % bar : 0;
    if (!metronome.start(bar, pos)) {
      clic = false;
      note = 'CLIC indisponible : le moteur audio n’est pas encore ouvert.';
      return;
    }
    note = `CLIC sur ${bpm} BPM — 1000 Hz sur le temps 1, 750 Hz sur les 2 à 4.`;
  }

  /** Diagnostic lecture seule — les mêmes chiffres que l'éditeur, sans double comptage. */
  async function copierDiagnostic(): Promise<void> {
    // ALC-490 : les fenêtres RÉELLES du montage appliqué. Le tableau était construit vide, d'où le
    // `clipWindows.actives: 0` du relevé alors qu'un montage était en place.
    const fenetres: DiagnosticClipWindow[] = clipWindowsFromScore(
      mixerStore.activeArrangementScore,
      (deck, stem) => mixerStore.soundingStemMute(deck as DeckId, stem as StemName),
    );
    const json = buildDiagnosticJson({
      masterBpm: mixerStore.masterBpmNow,
      partitionMasterBpm: mixerStore.activeArrangementScore?.masterBpm ?? null,
      effectiveBpmA: mixerStore.effectiveBpmA,
      effectiveBpmB: mixerStore.effectiveBpmB,
      ratioLabel: verdict.label,
      transport: etat,
      counter: { bar: mixerStore.arrangementBarNow ?? 1, measure: clock, elapsedSeconds: chrono },
      clipWindows: fenetres,
      decks: {
        A: {
          baseBpm: mixerStore.deckA.baseBpm,
          pitchPercent: mixerStore.deckA.pitchPercent,
          rate: mixerStore.getPlayer('A')?.rate ?? 1,
          stemsRate: mixerStore.getPlayer('A')?.stemsRate,
        },
        B: {
          baseBpm: mixerStore.deckB.baseBpm,
          pitchPercent: mixerStore.deckB.pitchPercent,
          rate: mixerStore.getPlayer('B')?.rate ?? 1,
          stemsRate: mixerStore.getPlayer('B')?.stemsRate,
        },
      },
    });
    try {
      await navigator.clipboard.writeText(json);
      note = 'Diagnostic copié (JSON) — aucune modification de l’audio ni de l’affichage.';
    } catch {
      note = 'Diagnostic prêt, mais le presse-papiers a refusé l’écriture : le relevé part dans la console.';
    }
    console.info('[diagnostic wave studio]\n' + json);
  }

  const partition = $derived(mixerStore.activeArrangementScore);
  let sauvegarde = $state<{ partition: typeof partition; phase: 'en cours' | 'réussie' | 'échouée'; erreur?: string } | null>(null);
  const phaseSauvegarde = $derived(sauvegarde?.partition === partition ? sauvegarde?.phase : undefined);

  async function sauverPartition(): Promise<void> {
    const score = partition;
    if (!score || sauvegarde?.phase === 'en cours') return;
    const a = mixerStore.deckA;
    const b = mixerStore.deckB;
    sauvegarde = { partition: score, phase: 'en cours' };
    try {
      await libraryIpc.saveArrangementScore({
        title: score.title,
        trackAId: a.filePath ?? null,
        trackBId: b.filePath ?? null,
        specialty: 'wave-studio',
        masterBpm: (score.masterBpm ?? mixerStore.masterBpmNow) || 120,
        camelotA: a.camelotKey,
        camelotB: b.camelotKey,
        scoreJson: JSON.stringify(score),
        rating: 0,
        isTemplate: false,
      });
      sauvegarde = { partition: score, phase: 'réussie' };
    } catch (error) {
      sauvegarde = { partition: score, phase: 'échouée', erreur: error instanceof Error ? error.message : String(error) };
    }
  }

  function fermer(): void {
    metronome.stop();
    clic = false;
  }
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && !editionOuverte) fermer(); }} />

<div class="absolute inset-0 flex flex-col overflow-hidden bg-[#120d0a] text-[#e8e0d2]" data-testid="wave-studio">
  <!-- ─── BANDEAU : horloge maître unique + entrée de l'atelier ─────────────────────────────── -->
  <header class="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1 min-h-[46px] shrink-0 border-b border-[#edbf7a]/25 bg-[#17120f] min-w-0 overflow-hidden">
    <!-- ALC-485-7 : l'en-tête se lit en DEUX groupes au lieu de cinq informations à la file.
         · IDENTITÉ (gauche)  : ce qu'on regarde — l'icône, le titre, et le verdict de tempo.
         · HORLOGE (droite)   : ce qui défile — compteur • chrono et BPM, réunis dans un cadran
           encastré, chiffres tabulaires, pour qu'ils ne se confondent plus avec le libellé. -->
    <span class="flex items-center gap-2 min-w-0 shrink">
      <span class="material-symbols-outlined text-[#edbf7a] shrink-0" aria-hidden="true">graphic_eq</span>
      <h1 class="font-mono text-[12px] font-bold tracking-[0.14em] text-[#edbf7a] whitespace-nowrap shrink-0">WAVE STUDIO</h1>
      <span class="font-mono text-[10px] whitespace-nowrap text-[#9b8f80] truncate min-w-[140px] flex-1" data-testid="wave-ratio"
        title={pisteChargee ? verdict.label : 'Aucune piste chargée'}>{pisteChargee ? verdict.label : '--'}</span>
    </span>
    <span class="flex items-center gap-1.5 shrink-0 rounded-md border border-[#4f4539]/60 bg-[#120d0a]/70 px-1.5 py-0.5"
      data-testid="wave-clockgroup" title="Compteur • chrono et tempo maître">
      <span class="font-mono text-[11px] tabular-nums text-[#c9a24a] whitespace-nowrap" data-testid="wave-clock">{clock} • {Math.floor(chrono / 60)}:{String(Math.floor(chrono % 60)).padStart(2, '0')}</span>
      <span class="font-mono text-[11px] tabular-nums text-[#9b8f80] whitespace-nowrap" data-testid="wave-bpm"
        title={pisteChargee ? 'Tempo maître de la grille' : 'Aucune piste chargée : aucun tempo à annoncer'}>{pisteChargee ? `${bpm} BPM` : '--.- BPM · --'}</span>
    </span>
    <!-- ALC-484 : l'alerte d'attente vit ICI, dans l'en-tête — plus de bandeau séparé qui pousse
         les colonnes vers le bas. -->
    {#if !pisteChargee}
      <span class="flex items-center gap-1 font-mono text-[10px] whitespace-nowrap text-[#edbf7a] min-w-0 shrink truncate max-w-[140px]"
        role="status" data-testid="wave-waiting" title="Chargez un titre sur la platine A et la platine B pour activer la lecture">
        <span class="material-symbols-outlined text-[13px] shrink-0" aria-hidden="true">hourglass_top</span>
        <span class="truncate">EN ATTENTE A &amp; B</span>
      </span>
    {/if}
    {#if note}<span class="font-mono text-[10px] text-[#edbf7a] whitespace-nowrap" role="status" data-testid="wave-note">{note}</span>{/if}
    <span class="shrink-0">
    <VzKey
      size="sm"
      cap="copper"
      tier="hero"
      icon="edit"
      ledColor="#edbf7a"
      testid="wave-edit-open"
      ariaLabel="Éditer le montage — ouvrir l’atelier en plein écran"
      title="ÉDITER (FL STUDIO) — ouvrir l’atelier de montage en plein écran : 2 barres, 4 outils, waveforms HD, tiroir PRÉCISION"
      onclick={() => (editionOuverte = true)}
    ></VzKey>
    </span>
    <span class="shrink-0">
    <VzKey
      size="sm"
      cap="brass"
      icon="save"
      ledColor={phaseSauvegarde === 'réussie' ? '#10b981' : phaseSauvegarde === 'échouée' ? '#d08a52' : '#edbf7a'}
      testid="wave-save"
      ariaLabel="Sauvegarder la partition compilée dans la bibliothèque"
      title="SAUVEGARDER — écrire la partition compilée dans la bibliothèque (titre, tempos, Camelot, JSON)"
      disabled={!partition || phaseSauvegarde === 'en cours'}
      reason={!partition ? 'Aucune partition compilée à sauvegarder' : phaseSauvegarde === 'en cours' ? 'Sauvegarde déjà en cours' : ''}
      onclick={() => void sauverPartition()}
    ></VzKey>
    </span>
    {#if phaseSauvegarde}
      <span class="shrink-0 font-mono text-[10px] tabular-nums whitespace-nowrap {phaseSauvegarde === 'réussie' ? 'text-emerald-300' : phaseSauvegarde === 'échouée' ? 'text-[#d08a52]' : 'text-outline'}"
        role="status" aria-live="polite" data-testid="wave-save-state"
        title={sauvegarde?.erreur ?? ''}>{phaseSauvegarde === 'réussie' ? 'SAUVEGARDÉE' : phaseSauvegarde === 'échouée' ? 'ÉCHEC' : 'SAUVEGARDE…'}</span>
    {/if}
    <span class="shrink-0">
    <VzKey
      size="sm"
      cap="dark"
      icon="troubleshoot"
      ledColor="#6cc4ff"
      testid="wave-diagnostic"
      ariaLabel="Diagnostic — copier le relevé JSON en lecture seule"
      title="DIAGNOSTIC — copier un relevé JSON en lecture seule : tempos, vitesses réellement jouées, écart, compteur"
      onclick={() => void copierDiagnostic()}
    ></VzKey>
    </span>
  </header>

  <!-- ─── 3 COLONNES ───────────────────────────────────────────────────────────────────────── -->
  <div class="flex-1 min-h-0 grid grid-cols-[minmax(240px,1fr)_minmax(320px,1.4fr)_minmax(240px,1fr)] gap-2 p-2">
    <section class="min-h-0 overflow-hidden rounded-lg border border-[#10b981]/30 bg-[#141a17] flex flex-col" data-testid="wave-deck-A" aria-label="Platine A">
      <WaveDeckColumn deck="A" />
    </section>

    <!-- Centre : la vue simplifiée de LECTURE -->
    <section class="min-h-0 overflow-hidden rounded-lg border border-[#edbf7a]/25 bg-[#17120f] flex flex-col" data-testid="wave-center" aria-label="Vue de lecture">
      <div class="flex items-center gap-2 px-2 h-[26px] shrink-0 border-b border-[#edbf7a]/20">
        <span class="font-mono text-[10px] tracking-widest text-[#edbf7a] whitespace-nowrap">LECTURE DU MONTAGE</span>
        <span class="flex-1"></span>
        <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap" data-testid="wave-clips">{reperes.length} repères</span>
      </div>
      <!-- Barre centrale : DEUX groupes séparés (transport | calage). `flex-wrap` + `min-w-0` +
           étiquettes courtes : aucun chevauchement possible, même dans une colonne étroite. -->
      <!-- Rangée 1 — TRANSPORT. Rangée 2 — CALAGE, même largeur, même rythme : deux rangées
           symétriques au lieu d'une ligne qui se chevauchait. -->
      <div class="vz-chassis mx-2 mt-2 px-2 py-1.5 shrink-0 grid grid-cols-3 items-center gap-1.5 min-w-0" data-testid="wave-transport">
        <VzKey
          expand
          size="sm"
          cap="brass"
          tier={enLecture ? 'hero' : 'secondary'}
          pressed={enLecture}
          ledColor={enLecture ? '#3fb58a' : '#6b6152'}
          icon={enLecture ? 'pause' : 'play_arrow'}
          testid="wave-play"
          ariaLabel={enLecture ? 'Mettre en pause' : 'Lancer ou reprendre la lecture'}
          title={enLecture ? 'Mettre en pause la lecture du montage' : 'Lancer ou reprendre la lecture du montage'}
          onclick={() => void mixerStore.toggleMashupPlayPause()}
        ></VzKey>
        <VzKey
          expand
          size="sm"
          cap="oxblood"
          icon="stop"
          testid="wave-stop"
          ariaLabel="Arrêter et revenir à M01.1"
          title="STOP-ZÉRO — coupe le son et ramène le mashup sur M01.1 / 00:00"
          onclick={() => mixerStore.stopMashupToZero()}
        ></VzKey>
        <VzKey
          expand
          size="sm"
          cap="dark"
          tier={clic ? 'hero' : 'secondary'}
          pressed={clic}
          ledColor={clic ? '#edbf7a' : '#6b6152'}
          icon="av_timer"
          testid="wave-clic"
          ariaLabel={clic ? 'Arrêter le métronome' : 'Lancer le métronome'}
          title={clic ? 'CLIC — arrêter le métronome' : 'CLIC — lancer le métronome de travail'}
          onclick={toggleClic}
        ></VzKey>
      </div>
      <div class="mx-2 mt-1.5 px-2 py-1.5 shrink-0 grid grid-cols-2 items-center gap-1.5 min-w-0 rounded-lg border border-[#3a3a3d] bg-[#1b1b1e]" data-testid="wave-calage">
        <VzKey
          expand
          size="sm"
          cap="dark"
          icon="sync"
          testid="wave-align"
          ariaLabel="Aligner le tempo et la phase des deux platines"
          title="ALIGNER — accorder le tempo et la phase des deux platines"
          onclick={() => mixerStore.alignTempoAndPhase()}
        ></VzKey>
        <VzKey
          expand
          size="sm"
          cap="dark"
          icon="swap_horiz"
          testid="wave-swap"
          ariaLabel="Inverser les rôles des deux platines"
          title="INVERSER — échanger les rôles des platines A ↔ B"
          onclick={() => void mixerStore.swapDecks()}
        ></VzKey>
      </div>
      <!-- Aperçu compact du montage, SOUS le transport : légende, tuiles, état vide explicite. -->
      <div class="flex-1 min-h-0 flex flex-col px-2 pb-2 gap-1" data-testid="wave-preview">
        <div class="flex items-center gap-2 shrink-0">
          <span class="font-mono text-[11px] tracking-widest text-[#9b8f80] whitespace-nowrap">APERÇU DU MONTAGE</span>
          <span class="flex-1"></span>
          <span class="flex items-center gap-1 font-mono text-[10px] text-[#9b8f80] whitespace-nowrap">
            <span class="h-[8px] w-[8px] rounded-sm border border-[#10b981] bg-[#10b981]/35"></span>A
            <span class="h-[8px] w-[8px] rounded-sm border border-[#00A3FF] bg-[#00A3FF]/35"></span>B
            <span class="h-[8px] w-[8px] rounded-sm border border-[#edbf7a] bg-[#edbf7a]/35"></span>A+B
          </span>
        </div>
        <!-- Mini-frise : une graduation par mesure, une ÉTAPE nommée tous les 4 mesures. -->
        {#if reperes.length}
          <div class="shrink-0 flex items-end gap-[2px] h-[18px] min-w-0 overflow-hidden" data-testid="wave-frise"
            aria-label="Étapes d’ancrage du montage">
            {#each reperes as r (r.bar)}
              {@const ancre = (r.bar - 1) % 4 === 0}
              <span class="flex flex-col items-center justify-end shrink-0" style="width:{ancre ? 22 : 5}px">
                {#if ancre}
                  <span class="font-mono text-[10px] tabular-nums text-[#c9a24a] whitespace-nowrap leading-none">M{String(r.bar).padStart(2, '0')}</span>
                {/if}
                <span class="w-px {ancre ? 'h-[8px] bg-[#edbf7a]' : 'h-[4px] bg-[#4f4539]'}"></span>
              </span>
            {/each}
          </div>
        {/if}
        <div class="flex-1 min-h-0 overflow-hidden">
          {#if reperes.length}
            <div class="flex flex-wrap gap-[3px] content-start">
              {#each reperes as r (r.bar)}
                {@const teinte = r.a && r.b ? '#edbf7a' : r.a ? '#10b981' : r.b ? '#00A3FF' : '#4f4539'}
                <span
                  class="h-[14px] w-[10px] rounded-sm border"
                  style="border-color:{teinte}; background:{teinte}55"
                  title={`M${r.bar} — ${r.a ? 'A ' : ''}${r.b ? 'B' : ''}`}
                ></span>
              {/each}
            </div>
          {:else}
            <!-- ALC-485-5 : la hauteur libre du centre porte un repère centré, comme la colonne de
                 platine vide — plus un paragraphe collé en haut d'un grand vide. -->
            <div class="flex h-full min-h-0 flex-col items-center justify-center gap-1.5 text-center px-3"
              data-testid="wave-preview-empty" role="status">
              <span class="material-symbols-outlined text-[22px] text-[#4f4539]" aria-hidden="true">queue_music</span>
              <p class="font-mono text-[11px] text-[#9b8f80] leading-relaxed max-w-[34ch]">
                Aucun montage appliqué — ouvrez l’atelier pour monter, ou lancez la lecture des platines.
              </p>
            </div>
          {/if}
        </div>
      </div>

    </section>

    <section class="min-h-0 overflow-hidden rounded-lg border border-[#00A3FF]/30 bg-[#12161c] flex flex-col" data-testid="wave-deck-B" aria-label="Platine B">
      <WaveDeckColumn deck="B" />
    </section>
  </div>
</div>

<!-- L'atelier plein écran : le MÊME composant que le Beatgrid, monté ici (aucune modification de son code). -->
<WaveStudioWorkshop bind:open={editionOuverte} />
