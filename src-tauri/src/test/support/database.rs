use super::*;
impl Database {
    pub fn in_memory() -> AppResult<Self> {
        Self::initialize(SqlConnection::open_in_memory()?)
    }
}
