use super::{oauth::OAuthManager, types::*};
use crate::{
    db::Database,
    error::{AppError, AppResult},
    git::{validate_sha, FetchSpec},
    models::*,
};
use futures_util::StreamExt;
use parking_lot::Mutex;
use reqwest::{header::HeaderMap, Client, Method, StatusCode};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};
use url::Url;
use uuid::Uuid;

#[derive(Clone)]
pub struct GitHub {
    pub(crate) db: Database,
    oauth: Arc<OAuthManager>,
    client: Client,
    api: Url,
    graphql: Url,
    limits: Arc<Mutex<HashMap<String, Instant>>>,
    api_requests: Arc<tokio::sync::Semaphore>,
    lfs_requests: Arc<tokio::sync::Semaphore>,
}

#[derive(Clone, Copy)]
struct SearchOrder {
    field: &'static str,
    ascending: bool,
}

enum SentComment {
    Thread(ReviewThread),
    InlineNote(String),
}

fn list_status(item: &ReviewRequest) -> ReviewMergeRequestListStatus {
    match item.state.as_str() {
        "merged" => ReviewMergeRequestListStatus::Merged,
        "closed" => ReviewMergeRequestListStatus::Closed,
        _ if item.draft => ReviewMergeRequestListStatus::Draft,
        _ => ReviewMergeRequestListStatus::Opened,
    }
}

impl SearchOrder {
    fn from_query(query: &ReviewMergeRequestQuery) -> Option<Self> {
        let field = match query.order_by.as_deref() {
            Some("title") => return None,
            Some("created_at") => "created",
            _ => "updated",
        };
        Some(Self {
            field,
            ascending: query.sort.as_deref() == Some("asc"),
        })
    }

    fn search_key<'a>(self, item: &'a Value) -> &'a str {
        match self.field {
            "created" => item["created_at"].as_str(),
            _ => item["updated_at"].as_str(),
        }
        .unwrap_or_default()
    }

    fn compare(self, a: &ReviewRequest, b: &ReviewRequest) -> std::cmp::Ordering {
        let order = if self.field == "created" {
            a.created_at.cmp(&b.created_at)
        } else {
            a.updated_at.cmp(&b.updated_at)
        };
        if self.ascending {
            order
        } else {
            order.reverse()
        }
    }
}

impl GitHub {
    pub fn new(db: Database, oauth: Arc<OAuthManager>) -> AppResult<Self> {
        Ok(Self {
            db,
            oauth,
            client: Client::builder()
                .user_agent("MiaoGit/0.1")
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(45))
                .build()?,
            api: Url::parse("https://api.github.com/")?,
            graphql: Url::parse("https://api.github.com/graphql")?,
            limits: Default::default(),
            api_requests: Arc::new(tokio::sync::Semaphore::new(1)),
            lfs_requests: Arc::new(tokio::sync::Semaphore::new(6)),
        })
    }
    pub async fn request(
        &self,
        id: &str,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> AppResult<Value> {
        if path.starts_with('/') || path.contains("://") {
            return Err(AppError::Security("Invalid GitHub API path".into()));
        }
        let url = self.api.join(path)?;
        if url.origin() != self.api.origin() {
            return Err(AppError::Security("GitHub API origin mismatch".into()));
        }
        self.request_url(id, method, url, body).await
    }
    async fn request_url(
        &self,
        id: &str,
        method: Method,
        url: Url,
        body: Option<Value>,
    ) -> AppResult<Value> {
        self.check_rate_limit(id)?;
        let _permit = self
            .api_requests
            .acquire()
            .await
            .map_err(|_| AppError::Runtime("Request queue unavailable".into()))?;
        self.check_rate_limit(id)?;
        let token = self.oauth.token(id).await?;
        let cache = if method == Method::GET {
            self.db.review_http_get(id, url.as_str())?
        } else {
            None
        };
        let mut request = self
            .client
            .request(method.clone(), url.clone())
            .bearer_auth(token.as_str())
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2026-03-10");
        if let Some((Some(etag), _)) = cache.as_ref() {
            request = request.header("If-None-Match", etag);
        }
        let is_mutation = method != Method::GET
            && !body
                .as_ref()
                .and_then(|v| v["query"].as_str())
                .is_some_and(|q| q.trim_start().starts_with("query"));
        let is_graphql = url == self.graphql;
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await?;
        let status = response.status();
        if status == StatusCode::NOT_MODIFIED {
            return cache
                .map(|(_, v)| v)
                .ok_or_else(|| AppError::Runtime("Missing conditional request cache".into()));
        }
        let headers = response.headers().clone();
        let limited_status = status == StatusCode::TOO_MANY_REQUESTS
            || (status == StatusCode::FORBIDDEN
                && (headers.contains_key("retry-after")
                    || headers
                        .get("x-ratelimit-remaining")
                        .is_some_and(|v| v == "0")));
        if limited_status && !is_graphql {
            return Err(self.record_rate_limit(id, &headers, true));
        }
        if status == StatusCode::UNAUTHORIZED {
            return Err(AppError::InvalidInput(
                "GitHub authorization expired or was revoked; sign in again".into(),
            ));
        }
        let value = match read_api_json(response).await {
            Ok(value) => value,
            Err(_) if limited_status => return Err(self.record_rate_limit(id, &headers, false)),
            Err(error) => return Err(error),
        };
        let graphql_errors = is_graphql.then(|| value["errors"].as_array()).flatten();
        if limited_status
            || (status == StatusCode::FORBIDDEN && rate_limit_message(&value))
            || graphql_errors.is_some_and(|errors| errors.iter().any(graphql_rate_limit))
        {
            // GraphQL can return errors after executing a mutation.
            let rejected = !is_graphql
                || (value["data"].is_null()
                    && graphql_errors.is_none_or(|errors| {
                        errors
                            .iter()
                            .all(|error| graphql_rate_limit(error) && error["path"].is_null())
                    }));
            let error = self.record_rate_limit(id, &headers, rejected);
            if is_mutation && !rejected {
                self.db.review_http_clear(id)?;
            }
            return Err(error);
        }
        if !status.is_success() {
            let detail = value["message"]
                .as_str()
                .unwrap_or("Request rejected")
                .replace(token.as_str(), "[redacted]");
            return Err(AppError::InvalidInput(format!(
                "GitHub {status}: {}",
                detail.chars().take(1000).collect::<String>()
            )));
        }
        if method == Method::GET {
            self.db.review_http_put(
                id,
                url.as_str(),
                headers.get("etag").and_then(|v| v.to_str().ok()),
                &value,
            )?;
        } else if is_mutation {
            self.db.review_http_clear(id)?;
        }
        Ok(value)
    }
    fn check_rate_limit(&self, id: &str) -> AppResult<()> {
        if let Some(wait) = self
            .limits
            .lock()
            .get(id)
            .and_then(|deadline| deadline.checked_duration_since(Instant::now()))
        {
            return Err(rate_limit_error(wait, true));
        }
        Ok(())
    }
    fn record_rate_limit(&self, id: &str, headers: &HeaderMap, request_rejected: bool) -> AppError {
        let retry_after = headers
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u64>().ok());
        let reset_after = headers
            .get("x-ratelimit-remaining")
            .filter(|value| *value == "0")
            .and_then(|_| headers.get("x-ratelimit-reset"))
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<i64>().ok())
            .map(|reset| reset.saturating_sub(chrono::Utc::now().timestamp()).max(1) as u64);
        let now = Instant::now();
        let wait = Duration::from_secs(retry_after.or(reset_after).unwrap_or(60).max(1));
        let deadline = now
            .checked_add(wait)
            .unwrap_or_else(|| now + Duration::from_secs(60));
        self.limits.lock().insert(id.into(), deadline);
        rate_limit_error(deadline - now, request_rejected)
    }
    async fn graphql(&self, id: &str, query: &str, variables: Value) -> AppResult<Value> {
        let value = self
            .request_url(
                id,
                Method::POST,
                self.graphql.clone(),
                Some(json!({"query":query,"variables":variables})),
            )
            .await?;
        if value.get("errors").is_some() {
            return Err(AppError::InvalidInput(
                "GitHub rejected the GraphQL operation; check account and repository permissions"
                    .into(),
            ));
        }
        Ok(value["data"].clone())
    }
    pub async fn user(&self, id: &str) -> AppResult<Value> {
        self.request(id, Method::GET, "user", None).await
    }
    pub(crate) async fn lfs_image(
        &self,
        id: &str,
        repo: &str,
        pointer: &crate::review::image::LfsPointer,
    ) -> AppResult<Vec<u8>> {
        use crate::review::image::read_body;
        validate_repo(repo)?;
        let _permit = self
            .lfs_requests
            .acquire()
            .await
            .map_err(|_| AppError::Runtime("Image request queue unavailable".into()))?;
        let token = self.oauth.token(id).await?;
        let response = self.client
            .post(format!("https://github.com/{repo}.git/info/lfs/objects/batch"))
            .basic_auth("x-access-token", Some(token.as_str()))
            .header("Accept", "application/vnd.git-lfs+json")
            .json(&json!({"operation":"download","transfers":["basic"],"objects":[{"oid":pointer.oid,"size":pointer.size}]}))
            .header("Content-Type", "application/vnd.git-lfs+json")
            .send().await.map_err(|_| AppError::Runtime("GitHub LFS request failed".into()))?;
        let body = read_body(response, 64 * 1024).await?;
        let batch: Value = serde_json::from_slice(&body)
            .map_err(|_| AppError::Runtime("Invalid GitHub LFS response".into()))?;
        let object = batch["objects"]
            .as_array()
            .and_then(|v| {
                v.iter().find(|v| {
                    v["oid"].as_str() == Some(&pointer.oid)
                        && v["size"].as_u64() == Some(pointer.size)
                })
            })
            .ok_or_else(|| {
                AppError::Runtime("GitHub did not provide the requested LFS image".into())
            })?;
        let action = &object["actions"]["download"];
        let mut url = action["href"]
            .as_str()
            .and_then(|v| Url::parse(v).ok())
            .ok_or_else(|| AppError::Runtime("GitHub LFS image is unavailable".into()))?;
        let mut headers = reqwest::header::HeaderMap::new();
        if let Some(values) = action["header"].as_object() {
            for (name, value) in values {
                // Only the LFS service's scoped download authorization is accepted.
                if !name.eq_ignore_ascii_case("authorization") {
                    continue;
                }
                let value = value
                    .as_str()
                    .and_then(|v| reqwest::header::HeaderValue::from_str(v).ok())
                    .ok_or_else(|| {
                        AppError::Runtime("Invalid GitHub LFS download authorization".into())
                    })?;
                headers.insert(reqwest::header::AUTHORIZATION, value);
            }
        }
        for _ in 0..=3 {
            validate_lfs_download(&url)?;
            let response = self
                .client
                .get(url.clone())
                .headers(headers.clone())
                .send()
                .await
                .map_err(|_| AppError::Runtime("GitHub LFS image download failed".into()))?;
            if response.status().is_redirection() {
                let location = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| url.join(v).ok())
                    .ok_or_else(|| AppError::Runtime("Invalid GitHub LFS redirect".into()))?;
                if location.origin() != url.origin() {
                    headers.clear();
                }
                url = location;
                continue;
            }
            let bytes = read_body(response, pointer.size as usize).await?;
            pointer.verify(&bytes)?;
            return Ok(bytes);
        }
        Err(AppError::Runtime("Too many GitHub LFS redirects".into()))
    }
    pub async fn repository(&self, id: &str, repo: &str) -> AppResult<RepositoryRef> {
        validate_repo(repo)?;
        let value = self
            .request(id, Method::GET, &format!("repos/{repo}"), None)
            .await?;
        Ok(RepositoryRef {
            connection_id: id.into(),
            id: repo.into(),
            full_name: string(&value, "full_name"),
            web_url: string(&value, "html_url"),
            clone_url: string(&value, "clone_url"),
            default_branch: string(&value, "default_branch"),
            can_push: value["permissions"]["push"].as_bool().unwrap_or(false),
            merge_methods: [
                ("allow_merge_commit", "merge"),
                ("allow_squash_merge", "squash"),
                ("allow_rebase_merge", "rebase"),
            ]
            .into_iter()
            .filter(|(key, _)| value[*key].as_bool().unwrap_or(false))
            .map(|(_, name)| name.to_owned())
            .collect(),
        })
    }
    pub async fn get(&self, id: &str, repo: &str, n: &str) -> AppResult<ReviewRequest> {
        validate_repo(repo)?;
        number(n)?;
        let value = self
            .request(id, Method::GET, &format!("repos/{repo}/pulls/{n}"), None)
            .await?;
        let mut request = map_request(id, repo, &value)?;
        request.watched = self.db.review_favorites(id)?.iter().any(|v| v.0 == repo);
        let old = self
            .db
            .review_cached(id)?
            .into_iter()
            .find(|v| v.project_id == repo && v.iid == n);
        request.unread = old
            .as_ref()
            .is_some_and(|v| v.updated_at != request.updated_at);
        self.db.review_cache_put(&request)?;
        Ok(request)
    }
    pub async fn list(
        &self,
        id: &str,
        query: ReviewMergeRequestQuery,
    ) -> AppResult<ReviewMergeRequestPage> {
        let connection = self.db.forge_connection(id)?;
        let username = connection
            .connection
            .remote_username
            .ok_or_else(|| AppError::InvalidInput("Sign in to GitHub".into()))?;
        let mut base = String::from("is:pr ");
        let default_state = if query.statuses.is_some() {
            "all"
        } else {
            "opened"
        };
        base.push_str(match query.state.as_deref().unwrap_or(default_state) {
            "opened" => "is:open ",
            "closed" => "is:closed is:unmerged ",
            "merged" => "is:merged ",
            _ => "",
        });
        if let Some(draft) = query.draft {
            base.push_str(if draft { "draft:true " } else { "draft:false " });
        }
        if let Some(search) = query.search.as_deref().filter(|s| !s.trim().is_empty()) {
            if search.starts_with("https://github.com/") {
                let (repo, n) = parse_review_url(search)?;
                return Ok(ReviewMergeRequestPage {
                    items: vec![self.get(id, &repo, &n).await?],
                    page_info: ReviewPageInfo {
                        page: 1,
                        per_page: 1,
                        total: Some(1),
                        total_pages: Some(1),
                        ..Default::default()
                    },
                    freshness: "live".into(),
                    synced_at: now(),
                });
            }
            base.push_str(search);
            base.push(' ');
        }
        for (key, value) in [
            ("author", query.author_username.as_deref()),
            ("assignee", query.assignee_username.as_deref()),
            ("review-requested", query.reviewer_username.as_deref()),
            ("base", query.target_branch.as_deref()),
            ("head", query.source_branch.as_deref()),
            ("milestone", query.milestone.as_deref()),
        ] {
            if let Some(v) = value {
                base.push_str(&format!("{key}:{} ", search_literal(v)));
            }
        }
        for label in query.labels.as_deref().unwrap_or_default() {
            base.push_str(&format!("label:{} ", search_literal(label)));
        }
        let default_scope = "all".to_owned();
        let scopes = query.scopes.as_deref().unwrap_or_else(|| {
            std::slice::from_ref(query.scope.as_ref().unwrap_or(&default_scope))
        });
        let all = scopes.contains(&default_scope);
        let mut searches = Vec::new();
        for (scope, qualifier) in [
            ("created_by_me", "author"),
            ("assigned_to_me", "assignee"),
            ("reviews_for_me", "review-requested"),
        ] {
            if all || scopes.iter().any(|selected| selected == scope) {
                searches.push(format!("{base}{qualifier}:{username}"));
            }
        }
        if all {
            for (repo, _) in self.db.review_favorites(id)? {
                validate_repo(&repo)?;
                searches.push(format!("{base}repo:{repo}"));
            }
        } else if searches.is_empty() && query.scopes.is_none() {
            searches.push(base);
        }
        let per = query.per_page.unwrap_or(50).clamp(1, 100);
        let page = query.page.unwrap_or(1).max(1);
        let offset = (page as usize - 1).saturating_mul(per as usize);
        let page_end = offset.saturating_add(per as usize);
        let order = SearchOrder::from_query(&query);
        let prefix = order.map(|order| (order, page_end.saturating_add(1)));
        let mut items = HashMap::new();
        let mut complete = true;
        if query.statuses.as_ref().is_some_and(Vec::is_empty) {
            searches.clear();
        }
        for search in searches {
            let (matches, exhausted) = self.search_prefix(id, &search, &query, prefix).await?;
            complete &= exhausted;
            for item in matches {
                items.insert((item.project_id.clone(), item.iid.clone()), item);
            }
        }
        let mut items: Vec<_> = items.into_values().collect();
        items.sort_by(|a, b| {
            order
                .map_or_else(|| a.title.cmp(&b.title), |order| order.compare(a, b))
                .then_with(|| (&a.project_id, &a.iid).cmp(&(&b.project_id, &b.iid)))
        });
        let total = items.len();
        let selected = items
            .into_iter()
            .skip(offset)
            .take(per as usize)
            .collect::<Vec<_>>();
        for item in &selected {
            self.db.review_cache_put(item)?;
        }
        Ok(ReviewMergeRequestPage {
            items: selected,
            page_info: ReviewPageInfo {
                page,
                per_page: per,
                total: complete.then_some(total as u64),
                total_pages: complete.then_some((total as u64).div_ceil(per as u64) as u32),
                next_page: (page_end < total).then(|| page.saturating_add(1)),
                previous_page: (page > 1).then_some(page - 1),
            },
            freshness: "live".into(),
            synced_at: now(),
        })
    }
    async fn search_prefix(
        &self,
        id: &str,
        query: &str,
        filter: &ReviewMergeRequestQuery,
        prefix: Option<(SearchOrder, usize)>,
    ) -> AppResult<(Vec<ReviewRequest>, bool)> {
        let begin = filter
            .updated_after
            .as_deref()
            .and_then(parse_time)
            .unwrap_or(1199145600);
        let end = filter
            .updated_before
            .as_deref()
            .and_then(parse_time)
            .unwrap_or_else(|| chrono::Utc::now().timestamp() / 60 * 60 + 59);
        let order = prefix.map(|(order, _)| order).unwrap_or(SearchOrder {
            field: "updated",
            ascending: false,
        });
        let updated = format!("{query} updated:{}..{}", timestamp(begin), timestamp(end));
        let (mut windows, query) = if order.field == "created" {
            // Created timestamps cannot follow their corresponding updates.
            (vec![(0, end)], updated.as_str())
        } else {
            (vec![(begin, end)], query)
        };
        let mut items = Vec::new();
        let mut seen = HashSet::new();
        let mut cutoff = None;
        let mut visited = 0;
        while let Some((begin, end)) = windows.pop() {
            if cutoff.is_some() {
                // The next window cannot contain ties at the cutoff timestamp.
                return Ok((items, false));
            }
            visited += 1;
            if visited > 128 {
                return Err(AppError::Runtime("Narrow the PR search date range".into()));
            }
            let range = format!(
                "{query} {}:{}..{}",
                order.field,
                timestamp(begin),
                timestamp(end)
            );
            let path = {
                let mut params = url::form_urlencoded::Serializer::new(String::new());
                params
                    .append_pair("q", &range)
                    .append_pair("per_page", "100")
                    .append_pair("sort", order.field)
                    .append_pair("order", if order.ascending { "asc" } else { "desc" });
                format!("search/issues?{}", params.finish())
            };
            let first = self.request(id, Method::GET, &path, None).await?;
            let count = first["total_count"].as_u64().unwrap_or_default();
            let window_start = items.len();
            let first_page_len = search_items(&first)?.len();
            let can_read_prefix = prefix.is_some_and(|(_, limit)| {
                limit.saturating_sub(window_start) < 1000 && first_page_len == 100
            });
            // Try the first 1,000 matches before splitting a capped range.
            if count <= 1000 || can_read_prefix {
                let mut response = first;
                for page in 1..=count.min(1000).div_ceil(100).max(1) {
                    if page > 1 {
                        response = self
                            .request(id, Method::GET, &format!("{path}&page={page}"), None)
                            .await?;
                    }
                    for value in search_items(&response)? {
                        let sort_key = order.search_key(value);
                        if cutoff.as_deref().is_some_and(|key| key != sort_key) {
                            return Ok((items, false));
                        }
                        let item = map_search_request(id, value)?;
                        if filter
                            .statuses
                            .as_ref()
                            .is_some_and(|statuses| !statuses.contains(&list_status(&item)))
                        {
                            continue;
                        }
                        if seen.insert((item.project_id.clone(), item.iid.clone())) {
                            items.push(item);
                            if prefix.is_some_and(|(_, limit)| items.len() == limit) {
                                cutoff = Some(sort_key.to_owned());
                            }
                        }
                    }
                }
            }
            if count > 1000 {
                if end - begin < 2 {
                    return Err(AppError::Runtime(
                        "Too many results in one search interval; select a repository".into(),
                    ));
                }
                // The cap fell within the prefix or its ties. Re-read this
                // window as smaller ranges before treating it as complete.
                for item in items.drain(window_start..) {
                    seen.remove(&(item.project_id, item.iid));
                }
                cutoff = None;
                let mid = begin + (end - begin) / 2;
                let (older, newer) = ((begin, mid), (mid + 1, end));
                if order.ascending {
                    windows.extend([newer, older]);
                } else {
                    windows.extend([older, newer]);
                }
            }
        }
        Ok((items, true))
    }
    pub async fn diff_spec(
        &self,
        id: &str,
        repo: &str,
        n: &str,
    ) -> AppResult<(ReviewRequest, FetchSpec)> {
        for attempt in 0..2 {
            let request = self.get(id, repo, n).await?;
            let refs = request
                .diff_refs
                .clone()
                .ok_or_else(|| AppError::Runtime("GitHub PR refs are unavailable".into()))?;
            let comparison = self
                .request(
                    id,
                    Method::GET,
                    &format!(
                        "repos/{repo}/compare/{}...{}?per_page=1",
                        refs.start_sha, refs.head_sha
                    ),
                    None,
                )
                .await?;
            let merge = string(&comparison["merge_base_commit"], "sha");
            validate_sha(&merge)?;
            let current = self.get(id, repo, n).await?;
            if current
                .diff_refs
                .as_ref()
                .is_some_and(|r| r.head_sha == refs.head_sha && r.start_sha == refs.start_sha)
            {
                let repository = self.repository(id, repo).await?;
                let mut request = request;
                let refs = DiffRefs {
                    base_sha: merge,
                    start_sha: refs.start_sha,
                    head_sha: refs.head_sha,
                };
                request.diff_refs = Some(refs.clone());
                let spec = FetchSpec {
                    repository,
                    target_branch: request.target_branch.clone(),
                    head_ref: format!("refs/pull/{n}/head"),
                    refs,
                };
                return Ok((request, spec));
            }
            if attempt == 1 {
                return Err(AppError::Runtime(
                    "PR changed while preparing its diff; refresh".into(),
                ));
            }
        }
        unreachable!()
    }
    pub async fn commits(&self, id: &str, repo: &str, n: &str) -> AppResult<Vec<ReviewCommit>> {
        validate_repo(repo)?;
        number(n)?;
        let values = self
            .pages(id, &format!("repos/{repo}/pulls/{n}/commits"), None)
            .await?;
        values.iter().map(map_commit).collect()
    }
    pub async fn commit(&self, id: &str, repo: &str, sha: &str) -> AppResult<ReviewCommit> {
        validate_repo(repo)?;
        if !(7..=64).contains(&sha.len()) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(AppError::InvalidInput("Invalid commit".into()));
        }
        map_commit(
            &self
                .request(
                    id,
                    Method::GET,
                    &format!("repos/{repo}/commits/{sha}"),
                    None,
                )
                .await?,
        )
    }
    pub async fn threads(&self, id: &str, repo: &str, n: &str) -> AppResult<Vec<ReviewThread>> {
        let (owner, name) = split_repo(repo)?;
        let n = number(n)?;
        let mut cursor = Value::Null;
        let mut threads = Vec::new();
        loop {
            let value=self.graphql(id,r#"query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$cursor){pageInfo{hasNextPage endCursor} nodes{id isResolved isOutdated viewerCanResolve viewerCanUnresolve path line originalLine startLine originalStartLine diffSide startDiffSide comments(first:100){pageInfo{hasNextPage endCursor} nodes{id databaseId fullDatabaseId body createdAt updatedAt url state author{login avatarUrl url ... on User{databaseId}} commit{oid} originalCommit{oid}}}}}}}}"#,json!({"owner":owner,"name":name,"number":n,"cursor":cursor})).await?;
            let result = &value["repository"]["pullRequest"]["reviewThreads"];
            let nodes = result["nodes"]
                .as_array()
                .ok_or_else(|| AppError::NotFound("GitHub review threads".into()))?;
            for thread in nodes {
                let mut comments = thread["comments"]["nodes"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                let mut page = thread["comments"]["pageInfo"].clone();
                while page["hasNextPage"].as_bool() == Some(true) {
                    let next=self.graphql(id,r#"query($id:ID!,$cursor:String){node(id:$id){... on PullRequestReviewThread{comments(first:100,after:$cursor){pageInfo{hasNextPage endCursor} nodes{id databaseId fullDatabaseId body createdAt updatedAt url state author{login avatarUrl url ... on User{databaseId}} commit{oid} originalCommit{oid}}}}}}"#,json!({"id":thread["id"],"cursor":page["endCursor"]})).await?;
                    let c = &next["node"]["comments"];
                    comments.extend(c["nodes"].as_array().cloned().unwrap_or_default());
                    page = c["pageInfo"].clone();
                }
                let current_head = self
                    .db
                    .review_cached(id)?
                    .into_iter()
                    .find(|r| r.project_id == repo && r.iid == n.to_string())
                    .and_then(|r| r.sha);
                let notes = comments
                    .iter()
                    .map(|comment| {
                        let mut note = normalize_review_comment(thread, comment);
                        if thread["isOutdated"] != true {
                            if let Some(head) = current_head.as_ref() {
                                note["position"]["head_sha"] = json!(head);
                            }
                        }
                        note
                    })
                    .collect();
                threads.push(ReviewThread {
                    id: string(thread, "id"),
                    individual_note: false,
                    notes: Value::Array(notes),
                });
            }
            if result["pageInfo"]["hasNextPage"].as_bool() != Some(true) {
                break;
            }
            let next = result["pageInfo"]["endCursor"].clone();
            if next.is_null() || next == cursor {
                return Err(AppError::Runtime("Invalid GitHub thread cursor".into()));
            }
            cursor = next;
        }
        for comment in self
            .pages(id, &format!("repos/{repo}/issues/{n}/comments"), None)
            .await?
        {
            threads.push(ReviewThread {
                id: format!("issue:{}", string_id(&comment["id"])),
                individual_note: true,
                notes: json!([normalize_issue_comment(&comment)]),
            });
        }
        self.db
            .review_data_put("review_threads", id, repo, &n.to_string(), &threads)?;
        // Reconcile ambiguous submissions from their stable markers before enabling retry.
        for mut item in self.db.review_outbox(id, repo, &n.to_string())? {
            let marker = format!("<!-- miaogit-comment:{} -->", item.id);
            if let Some((thread, note)) = threads.iter().find_map(|t| {
                t.notes
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|note| {
                        note["body"]
                            .as_str()
                            .is_some_and(|body| body.contains(&marker))
                    })
                    .map(|note| (t, note))
            }) {
                item.state = "synced".into();
                item.remote_discussion_id = Some(thread.id.clone());
                item.remote_note_id = Some(string_id(&note["id"]));
                self.db.review_outbox_finish(&item)?;
            }
        }
        Ok(threads)
    }
    pub async fn pending(&self, id: &str, repo: &str, n: &str) -> AppResult<Option<PendingReview>> {
        let user = self.db.forge_connection(id)?.connection.remote_user_id;
        let reviews = self
            .pages(id, &format!("repos/{repo}/pulls/{n}/reviews"), None)
            .await?;
        Ok(reviews
            .into_iter()
            .find(|v| v["state"] == "PENDING" && Some(string_id(&v["user"]["id"])) == user)
            .map(|v| PendingReview {
                id: string_id(&v["id"]),
                commit_sha: string(&v, "commit_id"),
                comment_count: 0,
            }))
    }
    async fn pending_at_head(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        head: &str,
    ) -> AppResult<Option<PendingReview>> {
        let pending = self.pending(id, repo, n).await?;
        if pending
            .as_ref()
            .is_some_and(|value| value.commit_sha != head)
        {
            return Err(AppError::InvalidInput(
                "Pending review belongs to an older commit; inspect or discard it before adding comments"
                    .into(),
            ));
        }
        Ok(pending)
    }
    async fn pending_node(&self, id: &str, repo: &str, n: &str, head: &str) -> AppResult<String> {
        if let Some(pending) = self.pending_at_head(id, repo, n, head).await? {
            let v = self
                .request(
                    id,
                    Method::GET,
                    &format!("repos/{repo}/pulls/{n}/reviews/{}", pending.id),
                    None,
                )
                .await?;
            return Ok(string(&v, "node_id"));
        }
        let result = self
            .request(
                id,
                Method::POST,
                &format!("repos/{repo}/pulls/{n}/reviews"),
                Some(json!({"commit_id":head})),
            )
            .await?;
        Ok(string(&result, "node_id"))
    }
    pub async fn create_comment(&self, mut input: ReviewCommentInput) -> AppResult<ReviewThread> {
        validate_repo(&input.project_id)?;
        number(&input.merge_request_iid)?;
        if input.body.trim().is_empty() {
            return Err(AppError::InvalidInput("Comment cannot be empty".into()));
        }
        let request = self
            .get(
                &input.connection_id,
                &input.project_id,
                &input.merge_request_iid,
            )
            .await?;
        let head = request
            .sha
            .as_deref()
            .ok_or_else(|| AppError::Runtime("PR head is unavailable".into()))?;
        if let Some(position) = input.position.as_ref() {
            if position["head_sha"].as_str() != Some(head) {
                return Err(AppError::InvalidInput(
                    "PR changed; refresh before posting this comment".into(),
                ));
            }
            github_position(position)?;
        }
        if input.draft.unwrap_or(false)
            && !input
                .parent_discussion_id
                .as_deref()
                .is_some_and(|thread| thread.starts_with("issue:"))
        {
            if input.position.is_none() && input.parent_discussion_id.is_none() {
                return Err(AppError::InvalidInput(
                    "Use the review summary to submit a review body".into(),
                ));
            }
            // A known stale pending review has not sent anything. Reject it before
            // allocating an outbox entry so refreshing can preserve an explicit retry.
            self.pending_at_head(
                &input.connection_id,
                &input.project_id,
                &input.merge_request_iid,
                head,
            )
            .await?;
        }
        let stamp = now();
        let mut item = ReviewOutboxItem {
            id: Uuid::now_v7().to_string(),
            connection_id: input.connection_id.clone(),
            project_id: input.project_id.clone(),
            merge_request_iid: input.merge_request_iid.clone(),
            parent_discussion_id: input.parent_discussion_id.clone(),
            body: input.body.clone(),
            position: input.position.clone(),
            state: "sending".into(),
            attempt_count: 0,
            remote_discussion_id: None,
            remote_note_id: None,
            last_error_code: None,
            created_at: stamp.clone(),
            updated_at: stamp,
        };
        let digest = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&json!([
                input.body,
                input.position,
                input.parent_discussion_id,
                input.draft,
                head
            ]))?)
        );
        self.db.review_outbox_start(&item, &digest)?;
        input
            .body
            .push_str(&format!("\n\n<!-- miaogit-comment:{} -->", item.id));
        item.attempt_count = 1;
        let sent = match self.send_comment(&input, head).await {
            Ok(sent) => sent,
            Err(error) => {
                if matches!(
                    error,
                    AppError::GitHubRateLimit {
                        request_rejected: true,
                        ..
                    }
                ) {
                    self.db.review_outbox_release(&item.id)?;
                } else {
                    item.state = "ambiguous".into();
                    item.last_error_code = Some("submission_unknown".into());
                    self.db.review_outbox_finish(&item)?;
                }
                return Err(error);
            }
        };
        item.state = "synced".into();
        match &sent {
            SentComment::Thread(thread) => {
                item.remote_discussion_id = Some(thread.id.clone());
                item.remote_note_id = thread
                    .notes
                    .as_array()
                    .and_then(|n| n.first())
                    .map(|n| string_id(&n["id"]));
            }
            SentComment::InlineNote(note_id) => {
                item.remote_note_id = Some(note_id.clone());
            }
        }
        self.db.review_outbox_finish(&item)?;
        match sent {
            SentComment::Thread(thread) => Ok(thread),
            SentComment::InlineNote(note_id) => {
                // Save the confirmed write before fetching its GraphQL thread.
                let threads = self
                    .threads(
                        &item.connection_id,
                        &item.project_id,
                        &item.merge_request_iid,
                    )
                    .await
                    .map_err(|error| {
                        AppError::Runtime(format!(
                            "Comment was posted; refresh discussions to locate it ({error})"
                        ))
                    })?;
                threads
                    .into_iter()
                    .find(|t| {
                        t.notes
                            .as_array()
                            .into_iter()
                            .flatten()
                            .any(|v| v["id"].as_str() == Some(note_id.as_str()))
                    })
                    .ok_or_else(|| {
                        AppError::Runtime(
                            "Comment was posted; refresh discussions to locate it".into(),
                        )
                    })
            }
        }
    }
    async fn send_comment(&self, input: &ReviewCommentInput, head: &str) -> AppResult<SentComment> {
        let id = &input.connection_id;
        let repo = &input.project_id;
        let n = &input.merge_request_iid;
        if let Some(thread) = input.parent_discussion_id.as_deref() {
            if let Some(comment) = thread.strip_prefix("issue:") {
                let _ = comment;
                let value = self
                    .request(
                        id,
                        Method::POST,
                        &format!("repos/{repo}/issues/{n}/comments"),
                        Some(json!({"body":input.body})),
                    )
                    .await?;
                return Ok(SentComment::Thread(ReviewThread {
                    id: format!("issue:{}", string_id(&value["id"])),
                    individual_note: true,
                    notes: json!([normalize_issue_comment(&value)]),
                }));
            }
            let review = if input.draft.unwrap_or(false) {
                Some(self.pending_node(id, repo, n, head).await?)
            } else {
                None
            };
            let value=self.graphql(id,r#"mutation($thread:ID!,$body:String!,$review:ID){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread,body:$body,pullRequestReviewId:$review}){comment{id databaseId fullDatabaseId body createdAt updatedAt url state author{login avatarUrl url ... on User{databaseId}} commit{oid} originalCommit{oid}}}}"#,json!({"thread":thread,"body":input.body,"review":review})).await?;
            let note = normalize_review_comment(
                &json!({"id":thread}),
                &value["addPullRequestReviewThreadReply"]["comment"],
            );
            return Ok(SentComment::Thread(ReviewThread {
                id: thread.into(),
                individual_note: false,
                notes: json!([note]),
            }));
        }
        if let Some(position) = input.position.as_ref() {
            let (path, line, side, start) = github_position(position)?;
            if input.draft.unwrap_or(false) {
                let review = self.pending_node(id, repo, n, head).await?;
                let value=self.graphql(id,r#"mutation($review:ID!,$body:String!,$path:String!,$line:Int!,$side:DiffSide!,$start:Int,$startSide:DiffSide){addPullRequestReviewThread(input:{pullRequestReviewId:$review,body:$body,path:$path,line:$line,side:$side,startLine:$start,startSide:$startSide}){thread{id path line startLine diffSide startDiffSide isResolved isOutdated comments(first:100){nodes{id databaseId fullDatabaseId body createdAt updatedAt url state author{login avatarUrl url ... on User{databaseId}} commit{oid} originalCommit{oid}}}}}}"#,json!({"review":review,"body":input.body,"path":path,"line":line,"side":side,"start":start,"startSide":start.map(|_|side)})).await?;
                let t = &value["addPullRequestReviewThread"]["thread"];
                return Ok(SentComment::Thread(ReviewThread {
                    id: string(t, "id"),
                    individual_note: false,
                    notes: Value::Array(
                        t["comments"]["nodes"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|c| normalize_review_comment(t, c))
                            .collect(),
                    ),
                }));
            }
            let mut payload =
                json!({"body":input.body,"commit_id":head,"path":path,"line":line,"side":side});
            if let Some(start) = start {
                payload["start_line"] = json!(start);
                payload["start_side"] = json!(side);
            }
            let value = self
                .request(
                    id,
                    Method::POST,
                    &format!("repos/{repo}/pulls/{n}/comments"),
                    Some(payload),
                )
                .await?;
            return Ok(SentComment::InlineNote(format!(
                "review:{}",
                string_id(&value["id"])
            )));
        }
        if input.draft.unwrap_or(false) {
            return Err(AppError::InvalidInput(
                "Use the review summary to submit a review body".into(),
            ));
        }
        let value = self
            .request(
                id,
                Method::POST,
                &format!("repos/{repo}/issues/{n}/comments"),
                Some(json!({"body":input.body})),
            )
            .await?;
        Ok(SentComment::Thread(ReviewThread {
            id: format!("issue:{}", string_id(&value["id"])),
            individual_note: true,
            notes: json!([normalize_issue_comment(&value)]),
        }))
    }
    pub async fn submit(&self, input: SubmitReview) -> AppResult<()> {
        let request = self
            .get(
                &input.connection_id,
                &input.project_id,
                &input.merge_request_iid,
            )
            .await?;
        if request.sha.as_deref() != Some(&input.expected_head_sha) {
            return Err(AppError::InvalidInput(
                "PR changed; refresh before submitting the review".into(),
            ));
        }
        let payload =
            json!({"event":input.event,"body":input.body,"commit_id":input.expected_head_sha});

        if let Some(pending) = self
            .pending(
                &input.connection_id,
                &input.project_id,
                &input.merge_request_iid,
            )
            .await?
        {
            if pending.commit_sha != input.expected_head_sha {
                return Err(AppError::InvalidInput("Pending review belongs to an older commit; inspect or discard it before submitting".into()));
            }
            let review = self
                .request(
                    &input.connection_id,
                    Method::GET,
                    &format!(
                        "repos/{}/pulls/{}/reviews/{}",
                        input.project_id, input.merge_request_iid, pending.id
                    ),
                    None,
                )
                .await?;
            self.graphql(&input.connection_id,r#"mutation($id:ID!,$event:PullRequestReviewEvent!,$body:String){submitPullRequestReview(input:{pullRequestReviewId:$id,event:$event,body:$body}){pullRequestReview{id state}}}"#,json!({"id":review["node_id"],"event":input.event,"body":if input.body.trim().is_empty(){Value::Null}else{json!(input.body)}})).await?;
        } else {
            let path = format!(
                "repos/{}/pulls/{}/reviews",
                input.project_id, input.merge_request_iid
            );
            self.request(&input.connection_id, Method::POST, &path, Some(payload))
                .await?;
        }
        Ok(())
    }
    pub async fn edit_note(&self, input: ReviewNoteUpdateInput) -> AppResult<ReviewThread> {
        let (kind, note) = note_id(&input.note_id)?;
        let path = format!("repos/{}/{kind}/comments/{note}", input.project_id);
        self.request(
            &input.connection_id,
            Method::PATCH,
            &path,
            Some(json!({"body":input.body})),
        )
        .await?;
        self.threads(
            &input.connection_id,
            &input.project_id,
            &input.merge_request_iid,
        )
        .await?
        .into_iter()
        .find(|v| v.id == input.discussion_id)
        .ok_or_else(|| AppError::NotFound("Updated thread".into()))
    }
    pub async fn delete_note(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        note: &str,
    ) -> AppResult<Vec<ReviewThread>> {
        let (kind, note) = note_id(note)?;
        self.request(
            id,
            Method::DELETE,
            &format!("repos/{repo}/{kind}/comments/{note}"),
            None,
        )
        .await?;
        self.threads(id, repo, n).await
    }
    pub async fn resolve(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        thread: &str,
        resolved: bool,
    ) -> AppResult<ReviewThread> {
        let query = if resolved {
            r#"mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id}}}"#
        } else {
            r#"mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{id}}}"#
        };
        self.graphql(id, query, json!({"id":thread})).await?;
        self.threads(id, repo, n)
            .await?
            .into_iter()
            .find(|v| v.id == thread)
            .ok_or_else(|| AppError::NotFound("Thread".into()))
    }
    pub async fn approval(&self, id: &str, repo: &str, n: &str) -> AppResult<ReviewApprovalState> {
        let me = self.db.forge_connection(id)?.connection.remote_user_id;
        let mut latest = HashMap::new();
        for value in self
            .pages(id, &format!("repos/{repo}/pulls/{n}/reviews"), None)
            .await?
        {
            if value["state"] != "PENDING" && value["state"] != "COMMENTED" {
                latest.insert(string_id(&value["user"]["id"]), value);
            }
        }
        let approved_by: Vec<_> = latest
            .values()
            .filter(|v| v["state"] == "APPROVED")
            .map(|v| ReviewApprovalUser {
                id: string_id(&v["user"]["id"]),
                name: string(&v["user"], "login"),
                username: string(&v["user"], "login"),
                avatar_url: v["user"]["avatar_url"].as_str().map(str::to_owned),
                approved_at: v["submitted_at"].as_str().map(str::to_owned),
            })
            .collect();
        Ok(ReviewApprovalState {
            approved: !approved_by.is_empty(),
            user_has_approved: approved_by.iter().any(|v| Some(&v.id) == me.as_ref()),
            approvals_required: 0,
            approvals_left: 0,
            approved_by,
            rules_supported: false,
            rules: json!([]),
        })
    }
    pub async fn operate(
        &self,
        input: ReviewMergeRequestOperationInput,
        expected: Option<&str>,
    ) -> AppResult<ReviewRequest> {
        let id = &input.connection_id;
        let repo = &input.project_id;
        let n = &input.merge_request_iid;
        validate_repo(repo)?;
        number(n)?;
        match input.operation.as_str() {
            "approve" | "request_changes" => {
                let current = self.get(id, repo, n).await?;
                self.submit(SubmitReview {
                    connection_id: id.clone(),
                    project_id: repo.clone(),
                    merge_request_iid: n.clone(),
                    expected_head_sha: expected
                        .map(str::to_owned)
                        .or(current.sha)
                        .ok_or_else(|| AppError::Runtime("Missing PR head".into()))?,
                    event: if input.operation == "approve" {
                        ReviewEvent::Approve
                    } else {
                        ReviewEvent::RequestChanges
                    },
                    body: String::new(),
                })
                .await?;
            }
            "close" | "reopen" => {
                self.request(
                    id,
                    Method::PATCH,
                    &format!("repos/{repo}/pulls/{n}"),
                    Some(json!({"state":if input.operation=="close"{"closed"}else{"open"}})),
                )
                .await?;
            }
            "draft" | "ready" => {
                let value = self
                    .request(id, Method::GET, &format!("repos/{repo}/pulls/{n}"), None)
                    .await?;
                let mutation = if input.operation == "draft" {
                    r#"mutation($id:ID!){convertPullRequestToDraft(input:{pullRequestId:$id}){pullRequest{id}}}"#
                } else {
                    r#"mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id}}}"#
                };
                self.graphql(id, mutation, json!({"id":value["node_id"]}))
                    .await?;
            }
            "merge" => {
                let sha = expected.ok_or_else(|| {
                    AppError::InvalidInput("The displayed head SHA is required to merge".into())
                })?;
                let repository = self.repository(id, repo).await?;
                let method =
                    input
                        .merge_method
                        .as_deref()
                        .unwrap_or(if input.squash.unwrap_or(false) {
                            "squash"
                        } else {
                            "merge"
                        });
                if !repository.merge_methods.iter().any(|v| v == method) {
                    return Err(AppError::InvalidInput(
                        "This merge method is disabled for the repository".into(),
                    ));
                }
                let result=self.request(id,Method::PUT,&format!("repos/{repo}/pulls/{n}/merge"),Some(json!({"sha":sha,"merge_method":method,"commit_message":input.merge_commit_message}))).await?;
                if result["merged"] != true {
                    return Err(AppError::InvalidInput(
                        "GitHub did not merge this pull request; refresh its status".into(),
                    ));
                }
                if input.remove_source_branch.unwrap_or(false) {
                    let current = self.get(id, repo, n).await?;
                    if current.state == "merged" {
                        if let Some(source) = current.source_project_id.as_deref() {
                            self.delete_branch(id, source, &current.source_branch)
                                .await?;
                        }
                    }
                }
            }
            "subscribe" | "unsubscribe" => {
                let value = self
                    .request(id, Method::GET, &format!("repos/{repo}/pulls/{n}"), None)
                    .await?;
                self.graphql(id,r#"mutation($id:ID!,$state:SubscriptionState!){updateSubscription(input:{subscribableId:$id,state:$state}){subscribable{id}}}"#,json!({"id":value["node_id"],"state":if input.operation=="subscribe"{"SUBSCRIBED"}else{"UNSUBSCRIBED"}})).await?;
            }
            _ => {
                return Err(AppError::InvalidInput(
                    "This operation is not available for GitHub".into(),
                ))
            }
        }
        self.get(id, repo, n).await
    }
    pub async fn update(&self, input: ReviewMergeRequestUpdateInput) -> AppResult<ReviewRequest> {
        let id = &input.connection_id;
        let repo = &input.project_id;
        let n = &input.merge_request_iid;
        validate_repo(repo)?;
        number(n)?;
        let mut payload = json!({});
        if let Some(v) = input.title {
            payload["title"] = json!(v);
        }
        if let Some(v) = input.description {
            payload["body"] = json!(v);
        }
        if let Some(v) = input.target_branch {
            payload["base"] = json!(v);
        }
        if payload.as_object().is_some_and(|v| !v.is_empty()) {
            self.request(
                id,
                Method::PATCH,
                &format!("repos/{repo}/pulls/{n}"),
                Some(payload),
            )
            .await?;
        }
        let mut issue = json!({});
        if let Some(v) = input.assignee_ids {
            issue["assignees"] = json!(self.usernames(id, repo, &v).await?);
        }
        if let Some(v) = input.milestone_id {
            issue["milestone"] = if v.is_empty() {
                Value::Null
            } else {
                json!(number(&v)?)
            };
        }
        if !issue.as_object().unwrap().is_empty() {
            self.request(
                id,
                Method::PATCH,
                &format!("repos/{repo}/issues/{n}"),
                Some(issue),
            )
            .await?;
        }
        if let Some(labels) = input.add_labels {
            if !labels.is_empty() {
                self.request(
                    id,
                    Method::POST,
                    &format!("repos/{repo}/issues/{n}/labels"),
                    Some(json!({"labels":labels})),
                )
                .await?;
            }
        }
        for label in input.remove_labels.unwrap_or_default() {
            self.request(
                id,
                Method::DELETE,
                &format!("repos/{repo}/issues/{n}/labels/{}", segment(&label)),
                None,
            )
            .await?;
        }
        if let Some(reviewers) = input.reviewer_ids {
            let selected = self.usernames(id, repo, &reviewers).await?;
            let old = self
                .request(
                    id,
                    Method::GET,
                    &format!("repos/{repo}/pulls/{n}/requested_reviewers"),
                    None,
                )
                .await?;
            let previous: Vec<_> = old["users"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v["login"].as_str())
                .collect();
            let removed: Vec<_> = previous
                .iter()
                .filter(|v| !selected.iter().any(|s| s == **v))
                .collect();
            if !removed.is_empty() {
                self.request(
                    id,
                    Method::DELETE,
                    &format!("repos/{repo}/pulls/{n}/requested_reviewers"),
                    Some(json!({"reviewers":removed})),
                )
                .await?;
            }
            if !selected.is_empty() {
                self.request(
                    id,
                    Method::POST,
                    &format!("repos/{repo}/pulls/{n}/requested_reviewers"),
                    Some(json!({"reviewers":selected})),
                )
                .await?;
            }
        }
        self.get(id, repo, n).await
    }
    pub async fn create(&self, input: ReviewMergeRequestCreateInput) -> AppResult<ReviewRequest> {
        validate_repo(&input.project_id)?;
        let result=self.request(&input.connection_id,Method::POST,&format!("repos/{}/pulls",input.project_id),Some(json!({"title":input.title,"body":input.description,"head":input.source_branch,"base":input.target_branch,"draft":input.draft.unwrap_or(false)}))).await?;
        let n = string_id(&result["number"]);
        self.update(ReviewMergeRequestUpdateInput {
            connection_id: input.connection_id,
            project_id: input.project_id,
            merge_request_iid: n,
            title: None,
            description: None,
            target_branch: None,
            assignee_ids: input.assignee_ids,
            reviewer_ids: input.reviewer_ids,
            add_labels: input.labels,
            remove_labels: None,
            milestone_id: input.milestone_id,
            squash: None,
            remove_source_branch: None,
            allow_collaboration: None,
            discussion_locked: None,
            merge_after: None,
            clear_merge_after: None,
        })
        .await
    }
    pub async fn projects(
        &self,
        id: &str,
        search: Option<&str>,
        page: u32,
        per: u32,
    ) -> AppResult<ReviewProjectPage> {
        let path = if let Some(search) = search.filter(|v| !v.is_empty()) {
            format!(
                "search/repositories?q={}&per_page={per}&page={page}",
                segment(search)
            )
        } else {
            format!("user/repos?affiliation=owner,collaborator,organization_member&sort=updated&per_page={per}&page={page}")
        };
        let value = self.request(id, Method::GET, &path, None).await?;
        let values = if value.is_array() {
            value.as_array()
        } else {
            value["items"].as_array()
        };
        let items: Vec<_> = values
            .into_iter()
            .flatten()
            .map(|v| ReviewProject {
                id: string(v, "full_name"),
                name: string(v, "name"),
                path_with_namespace: string(v, "full_name"),
                default_branch: v["default_branch"].as_str().map(str::to_owned),
                web_url: string(v, "html_url"),
                archived: v["archived"].as_bool().unwrap_or(false),
                empty_repo: v["size"].as_i64() == Some(0),
                can_create_merge_request_in: !v["archived"].as_bool().unwrap_or(false),
            })
            .collect();
        let info = page_info(page, per, items.len());
        Ok(ReviewProjectPage {
            items,
            page_info: info,
        })
    }
    pub async fn branches(
        &self,
        id: &str,
        repo: &str,
        search: Option<&str>,
        page: u32,
        per: u32,
    ) -> AppResult<ReviewBranchPage> {
        let repository = self.repository(id, repo).await?;
        let values = self
            .request(
                id,
                Method::GET,
                &format!("repos/{repo}/branches?per_page={per}&page={page}"),
                None,
            )
            .await?;
        let items: Vec<_> = values
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| search.is_none_or(|s| string(v, "name").contains(s)))
            .map(|v| ReviewBranch {
                name: string(v, "name"),
                merged: false,
                protected: v["protected"].as_bool().unwrap_or(false),
                default: string(v, "name") == repository.default_branch,
                can_push: repository.can_push,
                web_url: format!(
                    "{}/tree/{}",
                    repository.web_url,
                    segment(&string(v, "name"))
                ),
                commit_sha: string(&v["commit"], "sha"),
            })
            .collect();
        let info = page_info(page, per, items.len());
        Ok(ReviewBranchPage {
            items,
            page_info: info,
        })
    }
    async fn usernames(&self, id: &str, repo: &str, ids: &[String]) -> AppResult<Vec<String>> {
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let users = self
            .pages(id, &format!("repos/{repo}/collaborators"), None)
            .await?;
        ids.iter()
            .map(|id| {
                users
                    .iter()
                    .find(|v| {
                        string_id(&v["id"]) == *id || v["login"].as_str() == Some(id.as_str())
                    })
                    .map(|v| string(v, "login"))
                    .ok_or_else(|| {
                        AppError::InvalidInput(
                            "Selected user is no longer an assignable repository collaborator"
                                .into(),
                        )
                    })
            })
            .collect()
    }
    pub async fn users(
        &self,
        id: &str,
        repo: &str,
        search: Option<&str>,
    ) -> AppResult<Vec<ReviewUser>> {
        let values = self
            .pages(id, &format!("repos/{repo}/collaborators"), None)
            .await?;
        Ok(values
            .iter()
            .map(map_user)
            .filter(|v| {
                search.is_none_or(|s| v.username.to_lowercase().contains(&s.to_lowercase()))
            })
            .collect())
    }
    pub async fn labels(&self, id: &str, repo: &str) -> AppResult<Vec<ReviewLabel>> {
        Ok(self
            .pages(id, &format!("repos/{repo}/labels"), None)
            .await?
            .iter()
            .map(|v| ReviewLabel {
                id: string_id(&v["id"]),
                name: string(v, "name"),
                color: format!("#{}", string(v, "color")),
                text_color: None,
                description: v["description"].as_str().map(str::to_owned),
            })
            .collect())
    }
    pub async fn milestones(&self, id: &str, repo: &str) -> AppResult<Vec<ReviewMilestone>> {
        Ok(self
            .pages(id, &format!("repos/{repo}/milestones"), None)
            .await?
            .iter()
            .map(|v| ReviewMilestone {
                id: string_id(&v["number"]),
                iid: Some(string_id(&v["number"])),
                title: string(v, "title"),
                description: v["description"].as_str().map(str::to_owned),
                state: string(v, "state"),
                due_date: v["due_on"].as_str().map(str::to_owned),
                web_url: v["html_url"].as_str().map(str::to_owned),
            })
            .collect())
    }
    pub async fn delete_branch(&self, id: &str, repo: &str, branch: &str) -> AppResult<()> {
        let repository = self.repository(id, repo).await?;
        if !repository.can_push || branch == repository.default_branch {
            return Err(AppError::Security("This branch cannot be deleted".into()));
        }
        self.request(
            id,
            Method::DELETE,
            &format!("repos/{repo}/git/refs/heads/{}", segment(branch)),
            None,
        )
        .await?;
        Ok(())
    }
    pub async fn pipelines(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        page: u32,
        per: u32,
    ) -> AppResult<ReviewPipelinePage> {
        let request = self.get(id, repo, n).await?;
        let sha = request
            .sha
            .ok_or_else(|| AppError::NotFound("PR head".into()))?;
        let value = self
            .request(
                id,
                Method::GET,
                &format!("repos/{repo}/actions/runs?head_sha={sha}&per_page={per}&page={page}"),
                None,
            )
            .await?;
        let mut items: Vec<_> = value["workflow_runs"]
            .as_array()
            .into_iter()
            .flatten()
            .map(map_run)
            .collect();
        if page == 1 {
            for check in self
                .pages(
                    id,
                    &format!("repos/{repo}/commits/{sha}/check-runs"),
                    Some("check_runs"),
                )
                .await?
            {
                if !items
                    .iter()
                    .any(|r| r.web_url == string(&check, "html_url"))
                {
                    items.push(CiRun {
                        id: format!("check:{}", string_id(&check["id"])),
                        iid: None,
                        project_id: Some(repo.into()),
                        sha: sha.clone(),
                        r#ref: request.source_branch.clone(),
                        status: ci_status(&check),
                        source: Some(string(&check, "name")),
                        web_url: string(&check, "html_url"),
                        created_at: None,
                        updated_at: None,
                        duration: None,
                        queued_duration: None,
                        coverage: None,
                        user: None,
                    });
                }
            }
            for status in self
                .pages(id, &format!("repos/{repo}/commits/{sha}/statuses"), None)
                .await?
            {
                items.push(CiRun {
                    id: format!("status:{}", string_id(&status["id"])),
                    iid: None,
                    project_id: Some(repo.into()),
                    sha: sha.clone(),
                    r#ref: request.source_branch.clone(),
                    status: string(&status, "state"),
                    source: Some(string(&status, "context")),
                    web_url: string(&status, "target_url"),
                    created_at: status["created_at"].as_str().map(str::to_owned),
                    updated_at: status["updated_at"].as_str().map(str::to_owned),
                    duration: None,
                    queued_duration: None,
                    coverage: None,
                    user: None,
                });
            }
        }
        let info = page_info(
            page,
            per,
            value["workflow_runs"].as_array().map_or(0, Vec::len),
        );
        Ok(ReviewPipelinePage {
            items,
            page_info: info,
        })
    }
    pub async fn jobs(
        &self,
        id: &str,
        repo: &str,
        run: &str,
        page: u32,
        per: u32,
    ) -> AppResult<ReviewJobPage> {
        number(run)?;
        let value = self
            .request(
                id,
                Method::GET,
                &format!("repos/{repo}/actions/runs/{run}/jobs?per_page={per}&page={page}"),
                None,
            )
            .await?;
        let items: Vec<_> = value["jobs"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| ReviewJob {
                id: string_id(&v["id"]),
                name: string(v, "name"),
                stage: "Actions".into(),
                status: ci_status(v),
                web_url: string(v, "html_url"),
                created_at: v["created_at"].as_str().map(str::to_owned),
                started_at: v["started_at"].as_str().map(str::to_owned),
                finished_at: v["completed_at"].as_str().map(str::to_owned),
                duration: None,
                queued_duration: None,
                allow_failure: false,
                artifacts: json!([]),
                user: None,
            })
            .collect();
        let info = page_info(page, per, items.len());
        Ok(ReviewJobPage {
            items,
            page_info: info,
        })
    }
    pub async fn pipeline_action(&self, input: ReviewCiActionInput) -> AppResult<CiRun> {
        let action = match input.action.as_str() {
            "retry" => "rerun",
            "cancel" => "cancel",
            _ => {
                return Err(AppError::InvalidInput(
                    "Unsupported Actions operation".into(),
                ))
            }
        };
        number(&input.target_id)?;
        self.request(
            &input.connection_id,
            Method::POST,
            &format!(
                "repos/{}/actions/runs/{}/{action}",
                input.project_id, input.target_id
            ),
            Some(json!({})),
        )
        .await?;
        Ok(map_run(
            &self
                .request(
                    &input.connection_id,
                    Method::GET,
                    &format!(
                        "repos/{}/actions/runs/{}",
                        input.project_id, input.target_id
                    ),
                    None,
                )
                .await?,
        ))
    }
    pub async fn download(&self, id: &str, path: &str, destination: &str) -> AppResult<()> {
        let url = self.api.join(path)?;
        if url.origin() != self.api.origin() {
            return Err(AppError::Security("Invalid download origin".into()));
        }
        let token = self.oauth.token(id).await?;
        let response = self
            .client
            .get(url)
            .bearer_auth(token.as_str())
            .header("X-GitHub-Api-Version", "2026-03-10")
            .send()
            .await?;
        let response = if response.status().is_redirection() {
            let target = response
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| AppError::Runtime("Missing artifact URL".into()))?;
            let url = Url::parse(target)?;
            let host = url.host_str().unwrap_or("");
            if url.scheme() != "https"
                || !url.username().is_empty()
                || url.password().is_some()
                || !(host.ends_with(".githubusercontent.com")
                    || host.ends_with(".blob.core.windows.net")
                    || host.ends_with(".github.com"))
            {
                return Err(AppError::Security("Unexpected GitHub download host".into()));
            }
            self.client
                .get(url)
                .send()
                .await
                .map_err(|e| AppError::Network(e.without_url()))?
        } else {
            response
        };
        if !response.status().is_success() {
            return Err(AppError::InvalidInput(
                "GitHub download is unavailable".into(),
            ));
        }
        let path = Path::new(destination);
        let parent = path
            .parent()
            .ok_or_else(|| AppError::InvalidInput("Invalid download destination".into()))?;
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        let mut stream = response.bytes_stream();
        let mut size = 0u64;
        use std::io::Write;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            size += chunk.len() as u64;
            if size > 2 * 1024 * 1024 * 1024 {
                return Err(AppError::InvalidInput("Download exceeds 2 GiB".into()));
            }
            file.write_all(&chunk)?;
        }
        file.persist(path).map_err(|e| AppError::Io(e.error))?;
        Ok(())
    }
    pub async fn reactions(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        note: Option<&str>,
        method: Method,
        emoji: Option<&str>,
        reaction: Option<&str>,
    ) -> AppResult<Value> {
        let endpoint = if let Some(note) = note {
            let (kind, note) = note_id(note)?;
            format!("repos/{repo}/{kind}/comments/{note}/reactions")
        } else {
            format!("repos/{repo}/issues/{n}/reactions")
        };
        if method == Method::DELETE {
            self.request(
                id,
                method,
                &format!(
                    "{endpoint}/{}",
                    reaction
                        .ok_or_else(|| AppError::InvalidInput("Reaction ID required".into()))?
                ),
                None,
            )
            .await
        } else {
            let payload = emoji.map(|v| json!({"content":reaction_name(v)}));
            self.request(id, method, &endpoint, payload).await
        }
    }
    pub async fn references(
        &self,
        id: &str,
        repo: &str,
        kind: &str,
        search: &str,
    ) -> AppResult<Vec<ReviewReferenceSuggestion>> {
        validate_repo(repo)?;
        let q = format!(
            "repo:{repo} is:{} {}",
            if kind == "merge_request" {
                "pr"
            } else {
                "issue"
            },
            search
        );
        let value = self
            .request(
                id,
                Method::GET,
                &format!("search/issues?q={}&per_page=20", segment(&q)),
                None,
            )
            .await?;
        Ok(value["items"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| ReviewReferenceSuggestion {
                kind: kind.into(),
                iid: string_id(&v["number"]),
                title: string(v, "title"),
                reference: format!("#{}", string_id(&v["number"])),
                web_url: string(v, "html_url"),
            })
            .collect())
    }
    pub async fn pages(&self, id: &str, path: &str, array: Option<&str>) -> AppResult<Vec<Value>> {
        let mut values = Vec::new();
        for page in 1..=1000 {
            let value = self
                .request(
                    id,
                    Method::GET,
                    &format!(
                        "{path}{}per_page=100&page={page}",
                        if path.contains('?') { "&" } else { "?" }
                    ),
                    None,
                )
                .await?;
            let items = if let Some(key) = array {
                value[key].as_array()
            } else {
                value.as_array()
            }
            .ok_or_else(|| AppError::Runtime("Invalid GitHub page".into()))?;
            values.extend(items.iter().cloned());
            if items.len() < 100 {
                return Ok(values);
            }
        }
        Err(AppError::Runtime("GitHub pagination limit exceeded".into()))
    }
}
async fn read_api_json(response: reqwest::Response) -> AppResult<Value> {
    let bytes = read_response(response, 8 * 1024 * 1024).await?;
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| AppError::Runtime("Invalid GitHub API response".into()))
}

fn rate_limit_message(error: &Value) -> bool {
    error["message"].as_str().is_some_and(|message| {
        let message = message.to_ascii_lowercase();
        message.contains("secondary rate limit") || message.contains("api rate limit exceeded")
    })
}

fn graphql_rate_limit(error: &Value) -> bool {
    error["type"] == "RATE_LIMITED" || rate_limit_message(error)
}

fn rate_limit_error(wait: Duration, request_rejected: bool) -> AppError {
    AppError::GitHubRateLimit {
        retry_in_seconds: wait
            .as_secs()
            .saturating_add(u64::from(wait.subsec_nanos() > 0)),
        request_rejected,
    }
}

fn search_items(response: &Value) -> AppResult<&[Value]> {
    if response["incomplete_results"].as_bool() == Some(true) {
        return Err(AppError::Runtime(
            "GitHub search is incomplete; narrow the search and retry".into(),
        ));
    }
    response["items"]
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| AppError::Runtime("Invalid GitHub search results".into()))
}

fn map_search_request(id: &str, value: &Value) -> AppResult<ReviewRequest> {
    let repo = value["repository_url"]
        .as_str()
        .and_then(|url| url.split("/repos/").nth(1))
        .ok_or_else(|| AppError::Runtime("GitHub search did not identify the repository".into()))?;
    map_request(id, repo, value)
}

pub fn parse_review_url(value: &str) -> AppResult<(String, String)> {
    let url = Url::parse(value)?;
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(AppError::InvalidInput(
            "Expected a GitHub.com PR URL".into(),
        ));
    }
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    if parts.len() < 4 || parts[2] != "pull" {
        return Err(AppError::InvalidInput("Expected a GitHub PR URL".into()));
    }
    let repo = format!("{}/{}", parts[0], parts[1]);
    validate_repo(&repo)?;
    number(parts[3])?;
    Ok((repo, parts[3].into()))
}
pub fn parse_commit_url(value: &str) -> AppResult<(String, String)> {
    let url = Url::parse(value)?;
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || parts.len() != 4
        || parts[2] != "commit"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err(AppError::InvalidInput(
            "Expected a GitHub commit URL".into(),
        ));
    }
    let repo = format!("{}/{}", parts[0], parts[1]);
    validate_repo(&repo)?;
    Ok((repo, parts[3].into()))
}
pub fn validate_repo(value: &str) -> AppResult<()> {
    let parts: Vec<_> = value.split('/').collect();
    if parts.len() != 2
        || parts.iter().any(|s| {
            s.is_empty()
                || matches!(*s, "." | "..")
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
    {
        return Err(AppError::InvalidInput(
            "Repository must be owner/name".into(),
        ));
    }
    Ok(())
}
fn split_repo(value: &str) -> AppResult<(&str, &str)> {
    validate_repo(value)?;
    Ok(value.split_once('/').unwrap())
}
fn number(value: &str) -> AppResult<i64> {
    value
        .parse::<i64>()
        .ok()
        .filter(|v| *v > 0)
        .ok_or_else(|| AppError::InvalidInput("Invalid GitHub number".into()))
}
fn segment(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}
fn string(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().into()
}
fn string_id(value: &Value) -> String {
    value
        .as_str()
        .map(str::to_owned)
        .or_else(|| value.as_u64().map(|v| v.to_string()))
        .unwrap_or_default()
}
fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}
fn timestamp(value: i64) -> String {
    chrono::DateTime::from_timestamp(value, 0)
        .map(|v| v.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_default()
}
fn parse_time(value: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|v| v.timestamp())
}
fn search_literal(value: &str) -> String {
    format!("\"{}\"", value.replace(['"', '\\', '\n', '\r'], " "))
}
pub(crate) fn map_user(value: &Value) -> ReviewUser {
    ReviewUser {
        id: string_id(
            value
                .get("id")
                .filter(|v| !v.is_null())
                .unwrap_or(&value["databaseId"]),
        ),
        name: value["name"]
            .as_str()
            .or_else(|| value["login"].as_str())
            .unwrap_or("Unknown")
            .into(),
        username: string(value, "login"),
        state: "active".into(),
        avatar_url: value["avatar_url"]
            .as_str()
            .or_else(|| value["avatarUrl"].as_str())
            .map(str::to_owned),
        web_url: value["html_url"]
            .as_str()
            .or_else(|| value["url"].as_str())
            .map(str::to_owned),
    }
}
fn map_request(id: &str, repo: &str, value: &Value) -> AppResult<ReviewRequest> {
    let state = if value["merged"].as_bool() == Some(true)
        || !value["merged_at"].is_null()
        || !value["pull_request"]["merged_at"].is_null()
    {
        "merged"
    } else if value["state"] == "closed" {
        "closed"
    } else {
        "opened"
    };
    let head = value["head"]["sha"].as_str();
    let base = value["base"]["sha"].as_str();
    Ok(ReviewRequest{connection_id:id.into(),project_id:repo.into(),project_path:repo.into(),iid:string_id(&value["number"]),remote_id:string_id(&value["id"]),title:string(value,"title"),description:value["body"].as_str().map(str::to_owned),state:state.into(),draft:value["draft"].as_bool().unwrap_or(false),source_branch:string(&value["head"],"ref"),target_branch:string(&value["base"],"ref"),author:serde_json::to_value(map_user(&value["user"]))?,assignees:value["assignees"].as_array().into_iter().flatten().map(map_user).collect(),reviewers:serde_json::to_value(value["requested_reviewers"].as_array().into_iter().flatten().map(map_user).collect::<Vec<_>>())?,labels:json!(value["labels"].as_array().into_iter().flatten().map(|l|json!({"id":string_id(&l["id"]),"name":l["name"],"color":format!("#{}",string(l,"color")),"description":l["description"]})).collect::<Vec<_>>()),source_project_id:value["head"]["repo"]["full_name"].as_str().map(str::to_owned),target_project_id:Some(repo.into()),milestone:(!value["milestone"].is_null()).then(||json!({"id":string_id(&value["milestone"]["number"]),"title":value["milestone"]["title"],"state":value["milestone"]["state"],"webUrl":value["milestone"]["html_url"]})),has_conflicts:value["mergeable"].as_bool()==Some(false),blocking_discussions_resolved:true,detailed_merge_status:value["mergeable_state"].as_str().map(str::to_owned),merged_at:value["merged_at"].as_str().or_else(||value["pull_request"]["merged_at"].as_str()).map(str::to_owned),closed_at:value["closed_at"].as_str().map(str::to_owned),merge_user:(!value["merged_by"].is_null()).then(||serde_json::to_value(map_user(&value["merged_by"])).unwrap_or_default()),sha:head.map(str::to_owned),merge_commit_sha:value["merge_commit_sha"].as_str().map(str::to_owned),user_notes_count:value["comments"].as_i64().unwrap_or(0)+value["review_comments"].as_i64().unwrap_or(0),web_url:string(value,"html_url"),diff_refs:head.zip(base).map(|(head,base)|DiffRefs{base_sha:base.into(),start_sha:base.into(),head_sha:head.into()}),created_at:string(value,"created_at"),updated_at:string(value,"updated_at"),..Default::default()})
}
fn map_commit(value: &Value) -> AppResult<ReviewCommit> {
    let sha = string(value, "sha");
    validate_sha(&sha)?;
    let commit = &value["commit"];
    Ok(ReviewCommit {
        id: sha.clone(),
        short_id: sha.chars().take(8).collect(),
        parent_ids: value["parents"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| string(v, "sha"))
            .collect(),
        title: string(commit, "message")
            .lines()
            .next()
            .unwrap_or_default()
            .into(),
        message: string(commit, "message"),
        author_name: string(&commit["author"], "name"),
        author_email: string(&commit["author"], "email"),
        authored_date: string(&commit["author"], "date"),
        committer_name: string(&commit["committer"], "name"),
        committer_email: string(&commit["committer"], "email"),
        committed_date: string(&commit["committer"], "date"),
        web_url: string(value, "html_url"),
    })
}
fn normalize_issue_comment(value: &Value) -> Value {
    json!({"id":format!("issue:{}",string_id(&value["id"])),"body":value["body"],"author":map_user(&value["user"]),"created_at":value["created_at"],"updated_at":value["updated_at"],"webUrl":value["html_url"],"system":false,"resolvable":false,"resolved":false})
}
fn normalize_review_comment(thread: &Value, comment: &Value) -> Value {
    let outdated = thread["isOutdated"].as_bool().unwrap_or(false);
    let side = thread["diffSide"].as_str().unwrap_or("RIGHT");
    let line = if outdated {
        &thread["originalLine"]
    } else {
        &thread["line"]
    };
    let path = string(thread, "path");
    let mut note = json!({"id":format!("review:{}",string_id(comment.get("fullDatabaseId").filter(|v|!v.is_null()).unwrap_or(&comment["databaseId"]))),"nodeId":comment["id"],"body":comment["body"],"author":map_user(&comment["author"]),"created_at":comment["createdAt"],"updated_at":comment["updatedAt"],"webUrl":comment["url"],"system":false,"resolvable":thread["viewerCanResolve"].as_bool().unwrap_or(false)||thread["viewerCanUnresolve"].as_bool().unwrap_or(false),"resolved":thread["isResolved"].as_bool().unwrap_or(false),"draft":comment["state"]=="PENDING","outdated":outdated,"position":{"old_path":path,"new_path":path,"old_line":if side=="LEFT"{line.clone()}else{Value::Null},"new_line":if side=="RIGHT"{line.clone()}else{Value::Null},"head_sha":comment["commit"]["oid"],"original_head_sha":comment["originalCommit"]["oid"]}});
    let start = &thread[if outdated {
        "originalStartLine"
    } else {
        "startLine"
    }];
    if start.as_u64().is_some() {
        let point = |side: &str, line: &Value| {
            json!({"type":if side == "LEFT" {"old"} else {"new"},
                "old_line":if side == "LEFT" {line.clone()} else {Value::Null},
                "new_line":if side == "RIGHT" {line.clone()} else {Value::Null}})
        };
        note["position"]["line_range"] = json!({
            "start":point(thread["startDiffSide"].as_str().unwrap_or(side), start),
            "end":point(side, line),
        });
    }
    note
}
fn github_position(position: &Value) -> AppResult<(String, i64, &'static str, Option<i64>)> {
    let old = position["old_line"].as_i64();
    let new = position["new_line"].as_i64();
    let (line, side) = if let Some(line) = new {
        (line, "RIGHT")
    } else if let Some(line) = old {
        (line, "LEFT")
    } else {
        return Err(AppError::InvalidInput(
            "Comment requires a diff line".into(),
        ));
    };
    if line <= 0 {
        return Err(AppError::InvalidInput("Invalid comment line".into()));
    }
    let path = position["new_path"]
        .as_str()
        .or_else(|| position["old_path"].as_str())
        .ok_or_else(|| AppError::InvalidInput("Comment path missing".into()))?
        .to_owned();
    crate::git::validate_path(&path)?;
    let start = &position["line_range"]["start"];
    let start = if side == "LEFT" {
        start["old_line"].as_i64()
    } else {
        start["new_line"].as_i64()
    };
    if start.is_some_and(|s| s <= 0 || s > line) {
        return Err(AppError::InvalidInput("Invalid comment range".into()));
    }
    Ok((path, line, side, start.filter(|v| *v != line)))
}
fn note_id(note: &str) -> AppResult<(&'static str, i64)> {
    let (kind, value) = note
        .split_once(':')
        .ok_or_else(|| AppError::InvalidInput("Comment identity is missing its type".into()))?;
    Ok((
        match kind {
            "issue" => "issues",
            "review" => "pulls",
            _ => return Err(AppError::InvalidInput("Unknown comment type".into())),
        },
        number(value)?,
    ))
}
pub(crate) fn map_run(v: &Value) -> CiRun {
    CiRun {
        id: string_id(&v["id"]),
        iid: Some(string_id(&v["run_number"])),
        project_id: v["repository"]["full_name"].as_str().map(str::to_owned),
        sha: string(v, "head_sha"),
        r#ref: string(v, "head_branch"),
        status: ci_status(v),
        source: v["name"].as_str().map(str::to_owned),
        web_url: string(v, "html_url"),
        created_at: v["created_at"].as_str().map(str::to_owned),
        updated_at: v["updated_at"].as_str().map(str::to_owned),
        duration: None,
        queued_duration: None,
        coverage: None,
        user: (!v["actor"].is_null())
            .then(|| serde_json::to_value(map_user(&v["actor"])).unwrap_or_default()),
    }
}
fn ci_status(value: &Value) -> String {
    match value["conclusion"]
        .as_str()
        .unwrap_or(value["status"].as_str().unwrap_or("pending"))
    {
        "success" => "success",
        "failure" | "timed_out" | "action_required" | "startup_failure" => "failed",
        "cancelled" => "canceled",
        "in_progress" => "running",
        "queued" | "waiting" | "pending" => "pending",
        "neutral" | "skipped" => "skipped",
        other => other,
    }
    .into()
}
fn page_info(page: u32, per: u32, len: usize) -> ReviewPageInfo {
    ReviewPageInfo {
        page,
        per_page: per,
        next_page: (len >= per as usize).then_some(page + 1),
        previous_page: (page > 1).then_some(page - 1),
        ..Default::default()
    }
}
fn reaction_name(value: &str) -> &str {
    match value {
        "thumbsup" => "+1",
        "thumbsdown" => "-1",
        "tada" => "hooray",
        "smile" => "laugh",
        other => other,
    }
}
fn validate_lfs_download(url: &Url) -> AppResult<()> {
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "github-cloud.githubusercontent.com"
                    | "media.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
    {
        return Err(AppError::Security(
            "GitHub LFS download is outside GitHub storage".into(),
        ));
    }
    Ok(())
}
async fn read_response(response: reqwest::Response, limit: usize) -> AppResult<Vec<u8>> {
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        if bytes.len() + chunk.len() > limit {
            return Err(AppError::Runtime("GitHub response is too large".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
#[cfg(test)]
#[path = "../test/forge/github.rs"]
mod tests;
