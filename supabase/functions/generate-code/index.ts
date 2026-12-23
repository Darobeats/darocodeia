import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3.23.8";
import {
  streamResponse,
  PaymentRequiredError,
  RateLimitError,
  type ResponsesInputItem,
} from "npm:@lovable.dev/ai-gateway@0.3.8";
import type {} from "../_shared/ai-gateway/models.d.ts";
import { buildCodeRequest } from "./modelRequest.ts";
import {
  checkFiles,
  formatIssues,
  PREVIEW_PACKAGES,
  type CodeFile,
} from "../_shared/codeCheck.ts";

const MAX_CONTEXT_FILES = 150;
const MAX_CHARS_PER_FILE = 24_000;
const MAX_TOTAL_CONTEXT_CHARS = 400_000;
const MAX_REPAIR_ROUNDS = 2;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const BodySchema = z.object({
  prompt: z.string().min(1).max(60_000),
  projectId: z.string().uuid(),
  promptId: z.string().uuid().nullish(),
  websiteContext: z
    .object({
      url: z.string().max(2000).optional(),
      markdown: z.string().optional(),
      branding: z.any().optional(),
      metadata: z.any().optional(),
    })
    .passthrough()
    .nullish(),
  referenceImages: z
    .array(z.object({ url: z.string().url().startsWith("https://").max(4000), name: z.string().max(300) }))
    .max(8)
    .nullish(),
});
type Body = z.infer<typeof BodySchema>;

interface ParsedResponse {
  response: string;
  files: CodeFile[];
}

const LANG_MAP: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  css: "css",
  html: "html",
  json: "json",
  md: "markdown",
};

function stripFences(raw: string): string {
  let clean = raw.trim();
  if (clean.startsWith("```json")) clean = clean.slice(7);
  else if (clean.startsWith("```")) clean = clean.slice(3);
  if (clean.endsWith("```")) clean = clean.slice(0, -3);
  return clean.trim();
}

function tryParse(raw: string): ParsedResponse | null {
  try {
    const parsed = JSON.parse(stripFences(raw));
    if (parsed && typeof parsed === "object") {
      return {
        response: typeof parsed.response === "string" ? parsed.response : "",
        files: sanitizeFiles(parsed.files),
      };
    }
  } catch {
    // fall through
  }
  return null;
}

function sanitizeFiles(input: unknown): CodeFile[] {
  return (Array.isArray(input) ? input : [])
    .filter(
      (f): f is CodeFile => !!f && typeof f.path === "string" && typeof f.content === "string"
    )
    .map((f) => ({ path: f.path.replace(/^\/+/, "").trim(), content: f.content }))
    .filter(
      (f) =>
        f.path.length > 0 &&
        f.path.length <= 300 &&
        !f.path.includes("..") &&
        !f.path.includes("\\") &&
        !/^[a-zA-Z]:/.test(f.path) &&
        f.content.length <= 400_000
    )
    .slice(0, 200);
}

/** Streams one model call to its end and returns the full text. */
async function callModel(messages: ResponsesInputItem[]): Promise<string> {
  const stream = await streamResponse(buildCodeRequest(messages));
  let text = "";
  for await (const event of stream) {
    if (event.type === "response.output_text.delta") text += event.delta;
    if (event.type === "response.refusal.delta") {
      throw new Error("La IA no pudo atender esta petición. Revisa las instrucciones e intenta de nuevo.");
    }
    if (event.type === "response.incomplete") {
      throw new Error("La IA no pudo completar la generación. No se guardaron cambios incompletos.");
    }
  }
  return text;
}

function formatProjectMemory(
  rows: Array<{ context_type: string; key: string; value: unknown }> | null
): string {
  if (!rows || rows.length === 0) return "";
  const groups: Array<[string, string]> = [
    ["tech_stack", "TECH STACK"],
    ["style_guide", "STYLE GUIDE"],
    ["learned_preference", "USER PREFERENCES"],
    ["business_rules", "BUSINESS RULES"],
  ];
  const sections = groups
    .map(([type, title]) => {
      const items = rows.filter((r) => r.context_type === type);
      if (items.length === 0) return "";
      return `${title}:\n${items.map((i) => `- ${i.key}: ${JSON.stringify(i.value)}`).join("\n")}`;
    })
    .filter(Boolean);
  if (sections.length === 0) return "";
  return `\n\n=== PROJECT MEMORY ===\nALWAYS stay consistent with these project guidelines:\n\n${sections.join("\n\n")}\n`;
}

function formatWebsiteContext(ctx: Body["websiteContext"]): string {
  if (!ctx) return "";
  const b = ctx.branding as
    | { colorScheme?: string; colors?: Record<string, string>; fonts?: Array<{ family: string }> }
    | undefined;
  const m = ctx.metadata as { title?: string; description?: string } | undefined;
  const branding = b
    ? `\nBRANDING INFORMATION:
- Color Scheme: ${b.colorScheme || "Unknown"}
- Primary Color: ${b.colors?.primary || "Not detected"}
- Secondary Color: ${b.colors?.secondary || "Not detected"}
- Background: ${b.colors?.background || "Not detected"}
- Text Color: ${b.colors?.textPrimary || "Not detected"}
- Fonts: ${b.fonts?.map((f) => f.family).join(", ") || "Not detected"}\n`
    : "";
  return `\n\n=== WEBSITE DUPLICATION CONTEXT ===
The user wants to replicate a webpage. Use this information to create an accurate replica:

Original URL: ${ctx.url ?? ""}
Title: ${m?.title || "Unknown"}
Description: ${m?.description || "No description"}
${branding}
PAGE CONTENT (Markdown):
${ctx.markdown?.slice(0, 20_000) || "No content extracted"}

Match the original structure, styling and content closely. Use the exact detected colors and fonts when possible.\n`;
}

async function setPrompt(
  db: SupabaseClient,
  promptId: string | null,
  fields: Record<string, unknown>
) {
  if (!promptId) return;
  const { error } = await db.from("project_prompts").update(fields).eq("id", promptId);
  if (error) console.error("Failed to update prompt:", error.message);
}

interface JobResult {
  success: boolean;
  filesCreated: number;
  error?: string;
}

async function runGeneration(
  db: SupabaseClient,
  body: Body,
  userId: string,
  promptId: string | null
): Promise<JobResult> {
  const { projectId, prompt } = body;
  try {
    const [{ data: memory }, { data: projectFiles }] = await Promise.all([
      db.from("project_context").select("context_type, key, value").eq("project_id", projectId),
      db
        .from("project_files")
        .select("file_path, content, language")
        .eq("project_id", projectId)
        .order("file_path")
        .limit(1000),
    ]);

    const codeFiles = (projectFiles ?? []).filter(
      (f) => f.language !== "image" && !f.file_path.startsWith("references/")
    );
    const existingPaths = (projectFiles ?? []).map((f) => f.file_path);
    // Projects with their own package.json (e.g. imported from GitHub) may use any package/alias.
    const strictPreview = !existingPaths.includes("package.json");

    let contextChars = 0;
    const contextParts: string[] = [];
    for (const f of codeFiles.slice(0, MAX_CONTEXT_FILES)) {
      const full = f.content ?? "";
      const truncated = full.length > MAX_CHARS_PER_FILE;
      const text = truncated ? full.slice(0, MAX_CHARS_PER_FILE) : full || "(empty)";
      if (contextChars + text.length > MAX_TOTAL_CONTEXT_CHARS) break;
      contextChars += text.length;
      contextParts.push(
        `--- ${f.file_path}${truncated ? " (TRUNCATED: do not rewrite this file)" : ""} ---\n${text}`
      );
    }
    const filesContext =
      contextParts.length > 0
        ? `\n\n=== CURRENT PROJECT FILES ===\nAll file paths: ${existingPaths.join(", ")}\n\n${contextParts.join("\n\n")}`
        : "\n\nThe project has no files yet: create the complete initial app, including src/App.tsx.";

    const images = body.referenceImages ?? [];
    const imageInstructions =
      images.length > 0
        ? `\n\nREFERENCE IMAGES: the user attached ${images.length} image(s) (logos or visual references). Analyze their colors, layout, typography and spacing and replicate that visual style with Tailwind. When an image is a logo or asset to show in the page, use its exact URL in an <img> tag: ${images
            .map((i) => `${i.name} -> ${i.url}`)
            .join(" | ")}`
        : "";

    const environmentRules = strictPreview
      ? `PREVIEW ENVIRONMENT (the code runs in an in-browser bundler; breaking these rules leaves the preview blank):
- Entry point is src/App.tsx and it MUST have a default export. Do not create main.tsx, vite.config or package.json.
- Only these packages exist: ${PREVIEW_PACKAGES.join(", ")}. Never import any other package.
- Use relative imports only ("./", "../"). Never use the "@/" alias.
- Every relative import must point to a file that exists in the project or that you create in this same response.
- Tailwind CSS is loaded from the CDN with its default theme: use standard utilities and arbitrary values (bg-[#11110F]); do not rely on a custom tailwind.config or on @apply.
- Never import image or font files; reference them by full https URL.`
      : `This project has its own package.json: follow its existing stack, dependencies and import style.`;

    const systemPrompt = `You are a senior front-end engineer and product designer generating production-ready code for a web app builder.
${formatProjectMemory(memory)}${imageInstructions}
STACK: React 18 + TypeScript + Tailwind CSS. Multi-page apps may use react-router-dom with pages in src/pages/ and routes in src/App.tsx.

${environmentRules}

QUALITY BAR:
- Follow the user's request exactly and keep everything they did not ask to change.
- When editing, return the COMPLETE new content of each file you change and ONLY files you change or create. Never return a partial file, a diff or placeholders like "// rest of the code".
- Build polished, responsive (mobile-first) and accessible UI: clear visual hierarchy, consistent spacing, semantic HTML, alt text, visible focus states and real, specific copy in the user's language (no lorem ipsum).
- Split the UI into small reusable components under src/components/.
- Before answering, re-read every file you wrote and check that brackets, JSX tags, template strings and imports are valid and that no stray words are left in the code.

OUTPUT: respond with ONE valid JSON object and nothing else:
{"response": "<short explanation in Spanish of what you built or changed>", "files": [{"path": "src/components/Navbar.tsx", "content": "<full file content>"}]}${filesContext}${formatWebsiteContext(body.websiteContext)}`;

    const userContent =
      images.length > 0
        ? [
            { type: "input_text" as const, text: prompt },
            ...images.map((img) => ({
              type: "input_image" as const,
              image_url: img.url,
              detail: "auto" as const,
            })),
          ]
        : prompt;

    const baseMessages: ResponsesInputItem[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent },
    ];

    let parsed = tryParse(await callModel(baseMessages));
    if (!parsed) {
      // The answer was not valid JSON (usually cut off): ask again for a smaller, valid answer.
      console.error("generate-code: invalid JSON from model, retrying once");
      parsed = tryParse(
        await callModel([
          ...baseMessages,
          {
            role: "user",
            content:
              "Your previous answer was not valid JSON or was cut off. Answer again with ONE valid JSON object. If the work is large, deliver the most important files first (at most 10 files) and say in \"response\" what is still pending.",
          },
        ])
      );
    }
    if (!parsed) {
      await setPrompt(db, promptId, {
        status: "error",
        response: "La IA devolvió una respuesta que no se pudo interpretar. Intenta de nuevo o divide la petición en pasos más pequeños.",
      });
      return { success: false, filesCreated: 0, error: "Invalid AI response format" };
    }

    // Verify the generated code and let the model fix what is broken before saving.
    let files = parsed.files;
    let issues = checkFiles(files, existingPaths, { strictPreview });
    for (let round = 0; round < MAX_REPAIR_ROUNDS && issues.length > 0; round++) {
      console.log(`generate-code: repair round ${round + 1}, ${issues.length} issue(s)`);
      const broken = new Set(issues.map((i) => i.path));
      const repaired = tryParse(
        await callModel([
          {
            role: "system",
            content: `You fix generated React + TypeScript + Tailwind files. ${environmentRules}\n\nProject file paths: ${[
              ...new Set([...existingPaths, ...files.map((f) => f.path)]),
            ].join(", ")}\n\nRespond with ONE valid JSON object: {"response": "", "files": [{"path": "...", "content": "<full corrected file>"}]}. Return the full content of every file you fix or create, change nothing else in them, and return no other files.`,
          },
          {
            role: "user",
            content: `These problems were found:\n${formatIssues(issues)}\n\nFiles to fix:\n${files
              .filter((f) => broken.has(f.path))
              .map((f) => `--- ${f.path} ---\n${f.content}`)
              .join("\n\n")}`,
          },
        ])
      );
      if (!repaired || repaired.files.length === 0) break;
      const merged = new Map(files.map((f) => [f.path, f]));
      for (const f of repaired.files) merged.set(f.path, f);
      files = [...merged.values()];
      issues = checkFiles(files, existingPaths, { strictPreview });
    }

    let responseText = parsed.response || "Cambios generados.";
    if (issues.length > 0) {
      responseText += `\n\n⚠️ Puede quedar un error en: ${[...new Set(issues.map((i) => i.path))].join(
        ", "
      )}. Si la vista previa no carga, pulsa «Corregir con IA».`;
    }

    if (files.length > 0) {
      const now = new Date().toISOString();
      const rows = files.map((file) => ({
        project_id: projectId,
        file_path: file.path,
        content: file.content,
        language: LANG_MAP[file.path.split(".").pop()?.toLowerCase() || ""] || "plaintext",
        updated_at: now,
      }));

      const { data: saved, error: upsertError } = await db
        .from("project_files")
        .upsert(rows, { onConflict: "project_id,file_path" })
        .select("id, file_path, content");

      if (upsertError) {
        console.error("Failed to save generated files:", upsertError.message);
        await setPrompt(db, promptId, {
          status: "error",
          response: "No se pudieron guardar los archivos generados. Intenta de nuevo.",
        });
        return { success: false, filesCreated: 0, error: "Could not save generated files" };
      }

      if (saved && saved.length > 0) {
        const { data: lastVersions } = await db
          .from("file_versions")
          .select("file_path, version_number")
          .eq("project_id", projectId)
          .in(
            "file_path",
            saved.map((f) => f.file_path)
          );
        const latest = new Map<string, number>();
        for (const v of lastVersions ?? []) {
          const n = v.version_number ?? 0;
          if (n > (latest.get(v.file_path) ?? 0)) latest.set(v.file_path, n);
        }
        const { error: versionError } = await db.from("file_versions").insert(
          saved.map((f) => ({
            file_id: f.id,
            project_id: projectId,
            file_path: f.file_path,
            content: f.content,
            version_number: (latest.get(f.file_path) ?? 0) + 1,
            change_type: "ai_generated",
            change_description: responseText.slice(0, 300),
            created_by: userId,
          }))
        );
        if (versionError) console.error("Failed to save file versions:", versionError.message);
      }
    }

    await setPrompt(db, promptId, {
      response: responseText,
      status: "completed",
      completed_at: new Date().toISOString(),
    });
    return { success: true, filesCreated: files.length };
  } catch (error) {
    console.error("generate-code error:", error);
    let message = "Ocurrió un error al generar el código. Intenta de nuevo.";
    let code = "An unexpected error occurred";
    if (error instanceof RateLimitError) {
      message = "La IA está recibiendo demasiadas peticiones. Espera un momento e intenta de nuevo.";
      code = "Rate limit exceeded";
    } else if (error instanceof PaymentRequiredError) {
      message = "No hay créditos de IA disponibles. Añade créditos para seguir generando.";
      code = "Payment required";
    }
    await setPrompt(db, promptId, { status: "error", response: message });
    return { success: false, filesCreated: 0, error: code };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const db = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Unauthorized" }, 401);
    const authClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser();
    if (authError || !user) return json({ error: "Unauthorized" }, 401);

    const parsedBody = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsedBody.success) {
      return json({ error: parsedBody.error.flatten().fieldErrors }, 400);
    }
    const body = parsedBody.data;

    // The caller must own the project
    const { data: project } = await db
      .from("projects")
      .select("id")
      .eq("id", body.projectId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (!project) return json({ error: "Forbidden" }, 403);

    // The prompt row (if any) must belong to this project
    let promptId: string | null = null;
    if (body.promptId) {
      const { data: ownedPrompt } = await db
        .from("project_prompts")
        .select("id")
        .eq("id", body.promptId)
        .eq("project_id", body.projectId)
        .maybeSingle();
      if (ownedPrompt) promptId = ownedPrompt.id;
    }

    const job = runGeneration(db, body, user.id, promptId);

    // With a prompt row to report into, generate in the background so long
    // generations are not cut by the request time limit; the app watches the row.
    const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } })
      .EdgeRuntime;
    if (promptId && runtime) {
      runtime.waitUntil(job);
      return json({ accepted: true, promptId }, 202);
    }

    const result = await job;
    if (!result.success) {
      const status =
        result.error === "Rate limit exceeded" ? 429 : result.error === "Payment required" ? 402 : 500;
      return json({ error: result.error }, status);
    }
    return json(result);
  } catch (error) {
    console.error("generate-code request error:", error);
    return json({ error: "An unexpected error occurred" }, 500);
  }
});
