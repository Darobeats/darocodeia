import { transform } from "npm:sucrase@3.35.0";

export interface CodeFile {
  path: string;
  content: string;
}

export interface CodeIssue {
  path: string;
  message: string;
}

/** Packages the in-app live preview can load. Keep in sync with LiveCodeEditor. */
export const PREVIEW_PACKAGES = [
  "react",
  "react-dom",
  "react-router-dom",
  "lucide-react",
  "framer-motion",
  "clsx",
  "tailwind-merge",
];

const CODE_EXT = /\.(tsx|ts|jsx|js)$/;
const RESOLVE_SUFFIXES = [
  "",
  ".tsx",
  ".ts",
  ".jsx",
  ".js",
  "/index.tsx",
  "/index.ts",
  "/index.jsx",
  "/index.js",
];
const IMPORT_RE =
  /(?:^|[\n;])\s*(?:import|export)\s+(?:[^'"`;]*?\sfrom\s*)?['"]([^'"\n]+)['"]/g;

function resolveRelative(fromPath: string, spec: string): string {
  const parts = fromPath.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

function packageName(spec: string): string {
  const segs = spec.split("/");
  return spec.startsWith("@") ? segs.slice(0, 2).join("/") : segs[0];
}

function syntaxError(file: CodeFile): string | null {
  const ext = file.path.split(".").pop()?.toLowerCase() ?? "";
  try {
    if (ext === "json") {
      JSON.parse(file.content);
    } else if (ext === "tsx" || ext === "jsx" || ext === "js") {
      transform(file.content, { transforms: ["typescript", "jsx"], filePath: file.path });
    } else if (ext === "ts") {
      transform(file.content, { transforms: ["typescript"], filePath: file.path });
    }
    return null;
  } catch (e) {
    return (e instanceof Error ? e.message : String(e)).slice(0, 400);
  }
}

/**
 * Checks generated files before they are saved: syntax, imports that point to
 * files that do not exist, and (for projects without their own package.json)
 * packages or aliases the live preview cannot load.
 */
export function checkFiles(
  changed: CodeFile[],
  existingPaths: Iterable<string>,
  options: { strictPreview: boolean }
): CodeIssue[] {
  const issues: CodeIssue[] = [];
  const paths = new Set<string>(existingPaths);
  for (const f of changed) paths.add(f.path);

  for (const file of changed) {
    const err = syntaxError(file);
    if (err) {
      issues.push({ path: file.path, message: `Syntax error: ${err}` });
      continue;
    }
    if (!CODE_EXT.test(file.path)) continue;

    if (/(^|\/)src\/App\.(tsx|jsx)$/.test(file.path) && !/export\s+default\b/.test(file.content)) {
      issues.push({ path: file.path, message: "src/App must have a default export (export default App)." });
    }

    for (const match of file.content.matchAll(IMPORT_RE)) {
      const spec = match[1];
      if (spec.startsWith(".")) {
        if (/\.(png|jpe?g|gif|webp|svg|avif|ico|mp4|woff2?)$/i.test(spec)) {
          const target = resolveRelative(file.path, spec);
          if (!paths.has(target)) {
            issues.push({
              path: file.path,
              message: `Import "${spec}" points to an asset that does not exist. Use a full https URL string instead of importing image files.`,
            });
          }
          continue;
        }
        const base = resolveRelative(file.path, spec);
        if (!RESOLVE_SUFFIXES.some((s) => paths.has(base + s))) {
          issues.push({
            path: file.path,
            message: `Import "${spec}" does not resolve to any project file. Create that file or fix the path.`,
          });
        }
      } else if (options.strictPreview) {
        if (spec.startsWith("@/") || spec.startsWith("~/")) {
          issues.push({
            path: file.path,
            message: `Import "${spec}" uses a path alias. Use a relative import ("./" or "../").`,
          });
        } else if (!PREVIEW_PACKAGES.includes(packageName(spec))) {
          issues.push({
            path: file.path,
            message: `Package "${packageName(spec)}" is not available. Allowed packages: ${PREVIEW_PACKAGES.join(", ")}.`,
          });
        }
      }
    }
  }
  return issues.slice(0, 40);
}

export function formatIssues(issues: CodeIssue[]): string {
  return issues.map((i) => `- ${i.path}: ${i.message}`).join("\n");
}
