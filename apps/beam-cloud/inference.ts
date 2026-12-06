import {
  array,
  json,
  mutation,
  number,
  object,
  query,
  record,
  router,
  string,
} from "apps";
import { encodeSeg, inferenceRequest, stripUndefined } from "./http.js";
import type { BeamAccount } from "./provider.js";

export function createInferenceRouter(account: BeamAccount) {
  return router({
    models: query(
      {
        description: "List models available in Beam's Hosted Inference catalog (/v1/models).",
        input: object({}),
      },
      (ctx) => inferenceRequest(ctx, account, "GET", "/models"),
    ),

    chat_completions: mutation(
      {
        description: "Call an OpenAI-compatible chat model on Beam Hosted Inference (/v1/chat/completions).",
        input: object({
          model: string({ minLength: 1, description: "Model ID from inference.models." }),
          messages: array(
            object({
              role: string({ minLength: 1 }),
              content: string(),
            }),
          ),
          temperature: number().optional(),
          max_tokens: number().optional(),
          extra: record(json()).optional(),
        }),
      },
      (ctx, input) =>
        inferenceRequest(ctx, account, "POST", "/chat/completions", {
          ...(input.extra ?? {}),
          ...stripUndefined({
            model: input.model,
            messages: input.messages,
            temperature: input.temperature,
            max_tokens: input.max_tokens,
          }),
        }),
    ),

    embeddings: mutation(
      {
        description: "Generate embeddings via Beam Hosted Inference (/v1/embeddings).",
        input: object({
          model: string({ minLength: 1, description: "Embedding model ID." }),
          input: json(),
        }),
      },
      (ctx, input) =>
        inferenceRequest(ctx, account, "POST", "/embeddings", {
          model: input.model,
          input: input.input,
        }),
    ),

    invoke: mutation(
      {
        description: "Invoke a custom-schema model in Beam's catalog (/v1/models/{modelId}/invoke).",
        input: object({
          model_id: string({ minLength: 1, description: "Catalog model ID." }),
          payload: record(json()),
        }),
      },
      (ctx, input) =>
        inferenceRequest(
          ctx,
          account,
          "POST",
          `/models/${encodeSeg(input.model_id, "model_id")}/invoke`,
          input.payload,
        ),
    ),
  });
}
