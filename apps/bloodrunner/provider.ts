import {
  ProviderError,
  defineProvider,
  header,
  object,
  plain,
  secrets,
  string,
  type AccountOf,
} from "apps";

export const INSTABOX_API_ORIGIN = "https://api.instabox.sh";
export const DEFAULT_SNAPSHOT_NAME = "bloodrunnerv2";
export const DEFAULT_MAX_CONCURRENT = 10;

export const bloodrunnerProvider = defineProvider({
  name: "Bloodrunner (InstaBox)",
  hosts: ["api.instabox.sh"],
  auth: {
    apiKey: secrets({
      label: "Scoped InstaBox API key",
      guide: `
        Create a scoped InstaBox API key on the workspace that holds your Bloodrunner snapshot:
        \`instabox keys create --name bloodrunner --scope machines:read machines:write machines:delete images:read\`

        Do **not** grant \`images:write\` or \`images:delete\` — Bloodrunner only creates, runs, and
        deletes its own zero-secret ephemeral VMs tagged \`metadata.app = "bloodrunner"\`.
      `,
      fields: object({
        workspace: plain(
          string({
            title: "Workspace label",
            description: "Short label for this Bloodrunner InstaBox workspace (e.g. `personal` or `prod`).",
            minLength: 1,
          }),
        ),
        snapshot: plain(
          string({
            title: "Golden snapshot name or ID",
            description:
              "Snapshot name (e.g. `bloodrunnerv2`) or snapshot ID (`sn_...`) containing blood-browser, bloodwright, Chromium fallback, poppler pdftotext, and blood-plan-runner v2.",
            minLength: 1,
          }).default(DEFAULT_SNAPSHOT_NAME),
        ),
        key: string({
          title: "Scoped InstaBox API key",
          description:
            "Scoped `ibk_...` key with `machines:read`, `machines:write`, `machines:delete`, and `images:read`.",
          minLength: 1,
        }),
      }),
      request: ({ key }) => header("x-api-key", key),
    }),
  },
  async health({ account, fetch, signal }) {
    let response: Response;
    try {
      response = await fetch(`${INSTABOX_API_ORIGIN}/v1/snapshots`, {
        method: "GET",
        signal,
        headers: {
          ...account.headers(),
          accept: "application/json",
        },
      });
    } catch {
      throw new ProviderError({ reason: "unavailable" });
    }
    if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
    if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
    if (response.status === 429) throw new ProviderError({ reason: "rate_limited", status: 429 });
    if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
    if (!response.ok) throw new ProviderError({ reason: "rejected", status: response.status });

    const raw = (await response.json().catch(() => null)) as
      | { snapshots?: Array<{ id?: string; name?: string; status?: string }> }
      | Array<{ id?: string; name?: string; status?: string }>
      | null;
    const list = Array.isArray(raw) ? raw : (raw?.snapshots ?? []);
    const target = String(account.fields.snapshot ?? DEFAULT_SNAPSHOT_NAME).trim();
    const match = list.find((s) => s.id === target || s.name === target);
    if (!match) {
      throw new ProviderError({
        reason: "rejected",
        status: 404,
      });
    }
    const label = String(account.fields.workspace ?? "").trim();
    return label ? { accountInfo: { displayName: `${label} (${match.name ?? target})` } } : {};
  },
});

export type BloodrunnerAccount = AccountOf<typeof bloodrunnerProvider>;

export function accountSnapshotRef(account: BloodrunnerAccount): string {
  const raw = String(account.fields.snapshot ?? "").trim();
  return raw || DEFAULT_SNAPSHOT_NAME;
}

export function accountWorkspaceLabel(account: BloodrunnerAccount): string {
  return String(account.fields.workspace ?? account.id).trim() || account.id;
}
