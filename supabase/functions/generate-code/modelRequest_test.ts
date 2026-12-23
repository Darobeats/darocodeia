import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { buildCodeRequest } from "./modelRequest.ts";

Deno.test("code generation uses the powerful model without an artificial output limit", () => {
  const request = buildCodeRequest([{ role: "user", content: "Crea una página" }]);
  equal(request.model, "openai/gpt-6-astra");
  ok(!("max_output_tokens" in request));
  equal(request.text?.format?.type, "json_schema");
  if (request.text?.format?.type === "json_schema") equal(request.text.format.strict, true);
});

Deno.test("code generation preserves reference images", () => {
  const input = [{
    role: "user" as const,
    content: [
      { type: "input_text" as const, text: "Usa este logo" },
      { type: "input_image" as const, image_url: "https://example.com/logo.png", detail: "auto" as const },
    ],
  }];
  deepStrictEqual(buildCodeRequest(input).input, input);
});