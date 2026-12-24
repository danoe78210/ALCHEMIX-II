use tauri::Manager;

mod audio;
mod chef_llm;
mod commands;
mod error;
mod library;
mod stems;
mod web_radar;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // ALC-165 : catalogue de la LIBRAIRIE (SQLite local) — ouvert une seule fois au
            // demarrage, puis partage entre toutes les commandes `library_*`.
            let db = library::open_db(app.handle())?;
            app.manage(library::LibraryState(std::sync::Mutex::new(db)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_audio_file,
            commands::open_audio_file,
            commands::detect_tempo_camelot,
            commands::extract_stems_onnx,
            commands::read_audio_file_bytes,
            commands::read_audio_file_raw,
            commands::exit_app,
            library::library_list_tracks,
            library::library_upsert_track,
            library::library_import_folder,
            library::library_purge_tracks,
            library::library_delete_track,
            library::library_toggle_duo,
            library::library_list_duos,
            library::library_update_track_meta,
            library::library_apply_stems_telemetry,
            library::library_reanalyze_analysis,
            library::list_mashup_rules,
            library::upsert_mashup_rule,
            library::save_arrangement_score,
            library::list_arrangement_scores,
            library::find_similar_arrangement_scores,
            library::find_negative_arrangement_notes,
            library::export_training_dataset_jsonl,
            stems::check_cached_stems,
            stems::separate_stems,
            stems::check_cached_stems_studio,
            stems::separate_stems_studio,
            stems::get_mdx_vocal_status,
            // ALC-415 : Mode STUDIO officiel — téléchargement 1-clic et désinstallation du modèle vocal.
            stems::download_mdx_vocal_model,
            stems::uninstall_mdx_vocal_model,
            stems::check_cached_stems_external,
            stems::separate_stems_external,
            stems::get_external_separator_status,
            stems::export_stems_to_folder,
            stems::stems_telemetry,
            chef_llm::get_chef_ai_config,
            chef_llm::save_chef_ai_config,
            chef_llm::test_openrouter_connection,
            chef_llm::generate_chef_arrangement_score,
            chef_llm::suggest_creative_mashups,
            web_radar::search_web_radar_matches,
            library::wishlist_list_tracks,
            library::wishlist_toggle_track,
            library::wishlist_link_local_file
        ])
        .run(tauri::generate_context!())
        .expect("Erreur critique lors du lancement d'AlcheMix II");
}
