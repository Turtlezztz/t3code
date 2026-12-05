import { assert, describe, it } from "@effect/vitest";
import type { ContainerExecTarget } from "@t3tools/provider-core/server/ContainerExec";

import {
  containerAgentCommand,
  containerAgentEnvironment,
  containerMcpUrl,
  shellQuote,
} from "./containerAgent.ts";

const target: ContainerExecTarget = {
  dockerPath: "/usr/local/bin/docker",
  containerName: "t3code-project-a",
  user: "501:20",
  home: "/Users/me/.t3/containers/a/home",
  claudeConfigDir: "/Users/me/.t3/containers/logins/claude",
  codexHome: "/Users/me/.t3/containers/logins/codex",
  loopbackHost: "host.docker.internal",
};

const host = {
  PATH: "/opt/homebrew/bin:/usr/bin",
  HOME: "/Users/me",
  AWS_SECRET_ACCESS_KEY: "aws-secret",
  GITHUB_TOKEN: "gh-secret",
  ANTHROPIC_API_KEY: "sk-ant",
  HTTPS_PROXY: "http://127.0.0.1:8888",
  no_proxy: "localhost,127.0.0.1",
  CLAUDE_CONFIG_DIR: "/Users/me/.claude-work",
  TMPDIR: "/var/folders/xy/T/",
  // An admin credential for the server's own API on development servers.
  T3CODE_DEV_AUTH_TOKEN: "dev-admin",
  T3CODE_HOME: "/Users/me/.t3",
} satisfies NodeJS.ProcessEnv;

describe("containerAgentEnvironment", () => {
  it("keeps the agent's own and adapter-set variables, not the host's unrelated ones", () => {
    const environment = containerAgentEnvironment({
      target,
      environment: {
        ...host,
        CLAUDE_CODE_ENTRYPOINT: "t3-code",
        CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1",
        T3CODE_THREAD_ID: "thread-1",
        INSTANCE_ONLY: "from provider instance",
        CLAUDE_CONFIG_DIR: "/somewhere/else",
      },
      hostEnvironment: host,
      agentPrefixes: ["ANTHROPIC_", "CLAUDE_", "T3CODE_"],
    });
    assert.deepEqual(environment, {
      ANTHROPIC_API_KEY: "sk-ant",
      // Loopback on the host is the host gateway from inside the container.
      HTTPS_PROXY: "http://host.docker.internal:8888/",
      no_proxy: "localhost,127.0.0.1",
      CLAUDE_CODE_ENTRYPOINT: "t3-code",
      CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1",
      T3CODE_THREAD_ID: "thread-1",
      INSTANCE_ONLY: "from provider instance",
    });
  });
});

describe("containerAgentCommand", () => {
  it("passes values through the Docker CLI's environment, never its argv", () => {
    const command = containerAgentCommand({
      target,
      command: "claude",
      args: ["--output-format", "stream-json"],
      cwd: "/Users/me/project",
      environment: { ANTHROPIC_API_KEY: "sk-ant", T3CODE_THREAD_ID: "thread-1" },
      hostEnvironment: { PATH: host.PATH, HOME: host.HOME },
      execId: "claude-1",
    });
    assert.equal(command.command, target.dockerPath);
    assert.deepEqual(command.args, [
      "exec",
      "-i",
      "--user",
      "501:20",
      "--workdir",
      "/Users/me/project",
      "--env",
      `HOME=${target.home}`,
      "--env",
      `CLAUDE_CONFIG_DIR=${target.claudeConfigDir}`,
      "--env",
      `CODEX_HOME=${target.codexHome}`,
      "--env",
      "T3CODE_EXEC_ID=claude-1",
      "--env",
      "ANTHROPIC_API_KEY",
      "--env",
      "T3CODE_THREAD_ID",
      "t3code-project-a",
      "claude",
      "--output-format",
      "stream-json",
    ]);
    assert.notInclude(command.args.join(" "), "sk-ant");
    assert.equal(command.env.ANTHROPIC_API_KEY, "sk-ant");
    // The Docker CLI itself still runs with the host's PATH and HOME (its config and contexts).
    assert.equal(command.env.PATH, host.PATH);
    assert.equal(command.env.HOME, host.HOME);
  });
});

describe("containerMcpUrl", () => {
  it("rewrites only loopback URLs, and only for a container", () => {
    assert.equal(
      containerMcpUrl(target, "http://127.0.0.1:3773/mcp"),
      "http://host.docker.internal:3773/mcp",
    );
    assert.equal(containerMcpUrl(target, "https://mcp.example.com/x"), "https://mcp.example.com/x");
    assert.equal(
      containerMcpUrl({ ...target, loopbackHost: null }, "http://127.0.0.1:3773/mcp"),
      "http://127.0.0.1:3773/mcp",
    );
    assert.equal(
      containerMcpUrl(undefined, "http://127.0.0.1:3773/mcp"),
      "http://127.0.0.1:3773/mcp",
    );
  });
});

it("shellQuote survives single quotes", () => {
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
});
