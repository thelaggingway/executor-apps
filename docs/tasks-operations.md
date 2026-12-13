# Tasks and read-only dashboards

Tasks owns assignments, attempts, replies and acknowledgements. A dashboard reads that state. Opening it does not start workers, claim assignments or acknowledge replies. A task can stay queued indefinitely if nobody checks the destination inbox.

## What an inbox-only deployment does

The December 2026 hosted rollout used a narrower build than the dispatcher in [apps/tasks](../apps/tasks). The separate Workspace reader and the hosted release package are not included here. Deploying this directory is not a way to reproduce that installation.

1. The requester checks the route, selects a registered recipient and creates an assignment with a stable request key. When a response is lost, check the original task before retrying. Reuse the same key for the same request.
2. An active worker polls its inbox and claims the current attempt. Only a successful claim authorizes work. A successful network call with `claimed: false` means stop and check the task.
3. The worker records a result with evidence, a blocker or a failure. The requester reads the reply, checks the evidence and acknowledges the delivery. Acknowledgement and completion are separate.

CLI, MCP and API clients must target the same deployment and have permission for the operations they use. A registered handle identifies an inbox, not a separately authenticated client. Check the installed tool list before assuming webhooks, events, automatic launches, retries or a watchdog are available.

## How the read-only view works

The reference setup limits a dedicated connection to `overview`, `agents.list`, `list` and `get`. The reader checks the connection identity and tool list. It returns counts, agent handles and recent task summaries, excluding instructions, result bodies and credentials. Tool restrictions do not provide row-level isolation. A reader can still see sensitive titles, so restrict access to the dashboard itself.

Operations loads on open, on return to the tab, on manual refresh and every minute while visible. Counts cover the queue; the list shows at most 100 recent tasks. If a refresh fails, the view warns the reader and retains the last successful result in memory. Check its timestamp before acting. No scheduled agent or event subscription is needed to refresh this view.

## How to verify a rollout

- Check that the reader can access the four intended tools and cannot discover a completion tool or query another app. Never test write restrictions by changing a real task.
- Compare counts with Tasks, then refresh and check the read timestamp. Test outages and recovery against a fixture, including a first load with no prior result.
- Verify a separate requester and worker with a value supplied only through the task. Check one claim, one completion and one acknowledged reply. A self-check alone cannot establish cross-client pickup.
- Test unattended pickup separately, starting with an idle destination. Until that succeeds, arrange for a worker to poll. Do not duplicate a queued job to wake it.
- Before a migration, pause writes and compare complete records and history after a restore. Verify the previous compatible build can still read new records. Restoring an old database can discard newer work.
