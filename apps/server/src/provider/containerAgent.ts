/**
 * Launching an agent CLI inside a Docker project's container. Paths are shared, so only the
 * environment, the way back to the server's loopback, and the end of the process differ.
 */
import {
  containerExecCommand,
  containerKillCommand,
  containerLoopbackUrl,
  type ContainerExecTarget,
} from "@t3tools/provider-core/server/ContainerExec";
import * as Effect from "effect/Effect";

import type * as ProcessRunner from "../processRunner.ts";

// Host-only meaning: the container has its own, and the target supplies home and login folders.
const HOST_ONLY_NAMES = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "PWD",
  "OLDPWD",
  "TMPDIR",
  "TMP",
  "TEMP",
  "NODE_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
  "SSH_AUTH_SOCK",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_SECURESTORAGE_CONFIG_DIR",
  "CODEX_HOME",
]);
const HOST_ONLY_PREFIXES = ["XDG_", "DYLD_", "LD_", "__CF"];
const T3CODE_PREFIX = "T3CODE_";
const PROXY_NAMES = new Set(["http_proxy", "https_proxy", "no_proxy", "all_proxy"]);

/**
 * What an agent in the container gets from the environment T3 Code built for it on the host:
 * every variable the adapter or the provider instance set (it differs from the host's), plus
 * the host's own variables under the agent's prefixes and the proxy settings. Loopback URLs are
 * rewritten to reach the host.
 */
export function containerAgentEnvironment(input: {
  readonly target: ContainerExecTarget;
  readonly environment: NodeJS.ProcessEnv;
  readonly hostEnvironment: NodeJS.ProcessEnv;
  /** Prefixes of the host variables this agent reads, such as `ANTHROPIC_`. */
  readonly agentPrefixes: ReadonlyArray<string>;
}): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.environment)) {
    if (value === undefined) continue;
    if (HOST_ONLY_NAMES.has(name) || HOST_ONLY_PREFIXES.some((prefix) => name.startsWith(prefix)))
      continue;
    // The server's own settings, such as T3CODE_DEV_AUTH_TOKEN, an admin credential for its API.
    if (name.startsWith(T3CODE_PREFIX) && input.hostEnvironment[name] === value) continue;
    const passes =
      input.hostEnvironment[name] !== value ||
      input.agentPrefixes.some((prefix) => name.startsWith(prefix)) ||
      PROXY_NAMES.has(name.toLowerCase());
    if (passes) result[name] = containerLoopbackUrl(input.target, value);
  }
  return result;
}

/**
 * The `docker exec` that runs an agent speaking over stdio. Its variables go through the Docker
 * CLI's environment, so tokens never show in the host's process list; `env` is that environment.
 */
export function containerAgentCommand(input: {
  readonly target: ContainerExecTarget;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string | undefined;
  readonly environment: Record<string, string>;
  readonly hostEnvironment: NodeJS.ProcessEnv;
  readonly execId: string;
}): { readonly command: string; readonly args: Array<string>; readonly env: NodeJS.ProcessEnv } {
  const exec = containerExecCommand(input.target, {
    command: input.command,
    args: input.args,
    cwd: input.cwd,
    secretEnv: input.environment,
    interactive: true,
    execId: input.execId,
  });
  return {
    command: exec.command,
    args: [...exec.args],
    env: { ...input.hostEnvironment, ...exec.env },
  };
}

/** Ends what an exec started. Best effort: a container that is gone has nothing left to stop. */
export const killContainerExec = (
  runner: ProcessRunner.ProcessRunner["Service"],
  target: ContainerExecTarget,
  execId: string,
  hostEnvironment: NodeJS.ProcessEnv,
) => {
  const kill = containerKillCommand(target, execId);
  return runner
    .run({ command: kill.command, args: kill.args, env: hostEnvironment, timeout: "10 seconds" })
    .pipe(
      Effect.tap((result) =>
        result.code === 0
          ? Effect.void
          : Effect.logWarning("container-agent.kill-failed", {
              container: target.containerName,
              execId,
              code: result.code,
              stderr: result.stderr.slice(-500),
            }),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("container-agent.kill-failed", {
          container: target.containerName,
          execId,
          cause,
        }),
      ),
      Effect.asVoid,
    );
};

/** MCP server URLs on the server's loopback, as the agent in the container reaches them. */
export function containerMcpUrl(target: ContainerExecTarget | undefined, url: string): string {
  return target === undefined ? url : containerLoopbackUrl(target, url);
}

/** A POSIX shell word for `value`. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
