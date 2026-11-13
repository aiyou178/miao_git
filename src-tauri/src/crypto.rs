use crate::error::AppResult;
use zeroize::Zeroizing;
const SERVICE: &str = "app.aiyou178.miaogit";
pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> AppResult<Option<Zeroizing<String>>>;
    fn set(&self, account: &str, secret: &str) -> AppResult<()>;
    fn delete(&self, account: &str) -> AppResult<()>;
}

#[derive(Debug, Default)]
pub struct KeyringSecretStore;

impl SecretStore for KeyringSecretStore {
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

#[cfg(test)]
#[derive(Default)]
pub struct MemorySecretStore(parking_lot::Mutex<std::collections::HashMap<String, String>>);
#[cfg(test)]
impl SecretStore for MemorySecretStore {
    fn get(&self, account: &str) -> AppResult<Option<Zeroizing<String>>> {
        Ok(self.0.lock().get(account).cloned().map(Zeroizing::new))
    }
    fn set(&self, account: &str, secret: &str) -> AppResult<()> {
        self.0.lock().insert(account.into(), secret.into());
        Ok(())
    }
    fn delete(&self, account: &str) -> AppResult<()> {
        self.0.lock().remove(account);
        Ok(())
    }
}
