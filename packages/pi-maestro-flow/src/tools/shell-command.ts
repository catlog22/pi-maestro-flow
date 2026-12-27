import type { Writable } from "node:stream";
import * as piSdk from "@earendil-works/pi-coding-agent";

export interface ShellConfig {
  shell: string;
  args: string[];
  commandTransport?: "argv" | "env" | "stdin";
}

// A named import of the new constant would fail to load on older hosts.
const sdk: { getShellConfig(): ShellConfig; SHELL_COMMAND_ENV_VAR?: string } = piSdk;
const commandEnvVar = sdk.SHELL_COMMAND_ENV_VAR ?? "PI_BASH_COMMAND";
export const getShellConfig = sdk.getShellConfig;

export function prepareShellCommand(config: ShellConfig, command: string) {
  const transport = config.commandTransport ?? "argv";
  return {
    args: transport === "argv" ? [...config.args, command] : config.args,
    envKey: transport === "env" ? commandEnvVar : undefined,
    fromStdin: transport === "stdin",
  };
}

export function shellCommandEnv(envKey: string | undefined, command: string): NodeJS.ProcessEnv | undefined {
  return envKey ? { ...process.env, [envKey]: command } : undefined;
}

export function endShellStdin(stdin: Writable | null, input?: string): void {
  // The shell may exit before reading the pipe (including on a spawn failure).
  // As in the SDK, use the child's result rather than reporting a second EPIPE.
  stdin?.on("error", () => {});
  stdin?.end(input);
}
