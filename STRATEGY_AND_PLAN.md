# Portfolio MCP — Strategy & Implementation Plan

> **Target Folder**: `C:\Users\David\Portfolio MCP`  
> **Target System**: `Personal Portfolio & Backup System` (`apps/api` on Render + `apps/web` on Vercel + Neon Postgres + Object Storage)  
> **Goal**: Give an AI agent (Antigravity, Claude, Cursor, etc.) full, safe, programmatic control over the entire portfolio, blog, media library, GitHub sync/backups, and site settings via the Model Context Protocol (MCP).

---

## 0. Implementation Status (current)

> This section records how the built package differs from the original plan below. The plan is kept as historical context.

- **Standalone package.** The MCP lives in `C:\Users\David\Portfolio MCP` and has no build-time dependency on `@portfolio/shared`. The API contract is vendored in `src/schemas.ts` and `src/types.ts`, with tests guarding the important shapes.
- **Auth implemented and live.** `apps/api` accepts `Authorization: Bearer <token>` verified against `ADMIN_API_TOKEN_HASH` (SHA-256, constant-time). Generate a token pair with `npm run auth:create-token --workspace=apps/api`. `portfolio_health_check` reports `auth: "ok"` against the deployed Render API.
- **Surface implemented.** 47 tools, 6 resources (5 static + 1 template), and 3 prompts. The catalog in section 2 below is the original 27-tool plan; the shipped surface adds manual projects, section/metric CRUD, media metadata/reorder, GitHub repo media browsing/import, media framing (`fitMode`/`frameBg`), `homeMetricsLimit`, `settings_layout_update`, snapshot download/restore/delete/prune, sync queue inspection/cancel, Backblaze B2 offsite backup status/schedule/run, and selective revalidation.
- **Safety implemented.** Central guardrail wrapper enforces read-only mode, a rolling write rate limit, protected slugs, upload-root allowlists, publish confirmation, and a redacted JSONL audit log. Read-only/destructive annotations, confirm-by-target on deletes, no automatic mutation retries, and `dryRun` on destructive bulk operations.
- **API gaps closed.** `0006_manual_projects.sql` makes `github_repo_id` nullable and adds `source`; new endpoints cover `POST /projects/manual`, media `PATCH`/`PUT .../order`, section/metric CRUD, `DELETE /snapshots/:id`, `POST /snapshots/prune`, `GET/DELETE /sync/queue`, and selective `POST /revalidate` targets.
- **Corrections applied.**
  - Branches use `repoFullName`, not `repo`.
  - Posts use `published: boolean`, not `publishState`.
  - `settings_update` uses `PATCH /api/admin/settings` for partial updates (including `heroTitle`, `showBio`, and `publicLayout`), and `settings_layout_update` updates `PATCH /api/admin/settings/layout` directly.
  - `project_import` resolves `githubRepoId` and the default branch via `github_list_repos`.
  - `project_update` and `project_refresh_from_github` do not publish; `project_publish` is required.
  - Bulk import compares the request with the response to report silently skipped repositories.
  - `portfolio://manifest` needs `PORTFOLIO_MANIFEST_URL`.
- **Verified.** 48 unit/integration tests pass; typecheck, lint, and build are clean. The built stdio server lists all 47 tools/resources/prompts, `snapshot_restore` was verified end-to-end against a live `.bundle` snapshot, and read-only live checks pass against the deployed API (`health`, `project_list`, `sync_queue_list`, `settings_get`, `post_list`, `snapshot_prune` dry run, `project_delete` dry run).
- **Still pending.** Exercise write/media tools against the live API (needs explicit approval or a Neon branch). Optional later work: remote Streamable HTTP transport.

---

## 1. Strategic Assessment

### Why an MCP fits this system cleanly
Every capability of the web app is already backed by a single REST API (`apps/api/src/routes/admin.ts`) and a public CDN manifest (`manifest.json`). The Next.js frontend (`apps/web`) does not talk directly to Postgres or S3—it proxies through `apps/api`.

Therefore, the MCP server should **sit in front of `apps/api`** (never bypass it by writing directly to Postgres or S3). Going through `apps/api` automatically preserves:
- Zod schema validation (`packages/shared`)
- Smart GitHub import & `lockedFields` protection
- Automatic `manifest.json` regeneration and Next.js On-Demand ISR revalidation
- Per-branch backup worker queueing and snapshot retention rules

### The One Blocker to Solve First: Authentication
Currently, `requireOwnerSession` in `apps/api/src/middleware/auth.ts` only accepts an HMAC-signed `portfolio_session` cookie minted by a browser WebAuthn Passkey ceremony. An MCP server cannot perform a browser passkey prompt.

**Solution**: Extend `requireOwnerSession` in `apps/api` to also accept `Authorization: Bearer <token>` using a dedicated, revocable **Owner API Token** (stored as a SHA-256 hash—never plaintext—in the `ADMIN_API_TOKEN_HASH` env var, verified with `crypto.timingSafeEqual`).

---

## 2. Architecture Overview

```text
┌──────────────────────────────┐
│  AI Host (Antigravity / IDE) │
└──────────────┬───────────────┘
               │ MCP (stdio)
┌──────────────▼───────────────┐
│  Portfolio MCP Server        │  (C:\Users\David\Portfolio MCP)
│  - Tools (27)                │
│  - Resources (6)             │
│  - Prompts (3)               │
│  - Cold-start /health wake   │
│  - Local file -> Presign PUT │
└──────────────┬───────────────┘
               │ HTTPS + Authorization: Bearer <token>
┌──────────────▼───────────────┐
│  apps/api (Render)           │
│  - requireOwnerSession       │
│  - GitHub App + Importer     │
│  - SyncWorker + Poller       │
│  - Manifest + ISR Revalidate │
└──────┬───────────────┬───────┘
       │               │
┌──────▼──────┐ ┌──────▼───────┐
│ Neon DB     │ │ Object Store │
└─────────────┘ └──────────────┘
```

### Transport Choice
- **Phase 1 (Primary)**: **Local `stdio` transport** (`@modelcontextprotocol/sdk`). Zero extra hosting cost, instant local file access for uploading local screenshots/portraits/résumés, and native integration with Antigravity `mcp_config.json`.
- **Phase 2 (Optional)**: **Remote Streamable HTTP** if you later want mobile/cloud agents to connect without a local process.

---

## 3. MCP Surface Design (Full Control)

### A. Tools (27 Tools across 7 Domains)

#### 1. System & Health (2)
| Tool | Underlying Endpoint / Action | Notes |
| --- | --- | --- |
| `portfolio_health_check` | `GET /health` + `GET /api/admin/settings` | Wakes Render Free tier and verifies auth token. |
| `portfolio_revalidate` | `POST /api/admin/revalidate` | Forces immediate Next.js ISR cache refresh + manifest rebuild. |

#### 2. GitHub Discovery & Smart Import (4)
| Tool | Underlying Endpoint | Notes |
| --- | --- | --- |
| `github_list_repos` | `GET /api/admin/github/repos` | Lists all repos accessible to the GitHub App installation. |
| `github_list_branches` | `GET /api/admin/github/branches?repoFullName=...` | Lists branches + default branch for a repo. |
| `project_import` | `POST /api/admin/projects` | Single repo smart import (title, stack, README, images). |
| `project_bulk_import` | `POST /api/admin/projects/bulk` | Bulk smart import for multiple `githubFullName`s. |

#### 3. Projects & Case Studies (6)
| Tool | Underlying Endpoint | Notes |
| --- | --- | --- |
| `project_list` | `GET /api/admin/projects` | Lists all imported projects with status, visibility, and snapshot summary. |
| `project_get` | `GET /api/admin/projects/:id` | Full project detail: metadata, `sections`, `metrics`, `media`, `lockedFields`, `snapshots`. |
| `project_update` | `PATCH /api/admin/projects/:id` | Updates title, summary, `contentMd`, `sections`, `metrics`, `techStack`, `visibility`, `showRepoLink`, `featured`, `trackedBranches`, `lockedFields`, etc. |
| `project_refresh_from_github` | `POST /api/admin/projects/:id/refresh` | Re-runs smart importer respecting `lockedFields`. |
| `project_publish` | `POST /api/admin/projects/:id/publish` | Publishes draft edits to live `publishedSnapshot` + revalidates. |
| `project_unpublish` | `POST /api/admin/projects/:id/unpublish` | Sets publish state to draft; `visibility` is unchanged (`destructiveHint: true`). |
| `project_delete` | `DELETE /api/admin/projects/:id` | Permanently removes project, media, and snapshots (`destructiveHint: true`). |

*(7 project tools above — total 27 tools.)*

#### 4. Media & Identity Assets (5)
| Tool | Underlying Endpoint | Notes |
| --- | --- | --- |
| `media_list` | `GET /api/admin/media` | Lists all uploaded project media assets. |
| `project_media_upload_file` | `POST .../media/presign` → `PUT` → `POST .../media` | **Compound tool**: reads a local image path, presigns, uploads bytes to R2/S3, and registers asset + `role`/`isPublicCover`. |
| `project_media_delete` | `DELETE /api/admin/media/:assetId` | Deletes a project media asset (`destructiveHint: true`). |
| `site_media_upload_file` | `POST /api/admin/site-media/presign` → `PUT` → `POST /api/admin/site-media` | **Compound tool**: uploads local file as site `avatar`, `resume` (PDF), or `og` image. |
| `site_media_delete` | `DELETE /api/admin/site-media/:kind` | Removes `avatar`, `resume`, or `og` (`destructiveHint: true`). |

#### 5. Writing / Blog (4)
| Tool | Underlying Endpoint | Notes |
| --- | --- | --- |
| `post_list` | `GET /api/admin/posts` | Lists all draft and published blog posts. |
| `post_create` | `POST /api/admin/posts` | Creates a new post (`title`, `slug`, `summary`, `contentMd`, `tags`, `published`). |
| `post_update` | `PATCH /api/admin/posts/:id` | Edits post content, tags, or `published: boolean`. |
| `post_delete` | `DELETE /api/admin/posts/:id` | Deletes a blog post (`destructiveHint: true`). |

#### 6. Backups & Snapshots (3)
| Tool | Underlying Endpoint | Notes |
| --- | --- | --- |
| `snapshot_list` | `GET /api/admin/snapshots` | Lists snapshot ledger across all projects (sizes, statuses, branch refs, content hashes). |
| `project_sync_now` | `POST /api/admin/projects/:id/sync` | Enqueues an immediate multi-branch backup job. |
| `snapshot_get_download_url` | `GET /api/admin/snapshots/:snapshotId/download` | Returns a short-lived signed download URL for a `.bundle` snapshot. |

#### 7. Site Settings (2)
| Tool | Underlying Endpoint | Notes |
| --- | --- | --- |
| `settings_get` | `GET /api/admin/settings` | Reads current profile, headline, bio, availability, skills, contact links, SEO, accent. |
| `settings_update` | `PUT /api/admin/settings` | Updates profile settings and triggers manifest + ISR refresh. |

---

### B. Resources (Read-Only Context for Agents)
Expose lightweight `portfolio://` URIs so agents can inspect state without burning tool calls:
- `portfolio://manifest` — Live public `manifest.json`
- `portfolio://settings` — Admin site settings
- `portfolio://projects` — Project list summary
- `portfolio://projects/{id}` — Single project full state
- `portfolio://posts` — Blog posts list
- `portfolio://snapshots` — Recent backup ledger

### C. Prompts (Reusable Agent Workflows)
- `publish_repo_case_study`: Inspects a repo (`github_list_repos` → `project_import`), checks completeness, drafts `problem`/`approach`/`architecture`/`outcome` sections and metrics, asks for approval, and calls `project_publish`.
- `draft_technical_post`: Takes a topic or repo ID, generates a structured Markdown post, and saves it as `draft` via `post_create`.
- `portfolio_audit`: Compares `portfolio://projects` against completeness rules (missing summary, cover, metrics, sections, or stale backups) and outputs an action list.

---

## 4. Key Engineering Details & Safeguards

1. **Render Free-Tier Cold Start Handling**:
   - The MCP HTTP client uses a 45-second request timeout and a 90-second `/health` wake allowance. Only GET requests retry automatically after `502`/`503`/`504` or a network reset; mutations are never retried because a timed-out write may have succeeded.
2. **Compound File Upload Flow**:
   - Agents cannot easily perform multi-step S3 presigned uploads manually. `project_media_upload_file` and `site_media_upload_file` will accept a local `filePath`, infer MIME type & byte size, call `/presign`, `PUT` the buffer directly to the presigned URL, and confirm registration with `apps/api`.
3. **Safety Annotations**:
   - Mark read tools with `readOnlyHint: true`.
   - Mark `project_delete`, `post_delete`, `project_media_delete`, `site_media_delete`, and `project_unpublish` with `destructiveHint: true`.
4. **Input Validation**:
   - Reuse or mirror the exact Zod schemas from `packages/shared/src/schemas.ts` so invalid payloads fail locally with clear messages before hitting Render.

---

## 5. Phased Implementation Plan

### Phase 1 — Backend Auth & API Readiness (in `Personal Portfolio/apps/api`)
1. Add `Bearer` token authentication to `apps/api/src/middleware/auth.ts`:
   - Support `ADMIN_API_TOKEN_HASH` (SHA-256 hex of a high-entropy token) or an `api_tokens` table with `id`, `label`, `tokenHash`, `scopes`, `lastUsedAt`, `revokedAt`.
   - Keep `SESSION_COOKIE_NAME` cookie auth untouched for the browser UI.
2. Add a small CLI helper (`apps/api/src/cli/create-api-token.ts`) to generate a token + print its SHA-256 hash once.
3. Add unit tests for Bearer auth (valid token, invalid token, missing header, revoked token).

### Phase 2 — MCP Server Scaffold (in `C:\Users\David\Portfolio MCP`)
1. Initialize `package.json` (`type: "module"`), `tsconfig.json`, and dependencies (`@modelcontextprotocol/sdk`, `zod`, `dotenv`).
2. Implement `src/client.ts` (typed HTTP client with Bearer auth, Render cold-start retry, and presigned `PUT` upload helper).
3. Implement `src/tools/` grouped by domain (`system.ts`, `github.ts`, `projects.ts`, `media.ts`, `posts.ts`, `snapshots.ts`, `settings.ts`).
4. Implement `src/resources.ts` and `src/prompts.ts`.
5. Implement `src/index.ts` (`StdioServerTransport`).

### Phase 3 — Verification & IDE Registration
1. Add unit tests (mocked `fetch`) for tool schemas, error formatting, and compound upload flow.
2. Test end-to-end against `apps/api` (local or live Render) with read-only tools first (`portfolio_health_check`, `project_list`, `settings_get`), then a draft `post_create` + `post_delete` round-trip.
3. Register the server in Antigravity MCP config (`stdio` pointing to `node C:\Users\David\Portfolio MCP\dist\index.js` with `PORTFOLIO_API_URL` and `PORTFOLIO_API_TOKEN`).

---

## 6. Recommended Folder Structure (`C:\Users\David\Portfolio MCP`)

```text
C:\Users\David\Portfolio MCP\
├── STRATEGY_AND_PLAN.md
├── package.json
├── tsconfig.json
├── .env.example
├── src/
│   ├── index.ts
│   ├── config.ts
│   ├── client.ts
│   ├── resources.ts
│   ├── prompts.ts
│   └── tools/
│       ├── system.ts
│       ├── github.ts
│       ├── projects.ts
│       ├── media.ts
│       ├── posts.ts
│       ├── snapshots.ts
│       └── settings.ts
└── tests/
    └── client.test.ts
```
