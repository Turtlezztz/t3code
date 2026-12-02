import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  PlanId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({ projection: null as unknown }));

vi.mock(import("~/state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null || state.projection === null
      ? null
      : { environmentId: "environment", projection: state.projection }) as never,
  useServerConfigs: (() => new Map()) as never,
}));

import { render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { ActivityPanel } from "./ActivityPanel";
import { useCommandDurationStore } from "./commandDurationStore";

const environmentId = EnvironmentId.make("environment");
const base = makeThreadProjectionFixture();
const threadRef = scopeThreadRef(environmentId, base.thread.id);
const instanceId = base.thread.providerInstanceId;
const runId = RunId.make("run-1");
// Nothing asserted below depends on the time elapsed since these, so the real clock can run.
const FIXTURE_NOW = Date.parse("2026-12-02T10:00:00.000Z");
const ago = (ms: number) => DateTime.makeUnsafe(FIXTURE_NOW - ms);

/** The saved durations outlive a render, so each test starts and ends without them. */
function emptyHistory() {
  const clear = () => useCommandDurationStore.setState({ byProject: {} });
  clear();
  return { [Symbol.dispose]: clear };
}

type CommandItem = Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;

function command(
  id: string,
  ordinal: number,
  input: string,
  timing: { startedAgo: number; ranFor: number | null },
  overrides: Partial<CommandItem> = {},
): CommandItem {
  const startedAt = ago(timing.startedAgo);
  return {
    id: TurnItemId.make(id),
    threadId: base.thread.id,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: timing.ranFor === null ? "running" : "completed",
    title: null,
    startedAt,
    completedAt: timing.ranFor === null ? null : ago(timing.startedAgo - timing.ranFor),
    updatedAt: startedAt,
    type: "command_execution",
    input,
    ...(timing.ranFor === null ? {} : { exitCode: 0, output: "ok" }),
    ...overrides,
  };
}

function subagent(
  id: string,
  title: string,
  overrides: Partial<OrchestrationV2Subagent>,
): OrchestrationV2Subagent {
  return {
    id: NodeId.make(id),
    threadId: base.thread.id,
    runId,
    parentNodeId: NodeId.make("root"),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: instanceId,
    providerThreadId: null,
    childThreadId: ThreadId.make(`child-${id}`),
    nativeTaskRef: null,
    prompt: title,
    title,
    model: "gpt-5.4-mini",
    status: "completed",
    result: null,
    startedAt: ago(90_000),
    completedAt: ago(30_000),
    updatedAt: ago(30_000),
    ...overrides,
  };
}

function workingProjection(): OrchestrationV2ThreadProjection {
  return {
    ...base,
    thread: { ...base.thread, title: "Fix the checkout crash" },
    runs: [
      {
        id: runId,
        threadId: base.thread.id,
        ordinal: 0,
        providerInstanceId: instanceId,
        modelSelection: base.thread.modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message-1"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "running",
        requestedAt: ago(120_000),
        startedAt: ago(120_000),
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    plans: [
      {
        id: PlanId.make("plan-1"),
        threadId: base.thread.id,
        runId,
        nodeId: NodeId.make("root"),
        status: "active",
        kind: "todo_list",
        steps: [
          {
            id: "1",
            text: "Reproduce the crash with an empty cart",
            status: "completed",
            durationMs: 41_000,
          },
          {
            id: "2",
            text: "Guard the empty cart in cart.ts",
            status: "completed",
            durationMs: 18_000,
          },
          { id: "3", text: "Run the checkout tests", status: "running" },
          { id: "4", text: "Write the regression test", status: "pending" },
        ],
      },
    ],
    turnItems: [
      command("status", 0, "git status --short", { startedAgo: 110_000, ranFor: 140 }),
      command("tests-1", 1, "pnpm test checkout", { startedAgo: 100_000, ranFor: 60_000 }),
      command("lint", 2, "pnpm lint", { startedAgo: 35_000, ranFor: 4_000 }, { exitCode: 1 }),
      command("tests-2", 3, "pnpm test checkout", { startedAgo: 20_000, ranFor: null }),
    ],
    subagents: [
      subagent("coder", "Patch cart.ts", {
        status: "running",
        completedAt: null,
        progress: "Editing src/cart.ts",
      }),
      subagent("reviewer", "Review the patch", {}),
    ],
  };
}

const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-02T10:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt: "2026-12-02T10:00:00.000Z",
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 38,
        windowDurationMins: 300,
        resetsAt: "2099-01-01T00:00:00.000Z",
      },
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 91,
        windowDurationMins: 10_080,
        resetsAt: "2099-01-04T00:00:00.000Z",
      },
    ],
  },
};

const panel = (
  <div className="flex h-[900px] w-[440px] flex-col">
    <ActivityPanel
      threadRef={threadRef}
      model="GPT-5.4"
      usage={{
        providerInstanceId: instanceId,
        model: "gpt-5.4",
        providers: [provider],
        sources: [],
        contextWindow: {
          usedTokens: 84_000,
          maxTokens: 200_000,
          remainingTokens: 116_000,
          usedPercentage: 42,
          remainingPercentage: 58,
          updatedAt: "2026-12-02T10:00:00.000Z",
        } as never,
      }}
    />
  </div>
);

it("shows the step, plan, commands, usage and agents of a working thread", async () => {
  using _history = emptyHistory();
  state.projection = workingProjection();
  await using screen = await render(panel);

  await expect.element(screen.getByText("Running a command")).toBeVisible();
  await expect
    .element(screen.getByRole("progressbar", { name: "Plan" }))
    .toHaveAttribute("aria-valuetext", "2 of 4 steps done");
  // The running test command is estimated from its earlier run in this thread.
  await expect.element(screen.getByText("/ ~1m 00s")).toBeVisible();
  await expect.element(screen.getByText("1 running")).toBeVisible();
  await expect.element(screen.getByRole("meter", { name: "Context window" })).toBeVisible();
  await expect.element(screen.getByText("9% left")).toBeVisible();
  await expect.element(screen.getByText("1 of 2 working")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open Patch cart.ts" })).toBeVisible();
});

it("explains a failed command and where an estimate came from when a card opens", async () => {
  using _history = emptyHistory();
  state.projection = workingProjection();
  await using screen = await render(panel);

  await screen.getByRole("button", { name: /pnpm lint/ }).click();
  await expect.element(screen.getByText("Exited with code 1.")).toBeVisible();

  await screen.getByRole("button", { name: /pnpm test.*\/ ~/ }).click();
  await expect
    .element(screen.getByText("Expected about 1m 0s, from the last time this command ran."))
    .toBeVisible();
});

it("remembers finished commands so another thread of the project gets an estimate", async () => {
  using _history = emptyHistory();
  state.projection = workingProjection();
  await using _screen = await render(panel);
  await expect
    .poll(() => Object.keys(useCommandDurationStore.getState().byProject))
    .toEqual([`environment:${base.thread.projectId}`]);
  const saved =
    useCommandDurationStore.getState().byProject[`environment:${base.thread.projectId}`];
  // The failed lint and the still-running test are not samples.
  expect(Object.keys(saved ?? {})).toEqual(["git status --short", "pnpm test checkout"]);
});

it("says what each block will hold on a thread that has not started", async () => {
  using _history = emptyHistory();
  state.projection = base;
  await using screen = await render(panel);

  await expect.element(screen.getByText("Idle").first()).toBeVisible();
  await expect.element(screen.getByText(/No plan yet/)).toBeVisible();
  await expect.element(screen.getByText(/No commands yet/)).toBeVisible();
  await expect.element(screen.getByText(/No subagents yet/)).toBeVisible();
  expect(page.getByRole("progressbar").elements()).toHaveLength(0);
});
