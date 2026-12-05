import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ContainerIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { useProjectContainer } from "~/state/projectContainers";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  projectContainerPhaseLabel,
  projectContainerPhaseTone,
  type ProjectContainerPhaseTone,
} from "./projectContainerLabels";

const TONE_CLASS_NAME: Record<ProjectContainerPhaseTone, string> = {
  idle: "text-sidebar-muted-foreground",
  busy: "text-info",
  running: "text-success",
  problem: "text-error",
};

/**
 * Marks a Docker project next to its name. It reads the environment's one container list,
 * and only Docker projects mount it, so host project rows pay nothing.
 */
export const ProjectContainerMarker = memo(function ProjectContainerMarker(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly className?: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const container = useProjectContainer({
    environmentId: props.environmentId,
    projectId: props.projectId,
  });
  const phase = container?.phase ?? null;
  const label =
    phase === null
      ? gt`Docker project`
      : gt`Docker project: ${{ state: projectContainerPhaseLabel(phase, messages) }}`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          data-container-phase={phase ?? undefined}
          className={cn("inline-flex shrink-0 items-center", props.className)}
        />
      }
      label={label}
    >
      <ContainerIcon
        aria-hidden
        className={cn("size-3.5", TONE_CLASS_NAME[projectContainerPhaseTone(phase)])}
      />
    </SharedTooltipTrigger>
  );
});
