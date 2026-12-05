import type {
  ProjectContainerAgent,
  ProjectContainerArchitecture,
  ProjectContainerDistro,
  ProjectContainerDockerStatus,
  ProjectContainerPhase,
} from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

type HostArchitecture = ProjectContainerDockerStatus["architecture"];
type ResolvedArchitecture = Exclude<ProjectContainerArchitecture, "native">;

// Product names stay English.
const DISTRO_LABELS: Record<ProjectContainerDistro, string> = {
  ubuntu: "Ubuntu",
  debian: "Debian",
  fedora: "Fedora",
  archlinux: "Arch Linux",
  alpine: "Alpine",
};

export const PROJECT_CONTAINER_AGENT_NAMES: Record<ProjectContainerAgent, string> = {
  claude: "Claude",
  codex: "Codex",
};

// Typed in a terminal inside the container, so they stay English. Codex signs in with a device
// code: on a bridge network its browser callback cannot reach the container.
export const PROJECT_CONTAINER_AGENT_SIGN_IN_COMMANDS: Record<ProjectContainerAgent, string> = {
  claude: "claude",
  codex: "codex login --device-auth",
};

export function projectContainerDistroLabel(distro: ProjectContainerDistro): string {
  return DISTRO_LABELS[distro];
}

/** The architecture a container runs as; null when `native` and the host is unknown. */
export function resolveProjectContainerArchitecture(
  architecture: ProjectContainerArchitecture,
  hostArchitecture: HostArchitecture,
): ResolvedArchitecture | null {
  return architecture === "native" ? hostArchitecture : architecture;
}

/** True when the container runs under emulation, which is much slower. */
export function isEmulatedProjectContainerArchitecture(
  architecture: ProjectContainerArchitecture,
  hostArchitecture: HostArchitecture,
): boolean {
  return (
    architecture !== "native" && hostArchitecture !== null && architecture !== hostArchitecture
  );
}

/** Arch Linux publishes its official image for amd64 only. */
export function projectContainerDistroSupports(
  distro: ProjectContainerDistro,
  architecture: ResolvedArchitecture | null,
): boolean {
  return distro !== "archlinux" || architecture !== "arm64";
}

/** "Native (arm64)", "amd64" or "arm64". */
export function projectContainerArchitectureLabel(
  architecture: ProjectContainerArchitecture,
  hostArchitecture: HostArchitecture,
  resolve: MessageResolver = m,
): string {
  if (architecture !== "native") return architecture;
  return hostArchitecture === null
    ? resolve(msg({ context: "CPU architecture that matches the computer" })`Native`)
    : resolve(
        msg({
          context: "CPU architecture that matches the computer",
        })`Native (${{ architecture: hostArchitecture }})`,
      );
}

const PHASE_LABELS: Record<ProjectContainerPhase, string | Msg> = {
  unavailable: msg("Docker unavailable"),
  missing: msg({ context: "container state" })`Not created`,
  building: msg({ context: "container state" })`Building image`,
  creating: msg({ context: "container state" })`Creating`,
  starting: msg({ context: "container state" })`Starting`,
  running: msg({ context: "container state" })`Running`,
  stopped: msg({ context: "container state" })`Stopped`,
  failed: msg({ context: "container state" })`Failed`,
};

export function projectContainerPhaseLabel(
  phase: ProjectContainerPhase,
  resolve: MessageResolver = m,
): string {
  return resolve(PHASE_LABELS[phase]);
}

export type ProjectContainerPhaseTone = "idle" | "busy" | "running" | "problem";

export function projectContainerPhaseTone(
  phase: ProjectContainerPhase | null,
): ProjectContainerPhaseTone {
  switch (phase) {
    case "running":
      return "running";
    case "building":
    case "creating":
    case "starting":
      return "busy";
    case "failed":
    case "unavailable":
      return "problem";
    case "missing":
    case "stopped":
    case null:
      return "idle";
  }
}
