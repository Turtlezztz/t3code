import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { parseGitfileTarget } from "../project/worktreeContainer.ts";

const CHILDREN_MAX = 64;

/**
 * Where the repositories behind a path keep their metadata, read from the files alone: a linked
 * worktree's `.git` file names `<repo>/.git/worktrees/<name>`, whose `commondir` leads to the
 * repository. For a folder that is no checkout, such as a task folder, its immediate children
 * (resolved through symlinks) are read instead. Empty when nothing links anywhere.
 */
export const linkedRepositoryLocations = Effect.fn("linkedRepositoryLocations")(function* (
  target: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // Null when the folder has no `.git`; empty for a `.git` directory, an ordinary checkout.
  const gitDirsOf = Effect.fnUntraced(function* (folder: string) {
    const dotGit = path.join(folder, ".git");
    const info = yield* fileSystem.stat(dotGit).pipe(Effect.option);
    if (info._tag === "None") return null;
    if (info.value.type !== "File") return [];
    const pointer = yield* fileSystem.readFileString(dotGit).pipe(
      Effect.map(parseGitfileTarget),
      Effect.orElseSucceed(() => undefined),
    );
    if (pointer === undefined) return [];
    const gitDir = path.resolve(folder, pointer);
    const common = yield* fileSystem.readFileString(path.join(gitDir, "commondir")).pipe(
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => ""),
    );
    return common === "" ? [gitDir] : [gitDir, path.resolve(gitDir, common)];
  });

  const resolved = path.resolve(target);
  const own = yield* gitDirsOf(resolved);
  if (own !== null) return own;
  for (let folder = path.dirname(resolved); ; folder = path.dirname(folder)) {
    const found = yield* gitDirsOf(folder);
    if (found !== null && found.length > 0) return found;
    // A checkout or the root above: the target is no worktree, but may hold some.
    if (found !== null || path.dirname(folder) === folder) break;
  }
  const names = yield* fileSystem
    .readDirectory(resolved)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const locations: Array<string> = [];
  for (const name of names.slice(0, CHILDREN_MAX)) {
    const child = path.join(resolved, name);
    const real = yield* fileSystem.realPath(child).pipe(Effect.option);
    if (real._tag === "Some" && real.value !== child) locations.push(real.value);
    locations.push(...((yield* gitDirsOf(child)) ?? []));
  }
  return locations;
});
