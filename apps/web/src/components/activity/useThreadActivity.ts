import { deriveLatestThreadRun } from "@t3tools/client-runtime/state/thread-execution";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";

import { useQuietThreadProjection } from "../../state/entities";
import {
  commandSamples,
  deriveActivityCommands,
  deriveActivityNow,
  deriveCrew,
  findLatestTaskList,
  type ActivityNow,
} from "./activity.logic";
import {
  durationSamples,
  useCommandDurationStore,
  useProjectCommandDurations,
} from "./commandDurationStore";

const IDLE: ActivityNow = { kind: "idle", detail: null, startedAtMs: null };

/** What a thread's agent is doing, read once for the Activity tab and the panes beside the chat. */
export function useThreadActivity(threadRef: ScopedThreadRef) {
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

  return {
    title: projection?.thread.title ?? null,
    now: projection === null ? IDLE : deriveActivityNow(projection),
    plan: findLatestTaskList(projection),
    commands:
      projection === null ? [] : deriveActivityCommands(projection, durationSamples(durations)),
    latestRunId: projection === null ? null : (deriveLatestThreadRun(projection)?.runId ?? null),
    crew: projection === null ? [] : deriveCrew(projection),
  };
}
