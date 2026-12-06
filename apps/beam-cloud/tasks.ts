import { array, json, mutation, object, query, router, string } from "apps";
import { encodeSeg, tasksV2Request } from "./http.js";
import type { BeamAccount } from "./provider.js";

export function createTasksRouter(account: BeamAccount) {
  return router({
    status: query(
      {
        description:
          "Get Task v2 status, timestamps, outputs, queue depth, active containers, and stub config (api.beam.cloud/v2/task/{taskId}/).",
        input: object({
          task_id: string({ minLength: 1, description: "Task ID." }),
        }),
      },
      (ctx, input) =>
        tasksV2Request(ctx, account, "GET", `/task/${encodeSeg(input.task_id, "task_id")}/`),
    ),

    cancel: mutation(
      {
        description: "Cancel one or more tasks in batch via api.beam.cloud/v2/task/cancel/.",
        input: object({
          task_ids: array(string({ minLength: 1 })),
        }),
      },
      (ctx, input) =>
        tasksV2Request(ctx, account, "DELETE", "/task/cancel/", {
          task_ids: input.task_ids,
        }),
    ),
  });
}
