import { describe, expect, it } from "vite-plus/test";

import { threadWorkingFolder } from "./threadWorkingFolder";

describe("threadWorkingFolder", () => {
  it.each([
    [{ worktreePath: "/wt/task", workspaceScope: ["/p/api"] }, "/wt/task"],
    [{ worktreePath: null, workspaceScope: ["/p/api", "/p/web"] }, "/p/api"],
    [{ worktreePath: null, workspaceScope: null }, "/p"],
    [{ worktreePath: undefined, workspaceScope: [] }, "/p"],
  ])("%j -> %s", (thread, expected) => {
    expect(threadWorkingFolder({ ...thread, workspaceRoot: "/p" })).toBe(expected);
  });
});
