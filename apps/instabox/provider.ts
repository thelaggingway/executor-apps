import { defineProvider, header, object, plain, secrets, string } from "apps";
import { mcpHealth } from "apps/mcp";

/** InstaBox's hosted MCP server (Streamable HTTP, stateless). */
export const url = "https://api.instabox.sh/mcp";

export const instabox = defineProvider({
  name: "InstaBox",
  hosts: ["api.instabox.sh"],
  auth: {
    apiKey: secrets({
      label: "API key",
      guide: `
        Each InstaBox API key reaches exactly one workspace (your personal one or a team).
        Link one account per workspace you want to use. InstaBox shows a new key only once.
        For a team workspace you must be an owner or admin to create its key.
      `,
      fields: object({
        workspace: plain(
          string({
            title: "Workspace label",
            description:
              "A short name for the InstaBox workspace this key belongs to, such as `personal` or `team`. Shown on the app page so you can tell accounts apart.",
            minLength: 1,
          }),
        ),
        key: string({
          title: "API key",
          description:
            "Create one on the [API keys page](https://dashboard.instabox.sh/api-keys) (**Create Key**), or run `instabox keys create --name executor` (add `--org <team>` for a team workspace). Starts with `ibk_`.",
          minLength: 1,
        }),
      }),
      request: ({ key }) => header("x-api-key", key),
    }),
  },
  health: (check) => mcpHealth(check, { url, headers: check.account.headers() }),
});
