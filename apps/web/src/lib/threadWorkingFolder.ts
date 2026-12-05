/**
 * The folder a thread works in: its worktree, else the first folder its scope is limited to (the
 * agent's cwd), else the project folder.
 */
export function threadWorkingFolder(input: {
  readonly worktreePath: string | null | undefined;
  readonly workspaceScope: ReadonlyArray<string> | null | undefined;
  readonly workspaceRoot: string;
}): string {
  return input.worktreePath ?? input.workspaceScope?.[0] ?? input.workspaceRoot;
}
