import { SchedulerCore, type SchedulerCoreOptions } from "pi-maestro-teammate/v1/scheduler";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { sanitizeCardText, toolCallLine, toolResultCard } from "pi-cockpit/src/quiet-tools.ts";
import type { FlowToolResult } from "./tool-result.ts";
import { Type } from "typebox";
import { constants as bufferConstants } from "node:buffer";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { nodeExecutable } from "./node-executable.ts";
import { getShellConfig, prepareShellCommand, type ShellConfig } from "./shell-command.ts";

const MIN_INTERVAL_MS = 1_000;
const MAX_INTERVAL_MS = 24 * 60 * 60_000;
const DEFAULT_MAX_RUNS = 10;
const MAX_RUNS = 1_000;
const DEFAULT_SHELL_TIMEOUT_MS = 10 * 60_000;
const MAX_SHELL_TIMEOUT_MS = 60 * 60_000;
const MAX_LOOPS = 32;
const OUTPUT_LIMIT = 1_000;

const LOOP_BASE_DIR = path.join(os.tmpdir(), "pi-loops");
const REGISTRY_PATH = path.join(LOOP_BASE_DIR, "registry.json");

function loopLogDir(loopId: string): string {
  return path.join(LOOP_BASE_DIR, loopId);
}

interface RegistryEntry {
  id: string;
  task: string;
  intervalMs: number;
  maxRuns: number;
  runCount: number;
  cwd: string;
  pid: number;
  startedAt: number;
}

function readRegistry(): RegistryEntry[] {
  try {
    return JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8")) as RegistryEntry[];
  } catch {
    return [];
  }
}

function writeRegistry(entries: RegistryEntry[]): void {
  fs.mkdirSync(LOOP_BASE_DIR, { recursive: true });
  const tmp = `${REGISTRY_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2));
  fs.renameSync(tmp, REGISTRY_PATH);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export const LOOP_UPDATE_EVENT = "loop:update";
export const LOOP_QUERY_EVENT = "loop:query";

export type LoopKind = "prompt" | "shell";
export type LoopStatus = "scheduled" | "running" | "completed" | "failed" | "cancelled";
export type LoopTerminalOutcome = "failed" | "completed";

// Stable glyph + text per state (ui-conventions-004): color only enhances.
const STATUS_GLYPH: Record<LoopStatus, string> = {
  scheduled: "○",
  running: "●",
  completed: "✓",
  failed: "✗",
  cancelled: "⊘",
};

export interface LoopRunResult {
  ok: boolean;
  summary: string;
}

export interface LoopJobSnapshot {
  id: string;
  kind: LoopKind;
  task: string;
  intervalMs: number;
  maxRuns: number;
  runCount: number;
  status: LoopStatus;
  createdAt: number;
  nextRunAt?: number;
  lastRunAt?: number;
  lastResult?: string;
  cwd?: string;
  timeoutMs?: number;
  logDir?: string;
}

type LoopJob = LoopJobSnapshot;

export interface CreateLoopInput {
  kind: LoopKind;
  task: string;
  intervalMs: number;
  maxRuns?: number;
  cwd?: string;
  timeoutMs?: number;
}

export interface LoopSchedulerOptions {
  execute(job: LoopJobSnapshot): Promise<LoopRunResult>;
  now?: () => number;
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  /** Called after every state change (create, cancel, run completion). */
  onUpdate?: (jobs: LoopJobSnapshot[]) => void;
  /** Called once when a loop reaches a terminal outcome (failed or completed). */
  onTerminal?: (job: LoopJobSnapshot, outcome: LoopTerminalOutcome) => void;
}

export class LoopScheduler {
  private readonly jobs = new Map<string, LoopJob>();
  private readonly executeJob: LoopSchedulerOptions["execute"];
  private readonly now: () => number;
  private core: SchedulerCore;
  private readonly coreOptions: SchedulerCoreOptions;
  private readonly onUpdate?: LoopSchedulerOptions["onUpdate"];
  private readonly onTerminal?: LoopSchedulerOptions["onTerminal"];
  private counter = 0;

  constructor(options: LoopSchedulerOptions) {
    this.executeJob = options.execute;
    this.now = options.now ?? Date.now;
    this.coreOptions = {
      now: this.now,
      setTimer: options.setTimer,
      clearTimer: options.clearTimer,
    };
    this.core = new SchedulerCore(this.coreOptions);
    this.onUpdate = options.onUpdate;
    this.onTerminal = options.onTerminal;
  }

  create(input: CreateLoopInput): LoopJobSnapshot {
    if (!input.task.trim()) throw new Error("task is required.");
    if (!Number.isInteger(input.intervalMs) || input.intervalMs < MIN_INTERVAL_MS || input.intervalMs > MAX_INTERVAL_MS) {
      throw new Error(`intervalMs must be an integer between ${MIN_INTERVAL_MS} and ${MAX_INTERVAL_MS}.`);
    }
    const maxRuns = input.maxRuns ?? DEFAULT_MAX_RUNS;
    if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > MAX_RUNS) {
      throw new Error(`maxRuns must be an integer between 1 and ${MAX_RUNS}.`);
    }
    const timeoutMs = input.kind === "shell" ? (input.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS) : undefined;
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_SHELL_TIMEOUT_MS)) {
      throw new Error(`timeoutMs must be an integer between 1000 and ${MAX_SHELL_TIMEOUT_MS}.`);
    }
    const activeCount = [...this.jobs.values()].filter((job) => job.status === "scheduled" || job.status === "running").length;
    if (activeCount >= MAX_LOOPS) throw new Error(`At most ${MAX_LOOPS} loops may be active.`);

    const createdAt = this.now();
    const job: LoopJob = {
      id: `loop-${(++this.counter).toString(36)}-${createdAt.toString(36)}`,
      kind: input.kind,
      task: input.task.trim(),
      intervalMs: input.intervalMs,
      maxRuns,
      runCount: 0,
      status: "scheduled",
      createdAt,
      cwd: input.cwd,
      timeoutMs,
      logDir: input.kind === "shell" ? loopLogDir(`loop-${this.counter.toString(36)}-${createdAt.toString(36)}`) : undefined,
    };
    this.jobs.set(job.id, job);
    try {
      this.schedule(job);
    } catch (error) {
      this.jobs.delete(job.id);
      throw error;
    }
    this.emitUpdate();
    return this.snapshot(job);
  }

  list(): LoopJobSnapshot[] {
    return [...this.jobs.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((job) => this.snapshot(job));
  }

  cancel(id: string): LoopJobSnapshot | undefined {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    this.core.cancel(id);
    if (job.status === "scheduled" || job.status === "running") {
      job.status = "cancelled";
      job.nextRunAt = undefined;
    }
    this.emitUpdate();
    return this.snapshot(job);
  }

  /**
   * Restore a job from a persisted snapshot, preserving runCount and id.
   * The job is rescheduled immediately if it has remaining runs.
   */
  restore(snapshot: LoopJobSnapshot): LoopJobSnapshot {
    if (snapshot.runCount >= snapshot.maxRuns) return snapshot;
    if (snapshot.status === "cancelled" || snapshot.status === "failed") return snapshot;
    const job: LoopJob = {
      id: snapshot.id,
      kind: snapshot.kind,
      task: snapshot.task,
      intervalMs: snapshot.intervalMs,
      maxRuns: snapshot.maxRuns,
      runCount: snapshot.runCount,
      status: "scheduled",
      createdAt: snapshot.createdAt,
      lastRunAt: snapshot.lastRunAt,
      lastResult: snapshot.lastResult,
      cwd: snapshot.cwd,
      timeoutMs: snapshot.timeoutMs,
      logDir: snapshot.kind === "shell" ? loopLogDir(snapshot.id) : undefined,
    };
    this.jobs.set(job.id, job);
    try {
      this.schedule(job);
    } catch (error) {
      this.jobs.delete(job.id);
      throw error;
    }
    this.emitUpdate();
    return this.snapshot(job);
  }

  /** Clear all timers but keep jobs in the map (for reload teardown). */
  pause(): void {
    this.core.pause();
    for (const job of this.jobs.values()) job.nextRunAt = undefined;
  }

  resume(): void {
    this.core.resume();
    for (const job of this.jobs.values()) {
      if (job.status === "scheduled") job.nextRunAt = this.now() + job.intervalMs;
    }
    this.emitUpdate();
  }

  /** Re-arm this reusable service after a session replacement shutdown. */
  reset(): void {
    if (!this.core.isShutdown) return;
    this.core = new SchedulerCore(this.coreOptions);
  }

  shutdown(): void {
    this.core.shutdown();
    for (const job of this.jobs.values()) {
      job.status = "cancelled";
      job.nextRunAt = undefined;
    }
    this.jobs.clear();
  }

  private schedule(job: LoopJob): void {
    if (job.status === "cancelled" || job.runCount >= job.maxRuns) return;
    job.status = "scheduled";
    job.nextRunAt = this.now() + job.intervalMs;
    this.core.schedule({
      id: job.id,
      intervalMs: job.intervalMs,
      run: ({ signal }) => this.run(job, signal),
    });
  }

  private async run(job: LoopJob, signal: AbortSignal): Promise<void> {
    if (signal.aborted || this.isCancelled(job) || this.jobs.get(job.id) !== job) return;
    job.status = "running";
    job.nextRunAt = undefined;
    job.lastRunAt = this.now();

    let result: LoopRunResult;
    try {
      result = await this.executeJob(this.snapshot(job));
    } catch (error) {
      result = { ok: false, summary: error instanceof Error ? error.message : String(error) };
    }

    if (signal.aborted || this.isCancelled(job) || this.jobs.get(job.id) !== job) return;
    job.runCount++;
    job.lastResult = result.summary.slice(0, OUTPUT_LIMIT);
    if (!result.ok) {
      job.status = "failed";
      this.core.cancel(job.id);
      this.emitUpdate();
      this.onTerminal?.(this.snapshot(job), "failed");
      return;
    }
    if (job.runCount >= job.maxRuns) {
      job.status = "completed";
      this.core.cancel(job.id);
      this.emitUpdate();
      this.onTerminal?.(this.snapshot(job), "completed");
      return;
    }
    job.status = "scheduled";
    job.nextRunAt = this.now() + job.intervalMs;
    this.emitUpdate();
  }

  private isCancelled(job: LoopJob): boolean {
    return job.status === "cancelled";
  }

  private emitUpdate(): void {
    this.onUpdate?.(this.list());
  }

  private snapshot(job: LoopJob): LoopJobSnapshot {
    return { ...job };
  }
}

export const LoopParams = Type.Object({
  action: Type.Union([Type.Literal("create"), Type.Literal("list"), Type.Literal("cancel")]),
  kind: Type.Optional(Type.Union([Type.Literal("prompt"), Type.Literal("shell")], { description: "Loop execution kind; required for create." })),
  task: Type.Optional(Type.String({ minLength: 1, description: "Prompt text or shell command; required for create." })),
  intervalMs: Type.Optional(Type.Integer({ minimum: MIN_INTERVAL_MS, maximum: MAX_INTERVAL_MS, description: "Fixed delay in milliseconds; required for create. For routine project supervision prefer 300000 (5 minutes), not 60000, unless the user specifies a cadence or a concrete latency requirement needs faster checks. Prompt delay is between enqueues, not completed agent turns." })),
  maxRuns: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_RUNS, default: DEFAULT_MAX_RUNS })),
  loopId: Type.Optional(Type.String({ minLength: 1, description: "Loop ID; required for cancel." })),
  cwd: Type.Optional(Type.String({ description: "Working directory for shell loops." })),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1_000, maximum: MAX_SHELL_TIMEOUT_MS, default: DEFAULT_SHELL_TIMEOUT_MS, description: "Per-run timeout for shell loops in milliseconds." })),
}, {
  additionalProperties: false,
  allOf: [
    {
      if: { properties: { action: { const: "create" } }, required: ["action"] },
      then: { required: ["kind", "task", "intervalMs"] },
    },
    {
      if: { properties: { action: { const: "cancel" } }, required: ["action"] },
      then: { required: ["loopId"] },
    },
  ],
});

export interface LoopParamsInput {
  action: "create" | "list" | "cancel";
  kind?: LoopKind;
  task?: string;
  intervalMs?: number;
  maxRuns?: number;
  loopId?: string;
  cwd?: string;
  timeoutMs?: number;
}

function formatDuration(intervalMs: number): string {
  if (intervalMs % 3_600_000 === 0) return `${intervalMs / 3_600_000}h`;
  if (intervalMs % 60_000 === 0) return `${intervalMs / 60_000}m`;
  if (intervalMs % 1_000 === 0) return `${intervalMs / 1_000}s`;
  return `${intervalMs}ms`;
}

function truncateText(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function formatRelative(at: number, now: number): string {
  const delta = now - at;
  const abs = Math.abs(delta);
  const value = abs >= 86_400_000 ? `${Math.round(abs / 86_400_000)}d`
    : abs >= 3_600_000 ? `${Math.round(abs / 3_600_000)}h`
    : abs >= 60_000 ? `${Math.round(abs / 60_000)}m`
    : `${Math.max(1, Math.round(abs / 1_000))}s`;
  return delta >= 0 ? `${value} ago` : `in ${value}`;
}

/** Render one job as a single human-readable status line. Exported for tests. */
export function formatJob(job: LoopJobSnapshot, now: number = Date.now()): string {
  const parts = [
    `${STATUS_GLYPH[job.status]} ${job.id}`,
    job.status,
    job.kind,
    `every=${formatDuration(job.intervalMs)}`,
    `runs=${job.runCount}/${job.maxRuns}`,
    `"${truncateText(job.task, 40)}"`,
  ];
  if (job.nextRunAt !== undefined) parts.push(`next ${formatRelative(job.nextRunAt, now)}`);
  if (job.lastRunAt !== undefined) parts.push(`last ${formatRelative(job.lastRunAt, now)}`);
  const result = job.lastResult ? ` result=${truncateText(job.lastResult, 120)}` : "";
  const log = job.logDir ? ` log=${job.logDir}` : "";
  return `${parts.join(" ")}${result}${log}`;
}

function formatJobCardRows(job: LoopJobSnapshot, now: number, expanded: boolean): string[] {
  const timing = [
    job.nextRunAt !== undefined ? `next ${formatRelative(job.nextRunAt, now)}` : "",
    job.lastRunAt !== undefined ? `last ${formatRelative(job.lastRunAt, now)}` : "",
  ].filter(Boolean).join(" · ");
  return [
    `${STATUS_GLYPH[job.status]} ${job.id} · ${job.status}`,
    `${job.kind} · every ${formatDuration(job.intervalMs)} · runs ${job.runCount}/${job.maxRuns}`,
    `task ${truncateText(job.task, expanded ? 240 : 80)}`,
    timing,
    job.lastResult ? `result ${truncateText(job.lastResult, expanded ? 400 : 120)}` : "",
    expanded && job.cwd ? `cwd ${job.cwd}` : "",
    expanded && job.logDir ? `log ${job.logDir}` : "",
  ].filter(Boolean);
}

/** Resolve a user-supplied loop id against known jobs: exact match, else unique prefix. */
export function resolveLoopId(requested: string, jobs: LoopJobSnapshot[]): { id: string } | { error: string } {
  const exact = jobs.find((j) => j.id === requested);
  if (exact) return { id: exact.id };
  const matches = jobs.filter((j) => j.id.startsWith(requested));
  if (matches.length === 1) return { id: matches[0].id };
  if (matches.length === 0) return { error: `Unknown loopId: ${requested}` };
  return { error: `Ambiguous loopId "${requested}" matches: ${matches.map((j) => j.id).join(", ")}` };
}

export function parseLoopDuration(value: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/i.exec(value.trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier = unit === "ms" ? 1 : unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000;
  const result = amount * multiplier;
  return Number.isInteger(result) ? result : undefined;
}

export function registerLoop(pi: ExtensionAPI): void {
  const shell = getShellConfig();
  const activeShells = new Map<string, ChildProcess>();

  const publishSnapshot = (jobs: LoopJobSnapshot[]): void => {
    pi.events.emit(LOOP_UPDATE_EVENT, { jobs });
  };

  const persistLoopState = (jobs: LoopJobSnapshot[]): void => {
    pi.appendEntry("loop-state", {
      loops: jobs.map((j) => ({
        id: j.id, kind: j.kind, task: j.task,
        intervalMs: j.intervalMs, maxRuns: j.maxRuns,
        runCount: j.runCount, status: j.status,
        createdAt: j.createdAt, cwd: j.cwd, timeoutMs: j.timeoutMs,
      })),
      updatedAt: Date.now(),
    });
  };

  const scheduler = new LoopScheduler({
    onUpdate(jobs) {
      publishSnapshot(jobs);
      persistLoopState(jobs);
    },
    onTerminal(job, outcome) {
      // Terminal states must stay visible (ui-conventions-007): announce
      // failure/completion instead of leaving them discoverable only via list.
      const headline = outcome === "failed"
        ? `Loop ${job.id} failed at run ${job.runCount}/${job.maxRuns}`
        : `Loop ${job.id} completed (${job.runCount}/${job.maxRuns} runs)`;
      const summary = job.lastResult ? truncateText(job.lastResult, 160) : undefined;
      pi.sendMessage({
        customType: "loop-event",
        content: summary ? `${headline}: ${summary}` : headline,
        display: true,
        details: { loopId: job.id, outcome, runCount: job.runCount, maxRuns: job.maxRuns },
      });
    },
    async execute(job) {
      if (job.kind === "prompt") {
        pi.sendMessage(
          {
            customType: "loop-tick",
            content: `[loop ${job.id}] tick ${job.runCount + 1}/${job.maxRuns}\n${job.task}`,
            display: true,
            details: { loopId: job.id, kind: job.kind, run: job.runCount + 1, maxRuns: job.maxRuns },
          },
          { triggerTurn: true },
        );
        return { ok: true, summary: "prompt queued" };
      }
      const child = spawnDetachedScheduler(shell, job, true);
      activeShells.set(job.id, child);
      try {
        return await new Promise<LoopRunResult>((resolve, reject) => {
          child.once("message", (result) => {
            if (result && typeof result === "object" && "ok" in result && typeof result.ok === "boolean"
              && "summary" in result && typeof result.summary === "string") {
              resolve({ ok: result.ok, summary: result.summary });
            } else reject(new Error("Invalid shell loop worker result."));
          });
          child.once("error", reject);
          child.once("disconnect", () => reject(new Error("Shell loop worker disconnected before reporting its result.")));
        });
      } finally {
        if (activeShells.get(job.id) === child) activeShells.delete(job.id);
        if (child.connected) child.disconnect();
      }
    },
  });

  pi.registerTool({
    name: "loop",
    label: "Loop",
    description:
      "Create, list, or cancel session-scoped recurring tasks. Create requires kind, task, and intervalMs (milliseconds); cancel requires loopId. Prefer 300000 (5 minutes) for routine project supervision unless the user requests another cadence. A loop enqueues a prompt or runs a shell command after each fixed delay, never overlaps shell runs, and stops after maxRuns; prompt ticks do not wait for the agent turn to finish. Prompt loops are cancelled on session shutdown; shell loops with remaining runs are detached and continue independently, and any still running are reported on startup.",
    promptSnippet: "Schedule bounded recurring prompt or shell tasks for the current session.",
    promptGuidelines: [
      "Use action=create only when the user explicitly asks for recurring or delayed work.",
      "Prefer prompt loops for recurring agent work and shell loops only for commands the user has authorized.",
      "Choose the interval from the user's requested cadence and expected task duration. For routine multi-minute project supervision use intervalMs=300000 (5 minutes); sub-minute or 1-minute checks need a concrete latency reason, not the scheduler's 1000ms minimum. Prompt ticks only enqueue work, so short intervals can accumulate while the agent is busy.",
      "For window completion use Monitor lifecycle subscriptions when available instead of a prompt polling loop; use a slow loop only as a bounded watchdog for stalls or deadlines. Keep each tick compact and inspect summaries/cursors first; unchanged state needs no repeated full transcript read, status ping, or user-facing broadcast.",
      "Set maxRuns from the bounded supervision horizon (for example 2 hours at 5 minutes is 24 runs). When replacing a loop to change cadence, cancel the old loop first and calculate runs from the remaining time; do not silently restart or extend the deadline.",
      "Loops default to 10 runs (maxRuns); use list to inspect and cancel to stop one early. Prompt loops are session-scoped; shell loops survive session shutdown.",
    ],
    parameters: LoopParams,
    async execute(_id, params: LoopParamsInput): Promise<FlowToolResult<{ jobs: LoopJobSnapshot[] }>> {
      try {
        if (params.action === "list") {
          const jobs = scheduler.list();
          return {
            content: [{ type: "text", text: jobs.length ? jobs.map((job) => formatJob(job)).join("\n") : "No loops." }],
            details: { jobs },
          };
        }
        if (params.action === "cancel") {
          if (!params.loopId) throw new Error("loopId is required for cancel.");
          const resolved = resolveLoopId(params.loopId, scheduler.list());
          if ("error" in resolved) throw new Error(resolved.error);
          const job = scheduler.cancel(resolved.id);
          if (!job) throw new Error(`Unknown loopId: ${params.loopId}`);
          return { content: [{ type: "text", text: `Cancelled ${job.id}.` }], details: { jobs: [job] } };
        }
        if (!params.kind || !params.task || params.intervalMs === undefined) {
          throw new Error("kind, task, and intervalMs are required for create.");
        }
        const job = scheduler.create({
          kind: params.kind,
          task: params.task,
          intervalMs: params.intervalMs,
          maxRuns: params.maxRuns,
          cwd: params.cwd,
          timeoutMs: params.timeoutMs,
        });
        return {
          content: [{ type: "text", text: `Created ${formatJob(job)}` }],
          details: { jobs: [job] },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { content: [{ type: "text", text: message }], isError: true, details: { jobs: [] } };
      }
    },
    renderShell: "self",
    renderCall(args, theme, context) {
      if (context?.isPartial === false) return new Text("", 0, 0);
      const action = String(args.action ?? "list");
      const detail = action === "create"
        ? `${action} ${String(args.kind ?? "?")}${typeof args.intervalMs === "number" ? ` · every ${formatDuration(args.intervalMs)}` : ""}`
        : action === "cancel"
          ? `${action} ${String(args.loopId ?? "?")}`
          : action;
      return toolCallLine(theme, "loop", detail);
    },
    renderResult(result, options, theme, context) {
      if (options.isPartial) return new Text("", 0, 0);
      const action = String(context.args.action ?? "list");
      const jobs = result.details?.jobs ?? [];
      const block = result.content.find((item) => item.type === "text");
      const text = block && "text" in block ? block.text : "";
      const isError = context.isError || (result as { isError?: boolean }).isError === true;
      const collapsedJobCount = jobs.length > 8 ? 7 : 8;
      const visibleJobs = options.expanded ? jobs : jobs.slice(0, collapsedJobCount);
      const now = Date.now();
      const groups = visibleJobs.map((job) => formatJobCardRows(job, now, options.expanded));
      if (visibleJobs.length < jobs.length) groups.push([`… ${jobs.length - visibleJobs.length} more loops · expand for details`]);
      if (groups.length === 0 && text) groups.push(text.split("\n"));
      const summary = isError
        ? (text.split("\n").find((line) => line.trim()) ?? "failed")
        : action === "list"
          ? `${jobs.length} loop${jobs.length === 1 ? "" : "s"}`
          : `${action === "create" ? "created" : "cancelled"} ${jobs[0]?.id ?? "loop"}`;
      return toolResultCard(theme, {
        name: "loop",
        ok: !isError,
        arg: action,
        summary,
        groups,
      });
    },
  });

  pi.registerCommand("loop", {
    description: "Recurring session task: /loop prompt|shell <interval> [--max=N] <task> | /loop list | /loop cancel [id] (bare cancel opens a picker)",
    async handler(args, ctx) {
      const tokens = args.trim().split(/\s+/).filter(Boolean);
      const action = tokens[0]?.toLowerCase();
      if (!action || action === "list") {
        const jobs = scheduler.list();
        ctx.ui.notify(jobs.length ? jobs.map((job) => formatJob(job)).join("\n") : "No loops.", "info");
        return;
      }
      if (action === "cancel") {
        const id = tokens[1];
        if (!id) {
          const active = scheduler.list().filter((j) => j.status === "scheduled" || j.status === "running");
          if (active.length === 0) {
            ctx.ui.notify("No active loops.", "info");
            return;
          }
          const labels = active.map((j) => formatJob(j));
          const picked = await ctx.ui.select("Cancel which loop?", labels);
          if (picked === undefined) return;
          const job = scheduler.cancel(active[labels.indexOf(picked)]?.id);
          if (!job) return;
          ctx.ui.notify(`Cancelled ${job.id}.`, "info");
          return;
        }
        const resolved = resolveLoopId(id, scheduler.list());
        if ("error" in resolved) {
          ctx.ui.notify(resolved.error, "warning");
          return;
        }
        const job = scheduler.cancel(resolved.id);
        if (!job) {
          ctx.ui.notify(`Unknown loopId: ${id}`, "warning");
          return;
        }
        ctx.ui.notify(`Cancelled ${job.id}.`, "info");
        return;
      }
      if (action !== "prompt" && action !== "shell") {
        ctx.ui.notify("Usage: /loop prompt|shell <interval> [--max=N] <task> | /loop list | /loop cancel <id>", "warning");
        return;
      }
      const intervalMs = parseLoopDuration(tokens[1] ?? "");
      let taskStart = 2;
      let maxRuns: number | undefined;
      const maxMatch = /^--max=(\d+)$/.exec(tokens[taskStart] ?? "");
      if (maxMatch) {
        maxRuns = Number(maxMatch[1]);
        taskStart++;
      }
      const task = tokens.slice(taskStart).join(" ");
      try {
        if (intervalMs === undefined) throw new Error("Interval must use ms, s, m, or h, for example 30s or 5m.");
        const job = scheduler.create({ kind: action, task, intervalMs, maxRuns });
        ctx.ui.notify(`Created ${formatJob(job)}`, "info");
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
      }
    },
  });

  // Cockpit can subscribe after this tool is registered, then request the
  // authoritative in-memory snapshot without importing Flow internals.
  pi.events.on(LOOP_QUERY_EVENT, () => publishSnapshot(scheduler.list()));

  pi.registerMessageRenderer("loop-tick", (msg, _opts, theme) => {
    const details = msg.details as { loopId?: string; run?: number; maxRuns?: number } | undefined;
    const label = details?.loopId ?? "loop";
    const progress = details?.run !== undefined && details?.maxRuns !== undefined
      ? ` ${details.run}/${details.maxRuns}`
      : "";
    const content = typeof msg.content === "string" ? msg.content.split("\n").slice(1).join(" ") : "";
    const summary = content.length > 80 ? `${content.slice(0, 77)}…` : content;
    return new Text(`${theme.fg("muted", "⟳")} ${theme.fg("dim", label)}${theme.fg("dim", progress)} ${summary}`, 0, 0);
  });

  pi.registerMessageRenderer("loop-event", (msg, options, theme) => {
    const details = msg.details as { loopId?: string; outcome?: string; runCount?: number; maxRuns?: number } | undefined;
    const failed = details?.outcome === "failed";
    const outcome = details?.outcome === "failed" || details?.outcome === "completed"
      ? details.outcome
      : sanitizeCardText(details?.outcome ?? (failed ? "failed" : "completed"), 40);
    const progress = details?.runCount !== undefined && details?.maxRuns !== undefined
      ? sanitizeCardText(`${details.runCount}/${details.maxRuns}`, 40)
      : "";
    const content = typeof msg.content === "string" ? sanitizeCardText(msg.content) : "";
    const summary = [
      sanitizeCardText(details?.loopId ?? "loop", 80),
      outcome,
      progress,
    ].filter(Boolean).join(" · ");
    return toolResultCard(theme, {
      name: "loop-event",
      ok: !failed,
      summary,
      groups: content ? [[content]] : [],
      maxBodyRows: options.expanded ? undefined : 8,
    });
  });

  // Restore persisted loops on session resume/reload; discover independent
  // shell loops on fresh startup.
  pi.on("session_start", (event, ctx) => {
    if (event.reason === "reload" && scheduler.list().length > 0) {
      scheduler.resume();
      return;
    }
    scheduler.reset();
    if (event.reason === "startup") {
      // Check for independent shell loops still running from a previous session.
      const entries = readRegistry().filter((e) => isPidAlive(e.pid));
      if (entries.length > 0) {
        const lines = entries.map((e) => `- ${e.id} (pid ${e.pid}): ${e.task} [${e.runCount}/${e.maxRuns}]`);
        ctx.ui.notify(`${entries.length} independent loop(s) still running:\n${lines.join("\n")}`, "info");
      }
      // Prune dead entries.
      const all = readRegistry();
      const alive = all.filter((e) => isPidAlive(e.pid));
      if (alive.length !== all.length) writeRegistry(alive);
      return;
    }
    if (event.reason !== "resume" && event.reason !== "reload") return;
    const entries = ctx.sessionManager.getEntries();
    let latest: { loops?: LoopJobSnapshot[] } | undefined;
    for (const entry of entries) {
      if (entry.type === "custom" && (entry as { customType?: string }).customType === "loop-state") {
        latest = (entry as { data?: { loops?: LoopJobSnapshot[] } }).data;
      }
    }
    if (!latest?.loops?.length) return;
    let restored = 0;
    for (const def of latest.loops) {
      if (def.runCount < def.maxRuns && def.status !== "cancelled" && def.status !== "failed") {
        scheduler.restore(def);
        restored++;
      }
    }
    if (restored > 0) {
      ctx.ui.notify(`Restored ${restored} loop(s) from previous session.`, "info");
    }
  });

  // Re-announce active loops after compaction so the agent retains awareness.
  pi.on("session_compact", () => {
    const active = scheduler.list().filter((j) => j.status === "scheduled" || j.status === "running");
    if (active.length === 0) return;
    const lines = active.map((j) => `- ${formatJob(j)}`);
    pi.sendMessage(
      {
        customType: "loop-active",
        content: `${active.length} loop(s) still active after compaction:\n${lines.join("\n")}`,
        display: true,
        details: { loops: active.map((j) => j.id) },
      },
      { deliverAs: "nextTurn" },
    );
  });

  pi.on("session_shutdown", async (event) => {
    const jobs = scheduler.list();
    const handedOff = new Set(event.reason === "quit" ? jobs.filter(
      (j) => j.kind === "shell" && j.runCount < j.maxRuns
        && (j.status === "scheduled" || j.status === "running"),
    ) : []);
    // Independent workers own these jobs even after their registry entries are removed.
    persistLoopState(jobs.filter((job) => !handedOff.has(job)));

    if (event.reason === "reload") {
      scheduler.pause();
      return;
    }
    scheduler.shutdown();
    if (handedOff.size === 0) return;

    await Promise.all([...handedOff].map(async (job) => {
      const active = activeShells.get(job.id);
      if (active) {
        // Transfer the current worker, not its stale pre-run snapshot. Flush only
        // the IPC message; the worker retains its timeout and logs through exit.
        await new Promise<void>((resolve, reject) => {
          active.send("detach", (error) => error ? reject(error) : resolve());
        });
        if (active.connected) active.disconnect();
      } else {
        const child = spawnDetachedScheduler(shell, job);
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
      }
    }));
  });
}

/**
 * With IPC, run one shell command on behalf of SchedulerCore. On quit the
 * same worker can own the remaining fixed-delay ticks, without restarting it.
 */
function spawnDetachedScheduler(shell: ShellConfig, job: LoopJobSnapshot, attached = false): ChildProcess {
  const { args, envKey, fromStdin } = prepareShellCommand(shell, job.task);
  const logDir = loopLogDir(job.id);
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const scriptPath = path.join(logDir, "scheduler.mjs");

  const script = `#!/usr/bin/env node
// Auto-generated detached loop scheduler for ${job.id}
import { execFile } from "node:child_process";
import { writeFileSync, readFileSync, renameSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { join } from "node:path";

const CONFIG = ${JSON.stringify({
    id: job.id,
    task: job.task,
    intervalMs: job.intervalMs,
    maxRuns: job.maxRuns,
    runCount: job.runCount,
    timeoutMs: job.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS,
    cwd: job.cwd || process.cwd(),
    shell: shell.shell,
    shellArgs: args,
    envKey,
    fromStdin,
    logDir,
    registryPath: REGISTRY_PATH,
  }, null, 2)};

const registryEntry = {
  id: CONFIG.id, task: CONFIG.task, intervalMs: CONFIG.intervalMs,
  maxRuns: CONFIG.maxRuns, runCount: CONFIG.runCount,
  cwd: CONFIG.cwd, pid: process.pid, startedAt: Date.now(),
};

function updateRegistry(entry, remove) {
  let entries = [];
  try { entries = JSON.parse(readFileSync(CONFIG.registryPath, "utf8")); } catch {}
  entries = entries.filter(e => e.id !== entry.id);
  if (!remove) entries.push(entry);
  const tmp = CONFIG.registryPath + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(entries, null, 2));
  renameSync(tmp, CONFIG.registryPath);
}

let run = CONFIG.runCount;
let running = false;
let detached = !process.connected;

function tick() {
  running = true;
  run++;
  registryEntry.runCount = run;
  let drainTimer;
  const child = execFile(CONFIG.shell, CONFIG.shellArgs, {
    cwd: CONFIG.cwd, timeout: CONFIG.timeoutMs, killSignal: "SIGKILL", windowsHide: true,
    maxBuffer: ${Math.min(256 * 1024 * 1024, bufferConstants.MAX_STRING_LENGTH)},
    env: CONFIG.envKey ? { ...process.env, [CONFIG.envKey]: CONFIG.task } : undefined,
  }, (error, stdout, stderr) => {
    clearTimeout(drainTimer);
    const code = !error ? 0 : typeof error.code === "number" ? error.code
      : error.signal ? 128 + (osConstants.signals[error.signal] ?? 0) : 1;
    const output = stdout + (stderr || (error && !error.signal && typeof error.code !== "number" ? error.message : ""));
    writeFileSync(
      join(CONFIG.logDir, "run-" + run + ".log"),
      new Date().toISOString() + " exit=" + code + "\\n" + output + "\\n",
    );
    running = false;
    if (detached) {
      updateRegistry(registryEntry, run >= CONFIG.maxRuns);
      if (run < CONFIG.maxRuns) setTimeout(tick, CONFIG.intervalMs);
    } else if (process.connected) {
      // A concurrent quit may close IPC just as the foreground result is ready.
      process.send({ ok: code === 0, summary: output.trim().slice(0, ${OUTPUT_LIMIT}) || "exit " + code }, (error) => {
        if (error && error.code !== "EPIPE" && error.code !== "ERR_IPC_CHANNEL_CLOSED") throw error;
      });
    }
  });
  // As with pi.exec, inherited output handles cannot keep a finished shell running.
  const drainAfterExit = () => {
    if (child.exitCode === null && child.signalCode === null) return;
    clearTimeout(drainTimer);
    drainTimer = setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
    }, 100);
  };
  child.once("exit", drainAfterExit);
  child.stdout.on("data", drainAfterExit);
  child.stderr.on("data", drainAfterExit);
  child.stdin.on("error", () => {});
  child.stdin.end(CONFIG.fromStdin ? CONFIG.task : undefined);
}

if (detached) {
  updateRegistry(registryEntry, false);
  setTimeout(tick, CONFIG.intervalMs);
} else {
  process.once("message", (message) => {
    if (message !== "detach") return;
    detached = true;
    if (running || run < CONFIG.maxRuns) updateRegistry(registryEntry, false);
    if (!running && run < CONFIG.maxRuns) setTimeout(tick, CONFIG.intervalMs);
  });
  tick();
}
`;

  fs.writeFileSync(scriptPath, script, { mode: 0o600 });

  const child = spawn(nodeExecutable(), [scriptPath], {
    detached: process.platform !== "win32",
    stdio: attached ? ["ignore", "ignore", "ignore", "ipc"] : "ignore",
    serialization: "json",
    windowsHide: true,
  });
  child.unref();
  return child;
}
