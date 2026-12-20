# Portfolio MCP

A standalone [Model Context Protocol](https://modelcontextprotocol.io) server for controlling a deployed **Personal Portfolio & Backup System** from an AI agent (Claude Desktop, Cursor, Antigravity, or any MCP host).

It is intentionally a **separate package** from the portfolio repository. The portfolio product and the MCP that controls it are two different things: the MCP is a local client that talks to the portfolio's REST API.

```
AI host ──MCP/stdio──▶ Portfolio MCP ──HTTPS + Bearer──▶ apps/api ──▶ Neon DB / Object Storage
```

The MCP **never** writes directly to Postgres or object storage. Every action goes through `apps/api`, so the API's validation, smart GitHub import, `lockedFields` protection, manifest rebuild, and ISR revalidation all still apply.

---

## Requirements

- Node.js 20+
- A running Portfolio API (`apps/api`) with `ADMIN_API_TOKEN_HASH` configured
- An Owner API Token (plaintext) for this server

---

## Setup

### 1. Generate an Owner API Token

In the portfolio repository:

```bash
npm run auth:create-token --workspace=apps/api
```

This prints two values:

```text
PORTFOLIO_API_TOKEN=<plaintext token>      # for this MCP server
ADMIN_API_TOKEN_HASH=<sha256 hex>          # for the API environment
```

Put `ADMIN_API_TOKEN_HASH` in the API environment (Render dashboard or local `.env`) and redeploy. The API stores only the hash.

### 2. Configure the MCP

Copy `.env.example` to `.env` and fill in:

```dotenv
PORTFOLIO_API_URL=https://your-api.onrender.com
PORTFOLIO_API_TOKEN=<plaintext token>
PORTFOLIO_MANIFEST_URL=https://<storage-host>/<public-bucket>/public-media/public-projects.json
PORTFOLIO_LOG_LEVEL=info
```

`PORTFOLIO_MANIFEST_URL` is only needed for the `portfolio://manifest` resource. It is the published manifest object (`public-media/public-projects.json`) on the public storage/CDN base, not a route on the Vercel app.

### 3. Install and build

```bash
npm install
npm run build
```

### 4. Register it with your MCP host

Most hosts use an `mcpServers` JSON block. Point at the built entrypoint:

```json
{
  "mcpServers": {
    "portfolio": {
      "command": "node",
      "args": ["C:\\Users\\David\\Portfolio MCP\\dist\\index.js"],
      "env": {
        "PORTFOLIO_API_URL": "https://your-api.onrender.com",
        "PORTFOLIO_API_TOKEN": "<plaintext token>",
        "PORTFOLIO_MANIFEST_URL": "https://<storage-host>/<public-bucket>/public-media/public-projects.json",
        "PORTFOLIO_LOG_LEVEL": "info"
      }
    }
  }
}
```

You can also keep secrets in `.env` and only set `command`/`args` in the host config; the server loads `.env` from its package root.

---

## Tool catalog (47 tools)

| Domain | Tool | Type |
| --- | --- | --- |
| System | `portfolio_health_check` | read |
| System | `portfolio_revalidate` | write (idempotent, optional targets) |
| GitHub | `github_list_repos` | read |
| GitHub | `github_list_branches` | read |
| GitHub | `project_import` | write |
| GitHub | `project_bulk_import` | write (supports `dryRun`) |
| Projects | `project_list` | read |
| Projects | `project_get` | read |
| Projects | `project_create` | write (manual, no GitHub) |
| Projects | `project_update` | write |
| Projects | `project_refresh_from_github` | write |
| Projects | `project_publish` | write (idempotent) |
| Projects | `project_unpublish` | destructive |
| Projects | `project_delete` | destructive (supports `dryRun`) |
| Sections | `project_section_create` | write |
| Sections | `project_section_update` | write |
| Sections | `project_section_delete` | destructive |
| Metrics | `project_metric_create` | write |
| Metrics | `project_metric_update` | write |
| Metrics | `project_metric_delete` | destructive |
| Media | `media_list` | read |
| Media | `project_media_upload_file` | write (compound upload) |
| Media | `project_media_list_github` | read |
| Media | `project_media_import_github` | write |
| Media | `project_media_update` | write |
| Media | `project_media_reorder` | write |
| Media | `project_media_delete` | destructive (supports `dryRun`) |
| Media | `site_media_upload_file` | write (compound upload) |
| Media | `site_media_delete` | destructive (supports `dryRun`) |
| Posts | `post_list` | read |
| Posts | `post_create` | write |
| Posts | `post_update` | write |
| Posts | `post_delete` | destructive (supports `dryRun`) |
| Snapshots | `snapshot_list` | read |
| Snapshots | `project_sync_now` | write (async) |
| Snapshots | `snapshot_get_download_url` | read |
| Snapshots | `snapshot_restore` | write (downloads, verifies, and clones bundle; supports `dryRun`) |
| Snapshots | `snapshot_delete` | destructive (supports `dryRun`) |
| Snapshots | `snapshot_prune` | destructive (defaults to `dryRun: true`) |
| Sync queue | `sync_queue_list` | read |
| Sync queue | `sync_queue_cancel` | write |
| Offsite backups | `offsite_backup_status` | read |
| Offsite backups | `offsite_backup_schedule_update` | write |
| Offsite backups | `offsite_backup_run` | write |
| Settings | `settings_get` | read |
| Settings | `settings_update` | write |
| Settings | `settings_layout_update` | write |

### Resources

- `portfolio://manifest` — published public manifest object
- `portfolio://settings` — admin site settings
- `portfolio://projects` — project list
- `portfolio://projects/{id}` — full project detail
- `portfolio://posts` — blog posts
- `portfolio://snapshots` — backup ledger

### Prompts

- `publish_repo_case_study`
- `draft_technical_post`
- `portfolio_audit`

---

## Safety model

- Read tools advertise `readOnlyHint: true`.
- Deletes, unpublish, and snapshot pruning advertise `destructiveHint: true`.
- Destructive tools require a `confirm` value matching the target (project slug/id, post slug/id, asset id/filename, section title/id, metric label/id, snapshot id/content hash, or site-media kind). A wrong confirmation fails **before** any API call. Tools that support `dryRun` skip confirmation and report what would happen instead.
- No tool silently makes a project public or publishes it. `project_publish` requires the project to already be `visibility: "public"` and returns an actionable hint otherwise; `PORTFOLIO_REQUIRE_PUBLISH_CONFIRM` additionally requires `confirm` to equal the project slug or id.
- `PORTFOLIO_PROTECTED_SLUGS` is a comma-separated list the server refuses to unpublish or delete.
- `project_delete` refuses to delete the final remaining project.
- Mutations are never retried automatically. Only GETs retry after transient 502/503/504 or network errors, because a timed-out write may have succeeded.
- The API token is sent only to `PORTFOLIO_API_URL`. Presigned uploads go directly to object storage without the token.

### Guardrail environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORTFOLIO_READ_ONLY` | `false` | Reject every mutating tool before it reaches the API. |
| `PORTFOLIO_PROTECTED_SLUGS` | empty | Comma-separated project slugs that cannot be unpublished or deleted. |
| `PORTFOLIO_REQUIRE_PUBLISH_CONFIRM` | `true` | Require `confirm=<slug\|id>` on `project_publish`. |
| `PORTFOLIO_WRITE_RATE_LIMIT` | `30` | Rolling per-minute cap on mutating tool calls. |
| `PORTFOLIO_UPLOAD_ROOTS` | user home | Semicolon-separated directories that local file uploads may read from. `*` disables the allowlist. |
| `PORTFOLIO_AUDIT_LOG` | `~/.portfolio-mcp/audit.jsonl` | JSONL file for redacted call auditing. Set to `off` to disable. |

Every tool call is written to the audit log with the tool name, outcome, duration, and redacted arguments (long text bodies are replaced with `[omitted N chars]`, tokens and secrets are masked). Plaintext `http://` API URLs are rejected unless the host is loopback.

### Publishing behavior worth knowing

- `project_update`, section/metric CRUD, and `project_refresh_from_github` edit draft fields; call `project_publish` to push them live.
- Media uploads, metadata edits, reordering, and deletes on a **published public** project refresh the live snapshot immediately.
- `project_unpublish` sets publish state to draft but leaves `visibility` unchanged. Pass `visibility: "private"` to `project_update` if you also want to hide the project record.
- `project_sync_now` is asynchronous and may no-op when tracked branch heads already match the latest snapshot; `sync_queue_list` and `sync_queue_cancel` inspect or unqueue pending work.
- Snapshot download URLs expire after 300 seconds; `snapshot_restore` fetches that restore info, downloads the `.bundle`, runs `git bundle verify`, and clones it into `destinationDir` (or previews the commands with `dryRun: true`).
- `offsite_backup_status`, `offsite_backup_schedule_update`, and `offsite_backup_run` inspect, schedule (monthly day 1–28), and manually trigger secondary Backblaze B2 offsite exports.
- `portfolio_revalidate` with no arguments rebuilds the manifest; pass `slugs`, `paths`, or `tags` to purge only those Next.js caches.

---

## Development

```bash
npm run dev        # tsx watch
npm test           # vitest
npm run typecheck
npm run lint
npm run build
```

### Smoke test

List registered tools/resources/prompts without touching the API:

```bash
npm run build
node scripts/smoke.mjs
```

Call read-only tools against a running API:

```powershell
$env:SMOKE_API_URL="http://127.0.0.1:4010"
$env:SMOKE_API_TOKEN="<token>"
$env:SMOKE_CALL_API="1"
node scripts/smoke.mjs
```

For a safe local API run, set `DISABLE_BACKGROUND_JOBS=true` so startup snapshot recovery and the poller do not run:

```bash
DISABLE_BACKGROUND_JOBS=true npm run dev:env --workspace=apps/api
```

---

## Contract source

The Zod schemas in `src/schemas.ts` and DTOs in `src/types.ts` mirror `packages/shared` in the portfolio repository. They are vendored because this package is standalone. If the API contract changes, update both places; `tests/schemas.test.ts` and `tests/server.test.ts` guard the important shapes and the 47-tool surface.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `401 Unauthorized` | Token does not match `ADMIN_API_TOKEN_HASH` | Regenerate the pair and update both sides |
| `Cannot reach the Portfolio API` | Render cold start or wrong URL | The client wakes `/health` with a 90s allowance; check `PORTFOLIO_API_URL` |
| `portfolio://manifest` fails | `PORTFOLIO_MANIFEST_URL` not set or points at the Vercel app | Set it to the public storage URL ending in `public-media/public-projects.json` |
| Upload fails at confirm | Object not in storage | Check bucket credentials and that the presigned PUT succeeded |
| Import takes long | Smart importer clones and parses the repo | Allow up to 3 minutes; the tool timeout is raised for imports |

---

## License

Apache-2.0 — see [LICENSE](LICENSE).
