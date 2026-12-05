import type {
  ProjectContainerGitHubSignInStartResult,
  ProjectContainerGitHubSignInWaitResult,
  ProjectContainerPhase,
} from "@t3tools/contracts";

export interface ProjectContainerActions {
  readonly start: boolean;
  readonly stop: boolean;
  readonly rebuild: boolean;
  /** Docker is building, creating or starting it; every lifecycle action waits. */
  readonly busy: boolean;
}

export function projectContainerActions(phase: ProjectContainerPhase): ProjectContainerActions {
  switch (phase) {
    case "running":
      return { start: false, stop: true, rebuild: true, busy: false };
    case "stopped":
    case "failed":
      return { start: true, stop: false, rebuild: true, busy: false };
    case "missing":
      return { start: true, stop: false, rebuild: false, busy: false };
    case "building":
    case "creating":
    case "starting":
      return { start: false, stop: false, rebuild: false, busy: true };
    case "unavailable":
      return { start: false, stop: false, rebuild: false, busy: false };
  }
}

export type GitHubSignInState =
  | { readonly status: "idle" }
  /** Asking for a code; the server starts the container first when it is not running. */
  | { readonly status: "starting" }
  | { readonly status: "waiting"; readonly prompt: ProjectContainerGitHubSignInStartResult }
  | { readonly status: "expired" }
  | { readonly status: "failed"; readonly message: string };

export type GitHubSignInEvent =
  | { readonly type: "start" }
  | { readonly type: "prompt"; readonly prompt: ProjectContainerGitHubSignInStartResult }
  | { readonly type: "start-failed"; readonly message: string }
  | {
      readonly type: "finished";
      readonly prompt: ProjectContainerGitHubSignInStartResult;
      readonly result: ProjectContainerGitHubSignInWaitResult;
    }
  | {
      readonly type: "wait-failed";
      readonly prompt: ProjectContainerGitHubSignInStartResult;
      readonly message: string;
    }
  | { readonly type: "cancel" };

export const GITHUB_SIGN_IN_IDLE: GitHubSignInState = { status: "idle" };

/** Results of an attempt the person cancelled or replaced are dropped. */
export function nextGitHubSignInState(
  state: GitHubSignInState,
  event: GitHubSignInEvent,
): GitHubSignInState {
  switch (event.type) {
    case "start":
      return { status: "starting" };
    case "prompt":
      return state.status === "starting" ? { status: "waiting", prompt: event.prompt } : state;
    case "start-failed":
      return state.status === "starting" ? { status: "failed", message: event.message } : state;
    case "finished":
    case "wait-failed":
      if (state.status !== "waiting" || state.prompt !== event.prompt) return state;
      if (event.type === "wait-failed") return { status: "failed", message: event.message };
      return afterSignInWait(event.result);
    case "cancel":
      return GITHUB_SIGN_IN_IDLE;
  }
}

function afterSignInWait(result: ProjectContainerGitHubSignInWaitResult): GitHubSignInState {
  switch (result.status) {
    case "signed-in":
    case "cancelled":
      return GITHUB_SIGN_IN_IDLE;
    case "expired":
      return { status: "expired" };
    case "failed":
      // The server reports no reason; the panel words it.
      return { status: "failed", message: "" };
  }
}

/** Whether leaving the panel has a server-side sign-in to cancel. */
export function gitHubSignInPending(state: GitHubSignInState): boolean {
  return state.status === "starting" || state.status === "waiting";
}

const GITHUB_REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/([A-Za-z0-9._-]{1,100})$/;

/**
 * The folder a repository clones into by default, or null when the text is neither
 * `owner/name` nor a clone URL. The server parses it again and has the last word.
 */
export function repositoryFolderName(repository: string): string | null {
  const trimmed = repository.trim();
  const short = GITHUB_REPOSITORY.exec(trimmed);
  let name: string;
  if (short !== null) {
    name = short[1]!;
  } else {
    if (trimmed.startsWith("-")) return null;
    const scp = /^[\w.-]+@[\w.-]+:(.+)$/.exec(trimmed);
    let pathname: string;
    if (scp !== null) {
      pathname = scp[1]!;
    } else {
      if (!/^(https?|ssh|git):\/\//i.test(trimmed) || !URL.canParse(trimmed)) return null;
      pathname = new URL(trimmed).pathname;
    }
    name = pathname.replace(/\/+$/, "").split("/").at(-1) ?? "";
  }
  name = name.replace(/\.git$/, "");
  return name === "" || name === "." || name === ".." ? null : name;
}

export type FolderNameProblem = "segment" | "hidden" | "dash";

export function folderNameProblem(name: string): FolderNameProblem | null {
  if (name === "." || name === ".." || /[/\\\0]/.test(name)) return "segment";
  if (name.startsWith(".")) return "hidden";
  if (name.startsWith("-")) return "dash";
  return null;
}
