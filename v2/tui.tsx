/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui";
import { runSnippetCommand } from "./commands.js";

function Commands(props: { context: Plugin.Context }) {
  const run = (input: string) =>
    runSnippetCommand(input, {
      directory: props.context.location?.directory ?? process.cwd(),
      alert: (title, message) => props.context.ui.dialog.alert({ title, message }),
      toast: (variant, message) => props.context.ui.toast.show({ variant, message }),
    });

  props.context.keymap.layer(() => ({
    // Prompt slash/palette discovery requires opting out of base-mode gating.
    mode: "global",
    commands: [
      {
        id: "snippets.manage",
        title: "Manage snippets",
        description: "List, add, delete, or reload hashtag snippets",
        group: "Prompt",
        palette: true,
        slash: { name: "snippets", aliases: ["snippet"], arguments: true },
        run: (input) => run(input ?? ""),
      },
      {
        id: "snippets.reload",
        title: "Reload snippets",
        description: "Reload snippet files before the next provider dispatch",
        group: "Prompt",
        palette: true,
        slash: { name: "snippets:reload" },
        run: () => run("reload"),
      },
    ],
  }));
  return null;
}

export default Plugin.define({
  id: "opencode-snippets-v2-tui",
  setup: (context) =>
    context.ui.slot({ append: "app", render: () => <Commands context={context} /> }),
});
