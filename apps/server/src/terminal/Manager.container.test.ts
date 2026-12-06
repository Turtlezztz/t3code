import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProjectContainerError, type TerminalEvent } from "@t3tools/contracts";
import type { ContainerExecTarget } from "@t3tools/provider-core/server/ContainerExec";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { expect } from "vite-plus/test";

import * as ContainerActivity from "../container/ContainerActivity.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  CONTAINER_LOGIN_SHELL_SCRIPT,
  containerSubprocessInspectResult,
  containerTerminalEnv,
  makeWithOptions,
  parseContainerProcessTable,
} from "./Manager.ts";

const target: ContainerExecTarget = {
  dockerPath: "/usr/local/bin/docker",
  containerName: "t3code-project-shop",
  user: "501:20",
  home: "/Users/me/.t3/containers/shop/home",
  claudeConfigDir: "/Users/me/.t3/containers/logins/claude",
  codexHome: "/Users/me/.t3/containers/logins/codex",
  loopbackHost: "host.docker.internal",
};

interface SpawnCall {
  readonly shell: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

const fakeProcess = (): PtyAdapter.PtyProcess & { readonly signals: Array<string> } => {
  const exitListeners = new Set<(event: PtyAdapter.PtyExitEvent) => void>();
  const signals: Array<string> = [];
  return {
    pid: 4242,
    signals,
    write: () => {},
    resize: () => {},
    kill: (signal) => {
      signals.push(signal ?? "SIGTERM");
      for (const listener of exitListeners) listener({ exitCode: 0, signal: null });
    },
    onData: () => () => {},
    onExit: (listener) => {
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
  };
};

const execIdOf = (args: ReadonlyArray<string>) =>
  args.find((arg) => arg.startsWith("T3CODE_EXEC_ID="))!.slice("T3CODE_EXEC_ID=".length);

const ok = (stdout = ""): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: "",
  code: ChildProcessSpawner.ExitCode(0),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const makeFixture = Effect.fnUntraced(function* (input: {
  readonly resolveContainer?: Parameters<typeof makeWithOptions>[0]["resolveContainer"];
  /** The container's process table; null when asking for it fails. */
  readonly processTable?: () => string | null;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-terminal-container-" });
  const cwd = path.join(root, "project");
  yield* fs.makeDirectory(cwd);
  const spawns: Array<SpawnCall> = [];
  const processes: Array<ReturnType<typeof fakeProcess>> = [];
  const runs: Array<ProcessRunner.ProcessRunInput> = [];
  const activity = ContainerActivity.makeServer();
  const manager = yield* makeWithOptions({
    logsDir: path.join(root, "logs"),
    env: { PATH: "/usr/bin:/bin", SHELL: "/bin/sh", HOME: "/Users/me", SECRET_TOKEN: "host" },
    shellResolver: () => "/bin/sh",
    processKillGraceMs: 1,
    ptyAdapter: {
      spawn: (spawn) =>
        Effect.sync(() => {
          spawns.push({
            shell: spawn.shell,
            args: spawn.args ?? [],
            cwd: spawn.cwd,
            env: spawn.env,
          });
          const process = fakeProcess();
          processes.push(process);
          return process;
        }),
    },
    ...(input.resolveContainer === undefined ? {} : { resolveContainer: input.resolveContainer }),
  }).pipe(
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(ContainerActivity.ContainerActivity, activity),
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: (run) =>
        Effect.sync(() => {
          runs.push(run);
          const table = !run.args.includes("-c")
            ? ""
            : input.processTable === undefined
              ? ""
              : input.processTable();
          return table === null ? { ...ok(), code: ChildProcessSpawner.ExitCode(1) } : ok(table);
        }),
    }),
  );
  const events: Array<TerminalEvent> = [];
  yield* manager.subscribe((event) => Effect.sync(() => events.push(event)));
  return { manager, cwd, spawns, processes, runs, events, activity };
});

it.layer(NodeServices.layer)("terminals of Docker projects", (it) => {
  it.effect("leaves a host project's spawn exactly as it was", () =>
    Effect.gen(function* () {
      const plain = yield* makeFixture({});
      const host = yield* makeFixture({ resolveContainer: () => Effect.succeedNone });
      for (const fixture of [plain, host]) {
        yield* fixture.manager.open({
          threadId: "thread-1",
          terminalId: "default",
          cwd: fixture.cwd,
          env: { T3CODE_PROJECT_ROOT: fixture.cwd },
        });
      }
      const [plainSpawn] = plain.spawns;
      const [hostSpawn] = host.spawns;
      expect(hostSpawn?.shell).toBe(plainSpawn?.shell);
      expect(hostSpawn?.args).toEqual(plainSpawn?.args);
      expect(hostSpawn?.env).toEqual({ ...plainSpawn?.env, T3CODE_PROJECT_ROOT: host.cwd });
      expect(hostSpawn?.env.SECRET_TOKEN).toBe("host");
    }),
  );

  it.effect("opens the shell through docker exec with only the terminal's variables", () =>
    Effect.gen(function* () {
      const asked: Array<string> = [];
      const fixture = yield* makeFixture({
        resolveContainer: (cwd) =>
          Effect.sync(() => asked.push(cwd)).pipe(Effect.as(Option.some(target))),
      });
      const snapshot = yield* fixture.manager.open({
        threadId: "thread-1",
        terminalId: "default",
        cwd: fixture.cwd,
        env: {
          T3CODE_PROJECT_ROOT: fixture.cwd,
          T3CODE_TERMINAL_SHELL: "/opt/homebrew/bin/fish",
          CODEX_HOME: "/Users/me/.codex",
          NO_COLOR: "1",
          ANTHROPIC_API_KEY: "sk-ant-from-provider",
        },
      });
      expect(snapshot.status).toBe("running");
      expect(asked).toEqual([fixture.cwd]);
      expect(yield* fixture.manager.getShell(snapshot)).toBe("sh");

      const spawn = fixture.spawns[0]!;
      expect(spawn.shell).toBe(target.dockerPath);
      expect(spawn.cwd).toBe(fixture.cwd);
      const args = spawn.args;
      expect(args.slice(0, 7)).toEqual([
        "exec",
        "-i",
        "-t",
        "--user",
        target.user,
        "--workdir",
        fixture.cwd,
      ]);
      expect(args.slice(-4)).toEqual([
        target.containerName,
        "sh",
        "-c",
        CONTAINER_LOGIN_SHELL_SCRIPT,
      ]);
      const envArgs = args.flatMap((arg, index) => (args[index - 1] === "--env" ? [arg] : []));
      const passed = Object.fromEntries(
        envArgs.flatMap((arg) => {
          const split = arg.indexOf("=");
          return split === -1 ? [] : [[arg.slice(0, split), arg.slice(split + 1)] as const];
        }),
      );
      const execId = passed.T3CODE_EXEC_ID;
      expect(execId).toMatch(/^t3-terminal-/);
      expect(passed).toEqual({
        HOME: target.home,
        CLAUDE_CONFIG_DIR: target.claudeConfigDir,
        CODEX_HOME: target.codexHome,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        TERM_PROGRAM: "t3code",
        TERM_PROGRAM_VERSION: expect.any(String),
        LANG: "C.UTF-8",
        T3CODE_THREAD_ID: "thread-1",
        T3CODE_EXEC_ID: execId,
      });
      // The terminal's own variables are named on the command line; their values ride in the
      // Docker CLI's environment, which holds only what the CLI needs from the host.
      expect(envArgs.filter((arg) => !arg.includes("=")).toSorted()).toEqual([
        "ANTHROPIC_API_KEY",
        "NO_COLOR",
        "T3CODE_PROJECT_ROOT",
      ]);
      for (const arg of args) expect(arg).not.toContain("sk-ant-from-provider");
      expect(spawn.env).toEqual({
        PATH: "/usr/bin:/bin",
        HOME: "/Users/me",
        T3CODE_PROJECT_ROOT: fixture.cwd,
        NO_COLOR: "1",
        ANTHROPIC_API_KEY: "sk-ant-from-provider",
      });

      yield* fixture.manager.close({ threadId: "thread-1", terminalId: "default" });
      expect(fixture.runs.map((run) => [run.command, ...run.args])).toContainEqual([
        target.dockerPath,
        "exec",
        "--user",
        target.user,
        target.containerName,
        "/usr/local/bin/t3-kill",
        execId,
      ]);
    }),
  );

  it.effect("reports a container that cannot start as the terminal's failure", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({
        resolveContainer: () =>
          Effect.fail(
            new ProjectContainerError({ operation: "docker", detail: "Docker is not running." }),
          ),
      });
      const snapshot = yield* fixture.manager.open({
        threadId: "thread-1",
        terminalId: "default",
        cwd: fixture.cwd,
      });
      expect(snapshot.status).toBe("error");
      expect(snapshot.error).toBe("Docker is not running.");
      expect(fixture.spawns).toEqual([]);
      expect(fixture.events).toContainEqual(
        expect.objectContaining({ type: "error", message: "Docker is not running." }),
      );
    }),
  );

  it.effect("asks the container whether the shell runs a command", () =>
    Effect.gen(function* () {
      let execId = "";
      let busy: boolean | null = true;
      const fixture = yield* makeFixture({
        resolveContainer: () => Effect.succeedSome(target),
        processTable: () =>
          busy === null
            ? null
            : [
                `${execId} 17 (bash) S 0 17 17 34816 ${busy ? 23 : 17} 4194560`,
                ...(busy ? [`${execId} 23 (sleep) S 17 23 17 34816 23 4194304`] : []),
                `t3-terminal-other 40 (bash) S 0 40 40 34817 40 4194560`,
              ].join("\n"),
      });
      const terminal = { threadId: "thread-1", terminalId: "default" };
      yield* fixture.manager.open({ ...terminal, cwd: fixture.cwd });
      execId = execIdOf(fixture.spawns[0]!.args);
      expect(yield* fixture.manager.hasActiveSubprocess({ threadId: "thread-1" })).toBe(true);

      // The container's idle stop asks the same question, and when someone last typed.
      const activity = fixture.activity.terminals(target.containerName);
      expect(yield* activity).toEqual({ commandRunning: true, lastInputOrOutputAt: null });
      busy = false;
      yield* fixture.manager.write({ ...terminal, data: "ls\r" });
      const quiet = yield* activity;
      expect(quiet.commandRunning).toBe(false);
      expect(quiet.lastInputOrOutputAt).not.toBeNull();
      // Not knowing is not idle.
      busy = null;
      expect((yield* Effect.flip(activity)).operation).toBe("exec");
      // Another container's terminals say nothing about this one.
      expect(yield* fixture.activity.terminals("t3code-project-other")).toEqual({
        commandRunning: false,
        lastInputOrOutputAt: null,
      });
    }),
  );
});

it("parses the container's process table by exec id", () => {
  const table = parseContainerProcessTable(
    [
      "t3-terminal-a 17 (bash) S 0 17 17 34816 23 4194560",
      "t3-terminal-a 23 (my (odd) cmd) S 17 23 17 34816 23 4194304",
      "t3-terminal-b 40 (sh) S 0 40 40 34817 40 4194560",
      "garbage",
    ].join("\n"),
  );
  expect(table.get("t3-terminal-a")).toEqual([
    { pid: 17, ppid: 0, name: "bash", foregroundProcessGroup: 23 },
    { pid: 23, ppid: 17, name: "my (odd) cmd", foregroundProcessGroup: 23 },
  ]);
  expect(containerSubprocessInspectResult(table.get("t3-terminal-a"))).toEqual({
    hasRunningSubprocess: true,
    childCommand: "my (odd) cmd",
    processIds: [],
  });
  expect(containerSubprocessInspectResult(table.get("t3-terminal-b")).hasRunningSubprocess).toBe(
    false,
  );
  expect(containerSubprocessInspectResult(undefined).hasRunningSubprocess).toBe(false);
});

it("drops host paths and shell choices from a container terminal's variables", () => {
  const { env, secretEnv } = containerTerminalEnv(
    {
      PATH: "/opt/homebrew/bin",
      HOME: "/Users/me",
      T3CODE_TERMINAL_SHELL: "",
      T3CODE_WORKTREE_PATH: "/w",
      T3CODE_THREAD_ID: "spoofed",
      COLORTERM: "",
    },
    "thread-9",
    "/home/container",
  );
  expect({ ...env, ...secretEnv }.PATH).toBeUndefined();
  expect({ ...env, ...secretEnv }.HOME).toBeUndefined();
  expect(secretEnv.T3CODE_TERMINAL_SHELL).toBeUndefined();
  expect(secretEnv.T3CODE_WORKTREE_PATH).toBe("/w");
  expect(secretEnv.COLORTERM).toBe("");
  expect(env.COLORTERM).toBeUndefined();
  expect(env.T3CODE_THREAD_ID).toBe("thread-9");
  expect(secretEnv.T3CODE_THREAD_ID).toBeUndefined();
});
