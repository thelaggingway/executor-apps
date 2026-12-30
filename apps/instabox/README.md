# InstaBox — Executor App

Lets agents connected to [Executor](https://executor.sh) create and run
[InstaBox](https://instabox.sh) cloud Linux sandboxes. Community app, not an official
InstaBox or Executor product.

It has three parts, plus a bundled `instabox` skill that tells agents how to use them:

| Part | What it is |
| :--- | :--- |
| `overview` | One read-only call: machines and usage for every linked workspace. |
| `mcp.*` | InstaBox's own hosted MCP tools (`https://api.instabox.sh/mcp`): create, list, exec, read/write files, suspend/resume, snapshots, usage, delete. InstaBox decides the exact list. |
| `rest.*` | 65 tools on the InstaBox REST API v1, listed below. |

The app page is a read-only React dashboard of the same `overview` data.

### Set up

From the root of this repository, with the `executor` CLI signed in:

```bash
executor apps create --name "InstaBox" --files ./apps/instabox   # saves the source, prints the app id
executor apps deploy --app <app-id> --files ./apps/instabox      # builds it and makes it live
```

Then link an InstaBox API key on the app's page in Executor. Create one on the
[API keys page](https://dashboard.instabox.sh/api-keys) or with
`instabox keys create --name executor`. Each key reaches one workspace, so link one account per
workspace. To check it, call `overview` with `{}`.

Every `mcp.*` and `rest.*` call also takes an `accountId`, which picks the workspace.

### REST tools

| Router | Tools |
| :--- | :--- |
| `rest.machines` (20) | `create`, `patch`, `start`, `stop`, `wake`, `fork`, `restore`, `logs`, `metrics`, `processes`, `disk`, `history`, `history_item`, `usage`, `connection_info`, `keep_awake`, `release_lease`, `sandbox_app_status`, `sandbox_app_open`, `sandbox_app_retry` |
| `rest.workspace` (11) | `me`, `templates`, `catalog_apps`, `operation`, `usage`, `usage_machines`, `orgs`, `org`, `gpu_queue`, `cancel_gpu_queue`, `stats` |
| `rest.webhooks` (7) | `list`, `get`, `create`, `update`, `test`, `deliveries`, `retry_delivery` |
| `rest.ports` (4) | `list_all`, `list`, `expose` (HTTP & raw TCP), `close` |
| `rest.secrets` (4) | `list_org`, `get_machine`, `select_machine`, `refresh_machine` (names and hosts only, never values) |
| `rest.identities` (4) | `list_org`, `put_org`, `get_machine`, `select_machine` (OIDC/JWKS machine identities) |
| `rest.desktop` (4) | `control`, `create_stream`, `stop_stream`, `stream_state` |
| `rest.ssh` (3) | `list_tokens`, `create_token`, `issue_cert` |
| `rest.snapshots` (3) | `get`, `files`, `create` |
| `rest.ci` (3) | `jobs`, `job`, `stats` (GitHub Actions runner jobs & stats) |
| `rest.files` (2) | `list_or_read`, `upload_url` |

> Note: Session-only dashboard endpoints (`/v1/orgs/{id}/machine-groups`, `/v1/machines/{id}/integrations`) require user session/bearer auth and are not accepted with `ibk_` API keys.

### What agents can do without asking

The defaults are in [`policy.ts`](./policy.ts), which matches on tool names:

- **Denied:** deleting anything other than a machine (snapshots, projects, keys, secrets, networks).
- **Needs your approval:** deleting a machine.
- **Runs without asking:** everything else. That includes creating billable machines, running
  commands, `restore` (overwrites a machine's disks), exposing public ports and issuing SSH tokens.

Edit `policy.ts` before deploying if you want approval on more of these, or link a key with
fewer scopes (`instabox keys create --help`).
