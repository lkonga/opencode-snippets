import { describe, expect, test } from "bun:test";
import type { SnippetCommandDeps, SnippetCommandHost } from "./commands.js";
import { runSnippetCommand } from "./commands.js";

function harness() {
  const events: string[] = [];
  const host: SnippetCommandHost = {
    directory: "/project",
    alert: async (title, message) => events.push(`alert:${title}:${message}`),
    toast: (variant, message) => events.push(`toast:${variant}:${message}`),
  };
  const deps: SnippetCommandDeps = {
    load: async () =>
      new Map([
        [
          "alpha",
          {
            name: "alpha",
            content: "A",
            aliases: ["a"],
            description: "first",
            filePath: "/project/alpha.md",
            source: "project",
          },
        ],
      ]),
    create: async (name, content, options, directory) => {
      events.push(`create:${name}:${content}:${options.aliases?.join(",")}:${directory}`);
      return `${directory ?? "/global"}/${name}.md`;
    },
    delete: async (name, directory) => {
      events.push(`delete:${name}:${directory}`);
      return `${directory}/${name}.md`;
    },
    reload: async (directory) => events.push(`reload:${directory}`),
  };
  return { deps, events, host };
}

describe("V2 TUI commands", () => {
  test("lists snippets", async () => {
    const { deps, events, host } = harness();
    await runSnippetCommand("list", host, deps);
    expect(events.join("\n")).toContain("#alpha (a) — first [project]");
  });

  test("adds a project snippet with V1 argument conventions", async () => {
    const { deps, events, host } = harness();
    await runSnippetCommand('add proof "secret text" --project --aliases p,x', host, deps);
    expect(events).toContain("create:proof:secret text:p,x:/project");
    expect(events).toContain("reload:/project");
  });

  test("deletes project-first and requests backend reload", async () => {
    const { deps, events, host } = harness();
    await runSnippetCommand("delete alpha", host, deps);
    expect(events.slice(0, 2)).toEqual(["delete:alpha:/project", "reload:/project"]);
  });

  test("supports the reload-only command", async () => {
    const { deps, events, host } = harness();
    await runSnippetCommand("reload", host, deps);
    expect(events).toEqual(["reload:/project", "toast:success:Snippet reload requested"]);
  });
});
