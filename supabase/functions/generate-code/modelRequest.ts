import type { ResponsesInputItem, ResponsesFieldsByModel } from "npm:@lovable.dev/ai-gateway@0.3.8";
import type {} from "../_shared/ai-gateway/models.d.ts";

/** Shared by initial generation and repair rounds; no artificial output cap. */
export function buildCodeRequest(input: ResponsesInputItem[]): ResponsesFieldsByModel["openai/gpt-6-astra"] & { model: "openai/gpt-6-astra" } {
  return {
    model: "openai/gpt-6-astra",
    input,
    text: {
      format: {
        type: "json_schema",
        name: "generated_code",
        strict: true,
        schema: {
          type: "object",
          properties: {
            response: { type: "string" },
            files: {
              type: "array",
              items: {
                type: "object",
                properties: { path: { type: "string" }, content: { type: "string" } },
                required: ["path", "content"],
                additionalProperties: false,
              },
            },
          },
          required: ["response", "files"],
          additionalProperties: false,
        },
      },
    },
  };
}