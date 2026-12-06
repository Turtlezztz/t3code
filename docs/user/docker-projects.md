# Docker projects

A Docker project runs its agents and terminals inside its own Linux container instead of directly on your machine. Use one when several repositories should share one isolated environment, or when you want agents in **Full access** without giving them your whole computer.

The project folder stays on your machine and is mounted into the container at the same path, so its repositories appear in both places. Diffs, checkpoints and the editor read the same files as the agent.

## Requirements

- Docker Desktop or Docker Engine, installed and running on the machine that runs T3 Code.
- A macOS or Linux host. Windows hosts are not supported yet.
- Claude or Codex. No other provider runs inside a container yet.

## Create a Docker project

1. Open **Add project** (command palette) and choose **Docker project**.
2. Enter a name. The project goes in `~/t3-projects/<name>` unless you pick another folder; an existing folder that already holds repositories is fine, they are mounted as they are.
3. Pick an architecture and a distribution. **Native** matches your machine and is fastest; the other architecture runs emulated and is much slower. Ubuntu is the default. Debian, Fedora, Arch Linux (amd64 only) and Alpine appear after you turn on **Settings → Labs → Experimental Docker distros**.

The first start builds the container's image, which can take a few minutes. Until it finishes, messages in the project fail with a note that the container is still being set up.

An existing project can become a Docker project from its settings: **Settings → Projects → Container → Use a container**. **Stop using a container** turns it back: the container is removed, the files stay, and new turns run directly on your machine.

## Sign in

**GitHub** belongs to each container. Under **Settings → Projects → Container → GitHub**, choose **Sign in with GitHub**, then approve the code on github.com. `git` and `gh` inside that container use this account. The sign-in survives a rebuild and **Stop using a container**; deleting the project removes it.

**Add repositories** from the same panel: pick one of your GitHub repositories or paste a clone URL. It is cloned into the project folder from inside the container.

**Claude and Codex** sign in once for every Docker project on the machine. Open a terminal in a thread of any Docker project (it runs inside the container) and run:

- Claude: `claude`, then type `/login`.
- Codex: `codex login --device-auth`, then open the link and enter the code.

These sign-ins are separate from the ones on your machine.

## Choose what a chat works in

For a new chat in the project folder, the folder control next to the workspace picker chooses **Whole container**, one repository, or several. The agent starts in the first one you pick and is pointed at and granted only those. This is not a wall: everything mounted into the container stays reachable from inside it.

**New worktree** works as in [projects with several repositories](./multi-repo-projects.md#worktree-threads); the worktrees are mounted into the container too.

## Reach dev servers

- **macOS**: list the ports your dev servers use under **Published ports** (when creating the project or in its settings). Each one is reachable on `localhost` at the same number.
- **Linux**: the container shares the host's network, so every port is reachable directly and nothing needs publishing.

## Start, stop and rebuild

Sending a message or opening a terminal starts a stopped container.

A running container stops on its own after 10 minutes without activity, and starts again the next time you send a message or open a terminal. Activity is an agent working in any chat of the project (including while it waits for your approval or a model's answer), a command running in one of its terminals (a dev server, a build, a project script), or typing into or output from a terminal. Background processes started outside a terminal, such as a server an agent launched with `nohup`, do not keep it running.

In the project's **Container** settings:

- **Stop** ends everything running inside. Nothing is lost.
- **Rebuild** removes the container and builds its image again with fresh base images.
- Changing published ports or the project's extra folders recreates the container the next time it is used.

Rebuilding or recreating keeps the project folder, worktrees, the container's home folder (GitHub sign-in, Git settings, caches) and the agent sign-ins. Anything installed elsewhere inside the container, such as system packages added with `sudo`, is gone afterwards.

## What runs where

| Inside the container                                    | On your machine                                       |
| ------------------------------------------------------- | ----------------------------------------------------- |
| Claude and Codex                                        | The T3 Code server                                    |
| Terminals                                               | Git status, diffs, checkpoints and rewind             |
| Setup, settle and project scripts                       | Commit, push and pull request buttons                 |
| `git` and `gh` run by agents (container's GitHub login) | Open in editor, file search                           |
|                                                         | Worktree creation, including `worktreeLayout` scripts |

The app's push and pull request buttons therefore use your machine's Git credentials, while agents and terminals use the container's GitHub sign-in.

Commits made with the app's own commit button in a Docker project do not run the repository's Git hooks; commit from the project's terminal, or let the agent commit, to run them.

## Limits

- Only Claude and Codex run in Docker projects.
- Automatic port and preview discovery does not see servers inside the container; open them by URL.
- Your own Claude Code setup on this machine (plugins, settings and MCP servers from `~/.claude`) is not carried in. MCP servers you add in T3 Code are, but those that start a local command need that command inside the container.
- Codex's own sandbox is off inside the container, because the container is the boundary. Permission modes still decide what asks first.
- Extra folders added from elsewhere are mounted too, except a whole disk, your home folder or T3 Code's data folder. Folders missing on your machine are not shared until they exist.
