/**
 * When a running project container has been inactive long enough to stop. Only bookkeeping over
 * the clock: the runtime gathers what counts as activity and reports it at each check.
 */
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

/** How long a running container may stay inactive before it is stopped. */
export const CONTAINER_IDLE_STOP_AFTER = Duration.minutes(10);

/** What a check found out, or null when it could not: that counts as active. */
export interface ActivityReading {
  /** Something keeps the container busy right now (a run, a command in a terminal). */
  readonly activeNow: boolean;
  /** The last moment something brief happened, such as terminal input (epoch ms). */
  readonly lastActivityAt: number | null;
}

interface Entry {
  readonly lastActiveAt: number;
  /** Operations of the container runtime in progress for the project. */
  readonly busy: number;
}

export interface IdleTracker<K> {
  /** Counts the project as active now. */
  readonly touch: (key: K) => Effect.Effect<void>;
  /** Counts the project as active while `effect` runs and at the moment it ends. */
  readonly whileBusy: <A, E, R>(key: K, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /**
   * Records a check of a running container and answers whether it has been inactive for the
   * whole window. The first check of a container the tracker does not know starts its window.
   */
  readonly observe: (key: K, reading: ActivityReading | null) => Effect.Effect<boolean>;
  /** Forgets every project not in `running` and not busy, so its next start gets a fresh window. */
  readonly retain: (running: ReadonlySet<K>) => Effect.Effect<void>;
}

export const makeIdleTracker = <K>(stopAfter: Duration.Input): IdleTracker<K> => {
  const windowMs = Duration.toMillis(stopAfter);
  const entries = new Map<K, Entry>();
  const set = (key: K, change: (entry: Entry) => Entry) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      const entry = change(entries.get(key) ?? { lastActiveAt: now, busy: 0 });
      entries.set(key, { ...entry, lastActiveAt: Math.max(entry.lastActiveAt, now) });
    });
  const touch = (key: K) => set(key, (entry) => entry);
  return {
    touch,
    whileBusy: (key, effect) =>
      Effect.acquireUseRelease(
        set(key, (entry) => ({ ...entry, busy: entry.busy + 1 })),
        () => effect,
        () => set(key, (entry) => ({ ...entry, busy: Math.max(0, entry.busy - 1) })),
      ),
    observe: (key, reading) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const entry = entries.get(key);
        if (entry === undefined || entry.busy > 0 || reading === null || reading.activeNow) {
          entries.set(key, { lastActiveAt: now, busy: entry?.busy ?? 0 });
          return false;
        }
        const lastActiveAt = Math.max(
          entry.lastActiveAt,
          Math.min(reading.lastActivityAt ?? Number.NEGATIVE_INFINITY, now),
        );
        entries.set(key, { ...entry, lastActiveAt });
        return now - lastActiveAt >= windowMs;
      }),
    retain: (running) =>
      Effect.sync(() => {
        for (const [key, entry] of entries) {
          if (!running.has(key) && entry.busy === 0) entries.delete(key);
        }
      }),
  };
};
