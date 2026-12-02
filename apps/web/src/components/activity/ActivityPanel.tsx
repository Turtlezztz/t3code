import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { AFFECT_THEME_CLASS } from "../affect/affectTheme";
import type { ThreadDetailsUsageInput } from "../chat/ThreadDetailsUsage";
import { ActivityCommands } from "./ActivityCommands";
import { ActivityCrew } from "./ActivityCrew";
import { ActivityNowBar } from "./ActivityNowBar";
import { ActivityPlan } from "./ActivityPlan";
import { ActivityUsage } from "./ActivityUsage";
import { useThreadActivity } from "./useThreadActivity";

export interface ActivityPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly usage: ThreadDetailsUsageInput;
  /** The model this thread runs on, as the composer names it. */
  readonly model: string | null;
}

/**
 * What the thread's agent is doing, in one tab: the step it is on, its plan, the commands it
 * ran, usage, and its subagents.
 */
export function ActivityPanel({ threadRef, usage, model }: ActivityPanelProps) {
  const gt = useGT();
  const activity = useThreadActivity(threadRef);
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-y-auto bg-background",
        AFFECT_THEME_CLASS,
      )}
      data-activity-panel
    >
      <ActivityNowBar now={activity.now} />
      <ActivityPlan plan={activity.plan} />
      <ActivityCommands
        environmentId={threadRef.environmentId}
        commands={activity.commands}
        latestRunId={activity.latestRunId}
      />
      <ActivityUsage usage={usage} environmentId={threadRef.environmentId} />
      <ActivityCrew
        threadRef={threadRef}
        crew={activity.crew}
        now={activity.now}
        leadTitle={activity.title ?? gt`New thread`}
        leadModel={model}
      />
    </div>
  );
}
