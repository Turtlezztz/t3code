import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "./config.ts";
import * as ServerSettings from "./serverSettings.ts";
import { dockerWorktreesDirectory, makeIsManagedWorktreePath } from "./worktreesDirectory.ts";

const layer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-worktrees-directory-test-" }),
  ServerSettings.layerTest(),
).pipe(Layer.provideMerge(NodeServices.layer));

it.layer(layer)("managed worktree paths", (it) => {
  it.effect("recognizes a Docker project's worktrees in its own folder", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { worktreesDir } = yield* ServerConfig.ServerConfig;
      const isManaged = yield* makeIsManagedWorktreePath;
      const own = dockerWorktreesDirectory(path, worktreesDir, "project-1");
      assert.strictEqual(own, path.join(worktreesDir, "docker", "project-1"));
      assert.isTrue(yield* isManaged(path.join(worktreesDir, "api", "main-0123")));
      assert.isTrue(yield* isManaged(path.join(own, "api", "main-0123")));
      assert.isFalse(yield* isManaged(path.join(own, "api")));
      assert.isFalse(yield* isManaged(path.join(worktreesDir, "other", "x", "api", "main")));
      // Ids that are not one safe path segment get a digest instead.
      assert.match(
        path.basename(dockerWorktreesDirectory(path, worktreesDir, "../escape")),
        /^[0-9a-f]{32}$/,
      );
    }),
  );
});
