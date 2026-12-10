use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("URL error: {0}")]
    Url(#[from] url::ParseError),
    #[error("network error: {}", network_detail(.0))]
    Network(#[from] reqwest::Error),
    #[error("keychain error: {0}")]
    Keyring(#[from] keyring::Error),
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("security policy rejected the operation: {0}")]
    Security(String),
    #[error("MiaoGit operation failed: {0}")]
    Runtime(String),
    #[error(
        "MiaoGit operation failed: GitHub rate limit reached; retry in {retry_in_seconds} seconds"
    )]
    GitHubRateLimit {
        retry_in_seconds: u64,
        request_rejected: bool,
    },
}

pub type AppResult<T> = Result<T, AppError>;

fn network_detail(error: &reqwest::Error) -> String {
    let mut message = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    message
}

pub fn command_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}
