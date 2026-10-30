use async_trait::async_trait;
use commerce_contracts::*;
use commerce_core::{PlatformConnector, Result, error};
use sha2::{Digest, Sha256};
use sqlx::{
    Row, SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
};
use std::path::Path;
use uuid::Uuid;

pub struct MockConnector {
    pool: SqlitePool,
}
fn storage_error(e: impl std::fmt::Display) -> commerce_core::Error {
    error("MOCK_STORAGE_ERROR", e.to_string())
}
impl MockConnector {
    pub async fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(storage_error)?;
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Full)
            .busy_timeout(std::time::Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .map_err(storage_error)?;
        sqlx::query("CREATE TABLE IF NOT EXISTS receipts(operation_key TEXT PRIMARY KEY, input_hash TEXT NOT NULL, receipt TEXT NOT NULL)")
            .execute(&pool).await.map_err(storage_error)?;
        Ok(Self { pool })
    }
    pub async fn count(&self) -> Result<i64> {
        sqlx::query_scalar("SELECT COUNT(*) FROM receipts")
            .fetch_one(&self.pool)
            .await
            .map_err(storage_error)
    }
    pub async fn close(&self) {
        self.pool.close().await;
    }
}
#[async_trait]
impl PlatformConnector for MockConnector {
    fn id(&self) -> &str {
        "mock"
    }
    async fn submit(
        &self,
        draft: &ListingDraft,
        store_id: &str,
        operation_key: &str,
    ) -> Result<Submission> {
        let payload = serde_json::to_vec(&(draft, store_id)).map_err(storage_error)?;
        let hash = format!("{:x}", Sha256::digest(payload));
        let receipt = Submission {
            id: format!("mock-{}", Uuid::new_v4()),
            platform: "mock".into(),
            status: SubmissionStatus::Published,
            operation_key: operation_key.into(),
        };
        sqlx::query("INSERT INTO receipts VALUES (?, ?, ?) ON CONFLICT(operation_key) DO NOTHING")
            .bind(operation_key)
            .bind(&hash)
            .bind(serde_json::to_string(&receipt).map_err(storage_error)?)
            .execute(&self.pool)
            .await
            .map_err(storage_error)?;
        let row = sqlx::query("SELECT input_hash, receipt FROM receipts WHERE operation_key = ?")
            .bind(operation_key)
            .fetch_one(&self.pool)
            .await
            .map_err(storage_error)?;
        let original_hash: String = row.try_get("input_hash").map_err(storage_error)?;
        if original_hash != hash {
            return Err(error(
                "IDEMPOTENCY_CONFLICT",
                "同一操作标识不能用于不同内容。",
            ));
        }
        let receipt: String = row.try_get("receipt").map_err(storage_error)?;
        serde_json::from_str(&receipt).map_err(storage_error)
    }
    async fn reconcile(&self, operation_key: &str) -> Result<Option<Submission>> {
        let row = sqlx::query("SELECT receipt FROM receipts WHERE operation_key = ?")
            .bind(operation_key)
            .fetch_optional(&self.pool)
            .await
            .map_err(storage_error)?;
        row.map(|r| {
            let text: String = r.try_get("receipt").map_err(storage_error)?;
            serde_json::from_str(&text).map_err(storage_error)
        })
        .transpose()
    }
}
