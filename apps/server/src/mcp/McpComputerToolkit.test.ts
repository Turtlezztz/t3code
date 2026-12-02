import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ComputerUse from "../computerUse/ComputerUse.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import { McpInvocationContext as McpInvocationContextTag } from "./McpInvocationContext.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const supervisedThread = ThreadId.make("thread-computer-supervised");
const fullAccessThread = ThreadId.make("thread-computer-full");

const invocation = (
  threadId: ThreadId,
  computerUse: boolean,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-computer-test"),
  requestNamespace: `provider-session-${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider-session-${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
  computerUse,
});

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const acted: Array<ComputerUse.ComputerActInput> = [];
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const layerTest = McpHttpServer.layerComputerToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed(
          McpToolAccessTestkit.liveThreadShell(threadId, {
            runtimeMode: threadId === fullAccessThread ? "full-access" : "approval-required",
          }),
        ),
    }),
  ),
  Layer.provideMerge(
    Layer.mock(ComputerUse.ComputerUse)({
      screenshot: () =>
        Effect.succeed({ target: "display 1", displayCount: 1, png, width: 1280, height: 800 }),
      act: (input) => Effect.sync(() => (acted.push(input), "Clicked.")),
      point: () => Effect.succeed("Pointing."),
    }),
  ),
  Layer.provide(NodeServices.layer),
);

it.effect("computer tools need the Labs switch, and computer_act also a full-access thread", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const call = (name: string, args: Record<string, unknown>, threadId: ThreadId, on = true) =>
      server
        .callTool({ name, arguments: args })
        .pipe(
          Effect.provideService(McpInvocationContextTag, invocation(threadId, on)),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const text = (result: { readonly content: ReadonlyArray<unknown> }) =>
      JSON.stringify(result.content);

    const off = yield* Effect.flip(call("computer_point", { x: 1, y: 2 }, fullAccessThread, false));
    expect(off.message).toBe("Tool 'computer_point' not found");

    const supervisedAct = yield* call(
      "computer_act",
      { action: "click", x: 1, y: 2 },
      supervisedThread,
    );
    expect(supervisedAct.isError).toBe(true);
    expect(text(supervisedAct)).toContain("computer_act needs a full-access thread");
    expect(acted).toEqual([]);
    expect((yield* call("computer_point", { x: 1, y: 2 }, supervisedThread)).isError).toBe(false);

    const act = yield* call("computer_act", { action: "click", x: 1, y: 2 }, fullAccessThread);
    expect(act.isError).toBe(false);
    expect(acted).toMatchObject([{ threadId: fullAccessThread, action: "click", x: 1, y: 2 }]);

    const shot = yield* call("computer_screenshot", {}, supervisedThread);
    expect(shot.isError).toBe(false);
    expect(shot.content.map((entry) => entry.type)).toEqual(["text", "image"]);
  }).pipe(Effect.provide(layerTest)),
);
