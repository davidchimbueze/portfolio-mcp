/**
 * DTO shapes mirrored from `packages/shared/src/types.ts`. They describe the
 * JSON returned by the Portfolio API; they are not validated at runtime.
 */

export type ProjectVisibility = 'private' | 'public';
export type SnapshotStatus = 'pending' | 'completed' | 'failed';
export type SyncTriggerSource = 'webhook' | 'poll' | 'manual';
export type AvailabilityStatus = 'open' | 'limited' | 'unavailable';
export type ProjectStatus = 'shipped' | 'in_progress' | 'paused' | 'archived';
export type PublishState = 'draft' | 'published';
export type ProjectSource = 'github' | 'manual';
export type SectionKind = 'problem' | 'approach' | 'architecture' | 'outcome' | 'custom';
export type MediaRole = 'cover' | 'gallery' | 'architecture' | 'avatar' | 'resume' | 'og';
export type MediaFitMode = 'auto' | 'cover' | 'contain' | 'natural';
export type MediaFrameBg = 'auto' | 'surface' | 'white' | 'dark' | (string & {});
export type PublicSectionId = 'hero' | 'about' | 'work' | 'index' | 'writing' | 'contact';

export interface PublicNavItem {
  id: string;
  label: string;
  href: string;
  enabled: boolean;
}

export interface PublicSectionConfig {
  id: PublicSectionId;
  enabled: boolean;
  eyebrow?: string;
  heading?: string;
  primaryCtaLabel?: string;
  primaryCtaHref?: string;
  secondaryCtaLabel?: string;
  showSecondaryCta?: boolean;
  showPortrait?: boolean;
  showAvailability?: boolean;
  showSkills?: boolean;
  showSocialLinks?: boolean;
  itemLimit?: number;
}

export interface PublicHeaderConfig {
  showHeadline: boolean;
  showAvailability: boolean;
  showContactButton: boolean;
  contactButtonLabel: string;
  navItems: PublicNavItem[];
}

export interface PublicFooterConfig {
  copyrightText: string;
  showBackToTop: boolean;
  backToTopLabel: string;
  showAdminLink?: boolean;
  adminLinkLabel?: string;
}

export interface PublicWritingPageConfig {
  eyebrow: string;
  heading: string;
  subtitle: string;
}

export interface PublicLayoutConfig {
  sections: PublicSectionConfig[];
  header: PublicHeaderConfig;
  footer: PublicFooterConfig;
  writingPage?: PublicWritingPageConfig;
}

export interface ContactLinkDTO {
  label: string;
  url: string;
}

export interface SiteSettingsDTO {
  ownerName: string;
  headline: string;
  heroTitle?: string;
  tagline: string;
  bioMd: string;
  showBio?: boolean;
  location: string;
  timezone: string;
  availabilityStatus: AvailabilityStatus;
  availabilityNote: string;
  emailPublic: string;
  bookingUrl: string;
  skills: string[];
  contactLinks: ContactLinkDTO[];
  seoTitle: string;
  seoDescription: string;
  themeAccent: string;
  avatarUrl: string;
  resumeUrl: string;
  ogImageUrl: string;
  publicLayout?: PublicLayoutConfig;
  updatedAt: string;
  githubInstallationId?: number | null;
}

export interface ProjectSectionDTO {
  id: string;
  kind: SectionKind;
  title: string;
  bodyMd: string;
  sortOrder: number;
}

export interface ProjectMetricDTO {
  id: string;
  label: string;
  value: string;
  sortOrder: number;
}

export interface MediaAssetDTO {
  id: string;
  projectId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  altText: string;
  caption: string;
  role: MediaRole;
  sortOrder: number;
  privateObjectKey: string;
  publicObjectKey: string | null;
  publicUrl: string | null;
  isPublicCover: boolean;
  width?: number | null;
  height?: number | null;
  fitMode?: MediaFitMode;
  frameBg?: MediaFrameBg;
  createdAt: string;
}

export interface BackupSnapshotDTO {
  id: string;
  projectId: string;
  contentHash: string | null;
  branchRefs: Record<string, string>;
  bundleObjectKey: string | null;
  sizeBytes: number | null;
  triggerSource: SyncTriggerSource;
  status: SnapshotStatus;
  errorMessage: string | null;
  createdAt: string;
}

export interface AdminSnapshotRowDTO extends BackupSnapshotDTO {
  projectTitle: string;
  projectSlug: string;
}

export interface AdminMediaRowDTO extends MediaAssetDTO {
  projectTitle: string;
  projectSlug: string;
}

export interface RepoMetadataDTO {
  description: string;
  homepage: string;
  topics: string[];
  languages: Record<string, number>;
  stars: number;
  forks: number;
  license: string;
  isPrivate: boolean;
  repoCreatedAt: string;
  pushedAt: string;
  detectedStack: string[];
  fetchedAt: string;
}

export interface AdminProjectDTO {
  id: string;
  slug: string;
  title: string;
  tagline: string;
  summary: string;
  contentMd: string;
  category: string;
  status: ProjectStatus;
  role: string;
  teamSize: string;
  startedOn: string;
  endedOn: string;
  featured: boolean;
  homeMetricsLimit?: number;
  sortOrder: number;
  techStack: string[];
  liveUrl: string;
  demoVideoUrl: string;
  docsUrl: string;
  showRepoLink: boolean;
  seoTitle: string;
  seoDescription: string;
  publishState: PublishState;
  lockedFields: string[];
  visibility: ProjectVisibility;
  /** Null for manual (non-GitHub) case studies. */
  githubRepoId: number | null;
  githubFullName: string;
  source: ProjectSource;
  trackedBranches: string[];
  retentionLimit: number;
  latestSnapshot: BackupSnapshotDTO | null;
  hasCover: boolean;
  snapshotCount: number;
  sectionCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminProjectDetailDTO {
  project: AdminProjectDTO;
  snapshots: BackupSnapshotDTO[];
  mediaAssets: MediaAssetDTO[];
  sections: ProjectSectionDTO[];
  metrics: ProjectMetricDTO[];
  repoMetadata: RepoMetadataDTO | null;
}

export interface AdminPostDTO {
  id: string;
  slug: string;
  title: string;
  summary: string;
  contentMd: string;
  tags: string[];
  published: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubRepoDTO {
  id: number;
  fullName: string;
  name: string;
  private: boolean;
  defaultBranch: string;
  sizeKb: number;
}

export interface GitHubReposResponse {
  installationId: number | null;
  repos: GitHubRepoDTO[];
}

export interface GitHubBranchesResponse {
  branches: string[];
  defaultBranch: string;
}

export interface OffsiteBackupStatusDTO {
  configured: boolean;
  scheduledEnabled: boolean;
  missingKeys: string[];
  bucket: string | null;
  dayOfMonth: number;
  cronExpression: string;
  timezone: string;
  keepMonths: number;
  latestPerRepo: boolean;
  running: boolean;
  lastExportAt: string | null;
  lastExportStatus: string | null;
  lastExportFolder: string | null;
  lastExportError: string | null;
}
