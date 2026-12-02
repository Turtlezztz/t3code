import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import type { RuntimeSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import {
  isOrchestrationV2WorkActive,
  ThreadId,
  type ScopedThreadRef,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, CircleDotIcon, CircleSlashIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { tickTextContent } from "../../lib/tickTextContent";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { AgentElapsed } from "../chat/AgentElapsed";
import {
  limitTone,
  type ThreadDetailsUsageInput,
  type UsageTone,
} from "../chat/ThreadDetailsUsage";
import {
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "../chat/ThreadDetailsUsage.logic";
import { Spinner } from "../ui/spinner";
import {
  countCrew,
  normalizeCommand,
  type ActivityCommand,
  type CrewNode,
  type TaskListPlan,
} from "./activity.logic";
import { useOpenSubagent } from "./ActivityCrew";
import { useThreadActivity } from "./useThreadActivity";

/** Rows a pane shows before it defers to the Activity tab. */
const MAX_ROWS = 3;

/** One floating card: a heading that opens the Activity tab, then a few dense rows. */
function Pane({
  title,
  summary,
  onOpen,
  children,
}: {
  readonly title: string;
  readonly summary: ReactNode;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <section className="dropdown-glass overflow-hidden rounded-2xl text-xs" data-activity-pane>
      <button
        type="button"
        className="flex h-7 w-full cursor-pointer items-center justify-between gap-2 px-3 text-start text-2xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-label={gt("{title}: open the Activity tab", { title })}
        onClick={onOpen}
      >
        <span className="font-medium select-none">{title}</span>
        <span className="tabular-nums">{summary}</span>
      </button>
      <div className="px-3 pb-2">{children}</div>
    </section>
  );
}

function Bar({ percent, tone }: { readonly percent: number; readonly tone: UsageTone }) {
  return (
    <span className="relative block h-1 rounded-full bg-muted-foreground/20">
      <span
        className={cn(
          "absolute inset-y-0 left-0 rounded-full",
          tone === "error" ? "bg-error" : tone === "warning" ? "bg-warning" : "bg-foreground/80",
        )}
        style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
      />
    </span>
  );
}

function PlanPane({ plan, onOpen }: { readonly plan: TaskListPlan; readonly onOpen: () => void }) {
  const gt = useGT();
  const done = plan.steps.filter((step) => step.status === "completed").length;
  const current =
    plan.steps.find((step) => step.status === "running") ??
    plan.steps.find((step) => step.status === "pending");
  return (
    <Pane
      title={gt("Plan", { $context: "the agent's task list" })}
      summary={`${done}/${plan.steps.length}`}
      onOpen={onOpen}
    >
      <Bar percent={(done / plan.steps.length) * 100} tone={null} />
      <p className="mt-1.5 flex items-start gap-1.5 text-foreground/90">
        {current ? (
          <CircleDotIcon aria-hidden className="mt-0.5 size-3 shrink-0 text-primary" />
        ) : (
          <CheckIcon aria-hidden className="mt-0.5 size-3 shrink-0 text-success" />
        )}
        <span className="line-clamp-2 min-w-0">{current?.text ?? gt("All done")}</span>
      </p>
    </Pane>
  );
}

function CommandRow({ command }: { readonly command: ActivityCommand }) {
  const m = useMessages();
  const { startedAtMs, estimate } = command;
  const live = command.phase === "running" || command.phase === "waiting";
  const expected = estimate === null ? "" : ` / ~${formatDuration(estimate.ms, m)}`;
  return (
    <li className="flex h-5 min-w-0 items-center gap-1.5">
      <span aria-hidden className="flex size-3 shrink-0 items-center justify-center">
        {live ? (
          <Spinner size="xs" tone="muted" />
        ) : command.phase === "done" ? (
          <CheckIcon className="size-3 text-success" />
        ) : command.phase === "failed" ? (
          <XIcon className="size-3 text-error-foreground" />
        ) : (
          <CircleSlashIcon className="size-3 text-muted-foreground" />
        )}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate font-mono text-2xs",
          command.phase === "failed" ? "text-error-foreground" : "text-foreground/80",
        )}
      >
        {normalizeCommand(command.command)}
      </span>
      {command.phase === "running" && startedAtMs !== null ? (
        <span
          className="shrink-0 text-2xs text-muted-foreground tabular-nums"
          ref={tickTextContent(
            (nowMs) => `${formatDuration(Math.max(0, nowMs - startedAtMs), m)}${expected}`,
            true,
          )}
        />
      ) : command.durationMs === null ? null : (
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {formatDuration(command.durationMs, m)}
        </span>
      )}
    </li>
  );
}

function CommandsPane({
  commands,
  onOpen,
}: {
  readonly commands: ReadonlyArray<ActivityCommand>;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const running = commands.filter((command) => command.phase === "running").length;
  const shown = commands.slice(-MAX_ROWS).toReversed();
  return (
    <Pane
      title={gt("Commands", { $context: "shell commands the agent ran" })}
      summary={running > 0 ? gt("{count} running", { count: running }) : String(commands.length)}
      onOpen={onOpen}
    >
      <ul>
        {shown.map((command) => (
          <CommandRow key={command.id} command={command} />
        ))}
      </ul>
    </Pane>
  );
}

function UsageLine({
  label,
  percent,
  tone,
  value,
}: {
  readonly label: string;
  readonly percent: number | null;
  readonly tone: UsageTone;
  readonly value: string;
}) {
  return (
    <div className="col-span-3 grid h-5 grid-cols-subgrid items-center">
      <span className="max-w-24 truncate text-muted-foreground">{label}</span>
      {percent === null ? <span /> : <Bar percent={percent} tone={tone} />}
      <span
        className={cn(
          "text-end font-medium tabular-nums",
          tone === "error"
            ? "text-error-foreground"
            : tone === "warning"
              ? "text-warning-foreground"
              : "text-foreground/80",
        )}
      >
        {value}
      </span>
    </div>
  );
}

function UsagePane({
  usage,
  onOpen,
}: {
  readonly usage: ThreadDetailsUsageInput;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const { contextWindow } = usage;
  const resolved = resolveThreadDetailsLimits(
    usage.providerInstanceId,
    usage.model,
    usage.providers,
    usage.sources,
    now,
  );
  const windows: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly left: number;
  }> = [
    ...(resolved?.kind === "pool"
      ? resolved.windows.map((window) => ({
          key: window.id,
          label: window.label,
          left: window.remainingPercent,
        }))
      : resolved?.kind === "instance" && limitsNotice(resolved.limits) === null
        ? resolved.limits.windows.map((window: ServerProviderUsageWindow) => ({
            key: window.id,
            label: window.label,
            left: remainingPercent(window),
          }))
        : []),
    ...resolveThreadHttpQuotas(usage.providerInstanceId, usage.sources).map(({ key, window }) => ({
      key,
      label: window.label,
      left: remainingPercent(window),
    })),
  ];
  if (contextWindow === null && windows.length === 0) return null;
  const maxTokens =
    contextWindow?.maxTokens != null && contextWindow.maxTokens > 0
      ? contextWindow.maxTokens
      : null;
  const used =
    contextWindow && maxTokens !== null && contextWindow.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, contextWindow.usedPercentage)))
      : null;
  return (
    <Pane
      title={gt("Usage", { $context: "token and rate limit usage" })}
      summary={used === null ? null : gt("{used}% context", { used })}
      onOpen={onOpen}
    >
      <div className="grid grid-cols-[auto_minmax(2.5rem,1fr)_auto] gap-x-2.5">
        {contextWindow === null ? null : (
          <UsageLine
            label={gt("Context", { $context: "context window row label" })}
            percent={used}
            tone={used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null}
            value={
              maxTokens === null
                ? formatContextWindowTokens(contextWindow.usedTokens)
                : `${formatContextWindowTokens(contextWindow.usedTokens)} / ${formatContextWindowTokens(maxTokens)}`
            }
          />
        )}
        {windows.map((window) => (
          <UsageLine
            key={window.key}
            label={window.label}
            percent={window.left}
            tone={limitTone(window.left)}
            value={gt("{left}% left", { left: window.left })}
          />
        ))}
      </div>
    </Pane>
  );
}

const STATUS_DOT: Record<RuntimeSubagentStatus, string> = {
  pending: "bg-muted-foreground/50",
  running: "bg-info",
  waiting: "bg-warning",
  idle: "bg-muted-foreground/50",
  completed: "bg-success",
  failed: "bg-error",
  cancelled: "bg-muted-foreground/50",
  interrupted: "bg-muted-foreground/50",
};

function flattenCrew(nodes: ReadonlyArray<CrewNode>): ReadonlyArray<CrewNode["agent"]> {
  return nodes.flatMap((node) => [node.agent, ...flattenCrew(node.children)]);
}

function AgentsPane({
  threadRef,
  crew,
  onOpen,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly crew: ReadonlyArray<CrewNode>;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const openSubagent = useOpenSubagent(threadRef);
  const trigger = useSideThreadTrigger();
  const { total, active } = countCrew(crew);
  // Working agents first, then the most recently started.
  const agents = flattenCrew(crew).toSorted(
    (left, right) =>
      Number(isOrchestrationV2WorkActive(right.status)) -
        Number(isOrchestrationV2WorkActive(left.status)) ||
      right.firstSeenAt.localeCompare(left.firstSeenAt),
  );
  const shown = agents.slice(0, MAX_ROWS);
  return (
    <Pane
      title={gt("Agents", { $context: "the thread's agent and its subagents" })}
      summary={
        active > 0 ? gt("{count} of {total} working", { count: active, total }) : String(total)
      }
      onOpen={onOpen}
    >
      <ul>
        {shown.map((agent) => {
          const { childThreadId } = agent;
          const title =
            agent.kind === "workflow" && agent.workflowName
              ? agent.workflowName
              : formatSubagentDisplayTitle(agent.title);
          const row = (
            <>
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT[agent.status])}
              />
              <span className="min-w-0 flex-1 truncate text-start text-foreground/80">{title}</span>
              <span className="shrink-0 text-2xs text-muted-foreground">
                <AgentElapsed agent={agent} compact />
              </span>
            </>
          );
          return (
            <li key={agent.id}>
              {childThreadId === null ? (
                <div className="flex h-5 min-w-0 items-center gap-2">{row}</div>
              ) : (
                <button
                  type="button"
                  className="flex h-5 w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  aria-label={gt("Open {title}", { title })}
                  {...trigger((intent) => openSubagent(ThreadId.make(childThreadId), intent))}
                >
                  {row}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {agents.length > shown.length ? (
        <p className="mt-0.5 text-2xs text-muted-foreground">
          {gt("+{count} more", { count: agents.length - shown.length })}
        </p>
      ) : null}
    </Pane>
  );
}

/**
 * The Activity tab's categories as compact cards under the thread details card. A category
 * with nothing to show has no card, so a quiet thread adds none.
 */
export function ActivityPanes({
  threadRef,
  usage,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly usage: ThreadDetailsUsageInput;
}) {
  const activity = useThreadActivity(threadRef);
  const openTab = () => useRightPanelStore.getState().open(threadRef, "activity");
  return (
    <>
      {activity.plan === null ? null : <PlanPane plan={activity.plan} onOpen={openTab} />}
      {activity.commands.length === 0 ? null : (
        <CommandsPane commands={activity.commands} onOpen={openTab} />
      )}
      <UsagePane usage={usage} onOpen={openTab} />
      {activity.crew.length === 0 ? null : (
        <AgentsPane threadRef={threadRef} crew={activity.crew} onOpen={openTab} />
      )}
    </>
  );
}
