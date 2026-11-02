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
  "core.health": Method18;
  "image.cacheCatalog": Method11;
  "image.cancel": Method16;
  "image.catalogCache": Method10;
  "image.claim": Method16;
  "image.create": Method14;
  "image.get": Method16;
  "image.list": Method15;
  "image.preferences": Method12;
  "image.select": Method13;
  "image.settle": Method17;
  "product.create": Method19;
  "skill.iconInfo": Method;
  "skill.iconRead": Method2;
  "skill.iconSet": Method3;
  "skill.import": Method9;
  "skill.read": Method5;
  "skill.remove": Method8;
  "skill.scan": Method4;
  "skill.toggle": Method7;
  "skill.write": Method6;
  "task.advance": Method21;
  "task.approve": Method23;
  "task.create": Method20;
  "task.get": Method21;
  "task.list": Method22;
}
export interface Method18 {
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
export interface Method11 {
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
export interface Method16 {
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
export interface Method10 {
  params: Empty;
  result: ImageCatalogCache[];
}
export interface Method14 {
  params: CreateImageJob;
  result: ImageJob;
}
export interface Method15 {
  params: ImageSession;
  result: ImageJob[];
}
export interface ImageSession {
  limit?: number | null;
  offset?: number | null;
  sessionId: string;
}
export interface Method12 {
  params: Empty;
  result: ImagePreferences;
}
export interface ImagePreferences {
  defaultModel?: ImageModel | null;
  sessions: {
    [k: string]: ImageModel;
  };
}
export interface Method13 {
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
export interface Method17 {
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
export interface Method19 {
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
export interface Method {
  params: SkillPath;
  result?: SkillIcon | null;
}
export interface SkillPath {
  path: string;
}
export interface SkillIcon {
  custom: boolean;
  error?: string | null;
  path: string;
  revision: string;
}
export interface Method2 {
  params: SkillPath;
  result: SkillIconImage;
}
export interface SkillIconImage {
  dataUrl?: string | null;
  error?: string | null;
}
export interface Method3 {
  params: SetSkillIcon;
  result: SkillDocument;
}
export interface SetSkillIcon {
  iconRevision?: string | null;
  path: string;
  revision: string;
  source?: string | null;
}
export interface SkillDocument {
  entry: SkillFile;
  raw: string;
  resources: SkillResource[];
}
export interface SkillFile {
  description: string;
  error?: string | null;
  icon?: SkillIcon | null;
  modelInvocable: boolean;
  name: string;
  path: string;
  revision: string;
  userInvocable: boolean;
}
export interface SkillResource {
  bytes: number;
  path: string;
}
export interface Method9 {
  params: ImportSkill;
  result: SkillDocument;
}
export interface ImportSkill {
  root: string;
  source: string;
}
export interface Method5 {
  params: SkillPath;
  result: SkillDocument;
}
export interface Method8 {
  params: ChangeSkill;
  result: Empty;
}
export interface ChangeSkill {
  enabled?: boolean | null;
  path: string;
  revision: string;
}
export interface Method4 {
  params: SkillRoots;
  result: SkillFile[];
}
export interface SkillRoots {
  roots: string[];
}
export interface Method7 {
  params: ChangeSkill;
  result: SkillDocument;
}
export interface Method6 {
  params: WriteSkill;
  result: SkillDocument;
}
export interface WriteSkill {
  path: string;
  raw: string;
  revision?: string | null;
}
export interface Method21 {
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
export interface Method23 {
  params: ApproveTask;
  result: ListingTask;
}
export interface ApproveTask {
  expectedDraftHash: string;
  taskId: string;
}
export interface Method20 {
  params: CreateTask;
  result: ListingTask;
}
export interface CreateTask {
  productId: string;
  storeId: string;
}
export interface Method22 {
  params: Empty;
  result: ListingTask[];
}
