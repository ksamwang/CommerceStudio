use async_trait::async_trait;
use commerce_contracts::*;
use commerce_core::{Repository, Result, error};
use sqlx::{
    Row, SqlitePool,
    sqlite::{
        SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteRow, SqliteSynchronous,
    },
};
use std::path::Path;

pub struct SqliteRepository {
    pool: SqlitePool,
}
fn storage_error(e: impl std::fmt::Display) -> commerce_core::Error {
    error("STORAGE_ERROR", e.to_string())
}
fn encode(value: &impl serde::Serialize) -> Result<String> {
    serde_json::to_string(value).map_err(storage_error)
}
fn status_key(status: TaskStatus) -> &'static str {
    match status {
        TaskStatus::Pending => "pending",
        TaskStatus::Running => "running",
        TaskStatus::WaitingForReview => "waiting_for_review",
        TaskStatus::Submitted => "submitted",
        TaskStatus::Completed => "completed",
        TaskStatus::Rejected => "rejected",
        TaskStatus::NeedsReconciliation => "needs_reconciliation",
    }
}
fn decode_task(row: &SqliteRow) -> Result<ListingTask> {
    let payload: String = row.try_get("payload").map_err(storage_error)?;
    let mut task: ListingTask = serde_json::from_str(&payload).map_err(storage_error)?;
    task.lease_owner = row.try_get("lease_owner").map_err(storage_error)?;
    task.lease_until = row.try_get("lease_until").map_err(storage_error)?;
    Ok(task)
}

impl SqliteRepository {
    pub async fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(storage_error)?;
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Full)
            .busy_timeout(std::time::Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .map_err(storage_error)?;
        sqlx::migrate!().run(&pool).await.map_err(storage_error)?;
        Ok(Self { pool })
    }
    pub async fn close(&self) {
        self.pool.close().await;
    }
}

#[async_trait]
impl Repository for SqliteRepository {
    async fn insert_product(&self, product: &Product) -> Result<()> {
        sqlx::query("INSERT INTO products(id, sku, payload) VALUES (?, ?, ?)")
            .bind(&product.id)
            .bind(&product.sku)
            .bind(encode(product)?)
            .execute(&self.pool)
            .await
            .map_err(storage_error)?;
        Ok(())
    }
    async fn product(&self, id: &str) -> Result<Option<Product>> {
        let row = sqlx::query("SELECT payload FROM products WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(storage_error)?;
        row.map(|r| {
            let text: String = r.try_get("payload").map_err(storage_error)?;
            serde_json::from_str(&text).map_err(storage_error)
        })
        .transpose()
    }
    async fn insert_task(&self, task: &ListingTask) -> Result<()> {
        sqlx::query("INSERT INTO workflow_runs(id, product_id, status, created_at, payload) VALUES (?, ?, ?, ?, ?)")
            .bind(&task.id).bind(&task.product_id).bind(status_key(task.status)).bind(task.created_at).bind(encode(task)?)
            .execute(&self.pool).await.map_err(storage_error)?;
        Ok(())
    }
    async fn task(&self, id: &str) -> Result<Option<ListingTask>> {
        let row =
            sqlx::query("SELECT payload, lease_owner, lease_until FROM workflow_runs WHERE id = ?")
                .bind(id)
                .fetch_optional(&self.pool)
                .await
                .map_err(storage_error)?;
        row.as_ref().map(decode_task).transpose()
    }
    async fn tasks(&self) -> Result<Vec<ListingTask>> {
        sqlx::query("SELECT payload, lease_owner, lease_until FROM workflow_runs ORDER BY created_at DESC, id DESC")
            .fetch_all(&self.pool).await.map_err(storage_error)?.iter().map(decode_task).collect()
    }
    async fn claim(&self, id: &str, owner: &str, now: i64, lease_ms: i64) -> Result<bool> {
        let result = sqlx::query("UPDATE workflow_runs SET lease_owner = ?, lease_until = ? WHERE id = ? AND (lease_owner IS NULL OR lease_until <= ?)")
            .bind(owner).bind(now + lease_ms).bind(id).bind(now).execute(&self.pool).await.map_err(storage_error)?;
        Ok(result.rows_affected() == 1)
    }
    async fn save_owned(&self, task: &ListingTask, owner: &str) -> Result<()> {
        let result = sqlx::query("UPDATE workflow_runs SET status = ?, lease_owner = ?, lease_until = ?, payload = ? WHERE id = ? AND lease_owner = ?")
            .bind(status_key(task.status)).bind(&task.lease_owner).bind(task.lease_until).bind(encode(task)?).bind(&task.id).bind(owner)
            .execute(&self.pool).await.map_err(storage_error)?;
        if result.rows_affected() != 1 {
            return Err(error("CLAIM_LOST", "任务执行权已经转移。"));
        }
        Ok(())
    }
    async fn approve(&self, request: &ApproveTask, now: i64) -> Result<ListingTask> {
        let existing = self
            .task(&request.task_id)
            .await?
            .ok_or_else(|| error("TASK_NOT_FOUND", "任务不存在。"))?;
        if existing.lease_owner.is_some() {
            return Err(error("TASK_BUSY", "任务正在执行。"));
        }
        if existing.status != TaskStatus::WaitingForReview || existing.draft_hash.is_none() {
            return Err(error("INVALID_TASK_STATE", "只有待审阅的草稿可以确认。"));
        }
        if existing.draft_hash.as_deref() != Some(&request.expected_draft_hash) {
            return Err(error("DRAFT_CHANGED", "草稿版本不匹配，请重新查看。"));
        }
        let original = encode(&existing)?;
        let mut task = existing;
        task.approved_hash = Some(request.expected_draft_hash.clone());
        task.updated_at = now;
        let result = sqlx::query("UPDATE workflow_runs SET payload = ? WHERE id = ? AND lease_owner IS NULL AND payload = ?")
            .bind(encode(&task)?).bind(&task.id).bind(original).execute(&self.pool).await.map_err(storage_error)?;
        if result.rows_affected() != 1 {
            return Err(error("TASK_BUSY", "任务状态已变化，请重新查看。"));
        }
        Ok(task)
    }
}
