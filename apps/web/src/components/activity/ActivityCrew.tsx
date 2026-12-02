import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import type {
  RuntimeSubagent,
  RuntimeSubagentStatus,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { isOrchestrationV2WorkActive, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { openSideThread } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge, type BadgeTone } from "../affect/badge";
import { AgentElapsed } from "../chat/AgentElapsed";
import { countCrew, type ActivityNow, type CrewNode } from "./activity.logic";
import { ActivityEmpty, ActivitySection } from "./ActivitySection";

const STATUS_LABEL = {
  pending: msg("Queued", { $context: "agent status: waiting for its turn" }),
  running: msg("Running", { $context: "agent status" }),
  waiting: msg("Waiting", { $context: "agent status" }),
  idle: msg("Idle", { $context: "agent status: not working" }),
  completed: msg("Done", { $context: "agent status" }),
  failed: msg("Failed", { $context: "agent status" }),
  cancelled: msg("Cancelled", { $context: "agent status" }),
  interrupted: msg("Stopped", { $context: "agent status" }),
} satisfies Record<RuntimeSubagentStatus, string>;

const STATUS_TONE: Record<RuntimeSubagentStatus, BadgeTone> = {
  pending: "neutral",
  running: "info",
  waiting: "warning",
  idle: "neutral",
  completed: "success",
  failed: "danger",
  cancelled: "neutral",
  interrupted: "neutral",
};

const CARD_CLASS = "block w-full rounded-xl border border-border bg-card px-3 py-2.5 text-start";

function CrewCardBody({
  caption,
  title,
  badge,
  meta,
  detail,
}: {
  readonly caption?: string;
  readonly title: string;
  readonly badge: ReactNode;
  readonly meta: ReadonlyArray<ReactNode>;
  readonly detail: string | null;
}) {
  const shown = meta.filter((part) => part !== null && part !== undefined && part !== false);
  return (
    <>
      {caption ? (
        <span className="mb-0.5 block text-2xs text-muted-foreground">{caption}</span>
      ) : null}
      <span className="flex items-start justify-between gap-2">
        <span className="line-clamp-2 min-w-0 text-xs font-medium text-foreground">{title}</span>
        {badge}
      </span>
      {shown.length === 0 ? null : (
        <span className="mt-1 flex flex-wrap items-center gap-x-1.5 text-2xs text-muted-foreground">
          {shown.map((part, index) => (
            // The parts are a fixed list for one agent and never reorder.
            // oxlint-disable-next-line react/no-array-index-key
            <span key={index} className="flex items-center gap-x-1.5">
              {index > 0 ? <span aria-hidden>·</span> : null}
              {part}
            </span>
          ))}
        </span>
      )}
      {detail ? (
        <span className="mt-1.5 line-clamp-2 block text-xs text-muted-foreground">{detail}</span>
      ) : null}
    </>
  );
}

function CrewAgentCard({
  agent,
  onOpen,
}: {
  readonly agent: RuntimeSubagent;
  readonly onOpen: ((threadId: ThreadId, intent: SideThreadOpenIntent) => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const trigger = useSideThreadTrigger();
  const live = isOrchestrationV2WorkActive(agent.status);
  const title =
    agent.kind === "workflow" && agent.workflowName
      ? agent.workflowName
      : formatSubagentDisplayTitle(agent.title);
  const body = (
    <CrewCardBody
      title={title}
      badge={
        <Badge tone={STATUS_TONE[agent.status]} dot live={agent.status === "running"}>
          {m(STATUS_LABEL[agent.status])}
        </Badge>
      }
      meta={[
        agent.model,
        <AgentElapsed key="elapsed" agent={agent} />,
        agent.usage === null
          ? null
          : gt("{tokens} tokens", { tokens: formatContextWindowTokens(agent.usage.totalTokens) }),
      ]}
      detail={agent.status === "failed" ? agent.error : live ? agent.progress : null}
    />
  );
  const { childThreadId } = agent;
  if (childThreadId === null || onOpen === null) return <div className={CARD_CLASS}>{body}</div>;
  return (
    <button
      type="button"
      className={cn(
        CARD_CLASS,
        "cursor-pointer outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
      aria-label={gt("Open {title}", { title })}
      {...trigger((intent) => onOpen(ThreadId.make(childThreadId), intent))}
    >
      {body}
    </button>
  );
}

/** One level of the tree: a rail down the left with an elbow into each card. */
function CrewBranch({
  nodes,
  onOpen,
}: {
  readonly nodes: ReadonlyArray<CrewNode>;
  readonly onOpen: ((threadId: ThreadId, intent: SideThreadOpenIntent) => void) | null;
}) {
  return (
    <ul className="ms-3.5">
      {nodes.map((node) => (
        <li
          key={node.agent.id}
          className={cn(
            "relative border-s border-border ps-4 pt-2 last:border-transparent",
            "before:absolute before:-start-px before:top-0 before:h-7 before:w-3.5 before:rounded-es-lg before:border-s before:border-b before:border-border",
          )}
        >
          <CrewAgentCard agent={node.agent} onOpen={onOpen} />
          {node.children.length === 0 ? null : <CrewBranch nodes={node.children} onOpen={onOpen} />}
        </li>
      ))}
    </ul>
  );
}

/** Opens a subagent of `threadRef` where the click asked: beside the thread or in its place. */
export function useOpenSubagent(threadRef: ScopedThreadRef) {
  const navigate = useNavigate();
  return (threadId: ThreadId, intent: SideThreadOpenIntent) => {
    openSideThread({
      threadRef: scopeThreadRef(threadRef.environmentId, threadId),
      panelRef: threadRef,
      intent,
      navigate: (ref) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
    });
  };
}

/** This thread's agent and the subagents under it, as a tree of cards. */
export function ActivityCrew({
  threadRef,
  crew,
  now,
  leadTitle,
  leadModel,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly crew: ReadonlyArray<CrewNode>;
  readonly now: ActivityNow;
  readonly leadTitle: string;
  readonly leadModel: string | null;
}) {
  const gt = useGT();
  const open = useOpenSubagent(threadRef);
  const { total, active } = countCrew(crew);
  const waitsOnUser = now.kind === "approval" || now.kind === "question";
  return (
    <ActivitySection
      title={gt("Agents", { $context: "the thread's agent and its subagents" })}
      aside={
        total === 0 ? null : active > 0 ? (
          <Badge tone="info" dot live>
            {gt("{count} of {total} working", { count: active, total })}
          </Badge>
        ) : (
          <Badge>
            {gt("{count, plural, one {{count} subagent} other {{count} subagents}}", {
              count: total,
            })}
          </Badge>
        )
      }
    >
      <div className={CARD_CLASS}>
        <CrewCardBody
          caption={gt("This thread", { $context: "the agent that owns this thread" })}
          title={leadTitle}
          badge={
            now.kind === "idle" ? (
              <Badge dot>{gt("Idle", { $context: "agent status: not working" })}</Badge>
            ) : waitsOnUser ? (
              <Badge tone="warning" dot>
                {gt("Needs you", { $context: "agent status: waiting for the user" })}
              </Badge>
            ) : (
              <Badge tone="info" dot live>
                {gt("Working", { $context: "agent status" })}
              </Badge>
            )
          }
          meta={[leadModel]}
          detail={null}
        />
      </div>
      {crew.length === 0 ? (
        <div className="mt-3">
          <ActivityEmpty>
            {gt(
              "No subagents yet. Agents this thread starts show under it here, with what each one is doing.",
            )}
          </ActivityEmpty>
        </div>
      ) : (
        <CrewBranch nodes={crew} onOpen={open} />
      )}
    </ActivitySection>
  );
}
