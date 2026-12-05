import {
  isExperimentalProjectContainerDistro,
  type ProjectContainerArchitecture,
  type ProjectContainerDistro,
  type ProjectContainerDockerStatus,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";

import { Badge } from "../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  PROJECT_CONTAINER_ARCHITECTURES,
  PROJECT_CONTAINER_DISTROS,
  projectContainerPlatformSupported,
  selectableProjectContainerDistros,
  withSupportedArchitecture,
  type ProjectContainerPlatform,
} from "./projectContainerDistros";
import {
  isEmulatedProjectContainerArchitecture,
  projectContainerArchitectureLabel,
  projectContainerDistroLabel,
} from "./projectContainerLabels";

const isDistro = (value: unknown): value is ProjectContainerDistro =>
  PROJECT_CONTAINER_DISTROS.includes(value as ProjectContainerDistro);
const isArchitecture = (value: unknown): value is ProjectContainerArchitecture =>
  PROJECT_CONTAINER_ARCHITECTURES.includes(value as ProjectContainerArchitecture);

/** The distribution and architecture pickers a new container is made with. */
export function ProjectContainerPlatformFields(props: {
  readonly value: ProjectContainerPlatform;
  readonly onChange: (value: ProjectContainerPlatform) => void;
  /** The `dockerExperimentalDistros` server setting. */
  readonly experimentalDistros: boolean;
  readonly hostArchitecture: ProjectContainerDockerStatus["architecture"];
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const distros = selectableProjectContainerDistros(props.experimentalDistros, props.value.distro);
  const emulated = isEmulatedProjectContainerArchitecture(
    props.value.architecture,
    props.hostArchitecture,
  );
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={props.value.distro}
          disabled={props.disabled}
          onValueChange={(distro) => {
            if (!isDistro(distro)) return;
            props.onChange(
              withSupportedArchitecture({ ...props.value, distro }, props.hostArchitecture),
            );
          }}
        >
          <SelectTrigger size="sm" className="w-40" aria-label={gt`Linux distribution`}>
            <SelectValue>{projectContainerDistroLabel(props.value.distro)}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {distros.map((distro) => (
              <SelectItem key={distro} hideIndicator value={distro}>
                <span className="flex items-center gap-2">
                  {projectContainerDistroLabel(distro)}
                  {isExperimentalProjectContainerDistro(distro) ? (
                    <Badge size="sm" variant="outline">
                      <T>Experimental</T>
                    </Badge>
                  ) : null}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Select
          value={props.value.architecture}
          disabled={props.disabled}
          onValueChange={(architecture) => {
            if (!isArchitecture(architecture)) return;
            props.onChange({ ...props.value, architecture });
          }}
        >
          <SelectTrigger size="sm" className="w-40" aria-label={gt`Architecture`}>
            <SelectValue>
              {projectContainerArchitectureLabel(
                props.value.architecture,
                props.hostArchitecture,
                messages,
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {PROJECT_CONTAINER_ARCHITECTURES.map((architecture) => (
              <SelectItem
                key={architecture}
                hideIndicator
                value={architecture}
                disabled={
                  !projectContainerPlatformSupported(
                    { distro: props.value.distro, architecture },
                    props.hostArchitecture,
                  )
                }
              >
                {projectContainerArchitectureLabel(architecture, props.hostArchitecture, messages)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {emulated ? (
        <p className="text-xs text-muted-foreground">
          <T>This architecture runs emulated on this computer, which is much slower.</T>
        </p>
      ) : props.value.distro === "archlinux" ? (
        <p className="text-xs text-muted-foreground">
          <T>Arch Linux has an official image for amd64 only.</T>
        </p>
      ) : null}
    </div>
  );
}
