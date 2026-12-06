/** Shared shapes; safe to import from browser and server code. */
import { array, json, object, string } from "apps";

/** One linked InstaBox account and what its workspace currently holds. */
export const WorkspaceOverview = object({
  accountId: string(),
  workspace: string(),
  /** Machines as InstaBox's list_machines returns them. */
  machines: json(),
  /** Usage as InstaBox's get_usage returns it. */
  usage: json(),
  /** Messages for parts that could not be read. */
  errors: array(string()),
});

export const Overview = object({ workspaces: array(WorkspaceOverview) });
