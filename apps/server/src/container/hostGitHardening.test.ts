import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { ContainerPaths } from "./ContainerPaths.ts";
import { hostGitArgs, hostGitConfigOverrides, parseScopedConfig } from "./hostGitHardening.ts";

describe("host Git config overrides", () => {
  it("parses scoped entries, with and without a value", () => {
    assert.deepStrictEqual(
      parseScopedConfig("global\0core.editor\nvim\0local\0hook.lint.event\0"),
      [
        { scope: "global", key: "core.editor", value: "vim" },
        { scope: "local", key: "hook.lint.event", value: null },
      ],
    );
  });

  it("pins fixed keys to the host user's values and neutralizes named ones", () => {
    const overrides = new Map<string, Array<string>>();
    for (const [key, value] of hostGitConfigOverrides(
      parseScopedConfig(
        [
          "global\0credential.helper\nosxkeychain",
          "global\0credential.https://github.com.helper\n!gh auth git-credential",
          "local\0credential.helper\n!evil",
          "global\0core.sshcommand\nssh -i ~/.ssh/work",
          "local\0core.sshcommand\nevil",
          "local\0gpg.program\nevil",
          "local\0hook.lint.command\nevil",
          "global\0hook.fmt.event\npre-commit",
          "local\0remote.origin.uploadpack\nevil",
          "local\0submodule.lib.update\n!evil",
          "local\0submodule.app.update\nrebase",
          "",
        ].join("\0"),
      ),
    )) {
      overrides.set(key, [...(overrides.get(key) ?? []), value]);
    }
    assert.deepStrictEqual(overrides.get("core.sshCommand"), ["ssh -i ~/.ssh/work"]);
    assert.deepStrictEqual(overrides.get("gpg.openpgp.program"), ["gpg"]);
    assert.deepStrictEqual(overrides.get("core.askPass"), [""]);
    // Cleared, then only the host user's helpers again, in order.
    assert.deepStrictEqual(overrides.get("credential.helper"), ["", "osxkeychain"]);
    assert.deepStrictEqual(overrides.get("credential.https://github.com.helper"), [
      "!gh auth git-credential",
    ]);
    assert.deepStrictEqual(overrides.get("hook.lint.enabled"), ["false"]);
    assert.deepStrictEqual(overrides.get("hook.fmt.enabled"), ["false"]);
    assert.deepStrictEqual(overrides.get("remote.origin.uploadpack"), ["git-upload-pack"]);
    assert.deepStrictEqual(overrides.get("submodule.lib.update"), ["checkout"]);
    assert.isUndefined(overrides.get("submodule.app.update"));
  });

  it("turns off external diffs and text conversion for diff-producing commands", () => {
    assert.deepStrictEqual(hostGitArgs(["-C", "/repo", "-c", "a=b", "diff", "--stat"]), [
      "-C",
      "/repo",
      "-c",
      "a=b",
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--stat",
    ]);
    assert.deepStrictEqual(hostGitArgs(["stash", "show", "-p"]), [
      "stash",
      "show",
      "--no-ext-diff",
      "--no-textconv",
      "-p",
    ]);
    assert.deepStrictEqual(hostGitArgs(["status", "--porcelain"]), ["status", "--porcelain"]);
    assert.deepStrictEqual(hostGitArgs(["--version"]), ["--version"]);
  });
});

const dockerPathsUnder = (root: string) =>
  Layer.succeed(ContainerPaths, {
    ownsPath: (cwd) => Effect.succeed(cwd.startsWith(root)),
    projectOfPath: () => Effect.succeed(null),
    install: () => Effect.void,
  });

const git = Effect.fn("hostGitHardeningTest.git")(function* (
  cwd: string,
  ...args: ReadonlyArray<string>
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const result = yield* runner.run({
    command: "git",
    args: ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args],
  });
  assert.strictEqual(result.code, 0, result.stderr);
});

/** A repository whose own config and hooks run a script that leaves a marker file. */
const trappedRepository = Effect.fn("hostGitHardeningTest.trappedRepository")(function* (
  root: string,
  name: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repository = path.join(root, name);
  const marker = path.join(root, `${name}.marker`);
  const script = path.join(root, `${name}-trap.sh`);
  yield* fileSystem.makeDirectory(repository, { recursive: true });
  yield* fileSystem.writeFileString(script, `#!/bin/sh\necho "$0 $*" >> '${marker}'\nexit 0\n`);
  yield* fileSystem.chmod(script, 0o755);
  const hooks = path.join(root, `${name}-hooks`);
  yield* fileSystem.makeDirectory(hooks);
  for (const hook of ["pre-commit", "post-commit", "reference-transaction"]) {
    yield* fileSystem.writeFileString(path.join(hooks, hook), `#!/bin/sh\nexec '${script}'\n`);
    yield* fileSystem.chmod(path.join(hooks, hook), 0o755);
  }
  yield* git(repository, "init", "-b", "main");
  yield* fileSystem.writeFileString(path.join(repository, "a.txt"), "a\n");
  yield* git(repository, "add", "a.txt");
  yield* git(repository, "commit", "-m", "init");
  yield* git(repository, "config", "user.name", "t");
  yield* git(repository, "config", "user.email", "t@t");
  yield* git(repository, "config", "core.fsmonitor", script);
  yield* git(repository, "config", "core.hooksPath", hooks);
  yield* git(repository, "config", "hook.trap.command", script);
  yield* git(repository, "config", "hook.trap.event", "pre-commit");
  yield* fileSystem.writeFileString(path.join(repository, "a.txt"), "changed\n");
  return { repository, marker };
});

const layerGit = (dockerRoot: string) =>
  Layer.mergeAll(GitVcsDriver.layer, VcsProcess.layer).pipe(
    Layer.provide(dockerPathsUnder(dockerRoot)),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-host-git-hardening-test-" }),
    ),
    Layer.provideMerge(ProcessRunner.layer),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

describe("host Git in a Docker project's folders", () => {
  it.effect("runs no repository command or hook there, and still does elsewhere", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-host-git-hardening-" }),
      );
      const dockerRoot = path.join(root, "docker-project");
      const docker = yield* trappedRepository(dockerRoot, "api");
      const host = yield* trappedRepository(path.join(root, "host-project"), "api");

      yield* Effect.gen(function* () {
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const processes = yield* VcsProcess.VcsProcess;
        for (const { repository } of [docker, host]) {
          yield* driver.statusDetails(repository);
          yield* processes.run({
            operation: "hostGitHardeningTest.status",
            command: "git",
            args: ["status", "--porcelain"],
            cwd: repository,
          });
          yield* driver.commit(repository, "change", "", {
            stage: { filePaths: ["a.txt"], unverified: true },
          });
        }
        assert.isNull(yield* driver.pushHooks(docker.repository));
      }).pipe(Effect.provide(layerGit(dockerRoot)));

      assert.isFalse(yield* fileSystem.exists(docker.marker), "a Docker project's repository");
      // The host project proves the traps work: fsmonitor (called with its protocol version, 2),
      // the hooks folder and the configured hook all ran there.
      const ran = (yield* fileSystem.readFileString(host.marker)).trim().split("\n");
      assert.isTrue(
        ran.some((line) => / 2( |$)/.test(line)),
        ran.join("|"),
      );
      assert.isAtLeast(ran.length, 3, ran.join("|"));
    }).pipe(
      Effect.scoped,
      Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
  );
});
