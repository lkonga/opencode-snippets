import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const root = import.meta.dir;

describe("V2 package boundary", () => {
  test("exports a directory-loadable backend and TUI package", async () => {
    const pkg = await Bun.file(join(root, "package.json")).json();
    expect(pkg.main).toBe("./server.mjs");
    expect(pkg.exports["./tui"]).toBe("./tui.tsx");
    expect((await import(join(root, "server.mjs"))).default.id).toBe("opencode-snippets-v2");
  });

  test("TUI uses only public V2 slot, keymap, dialog, and toast seams", async () => {
    const source = await Bun.file(join(root, "tui.tsx")).text();
    expect(source).toContain('from "@opencode/plugin/tui"');
    expect(source).toContain('mode: "global"');
    expect(source).toContain('append: "app"');
    expect(source).toContain("context.ui.dialog.alert");
    expect(source).toContain("context.ui.toast.show");
    expect(source).not.toContain("@opencode-ai/plugin/tui");
  });

  test("V2 entrypoints transpile", async () => {
    const environment = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const result = await Bun.build({
        entrypoints: [join(root, "backend.ts"), join(root, "tui.tsx")],
        target: "bun",
        write: false,
        external: ["@opencode/plugin/tui", "@opentui/solid/jsx-runtime"],
        jsx: { runtime: "automatic", importSource: "@opentui/solid", development: false },
      });
      expect(result.success).toBe(true);
    } finally {
      process.env.NODE_ENV = environment;
    }
  });
});
