use crate::{
    error::{AppError, AppResult},
    models::*,
};
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::Value;
use std::{path::Path, sync::Arc, time::Duration};
use uuid::Uuid;
#[derive(Clone)]
pub struct Database {
    connection: Arc<Mutex<Connection>>,
}
impl Database {
    pub fn open(path: &Path) -> AppResult<Self> {
        Self::initialize(Connection::open(path)?)
    }
    #[cfg(test)]
    pub fn in_memory() -> AppResult<Self> {
        Self::initialize(Connection::open_in_memory()?)
    }
    fn initialize(mut connection: Connection) -> AppResult<Self> {
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;",
        )?;
        let version: i64 = connection.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version > 1 {
            return Err(AppError::InvalidInput(
                "This database needs a newer MiaoGit version".into(),
            ));
        }
        if version == 0 {
            let tx = connection.transaction()?;
            tx.execute_batch(include_str!("schema.sql"))?;
            tx.pragma_update(None, "user_version", 1)?;
            tx.commit()?;
        }
        connection.execute(
            "UPDATE gitlab_comment_outbox SET state='ambiguous' WHERE state='sending'",
            [],
        )?;
        Ok(Self {
            connection: Arc::new(Mutex::new(connection)),
        })
    }
    pub fn gitlab_notifications_enabled(&self) -> AppResult<bool> {
        Ok(self.gitlab_notification_preferences()?.native_enabled)
    }

    pub fn gitlab_notification_preferences(&self) -> AppResult<GitLabNotificationPreferencesDto> {
        self.connection.lock().query_row(
            "SELECT native_enabled,show_private_details,suppress_while_focused,poll_interval_seconds FROM gitlab_notification_preferences WHERE id='default'",
            [],
            |row| Ok(GitLabNotificationPreferencesDto {
                native_enabled: row.get(0)?,
                show_private_details: row.get(1)?,
                suppress_while_focused: row.get(2)?,
                poll_interval_seconds: row.get(3)?,
            }),
        ).map_err(Into::into)
    }

    pub fn gitlab_notification_preferences_set(
        &self,
        preferences: &GitLabNotificationPreferencesDto,
    ) -> AppResult<GitLabNotificationPreferencesDto> {
        if !(60..=3600).contains(&preferences.poll_interval_seconds) {
            return Err(AppError::InvalidInput(
                "GitLab poll interval must be between 60 and 3600 seconds".into(),
            ));
        }
        self.connection.lock().execute(
            r#"UPDATE gitlab_notification_preferences
               SET native_enabled=?1,show_private_details=?2,suppress_while_focused=?3,
                   poll_interval_seconds=?4,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id='default'"#,
            params![
                preferences.native_enabled,
                preferences.show_private_details,
                preferences.suppress_while_focused,
                preferences.poll_interval_seconds
            ],
        )?;
        self.gitlab_notification_preferences()
    }

    pub fn gitlab_connection_list(&self) -> AppResult<Vec<GitLabConnectionDto>> {
        let connection = self.connection.lock();
        let mut statement = connection.prepare(GITLAB_CONNECTION_SELECT)?;
        let rows = statement.query_map([], gitlab_connection_from_row)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn gitlab_connection_get(&self, id: &str) -> AppResult<GitLabConnectionDto> {
        self.connection
            .lock()
            .query_row(
                &format!("{GITLAB_CONNECTION_SELECT} WHERE id=?1"),
                [id],
                gitlab_connection_from_row,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("GitLab connection {id}")))
    }

    pub fn gitlab_connection_upsert(
        &self,
        value: &GitLabConnectionDto,
    ) -> AppResult<GitLabConnectionDto> {
        let connection = self.connection.lock();
        connection.execute(
            r#"INSERT INTO gitlab_connections(
                 id,display_name,base_url,api_base_url,normalized_origin,auth_state,enabled,
                 created_at,updated_at)
               VALUES (?1,?2,?3,?4,?5,?6,?7,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,
                 base_url=excluded.base_url,api_base_url=excluded.api_base_url,
                 normalized_origin=excluded.normalized_origin,auth_state=excluded.auth_state,
                 enabled=excluded.enabled,
                 updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
            params![
                value.id,
                value.display_name,
                value.base_url,
                value.api_base_url,
                value.normalized_origin,
                value.auth_state,
                value.enabled
            ],
        )?;
        if value.enabled {
            let rule_id = format!("{}:all_accessible", value.id);
            let inserted = connection.execute(
                r#"INSERT INTO gitlab_watch_rules(
                     id,connection_id,scope_kind,remote_scope_id,scope_label,enabled,baseline_state,
                     created_at,updated_at)
                   VALUES (?1,?2,'all_accessible',NULL,'All accessible projects',true,'pending',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                   ON CONFLICT(id) DO NOTHING"#,
                params![rule_id, value.id],
            )?;
            if inserted > 0 {
                connection.execute(
                    "UPDATE gitlab_connections SET notification_activation_state='needs_activation',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1",
                    [&value.id],
                )?;
            }
        }
        drop(connection);
        self.gitlab_connection_get(&value.id)
    }

    pub fn gitlab_connection_auth_set(
        &self,
        id: &str,
        auth_state: &str,
        remote_user_id: Option<i64>,
        remote_username: Option<&str>,
        server_version: Option<&str>,
        error_code: Option<&str>,
    ) -> AppResult<GitLabConnectionDto> {
        self.connection.lock().execute(
            r#"UPDATE gitlab_connections SET auth_state=?2,remote_user_id=?3,
                 remote_username=?4,server_version=?5,last_tested_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                 last_success_at=CASE WHEN ?2='ready' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE last_success_at END,
                 last_error_code=?6,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1"#,
            params![
                id,
                auth_state,
                remote_user_id,
                remote_username,
                server_version,
                error_code
            ],
        )?;
        self.gitlab_connection_get(id)
    }

    pub fn gitlab_web_panel_url(&self, id: &str, page_id: &str) -> AppResult<Option<String>> {
        self.gitlab_connection_get(id)?;
        let connection = self.connection.lock();
        let page_url = connection
            .query_row(
                "SELECT value FROM app_metadata WHERE key=?1",
                [format!("gitlab_web_panel_url:{id}:{page_id}")],
                |row| row.get(0),
            )
            .optional()?;
        if page_url.is_some() || page_id != "main" {
            return Ok(page_url);
        }
        Ok(connection
            .query_row(
                "SELECT value FROM app_metadata WHERE key=?1",
                [format!("gitlab_web_panel_url:{id}")],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn gitlab_web_panel_url_set(&self, id: &str, page_id: &str, url: &str) -> AppResult<()> {
        self.gitlab_connection_get(id)?;
        self.connection.lock().execute(
            r#"INSERT INTO app_metadata (key,value,updated_at) VALUES (?1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
            params![format!("gitlab_web_panel_url:{id}:{page_id}"), url],
        )?;
        Ok(())
    }

    pub fn gitlab_web_session_store_id(&self, site_id: &str) -> AppResult<String> {
        self.gitlab_connection_get(site_id)?;
        // This is a physical WebKit store identifier, not a connection reference.
        // Its original owner may have been deleted while other sites still use it.
        Ok(self
            .connection
            .lock()
            .query_row(
                "SELECT value FROM app_metadata WHERE key=?1",
                [format!("gitlab_web_session_store:{site_id}")],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or_else(|| site_id.to_owned()))
    }

    pub fn gitlab_web_session_store_set(
        &self,
        site_id: &str,
        browser_owner_id: &str,
    ) -> AppResult<()> {
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        for id in [site_id, browser_owner_id] {
            let exists = tx
                .query_row(
                    "SELECT id FROM gitlab_connections WHERE id=?1",
                    [id],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .is_some();
            if !exists {
                return Err(AppError::NotFound(format!("GitLab connection {id}")));
            }
        }
        // Resolve once on assignment and retain the literal physical identity.
        // Reads never follow links, so rebinding/deleting an owner cannot create
        // chains, cycles or silently move a surviving site's existing login.
        let physical_store_id: String = tx
            .query_row(
                "SELECT value FROM app_metadata WHERE key=?1",
                [format!("gitlab_web_session_store:{browser_owner_id}")],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or_else(|| browser_owner_id.to_owned());
        let key = format!("gitlab_web_session_store:{site_id}");
        if physical_store_id == site_id {
            tx.execute("DELETE FROM app_metadata WHERE key=?1", [&key])?;
        } else {
            tx.execute(
                r#"INSERT INTO app_metadata (key,value,updated_at) VALUES (?1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
                params![key, physical_store_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn gitlab_web_session_store_clear(&self, site_id: &str) -> AppResult<()> {
        self.gitlab_connection_get(site_id)?;
        self.connection.lock().execute(
            "DELETE FROM app_metadata WHERE key=?1",
            [format!("gitlab_web_session_store:{site_id}")],
        )?;
        Ok(())
    }

    pub fn gitlab_web_session_store_set_physical(
        &self,
        site_id: &str,
        physical_store_id: &str,
    ) -> AppResult<()> {
        if physical_store_id.is_empty()
            || physical_store_id.len() > 80
            || !physical_store_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            return Err(AppError::InvalidInput(
                "Invalid GitLab web session store identifier".into(),
            ));
        }
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        let exists = tx
            .query_row(
                "SELECT id FROM gitlab_connections WHERE id=?1",
                [site_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .is_some();
        if !exists {
            return Err(AppError::NotFound(format!("GitLab connection {site_id}")));
        }
        // The caller captured this physical identity when building the webview.
        // Do not resolve it through a possibly changed connection mapping or
        // require the historical owner to remain a configured connection.
        let key = format!("gitlab_web_session_store:{site_id}");
        if physical_store_id == site_id {
            tx.execute("DELETE FROM app_metadata WHERE key=?1", [&key])?;
        } else {
            tx.execute(
                r#"INSERT INTO app_metadata (key,value,updated_at) VALUES (?1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
                params![key, physical_store_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn gitlab_connection_delete(
        &self,
        id: &str,
        _credential_account: Option<&str>,
    ) -> AppResult<()> {
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        tx.execute(
            r#"DELETE FROM gitlab_poll_cursors
               WHERE watch_rule_id IN (SELECT id FROM gitlab_watch_rules WHERE connection_id=?1)
                  OR watch_rule_id='merge-request-list:' || ?1
                  OR watch_rule_id='merge-request-list-v2:' || ?1
                  OR watch_rule_id='merge-request-metadata-v2:' || ?1"#,
            [id],
        )?;
        tx.execute(
            "DELETE FROM gitlab_notification_rule_matches WHERE notification_id IN (SELECT id FROM gitlab_notifications WHERE connection_id=?1)",
            [id],
        )?;
        for table in [
            "gitlab_audit_events",
            "gitlab_mr_viewed_files",
            "gitlab_endpoint_capabilities",
            "gitlab_comment_outbox",
            "gitlab_notifications",
            "gitlab_mr_read_state",
            "gitlab_notes",
            "gitlab_discussions",
            "gitlab_diff_files",
            "gitlab_mr_versions",
            "gitlab_merge_requests",
            "gitlab_projects",
            "gitlab_watch_rules",
        ] {
            tx.execute(&format!("DELETE FROM {table} WHERE connection_id=?1"), [id])?;
        }
        tx.execute(
            "DELETE FROM app_metadata WHERE key=?1",
            [format!("gitlab_web_panel_url:{id}")],
        )?;
        tx.execute(
            "DELETE FROM app_metadata WHERE substr(key,1,length(?1))=?1",
            [format!("gitlab_web_panel_url:{id}:")],
        )?;
        // Remove only this site's binding. Other values containing this ID name
        // a still-valid physical cookie store and must survive owner deletion.
        tx.execute(
            "DELETE FROM app_metadata WHERE key=?1",
            [format!("gitlab_web_session_store:{id}")],
        )?;
        let changed = tx.execute("DELETE FROM gitlab_connections WHERE id=?1", [id])?;

        tx.commit()?;
        if changed == 0 {
            return Err(AppError::NotFound(format!("GitLab connection {id}")));
        }
        Ok(())
    }

    pub fn gitlab_watch_rules(
        &self,
        connection_id: Option<&str>,
    ) -> AppResult<Vec<GitLabWatchRuleDto>> {
        let connection = self.connection.lock();
        let sql = if connection_id.is_some() {
            format!("{GITLAB_WATCH_SELECT} WHERE connection_id=?1 ORDER BY created_at")
        } else {
            format!(
                "{GITLAB_WATCH_SELECT} WHERE enabled=true ORDER BY CASE WHEN scope_kind='project' THEN 0 ELSE 1 END,created_at"
            )
        };
        let mut statement = connection.prepare(&sql)?;
        let rows = if let Some(id) = connection_id {
            statement.query_map([id], gitlab_watch_from_row)?
        } else {
            statement.query_map([], gitlab_watch_from_row)?
        };
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn gitlab_project_watch_set(
        &self,
        connection_id: &str,
        project_id: i64,
        project_path: &str,
        enabled: bool,
    ) -> AppResult<GitLabWatchRuleDto> {
        let id = format!("{connection_id}:project:{project_id}");
        self.connection.lock().execute(
            r#"INSERT INTO gitlab_watch_rules(
                 id,connection_id,scope_kind,remote_scope_id,scope_label,enabled,baseline_state,
                 created_at,updated_at)
               VALUES (?1,?2,'project',?3,?4,?5,'pending',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               ON CONFLICT(id) DO UPDATE SET scope_label=excluded.scope_label,enabled=excluded.enabled,
                 baseline_state=CASE WHEN gitlab_watch_rules.enabled=false AND excluded.enabled=true
                   THEN 'pending' ELSE gitlab_watch_rules.baseline_state END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
            params![id, connection_id, project_id, project_path, enabled],
        )?;
        self.connection
            .lock()
            .query_row(
                &format!("{GITLAB_WATCH_SELECT} WHERE id=?1"),
                [id],
                gitlab_watch_from_row,
            )
            .map_err(Into::into)
    }

    pub fn gitlab_watch_baseline_complete(&self, id: &str) -> AppResult<()> {
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        tx.execute(
            "UPDATE gitlab_watch_rules SET baseline_state='active',baseline_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1",
            [id],
        )?;
        tx.execute(
            r#"UPDATE gitlab_connections SET notification_activation_state='active',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id=(SELECT connection_id FROM gitlab_watch_rules WHERE id=?1 AND scope_kind='all_accessible')"#,
            [id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn gitlab_watch_baseline_pending(&self, id: &str) -> AppResult<()> {
        self.connection.lock().execute(
            "UPDATE gitlab_watch_rules SET baseline_state='pending',baseline_at=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1",
            [id],
        )?;
        Ok(())
    }

    pub fn gitlab_merge_request_upsert(&self, mr: &GitLabMergeRequestDto) -> AppResult<()> {
        let project_id = parse_i64(&mr.project_id, "GitLab project id")?;
        let iid = parse_i64(&mr.iid, "GitLab merge request iid")?;
        let remote_id = parse_i64(&mr.remote_id, "GitLab merge request id")?;
        let refs = mr.diff_refs.as_ref();
        self.connection.lock().execute(
            r#"INSERT INTO gitlab_merge_requests(
                 connection_id,target_project_id,iid,remote_id,project_path,source_project_id,title,description,state,
                 draft,source_branch,target_branch,author_json,assignees_json,reviewers_json,labels_json,
                 pipeline_summary_json,detailed_merge_status,auto_merge_enabled,user_notes_count,web_url,
                 base_sha,start_sha,head_sha,created_at,updated_at,last_refreshed_at,
                 has_conflicts,blocking_discussions_resolved,discussion_locked,subscribed,squash,
                 remove_source_branch,milestone_json,merge_user_json,merged_at,closed_at,merge_after,
                 merge_time,changes_count,sha,participants_json,parity_metadata_json)
               VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,
                 ?18,?19,?20,?21,?22,?23,?24,?25,?26,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?27,?28,?29,?30,?31,?32,
                 ?33,?34,?35,?36,?37,
                 ?38,?39,?40,?41,?42)
               ON CONFLICT(connection_id,target_project_id,iid) DO UPDATE SET
                 remote_id=excluded.remote_id,project_path=excluded.project_path,source_project_id=excluded.source_project_id,title=excluded.title,
                 description=excluded.description,state=excluded.state,draft=excluded.draft,
                 source_branch=excluded.source_branch,target_branch=excluded.target_branch,
                 author_json=excluded.author_json,assignees_json=excluded.assignees_json,reviewers_json=excluded.reviewers_json,
                 labels_json=excluded.labels_json,pipeline_summary_json=excluded.pipeline_summary_json,
                 detailed_merge_status=excluded.detailed_merge_status,auto_merge_enabled=excluded.auto_merge_enabled,user_notes_count=excluded.user_notes_count,
                 web_url=excluded.web_url,base_sha=excluded.base_sha,start_sha=excluded.start_sha,
                 head_sha=excluded.head_sha,updated_at=excluded.updated_at,last_refreshed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                 has_conflicts=excluded.has_conflicts,blocking_discussions_resolved=excluded.blocking_discussions_resolved,
                 discussion_locked=excluded.discussion_locked,subscribed=excluded.subscribed,squash=excluded.squash,
                 remove_source_branch=excluded.remove_source_branch,milestone_json=excluded.milestone_json,
                 merge_user_json=excluded.merge_user_json,merged_at=excluded.merged_at,closed_at=excluded.closed_at,
                 merge_after=excluded.merge_after,merge_time=excluded.merge_time,changes_count=excluded.changes_count,
                 sha=excluded.sha,participants_json=excluded.participants_json,
                 parity_metadata_json=excluded.parity_metadata_json"#,
            params![mr.connection_id, project_id, iid, remote_id, mr.project_path,
                mr.source_project_id.as_deref().and_then(|value| value.parse::<i64>().ok()), mr.title,
                mr.description, mr.state, mr.draft, mr.source_branch, mr.target_branch,
                mr.author.to_string(), serde_json::to_string(&mr.assignees)?, mr.reviewers.to_string(), mr.labels.to_string(),
                mr.pipeline.as_ref().map(Value::to_string), mr.detailed_merge_status,
                mr.auto_merge_enabled, mr.user_notes_count, mr.web_url, refs.map(|v| v.base_sha.as_str()),
                refs.map(|v| v.start_sha.as_str()), refs.map(|v| v.head_sha.as_str()),
                mr.created_at, mr.updated_at, mr.has_conflicts, mr.blocking_discussions_resolved,
                mr.discussion_locked, mr.subscribed, mr.squash, mr.remove_source_branch,
                mr.milestone.as_ref().map(Value::to_string), mr.merge_user.as_ref().map(Value::to_string),
                mr.merged_at, mr.closed_at, mr.merge_after, mr.merge_time, mr.changes_count, mr.sha,
                serde_json::to_string(&mr.participants)?,
                serde_json::json!({
                    "closed_by": mr.closed_by,
                    "prepared_at": mr.prepared_at,
                    "task_completion_status": mr.task_completion_status,
                    "time_stats": mr.time_stats,
                    "upvotes": mr.upvotes,
                    "downvotes": mr.downvotes,
                    "squash_on_merge": mr.squash_on_merge,
                    "allow_collaboration": mr.allow_collaboration,
                    "rebase_in_progress": mr.rebase_in_progress,
                    "diverged_commits_count": mr.diverged_commits_count,
                    "merge_error": mr.merge_error,
                }).to_string()],
        )?;
        Ok(())
    }

    pub fn gitlab_merge_request_mark_deleted(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<()> {
        // Keep deletion recoverable: an authoritative upsert can reactivate
        // this cache entry if the remote request still exists.
        self.connection.lock().execute(
            r#"UPDATE gitlab_merge_requests
               SET state='deleted',last_refreshed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE connection_id=?1 AND target_project_id=?2 AND iid=?3"#,
            params![connection_id, project_id, iid],
        )?;
        Ok(())
    }

    pub fn gitlab_cached_merge_requests(
        &self,
        connection_id: &str,
    ) -> AppResult<Vec<GitLabMergeRequestDto>> {
        let connection = self.connection.lock();
        let mut statement = connection.prepare(&format!(
            "{GITLAB_MR_SELECT} WHERE m.connection_id=?1 AND m.state!='deleted'
             AND (m.state='opened' OR m.updated_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days'))
             ORDER BY m.updated_at DESC LIMIT 200"
        ))?;
        let rows = statement.query_map([connection_id], gitlab_mr_from_row)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn gitlab_cached_oldest_merge_request_update(
        &self,
        connection_id: &str,
    ) -> AppResult<Option<String>> {
        self.connection
            .lock()
            .query_row(
                r#"SELECT CAST(min(updated_at) AS VARCHAR)
                   FROM gitlab_merge_requests WHERE connection_id=?1"#,
                [connection_id],
                |row| row.get(0),
            )
            .map_err(Into::into)
    }

    pub fn gitlab_poll_cursor(&self, cursor_id: &str) -> AppResult<Option<String>> {
        self.connection
            .lock()
            .query_row(
                r#"SELECT CAST(updated_watermark AS VARCHAR)
                   FROM gitlab_poll_cursors WHERE watch_rule_id=?1"#,
                [cursor_id],
                |row| row.get(0),
            )
            .optional()
            .map(|value| value.flatten())
            .map_err(Into::into)
    }

    pub fn gitlab_poll_cursor_success(
        &self,
        cursor_id: &str,
        updated_watermark: &str,
    ) -> AppResult<()> {
        self.connection.lock().execute(
            r#"INSERT INTO gitlab_poll_cursors(
                 watch_rule_id,updated_watermark,last_attempt_at,last_success_at,
                 next_allowed_at,consecutive_failures,last_error_code)
               VALUES (?1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL,0,NULL)
               ON CONFLICT(watch_rule_id) DO UPDATE SET
                 updated_watermark=excluded.updated_watermark,last_attempt_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                 last_success_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_allowed_at=NULL,consecutive_failures=0,
                 last_error_code=NULL"#,
            params![cursor_id, updated_watermark],
        )?;
        Ok(())
    }

    pub fn gitlab_discussions_replace(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        discussions: &[GitLabDiscussionDto],
    ) -> AppResult<()> {
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        // Replace the active cache generation atomically while retaining
        // previous rows for reconciliation.
        tx.execute(
            r#"UPDATE gitlab_discussions SET active=false,last_refreshed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE connection_id=?1 AND target_project_id=?2 AND merge_request_iid=?3"#,
            params![connection_id, project_id, iid],
        )?;
        for discussion in discussions {
            gitlab_discussion_cache_upsert(&tx, connection_id, project_id, iid, discussion)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn gitlab_discussion_upsert(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        discussion: &GitLabDiscussionDto,
    ) -> AppResult<()> {
        let connection = self.connection.lock();
        let existing = connection
            .query_row(
                r#"SELECT CAST(notes_json AS VARCHAR) FROM gitlab_discussions
                   WHERE connection_id=?1 AND target_project_id=?2
                     AND merge_request_iid=?3 AND discussion_id=?4"#,
                params![connection_id, project_id, iid, discussion.id],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        let mut merged = discussion.clone();
        if let (Some(existing), Some(incoming)) = (existing, merged.notes.as_array_mut()) {
            let mut notes = serde_json::from_str::<Value>(&existing)?
                .as_array()
                .cloned()
                .unwrap_or_default();
            for note in incoming.drain(..) {
                let note_id = note.get("id").and_then(Value::as_i64);
                if let Some(index) = note_id.and_then(|id| {
                    notes
                        .iter()
                        .position(|current| current.get("id").and_then(Value::as_i64) == Some(id))
                }) {
                    notes[index] = note;
                } else {
                    notes.push(note);
                }
            }
            merged.notes = Value::Array(notes);
        }
        gitlab_discussion_cache_upsert(&connection, connection_id, project_id, iid, &merged)
    }

    pub fn gitlab_cached_discussions(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<GitLabDiscussionDto>> {
        let connection = self.connection.lock();
        let mut statement = connection.prepare(
            r#"SELECT discussion_id,individual_note,CAST(notes_json AS VARCHAR)
               FROM gitlab_discussions
               WHERE connection_id=?1 AND target_project_id=?2 AND merge_request_iid=?3
                 AND active=true
               ORDER BY last_refreshed_at,discussion_id"#,
        )?;
        let rows = statement.query_map(params![connection_id, project_id, iid], |row| {
            let notes: String = row.get(2)?;
            Ok(GitLabDiscussionDto {
                id: row.get(0)?,
                individual_note: row.get(1)?,
                notes: serde_json::from_str(&notes).unwrap_or_else(|_| Value::Array(Vec::new())),
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn gitlab_observe_merge_request(
        &self,
        rule: &GitLabWatchRuleDto,
        mr: &GitLabMergeRequestDto,
    ) -> AppResult<Option<String>> {
        let project_id = parse_i64(&mr.project_id, "GitLab project id")?;
        let iid = parse_i64(&mr.iid, "GitLab merge request iid")?;
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        let previous = tx
            .query_row(
                r#"SELECT last_remote_updated_at,last_user_notes_count
               FROM gitlab_mr_read_state
               WHERE connection_id=?1 AND target_project_id=?2 AND merge_request_iid=?3"#,
                params![mr.connection_id, project_id, iid],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                    ))
                },
            )
            .optional()?;
        let event_kind = if let Some((previous_updated_at, previous_notes_count)) = previous {
            let event_kind = if rule.baseline_state != "active" || previous_updated_at.is_none() {
                None
            } else if rule.scope_kind == "all_accessible" {
                None
            } else if mr.user_notes_count > previous_notes_count.unwrap_or_default() {
                Some("discussion_created")
            } else if previous_updated_at.as_deref() != Some(mr.updated_at.as_str()) {
                Some("merge_request_updated")
            } else {
                None
            };
            tx.execute(
                r#"UPDATE gitlab_mr_read_state
                   SET last_remote_updated_at=?4,last_user_notes_count=?5,
                     updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                   WHERE connection_id=?1 AND target_project_id=?2 AND merge_request_iid=?3"#,
                params![
                    mr.connection_id,
                    project_id,
                    iid,
                    mr.updated_at,
                    mr.user_notes_count
                ],
            )?;
            event_kind
        } else {
            let is_new = rule.baseline_state == "active";
            tx.execute(
                r#"INSERT INTO gitlab_mr_read_state(
                     connection_id,target_project_id,merge_request_iid,first_seen_kind,
                     last_remote_updated_at,last_user_notes_count)
                   VALUES (?1,?2,?3,?4,?5,?6)"#,
                params![
                    mr.connection_id,
                    project_id,
                    iid,
                    if is_new { "new" } else { "baseline" },
                    mr.updated_at,
                    mr.user_notes_count
                ],
            )?;
            is_new.then_some("merge_request_created")
        };
        if let Some(event_kind) = event_kind {
            let notification_id = Uuid::now_v7().to_string();
            let fingerprint = if event_kind == "merge_request_created" {
                &mr.created_at
            } else {
                &mr.updated_at
            };
            tx.execute(
                r#"INSERT INTO gitlab_notifications(
                     id,connection_id,target_project_id,merge_request_iid,event_kind,
                     event_fingerprint,remote_created_at)
                   VALUES (?1,?2,?3,?4,?5,?6,?7)
                   ON CONFLICT(connection_id,target_project_id,merge_request_iid,event_kind,event_fingerprint)
                   DO NOTHING"#,
                params![notification_id, mr.connection_id, project_id, iid, event_kind,
                    fingerprint, fingerprint],
            )?;
            tx.execute(
                "INSERT INTO gitlab_notification_rule_matches(notification_id,watch_rule_id) VALUES (?1,?2)",
                params![notification_id, rule.id],
            )?;
        }
        tx.commit()?;
        Ok(event_kind.map(str::to_owned))
    }

    pub fn gitlab_unread_count(&self) -> AppResult<i64> {
        self.connection
            .lock()
            .query_row(
                "SELECT count(*) FROM gitlab_notifications WHERE seen_at IS NULL",
                [],
                |row| row.get(0),
            )
            .map_err(Into::into)
    }

    pub fn gitlab_notifications_mark_read(&self) -> AppResult<()> {
        self.connection.lock().execute(
            "UPDATE gitlab_notifications SET seen_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE seen_at IS NULL",
            [],
        )?;
        Ok(())
    }

    pub fn gitlab_mark_read(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<()> {
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        tx.execute(
            "UPDATE gitlab_notifications SET seen_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE connection_id=?1 AND target_project_id=?2 AND merge_request_iid=?3",
            params![connection_id, project_id, iid],
        )?;
        tx.execute(
            "UPDATE gitlab_mr_read_state SET read_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE connection_id=?1 AND target_project_id=?2 AND merge_request_iid=?3",
            params![connection_id, project_id, iid],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn gitlab_outbox_prepare(
        &self,
        id: &str,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        parent_discussion_id: Option<&str>,
        body: &str,
        position: Option<&Value>,
        refs: Option<&GitLabDiffRefsDto>,
        digest: &str,
    ) -> AppResult<String> {
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        let existing = tx
            .query_row(
                r#"SELECT id,state FROM gitlab_comment_outbox
                   WHERE connection_id=?1 AND target_project_id=?2
                     AND merge_request_iid=?3 AND content_digest=?4"#,
                params![connection_id, project_id, iid, digest],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        if let Some((existing_id, state)) = existing {
            match state.as_str() {
                "failed_retryable" | "failed_permanent" => {
                    tx.execute(
                        r#"UPDATE gitlab_comment_outbox
                           SET state='sending',remote_discussion_id=NULL,remote_note_id=NULL,
                               last_error_code=NULL,next_attempt_at=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                           WHERE id=?1"#,
                        params![existing_id],
                    )?;
                    tx.commit()?;
                    return Ok(existing_id);
                }
                "synced" => {
                    return Err(AppError::InvalidInput(
                        "This exact comment has already been published to GitLab.".into(),
                    ));
                }
                "sending" | "ambiguous" => {
                    return Err(AppError::InvalidInput(
                        "This comment may already have reached GitLab. Refresh discussions before retrying it."
                            .into(),
                    ));
                }
                _ => {
                    return Err(AppError::InvalidInput(format!(
                        "This comment already exists in the local outbox with state {state}."
                    )));
                }
            }
        }
        tx.execute(
            r#"INSERT INTO gitlab_comment_outbox(
                 id,connection_id,target_project_id,merge_request_iid,parent_discussion_id,
                 body_markdown,position_json,expected_base_sha,expected_start_sha,expected_head_sha,
                 content_digest,state)
               VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,'sending')"#,
            params![
                id,
                connection_id,
                project_id,
                iid,
                parent_discussion_id,
                body,
                position.map(Value::to_string),
                refs.map(|v| v.base_sha.as_str()),
                refs.map(|v| v.start_sha.as_str()),
                refs.map(|v| v.head_sha.as_str()),
                digest
            ],
        )?;
        tx.commit()?;
        Ok(id.to_owned())
    }

    pub fn gitlab_outbox_finish(
        &self,
        id: &str,
        state: &str,
        discussion_id: Option<&str>,
        note_id: Option<i64>,
        error_code: Option<&str>,
    ) -> AppResult<()> {
        self.connection.lock().execute(
            r#"UPDATE gitlab_comment_outbox SET state=?2,attempt_count=attempt_count+1,
                 remote_discussion_id=?3,remote_note_id=?4,last_error_code=?5,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id=?1"#,
            params![id, state, discussion_id, note_id, error_code],
        )?;
        Ok(())
    }

    pub fn gitlab_outbox_reconcile_marker(
        &self,
        id: &str,
        discussion_id: &str,
        note_id: Option<i64>,
    ) -> AppResult<()> {
        self.connection.lock().execute(
            r#"UPDATE gitlab_comment_outbox
               SET state='synced',remote_discussion_id=?2,remote_note_id=?3,
                   last_error_code=NULL,next_attempt_at=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id=?1 AND state!='synced'"#,
            params![id, discussion_id, note_id],
        )?;
        Ok(())
    }

    pub fn gitlab_outbox_list(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
    ) -> AppResult<Vec<GitLabOutboxItemDto>> {
        let connection = self.connection.lock();
        let mut statement = connection.prepare(
            r#"SELECT id,connection_id,target_project_id,merge_request_iid,
                      parent_discussion_id,body_markdown,CAST(position_json AS VARCHAR),state,
                      attempt_count,remote_discussion_id,remote_note_id,last_error_code,
                      CAST(created_at AS VARCHAR),CAST(updated_at AS VARCHAR)
               FROM gitlab_comment_outbox
               WHERE connection_id=?1 AND target_project_id=?2 AND merge_request_iid=?3
               ORDER BY created_at DESC"#,
        )?;
        let rows = statement.query_map(params![connection_id, project_id, iid], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i64>(8)?,
                row.get::<_, Option<String>>(9)?,
                row.get::<_, Option<i64>>(10)?,
                row.get::<_, Option<String>>(11)?,
                row.get::<_, String>(12)?,
                row.get::<_, String>(13)?,
            ))
        })?;
        rows.map(|row| {
            let (
                id,
                connection_id,
                project_id,
                iid,
                parent_discussion_id,
                body,
                position,
                state,
                attempt_count,
                remote_discussion_id,
                remote_note_id,
                last_error_code,
                created_at,
                updated_at,
            ) = row?;
            Ok(GitLabOutboxItemDto {
                id,
                connection_id,
                project_id: project_id.to_string(),
                merge_request_iid: iid.to_string(),
                parent_discussion_id,
                body,
                position: position.as_deref().map(serde_json::from_str).transpose()?,
                state,
                attempt_count,
                remote_discussion_id,
                remote_note_id: remote_note_id.map(|value| value.to_string()),
                last_error_code,
                created_at,
                updated_at,
            })
        })
        .collect()
    }

    pub fn gitlab_viewed_file_list(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        version_id: &str,
    ) -> AppResult<Vec<String>> {
        let connection = self.connection.lock();
        let mut statement = connection.prepare(
            r#"SELECT path FROM gitlab_mr_viewed_files
               WHERE connection_id=?1 AND target_project_id=?2
                 AND merge_request_iid=?3 AND version_id=?4 AND viewed=true
               ORDER BY path"#,
        )?;
        let rows = statement
            .query_map(params![connection_id, project_id, iid, version_id], |row| {
                row.get::<_, String>(0)
            })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn gitlab_viewed_file_set(
        &self,
        connection_id: &str,
        project_id: i64,
        iid: i64,
        version_id: &str,
        path: &str,
        viewed: bool,
    ) -> AppResult<()> {
        self.connection.lock().execute(
            r#"INSERT INTO gitlab_mr_viewed_files(
                 connection_id,target_project_id,merge_request_iid,version_id,path,viewed,updated_at
               ) VALUES (?1,?2,?3,?4,?5,?6,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               ON CONFLICT(connection_id,target_project_id,merge_request_iid,version_id,path)
               DO UPDATE SET viewed=excluded.viewed,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
            params![connection_id, project_id, iid, version_id, path, viewed],
        )?;
        Ok(())
    }

    pub fn gitlab_audit_event(
        &self,
        connection_id: Option<&str>,
        project_id: Option<i64>,
        iid: Option<i64>,
        action: &str,
        result_code: &str,
        detail_digest: Option<&str>,
    ) -> AppResult<()> {
        self.connection.lock().execute(
            r#"INSERT INTO gitlab_audit_events(
                 id,connection_id,target_project_id,merge_request_iid,action,result_code,detail_digest)
               VALUES (?1,?2,?3,?4,?5,?6,?7)"#,
            params![Uuid::now_v7().to_string(), connection_id, project_id, iid, action, result_code, detail_digest],
        )?;
        Ok(())
    }
}

const GITLAB_CONNECTION_SELECT: &str = r#"SELECT id,display_name,base_url,api_base_url,
    normalized_origin,remote_user_id,remote_username,auth_state,enabled,
    CAST(last_tested_at AS VARCHAR),CAST(last_success_at AS VARCHAR),last_error_code,
    CAST(created_at AS VARCHAR),CAST(updated_at AS VARCHAR),false AS has_token
    FROM gitlab_connections"#;
const GITLAB_WATCH_SELECT: &str = r#"SELECT id,connection_id,scope_kind,remote_scope_id,
    scope_label,enabled,baseline_state,CAST(created_at AS VARCHAR),CAST(updated_at AS VARCHAR)
    FROM gitlab_watch_rules"#;
const GITLAB_MR_SELECT: &str = r#"SELECT m.connection_id,m.target_project_id,m.project_path,m.iid,
    m.remote_id,m.title,m.description,m.state,m.draft,m.source_branch,m.target_branch,
    CAST(m.author_json AS VARCHAR),CAST(m.assignees_json AS VARCHAR),CAST(m.reviewers_json AS VARCHAR),CAST(m.labels_json AS VARCHAR),
    CAST(m.pipeline_summary_json AS VARCHAR),m.detailed_merge_status,m.auto_merge_enabled,m.user_notes_count,m.web_url,
    m.base_sha,m.start_sha,m.head_sha,CAST(m.created_at AS VARCHAR),CAST(m.updated_at AS VARCHAR),
    EXISTS(SELECT 1 FROM gitlab_notifications n WHERE n.connection_id=m.connection_id
      AND n.target_project_id=m.target_project_id AND n.merge_request_iid=m.iid AND n.seen_at IS NULL),
    EXISTS(SELECT 1 FROM gitlab_watch_rules w WHERE w.connection_id=m.connection_id
      AND w.scope_kind='project' AND w.remote_scope_id=m.target_project_id AND w.enabled=true),
    m.has_conflicts,m.blocking_discussions_resolved,m.discussion_locked,m.subscribed,m.squash,
    m.remove_source_branch,m.source_project_id,m.target_project_id,CAST(m.milestone_json AS VARCHAR),
    CAST(m.merge_user_json AS VARCHAR),CAST(m.merged_at AS VARCHAR),CAST(m.closed_at AS VARCHAR),
    CAST(m.merge_after AS VARCHAR),CAST(m.merge_time AS VARCHAR),m.changes_count,m.sha,
    CAST(m.participants_json AS VARCHAR),CAST(m.parity_metadata_json AS VARCHAR)
    FROM gitlab_merge_requests m"#;

fn parse_i64(value: &str, label: &str) -> AppResult<i64> {
    value
        .parse()
        .map_err(|_| AppError::InvalidInput(format!("{label} is invalid")))
}

fn gitlab_connection_from_row(row: &Row<'_>) -> rusqlite::Result<GitLabConnectionDto> {
    Ok(GitLabConnectionDto {
        id: row.get(0)?,
        display_name: row.get(1)?,
        base_url: row.get(2)?,
        api_base_url: row.get(3)?,
        normalized_origin: row.get(4)?,
        remote_user_id: row.get::<_, Option<i64>>(5)?.map(|value| value.to_string()),
        remote_username: row.get(6)?,
        auth_state: row.get(7)?,
        enabled: row.get(8)?,
        last_tested_at: row.get(9)?,
        last_success_at: row.get(10)?,
        last_error_code: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
        has_token: row.get(14)?,
    })
}

fn gitlab_watch_from_row(row: &Row<'_>) -> rusqlite::Result<GitLabWatchRuleDto> {
    Ok(GitLabWatchRuleDto {
        id: row.get(0)?,
        connection_id: row.get(1)?,
        scope_kind: row.get(2)?,
        remote_scope_id: row.get::<_, Option<i64>>(3)?.map(|value| value.to_string()),
        scope_label: row.get(4)?,
        enabled: row.get(5)?,
        baseline_state: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn gitlab_discussion_cache_upsert(
    connection: &Connection,
    connection_id: &str,
    project_id: i64,
    iid: i64,
    discussion: &GitLabDiscussionDto,
) -> AppResult<()> {
    let resolved = discussion.notes.as_array().and_then(|notes| {
        notes
            .iter()
            .filter_map(|note| note.get("resolved").and_then(Value::as_bool))
            .next_back()
    });
    connection.execute(
        r#"INSERT INTO gitlab_discussions(
             connection_id,target_project_id,merge_request_iid,discussion_id,
             individual_note,resolved,notes_json,last_refreshed_at,active)
           VALUES (?1,?2,?3,?4,?5,?6,?7,strftime('%Y-%m-%dT%H:%M:%fZ','now'),true)
           ON CONFLICT(connection_id,target_project_id,merge_request_iid,discussion_id)
           DO UPDATE SET individual_note=excluded.individual_note,resolved=excluded.resolved,
             notes_json=excluded.notes_json,last_refreshed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),active=true"#,
        params![
            connection_id,
            project_id,
            iid,
            discussion.id,
            discussion.individual_note,
            resolved,
            discussion.notes.to_string(),
        ],
    )?;
    Ok(())
}

fn gitlab_mr_from_row(row: &Row<'_>) -> rusqlite::Result<GitLabMergeRequestDto> {
    let author: String = row.get(11)?;
    let assignees: String = row.get(12)?;
    let reviewers: String = row.get(13)?;
    let labels: String = row.get(14)?;
    let pipeline: Option<String> = row.get(15)?;
    let base_sha: Option<String> = row.get(20)?;
    let start_sha: Option<String> = row.get(21)?;
    let head_sha: Option<String> = row.get(22)?;
    let diff_refs = match (base_sha, start_sha, head_sha) {
        (Some(base_sha), Some(start_sha), Some(head_sha)) => Some(GitLabDiffRefsDto {
            base_sha,
            start_sha,
            head_sha,
        }),
        _ => None,
    };
    let parity_metadata = row
        .get::<_, Option<String>>(44)?
        .and_then(|value| serde_json::from_str::<Value>(&value).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    Ok(GitLabMergeRequestDto {
        connection_id: row.get(0)?,
        project_id: row.get::<_, i64>(1)?.to_string(),
        project_path: row.get(2)?,
        iid: row.get::<_, i64>(3)?.to_string(),
        remote_id: row.get::<_, i64>(4)?.to_string(),
        title: row.get(5)?,
        description: row.get(6)?,
        state: row.get(7)?,
        draft: row.get(8)?,
        source_branch: row.get(9)?,
        target_branch: row.get(10)?,
        author: serde_json::from_str(&author).unwrap_or_else(|_| serde_json::json!({})),
        assignees: serde_json::from_str(&assignees).unwrap_or_default(),
        reviewers: serde_json::from_str(&reviewers).unwrap_or_else(|_| serde_json::json!([])),
        labels: serde_json::from_str(&labels).unwrap_or_else(|_| serde_json::json!([])),
        pipeline: pipeline.and_then(|value| serde_json::from_str(&value).ok()),
        detailed_merge_status: row.get(16)?,
        auto_merge_enabled: row.get(17)?,
        user_notes_count: row.get(18)?,
        web_url: row.get(19)?,
        diff_refs,
        created_at: row.get(23)?,
        updated_at: row.get(24)?,
        unread: row.get(25)?,
        watched: row.get(26)?,
        has_conflicts: row.get(27)?,
        blocking_discussions_resolved: row.get(28)?,
        discussion_locked: row.get(29)?,
        subscribed: row.get(30)?,
        squash: row.get(31)?,
        remove_source_branch: row.get(32)?,
        source_project_id: row
            .get::<_, Option<i64>>(33)?
            .map(|value| value.to_string()),
        target_project_id: row
            .get::<_, Option<i64>>(34)?
            .map(|value| value.to_string()),
        milestone: row
            .get::<_, Option<String>>(35)?
            .and_then(|value| serde_json::from_str(&value).ok()),
        merge_user: row
            .get::<_, Option<String>>(36)?
            .and_then(|value| serde_json::from_str(&value).ok()),
        closed_by: parity_metadata
            .get("closed_by")
            .filter(|value| !value.is_null())
            .cloned(),
        merged_at: row.get(37)?,
        closed_at: row.get(38)?,
        prepared_at: parity_metadata
            .get("prepared_at")
            .and_then(Value::as_str)
            .map(str::to_owned),
        merge_after: row.get(39)?,
        merge_time: row.get(40)?,
        changes_count: row.get(41)?,
        task_completion_status: parity_metadata
            .get("task_completion_status")
            .filter(|value| !value.is_null())
            .cloned(),
        time_stats: parity_metadata
            .get("time_stats")
            .filter(|value| !value.is_null())
            .cloned(),
        upvotes: parity_metadata
            .get("upvotes")
            .and_then(Value::as_i64)
            .unwrap_or_default(),
        downvotes: parity_metadata
            .get("downvotes")
            .and_then(Value::as_i64)
            .unwrap_or_default(),
        squash_on_merge: parity_metadata
            .get("squash_on_merge")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        allow_collaboration: parity_metadata
            .get("allow_collaboration")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        rebase_in_progress: parity_metadata
            .get("rebase_in_progress")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        diverged_commits_count: parity_metadata
            .get("diverged_commits_count")
            .and_then(Value::as_i64),
        merge_error: parity_metadata
            .get("merge_error")
            .and_then(Value::as_str)
            .map(str::to_owned),
        sha: row.get(42)?,
        merge_commit_sha: None,
        squash_commit_sha: None,
        participants: row
            .get::<_, Option<String>>(43)?
            .and_then(|value| serde_json::from_str(&value).ok())
            .unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection(id: &str) -> GitLabConnectionDto {
        GitLabConnectionDto {
            id: id.into(),
            display_name: "Test GitLab".into(),
            base_url: "https://gitlab.example.test".into(),
            api_base_url: "https://gitlab.example.test/api/v4/".into(),
            normalized_origin: "https://gitlab.example.test".into(),
            remote_user_id: None,
            remote_username: None,
            auth_state: "unverified".into(),
            enabled: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
            has_token: false,
        }
    }

    #[test]
    fn sqlite_reopen_preserves_browser_identity_and_viewed_state() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("miaogit.sqlite");
        {
            let db = Database::open(&path).unwrap();
            db.gitlab_connection_upsert(&connection("site")).unwrap();
            db.gitlab_web_panel_url_set("site", "tab", "https://gitlab.example.test/group/project")
                .unwrap();
            db.gitlab_viewed_file_set("site", 1, 2, "version", "src/lib.rs", true)
                .unwrap();
        }
        let db = Database::open(&path).unwrap();
        assert_eq!(
            db.gitlab_connection_get("site").unwrap().base_url,
            "https://gitlab.example.test"
        );
        assert_eq!(
            db.gitlab_web_panel_url("site", "tab").unwrap().as_deref(),
            Some("https://gitlab.example.test/group/project")
        );
        assert_eq!(
            db.gitlab_viewed_file_list("site", 1, 2, "version").unwrap(),
            vec!["src/lib.rs"]
        );
        let names: Vec<String> = db
            .connection
            .lock()
            .prepare("SELECT name FROM sqlite_master WHERE type='table'")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert!(
            names
                .iter()
                .all(|n| n == "app_metadata" || n.starts_with("gitlab_")),
            "{names:?}"
        );
    }

    #[test]
    fn interrupted_comment_is_ambiguous_and_never_automatically_resent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("miaogit.sqlite");
        {
            let db = Database::open(&path).unwrap();
            db.gitlab_outbox_prepare(
                "send-1", "site", 42, 7, None, "Review", None, None, "digest",
            )
            .unwrap();
        }
        let db = Database::open(&path).unwrap();
        let outbox = db.gitlab_outbox_list("site", 42, 7).unwrap();
        assert_eq!(outbox.len(), 1);
        assert_eq!(outbox[0].state, "ambiguous");
        assert!(db
            .gitlab_outbox_prepare("send-2", "site", 42, 7, None, "Review", None, None, "digest")
            .is_err());
        db.gitlab_outbox_reconcile_marker("send-1", "discussion", Some(10))
            .unwrap();
        assert_eq!(
            db.gitlab_outbox_list("site", 42, 7).unwrap()[0].state,
            "synced"
        );
        assert!(db
            .gitlab_outbox_prepare("send-3", "site", 42, 7, None, "Review", None, None, "digest")
            .is_err());
    }

    #[test]
    fn deleting_connection_clears_only_its_saved_review_state() {
        let db = Database::in_memory().unwrap();
        for id in ["a", "b"] {
            db.gitlab_connection_upsert(&connection(id)).unwrap();
            db.gitlab_viewed_file_set(id, 1, 2, "version", "file", true)
                .unwrap();
        }
        db.gitlab_connection_delete("a", None).unwrap();
        assert!(db
            .gitlab_viewed_file_list("a", 1, 2, "version")
            .unwrap()
            .is_empty());
        assert_eq!(
            db.gitlab_viewed_file_list("b", 1, 2, "version").unwrap(),
            vec!["file"]
        );
        assert_eq!(db.gitlab_connection_list().unwrap().len(), 1);
    }

    #[test]
    fn sqlite_preserves_remote_timestamp_strings() {
        let db = Database::in_memory().unwrap();
        db.gitlab_poll_cursor_success("cursor", "2026-11-13T01:02:03.456Z")
            .unwrap();
        assert_eq!(
            db.gitlab_poll_cursor("cursor").unwrap().as_deref(),
            Some("2026-11-13T01:02:03.456Z")
        );
    }
}
