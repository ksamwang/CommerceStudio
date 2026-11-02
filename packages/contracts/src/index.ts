export type { CommerceProtocol } from './generated.js';
export type {
  SoutuBinding,
  SoutuProduct,
  SoutuRules,
  CreateSoutu,
  SoutuImage,
  SoutuDraft,
  SoutuStatus,
  SoutuUploaded,
  SoutuDuplicate,
  SoutuTask,
  SoutuKey,
  SoutuOperation,
  StartSoutu,
  SoutuEvent,
  UpdateSoutu,
} from './generated.js';
export type {
  SkillFile,
  SkillIcon,
  SkillIconImage,
  SetSkillIcon,
  SkillDocument,
  SkillResource,
  SkillPath,
  SkillRoots,
  WriteSkill,
  ChangeSkill,
  ImportSkill,
} from './generated.js';
export type {
  ImageProtocol,
  ImageModel,
  CachedImageModel,
  CacheImageCatalog,
  ImageCatalogCache,
  ImagePreferences,
  SetImageModel,
  ImageReference,
  ImageOriginal,
  ImageAsset,
  ImageOptions,
  CreateImageJob,
  ImageJobStatus,
  ImageJob,
  ImageJobKey,
  ImageSession,
  SettleImageJob,
} from './generated.js';
export type { DesktopBridge, DesktopSelection } from './desktop.js';
import type { CommerceProtocol } from './generated.js';
export type Product = CommerceProtocol['product.create']['result'];
export type ListingTask = CommerceProtocol['task.get']['result'];
export type CreateProduct = CommerceProtocol['product.create']['params'];
