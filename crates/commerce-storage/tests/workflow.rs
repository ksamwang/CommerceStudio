use async_trait::async_trait;
use commerce_connector_mock::MockConnector;
use commerce_contracts::*;
use commerce_core::{Clock, CommerceService, PlatformConnector, Repository, Result, error};
use commerce_storage::SqliteRepository;
use std::sync::{
    Arc,
    atomic::{AtomicI64, AtomicUsize, Ordering},
};

struct TestClock(AtomicI64);
impl Clock for TestClock {
    fn now(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }
}
fn input() -> CreateProduct {
    CreateProduct {
        sku: "DEMO-001".into(),
        name: "示例商品".into(),
        price_minor: 12900,
        currency: "CNY".into(),
    }
}
async fn ready(service: &CommerceService) -> ListingTask {
    let product = service.create_product(input()).await.unwrap();
    let task = service
        .create_task(CreateTask {
            product_id: product.id,
            store_id: "demo-store".into(),
        })
        .await
        .unwrap();
    service.advance(&task.id).await.unwrap()
}
async fn approve(service: &CommerceService, task: &ListingTask) {
    service
        .approve(ApproveTask {
            task_id: task.id.clone(),
            expected_draft_hash: task.draft_hash.clone().unwrap(),
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn restart_preserves_review_and_completed_steps() {
    let dir = tempfile::tempdir().unwrap();
    let repository = Arc::new(
        SqliteRepository::open(&dir.path().join("commerce.sqlite"))
            .await
            .unwrap(),
    );
    let connector = Arc::new(
        MockConnector::open(&dir.path().join("platform.sqlite"))
            .await
            .unwrap(),
    );
    let service = CommerceService::new(repository.clone(), connector.clone());
    let task = ready(&service).await;
    assert_eq!(task.status, TaskStatus::WaitingForReview);
    repository.close().await;
    let reopened = Arc::new(
        SqliteRepository::open(&dir.path().join("commerce.sqlite"))
            .await
            .unwrap(),
    );
    let service = CommerceService::new(reopened.clone(), connector.clone());
    let restored = service.task(&task.id).await.unwrap();
    assert_eq!(restored.draft, task.draft);
    approve(&service, &restored).await;
    let completed = service.advance(&task.id).await.unwrap();
    assert_eq!(completed.status, TaskStatus::Completed);
    assert_eq!(completed.steps[0].attempts, 1);
    let repeated = service.advance(&task.id).await.unwrap();
    assert_eq!(
        repeated.submission.unwrap().id,
        completed.submission.unwrap().id
    );
    assert_eq!(connector.count().await.unwrap(), 1);
    reopened.close().await;
    connector.close().await;
}

#[tokio::test]
async fn restart_after_external_effect_reconciles_without_resubmission() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("commerce.sqlite");
    let repository = Arc::new(SqliteRepository::open(&path).await.unwrap());
    let connector = Arc::new(
        MockConnector::open(&dir.path().join("platform.sqlite"))
            .await
            .unwrap(),
    );
    let clock = Arc::new(TestClock(AtomicI64::new(1000)));
    let service =
        CommerceService::new(repository.clone(), connector.clone()).with_clock(clock.clone(), 100);
    let task = ready(&service).await;
    approve(&service, &task).await;
    assert!(
        repository
            .claim(&task.id, "crashed-worker", 1000, 100)
            .await
            .unwrap()
    );
    let mut interrupted = service.task(&task.id).await.unwrap();
    interrupted.steps[1].status = StepStatus::Running;
    interrupted.steps[1].attempts = 1;
    interrupted.status = TaskStatus::Running;
    repository
        .save_owned(&interrupted, "crashed-worker")
        .await
        .unwrap();
    connector
        .submit(
            interrupted.draft.as_ref().unwrap(),
            &interrupted.store_id,
            &interrupted.steps[1].operation_key,
        )
        .await
        .unwrap();
    // Only the intent and external receipt exist; no successful task checkpoint was saved.
    repository.close().await;
    clock.0.store(2000, Ordering::SeqCst);
    let reopened = Arc::new(SqliteRepository::open(&path).await.unwrap());
    let service = CommerceService::new(reopened.clone(), connector.clone()).with_clock(clock, 100);
    let recovered = service.advance(&task.id).await.unwrap();
    assert_eq!(recovered.status, TaskStatus::Completed);
    assert_eq!(recovered.steps[1].attempts, 1);
    assert_eq!(connector.count().await.unwrap(), 1);
    reopened.close().await;
    connector.close().await;
}

struct UncertainConnector {
    inner: Arc<MockConnector>,
    accepted: bool,
    calls: AtomicUsize,
}
#[async_trait]
impl PlatformConnector for UncertainConnector {
    fn id(&self) -> &str {
        "mock"
    }
    async fn submit(&self, draft: &ListingDraft, store: &str, key: &str) -> Result<Submission> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if self.accepted {
            self.inner.submit(draft, store, key).await?;
        }
        Err(error("CONNECTION_LOST", "模拟回执丢失"))
    }
    async fn reconcile(&self, key: &str) -> Result<Option<Submission>> {
        self.inner.reconcile(key).await
    }
}

#[tokio::test]
async fn lost_response_is_reconciled_and_unknown_outcome_is_not_retried() {
    for accepted in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let repository = Arc::new(
            SqliteRepository::open(&dir.path().join("commerce.sqlite"))
                .await
                .unwrap(),
        );
        let platform = Arc::new(
            MockConnector::open(&dir.path().join("platform.sqlite"))
                .await
                .unwrap(),
        );
        let connector = Arc::new(UncertainConnector {
            inner: platform.clone(),
            accepted,
            calls: AtomicUsize::new(0),
        });
        let service = CommerceService::new(repository.clone(), connector.clone());
        let task = ready(&service).await;
        approve(&service, &task).await;
        assert_eq!(
            service.advance(&task.id).await.unwrap().status,
            TaskStatus::NeedsReconciliation
        );
        let result = service.advance(&task.id).await.unwrap();
        assert_eq!(
            result.status,
            if accepted {
                TaskStatus::Completed
            } else {
                TaskStatus::NeedsReconciliation
            }
        );
        assert_eq!(connector.calls.load(Ordering::SeqCst), 1);
        assert_eq!(platform.count().await.unwrap(), i64::from(accepted));
        repository.close().await;
        platform.close().await;
    }
}

struct AcceptedConnector(Arc<MockConnector>);
#[async_trait]
impl PlatformConnector for AcceptedConnector {
    fn id(&self) -> &str {
        "mock"
    }
    async fn submit(&self, draft: &ListingDraft, store: &str, key: &str) -> Result<Submission> {
        let mut receipt = self.0.submit(draft, store, key).await?;
        receipt.status = SubmissionStatus::Accepted;
        Ok(receipt)
    }
    async fn reconcile(&self, key: &str) -> Result<Option<Submission>> {
        self.0.reconcile(key).await
    }
}

#[tokio::test]
async fn accepted_submission_is_not_reported_as_published() {
    let dir = tempfile::tempdir().unwrap();
    let repository = Arc::new(
        SqliteRepository::open(&dir.path().join("commerce.sqlite"))
            .await
            .unwrap(),
    );
    let platform = Arc::new(
        MockConnector::open(&dir.path().join("platform.sqlite"))
            .await
            .unwrap(),
    );
    let service = CommerceService::new(
        repository.clone(),
        Arc::new(AcceptedConnector(platform.clone())),
    );
    let task = ready(&service).await;
    approve(&service, &task).await;
    assert_eq!(
        service.advance(&task.id).await.unwrap().status,
        TaskStatus::Submitted
    );
    assert_eq!(
        service.advance(&task.id).await.unwrap().status,
        TaskStatus::Completed
    );
    assert_eq!(platform.count().await.unwrap(), 1);
    repository.close().await;
    platform.close().await;
}

#[tokio::test]
async fn claims_are_exclusive_and_stale_workers_cannot_commit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("commerce.sqlite");
    let first = Arc::new(SqliteRepository::open(&path).await.unwrap());
    let second = SqliteRepository::open(&path).await.unwrap();
    let platform = Arc::new(
        MockConnector::open(&dir.path().join("platform.sqlite"))
            .await
            .unwrap(),
    );
    let service = CommerceService::new(first.clone(), platform.clone());
    let task = ready(&service).await;
    assert!(first.claim(&task.id, "first", 1000, 100).await.unwrap());
    let stale = first.task(&task.id).await.unwrap().unwrap();
    assert!(!second.claim(&task.id, "second", 1050, 100).await.unwrap());
    assert!(second.claim(&task.id, "second", 1101, 100).await.unwrap());
    assert_eq!(
        first.save_owned(&stale, "first").await.unwrap_err().code,
        "CLAIM_LOST"
    );
    first.close().await;
    second.close().await;
    platform.close().await;
}

#[tokio::test]
async fn review_is_bound_to_the_draft_and_unapproved_tasks_do_not_publish() {
    let dir = tempfile::tempdir().unwrap();
    let repository = Arc::new(
        SqliteRepository::open(&dir.path().join("commerce.sqlite"))
            .await
            .unwrap(),
    );
    let platform = Arc::new(
        MockConnector::open(&dir.path().join("platform.sqlite"))
            .await
            .unwrap(),
    );
    let service = CommerceService::new(repository.clone(), platform.clone());
    let task = ready(&service).await;
    assert_eq!(
        service
            .approve(ApproveTask {
                task_id: task.id.clone(),
                expected_draft_hash: "stale".into()
            })
            .await
            .unwrap_err()
            .code,
        "DRAFT_CHANGED"
    );
    assert_eq!(
        service.advance(&task.id).await.unwrap().status,
        TaskStatus::WaitingForReview
    );
    assert_eq!(platform.count().await.unwrap(), 0);
    let mut invalid = input();
    invalid.currency = "cny".into();
    assert_eq!(
        service.create_product(invalid).await.unwrap_err().code,
        "INVALID_PRODUCT"
    );
    repository.close().await;
    platform.close().await;
}
