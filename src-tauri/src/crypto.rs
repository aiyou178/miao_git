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
#[path = "test/support/secrets.rs"]
mod test_support;
#[cfg(test)]
pub(crate) use test_support::MemorySecretStore;
