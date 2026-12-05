import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ContainerCallerFence from "../../ContainerCallerFence.ts";
import * as ComputerUse from "../../../computerUse/ComputerUse.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ComputerUse.ComputerUse,
];

const Pixel = (description: string) => Schema.Number.annotate({ description });

const COORDINATES = "pixels in this thread's latest computer_screenshot";

export const ComputerScreenshotTool = Tool.make("computer_screenshot", {
  description: `See the user's Mac screen: a PNG of a display or of one app's frontmost window. computer_act and computer_point take ${COORDINATES}, so take a new one after the screen changes.`,
  parameters: Schema.Struct({
    app: Schema.optional(
      Schema.String.annotate({
        description: "App name or bundle id, such as Safari or com.apple.Safari.",
      }),
    ),
    display: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description: "Display number; 1 is the main display. Default 1. Ignored with app.",
      }),
    ),
  }),
  success: Schema.Struct({
    target: Schema.String,
    displayCount: Schema.Int,
    screenshot: Schema.Struct({
      mimeType: Schema.Literal("image/png"),
      data: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
    }),
  }),
  failure: OrchestratorMcpFailure,
  dependencies,
})
  .annotate(Tool.Title, "Screenshot computer")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessComputerUse)
  // Listed only when the user turned computer use on, so loading them up front costs nothing else.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
  .annotate(
    ContainerCallerFence.ContainerCallers,
    ContainerCallerFence.host("see the user's screen"),
  );

const ComputerActTool = Tool.make("computer_act", {
  description: `Use the user's Mac as they would: click, double_click, right_click or drag at ${COORDINATES}, type text into the focused field, or press a key. The user sees it happen. Use files, shell and preview tools where they fit; this is for apps they cannot reach.`,
  parameters: Schema.Struct({
    action: Schema.Literals(["click", "double_click", "right_click", "drag", "type", "key"]),
    x: Schema.optional(Pixel("Click point, or where a drag starts.")),
    y: Schema.optional(Pixel("Click point, or where a drag starts.")),
    toX: Schema.optional(Pixel("Where a drag ends.")),
    toY: Schema.optional(Pixel("Where a drag ends.")),
    text: Schema.optional(
      Schema.String.check(Schema.isMaxLength(5_000)).annotate({
        description: "For type. Newlines press Return.",
      }),
    ),
    key: Schema.optional(
      Schema.String.annotate({
        description: "For key: a key or shortcut, such as return, escape, tab, cmd+s.",
      }),
    ),
  }),
  success: Schema.Struct({ message: Schema.String }),
  failure: OrchestratorMcpFailure,
  dependencies,
})
  .annotate(Tool.Title, "Use computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessComputerUse)
  // Listed only when the user turned computer use on, so loading them up front costs nothing else.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
  .annotate(
    ContainerCallerFence.ContainerCallers,
    ContainerCallerFence.host("control the user's computer"),
  );

const ComputerPointTool = Tool.make("computer_point", {
  description: `Show the user where something is: an orange pointer with an optional label appears on their screen at ${COORDINATES} for a few seconds. It does not click. To guide the user through steps, set waitForClick and point at each step after they click the last one.`,
  parameters: Schema.Struct({
    x: Pixel("What to point at."),
    y: Pixel("What to point at."),
    label: Schema.optional(
      Schema.String.check(Schema.isMaxLength(80)).annotate({
        description: "A few words beside the pointer.",
      }),
    ),
    waitForClick: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Keep pointing until the user clicks, up to 50 seconds, and return where they clicked.",
      }),
    ),
  }),
  success: Schema.Struct({ message: Schema.String }),
  failure: OrchestratorMcpFailure,
  dependencies,
})
  .annotate(Tool.Title, "Point on screen")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessComputerUse)
  // Listed only when the user turned computer use on, so loading them up front costs nothing else.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
  .annotate(
    ContainerCallerFence.ContainerCallers,
    ContainerCallerFence.host("point at the user's screen"),
  );

export const ComputerScreenshotToolkit = Toolkit.make(ComputerScreenshotTool);

export const ComputerStandardToolkit = Toolkit.make(ComputerActTool, ComputerPointTool);

export const ComputerToolkit = Toolkit.make(
  ComputerScreenshotTool,
  ComputerActTool,
  ComputerPointTool,
);
