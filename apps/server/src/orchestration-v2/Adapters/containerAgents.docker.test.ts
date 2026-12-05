// @effect-diagnostics nodeBuiltinImport:off -- a real container, a real MCP listener and docker CLI calls.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CodexSettings, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as PortScanner from "../../preview/PortScanner.ts";
import {
  containerKillCommand,
  type ContainerExecTarget,
} from "@t3tools/provider-core/server/ContainerExec";
import { containerAgentCommand } from "../../provider/containerAgent.ts";
import {
  ClaudeAgentSdkQueryRunner,
  layerQueryRunner,
  spawnClaudeProcessGroup,
} from "./ClaudeAdapterV2.ts";
import * as CodexAdapterV2 from "./CodexAdapterV2.ts";

// Runs only against an image with `claude`, `codex` and `/usr/local/bin/t3-kill`, e.g.
// CONTAINER_AGENT_TEST_IMAGE=<image> vp test run src/orchestration-v2/Adapters/containerAgents.docker.test.ts
const IMAGE = process.env.CONTAINER_AGENT_TEST_IMAGE;
const DOCKER = process.env.CONTAINER_AGENT_TEST_DOCKER ?? "docker";
const HOST_PATH = process.env.PATH;
const NEVER_ABORTED = new AbortController().signal;

const docker = (args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(DOCKER, args, { encoding: "utf8" });

/** Processes in the container whose environment names `execPrefix`, as `pid command`. */
const execProcesses = (target: ContainerExecTarget, execPrefix: string) =>
  docker([
    "exec",
    "--user",
    target.user,
    target.containerName,
    "sh",
    "-c",
    `for d in /proc/[0-9]*; do tr '\\0' '\\n' 2>/dev/null < $d/environ | grep -q '^T3CODE_EXEC_ID=${execPrefix}' && echo "\${d#/proc/} $(tr '\\0' ' ' < $d/cmdline)"; done; true`,
  ])
    .split("\n")
    .filter((line) => line.trim().length > 0);

// Container state has no event to await; `expect.poll` checks it until it holds.
const waitFor = (check: () => boolean, label: string) =>
  Effect.promise(() => expect.poll(check, { message: label, timeout: 20_000 }).toBe(true));

const withContainer = Effect.acquireRelease(
  Effect.gen(function* () {
    // Linux hosts share the host network; elsewhere the container reaches the host by name.
    const IS_LINUX = (yield* HostProcess.Platform) === "linux";
    const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-b1-")));
    const folders = {
      project: NodePath.join(root, "project"),
      home: NodePath.join(root, "home"),
      claude: NodePath.join(root, "logins", "claude"),
      codex: NodePath.join(root, "logins", "codex"),
    };
    for (const folder of Object.values(folders)) NodeFS.mkdirSync(folder, { recursive: true });
    const name = `t3code-b1-test-${NodePath.basename(root).replace(/[^\w-]/g, "")}`.toLowerCase();
    const user = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
    docker([
      "run",
      "-d",
      "--name",
      name,
      "--user",
      user,
      ...[folders.project, folders.home, NodePath.join(root, "logins")].flatMap((folder) => [
        "-v",
        `${folder}:${folder}`,
      ]),
      ...(IS_LINUX ? ["--network", "host"] : []),
      "--entrypoint",
      "sleep",
      IMAGE ?? "",
      "infinity",
    ]);
    const target: ContainerExecTarget = {
      dockerPath: DOCKER,
      containerName: name,
      user,
      home: folders.home,
      claudeConfigDir: folders.claude,
      codexHome: folders.codex,
      loopbackHost: IS_LINUX ? null : "host.docker.internal",
    };
    return { root, folders, target };
  }),
  ({ root, target }) =>
    Effect.sync(() => {
      try {
        docker(["rm", "-f", target.containerName]);
      } catch {}
      NodeFS.rmSync(root, { recursive: true, force: true });
    }),
);

/** A loopback listener standing in for T3's MCP endpoint; it records what reaches it. */
const withMcpListener = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{ server: NodeHttp.Server; url: string; requests: Array<string> }>((resolve) => {
        const requests: Array<string> = [];
        const server = NodeHttp.createServer((request, response) => {
          requests.push(`${request.method} ${request.url} ${request.headers.authorization ?? ""}`);
          response.writeHead(401).end();
        });
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          const port = typeof address === "object" && address !== null ? address.port : 0;
          resolve({ server, url: `http://127.0.0.1:${port}/mcp`, requests });
        });
      }),
  ),
  ({ server }) =>
    Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
);

// A host binary path must not matter: the container runs its own `codex`.
const HOST_ONLY_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({
  binaryPath: "/nonexistent/codex",
});
const loggers = Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined });
const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

describe.skipIf(IMAGE === undefined)("agents in a Docker project container", () => {
  it.live(
    "runs Claude Code in the container, reaches T3's MCP from there, and ends it inside on close",
    () =>
      Effect.gen(function* () {
        const { folders, target } = yield* withContainer;
        const mcp = yield* withMcpListener;
        const runner = yield* ClaudeAgentSdkQueryRunner;
        const session = yield* runner.open({
          threadId: ThreadId.make("thread-container-claude"),
          providerSessionId: ProviderSessionId.make("session-container-claude"),
          container: target,
          options: {
            sessionId: "22222222-2222-4222-8222-222222222222",
            model: "claude-sonnet-4-6",
            tools: [],
            permissionMode: "default",
            cwd: folders.project,
            // A host-only executable path must not leak into the container.
            pathToClaudeCodeExecutable: "/nonexistent/host/claude",
            env: {
              ...process.env,
              CLAUDE_CONFIG_DIR: target.claudeConfigDir,
              T3CODE_B1_SECRET_PROBE: "never-in-argv",
            },
            mcpServers: {
              "t3-code": {
                type: "http",
                url: mcp.url,
                headers: { Authorization: "Bearer test-mcp-credential" },
              },
            },
          },
        });
        // The CLI answered initialize and setMcpServers over `docker exec` stdio.
        const running = execProcesses(target, "claude-");
        assert.isTrue(
          running.some((line) => line.includes("claude")),
          `claude runs in the container: ${running.join(" | ")}`,
        );
        // The CLI's variables reach it through the Docker CLI's environment, never its argv, and
        // the host's PATH and HOME stay behind.
        const pid = running.find((line) => line.includes("claude"))?.split(" ")[0] ?? "";
        const environment = docker([
          "exec",
          "--user",
          target.user,
          target.containerName,
          "sh",
          "-c",
          `tr '\\0' '\\n' < /proc/${pid}/environ`,
        ]).split("\n");
        assert.include(environment, "T3CODE_B1_SECRET_PROBE=never-in-argv");
        assert.include(environment, `HOME=${target.home}`);
        assert.include(environment, `CLAUDE_CONFIG_DIR=${target.claudeConfigDir}`);
        assert.notInclude(environment, `PATH=${HOST_PATH}`);
        const hostArgv = NodeChildProcess.execFileSync("ps", ["-A", "-ww", "-o", "args="], {
          encoding: "utf8",
        });
        assert.include(hostArgv, target.containerName);
        assert.notInclude(hostArgv, "never-in-argv");
        assert.notInclude(hostArgv, "test-mcp-credential");
        yield* waitFor(
          () => mcp.requests.some((line) => line.includes("Bearer test-mcp-credential")),
          "the CLI in the container to reach the MCP listener",
        );
        // Without a login, the first prompt ends in an authentication failure, not a spawn failure.
        yield* session.offer({
          type: "user",
          message: { role: "user", content: "hello" },
          parent_tool_use_id: null,
        });
        const first = yield* session.messages.pipe(
          Stream.filter((message) => message.type === "result" || message.type === "assistant"),
          Stream.take(1),
          Stream.runCollect,
          Effect.timeout("90 seconds"),
          Effect.orElseSucceed(() => []),
        );
        const text = JSON.stringify(first);
        assert.include(text, "Not logged in", text.slice(0, 500));
        yield* session.close.pipe(Effect.ignore);
        yield* waitFor(
          () => execProcesses(target, "claude-").length === 0,
          "the container's Claude processes to end",
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.merge(
            layerQueryRunner.pipe(
              Layer.provide(PortScanner.layerTest),
              Layer.provide(loggers),
              Layer.provide(platform),
            ),
            platform,
          ),
        ),
      ),
  );

  it.live("ends the agent in the container when the server's side of the watch pipe closes", () =>
    Effect.gen(function* () {
      const { folders, target } = yield* withContainer;
      const exec = containerAgentCommand({
        target,
        command: "sleep",
        args: ["600"],
        cwd: folders.project,
        environment: {},
        hostEnvironment: process.env,
        execId: "claude-crash-probe",
      });
      const child = spawnClaudeProcessGroup(
        {
          command: exec.command,
          args: exec.args,
          cwd: folders.project,
          env: exec.env,
          signal: NEVER_ABORTED,
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        containerKillCommand(target, "claude-crash-probe"),
      );
      yield* waitFor(
        () => execProcesses(target, "claude-crash-probe").length > 0,
        "the probe to start in the container",
      );
      // What a crashed server leaves: its end of fd 3 closes while the Docker CLI keeps running.
      const watch = (child as unknown as NodeChildProcess.ChildProcess).stdio[3];
      if (watch !== null && watch !== undefined && "destroy" in watch) watch.destroy();
      yield* waitFor(
        () => execProcesses(target, "claude-crash-probe").length === 0,
        "the watcher to end the probe inside the container",
      );
    }).pipe(Effect.scoped),
  );

  it.live(
    "runs the Codex app-server in the container and ends it inside when its session closes",
    () =>
      Effect.gen(function* () {
        const { folders, target } = yield* withContainer;
        const factory = yield* CodexAdapterV2.CodexAppServerClientFactory;
        const userAgent = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* factory.open({
              instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
              threadId: ThreadId.make("thread-container-codex"),
              providerSessionId: ProviderSessionId.make("session-container-codex"),
              runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                runtimeMode: "full-access",
                interactionMode: "default",
                cwd: folders.project,
                container: target,
              }),
              settings: HOST_ONLY_CODEX_SETTINGS,
              environment: { ...process.env },
            });
            const response = yield* client.request("initialize", {
              clientInfo: { name: "t3code-test", title: "t3code-test", version: "0.0.0" },
              capabilities: { experimentalApi: true },
            });
            const running = execProcesses(target, "codex-");
            assert.isTrue(
              running.some((line) => line.includes("app-server")),
              `codex app-server runs in the container: ${running.join(" | ")}`,
            );
            return response.userAgent;
          }),
        );
        // The app-server that answered reports the container's OS, not the host's.
        assert.notMatch(userAgent, /Mac OS|Darwin|Windows/i);
        assert.match(userAgent, /Linux|Debian|Ubuntu|Alpine|Fedora|Arch/i);
        yield* waitFor(
          () => execProcesses(target, "codex-").length === 0,
          "the container's Codex processes to end",
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.merge(
            CodexAdapterV2.layerAppServerClientFactory.pipe(
              Layer.provide(PortScanner.layerTest),
              Layer.provide(loggers),
              Layer.provide(platform),
            ),
            platform,
          ),
        ),
      ),
  );
});
