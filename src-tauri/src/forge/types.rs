use crate::models::{Connection, DiffLinePoint, DiffRefs};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForgeKind {
    #[default]
    Gitlab,
    Github,
}
impl ForgeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Gitlab => "gitlab",
            Self::Github => "github",
        }
    }
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub approve: bool,
    pub pending_reviews: bool,
    pub merge_methods: Vec<String>,
    pub comments: bool,
    pub reviews: bool,
    pub request_changes: bool,
    pub resolve_threads: bool,
    pub edit: bool,
    pub merge: bool,
    pub create: bool,
    pub ci_actions: bool,
    pub attachments: bool,
    pub approval_rules: bool,
    pub time_tracking: bool,
    pub merge_trains: bool,
    pub pipeline_create: bool,
    pub historical_versions: bool,
    pub delete_request: bool,
    pub suggestions: bool,
}
impl Capabilities {
    pub fn gitlab() -> Self {
        Self {
            approve: true,
            comments: true,
            reviews: true,
            resolve_threads: true,
            edit: true,
            merge: true,
            create: true,
            ci_actions: true,
            attachments: true,
            approval_rules: true,
            time_tracking: true,
            merge_trains: true,
            pipeline_create: true,
            historical_versions: true,
            delete_request: true,
            suggestions: true,
            ..Self::default()
        }
    }
    pub fn github(write: bool) -> Self {
        Self {
            approve: true,
            pending_reviews: true,
            merge_methods: vec!["merge".into(), "squash".into(), "rebase".into()],
            comments: true,
            reviews: true,
            request_changes: true,
            resolve_threads: true,
            create: true,
            edit: write,
            merge: write,
            ci_actions: write,
            ..Self::default()
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeConnection {
    #[serde(flatten)]
    pub connection: Connection,
    pub forge: ForgeKind,
    pub auth_method: String,
    pub oauth_client_id: Option<String>,
    pub capabilities: Capabilities,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeConnectionInput {
    pub id: Option<String>,
    pub display_name: String,
    pub base_url: String,
    #[serde(default)]
    pub forge: ForgeKind,
    pub oauth_client_id: Option<String>,
    pub enabled: Option<bool>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChromeSessionProfiles {
    pub supported: bool,
    pub profiles: Vec<super::chrome_session_import::ChromeProfile>,
    pub access_required: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChromeSessionImportResult {
    pub connection: ForgeConnection,
    pub imported_cookies: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryRef {
    pub connection_id: String,
    pub id: String,
    pub full_name: String,
    pub web_url: String,
    pub clone_url: String,
    pub default_branch: String,
    pub can_push: bool,
    pub merge_methods: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffAnchor {
    pub refs: DiffRefs,
    pub old_path: String,
    pub new_path: String,
    pub start: DiffLinePoint,
    pub end: DiffLinePoint,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingReview {
    pub id: String,
    pub commit_sha: String,
    pub comment_count: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ReviewEvent {
    Comment,
    Approve,
    RequestChanges,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitReview {
    pub connection_id: String,
    pub project_id: String,
    pub merge_request_iid: String,
    pub expected_head_sha: String,
    pub event: ReviewEvent,
    pub body: String,
}
