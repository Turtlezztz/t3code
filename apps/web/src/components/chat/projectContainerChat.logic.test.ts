import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProjectContainerPhase,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
  resolveDefaultProviderModelSelection,
} from "../../providerInstances";
import {
  decideProjectContainerWarmUp,
  projectContainerAgentSignIn,
  projectContainerBlocksSend,
  projectContainerSignInNeeded,
  projectContainerStrip,
  providersForDockerProject,
} from "./projectContainerChat.logic";

function provider(input: {
  driver: string;
  instanceId?: string;
  runsInContainers?: boolean;
  status?: ServerProvider["status"];
  auth?: ServerProvider["auth"]["status"];
  installed?: boolean;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId ?? input.driver),
    driver: ProviderDriverKind.make(input.driver),
    ...(input.runsInContainers ? { runsInContainers: true } : {}),
    enabled: true,
    installed: input.installed ?? true,
    version: null,
    status: input.status ?? "ready",
    auth: { status: input.auth ?? "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      {
        slug: `${input.driver}-model`,
        name: "Model",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

describe("providersForDockerProject", () => {
  const hostProviders = [
    provider({ driver: "cursor" }),
    provider({
      driver: "claudeAgent",
      runsInContainers: true,
      status: "error",
      auth: "unauthenticated",
    }),
    provider({ driver: "codex", runsInContainers: true, status: "error", installed: false }),
    provider({ driver: "acpRegistry", instanceId: "devReplay" }),
  ];
  const ready = (providers: ReadonlyArray<ServerProvider>) =>
    deriveProviderInstanceEntries(providers)
      .filter(isProviderInstancePickerReady)
      .map((entry) => entry.instanceId);

  it("offers only container agents, whatever the host's own sign-in says", () => {
    const docker = providersForDockerProject(
      hostProviders,
      projectContainerAgentSignIn({
        agents: [
          { agent: "claude", signedIn: true },
          { agent: "codex", signedIn: true },
        ],
      }),
    );
    expect(ready(hostProviders)).toEqual(["cursor", "devReplay"]);
    expect(ready(docker)).toEqual(["claudeAgent", "codex", "devReplay"]);
    expect(docker[0]).toMatchObject({
      availability: "unavailable",
      message: "Not available in Docker projects yet.",
    });
    // A remembered pick of a provider the container cannot run falls back to one it can.
    const remembered = { instanceId: ProviderInstanceId.make("cursor"), model: "cursor-model" };
    expect(resolveDefaultProviderModelSelection(hostProviders, remembered)?.instanceId).toBe(
      "cursor",
    );
    expect(resolveDefaultProviderModelSelection(docker, remembered)?.instanceId).toBe(
      "claudeAgent",
    );
  });

  it("keeps an agent signed out in the container selectable and points it at the sign-in", () => {
    const docker = providersForDockerProject(
      hostProviders,
      projectContainerAgentSignIn({
        agents: [
          { agent: "claude", signedIn: false },
          { agent: "codex", signedIn: true },
        ],
      }),
    );
    expect(ready(docker)).toContain("claudeAgent");
    expect(docker[1]).toMatchObject({
      auth: { status: "unauthenticated" },
      setup: { canAuthenticate: true, canInstall: false },
      message: "Sign in inside the container to use it in this project.",
    });
    expect(docker[2]).toMatchObject({ auth: { status: "authenticated" }, installed: true });
    expect(docker[2]).not.toHaveProperty("message");
  });

  it("treats sign-in as unknown before the container reports", () => {
    const docker = providersForDockerProject(hostProviders, projectContainerAgentSignIn(null));
    expect(docker[1]?.auth.status).toBe("unknown");
    expect(ready(docker)).toEqual(["claudeAgent", "codex", "devReplay"]);
  });
});

describe("decideProjectContainerWarmUp", () => {
  it.each([
    [null, false, "wait"],
    ["stopped", false, "start"],
    ["missing", false, "start"],
    ["running", false, "skip"],
    ["building", false, "skip"],
    ["failed", false, "skip"],
    ["unavailable", false, "skip"],
    ["stopped", true, "skip"],
  ] as const)("%s (decided: %s) -> %s", (phase, decidedThisVisit, decision) => {
    expect(decideProjectContainerWarmUp({ phase, decidedThisVisit })).toBe(decision);
  });
});

describe("projectContainerStrip", () => {
  it("shows a strip until the container runs and holds Send only while the image builds", () => {
    const phases: ReadonlyArray<ProjectContainerPhase | null> = [
      null,
      "unavailable",
      "missing",
      "building",
      "creating",
      "starting",
      "running",
      "stopped",
      "failed",
    ];
    expect(
      phases.map((phase) => [
        phase,
        projectContainerStrip(phase),
        projectContainerBlocksSend(phase),
      ]),
    ).toEqual([
      [null, null, false],
      ["unavailable", "unavailable", false],
      ["missing", "stopped", false],
      ["building", "building", true],
      ["creating", "starting", false],
      ["starting", "starting", false],
      ["running", null, false],
      ["stopped", "stopped", false],
      ["failed", "failed", false],
    ]);
  });
});

describe("projectContainerSignInNeeded", () => {
  const signIn = { claude: false, codex: null };
  it.each([
    ["running", "claudeAgent", "claude"],
    ["running", "codex", null],
    ["running", "opencode", null],
    ["running", null, null],
    ["starting", "claudeAgent", null],
    ["stopped", "claudeAgent", null],
    [null, "claudeAgent", null],
  ] as const)("%s with %s -> %s", (phase, driver, agent) => {
    expect(
      projectContainerSignInNeeded({
        phase,
        driver: driver === null ? null : ProviderDriverKind.make(driver),
        signIn,
      }),
    ).toBe(agent);
  });

  it("asks only after the container reports a signed-out agent", () => {
    const codex = ProviderDriverKind.make("codex");
    expect(
      projectContainerSignInNeeded({
        phase: "running",
        driver: codex,
        signIn: { claude: true, codex: false },
      }),
    ).toBe("codex");
    expect(
      projectContainerSignInNeeded({
        phase: "running",
        driver: codex,
        signIn: { claude: null, codex: true },
      }),
    ).toBeNull();
  });
});
