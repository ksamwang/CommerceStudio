/* Generated from crates/commerce-contracts. Run pnpm contracts:generate. Do not edit. */

export type ImageProtocol = "openai_images" | "gemini_content" | "gemini_interactions" | "gemini_imagen";
export type ImageJobStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "needs_reconciliation";
export type SoutuStatus =
  "prepared" | "uploading" | "checking" | "submitting" | "verifying" | "published" | "paused" | "needs_reconciliation";
export type SoutuEvent =
  | {
      event: "upload_intent";
      index: number;
    }
  | {
      event: "uploaded";
      image: SoutuUploaded;
    }
  | {
      event: "duplicate";
      result: SoutuDuplicate;
    }
  | {
      event: "submit";
      request_id: string;
    }
  | {
      content_id: string;
      event: "submitted";
      item_id: string;
    }
  | {
      content_id: string;
      event: "verified";
      item_id: string;
    }
  | {
      event: "pause";
      message: string;
    };
export type TaskStatus =
  "pending" | "running" | "waiting_for_review" | "submitted" | "completed" | "rejected" | "needs_reconciliation";
export type StepStatus = "pending" | "running" | "completed";
export type SubmissionStatus = "accepted" | "processing" | "published" | "rejected";

/**
 * Type-generation input only. Method names and payloads originate in Rust.
 */
export interface CommerceProtocol {
  "core.health": Method23;
  "image.cacheCatalog": Method16;
  "image.cancel": Method21;
  "image.catalogCache": Method15;
  "image.claim": Method21;
  "image.create": Method19;
  "image.get": Method21;
  "image.list": Method20;
  "image.preferences": Method17;
  "image.select": Method18;
  "image.settle": Method22;
  "product.create": Method24;
  "skill.iconInfo": Method6;
  "skill.iconRead": Method7;
  "skill.iconSet": Method8;
  "skill.import": Method14;
  "skill.read": Method10;
  "skill.remove": Method13;
  "skill.scan": Method9;
  "skill.toggle": Method12;
  "skill.write": Method11;
  "soutu.create": Method2;
  "soutu.find": Method;
  "soutu.get": Method3;
  "soutu.start": Method4;
  "soutu.update": Method5;
  "task.advance": Method26;
  "task.approve": Method28;
  "task.create": Method25;
  "task.get": Method26;
  "task.list": Method27;
}
export interface Method23 {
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
export interface Method16 {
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
export interface Method21 {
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
export interface Method15 {
  params: Empty;
  result: ImageCatalogCache[];
}
export interface Method19 {
  params: CreateImageJob;
  result: ImageJob;
}
export interface Method20 {
  params: ImageSession;
  result: ImageJob[];
}
export interface ImageSession {
  limit?: number | null;
  offset?: number | null;
  sessionId: string;
}
export interface Method17 {
  params: Empty;
  result: ImagePreferences;
}
export interface ImagePreferences {
  defaultModel?: ImageModel | null;
  sessions: {
    [k: string]: ImageModel;
  };
}
export interface Method18 {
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
export interface Method22 {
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
export interface Method24 {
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
export interface Method6 {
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
export interface Method7 {
  params: SkillPath;
  result: SkillIconImage;
}
export interface SkillIconImage {
  dataUrl?: string | null;
  error?: string | null;
}
export interface Method8 {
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
export interface Method14 {
  params: ImportSkill;
  result: SkillDocument;
}
export interface ImportSkill {
  root: string;
  source: string;
}
export interface Method10 {
  params: SkillPath;
  result: SkillDocument;
}
export interface Method13 {
  params: ChangeSkill;
  result: Empty;
}
export interface ChangeSkill {
  enabled?: boolean | null;
  path: string;
  revision: string;
}
export interface Method9 {
  params: SkillRoots;
  result: SkillFile[];
}
export interface SkillRoots {
  roots: string[];
}
export interface Method12 {
  params: ChangeSkill;
  result: SkillDocument;
}
export interface Method11 {
  params: WriteSkill;
  result: SkillDocument;
}
export interface WriteSkill {
  path: string;
  raw: string;
  revision?: string | null;
}
export interface Method2 {
  params: CreateSoutu;
  result: SoutuTask;
}
export interface CreateSoutu {
  binding: SoutuBinding;
  operationKey: string;
  product: SoutuProduct;
  references: ImageReference[];
  rules?: SoutuRules | null;
  sessionId: string;
}
export interface SoutuBinding {
  connectionId: string;
  generation?: string | null;
}
export interface SoutuProduct {
  attributes?: unknown;
  detailImages: string[];
  item?: unknown;
  itemId: string;
  mainImages: string[];
  sellerId: string;
  specifications?: unknown;
  title: string;
}
export interface SoutuRules {
  bodyMax: number;
  bodyMin: number;
  imagesMax: number;
  imagesMin: number;
  maxBytes: number;
  maxHeight: number;
  maxWidth: number;
  titleMax: number;
  titleMin: number;
}
export interface SoutuTask {
  activeUpload?: number | null;
  checkpoints: SoutuCheckpoint[];
  contentId?: string | null;
  createdAt: number;
  definitionVersion: number;
  draft?: SoutuDraft | null;
  duplicates: SoutuDuplicate[];
  id: string;
  input: CreateSoutu;
  message?: string | null;
  requestId?: string | null;
  runId?: string | null;
  status: SoutuStatus;
  updatedAt: number;
  uploaded: SoutuUploaded[];
}
export interface SoutuCheckpoint {
  at: number;
  stage: string;
}
export interface SoutuDraft {
  body: string;
  images: SoutuImage[];
  title: string;
}
export interface SoutuImage {
  attachmentId: string;
  bytes: number;
  height: number;
  mediaType: string;
  name: string;
  sha256: string;
  width: number;
}
export interface SoutuDuplicate {
  complete: boolean;
  duplicate: boolean;
  index: number;
  requestId: string;
}
export interface SoutuUploaded {
  fileId: string;
  height: number;
  index: number;
  size: number;
  url: string;
  width: number;
}
export interface Method {
  params: SoutuOperation;
  result?: SoutuTask | null;
}
export interface SoutuOperation {
  operationKey: string;
  sessionId: string;
}
export interface Method3 {
  params: SoutuKey;
  result: SoutuTask;
}
export interface SoutuKey {
  sessionId: string;
  taskId: string;
}
export interface Method4 {
  params: StartSoutu;
  result: SoutuTask;
}
export interface StartSoutu {
  binding: SoutuBinding;
  draft: SoutuDraft;
  rules: SoutuRules;
  sessionId: string;
  taskId: string;
}
export interface Method5 {
  params: UpdateSoutu;
  result: SoutuTask;
}
export interface UpdateSoutu {
  change: SoutuEvent;
  runId: string;
  sessionId: string;
  taskId: string;
}
export interface Method26 {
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
export interface Method28 {
  params: ApproveTask;
  result: ListingTask;
}
export interface ApproveTask {
  expectedDraftHash: string;
  taskId: string;
}
export interface Method25 {
  params: CreateTask;
  result: ListingTask;
}
export interface CreateTask {
  productId: string;
  storeId: string;
}
export interface Method27 {
  params: Empty;
  result: ListingTask[];
}
