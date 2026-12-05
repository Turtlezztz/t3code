import {
  isExperimentalProjectContainerDistro,
  type ProjectContainerArchitecture,
  type ProjectContainerDistro,
  type ProjectContainerDockerStatus,
} from "@t3tools/contracts";

import {
  projectContainerDistroSupports,
  resolveProjectContainerArchitecture,
} from "./projectContainerLabels";

export const PROJECT_CONTAINER_ARCHITECTURES: ReadonlyArray<ProjectContainerArchitecture> = [
  "native",
  "amd64",
  "arm64",
];

export interface ProjectContainerPlatform {
  readonly distro: ProjectContainerDistro;
  readonly architecture: ProjectContainerArchitecture;
}

/** Whether `distro` has an image for `architecture` on this Docker host. */
export function projectContainerPlatformSupported(
  platform: ProjectContainerPlatform,
  hostArchitecture: ProjectContainerDockerStatus["architecture"],
): boolean {
  return projectContainerDistroSupports(
    platform.distro,
    resolveProjectContainerArchitecture(platform.architecture, hostArchitecture),
  );
}

/** Picking a distro with no image for the chosen architecture moves to amd64, which every distro has. */
export function withSupportedArchitecture(
  platform: ProjectContainerPlatform,
  hostArchitecture: ProjectContainerDockerStatus["architecture"],
): ProjectContainerPlatform {
  return projectContainerPlatformSupported(platform, hostArchitecture)
    ? platform
    : { ...platform, architecture: "amd64" };
}

export const PROJECT_CONTAINER_DISTROS: ReadonlyArray<ProjectContainerDistro> = [
  "ubuntu",
  "debian",
  "fedora",
  "archlinux",
  "alpine",
];

/**
 * Ubuntu, plus the others while the `dockerExperimentalDistros` server setting is on. A distro
 * the project already uses stays listed so its current choice can be shown.
 */
export function selectableProjectContainerDistros(
  experimentalDistros: boolean,
  current: ProjectContainerDistro | null = null,
): ReadonlyArray<ProjectContainerDistro> {
  return PROJECT_CONTAINER_DISTROS.filter(
    (distro) =>
      experimentalDistros || !isExperimentalProjectContainerDistro(distro) || distro === current,
  );
}
