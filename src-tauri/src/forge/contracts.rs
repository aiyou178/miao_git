use super::{types::*, ForgeService};
use crate::{error::AppResult, models::*};
use std::future::Future;
pub trait RepositoryBackend {
    fn repository(
        &self,
        connection: &str,
        repository: &str,
    ) -> impl Future<Output = AppResult<RepositoryRef>> + Send;
}
pub trait ReviewBackend {
    fn get(
        &self,
        connection: &str,
        repository: &str,
        number: &str,
    ) -> impl Future<Output = AppResult<ReviewRequest>> + Send;
    fn threads(
        &self,
        connection: &str,
        repository: &str,
        number: &str,
    ) -> impl Future<Output = AppResult<Vec<ReviewThread>>> + Send;
}
pub trait CiBackend {
    fn pipelines(
        &self,
        connection: &str,
        repository: &str,
        number: &str,
        page: u32,
        per_page: u32,
    ) -> impl Future<Output = AppResult<ReviewPipelinePage>> + Send;
}
impl RepositoryBackend for super::github::GitHub {
    async fn repository(&self, c: &str, r: &str) -> AppResult<RepositoryRef> {
        self.repository(c, r).await
    }
}
impl ReviewBackend for super::github::GitHub {
    async fn get(&self, c: &str, r: &str, n: &str) -> AppResult<ReviewRequest> {
        self.get(c, r, n).await
    }
    async fn threads(&self, c: &str, r: &str, n: &str) -> AppResult<Vec<ReviewThread>> {
        self.threads(c, r, n).await
    }
}
impl CiBackend for super::github::GitHub {
    async fn pipelines(
        &self,
        c: &str,
        r: &str,
        n: &str,
        p: u32,
        s: u32,
    ) -> AppResult<ReviewPipelinePage> {
        self.pipelines(c, r, n, p, s).await
    }
}
impl RepositoryBackend for ForgeService {
    async fn repository(&self, c: &str, r: &str) -> AppResult<RepositoryRef> {
        self.repository(c, r).await
    }
}
impl ReviewBackend for ForgeService {
    async fn get(&self, c: &str, r: &str, n: &str) -> AppResult<ReviewRequest> {
        self.get(c, r, n).await
    }
    async fn threads(&self, c: &str, r: &str, n: &str) -> AppResult<Vec<ReviewThread>> {
        self.threads(c, r, n).await
    }
}
pub struct GitLabAdapter<'a>(pub &'a crate::gitlab::GitLabService);
impl RepositoryBackend for GitLabAdapter<'_> {
    async fn repository(&self, id: &str, repo: &str) -> AppResult<RepositoryRef> {
        let connection = self.0.get_connection(id)?;
        let value = self
            .0
            .request(
                &connection,
                reqwest::Method::GET,
                &format!("projects/{}", super::gitlab_id(repo)?),
                None,
            )
            .await?
            .json::<serde_json::Value>()
            .await?;
        Ok(RepositoryRef {
            connection_id: id.into(),
            id: repo.into(),
            full_name: value["path_with_namespace"]
                .as_str()
                .unwrap_or_default()
                .into(),
            web_url: value["web_url"].as_str().unwrap_or_default().into(),
            clone_url: value["http_url_to_repo"]
                .as_str()
                .unwrap_or_default()
                .into(),
            default_branch: value["default_branch"].as_str().unwrap_or_default().into(),
            can_push: true,
            merge_methods: vec!["merge".into(), "squash".into(), "rebase".into()],
        })
    }
}
impl ReviewBackend for GitLabAdapter<'_> {
    async fn get(&self, id: &str, repo: &str, n: &str) -> AppResult<ReviewRequest> {
        self.0
            .get_merge_request(id, super::gitlab_id(repo)?, super::gitlab_id(n)?)
            .await
    }
    async fn threads(&self, id: &str, repo: &str, n: &str) -> AppResult<Vec<ReviewThread>> {
        self.0
            .discussions(id, super::gitlab_id(repo)?, super::gitlab_id(n)?)
            .await
    }
}
impl CiBackend for GitLabAdapter<'_> {
    async fn pipelines(
        &self,
        id: &str,
        repo: &str,
        n: &str,
        page: u32,
        per: u32,
    ) -> AppResult<ReviewPipelinePage> {
        self.0
            .pipeline_page(id, super::gitlab_id(repo)?, super::gitlab_id(n)?, page, per)
            .await
    }
}
