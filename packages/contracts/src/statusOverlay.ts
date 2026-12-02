import * as Schema from "effect/Schema";

import { EnvironmentId, RuntimeRequestId, ThreadId } from "./baseSchemas.ts";

/**
 * The desktop status overlay: a floating pill that shows what ran last and, on
 * hover, every active chat. The main window's renderer owns the thread state,
 * so it publishes this compact snapshot and the overlay window only draws it.
 */
export const StatusOverlayThreadStatus = Schema.Literals([
  "approval",
  "input",
  "working",
  "waiting",
  "failed",
  "limited",
  "done",
]);
export type StatusOverlayThreadStatus = typeof StatusOverlayThreadStatus.Type;

const ShortText = (max: number) => Schema.String.check(Schema.isMaxLength(max));

export const StatusOverlayRequest = Schema.Struct({
  kind: Schema.Literals(["approval", "input"]),
  /** Absent for a subagent's request, which only the parent thread can open. */
  requestId: Schema.optional(RuntimeRequestId),
  /** The question, or what the agent wants to do. */
  text: ShortText(600),
  /** A command or path that the approval would allow. */
  detail: Schema.optional(ShortText(600)),
  /** Only live approvals can be answered from the overlay; the rest open the thread. */
  canRespond: Schema.Boolean,
});
export type StatusOverlayRequest = typeof StatusOverlayRequest.Type;

export const StatusOverlayThread = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: ShortText(300),
  status: StatusOverlayThreadStatus,
  /** ISO time of the last thing that happened, for ordering and "2m ago". */
  at: ShortText(64),
  request: Schema.optional(StatusOverlayRequest),
});
export type StatusOverlayThread = typeof StatusOverlayThread.Type;

export const StatusOverlayLimit = Schema.Struct({
  key: ShortText(300),
  provider: ShortText(120),
  window: Schema.Literals(["session", "weekly"]),
  leftPercent: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  resetsAt: Schema.optional(ShortText(64)),
});
export type StatusOverlayLimit = typeof StatusOverlayLimit.Type;

export const StatusOverlaySnapshot = Schema.Struct({
  /** Newest first; the first entry is what the collapsed pill shows. */
  threads: Schema.Array(StatusOverlayThread).check(Schema.isMaxLength(40)),
  limits: Schema.Array(StatusOverlayLimit).check(Schema.isMaxLength(20)),
});
export type StatusOverlaySnapshot = typeof StatusOverlaySnapshot.Type;

export const StatusOverlayAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("open"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("respond"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision: Schema.Literals(["accept", "decline"]),
  }),
  Schema.Struct({ type: Schema.Literal("hide") }),
]);
export type StatusOverlayAction = typeof StatusOverlayAction.Type;

/** Usage below this share left raises a warning on the overlay. */
export const STATUS_OVERLAY_LOW_USAGE_PERCENT = 15;
