import {
  array,
  boolean,
  defineApp,
  json,
  mutation,
  number,
  object,
  query,
  router,
  string,
  withApprovals,
  workflow,
  type JsonValue,
  type MutationContext,
  type QueryContext,
  type WorkflowContext,
} from "apps";
import {
  DEFAULT_TTL_SECONDS,
  MAX_INLINE_FILE_BYTES,
  MAX_TTL_SECONDS,
  RUNNER_CONTRACT_VERSION,
  assertPublicHttpUrl,
  assertSafeVmPath,
  createEphemeralMachine,
  deleteManagedMachine,
  downloadMachineFileBase64,
  execInMachine,
  getManagedMachine,
  listManagedMachines,
  parseRunnerJson,
  resolveSnapshot,
  syncVolumeDir,
  writeMachineFile,
  type FetchCtx,
} from "./instabox-client.js";
import { policy } from "./policy.js";
import {
  DEFAULT_MAX_CONCURRENT,
  DEFAULT_SNAPSHOT_NAME,
  accountSnapshotRef,
  accountWorkspaceLabel,
  bloodrunnerProvider,
  type BloodrunnerAccount,
} from "./provider.js";
import {
  bloodrunnerCatalogSkill,
  bloodrunnerDocumentsSkill,
  bloodrunnerPolicySkill,
  bloodrunnerPreviewSkill,
  bloodrunnerPricingSkill,
  bloodrunnerQaSkill,
  bloodrunnerSkill,
} from "./skills.js";

const requirements = {
  user: { accounts: { instabox: bloodrunnerProvider.many() } },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#180b12"/><path d="M32 10C24 22 16 30 16 40a16 16 0 0 0 32 0c0-10-8-18-16-30Z" fill="#dc2626"/><path d="M26 39l5 5 9-11" fill="none" stroke="#fef2f2" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

type QCtx = QueryContext<typeof requirements>;
type MCtx = MutationContext<typeof requirements>;
type WfCtx = WorkflowContext<typeof requirements>;

function resolveAccount(
  accounts: readonly BloodrunnerAccount[],
  accountId?: string,
): BloodrunnerAccount {
  if (accounts.length === 0) {
    throw new Error(
      "No Bloodrunner InstaBox account is connected. Link a scoped InstaBox API key in the Bloodrunner app settings.",
    );
  }
  if (!accountId || accountId.trim() === "") {
    if (accounts.length === 1) return accounts[0]!;
    const choices = accounts
      .map((a) => `${a.id} (${accountWorkspaceLabel(a)})`)
      .join(", ");
    throw new Error(
      `Multiple Bloodrunner accounts are connected; pass accountId. Connected accounts: ${choices}`,
    );
  }
  const match = accounts.find(
    (a) => a.id === accountId || accountWorkspaceLabel(a) === accountId,
  );
  if (!match) {
    throw new Error(`Bloodrunner account "${accountId}" not found.`);
  }
  return match;
}

function safeTtlForTimeout(timeoutSeconds: number, requestedTtl?: number): number {
  const minNeeded = Math.min(MAX_TTL_SECONDS, timeoutSeconds + 180);
  const base = requestedTtl ?? DEFAULT_TTL_SECONDS;
  return Math.max(minNeeded, base);
}

function validatePublicUrls(urls: readonly string[]): string[] {
  if (urls.length === 0) throw new Error("At least one URL is required.");
  return urls.map((u) => assertPublicHttpUrl(u));
}

function validatePlanUrls(steps: readonly JsonValue[]): void {
  for (const raw of steps) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    if (obj.op === "goto" && typeof obj.url === "string") {
      assertPublicHttpUrl(obj.url);
    }
  }
}

function computeResultComplete(mode: string, result: JsonValue): boolean {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  const r = result as Record<string, unknown>;
  if (mode === "batch") return r.allOk === true;
  if (mode === "qa") return r.allPassed === true;
  if (mode === "plan") return r.allStepsOk === true;
  if (mode === "html2doc") return r.allOk === true;
  return true;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const accountIdField = string({
  description:
    "Connected Bloodrunner account ID or workspace label. Optional when only one account is linked.",
}).optional();

const snapshotField = string({
  description:
    "Optional snapshot name or ID override (defaults to the account's configured golden snapshot, e.g. bloodrunnerv3).",
}).optional();

const ttlField = number({
  description:
    "Hard auto-delete safety deadline in seconds (120–1800, auto-raised above timeoutSeconds + 180). Ephemeral runs also delete immediately on completion.",
}).optional();

const volumeField = string({
  description:
    "Optional subdirectory under /insta_volume (e.g. 'bloodrunner/qa-2026-12-27') to copy & sync artifacts before deleting the VM.",
}).optional();

interface RunnerOutcome {
  readonly machineId: string;
  readonly machineName: string;
  readonly snapshot: string;
  readonly bootMs: number;
  readonly deleted: boolean;
  readonly complete: boolean;
  readonly result: JsonValue;
  readonly volumeSync?: { readonly volumePath: string; readonly synced: boolean; readonly error?: string };
  readonly inlineArtifacts?: ReadonlyArray<{
    readonly path: string;
    readonly bytes: number;
    readonly base64?: string;
    readonly error?: string;
  }>;
  readonly omittedArtifactCount?: number;
}

async function executeOneShotRunner(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  params: {
    readonly mode: "batch" | "qa" | "plan" | "html2doc";
    readonly config: Record<string, unknown>;
    readonly snapshot?: string;
    readonly deleteAfterSeconds?: number;
    readonly timeoutSeconds?: number;
    readonly label?: string;
    readonly saveToVolumeDir?: string;
    readonly outDir: string;
    readonly inlineArtifactPaths?: (result: JsonValue) => string[];
    readonly includeArtifactsBase64?: boolean;
    readonly maxInlineArtifacts?: number;
  },
): Promise<RunnerOutcome> {
  const timeoutSeconds = Math.max(15, Math.min(600, Math.floor(params.timeoutSeconds ?? 240)));
  const { machine, snapshot, bootMs } = await createEphemeralMachine(ctx, account, {
    mode: params.mode,
    snapshot: params.snapshot,
    deleteAfterSeconds: safeTtlForTimeout(timeoutSeconds, params.deleteAfterSeconds),
    label: params.label,
  });

  let deleted = false;
  try {
    const execRes = await execInMachine(ctx, account, machine.id, {
      argv: ["blood-plan-runner", params.mode],
      stdin: JSON.stringify({ ...params.config, outDir: params.outDir }),
      timeoutSeconds,
    });
    const result = parseRunnerJson(execRes, params.mode);

    let volumeSync: { readonly volumePath: string; readonly synced: boolean; readonly error?: string } | undefined;
    if (params.saveToVolumeDir) {
      volumeSync = await syncVolumeDir(ctx, account, machine.id, params.outDir, params.saveToVolumeDir);
    }

    let inlineArtifacts:
      | Array<{ readonly path: string; readonly bytes: number; readonly base64?: string; readonly error?: string }>
      | undefined;
    let omittedArtifactCount: number | undefined;
    if (params.includeArtifactsBase64 && params.inlineArtifactPaths) {
      const allPaths = params.inlineArtifactPaths(result);
      const cap = params.maxInlineArtifacts ?? 6;
      if (allPaths.length > cap) {
        omittedArtifactCount = allPaths.length - cap;
      }
      inlineArtifacts = [];
      for (const p of allPaths.slice(0, cap)) {
        try {
          const dl = await downloadMachineFileBase64(ctx, account, machine.id, p, MAX_INLINE_FILE_BYTES);
          inlineArtifacts.push(dl);
        } catch (err) {
          inlineArtifacts.push({ path: p, bytes: 0, error: errorText(err) });
        }
      }
    }

    await deleteManagedMachine(ctx, account, machine.id, { skipTagCheck: true });
    deleted = true;

    const complete =
      computeResultComplete(params.mode, result) &&
      (volumeSync ? volumeSync.synced : true);

    return {
      machineId: machine.id,
      machineName: machine.name,
      snapshot: snapshot.name,
      bootMs,
      deleted,
      complete,
      result,
      ...(volumeSync ? { volumeSync } : {}),
      ...(inlineArtifacts ? { inlineArtifacts } : {}),
      ...(omittedArtifactCount ? { omittedArtifactCount } : {}),
    };
  } finally {
    if (!deleted) {
      await deleteManagedMachine(ctx, account, machine.id, { skipTagCheck: true }).catch(() => undefined);
    }
  }
}

const batchInput = object({
  accountId: accountIdField,
  snapshot: snapshotField,
  urls: array(string({ minLength: 4 })),
  renderer: string({
    description: "'auto' (default: blood-browser + pdftotext + Chromium fallback), 'blood', or 'chromium'.",
  }).optional(),
  concurrency: number({ description: "Parallel workers (1–16, default 6; recommend 3–4 for small-model triage)." }).optional(),
  timeoutMs: number({ description: "Per-URL timeout in ms (default 20000)." }).optional(),
  fallbackToChromium: boolean({
    description: "When renderer='auto', retry blocked/sparse/errored URLs via bloodwright Chromium (default true).",
  }).optional(),
  mainOnly: string({
    description: "Main-content extraction: 'false' (default, safest for pricing/legal), 'auto' (strips banners with automatic full-page fallback if <500 chars), or 'true'.",
  }).optional(),
  extractHeadings: boolean({
    description: "Return document headings with char offsets from the full untruncated document (ideal for giant legal docs).",
  }).optional(),
  searchPatterns: array(string({ minLength: 1 })).optional(),
  chunkOffset: number({
    description: "Starting character offset into the full extracted document (default 0). Combine with maxChars to page giant docs.",
  }).optional(),
  maxChars: number({ description: "Max content chars returned per URL slice (default 12000)." }).optional(),
  minTextChars: number({ description: "Minimum text length before marking sparse (default 80)." }).optional(),
  mustContain: array(string({ minLength: 1 })).optional(),
  tables: boolean({ description: "Also extract HTML tables as 2D string arrays (default false)." }).optional(),
  links: boolean({ description: "Also extract bounded link records + linksCount (default false)." }).optional(),
  maxLinks: number({ description: "Max link records returned per URL when links=true (default 60)." }).optional(),
  includeMetadata: boolean({ description: "Also extract page meta/OG metadata via /v1/metadata (default false)." }).optional(),
  screenshot: boolean({ description: "Capture PNG screenshot per URL into outDir (pair with saveToVolumeDir)." }).optional(),
  savePdf: boolean({ description: "Keep downloaded PDF binaries in outDir (pair with saveToVolumeDir)." }).optional(),
  waitForSelector: string({ description: "Optional CSS selector wait on Chromium fallback/renderer." }).optional(),
  saveToVolumeDir: volumeField,
  deleteAfterSeconds: ttlField,
  timeoutSeconds: number({ description: "Overall VM exec timeout in seconds (default 240, max 600)." }).optional(),
  label: string({ description: "Optional short run label stored in VM metadata." }).optional(),
});

const qaInput = object({
  accountId: accountIdField,
  snapshot: snapshotField,
  urls: array(string({ minLength: 4 })),
  engine: string({
    description: "Browser engine: 'chromium' (default, pixel-accurate CSS/React QA) or 'blood' (fast structural check).",
  }).optional(),
  viewports: array(
    object({
      name: string({ minLength: 1 }),
      width: number({ description: "Viewport width in px." }),
      height: number({ description: "Viewport height in px." }),
    }),
  ).optional(),
  colorSchemes: array(string({ minLength: 1 })).optional(),
  waitMs: number({
    description: "Settle delay in ms after load before screenshot/audit (default 1200; use 1500–2000 for animated heroes).",
  }).optional(),
  waitForSelector: string({ description: "Optional CSS selector that must appear before auditing." }).optional(),
  disableAnimations: boolean({ description: "Inject CSS to disable CSS animations/transitions + prefers-reduced-motion (default false)." }).optional(),
  themeToggleSelector: string({ description: "Optional CSS selector to click for class/attribute-based theme switching." }).optional(),
  toggleOnScheme: string({ description: "Which colorScheme triggers themeToggleSelector (e.g. 'light' or 'dark')." }).optional(),
  dismissSelectors: array(string({ minLength: 1 })).optional(),
  failOnConsoleError: boolean({ description: "Mark capture failed if console.error occurs (default true)." }).optional(),
  failOnRequestError: boolean({ description: "Mark capture failed if any HTTP >=400 subresource occurs (default false)." }).optional(),
  fullPage: boolean({ description: "Capture full scrollable page PNGs (default false)." }).optional(),
  includeScreenshotsBase64: boolean({
    description: "Return captured PNGs inline as base64 (up to 6 files, max 1.5 MB each). Use saveToVolumeDir for >6 captures.",
  }).optional(),
  saveToVolumeDir: volumeField,
  deleteAfterSeconds: ttlField,
  timeoutSeconds: number({ description: "Overall VM exec timeout in seconds (default 240, max 600)." }).optional(),
  label: string({ description: "Optional short run label." }).optional(),
});

const planInput = object({
  accountId: accountIdField,
  snapshot: snapshotField,
  engine: string({
    description: "Browser engine: 'chromium' (default), 'blood', or 'auto'.",
  }).optional(),
  viewport: object({
    width: number(),
    height: number(),
  }).optional(),
  colorScheme: string({ description: "'dark' or 'light' (default 'light')." }).optional(),
  steps: array(json()),
  includeArtifactsBase64: boolean({
    description: "Return any screenshot/pdf artifacts produced by steps inline as base64 (up to 6 files). Default false.",
  }).optional(),
  saveToVolumeDir: volumeField,
  deleteAfterSeconds: ttlField,
  timeoutSeconds: number({ description: "Overall VM exec timeout in seconds (default 240, max 600)." }).optional(),
  label: string({ description: "Optional short run label." }).optional(),
});

const html2docInput = object({
  accountId: accountIdField,
  snapshot: snapshotField,
  format: string({ description: "'pdf' (default) or 'png'." }).optional(),
  paper: string({ description: "PDF paper size (default 'A4')." }).optional(),
  margin: string({ description: "PDF margin CSS value (default '12mm')." }).optional(),
  width: number({ description: "PNG viewport width in px (default 1240)." }).optional(),
  height: number({ description: "PNG viewport height in px (default 1754)." }).optional(),
  fullPage: boolean({ description: "Full-page PNG render (default true)." }).optional(),
  concurrency: number({ description: "Parallel renders (1–8, default 4)." }).optional(),
  items: array(
    object({
      name: string({ minLength: 1 }),
      html: string({ minLength: 1 }),
    }),
  ),
  includeDocsBase64: boolean({
    description: "Return rendered files inline as base64 (up to 6 files, max 1.5 MB each). Use saveToVolumeDir for larger batches.",
  }).optional(),
  saveToVolumeDir: volumeField,
  deleteAfterSeconds: ttlField,
  timeoutSeconds: number({ description: "Overall VM exec timeout in seconds (default 180, max 600)." }).optional(),
  label: string({ description: "Optional short run label." }).optional(),
});

const runScriptInput = object({
  accountId: accountIdField,
  snapshot: snapshotField,
  runtime: string({
    description: "Script runtime: 'node' (ESM with bloodwright-core), 'python' (bloodwright[playwright] venv), or 'blood-browser' (saved JS script).",
  }),
  script: string({ minLength: 1, description: "Full script source code to upload and execute inside the ephemeral VM." }),
  files: array(
    object({
      path: string({ minLength: 1, description: "Destination path under /tmp/work (relative or /tmp/...)." }),
      content: string({ description: "UTF-8 text file content." }),
    }),
  ).optional(),
  artifactPaths: array(string({ minLength: 1 })).optional(),
  saveToVolumeDir: volumeField,
  deleteAfterSeconds: ttlField,
  timeoutSeconds: number({ description: "Script exec timeout in seconds (default 240, max 600)." }).optional(),
  label: string({ description: "Optional short run label." }).optional(),
});

export const capabilities = query(
  {
    description:
      "Return Bloodrunner app contract version, default snapshot name, supported modes, hard safety limits, and conservative small-model defaults.",
    input: object({}),
  },
  async () => ({
    app: "bloodrunner",
    runnerContractVersion: RUNNER_CONTRACT_VERSION,
    defaultSnapshot: DEFAULT_SNAPSHOT_NAME,
    maxConcurrentMachines: DEFAULT_MAX_CONCURRENT,
    maxExecTimeoutSeconds: 600,
    maxInlineArtifacts: 6,
    maxInlineArtifactBytes: MAX_INLINE_FILE_BYTES,
    modes: ["batch", "qa", "plan", "html2doc", "runScript", "jobs", "session"],
    skills: [
      "bloodrunner",
      "bloodrunner-policy",
      "bloodrunner-pricing",
      "bloodrunner-catalog",
      "bloodrunner-qa",
      "bloodrunner-preview",
      "bloodrunner-documents",
    ],
    smallModelDefaults: {
      triageBatchUrls: 10,
      pricingBatchUrls: 5,
      concurrency: 4,
      maxChars: 4000,
      giantDocStrategy: "extractHeadings=true + searchPatterns=[...] + chunkOffset pagination",
    },
  }),
);

export const overview = query(
  {
    description:
      "Read-only status of all connected Bloodrunner accounts: configured golden snapshot readiness/spec and any currently active Bloodrunner ephemeral VMs.",
    input: object({}),
  },
  async (ctx: QCtx) => {
    const accounts = await Promise.all(
      ctx.user.accounts.instabox.map(async (account) => {
        const errors: string[] = [];
        const [snapshot, machines] = await Promise.all([
          resolveSnapshot(ctx, account).catch((err) => {
            errors.push(`snapshot: ${errorText(err)}`);
            return null;
          }),
          listManagedMachines(ctx, account).catch((err) => {
            errors.push(`machines: ${errorText(err)}`);
            return [];
          }),
        ]);
        return {
          accountId: account.id,
          workspace: accountWorkspaceLabel(account),
          configuredSnapshot: accountSnapshotRef(account),
          snapshot,
          activeManagedMachines: machines.map((m) => ({
            id: m.id,
            name: m.name,
            state: m.state,
            vcpus: m.vcpus ?? null,
            memMiB: m.memMiB ?? null,
            createdAt: m.createdAt ?? null,
            deleteAt: m.deleteAt ?? null,
            mode: m.metadata?.mode ?? null,
            label: m.metadata?.label ?? null,
          })),
          errors,
        };
      }),
    );
    return { accounts };
  },
);

export const batch = mutation(
  {
    description:
      "Boot an ephemeral Bloodrunner VM, crawl/extract public HTTP(S) URLs in parallel (blood-browser primary + pdftotext for PDFs + optional Chromium fallback), and delete the VM automatically. Supports mainOnly safety fallback, giant-doc headings/searchPatterns/chunkOffset, tables, links, metadata, and mustContain assertions.",
    input: batchInput,
  },
  async (ctx: MCtx, input) => {
    const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
    const urls = validatePublicUrls(input.urls);
    const outDir = `/tmp/br-batch-${crypto.randomUUID().slice(0, 8)}`;
    const mainOnlyVal =
      input.mainOnly === "true" ? true : input.mainOnly === "auto" ? "auto" : false;

    return executeOneShotRunner(ctx, account, {
      mode: "batch",
      snapshot: input.snapshot,
      deleteAfterSeconds: input.deleteAfterSeconds,
      timeoutSeconds: input.timeoutSeconds,
      label: input.label ?? `batch-${urls.length}`,
      saveToVolumeDir: input.saveToVolumeDir,
      outDir,
      config: {
        urls,
        renderer: input.renderer ?? "auto",
        concurrency: input.concurrency ?? 6,
        timeoutMs: input.timeoutMs ?? 20_000,
        fallbackToChromium: input.fallbackToChromium !== false,
        mainOnly: mainOnlyVal,
        extractHeadings: Boolean(input.extractHeadings),
        ...(input.searchPatterns ? { searchPatterns: input.searchPatterns } : {}),
        chunkOffset: input.chunkOffset ?? 0,
        maxChars: input.maxChars ?? 12_000,
        minTextChars: input.minTextChars ?? 80,
        ...(input.mustContain ? { mustContain: input.mustContain } : {}),
        tables: Boolean(input.tables),
        links: Boolean(input.links),
        maxLinks: input.maxLinks ?? 60,
        includeMetadata: Boolean(input.includeMetadata),
        screenshot: Boolean(input.screenshot),
        savePdf: Boolean(input.savePdf),
        ...(input.waitForSelector ? { waitForSelector: input.waitForSelector } : {}),
      },
    });
  },
);

export const qa = mutation(
  {
    description:
      "Boot an ephemeral Bloodrunner VM and run frontend design & deployment QA across viewports and dark/light modes (default engine: chromium via bloodwright). Checks HTTP status, overflow, broken images, console/page errors, fixed overlays, loaded fonts, and computed style tokens, then deletes the VM.",
    input: qaInput,
  },
  async (ctx: MCtx, input) => {
    const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
    const urls = validatePublicUrls(input.urls);
    const outDir = `/tmp/br-qa-${crypto.randomUUID().slice(0, 8)}`;
    return executeOneShotRunner(ctx, account, {
      mode: "qa",
      snapshot: input.snapshot,
      deleteAfterSeconds: input.deleteAfterSeconds,
      timeoutSeconds: input.timeoutSeconds,
      label: input.label ?? `qa-${urls.length}`,
      saveToVolumeDir: input.saveToVolumeDir,
      outDir,
      includeArtifactsBase64: Boolean(input.includeScreenshotsBase64),
      maxInlineArtifacts: 6,
      inlineArtifactPaths: (res) => {
        const captures = (res as { captures?: Array<{ screenshotPath?: string }> })?.captures ?? [];
        return captures.map((c) => c.screenshotPath).filter((p): p is string => typeof p === "string" && p.length > 0);
      },
      config: {
        urls,
        engine: input.engine ?? "chromium",
        ...(input.viewports ? { viewports: input.viewports } : {}),
        ...(input.colorSchemes ? { colorSchemes: input.colorSchemes } : {}),
        waitMs: input.waitMs ?? 1200,
        ...(input.waitForSelector ? { waitForSelector: input.waitForSelector } : {}),
        disableAnimations: Boolean(input.disableAnimations),
        ...(input.themeToggleSelector ? { themeToggleSelector: input.themeToggleSelector } : {}),
        ...(input.toggleOnScheme ? { toggleOnScheme: input.toggleOnScheme } : {}),
        ...(input.dismissSelectors ? { dismissSelectors: input.dismissSelectors } : {}),
        failOnConsoleError: input.failOnConsoleError !== false,
        failOnRequestError: Boolean(input.failOnRequestError),
        fullPage: Boolean(input.fullPage),
      },
    });
  },
);

export const plan = mutation(
  {
    description:
      "Boot an ephemeral Bloodrunner VM, execute a planned sequence of browser steps (goto, wait, click, fill, press, text, eval, assertText, assertUrl, assertVisible, assertCount, screenshot, pdf, audit), optionally return artifacts, and delete the VM.",
    input: planInput,
  },
  async (ctx: MCtx, input) => {
    const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
    validatePlanUrls(input.steps);
    const outDir = `/tmp/br-plan-${crypto.randomUUID().slice(0, 8)}`;
    return executeOneShotRunner(ctx, account, {
      mode: "plan",
      snapshot: input.snapshot,
      deleteAfterSeconds: input.deleteAfterSeconds,
      timeoutSeconds: input.timeoutSeconds,
      label: input.label ?? `plan-${input.steps.length}`,
      saveToVolumeDir: input.saveToVolumeDir,
      outDir,
      includeArtifactsBase64: Boolean(input.includeArtifactsBase64),
      maxInlineArtifacts: 6,
      inlineArtifactPaths: (res) => {
        const steps = (res as { steps?: Array<{ path?: string }> })?.steps ?? [];
        return steps.map((s) => s.path).filter((p): p is string => typeof p === "string" && p.length > 0);
      },
      config: {
        engine: input.engine ?? "chromium",
        ...(input.viewport ? { viewport: input.viewport } : {}),
        colorScheme: input.colorScheme ?? "light",
        steps: input.steps,
      },
    });
  },
);

export const html2doc = mutation(
  {
    description:
      "Boot an ephemeral Bloodrunner VM and batch-render HTML documents to PDF or PNG at ~3–5 ms/doc via blood-browser. Syncs outputs to /insta_volume or returns inline base64 for small batches, then deletes the VM.",
    input: html2docInput,
  },
  async (ctx: MCtx, input) => {
    const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
    const outDir = `/tmp/br-docs-${crypto.randomUUID().slice(0, 8)}`;
    return executeOneShotRunner(ctx, account, {
      mode: "html2doc",
      snapshot: input.snapshot,
      deleteAfterSeconds: input.deleteAfterSeconds,
      timeoutSeconds: input.timeoutSeconds,
      label: input.label ?? `html2doc-${input.items.length}`,
      saveToVolumeDir: input.saveToVolumeDir,
      outDir,
      includeArtifactsBase64: Boolean(input.includeDocsBase64),
      maxInlineArtifacts: 6,
      inlineArtifactPaths: (res) => {
        const items = (res as { results?: Array<{ path?: string }> })?.results ?? [];
        return items.map((r) => r.path).filter((p): p is string => typeof p === "string" && p.length > 0);
      },
      config: {
        format: input.format ?? "pdf",
        paper: input.paper ?? "A4",
        margin: input.margin ?? "12mm",
        width: input.width ?? 1240,
        height: input.height ?? 1754,
        fullPage: input.fullPage !== false,
        concurrency: input.concurrency ?? 4,
        items: input.items,
      },
    });
  },
);

export const runScript = mutation(
  {
    description:
      "Boot an ephemeral Bloodrunner VM, upload optional fixtures into /tmp/work and a custom Node (bloodwright-core), Python (bloodwright[playwright]), or blood-browser JS script, execute it, optionally pull artifacts or sync /tmp/work to /insta_volume, and delete the VM.",
    input: runScriptInput,
  },
  async (ctx: MCtx, input) => {
    const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
    const runtime = input.runtime.trim().toLowerCase();
    if (!["node", "python", "blood-browser"].includes(runtime)) {
      throw new Error(`Unsupported runtime "${input.runtime}". Choose "node", "python", or "blood-browser".`);
    }

    const timeoutSeconds = Math.max(15, Math.min(600, Math.floor(input.timeoutSeconds ?? 240)));
    const workDir = "/tmp/work";

    const validatedFiles = (input.files ?? []).map((f) => {
      const dest = f.path.startsWith("/") ? f.path : `${workDir}/${f.path}`;
      return { path: assertSafeVmPath(dest, ["/tmp/"]), content: f.content };
    });
    const validatedArtifacts = (input.artifactPaths ?? []).slice(0, 6).map((p) =>
      assertSafeVmPath(p.startsWith("/") ? p : `${workDir}/${p}`, ["/tmp/", "/insta_volume/"]),
    );

    const { machine, snapshot, bootMs } = await createEphemeralMachine(ctx, account, {
      mode: `script-${runtime}`,
      snapshot: input.snapshot,
      deleteAfterSeconds: safeTtlForTimeout(timeoutSeconds, input.deleteAfterSeconds),
      label: input.label ?? runtime,
    });

    let deleted = false;
    try {
      for (const f of validatedFiles) {
        await writeMachineFile(ctx, account, machine.id, f.path, f.content);
      }

      let execRes;
      if (runtime === "node") {
        // Symlink runner node_modules into /tmp/work so ESM resolves `bloodwright-core` AND relative fixture paths work in /tmp/work.
        await execInMachine(ctx, account, machine.id, {
          argv: ["bash", "-lc", "mkdir -p /tmp/work && ln -sfn /opt/blood-runner/runner/node_modules /tmp/work/node_modules"],
          timeoutSeconds: 15,
        });
        const scriptPath = `${workDir}/_job_script.mjs`;
        await writeMachineFile(ctx, account, machine.id, scriptPath, input.script);
        execRes = await execInMachine(ctx, account, machine.id, {
          argv: ["node", scriptPath],
          cwd: workDir,
          timeoutSeconds,
        });
      } else if (runtime === "python") {
        const scriptPath = `${workDir}/job_script.py`;
        await writeMachineFile(ctx, account, machine.id, scriptPath, input.script);
        execRes = await execInMachine(ctx, account, machine.id, {
          argv: ["/opt/blood-runner/venv/bin/python", scriptPath],
          cwd: workDir,
          timeoutSeconds,
        });
      } else {
        const scriptPath = `${workDir}/job_script.js`;
        await writeMachineFile(ctx, account, machine.id, scriptPath, input.script);
        execRes = await execInMachine(ctx, account, machine.id, {
          argv: ["blood-browser", "run", scriptPath],
          cwd: workDir,
          timeoutSeconds,
        });
      }

      let volumeSync;
      if (input.saveToVolumeDir) {
        volumeSync = await syncVolumeDir(ctx, account, machine.id, workDir, input.saveToVolumeDir);
      }

      let inlineArtifacts;
      if (validatedArtifacts.length > 0) {
        inlineArtifacts = [];
        for (const p of validatedArtifacts) {
          try {
            inlineArtifacts.push(await downloadMachineFileBase64(ctx, account, machine.id, p, MAX_INLINE_FILE_BYTES));
          } catch (err) {
            inlineArtifacts.push({ path: p, bytes: 0, error: errorText(err) });
          }
        }
      }

      await deleteManagedMachine(ctx, account, machine.id, { skipTagCheck: true });
      deleted = true;

      return {
        machineId: machine.id,
        machineName: machine.name,
        snapshot: snapshot.name,
        runtime,
        bootMs,
        deleted,
        exitCode: execRes.exitCode,
        timedOut: execRes.timedOut,
        truncated: execRes.truncated,
        stdout: execRes.stdout,
        stderr: execRes.stderr,
        ...(volumeSync ? { volumeSync } : {}),
        ...(inlineArtifacts ? { inlineArtifacts } : {}),
      };
    } finally {
      if (!deleted) {
        await deleteManagedMachine(ctx, account, machine.id, { skipTagCheck: true }).catch(() => undefined);
      }
    }
  },
);

const workflowJobInput = object({
  accountId: accountIdField,
  snapshot: snapshotField,
  mode: string({ description: "Runner mode: 'batch', 'qa', 'plan', or 'html2doc'." }),
  config: json(),
  saveToVolumeDir: volumeField,
  deleteAfterSeconds: ttlField,
  timeoutSeconds: number({ description: "Exec timeout in seconds (default 420, max 600)." }).optional(),
  label: string({ description: "Optional short label." }).optional(),
});

const runJobWorkflow = workflow(
  {
    description:
      "Durable Bloodrunner ephemeral VM workflow: create VM from golden snapshot, run blood-plan-runner, optionally sync artifacts to /insta_volume, and guarantee VM teardown even on failure.",
    input: workflowJobInput,
  },
  async (ctx: WfCtx, input) => {
    const mode = input.mode.trim();
    if (!["batch", "qa", "plan", "html2doc"].includes(mode)) {
      throw new Error(`Unsupported workflow mode "${mode}". Choose batch, qa, plan, or html2doc.`);
    }
    const timeoutSeconds = Math.max(30, Math.min(600, Math.floor(input.timeoutSeconds ?? 420)));
    const outDir = `/tmp/br-wf-${mode}-${ctx.runId.slice(0, 8)}`;

    const created = await ctx.step.do(
      "create-vm",
      { retries: { limit: 1, delay: "3 seconds", backoff: "constant" }, timeout: "2 minutes" },
      async (step) => {
        const account = resolveAccount(step.user.accounts.instabox, input.accountId);
        const res = await createEphemeralMachine(step, account, {
          mode: `wf-${mode}`,
          snapshot: input.snapshot,
          deleteAfterSeconds: safeTtlForTimeout(timeoutSeconds, input.deleteAfterSeconds ?? 900),
          label: input.label ?? mode,
        });
        return {
          accountId: account.id,
          machineId: res.machine.id,
          machineName: res.machine.name,
          snapshot: res.snapshot.name,
          bootMs: res.bootMs,
        };
      },
    );

    let result: JsonValue = null;
    let runError: string | null = null;
    let volumeSync: { readonly volumePath: string; readonly synced: boolean; readonly error?: string } | null = null;

    try {
      result = await ctx.step.do(
        "execute-runner",
        { retries: { limit: 0, delay: "2 seconds", backoff: "constant" }, timeout: "10 minutes" },
        async (step) => {
          const account = resolveAccount(step.user.accounts.instabox, created.accountId);
          const cfgObj =
            input.config && typeof input.config === "object" && !Array.isArray(input.config)
              ? (input.config as Record<string, unknown>)
              : {};
          const execRes = await execInMachine(step, account, created.machineId, {
            argv: ["blood-plan-runner", mode],
            stdin: JSON.stringify({ ...cfgObj, outDir }),
            timeoutSeconds,
          });
          return parseRunnerJson(execRes, mode);
        },
      );

      if (input.saveToVolumeDir) {
        volumeSync = await ctx.step.do(
          "sync-volume",
          { retries: { limit: 1, delay: "2 seconds", backoff: "constant" }, timeout: "1 minute" },
          async (step) => {
            const account = resolveAccount(step.user.accounts.instabox, created.accountId);
            return syncVolumeDir(step, account, created.machineId, outDir, input.saveToVolumeDir!);
          },
        );
      }
    } catch (err) {
      runError = errorText(err);
    } finally {
      await ctx.step.do(
        "delete-vm",
        { retries: { limit: 2, delay: "3 seconds", backoff: "exponential" }, timeout: "1 minute" },
        async (step) => {
          const account = resolveAccount(step.user.accounts.instabox, created.accountId);
          return deleteManagedMachine(step, account, created.machineId, { skipTagCheck: true });
        },
      );
    }

    const executionOk = runError === null;
    const resultComplete = executionOk && computeResultComplete(mode, result);
    const volumeSynced = volumeSync ? volumeSync.synced : true;

    return {
      ok: executionOk && resultComplete && volumeSynced,
      executionOk,
      resultComplete,
      volumeSynced,
      mode,
      machineId: created.machineId,
      machineName: created.machineName,
      snapshot: created.snapshot,
      bootMs: created.bootMs,
      deleted: true,
      ...(runError ? { error: runError } : {}),
      ...(volumeSync ? { volumeSync } : {}),
      result,
    };
  },
);

const jobs = router(
  {
    start: mutation(
      {
        description:
          "Start an asynchronous durable Bloodrunner workflow for long sweeps (e.g. 50–200 PrivacyWatch URLs or large QA matrices). Returns a runId to inspect via jobs.status.",
        input: object({
          accountId: accountIdField,
          snapshot: snapshotField,
          mode: string({ description: "'batch', 'qa', 'plan', or 'html2doc'." }),
          config: json(),
          saveToVolumeDir: volumeField,
          deleteAfterSeconds: ttlField,
          timeoutSeconds: number({ description: "Exec timeout in seconds (default 420, max 600)." }).optional(),
          label: string({ description: "Optional short label." }).optional(),
          key: string({ description: "Optional idempotency key (1–128 chars)." }).optional(),
        }),
      },
      async (ctx: MCtx, input) => {
        const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
        const mode = input.mode.trim();
        if (!["batch", "qa", "plan", "html2doc"].includes(mode)) {
          throw new Error(`Unsupported mode "${mode}". Choose batch, qa, plan, or html2doc.`);
        }
        // Validate public URLs upfront before spawning a workflow.
        if (input.config && typeof input.config === "object" && !Array.isArray(input.config)) {
          const c = input.config as Record<string, unknown>;
          if ((mode === "batch" || mode === "qa") && Array.isArray(c.urls)) {
            validatePublicUrls(c.urls.map(String));
          }
          if (mode === "plan" && Array.isArray(c.steps)) {
            validatePlanUrls(c.steps as JsonValue[]);
          }
        }
        const wfInput: Record<string, JsonValue> = {
          accountId: account.id,
          mode,
          config: input.config,
        };
        if (input.snapshot !== undefined) wfInput.snapshot = input.snapshot;
        if (input.saveToVolumeDir !== undefined) wfInput.saveToVolumeDir = input.saveToVolumeDir;
        if (input.deleteAfterSeconds !== undefined) wfInput.deleteAfterSeconds = input.deleteAfterSeconds;
        if (input.timeoutSeconds !== undefined) wfInput.timeoutSeconds = input.timeoutSeconds;
        if (input.label !== undefined) wfInput.label = input.label;
        const started = await ctx.workflows.start({
          workflow: "runJob",
          input: wfInput,
          ...(input.key ? { key: input.key } : {}),
        });
        return { started, accountId: account.id };
      },
    ),

    status: query(
      {
        description: "Get the status and final output of a Bloodrunner durable workflow run.",
        input: object({
          runId: string({ minLength: 1, description: "Workflow run ID returned by jobs.start." }),
        }),
      },
      async (ctx: QCtx, { runId }) => ctx.workflows.get({ run: runId }),
    ),

    list: query(
      {
        description: "List recent Bloodrunner durable workflow runs.",
        input: object({
          limit: number({ description: "Max runs to return (1–100, default 20)." }).optional(),
        }),
      },
      async (ctx: QCtx, { limit }) => ctx.workflows.list({ limit: limit ?? 20 }),
    ),

    cancel: mutation(
      {
        description: "Terminate a running Bloodrunner workflow run (call cleanup afterwards if a VM was mid-flight).",
        input: object({
          runId: string({ minLength: 1, description: "Workflow run ID to terminate." }),
        }),
      },
      async (ctx: MCtx, { runId }) => ctx.workflows.terminate({ run: runId }),
    ),
  },
  {
    title: "Durable Jobs",
    description:
      "Async workflow orchestration for long-running sweeps (50–200 URLs, multi-page QA suites, or large synthetic PDF batches) with guaranteed VM teardown.",
  },
);

const session = router(
  {
    start: mutation(
      {
        description:
          "Start a tagged ephemeral Bloodrunner VM for interactive multi-turn browsing (bloodwright ARIA --diff, giant-doc chunk inspection, or local loopback mock preview testing). Always call session.close when finished.",
        input: object({
          accountId: accountIdField,
          snapshot: snapshotField,
          deleteAfterSeconds: ttlField,
          label: string({ description: "Short label for this interactive session." }).optional(),
        }),
      },
      async (ctx: MCtx, input) => {
        const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
        const { machine, snapshot, bootMs } = await createEphemeralMachine(ctx, account, {
          mode: "session",
          snapshot: input.snapshot,
          deleteAfterSeconds: input.deleteAfterSeconds ?? 900,
          label: input.label,
        });
        return {
          accountId: account.id,
          machineId: machine.id,
          name: machine.name,
          snapshot: snapshot.name,
          bootMs,
          deleteAt: machine.deleteAt ?? null,
        };
      },
    ),

    bloodwright: mutation(
      {
        description:
          "Run a bloodwright CLI command inside an active Bloodrunner session VM (e.g. args: ['open', 'https://example.com', '--engine', 'auto'] or ['snapshot', '--interactive', '--diff']).",
        input: object({
          accountId: accountIdField,
          machineId: string({ minLength: 1, description: "Bloodrunner session machineId from session.start." }),
          args: array(string()),
          sessionName: string({ description: "Optional bloodwright --session name (default 'default')." }).optional(),
          timeoutSeconds: number({ description: "Command timeout in seconds (default 60)." }).optional(),
        }),
      },
      async (ctx: MCtx, input) => {
        const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
        await getManagedMachine(ctx, account, input.machineId);
        const argv = [
          "bloodwright",
          ...(input.sessionName ? ["--session", input.sessionName] : []),
          ...input.args,
        ];
        return execInMachine(ctx, account, input.machineId, {
          argv,
          timeoutSeconds: input.timeoutSeconds ?? 60,
        });
      },
    ),

    exec: mutation(
      {
        description:
          "Run a command inside an active Bloodrunner session VM (e.g., blood-browser CLI, blood-plan-runner against a local 127.0.0.1 mock preview server).",
        input: object({
          accountId: accountIdField,
          machineId: string({ minLength: 1, description: "Bloodrunner session machineId." }),
          cmd: string({ description: "Shell command run with bash -lc. Set cmd or argv." }).optional(),
          argv: array(string()).optional(),
          stdin: string({ description: "Optional UTF-8 stdin text." }).optional(),
          cwd: string({ description: "Working directory inside VM." }).optional(),
          timeoutSeconds: number({ description: "Command timeout in seconds (default 120, max 600)." }).optional(),
        }),
      },
      async (ctx: MCtx, input) => {
        const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
        await getManagedMachine(ctx, account, input.machineId);
        return execInMachine(ctx, account, input.machineId, {
          cmd: input.cmd,
          argv: input.argv,
          stdin: input.stdin,
          cwd: input.cwd,
          timeoutSeconds: input.timeoutSeconds ?? 120,
        });
      },
    ),

    writeFile: mutation(
      {
        description: "Upload a UTF-8 file (HTML, script, mock fixture) into /tmp/... inside an active Bloodrunner session VM.",
        input: object({
          accountId: accountIdField,
          machineId: string({ minLength: 1 }),
          path: string({ minLength: 1, description: "Destination path under /tmp/ (e.g. /tmp/work/index.html)." }),
          content: string({ description: "UTF-8 file content." }),
        }),
      },
      async (ctx: MCtx, input) => {
        const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
        const safePath = assertSafeVmPath(input.path, ["/tmp/"]);
        await getManagedMachine(ctx, account, input.machineId);
        return writeMachineFile(ctx, account, input.machineId, safePath, input.content);
      },
    ),

    readFile: query(
      {
        description:
          "Download an artifact file (PNG, PDF, JSON, log) from /tmp/... or /insta_volume/... inside an active Bloodrunner session VM as base64 (max 1.5 MB).",
        input: object({
          accountId: accountIdField,
          machineId: string({ minLength: 1 }),
          path: string({ minLength: 1, description: "File path inside VM under /tmp/ or /insta_volume/." }),
        }),
      },
      async (ctx: QCtx, input) => {
        const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
        const safePath = assertSafeVmPath(input.path, ["/tmp/", "/insta_volume/"]);
        await getManagedMachine(ctx, account, input.machineId);
        return downloadMachineFileBase64(ctx, account, input.machineId, safePath, MAX_INLINE_FILE_BYTES);
      },
    ),

    close: mutation(
      {
        description:
          "Immediately delete an active Bloodrunner session VM. Structurally refuses any VM not tagged metadata.app='bloodrunner'.",
        input: object({
          accountId: accountIdField,
          machineId: string({ minLength: 1, description: "Bloodrunner session machineId to delete." }),
        }),
      },
      async (ctx: MCtx, input) => {
        const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
        return deleteManagedMachine(ctx, account, input.machineId);
      },
    ),
  },
  {
    title: "Interactive Sessions",
    description:
      "Multi-turn ephemeral VM sessions for exploratory bloodwright ARIA --diff browsing or isolated local preview testing.",
  },
);

export const cleanup = mutation(
  {
    description:
      "Sweep and delete stale Bloodrunner-tagged VMs (metadata.app='bloodrunner') older than maxAgeMinutes (default 20, or 0 to delete all Bloodrunner VMs). Never touches non-Bloodrunner VMs.",
    input: object({
      accountId: accountIdField,
      maxAgeMinutes: number({
        description: "Delete Bloodrunner VMs older than this many minutes (default 20; pass 0 to delete all active Bloodrunner VMs).",
      }).optional(),
      dryRun: boolean({ description: "Preview which Bloodrunner VMs would be deleted without deleting them." }).optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const account = resolveAccount(ctx.user.accounts.instabox, input.accountId);
    const maxAgeMs = Math.max(0, input.maxAgeMinutes ?? 20) * 60_000;
    const now = Date.now();
    const managed = await listManagedMachines(ctx, account);
    const candidates = managed.filter((m) => {
      if (maxAgeMs === 0) return true;
      const created = m.createdAt ? Date.parse(m.createdAt) : 0;
      return created > 0 && now - created >= maxAgeMs;
    });

    if (input.dryRun) {
      return {
        dryRun: true,
        totalManaged: managed.length,
        wouldDelete: candidates.map((m) => ({ id: m.id, name: m.name, state: m.state, createdAt: m.createdAt ?? null })),
      };
    }

    const deleted: Array<{ id: string; name: string; ok: boolean; error?: string }> = [];
    for (const m of candidates) {
      try {
        await deleteManagedMachine(ctx, account, m.id);
        deleted.push({ id: m.id, name: m.name, ok: true });
      } catch (err) {
        deleted.push({ id: m.id, name: m.name, ok: false, error: errorText(err) });
      }
    }
    return {
      dryRun: false,
      totalManaged: managed.length,
      deletedCount: deleted.filter((d) => d.ok).length,
      deleted,
    };
  },
);

export default defineApp(requirements, async () => ({
  skills: [
    await bloodrunnerSkill,
    await bloodrunnerPolicySkill,
    await bloodrunnerPricingSkill,
    await bloodrunnerCatalogSkill,
    await bloodrunnerQaSkill,
    await bloodrunnerPreviewSkill,
    await bloodrunnerDocumentsSkill,
  ],
  tools: withApprovals(
    router({
      capabilities,
      overview,
      batch,
      qa,
      plan,
      html2doc,
      runScript,
      jobs,
      session,
      cleanup,
    }),
    policy,
  ),
  workflows: {
    runJob: runJobWorkflow,
  },
}));
