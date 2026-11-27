use super::*;
#[derive(Default)]
pub struct MemorySecretStore(parking_lot::Mutex<std::collections::HashMap<String, String>>);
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
