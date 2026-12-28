use super::*;
use crate::forge::types::*;
use serde::{de::DeserializeOwned, Serialize};

pub(super) fn migrate(connection: &mut rusqlite::Connection) -> AppResult<()> {
    let version: i64 = connection.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version >= 2 {
        return Ok(());
    }
    let tx = connection.transaction()?;
    tx.execute_batch(r#"
      CREATE TABLE forge_connections(id TEXT PRIMARY KEY, forge TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE review_cache(connection_id TEXT NOT NULL, repository_id TEXT NOT NULL, number TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(connection_id,repository_id,number));
      CREATE TABLE review_threads(connection_id TEXT NOT NULL, repository_id TEXT NOT NULL, number TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(connection_id,repository_id,number));
      CREATE TABLE review_snapshots(connection_id TEXT NOT NULL, repository_id TEXT NOT NULL, number TEXT NOT NULL, snapshot_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(connection_id,repository_id,number,snapshot_id));
      CREATE TABLE review_outbox(id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, repository_id TEXT NOT NULL, number TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(connection_id,repository_id,number,digest));
      CREATE TABLE review_viewed_files(connection_id TEXT NOT NULL, repository_id TEXT NOT NULL, number TEXT NOT NULL, version TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(connection_id,repository_id,number,version,path));
      CREATE TABLE review_favorites(connection_id TEXT NOT NULL, repository_id TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY(connection_id,repository_id));
      CREATE TABLE review_read_state(connection_id TEXT NOT NULL, repository_id TEXT NOT NULL, number TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(connection_id,repository_id,number));
      CREATE TABLE review_notifications(id TEXT PRIMARY KEY,connection_id TEXT NOT NULL,repository_id TEXT NOT NULL,number TEXT NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,seen INTEGER NOT NULL DEFAULT 0,UNIQUE(connection_id,repository_id,number,fingerprint));
      CREATE TABLE review_http_cache(connection_id TEXT NOT NULL,url TEXT NOT NULL,etag TEXT,payload TEXT NOT NULL,PRIMARY KEY(connection_id,url));
    "#)?;
    let connections = {
        let mut s = tx.prepare(GITLAB_CONNECTION_SELECT)?;
        let rows = s.query_map([], gitlab_connection_from_row)?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for value in connections {
        let item = ForgeConnection {
            connection: value,
            forge: ForgeKind::Gitlab,
            auth_method: "legacy".into(),
            oauth_client_id: None,
            capabilities: Capabilities::gitlab(),
        };
        tx.execute(
            "INSERT INTO forge_connections VALUES (?1,'gitlab',?2)",
            params![item.connection.id, serde_json::to_string(&item)?],
        )?;
    }
    let requests = {
        let mut s = tx.prepare(GITLAB_MR_SELECT)?;
        let rows = s.query_map([], gitlab_mr_from_row)?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for value in requests {
        tx.execute(
            "INSERT INTO review_cache VALUES (?1,?2,?3,?4)",
            params![
                value.connection_id,
                value.project_id,
                value.iid,
                serde_json::to_string(&value)?
            ],
        )?;
    }
    tx.execute_batch(r#"
      INSERT INTO review_snapshots SELECT connection_id,CAST(target_project_id AS TEXT),CAST(merge_request_iid AS TEXT),CAST(version_id AS TEXT),json_object('id',CAST(version_id AS TEXT),'baseCommitSha',base_sha,'startCommitSha',start_sha,'headCommitSha',head_sha,'createdAt',COALESCE(created_at,observed_at),'state',state,'realSize',real_size,'patchIdSha',patch_id_sha,'commitCount',commit_count,'current',json('false')) FROM gitlab_mr_versions;
      INSERT INTO review_viewed_files SELECT connection_id,CAST(target_project_id AS TEXT),CAST(merge_request_iid AS TEXT),version_id,path FROM gitlab_mr_viewed_files WHERE viewed=1;
      INSERT INTO review_read_state SELECT connection_id,CAST(target_project_id AS TEXT),CAST(merge_request_iid AS TEXT),json_object('readAt',read_at,'firstSeenAt',first_seen_at,'lastRemoteUpdatedAt',last_remote_updated_at) FROM gitlab_mr_read_state;
      INSERT INTO review_favorites SELECT connection_id,CAST(remote_scope_id AS TEXT),COALESCE(scope_label,'') FROM gitlab_watch_rules WHERE scope_kind='project' AND enabled=1;
      INSERT INTO review_threads SELECT connection_id,CAST(target_project_id AS TEXT),CAST(merge_request_iid AS TEXT),json_group_array(json_object('id',discussion_id,'individualNote',json(CASE WHEN individual_note THEN 'true' ELSE 'false' END),'notes',json(notes_json))) FROM gitlab_discussions WHERE active=1 GROUP BY connection_id,target_project_id,merge_request_iid;
      INSERT INTO review_outbox SELECT id,connection_id,CAST(target_project_id AS TEXT),CAST(merge_request_iid AS TEXT),content_digest,CASE WHEN state='sending' THEN 'ambiguous' ELSE state END,json_object('id',id,'connectionId',connection_id,'projectId',CAST(target_project_id AS TEXT),'mergeRequestIid',CAST(merge_request_iid AS TEXT),'parentDiscussionId',parent_discussion_id,'body',body_markdown,'position',json(position_json),'state',CASE WHEN state='sending' THEN 'ambiguous' ELSE state END,'attemptCount',attempt_count,'remoteDiscussionId',remote_discussion_id,'remoteNoteId',CAST(remote_note_id AS TEXT),'lastErrorCode',last_error_code,'createdAt',created_at,'updatedAt',updated_at) FROM gitlab_comment_outbox;
      INSERT INTO review_notifications SELECT id,connection_id,CAST(target_project_id AS TEXT),CAST(merge_request_iid AS TEXT),event_fingerprint,json_object('eventKind',event_kind,'createdAt',remote_created_at),seen_at IS NOT NULL FROM gitlab_notifications;
    "#)?;
    tx.pragma_update(None, "user_version", 2)?;
    tx.commit()?;
    Ok(())
}
impl Database {
    pub fn browser_connection(&self, id: &str) -> AppResult<Connection> {
        match self.forge_connection(id) {
            Ok(value) => Ok(value.connection),
            Err(AppError::NotFound(_)) => self.gitlab_connection_get(id),
            Err(error) => Err(error),
        }
    }

    pub fn forge_connections(&self) -> AppResult<Vec<ForgeConnection>> {
        let c = self.connection.lock();
        let mut s = c.prepare("SELECT payload FROM forge_connections ORDER BY rowid")?;
        let rows = s.query_map([], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }
    pub fn forge_connection(&self, id: &str) -> AppResult<ForgeConnection> {
        let text = self
            .connection
            .lock()
            .query_row(
                "SELECT payload FROM forge_connections WHERE id=?1",
                [id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("Connection".into()))?;
        Ok(serde_json::from_str(&text)?)
    }
    pub fn forge_connection_save(&self, value: &ForgeConnection) -> AppResult<()> {
        self.connection.lock().execute("INSERT INTO forge_connections VALUES (?1,?2,?3) ON CONFLICT(id) DO UPDATE SET forge=excluded.forge,payload=excluded.payload",params![value.connection.id,value.forge.as_str(),serde_json::to_string(value)?])?;
        Ok(())
    }
    pub fn forge_connection_delete(&self, id: &str) -> AppResult<()> {
        let mut c = self.connection.lock();
        let tx = c.transaction()?;
        for table in [
            "review_cache",
            "review_threads",
            "review_snapshots",
            "review_outbox",
            "review_viewed_files",
            "review_favorites",
            "review_read_state",
            "review_notifications",
            "review_http_cache",
        ] {
            tx.execute(&format!("DELETE FROM {table} WHERE connection_id=?1"), [id])?;
        }
        tx.execute("DELETE FROM forge_connections WHERE id=?1", [id])?;
        tx.execute(
            "DELETE FROM app_metadata WHERE key=?1 OR substr(key,1,length(?2))=?2",
            params![
                format!("gitlab_web_panel_url:{id}"),
                format!("gitlab_web_panel_url:{id}:")
            ],
        )?;
        tx.commit()?;
        Ok(())
    }
    pub fn review_cache_put(&self, value: &ReviewRequest) -> AppResult<()> {
        self.connection.lock().execute("INSERT INTO review_cache VALUES (?1,?2,?3,?4) ON CONFLICT(connection_id,repository_id,number) DO UPDATE SET payload=excluded.payload",params![value.connection_id,value.project_id,value.iid,serde_json::to_string(value)?])?;
        Ok(())
    }
    pub fn review_repository_web_url(&self, id: &str, repo: &str) -> AppResult<Option<String>> {
        Ok(self.connection.lock().query_row("SELECT json_extract(payload,'$.webUrl') FROM review_cache WHERE connection_id=?1 AND repository_id=?2 LIMIT 1",params![id,repo],|r|r.get(0)).optional()?)
    }
    pub fn review_cached(&self, id: &str) -> AppResult<Vec<ReviewRequest>> {
        let c = self.connection.lock();
        let mut s=c.prepare("SELECT payload FROM review_cache WHERE connection_id=?1 ORDER BY json_extract(payload,'$.updatedAt') DESC")?;
        let rows = s.query_map([id], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }
    pub fn review_data_put<T: Serialize>(
        &self,
        table: &str,
        id: &str,
        repo: &str,
        number: &str,
        value: &T,
    ) -> AppResult<()> {
        if !matches!(table, "review_threads" | "review_read_state") {
            return Err(AppError::Security("Invalid cache table".into()));
        }
        self.connection.lock().execute(&format!("INSERT INTO {table} VALUES (?1,?2,?3,?4) ON CONFLICT(connection_id,repository_id,number) DO UPDATE SET payload=excluded.payload"),params![id,repo,number,serde_json::to_string(value)?])?;
        Ok(())
    }
    pub fn review_data<T: DeserializeOwned>(
        &self,
        table: &str,
        id: &str,
        repo: &str,
        number: &str,
    ) -> AppResult<Option<T>> {
        if !matches!(table, "review_threads" | "review_read_state") {
            return Err(AppError::Security("Invalid cache table".into()));
        }
        let value=self.connection.lock().query_row(&format!("SELECT payload FROM {table} WHERE connection_id=?1 AND repository_id=?2 AND number=?3"),params![id,repo,number],|r|r.get::<_,String>(0)).optional()?;
        value
            .map(|s| serde_json::from_str(&s).map_err(Into::into))
            .transpose()
    }
    pub fn review_viewed(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        version: &str,
    ) -> AppResult<Vec<String>> {
        let c = self.connection.lock();
        let mut s=c.prepare("SELECT path FROM review_viewed_files WHERE connection_id=?1 AND repository_id=?2 AND number=?3 AND version=?4")?;
        let rows = s.query_map(params![id, repo, n, version], |r| r.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn review_viewed_set(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        version: &str,
        path: &str,
        viewed: bool,
    ) -> AppResult<()> {
        if path.is_empty() || version.is_empty() {
            return Err(AppError::InvalidInput(
                "File and version are required".into(),
            ));
        }
        self.connection.lock().execute(if viewed {"INSERT OR IGNORE INTO review_viewed_files VALUES (?1,?2,?3,?4,?5)"}else{"DELETE FROM review_viewed_files WHERE connection_id=?1 AND repository_id=?2 AND number=?3 AND version=?4 AND path=?5"},params![id,repo,n,version,path])?;
        Ok(())
    }
    pub(crate) fn review_viewed_for_files(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        files: &[ReviewFileIdentity],
    ) -> AppResult<Vec<String>> {
        let c = self.connection.lock();
        let mut s = c.prepare("SELECT version,path FROM review_viewed_files WHERE connection_id=?1 AND repository_id=?2 AND number=?3")?;
        let rows = s.query_map(params![id, repo, n], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let viewed = rows.collect::<Result<std::collections::HashSet<(String, String)>, _>>()?;
        Ok(files
            .iter()
            .filter(|file| viewed.contains(&(file.key.clone(), file.path.clone())))
            .map(|file| file.path.clone())
            .collect())
    }
    pub fn review_favorites(&self, id: &str) -> AppResult<Vec<(String, String)>> {
        let c = self.connection.lock();
        let mut s =
            c.prepare("SELECT repository_id,label FROM review_favorites WHERE connection_id=?1")?;
        let rows = s.query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn review_favorite_set(
        &self,
        id: &str,
        repo: &str,
        label: &str,
        enabled: bool,
    ) -> AppResult<()> {
        if enabled {
            self.connection.lock().execute("INSERT INTO review_favorites VALUES (?1,?2,?3) ON CONFLICT(connection_id,repository_id) DO UPDATE SET label=excluded.label",params![id,repo,label])?;
        } else {
            self.connection.lock().execute(
                "DELETE FROM review_favorites WHERE connection_id=?1 AND repository_id=?2",
                params![id, repo],
            )?;
        }
        Ok(())
    }
    pub fn review_http_get(
        &self,
        id: &str,
        url: &str,
    ) -> AppResult<Option<(Option<String>, Value)>> {
        let value = self
            .connection
            .lock()
            .query_row(
                "SELECT etag,payload FROM review_http_cache WHERE connection_id=?1 AND url=?2",
                params![id, url],
                |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        value
            .map(|(e, s)| Ok((e, serde_json::from_str(&s)?)))
            .transpose()
    }
    pub fn review_http_clear(&self, id: &str) -> AppResult<()> {
        self.connection
            .lock()
            .execute("DELETE FROM review_http_cache WHERE connection_id=?1", [id])?;
        Ok(())
    }
    pub fn review_http_put(
        &self,
        id: &str,
        url: &str,
        etag: Option<&str>,
        value: &Value,
    ) -> AppResult<()> {
        self.connection.lock().execute("INSERT INTO review_http_cache VALUES (?1,?2,?3,?4) ON CONFLICT(connection_id,url) DO UPDATE SET etag=excluded.etag,payload=excluded.payload",params![id,url,etag,serde_json::to_string(value)?])?;
        self.connection.lock().execute("DELETE FROM review_http_cache WHERE rowid IN (SELECT rowid FROM (SELECT rowid,SUM(length(payload)) OVER (ORDER BY rowid DESC) AS bytes FROM review_http_cache WHERE connection_id=?1) WHERE bytes>67108864)",[id])?;
        Ok(())
    }
    pub fn review_outbox_import(&self, item: &ReviewOutboxItem) -> AppResult<()> {
        self.connection.lock().execute("INSERT INTO review_outbox VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(id) DO UPDATE SET state=excluded.state,payload=excluded.payload",params![item.id,item.connection_id,item.project_id,item.merge_request_iid,format!("legacy:{}",item.id),item.state,serde_json::to_string(item)?])?;
        Ok(())
    }
    pub fn review_outbox_start(&self, item: &ReviewOutboxItem, digest: &str) -> AppResult<()> {
        let mut c = self.connection.lock();
        let tx = c.transaction()?;
        let previous:Option<String>=tx.query_row("SELECT state FROM review_outbox WHERE connection_id=?1 AND repository_id=?2 AND number=?3 AND digest=?4",params![item.connection_id,item.project_id,item.merge_request_iid,digest],|r|r.get(0)).optional()?;
        if previous.is_some() {
            return Err(AppError::InvalidInput("This comment is already queued or may have been sent; refresh discussions before retrying".into()));
        }
        tx.execute(
            "INSERT INTO review_outbox VALUES (?1,?2,?3,?4,?5,'sending',?6)",
            params![
                item.id,
                item.connection_id,
                item.project_id,
                item.merge_request_iid,
                digest,
                serde_json::to_string(item)?
            ],
        )?;
        tx.commit()?;
        Ok(())
    }
    pub fn review_outbox_finish(&self, item: &ReviewOutboxItem) -> AppResult<()> {
        self.connection.lock().execute(
            "UPDATE review_outbox SET state=?2,payload=?3 WHERE id=?1",
            params![item.id, item.state, serde_json::to_string(item)?],
        )?;
        Ok(())
    }
    pub fn review_outbox_release(&self, id: &str) -> AppResult<()> {
        self.connection.lock().execute(
            "DELETE FROM review_outbox WHERE id=?1 AND state='sending'",
            [id],
        )?;
        Ok(())
    }
    pub fn review_outbox(&self, id: &str, repo: &str, n: &str) -> AppResult<Vec<ReviewOutboxItem>> {
        let c = self.connection.lock();
        let mut s=c.prepare("SELECT payload FROM review_outbox WHERE connection_id=?1 AND repository_id=?2 AND number=?3 ORDER BY rowid DESC")?;
        let rows = s.query_map(params![id, repo, n], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }
    pub fn review_snapshot_put(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        key: &str,
        value: &ReviewDiffVersionSummary,
    ) -> AppResult<()> {
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        if value.current {
            tx.execute("UPDATE review_snapshots SET payload=json_set(payload,'$.current',json('false')) WHERE connection_id=?1 AND repository_id=?2 AND number=?3",params![id,repo,n])?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO review_snapshots VALUES (?1,?2,?3,?4,?5)",
            params![id, repo, n, key, serde_json::to_string(value)?],
        )?;
        if value.current {
            tx.execute("UPDATE review_snapshots SET payload=json_set(payload,'$.current',json('true')) WHERE connection_id=?1 AND repository_id=?2 AND number=?3 AND snapshot_id=?4",params![id,repo,n,key])?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn review_snapshots_put_batch(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        values: &[ReviewDiffVersionSummary],
    ) -> AppResult<()> {
        if values.is_empty() {
            return Ok(());
        }
        let mut connection = self.connection.lock();
        let tx = connection.transaction()?;
        let current_key = values
            .iter()
            .rev()
            .find(|value| value.current)
            .map(|value| value.id.as_str());
        if current_key.is_some() {
            tx.execute(
                "UPDATE review_snapshots SET payload=json_set(payload,'$.current',json('false')) WHERE connection_id=?1 AND repository_id=?2 AND number=?3",
                params![id, repo, n],
            )?;
        }
        {
            let mut insert = tx
                .prepare_cached("INSERT OR IGNORE INTO review_snapshots VALUES (?1,?2,?3,?4,?5)")?;
            for value in values {
                let mut stored = value.clone();
                stored.current = current_key == Some(value.id.as_str());
                insert.execute(params![
                    id,
                    repo,
                    n,
                    value.id,
                    serde_json::to_string(&stored)?
                ])?;
            }
        }
        if let Some(key) = current_key {
            tx.execute(
                "UPDATE review_snapshots SET payload=json_set(payload,'$.current',json('true')) WHERE connection_id=?1 AND repository_id=?2 AND number=?3 AND snapshot_id=?4",
                params![id, repo, n, key],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn review_snapshots(
        &self,
        id: &str,
        repo: &str,
        n: &str,
    ) -> AppResult<Vec<ReviewDiffVersionSummary>> {
        let c = self.connection.lock();
        let mut s=c.prepare("SELECT payload FROM review_snapshots WHERE connection_id=?1 AND repository_id=?2 AND number=?3 ORDER BY rowid DESC")?;
        let rows = s.query_map(params![id, repo, n], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }
}
#[cfg(test)]
#[path = "../test/db/forge.rs"]
mod tests;
impl Database {
    pub fn review_notification_baseline(&self, id: &str) -> AppResult<bool> {
        Ok(self
            .connection
            .lock()
            .query_row(
                "SELECT value FROM app_metadata WHERE key=?1",
                [format!("notification-baseline:{id}")],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .is_some())
    }
    pub fn review_notification_baseline_set(&self, id: &str) -> AppResult<()> {
        self.connection.lock().execute(
            "INSERT OR IGNORE INTO app_metadata(key,value) VALUES (?1,'1')",
            [format!("notification-baseline:{id}")],
        )?;
        Ok(())
    }
    pub fn review_notification(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        fingerprint: &str,
        value: &Value,
        seen: bool,
    ) -> AppResult<bool> {
        Ok(self.connection.lock().execute(
            "INSERT OR IGNORE INTO review_notifications VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![
                Uuid::now_v7().to_string(),
                id,
                repo,
                n,
                fingerprint,
                serde_json::to_string(value)?,
                seen
            ],
        )? > 0)
    }
    pub fn review_unread_count(&self) -> AppResult<i64> {
        Ok(self.connection.lock().query_row("SELECT COUNT(*) FROM review_notifications n JOIN forge_connections c ON c.id=n.connection_id WHERE c.forge='github' AND n.seen=0",[],|r|r.get(0))?)
    }
    pub fn review_mark_read(&self) -> AppResult<()> {
        self.connection
            .lock()
            .execute("UPDATE review_notifications SET seen=1 WHERE seen=0", [])?;
        Ok(())
    }
    pub fn review_mark_request_read(&self, id: &str, repo: &str, n: &str) -> AppResult<()> {
        self.connection.lock().execute("UPDATE review_notifications SET seen=1 WHERE connection_id=?1 AND repository_id=?2 AND number=?3",params![id,repo,n])?;
        Ok(())
    }
}
