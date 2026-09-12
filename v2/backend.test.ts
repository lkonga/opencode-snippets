import { describe, expect, test } from "bun:test";
import { type SnippetsBackendContext, setupSnippetsV2 } from "./backend.js";
import type { SnippetsEngine } from "./core.js";

describe("V2 backend registration", () => {
  test("registers public hooks and disposes them in reverse order", async () => {
    const calls: string[] = [];
    const context: SnippetsBackendContext = {
      options: { directory: "/tmp/issue-220" },
      session: {
        hook: async (name) => ({
          dispose: () => {
            calls.push(`dispose:${name}`);
          },
        }),
      },
      tool: {
        hook: async (name) => ({
          dispose: () => {
            calls.push(`dispose:${name}`);
          },
        }),
      },
      skill: {
        transform: async (callback) => {
          callback({ add: (skill) => calls.push(`skill:${skill.id}`) });
          return {
            dispose: () => {
              calls.push("dispose:skill");
            },
          };
        },
      },
    };
    const subject: SnippetsEngine = {
      directory: "/tmp/issue-220",
      config: {
        logging: { debug: false },
        experimental: { injectBlocks: false, skillLoading: false, skillRendering: false },
        injectRecencyMessages: 5,
      },
      snippets: new Map(),
      skills: new Map(),
      expandSessionContext: async () => {},
      expandToolResult: async () => {},
      reload: async () => ({ snippets: 0, skills: 0 }),
      bundledSkill: () => ({
        id: "snippets",
        name: "snippets",
        location: "/tmp/SKILL.md",
        content: "skill",
      }),
    };

    const cleanup = await setupSnippetsV2(context, async () => subject);
    await cleanup();

    expect(calls).toEqual([
      "skill:snippets",
      "dispose:skill",
      "dispose:execute.after",
      "dispose:context",
    ]);
  });
});
