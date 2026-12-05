import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import * as ContainerCallerFence from "./ContainerCallerFence.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { WorkflowToolkit } from "./toolkits/workflow/tools.ts";

const environmentId = EnvironmentId.make("environment:here");
const dockerProject = ProjectId.make("project:docker");
const otherDockerProject = ProjectId.make("project:other-docker");
const hostProject = ProjectId.make("project:host");
const brokenProject = ProjectId.make("project:unreadable");
const containerThread = ThreadId.make("thread:in-container");
const siblingThread = ThreadId.make("thread:sibling");
const hostThread = ThreadId.make("thread:on-host");
const otherDockerThread = ThreadId.make("thread:other-container");
const brokenThread = ThreadId.make("thread:unreadable-project");
const ownTask = ScheduledTaskId.make("scheduled:own");
const hostTask = ScheduledTaskId.make("scheduled:host");

const threadProjects = new Map([
  [containerThread, dockerProject],
  [siblingThread, dockerProject],
  [hostThread, hostProject],
  [otherDockerThread, otherDockerProject],
  [brokenThread, brokenProject],
]);
const inContainer = new Map([
  [dockerProject, true],
  [otherDockerProject, true],
  [hostProject, false],
]);
const taskProjects = new Map([
  [ownTask, dockerProject],
  [hostTask, hostProject],
]);

/** Projects can be converted while threads call; tests flip this to model it. */
const converted = new Set<ProjectId>();

const lookup: ContainerCallerFence.Lookup = {
  threadProject: (threadId) => Effect.succeed(threadProjects.get(threadId)),
  projectInContainer: (projectId) => {
    const known = inContainer.get(projectId);
    return known === undefined
      ? Effect.fail(new ContainerCallerFence.ContainerFenceLookupError({ cause: "unreadable" }))
      : Effect.succeed(converted.has(projectId) ? !known : known);
  },
  scheduledTaskProject: (taskId) => Effect.succeed(taskProjects.get(taskId)),
};
const fence = ContainerCallerFence.make(lookup);

const callerIn = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `provider:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider:${threadId}`,
    providerInstanceId: ProviderInstanceId.make("claude"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});
const inContainerCaller = callerIn(containerThread);
const onHostCaller = callerIn(hostThread);

const ruleOf = (tool: Tool.Any) =>
  Context.getOrUndefined(tool.annotations, ContainerCallerFence.ContainerCallers);

const outcome = (
  scope: McpInvocationContext.McpInvocationScope,
  tool: Tool.Any,
  params: Record<string, unknown>,
) =>
  fence.check(scope, ruleOf(tool), params).pipe(
    Effect.as("allowed" as const),
    Effect.catch((failure: OrchestratorMcpFailure) => Effect.succeed(failure.message)),
  );

/** Every tool defined under `toolkits/`, found by reading the folder so a new toolkit counts. */
const loadAllTools = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(import.meta.dirname, "toolkits");
  const tools = new Map<string, Tool.Any>();
  for (const entry of yield* fileSystem.readDirectory(directory)) {
    if ((yield* fileSystem.stat(path.join(directory, entry))).type !== "Directory") continue;
    const file = path.join(directory, entry, "tools.ts");
    if (!(yield* fileSystem.exists(file))) continue;
    const module: Record<string, unknown> = yield* Effect.promise(() => import(file));
    for (const value of Object.values(module)) {
      if (Tool.isUserDefined(value)) tools.set(value.name, value);
      if (Predicate.hasProperty(value, "tools") && Predicate.isObject(value.tools)) {
        for (const tool of Object.values((value as Toolkit.Any).tools)) tools.set(tool.name, tool);
      }
    }
  }
  return tools;
});

const unclassified = (tools: Iterable<Tool.Any>) =>
  [...tools].filter((tool) => ruleOf(tool) === undefined).map((tool) => tool.name);

/**
 * What an agent in a Docker project's container may do with each tool. Changing a row is a
 * security decision: "host" tools act on the host, "in-project" ones only within its project.
 */
const EXPECTED: Record<string, "allowed" | "host" | "in-project"> = {
  t3_attachment_prepare_upload: "allowed",
  t3_attachment_discard: "allowed",
  t3_thread_send_attachments: "in-project",
  computer_screenshot: "host",
  computer_act: "host",
  computer_point: "host",
  device_list: "host",
  device_open: "host",
  device_screenshot: "host",
  device_close: "host",
  t3_environment_read: "allowed",
  t3_environment_preferences_update: "host",
  t3_mcp_servers_read: "allowed",
  t3_mcp_server_update: "host",
  t3_feedback: "allowed",
  send_to_user: "allowed",
  html_preview: "host",
  html_render: "host",
  list_issues: "allowed",
  read_issue: "allowed",
  create_issue: "host",
  comment_on_issue: "host",
  set_issue_state: "host",
  link_issue: "in-project",
  unlink_issue: "in-project",
  list_thread_issues: "allowed",
  orchestrator_capabilities: "allowed",
  delegate_task: "in-project",
  task_status: "allowed",
  task_cancel: "allowed",
  t3_workflow_stop: "in-project",
  t3_background_wait: "allowed",
  schedule_task: "in-project",
  list_scheduled_tasks: "allowed",
  delete_scheduled_task: "in-project",
  request_secret: "host",
  create_threads: "in-project",
  t3_thread_list: "allowed",
  t3_thread_read: "allowed",
  t3_thread_update: "in-project",
  t3_thread_send: "in-project",
  t3_thread_wait: "allowed",
  t3_thread_interrupt: "in-project",
  t3_thread_handoff: "host",
  t3_environment_links: "allowed",
  t3_environment_link: "host",
  t3_environment_unlink: "host",
  t3_preview_list: "allowed",
  t3_preview_close: "allowed",
  preview_status: "host",
  preview_open: "host",
  preview_dialog: "host",
  preview_navigate: "host",
  preview_resize: "host",
  preview_set_appearance: "host",
  preview_snapshot: "host",
  preview_act: "host",
  preview_evaluate: "host",
  preview_wait_for: "host",
  preview_recording_start: "host",
  preview_recording_stop: "host",
  t3_project_list: "allowed",
  t3_project_read: "allowed",
  t3_project_create: "host",
  t3_project_update: "in-project",
  t3_project_delete: "host",
  t3_project_clone: "host",
  t3_thread_launch: "in-project",
  t3_thread_import: "host",
  link_pull_request: "in-project",
  link_pull_requests: "in-project",
  unlink_pull_request: "in-project",
  unlink_pull_requests: "in-project",
  list_thread_pull_requests: "allowed",
  watch_pull_request: "in-project",
  unwatch_pull_request: "in-project",
  write_pull_request_guides: "host",
  read_pull_request_guide: "allowed",
  pull_request_read: "allowed",
  pull_request_list: "allowed",
  pull_request_create: "host",
  pull_request_update: "host",
  pull_request_respond: "host",
  pull_request_review: "host",
  pull_request_merge: "host",
  ci_logs: "allowed",
  ci_rerun: "host",
  t3_thread_organize: "in-project",
  t3_queue: "in-project",
  t3_pending_request: "in-project",
  t3_thread_configure: "in-project",
  t3_thread_transfer: "in-project",
  t3_thread_search: "allowed",
  run_scheduled_task_now: "in-project",
  t3_submit_output: "allowed",
  tool_search: "allowed",
  t3_theme_read: "allowed",
  t3_theme_set: "host",
  t3_workflow: "in-project",
  t3_worktree_handoff: "allowed",
  t3_worktree_status: "allowed",
  t3_worktree_list: "allowed",
};

const tagNames = { Allowed: "allowed", Host: "host", InProject: "in-project" } as const;

describe("container caller classification", () => {
  it.effect("classifies every MCP tool, as the table says", () =>
    Effect.gen(function* () {
      const tools = yield* loadAllTools;
      expect(unclassified(tools.values())).toEqual([]);
      const actual = Object.fromEntries(
        [...tools.values()].map((tool) => [tool.name, tagNames[ruleOf(tool)!._tag]]),
      );
      expect(actual).toEqual(EXPECTED);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("finds a tool without a classification", () => {
    const bare = Tool.make("probe_bare", { success: Schema.String });
    expect(unclassified([bare])).toEqual(["probe_bare"]);
  });
});

describe("ContainerCallerFence.check", () => {
  const { t3_project_update, t3_thread_launch } = ProjectToolkit.tools;
  const { t3_thread_send, delegate_task, schedule_task, create_threads, t3_thread_read } =
    OrchestratorToolkit.tools;
  const { t3_thread_transfer, run_scheduled_task_now } = ThreadToolkit.tools;
  const unclassifiedRule = ruleOf(Tool.make("probe_unclassified", { success: Schema.String }));

  it.effect("leaves host threads alone", () =>
    Effect.gen(function* () {
      expect(
        yield* outcome(onHostCaller, t3_project_update, {
          projectId: dockerProject,
          container: null,
        }),
      ).toBe("allowed");
      expect(yield* outcome(onHostCaller, t3_thread_launch, { scratch: true })).toBe("allowed");
    }),
  );

  it.effect("allows reads and work inside its own project", () =>
    Effect.gen(function* () {
      expect(yield* outcome(inContainerCaller, t3_thread_read, { threadId: hostThread })).toBe(
        "allowed",
      );
      expect(
        yield* outcome(inContainerCaller, t3_thread_send, {
          threadId: siblingThread,
          environmentId,
        }),
      ).toBe("allowed");
      expect(yield* outcome(inContainerCaller, t3_thread_launch, { title: "Child" })).toBe(
        "allowed",
      );
      expect(
        yield* outcome(inContainerCaller, t3_thread_launch, { projectId: dockerProject }),
      ).toBe("allowed");
      expect(yield* outcome(inContainerCaller, delegate_task, { task: "x" })).toBe("allowed");
      expect(
        yield* outcome(inContainerCaller, t3_project_update, {
          projectId: dockerProject,
          title: "Renamed",
        }),
      ).toBe("allowed");
      expect(yield* outcome(inContainerCaller, run_scheduled_task_now, { taskId: ownTask })).toBe(
        "allowed",
      );
      expect(
        yield* outcome(inContainerCaller, WorkflowToolkit.tools.t3_workflow, { action: "list" }),
      ).toBe("allowed");
    }),
  );

  it.effect("refuses changing where a project runs or what it mounts", () =>
    Effect.gen(function* () {
      for (const change of [
        { container: null },
        { workspaceRoot: "/" },
        { trackedFolders: [{ path: "/Users" }] },
      ]) {
        expect(
          yield* outcome(inContainerCaller, t3_project_update, {
            projectId: dockerProject,
            ...change,
          }),
        ).toContain(
          "This thread runs inside a Docker project's container and cannot change a project's container, folder or tracked folders",
        );
      }
      expect(
        yield* outcome(inContainerCaller, t3_project_update, {
          projectId: hostProject,
          title: "x",
        }),
      ).toContain("cannot change projects outside its own project");
    }),
  );

  it.effect("refuses driving threads and tasks outside its project", () =>
    Effect.gen(function* () {
      const outside = "outside its own project: that work would run outside the container";
      expect(
        yield* outcome(inContainerCaller, t3_thread_launch, { projectId: hostProject }),
      ).toContain(outside);
      expect(
        yield* outcome(inContainerCaller, t3_thread_launch, { projectId: otherDockerProject }),
      ).toContain(outside);
      expect(yield* outcome(inContainerCaller, t3_thread_launch, { scratch: true })).toContain(
        "cannot launch threads in a new Scratch folder",
      );
      expect(yield* outcome(inContainerCaller, t3_thread_send, { threadId: hostThread })).toContain(
        outside,
      );
      expect(
        yield* outcome(inContainerCaller, t3_thread_send, { threadId: otherDockerThread }),
      ).toContain(outside);
      expect(
        yield* outcome(inContainerCaller, t3_thread_send, {
          threadId: siblingThread,
          environmentId: EnvironmentId.make("environment:laptop"),
        }),
      ).toContain(outside);
      expect(
        yield* outcome(inContainerCaller, delegate_task, {
          task: "x",
          target: { projectId: hostProject },
        }),
      ).toContain(outside);
      expect(
        yield* outcome(inContainerCaller, create_threads, {
          threads: [{ target: {} }, { target: { projectId: hostProject } }],
        }),
      ).toContain(outside);
      expect(
        yield* outcome(inContainerCaller, t3_thread_transfer, {
          action: "merge_back",
          targetThreadId: hostThread,
        }),
      ).toContain(outside);
      expect(
        yield* outcome(inContainerCaller, schedule_task, { scheduledTaskId: hostTask }),
      ).toContain(outside);
      expect(
        yield* outcome(inContainerCaller, run_scheduled_task_now, { taskId: hostTask }),
      ).toContain(outside);
      expect(
        yield* outcome(inContainerCaller, WorkflowToolkit.tools.t3_workflow, { action: "start" }),
      ).toContain("cannot start, change or read the hooks of workflow runs");
    }),
  );

  it.effect("refuses host tools, and a tool nobody classified", () =>
    Effect.gen(function* () {
      expect(yield* outcome(inContainerCaller, ProjectToolkit.tools.t3_project_create, {})).toBe(
        "This thread runs inside a Docker project's container and cannot create projects: that would act on the host computer, outside the container. Ask the user to do it in T3 Code.",
      );
      expect(unclassifiedRule).toBeUndefined();
      const refusal = yield* fence.check(inContainerCaller, unclassifiedRule, {}).pipe(Effect.flip);
      expect(refusal.code).toBe("capability_denied");
      expect(refusal.message).toContain("cannot use this tool");
    }),
  );

  it.effect("decides at each call, and refuses when the project cannot be read", () =>
    Effect.gen(function* () {
      const { t3_project_create } = ProjectToolkit.tools;
      converted.add(dockerProject);
      expect(yield* outcome(inContainerCaller, t3_project_create, {})).toBe("allowed");
      converted.delete(dockerProject);
      expect(yield* outcome(inContainerCaller, t3_project_create, {})).toContain(
        "cannot create projects",
      );
      expect(yield* outcome(callerIn(brokenThread), t3_project_create, {})).toContain(
        "could not read its project",
      );
      expect(
        yield* outcome(callerIn(ThreadId.make("thread:gone")), t3_project_create, {}),
      ).toContain("could not read its project");
    }),
  );
});

const probe = {
  success: Schema.Struct({ ran: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext],
};
const ProbeToolkit = Toolkit.make(
  Tool.make("probe_host", probe).annotate(
    ContainerCallerFence.ContainerCallers,
    ContainerCallerFence.host("probe the host"),
  ),
  Tool.make("probe_send", {
    ...probe,
    parameters: Schema.Struct({ threadId: Schema.optional(ThreadId) }),
  }).annotate(
    ContainerCallerFence.ContainerCallers,
    ContainerCallerFence.inProject("probe threads", ContainerCallerFence.threadParams),
  ),
  Tool.make("probe_unclassified", probe),
);
const ran = Effect.succeed({ ran: "ran" });
const layerProbe = McpHttpServer.toolkitRegistration(
  ProbeToolkit,
  McpToolAccess.toLayer(ProbeToolkit, {
    probe_host: McpToolAccess.reads(() => ran),
    probe_send: McpToolAccess.reads(() => ran),
    probe_unclassified: McpToolAccess.reads(() => ran),
  }),
).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(Layer.succeed(ContainerCallerFence.ContainerCallerFence, fence)),
);

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const call = (
  name: string,
  scope: McpInvocationContext.McpInvocationScope,
  args: Record<string, unknown> = {},
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.map(({ content }) =>
      content.map((part) => (part.type === "text" ? part.text : "")).join(""),
    ),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

it.layer(layerProbe)("every tool call goes through the fence", (it) => {
  it.effect("refuses a container caller and serves a host caller", () =>
    Effect.gen(function* () {
      expect(yield* call("probe_host", inContainerCaller)).toContain("cannot probe the host");
      expect(yield* call("probe_host", onHostCaller)).toContain('"ran"');
      expect(yield* call("probe_unclassified", inContainerCaller)).toContain(
        "cannot use this tool",
      );
      expect(yield* call("probe_send", inContainerCaller, { threadId: siblingThread })).toContain(
        '"ran"',
      );
      expect(yield* call("probe_send", inContainerCaller, { threadId: hostThread })).toContain(
        "cannot probe threads outside its own project",
      );
    }),
  );
});
