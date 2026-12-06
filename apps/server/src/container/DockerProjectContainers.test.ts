import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectContainerError,
  ProjectId,
  TaskFolderError,
  type ProjectContainerSnapshot,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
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
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import { dockerWorktreesDirectory } from "../worktreesDirectory.ts";
import { ContainerActivity, type ContainerTerminalActivity } from "./ContainerActivity.ts";
import { ContainerPaths, makeServer } from "./ContainerPaths.ts";
import * as DockerProjectContainers from "./DockerProjectContainers.ts";
import { containerName, stateMarker } from "./dockerRecipe.ts";
import { ProjectContainers } from "./ProjectContainers.ts";

const PREFIX = "t3code-f1-unit";
const projectId = ProjectId.make("f1-docker-unit");
const deletedId = ProjectId.make("f1-deleted");

const row = (id: ProjectId, workspaceRoot: string, deletedAt: string | null = null) =>
  ({
    projectId: id,
    title: "Docker",
    hasCustomTitle: false,
    workspaceRoot,
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    autoPull: false,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    trackedFolders: [],
    container: { distro: "ubuntu", architecture: "native" },
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt,
  }) satisfies ProjectStore.ProjectRow;

/** Answers like the Docker CLI from a state folder, and logs every call. */
const fakeDocker = (state: string) => `#!/bin/sh
s='${state}'
printf '%s\\n' "$*" >> "$s/log"
field() { cut -f"$1" "$s/container"; }
case "$1" in
  version) echo "29.0.0|arm64|linux" ;;
  inspect)
    if [ -f "$s/container" ]; then cat "$s/container"; else echo "Error: No such object: x" >&2; exit 1; fi ;;
  image) echo "sha256:fake" ;;
  ps)
    [ -f "$s/container" ] || exit 0
    running=$(field 1)
    case " $* " in
      *" --all "*)
        if [ "$running" = true ]; then phase=running; else phase=exited; fi
        printf '%s\\t%s\\t%s\\t%s\\n' "$(cat "$s/name")" "$phase" "$(cat "$s/project")" "$(field 2)" ;;
      *) if [ "$running" = true ]; then printf '%s\\t%s\\n' "$(cat "$s/name")" "$(cat "$s/project")"; fi ;;
    esac ;;
  rm) rm -f "$s/container" ;;
  stop|start)
    if [ "$1" = start ]; then running=true; else running=false; fi
    printf '%s\\t%s\\t%s\\n' "$running" "$(field 2)" "$(field 3)" > "$s/next"
    mv "$s/next" "$s/container" ;;
  run)
    hash=$(printf '%s\\n' "$@" | sed -n 's/^t3code.config=//p')
    marker=$(printf '%s\\n' "$@" | sed -n 's/^t3code.state=//p')
    printf 'true\\t%s\\t%s\\n' "$hash" "$marker" > "$s/container"
    echo created ;;
  exec)
    case " $* " in
      *" clone "*)
        for argument; do destination=$argument; done
        sleep 0.3
        if [ -e "$destination" ]; then echo "fatal: destination path already exists" >&2; exit 128; fi
        mkdir -p "$destination/.git" ;;
    esac ;;
esac
exit 0
`;

interface Harness {
  readonly baseDir: string;
  readonly workspaceRoot: string;
  readonly state: string;
  readonly log: Effect.Effect<ReadonlyArray<string>>;
  readonly rows: Ref.Ref<ReadonlyArray<ProjectStore.ProjectRow>>;
  readonly failTaskFolders: Ref.Ref<boolean>;
}

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scratch = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-f1-unit-" }));
  const baseDir = path.join(scratch, "base");
  const workspaceRoot = path.join(scratch, "project");
  const state = path.join(scratch, "docker-state");
  const bin = path.join(scratch, "bin");
  for (const folder of [baseDir, workspaceRoot, state, bin]) yield* fs.makeDirectory(folder);
  yield* fs.writeFileString(path.join(bin, "docker"), fakeDocker(state));
  yield* fs.chmod(path.join(bin, "docker"), 0o755);
  const rows = yield* Ref.make<ReadonlyArray<ProjectStore.ProjectRow>>([
    row(projectId, workspaceRoot),
  ]);
  const failTaskFolders = yield* Ref.make(false);
  const harness: Harness = {
    baseDir,
    workspaceRoot,
    state,
    rows,
    failTaskFolders,
    log: fs.readFileString(path.join(state, "log")).pipe(
      Effect.map((text) => text.trim().split("\n")),
      Effect.orElseSucceed(() => []),
    ),
  };
  return { harness, bin };
});

const layerFor = (
  harness: Harness,
  bin: string,
  paths = makeServer(),
  idle: Omit<DockerProjectContainers.DockerProjectContainersOptions, "namePrefix"> = {},
  terminals: (
    containerName: string,
  ) => Effect.Effect<ContainerTerminalActivity, ProjectContainerError> = () =>
    Effect.succeed({ commandRunning: false, lastInputOrOutputAt: null }),
) =>
  DockerProjectContainers.layer({ namePrefix: PREFIX, ...idle }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: (id, options) =>
            Ref.get(harness.rows).pipe(
              Effect.map((rows) =>
                Option.fromUndefinedOr(
                  rows.find(
                    (candidate) =>
                      candidate.projectId === id &&
                      (options?.includeDeleted === true || candidate.deletedAt === null),
                  ),
                ),
              ),
            ),
          list: (options) =>
            Ref.get(harness.rows).pipe(
              Effect.map((rows) =>
                rows.filter(
                  (candidate) => options?.includeDeleted === true || candidate.deletedAt === null,
                ),
              ),
            ),
        }),
        Layer.mock(ProjectService.ProjectService)({ refreshFolders: () => Effect.void }),
        Layer.mock(TaskFolderStore.TaskFolderStore)({
          findContaining: () =>
            Effect.flatMap(Ref.get(harness.failTaskFolders), (fail) =>
              fail
                ? Effect.fail(new TaskFolderError({ operation: "read", detail: "down" }))
                : Effect.succeed(null),
            ),
        }),
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          latestApplicationSequence: Effect.succeed(0),
          streamApplicationEvents: () => Stream.never,
        }),
        ServerSettings.layerTest(),
        ServerConfig.layerTest(harness.baseDir, harness.baseDir),
        Layer.succeed(ContainerPaths, paths),
        Layer.succeed(ContainerActivity, { terminals, install: () => Effect.void }),
        Layer.succeed(HostProcess.Environment, {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
        }),
        Layer.succeed(HostProcess.Platform, "darwin"),
      ),
    ),
    // The projections the idle check reads; tests write runs into them.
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
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const snapshot = (service: ProjectContainers["Service"]) =>
  service.changes.pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map((chunks): ProjectContainerSnapshot | undefined =>
      Array.from(chunks)[0]?.find((entry) => entry.projectId === projectId),
    ),
  );

const nodeLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

it.effect("keeps a running container whose settings changed, and replaces it once stopped", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { harness, bin } = yield* setup;
    const { stateDir } = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(harness.baseDir, harness.baseDir)),
    );
    const name = containerName(projectId, stateDir, PREFIX);
    yield* fs.writeFileString(path.join(harness.state, "name"), name);
    yield* fs.writeFileString(path.join(harness.state, "project"), projectId);
    // Running, created by this install with other settings, with work in it.
    yield* fs.writeFileString(
      path.join(harness.state, "container"),
      `true\told-settings\t${stateMarker(stateDir)}\n`,
    );

    yield* Effect.gen(function* () {
      const service = yield* ProjectContainers;
      const target = Option.getOrThrow(yield* service.ensureForProject(projectId));
      assert.strictEqual(target.containerName, name);
      yield* service.ensureForPath(harness.workspaceRoot);
      assert.isFalse((yield* harness.log).some((line) => line.startsWith("rm ")));
      // The previous server's execs were ended before the container was handed out.
      assert.isTrue(
        (yield* harness.log).some(
          (line) => line.startsWith("exec --user") && line.includes("t3-kill"),
        ),
      );
      assert.include((yield* snapshot(service))?.detail ?? "", "Restart the container");

      yield* service.stop(projectId);
      yield* service.ensureForProject(projectId);
      const log = yield* harness.log;
      assert.isTrue(log.some((line) => line === `rm -f ${name}`));
      assert.isTrue(log.some((line) => line.startsWith("run -d")));
      assert.notInclude((yield* snapshot(service))?.detail ?? "", "Restart the container");
      // Only this project's part of the worktrees folder is mounted, made up front.
      const own = dockerWorktreesDirectory(
        path,
        path.join(harness.baseDir, "worktrees"),
        projectId,
      );
      const run = log.find((line) => line.startsWith("run -d")) ?? "";
      assert.include(run, `source=${own},`);
      assert.notInclude(run, `source=${path.join(harness.baseDir, "worktrees")},`);
      assert.isTrue(yield* fs.exists(own));
    }).pipe(Effect.provide(layerFor(harness, bin)));
  }).pipe(Effect.scoped, Effect.provide(nodeLayer)),
);

it.effect("answers which paths a Docker project owns, failing closed", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const { harness, bin } = yield* setup;
    const paths = makeServer();
    // Until the live service is built, everything counts as a container's.
    assert.isTrue(yield* paths.ownsPath("/anywhere"));

    yield* Effect.gen(function* () {
      const service = yield* ProjectContainers;
      assert.isTrue(yield* paths.ownsPath(path.join(harness.workspaceRoot, "api")));
      assert.isFalse(yield* paths.ownsPath(path.dirname(harness.workspaceRoot)));
      assert.strictEqual(yield* paths.projectOfPath(harness.workspaceRoot), projectId);
      const own = dockerWorktreesDirectory(
        path,
        path.join(harness.baseDir, "worktrees"),
        projectId,
      );
      assert.strictEqual(yield* paths.projectOfPath(path.join(own, "api", "main-1")), projectId);

      // A failed lookup is never read as "no Docker project".
      yield* Ref.set(harness.failTaskFolders, true);
      const elsewhere = path.join(path.dirname(harness.workspaceRoot), "elsewhere");
      const failed = yield* service.ensureForPath(elsewhere).pipe(Effect.flip);
      assert.strictEqual(failed.operation, "project");
      assert.isTrue(yield* paths.ownsPath(elsewhere));

      // A worktree of the project outside its own folder is refused, not run on the host.
      yield* Ref.set(harness.failTaskFolders, false);
      yield* Ref.update(harness.rows, (rows) =>
        rows.map((entry) => ({
          ...entry,
          trackedFolders: [{ path: elsewhere, name: "elsewhere" }],
        })),
      );
      const outside = path.join(path.dirname(harness.workspaceRoot), "elsewhere", "x");
      // `elsewhere` does not exist, so it is not mounted; a path in it is refused.
      const refused = yield* service.ensureForPath(outside).pipe(Effect.flip);
      assert.include(refused.detail, "not shared with its container");
    }).pipe(Effect.provide(layerFor(harness, bin, paths)));
  }).pipe(Effect.scoped, Effect.provide(nodeLayer)),
);

it.effect("deletes a deleted project's container home, container or not, and nothing else", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { harness, bin } = yield* setup;
    const projects = path.join(harness.baseDir, "docker", "projects");
    for (const id of [projectId, deletedId, "another-install"]) {
      yield* fs.makeDirectory(path.join(projects, id, "home"), { recursive: true });
    }
    yield* Ref.update(harness.rows, (rows) => [
      ...rows,
      row(deletedId, harness.workspaceRoot, "2026-02-01T00:00:00.000Z"),
    ]);

    yield* Effect.gen(function* () {
      const service = yield* ProjectContainers;
      yield* service.remove(deletedId);
      assert.isFalse(yield* fs.exists(path.join(projects, deletedId)));
      assert.isTrue(yield* fs.exists(path.join(projects, projectId, "home")));
      assert.isTrue(yield* fs.exists(path.join(projects, "another-install", "home")));
    }).pipe(Effect.provide(layerFor(harness, bin)));
  }).pipe(Effect.scoped, Effect.provide(nodeLayer)),
);

it.effect("refuses a project folder too wide to share", () =>
  Effect.gen(function* () {
    const { harness, bin } = yield* setup;
    yield* Effect.gen(function* () {
      const service = yield* ProjectContainers;
      yield* Ref.set(harness.rows, [
        row(projectId, harness.baseDir.slice(0, harness.baseDir.lastIndexOf("/"))),
      ]);
      const wide = yield* service.ensureForProject(projectId).pipe(Effect.flip);
      assert.include(wide.detail, "holds T3 Code's own data");
    }).pipe(Effect.provide(layerFor(harness, bin)));
  }).pipe(Effect.scoped, Effect.provide(nodeLayer)),
);

it.effect("lets one of two clones into the same folder win, and keeps its checkout", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { harness, bin } = yield* setup;
    const { stateDir } = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(harness.baseDir, harness.baseDir)),
    );
    yield* fs.writeFileString(path.join(harness.state, "name"), "unused");
    yield* fs.writeFileString(path.join(harness.state, "project"), projectId);
    yield* fs.writeFileString(
      path.join(harness.state, "container"),
      `false\tx\t${stateMarker(stateDir)}\n`,
    );

    yield* Effect.gen(function* () {
      const service = yield* ProjectContainers;
      const results = yield* Effect.forEach(
        [0, 1],
        () =>
          service
            .addRepository({ projectId, repository: "https://example.com/acme/api.git" })
            .pipe(Effect.result),
        { concurrency: "unbounded" },
      );
      assert.strictEqual(results.filter((result) => result._tag === "Success").length, 1);
      assert.isTrue(yield* fs.exists(path.join(harness.workspaceRoot, "api", ".git")));
    }).pipe(Effect.provide(layerFor(harness, bin)));
  }).pipe(Effect.scoped, Effect.provide(nodeLayer)),
);

/** A running container of this install with its settings, and a way to run one idle check. */
const idleSetup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { harness, bin } = yield* setup;
  const { stateDir } = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(harness.baseDir, harness.baseDir)),
  );
  const name = containerName(projectId, stateDir, PREFIX);
  yield* fs.writeFileString(path.join(harness.state, "name"), name);
  yield* fs.writeFileString(path.join(harness.state, "project"), projectId);
  yield* fs.writeFileString(
    path.join(harness.state, "container"),
    `true\tsettings\t${stateMarker(stateDir)}\n`,
  );
  const checked = yield* Queue.unbounded<void>();
  const options = {
    idleStopAfter: "10 minutes",
    idleCheckEvery: "10 minutes",
    afterIdleCheck: Queue.offer(checked, undefined).pipe(Effect.asVoid),
  } as const;
  const check = TestClock.adjust("10 minutes").pipe(Effect.andThen(Queue.take(checked)));
  const stops = harness.log.pipe(
    Effect.map((log) => log.filter((line) => line.startsWith("stop ")).length),
  );
  return { harness, bin, options, check, stops };
});

it.effect("stops a container inactive for the whole window and says why until it starts", () =>
  Effect.gen(function* () {
    const { harness, bin, options, check, stops } = yield* idleSetup;
    yield* Effect.gen(function* () {
      const service = yield* ProjectContainers;
      // A server that just started gives a running container a whole window first.
      yield* check;
      assert.strictEqual(yield* stops, 0);
      yield* check;
      assert.strictEqual(yield* stops, 1);
      const stopped = yield* snapshot(service);
      assert.strictEqual(stopped?.phase, "stopped");
      assert.strictEqual(stopped?.detail, "Stopped after 10 minutes of inactivity.");

      // The next turn starts it again, and the reason goes.
      Option.getOrThrow(yield* service.ensureForProject(projectId));
      const started = yield* snapshot(service);
      assert.strictEqual(started?.phase, "running");
      assert.isNull(started?.detail ?? null);
    }).pipe(Effect.provide(layerFor(harness, bin, makeServer(), options)));
  }).pipe(Effect.scoped, Effect.provide(nodeLayer)),
);

it.effect("keeps a container in use: a run, a failed lookup, a turn arriving at the stop", () =>
  Effect.gen(function* () {
    const { harness, bin, options, check, stops } = yield* idleSetup;
    const terminals = yield* Ref.make<
      Effect.Effect<ContainerTerminalActivity, ProjectContainerError>
    >(Effect.succeed({ commandRunning: false, lastInputOrOutputAt: null }));
    yield* Effect.gen(function* () {
      const service = yield* ProjectContainers;
      const sql = yield* SqlClient.SqlClient;
      yield* check;

      // A run waiting on a model for the whole window keeps it.
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('t1', '{}', ${projectId}, NULL)`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('t1', 'running')`;
      yield* check;
      yield* check;
      assert.strictEqual(yield* stops, 0);

      // So does background work the finished run left going.
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed'`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_threads VALUES ('t1', '{"pendingBackgroundTasks":[{"taskId":"b1"}]}')`;
      yield* check;
      yield* check;
      assert.strictEqual(yield* stops, 0);
      yield* sql`DELETE FROM orchestration_v2_projection_provider_threads`;

      // A lookup that fails never stops it.
      yield* Ref.set(
        terminals,
        Effect.fail(new ProjectContainerError({ operation: "exec", detail: "timed out" })),
      );
      yield* check;
      yield* check;
      assert.strictEqual(yield* stops, 0);

      // A turn resolving its container between the decision and the stop wins.
      const calls = yield* Ref.make(0);
      const turn = yield* Ref.make<Fiber.Fiber<unknown, ProjectContainerError> | null>(null);
      yield* Ref.set(
        terminals,
        Effect.gen(function* () {
          if ((yield* Ref.updateAndGet(calls, (count) => count + 1)) === 2) {
            yield* Ref.set(
              turn,
              yield* service
                .ensureForProject(projectId)
                .pipe(Effect.forkDetach({ startImmediately: true })),
            );
          }
          return { commandRunning: false, lastInputOrOutputAt: null };
        }),
      );
      yield* check;
      assert.strictEqual(yield* Ref.get(calls), 2);
      yield* Fiber.join((yield* Ref.get(turn))!);
      assert.strictEqual(yield* stops, 0);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const container = yield* fs.readFileString(path.join(harness.state, "container"));
      assert.isTrue(container.startsWith("true\t"));
    }).pipe(
      Effect.provide(
        layerFor(harness, bin, makeServer(), options, () => Effect.flatten(Ref.get(terminals))),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(nodeLayer)),
);
