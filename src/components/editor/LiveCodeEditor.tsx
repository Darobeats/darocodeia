import { useMemo, useState, useEffect, useCallback } from "react";
import {
  SandpackProvider,
  SandpackLayout,
  SandpackPreview,
  SandpackConsole,
  SandpackCodeEditor,
  useSandpack,
} from "@codesandbox/sandpack-react";
import { Button } from "@/components/ui/button";
import {
  Monitor,
  Tablet,
  Smartphone,
  RotateCcw,
  ExternalLink,
  Terminal,
  X,
  Save,
  Maximize2,
  Minimize2,
  AlertTriangle,
  Wand2,
} from "lucide-react";
import { toast } from "sonner";

interface ProjectFile {
  id: string;
  file_path: string;
  content: string | null;
  language: string | null;
}

interface LiveCodeEditorProps {
  files: ProjectFile[];
  onFileChange?: (filePath: string, content: string) => void;
  /** Called when the user asks the AI to fix the error that blocks the preview */
  onFixError?: (error: string) => void;
  isFixing?: boolean;
}

type ViewportSize = "desktop" | "tablet" | "mobile";

const VIEWPORT_SIZES: Record<ViewportSize, { width: string; label: string }> = {
  desktop: { width: "100%", label: "Desktop" },
  tablet: { width: "768px", label: "Tablet" },
  mobile: { width: "375px", label: "Mobile" },
};

// Transform project files to Sandpack format
function transformFilesToSandpack(files: ProjectFile[]): Record<string, string> {
  const sandpackFiles: Record<string, string> = {};

  // Base HTML
  sandpackFiles["/public/index.html"] = `
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Preview</title>
</head>
<body>
  <div id="root"></div>
</body>
</html>
`;

  // Default styles with Tailwind imports
  sandpackFiles["/styles.css"] = `
@tailwind base;
@tailwind components;
@tailwind utilities;

:root {
  --background: 0 0% 100%;
  --foreground: 222.2 84% 4.9%;
  --primary: 221.2 83.2% 53.3%;
  --primary-foreground: 210 40% 98%;
  --secondary: 210 40% 96.1%;
  --muted: 210 40% 96.1%;
  --accent: 210 40% 96.1%;
}

body {
  font-family: system-ui, -apple-system, sans-serif;
  background: hsl(var(--background));
  color: hsl(var(--foreground));
}
`;

  // Use the project's own index.html (fonts, meta, body classes) when it has a root node.
  // Local script tags are removed: the preview mounts the app itself.
  const projectHtml = files.find((f) => /^\/?(public\/)?index\.html$/.test(f.file_path));
  if (projectHtml?.content && /id=["']root["']/.test(projectHtml.content)) {
    sandpackFiles["/public/index.html"] = projectHtml.content.replace(
      /<script\b[^>]*\bsrc=["'](?!https?:)[^"']*["'][^>]*>\s*<\/script>/gi,
      ""
    );
  }

  let hasAppComponent = false;
  let appContent = "";
  let usesRouter = false;
  const cssPaths: string[] = [];

  files.forEach((file) => {
    const path = file.file_path;
    const content = file.content || "";

    if (/from\s+["']react-router-dom["']/.test(content)) usesRouter = true;

    // Normalize path for Sandpack (must start with /), keeping subfolders intact
    let sandpackPath = path.startsWith("/") ? path : `/${path}`;
    if (sandpackPath.startsWith("/src/")) {
      sandpackPath = sandpackPath.replace("/src/", "/");
    }

    // Check if this is the App component
    if (/\/App\.(tsx|jsx)$/.test(sandpackPath)) {
      hasAppComponent = true;
      appContent = content;
      sandpackFiles["/App.tsx"] = content;
    } else if (sandpackPath.endsWith(".css")) {
      // Keep each stylesheet at its own path so imports like "./index.css" resolve
      sandpackFiles[sandpackPath] = content;
      if (sandpackPath !== "/styles.css") cssPaths.push(sandpackPath);
    } else if (
      sandpackPath.endsWith(".tsx") ||
      sandpackPath.endsWith(".jsx") ||
      sandpackPath.endsWith(".ts") ||
      sandpackPath.endsWith(".js")
    ) {
      sandpackFiles[sandpackPath] = content;
    }
  });

  // Create default App if none exists
  if (!hasAppComponent) {
    const componentFiles = files.filter(
      (f) =>
        (f.file_path.endsWith(".tsx") || f.file_path.endsWith(".jsx")) &&
        !f.file_path.includes("index")
    );

    if (componentFiles.length > 0) {
      // Import and render the first component
      const firstComponent = componentFiles[0];
      const relativePath = firstComponent.file_path
        .replace(/^\/?src\//, "")
        .replace(/\.(tsx|jsx)$/, "");
      const componentName =
        relativePath.split("/").pop()?.replace(/[^A-Za-z0-9_]/g, "") || "Component";

      sandpackFiles["/App.tsx"] = `
import React from "react";
import ${componentName} from "./${relativePath}";

export default function App() {
  return (
    <div className="min-h-screen">
      <${componentName} />
    </div>
  );
}
`;
    } else {
      // No components - show placeholder
      sandpackFiles["/App.tsx"] = `
import React from "react";

export default function App() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="text-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-2">
          Vista Previa
        </h1>
        <p className="text-gray-600">
          Genera código con un prompt para ver la vista previa aquí.
        </p>
      </div>
    </div>
  );
}
`;
    }
  }

  // If the project uses react-router-dom but never creates a router itself,
  // wrap the app so navigation between pages works inside the preview.
  const appCreatesRouter =
    /BrowserRouter|HashRouter|MemoryRouter|createBrowserRouter|RouterProvider/.test(appContent);
  const needsRouterWrapper = usesRouter && !appCreatesRouter;

  const cssImports = ["/styles.css", ...cssPaths].map((p) => `import ".${p}";`).join("\n");

  sandpackFiles["/index.tsx"] = needsRouterWrapper
    ? `
import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
${cssImports}
import App from "./App";

const root = createRoot(document.getElementById("root")!);
root.render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
`
    : `
import React from "react";
import { createRoot } from "react-dom/client";
${cssImports}
import App from "./App";

const root = createRoot(document.getElementById("root")!);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
`;

  return sandpackFiles;
}

// Inner component with Sandpack context
function EditorWithSync({
  viewport,
  setViewport,
  showConsole,
  setShowConsole,
  isFullscreen,
  setIsFullscreen,
  onFileChange,
  onFixError,
  isFixing,
}: {
  viewport: ViewportSize;
  setViewport: (v: ViewportSize) => void;
  showConsole: boolean;
  setShowConsole: (v: boolean) => void;
  isFullscreen: boolean;
  setIsFullscreen: (v: boolean) => void;
  onFileChange?: (filePath: string, content: string) => void;
  onFixError?: (error: string) => void;
  isFixing?: boolean;
}) {
  const { sandpack } = useSandpack();
  const { files } = sandpack;
  const [hasChanges, setHasChanges] = useState(false);
  const [lastSyncedFiles, setLastSyncedFiles] = useState<string>("");

  // Track file changes with debounce
  useEffect(() => {
    const currentFilesJson = JSON.stringify(files);
    if (currentFilesJson !== lastSyncedFiles && lastSyncedFiles !== "") {
      setHasChanges(true);
    }
  }, [files, lastSyncedFiles]);

  // Initialize lastSyncedFiles
  useEffect(() => {
    if (lastSyncedFiles === "") {
      setLastSyncedFiles(JSON.stringify(files));
    }
  }, [files, lastSyncedFiles]);

  // Debounced sync to database
  useEffect(() => {
    if (!onFileChange || !hasChanges) return;

    const timer = setTimeout(() => {
      // Get all changed files and sync them
      Object.entries(files).forEach(([path, fileData]) => {
        if (path.startsWith("/") && !path.includes("node_modules")) {
          const code = typeof fileData === "object" && "code" in fileData 
            ? (fileData as { code: string }).code 
            : "";
          // Convert Sandpack path back to project path
          const projectPath = path.replace(/^\//, "src/");
          onFileChange(projectPath, code);
        }
      });
      setHasChanges(false);
      setLastSyncedFiles(JSON.stringify(files));
    }, 2000); // 2 second debounce

    return () => clearTimeout(timer);
  }, [files, hasChanges, onFileChange]);

  const handleRefresh = () => {
    sandpack.runSandpack();
  };

  const handleOpenExternal = () => {
    const client = Object.values(sandpack.clients ?? {})[0] as
      | { iframe?: HTMLIFrameElement }
      | undefined;
    const url = client?.iframe?.src;
    if (url) {
      window.open(url, "_blank", "noopener,noreferrer");
    } else {
      toast.error("La vista previa aún se está cargando");
    }
  };

  const handleManualSave = () => {
    if (!onFileChange) return;
    
    Object.entries(files).forEach(([path, fileData]) => {
      if (path.startsWith("/") && !path.includes("node_modules")) {
        const code = typeof fileData === "object" && "code" in fileData 
          ? (fileData as { code: string }).code 
          : "";
        const projectPath = path.replace(/^\//, "src/");
        onFileChange(projectPath, code);
      }
    });
    setHasChanges(false);
    setLastSyncedFiles(JSON.stringify(files));
    toast.success("Cambios guardados");
  };

  return (
    <>
      {/* Toolbar */}
      <div className="shrink-0 flex items-center justify-between px-3 py-2 border-b border-border bg-muted/50">
        <div className="flex items-center gap-1">
          <Button
            variant={viewport === "desktop" ? "secondary" : "ghost"}
            size="icon"
            className="h-8 w-8"
            onClick={() => setViewport("desktop")}
            title="Desktop"
          >
            <Monitor className="w-4 h-4" />
          </Button>
          <Button
            variant={viewport === "tablet" ? "secondary" : "ghost"}
            size="icon"
            className="h-8 w-8"
            onClick={() => setViewport("tablet")}
            title="Tablet"
          >
            <Tablet className="w-4 h-4" />
          </Button>
          <Button
            variant={viewport === "mobile" ? "secondary" : "ghost"}
            size="icon"
            className="h-8 w-8"
            onClick={() => setViewport("mobile")}
            title="Mobile"
          >
            <Smartphone className="w-4 h-4" />
          </Button>
        </div>

        <div className="flex items-center gap-1">
          {hasChanges && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={handleManualSave}
            >
              <Save className="w-4 h-4 mr-1" />
              Guardar
            </Button>
          )}
          <Button
            variant={showConsole ? "secondary" : "ghost"}
            size="icon"
            className="h-8 w-8"
            onClick={() => setShowConsole(!showConsole)}
            title="Consola"
          >
            <Terminal className="w-4 h-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={handleRefresh}
            title="Refrescar"
          >
            <RotateCcw className="w-4 h-4" />
          </Button>
          <Button
            variant={isFullscreen ? "secondary" : "ghost"}
            size="icon"
            className="h-8 w-8"
            onClick={() => setIsFullscreen(!isFullscreen)}
            title={isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={handleOpenExternal}
            title="Abrir en nueva pestaña"
          >
            <ExternalLink className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Error notice: the generated code has a problem that blocks the preview */}
      {sandpack.error && (
        <div
          role="alert"
          className="shrink-0 flex items-center justify-between gap-3 px-3 py-2 border-b border-destructive/40 bg-destructive/10 text-sm"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-destructive shrink-0" />
            <span className="truncate">
              La vista previa no se puede mostrar: hay un error en el código
              {sandpack.error.path ? ` (${sandpack.error.path.replace(/^\//, "src/")})` : ""}.
            </span>
          </div>
          {onFixError && (
            <Button
              size="sm"
              className="h-7 text-xs shrink-0"
              disabled={isFixing}
              onClick={() => onFixError(sandpack.error?.message ?? "")}
            >
              <Wand2 className="w-3.5 h-3.5 mr-1" />
              {isFixing ? "Corrigiendo..." : "Corregir con IA"}
            </Button>
          )}
        </div>
      )}

      {/* Editor + Preview */}
      <div className="flex-1 min-h-0 h-0 flex overflow-hidden">
        {/* Code Editor */}
        <div
          className={`${isFullscreen ? "hidden" : "w-1/2"} h-full min-h-0 border-r border-border overflow-hidden`}
        >
          <SandpackCodeEditor
            showTabs
            showLineNumbers
            showInlineErrors
            wrapContent
            closableTabs={false}
            style={{ height: "100%" }}
          />
        </div>

        {/* Preview */}
        <div className={`${isFullscreen ? "w-full" : "w-1/2"} h-full min-h-0 flex flex-col`}>
          <div className="flex-1 min-h-0 h-0 flex justify-center bg-secondary/30 overflow-auto p-4">
            <div
              style={{
                width: VIEWPORT_SIZES[viewport].width,
                maxWidth: "100%",
                height: "100%",
                transition: "width 0.3s ease",
              }}
              className="bg-background rounded-lg shadow-lg overflow-hidden border border-border"
            >
              <SandpackPreview
                showNavigator
                showRefreshButton
                showOpenInCodeSandbox={false}
                style={{ height: "100%" }}
              />
            </div>
          </div>

          {showConsole && (
            <div className="h-2/5 shrink-0 border-t border-border bg-background">
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-border bg-muted/50">
                <span className="text-xs font-medium text-muted-foreground">
                  Consola
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  onClick={() => setShowConsole(false)}
                >
                  <X className="w-3 h-3" />
                </Button>
              </div>
              <SandpackConsole style={{ height: "calc(100% - 32px)" }} />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export default function LiveCodeEditor({
  files,
  onFileChange,
  onFixError,
  isFixing,
}: LiveCodeEditorProps) {
  const [viewport, setViewport] = useState<ViewportSize>("desktop");
  const [showConsole, setShowConsole] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const sandpackFiles = useMemo(() => transformFilesToSandpack(files), [files]);

  const dependencies = {
    react: "^18.2.0",
    "react-dom": "^18.2.0",
    "react-router-dom": "^6.26.0",
    "lucide-react": "^0.462.0",
    "framer-motion": "^12.0.0",
    clsx: "^2.1.1",
    "tailwind-merge": "^2.5.2",
  };

  return (
    <div className="live-editor-shell h-full min-h-0 flex flex-col bg-background">
      <SandpackProvider
        template="react-ts"
        files={sandpackFiles}
        customSetup={{
          dependencies,
        }}
        options={{
          externalResources: ["https://cdn.tailwindcss.com"],
          recompileMode: "delayed",
          recompileDelay: 500,
}}
        theme="dark"
      >
        <EditorWithSync
          viewport={viewport}
          setViewport={setViewport}
          showConsole={showConsole}
          setShowConsole={setShowConsole}
          isFullscreen={isFullscreen}
          setIsFullscreen={setIsFullscreen}
          onFileChange={onFileChange}
          onFixError={onFixError}
          isFixing={isFixing}
        />
      </SandpackProvider>
    </div>
  );
}
