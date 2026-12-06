import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { makeIdleTracker, type ActivityReading } from "./ContainerIdle.ts";

const quiet: ActivityReading = { activeNow: false, lastActivityAt: null };
const busy: ActivityReading = { activeNow: true, lastActivityAt: null };

it.effect("stops only once every source has been quiet for the whole window", () =>
  Effect.gen(function* () {
    const idle = makeIdleTracker<string>("10 minutes");
    // The first check of a container it does not know (a server restart) starts its window.
    yield* TestClock.adjust("1 hour");
    assert.isFalse(yield* idle.observe("p", quiet));
    yield* TestClock.adjust("9 minutes");
    assert.isFalse(yield* idle.observe("p", quiet));
    yield* TestClock.adjust("1 minute");
    assert.isTrue(yield* idle.observe("p", quiet));

    // Something running now (a run, a command in a terminal) restarts the window.
    assert.isFalse(yield* idle.observe("p", busy));
    yield* TestClock.adjust("9 minutes");
    assert.isFalse(yield* idle.observe("p", quiet));
    yield* TestClock.adjust("1 minute");
    assert.isTrue(yield* idle.observe("p", quiet));

    // Terminal input or output counts from when it happened, not when the check saw it.
    const typedAt = yield* Clock.currentTimeMillis;
    yield* TestClock.adjust("4 minutes");
    assert.isFalse(yield* idle.observe("p", { activeNow: false, lastActivityAt: typedAt }));
    yield* TestClock.adjust("6 minutes");
    assert.isTrue(yield* idle.observe("p", { activeNow: false, lastActivityAt: typedAt }));

    // A check that could not find out counts as active.
    assert.isFalse(yield* idle.observe("p", null));
    yield* TestClock.adjust("10 minutes");
    assert.isTrue(yield* idle.observe("p", quiet));

    // A touch (a turn or terminal resolving its container) restarts it too.
    yield* idle.touch("p");
    yield* TestClock.adjust("9 minutes");
    assert.isFalse(yield* idle.observe("p", quiet));
  }),
);

it.effect("counts an operation as active while it runs and from when it ends", () =>
  Effect.gen(function* () {
    const idle = makeIdleTracker<string>("10 minutes");
    assert.isFalse(yield* idle.observe("p", quiet));
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const operation = yield* idle
      .whileBusy(
        "p",
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* TestClock.adjust("30 minutes");
    assert.isFalse(yield* idle.observe("p", quiet));
    // Not forgotten while busy, even though the container is not listed as running.
    yield* idle.retain(new Set());
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(operation);
    yield* TestClock.adjust("9 minutes");
    assert.isFalse(yield* idle.observe("p", quiet));
    yield* TestClock.adjust("1 minute");
    assert.isTrue(yield* idle.observe("p", quiet));

    // A container that stopped is forgotten, so its next start gets a whole window.
    yield* idle.retain(new Set());
    assert.isFalse(yield* idle.observe("p", quiet));
  }),
);
