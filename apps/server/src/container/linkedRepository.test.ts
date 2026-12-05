import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { linkedRepositoryLocations } from "./linkedRepository.ts";

const git = Effect.fn("linkedRepositoryTest.git")(function* (
  cwd: string,
  ...args: ReadonlyArray<string>
) {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const result = yield* processRunner.run({
    command: "git",
    args: ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args],
  });
  assert.strictEqual(result.code, 0, result.stderr);
});

it.layer(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))(
  "linkedRepositoryLocations",
  (it) => {
    it.effect("leads from a worktree, a folder in it and a task folder to the repository", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* fileSystem.realPath(
          yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-linked-repo-test-" }),
        );
        const repository = path.join(fixture, "project", "api");
        yield* fileSystem.makeDirectory(repository, { recursive: true });
        yield* git(repository, "init", "-b", "main");
        yield* fileSystem.writeFileString(path.join(repository, "README.md"), "readme\n");
        yield* git(repository, "add", "README.md");
        yield* git(repository, "commit", "-m", "init");

        const taskFolder = path.join(fixture, "worktrees", "task-1");
        yield* fileSystem.makeDirectory(taskFolder, { recursive: true });
        const worktree = path.join(taskFolder, "api");
        yield* git(repository, "worktree", "add", "-b", "task-1", worktree);
        yield* fileSystem.makeDirectory(path.join(worktree, "src"));
        yield* fileSystem.symlink(path.join(fixture, "project"), path.join(taskFolder, "root"));

        const common = path.join(repository, ".git");
        const fromWorktree = yield* linkedRepositoryLocations(worktree);
        assert.deepStrictEqual(fromWorktree, [path.join(common, "worktrees", "api"), common]);
        assert.deepStrictEqual(
          yield* linkedRepositoryLocations(path.join(worktree, "src", "missing.ts")),
          fromWorktree,
        );

        const fromTaskFolder = yield* linkedRepositoryLocations(taskFolder);
        assert.includeMembers([...fromTaskFolder], [common, path.join(fixture, "project")]);

        // An ordinary checkout and an unrelated folder lead nowhere.
        assert.deepStrictEqual(yield* linkedRepositoryLocations(repository), []);
        assert.deepStrictEqual(
          yield* linkedRepositoryLocations(path.join(repository, "README.md")),
          [],
        );
        assert.deepStrictEqual(
          yield* linkedRepositoryLocations(path.join(fixture, "elsewhere")),
          [],
        );
      }),
    );
  },
);
