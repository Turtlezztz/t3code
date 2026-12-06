/**
 * The Docker CLI behind `ProjectContainers`: one image per distro and architecture, one container
 * per Docker project, both labelled so this install only ever touches its own.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Random ids for build folders and execs.
import * as NodeCrypto from "node:crypto";

import {
  PROJECT_CONTAINER_DETAIL_MAX_LENGTH,
  PROJECT_CONTAINER_ERROR_MAX_LENGTH,
  PROJECT_CONTAINER_REPOSITORY_LIST_MAX,
  ProjectContainerError,
  type ProjectContainerAgent,
  type ProjectContainerConfig,
  type ProjectContainerDockerStatus,
  type ProjectContainerGitHubSignInWaitResult,
  type ProjectContainerRepository,
  type ProjectContainerSnapshot,
  type ProjectId,
} from "@t3tools/contracts";
import {
  containerExecCommand,
  containerKillCommand,
  type ContainerCommand,
  type ContainerExecInput,
  type ContainerExecTarget,
} from "@t3tools/provider-core/server/ContainerExec";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import { dockerWorktreesDirectory, managedWorktreesDirectories } from "../worktreesDirectory.ts";
import { ContainerActivity } from "./ContainerActivity.ts";
import {
  CONTAINER_IDLE_STOP_AFTER,
  makeIdleTracker,
  type ActivityReading,
} from "./ContainerIdle.ts";
import { ContainerPaths } from "./ContainerPaths.ts";
import {
  directoryNameProblem,
  gitHubCloneUrl,
  lastOutputLine,
  parseCloneSource,
  parseDeviceSignInPrompt,
  parseGitHubHostsLogin,
} from "./containerCli.ts";
import {
  CONTAINER_NAME_PREFIX,
  IMAGE_REPOSITORY,
  LABEL_CONFIG,
  LABEL_PROJECT,
  LABEL_STATE,
  containerConfigHash,
  containerName,
  containerRunArgs,
  distroArchitectures,
  extraMountFolders,
  imageBuild,
  leftoverExecsKillScript,
  projectFolderName,
  sharedFolderProblem,
  sharedFolderProblemText,
  stateMarker as stateMarkerOf,
  type ContainerRunSpec,
  type DockerArchitecture,
} from "./dockerRecipe.ts";
import { linkedRepositoryLocations } from "./linkedRepository.ts";
import { ProjectContainers } from "./ProjectContainers.ts";

export interface DockerProjectContainersOptions {
  /** Prefixes the image repository and container names; tests use their own. */
  readonly namePrefix?: string;
  /** How long a running container may stay inactive before it is stopped; tests use seconds. */
  readonly idleStopAfter?: Duration.Input;
  /** How often running containers are checked for inactivity. */
  readonly idleCheckEvery?: Duration.Input;
  /** Runs after every inactivity check, so a test can wait for one. */
  readonly afterIdleCheck?: Effect.Effect<void>;
}

const AGENTS: ReadonlyArray<ProjectContainerAgent> = ["claude", "codex"];
// The file each CLI writes on Linux once signed in, inside the shared login folder.
const AGENT_CREDENTIAL_FILES: Record<ProjectContainerAgent, readonly [string, string]> = {
  claude: ["claude", ".credentials.json"],
  codex: ["codex", "auth.json"],
};
const LOOPBACK_HOST = "host.docker.internal";
// GitHub's device codes last 15 minutes.
const DEVICE_CODE_LIFETIME = Duration.minutes(15);
const SIGN_IN_PROMPT_TIMEOUT = "45 seconds";
const DETAIL_INTERVAL_MS = 400;
// How long answers about which paths a Docker project owns are reused; project events clear them.
const OWNERSHIP_TTL_MS = 2_000;
const OWNERSHIP_CACHE_MAX = 4_096;
const STALE_NOTE = "Restart the container to apply changed settings.";
const REPOSITORY_PAGES_MAX = 5;
const IDLE_CHECK_EVERY = Duration.minutes(1);
// A check that cannot read the activity in this long counts the project as active.
const IDLE_READ_TIMEOUT = "30 seconds";
// Where a Docker CLI installed outside the server's PATH usually lives.
const DOCKER_CLI_DIRECTORIES = (home: string) => [
  "/usr/local/bin",
  "/opt/homebrew/bin",
  "/usr/bin",
  `${home}/.docker/bin`,
  "/Applications/Docker.app/Contents/Resources/bin",
  `${home}/.orbstack/bin`,
  `${home}/.rd/bin`,
];

const clamp = (text: string, max: number) => {
  if (text.length <= max) return text;
  const end = splitsSurrogatePair(text, max - 1) ? max - 2 : max - 1;
  return `${text.slice(0, end)}…`;
};
const clampDetail = (text: string | null) =>
  text === null ? null : clamp(text, PROJECT_CONTAINER_DETAIL_MAX_LENGTH);
const clampError = (text: string) => clamp(text, PROJECT_CONTAINER_ERROR_MAX_LENGTH);

const describeDuration = (input: Duration.Input) => {
  const seconds = Math.round(Duration.toSeconds(input));
  const [amount, unit] = seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
};

const failure = (operation: ProjectContainerError["operation"], detail: string, cause?: unknown) =>
  new ProjectContainerError({
    operation,
    detail: clampError(detail),
    ...(cause === undefined ? {} : { cause }),
  });

const RepositoryRows = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      full_name: Schema.String,
      description: Schema.NullOr(Schema.String),
      private: Schema.Boolean,
      html_url: Schema.String,
      pushed_at: Schema.NullOr(Schema.String),
    }),
  ),
);
const decodeRepositoryRows = Schema.decodeUnknownEffect(RepositoryRows);

interface DockerCli {
  readonly path: string;
  /** The CLI's own folder first, so its credential helpers resolve as they do in a shell. */
  readonly env: NodeJS.ProcessEnv;
}

interface Prepared {
  readonly project: ProjectStore.ProjectRow & { readonly container: ProjectContainerConfig };
  readonly spec: ContainerRunSpec;
  readonly configHash: string;
  readonly build: ReturnType<typeof imageBuild>;
  readonly target: ContainerExecTarget;
  readonly home: string;
  readonly cli: DockerCli;
  /** Tracked folders outside the project folder that do not exist, so are not mounted. */
  readonly missingFolders: ReadonlyArray<string>;
}

/** One start or rebuild in flight; `building` completes once it has to build the image. */
interface Provisioning {
  readonly done: Deferred.Deferred<ContainerExecTarget, ProjectContainerError>;
  readonly building: Deferred.Deferred<void>;
}

interface SignIn {
  readonly execId: string;
  readonly target: ContainerExecTarget;
  readonly result: Deferred.Deferred<ProjectContainerGitHubSignInWaitResult>;
  readonly fiber: Fiber.Fiber<unknown, unknown>;
  cancelled: boolean;
}

/** @public */
export const make = Effect.fn("DockerProjectContainers.make")(function* (
  options: DockerProjectContainersOptions = {},
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projectService = yield* ProjectService.ProjectService;
  const taskFolders = yield* TaskFolderStore.TaskFolderStore;
  const settings = yield* ServerSettings.ServerSettingsService;
  const events = yield* OrchestrationEventStore.OrchestrationEventStore;
  const sql = yield* SqlClient.SqlClient;
  const activity = yield* ContainerActivity;
  const platform = yield* HostProcess.Platform;
  const hostHome = yield* HostProcess.HomeDirectory;
  const hostEnv = yield* HostProcess.Environment;
  const uid = (yield* HostProcess.UserId) ?? 0;
  const gid = process.getgid?.() ?? 0;

  const imageRepository =
    options.namePrefix === undefined ? IMAGE_REPOSITORY : `${options.namePrefix}-project`;
  const namePrefix = options.namePrefix ?? CONTAINER_NAME_PREFIX;
  const marker = stateMarkerOf(config.stateDir);
  const dockerRoot = path.join(config.baseDir, "docker");
  const agentsDir = path.join(dockerRoot, "agents");
  const claudeConfigDir = path.join(agentsDir, "claude");
  const codexHome = path.join(agentsDir, "codex");
  const defaultProjectsDirectory = path.join(hostHome, "t3-projects");
  // The container shares the host's network only where Docker runs natively.
  const sharesHostNetwork = platform === "linux";

  const scope = yield* Scope.make("parallel");
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
  const locks = yield* KeyedLock.make<ProjectId>();
  const clones = yield* KeyedLock.make<string>();

  const cliRef = yield* Ref.make<DockerCli | null>(null);
  const architectureRef = yield* Ref.make<DockerArchitecture | null>(null);

  const findCli = Effect.gen(function* () {
    const cached = yield* Ref.get(cliRef);
    if (cached !== null) return cached;
    const pathValue = [hostEnv.PATH ?? "", ...DOCKER_CLI_DIRECTORIES(hostHome)]
      .filter((entry) => entry !== "")
      .join(":");
    const found = yield* resolveCommandPath("docker", {
      env: { ...hostEnv, PATH: pathValue },
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.orElseSucceed(() => null),
    );
    if (found === null) return null;
    const cli: DockerCli = {
      path: found,
      env: { PATH: [path.dirname(found), hostEnv.PATH ?? ""].join(":") },
    };
    yield* Ref.set(cliRef, cli);
    return cli;
  });

  const requireCli = findCli.pipe(
    Effect.filterOrFail(
      (cli): cli is DockerCli => cli !== null,
      () => failure("docker", "Docker is not installed on this computer."),
    ),
  );

  const run = Effect.fn("DockerProjectContainers.run")(function* (
    operation: ProjectContainerError["operation"],
    command: ContainerCommand,
    runOptions: { readonly timeout?: Duration.Input; readonly cwd?: string } = {},
  ) {
    const cli = yield* requireCli;
    return yield* runner
      .run({
        command: command.command,
        args: command.args,
        env: cli.env,
        timeout: runOptions.timeout ?? "60 seconds",
        maxOutputBytes: 4 * 1024 * 1024,
        outputMode: "truncate",
        ...(runOptions.cwd === undefined ? {} : { cwd: runOptions.cwd }),
      })
      .pipe(Effect.mapError((cause) => failure(operation, "Could not run Docker.", cause)));
  });

  const docker = (
    operation: ProjectContainerError["operation"],
    args: ReadonlyArray<string>,
    runOptions?: { readonly timeout?: Duration.Input },
  ) => Effect.flatMap(requireCli, (cli) => run(operation, { command: cli.path, args }, runOptions));

  /** Fails with the CLI's own last line when it exits non-zero. */
  const dockerOk = (
    operation: ProjectContainerError["operation"],
    args: ReadonlyArray<string>,
    what: string,
    runOptions?: { readonly timeout?: Duration.Input },
  ) =>
    docker(operation, args, runOptions).pipe(
      Effect.flatMap((result) =>
        result.code === 0
          ? Effect.succeed(result.stdout)
          : Effect.fail(
              failure(
                operation,
                `${what}: ${lastOutputLine(result.stderr) ?? lastOutputLine(result.stdout) ?? `exit code ${result.code}`}`,
              ),
            ),
      ),
    );

  const dockerStatus: ProjectContainers["Service"]["dockerStatus"] = Effect.gen(function* () {
    const unavailable = (reason: string, version: string | null = null) =>
      ({
        available: false,
        version,
        architecture: null,
        reason,
        defaultProjectsDirectory,
      }) satisfies ProjectContainerDockerStatus;
    if (platform === "win32") {
      return unavailable(
        "Docker projects need macOS or Linux. Windows paths cannot be mounted at the same place inside a Linux container.",
      );
    }
    const cli = yield* findCli;
    if (cli === null) {
      return unavailable(
        "Docker is not installed, or its `docker` command is not on this server's PATH. Install Docker Desktop or Docker Engine, then try again.",
      );
    }
    const result = yield* run(
      "docker",
      {
        command: cli.path,
        args: ["version", "--format", "{{.Server.Version}}|{{.Server.Arch}}|{{.Server.Os}}"],
      },
      { timeout: "20 seconds" },
    ).pipe(Effect.option);
    if (Option.isNone(result) || result.value.code !== 0) {
      const said = Option.isSome(result) ? result.value.stderr : "";
      return unavailable(
        /daemon|connect|socket|pipe/i.test(said) || Option.isNone(result)
          ? "Docker is installed but not running. Start Docker Desktop or the Docker service, then try again."
          : `Docker did not answer: ${lastOutputLine(said) ?? "unknown error"}`,
      );
    }
    const [version = "", arch = "", os = ""] = result.value.stdout.trim().split("|");
    if (os !== "linux") {
      return unavailable(
        `Docker runs ${os || "unknown"} containers. Switch it to Linux containers.`,
        version,
      );
    }
    const architecture =
      arch === "arm64" || arch === "aarch64"
        ? "arm64"
        : arch === "amd64" || arch === "x86_64"
          ? "amd64"
          : null;
    if (architecture === null) {
      return unavailable(`Docker's architecture (${arch}) is not supported.`, version);
    }
    yield* Ref.set(architectureRef, architecture);
    return {
      available: true,
      version: version === "" ? null : version,
      architecture,
      reason: null,
      defaultProjectsDirectory,
    } satisfies ProjectContainerDockerStatus;
  }).pipe(Effect.withSpan("DockerProjectContainers.dockerStatus"));

  const requireArchitecture = Effect.gen(function* () {
    const cached = yield* Ref.get(architectureRef);
    if (cached !== null) return cached;
    const status = yield* dockerStatus;
    if (!status.available || status.architecture === null) {
      return yield* failure("docker", status.reason ?? "Docker is not available.");
    }
    return status.architecture;
  });

  const snapshots = yield* Ref.make(new Map<ProjectId, ProjectContainerSnapshot>());
  const changes = yield* PubSub.unbounded<ReadonlyArray<ProjectContainerSnapshot>>();
  const busy = new Set<ProjectId>();
  // What a running container should still say, such as which folders it could not share.
  const notes = new Map<ProjectId, string>();
  // Running containers created with other settings: they keep running until restarted.
  const stale = new Set<ProjectId>();
  // Stopped for inactivity: their snapshot says so until they start again.
  const idleStopped = new Set<ProjectId>();
  const idleStopAfter = options.idleStopAfter ?? CONTAINER_IDLE_STOP_AFTER;
  const idleNote = clampDetail(`Stopped after ${describeDuration(idleStopAfter)} of inactivity.`);
  const runningDetail = (projectId: ProjectId) =>
    clampDetail(
      [stale.has(projectId) ? STALE_NOTE : null, notes.get(projectId) ?? null]
        .filter((part) => part !== null)
        .join(" ") || null,
    );
  const lastDetailAt = new Map<ProjectId, number>();
  let sequence = 0;

  const list = Ref.get(snapshots).pipe(Effect.map((current) => [...current.values()]));
  const publish = Effect.flatMap(list, (current) => PubSub.publish(changes, current));

  const blankSnapshot = (projectId: ProjectId): ProjectContainerSnapshot => ({
    projectId,
    phase: "missing",
    detail: null,
    error: null,
    containerName: containerName(projectId, config.stateDir, namePrefix),
    image: null,
    github: { state: "unknown", login: null },
    agents: AGENTS.map((agent) => ({ agent, signedIn: false })),
    sequence: 0,
  });

  const update = (projectId: ProjectId, patch: Partial<ProjectContainerSnapshot>) =>
    Ref.modify(snapshots, (current) => {
      const existing = current.get(projectId) ?? blankSnapshot(projectId);
      const merged = { ...existing, ...patch };
      if (
        merged.phase === existing.phase &&
        merged.detail === existing.detail &&
        merged.error === existing.error &&
        merged.image === existing.image &&
        merged.containerName === existing.containerName &&
        merged.github.state === existing.github.state &&
        merged.github.login === existing.github.login &&
        merged.agents.every(
          (entry, index) => entry.signedIn === existing.agents[index]?.signedIn,
        ) &&
        current.has(projectId)
      ) {
        return [false, current] as const;
      }
      const next = new Map(current);
      next.set(projectId, { ...merged, sequence: ++sequence });
      return [true, next] as const;
    }).pipe(Effect.flatMap((changed) => (changed ? publish : Effect.void)));

  /** At most a few times a second: a build prints thousands of lines. */
  const progress = Effect.fnUntraced(function* (projectId: ProjectId, line: string) {
    const now = yield* Clock.currentTimeMillis;
    if (now - (lastDetailAt.get(projectId) ?? 0) < DETAIL_INTERVAL_MS) return;
    lastDetailAt.set(projectId, now);
    yield* update(projectId, { detail: clampDetail(line) });
  });

  const readAccounts = Effect.fn("DockerProjectContainers.readAccounts")(function* (home: string) {
    const homeExists = yield* fileSystem.exists(home).pipe(Effect.orElseSucceed(() => false));
    const hosts = yield* fileSystem
      .readFileString(path.join(home, ".config", "gh", "hosts.yml"))
      .pipe(Effect.orElseSucceed(() => ""));
    const login = parseGitHubHostsLogin(hosts);
    const agents = yield* Effect.forEach(AGENTS, (agent) =>
      fileSystem.exists(path.join(agentsDir, ...AGENT_CREDENTIAL_FILES[agent])).pipe(
        Effect.orElseSucceed(() => false),
        Effect.map((signedIn) => ({ agent, signedIn })),
      ),
    );
    return {
      github:
        login !== null
          ? { state: "signed-in" as const, login }
          : { state: homeExists ? ("signed-out" as const) : ("unknown" as const), login: null },
      agents,
    };
  });

  const projectHome = (projectId: ProjectId) =>
    path.join(dockerRoot, "projects", projectFolderName(projectId), "home");

  const dockerProjects = projectStore.list().pipe(
    Effect.map((rows) =>
      rows.filter(
        (row): row is ProjectStore.ProjectRow & { readonly container: ProjectContainerConfig } =>
          row.deletedAt === null && row.container !== null && row.container !== undefined,
      ),
    ),
    Effect.mapError((cause) => failure("project", "Could not read the projects.", cause)),
  );

  const readProject = Effect.fn("DockerProjectContainers.readProject")(function* (
    projectId: ProjectId,
  ) {
    const row = yield* projectStore
      .get(projectId)
      .pipe(Effect.mapError((cause) => failure("project", "Could not read the project.", cause)));
    if (Option.isNone(row) || row.value.deletedAt !== null) return null;
    return row.value;
  });

  // Symlinks resolve on the nearest existing ancestor, as git does.
  const realLocation = (target: string): Effect.Effect<string> =>
    fileSystem.realPath(target).pipe(
      Effect.catch(() => {
        const parent = path.dirname(target);
        return parent === target
          ? Effect.succeed(target)
          : Effect.map(realLocation(parent), (real) => path.join(real, path.basename(target)));
      }),
    );

  const managedRoots = settings.getSettings.pipe(
    Effect.orElseSucceed(() => ({ worktreesDirectory: "", previousWorktreesDirectories: [] })),
    Effect.map((current) =>
      managedWorktreesDirectories(current, config.worktreesDir, path, hostHome),
    ),
  );

  const guarded = { home: hostHome, dataDirs: [config.baseDir, config.stateDir] };
  /** Checked as given and with symlinks resolved. */
  const tooWide = Effect.fnUntraced(function* (folder: string) {
    return (
      sharedFolderProblem(path, folder, guarded) ??
      sharedFolderProblem(path, yield* realLocation(folder), guarded)
    );
  });

  const prepare = Effect.fn("DockerProjectContainers.prepare")(function* (
    project: ProjectStore.ProjectRow & { readonly container: ProjectContainerConfig },
  ) {
    const cli = yield* requireCli;
    const hostArchitecture = yield* requireArchitecture;
    const architecture =
      project.container.architecture === "native"
        ? hostArchitecture
        : project.container.architecture;
    if (!distroArchitectures(project.container.distro).includes(architecture)) {
      return yield* failure(
        "build",
        `${project.container.distro === "archlinux" ? "Arch Linux" : project.container.distro} has no official ${architecture} image. Pick the amd64 architecture (emulated on this computer) or another distribution.`,
      );
    }
    const build = imageBuild(
      { distro: project.container.distro, architecture, uid, gid },
      imageRepository,
    );
    const home = projectHome(project.projectId);
    // Only this project's part of each worktrees folder: other projects' worktrees stay out.
    const shared = [
      project.workspaceRoot,
      ...(yield* managedRoots).map((root) =>
        dockerWorktreesDirectory(path, root, project.projectId),
      ),
      home,
      agentsDir,
    ];
    for (const folder of [...shared, config.attachmentsDir]) {
      const problem = yield* tooWide(folder);
      if (problem !== null) {
        return yield* failure(
          "create",
          `${sharedFolderProblemText(folder, problem)} ${folder === project.workspaceRoot ? "Pick another project folder." : "Change it in Settings → Worktrees."}`,
        );
      }
    }
    // Folders someone added from elsewhere: a thread hands them to the agent too.
    const extra: Array<string> = [];
    const missingFolders: Array<string> = [];
    for (const folder of extraMountFolders(
      path,
      project.trackedFolders.map((entry) => entry.path),
      [...shared, config.attachmentsDir],
    )) {
      const real = yield* realLocation(folder);
      const problem = yield* tooWide(folder);
      if (problem !== null) {
        return yield* failure(
          "create",
          `${sharedFolderProblemText(folder, problem)} Remove it from the project's folders.`,
        );
      }
      if (yield* fileSystem.exists(real).pipe(Effect.orElseSucceed(() => false))) {
        extra.push(folder);
      } else {
        missingFolders.push(folder);
      }
    }
    const writable = [...shared, ...extra];
    const spec: ContainerRunSpec = {
      name: containerName(project.projectId, config.stateDir, namePrefix),
      image: build.tag,
      platform: build.platform,
      projectId: project.projectId,
      stateMarker: marker,
      user: `${uid}:${gid}`,
      mounts: [
        ...[...new Set(writable)].map((mountPath) => ({ path: mountPath, readOnly: false })),
        { path: config.attachmentsDir, readOnly: true },
      ],
      bridge: sharesHostNetwork ? null : { publishedPorts: project.container.publishedPorts ?? [] },
    };
    const target: ContainerExecTarget = {
      dockerPath: cli.path,
      containerName: spec.name,
      user: spec.user,
      home,
      claudeConfigDir,
      codexHome,
      loopbackHost: sharesHostNetwork ? null : LOOPBACK_HOST,
    };
    return {
      project,
      spec,
      configHash: containerConfigHash(spec),
      build,
      target,
      home,
      cli,
      missingFolders,
    } satisfies Prepared;
  });

  const requireDockerProject = Effect.fn("DockerProjectContainers.requireDockerProject")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* readProject(projectId);
    if (project === null) return yield* failure("project", "The project was not found.");
    if (project.container === null || project.container === undefined) {
      return yield* failure("project", "This project does not run in a Docker container.");
    }
    return project as ProjectStore.ProjectRow & { readonly container: ProjectContainerConfig };
  });

  interface ContainerState {
    readonly running: boolean;
    readonly configHash: string;
    readonly stateMarker: string;
  }

  const inspectContainer = Effect.fn("DockerProjectContainers.inspectContainer")(function* (
    name: string,
  ) {
    const result = yield* docker("docker", [
      "inspect",
      "--type",
      "container",
      "--format",
      `{{.State.Running}}\t{{index .Config.Labels "${LABEL_CONFIG}"}}\t{{index .Config.Labels "${LABEL_STATE}"}}`,
      name,
    ]);
    if (result.code !== 0) {
      if (/no such (object|container)/i.test(result.stderr)) return null;
      return yield* failure(
        "docker",
        `Docker could not inspect the container: ${lastOutputLine(result.stderr) ?? "unknown error"}`,
      );
    }
    const [running = "", configHash = "", stateMarker = ""] = result.stdout.trim().split("\t");
    return { running: running === "true", configHash, stateMarker } satisfies ContainerState;
  });

  const imageExists = (tag: string) =>
    docker("build", ["image", "inspect", "--format", "{{.Id}}", tag]).pipe(
      Effect.map((result) => (result.code === 0 ? result.stdout.trim() : null)),
    );

  /** Runs a Docker command, feeding each output line to `onLine`; fails with the last lines. */
  const stream = Effect.fn("DockerProjectContainers.stream")(function* (
    operation: ProjectContainerError["operation"],
    command: ContainerCommand,
    onLine: (line: string) => Effect.Effect<void>,
    what: string,
    cwd?: string,
  ) {
    const cli = yield* requireCli;
    const child = yield* spawner
      .spawn(
        ChildProcess.make(command.command, command.args, {
          env: cli.env,
          extendEnv: true,
          forceKillAfter: "2 seconds",
          ...(cwd === undefined ? {} : { cwd }),
        }),
      )
      .pipe(Effect.mapError((cause) => failure(operation, "Could not run Docker.", cause)));
    const tail: Array<string> = [];
    yield* child.all.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.flatMap((line) => Stream.fromIterable(line.split("\r"))),
      Stream.map((line) => line.trim()),
      Stream.filter((line) => line !== ""),
      Stream.runForEach((line) => {
        tail.push(line);
        if (tail.length > 20) tail.shift();
        return onLine(line);
      }),
      Effect.ignore,
    );
    const code = yield* child.exitCode.pipe(
      Effect.mapError((cause) => failure(operation, "Could not run Docker.", cause)),
    );
    if (code !== 0) {
      const meaningful = tail.filter((line) => !/^#\d+ (DONE|CACHED)/.test(line)).slice(-6);
      return yield* failure(operation, `${what}: ${meaningful.join("\n") || `exit code ${code}`}`);
    }
  }, Effect.scoped);

  /** Older recipes' images for the same distro and architecture, unless a container uses one. */
  const removeStaleImages = Effect.fn("DockerProjectContainers.removeStaleImages")(
    function* (prepared: Prepared) {
      const [, tag = ""] = prepared.build.tag.split(":");
      const family = tag.slice(0, tag.lastIndexOf("-") + 1);
      const listed = yield* docker("build", [
        "image",
        "ls",
        "--format",
        "{{.Tag}}",
        imageRepository,
      ]);
      const stale = listed.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith(family) && line !== tag);
      for (const staleTag of stale) {
        yield* docker("build", ["image", "rm", `${imageRepository}:${staleTag}`]);
      }
    },
    (effect) => Effect.ignore(effect),
  );

  const buildImage = Effect.fn("DockerProjectContainers.buildImage")(function* (
    prepared: Prepared,
    fresh: boolean,
  ) {
    const { build } = prepared;
    const projectId = prepared.project.projectId;
    const contextDir = path.join(dockerRoot, "build", NodeCrypto.randomUUID());
    yield* Effect.acquireUseRelease(
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(contextDir, { recursive: true });
        for (const [name, content] of Object.entries(build.context)) {
          yield* fileSystem.writeFileString(path.join(contextDir, name), content);
        }
      }).pipe(
        Effect.mapError((cause) => failure("build", "Could not write the image recipe.", cause)),
      ),
      () =>
        stream(
          "build",
          {
            command: prepared.cli.path,
            args: [
              "build",
              "--progress=plain",
              "--platform",
              build.platform,
              ...Object.entries(build.buildArgs).flatMap(([name, value]) => [
                "--build-arg",
                `${name}=${value}`,
              ]),
              ...(fresh ? ["--pull", "--no-cache"] : []),
              "--tag",
              build.tag,
              contextDir,
            ],
          },
          (line) => progress(projectId, line),
          "The image could not be built",
        ),
      () => fileSystem.remove(contextDir, { recursive: true }).pipe(Effect.ignore),
    );
    yield* removeStaleImages(prepared);
  });

  const seedHome = Effect.fn("DockerProjectContainers.seedHome")(function* (home: string) {
    const gitconfig = path.join(home, ".gitconfig");
    if (yield* fileSystem.exists(gitconfig).pipe(Effect.orElseSucceed(() => true))) return;
    const read = (key: string) =>
      runner
        .run({ command: "git", args: ["config", "--global", "--get", key], timeout: "5 seconds" })
        .pipe(
          Effect.map((result) => (result.code === 0 ? result.stdout.trim() : "")),
          Effect.orElseSucceed(() => ""),
        );
    const name = yield* read("user.name");
    const email = yield* read("user.email");
    const quote = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
    const lines = [
      ...(name === "" && email === "" ? [] : ["[user]"]),
      ...(name === "" ? [] : [`\tname = ${quote(name)}`]),
      ...(email === "" ? [] : [`\temail = ${quote(email)}`]),
    ];
    yield* fileSystem.writeFileString(gitconfig, lines.length === 0 ? "" : `${lines.join("\n")}\n`);
  });

  const createHostFolders = (prepared: Prepared) =>
    Effect.forEach(
      [...prepared.spec.mounts.map((mount) => mount.path), claudeConfigDir, codexHome],
      (folder) => fileSystem.makeDirectory(folder, { recursive: true }),
      { discard: true },
    ).pipe(
      Effect.andThen(seedHome(prepared.home)),
      Effect.mapError((cause) => failure("create", "Could not create the shared folders.", cause)),
    );

  const refreshAccounts = (projectId: ProjectId) =>
    readAccounts(projectHome(projectId)).pipe(
      Effect.flatMap((accounts) => update(projectId, accounts)),
    );

  /** Builds what is missing and starts the container. Runs under the project's lock. */
  const startLocked = Effect.fn("DockerProjectContainers.startLocked")(function* (
    prepared: Prepared,
    rebuild: boolean,
    building: Deferred.Deferred<void>,
  ) {
    const projectId = prepared.project.projectId;
    const { spec } = prepared;
    busy.add(projectId);
    idleStopped.delete(projectId);
    yield* Effect.gen(function* () {
      yield* update(projectId, {
        image: prepared.build.tag,
        containerName: spec.name,
        error: null,
      });
      let state = yield* inspectContainer(spec.name);
      if (state !== null && state.stateMarker !== marker) {
        return yield* failure(
          "create",
          `A container named ${spec.name} exists that this T3 Code server did not create. Remove it, then try again.`,
        );
      }
      // A running container is never replaced for changed settings: that would end the work
      // inside it. It says it is stale, and the next start after a stop applies them.
      if (
        state !== null &&
        (rebuild || (!state.running && state.configHash !== prepared.configHash))
      ) {
        yield* update(projectId, { phase: "creating", detail: "Replacing the container" });
        yield* dockerOk(
          "remove",
          ["rm", "-f", spec.name],
          "The old container could not be removed",
        );
        state = null;
      }
      if (state === null) {
        if (rebuild || (yield* imageExists(prepared.build.tag)) === null) {
          yield* update(projectId, { phase: "building", detail: "Building the image" });
          yield* Deferred.succeed(building, undefined);
          yield* buildImage(prepared, rebuild);
        }
        yield* update(projectId, { phase: "creating", detail: "Creating the container" });
        yield* createHostFolders(prepared);
        yield* dockerOk("create", containerRunArgs(spec), "The container could not be created");
      } else if (!state.running) {
        yield* update(projectId, { phase: "starting", detail: "Starting the container" });
        yield* createHostFolders(prepared);
        yield* dockerOk("start", ["start", spec.name], "The container could not be started");
      }
      const accounts = yield* readAccounts(prepared.home);
      const missing =
        prepared.missingFolders.length === 0
          ? null
          : `Not shared, since missing on this computer: ${prepared.missingFolders.join(", ")}`;
      if (missing === null) {
        notes.delete(projectId);
      } else {
        notes.set(projectId, missing);
        yield* Effect.logWarning(missing, { projectId });
      }
      if (state?.running === true && state.configHash !== prepared.configHash) {
        stale.add(projectId);
      } else {
        stale.delete(projectId);
      }
      yield* update(projectId, {
        phase: "running",
        detail: runningDetail(projectId),
        error: null,
        ...accounts,
      });
    }).pipe(
      Effect.tapError((error) =>
        update(projectId, {
          phase: error.operation === "docker" ? "unavailable" : "failed",
          detail: null,
          error: error.detail,
        }),
      ),
      Effect.onInterrupt(() =>
        update(projectId, { phase: "failed", detail: null, error: "Stopped before it finished." }),
      ),
      Effect.ensuring(Effect.sync(() => busy.delete(projectId))),
    );
    return prepared.target;
  });

  /** This install's container when it runs, with whatever settings it was created with. */
  const runningContainer = (prepared: Prepared) =>
    inspectContainer(prepared.spec.name).pipe(
      Effect.map((state) =>
        state !== null && state.running && state.stateMarker === marker ? state : null,
      ),
    );

  /** Uses a running container as it is, saying so when it runs with older settings. */
  const useRunning = Effect.fn("DockerProjectContainers.useRunning")(function* (
    prepared: Prepared,
    state: ContainerState,
  ) {
    const projectId = prepared.project.projectId;
    const isStale = state.configHash !== prepared.configHash;
    if (isStale !== stale.has(projectId)) {
      if (isStale) stale.add(projectId);
      else stale.delete(projectId);
      yield* update(projectId, { detail: runningDetail(projectId) });
    }
    yield* awaitLeftoverSweep(projectId);
    return prepared.target;
  });

  const ifRunning = Effect.fnUntraced(function* (prepared: Prepared) {
    const state = yield* runningContainer(prepared);
    return state === null ? null : yield* useRunning(prepared, state);
  });

  // Execs a previous server left running in its containers (it crashed or was killed) end before
  // this one hands a running container to anyone.
  const leftoversListed = Deferred.makeUnsafe<void>();
  const leftoverSweeps = new Map<string, Deferred.Deferred<void>>();
  const awaitLeftoverSweep = Effect.fn("DockerProjectContainers.awaitLeftoverSweep")(
    function* (projectId: ProjectId) {
      yield* Deferred.await(leftoversListed);
      const sweep = leftoverSweeps.get(projectId);
      if (sweep !== undefined) yield* Deferred.await(sweep);
    },
    Effect.timeoutOption("30 seconds"),
    Effect.asVoid,
  );

  const sweepLeftovers = Effect.gen(function* () {
    const listed = yield* dockerOk(
      "docker",
      [
        "ps",
        "--no-trunc",
        "--filter",
        `label=${LABEL_STATE}=${marker}`,
        "--format",
        `{{.Names}}\t{{.Label "${LABEL_PROJECT}"}}`,
      ],
      "Docker could not list the containers",
    );
    const running = listed
      .split("\n")
      .map((line) => line.trim().split("\t"))
      .flatMap(([name = "", projectId = ""]) => (name === "" ? [] : [{ name, projectId }]));
    for (const { projectId } of running) leftoverSweeps.set(projectId, Deferred.makeUnsafe());
    yield* Deferred.succeed(leftoversListed, undefined);
    yield* Effect.forEach(
      running,
      ({ name, projectId }) =>
        docker(
          "exec",
          ["exec", "--user", `${uid}:${gid}`, name, "sh", "-c", leftoverExecsKillScript],
          { timeout: "30 seconds" },
        ).pipe(
          Effect.ignore,
          Effect.ensuring(Deferred.succeed(leftoverSweeps.get(projectId)!, undefined)),
        ),
      { concurrency: 4, discard: true },
    );
  }).pipe(
    Effect.ensuring(Deferred.succeed(leftoversListed, undefined)),
    Effect.ignoreCause({ log: true }),
    Effect.withSpan("DockerProjectContainers.sweepLeftovers"),
  );

  const provisioning = new Map<ProjectId, Provisioning>();

  const idle = makeIdleTracker<ProjectId>(idleStopAfter);
  // Completes when an idle stop that has begun ends, stopped or not.
  const idleStopping = new Map<ProjectId, Deferred.Deferred<void>>();
  /**
   * Counts the project as active while `effect` runs. Marked before it waits for an idle stop
   * already under way, so that stop either sees it and keeps the container, or finishes first
   * and `effect` starts the container again.
   */
  const whileActive = <A, E, R>(projectId: ProjectId, effect: Effect.Effect<A, E, R>) =>
    idle.whileBusy(
      projectId,
      Effect.suspend(() => {
        const stopping = idleStopping.get(projectId);
        return stopping === undefined ? effect : Effect.andThen(Deferred.await(stopping), effect);
      }),
    );

  /**
   * The project's one start (or a rebuild, which queues behind it), run detached from every
   * caller, so a client leaving mid-build does not leave half an image.
   */
  const provision = (prepared: Prepared, rebuild: boolean) =>
    Effect.suspend(() => {
      const projectId = prepared.project.projectId;
      const existing = provisioning.get(projectId);
      if (existing !== undefined && !rebuild) return Effect.succeed(existing);
      const entry: Provisioning = {
        done: Deferred.makeUnsafe(),
        building: Deferred.makeUnsafe(),
      };
      provisioning.set(projectId, entry);
      const job = rebuild
        ? cancelSignIn(projectId).pipe(Effect.andThen(startLocked(prepared, true, entry.building)))
        : Effect.gen(function* () {
            // A caller that waited for another's start finds it running and starts nothing.
            const running = yield* ifRunning(prepared);
            if (running !== null) return running;
            return yield* startLocked(prepared, false, entry.building);
          });
      // A start must not race the sweep, which would end what it starts.
      return locks.withLock(projectId, Effect.andThen(awaitLeftoverSweep(projectId), job)).pipe(
        Effect.exit,
        Effect.flatMap((exit) => Deferred.done(entry.done, exit)),
        Effect.ensuring(
          Effect.sync(() => {
            if (provisioning.get(projectId) === entry) provisioning.delete(projectId);
          }),
        ),
        Effect.forkIn(scope),
        Effect.as(entry),
      );
    });

  /** Waits for the whole start, a build included. For the person's own actions. */
  const waitForContainer = Effect.fn("DockerProjectContainers.waitForContainer")(function* (
    project: ProjectStore.ProjectRow & { readonly container: ProjectContainerConfig },
  ) {
    const prepared = yield* prepare(project);
    const running = yield* ifRunning(prepared);
    if (running !== null) return running;
    return yield* Deferred.await((yield* provision(prepared, false)).done);
  });

  /**
   * Creates or starts the container inline (seconds), but never waits for an image build: a
   * turn resolves this inside the orchestrator's lock. A build goes on in the background.
   */
  const ensurePrepared = Effect.fn("DockerProjectContainers.ensure")(function* (
    prepared: Prepared,
  ) {
    const running = yield* ifRunning(prepared);
    if (running !== null) return running;
    const entry = yield* provision(prepared, false);
    return yield* Effect.raceFirst(
      Deferred.await(entry.done),
      Deferred.await(entry.building).pipe(
        Effect.andThen(
          Effect.fail(
            failure(
              "build",
              "This project's container is still being set up (building its image). Try again when it is running.",
            ),
          ),
        ),
      ),
    );
  });

  const ensureForProject: ProjectContainers["Service"]["ensureForProject"] = Effect.fn(
    "DockerProjectContainers.ensureForProject",
  )(function* (projectId) {
    const project = yield* readProject(projectId);
    if (project === null || project.container === null || project.container === undefined) {
      return Option.none();
    }
    const dockerProject = project as ProjectStore.ProjectRow & {
      readonly container: ProjectContainerConfig;
    };
    return Option.some(
      yield* whileActive(projectId, Effect.flatMap(prepare(dockerProject), ensurePrepared)),
    );
  });

  /** The Docker project owning `cwd`; a lookup that fails fails this, never reads as "none". */
  const projectForPath = Effect.fn("DockerProjectContainers.projectForPath")(function* (
    cwd: string,
  ) {
    if (!path.isAbsolute(cwd)) return null;
    const lexical = path.resolve(cwd);
    const real = yield* realLocation(lexical);
    const within = (root: string) =>
      realLocation(path.resolve(root)).pipe(
        Effect.map(
          (realRoot) => isWithinRoot(path, real, realRoot) || isWithinRoot(path, lexical, root),
        ),
      );
    const projects = yield* dockerProjects;
    if (projects.length === 0) return null;
    for (const root of yield* managedRoots) {
      for (const project of projects) {
        if (yield* within(dockerWorktreesDirectory(path, root, project.projectId))) return project;
      }
    }
    const owner = Effect.fnUntraced(function* (inside: (root: string) => Effect.Effect<boolean>) {
      for (const project of projects) {
        if (yield* inside(project.workspaceRoot)) return project;
      }
      for (const project of projects) {
        for (const folder of project.trackedFolders) {
          if (yield* inside(folder.path)) return project;
        }
      }
      return null;
    });
    const owning = yield* owner(within);
    if (owning !== null) return owning;
    const taskFolder = yield* taskFolders
      .findContaining(lexical)
      .pipe(
        Effect.mapError((cause) => failure("project", "Could not read the task folders.", cause)),
      );
    if (taskFolder !== null) {
      return projects.find((project) => project.projectId === taskFolder.projectId) ?? null;
    }
    const threads = yield* sql<{ readonly worktreePath: string; readonly projectId: string }>`
      SELECT DISTINCT
        json_extract(payload_json, '$.worktreePath') AS "worktreePath",
        project_id AS "projectId"
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND json_extract(payload_json, '$.worktreePath') IS NOT NULL
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => failure("project", "Could not read the threads.", cause)),
    );
    for (const thread of threads) {
      const project = projects.find((candidate) => candidate.projectId === thread.projectId);
      if (project === undefined || !path.isAbsolute(thread.worktreePath)) continue;
      if (yield* within(thread.worktreePath)) return project;
    }
    // A worktree no record names yet, such as one a setup script opens right after it was added:
    // its `.git` file still leads to the repository it belongs to.
    const locations = yield* linkedRepositoryLocations(real).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    for (const location of locations) {
      const realLocationOf = yield* realLocation(location);
      const found = yield* owner((root) =>
        realLocation(path.resolve(root)).pipe(
          Effect.map((realRoot) => isWithinRoot(path, realLocationOf, realRoot)),
        ),
      );
      if (found !== null) return found;
    }
    return null;
  });

  // Host Git asks for every command it runs, so answers are reused briefly.
  let dockerProjectCount: { readonly count: number; readonly at: number } | null = null;
  const ownership = new Map<string, { readonly owned: boolean; readonly at: number }>();
  const forgetOwnership = Effect.sync(() => {
    dockerProjectCount = null;
    ownership.clear();
  });

  // Untraced: a hot path, asked before every host Git command.
  const ownsPath: (cwd: string) => Effect.Effect<boolean> = Effect.fnUntraced(
    function* (cwd: string) {
      const now = yield* Clock.currentTimeMillis;
      if (dockerProjectCount === null || now - dockerProjectCount.at > OWNERSHIP_TTL_MS) {
        dockerProjectCount = { count: (yield* dockerProjects).length, at: now };
      }
      if (dockerProjectCount.count === 0) return false;
      const resolved = path.resolve(cwd);
      const known = ownership.get(resolved);
      if (known !== undefined && now - known.at <= OWNERSHIP_TTL_MS) return known.owned;
      const owned = (yield* projectForPath(resolved)) !== null;
      if (ownership.size >= OWNERSHIP_CACHE_MAX) ownership.clear();
      ownership.set(resolved, { owned, at: now });
      return owned;
    },
    // Fails closed: a path whose owner cannot be found is treated as a container's.
    (effect, cwd) =>
      Effect.catchCause(effect, (cause) =>
        Effect.logWarning("Could not tell whether a path belongs to a Docker project", {
          cwd,
          cause,
        }).pipe(Effect.as(true)),
      ),
  );

  yield* (yield* ContainerPaths).install({
    ownsPath,
    projectOfPath: (cwd) =>
      projectForPath(path.resolve(cwd)).pipe(
        Effect.map((project) => (project === null ? null : project.projectId)),
      ),
  });

  const ensureForPath: ProjectContainers["Service"]["ensureForPath"] = Effect.fn(
    "DockerProjectContainers.ensureForPath",
  )(function* (cwd) {
    const project = yield* projectForPath(cwd);
    if (project === null) return Option.none();
    return yield* whileActive(project.projectId, ensureOwned(project, cwd));
  });

  const ensureOwned = Effect.fn("DockerProjectContainers.ensureOwned")(function* (
    project: ProjectStore.ProjectRow & { readonly container: ProjectContainerConfig },
    cwd: string,
  ) {
    const prepared = yield* prepare(project);
    // Such as a worktree made before worktrees moved into the project's own folder.
    const lexical = path.resolve(cwd);
    const real = yield* realLocation(lexical);
    const mounted = yield* Effect.forEach(prepared.spec.mounts, (mount) =>
      realLocation(mount.path).pipe(
        Effect.map(
          (realMount) =>
            isWithinRoot(path, lexical, mount.path) || isWithinRoot(path, real, realMount),
        ),
      ),
    );
    if (!mounted.includes(true)) {
      return yield* failure(
        "project",
        `${cwd} belongs to this Docker project but is not shared with its container, so nothing can run there. Create a new worktree for the thread.`,
      );
    }
    return Option.some(yield* ensurePrepared(prepared));
  });

  const signIns = new Map<ProjectId, SignIn>();

  const killExec = (target: ContainerExecTarget, execId: string) =>
    run("exec", containerKillCommand(target, execId), { timeout: "15 seconds" }).pipe(
      Effect.ignore,
    );

  const cancelSignIn = Effect.fn("DockerProjectContainers.cancelSignIn")(function* (
    projectId: ProjectId,
  ) {
    const signIn = signIns.get(projectId);
    if (signIn === undefined || (yield* Deferred.isDone(signIn.result))) return false;
    signIn.cancelled = true;
    yield* killExec(signIn.target, signIn.execId);
    yield* Fiber.interrupt(signIn.fiber);
    yield* Deferred.succeed(signIn.result, { status: "cancelled", login: null });
    return true;
  });

  const start: ProjectContainers["Service"]["start"] = Effect.fn("DockerProjectContainers.start")(
    function* (projectId) {
      const project = yield* requireDockerProject(projectId);
      yield* whileActive(projectId, waitForContainer(project));
      return { applied: true };
    },
  );

  /** Stops the container when it runs. Runs under the project's lock. */
  const stopLocked = Effect.fn("DockerProjectContainers.stopLocked")(function* (
    projectId: ProjectId,
    reason: "asked" | "idle",
  ) {
    const name = containerName(projectId, config.stateDir, namePrefix);
    yield* cancelSignIn(projectId);
    const state = yield* inspectContainer(name);
    if (state === null || state.stateMarker !== marker || !state.running) return false;
    yield* dockerOk("stop", ["stop", "--time", "5", name], "The container could not be stopped", {
      timeout: "60 seconds",
    });
    stale.delete(projectId);
    if (reason === "idle") idleStopped.add(projectId);
    else idleStopped.delete(projectId);
    yield* update(projectId, {
      phase: "stopped",
      detail: reason === "idle" ? idleNote : null,
      error: null,
    });
    return true;
  });

  const stop: ProjectContainers["Service"]["stop"] = Effect.fn("DockerProjectContainers.stop")(
    function* (projectId) {
      yield* requireDockerProject(projectId);
      return yield* locks.withLock(
        projectId,
        Effect.gen(function* () {
          const applied = yield* stopLocked(projectId, "asked");
          if (!applied) yield* refreshProjects;
          return { applied };
        }),
      );
    },
  );

  const rebuild: ProjectContainers["Service"]["rebuild"] = Effect.fn(
    "DockerProjectContainers.rebuild",
  )(function* (projectId) {
    const project = yield* requireDockerProject(projectId);
    yield* whileActive(
      projectId,
      Effect.gen(function* () {
        const prepared = yield* prepare(project);
        yield* Deferred.await((yield* provision(prepared, true)).done);
      }),
    );
    return { applied: true };
  });

  const removeContainer = Effect.fn("DockerProjectContainers.removeContainer")(function* (
    projectId: ProjectId,
  ) {
    yield* cancelSignIn(projectId);
    const name = containerName(projectId, config.stateDir, namePrefix);
    const state = yield* inspectContainer(name);
    if (state === null || state.stateMarker !== marker) return false;
    yield* dockerOk("remove", ["rm", "-f", name], "The container could not be removed");
    return true;
  });

  const remove: ProjectContainers["Service"]["remove"] = Effect.fn(
    "DockerProjectContainers.remove",
  )(function* (projectId) {
    const applied = yield* locks.withLock(projectId, removeContainer(projectId));
    stale.delete(projectId);
    idleStopped.delete(projectId);
    const project = yield* readProject(projectId);
    // Only a deleted project loses its container's home, and with it the GitHub sign-in.
    if (project === null) yield* removeDeletedHomes;
    if (project === null || project.container === null || project.container === undefined) {
      yield* Ref.update(snapshots, (current) => {
        const next = new Map(current);
        next.delete(projectId);
        return next;
      });
      yield* publish;
    } else {
      yield* update(projectId, { phase: "missing", detail: null, error: null });
    }
    return { applied };
  });

  /**
   * Deletes the container homes (GitHub sign-ins) of projects this store knows were deleted,
   * container or not. Folders of ids it does not know stay: another install may share the folder.
   */
  const removeDeletedHomes = Effect.gen(function* () {
    const projectsDir = path.join(dockerRoot, "projects");
    const folders = yield* fileSystem
      .readDirectory(projectsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    if (folders.length === 0) return;
    const rows = yield* projectStore.list({ includeDeleted: true });
    const kept = new Set(
      rows.filter((row) => row.deletedAt === null).map((row) => projectFolderName(row.projectId)),
    );
    for (const row of rows) {
      const folder = projectFolderName(row.projectId);
      if (row.deletedAt === null || kept.has(folder) || !folders.includes(folder)) continue;
      yield* fileSystem.remove(path.join(projectsDir, folder), { recursive: true });
    }
  }).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.withSpan("DockerProjectContainers.removeDeletedHomes"),
  );

  /** Brings the list in step with the projects and Docker, removing containers whose project left. */
  const refreshProjects: Effect.Effect<void> = Effect.gen(function* () {
    yield* removeDeletedHomes;
    const projects = yield* dockerProjects;
    const wanted = new Set(projects.map((project) => project.projectId));
    yield* Ref.update(snapshots, (current) => {
      const next = new Map([...current].filter(([projectId]) => wanted.has(projectId)));
      for (const projectId of wanted) {
        if (!next.has(projectId))
          next.set(projectId, { ...blankSnapshot(projectId), sequence: ++sequence });
      }
      return next;
    });
    yield* publish;
    const status = yield* dockerStatus;
    if (!status.available) {
      for (const projectId of wanted) {
        if (!busy.has(projectId)) {
          yield* update(projectId, { phase: "unavailable", detail: null, error: status.reason });
        }
      }
      return;
    }
    const listed = yield* dockerOk(
      "docker",
      [
        "ps",
        "--all",
        "--no-trunc",
        "--filter",
        `label=${LABEL_STATE}=${marker}`,
        "--format",
        `{{.Names}}\t{{.State}}\t{{.Label "${LABEL_PROJECT}"}}\t{{.Label "${LABEL_CONFIG}"}}\t{{.Image}}`,
      ],
      "Docker could not list the containers",
    );
    const containers = new Map<
      string,
      {
        readonly name: string;
        readonly running: boolean;
        readonly configHash: string;
        readonly image: string;
      }
    >();
    for (const line of listed.split("\n")) {
      const [name = "", state = "", projectId = "", configHash = "", image = ""] = line
        .trim()
        .split("\t");
      if (name === "") continue;
      if (!wanted.has(projectId as ProjectId)) {
        // Its project was deleted or no longer runs in Docker; a deleted one's home went above.
        yield* cancelSignIn(projectId as ProjectId);
        yield* docker("remove", ["rm", "-f", name]).pipe(Effect.ignore);
        continue;
      }
      containers.set(projectId, { name, running: state === "running", configHash, image });
    }
    for (const project of projects) {
      if (busy.has(project.projectId)) continue;
      const container = containers.get(project.projectId);
      if (container?.running === true) {
        // Settings changed while it ran: it keeps running as it was until restarted.
        const prepared = yield* prepare(project).pipe(Effect.option);
        if (Option.isSome(prepared)) {
          if (container.configHash !== prepared.value.configHash) stale.add(project.projectId);
          else stale.delete(project.projectId);
        }
      } else {
        stale.delete(project.projectId);
      }
      if (container?.running !== false) idleStopped.delete(project.projectId);
      const current = (yield* Ref.get(snapshots)).get(project.projectId);
      const failedBefore = current?.phase === "failed";
      yield* update(project.projectId, {
        phase:
          container === undefined
            ? failedBefore
              ? "failed"
              : "missing"
            : container.running
              ? "running"
              : "stopped",
        ...(container === undefined ? {} : { error: null }),
        // After a server restart the snapshot only learns the image from the container.
        ...(container === undefined || container.image === "" ? {} : { image: container.image }),
        detail:
          container?.running === true
            ? runningDetail(project.projectId)
            : idleStopped.has(project.projectId)
              ? idleNote
              : null,
        ...(yield* readAccounts(projectHome(project.projectId))),
      });
    }
  }).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.withSpan("DockerProjectContainers.refreshProjects"),
  );

  const refreshing = yield* Ref.make(false);
  /** Coalesces bursts: one refresh runs, and one more after it when asked meanwhile. */
  const requestRefresh = Effect.gen(function* () {
    const already = yield* Ref.getAndSet(refreshing, true);
    if (already) return;
    yield* Effect.gen(function* () {
      yield* Effect.sleep("100 millis");
      yield* Ref.set(refreshing, false);
      yield* refreshProjects;
    }).pipe(Effect.forkIn(scope));
  });

  if (platform === "win32") {
    yield* Deferred.succeed(leftoversListed, undefined);
  } else {
    yield* sweepLeftovers.pipe(Effect.forkIn(scope));
    yield* refreshProjects.pipe(Effect.forkIn(scope));
    const after = yield* events.latestApplicationSequence.pipe(Effect.orElseSucceed(() => 0));
    yield* events.streamApplicationEvents({ afterSequence: after }).pipe(
      Stream.filter((event) => "aggregateKind" in event && event.aggregateKind === "project"),
      Stream.runForEach(() => Effect.andThen(forgetOwnership, requestRefresh)),
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(scope),
    );
  }

  const changesStream: ProjectContainers["Service"]["changes"] = Stream.callback<
    ReadonlyArray<ProjectContainerSnapshot>
  >(
    (mailbox) =>
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        Queue.offerUnsafe(mailbox, yield* list);
        yield* Stream.fromSubscription(subscription).pipe(
          Stream.runForEach((current) => Effect.sync(() => Queue.offerUnsafe(mailbox, current))),
          Effect.forkScoped,
        );
        yield* requestRefresh;
      }),
    { bufferSize: 1, strategy: "sliding" },
  );

  const exec = (
    operation: ProjectContainerError["operation"],
    target: ContainerExecTarget,
    input: ContainerExecInput,
    timeout: Duration.Input = "60 seconds",
  ) => run(operation, containerExecCommand(target, input), { timeout });

  const readLogin = Effect.fn("DockerProjectContainers.readLogin")(function* (
    target: ContainerExecTarget,
  ) {
    const fromFile = parseGitHubHostsLogin(
      yield* fileSystem
        .readFileString(path.join(target.home, ".config", "gh", "hosts.yml"))
        .pipe(Effect.orElseSucceed(() => "")),
    );
    if (fromFile !== null) return fromFile;
    const result = yield* exec("github", target, {
      command: "gh",
      args: ["api", "user", "--jq", ".login"],
    }).pipe(Effect.option);
    return Option.isSome(result) && result.value.code === 0 && result.value.stdout.trim() !== ""
      ? result.value.stdout.trim()
      : null;
  });

  const gitHubSignInStart: ProjectContainers["Service"]["gitHubSignInStart"] = Effect.fn(
    "DockerProjectContainers.gitHubSignInStart",
  )(function* (projectId) {
    const project = yield* requireDockerProject(projectId);
    const target = yield* waitForContainer(project);
    yield* cancelSignIn(projectId);
    const execId = `t3-gh-${NodeCrypto.randomUUID()}`;
    const prompt = yield* Deferred.make<
      { readonly userCode: string; readonly verificationUri: string },
      ProjectContainerError
    >();
    const result = yield* Deferred.make<ProjectContainerGitHubSignInWaitResult>();
    let output = "";
    const login = stream(
      "github",
      containerExecCommand(target, {
        command: "gh",
        args: ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"],
        execId,
      }),
      (line) =>
        Effect.gen(function* () {
          output += `${line}\n`;
          const parsed = parseDeviceSignInPrompt(output);
          if (parsed !== null) yield* Deferred.succeed(prompt, parsed);
        }),
      "GitHub sign-in failed",
    );
    const finish = (
      status: ProjectContainerGitHubSignInWaitResult["status"],
      account: string | null,
    ) =>
      Deferred.succeed(result, { status, login: account }).pipe(
        Effect.andThen(refreshAccounts(projectId)),
      );
    const fiber = yield* login.pipe(
      Effect.timeoutOption(DEVICE_CODE_LIFETIME),
      Effect.flatMap((completed) =>
        Option.isNone(completed)
          ? killExec(target, execId).pipe(Effect.andThen(finish("expired", null)))
          : exec("github", target, { command: "gh", args: ["auth", "setup-git"] }).pipe(
              Effect.ignore,
              Effect.andThen(readLogin(target)),
              Effect.flatMap((account) =>
                finish(account === null ? "failed" : "signed-in", account),
              ),
            ),
      ),
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Deferred.fail(prompt, error);
          const signIn = signIns.get(projectId);
          if (signIn?.cancelled === true) return;
          yield* finish(/expired/i.test(output) ? "expired" : "failed", null);
        }),
      ),
      Effect.forkIn(scope),
    );
    signIns.set(projectId, { execId, target, result, fiber, cancelled: false });
    const shown = yield* Deferred.await(prompt).pipe(Effect.timeoutOption(SIGN_IN_PROMPT_TIMEOUT));
    if (Option.isNone(shown)) {
      yield* cancelSignIn(projectId);
      return yield* failure("github", "GitHub did not answer with a sign-in code.");
    }
    const expiresAt = DateTime.formatIso(
      DateTime.addDuration(yield* DateTime.now, DEVICE_CODE_LIFETIME),
    );
    return { ...shown.value, expiresAt };
  });

  const gitHubSignInWait: ProjectContainers["Service"]["gitHubSignInWait"] = Effect.fn(
    "DockerProjectContainers.gitHubSignInWait",
  )(function* (projectId) {
    const signIn = signIns.get(projectId);
    if (signIn === undefined) {
      return yield* failure("github", "No GitHub sign-in was started for this project.");
    }
    return yield* Deferred.await(signIn.result);
  });

  const gitHubSignInCancel: ProjectContainers["Service"]["gitHubSignInCancel"] = Effect.fn(
    "DockerProjectContainers.gitHubSignInCancel",
  )(function* (projectId) {
    return { applied: yield* cancelSignIn(projectId) };
  });

  const gitHubSignOut: ProjectContainers["Service"]["gitHubSignOut"] = Effect.fn(
    "DockerProjectContainers.gitHubSignOut",
  )(function* (projectId) {
    const project = yield* requireDockerProject(projectId);
    const target = yield* waitForContainer(project);
    yield* cancelSignIn(projectId);
    const account = yield* readLogin(target);
    if (account === null) return { applied: false };
    const result = yield* exec("github", target, {
      command: "gh",
      args: ["auth", "logout", "--hostname", "github.com", "--user", account],
    });
    yield* refreshAccounts(projectId);
    if (result.code !== 0) {
      return yield* failure(
        "github",
        `GitHub sign-out failed: ${lastOutputLine(result.stderr) ?? `exit code ${result.code}`}`,
      );
    }
    return { applied: true };
  });

  const listRepositories: ProjectContainers["Service"]["listRepositories"] = Effect.fn(
    "DockerProjectContainers.listRepositories",
  )(function* (input) {
    const project = yield* requireDockerProject(input.projectId);
    const target = yield* waitForContainer(project);
    if ((yield* readLogin(target)) === null) {
      return yield* failure("github", "Sign in to GitHub in this project's container first.");
    }
    const query = input.query?.trim().toLowerCase() ?? "";
    const repositories: Array<ProjectContainerRepository> = [];
    for (let page = 1; page <= (query === "" ? 1 : REPOSITORY_PAGES_MAX); page++) {
      const result = yield* exec(
        "github",
        target,
        {
          command: "gh",
          args: [
            "api",
            `/user/repos?sort=pushed&direction=desc&per_page=100&page=${page}&affiliation=owner,collaborator,organization_member`,
          ],
        },
        "30 seconds",
      );
      if (result.code !== 0) {
        return yield* failure(
          "github",
          `GitHub did not list the repositories: ${lastOutputLine(result.stderr) ?? `exit code ${result.code}`}`,
        );
      }
      const rows = yield* decodeRepositoryRows(result.stdout).pipe(
        Effect.mapError((cause) =>
          failure("github", "GitHub answered in an unexpected form.", cause),
        ),
      );
      for (const row of rows) {
        if (query !== "" && !row.full_name.toLowerCase().includes(query)) continue;
        repositories.push({
          nameWithOwner: row.full_name,
          description: row.description,
          isPrivate: row.private,
          url: row.html_url,
          pushedAt: row.pushed_at,
        });
      }
      if (rows.length < 100 || repositories.length >= PROJECT_CONTAINER_REPOSITORY_LIST_MAX) break;
    }
    return { repositories: repositories.slice(0, PROJECT_CONTAINER_REPOSITORY_LIST_MAX) };
  });

  const addRepository: ProjectContainers["Service"]["addRepository"] = Effect.fn(
    "DockerProjectContainers.addRepository",
  )(function* (input) {
    const project = yield* requireDockerProject(input.projectId);
    const source = parseCloneSource(input.repository);
    if (source === null) {
      return yield* failure("repository", "Enter a repository as owner/name or a clone URL.");
    }
    const directoryName = input.directoryName ?? source.name;
    const problem = directoryNameProblem(directoryName);
    if (problem !== null) {
      return yield* failure(
        "repository",
        problem === "hidden"
          ? "The folder name cannot start with a dot."
          : problem === "dash"
            ? "The folder name cannot start with a dash."
            : "The folder name must be a single folder, not a path.",
      );
    }
    const destination = path.join(project.workspaceRoot, directoryName);
    // One clone per folder at a time, so a failed one only ever removes its own checkout.
    return yield* clones.withLock(destination, cloneInto(project, source, directoryName));
  });

  const cloneInto = Effect.fn("DockerProjectContainers.cloneInto")(function* (
    project: ProjectStore.ProjectRow & { readonly container: ProjectContainerConfig },
    source: Exclude<ReturnType<typeof parseCloneSource>, null>,
    directoryName: string,
  ) {
    const destination = path.join(project.workspaceRoot, directoryName);
    if (yield* fileSystem.exists(destination).pipe(Effect.orElseSucceed(() => true))) {
      return yield* failure("repository", `${directoryName} already exists in the project folder.`);
    }
    const target = yield* waitForContainer(project);
    const signedIn = (yield* readLogin(target)) !== null;
    const command =
      source.kind === "github" && signedIn
        ? {
            command: "gh",
            args: ["repo", "clone", source.nameWithOwner, destination, "--", "--progress"],
          }
        : {
            command: "git",
            args: [
              "clone",
              "--progress",
              "--",
              source.kind === "github" ? gitHubCloneUrl(source.nameWithOwner) : source.url,
              destination,
            ],
          };
    const label = source.kind === "github" ? source.nameWithOwner : directoryName;
    yield* update(project.projectId, { detail: clampDetail(`Cloning ${label}`) });
    yield* stream(
      "repository",
      containerExecCommand(target, {
        ...command,
        cwd: project.workspaceRoot,
        // A private repository without a sign-in must fail, not wait for a password.
        env: { GIT_TERMINAL_PROMPT: "0" },
      }),
      (line) => progress(project.projectId, `Cloning ${label}: ${line}`),
      "The repository could not be cloned",
    ).pipe(
      Effect.tapError(() =>
        fileSystem.remove(destination, { recursive: true }).pipe(Effect.ignore),
      ),
      Effect.ensuring(update(project.projectId, { detail: null })),
    );
    yield* projectService.refreshFolders(project.projectId);
    return { path: destination };
  });

  const activeWhile =
    <I extends ProjectId | { readonly projectId: ProjectId }, A, E>(
      operation: (input: I) => Effect.Effect<A, E>,
    ) =>
    (input: I) =>
      whileActive(typeof input === "string" ? input : input.projectId, operation(input));

  /**
   * A run in progress in one of the project's threads, from dispatch until it finished, waits on
   * the person included, or background work (subagents, background shells) it left going. A live
   * agent process is not activity: an idle Codex app-server stays up between turns.
   */
  const runsActive = (projectId: ProjectId) =>
    sql<{ readonly active: number }>`
      SELECT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads AS thread
        WHERE thread.project_id = ${projectId} AND thread.deleted_at IS NULL AND (
          EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs AS run
            WHERE run.thread_id = thread.thread_id
              AND run.status IN ('preparing', 'starting', 'running', 'waiting')
          )
          OR EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_threads AS provider_thread
            WHERE provider_thread.thread_id = thread.thread_id
              AND CASE WHEN json_valid(provider_thread.payload_json)
                THEN json_array_length(provider_thread.payload_json, '$.pendingBackgroundTasks') > 0
                ELSE 0 END
          )
        )
      ) AS active
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows[0]?.active === 1),
    );

  /** What keeps the project active right now; null when that cannot be found out. */
  const readActivity = Effect.fn("DockerProjectContainers.readActivity")(
    function* (projectId: ProjectId) {
      const signIn = signIns.get(projectId);
      if (
        provisioning.has(projectId) ||
        busy.has(projectId) ||
        (signIn !== undefined && !(yield* Deferred.isDone(signIn.result)))
      ) {
        return { activeNow: true, lastActivityAt: null } satisfies ActivityReading;
      }
      const [running, terminals] = yield* Effect.all(
        [
          runsActive(projectId),
          activity.terminals(containerName(projectId, config.stateDir, namePrefix)),
        ],
        { concurrency: "unbounded" },
      );
      return {
        activeNow: running || terminals.commandRunning,
        lastActivityAt: terminals.lastInputOrOutputAt,
      } satisfies ActivityReading;
    },
    // Never stop on a guess: a lookup that fails or hangs counts as activity.
    (effect, projectId) =>
      effect.pipe(
        Effect.timeoutOption(IDLE_READ_TIMEOUT),
        Effect.map(Option.getOrNull),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not tell whether a project container is in use", {
            projectId,
            cause,
          }).pipe(Effect.as(null)),
        ),
      ),
  );

  /** Stops the container if it is still inactive once the project's lock is held. */
  const stopIfIdle = Effect.fn("DockerProjectContainers.stopIfIdle")(function* (
    projectId: ProjectId,
  ) {
    yield* locks.withLock(
      projectId,
      Effect.gen(function* () {
        const stopping = Deferred.makeUnsafe<void>();
        // Set before the last look, so whatever arrives after it waits for the stop to end.
        idleStopping.set(projectId, stopping);
        yield* Effect.gen(function* () {
          if (!(yield* idle.observe(projectId, yield* readActivity(projectId)))) return;
          if (yield* stopLocked(projectId, "idle")) {
            yield* Effect.logInfo("Stopped an inactive project container", { projectId });
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => idleStopping.delete(projectId)).pipe(
              Effect.andThen(Deferred.succeed(stopping, undefined)),
            ),
          ),
        );
      }),
    );
  });

  const checkIdle = Effect.gen(function* () {
    if ((yield* dockerProjects).length === 0) {
      yield* idle.retain(new Set());
      return;
    }
    const listed = yield* dockerOk(
      "docker",
      [
        "ps",
        "--no-trunc",
        "--filter",
        `label=${LABEL_STATE}=${marker}`,
        "--format",
        `{{.Names}}\t{{.Label "${LABEL_PROJECT}"}}`,
      ],
      "Docker could not list the containers",
    );
    const running = new Set(
      listed
        .split("\n")
        .map((line) => line.trim().split("\t")[1] ?? "")
        .filter((projectId) => projectId !== "") as Array<ProjectId>,
    );
    yield* idle.retain(running);
    for (const projectId of running) {
      if (yield* idle.observe(projectId, yield* readActivity(projectId))) {
        yield* stopIfIdle(projectId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not stop an inactive project container", {
              projectId,
              cause,
            }),
          ),
        );
      }
    }
  }).pipe(
    // Docker not running is reported elsewhere; the next check tries again.
    Effect.catchCause((cause) =>
      Effect.logDebug("Could not check project containers for inactivity", { cause }),
    ),
    Effect.withSpan("DockerProjectContainers.checkIdle"),
  );

  if (platform !== "win32") {
    yield* Effect.sleep(options.idleCheckEvery ?? IDLE_CHECK_EVERY).pipe(
      Effect.andThen(checkIdle),
      Effect.andThen(options.afterIdleCheck ?? Effect.void),
      Effect.forever,
      Effect.forkIn(scope, { startImmediately: true }),
    );
  }

  return ProjectContainers.of({
    ensureForProject,
    ensureForPath,
    ownsPath,
    dockerStatus,
    changes: changesStream,
    start,
    stop,
    rebuild,
    remove,
    // The person's own requests keep the container from its idle stop while they run.
    gitHubSignInStart: activeWhile(gitHubSignInStart),
    gitHubSignInWait: activeWhile(gitHubSignInWait),
    gitHubSignInCancel,
    gitHubSignOut: activeWhile(gitHubSignOut),
    listRepositories: activeWhile(listRepositories),
    addRepository: activeWhile(addRepository),
  });
});

export const layer = (options?: DockerProjectContainersOptions) =>
  Layer.effect(ProjectContainers, make(options)).pipe(Layer.provide(ProcessRunner.layer));
