// Real Docker: set DOCKER_INTEGRATION_TESTS=1 to run (A2_SCRATCH: a parent for its folders). It
// builds the Ubuntu image (minutes cold, seconds from Docker's build cache) and removes its own
// containers; the image stays.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- A plain host server for the container to reach.
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  ProjectId,
  type ProjectContainerConfig,
  type ProjectContainerSnapshot,
} from "@t3tools/contracts";
import {
  containerExecCommand,
  containerKillCommand,
  type ContainerExecTarget,
} from "@t3tools/provider-core/server/ContainerExec";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as NodePtyAdapter from "../terminal/NodePtyAdapter.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as ContainerActivity from "./ContainerActivity.ts";
import * as DockerProjectContainers from "./DockerProjectContainers.ts";
import { imageBuild } from "./dockerRecipe.ts";
import { ProjectContainers } from "./ProjectContainers.ts";

const enabled = process.env.DOCKER_INTEGRATION_TESTS === "1";
const scratchParent = process.env.A2_SCRATCH;
const rebuild = process.env.A2_REBUILD === "1";
const PREFIX = "t3code-f1-test";
const IDLE_PREFIX = "t3code-idle-test";
const projectId = ProjectId.make("f1-docker-test");
const deletedProjectId = ProjectId.make("f1-deleted-test");

const nodeLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const makeRow = (
  workspaceRoot: string,
  container: ProjectContainerConfig,
  id: ProjectId = projectId,
  deletedAt: string | null = null,
): ProjectStore.ProjectRow => ({
  projectId: id,
  title: "Docker test",
  hasCustomTitle: false,
  workspaceRoot,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  trackedFolders: [],
  container,
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt,
});

// A project deleted without ever having a container; its home is all that is left of it.
const deletedRow = (workspaceRoot: string) =>
  makeRow(
    workspaceRoot,
    { distro: "ubuntu", architecture: "native" },
    deletedProjectId,
    "2026-02-01T00:00:00.000Z",
  );

const harness = (
  baseDir: string,
  row: Ref.Ref<ProjectStore.ProjectRow>,
  refreshed: Ref.Ref<number>,
  options: DockerProjectContainers.DockerProjectContainersOptions = { namePrefix: PREFIX },
  activity: ContainerActivity.ContainerActivityShape = ContainerActivity.makeServer(),
) =>
  DockerProjectContainers.layer(options).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: (id, options) =>
            Ref.get(row).pipe(
              Effect.map((value) =>
                value.projectId === id
                  ? Option.some(value)
                  : id === deletedProjectId && options?.includeDeleted === true
                    ? Option.some(deletedRow(value.workspaceRoot))
                    : Option.none(),
              ),
            ),
          list: (options) =>
            Ref.get(row).pipe(
              Effect.map((value) =>
                options?.includeDeleted === true
                  ? [value, deletedRow(value.workspaceRoot)]
                  : [value],
              ),
            ),
        }),
        Layer.mock(ProjectService.ProjectService)({
          refreshFolders: () => Ref.update(refreshed, (count) => count + 1),
        }),
        Layer.mock(TaskFolderStore.TaskFolderStore)({
          findContaining: () => Effect.succeed(null),
        }),
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          latestApplicationSequence: Effect.succeed(0),
          streamApplicationEvents: () => Stream.never,
        }),
        ServerSettings.layerTest(),
        ServerConfig.layerTest(baseDir, baseDir),
        Layer.succeed(ContainerActivity.ContainerActivity, activity),
      ),
    ),
    Layer.provideMerge(
      Layer.effectDiscard(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, payload_json TEXT, project_id TEXT, deleted_at TEXT)`;
          yield* sql`CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, status TEXT)`;
          yield* sql`CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, payload_json TEXT)`;
        }),
      ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
    Layer.provideMerge(ProcessRunner.layer),
    Layer.provideMerge(nodeLayer),
  );

const runIn = Effect.fnUntraced(function* (
  target: ContainerExecTarget,
  command: string,
  args: ReadonlyArray<string>,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const exec = containerExecCommand(target, { command, args });
  const result = yield* runner.run({ ...exec, timeout: "60 seconds" });
  expect(result.code, `${command} ${args.join(" ")}: ${result.stderr}`).toBe(0);
  return result.stdout.trim();
});

const current = (service: ProjectContainers["Service"]) =>
  service.changes.pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map((chunks): ProjectContainerSnapshot | undefined =>
      Array.from(chunks)[0]?.find((snapshot) => snapshot.projectId === projectId),
    ),
  );

describe.runIf(enabled)("Docker project containers against real Docker", () => {
  // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Builds a Docker image: minutes on a cold cache.
  it.live(
    "builds, starts, runs agents' tools, stops, rebuilds, clones and signs in",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const scratch = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ directory: scratchParent, prefix: "f1-" }),
        );
        const workspaceRoot = path.join(scratch, "project");
        yield* fs.makeDirectory(workspaceRoot);
        const row = yield* Ref.make(
          makeRow(workspaceRoot, { distro: "ubuntu", architecture: "native" }),
        );
        const refreshed = yield* Ref.make(0);

        yield* Effect.gen(function* () {
          const service = yield* ProjectContainers;
          const runner = yield* ProcessRunner.ProcessRunner;

          const status = yield* service.dockerStatus;
          expect(status.available, status.reason ?? "").toBe(true);
          expect(status.defaultProjectsDirectory.endsWith("t3-projects")).toBe(true);

          // Without its image, a turn neither waits for the build nor runs on the host: the
          // build starts in the background and the turn fails at once, saying why.
          const tag = imageBuild(
            {
              distro: "ubuntu",
              architecture: status.architecture ?? "arm64",
              uid: process.getuid?.() ?? 0,
              gid: process.getgid?.() ?? 0,
            },
            `${PREFIX}-project`,
          ).tag;
          const dockerPath = (yield* runner.run({
            command: "sh",
            args: ["-c", "command -v docker"],
          })).stdout.trim();
          yield* runner.run({ command: dockerPath, args: ["image", "rm", tag] });
          const askedAt = yield* Clock.currentTimeMillis;
          const early = yield* service.ensureForProject(projectId).pipe(Effect.flip);
          expect(early.detail).toContain("still being set up (building its image)");
          expect((yield* Clock.currentTimeMillis) - askedAt).toBeLessThan(20_000);
          expect((yield* current(service))?.phase).toBe("building");
          const earlyPath = yield* service.ensureForPath(workspaceRoot).pipe(Effect.flip);
          expect(earlyPath.detail).toContain("still being set up");

          // The person's own start waits for that same build.
          expect((yield* service.start(projectId)).applied).toBe(true);
          const started = yield* current(service);
          expect(started?.phase).toBe("running");
          expect(started?.image).toMatch(
            new RegExp(`^${PREFIX}-project:ubuntu-${status.architecture}-[0-9a-f]{12}$`),
          );
          expect(started?.github.state).toBe("signed-out");

          const target = Option.getOrThrow(yield* service.ensureForProject(projectId));
          expect(target.loopbackHost).toBe("host.docker.internal");
          expect(yield* runIn(target, "id", ["-u"])).toBe(String(process.getuid?.()));
          for (const [command, args] of [
            ["git", ["--version"]],
            ["gh", ["--version"]],
            ["node", ["--version"]],
            ["claude", ["--version"]],
            ["codex", ["--version"]],
          ] as const) {
            yield* Effect.log(
              `${command}: ${(yield* runIn(target, command, args)).split("\n")[0]}`,
            );
          }
          expect(yield* runIn(target, "claude", ["--version"])).toContain("2.1.321");

          // A file written inside belongs to the host user.
          yield* runIn(target, "sh", ["-c", `echo inside > ${workspaceRoot}/from-container.txt`]);
          const stat = yield* fs.stat(path.join(workspaceRoot, "from-container.txt"));
          expect(stat.uid).toEqual(Option.some(process.getuid?.()));

          // The host's loopback is reachable as host.docker.internal.
          const server = NodeHttp.createServer((_, response) => response.end("hello from host"));
          yield* Effect.acquireRelease(
            Effect.promise(
              () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
            ),
            () => Effect.sync(() => server.close()),
          );
          const port = (server.address() as { port: number }).port;
          expect(
            yield* runIn(target, "curl", ["-fsS", `http://host.docker.internal:${port}/`]),
          ).toBe("hello from host");

          // The kill helper ends an exec that the Docker CLI alone would leave running.
          const long = containerExecCommand(target, {
            command: "sh",
            args: ["-c", "sleep 600 & sleep 600"],
            execId: "a2-long",
          });
          const fiber = yield* runner
            .run({ ...long, timeout: "120 seconds" })
            .pipe(Effect.forkScoped);
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- The exec starts inside the container, where nothing can signal the test.
          yield* Effect.sleep("2 seconds");
          expect(yield* runIn(target, "sh", ["-c", "pgrep -c -f '^sleep 600' || true"])).toBe("2");
          const kill = containerKillCommand(target, "a2-long");
          expect((yield* runner.run({ ...kill, timeout: "30 seconds" })).code).toBe(0);
          const ended = yield* Fiber.join(fiber);
          expect(ended.code).not.toBe(0);
          expect(yield* runIn(target, "sh", ["-c", "pgrep -c -f '^sleep 600' || true"])).toBe("0");

          // As the user it cannot see a sudo child's environment; the kill still ends it.
          const withSudo = containerExecCommand(target, {
            command: "sh",
            args: ["-c", "sudo sleep 700 & sleep 600"],
            execId: "a3-sudo",
          });
          const sudoFiber = yield* runner
            .run({ ...withSudo, timeout: "120 seconds" })
            .pipe(Effect.forkScoped);
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- The exec starts inside the container, where nothing can signal the test.
          yield* Effect.sleep("2 seconds");
          expect(
            yield* runIn(target, "sh", ["-c", "pgrep -u root -c -f '^sleep 700' || true"]),
          ).toBe("1");
          const sudoKill = containerKillCommand(target, "a3-sudo");
          expect((yield* runner.run({ ...sudoKill, timeout: "30 seconds" })).code).toBe(0);
          yield* Fiber.join(sudoFiber);
          expect(yield* runIn(target, "sh", ["-c", "pgrep -c -f '^sleep (600|700)' || true"])).toBe(
            "0",
          );
          // A server starting again ends the execs a crashed one left running in its containers.
          const orphan = containerExecCommand(target, {
            command: "sh",
            args: ["-c", "sleep 800"],
            execId: "f1-orphan",
          });
          const orphanFiber = yield* runner
            .run({ ...orphan, timeout: "120 seconds" })
            .pipe(Effect.forkScoped);
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- The exec starts inside the container, where nothing can signal the test.
          yield* Effect.sleep("2 seconds");
          expect(yield* runIn(target, "sh", ["-c", "pgrep -c -f '^sleep 800' || true"])).toBe("1");
          yield* Effect.flatMap(ProjectContainers, (restarted) =>
            restarted.ensureForProject(projectId),
          ).pipe(Effect.provide(harness(scratch, row, refreshed)));
          expect(yield* runIn(target, "sh", ["-c", "pgrep -c -f '^sleep 800' || true"])).toBe("0");
          yield* Fiber.join(orphanFiber);

          const capabilities = yield* runner.run({
            command: target.dockerPath,
            args: ["inspect", "--format", "{{json .HostConfig.CapAdd}}", target.containerName],
          });
          expect(capabilities.stdout.trim()).toBe("null");

          // Stop, then a turn starting it again.
          expect((yield* service.stop(projectId)).applied).toBe(true);
          expect((yield* current(service))?.phase).toBe("stopped");
          yield* service.ensureForProject(projectId);
          expect((yield* current(service))?.phase).toBe("running");

          // Concurrent callers share one start.
          yield* service.stop(projectId);
          const targets = yield* Effect.all(
            [
              service.ensureForProject(projectId),
              service.ensureForProject(projectId),
              service.ensureForPath(workspaceRoot),
            ],
            { concurrency: "unbounded" },
          );
          expect(targets.every(Option.isSome)).toBe(true);

          // A clone over HTTPS without a GitHub sign-in becomes a tracked folder.
          const added = yield* service.addRepository({
            projectId,
            repository: "octocat/Hello-World",
          });
          expect(added.path).toBe(path.join(workspaceRoot, "Hello-World"));
          expect(yield* fs.exists(path.join(added.path, ".git"))).toBe(true);
          expect(yield* Ref.get(refreshed)).toBe(1);
          const again = yield* service
            .addRepository({ projectId, repository: "octocat/Hello-World" })
            .pipe(Effect.flip);
          expect(again.operation).toBe("repository");
          expect(Option.isSome(yield* service.ensureForPath(path.join(added.path, "README")))).toBe(
            true,
          );
          expect(Option.isNone(yield* service.ensureForPath(scratch))).toBe(true);

          // A worktree no record names yet still belongs to the project, through its `.git`
          // file, and so does the task folder holding it.
          const ownWorktrees = path.join(scratch, "worktrees", "docker", projectId);
          const taskFolder = path.join(ownWorktrees, "a3-task");
          yield* fs.makeDirectory(taskFolder, { recursive: true });
          const worktree = path.join(taskFolder, "Hello-World");
          const worktreeAdded = yield* runner.run({
            command: "git",
            args: ["-C", added.path, "worktree", "add", "-b", "a3-task", worktree],
          });
          expect(worktreeAdded.code, worktreeAdded.stderr).toBe(0);
          const fromWorktree = yield* service.ensureForPath(worktree);
          expect(Option.getOrThrow(fromWorktree).containerName).toBe(target.containerName);
          expect(Option.isSome(yield* service.ensureForPath(taskFolder))).toBe(true);
          expect(
            yield* runIn(target, "git", ["-C", worktree, "rev-parse", "--abbrev-ref", "HEAD"]),
          ).toBe("a3-task");

          // Other projects' worktrees are not mounted, and a worktree of this project outside its
          // own folder (made before the layout) is refused rather than run on the host.
          const otherWorktree = path.join(scratch, "worktrees", "docker", "other-project", "x");
          const hostWorktree = path.join(scratch, "worktrees", "Hello-World", "old-branch");
          yield* fs.makeDirectory(otherWorktree, { recursive: true });
          yield* fs.makeDirectory(hostWorktree, { recursive: true });
          for (const hidden of [otherWorktree, hostWorktree]) {
            expect(
              yield* runIn(target, "sh", ["-c", `test -e '${hidden}' && echo seen || echo hidden`]),
            ).toBe("hidden");
          }
          const oldWorktree = path.join(scratch, "worktrees", "old-task", "Hello-World");
          const oldAdded = yield* runner.run({
            command: "git",
            args: ["-C", added.path, "worktree", "add", "-b", "old-task", oldWorktree],
          });
          expect(oldAdded.code, oldAdded.stderr).toBe(0);
          const refused = yield* service.ensureForPath(oldWorktree).pipe(Effect.flip);
          expect(refused.detail).toContain("not shared with its container");

          // GitHub's device sign-in gets as far as a code, then cancels cleanly.
          const prompt = yield* service.gitHubSignInStart(projectId);
          expect(prompt.userCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
          expect(prompt.verificationUri).toBe("https://github.com/login/device");
          expect((yield* service.gitHubSignInCancel(projectId)).applied).toBe(true);
          expect((yield* service.gitHubSignInWait(projectId)).status).toBe("cancelled");
          expect(yield* runIn(target, "sh", ["-c", "pgrep -c -f '^gh auth login' || true"])).toBe(
            "0",
          );

          // A tracked folder outside the project folder is mounted at its own path; a missing
          // one is skipped with a note, and one too wide to share is refused.
          const outside = path.join(scratch, "outside-lib");
          yield* fs.makeDirectory(outside);
          yield* fs.writeFileString(path.join(outside, "lib.txt"), "outside\n");
          const missingFolder = path.join(scratch, "not-there");
          yield* Ref.update(row, (value): ProjectStore.ProjectRow => ({
            ...value,
            trackedFolders: [
              {
                path: path.join(workspaceRoot, "Hello-World"),
                name: "Hello-World",
                discovered: true,
              },
              { path: outside, name: "lib" },
              { path: missingFolder, name: "gone" },
            ],
          }));
          // New mounts need a new container: a running one is used as it is until it stops.
          yield* service.stop(projectId);
          yield* service.ensureForProject(projectId);
          expect(yield* runIn(target, "cat", [path.join(outside, "lib.txt")])).toBe("outside");
          expect((yield* current(service))?.detail).toContain(missingFolder);
          yield* Ref.update(row, (value): ProjectStore.ProjectRow => ({
            ...value,
            trackedFolders: [...value.trackedFolders, { path: "/", name: "disk" }],
          }));
          const wide = yield* service.ensureForProject(projectId).pipe(Effect.flip);
          expect(wide.detail).toContain("too wide to share");
          yield* Ref.update(row, (value): ProjectStore.ProjectRow => ({
            ...value,
            trackedFolders: value.trackedFolders.filter((folder) => folder.path !== "/"),
          }));

          // A changed configuration leaves the running container, and what runs in it, alone;
          // the next start after a stop applies it.
          const containerId = (name: string) =>
            runner
              .run({ command: target.dockerPath, args: ["inspect", "--format", "{{.Id}}", name] })
              .pipe(Effect.map((result) => result.stdout.trim()));
          const before = yield* containerId(target.containerName);
          yield* Ref.update(row, (value): ProjectStore.ProjectRow => ({
            ...value,
            container: { distro: "ubuntu", architecture: "native", publishedPorts: [41234] },
          }));
          yield* service.ensureForProject(projectId);
          yield* service.ensureForPath(workspaceRoot);
          expect(yield* containerId(target.containerName)).toBe(before);
          expect((yield* current(service))?.detail).toContain("Restart the container");
          yield* service.stop(projectId);
          yield* service.ensureForProject(projectId);
          expect(yield* containerId(target.containerName)).not.toBe(before);
          expect((yield* current(service))?.detail ?? "").not.toContain("Restart the container");
          const ports = yield* runner.run({
            command: target.dockerPath,
            args: ["port", target.containerName],
          });
          expect(ports.stdout).toContain("41234/tcp -> 127.0.0.1:41234");

          // Rebuilding keeps the project's files.
          if (rebuild) {
            expect((yield* service.rebuild(projectId)).applied).toBe(true);
            expect((yield* current(service))?.phase).toBe("running");
            expect(yield* fs.exists(path.join(workspaceRoot, "from-container.txt"))).toBe(true);
          }

          // A deleted project's home goes, though it never had a container.
          const deletedHome = path.join(scratch, "docker", "projects", deletedProjectId, "home");
          yield* fs.makeDirectory(deletedHome, { recursive: true });
          expect((yield* service.remove(deletedProjectId)).applied).toBe(false);
          expect(yield* fs.exists(path.dirname(deletedHome))).toBe(false);

          expect((yield* service.remove(projectId)).applied).toBe(true);
          const gone = yield* runner.run({
            command: target.dockerPath,
            args: ["inspect", target.containerName],
          });
          expect(gone.code).not.toBe(0);
        }).pipe(Effect.provide(harness(scratch, row, refreshed)));
      }).pipe(Effect.scoped, Effect.provide(nodeLayer)),
    { timeout: 1_800_000 },
  );

  // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Builds a Docker image when its cache is cold, then waits out real idle windows.
  it.live(
    "stops an inactive container on its own, never one in use, and starts it again",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const scratch = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ directory: scratchParent, prefix: "idle-" }),
        );
        const workspaceRoot = path.join(scratch, "project");
        yield* fs.makeDirectory(workspaceRoot);
        const idleProjectId = ProjectId.make("idle-docker-test");
        const row = yield* Ref.make(
          makeRow(workspaceRoot, { distro: "ubuntu", architecture: "native" }, idleProjectId),
        );
        const checked = yield* Queue.unbounded<void>();
        // Waits until the idle check has run this many more times.
        const checks = (count: number) =>
          Effect.forEach(Array.from({ length: count }), () => Queue.take(checked), {
            discard: true,
          });
        const activity = ContainerActivity.makeServer();
        const options: DockerProjectContainers.DockerProjectContainersOptions = {
          namePrefix: IDLE_PREFIX,
          idleStopAfter: "4 seconds",
          idleCheckEvery: "1 second",
          afterIdleCheck: Queue.offer(checked, undefined).pipe(Effect.asVoid),
        };
        const snapshotOf = (service: ProjectContainers["Service"]) =>
          service.changes.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.map((chunks) =>
              Array.from(chunks)[0]?.find((snapshot) => snapshot.projectId === idleProjectId),
            ),
          );

        yield* Effect.gen(function* () {
          const service = yield* ProjectContainers;
          const sql = yield* SqlClient.SqlClient;
          const runner = yield* ProcessRunner.ProcessRunner;
          const cleanup = Effect.gen(function* () {
            yield* service.remove(idleProjectId).pipe(Effect.ignore);
            const status = yield* service.dockerStatus;
            const dockerPath = (yield* runner.run({
              command: "sh",
              args: ["-c", "command -v docker"],
            })).stdout.trim();
            yield* runner.run({
              command: dockerPath,
              args: [
                "image",
                "rm",
                imageBuild(
                  {
                    distro: "ubuntu",
                    architecture: status.architecture ?? "arm64",
                    uid: process.getuid?.() ?? 0,
                    gid: process.getgid?.() ?? 0,
                  },
                  `${IDLE_PREFIX}-project`,
                ).tag,
              ],
            });
          }).pipe(Effect.ignore);
          yield* Effect.gen(function* () {
            expect((yield* service.start(idleProjectId)).applied).toBe(true);
            const target = Option.getOrThrow(yield* service.ensureForProject(idleProjectId));
            const isRunning = runner
              .run({
                command: target.dockerPath,
                args: ["inspect", "--format", "{{.State.Running}}", target.containerName],
              })
              .pipe(Effect.map((result) => result.stdout.trim() === "true"));

            // A terminal of the project, as the server opens one, inside the container.
            const manager = yield* TerminalManager.makeWithOptions({
              logsDir: path.join(scratch, "terminal-logs"),
              ptyAdapter: yield* PtyAdapter.PtyAdapter,
              subprocessPollIntervalMs: 200,
              resolveContainer: service.ensureForPath,
            }).pipe(Effect.provideService(ContainerActivity.ContainerActivity, activity));
            const exited = yield* Deferred.make<void>();
            const busy = yield* Deferred.make<void>();
            yield* manager.subscribe((event) =>
              event.type === "exited"
                ? Deferred.succeed(exited, undefined).pipe(Effect.asVoid)
                : event.type === "activity" && event.hasRunningSubprocess
                  ? Deferred.succeed(busy, undefined).pipe(Effect.asVoid)
                  : Effect.void,
            );
            const terminal = { threadId: "thread-idle", terminalId: "default" };
            expect(
              (yield* manager.open({ ...terminal, cwd: workspaceRoot, cols: 100, rows: 30 }))
                .status,
            ).toBe("running");

            // A command running in the terminal, silent for longer than the window, keeps it.
            yield* manager.write({ ...terminal, data: "sleep 600\r" });
            yield* Deferred.await(busy);
            yield* checks(8);
            expect(yield* isRunning).toBe(true);
            expect((yield* activity.terminals(target.containerName)).commandRunning).toBe(true);

            // So does a run in one of the project's threads, waiting on a model with no process
            // doing anything inside.
            yield* manager.write({ ...terminal, data: "\u0003" });
            yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('thread-idle', '{}', ${idleProjectId}, NULL)`;
            yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('thread-idle', 'running')`;
            yield* checks(8);
            expect(yield* isRunning).toBe(true);
            expect((yield* activity.terminals(target.containerName)).commandRunning).toBe(false);

            // Once the run finishes and nothing else happens, it stops on its own, saying why,
            // and the terminal's shell ends as on a manual stop.
            yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed'`;
            const stopped = yield* service.changes.pipe(
              Stream.map((list) => list.find((snapshot) => snapshot.projectId === idleProjectId)),
              Stream.filter((snapshot) => snapshot?.phase === "stopped"),
              Stream.take(1),
              Stream.runCollect,
              Effect.timeoutOrElse({
                duration: "60 seconds",
                orElse: () => Effect.die(new Error("the container did not stop on its own")),
              }),
            );
            expect(Array.from(stopped)[0]?.detail).toBe("Stopped after 4 seconds of inactivity.");
            expect(yield* isRunning).toBe(false);
            yield* Deferred.await(exited);

            // The next turn starts it again, and the reason goes.
            Option.getOrThrow(yield* service.ensureForProject(idleProjectId));
            expect(yield* isRunning).toBe(true);
            const started = yield* snapshotOf(service);
            expect(started?.phase).toBe("running");
            expect(started?.detail ?? null).toBeNull();
          }).pipe(Effect.scoped, Effect.ensuring(cleanup));
        }).pipe(Effect.provide(harness(scratch, row, Ref.makeUnsafe(0), options, activity)));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(nodeLayer, NodePtyAdapter.layer.pipe(Layer.provide(nodeLayer))),
        ),
      ),
    { timeout: 1_800_000 },
  );
});
