import { accountRouter, defineApp, router, withApprovals } from "apps";
import { createDaytonaRouter } from "./daytona.js";
import { createE2bRouter } from "./e2b.js";
import { policy } from "./policy.js";
import { orbleApi } from "./provider.js";
import { orbleApiSkill } from "./skills.js";
import { createV1Router } from "./v1.js";

const requirements = {
  user: {
    accounts: {
      orble: orbleApi.many(),
    },
  },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f172a"/><circle cx="32" cy="32" r="18" fill="none" stroke="#c4b5fd" stroke-width="4.5"/><circle cx="32" cy="32" r="6" fill="#38bdf8"/></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

export default defineApp(requirements, async (ctx) => {
  const accounts = ctx.user?.accounts.orble ?? [];

  return {
    skills: [await orbleApiSkill],
    tools: router({
      v1: router(
        await accountRouter(
          accounts,
          async (account) => withApprovals(createV1Router(account), policy),
          { signal: ctx.signal },
        ),
        {
          title: "Orble (v1 REST API)",
          description:
            "Complete project-scoped Orble /v1 REST API (100% MCP + SDK + Pro parity): boxes (list/get/create/rename/resize/keepAwake/suspend/resume/start/fork/vnc/delete), exec (cwd/env/user/then/auto-poll), files (binary + root), ports (list/share/unshare), snapshots (list/create/rename), Pro egress rules (get/set), Pro box networks (list/create/join/leave), Pro secrets (list/set), SSH keys, /v1/me, and raw /v1 escape hatch.",
        },
      ),
      daytona: router(
        await accountRouter(
          accounts,
          async (account) => withApprovals(createDaytonaRouter(account), policy),
          { signal: ctx.signal },
        ),
        {
          title: "Orble (Daytona API)",
          description:
            "Orble's Daytona-compatible API (same project-scoped API key): sandboxes with labels/auto-stop/auto-delete, preview URLs, codeRun, persistent sessions, file search/grep/replace, Git, LSP, Computer Use, and escape hatch.",
        },
      ),
      e2b: router(
        await accountRouter(
          accounts,
          async (account) => withApprovals(createE2bRouter(account), policy),
          { signal: ctx.signal },
        ),
        {
          title: "Orble (E2B API)",
          description:
            "Orble's E2B-compatible API (same project-scoped API key): sandboxes, timeouts, pause/resume, fork, snapshots, Pro egress, and escape hatch.",
        },
      ),
    }),
  };
});
