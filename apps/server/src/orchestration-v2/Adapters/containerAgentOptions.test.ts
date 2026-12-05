import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import type { ContainerExecTarget } from "@t3tools/provider-core/server/ContainerExec";
import * as Effect from "effect/Effect";

import { claudeContainerMcpServers, claudeContainerQueryOptions } from "./ClaudeAdapterV2.ts";
import { buildCodexTurnStartParams } from "./CodexAdapterV2.ts";

const target: ContainerExecTarget = {
  dockerPath: "docker",
  containerName: "t3code-project-a",
  user: "501:20",
  home: "/Users/me/.t3/containers/a/home",
  claudeConfigDir: "/Users/me/.t3/containers/logins/claude",
  codexHome: "/Users/me/.t3/containers/logins/codex",
  loopbackHost: "host.docker.internal",
};

describe("Claude in a container", () => {
  it("runs the container's claude and leaves host-only plugin folders out", () => {
    const options = claudeContainerQueryOptions({
      model: "claude-sonnet-4-6",
      tools: [],
      permissionMode: "default",
      sessionId: "session",
      cwd: "/Users/me/project",
      pathToClaudeCodeExecutable: "/Users/me/.local/bin/claude",
      executableArgs: ["--host-only"],
      plugins: [{ type: "local", path: "/Users/me/plugins/x" }],
      additionalDirectories: ["/Users/me/project"],
    });
    assert.equal(options.pathToClaudeCodeExecutable, "claude");
    assert.isUndefined(options.executableArgs);
    assert.isUndefined(options.plugins);
    assert.deepEqual(options.additionalDirectories, ["/Users/me/project"]);
  });

  it("points loopback MCP servers at the host and leaves stdio servers alone", () => {
    const servers = claudeContainerMcpServers(target, {
      "t3-code": { type: "http", url: "http://127.0.0.1:3773/mcp", headers: { A: "b" } },
      remote: { type: "http", url: "https://example.com/mcp" },
      local: { type: "stdio", command: "my-mcp", args: [] },
    });
    assert.deepEqual(servers, {
      "t3-code": { type: "http", url: "http://host.docker.internal:3773/mcp", headers: { A: "b" } },
      remote: { type: "http", url: "https://example.com/mcp" },
      local: { type: "stdio", command: "my-mcp", args: [] },
    });
  });
});

describe("Codex in a container", () => {
  it.effect("keeps the approval policy but leaves sandboxing to the container", () =>
    Effect.gen(function* () {
      const build = (container?: ContainerExecTarget) =>
        buildCodexTurnStartParams({
          nativeThreadId: "native",
          codexInput: [{ type: "text", text: "hi" }],
          runtimePolicy: {
            runtimeMode: "approval-required",
            interactionMode: "default",
            cwd: "/Users/me/project",
            ...(container === undefined ? {} : { container }),
          },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        });
      const host = yield* build();
      const inContainer = yield* build(target);
      assert.deepEqual(host.sandboxPolicy, { type: "readOnly" });
      assert.deepEqual(inContainer.sandboxPolicy, { type: "dangerFullAccess" });
      assert.equal(inContainer.approvalPolicy, host.approvalPolicy);
    }),
  );
});
