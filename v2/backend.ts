/**
 * V2 backend entrypoint for opencode-snippets, built exclusively on the public
 * V2 Promise plugin API (`@opencode-ai/plugin` -> `Plugin.define({ id, setup })`).
 *
 * Seam mapping (V1 -> V2):
 * - `chat.message` + `experimental.chat.messages.transform` +
 *   `experimental.chat.system.transform`
 *   -> `ctx.session.hook("context")`, which publishes a mutable
 *      `{ messages, system }` immediately before provider dispatch
 *      (`packages/plugin/src/promise/session.ts` -> `SessionContext`).
 * - `tool.execute.after` -> `ctx.tool.hook("execute.after")`
 *      (`packages/plugin/src/promise/tool.ts` -> `ToolHooks`).
 * - `config` hook's `skills.paths.push(SKILL_DIR)` -> `ctx.skill.transform`,
 *      which can register the bundled skill directly
 *      (`packages/plugin/src/promise/skill.ts` -> `SkillDraft.add`).
 *
 * V1-only seams intentionally not ported (no public V2 equivalent):
 * - `command.execute.before`: V2 commands are prompt templates evaluated into a
 *   normal user message (`packages/core/src/session.ts` -> `Session.command`);
 *   there is no interception hook. The interactive `/snippets` command surface
 *   therefore lives in `v2/tui.tsx` (keymap `slash` commands).
 * - `sendIgnoredMessage` / marker messages: no "ignored message" API in V2.
 */
import {
  bunShellHost,
  createSnippetsEngine,
  type V2SessionContext,
  type V2SkillInfo,
  type V2ToolEvent,
} from "./core.js";

interface V2Registration {
  dispose?: () => Promise<void> | void;
}

export interface V2HookDomain<Event> {
  hook(name: string, callback: (event: Event) => unknown): Promise<V2Registration | undefined>;
}

export interface SnippetsBackendContext {
  options?: Readonly<Record<string, unknown>>;
  session: V2HookDomain<V2SessionContext>;
  tool: V2HookDomain<V2ToolEvent>;
  skill: {
    transform(
      callback: (draft: { add(skill: V2SkillInfo): void }) => void,
    ): Promise<V2Registration | undefined>;
  };
}

export type SnippetsEngineFactory = typeof createSnippetsEngine;

function resolveDirectory(options: Readonly<Record<string, unknown>> | undefined): string {
  const configured = options?.directory;
  if (typeof configured === "string" && configured.length > 0) return configured;
  // V2 does not expose the project directory on the Promise plugin context; the
  // plugin process runs with the project as its working directory.
  return process.cwd();
}

export async function setupSnippetsV2(
  context: SnippetsBackendContext,
  createEngine: SnippetsEngineFactory = createSnippetsEngine,
): Promise<() => Promise<void>> {
  const directory = resolveDirectory(context.options);
  const engine = await createEngine({
    directory,
    shell: context.options?.shell === false ? undefined : bunShellHost(),
    registerSkill: context.options?.registerSkill !== false,
  });

  const registrations: Array<V2Registration | undefined> = [
    await context.session.hook("context", (event) => engine.expandSessionContext(event)),
    await context.tool.hook("execute.after", (event) => engine.expandToolResult(event)),
  ];

  const skill = engine.bundledSkill();
  if (skill) {
    registrations.push(
      await context.skill.transform((draft) => {
        draft.add(skill);
      }),
    );
  }

  return async () => {
    for (const registration of [...registrations].reverse()) await registration?.dispose?.();
  };
}

export default {
  id: "opencode-snippets-v2",
  setup: setupSnippetsV2,
};
