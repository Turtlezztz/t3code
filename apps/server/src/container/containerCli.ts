/** Reading what `gh`, `git` and the Docker CLI print. Pure, so tests need neither. */

/** What `gh auth login --web` prints without a terminal: the code first, then the URL. */
export const parseDeviceSignInPrompt = (
  output: string,
): { readonly userCode: string; readonly verificationUri: string } | null => {
  const code = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i.exec(output)?.[1];
  const uri = /(https:\/\/[^\s]+\/login\/device[^\s]*)/.exec(output)?.[1];
  return code === undefined || uri === undefined
    ? null
    : { userCode: code.toUpperCase(), verificationUri: uri };
};

/**
 * The account `gh` is signed in as on github.com, from its `hosts.yml`. Without a keyring, as in
 * a container, `gh` keeps the token in the same file, so the file alone says who is signed in.
 */
export const parseGitHubHostsLogin = (hostsYaml: string): string | null => {
  let inGitHub = false;
  for (const line of hostsYaml.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inGitHub = /^["']?github\.com["']?\s*:\s*$/.test(line);
      continue;
    }
    if (!inGitHub) continue;
    const user = /^ {4}user:\s*["']?([A-Za-z0-9-]+)["']?\s*$/.exec(line);
    if (user !== null) return user[1]!;
  }
  return null;
};

type DirectoryNameProblem = "empty" | "segment" | "hidden" | "dash";

/** One path segment that is neither hidden nor read as an option. */
export const directoryNameProblem = (name: string): DirectoryNameProblem | null => {
  if (name.trim() === "" || name === "." || name === "..") return "empty";
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return "segment";
  if (name.startsWith(".")) return "hidden";
  if (name.startsWith("-")) return "dash";
  return null;
};

type CloneSource =
  | { readonly kind: "github"; readonly nameWithOwner: string; readonly name: string }
  | { readonly kind: "url"; readonly url: string; readonly name: string };

const GITHUB_NAME = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/;

/** `owner/name` goes through `gh`; anything else must be a URL `git` clones. */
export const parseCloneSource = (repository: string): CloneSource | null => {
  const trimmed = repository.trim();
  const short = GITHUB_NAME.exec(trimmed);
  if (short !== null) {
    const name = short[2]!.replace(/\.git$/, "");
    if (name === "" || name === "." || name === "..") return null;
    return { kind: "github", nameWithOwner: `${short[1]}/${name}`, name };
  }
  if (trimmed.startsWith("-")) return null;
  const scp = /^[\w.-]+@[\w.-]+:(.+)$/.exec(trimmed);
  let pathname: string;
  if (scp !== null) {
    pathname = scp[1]!;
  } else {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return null;
    pathname = url.pathname;
  }
  const name = (pathname.replace(/\/+$/, "").split("/").at(-1) ?? "").replace(/\.git$/, "");
  if (name === "" || name === "." || name === "..") return null;
  return { kind: "url", url: trimmed, name };
};

/** The clone URL of a GitHub repository, for cloning without a sign-in. */
export const gitHubCloneUrl = (nameWithOwner: string) => `https://github.com/${nameWithOwner}.git`;

/** The last meaningful line of streamed output; progress lines end in `\r`. */
export const lastOutputLine = (text: string): string | null => {
  const lines = text
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines.at(-1) ?? null;
};
