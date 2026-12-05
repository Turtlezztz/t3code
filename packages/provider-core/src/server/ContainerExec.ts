/**
 * Running a process inside a Docker project's container. Shared folders are mounted at the same
 * absolute path on both sides, so paths are never translated; only the available binaries and
 * the way to the server's loopback address differ.
 */
import * as Schema from "effect/Schema";

export const ContainerExecTarget = Schema.Struct({
  /** The Docker CLI on the host. */
  dockerPath: Schema.String,
  containerName: Schema.String,
  /** `uid:gid` the container's processes run as, matching who owns the mounted folders. */
  user: Schema.String,
  /** The container's own home folder: its GitHub sign-in, git config and caches. */
  home: Schema.String,
  /** `CLAUDE_CONFIG_DIR`, in the login folder every container shares. */
  claudeConfigDir: Schema.String,
  /** `CODEX_HOME`, in the login folder every container shares. */
  codexHome: Schema.String,
  /**
   * The host name that reaches the server's loopback from inside the container. Null when the
   * container shares the host's network and `127.0.0.1` already works.
   */
  loopbackHost: Schema.NullOr(Schema.String),
});
export type ContainerExecTarget = typeof ContainerExecTarget.Type;

/** Marks every process of one exec, so `containerKillCommand` finds them all later. */
export const CONTAINER_EXEC_ID_ENV = "T3CODE_EXEC_ID";

/** Installed in every project image: `t3-kill <exec id>` SIGKILLs the processes carrying it. */
export const CONTAINER_KILL_HELPER = "/usr/local/bin/t3-kill";

export interface ContainerExecInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** A path mounted in the container. Default: the container's home. */
  readonly cwd?: string | undefined;
  /** Only what the process needs: the host's own environment means nothing in the container. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /**
   * Like `env`, but the values travel in the Docker CLI's own environment (`ContainerCommand.env`)
   * instead of its argv, which other users of the host can read. For tokens and keys.
   */
  readonly secretEnv?: Readonly<Record<string, string | undefined>> | undefined;
  /** Keep stdin open, as an agent speaking a protocol over stdio needs. */
  readonly interactive?: boolean | undefined;
  /** Allocate a terminal. The caller must itself be attached to one. */
  readonly tty?: boolean | undefined;
  /** Stopping the Docker CLI leaves the exec running; this lets `containerKillCommand` end it. */
  readonly execId?: string | undefined;
}

export interface ContainerCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** Set when `secretEnv` was given: add these to the environment the Docker CLI runs with. */
  readonly env?: Readonly<Record<string, string>> | undefined;
}

const isEnvName = (name: string) => name !== "" && !name.includes("=");

/** What every exec gets, before the caller's own variables. */
const containerBaseEnvironment = (target: ContainerExecTarget): Record<string, string> => ({
  HOME: target.home,
  CLAUDE_CONFIG_DIR: target.claudeConfigDir,
  CODEX_HOME: target.codexHome,
});

/** The `docker exec` invocation that runs `input` inside the container. */
export const containerExecCommand = (
  target: ContainerExecTarget,
  input: ContainerExecInput,
): ContainerCommand => {
  const env: Record<string, string> = containerBaseEnvironment(target);
  for (const [name, value] of Object.entries(input.env ?? {})) {
    // `docker exec -e NAME` without a value would copy the host's variable in.
    if (value !== undefined && isEnvName(name)) env[name] = value;
  }
  if (input.execId !== undefined) env[CONTAINER_EXEC_ID_ENV] = input.execId;
  const secretEnv: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.secretEnv ?? {})) {
    if (value === undefined || !isEnvName(name) || name in env) continue;
    secretEnv[name] = value;
  }
  return {
    command: target.dockerPath,
    args: [
      "exec",
      ...(input.interactive === true || input.tty === true ? ["-i"] : []),
      ...(input.tty === true ? ["-t"] : []),
      "--user",
      target.user,
      "--workdir",
      input.cwd ?? target.home,
      ...Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
      // A bare name copies the value from the Docker CLI's environment, set from `env` below.
      ...Object.keys(secretEnv).flatMap((name) => ["--env", name]),
      target.containerName,
      input.command,
      ...input.args,
    ],
    ...(Object.keys(secretEnv).length === 0 ? {} : { env: secretEnv }),
  };
};

/** Ends every process a `containerExecCommand` with this `execId` started. */
export const containerKillCommand = (
  target: ContainerExecTarget,
  execId: string,
): ContainerCommand => ({
  command: target.dockerPath,
  // As the exec's own user: without CAP_SYS_PTRACE, which Docker does not grant, even root
  // cannot read another user's /proc/<pid>/environ.
  args: ["exec", "--user", target.user, target.containerName, CONTAINER_KILL_HELPER, execId],
});

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "0.0.0.0"]);

/**
 * A URL on the server's loopback, as the container reaches it. Other URLs, and every URL when the
 * container shares the host's network, come back unchanged.
 */
export const containerLoopbackUrl = (target: ContainerExecTarget, url: string): string => {
  if (target.loopbackHost === null) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) return url;
  parsed.hostname = target.loopbackHost;
  return parsed.toString();
};
