import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import {
  commandFamily,
  commandSamples,
  countCrew,
  deriveActivityCommands,
  deriveActivityNow,
  deriveCrew,
  estimateCommandDuration,
} from "./activity.logic";

const start = DateTime.makeUnsafe("2026-12-02T10:00:00.000Z");
const after = (ms: number) => DateTime.makeUnsafe(DateTime.toEpochMillis(start) + ms);

type CommandItem = Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;

function command(
  id: string,
  input: string,
  durationMs: number | null,
  overrides: Partial<CommandItem> = {},
): CommandItem {
  return {
    id: TurnItemId.make(id),
    threadId: ThreadId.make("thread-test"),
    runId: RunId.make("run-1"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: durationMs === null ? "running" : "completed",
    title: null,
    startedAt: start,
    completedAt: durationMs === null ? null : after(durationMs),
    updatedAt: start,
    type: "command_execution",
    input,
    ...(durationMs === null ? {} : { exitCode: 0 }),
    ...overrides,
  };
}

function withCommands(items: ReadonlyArray<CommandItem>) {
  return {
    ...makeThreadProjectionFixture(),
    turnItems: items.map((item, ordinal) => ({ ...item, ordinal })),
  };
}

function subagent(
  id: string,
  childThreadId: string | null,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent {
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id: NodeId.make(id),
    threadId: ThreadId.make("thread-test"),
    runId: RunId.make("run-1"),
    parentNodeId: NodeId.make("root"),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId,
    providerThreadId: null,
    childThreadId: childThreadId === null ? null : ThreadId.make(childThreadId),
    nativeTaskRef: null,
    prompt: `Prompt for ${id}`,
    title: id,
    model: "gpt-5.4",
    status: "completed",
    result: null,
    startedAt: start,
    completedAt: after(1_000),
    updatedAt: after(1_000),
    ...overrides,
  };
}

describe("commandFamily", () => {
  it("names a program by its subcommand and skips the setup before it", () => {
    expect(commandFamily("git status --short")).toBe("git status");
    expect(commandFamily("cd apps/web && pnpm run test --watch")).toBe("pnpm run test");
    expect(commandFamily("CI=1 FORCE_COLOR=0 npx vitest run src")).toBe("vitest");
    expect(commandFamily("/usr/bin/env ls -la")).toBe("ls");
  });

  it("keeps a bare program when the next word is a flag", () => {
    expect(commandFamily("cargo --version")).toBe("cargo");
    expect(commandFamily("ls   -la   src")).toBe("ls");
  });
});

describe("estimateCommandDuration", () => {
  it("trusts one earlier run of the same line, ignoring spacing", () => {
    expect(
      estimateCommandDuration("pnpm  test", [{ command: "pnpm test", durationMs: 4_000 }]),
    ).toEqual({ ms: 4_000, samples: 1, basis: "exact" });
  });

  it("takes the median, so one slow run does not set the estimate", () => {
    const history = [1_000, 1_200, 60_000].map((durationMs) => ({
      command: "pnpm test",
      durationMs,
    }));
    expect(estimateCommandDuration("pnpm test", history)?.ms).toBe(1_200);
  });

  it("needs two runs of the same program before guessing for a new line", () => {
    const one = [{ command: "pnpm test a", durationMs: 2_000 }];
    expect(estimateCommandDuration("pnpm test b", one)).toBeNull();
    expect(
      estimateCommandDuration("pnpm test b", [
        ...one,
        { command: "pnpm test c", durationMs: 4_000 },
      ]),
    ).toEqual({ ms: 3_000, samples: 2, basis: "family" });
  });

  it("has no estimate for a command nothing like it ran before", () => {
    expect(
      estimateCommandDuration("cargo build", [{ command: "pnpm test", durationMs: 1 }]),
    ).toBeNull();
  });
});

describe("deriveActivityCommands", () => {
  it("reads a non-zero exit as failed and an interrupted command as stopped", () => {
    const commands = deriveActivityCommands(
      withCommands([
        command("ok", "git status", 100),
        command("bad", "pnpm test", 900, { exitCode: 1 }),
        command("cut", "pnpm build", null, { status: "interrupted" }),
        command("live", "pnpm dev", null),
      ]),
      [],
    );
    expect(commands.map((entry) => entry.phase)).toEqual(["done", "failed", "stopped", "running"]);
    expect(commands.map((entry) => entry.durationMs)).toEqual([100, 900, null, null]);
  });

  it("estimates a running command from the runs that finished before it, not after", () => {
    const [first, second, third] = deriveActivityCommands(
      withCommands([
        command("a", "pnpm test", 5_000),
        command("b", "pnpm test", null),
        command("c", "pnpm test", 9_000),
      ]),
      [],
    );
    expect(first?.estimate).toBeNull();
    expect(second?.estimate).toEqual({ ms: 5_000, samples: 1, basis: "exact" });
    expect(third?.estimate?.samples).toBe(1);
  });

  it("leaves a failed run out of later estimates, since failures end early", () => {
    const [, second] = deriveActivityCommands(
      withCommands([
        command("a", "pnpm test", 300, { exitCode: 1 }),
        command("b", "pnpm test", null),
      ]),
      [],
    );
    expect(second?.estimate).toBeNull();
  });

  it("counts a run once when the saved history already holds this thread's runs", () => {
    const projection = withCommands([
      command("a", "pnpm test", 5_000),
      command("b", "pnpm test", null),
    ]);
    const saved = [
      ...commandSamples(projection),
      { id: "other-thread", command: "pnpm test", durationMs: 7_000 },
    ];
    expect(deriveActivityCommands(projection, saved)[1]?.estimate).toEqual({
      ms: 6_000,
      samples: 2,
      basis: "exact",
    });
  });
});

describe("deriveActivityNow", () => {
  it("is idle when the thread has no active run, whatever its items say", () => {
    expect(deriveActivityNow(withCommands([command("live", "pnpm dev", null)])).kind).toBe("idle");
  });
});

describe("deriveCrew", () => {
  it("keeps the latest run of a subagent that was started twice", () => {
    const crew = deriveCrew({
      subagents: [
        subagent("first", "child-1"),
        subagent("again", "child-1", {
          status: "running",
          startedAt: after(5_000),
          completedAt: null,
          updatedAt: after(5_000),
        }),
        subagent("other", "child-2"),
        subagent("native", null),
      ],
    });
    expect(crew.map((node) => node.agent.id)).toEqual(["again", "other", "native"]);
    expect(countCrew(crew)).toEqual({ total: 3, active: 1 });
  });
});
