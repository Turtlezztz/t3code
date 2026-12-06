/**
 * What the terminal manager, which sits above `ProjectContainers`, knows about a container's
 * terminals, for the idle stop. The terminal manager fills it in; the container runtime asks.
 */
import { ProjectContainerError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export interface ContainerTerminalActivity {
  /** A command runs in one of its terminals (or one is opening); an idle prompt does not count. */
  readonly commandRunning: boolean;
  /** When someone last typed into one of its terminals or one printed output (epoch ms). */
  readonly lastInputOrOutputAt: number | null;
}

export interface ContainerActivityAnswers {
  /** Fails when it cannot tell, which the idle stop reads as active. */
  readonly terminals: (
    containerName: string,
  ) => Effect.Effect<ContainerTerminalActivity, ProjectContainerError>;
}

export interface ContainerActivityShape extends ContainerActivityAnswers {
  /** Called once by the terminal manager; a no-op where no terminal runs in a container. */
  readonly install: (answers: ContainerActivityAnswers) => Effect.Effect<void>;
}

const noTerminals: ContainerActivityShape = {
  terminals: () => Effect.succeed({ commandRunning: false, lastInputOrOutputAt: null }),
  install: () => Effect.void,
};

/** Defaults to no terminals, for tests and tools that never open one. */
export class ContainerActivity extends Context.Reference<ContainerActivityShape>(
  "t3/container/ContainerActivity",
  { defaultValue: () => noTerminals },
) {}

/** The server's: until the terminal manager fills it in, nothing can be told, so nothing stops. */
export const makeServer = (): ContainerActivityShape => {
  let installed: ContainerActivityAnswers | undefined;
  return {
    terminals: (containerName) =>
      installed === undefined
        ? Effect.fail(
            new ProjectContainerError({
              operation: "exec",
              detail: "Terminals are still starting.",
            }),
          )
        : installed.terminals(containerName),
    install: (answers) =>
      Effect.sync(() => {
        installed = answers;
      }),
  };
};

export const layerServer = Layer.sync(ContainerActivity, makeServer);
