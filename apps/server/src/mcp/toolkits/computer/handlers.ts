import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ComputerUse from "../../../computerUse/ComputerUse.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import {
  ComputerScreenshotToolkit,
  ComputerStandardToolkit,
  type ComputerToolkit,
} from "./tools.ts";

const toFailure = (error: ComputerUse.ComputerUseError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "invalid"
        ? "invalid_request"
        : error.reason === "failed"
          ? "orchestration_error"
          : "capability_denied",
    message: error.message,
  });

// hiddenUnlessComputerUse refuses every call while Labs → Computer use is off.
const callingThread = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "Computer use")),
  Effect.map(({ thread }) => thread.threadId),
);

const handlers = {
  computer_screenshot: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callingThread;
      const computer = yield* ComputerUse.ComputerUse;
      const shot = yield* computer
        .screenshot({ threadId, app: input.app, display: input.display })
        .pipe(Effect.mapError(toFailure));
      return {
        target: shot.target,
        displayCount: shot.displayCount,
        screenshot: {
          mimeType: "image/png" as const,
          data: Buffer.from(shot.png).toString("base64"),
          width: shot.width,
          height: shot.height,
        },
      };
    }),
  ),
  computer_act: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callingThread;
      // Clicking and typing reach every app, the terminal included, so only a thread that may
      // already run anything without asking may do it.
      const { limits } = yield* loadCaller();
      if (limits.runtimeMode !== "full-access") {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "computer_act needs a full-access thread. Use computer_point to show the user what to click instead.",
        });
      }
      const computer = yield* ComputerUse.ComputerUse;
      const message = yield* computer.act({ threadId, ...input }).pipe(Effect.mapError(toFailure));
      return { message };
    }),
  ),
  computer_point: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callingThread;
      const computer = yield* ComputerUse.ComputerUse;
      const message = yield* computer
        .point({ threadId, ...input })
        .pipe(Effect.mapError(toFailure));
      return { message };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ComputerToolkit.tools>;

export const layerScreenshot = McpToolAccess.toLayer(ComputerScreenshotToolkit, {
  computer_screenshot: handlers.computer_screenshot,
});

export const layerStandard = McpToolAccess.toLayer(ComputerStandardToolkit, {
  computer_act: handlers.computer_act,
  computer_point: handlers.computer_point,
});
