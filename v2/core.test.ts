import { describe, expect, test } from "bun:test";
import type { SnippetsConfig } from "../src/config.js";
import type { SkillRegistry } from "../src/skill-loader.js";
import type { SnippetRegistry } from "../src/types.js";
import { createSnippetsEngine, type V2SessionContext } from "./core.js";

const config: SnippetsConfig = {
  logging: { debug: false },
  experimental: { injectBlocks: false, skillLoading: false, skillRendering: false },
  injectRecencyMessages: 5,
};

function snippets(): SnippetRegistry {
  const item = {
    name: "proof",
    content: "SNIPPETS_V2_BACKEND_220_7F3C",
    aliases: ["p220"],
    description: "V2 proof",
    filePath: "/tmp/proof.md",
    source: "project" as const,
  };
  return new Map([
    ["proof", item],
    ["p220", item],
  ]);
}

async function engine() {
  return createSnippetsEngine(
    { directory: "/tmp/project", registerSkill: false },
    {
      loadConfig: () => structuredClone(config),
      loadSnippets: async () => snippets(),
      loadSkills: async () => new Map() as SkillRegistry,
      consumeReload: async () => false,
    },
  );
}

function event(id?: string): V2SessionContext {
  return {
    sessionID: "session-220",
    messages: [{ id, role: "user", content: [{ type: "text", text: "prove #proof" }] }],
    system: [],
  };
}

describe("V2 snippet engine", () => {
  test("expands fresh context copies on every provider dispatch", async () => {
    const subject = await engine();
    const first = event("message-1");
    const second = event("message-1");

    await subject.expandSessionContext(first);
    await subject.expandSessionContext(second);

    expect(first.messages[0]?.content[0]?.text).toBe("prove SNIPPETS_V2_BACKEND_220_7F3C");
    expect(second.messages[0]?.content[0]?.text).toBe("prove SNIPPETS_V2_BACKEND_220_7F3C");
  });

  test("expands id-less session.generate prompts", async () => {
    const subject = await engine();
    const context = event();
    await subject.expandSessionContext(context);
    expect(context.messages[0]?.content[0]?.text).toContain("SNIPPETS_V2_BACKEND_220_7F3C");
  });

  test("expands snippet references in completed skill tool text", async () => {
    const subject = await engine();
    const result = { content: "skill says #p220" };
    await subject.expandToolResult({ tool: "skill", status: "completed", result });
    expect(result.content).toBe("skill says SNIPPETS_V2_BACKEND_220_7F3C");
  });

  test("does not alter unrelated tool results", async () => {
    const subject = await engine();
    const result = { content: "#proof" };
    await subject.expandToolResult({ tool: "read", status: "completed", result });
    expect(result.content).toBe("#proof");
  });
});
