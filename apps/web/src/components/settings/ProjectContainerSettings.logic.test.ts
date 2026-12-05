import { describe, expect, it } from "vite-plus/test";

import {
  folderNameProblem,
  GITHUB_SIGN_IN_IDLE,
  nextGitHubSignInState,
  projectContainerActions,
  repositoryFolderName,
  type GitHubSignInState,
} from "./ProjectContainerSettings.logic";

const prompt = {
  userCode: "ABCD-1234",
  verificationUri: "https://github.com/login/device",
  expiresAt: "2026-12-05T10:15:00.000Z",
};

describe("projectContainerActions", () => {
  it("offers what each phase allows", () => {
    expect(projectContainerActions("running")).toEqual({
      start: false,
      stop: true,
      rebuild: true,
      busy: false,
    });
    expect(projectContainerActions("stopped")).toMatchObject({ start: true, rebuild: true });
    expect(projectContainerActions("failed")).toMatchObject({ start: true, rebuild: true });
    // Nothing to rebuild before the first start.
    expect(projectContainerActions("missing")).toMatchObject({ start: true, rebuild: false });
    for (const phase of ["building", "creating", "starting"] as const) {
      expect(projectContainerActions(phase)).toEqual({
        start: false,
        stop: false,
        rebuild: false,
        busy: true,
      });
    }
    expect(projectContainerActions("unavailable")).toEqual({
      start: false,
      stop: false,
      rebuild: false,
      busy: false,
    });
  });
});

describe("nextGitHubSignInState", () => {
  const waiting: GitHubSignInState = { status: "waiting", prompt };

  it("walks a sign-in from code to the wait's outcome", () => {
    const starting = nextGitHubSignInState(GITHUB_SIGN_IN_IDLE, { type: "start" });
    expect(starting).toEqual({ status: "starting" });
    expect(nextGitHubSignInState(starting, { type: "prompt", prompt })).toEqual(waiting);
    expect(
      nextGitHubSignInState(starting, { type: "start-failed", message: "Retry when running" }),
    ).toEqual({ status: "failed", message: "Retry when running" });
    expect(
      nextGitHubSignInState(waiting, {
        type: "finished",
        prompt,
        result: { status: "signed-in", login: "octocat" },
      }),
    ).toEqual(GITHUB_SIGN_IN_IDLE);
    expect(
      nextGitHubSignInState(waiting, {
        type: "finished",
        prompt,
        result: { status: "expired", login: null },
      }),
    ).toEqual({ status: "expired" });
    expect(
      nextGitHubSignInState(waiting, {
        type: "finished",
        prompt,
        result: { status: "failed", login: null },
      }),
    ).toEqual({ status: "failed", message: "" });
    expect(
      nextGitHubSignInState(waiting, { type: "wait-failed", prompt, message: "Disconnected" }),
    ).toEqual({ status: "failed", message: "Disconnected" });
  });

  it("drops answers for an attempt that was cancelled or replaced", () => {
    const cancelled = nextGitHubSignInState(waiting, { type: "cancel" });
    expect(cancelled).toEqual(GITHUB_SIGN_IN_IDLE);
    expect(nextGitHubSignInState(cancelled, { type: "prompt", prompt })).toBe(cancelled);
    expect(
      nextGitHubSignInState(cancelled, {
        type: "finished",
        prompt,
        result: { status: "expired", login: null },
      }),
    ).toBe(cancelled);
    const retried: GitHubSignInState = { status: "waiting", prompt: { ...prompt } };
    expect(
      nextGitHubSignInState(retried, {
        type: "finished",
        prompt,
        result: { status: "expired", login: null },
      }),
    ).toBe(retried);
  });
});

describe("repositoryFolderName", () => {
  it.each([
    ["octocat/hello-world", "hello-world"],
    ["  octocat/hello-world.git ", "hello-world"],
    ["https://github.com/octocat/hello-world.git", "hello-world"],
    ["https://gitlab.com/group/sub/project/", "project"],
    ["git@github.com:octocat/hello-world.git", "hello-world"],
    ["ssh://git@example.com:2222/repo.git", "repo"],
  ])("%s clones into %s", (input, name) => {
    expect(repositoryFolderName(input)).toBe(name);
  });

  it.each(["", "hello-world", "-o/evil", "file:///tmp/repo", "https://github.com/", "a/b/c"])(
    "rejects %j",
    (input) => {
      expect(repositoryFolderName(input)).toBeNull();
    },
  );
});

describe("folderNameProblem", () => {
  it.each([
    ["app", null],
    ["my.app", null],
    ["a/b", "segment"],
    ["..", "segment"],
    [".hidden", "hidden"],
    ["-rf", "dash"],
  ] as const)("%s → %s", (name, problem) => {
    expect(folderNameProblem(name)).toBe(problem);
  });
});
