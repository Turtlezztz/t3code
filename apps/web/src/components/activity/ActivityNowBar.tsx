import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, type Msg, useMessages } from "gt-react";

import { tickTextContent } from "~/lib/tickTextContent";
import { Badge, type BadgeTone } from "../affect/badge";
import type { ActivityNow, ActivityNowKind } from "./activity.logic";

const NOW_LABEL = {
  idle: msg({ context: "agent status: not working" })`Idle`,
  working: msg({ context: "agent status" })`Working`,
  command: msg({ context: "agent status" })`Running a command`,
  editing: msg({ context: "agent status" })`Editing`,
  searching: msg({ context: "agent status" })`Searching files`,
  web: msg({ context: "agent status" })`Searching the web`,
  thinking: msg({ context: "agent status" })`Thinking`,
  writing: msg({ context: "agent status" })`Writing a reply`,
  tool: msg({ context: "agent status" })`Using a tool`,
  subagent: msg({ context: "agent status" })`Waiting on a subagent`,
  approval: msg({ context: "agent status" })`Needs your approval`,
  question: msg({ context: "agent status" })`Asked you a question`,
} satisfies Record<ActivityNowKind, string | Msg>;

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
