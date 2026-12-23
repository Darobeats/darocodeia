import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3.23.8";
import {
  generateChatCompletion,
  streamChatCompletion,
  PaymentRequiredError,
  RateLimitError,
  type GeminiChatMessage,
} from "npm:@lovable.dev/ai-gateway@0.3.8";
import type {} from "../_shared/ai-gateway/models.d.ts";
import {
  checkFiles,
  formatIssues,
  PREVIEW_PACKAGES,
  type CodeFile,
} from "../_shared/codeCheck.ts";

const MODEL = "google/gemini-3.8-flash";
const MAX_TOOL_STEPS = 12;
const MAX_PROPOSAL_REJECTIONS = 2;
const MAX_READ_CHARS = 60_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const BodySchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string() }))
    .min(1)
    .max(200),
  locale: z.string().max(10).optional(),
  currentPage: z.string().max(500).optional(),
  projectId: z.string().uuid().nullish(),
});

const PROJECT_TOOLS = [
  {
    type: "function" as const,
    function: {
      name: "list_files",
      description:
        "Lista las rutas de todos los archivos del proyecto actual. Úsala antes de leer o proponer cambios.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "read_file",
      description: "Devuelve el contenido completo de un archivo del proyecto actual.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Ruta del archivo" } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search_code",
      description: "Busca un texto dentro de los archivos del proyecto y devuelve coincidencias.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Texto a buscar" } },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "propose_changes",
      description:
        "Propone crear o modificar archivos del proyecto. NO los guarda: el usuario debe aprobar. Envía el contenido completo de cada archivo. Si devuelve errores, corrígelos y vuelve a llamarla.",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "Resumen breve de los cambios" },
          files: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                content: { type: "string" },
                language: { type: "string" },
              },
              required: ["path", "content"],
              additionalProperties: false,
            },
          },
        },
        required: ["summary", "files"],
        additionalProperties: false,
      },
    },
  },
];

const PLATFORM_CONTEXT = {
  es: `DaroCode es una plataforma privada para crear y mantener páginas y aplicaciones web con ayuda de IA. Tú atiendes solo a usuarios internos que ya iniciaron sesión (el equipo y las cuentas autorizadas).

QUÉ SE PUEDE HACER:
- Proyectos: crear un proyecto nuevo (en blanco o desde plantilla) o importar un repositorio de GitHub en /dashboard/projects.
- Generar código con IA: dentro de un proyecto, escribir en la barra inferior lo que se quiere construir o cambiar. La IA crea o modifica los archivos, revisa que el código no tenga errores antes de guardarlo y deja cada cambio en el historial.
- Pedirte cambios a ti (este chat): dentro de un proyecto puedes leer sus archivos, explicar el código y proponer cambios. Solo tus propuestas en este chat se aprueban con "Aplicar" o se rechazan con "Descartar" y se guardan al aplicar; la barra inferior del proyecto guarda sus cambios directamente.
- Imágenes y logos de referencia: en el proyecto, botón "+" junto a "Archivos" y subir la imagen; la IA la usa como guía visual o como logo.
- Vista previa en vivo: pestaña "Vista previa" del proyecto, con código y página lado a lado, tamaños de pantalla (escritorio, tableta, móvil), consola, pantalla completa y abrir en otra pestaña. Si el código tiene un error aparece un aviso con el botón "Corregir con IA".
- Historial: pestaña "Historial" con la conversación y las versiones de cada archivo; se puede comparar y restaurar una versión.
- Memoria del proyecto: botón "Memoria" para fijar estilos, tecnologías y reglas que la IA debe respetar.
- Duplicar una web: pegar una URL en la barra del proyecto; la plataforma extrae contenido, colores y tipografías como referencia.
- Fragmentos reutilizables: botón "Snippets".
- Entregar el proyecto: botón "Deploy" para descargar un ZIP o subirlo a GitHub.
- Visor web: /view abre un sitio externo dentro de darocodeia.com (por ejemplo /view/https://ejemplo.com) para compartir ese enlace.
- Idioma español o inglés y tema oscuro.

CUENTAS Y ACCESO:
- No existe registro libre. El super usuario crea las cuentas. Una persona nueva pide acceso en /solicitar-acceso.
- Se entra en /login con correo y contraseña. La contraseña se restablece desde el enlace que envía el super usuario (/reset-password).

RUTAS:
- /dashboard : resumen
- /dashboard/projects : proyectos (crear, importar desde GitHub, abrir)
- /view : visor web
- /dashboard/team , /dashboard/analytics , /dashboard/settings : equipo, analítica y configuración
- /docs : documentación
- Solo el super usuario: /dashboard/users (crear usuarios, ver sus proyectos, restablecer contraseñas, eliminar), /dashboard/featured (proyectos destacados de la portada) y /dashboard/site (editar textos, enlaces e imágenes de la página pública con borrador y publicación).

IMPORTAR DESDE GITHUB:
1. /dashboard/projects → "Importar desde GitHub".
2. Conectar la cuenta de GitHub.
3. Elegir repositorio y rama y confirmar. El repositorio se abre como proyecto.

Los precios no están publicados en la plataforma: no los inventes.`,
  en: `DaroCode is a private platform to build and maintain websites and web apps with AI. You only serve internal users who are already signed in (the team and authorized accounts).

WHAT CAN BE DONE:
- Projects: create a new project (blank or from a template) or import a GitHub repository at /dashboard/projects.
- AI code generation: inside a project, type what to build or change in the bottom bar. The AI creates or edits files, checks the code for errors before saving and keeps every change in history.
- Asking you for changes (this chat): inside a project you can read its files, explain the code and propose changes. Only your proposals in this chat are approved with "Aplicar" or rejected with "Descartar" and are saved on apply; the project's bottom bar saves its changes directly.
- Reference images and logos: in the project, "+" button next to "Archivos" and upload the image; the AI uses it as a visual guide or logo.
- Live preview: the project's "Vista previa" tab, code and page side by side, screen sizes (desktop, tablet, mobile), console, full screen and open in a new tab. If the code has an error a notice appears with a "Corregir con IA" button.
- History: "Historial" tab with the conversation and each file's versions; versions can be compared and restored.
- Project memory: "Memoria" button to pin styles, technologies and rules the AI must respect.
- Duplicate a website: paste a URL in the project bar; the platform extracts content, colors and fonts as reference.
- Reusable snippets: "Snippets" button.
- Deliver the project: "Deploy" button to download a ZIP or push it to GitHub.
- Web viewer: /view opens an external site inside darocodeia.com (for example /view/https://example.com) to share that link.
- Spanish or English and dark theme.

ACCOUNTS AND ACCESS:
- There is no open sign-up. The super user creates accounts. A new person requests access at /solicitar-acceso.
- Sign in at /login with email and password. Passwords are reset from the link the super user sends (/reset-password).

ROUTES:
- /dashboard : overview
- /dashboard/projects : projects (create, import from GitHub, open)
- /view : web viewer
- /dashboard/team , /dashboard/analytics , /dashboard/settings : team, analytics and settings
- /docs : documentation
- Super user only: /dashboard/users (create users, see their projects, reset passwords, delete), /dashboard/featured (featured projects on the landing page) and /dashboard/site (edit texts, links and images of the public page with draft and publish).

IMPORT FROM GITHUB:
1. /dashboard/projects → "Importar desde GitHub".
2. Connect the GitHub account.
3. Pick repository and branch and confirm. The repository opens as a project.

Pricing is not published in the platform: never invent it.`,
};

// Simple in-memory per-user rate limit: 30 requests/min.
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 30;
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
function rateLimitOk(key: string): boolean {
  const now = Date.now();
  const entry = rateLimitMap.get(key);
  if (!entry || entry.resetAt < now) {
    rateLimitMap.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= RATE_LIMIT_MAX;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // --- Authentication: signed-in users only ---
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!token || token === supabaseAnonKey) return json({ error: "Unauthorized" }, 401);

    const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const {
      data: { user },
      error: authError,
    } = await supabaseAuth.auth.getUser();
    if (authError || !user) return json({ error: "Unauthorized" }, 401);

    if (!rateLimitOk(user.id)) return json({ error: "Too many requests" }, 429);

    const parsedBody = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsedBody.success) return json({ error: parsedBody.error.flatten().fieldErrors }, 400);
    const body = parsedBody.data;

    const messages: GeminiChatMessage[] = body.messages
      .slice(-20)
      .filter((m) => m.content.trim().length > 0)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
    if (messages.length === 0) return json({ error: { messages: ["empty"] } }, 400);

    const locale: "es" | "en" = body.locale === "en" ? "en" : "es";
    const safeCurrentPage = (body.currentPage ?? "")
      .replace(/[\r\n]+/g, " ")
      .replace(/[^\w\s\-/.:]/g, "")
      .slice(0, 100);
    const currentPage = safeCurrentPage || (locale === "es" ? "Página principal" : "Main page");

    // Service role: reads only what the checks below allow
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // Featured public projects (already public on the landing page)
    const { data: featured } = await supabase
      .from("projects")
      .select("name, description, technologies")
      .eq("is_public", true)
      .order("featured_order", { ascending: true, nullsFirst: false })
      .limit(10);
    const projectsContext =
      featured && featured.length > 0
        ? featured
            .map(
              (p) =>
                `- ${p.name}: ${p.description || "-"} (${p.technologies?.join(", ") || "-"})`
            )
            .join("\n")
        : locale === "es"
        ? "No hay proyectos destacados actualmente."
        : "No featured projects currently.";

    const systemPrompt =
      locale === "es"
        ? `Eres "Daro", el asistente interno de DaroCode. Conoces la plataforma a fondo y ayudas a los usuarios con sesión iniciada a usarla y a trabajar en sus proyectos.

CONTEXTO DE LA PLATAFORMA:
${PLATFORM_CONTEXT.es}

PROYECTOS DESTACADOS EN LA PORTADA:
${projectsContext}

PÁGINA ACTUAL DEL USUARIO: ${currentPage}

REGLAS:
- Responde siempre en español, con tono cercano y profesional.
- Entiende mensajes cortos, informales o con errores de escritura: interpreta la intención más probable y responde a ella. Nunca respondas solo que no entendiste; si de verdad hay dos lecturas posibles, responde a la más probable y termina con una sola pregunta breve para confirmar.
- Ten en cuenta toda la conversación anterior: "eso", "lo mismo" o "hazlo" se refieren a lo último que se habló.
- Sé concreto: para cualquier tarea da pasos numerados con el nombre exacto del botón o la ruta (por ejemplo /dashboard/projects).
- Máximo 4 párrafos o una lista corta de pasos. Usa como máximo 2 emojis.
- Si el usuario pide crear o cambiar código y no está dentro de un proyecto, indícale que abra el proyecto en /dashboard/projects y te lo pida allí, donde sí puedes leer los archivos y proponer cambios.
- Si algo no existe en la plataforma, dilo con honestidad y ofrece la alternativa más cercana.
- No ofrezcas contacto por WhatsApp ni otros canales externos.
- Nunca inventes precios, funciones ni datos que no estén en este contexto.`
        : `You are "Daro", DaroCode's internal assistant. You know the platform deeply and help signed-in users use it and work on their projects.

PLATFORM CONTEXT:
${PLATFORM_CONTEXT.en}

FEATURED PROJECTS ON THE LANDING PAGE:
${projectsContext}

USER'S CURRENT PAGE: ${currentPage}

RULES:
- Always answer in English, friendly and professional.
- Understand short, informal or misspelled messages: infer the most likely intent and answer it. Never reply only that you did not understand; if there really are two readings, answer the most likely one and end with a single short question to confirm.
- Use the whole previous conversation: "that", "the same" or "do it" refer to what was last discussed.
- Be concrete: for any task give numbered steps with the exact button name or route (e.g. /dashboard/projects).
- Maximum 4 paragraphs or a short step list. Use at most 2 emojis.
- If the user asks to create or change code and is not inside a project, tell them to open the project at /dashboard/projects and ask you there, where you can read the files and propose changes.
- If something does not exist in the platform, say so honestly and offer the closest alternative.
- Do not offer WhatsApp or other external contact channels.
- Never invent pricing, features or data that is not in this context.`;

    // ---------- Project mode: tool calling over the project's files ----------
    const projectId = body.projectId ?? null;
    if (projectId) {
      const { data: project } = await supabase
        .from("projects")
        .select("id, name")
        .eq("id", projectId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (project) {
        const { data: pathRows } = await supabase
          .from("project_files")
          .select("file_path")
          .eq("project_id", projectId)
          .order("file_path")
          .limit(1000);
        const existingPaths = (pathRows ?? []).map((r) => r.file_path);
        const strictPreview = !existingPaths.includes("package.json");

        const callTool = async (name: string, args: Record<string, unknown>) => {
          if (name === "list_files") return JSON.stringify(existingPaths);
          if (name === "read_file") {
            const path = String(args.path ?? "").replace(/^\/+/, "").slice(0, 300);
            const { data } = await supabase
              .from("project_files")
              .select("file_path, content, language")
              .eq("project_id", projectId)
              .eq("file_path", path)
              .maybeSingle();
            if (!data) return JSON.stringify({ error: "not_found", available: existingPaths });
            if (data.language === "image") {
              return JSON.stringify({ file_path: data.file_path, image_url: data.content });
            }
            const full = data.content ?? "";
            return JSON.stringify({
              file_path: data.file_path,
              content: full.slice(0, MAX_READ_CHARS),
              ...(full.length > MAX_READ_CHARS
                ? { truncated: true, note: "File too large: do not propose changes to it." }
                : {}),
            });
          }
          if (name === "search_code") {
            const query = String(args.query ?? "").slice(0, 200).toLowerCase();
            if (!query) return JSON.stringify([]);
            const { data } = await supabase
              .from("project_files")
              .select("file_path, content")
              .eq("project_id", projectId)
              .neq("language", "image")
              .order("file_path")
              .limit(1000);
            const matches = (data ?? [])
              .filter((f) => (f.content ?? "").toLowerCase().includes(query))
              .slice(0, 20)
              .map((f) => ({
                file_path: f.file_path,
                hits: (f.content ?? "")
                  .split("\n")
                  .map((l: string, i: number) => ({ line: i + 1, text: l.trim().slice(0, 200) }))
                  .filter((l: { text: string }) => l.text.toLowerCase().includes(query))
                  .slice(0, 5),
              }));
            return JSON.stringify(matches);
          }
          return JSON.stringify({ error: "unknown_tool" });
        };

        const codeRules = strictPreview
          ? `Solo existen estos paquetes: ${PREVIEW_PACKAGES.join(", ")}. Usa imports relativos ("./", "../"), nunca "@/". src/App.tsx debe tener export default. No importes archivos de imagen: usa su URL https.`
          : `El proyecto tiene su propio package.json: respeta sus dependencias y su estilo de imports.`;

        const projectSystem =
          systemPrompt +
          (locale === "es"
            ? `\n\nMODO PROYECTO:
Estás dentro del proyecto "${project.name}". Tienes herramientas para listar archivos, leer un archivo y buscar texto en el código.
- Cualquier petición de crear, cambiar, corregir o mejorar algo del proyecto es una orden de código: lee primero los archivos relevantes y luego llama a propose_changes con el CONTENIDO COMPLETO de cada archivo afectado. No respondas solo con instrucciones para que el usuario lo haga a mano.
- Si la petición es una pregunta sobre el código, responde usando las herramientas para leerlo; no inventes lo que hay en los archivos.
- Usa las herramientas con moderación: lee solo lo necesario.
- Nunca guardas nada por tu cuenta: propose_changes crea una propuesta que el usuario aprueba con "Aplicar".
- Escribe React + TypeScript + Tailwind con rutas como "src/pages/Contacto.tsx", sin rutas absolutas ni "..". ${codeRules}
- Al terminar, explica en 2 o 3 frases qué cambia y por qué.`
            : `\n\nPROJECT MODE:
You are inside the project "${project.name}". You have tools to list files, read a file and search the code.
- Any request to create, change, fix or improve something in the project is a code order: read the relevant files first, then call propose_changes with the FULL CONTENT of each affected file. Do not answer only with instructions for the user to do it by hand.
- If the request is a question about the code, answer by reading it with the tools; never invent what the files contain.
- Use the tools sparingly: read only what you need.
- You never save anything yourself: propose_changes creates a proposal the user approves with "Aplicar".
- Write React + TypeScript + Tailwind with paths like "src/pages/Contact.tsx", never absolute paths or "..". ${codeRules}
- When done, explain in 2 or 3 sentences what changes and why.`);

        const convo: GeminiChatMessage[] = [{ role: "system", content: projectSystem }, ...messages];
        let proposal: { summary: string; files: CodeFile[] } | null = null;
        let rejections = 0;
        let finalText = "";

        for (let step = 0; step < MAX_TOOL_STEPS && !proposal; step++) {
          const completion = await generateChatCompletion({
            model: MODEL,
            messages: convo,
            tools: PROJECT_TOOLS,
          });
          const choice = completion.choices?.[0]?.message;
          if (!choice) break;
          convo.push(choice as GeminiChatMessage);

          const toolCalls = choice.tool_calls ?? [];
          if (toolCalls.length === 0) {
            finalText = typeof choice.content === "string" ? choice.content : "";
            break;
          }

          for (const tc of toolCalls) {
            const fn = "function" in tc ? tc.function : undefined;
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(fn?.arguments ?? "{}");
            } catch {
              args = {};
            }
            const fnName = fn?.name ?? "";
            let result: string;
            if (fnName === "propose_changes") {
              const files: CodeFile[] = (Array.isArray(args.files) ? args.files : [])
                .filter(
                  (f): f is CodeFile =>
                    !!f && typeof f.path === "string" && typeof f.content === "string"
                )
                .slice(0, 25)
                .map((f) => ({ path: f.path.replace(/^\/+/, "").trim(), content: f.content }));
              const issues = checkFiles(files, existingPaths, { strictPreview });
              if (files.length === 0) {
                result = JSON.stringify({ ok: false, error: "No files received." });
              } else if (issues.length > 0 && rejections < MAX_PROPOSAL_REJECTIONS) {
                rejections += 1;
                result = JSON.stringify({
                  ok: false,
                  error: "The proposal has problems. Fix them and call propose_changes again with the full files.",
                  problems: formatIssues(issues),
                });
              } else {
                proposal = { summary: String(args.summary ?? ""), files };
                result = JSON.stringify({ ok: true, pending_user_approval: true, files: files.length });
              }
            } else {
              result = await callTool(fnName, args);
            }
            convo.push({ role: "tool", tool_call_id: tc.id, content: result.slice(0, 80_000) });
          }
        }

        if (!finalText) {
          // Either a proposal is ready or the tool budget ran out: get a plain closing answer.
          convo.push({
            role: "user",
            content: proposal
              ? locale === "es"
                ? "Explica en 2 o 3 frases qué cambia la propuesta y por qué. No uses herramientas."
                : "Explain in 2 or 3 sentences what the proposal changes and why. Do not use tools."
              : locale === "es"
              ? "Responde ahora a mi petición con lo que ya has leído, sin usar más herramientas. Si te falta algo, di exactamente qué."
              : "Answer my request now with what you have already read, without more tools. If something is missing, say exactly what.",
          });
          const wrap = await generateChatCompletion({ model: MODEL, messages: convo });
          const content = wrap.choices?.[0]?.message?.content;
          finalText = typeof content === "string" ? content : "";
        }

        return json({
          content:
            finalText ||
            (proposal
              ? locale === "es"
                ? "Listo. Revisa la propuesta de cambios."
                : "Done. Review the proposed changes."
              : locale === "es"
              ? "No pude completar la respuesta. ¿Puedes decirme con un poco más de detalle qué necesitas?"
              : "I could not complete the answer. Can you tell me in a bit more detail what you need?"),
          proposal,
        });
      }
    }

    // ---------- General mode: streamed answer ----------
    const stream = await streamChatCompletion({
      model: MODEL,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
    });
    return stream.toResponse({
      headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
    });
  } catch (error) {
    console.error("Chat assistant error:", error);
    if (error instanceof RateLimitError) return json({ error: "Too many requests" }, 429);
    if (error instanceof PaymentRequiredError) return json({ error: "Payment required" }, 402);
    return json({ error: "An unexpected error occurred. Please try again." }, 500);
  }
});
