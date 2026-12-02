import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import {
  AuthOrchestrationOperateScope,
  type DesktopBridge,
  type EnvironmentId,
  isListedThreadLineage,
  type ServerProvider,
  STATUS_OVERLAY_LOW_USAGE_PERCENT,
  type StatusOverlayAction,
  type StatusOverlayLimit,
  type StatusOverlayRequest,
  type StatusOverlaySnapshot,
  type StatusOverlayThread,
  type StatusOverlayThreadStatus,
  type ThreadId,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";

import { resolveSidebarThreadStatus, type SidebarThreadStatus } from "./components/Sidebar.logic";
import {
  getClientSettings,
  subscribeClientSettings,
  updateClientSettings,
} from "./hooks/useSettings";
import { m } from "./i18n/messages";
import { serverEnvironment } from "./state/server";
import { readEnvironmentScope } from "./state/session";
import { liveShellEnvironmentIdsAtom } from "./state/shell";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "./state/threads";

/** Finished chats leave the overlay this long after they finish. */
const RECENT_DONE_MS = 10 * 60 * 1000;
const MAX_THREADS = 30;
const PUBLISH_DELAY_MS = 120;

type Shell = ReturnType<typeof readShells>[number];

function readShells(registry: AtomRegistry.AtomRegistry) {
  return registry.get(environmentThreadShells.quietThreadShellsAtom);
}

function toOverlayStatus(status: SidebarThreadStatus): StatusOverlayThreadStatus {
  switch (status) {
    case "approval":
    case "input":
    case "working":
    case "waiting":
    case "failed":
    case "limited":
      return status;
    case "preparing":
    case "connecting":
    case "reconnecting":
      return "working";
    case "offline":
      return "waiting";
    case "request":
      return "waiting";
    case "ready":
      return "done";
  }
}

function lastActivityAt(thread: Shell): string {
  let best = thread.updatedAt;
  for (const candidate of [
    thread.runtime?.activityStartedAt,
    thread.latestRun?.startedAt,
    thread.latestRun?.completedAt,
    thread.pendingUserInputAt,
  ]) {
    if (candidate && Date.parse(candidate) > Date.parse(best)) best = candidate;
  }
  return best;
}

function clip(text: string, max: number): string {
  const flat = text.trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

const APPROVAL_TEXT = {
  command: msg("Wants to run a command"),
  "file-read": msg("Wants to read a file"),
  "file-change": msg("Wants to change files"),
  "mcp-elicitation": msg("A tool needs your input"),
  permission: msg("Wants permission"),
} as const;

/** The first pending request, in the words the overlay shows on hover. */
export function describeOverlayRequest(
  kind: "approval" | "input",
  requests: PendingThreadRequests | null,
): StatusOverlayRequest {
  const approval = requests?.approvals[0];
  if (kind === "approval" && approval !== undefined) {
    const text =
      approval.reason ??
      (approval.appName ? m(msg`${{ app: approval.appName }} wants access`) : null) ??
      m(APPROVAL_TEXT[approval.requestKind] ?? APPROVAL_TEXT.permission);
    return {
      kind,
      requestId: approval.requestId,
      text: clip(text, 600),
      ...(approval.detail ? { detail: clip(approval.detail, 600) } : {}),
      // Overrides and push hooks carry explanations that belong in the thread.
      canRespond:
        approval.responseCapability === "live" &&
        approval.fullAccessOverride === undefined &&
        approval.pushHooks === undefined,
    };
  }
  const input = requests?.userInputs[0];
  const question = input?.questions[0];
  if (kind === "input" && input !== undefined && question !== undefined) {
    const options = question.options.map((option) => option.label).join(" · ");
    const more =
      input.questions.length > 1
        ? m(msg`+${{ count: input.questions.length - 1 }} more questions`)
        : "";
    return {
      kind,
      requestId: input.requestId,
      text: clip(question.question, 600),
      ...(options || more ? { detail: clip([options, more].filter(Boolean).join("\n"), 600) } : {}),
      canRespond: false,
    };
  }
  // A subagent's request, or details that have not loaded yet.
  return {
    kind,
    text:
      kind === "approval"
        ? m(msg("An agent is waiting for your approval"))
        : m(msg("An agent has a question for you")),
    canRespond: false,
  };
}

function providerName(provider: ServerProvider): string {
  return provider.displayName ?? provider.driver;
}

/** Session and weekly windows under the warning line, across every connected environment. */
export function collectLowUsage(
  providersByEnvironment: ReadonlyArray<ReadonlyArray<ServerProvider>>,
): StatusOverlayLimit[] {
  const seen = new Set<string>();
  const limits: StatusOverlayLimit[] = [];
  for (const providers of providersByEnvironment) {
    for (const provider of providers) {
      if (!provider.enabled) continue;
      for (const window of provider.usageLimits?.windows ?? []) {
        if (window.kind !== "session" && window.kind !== "weekly") continue;
        const left = remainingPercent(window);
        if (left >= STATUS_OVERLAY_LOW_USAGE_PERCENT) continue;
        // The same account connected through two environments reports the same window.
        const key = `${providerName(provider)}|${window.kind}|${window.label}`;
        if (seen.has(key)) continue;
        seen.add(key);
        limits.push({
          key,
          provider: clip(providerName(provider), 120),
          window: window.kind,
          leftPercent: left,
          ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
        });
      }
    }
  }
  return limits.toSorted((a, b) => a.leftPercent - b.leftPercent).slice(0, 20);
}

/**
 * Feeds the desktop status overlay for the life of the app. Only chats waiting
 * on the user subscribe to their details, so idle chats cost nothing extra.
 */
export function startStatusOverlayFeed(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  bridge: DesktopBridge | undefined,
): () => void {
  const overlay = bridge?.statusOverlay;
  if (overlay === undefined) return () => undefined;

  const detailSubscriptions = new Map<string, () => void>();
  let lastPayload: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Nothing else changes when a done chat ages out, so a timer rebuilds at its expiry.
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let nextExpiry = Infinity;

  const publish = (snapshot: StatusOverlaySnapshot | null) => {
    const payload = JSON.stringify(snapshot);
    if (payload === lastPayload) return;
    lastPayload = payload;
    void overlay.publish(snapshot).catch(() => {
      lastPayload = null;
    });
  };

  const build = (): StatusOverlaySnapshot | null => {
    nextExpiry = Infinity;
    if (!getClientSettings().statusOverlayEnabled) return null;
    const live = registry.get(liveShellEnvironmentIdsAtom);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const waitingKeys = new Set<string>();
    const threads: StatusOverlayThread[] = [];
    for (const thread of readShells(registry)) {
      if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) continue;
      if (!live.has(thread.environmentId)) continue;
      // A guest's message is the owner's business in the thread, not an agent request.
      const status = toOverlayStatus(
        resolveSidebarThreadStatus({ ...thread, pendingGuestMessageCount: 0 }),
      );
      const needsUser = status === "approval" || status === "input";
      if (!needsUser && effectiveSnoozed(thread, { now: nowIso })) continue;
      const at = lastActivityAt(thread);
      if (status === "done") {
        const expiresAt = Date.parse(at) + RECENT_DONE_MS;
        if (expiresAt <= now) continue;
        nextExpiry = Math.min(nextExpiry, expiresAt);
      }
      const ref = scopeThreadRef(thread.environmentId, thread.id);
      let request: StatusOverlayRequest | undefined;
      if (needsUser) {
        const key = scopedThreadKey(ref);
        waitingKeys.add(key);
        const atom = environmentThreadDetails.pendingRequestsAtom(ref);
        if (!detailSubscriptions.has(key)) {
          detailSubscriptions.set(key, registry.subscribe(atom, schedule));
        }
        request = describeOverlayRequest(status, registry.get(atom));
      }
      threads.push({
        environmentId: thread.environmentId,
        threadId: thread.id,
        title: clip(thread.title || m(msg("Untitled chat")), 300),
        status,
        at,
        ...(request ? { request } : {}),
      });
    }
    for (const [key, unsubscribe] of detailSubscriptions) {
      if (waitingKeys.has(key)) continue;
      unsubscribe();
      detailSubscriptions.delete(key);
    }
    threads.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const limits = collectLowUsage(
      [...live].map(
        (environmentId) => registry.get(serverEnvironment.providersValueAtom(environmentId)) ?? [],
      ),
    );
    return { threads: threads.slice(0, MAX_THREADS), limits };
  };

  function schedule() {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      publish(build());
      if (expiryTimer !== null) clearTimeout(expiryTimer);
      expiryTimer = Number.isFinite(nextExpiry)
        ? setTimeout(() => {
            expiryTimer = null;
            schedule();
          }, nextExpiry - Date.now())
        : null;
    }, PUBLISH_DELAY_MS);
  }

  const openThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    void bridge?.revealWindow().catch(() => undefined);
    void router.navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  };

  const onAction = (action: StatusOverlayAction) => {
    switch (action.type) {
      case "hide":
        void updateClientSettings({ statusOverlayEnabled: false });
        return;
      case "open":
        openThread(action.environmentId, action.threadId);
        return;
      case "respond":
        if (!readEnvironmentScope(action.environmentId, AuthOrchestrationOperateScope)) {
          openThread(action.environmentId, action.threadId);
          return;
        }
        void runAtomCommand(
          registry,
          threadEnvironment.respondToApproval,
          {
            environmentId: action.environmentId,
            input: {
              threadId: action.threadId,
              requestId: action.requestId,
              decision: action.decision,
            },
          },
          { label: "statusOverlay.respondToApproval" },
        ).then((result) => {
          // A failed answer is easier to sort out in the thread itself.
          if (result._tag === "Failure") openThread(action.environmentId, action.threadId);
          else schedule();
        });
        return;
    }
  };

  const unsubscribes = [
    registry.subscribe(environmentThreadShells.quietThreadShellsAtom, schedule),
    registry.subscribe(liveShellEnvironmentIdsAtom, schedule),
    subscribeClientSettings(schedule),
    overlay.onAction(onAction),
  ];
  // Providers live per environment; follow the set of live ones.
  const providerSubscriptions = new Map<EnvironmentId, () => void>();
  const syncProviderSubscriptions = () => {
    const live = registry.get(liveShellEnvironmentIdsAtom);
    for (const environmentId of live) {
      if (providerSubscriptions.has(environmentId)) continue;
      providerSubscriptions.set(
        environmentId,
        registry.subscribe(serverEnvironment.providersValueAtom(environmentId), schedule),
      );
    }
    for (const [environmentId, unsubscribe] of providerSubscriptions) {
      if (live.has(environmentId)) continue;
      unsubscribe();
      providerSubscriptions.delete(environmentId);
    }
  };
  unsubscribes.push(registry.subscribe(liveShellEnvironmentIdsAtom, syncProviderSubscriptions));
  syncProviderSubscriptions();
  schedule();

  return () => {
    if (timer !== null) clearTimeout(timer);
    if (expiryTimer !== null) clearTimeout(expiryTimer);
    for (const unsubscribe of unsubscribes) unsubscribe();
    for (const unsubscribe of detailSubscriptions.values()) unsubscribe();
    for (const unsubscribe of providerSubscriptions.values()) unsubscribe();
    void overlay.publish(null).catch(() => undefined);
  };
}
