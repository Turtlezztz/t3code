# Docker projects

A Docker project is a project whose `container` config is set. Its folder stays on the host; its
agents and terminals run in one container per project through `docker exec`. The service is
[`ProjectContainers`](../../apps/server/src/container/ProjectContainers.ts), implemented on the
Docker CLI in [`DockerProjectContainers`](../../apps/server/src/container/DockerProjectContainers.ts);
exec and kill commands are built in
[`ContainerExec`](../../packages/provider-core/src/server/ContainerExec.ts).

## Same path on both sides, no translation

Every shared folder is bind-mounted at its own absolute host path: the project folder, its extra
tracked folders, the project's own part of each managed worktrees directory
(`<worktrees>/docker/<projectId>`, where its worktrees, task folders and handoff checkouts are
created), the attachments directory (read-only), the container's home and the shared agent login
folder. Git worktree `.git` files and `commondir` hold
absolute paths, and the server, agents, checkpoints and diffs all exchange paths, so nothing
translates one. Consequences:

- **No Windows hosts.** A Windows path cannot be a Linux mount target; the server reports Docker
  projects as unavailable there and refuses to create one.
- **A container process can only read what is mounted.** Anything an agent must open (attachments,
  task output, transcripts, worktrees) has to live under one of those folders. Adding a new
  location means adding a mount, which changes the container's config hash and recreates it.
- **Mounts are the isolation boundary.** `sharedFolderProblem` refuses every mount source that is a
  filesystem root, the home folder or an ancestor, or holds T3's base or state directory, as given
  and after resolving symlinks. `ProjectService` runs the same check on the project folder when a
  Docker project is created, converted or moved. A path of the project outside every mount (a
  worktree made before the per-project layout) fails in `ensureForPath` instead of running on the
  host.

## The server and Git stay on the host

Only agents, terminals and the scripts that run through terminals go inside. Git status, diffs,
checkpoints, worktree creation (including `worktreeLayout` commands), file search, the commit / push
/ PR actions and "open in editor" run on the host against the same paths. So the app's push and PR
use the host's credentials while agents use the container's own `gh` sign-in (its home folder on
the host, one per project).

A container process can write every mounted repository's `.git`, so host Git in a Docker project's
paths distrusts repository config. Both spawn points
([`GitVcsDriverCore`](../../apps/server/src/vcs/GitVcsDriverCore.ts) `executeRaw` and
[`VcsProcess`](../../apps/server/src/vcs/VcsProcess.ts)) ask
[`ContainerPaths`](../../apps/server/src/container/ContainerPaths.ts) (`ownsPath`: records only,
no Docker, cached two seconds, true when the lookup fails), read the relevant keys with
`git config --show-scope`, and append overrides as `GIT_CONFIG_*` entries
([`hostGitHardening`](../../apps/server/src/container/hostGitHardening.ts)):

- Fixed: `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `core.gitProxy=`,
  `core.alternateRefsCommand=`, `diff.external=`, `protocol.ext.allow=never`; `diff`, `log`,
  `show` and `stash show` also get `--no-ext-diff --no-textconv`. Repository hooks never run, the
  approved-push flow included (`pushHooks` reports none).
- Pinned to the host user's own value (system, global or environment scope) or a neutral default:
  `core.sshCommand`, `core.askPass`, `core.editor`, `sequence.editor`, `gpg.program` /
  `gpg.{openpgp,x509,ssh}.program`, `gpg.ssh.defaultKeyCommand`, and `credential.helper` (cleared,
  then the user's helpers, URL-scoped ones included, added again).
- Named keys seen in the read: every configured hook gets `hook.<name>.enabled=false`;
  repository-scope `remote.<name>.uploadpack` / `receivepack` are reset; `submodule.<name>.update`
  set to `!command` becomes `checkout`.

This hardens known vectors; it is not a sandbox. Still open: named keys are read before the command
starts, so one written in between (a configured hook, `remote.*.uploadpack`) runs once;
`filter.<driver>.clean`/`smudge`/`process` and `merge.<driver>.driver` still run (neutralizing
filters would make the commit button store git-crypt or LFS files decrypted); a push to a remote
that is a local path runs that repository's receive hooks; plumbing calls outside the two spawn
points (`rev-parse`, `worktree list`, `symbolic-ref` in `worktreeContainer`,
`RepositoryIdentityResolver`, `AgentSessionScanner`) run unhardened, which is safe only because
those commands start nothing; tools that build their own Git layers (the CLI) get no
`ContainerPaths` and treat every path as a host path.

## The orchestrator lock decides the build split

`ensureForProject` and `ensureForPath` are called while resolving a turn's runtime policy, under
the orchestrator's dispatch lock, and when opening a terminal. They may create or start a container
from an image that is already there (seconds, `--pull never`), but must never build one: a build
takes minutes and would stall every other command. If the image is missing they kick off the build
detached and fail at once with a message for the person. `start`, `rebuild` and the GitHub actions
are the person's own requests and wait for the whole build. One start per project runs detached
from its callers, so a client leaving mid-build does not leave half an image.

The container's labels carry a hash of everything it was created with (image, mounts, ports,
network). A running container is never replaced because that hash changed, since that would end the
work inside it: `ensure*` and `start` use it as it is and its snapshot says "Restart the container
to apply changed settings." A stopped one with a different hash is recreated on its next start, and
`rebuild` always recreates.

## Idle stop

A running container stops after a stretch of inactivity, judged from what the server knows, never
from processes inside: an agent waiting minutes on a model uses no CPU, and an idle Codex
app-server stays alive between turns, so neither liveness nor load says anything. The runtime owns
the decision ([`ContainerIdle`](../../apps/server/src/container/ContainerIdle.ts)) and asks, once
a minute per running container: runs and pending background work in the projections, the terminal
manager's process check and last input/output through
[`ContainerActivity`](../../apps/server/src/container/ContainerActivity.ts) (it sits above the
runtime, so it fills that slot as `ContainerPaths` is filled the other way), and its own
operations. `ensure*` counts; `ownsPath`, snapshot refreshes and subscriptions must not, or an open
client would keep every container alive. A lookup that fails counts as activity. The stop
re-checks under the project's lock after marking itself in progress, and every counted operation
marks itself busy before waiting for a stop under way, so a turn racing the stop either keeps the
container or starts it again.

## Ending an exec

Killing the `docker exec` client does not stop the process inside the container. Every long-lived
exec therefore carries `T3CODE_EXEC_ID`, and the image's `t3-kill <id>` SIGKILLs every process with
that marker and its descendants. It must run as the exec's own user: Docker grants no
`CAP_SYS_PTRACE`, so even root cannot read another user's `/proc/<pid>/environ`. Claude's process
group watcher runs the kill when the server dies; Codex app-servers and terminals are killed on an
orderly close. After a crash, the next server lists this install's running containers at startup
and runs `t3-kill` for every exec id still marked in each (as the execs' user); every `ensure*` and
start waits for that sweep (at most 30 seconds) before handing the container out.

## Agents

- [`runsInContainers`](../../packages/provider-core/src/server/ProviderAdapter.ts) on the adapter
  is the single switch for which providers may run inside. The
  [session manager](../../apps/server/src/orchestration-v2/ProviderSessionManager.ts) refuses any
  other adapter before spawning, and refuses to attach a thread to a live session opened in a
  different place (host or another container).
- **Never fall back to the host.** A Docker project's turn runs in its container or fails. Treat
  `Option.none()` from `ensure*` only as "not a Docker project", never as the answer to an error.
- **Shared agent login.** `CLAUDE_CONFIG_DIR` and `CODEX_HOME` point into one host folder mounted
  in every container at the same path, so one sign-in serves every Docker project and the host
  server can read Claude's session transcripts there (resume, subagent tails, forks). It also means
  every container can read and write the others' transcripts and agent config.
- **One Codex app-server per (instance, Docker project).** Codex shares a session across threads,
  and a session's process runs in one place, so the orchestrator scopes the shared session id by
  project for Docker projects.
- Variables for agents travel in the Docker CLI's environment, not its argv
  ([`containerAgent.ts`](../../apps/server/src/provider/containerAgent.ts)). Loopback URLs (T3's
  MCP server, user MCP servers) are rewritten to `host.docker.internal` on bridge networking; Linux
  hosts use `--network host` and need no rewrite.

## Mapping a path to its project

[`ensureForPath`](../../apps/server/src/container/DockerProjectContainers.ts) serves terminals and
scripts, which only know a cwd. It checks each project's own worktrees folder, Docker projects'
folders and tracked folders, then task folders and thread worktrees from the records, then follows
a linked worktree's `.git` file and `commondir` back to its repository. The last step covers a
worktree created a moment ago that no record names yet; without it a setup script would run on the
host. A failed lookup fails the call; it never reads as "not a Docker project". The same resolution
answers `ContainerPaths` for host Git and worktree placement: the live service installs it into the
server's `ContainerPaths` slot, which treats every path as owned until then.

A deleted project's container home (its GitHub sign-in) is removed on the next project event or
start, container or not, but only for ids this install's store knows as deleted: another install
may share the base directory.

## Thread scope

`workspaceScope` on a thread in the project folder lists the tracked folders it works in, the first
being its cwd. It points the agent and decides what it is granted; it is not a filesystem fence, in
a container or on the host.
