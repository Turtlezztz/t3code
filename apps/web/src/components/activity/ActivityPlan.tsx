import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";

import { ProgressTracker } from "../affect/progress-tracker";
import type { TaskListPlan } from "./activity.logic";
import { ActivityEmpty, ActivitySection } from "./ActivitySection";

/** The agent's latest task list as a checklist with a progress bar. */
export function ActivityPlan({ plan }: { readonly plan: TaskListPlan | null }) {
  const gt = useGT();
  const m = useMessages();
  if (plan === null) {
    return (
      <ActivitySection title={gt("Plan", { $context: "the agent's task list" })}>
        <ActivityEmpty>
          {gt(
            "No plan yet. When the agent writes a task list, its steps show here as it works through them.",
          )}
        </ActivityEmpty>
      </ActivitySection>
    );
  }
  const done = plan.steps.filter((step) => step.status === "completed").length;
  return (
    <section className="border-b border-border/65 px-4 py-4">
      <ProgressTracker
        title={gt("Plan", { $context: "the agent's task list" })}
        progressLabel={gt("{done} of {total} steps done", { done, total: plan.steps.length })}
        runningLabel={gt("In progress", { $context: "task step that is in progress" })}
        doneLabel={gt("Done", { $context: "task step that is finished" })}
        steps={plan.steps.map((step) => ({
          id: step.id,
          label: step.text,
          status: step.status === "completed" ? "done" : step.status,
          meta: step.durationMs === undefined ? undefined : formatDuration(step.durationMs, m),
        }))}
      />
      {plan.explanation ? (
        <p className="mt-2 text-xs text-muted-foreground text-pretty">{plan.explanation}</p>
      ) : null}
    </section>
  );
}
