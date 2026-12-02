import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
} from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { formatContextWindowCompactionMessage } from "../chat/compaction.logic";
import {
  limitTone,
  PACE_LABEL,
  ThreadDetailsUsage,
  type ThreadDetailsUsageInput,
  type UsageTone,
} from "../chat/ThreadDetailsUsage";
import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "../chat/ThreadDetailsUsage.logic";
import { Button } from "../ui/button";
import { ActivityEmpty, ActivitySection } from "./ActivitySection";

/** A labelled bar with its reading on the right and the fine print below. */
function UsageMeter({
  label,
  value,
  percent,
  tone,
  tick = null,
  details = [],
}: {
  readonly label: string;
  readonly value: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  readonly percent: number | null;
  readonly tone: UsageTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly details?: ReadonlyArray<string>;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="min-w-0 truncate text-muted-foreground">{label}</span>
        <span
          className={cn(
            "shrink-0 font-medium tabular-nums",
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : "text-foreground",
          )}
        >
          {value}
        </span>
      </div>
      {percent === null ? null : (
        <div
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={value}
          className="relative h-1.5 rounded-full bg-accent"
        >
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              tone === "error"
                ? "bg-error"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-foreground/80",
            )}
            style={{ width: `${percent}%` }}
          />
          {tick === null ? null : (
            <span
              aria-hidden
              className="absolute -top-0.5 h-2.5 w-px -translate-x-1/2 bg-foreground/60"
              style={{ left: `clamp(0.5px, ${tick}%, calc(100% - 0.5px))` }}
            />
          )}
        </div>
      )}
      {details.length === 0 ? null : (
        <p className="text-2xs text-muted-foreground text-pretty">{details.join(" · ")}</p>
      )}
    </div>
  );
}

function WindowMeter({
  window,
  now,
  accountLabel,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
  readonly accountLabel?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const left = remainingPercent(window);
  const pace = paceOf(window, now);
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  return (
    <UsageMeter
      label={accountLabel ? `${window.label} · ${accountLabel}` : window.label}
      value={gt("{left}% left", { left })}
      percent={left}
      tone={limitTone(left)}
      tick={paceRemainingPercent(window, now)}
      details={[
        pace ? m(PACE_LABEL[pace]) : null,
        resetsAt > now
          ? gt("Resets in {duration}", { duration: formatDuration(resetsAt - now, m) })
          : null,
      ].filter((detail) => detail !== null)}
    />
  );
}

function PoolMeter({ window, now }: { readonly window: LimitPoolWindow; readonly now: number }) {
  const gt = useGT();
  const m = useMessages();
  const left = window.remainingPercent;
  const accounts = window.members.length;
  const next = nextPoolReset(window, now);
  return (
    <UsageMeter
      label={window.label}
      value={gt("{left}% left", { left })}
      percent={left}
      tone={limitTone(left)}
      details={[
        accounts > 1 ? gt("Across {accounts} accounts", { accounts }) : null,
        window.pace ? m(PACE_LABEL[window.pace]) : null,
        next === null
          ? null
          : accounts > 1
            ? gt("+{percent}% in {duration}", {
                percent: next.restoresPercent,
                duration: formatDuration(next.at - now, m),
              })
            : gt("Resets in {duration}", { duration: formatDuration(next.at - now, m) }),
      ].filter((detail) => detail !== null)}
    />
  );
}

/** The thread's context window and its provider's limits, as meters. */
export function ActivityUsage({ usage }: { readonly usage: ThreadDetailsUsageInput }) {
  const gt = useGT();
  const m = useMessages();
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
  const quotas = resolveThreadHttpQuotas(usage.providerInstanceId, usage.sources);
  // Limits that cannot be read yet come with a way to fix that, which the details card already
  // draws: a setup button, or the reason they are unavailable.
  const needsAttention = resolved?.kind === "instance" && limitsNotice(resolved.limits) !== null;

  const maxTokens =
    contextWindow?.maxTokens != null && contextWindow.maxTokens > 0
      ? contextWindow.maxTokens
      : null;
  const used =
    contextWindow && maxTokens !== null && contextWindow.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, contextWindow.usedPercentage)))
      : null;
  const threshold = contextWindow?.autoCompactThreshold ?? null;
  const hasLimits = resolved !== null || quotas.length > 0;

  return (
    <ActivitySection
      title={gt("Usage", { $context: "token and rate limit usage" })}
      aside={
        <Button render={<Link to="/usage" />} size="micro" variant="ghost-muted">
          {gt("All usage")}
        </Button>
      }
    >
      {contextWindow === null && !hasLimits ? (
        <ActivityEmpty>
          {gt(
            "Nothing to show yet. The context window fills in after the first reply, and limits show when this agent reports them.",
          )}
        </ActivityEmpty>
      ) : (
        <div className="flex flex-col gap-4">
          {contextWindow === null ? null : (
            <UsageMeter
              label={gt("Context window")}
              value={
                maxTokens === null
                  ? gt("{tokens} tokens", {
                      tokens: formatContextWindowTokens(contextWindow.usedTokens),
                    })
                  : `${formatContextWindowTokens(contextWindow.usedTokens)} / ${formatContextWindowTokens(maxTokens)}`
              }
              percent={used}
              tone={used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null}
              tick={
                maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
                  ? (threshold / maxTokens) * 100
                  : null
              }
              details={[
                used === null ? null : gt("{used}% used", { used }),
                threshold !== null && threshold > 0
                  ? formatContextWindowCompactionMessage(threshold, m)
                  : null,
              ].filter((detail) => detail !== null)}
            />
          )}
          {resolved?.kind === "pool"
            ? resolved.windows.map((window) => (
                <PoolMeter key={window.id} window={window} now={now} />
              ))
            : null}
          {resolved?.kind === "instance" && !needsAttention
            ? resolved.limits.windows.map((window) => (
                <WindowMeter key={window.id} window={window} now={now} />
              ))
            : null}
          {needsAttention
            ? null
            : quotas.map(({ key, accountLabel, window }) => (
                <WindowMeter key={key} window={window} now={now} accountLabel={accountLabel} />
              ))}
          {/* It draws the quotas too, so the meters above leave them to it. */}
          {needsAttention ? (
            <div className="-mx-4.5">
              <ThreadDetailsUsage {...usage} />
            </div>
          ) : null}
        </div>
      )}
    </ActivitySection>
  );
}
