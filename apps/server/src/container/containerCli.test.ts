import { describe, expect, it } from "vite-plus/test";

import {
  directoryNameProblem,
  lastOutputLine,
  parseCloneSource,
  parseDeviceSignInPrompt,
  parseGitHubHostsLogin,
} from "./containerCli.ts";

describe("parseDeviceSignInPrompt", () => {
  it("reads the code and URL gh prints without a terminal", () => {
    // Captured from `gh auth login --web` under `docker exec` without -t (gh 2.106).
    const output = [
      "",
      "! Failed to copy one-time code to clipboard",
      "  No clipboard utilities available. Please install xsel, xclip, wl-clipboard or Termux:API add-on for termux-clipboard-get/set.",
      "! First copy your one-time code: 3D2A-3151",
      "Open this URL to continue in your web browser: https://github.com/login/device",
    ].join("\n");
    expect(parseDeviceSignInPrompt(output)).toEqual({
      userCode: "3D2A-3151",
      verificationUri: "https://github.com/login/device",
    });
  });

  it("waits until both have arrived", () => {
    expect(parseDeviceSignInPrompt("! First copy your one-time code: 3D2A-3151\n")).toBeNull();
  });
});

describe("parseGitHubHostsLogin", () => {
  it("reads github.com's active account", () => {
    const hosts = [
      "github.example.com:",
      "    user: someone-else",
      "github.com:",
      "    users:",
      "        octocat:",
      "            oauth_token: gho_x",
      "    git_protocol: https",
      "    oauth_token: gho_x",
      "    user: octocat",
    ].join("\n");
    expect(parseGitHubHostsLogin(hosts)).toBe("octocat");
  });

  it("is null when signed out", () => {
    expect(parseGitHubHostsLogin("")).toBeNull();
    expect(parseGitHubHostsLogin("github.com:\n    git_protocol: https\n")).toBeNull();
  });
});

describe("directoryNameProblem", () => {
  it("accepts one plain segment", () => {
    expect(directoryNameProblem("my-repo")).toBeNull();
    expect(directoryNameProblem("a/b")).toBe("segment");
    expect(directoryNameProblem("..")).toBe("empty");
    expect(directoryNameProblem(".hidden")).toBe("hidden");
    expect(directoryNameProblem("-rf")).toBe("dash");
  });
});

describe("parseCloneSource", () => {
  it("sends owner/name through gh and URLs through git", () => {
    expect(parseCloneSource("octocat/Hello-World")).toEqual({
      kind: "github",
      nameWithOwner: "octocat/Hello-World",
      name: "Hello-World",
    });
    expect(parseCloneSource("https://gitlab.com/group/sub/repo.git")).toEqual({
      kind: "url",
      url: "https://gitlab.com/group/sub/repo.git",
      name: "repo",
    });
    expect(parseCloneSource("git@github.com:octocat/Spoon-Knife.git")).toMatchObject({
      kind: "url",
      name: "Spoon-Knife",
    });
  });

  it("refuses what git would read as an option or a local path", () => {
    expect(parseCloneSource("--upload-pack=evil")).toBeNull();
    expect(parseCloneSource("file:///etc")).toBeNull();
    expect(parseCloneSource("/etc/passwd")).toBeNull();
  });
});

describe("lastOutputLine", () => {
  it("takes the last progress line, split on carriage returns", () => {
    expect(lastOutputLine("Receiving objects:  10%\rReceiving objects: 100%\n")).toBe(
      "Receiving objects: 100%",
    );
    expect(lastOutputLine("\n\n")).toBeNull();
  });
});
