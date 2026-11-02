use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImageProtocol {
    OpenaiImages,
    GeminiContent,
    GeminiInteractions,
    GeminiImagen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageModel {
    pub provider: String,
    pub model: String,
    pub protocol: ImageProtocol,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CachedImageModel {
    pub model: String,
    pub protocol: ImageProtocol,
    pub label: String,
}

/// Discovery metadata only. The fingerprint is opaque; never store credentials here.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CacheImageCatalog {
    pub provider: String,
    pub fingerprint: String,
    pub models: Vec<CachedImageModel>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageCatalogCache {
    pub catalog: CacheImageCatalog,
    pub checked_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImagePreferences {
    pub default_model: Option<ImageModel>,
    pub sessions: std::collections::BTreeMap<String, ImageModel>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetImageModel {
    /// None changes the application default; Some changes only this session.
    pub session_id: Option<String>,
    /// None clears the selection, allowing the application default to apply.
    pub selection: Option<ImageModel>,
}

/// Harness reference metadata, never a file path or encoded image bytes.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageReference {
    pub attachment_id: String,
    pub media_type: String,
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageOriginal {
    pub attachment_id: String,
    pub bytes: u64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageAsset {
    pub preview: ImageReference,
    pub original: ImageOriginal,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageOptions {
    pub size: Option<String>,
    pub aspect_ratio: Option<String>,
    pub quality: Option<String>,
    pub background: Option<String>,
    pub output_format: Option<String>,
    pub count: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateImageJob {
    pub session_id: String,
    pub operation_key: String,
    pub selection: Option<ImageModel>,
    /// Credential-free endpoint snapshot, resolved by Host before admission.
    pub endpoint: String,
    pub prompt: String,
    pub references: Vec<ImageReference>,
    pub mask: Option<ImageReference>,
    pub options: ImageOptions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImageJobStatus {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
    NeedsReconciliation,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImageJob {
    pub id: String,
    pub definition_version: u32,
    pub input: CreateImageJob,
    pub selection: ImageModel,
    pub status: ImageJobStatus,
    pub assets: Vec<ImageAsset>,
    pub message: Option<String>,
    pub provider_request_id: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageJobKey {
    pub session_id: String,
    pub job_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageSession {
    pub session_id: String,
    pub offset: Option<usize>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettleImageJob {
    pub session_id: String,
    pub job_id: String,
    pub status: ImageJobStatus,
    pub assets: Vec<ImageAsset>,
    pub message: Option<String>,
    pub provider_request_id: Option<String>,
}
