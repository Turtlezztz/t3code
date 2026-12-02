import { deriveLatestThreadRun } from "@t3tools/client-runtime/state/thread-execution";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { cn } from "../../lib/utils";
import { findLatestTaskList } from "../../session-logic";
import { useQuietThreadProjection } from "../../state/entities";
import { AFFECT_THEME_CLASS } from "../affect/affectTheme";
import type { ThreadDetailsUsageInput } from "../chat/ThreadDetailsUsage";
import {
  commandSamples,
  deriveActivityCommands,
  deriveActivityNow,
  deriveCrew,
  type ActivityNow,
} from "./activity.logic";
import { ActivityCommands } from "./ActivityCommands";
import { ActivityCrew } from "./ActivityCrew";
import { ActivityNowBar } from "./ActivityNowBar";
import { ActivityPlan } from "./ActivityPlan";
import { ActivityUsage } from "./ActivityUsage";
import {
  durationSamples,
  useCommandDurationStore,
  useProjectCommandDurations,
} from "./commandDurationStore";

const IDLE: ActivityNow = { kind: "idle", detail: null, startedAtMs: null };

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
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const projectKey =
    projection === null ? null : `${threadRef.environmentId}:${projection.thread.projectId}`;
  const durations = useProjectCommandDurations(projectKey);
  const finished = projection === null ? null : commandSamples(projection);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves finished commands' durations to the persisted history that later estimates read
  useEffect(() => {
    if (projectKey === null || finished === null || finished.length === 0) return;
    useCommandDurationStore.getState().record(projectKey, finished);
  }, [projectKey, finished]);

  const now = projection === null ? IDLE : deriveActivityNow(projection);
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-y-auto bg-background",
        AFFECT_THEME_CLASS,
      )}
      data-activity-panel
    >
      <ActivityNowBar now={now} />
      <ActivityPlan plan={findLatestTaskList(projection)} />
      <ActivityCommands
        environmentId={threadRef.environmentId}
        commands={
          projection === null ? [] : deriveActivityCommands(projection, durationSamples(durations))
        }
        latestRunId={
          projection === null ? null : (deriveLatestThreadRun(projection)?.runId ?? null)
        }
      />
      <ActivityUsage environmentId={threadRef.environmentId} usage={usage} />
      <ActivityCrew
        threadRef={threadRef}
        crew={projection === null ? [] : deriveCrew(projection)}
        now={now}
        leadTitle={projection?.thread.title ?? gt`New thread`}
        leadModel={model}
      />
    </div>
  );
}
