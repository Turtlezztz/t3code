/**
 * What a Docker project's image and container are made of. Pure: the service runs the Docker CLI
 * with these values, and tests check them without Docker.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- A synchronous digest inside pure name and tag derivation.
import * as NodeCrypto from "node:crypto";

import type { ProjectContainerDistro } from "@t3tools/contracts";
import {
  CONTAINER_EXEC_ID_ENV,
  CONTAINER_KILL_HELPER,
} from "@t3tools/provider-core/server/ContainerExec";
import type * as Path from "effect/Path";

import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { projectFolderName } from "../worktreesDirectory.ts";

/** The Claude Code the server's Agent SDK speaks to; a newer CLI may not match it. */
export const CLAUDE_CODE_VERSION = "2.1.321";

export type DockerArchitecture = "amd64" | "arm64";

export const IMAGE_REPOSITORY = "t3code-project";
export const CONTAINER_NAME_PREFIX = "t3code";
/** The user the image adds, with the host user's uid and gid. */
const CONTAINER_USER_NAME = "t3";

export const LABEL_PROJECT = "t3code.project";
export const LABEL_CONFIG = "t3code.config";
export const LABEL_STATE = "t3code.state";
const LABEL_IMAGE = "t3code.image";

const sha256 = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

/**
 * Ends every process of one exec and everything below it: \`docker exec\` cannot, since stopping
 * the CLI leaves them. Only the exec's own user can read their environments (Docker grants no
 * CAP_SYS_PTRACE, not even to root), so it finds them as that user, then kills as root through
 * \`sudo -n\` when it can, which also reaches what the exec started with \`sudo\`.
 */
const KILL_HELPER_SCRIPT = `#!/bin/sh
# Usage: t3-kill <exec id>. SIGKILLs every process started with ${CONTAINER_EXEC_ID_ENV}=<exec id>
# and their descendants.
[ -n "\${1:-}" ] || exit 2
exec_id="$1"
shift
marker="${CONTAINER_EXEC_ID_ENV}=$exec_id"
self=$$

marked() {
  for environ in /proc/[0-9]*/environ; do
    pid=\${environ#/proc/}
    pid=\${pid%/environ}
    [ "$pid" = "$self" ] && continue
    if { tr '\\000' '\\n' < "$environ"; } 2>/dev/null | grep -qxF "$marker"; then
      printf '%s ' "$pid"
    fi
  done
}

# The given processes and every process below them, from the world-readable /proc/<pid>/stat.
kill_tree() {
  [ $# -gt 0 ] || return 0
  found=" $* "
  tree=""
  for stat in /proc/[0-9]*/stat; do
    { read -r line < "$stat"; } 2>/dev/null || continue
    pid=\${stat#/proc/}
    rest=\${line##*) }
    ppid=\${rest#* }
    tree="$tree \${pid%/stat}:\${ppid%% *}"
  done
  grown=1
  while [ -n "$grown" ]; do
    grown=""
    for entry in $tree; do
      case "$found" in (*" \${entry%:*} "*) continue ;; esac
      case "$found" in (*" \${entry#*:} "*) found="$found\${entry%:*} "; grown=1 ;; esac
    done
  done
  for pid in $found; do
    [ "$pid" = "$self" ] || kill -9 "$pid" 2>/dev/null || true
  done
}

if [ "\${1:-}" = "--as-root" ]; then
  shift
  kill_tree "$@" $(marked)
  exit 0
fi
# Twice: a process may fork while the first pass runs.
for pass in 1 2; do
  found=$(marked)
  if [ "$(id -u)" = 0 ] || ! sudo -n ${CONTAINER_KILL_HELPER} "$exec_id" --as-root $found 2>/dev/null; then
    kill_tree $found
  fi
done
exit 0
`;

/**
 * Ends every exec still marked in a container, such as Codex app-servers and terminals a server
 * that crashed left running. Run as the execs' user, through \`t3-kill\` for each id.
 */
export const leftoverExecsKillScript = `for environ in /proc/[0-9]*/environ; do { tr '\\000' '\\n' < "$environ"; } 2>/dev/null | grep -m 1 '^${CONTAINER_EXEC_ID_ENV}='; done | sort -u | while IFS= read -r line; do ${CONTAINER_KILL_HELPER} "\${line#*=}"; done`;

/**
 * Adds the user that owns the mounted folders. A host's gid often names another group in the
 * image (macOS's 20 is \`dialout\` on Debian), which is then reused; a user holding the uid gives
 * way, as Ubuntu's \`ubuntu\` does for 1000.
 */
const CREATE_USER_SCRIPT = `#!/bin/sh
set -eu
uid="$T3_UID"
gid="$T3_GID"
name="${CONTAINER_USER_NAME}"
[ "$uid" = 0 ] && exit 0
taken=$(awk -F: -v id="$uid" '$3 == id { print $1; exit }' /etc/passwd)
[ -n "$taken" ] && userdel "$taken"
group=$(awk -F: -v id="$gid" '$3 == id { print $1; exit }' /etc/group)
if [ -z "$group" ]; then
  if awk -F: -v n="$name" '$1 == n { found = 1 } END { exit !found }' /etc/group; then
    groupmod -g "$gid" "$name"
  else
    groupadd -g "$gid" "$name"
  fi
  group="$name"
fi
useradd -l -m -d /home/$name -s /bin/bash -u "$uid" -g "$group" "$name"
printf '%s ALL=(ALL) NOPASSWD:ALL\\n' "$name" > /etc/sudoers.d/$name
chmod 0440 /etc/sudoers.d/$name
`;

interface DistroRecipe {
  readonly base: string;
  readonly node: string;
  readonly install: string;
  readonly env?: ReadonlyArray<string>;
  readonly architectures: ReadonlyArray<DockerArchitecture>;
}

const APT_PACKAGES =
  "bash ca-certificates curl git gnupg sudo openssh-client ripgrep jq less nano procps build-essential python3 python3-venv";

const aptInstall = [
  "apt-get update",
  `apt-get install -y --no-install-recommends ${APT_PACKAGES}`,
  "mkdir -p -m 755 /etc/apt/keyrings",
  "curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg",
  "chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg",
  'echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list',
  "apt-get update",
  "apt-get install -y --no-install-recommends gh",
  "rm -rf /var/lib/apt/lists/*",
].join(" \\\n && ");

const RECIPES: Record<ProjectContainerDistro, DistroRecipe> = {
  ubuntu: {
    base: "ubuntu:24.04",
    node: "node:lts-slim",
    install: aptInstall,
    env: ["DEBIAN_FRONTEND=noninteractive"],
    architectures: ["amd64", "arm64"],
  },
  debian: {
    base: "debian:trixie",
    node: "node:lts-slim",
    install: aptInstall,
    env: ["DEBIAN_FRONTEND=noninteractive"],
    architectures: ["amd64", "arm64"],
  },
  fedora: {
    base: "fedora:latest",
    node: "node:lts-slim",
    install: [
      "dnf install -y --setopt=install_weak_deps=False bash ca-certificates curl git gh sudo openssh-clients ripgrep jq less nano procps-ng findutils shadow-utils gawk gcc gcc-c++ make python3 libstdc++",
      "dnf clean all",
    ].join(" \\\n && "),
    architectures: ["amd64", "arm64"],
  },
  archlinux: {
    base: "archlinux:latest",
    node: "node:lts-slim",
    install: [
      // pacman's download sandbox needs kernel features Docker does not grant.
      "sed -i 's/^#\\?DisableSandbox.*/DisableSandbox/' /etc/pacman.conf",
      "pacman -Syu --noconfirm --needed bash ca-certificates curl git github-cli sudo openssh ripgrep jq less nano procps-ng gawk base-devel python",
      "pacman -Scc --noconfirm",
    ].join(" \\\n && "),
    // Arch Linux publishes its official image for amd64 only.
    architectures: ["amd64"],
  },
  alpine: {
    base: "alpine:3",
    node: "node:lts-alpine",
    install:
      "apk add --no-cache bash ca-certificates curl git github-cli sudo openssh-client ripgrep jq less nano procps shadow gawk coreutils grep build-base python3 libstdc++ libgcc",
    // Claude Code's bundled ripgrep is built for glibc.
    env: ["USE_BUILTIN_RIPGREP=0"],
    architectures: ["amd64", "arm64"],
  },
};

export const distroArchitectures = (distro: ProjectContainerDistro) =>
  RECIPES[distro].architectures;

/** The Dockerfile for one distro. The build context holds the two scripts beside it. */
export const dockerfile = (distro: ProjectContainerDistro): string => {
  const recipe = RECIPES[distro];
  return [
    `FROM ${recipe.node} AS node`,
    `FROM ${recipe.base}`,
    "ARG T3_UID",
    "ARG T3_GID",
    ...(recipe.env ?? []).map((entry) => `ENV ${entry}`),
    "ENV DISABLE_AUTOUPDATER=1",
    `RUN ${recipe.install}`,
    "COPY --from=node /usr/local/bin/node /usr/local/bin/node",
    "COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm",
    [
      "RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm",
      "ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx",
      `npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} @openai/codex@latest`,
      "npm cache clean --force",
      "claude --version",
      "codex --version",
    ].join(" \\\n && "),
    `COPY t3-kill ${CONTAINER_KILL_HELPER}`,
    "COPY create-user.sh /tmp/create-user.sh",
    [
      `RUN chmod 0755 ${CONTAINER_KILL_HELPER}`,
      "git config --system --add safe.directory '*'",
      "sh /tmp/create-user.sh",
      "rm /tmp/create-user.sh",
    ].join(" \\\n && "),
    `LABEL ${LABEL_IMAGE}="${distro}"`,
    'CMD ["sleep", "infinity"]',
    "",
  ].join("\n");
};

interface ImageSpec {
  readonly distro: ProjectContainerDistro;
  readonly architecture: DockerArchitecture;
  readonly uid: number;
  readonly gid: number;
}

interface ImageBuild {
  readonly tag: string;
  readonly platform: string;
  readonly buildArgs: Readonly<Record<string, string>>;
  /** File name to content, the whole build context. */
  readonly context: Readonly<Record<string, string>>;
}

/** The tag names the recipe's hash, so a changed Dockerfile or user builds a new image. */
export const imageBuild = (spec: ImageSpec, repository = IMAGE_REPOSITORY): ImageBuild => {
  const context = {
    Dockerfile: dockerfile(spec.distro),
    "t3-kill": KILL_HELPER_SCRIPT,
    "create-user.sh": CREATE_USER_SCRIPT,
  };
  const buildArgs = { T3_UID: String(spec.uid), T3_GID: String(spec.gid) };
  const hash = sha256(JSON.stringify({ context, buildArgs, architecture: spec.architecture }));
  return {
    tag: `${repository}:${spec.distro}-${spec.architecture}-${hash.slice(0, 12)}`,
    platform: `linux/${spec.architecture}`,
    buildArgs,
    context,
  };
};

/** Identifies this T3 install's containers, so two installs on one Docker never touch each other's. */
export const stateMarker = (stateDir: string) => sha256(stateDir).slice(0, 16);

/** Deterministic per project and install; Docker allows `[a-zA-Z0-9][a-zA-Z0-9_.-]*`. */
export const containerName = (
  projectId: string,
  stateDir: string,
  prefix = CONTAINER_NAME_PREFIX,
): string => {
  const slug = projectId
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 40)
    .replace(/[-_.]+$/, "");
  const suffix = sha256(`${stateDir}\0${projectId}`).slice(0, 10);
  return slug === "" ? `${prefix}-${suffix}` : `${prefix}-${slug}-${suffix}`;
};

export { projectFolderName };

export interface ContainerRunSpec {
  readonly name: string;
  readonly image: string;
  readonly platform: string;
  readonly projectId: string;
  readonly stateMarker: string;
  readonly user: string;
  /** Host folders mounted at the same path. */
  readonly mounts: ReadonlyArray<{ readonly path: string; readonly readOnly: boolean }>;
  /** Null shares the host's network (Linux). */
  readonly bridge: { readonly publishedPorts: ReadonlyArray<number> } | null;
}

type SharedFolderProblem = "root" | "home" | "data";

export interface SharedFolderGuard {
  readonly home: string;
  /** T3 Code's base and state folders. */
  readonly dataDirs: ReadonlyArray<string>;
}

/**
 * A folder too wide to share: the whole disk, the home folder or one holding it, or one holding
 * T3 Code's own data. Check the path as given and with symlinks resolved.
 */
export const sharedFolderProblem = (
  path: Path.Path,
  folder: string,
  guarded: SharedFolderGuard,
): SharedFolderProblem | null => {
  if (path.dirname(folder) === folder) return "root";
  if (isWithinRoot(path, guarded.home, folder)) return "home";
  if (guarded.dataDirs.some((dataDir) => isWithinRoot(path, dataDir, folder))) return "data";
  return null;
};

export const sharedFolderProblemText = (folder: string, problem: SharedFolderProblem) =>
  `${folder} is too wide to share with a Docker project's container: it ${problem === "root" ? "is the whole disk" : problem === "home" ? "is or holds your home folder" : "holds T3 Code's own data"}.`;

/** The folders among `folders` that no mount in `covered`, nor another of them, already holds. */
export const extraMountFolders = (
  path: Path.Path,
  folders: ReadonlyArray<string>,
  covered: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const kept: Array<string> = [];
  for (const folder of [...new Set(folders.map((entry) => path.resolve(entry)))].toSorted(
    (left, right) => left.length - right.length,
  )) {
    if ([...covered, ...kept].some((root) => isWithinRoot(path, folder, root))) continue;
    kept.push(folder);
  }
  return kept;
};

// `--mount` reads its value as one CSV record.
const csvField = (field: string) =>
  /[",\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;

const runArgsWithoutConfigLabel = (spec: ContainerRunSpec): ReadonlyArray<string> => [
  "run",
  "-d",
  "--init",
  "--name",
  spec.name,
  "--platform",
  spec.platform,
  "--label",
  `${LABEL_PROJECT}=${spec.projectId}`,
  "--label",
  `${LABEL_STATE}=${spec.stateMarker}`,
  "--user",
  spec.user,
  // Create and start never fetch anything: an image is only ever built, in the background.
  "--pull",
  "never",
  ...[...spec.mounts]
    .sort((left, right) => left.path.localeCompare(right.path))
    .flatMap((mount) => [
      "--mount",
      [
        "type=bind",
        csvField(`source=${mount.path}`),
        csvField(`target=${mount.path}`),
        ...(mount.readOnly ? ["readonly"] : []),
      ].join(","),
    ]),
  ...(spec.bridge === null
    ? ["--network", "host"]
    : [
        "--add-host",
        "host.docker.internal:host-gateway",
        ...[...new Set(spec.bridge.publishedPorts)]
          .sort((left, right) => left - right)
          .flatMap((port) => ["--publish", `127.0.0.1:${port}:${port}`]),
      ]),
];

/** Changes whenever the container would be created differently, which then recreates it. */
export const containerConfigHash = (spec: ContainerRunSpec): string =>
  sha256(JSON.stringify([spec.image, ...runArgsWithoutConfigLabel(spec)])).slice(0, 16);

export const containerRunArgs = (spec: ContainerRunSpec): ReadonlyArray<string> => [
  ...runArgsWithoutConfigLabel(spec),
  "--label",
  `${LABEL_CONFIG}=${containerConfigHash(spec)}`,
  spec.image,
  "sleep",
  "infinity",
];
