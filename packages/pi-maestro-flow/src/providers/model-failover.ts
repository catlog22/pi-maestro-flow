import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey } from "@earendil-works/pi-tui";
import { normalizeBeforeAgentStartInput, type BeforeAgentStartInput } from "../before-agent-start.ts";
import { lockSettingsResourceSync } from "../settings/resource-lock.ts";
import { getTuiLocale } from "../tui/locale.ts";
import {
  extractHeadlessArgs,
  hasHeadlessFields,
  headlessField,
  parseHeadlessBoolean,
  splitCommandArgs,
} from "../tui/headless-args.ts";
import { supportsCustomOverlay } from "pi-maestro-settings-core/ui";
import type { SupportedSettingsLocale } from "pi-maestro-settings-core/v1";
import { writeFileDurableSync } from "../settings/durable-write.ts";
import { appendModelFailoverSettlement, listModelFailoverEvents } from "./model-failover-events.ts";
import { refreshModelRegistry } from "pi-maestro-teammate/v1/model-routing";
import {
  analyzeAttachedImage,
  isMultimodalModel,
  loadVisionDelegationConfig,
  registerVisionDelegation,
  type AttachedImageInput,
} from "./vision-assist.ts";
import {
  buildReplayFence,
  isRetryableProviderError,
  markPiRetryErrorCancelled,
  normalizePiRetryErrorMessage,
  rankModelsByHealth,
  RECOVERY_PROTOCOL_VERSION,
  sharedModelCircuitBreaker,
  type AcquiredModelCandidate,
  type ModelCircuitBreaker,
  type RecoveryFallbackModelIntent,
  type ReplayFence,
  type RetryErrorKind,
} from "pi-maestro-teammate/v1/retry";
import { classifySync, retryErrorDomain } from "pi-maestro-teammate/v1/classify";
import { recordProviderResponse } from "./api-provider-config.ts";

export interface ModelFailoverConfig {
  enabled: boolean;
  fallbackModels: Record<string, string[]>;
  /** Global default fallback order used when a model has no per-model chain. */
  defaultFallbackModels: string[];
}

interface ActiveModelRun {
  chain: string[];
  /** Models already settled with an exhausted-retry failure in this logical run. */
  exhausted: string[];
  model: string;
  acquisition: AcquiredModelCandidate;
  /** Monotonic run generation; isolates late events from older logical runs. */
  generation: number;
  used: boolean;
  failureRecorded: boolean;
  lastError?: string;
  lastHttpStatus?: number;
  /** True when the switch to this model was triggered by an attached image. */
  imageTriggered?: boolean;
  /** The model in effect before an image-triggered switch; restored on settle. */
  originalModel?: string;
}

interface AgentEndObservation {
  outcome: "success" | "failed" | "cancelled";
  failure?: string;
  failureKind?: RetryErrorKind;
  completedTools: readonly string[];
  unknownEffect: boolean;
}

export type ModelFailoverSettlementOutcome =
  | "success"
  | "failed"
  | "cancelled"
  | "fallback-scheduled"
  | "replay-blocked";

export interface ModelFailoverSettlementSnapshot {
  protocolVersion: typeof RECOVERY_PROTOCOL_VERSION;
  recoveryId: string;
  outcome: ModelFailoverSettlementOutcome;
  model: string;
  failure?: string;
  fallbackModel?: string;
  replayFence: ReplayFence;
}

let settlementArbitration: Readonly<ModelFailoverSettlementSnapshot> | undefined;

/** Observe the latest main-agent settlement without consuming Goal's one-shot arbitration claim. */
export function snapshotModelFailoverSettlement(): Readonly<ModelFailoverSettlementSnapshot> | undefined {
  return settlementArbitration;
}

/** Consume the latest settlement once. A recovery id prevents a stale observer from clearing a newer result. */
export function consumeModelFailoverSettlement(recoveryId?: string): Readonly<ModelFailoverSettlementSnapshot> | undefined {
  if (!settlementArbitration || (recoveryId !== undefined && settlementArbitration.recoveryId !== recoveryId)) return undefined;
  const consumed = settlementArbitration;
  settlementArbitration = undefined;
  return consumed;
}

export interface ModelFailoverOptions {
  breaker?: ModelCircuitBreaker;
  homeDir?: string;
  visionAgentDir?: string;
  visionAnalyzer?: typeof analyzeAttachedImage;
  /** Explicit UI language; otherwise follows the shared runtime TUI locale. */
  locale?: SupportedSettingsLocale;
}

const FAILOVER_UI = {
  en: {
    description: "Configure main-agent model circuit breaking and ordered fallback chains; /model-failover status shows health",
    needTui: "Model failover settings require interactive TUI mode.",
    circuitReset: "Manual model switch reset the circuit for {model}; automatic failover will retry it.",
  },
  "zh-CN": {
    description: "配置主 Agent 模型熔断与有序故障转移链；/model-failover status 查看健康状态",
    needTui: "模型故障转移设置需要交互式 TUI。",
    circuitReset: "手动切换模型已重置 {model} 的熔断状态，自动故障转移将重新尝试该模型。",
  },
} as const;

function failoverUiText(key: keyof (typeof FAILOVER_UI)["en"], explicitLocale?: SupportedSettingsLocale): string {
  const locale = getTuiLocale(explicitLocale);
  return FAILOVER_UI[locale]?.[key] ?? FAILOVER_UI.en[key];
}

const CONFIG_FILE = "model-failover.json";
const IMPLICIT_FALLBACK_EXCLUSIONS = new Set([
  "openai-codex/gpt-5.3-codex-spark",
]);
/** Upper bound on attached images auto-analyzed in one turn; prevents linear cost blowup. */
const MAX_ATTACHED_IMAGES_PER_TURN = 5;
const IMAGE_ROUTE_DETAILS_KIND = "maestro-image-routing";
const IMAGE_ROUTE_DETAILS_VERSION = 1;
type ImageRoute = "native" | "vision" | "vision+native" | "unread";
interface ImageRouteRecord {
  imageIndex: number;
  route: ImageRoute;
  model?: string;
  nativeModel?: string;
  reason?: string;
}
interface ImageRouteDetails {
  kind: typeof IMAGE_ROUTE_DETAILS_KIND;
  schemaVersion: typeof IMAGE_ROUTE_DETAILS_VERSION;
  routes: ImageRouteRecord[];
}
type InjectedImageMessage = {
  message: {
    customType: string;
    content: string;
    display: false;
    details: ImageRouteDetails;
  };
};
const FAILOVER_RETRY_PROMPT = "The previous model exhausted its native retries with a transient network, provider, or quota error. Retry the original user request from the beginning on the selected fallback model and complete it.";
const FAILOVER_RECOVERY_MARKER = "maestro-model-failover";
// Abort/cancellation diagnostics that some providers/transports surface on an
// error-stopped assistant message instead of the canonical stopReason="aborted".
// Matched in observeAgentEnd so a mislabelled abort is treated as cancellation
// (no circuit charge, no model switch) rather than a retryable provider failure.
const ABORT_DIAGNOSTIC = /\b(?:this operation was aborted|the (?:user|operation) aborted(?: a request)?|request was aborted|operation aborted|aborted)\b/i;
/** Published on the pi event bus when a scheduled fallback handoff fails terminally. */
export const FAILOVER_TERMINAL_EVENT = "maestro-failover-terminal";

function imageRouteMessage(
  customType: string,
  routes: ImageRouteRecord[],
  content: string,
): InjectedImageMessage {
  return {
    message: {
      customType,
      content,
      display: false,
      details: {
        kind: IMAGE_ROUTE_DETAILS_KIND,
        schemaVersion: IMAGE_ROUTE_DETAILS_VERSION,
        routes,
      },
    },
  };
}

function directImageRouteMessage(
  images: AttachedImageInput[],
  model: string,
  native: boolean,
  unreadReason = "vision_disabled",
): InjectedImageMessage {
  const route: ImageRoute = native ? "native" : "unread";
  const routes = images.map((_image, index): ImageRouteRecord => ({
    imageIndex: index + 1,
    route,
    ...(native ? { model } : { reason: unreadReason }),
  }));
  const markers = routes.map((entry) => `[image:${entry.route}]`).join(" ");
  const explanation = native
    ? `Attached images are read natively by ${model}.`
    : "Attached images were not read because the text-only primary model has no active Vision delegation.";
  return imageRouteMessage("maestro-image-routing", routes, `${markers}\n${explanation}`);
}

function addNativeImageRoute(message: InjectedImageMessage, model: string): InjectedImageMessage {
  const routes = message.message.details.routes.map((entry): ImageRouteRecord => {
    if (entry.route === "vision") {
      return { ...entry, route: "vision+native", nativeModel: model };
    }
    return { imageIndex: entry.imageIndex, route: "native", model };
  });
  return imageRouteMessage(
    message.message.customType,
    routes,
    message.message.content
      .replaceAll("[image:vision]", "[image:vision+native]")
      .replaceAll("[image:unread]", "[image:native]"),
  );
}

function recoveryPrompt(recoveryId: string): string {
  return `${FAILOVER_RETRY_PROMPT}\n\n[${FAILOVER_RECOVERY_MARKER}:${recoveryId}]`;
}

function emptyConfig(): ModelFailoverConfig {
  return { enabled: false, fallbackModels: {}, defaultFallbackModels: [] };
}

/** Parse a list of `provider/id` model keys: keep valid keys, trim, de-duplicate. */
function parseModelList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return [...new Set(raw
    .filter((candidate): candidate is string => typeof candidate === "string" && candidate.includes("/"))
    .map((candidate) => candidate.trim())
    .filter((candidate) => candidate.length > 0))];
}

function readConfig(filePath: string): Partial<ModelFailoverConfig> {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ModelFailoverConfig>;
    const fallbackModels: Record<string, string[]> = {};
    if (parsed.fallbackModels && typeof parsed.fallbackModels === "object") {
      for (const [model, rawFallbacks] of Object.entries(parsed.fallbackModels)) {
        if (!model.includes("/") || !Array.isArray(rawFallbacks)) continue;
        const fallbacks = [...new Set(rawFallbacks
          .filter((candidate): candidate is string => typeof candidate === "string" && candidate.includes("/"))
          .map((candidate) => candidate.trim())
          .filter((candidate) => candidate.length > 0 && candidate !== model))];
        fallbackModels[model] = fallbacks;
      }
    }
    const defaultFallbackModels = parseModelList(parsed.defaultFallbackModels);
    // An empty default table means "unset": it must not shadow the global
    // default table via the ?? merge in loadModelFailoverConfig.
    return {
      ...(typeof parsed.enabled === "boolean" ? { enabled: parsed.enabled } : {}),
      fallbackModels,
      ...(defaultFallbackModels?.length ? { defaultFallbackModels } : {}),
    };
  } catch {
    return {};
  }
}

export function getGlobalModelFailoverPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".pi", "agent", CONFIG_FILE);
}

export function getProjectModelFailoverPath(cwd: string): string {
  return path.join(cwd, ".pi", CONFIG_FILE);
}

export function loadModelFailoverConfig(cwd: string, homeDir = os.homedir()): ModelFailoverConfig {
  const globalConfig = readConfig(getGlobalModelFailoverPath(homeDir));
  const projectConfig = readConfig(getProjectModelFailoverPath(cwd));
  return {
    enabled: projectConfig.enabled ?? globalConfig.enabled ?? false,
    fallbackModels: {
      ...(globalConfig.fallbackModels ?? {}),
      ...(projectConfig.fallbackModels ?? {}),
    },
    defaultFallbackModels: projectConfig.defaultFallbackModels ?? globalConfig.defaultFallbackModels ?? [],
  };
}

export function saveProjectModelFailoverConfig(cwd: string, config: ModelFailoverConfig): void {
  const filePath = getProjectModelFailoverPath(cwd);
  const release = lockSettingsResourceSync(filePath);
  try {
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(filePath)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      } catch (error) {
        throw new Error(`Cannot save over invalid project model failover config: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Cannot save over invalid project model failover config: expected a JSON object");
      }
      existing = parsed as Record<string, unknown>;
    }

    const fallbackModels = Object.fromEntries(Object.entries(config.fallbackModels).map(([model, chain]) => [
      model,
      [...new Set(chain.filter((candidate) => candidate !== model))],
    ]));
    const defaultFallbackModels = parseModelList(config.defaultFallbackModels) ?? [];
    const next: Record<string, unknown> = {
      ...existing,
      enabled: config.enabled,
      fallbackModels,
    };
    // Omit (and clear any stale) empty default table so global defaults keep
    // inheriting instead of being permanently shadowed by an explicit [].
    if (defaultFallbackModels.length > 0) next.defaultFallbackModels = defaultFallbackModels;
    else delete next.defaultFallbackModels;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileDurableSync(filePath, `${JSON.stringify(next, null, 2)}\n`);
  } finally {
    release();
  }
}

function modelKey(model: { provider: string; id: string } | undefined): string | undefined {
  return model ? `${model.provider}/${model.id}` : undefined;
}

function observeAgentEnd(
  messages: readonly AgentMessage[],
  fallbackFailure: string | undefined,
  completedTools: readonly string[],
  unknownEffect: boolean,
): AgentEndObservation {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as unknown as { role?: string; stopReason?: string; errorMessage?: string };
    if (message.role !== "assistant") continue;
    if (message.stopReason === "aborted") {
      return { outcome: "cancelled", completedTools: [...completedTools], unknownEffect };
    }
    if (message.stopReason === "error") {
      const failure = message.errorMessage || fallbackFailure || "Provider returned error";
      // Some providers/transports surface an abort as stopReason="error" with an
      // abort diagnostic (e.g. "This operation was aborted") instead of the
      // canonical stopReason="aborted". An abort is a user/lifecycle cancellation,
      // not a model failure: treat it as cancelled so it neither charges the
      // circuit nor switches models, matching the stopReason="aborted" path.
      if (ABORT_DIAGNOSTIC.test(failure)) {
        return { outcome: "cancelled", completedTools: [...completedTools], unknownEffect };
      }
      return {
        outcome: "failed",
        failure,
        failureKind: classifySync(retryErrorDomain, { message: failure }).label,
        completedTools: [...completedTools],
        unknownEffect,
      };
    }
    return { outcome: "success", completedTools: [...completedTools], unknownEffect };
  }
  if (fallbackFailure) {
    if (ABORT_DIAGNOSTIC.test(fallbackFailure)) {
      return { outcome: "cancelled", completedTools: [...completedTools], unknownEffect };
    }
    return {
      outcome: "failed",
      failure: fallbackFailure,
      failureKind: classifySync(retryErrorDomain, { message: fallbackFailure }).label,
      completedTools: [...completedTools],
      unknownEffect,
    };
  }
  return { outcome: "success", completedTools: [...completedTools], unknownEffect };
}

function publishSettlement(snapshot: ModelFailoverSettlementSnapshot): Readonly<ModelFailoverSettlementSnapshot> {
  const frozen = Object.freeze({ ...snapshot, replayFence: Object.freeze({ ...snapshot.replayFence }) });
  settlementArbitration = frozen;
  return frozen;
}

function availableModels(ctx: ExtensionContext): Map<string, ReturnType<ExtensionContext["modelRegistry"]["getAvailable"]>[number]> {
  return new Map(ctx.modelRegistry.getAvailable().map((model) => [`${model.provider}/${model.id}`, model]));
}

function attachedImages(event: unknown): AttachedImageInput[] {
  if (!isRecord(event)) return [];
  // Custom turns carry images in message.content, not the user-only images field.
  const images = event.messageType === "custom"
    ? isRecord(event.message) && Array.isArray(event.message.content)
      ? event.message.content.filter((block) => isRecord(block) && block.type === "image")
      : []
    : event.images;
  if (!Array.isArray(images)) return [];
  return images.flatMap((image) =>
    isRecord(image) && typeof image.data === "string" && typeof image.mimeType === "string"
      ? [{ data: image.data, mimeType: image.mimeType }]
      : []
  );
}

function prioritizeMultimodalChain(
  chain: string[],
  models: Map<string, ReturnType<ExtensionContext["modelRegistry"]["getAvailable"]>[number]>,
): string[] {
  return [
    ...chain.filter((reference) => isMultimodalModel(models.get(reference))),
    ...chain.filter((reference) => !isMultimodalModel(models.get(reference))),
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatModelHealth(breaker: ModelCircuitBreaker): string {
  const snapshots = breaker.snapshot();
  if (snapshots.length === 0) return "No model health observations in this Pi process.";
  return snapshots.map((entry) => {
    const failures = `failures=${entry.consecutiveFailures}`;
    const retry = entry.retryAt === undefined ? "" : ` retryAt=${new Date(entry.retryAt).toISOString()}`;
    return `${entry.model}: ${entry.state} ${failures}${retry}`;
  }).join("\n");
}

/** Headless 变更子命令（不走 overlay 的配置写入路径）。 */
const FAILOVER_HEADLESS_ACTIONS = new Set(["enable", "disable", "set", "unset", "default", "clear"]);

function failoverUsage(ctx: ExtensionCommandContext): void {
  ctx.ui.notify(
    "用法：/model-failover [status|enable|disable|set <model> <f1> [f2...]|unset <model>|default <f1> [f2...]|clear [model|default]] [--enabled=on|off] [--fallbacks=<json>] [--default-fallbacks=a/b,c/d]",
    "warning",
  );
}

/**
 * 应用 headless failover 配置变更。positionals/fields 二选一或合并；
 * 返回是否已写入。所有校验失败走 notify，不抛异常打断调用方。
 */
function applyHeadlessFailoverConfig(
  ctx: ExtensionCommandContext,
  homeDir: string | undefined,
  positionals: string[],
  fields: Record<string, string>,
): boolean {
  const sub = positionals[0]?.toLowerCase() ?? "";
  const current = loadModelFailoverConfig(ctx.cwd, homeDir);
  const next: ModelFailoverConfig = {
    enabled: current.enabled,
    fallbackModels: { ...current.fallbackModels },
    defaultFallbackModels: [...current.defaultFallbackModels],
  };
  const isModelRef = (value: string): boolean => value.includes("/");
  const normalizeChain = (model: string, candidates: string[]): string[] => [
    ...new Set(candidates.map((candidate) => candidate.trim()).filter((candidate) => isModelRef(candidate) && candidate !== model)),
  ];

  if (sub === "enable") next.enabled = true;
  else if (sub === "disable") next.enabled = false;
  else if (sub === "set") {
    const model = positionals[1] ?? "";
    const chain = normalizeChain(model, positionals.slice(2));
    if (!isModelRef(model) || chain.length === 0) {
      failoverUsage(ctx);
      return false;
    }
    next.fallbackModels[model] = chain;
  } else if (sub === "unset") {
    const model = positionals[1] ?? "";
    if (!isModelRef(model)) {
      failoverUsage(ctx);
      return false;
    }
    delete next.fallbackModels[model];
  } else if (sub === "default") {
    const chain = normalizeChain("", positionals.slice(1));
    if (chain.length === 0) {
      failoverUsage(ctx);
      return false;
    }
    next.defaultFallbackModels = chain;
  } else if (sub === "clear") {
    const target = positionals[1]?.toLowerCase();
    if (target === "default" || target === "defaults" || !target) next.defaultFallbackModels = [];
    else delete next.fallbackModels[positionals[1]!];
  } else if (sub && !hasHeadlessFields(fields)) {
    failoverUsage(ctx);
    return false;
  }

  const enabledField = headlessField(fields, "enabled");
  if (enabledField !== undefined) {
    const parsed = parseHeadlessBoolean(enabledField);
    if (parsed === undefined) {
      ctx.ui.notify("--enabled expects on/off/true/false", "warning");
      return false;
    }
    next.enabled = parsed;
  }
  const fallbacksField = headlessField(fields, "fallbacks", "fallbackModels");
  if (fallbacksField !== undefined) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(fallbacksField);
    } catch {
      ctx.ui.notify("--fallbacks expects a JSON object like {\"openai/gpt-5\":[\"anthropic/claude\"]}", "warning");
      return false;
    }
    if (!isRecord(parsedJson)) {
      ctx.ui.notify("--fallbacks expects a JSON object", "warning");
      return false;
    }
    for (const [model, raw] of Object.entries(parsedJson)) {
      if (!isModelRef(model) || !Array.isArray(raw)) {
        ctx.ui.notify(`--fallbacks: invalid entry for ${model}`, "warning");
        return false;
      }
      const chain = normalizeChain(model, raw.filter((item): item is string => typeof item === "string"));
      if (chain.length > 0) next.fallbackModels[model] = chain;
      else delete next.fallbackModels[model];
    }
  }
  const defaultField = headlessField(fields, "defaultFallbacks", "defaultFallbackModels", "default");
  if (defaultField !== undefined) {
    next.defaultFallbackModels = normalizeChain("", defaultField.split(","));
  }

  try {
    saveProjectModelFailoverConfig(ctx.cwd, next);
  } catch (error) {
    ctx.ui.notify(`Model failover 配置保存失败：${error instanceof Error ? error.message : String(error)}`, "error");
    return false;
  }
  ctx.ui.notify("Model failover 配置已保存。", "info");
  return true;
}

export function registerModelFailover(pi: ExtensionAPI, options: ModelFailoverOptions = {}): void {
  if (typeof (pi as { registerTool?: unknown }).registerTool === "function") registerVisionDelegation(pi);
  const breaker = options.breaker ?? sharedModelCircuitBreaker;
  const visionAnalyzer = options.visionAnalyzer ?? analyzeAttachedImage;
  // ⑥ Settlement funnel: memory arbitration (module-level) + best-effort
  // append to the persistent event stream. Persistence must never break the
  // arbitration path, so it is a fire-and-forget side effect of publishing.
  const publish = (
    snapshot: ModelFailoverSettlementSnapshot,
    failureKind?: RetryErrorKind,
  ): Readonly<ModelFailoverSettlementSnapshot> => {
    const frozen = publishSettlement(snapshot);
    appendModelFailoverSettlement(frozen, { homeDir: options.homeDir, failureKind });
    return frozen;
  };
  let active: ActiveModelRun | undefined;
  let finalObservation: AgentEndObservation | undefined;
  let observedGeneration: number | undefined;
  let runGeneration = 0;
  let pendingRecoveryId: string | undefined;
  const completedTools: string[] = [];
  const startedTools = new Map<string, string>();
  let config = emptyConfig();
  // Guarded model switches performed by this extension (automatic failover or
  // image-triggered restore) raise this flag so the model_select handler does
  // not mistake them for a human choice and reset the target model's circuit.
  // A bare boolean would lose a suppressed event that lands on a later tick,
  // so it carries a count of in-flight guarded switches instead.
  let guardedModelSwitches = 0;
  let nativeRetryErrorPending = false;
  let nativeRetryCancellationRequested = false;
  let retryCancellationInputDisposer: (() => void) | undefined;

  const resetNativeRetryCancellation = (): void => {
    nativeRetryErrorPending = false;
    nativeRetryCancellationRequested = false;
  };

  const resetRunEvidence = (): void => {
    finalObservation = undefined;
    observedGeneration = undefined;
    completedTools.length = 0;
    startedTools.clear();
  };

  // Wrap an extension-driven model switch so the model_select handler treats
  // it as automatic (not a human choice) and skips the circuit reset.
  const guardedSetModel = async (
    model: NonNullable<Parameters<typeof pi.setModel>[0]>,
  ): Promise<boolean> => {
    guardedModelSwitches += 1;
    try {
      return await pi.setModel(model);
    } finally {
      guardedModelSwitches = Math.max(0, guardedModelSwitches - 1);
    }
  };

  pi.registerCommand("model-failover", {
    description: failoverUiText("description", options.locale),
    handler: async (args, ctx) => {
      const { positionals, fields } = extractHeadlessArgs(splitCommandArgs(args));
      const sub = positionals[0]?.toLowerCase() ?? "";
      if (sub === "status" || sub === "health") {
        config = loadModelFailoverConfig(ctx.cwd, options.homeDir);
        const status = config.enabled ? "automatic failover enabled" : "automatic failover disabled";
        const events = listModelFailoverEvents(options.homeDir, 5);
        const eventLines = events.length === 0
          ? "No persisted settlement events."
          : events.map((entry) => {
              const stamp = new Date(entry.at).toISOString();
              const target = entry.fallbackModel ? ` -> ${entry.fallbackModel}` : "";
              return `${stamp} ${entry.outcome} ${entry.model}${target}`;
            }).join("\n");
        ctx.ui.notify(`${status}\n${formatModelHealth(breaker)}\n\nSettlements (recent ${events.length}):\n${eventLines}`, "info");
        return;
      }
      // 无头变更：子命令或 --field=value 字段，在同一个进程内写配置并刷新内存态。
      if (FAILOVER_HEADLESS_ACTIONS.has(sub) || hasHeadlessFields(fields)) {
        if (!applyHeadlessFailoverConfig(ctx, options.homeDir, positionals, fields)) return;
        config = loadModelFailoverConfig(ctx.cwd, options.homeDir);
        return;
      }
      if (!supportsCustomOverlay(ctx)) {
        ctx.ui.notify(
          `${failoverUiText("needTui", options.locale)} Headless: /model-failover enable|disable|set <model> <f1> [f2...]|unset <model>|default <f1> [f2...]|clear [model|default]|--enabled=on|--fallbacks=<json>|--default-fallbacks=a/b,c/d`,
          "warning",
        );
        return;
      }
      const { showModelFailoverOverlay } = await import("../tui/model-failover-settings.ts");
      const saved = await showModelFailoverOverlay(ctx, breaker, options.locale);
      if (saved) config = loadModelFailoverConfig(ctx.cwd, options.homeDir);
    },
  });

  const selectCandidate = async (
    ctx: ExtensionContext,
    chain: string[],
    startIndex: number,
  ): Promise<ActiveModelRun | undefined> => {
    await refreshModelRegistry(ctx);
    const models = availableModels(ctx);
    // ④ Health-order the remaining fallback tail: healthy/never-tried
    // candidates float up while recovering (HALF_OPEN) trials and OPEN
    // candidates sink. Equal health keeps the configured chain order.
    const tail = rankModelsByHealth(chain.slice(startIndex), breaker);
    for (let index = 0; index < tail.length; index += 1) {
      const candidate = tail[index];
      const model = models.get(candidate);
      if (!model) continue;
      const acquisition = breaker.acquireCandidate(candidate);
      if (!acquisition.allowed) continue;
      try {
        const selected = await guardedSetModel(model);
        if (!selected) {
          breaker.releaseCandidate(acquisition);
          continue;
        }
      } catch {
        breaker.releaseCandidate(acquisition);
        continue;
      }
      return {
        chain,
        exhausted: [],
        model: candidate,
        acquisition,
        generation: ++runGeneration,
        used: false,
        failureRecorded: false,
      };
    }
    return undefined;
  };

  pi.on("model_select", (event, ctx) => {
    // A model switch performed by this extension (automatic failover or an
    // image-triggered restore) is not a human choice: it must not reset the
    // target model's circuit, otherwise the breaker the user just observed
    // would be silently cleared and the next turn could loop back to the
    // failed model. Only explicit selection from the model selector, /model,
    // or Ctrl+P cycling counts as a manual override.
    if (guardedModelSwitches > 0) return;
    if (event.source === "restore") return;
    const next = modelKey(event.model);
    if (!next) return;
    if (breaker.reset(next)) {
      ctx.ui.notify(failoverUiText("circuitReset", options.locale).replace("{model}", next), "info");
    }
  });

  pi.on("session_start", (_event, ctx) => {
    // No config load here: nothing consumes `config` before the next
    // before_agent_start, which reloads unconditionally and remains the
    // external-edit visibility boundary. Loading at session start was always
    // overwritten before use.
    active = undefined;
    pendingRecoveryId = undefined;
    resetRunEvidence();
    resetNativeRetryCancellation();
    retryCancellationInputDisposer?.();
    retryCancellationInputDisposer = typeof ctx.ui.onTerminalInput === "function"
      ? ctx.ui.onTerminalInput((data) => {
          if (
            nativeRetryErrorPending
            && matchesKey(data, "escape")
            && !isKeyRelease(data)
            && !isKeyRepeat(data)
          ) {
            nativeRetryCancellationRequested = true;
          }
          return undefined;
        })
      : undefined;
    settlementArbitration = undefined;
  });

  pi.on("before_agent_start", async (event: BeforeAgentStartInput, ctx) => {
    const input = normalizeBeforeAgentStartInput(event);
    config = loadModelFailoverConfig(ctx.cwd, options.homeDir);
    // Any arbitration snapshot surviving into a new turn is stale: it was
    // either consumed by the previous settlement dispatch or never claimed.
    // Clearing here prevents a later Goal settlement from misattributing it.
    settlementArbitration = undefined;
    const recoveryId = pendingRecoveryId;
    if (active && recoveryId
      && (input.messageType === "user" || input.customType === FAILOVER_RECOVERY_MARKER)
      && input.text.includes(`[${FAILOVER_RECOVERY_MARKER}:${recoveryId}]`)) {
      // Retain the acquisition and exhausted chain from the settled run. Pi
      // 1.2.0 custom hooks recognize the handoff here; turn_start completes the
      // transfer so a duplicate old-run settlement cannot settle it early.
      // Preserve the legacy user-prompt acknowledgement behavior.
      if (input.messageType === "user") pendingRecoveryId = undefined;
      active.used = false;
      active.lastError = undefined;
      active.lastHttpStatus = undefined;
      resetRunEvidence();
      return;
    }
    pendingRecoveryId = undefined;
    if (active && !active.failureRecorded) breaker.releaseCandidate(active.acquisition);
    active = undefined;
    resetRunEvidence();

    const current = modelKey(ctx.model);
    if (!current) return;
    const configuredFallbacks = config.fallbackModels[current] ?? [];
    const baseChain = [...new Set([current, ...configuredFallbacks])];
    const images = attachedImages(event);
    // Attached-image handling is gated by the vision delegation config, not by
    // model-failover.enabled: the feature must work even when failover is off.
    const visionEnabled = loadVisionDelegationConfig(options.visionAgentDir ?? getAgentDir()).enabled;
    let injectedMessage: InjectedImageMessage | undefined;

    if (images.length > 0 && !isMultimodalModel(ctx.model) && visionEnabled) {
      const models = availableModels(ctx);
      const visionChain = baseChain.filter((reference) => isMultimodalModel(models.get(reference)));
      if (visionChain.length > 0) {
        const preferred = await selectCandidate(ctx, visionChain, 0);
        if (preferred) {
          preferred.imageTriggered = true;
          preferred.originalModel = current;
          active = preferred;
          ctx.ui.notify(`Attached image detected; switched from text-only ${current} to multimodal ${preferred.model}.`, "info");
          return directImageRouteMessage(images, preferred.model, true);
        }
      }

      // No healthy multimodal candidate: delegate analysis (bounded + cancellable).
      const sections: string[] = [];
      const routes: ImageRouteRecord[] = [];
      const signal = ctx.signal;
      for (const [index, image] of images.entries()) {
        if (index >= MAX_ATTACHED_IMAGES_PER_TURN) {
          routes.push({ imageIndex: index + 1, route: "unread", reason: "analysis_limit" });
          sections.push(`### Attached image ${index + 1} [image:unread]\nNot analyzed: the per-turn Vision limit is ${MAX_ATTACHED_IMAGES_PER_TURN} images.`);
          continue;
        }
        if (signal?.aborted) {
          routes.push({ imageIndex: index + 1, route: "unread", reason: "cancelled" });
          sections.push(`### Attached image ${index + 1} [image:unread]\nNot analyzed: the turn was cancelled.`);
          continue;
        }
        try {
          const result = await visionAnalyzer(ctx, image, {
            agentDir: options.visionAgentDir,
            signal,
            prompt: `Analyze attached image ${index + 1} for the primary coding agent. Extract visible text, structure, UI state, diagrams, and details relevant to the user's request.`,
            onResponse: (response, model) => recordProviderResponse(
              pi,
              model.provider,
              response.status,
              ctx,
              path.join(options.visionAgentDir ?? getAgentDir(), "models.json"),
            ),
          });
          routes.push({ imageIndex: index + 1, route: "vision", model: result.model });
          sections.push(`### Attached image ${index + 1} [image:vision] (${result.model})\n${result.text}`);
        } catch (error) {
          const failure = error instanceof Error ? error.message : String(error);
          routes.push({ imageIndex: index + 1, route: "unread", reason: "analysis_failed" });
          sections.push(`### Attached image ${index + 1} [image:unread]\nVision analysis failed: ${failure}`);
          ctx.ui.notify(`Automatic vision analysis failed for attached image ${index + 1}: ${failure}`, "warning");
        }
      }
      injectedMessage = imageRouteMessage(
        "maestro-vision-analysis",
        routes,
        ["Automatic image handling for the text-only primary model:", ...sections].join("\n\n"),
      );
    }

    if (!config.enabled) {
      return injectedMessage ?? (images.length > 0
        ? directImageRouteMessage(images, current, isMultimodalModel(ctx.model))
        : undefined);
    }

    // Without a per-model chain, the global default priority table leads the
    // implicit sweep, followed by every other authenticated model so a default
    // install can still auto-recover from network/quota failures.
    const fallbackChain = configuredFallbacks.length === 0
      ? [...new Set([
          ...baseChain,
          ...config.defaultFallbackModels,
          ...[...availableModels(ctx).keys()].filter((model) => !IMPLICIT_FALLBACK_EXCLUSIONS.has(model)),
        ])]
      : baseChain;
    const chain = images.length > 0 ? prioritizeMultimodalChain(fallbackChain, availableModels(ctx)) : fallbackChain;
    const acquisition = breaker.acquireCandidate(current);
    if (acquisition.allowed) {
      active = { chain, exhausted: [], model: current, acquisition, generation: ++runGeneration, used: false, failureRecorded: false };
      return injectedMessage ?? (images.length > 0
        ? directImageRouteMessage(images, current, isMultimodalModel(ctx.model), visionEnabled ? "analysis_unavailable" : "vision_disabled")
        : undefined);
    }

    const fallback = await selectCandidate(ctx, chain, 0);
    if (fallback) {
      active = fallback;
      ctx.ui.notify(`Model circuit open for ${current}; switched to ${fallback.model}.`, "warning");
    } else {
      ctx.ui.notify(
        `Model circuit open for ${current} and no healthy fallback available. ` +
        `Continuing with the current model because no fallback can be selected.`,
        "warning",
      );
    }
    const effectiveModel = fallback?.model ?? current;
    if (images.length === 0) return injectedMessage;
    if (isMultimodalModel(ctx.model)) {
      return injectedMessage
        ? addNativeImageRoute(injectedMessage, effectiveModel)
        : directImageRouteMessage(images, effectiveModel, true);
    }
    return injectedMessage ?? directImageRouteMessage(
      images,
      effectiveModel,
      false,
      visionEnabled ? "analysis_unavailable" : "vision_disabled",
    );
  });

  pi.on("turn_start", () => {
    if (!active) return;
    active.used = true;
    // Complete the custom handoff, including on pre-1.2.0 hosts that omit its
    // before_agent_start hook. From here the fallback's settlement may arbitrate.
    // Until now pendingRecoveryId fences duplicate old-run settlements.
    pendingRecoveryId = undefined;
  });

  pi.on("tool_execution_start", (event) => {
    if (!active) return;
    startedTools.set(event.toolCallId, event.toolName);
  });

  pi.on("tool_execution_end", (event) => {
    if (!active) return;
    startedTools.delete(event.toolCallId);
    completedTools.push(event.toolName);
  });

  pi.on("after_provider_response", (event) => {
    if (!active) return;
    active.lastHttpStatus = event.status;
    active.lastError = event.status >= 400 ? `Provider returned error: HTTP ${event.status}` : undefined;
  });

  pi.on("message_end", (event) => {
    if (!active || event.message.role !== "assistant") return;
    const message = event.message as unknown as { stopReason?: string; errorMessage?: string };
    active.lastError = message.stopReason === "error" ? message.errorMessage : undefined;
  });

  pi.on("message_end", (event, ctx) => {
    const message = event.message;
    if (message.role !== "assistant") return;
    if (message.stopReason !== "error") {
      resetNativeRetryCancellation();
      return;
    }
    // Pi 将重试中的非 error 结果记作成功，又会重试含 ECONNREFUSED 的错误文本。
    // 让取消原因留在 errorMessage，原始错误单独保存在宿主的诊断中。
    if (nativeRetryCancellationRequested && ctx.signal?.aborted !== false) {
      resetNativeRetryCancellation();
      const cancelled = { ...message, errorMessage: markPiRetryErrorCancelled() };
      if (message.errorMessage && message.errorMessage !== cancelled.errorMessage) {
        cancelled.diagnostics = [...(message.diagnostics ?? []), {
          type: "maestro.cancelled-retry",
          timestamp: message.timestamp,
          error: { message: message.errorMessage },
        }];
      }
      return { message: cancelled };
    }
    nativeRetryCancellationRequested = false;
    const errorMessage = normalizePiRetryErrorMessage(message.errorMessage);
    nativeRetryErrorPending = isRetryableProviderError(errorMessage);
    if (!errorMessage || errorMessage === message.errorMessage) return;
    return { message: { ...message, errorMessage } };
  });

  pi.on("agent_end", (event) => {
    // Image-triggered switches are observed even when automatic failover is
    // disabled; only genuine failover runs are gated by config.enabled.
    if (!active || (!config.enabled && !active.imageTriggered)) return;
    const fallbackFailure = active.lastHttpStatus && active.lastHttpStatus >= 400 ? active.lastError : undefined;
    // Pi's extension event omits willRetry. This observation may be replaced by
    // a later native retry/compaction/queue-drain result before agent_settled.
    observedGeneration = active.generation;
    finalObservation = observeAgentEnd(
      event.messages as AgentMessage[],
      fallbackFailure,
      completedTools,
      startedTools.size > 0,
    );
  });

  pi.on("agent_settled", async (event, ctx) => {
    // 退避期间 Esc 只结束等待，不产生下一条 message_end，Pi 仍可能报告 aborted: false。
    const cancelled = nativeRetryCancellationRequested || event.aborted || ctx.signal?.aborted;
    resetNativeRetryCancellation();
    // A fallback selected by this same handler belongs to the next logical run;
    // duplicate settlement delivery for the old run must not settle it early.
    if (pendingRecoveryId) return;
    const activeRun = active;
    if (!activeRun) return;
    active = undefined;

    const recoveryId = randomUUID();
    const observation: AgentEndObservation = cancelled
      ? {
          outcome: "cancelled",
          completedTools: [...(finalObservation?.completedTools ?? completedTools)],
          unknownEffect: finalObservation?.unknownEffect ?? startedTools.size > 0,
        }
      : finalObservation && observedGeneration === activeRun.generation
        ? finalObservation
        : {
            outcome: "failed",
            failure: "Agent settled without a final agent_end observation",
            failureKind: "non-retryable",
            completedTools: [...completedTools],
            unknownEffect: startedTools.size > 0,
          };
    const fence = buildReplayFence({
      completedTools: observation.completedTools,
      unknownEffect: observation.unknownEffect,
    });
    const baseSnapshot = {
      protocolVersion: RECOVERY_PROTOCOL_VERSION,
      recoveryId,
      model: activeRun.model,
      ...(observation.failure ? { failure: observation.failure } : {}),
      replayFence: fence,
    };

    const restoreImageModel = async (): Promise<void> => {
      if (!activeRun.imageTriggered || !activeRun.originalModel) return;
      const original = availableModels(ctx).get(activeRun.originalModel);
      if (!original) return;
      const restored = await guardedSetModel(original);
      if (restored) ctx.ui.notify(`Restored text-only model ${activeRun.originalModel} after image analysis.`, "info");
    };

    if (observation.outcome === "cancelled") {
      if (!activeRun.failureRecorded) breaker.releaseCandidate(activeRun.acquisition);
      activeRun.failureRecorded = true;
      publish({ ...baseSnapshot, outcome: "cancelled" }, observation.failureKind);
      await restoreImageModel();
      return;
    }

    if (observation.outcome === "success") {
      if (!activeRun.failureRecorded) {
        if (activeRun.used) breaker.recordSuccess(activeRun.acquisition);
        else breaker.releaseCandidate(activeRun.acquisition);
      }
      activeRun.failureRecorded = true;
      publish({ ...baseSnapshot, outcome: "success" }, observation.failureKind);
      await restoreImageModel();
      return;
    }

    // Authentication, invalid-model, context, and other terminal failures do
    // not poison provider health and never initiate a fresh logical replay.
    // Image-triggered runs settle independently of the failover switch.
    // `auth` is terminal here even though the teammate candidate sweep treats
    // it as fallback-eligible: a broken credential will not heal by replaying
    // the same logical run, so it must not trigger a fresh replay.
    if (
      (!config.enabled && !activeRun.imageTriggered)
      || observation.failureKind === "non-retryable"
      || observation.failureKind === "auth"
    ) {
      if (!activeRun.failureRecorded) breaker.releaseCandidate(activeRun.acquisition);
      activeRun.failureRecorded = true;
      publish({ ...baseSnapshot, outcome: "failed" }, observation.failureKind);
      await restoreImageModel();
      return;
    }

    // Native retries are now exhausted. Charge this candidate once, and only
    // now, before considering one fallback logical run.
    if (!activeRun.failureRecorded) breaker.recordRetryableFailure(activeRun.acquisition);
    activeRun.failureRecorded = true;

    // The configured failover policy allows a fresh fallback replay even when
    // the failed attempt observed tool activity. Keep the replay fence in the
    // settlement and intent for diagnostics, but do not suppress recovery.
    // Each settled failure permanently retires its model; the remaining chain
    // is scanned in configured order and re-ranked by health each round.
    const exhausted = [...activeRun.exhausted, activeRun.model];
    const remaining = activeRun.chain.filter((candidate) => !exhausted.includes(candidate));
    const fallback = await selectCandidate(ctx, remaining, 0);
    if (!fallback) {
      publish({ ...baseSnapshot, outcome: "failed" }, observation.failureKind);
      ctx.ui.notify(
        `Model ${activeRun.model} exhausted its retries and no further fallback is available.`,
        "warning",
      );
      await restoreImageModel();
      return;
    }
    fallback.exhausted = exhausted;
    // Preserve image-switch provenance so the terminal settlement restores the
    // original text-only model even when the first multimodal candidate failed.
    if (activeRun.imageTriggered) {
      fallback.imageTriggered = true;
      fallback.originalModel = activeRun.originalModel;
    }

    const intent: RecoveryFallbackModelIntent = {
      intentId: `${recoveryId}:fallback`,
      kind: "fallback_model",
      fromModel: activeRun.model,
      toModel: fallback.model,
      mode: fence.blocked ? "force_restart" : "restart",
      replayFence: fence,
    };
    active = fallback;
    pendingRecoveryId = recoveryId;
    publish({ ...baseSnapshot, outcome: "fallback-scheduled", fallbackModel: fallback.model }, observation.failureKind);
    setTimeout(() => {
      if (pendingRecoveryId !== recoveryId
        || active !== fallback
        || active.acquisition !== fallback.acquisition
        || fallback.failureRecorded) return;
      // triggerTurn starts a hidden custom turn. Pi 1.2.0 emits a custom
      // before_agent_start hook; older hosts skip it, so prepare the fallback
      // evidence here as well. Keep pendingRecoveryId until turn_start completes
      // ownership transfer and allows the fallback's settlement to arbitrate.
      fallback.used = false;
      fallback.lastError = undefined;
      fallback.lastHttpStatus = undefined;
      resetRunEvidence();
      try {
        pi.sendMessage({
          customType: FAILOVER_RECOVERY_MARKER,
          content: recoveryPrompt(recoveryId),
          display: false,
          details: { protocolVersion: RECOVERY_PROTOCOL_VERSION, recoveryId, intent },
        }, { triggerTurn: true });
        ctx.ui.notify(`Model ${activeRun.model} exhausted its retries; starting one fallback run with ${fallback.model}.`, "warning");
      } catch (error) {
        if (!fallback.failureRecorded) breaker.releaseCandidate(fallback.acquisition);
        fallback.failureRecorded = true;
        if (active === fallback) active = undefined;
        if (pendingRecoveryId === recoveryId) pendingRecoveryId = undefined;
        const failedSnapshot = publish({
          ...baseSnapshot,
          outcome: "failed",
          failure: `Fallback handoff failed: ${error instanceof Error ? error.message : String(error)}`,
        }, observation.failureKind);
        pi.events?.emit?.(FAILOVER_TERMINAL_EVENT, failedSnapshot);
        ctx.ui.notify(`Model fallback could not start on ${fallback.model}.`, "warning");
      }
    }, 0);
  });

  pi.on("session_shutdown", () => {
    retryCancellationInputDisposer?.();
    retryCancellationInputDisposer = undefined;
    resetNativeRetryCancellation();
    if (active && !active.failureRecorded) breaker.releaseCandidate(active.acquisition);
    active = undefined;
    pendingRecoveryId = undefined;
    resetRunEvidence();
    settlementArbitration = undefined;
  });
}
