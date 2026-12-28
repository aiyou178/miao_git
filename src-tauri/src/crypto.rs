use crate::error::AppResult;
use parking_lot::Mutex;
use std::collections::HashMap;
use zeroize::Zeroizing;
const SERVICE: &str = "app.aiyou178.miaogit";
const MAX_CACHED_SECRETS: usize = 64;
pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> AppResult<Option<Zeroizing<String>>>;
    fn set(&self, account: &str, secret: &str) -> AppResult<()>;
    fn delete(&self, account: &str) -> AppResult<()>;
}

#[derive(Debug, Default)]
struct RawKeyringSecretStore;

impl SecretStore for RawKeyringSecretStore {
    fn get(&self, account: &str) -> AppResult<Option<Zeroizing<String>>> {
        let entry = keyring::Entry::new(SERVICE, account)?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(Zeroizing::new(secret))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn set(&self, account: &str, secret: &str) -> AppResult<()> {
        keyring::Entry::new(SERVICE, account)?.set_password(secret)?;
        Ok(())
    }

    fn delete(&self, account: &str) -> AppResult<()> {
        let entry = keyring::Entry::new(SERVICE, account)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}

#[derive(Debug, Default)]
pub(crate) struct CachedSecretStore<S> {
    inner: S,
    cache: Mutex<HashMap<String, Option<Zeroizing<String>>>>,
}

impl<S> CachedSecretStore<S> {
    fn insert_cached(&self, account: &str, value: Option<Zeroizing<String>>) {
        let mut cache = self.cache.lock();
        if !cache.contains_key(account) && cache.len() >= MAX_CACHED_SECRETS {
            if let Some(evict) = cache.keys().next().cloned() {
                cache.remove(&evict);
            }
        }
        cache.insert(account.to_owned(), value);
    }
}

impl<S: SecretStore> SecretStore for CachedSecretStore<S> {
    fn get(&self, account: &str) -> AppResult<Option<Zeroizing<String>>> {
        if let Some(cached) = self.cache.lock().get(account).cloned() {
            return Ok(cached);
        }
        let value = self.inner.get(account)?;
        self.insert_cached(account, value.clone());
        Ok(value)
    }

    fn set(&self, account: &str, secret: &str) -> AppResult<()> {
        self.inner.set(account, secret)?;
        self.insert_cached(account, Some(Zeroizing::new(secret.to_owned())));
        Ok(())
    }

    fn delete(&self, account: &str) -> AppResult<()> {
        self.inner.delete(account)?;
        self.insert_cached(account, None);
        Ok(())
    }
}

#[derive(Debug, Default)]
pub struct KeyringSecretStore(CachedSecretStore<RawKeyringSecretStore>);

impl SecretStore for KeyringSecretStore {
    fn get(&self, account: &str) -> AppResult<Option<Zeroizing<String>>> {
        self.0.get(account)
    }

    fn set(&self, account: &str, secret: &str) -> AppResult<()> {
        self.0.set(account, secret)
    }

    fn delete(&self, account: &str) -> AppResult<()> {
        self.0.delete(account)
    }
}

#[cfg(test)]
#[path = "test/support/secrets.rs"]
mod test_support;
#[cfg(test)]
pub(crate) use test_support::MemorySecretStore;
#[cfg(test)]
#[path = "test/crypto.rs"]
mod tests;
