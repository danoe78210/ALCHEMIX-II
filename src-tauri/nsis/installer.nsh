; AlcheMix II — hooks NSIS personnalisés (installateur multilingue, habillage Venezia 1889).
;
; Aucune section, macro ou fonction personnalisée n'est nécessaire : l'IA Chef d'Orchestre
; passe désormais par l'API OpenRouter et aucun modèle local n'est téléchargé par
; l'installateur.
;
; L'habillage (header.bmp / sidebar.bmp / installerIcon) et le support multilingue
; (5 langues : FR/EN/ES/DE/IT + displayLanguageSelector) sont déclarés dans
; `bundle.windows.nsis` de `tauri.conf.json` et restent inchangés.
;
; NOTE : inclus par Tauri (clef `bundle.windows.nsis.installerHooks`). NSIS ne fait pas partie
; des validations `cargo`/`npm` — le script est appliqué lors de la génération de l'installateur.