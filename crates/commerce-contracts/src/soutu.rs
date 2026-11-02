use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoutuBinding {
    pub connection_id: String,
    pub generation: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoutuProduct {
    pub item_id: String,
    pub seller_id: String,
    pub title: String,
    pub main_images: Vec<String>,
    pub detail_images: Vec<String>,
    // Read old snapshots without collecting these fields for new tasks.
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub specifications: Value,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub attributes: Value,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub item: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoutuRules {
    pub title_min: usize,
    pub title_max: usize,
    pub body_min: usize,
    pub body_max: usize,
    pub images_min: usize,
    pub images_max: usize,
    pub max_bytes: u64,
    pub max_width: u32,
    pub max_height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateSoutu {
    pub session_id: String,
    pub operation_key: String,
    pub binding: SoutuBinding,
    pub product: SoutuProduct,
    #[serde(default)]
    pub rules: Option<SoutuRules>,
    pub references: Vec<ImageReference>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoutuImage {
    pub attachment_id: String,
    pub sha256: String,
    pub name: String,
    pub media_type: String,
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
}
use crate::ImageReference;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoutuDraft {
    pub title: String,
    pub body: String,
    pub images: Vec<SoutuImage>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SoutuStatus {
    Prepared,
    Uploading,
    Checking,
    Submitting,
    Verifying,
    Published,
    Paused,
    NeedsReconciliation,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoutuUploaded {
    pub index: usize,
    pub file_id: String,
    pub url: String,
    pub width: u32,
    pub height: u32,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoutuDuplicate {
    pub index: usize,
    pub request_id: String,
    pub complete: bool,
    pub duplicate: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SoutuTask {
    pub id: String,
    pub definition_version: u32,
    pub input: CreateSoutu,
    pub draft: Option<SoutuDraft>,
    pub status: SoutuStatus,
    pub run_id: Option<String>,
    pub uploaded: Vec<SoutuUploaded>,
    pub duplicates: Vec<SoutuDuplicate>,
    pub active_upload: Option<usize>,
    pub request_id: Option<String>,
    pub content_id: Option<String>,
    pub message: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    pub checkpoints: Vec<SoutuCheckpoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SoutuCheckpoint {
    pub stage: String,
    pub at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoutuKey {
    pub session_id: String,
    pub task_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoutuOperation {
    pub session_id: String,
    pub operation_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartSoutu {
    pub session_id: String,
    pub task_id: String,
    pub binding: SoutuBinding,
    pub draft: SoutuDraft,
    pub rules: SoutuRules,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "event", rename_all = "snake_case", deny_unknown_fields)]
pub enum SoutuEvent {
    UploadIntent { index: usize },
    Uploaded { image: SoutuUploaded },
    Duplicate { result: SoutuDuplicate },
    Submit { request_id: String },
    Submitted { content_id: String, item_id: String },
    Verified { content_id: String, item_id: String },
    Pause { message: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateSoutu {
    pub session_id: String,
    pub task_id: String,
    pub run_id: String,
    pub change: SoutuEvent,
}
