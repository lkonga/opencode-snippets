/**
 * V2 port of the opencode-snippets expansion engine.
 *
 * This module deliberately imports no OpenCode API. It operates on the plain,
 * mutable shapes published by the public V2 hooks
 * (`ctx.session.hook("context")` -> `event.messages` / `event.system`, and
 * `ctx.tool.hook("execute.after")` -> `event.result`), so the port can be
 * unit-tested locally without the V2 runtime.
 *
 * All snippet/skill parsing behaviour is reused from the V1 `src/` modules;
 * this file is only the V1 `index.ts` hook body rewritten against V2 event
 * shapes.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type SnippetsConfig } from "../src/config.js";
import { assembleMessage, type ExpandOptions, expandHashtags } from "../src/expander.js";
import { InjectionManager } from "../src/injection-manager.js";
import { loadSnippets } from "../src/loader.js";
import { logger } from "../src/logger.js";
import { refreshPendingDraftsForText } from "../src/pending-drafts.js";
import { consumeSnippetReloadRequest } from "../src/reload-signal.js";
import { executeShellCommands, type ShellContext } from "../src/shell.js";
import { SkillLoadManager } from "../src/skill-load-manager.js";
import { loadSkills, type SkillRegistry } from "../src/skill-loader.js";
import { expandSkillLoads } from "../src/skill-loading.js";
import { expandSkillTags } from "../src/skill-renderer.js";
import type { SnippetRegistry } from "../src/types.js";

const V2_DIR = dirname(fileURLToPath(import.meta.url));

/** Bundled skill directory shipped alongside the V1 plugin. */
export const SKILL_DIR = join(dirname(V2_DIR), "skill");

/** Structural copy of the V2 `@opencode-ai/ai` text content part. */
export interface V2TextPart {
  type: string;
  text?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Structural copy of the V2 `@opencode-ai/ai` message. */
export interface V2Message {
  id?: string;
  role: string;
  content: V2TextPart[];
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Structural copy of the V2 `@opencode-ai/ai` system part. */
export interface V2SystemPart {
  type: "text";
  text: string;
  [key: string]: unknown;
}

/** Mutable event published by `ctx.session.hook("context")`. */
export interface V2SessionContext {
  sessionID?: string;
  agent?: string;
  messages: V2Message[];
  system: V2SystemPart[];
}

/** Structural copy of the V2 `Tool.Result` payload. */
export interface V2ToolResult {
  content?: string | ReadonlyArray<V2TextPart>;
  output?: unknown;
  metadata?: Record<string, unknown>;
}

/** Mutable event published by `ctx.tool.hook("execute.after")`. */
export interface V2ToolEvent {
  tool: string;
  result?: V2ToolResult;
  status?: string;
}

/** The V2 `Skill.Info` shape used by `ctx.skill.transform(draft => draft.add(...))`. */
export interface V2SkillInfo {
  id: string;
  name: string;
  description?: string;
  location: string;
  content: string;
}

export interface SnippetsEngineOptions {
  /** Project directory used for project-local snippet/skill discovery. */
  directory: string;
  /** Bun shell host used to expand !`cmd` blocks. Optional; skipped when absent. */
  shell?: ShellContext;
  /** Register the bundled snippet skill through the V2 skill transform. */
  registerSkill?: boolean;
}

/** Injection seams used by tests; production uses the real V1 loaders. */
export interface SnippetsEngineDeps {
  loadSnippets?: (directory: string) => Promise<SnippetRegistry>;
  loadSkills?: (directory: string) => Promise<SkillRegistry>;
  loadConfig?: (directory: string) => SnippetsConfig;
  consumeReload?: (directory: string) => Promise<boolean>;
}

interface InjectBlock {
  snippetName: string;
  content: string;
}

interface ProcessedMessageResult {
  injected: InjectBlock[];
  payloads: string[];
}

export interface SnippetsEngine {
  readonly directory: string;
  readonly config: SnippetsConfig;
  readonly snippets: SnippetRegistry;
  readonly skills: SkillRegistry;
  /** Expand every not-yet-processed user message and mutate the hook event in place. */
  expandSessionContext(event: V2SessionContext): Promise<void>;
  /** Expand skill content returned by the `skill` tool. */
  expandToolResult(event: V2ToolEvent): Promise<void>;
  /** Reload snippets and skills from disk. */
  reload(): Promise<{ snippets: number; skills: number }>;
  /** Bundled skill descriptor for `ctx.skill.transform`, when available. */
  bundledSkill(): V2SkillInfo | undefined;
}

const PROCESSED_MESSAGE_LIMIT = 1000;

function markProcessed(
  processed: Map<string, Set<string>>,
  sessionID: string,
  messageID: string,
): boolean {
  const session = processed.get(sessionID) ?? new Set<string>();
  if (session.has(messageID)) return false;
  if (session.size >= PROCESSED_MESSAGE_LIMIT) session.clear();
  session.add(messageID);
  processed.set(sessionID, session);
  return true;
}

function textParts(parts: ReadonlyArray<V2TextPart>): V2TextPart[] {
  return parts.filter((part) => {
    return part.type === "text" && typeof part.text === "string" && part.text.length > 0;
  });
}

export async function createSnippetsEngine(
  options: SnippetsEngineOptions,
  deps: SnippetsEngineDeps = {},
): Promise<SnippetsEngine> {
  const { directory } = options;
  const readConfig = deps.loadConfig ?? loadConfig;
  const readSnippets = deps.loadSnippets ?? ((dir: string) => loadSnippets(dir));
  const readSkills = deps.loadSkills ?? ((dir: string) => loadSkills(dir));
  const consumeReload = deps.consumeReload ?? ((dir: string) => consumeSnippetReloadRequest(dir));

  const config = readConfig(directory);
  logger.debugEnabled = config.logging.debug;

  const snippets = await readSnippets(directory);
  let skills: SkillRegistry = await readSkills(directory);

  const reloadSnippets = async (): Promise<void> => {
    const fresh = await readSnippets(directory);
    snippets.clear();
    for (const [key, value] of fresh) snippets.set(key, value);
    logger.debug("V2 reloaded snippets", { directory, count: snippets.size });
  };

  const reloadSkills = async (): Promise<void> => {
    skills = await readSkills(directory);
  };

  const reload = async (): Promise<{ snippets: number; skills: number }> => {
    await reloadSnippets();
    await reloadSkills();
    return { snippets: snippets.size, skills: skills.size };
  };

  const injections = new InjectionManager();
  const skillLoads = new SkillLoadManager();
  const processed = new Map<string, Set<string>>();

  const expandOptions = (onInject?: (block: InjectBlock) => void): ExpandOptions => ({
    extractInject: config.experimental.injectBlocks,
    onInjectBlock: onInject,
  });

  const applySkillLoads = async (text: string, payloads: string[]): Promise<string> => {
    if (!config.experimental.skillLoading || skills.size === 0) return text;
    const result = await expandSkillLoads(text, skills, snippets, {
      expandSkillTagsInContent: config.experimental.skillRendering,
      extractInject: config.experimental.injectBlocks,
    });
    payloads.push(...result.payloads);
    return result.text;
  };

  /** V1 `processTextParts`, adapted to a single V2 message part. */
  const processPart = async (part: V2TextPart, collected: InjectBlock[]): Promise<string[]> => {
    let text = part.text ?? "";
    const payloads: string[] = [];

    if (config.experimental.skillRendering && skills.size > 0) {
      text = expandSkillTags(text, skills);
    }

    // Reserve explicit #skill(...) syntax before plain hashtag expansion.
    text = await applySkillLoads(text, payloads);

    await refreshPendingDraftsForText(text, snippets, directory, reloadSnippets);

    const expansion = expandHashtags(
      text,
      snippets,
      new Map(),
      expandOptions((block) => collected.push(block)),
    );
    text = assembleMessage(expansion);

    // Snippet-expanded text can itself contain #skill(...).
    text = await applySkillLoads(text, payloads);

    if (options.shell) text = await executeShellCommands(text, options.shell);

    part.text = text;
    return payloads;
  };

  const processMessage = async (
    sessionID: string,
    message: V2Message,
  ): Promise<ProcessedMessageResult> => {
    const injected: InjectBlock[] = [];
    const payloads: string[] = [];

    for (const part of textParts(message.content)) {
      payloads.push(...(await processPart(part, injected)));
    }

    if (injected.length > 0) injections.registerAndGetNew(sessionID, injected);
    if (message.id && payloads.length > 0) skillLoads.register(sessionID, message.id, payloads);
    skillLoads.rememberForSession(sessionID, payloads);

    return { injected, payloads };
  };

  /**
   * V1 placed `<inject>` blocks as synthetic user messages at a fixed offset
   * from the bottom of the conversation. The V2 context event exposes the same
   * mutable message array, so the placement strategy is unchanged; only the V1
   * TUI marker message ("↳ Injected ...") has no public V2 equivalent.
   */
  const insertInjections = (sessionID: string, event: V2SessionContext): void => {
    const { injections: positioned } = injections.getRenderableInjections(
      sessionID,
      event.messages.length,
      config.injectRecencyMessages,
    );
    if (positioned.length === 0) return;

    const buckets = new Map<number, InjectBlock[]>();
    for (const injection of positioned) {
      const index = Math.max(0, Math.min(event.messages.length, injection.targetPosition));
      buckets.set(index, [...(buckets.get(index) ?? []), injection]);
    }

    for (const [index, entries] of [...buckets.entries()].sort((a, b) => b[0] - a[0])) {
      event.messages.splice(
        index,
        0,
        ...entries.map((entry) => ({
          role: "user",
          content: [{ type: "text", text: entry.content }],
          metadata: { snippetsInjected: entry.snippetName },
        })),
      );
    }
  };

  const mirrorSkillPayloads = (sessionID: string, event: V2SessionContext): void => {
    if (!config.experimental.skillLoading) return;
    const payloads = skillLoads.getSessionPayloads(sessionID);
    if (payloads.length === 0) return;

    const hiddenText = payloads.join("\n\n");
    if (event.system.some((part) => part.text.includes(hiddenText))) return;

    event.system.push({ type: "text", text: hiddenText });
    logger.debug("V2 mirrored skill payloads into system context", {
      sessionID,
      payloadCount: payloads.length,
      hiddenLength: hiddenText.length,
    });
  };

  return {
    directory,
    config,
    get snippets() {
      return snippets;
    },
    get skills() {
      return skills;
    },

    async expandSessionContext(event: V2SessionContext): Promise<void> {
      const sessionID = event.sessionID;
      if (!sessionID) return;
      if (await consumeReload(directory)) await reloadSnippets();

      for (const message of event.messages) {
        if (message.role !== "user") continue;
        // The V2 context hook runs before every provider dispatch. Messages keep their
        // session id, so each user message is expanded exactly once per plugin
        // lifetime; id-less messages are synthetic/derived and must stay untouched.
        if (!message.id) continue;
        if (!markProcessed(processed, sessionID, message.id)) continue;
        await processMessage(sessionID, message);
      }

      mirrorSkillPayloads(sessionID, event);
      if (config.experimental.injectBlocks) insertInjections(sessionID, event);
    },

    async expandToolResult(event: V2ToolEvent): Promise<void> {
      if (event.tool !== "skill" || !event.result) return;
      const result = event.result;
      const expand = async (text: string): Promise<string> => {
        const rendered =
          config.experimental.skillRendering && skills.size > 0
            ? expandSkillTags(text, skills)
            : text;
        return assembleMessage(expandHashtags(rendered, snippets, new Map(), expandOptions()));
      };

      if (typeof result.content === "string" && result.content.trim()) {
        result.content = await expand(result.content);
      } else if (Array.isArray(result.content)) {
        for (const part of result.content) {
          if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
            part.text = await expand(part.text);
          }
        }
      }

      const output = result.output;
      if (
        output !== null &&
        typeof output === "object" &&
        "output" in output &&
        typeof (output as { output?: unknown }).output === "string"
      ) {
        const target = output as { output: string };
        if (target.output.trim()) target.output = await expand(target.output);
      }

      logger.debug("V2 expanded skill tool result", { tool: event.tool });
    },

    async reload(): Promise<{ snippets: number; skills: number }> {
      return reload();
    },

    bundledSkill(): V2SkillInfo | undefined {
      if (options.registerSkill === false) return undefined;
      const skill = skills.get("snippets");
      if (!skill) return undefined;
      return {
        id: "snippets",
        name: "snippets",
        description: skill.description,
        location: skill.filePath,
        content: skill.content,
      };
    },
  };
}

/**
 * Build a Bun shell host for `!`cmd`` expansion. Returns undefined when the
 * runtime does not expose `Bun.$`, in which case shell blocks stay literal.
 */
export function bunShellHost(): ShellContext | undefined {
  const bun = (globalThis as { Bun?: { $?: ShellContext["$"] } }).Bun;
  if (!bun?.$) return undefined;
  return { $: bun.$ };
}
