import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  createEventBus,
  createExtensionRuntime,
  ExtensionRunner,
  getShellConfig,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  SHELL_COMMAND_ENV_VAR,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";

function setEnv(t: TestContext, key: string, value: string) {
  const previous = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

function getWindowsConfig(t: TestContext, bash: string, transport: "env" | "stdin") {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  assert.ok(platform);
  const launcher = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "bash.exe");
  const access = fs.accessSync;
  const mockAccess = t.mock.method(fs, "accessSync", (file: fs.PathLike, mode?: number) => {
    if (transport !== "stdin" || file !== launcher) access(file, mode);
  });
  syncBuiltinESMExports();
  Object.defineProperty(process, "platform", { value: "win32" });
  try {
    // Exercise the installed SDK's Windows branch. For legacy WSL only the
    // existence test and executable are substituted; Bash really reads -s.
    const config = getShellConfig(transport === "env" ? bash : launcher);
    assert.equal(config.commandTransport, transport);
    return { ...config, shell: bash };
  } finally {
    Object.defineProperty(process, "platform", platform);
    mockAccess.mock.restore();
    syncBuiltinESMExports();
  }
}

async function until<T>(read: () => T | undefined, label: string): Promise<T> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await delay(25);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

function createdLogDir(details: unknown): string {
  assert.ok(details && typeof details === "object" && "jobs" in details && Array.isArray(details.jobs));
  const [job]: unknown[] = details.jobs;
  assert.ok(job && typeof job === "object" && "logDir" in job && typeof job.logDir === "string");
  return job.logDir;
}

test("Flow shell tools honor SDK transport without exposing the command in extra argv or the host environment", async (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), "flow-shell-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const key of ["TMPDIR", "TMP", "TEMP"]) setEnv(t, key, root);
  const cwd = join(root, "work dir");
  fs.mkdirSync(cwd);
  fs.writeFileSync(join(cwd, "cwd-probe"), "");
  const bash = getShellConfig().shell;

  // Only the Flow transport helper sees this module. Omit the new named
  // export as on a legacy host; the actual extension runtime and shell are real.
  const helper = new URL("../src/tools/shell-command.ts", import.meta.url).href;
  const sdkShim = "data:text/javascript,export function getShellConfig() { return JSON.parse(process.env.FLOW_TEST_SHELL_CONFIG); }";
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@earendil-works/pi-coding-agent" && context.parentURL === helper) {
        return { shortCircuit: true, url: sdkShim };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { registerBashBg } = await import("../src/tools/bash-bg.ts");
  const { registerLoop } = await import("../src/tools/loop.ts");
  const sdkEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
  const { loadExtensionFromFactory } = await import(new URL("./core/extensions/loader.js", sdkEntry).href);
  const models = new ModelRegistry(await ModelRuntime.create({
    authPath: join(root, "auth.json"), modelsPath: null, refreshOnCreate: false,
  }));

  for (const transport of ["argv", "env", "stdin"] as const) {
    await t.test(transport, async (t) => {
      const config = transport === "argv" ? { shell: bash, args: ["-c"] } : getWindowsConfig(t, bash, transport);
      setEnv(t, "FLOW_TEST_SHELL_CONFIG", JSON.stringify(config));
      setEnv(t, SHELL_COMMAND_ENV_VAR, "unchanged parent value");
      const command = [
        `# flow-command-marker ${transport === "env" ? "x".repeat(9_000) : ""}`,
        'test "$#" -eq 0 || exit 90',
        'case "$0" in *flow-command-marker*) exit 91;; esac',
        "test -f cwd-probe || exit 92",
        transport === "env" ? `test -z "\${${SHELL_COMMAND_ENV_VAR}+x}" || exit 93` : ":",
        `printf '%s\\n' 'transport-ok "quoted" $literal'`,
      ].join("\n");
      const expected = /transport-ok "quoted" \$literal/;
      const failedCommand = `${command}\nprintf '%s\\n' expected-stderr >&2\nexit 7`;
      const messages: Array<{ type: string; text: string; triggerTurn?: boolean }> = [];
      const errors: unknown[] = [];
      const runtime = createExtensionRuntime();
      runtime.appendEntry = () => {};
      runtime.sendMessage = (message, options) => messages.push({
        type: message.customType,
        text: typeof message.content === "string" ? message.content : "",
        triggerTurn: options?.triggerTurn,
      });
      const extension = await loadExtensionFromFactory((pi: ExtensionAPI) => {
        registerBashBg(pi);
        registerLoop(pi);
      }, root, createEventBus(), runtime);
      const runner = new ExtensionRunner([extension], runtime, root, SessionManager.inMemory(root), models);
      runner.onError((error) => errors.push(error));
      t.after(async () => {
        await runner.emit({ type: "session_shutdown", reason: "new" });
        assert.deepEqual(errors, []);
      });
      const bashBg = runner.getToolDefinition("bash_bg");
      const loop = runner.getToolDefinition("loop");
      assert.ok(bashBg && loop);
      const ctx = runner.createToolContext("transport-test", undefined);

      const inline = await bashBg.execute("inline", { action: "run", command, cwd }, undefined, undefined, ctx);
      assert.match(inline.content[0]?.type === "text" ? inline.content[0].text : "", /transport-ok.*\n\(exit 0\)/);
      assert.equal(messages.length, 0);
      await bashBg.execute("background", { action: "start", command: failedCommand, cwd }, undefined, undefined, ctx);
      const completion = await until(() => messages.find((m) => m.type === "bash-bg-complete"), "background completion");
      assert.equal(completion.triggerTurn, true);
      assert.match(completion.text, /failed \(exit 7\)/);
      assert.match(completion.text.split("output (tail):\n").at(-1) ?? "", expected);

      const create = { action: "create", kind: "shell", cwd, intervalMs: 1_000, maxRuns: 1 };
      const foreground = await loop.execute("foreground", { ...create, task: failedCommand }, undefined, undefined, ctx);
      const event = await until(() => messages.find((m) => m.type === "loop-event"), "loop completion");
      assert.match(event.text, /failed.*transport-ok.*expected-stderr/);
      assert.equal(event.triggerTurn, undefined);
      const foregroundLog = fs.readFileSync(join(createdLogDir(foreground.details), "run-1.log"), "utf8");
      assert.match(foregroundLog, /exit=7/);
      assert.match(foregroundLog, expected);

      const detached = await loop.execute("detached", { ...create, task: failedCommand, maxRuns: 2 }, undefined, undefined, ctx);
      const logDir = createdLogDir(detached.details);
      await runner.emit({ type: "session_shutdown", reason: "quit" });
      const registry = join(root, "pi-loops", "registry.json");
      await until(() => fs.existsSync(join(logDir, "run-2.log")) && fs.readFileSync(registry, "utf8") === "[]" ? true : undefined, "detached scheduler to finish");
      for (const run of [1, 2]) {
        const log = fs.readFileSync(join(logDir, `run-${run}.log`), "utf8");
        assert.match(log, /exit=7/);
        assert.match(log, expected);
        assert.match(log, /expected-stderr/);
      }
      assert.doesNotMatch(fs.readFileSync(join(logDir, "scheduler.mjs"), "utf8"), /unchanged parent value/);
      assert.equal(messages.filter((m) => m.type === "bash-bg-complete").length, 1);
      assert.equal(messages.filter((m) => m.type === "loop-event").length, 1);
      assert.equal(process.env[SHELL_COMMAND_ENV_VAR], "unchanged parent value");
    });
  }
});

test("Flow loop quit transfers the active run once, honors detached timeouts and logs, and does not replay on resume", async (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), "flow-loop-handoff-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sdkEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
  const activeTask = [
    "printf '%s\\n' start >> invocations",
    "if [ ! -f first-started ]; then",
    "  : > first-started",
    "  while [ -f first-started ] && [ ! -f release-first ]; do sleep 0.05; done",
    "fi",
    "printf '%s\\n' handoff-stdout",
    "printf '%s\\n' handoff-stderr >&2",
  ].join("\n");
  const timedTask = [
    "trap '' TERM",
    "printf '%s\\n' timeout-stdout",
    "printf '%s\\n' timeout-stderr >&2",
    "sleep 3; printf '%s\\n' finished-unexpectedly",
  ].join("\n");
  const host = `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import { join } from "node:path";
    import { setTimeout as delay } from "node:timers/promises";
    import { createEventBus, createExtensionRuntime, ExtensionRunner, ModelRegistry, ModelRuntime, SessionManager } from ${JSON.stringify(sdkEntry)};
    import { loadExtensionFromFactory } from ${JSON.stringify(new URL("./core/extensions/loader.js", sdkEntry).href)};
    import { registerLoop } from ${JSON.stringify(new URL("../src/tools/loop.ts", import.meta.url).href)};

    const [mode, root] = process.argv.slice(1);
    const statePath = join(root, "session-entries.json");
    const session = SessionManager.inMemory(root, undefined, mode === "resume"
      ? JSON.parse(fs.readFileSync(statePath, "utf8")) : undefined);
    const runtime = createExtensionRuntime();
    runtime.appendEntry = (type, data) => session.appendCustomEntry(type, data);
    runtime.sendMessage = () => {};
    const extension = await loadExtensionFromFactory(registerLoop, root, createEventBus(), runtime);
    const modelRegistry = new ModelRegistry(await ModelRuntime.create({
      authPath: join(root, "auth.json"), modelsPath: null, refreshOnCreate: false,
    }));
    const runner = new ExtensionRunner([extension], runtime, root, session, modelRegistry);
    const errors = [];
    runner.onError((error) => errors.push(error));
    const loop = runner.getToolDefinition("loop");
    const context = runner.createToolContext("handoff-test", undefined);
    const callLoop = async (params) => {
      const result = await loop.execute("handoff", params, undefined, undefined, context);
      assert.notEqual(result.isError, true, JSON.stringify(result));
      return result.details.jobs;
    };
    let output;
    if (mode === "start") {
      const create = { action: "create", kind: "shell", cwd: root, intervalMs: 1000 };
      const [active] = await callLoop({ ...create, maxRuns: 2, timeoutMs: 10000, task: ${JSON.stringify(activeTask)} });
      while (!fs.existsSync(join(root, "first-started"))) await delay(25);
      // This job has not ticked yet when we hand it off.
      const [timed] = await callLoop({ ...create, maxRuns: 1, timeoutMs: 1000, task: ${JSON.stringify(timedTask)} });
      await callLoop({ action: "create", kind: "prompt", task: "resume me", intervalMs: 60000 });
      await runner.emit({ type: "session_shutdown", reason: "quit" });
      fs.writeFileSync(statePath, JSON.stringify(session.getEntries()));
      output = { active: active.logDir, timed: timed.logDir };
    } else {
      await runner.emit({ type: "session_start", reason: "resume" });
      output = (await callLoop({ action: "list" })).map((job) => job.kind);
      await runner.emit({ type: "session_shutdown", reason: "new" });
    }
    assert.deepEqual(errors, []);
    process.stdout.write(JSON.stringify(output), () => process.exit(0));
  `;
  const runHost = async (mode: "start" | "resume") => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--experimental-transform-types", "--input-type=module", "--eval", host, mode, root,
    ], {
      env: { ...process.env, TMPDIR: root, TMP: root, TEMP: root },
      // The original shell is waiting on the test, so quit cannot await it.
      timeout: 6_000,
    });
    return JSON.parse(stdout);
  };

  const logDirs: { active: string; timed: string } = await runHost("start");
  assert.deepEqual(await runHost("resume"), ["prompt"], "only the prompt is restored during handoff");
  const timedLog = await until(() => {
    const file = join(logDirs.timed, "run-1.log");
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
  }, "timed-out detached run");
  assert.match(timedLog, /exit=[1-9]\d*/);
  assert.match(timedLog, /timeout-stdout/);
  assert.match(timedLog, /timeout-stderr/);
  assert.doesNotMatch(timedLog, /finished-unexpectedly/);

  const invocations = join(root, "invocations");
  assert.equal(fs.readFileSync(invocations, "utf8"), "start\n", "the next run waits for the active run");
  fs.writeFileSync(join(root, "release-first"), "");
  const registry = join(root, "pi-loops", "registry.json");
  await until(() => fs.existsSync(join(logDirs.active, "run-2.log"))
    && fs.readFileSync(registry, "utf8") === "[]" ? true : undefined, "handed-off scheduler to finish");
  for (const run of [1, 2]) {
    const log = fs.readFileSync(join(logDirs.active, `run-${run}.log`), "utf8");
    assert.match(log, /exit=0/);
    assert.match(log, /handoff-stdout/);
    assert.match(log, /handoff-stderr/);
  }
  const [restored] = await Promise.all([runHost("resume"), delay(1_100)]);
  assert.deepEqual(restored, ["prompt"], "completed handoffs are not restored either");
  assert.equal(fs.readFileSync(invocations, "utf8"), "start\nstart\n", "the in-flight attempt consumes one run");
});
