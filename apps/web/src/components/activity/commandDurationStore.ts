import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import { normalizeCommand, type RecordedCommandSample } from "./activity.logic";

const STORAGE_KEY = "t3code:command-durations:v1";
const MAX_COMMANDS_PER_PROJECT = 200;
const MAX_RUNS_PER_COMMAND = 5;

interface StoredRun {
  readonly id: string;
  readonly ms: number;
}

/** Command line to its latest runs. Key order is recency, oldest first. */
type ProjectDurations = Readonly<Record<string, ReadonlyArray<StoredRun>>>;

const NO_DURATIONS: ProjectDurations = Object.freeze({});

interface CommandDurationStore {
  /**
   * How long commands took, per project, so a command first seen in one thread has an estimate
   * in the next. Kept in this browser only.
   */
  readonly byProject: Readonly<Record<string, ProjectDurations>>;
  readonly record: (projectKey: string, samples: ReadonlyArray<RecordedCommandSample>) => void;
}

export const useCommandDurationStore = create<CommandDurationStore>()(
  persist(
    (set) => ({
      byProject: {},
      record: (projectKey, samples) =>
        set((state) => {
          const current = state.byProject[projectKey] ?? NO_DURATIONS;
          let next: Record<string, ReadonlyArray<StoredRun>> | null = null;
          for (const sample of samples) {
            const command = normalizeCommand(sample.command);
            const runs = (next ?? current)[command] ?? [];
            if (runs.some((run) => run.id === sample.id)) continue;
            next ??= { ...current };
            // Re-inserting moves the command to the recent end.
            delete next[command];
            next[command] = [...runs, { id: sample.id, ms: sample.durationMs }].slice(
              -MAX_RUNS_PER_COMMAND,
            );
          }
          if (next === null) return state;
          const commands = Object.keys(next);
          for (const stale of commands.slice(
            0,
            Math.max(0, commands.length - MAX_COMMANDS_PER_PROJECT),
          )) {
            delete next[stale];
          }
          return { byProject: { ...state.byProject, [projectKey]: next } };
        }),
    }),
    {
      name: STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ byProject: state.byProject }),
    },
  ),
);

export function useProjectCommandDurations(projectKey: string | null): ProjectDurations {
  return useCommandDurationStore((state) =>
    projectKey === null ? NO_DURATIONS : (state.byProject[projectKey] ?? NO_DURATIONS),
  );
}

export function durationSamples(durations: ProjectDurations): ReadonlyArray<RecordedCommandSample> {
  return Object.entries(durations).flatMap(([command, runs]) =>
    runs.map((run) => ({ id: run.id, command, durationMs: run.ms })),
  );
}
