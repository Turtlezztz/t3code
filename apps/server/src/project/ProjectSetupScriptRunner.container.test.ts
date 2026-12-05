import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import type { ContainerExecTarget } from "@t3tools/provider-core/server/ContainerExec";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ProjectService from "./ProjectService.ts";
import * as ProjectSetupScriptRunner from "./ProjectSetupScriptRunner.ts";

const target: ContainerExecTarget = {
  dockerPath: "/usr/local/bin/docker",
  containerName: "t3code-project-shop",
  user: "501:20",
  home: "/srv/home",
  claudeConfigDir: "/srv/logins/claude",
  codexHome: "/srv/logins/codex",
  loopbackHost: null,
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer), { excludeTestServices: true })(
  "project scripts of a Docker project",
  (it) => {
    it.effect("run in the project's container with the script variables", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-setup-container-" });
        const worktreePath = path.join(root, "worktrees", "feature");
        yield* fs.makeDirectory(worktreePath, { recursive: true });
        const asked: Array<string> = [];
        const spawns: Array<ReadonlyArray<string>> = [];
        const written = yield* Deferred.make<string>();
        const fakeProcess = (): PtyAdapter.PtyProcess => ({
          pid: 777,
          write: (data) => {
            Deferred.doneUnsafe(written, Effect.succeed(String(data)));
          },
          resize: () => {},
          kill: () => {},
          // A line editor that has started reading.
          onData: (listener) => {
            queueMicrotask(() => listener("$ \x1b[?2004h"));
            return () => {};
          },
          onExit: () => () => {},
        });
        const terminals = yield* TerminalManager.makeWithOptions({
          logsDir: path.join(root, "logs"),
          env: { PATH: "/usr/bin:/bin", SHELL: "/bin/zsh" },
          ptyAdapter: {
            spawn: (input) =>
              Effect.sync(() => {
                spawns.push([input.shell, ...(input.args ?? [])]);
                return fakeProcess();
              }),
          },
          resolveContainer: (cwd) =>
            Effect.sync(() => asked.push(cwd)).pipe(Effect.as(Option.some(target))),
        }).pipe(
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(ProcessRunner.ProcessRunner, {
            run: () =>
              Effect.succeed({
                stdout: "",
                stderr: "",
                code: ChildProcessSpawner.ExitCode(0),
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              }),
          }),
        );
        const runner = yield* ProjectSetupScriptRunner.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(TerminalManager.TerminalManager, terminals),
              Layer.mock(ProjectService.ProjectService)({}),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getThreadShell: () => Effect.succeed(null),
              }),
              ServerSettings.layerTest(),
            ),
          ),
        );

        const result = yield* runner.runForThread({
          threadId: "thread-1",
          worktreePath,
          project: {
            id: ProjectId.make("project-1"),
            workspaceRoot: root,
            scripts: [
              {
                id: "setup",
                name: "Setup",
                command: "pnpm install",
                icon: "configure",
                runOnWorktreeCreate: true,
              },
            ],
          },
        });
        expect(result.status).toBe("started");
        expect(asked).toEqual([worktreePath]);

        const [command, ...args] = spawns[0]!;
        expect(command).toBe(target.dockerPath);
        expect(args.slice(0, 7)).toEqual([
          "exec",
          "-i",
          "-t",
          "--user",
          target.user,
          "--workdir",
          worktreePath,
        ]);
        const passed = args.filter((_, index) => args[index - 1] === "--env");
        expect(passed).toEqual(
          expect.arrayContaining([
            `T3CODE_PROJECT_ROOT=${root}`,
            `T3CODE_WORKTREE_PATH=${worktreePath}`,
            "NO_COLOR=1",
            "FORCE_COLOR=0",
            "COLORTERM=",
            "T3CODE_THREAD_ID=thread-1",
          ]),
        );
        expect(passed.some((entry) => entry.startsWith("T3CODE_TERMINAL_SHELL="))).toBe(false);
        expect(passed.some((entry) => entry.startsWith("PATH="))).toBe(false);

        expect(yield* Deferred.await(written).pipe(Effect.timeout("10 seconds"))).toBe(
          " pnpm install\r",
        );
      }),
    );
  },
);
