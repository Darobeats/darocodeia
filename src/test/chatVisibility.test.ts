import { describe, it, expect } from "vitest";
import { shouldShowChat } from "@/lib/chatVisibility";

describe("chatbot visibility", () => {
  it("is hidden from visitors who are not signed in", () => {
    expect(shouldShowChat("/", false)).toBe(false);
    expect(shouldShowChat("/solicitar-acceso", false)).toBe(false);
  });

  it("is shown to signed-in users", () => {
    expect(shouldShowChat("/dashboard", true)).toBe(true);
    expect(shouldShowChat("/dashboard/projects/abc", true)).toBe(true);
  });

  it("is hidden on the web viewer even when signed in", () => {
    expect(shouldShowChat("/view/https://example.com", true)).toBe(false);
  });
});
