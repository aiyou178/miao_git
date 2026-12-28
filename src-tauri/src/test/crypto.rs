use super::*;
use crate::error::AppError;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

#[derive(Default)]
struct CountingSecretStore {
    values: Mutex<HashMap<String, String>>,
    gets: AtomicUsize,
    sets: AtomicUsize,
    deletes: AtomicUsize,
    fail_get: AtomicBool,
}

impl SecretStore for CountingSecretStore {
    fn get(&self, account: &str) -> AppResult<Option<Zeroizing<String>>> {
        self.gets.fetch_add(1, Ordering::SeqCst);
        if self.fail_get.load(Ordering::SeqCst) {
            return Err(AppError::Runtime("keychain busy".into()));
        }
        Ok(self.values.lock().get(account).cloned().map(Zeroizing::new))
    }

    fn set(&self, account: &str, secret: &str) -> AppResult<()> {
        self.sets.fetch_add(1, Ordering::SeqCst);
        self.values
            .lock()
            .insert(account.to_owned(), secret.to_owned());
        Ok(())
    }

    fn delete(&self, account: &str) -> AppResult<()> {
        self.deletes.fetch_add(1, Ordering::SeqCst);
        self.values.lock().remove(account);
        Ok(())
    }
}

fn cached(inner: CountingSecretStore) -> CachedSecretStore<CountingSecretStore> {
    CachedSecretStore {
        inner,
        cache: Mutex::new(HashMap::new()),
    }
}

#[test]
fn cached_secret_store_caches_present_and_absent_entries_without_caching_errors() {
    let inner = CountingSecretStore::default();
    inner
        .values
        .lock()
        .insert("token-a".into(), "secret-1".into());
    let store = cached(inner);

    assert_eq!(
        store.get("token-a").unwrap().as_deref().map(String::as_str),
        Some("secret-1")
    );
    assert_eq!(
        store.get("token-a").unwrap().as_deref().map(String::as_str),
        Some("secret-1")
    );
    assert_eq!(store.inner.gets.load(Ordering::SeqCst), 1);

    assert!(store.get("missing").unwrap().is_none());
    assert!(store.get("missing").unwrap().is_none());
    assert_eq!(store.inner.gets.load(Ordering::SeqCst), 2);

    store.inner.fail_get.store(true, Ordering::SeqCst);
    assert!(store.get("transient").is_err());
    assert_eq!(store.inner.gets.load(Ordering::SeqCst), 3);

    store.inner.fail_get.store(false, Ordering::SeqCst);
    store
        .inner
        .values
        .lock()
        .insert("transient".into(), "recovered".into());
    assert_eq!(
        store
            .get("transient")
            .unwrap()
            .as_deref()
            .map(String::as_str),
        Some("recovered")
    );
    assert_eq!(store.inner.gets.load(Ordering::SeqCst), 4);

    store.set("token-a", "secret-2").unwrap();
    assert_eq!(store.inner.sets.load(Ordering::SeqCst), 1);
    assert_eq!(
        store.get("token-a").unwrap().as_deref().map(String::as_str),
        Some("secret-2")
    );
    assert_eq!(store.inner.gets.load(Ordering::SeqCst), 4);

    store.delete("token-a").unwrap();
    assert_eq!(store.inner.deletes.load(Ordering::SeqCst), 1);
    assert!(store.get("token-a").unwrap().is_none());
    assert_eq!(store.inner.gets.load(Ordering::SeqCst), 4);
}

#[test]
fn cached_secret_store_bounds_entry_count() {
    let store = cached(CountingSecretStore::default());
    for index in 0..(MAX_CACHED_SECRETS + 16) {
        let account = format!("acct-{index}");
        store.set(&account, "value").unwrap();
    }
    assert!(store.cache.lock().len() <= MAX_CACHED_SECRETS);
}
