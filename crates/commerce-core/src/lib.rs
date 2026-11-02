use async_trait::async_trait;
use commerce_contracts::*;
use sha2::{Digest, Sha256};
use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;
pub mod soutu;

#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}
pub type Result<T> = std::result::Result<T, Error>;
pub fn error(code: &'static str, message: impl Into<String>) -> Error {
    Error {
        code,
        message: message.into(),
    }
}

#[async_trait]
pub trait Repository: Send + Sync {
    async fn insert_product(&self, product: &Product) -> Result<()>;
    async fn product(&self, id: &str) -> Result<Option<Product>>;
    async fn insert_task(&self, task: &ListingTask) -> Result<()>;
    async fn task(&self, id: &str) -> Result<Option<ListingTask>>;
    async fn tasks(&self) -> Result<Vec<ListingTask>>;
    async fn claim(&self, id: &str, owner: &str, now: i64, lease_ms: i64) -> Result<bool>;
    async fn save_owned(&self, task: &ListingTask, owner: &str) -> Result<()>;
    async fn approve(&self, request: &ApproveTask, now: i64) -> Result<ListingTask>;
}

#[async_trait]
pub trait PlatformConnector: Send + Sync {
    fn id(&self) -> &str;
    async fn submit(
        &self,
        draft: &ListingDraft,
        store_id: &str,
        operation_key: &str,
    ) -> Result<Submission>;
    async fn reconcile(&self, operation_key: &str) -> Result<Option<Submission>>;
}

pub trait Clock: Send + Sync {
    fn now(&self) -> i64;
}
pub struct SystemClock;
impl Clock for SystemClock {
    fn now(&self) -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock before epoch")
            .as_millis() as i64
    }
}

pub struct CommerceService {
    repository: Arc<dyn Repository>,
    connector: Arc<dyn PlatformConnector>,
    clock: Arc<dyn Clock>,
    lease_ms: i64,
}

impl CommerceService {
    pub fn new(repository: Arc<dyn Repository>, connector: Arc<dyn PlatformConnector>) -> Self {
        Self {
            repository,
            connector,
            clock: Arc::new(SystemClock),
            lease_ms: 60_000,
        }
    }
    pub fn with_clock(mut self, clock: Arc<dyn Clock>, lease_ms: i64) -> Self {
        self.clock = clock;
        self.lease_ms = lease_ms.max(1);
        self
    }
    pub async fn create_product(&self, input: CreateProduct) -> Result<Product> {
        let sku = input.sku.trim().to_owned();
        let name = input.name.trim().to_owned();
        if sku.is_empty()
            || sku.chars().count() > 80
            || name.is_empty()
            || name.chars().count() > 200
        {
            return Err(error("INVALID_PRODUCT", "SKU 或商品名称为空或过长。"));
        }
        if input.currency.len() != 3
            || !input.currency.bytes().all(|b| b.is_ascii_uppercase())
            || input.price_minor > 9_007_199_254_740_991
        {
            return Err(error(
                "INVALID_PRODUCT",
                "货币应为三位大写代码；金额必须使用可精确表示的最小货币单位。",
            ));
        }
        let product = Product {
            id: Uuid::new_v4().to_string(),
            revision: 1,
            sku,
            name,
            price_minor: input.price_minor,
            currency: input.currency,
            created_at: self.clock.now(),
        };
        self.repository.insert_product(&product).await?;
        Ok(product)
    }
    pub async fn create_task(&self, input: CreateTask) -> Result<ListingTask> {
        if input.store_id.trim().is_empty() {
            return Err(error("INVALID_STORE", "店铺标识不能为空。"));
        }
        let product = self
            .repository
            .product(&input.product_id)
            .await?
            .ok_or_else(|| error("PRODUCT_NOT_FOUND", "商品不存在。"))?;
        let id = Uuid::new_v4().to_string();
        let now = self.clock.now();
        let task = ListingTask {
            id: id.clone(),
            definition_id: "listing".into(),
            definition_version: 1,
            connector_id: self.connector.id().into(),
            store_id: input.store_id,
            product_id: product.id.clone(),
            input: product,
            status: TaskStatus::Pending,
            draft: None,
            draft_hash: None,
            approved_hash: None,
            submission: None,
            last_error: None,
            lease_owner: None,
            lease_until: None,
            created_at: now,
            updated_at: now,
            steps: ["prepare", "submit"]
                .into_iter()
                .map(|step| StepRecord {
                    id: step.into(),
                    status: StepStatus::Pending,
                    attempts: 0,
                    operation_key: format!("{id}:{step}:v1"),
                })
                .collect(),
        };
        self.repository.insert_task(&task).await?;
        Ok(task)
    }
    pub async fn task(&self, id: &str) -> Result<ListingTask> {
        self.repository
            .task(id)
            .await?
            .ok_or_else(|| error("TASK_NOT_FOUND", "任务不存在。"))
    }
    pub async fn tasks(&self) -> Result<Vec<ListingTask>> {
        self.repository.tasks().await
    }
    pub async fn approve(&self, request: ApproveTask) -> Result<ListingTask> {
        self.repository.approve(&request, self.clock.now()).await
    }

    async fn persist(&self, task: &mut ListingTask, owner: &str, release: bool) -> Result<()> {
        task.updated_at = self.clock.now();
        if release {
            task.lease_owner = None;
            task.lease_until = None;
        }
        self.repository.save_owned(task, owner).await
    }

    pub async fn advance(&self, id: &str) -> Result<ListingTask> {
        let existing = self.task(id).await?;
        if matches!(
            existing.status,
            TaskStatus::Completed | TaskStatus::Rejected
        ) {
            return Ok(existing);
        }
        if existing.definition_id != "listing"
            || existing.definition_version != 1
            || existing.connector_id != self.connector.id()
        {
            return Err(error("UNSUPPORTED_WORKFLOW", "流程版本或连接器不匹配。"));
        }
        let owner = Uuid::new_v4().to_string();
        if !self
            .repository
            .claim(id, &owner, self.clock.now(), self.lease_ms)
            .await?
        {
            return Err(error("TASK_BUSY", "任务已有执行器持有，请稍后重试。"));
        }
        let mut task = self.task(id).await?;
        let result = self.advance_owned(&mut task, &owner).await;
        // On uncertain submission, advance_owned records reconciliation state before release.
        let release = self.persist(&mut task, &owner, true).await;
        result?;
        release?;
        Ok(task)
    }

    async fn advance_owned(&self, task: &mut ListingTask, owner: &str) -> Result<()> {
        if matches!(task.status, TaskStatus::Completed | TaskStatus::Rejected) {
            return Ok(());
        }
        if task.steps.len() != 2 || task.steps[0].id != "prepare" || task.steps[1].id != "submit" {
            return Err(error("INVALID_CHECKPOINT", "步骤记录不符合当前流程定义。"));
        }
        if task.steps[0].status != StepStatus::Completed {
            task.steps[0].status = StepStatus::Running;
            task.steps[0].attempts += 1;
            task.status = TaskStatus::Running;
            self.persist(task, owner, false).await?;
            let draft = ListingDraft {
                sku: task.input.sku.clone(),
                title: task.input.name.clone(),
                price_minor: task.input.price_minor,
                currency: task.input.currency.clone(),
            };
            task.draft_hash = Some(format!(
                "{:x}",
                Sha256::digest(
                    serde_json::to_vec(&draft)
                        .map_err(|e| error("SERIALIZATION", e.to_string()))?
                )
            ));
            task.draft = Some(draft);
            task.steps[0].status = StepStatus::Completed;
            task.status = TaskStatus::WaitingForReview;
            return Ok(());
        }
        if task.draft_hash.is_none() || task.approved_hash != task.draft_hash {
            task.status = TaskStatus::WaitingForReview;
            return Ok(());
        }
        let operation_key = task.steps[1].operation_key.clone();
        let outcome = if task.steps[1].status != StepStatus::Pending
            || matches!(
                task.status,
                TaskStatus::NeedsReconciliation | TaskStatus::Submitted
            ) {
            self.connector.reconcile(&operation_key).await
        } else {
            let draft = task
                .draft
                .clone()
                .ok_or_else(|| error("INVALID_CHECKPOINT", "缺少已确认的草稿。"))?;
            task.steps[1].status = StepStatus::Running;
            task.steps[1].attempts += 1;
            task.status = TaskStatus::Running;
            self.persist(task, owner, false).await?;
            self.connector
                .submit(&draft, &task.store_id, &operation_key)
                .await
                .map(Some)
        };
        match outcome {
            Ok(Some(receipt)) => {
                task.status = match receipt.status {
                    SubmissionStatus::Published => TaskStatus::Completed,
                    SubmissionStatus::Rejected => TaskStatus::Rejected,
                    SubmissionStatus::Accepted | SubmissionStatus::Processing => {
                        TaskStatus::Submitted
                    }
                };
                task.steps[1].status = StepStatus::Completed;
                task.submission = Some(receipt);
                task.last_error = None;
            }
            Ok(None) => {
                task.status = TaskStatus::NeedsReconciliation;
                task.last_error =
                    Some("平台结果尚未核实，保留任务等待进一步查询；不会自动重复发布。".into());
            }
            Err(failure) => {
                task.status = TaskStatus::NeedsReconciliation;
                task.last_error = Some(failure.message);
            }
        }
        Ok(())
    }
}
