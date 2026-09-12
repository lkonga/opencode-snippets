import { parseCommandArgs } from "../src/arg-parser.js";
import { parseAddOptions } from "../src/commands.js";
import { createSnippet, deleteSnippet, listSnippets, loadSnippets } from "../src/loader.js";
import { markSnippetReloadRequested } from "../src/reload-signal.js";
import type { SnippetRegistry } from "../src/types.js";

export interface SnippetCommandHost {
  directory: string;
  alert(title: string, message: string): Promise<void>;
  toast(variant: "success" | "error" | "info", message: string): void;
}

export interface SnippetCommandDeps {
  load(directory: string): Promise<SnippetRegistry>;
  create(
    name: string,
    content: string,
    options: { aliases?: string[]; description?: string },
    directory?: string,
  ): Promise<string>;
  delete(name: string, directory?: string): Promise<string | null>;
  reload(directory?: string): Promise<void>;
}

const defaults: SnippetCommandDeps = {
  load: (directory) => loadSnippets(directory),
  create: (name, content, options, directory) => createSnippet(name, content, options, directory),
  delete: (name, directory) => deleteSnippet(name, directory),
  reload: (directory) => markSnippetReloadRequested(directory),
};

const HELP = [
  "/snippets list",
  '/snippets add <name> ["content"] [--project] [--aliases a,b] [--desc text]',
  "/snippets delete <name>",
  "/snippets reload",
  "",
  "Hashtags expand in the backend immediately before provider dispatch.",
].join("\n");

function display(registry: SnippetRegistry): string {
  const snippets = listSnippets(registry).sort((a, b) => {
    if (a.source !== b.source) return a.source === "project" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  if (snippets.length === 0) return "No snippets found.";
  return snippets
    .map((snippet) => {
      const aliases = snippet.aliases.length > 0 ? ` (${snippet.aliases.join(", ")})` : "";
      const description = snippet.description ? ` — ${snippet.description}` : "";
      return `#${snippet.name}${aliases}${description} [${snippet.source}]`;
    })
    .join("\n");
}

async function add(
  args: string[],
  host: SnippetCommandHost,
  deps: SnippetCommandDeps,
): Promise<void> {
  const name = args[0];
  if (!name) {
    await host.alert("Snippets", HELP);
    return;
  }

  const hasContent = Boolean(args[1] && !args[1].startsWith("--"));
  const content = hasContent ? args[1] : "";
  const options = parseAddOptions(args.slice(hasContent ? 2 : 1));
  const directory = options.isProject ? host.directory : undefined;
  const path = await deps.create(
    name,
    content,
    { aliases: options.aliases, description: options.description },
    directory,
  );
  await deps.reload(host.directory);
  host.toast(
    "success",
    `Added ${options.isProject ? "project" : "global"} snippet #${name}: ${path}`,
  );
}

async function remove(
  args: string[],
  host: SnippetCommandHost,
  deps: SnippetCommandDeps,
): Promise<void> {
  const name = args[0];
  if (!name) {
    await host.alert("Snippets", "Usage: /snippets delete <name>");
    return;
  }
  const path = await deps.delete(name, host.directory);
  if (!path) {
    host.toast("error", `Snippet not found: #${name}`);
    return;
  }
  await deps.reload(host.directory);
  host.toast("success", `Deleted snippet #${name}: ${path}`);
}

export async function runSnippetCommand(
  input: string,
  host: SnippetCommandHost,
  deps: SnippetCommandDeps = defaults,
): Promise<void> {
  try {
    const args = parseCommandArgs(input);
    const command = args[0]?.toLowerCase() ?? "help";
    const rest = args.slice(1);

    if (["add", "create", "new"].includes(command)) {
      await add(rest, host, deps);
      return;
    }
    if (["delete", "remove", "rm"].includes(command)) {
      await remove(rest, host, deps);
      return;
    }
    if (["reload", "refresh"].includes(command)) {
      await deps.reload(host.directory);
      host.toast("success", "Snippet reload requested");
      return;
    }
    if (["list", "ls"].includes(command)) {
      await host.alert("Snippets", display(await deps.load(host.directory)));
      return;
    }
    await host.alert("Snippets", HELP);
  } catch (error) {
    host.toast(
      "error",
      `Snippets command failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
