/* Generated from crates/commerce-contracts. Run pnpm contracts:generate. Do not edit. */

export type ImageProtocol = "openai_images" | "gemini_content" | "gemini_interactions" | "gemini_imagen";
export type ImageJobStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "needs_reconciliation";
export type TaskStatus =
  "pending" | "running" | "waiting_for_review" | "submitted" | "completed" | "rejected" | "needs_reconciliation";
export type StepStatus = "pending" | "running" | "completed";
export type SubmissionStatus = "accepted" | "processing" | "published" | "rejected";

/**
 * Type-generation input only. Method names and payloads originate in Rust.
 */
export interface CommerceProtocol {
  "core.health": Method9;
  "image.cacheCatalog": Method2;
  "image.cancel": Method7;
  "image.catalogCache": Method;
  "image.claim": Method7;
  "image.create": Method5;
  "image.get": Method7;
  "image.list": Method6;
  "image.preferences": Method3;
  "image.select": Method4;
  "image.settle": Method8;
  "product.create": Method10;
  "task.advance": Method12;
  "task.approve": Method14;
  "task.create": Method11;
  "task.get": Method12;
  "task.list": Method13;
}
export interface Method9 {
  params: Empty;
  result: Health;
}
export interface Empty {}
export interface Health {
  applicationVersion: string;
  connector?: string | null;
  mode: string;
  protocolVersion: number;
}
export interface Method2 {
  params: CacheImageCatalog;
  result: ImageCatalogCache;
}
/**
 * Discovery metadata only. The fingerprint is opaque; never store credentials here.
 */
export interface CacheImageCatalog {
  fingerprint: string;
  models: CachedImageModel[];
  provider: string;
}
export interface CachedImageModel {
  label: string;
  model: string;
  protocol: ImageProtocol;
}
export interface ImageCatalogCache {
  catalog: CacheImageCatalog;
  checkedAt: number;
}
export interface Method7 {
  params: ImageJobKey;
  result: ImageJob;
}
export interface ImageJobKey {
  jobId: string;
  sessionId: string;
}
export interface ImageJob {
  assets: ImageAsset[];
  createdAt: number;
  definitionVersion: number;
  id: string;
  input: CreateImageJob;
  message?: string | null;
  providerRequestId?: string | null;
  selection: ImageModel;
  status: ImageJobStatus;
  updatedAt: number;
}
export interface ImageAsset {
  original: ImageOriginal;
  preview: ImageReference;
}
export interface ImageOriginal {
  attachmentId: string;
  bytes: number;
  name: string;
}
/**
 * Harness reference metadata, never a file path or encoded image bytes.
 */
export interface ImageReference {
  attachmentId: string;
  bytes: number;
  height: number;
  mediaType: string;
  name?: string | null;
  width: number;
}
export interface CreateImageJob {
  /**
   * Credential-free endpoint snapshot, resolved by Host before admission.
   */
  endpoint: string;
  mask?: ImageReference | null;
  operationKey: string;
  options: ImageOptions;
  prompt: string;
  references: ImageReference[];
  selection?: ImageModel | null;
  sessionId: string;
}
export interface ImageOptions {
  aspectRatio?: string | null;
  background?: string | null;
  count?: number | null;
  outputFormat?: string | null;
  quality?: string | null;
  size?: string | null;
}
export interface ImageModel {
  model: string;
  protocol: ImageProtocol;
  provider: string;
}
export interface Method {
  params: Empty;
  result: ImageCatalogCache[];
}
export interface Method5 {
  params: CreateImageJob;
  result: ImageJob;
}
export interface Method6 {
  params: ImageSession;
  result: ImageJob[];
}
export interface ImageSession {
  limit?: number | null;
  offset?: number | null;
  sessionId: string;
}
export interface Method3 {
  params: Empty;
  result: ImagePreferences;
}
export interface ImagePreferences {
  defaultModel?: ImageModel | null;
  sessions: {
    [k: string]: ImageModel;
  };
}
export interface Method4 {
  params: SetImageModel;
  result: ImagePreferences;
}
export interface SetImageModel {
  /**
   * None clears the selection, allowing the application default to apply.
   */
  selection?: ImageModel | null;
  /**
   * None changes the application default; Some changes only this session.
   */
  sessionId?: string | null;
}
export interface Method8 {
  params: SettleImageJob;
  result: ImageJob;
}
export interface SettleImageJob {
  assets: ImageAsset[];
  jobId: string;
  message?: string | null;
  providerRequestId?: string | null;
  sessionId: string;
  status: ImageJobStatus;
}
export interface Method10 {
  params: CreateProduct;
  result: Product;
}
export interface CreateProduct {
  currency: string;
  name: string;
  priceMinor: number;
  sku: string;
}
export interface Product {
  createdAt: number;
  currency: string;
  id: string;
  name: string;
  priceMinor: number;
  revision: number;
  sku: string;
}
export interface Method12 {
  params: TaskId;
  result: ListingTask;
}
export interface TaskId {
  taskId: string;
}
export interface ListingTask {
  approvedHash?: string | null;
  connectorId: string;
  createdAt: number;
  definitionId: string;
  definitionVersion: number;
  draft?: ListingDraft | null;
  draftHash?: string | null;
  id: string;
  input: Product;
  lastError?: string | null;
  leaseOwner?: string | null;
  leaseUntil?: number | null;
  productId: string;
  status: TaskStatus;
  steps: StepRecord[];
  storeId: string;
  submission?: Submission | null;
  updatedAt: number;
}
export interface ListingDraft {
  currency: string;
  priceMinor: number;
  sku: string;
  title: string;
}
export interface StepRecord {
  attempts: number;
  id: string;
  operationKey: string;
  status: StepStatus;
}
export interface Submission {
  id: string;
  operationKey: string;
  platform: string;
  status: SubmissionStatus;
}
export interface Method14 {
  params: ApproveTask;
  result: ListingTask;
}
export interface ApproveTask {
  expectedDraftHash: string;
  taskId: string;
}
export interface Method11 {
  params: CreateTask;
  result: ListingTask;
}
export interface CreateTask {
  productId: string;
  storeId: string;
}
export interface Method13 {
  params: Empty;
  result: ListingTask[];
}
