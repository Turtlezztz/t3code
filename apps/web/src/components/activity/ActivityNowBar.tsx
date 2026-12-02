import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, useMessages } from "gt-react";

import { tickTextContent } from "~/lib/tickTextContent";
import { Badge, type BadgeTone } from "../affect/badge";
import type { ActivityNow, ActivityNowKind } from "./activity.logic";

const NOW_LABEL = {
  idle: msg("Idle", { $context: "agent status: not working" }),
  working: msg("Working", { $context: "agent status" }),
  command: msg("Running a command", { $context: "agent status" }),
  editing: msg("Editing", { $context: "agent status" }),
  searching: msg("Searching files", { $context: "agent status" }),
  web: msg("Searching the web", { $context: "agent status" }),
  thinking: msg("Thinking", { $context: "agent status" }),
  writing: msg("Writing a reply", { $context: "agent status" }),
  tool: msg("Using a tool", { $context: "agent status" }),
  subagent: msg("Waiting on a subagent", { $context: "agent status" }),
  approval: msg("Needs your approval", { $context: "agent status" }),
  question: msg("Asked you a question", { $context: "agent status" }),
} satisfies Record<ActivityNowKind, string>;

function toneOf(kind: ActivityNowKind): BadgeTone {
  if (kind === "idle") return "neutral";
  return kind === "approval" || kind === "question" ? "warning" : "info";
}

/** What the thread is doing this second, pinned to the top of the activity panel. */
export function ActivityNowBar({ now }: { readonly now: ActivityNow }) {
  const m = useMessages();
  const { startedAtMs } = now;
  const waitsOnUser = now.kind === "approval" || now.kind === "question";
  return (
    <div
      role="status"
      className="sticky top-0 z-10 flex min-h-11 items-center gap-2.5 border-b border-border/65 bg-background px-4 py-2"
      data-activity-now={now.kind}
    >
      <Badge tone={toneOf(now.kind)} size="md" dot live={now.kind !== "idle" && !waitsOnUser}>
        {m(NOW_LABEL[now.kind])}
      </Badge>
      {now.detail ? (
        <span className="line-clamp-2 min-w-0 flex-1 font-mono text-xs break-all text-muted-foreground">
          {now.detail}
        </span>
      ) : (
        <span className="flex-1" />
      )}
      {startedAtMs === null ? null : (
        <span
          aria-hidden
          className="shrink-0 text-xs text-muted-foreground tabular-nums"
          ref={tickTextContent(
            (nowMs) => formatDuration(Math.max(0, nowMs - startedAtMs), m),
            true,
          )}
        />
      )}
    </div>
  );
}
