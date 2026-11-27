use crate::{
    crypto::{MemorySecretStore, SecretStore},
    db::Database,
    forge::{oauth::OAuthManager, types::*},
    models::Connection,
};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
pub fn connection(id: &str, kind: ForgeKind, base: &str) -> ForgeConnection {
    ForgeConnection {
        connection: Connection {
            id: id.into(),
            display_name: "Fixture".into(),
            base_url: base.into(),
            api_base_url: format!("{base}/api/v4/"),
            normalized_origin: base.into(),
            remote_user_id: Some("1".into()),
            remote_username: Some("fixture".into()),
            auth_state: "ready".into(),
            enabled: true,
            has_token: true,
            last_tested_at: None,
            last_success_at: None,
            last_error_code: None,
            created_at: String::new(),
            updated_at: String::new(),
        },
        forge: kind,
        auth_method: "oauth".into(),
        oauth_client_id: Some("fixture-client".into()),
        capabilities: if kind == ForgeKind::Gitlab {
            Capabilities::gitlab()
        } else {
            Capabilities::github(true)
        },
    }
}
pub fn auth(db: &Database, id: &str) -> (Arc<MemorySecretStore>, Arc<OAuthManager>) {
    let secrets = Arc::new(MemorySecretStore::default());
    secrets.set(&format!("forge:{id}:oauth"),&json!({"access_token":"fixture-access","refresh_token":"fixture-refresh","expires_at":null,"refresh_expires_at":null}).to_string()).unwrap();
    let oauth = Arc::new(OAuthManager::new(db.clone(), secrets.clone()).unwrap());
    (secrets, oauth)
}
pub struct Server {
    pub url: String,
    pub requests: Arc<Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Server {
    pub fn new(
        handler: impl Fn(&str, &str) -> (u16, Vec<(String, String)>, Value) + Send + 'static,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let base = url.clone();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let captured = requests.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = stop.clone();
        let thread = std::thread::spawn(move || {
            while !stopping.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).unwrap();
                        stream
                            .set_read_timeout(Some(Duration::from_secs(3)))
                            .unwrap();
                        let mut bytes = Vec::new();
                        let mut buffer = [0u8; 8192];
                        loop {
                            let n = stream.read(&mut buffer).unwrap_or(0);
                            if n == 0 {
                                break;
                            }
                            bytes.extend_from_slice(&buffer[..n]);
                            if let Some(boundary) = bytes.windows(4).position(|p| p == b"\r\n\r\n")
                            {
                                let head = String::from_utf8_lossy(&bytes[..boundary]);
                                let length = head
                                    .lines()
                                    .find_map(|line| {
                                        line.to_lowercase()
                                            .strip_prefix("content-length:")
                                            .and_then(|v| v.trim().parse::<usize>().ok())
                                    })
                                    .unwrap_or(0);
                                if bytes.len() >= boundary + 4 + length {
                                    break;
                                }
                            }
                        }
                        if bytes.is_empty() {
                            continue;
                        }
                        let request = String::from_utf8_lossy(&bytes).to_string();
                        captured.lock().push(request.clone());
                        let (status, headers, body) = handler(&base, &request);
                        let body = if status == 304 || status == 204 {
                            String::new()
                        } else {
                            body.to_string()
                        };
                        let mut response=format!("HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",body.len());
                        for (k, v) in headers {
                            response.push_str(&format!("{k}: {v}\r\n"));
                        }
                        response.push_str("\r\n");
                        response.push_str(&body);
                        let _ = stream.write_all(response.as_bytes());
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            url,
            requests,
            stop,
            thread: Some(thread),
        }
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            if let Err(error) = thread.join() {
                if !std::thread::panicking() {
                    std::panic::resume_unwind(error);
                }
            }
        }
    }
}
