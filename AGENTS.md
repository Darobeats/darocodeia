# AGENTS.md

- AI model calls in edge functions go through the `@lovable.dev/ai-gateway` SDK (`npm:` import, types in `supabase/functions/_shared/ai-gateway`), never raw HTTP to the gateway. Why: typed payloads, safe retries and structured errors.
- Code written by the AI (`generate-code`, the assistant's `propose_changes`) is checked with `supabase/functions/_shared/codeCheck.ts` before it is saved or proposed, and the model gets the problems back to fix them. Why: one stray token blanks the whole live preview.
- `generate-code` answers 202 and finishes in the background, reporting into the `project_prompts` row; the editor waits on that row. Why: long generations exceed the request time limit.
- The package list in `codeCheck.ts` (`PREVIEW_PACKAGES`) must match the dependencies given to Sandpack in `LiveCodeEditor.tsx`. Why: the checker rejects imports the preview cannot load.
