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

export interface ContactLinkDTO {
  label: string;
  url: string;
}

export interface SiteSettingsDTO {
  ownerName: string;
  headline: string;
  tagline: string;
  bioMd: string;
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
