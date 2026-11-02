use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
mod images;
pub use images::*;
mod skills;
pub use skills::*;
mod soutu;
pub use soutu::*;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateProduct {
    pub sku: String,
    pub name: String,
    pub price_minor: u64,
    pub currency: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Product {
    pub id: String,
    pub revision: u32,
    pub sku: String,
    pub name: String,
    pub price_minor: u64,
    pub currency: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListingDraft {
    pub sku: String,
    pub title: String,
    pub price_minor: u64,
    pub currency: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SubmissionStatus {
    Accepted,
    Processing,
    Published,
    Rejected,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Submission {
    pub id: String,
    pub platform: String,
    pub status: SubmissionStatus,
    pub operation_key: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Pending,
    Running,
    WaitingForReview,
    Submitted,
    Completed,
    Rejected,
    NeedsReconciliation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Pending,
    Running,
    Completed,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StepRecord {
    pub id: String,
    pub status: StepStatus,
    pub attempts: u32,
    pub operation_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListingTask {
    pub id: String,
    pub definition_id: String,
    pub definition_version: u32,
    pub connector_id: String,
    pub store_id: String,
    pub product_id: String,
    pub input: Product,
    pub status: TaskStatus,
    pub draft: Option<ListingDraft>,
    pub draft_hash: Option<String>,
    pub approved_hash: Option<String>,
    pub submission: Option<Submission>,
    pub last_error: Option<String>,
    pub lease_owner: Option<String>,
    pub lease_until: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
    pub steps: Vec<StepRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateTask {
    pub product_id: String,
    pub store_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskId {
    pub task_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApproveTask {
    pub task_id: String,
    pub expected_draft_hash: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Empty {}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    pub protocol_version: u32,
    pub application_version: String,
    pub mode: String,
    pub connector: Option<String>,
}

#[derive(JsonSchema)]
pub struct Method<P, R> {
    pub params: P,
    pub result: R,
}

/// Type-generation input only. Method names and payloads originate in Rust.
#[derive(JsonSchema)]
pub struct CommerceProtocol {
    #[serde(rename = "soutu.find")]
    pub soutu_find: Method<SoutuOperation, Option<SoutuTask>>,
    #[serde(rename = "soutu.create")]
    pub soutu_create: Method<CreateSoutu, SoutuTask>,
    #[serde(rename = "soutu.get")]
    pub soutu_get: Method<SoutuKey, SoutuTask>,
    #[serde(rename = "soutu.start")]
    pub soutu_start: Method<StartSoutu, SoutuTask>,
    #[serde(rename = "soutu.update")]
    pub soutu_update: Method<UpdateSoutu, SoutuTask>,
    #[serde(rename = "skill.iconInfo")]
    pub skill_icon_info: Method<SkillPath, Option<SkillIcon>>,
    #[serde(rename = "skill.iconRead")]
    pub skill_icon_read: Method<SkillPath, SkillIconImage>,
    #[serde(rename = "skill.iconSet")]
    pub skill_icon_set: Method<SetSkillIcon, SkillDocument>,
    #[serde(rename = "skill.scan")]
    pub skill_scan: Method<SkillRoots, Vec<SkillFile>>,
    #[serde(rename = "skill.read")]
    pub skill_read: Method<SkillPath, SkillDocument>,
    #[serde(rename = "skill.write")]
    pub skill_write: Method<WriteSkill, SkillDocument>,
    #[serde(rename = "skill.toggle")]
    pub skill_toggle: Method<ChangeSkill, SkillDocument>,
    #[serde(rename = "skill.remove")]
    pub skill_remove: Method<ChangeSkill, Empty>,
    #[serde(rename = "skill.import")]
    pub skill_import: Method<ImportSkill, SkillDocument>,
    #[serde(rename = "image.catalogCache")]
    pub image_catalog_cache: Method<Empty, Vec<ImageCatalogCache>>,
    #[serde(rename = "image.cacheCatalog")]
    pub image_cache_catalog: Method<CacheImageCatalog, ImageCatalogCache>,
    #[serde(rename = "image.preferences")]
    pub image_preferences: Method<Empty, ImagePreferences>,
    #[serde(rename = "image.select")]
    pub image_select: Method<SetImageModel, ImagePreferences>,
    #[serde(rename = "image.create")]
    pub image_create: Method<CreateImageJob, ImageJob>,
    #[serde(rename = "image.list")]
    pub image_list: Method<ImageSession, Vec<ImageJob>>,
    #[serde(rename = "image.get")]
    pub image_get: Method<ImageJobKey, ImageJob>,
    #[serde(rename = "image.claim")]
    pub image_claim: Method<ImageJobKey, ImageJob>,
    #[serde(rename = "image.cancel")]
    pub image_cancel: Method<ImageJobKey, ImageJob>,
    #[serde(rename = "image.settle")]
    pub image_settle: Method<SettleImageJob, ImageJob>,
    #[serde(rename = "core.health")]
    pub health: Method<Empty, Health>,
    #[serde(rename = "product.create")]
    pub product_create: Method<CreateProduct, Product>,
    #[serde(rename = "task.create")]
    pub task_create: Method<CreateTask, ListingTask>,
    #[serde(rename = "task.get")]
    pub task_get: Method<TaskId, ListingTask>,
    #[serde(rename = "task.list")]
    pub task_list: Method<Empty, Vec<ListingTask>>,
    #[serde(rename = "task.advance")]
    pub task_advance: Method<TaskId, ListingTask>,
    #[serde(rename = "task.approve")]
    pub task_approve: Method<ApproveTask, ListingTask>,
}
