/* Generated from crates/commerce-contracts. Run pnpm contracts:generate. Do not edit. */

export type TaskStatus =
  "pending" | "running" | "waiting_for_review" | "submitted" | "completed" | "rejected" | "needs_reconciliation";
export type StepStatus = "pending" | "running" | "completed";
export type SubmissionStatus = "accepted" | "processing" | "published" | "rejected";

/**
 * Type-generation input only. Method names and payloads originate in Rust.
 */
export interface CommerceProtocol {
  "core.health": Method;
  "product.create": Method2;
  "task.advance": Method4;
  "task.approve": Method6;
  "task.create": Method3;
  "task.get": Method4;
  "task.list": Method5;
}
export interface Method {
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
export interface Method4 {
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
export interface Method6 {
  params: ApproveTask;
  result: ListingTask;
}
export interface ApproveTask {
  expectedDraftHash: string;
  taskId: string;
}
export interface Method3 {
  params: CreateTask;
  result: ListingTask;
}
export interface CreateTask {
  productId: string;
  storeId: string;
}
export interface Method5 {
  params: Empty;
  result: ListingTask[];
}
