mod commands;
mod crypto;
mod db;
mod debug_tools;
mod diagnostics;
mod dsh;
mod error;
mod forge;
mod git;
mod gitlab;
#[cfg(target_os = "macos")]
mod macos_shortcuts;
#[cfg(target_os = "macos")]
mod macos_titlebar;
mod models;
mod review;
mod storage;
use commands::AppState;
use std::sync::Arc;
use tauri::{Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_notification::NotificationExt;
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            let startup = diagnostics::Attempt::start(
                &data,
                "startup",
                serde_json::json!({"version": app.package_info().version.to_string()}),
            );
            let result = (|| -> Result<(), Box<dyn std::error::Error>> {
                let db = db::Database::open(&data.join("miaogit.sqlite"))?;
                storage::start(app.handle(), &data, db.clone());
                let secrets: Arc<dyn crypto::SecretStore> =
                    Arc::new(crypto::KeyringSecretStore::default());
                let oauth = Arc::new(forge::oauth::OAuthManager::new(
                    db.clone(),
                    secrets.clone(),
                )?);
                oauth.with_app(app.handle().clone());
                let gitlab = gitlab::GitLabService::new(db.clone(), secrets.clone(), &data)?
                    .with_oauth(oauth.clone())
                    .with_app(app.handle().clone());
                let forge = forge::ForgeService::new(
                    db.clone(),
                    secrets,
                    gitlab.clone(),
                    oauth.clone(),
                    &data,
                )?;
                let state = Arc::new(AppState { db, gitlab, forge });
                let auth = oauth.clone();
                app.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        let auth = auth.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = auth.callback(url.as_str()).await;
                        });
                    }
                });
                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    for url in urls {
                        let auth = oauth.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = auth.callback(url.as_str()).await;
                        });
                    }
                }
                app.manage(state.clone());
                dsh::install(app.handle(), &data);
                #[cfg(target_os = "macos")]
                storage::install_quit_menu(app.handle())?;
                debug_tools::install(app.handle())?;
                #[cfg(target_os = "macos")]
                if let Some(window) = app.get_webview_window("main") {
                    macos_titlebar::install(&window)?;
                    macos_shortcuts::install(&window)?;
                }
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(run_web_panel_maintenance(
                    state.clone(),
                    handle.clone(),
                ));
                tauri::async_runtime::spawn(run_gitlab_poll(state, handle));
                Ok(())
            })();
            startup.finish(&result);
            result
        })
        .invoke_handler(tauri::generate_handler![
            forge::commands::review_invoke,
            dsh::dsh_sites,
            dsh::dsh_ack,
            commands::gitlab_connection_list,
            commands::gitlab_connection_save,
            commands::gitlab_web_login_start,
            commands::gitlab_web_panel_show,
            commands::gitlab_web_panel_hide,
            commands::gitlab_web_panel_resize,
            commands::gitlab_web_panel_navigate,
            commands::gitlab_web_panel_reload,
            commands::gitlab_web_panel_history,
            commands::gitlab_web_panel_close,
            commands::gitlab_connection_test,
            commands::gitlab_connection_delete,
            commands::gitlab_merge_request_list,
            commands::gitlab_merge_request_page,
            commands::gitlab_merge_request_cached_list,
            commands::gitlab_merge_request_get,
            commands::gitlab_merge_request_resolve,
            commands::gitlab_reference_search,
            commands::gitlab_todo_state,
            commands::gitlab_todo_action,
            commands::gitlab_diff_get,
            commands::gitlab_commit_diff_get,
            commands::gitlab_commit_file_patch,
            commands::gitlab_commit_file_blob,
            commands::gitlab_diff_file_patch,
            commands::gitlab_diff_file_markdown,
            commands::gitlab_commit_file_markdown,
            commands::gitlab_diff_file_blob,
            commands::gitlab_commit_list,
            commands::gitlab_context_commit_list,
            commands::gitlab_context_commit_update,
            commands::gitlab_diff_version_list,
            commands::gitlab_project_list,
            commands::gitlab_branch_list,
            commands::gitlab_pipeline_list,
            commands::gitlab_pipeline_job_list,
            commands::gitlab_pipeline_action,
            commands::gitlab_pipeline_report,
            commands::gitlab_pipeline_create,
            commands::gitlab_job_action,
            commands::gitlab_job_artifacts_download,
            commands::gitlab_attachment_upload,
            commands::gitlab_merge_request_create,
            commands::gitlab_merge_request_relationships,
            commands::gitlab_deployment_summary,
            commands::gitlab_merge_request_time_stats,
            commands::gitlab_merge_request_time_track,
            commands::gitlab_commit_revert,
            commands::gitlab_branch_delete,
            commands::gitlab_merge_train_list,
            commands::gitlab_discussion_list,
            commands::gitlab_note_update,
            commands::gitlab_note_delete,
            commands::gitlab_award_emoji_list,
            commands::gitlab_award_emoji_add,
            commands::gitlab_award_emoji_delete,
            commands::gitlab_draft_notes_publish,
            commands::gitlab_outbox_list,
            commands::gitlab_viewed_file_list,
            commands::gitlab_viewed_file_set,
            commands::gitlab_suggestion_apply,
            commands::gitlab_merge_request_approval_get,
            commands::gitlab_merge_request_approval_rule_create,
            commands::gitlab_merge_request_approval_rule_update,
            commands::gitlab_merge_request_approval_rule_delete,
            commands::gitlab_project_user_list,
            commands::gitlab_project_label_list,
            commands::gitlab_project_milestone_list,
            commands::gitlab_user_avatar_get,
            commands::gitlab_merge_request_assign,
            commands::gitlab_merge_request_update,
            commands::gitlab_discussion_resolve,
            commands::gitlab_comment_create,
            commands::gitlab_merge_request_operate,
            commands::gitlab_merge_request_delete,
            commands::gitlab_watch_rule_list,
            commands::gitlab_project_watch_set,
            commands::gitlab_notification_preferences_get,
            commands::gitlab_notification_preferences_set,
            commands::gitlab_unread_count,
            commands::gitlab_notifications_mark_read,
            commands::gitlab_open_external
        ])
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    window.app_handle().exit(0);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build MiaoGit")
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                storage::exit_requested(app, api, code)
            }
            tauri::RunEvent::Exit => {
                dsh::shutdown(app);
                storage::final_exit(app);
            }
            _ => {}
        });
}

async fn run_gitlab_poll(state: Arc<AppState>, app: tauri::AppHandle) {
    loop {
        let preferences = state.gitlab.notification_preferences().ok();
        let interval = preferences
            .as_ref()
            .map_or(120, |value| value.poll_interval_seconds.clamp(60, 3600));
        tokio::time::sleep(std::time::Duration::from_secs(interval as u64)).await;
        let poll_result = match state.forge.poll().await {
            Ok(value) => value,
            Err(_) => continue,
        };
        if poll_result.events.is_empty() && poll_result.updated_merge_requests.is_empty() {
            continue;
        }
        let discovered = poll_result.events;
        let updated_merge_requests = poll_result.updated_merge_requests;
        let unread_count = state.gitlab.unread_count().unwrap_or_default()
            + state.db.review_unread_count().unwrap_or_default();
        let _ = app.emit(
            "review://updated",
            serde_json::json!({
                "unreadCount": unread_count,
                "items": &updated_merge_requests,
                "events": &discovered,
            }),
        );
        if discovered.is_empty() {
            continue;
        }
        let Some(preferences) = preferences.filter(|value| value.native_enabled) else {
            continue;
        };
        let focused = app
            .get_window("main")
            .and_then(|window| window.is_focused().ok())
            .unwrap_or(false);
        if preferences.suppress_while_focused && focused {
            continue;
        }
        let body = if preferences.show_private_details && discovered.len() == 1 {
            let mr = &discovered[0].merge_request;
            format!("{} !{} · {}", mr.project_path, mr.iid, mr.title)
        } else {
            format!(
                "{} review update{}",
                discovered.len(),
                if discovered.len() == 1 { "" } else { "s" }
            )
        };
        let title = if discovered.len() == 1 {
            match discovered[0].event_kind.as_str() {
                "merge_request_created" => "New review request",
                "discussion_created" => "New review discussion",
                _ => "Review request updated",
            }
        } else {
            "review updates"
        };
        #[cfg(target_os = "macos")]
        objc2::rc::autoreleasepool(|_| {
            let _ = app.notification().builder().title(title).body(body).show();
        });
        #[cfg(not(target_os = "macos"))]
        {
            let _ = app.notification().builder().title(title).body(body).show();
        }
    }
}

async fn run_web_panel_maintenance(state: Arc<AppState>, app: tauri::AppHandle) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        if storage::is_stopping(&app) {
            break;
        }
        state.gitlab.maintain_web_panels().await;
    }
}

#[cfg(test)]
#[path = "test/support/forge.rs"]
mod test_support;
