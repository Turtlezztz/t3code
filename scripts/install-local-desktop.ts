#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Argument, Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

// macOS keys Screen Recording and Accessibility grants to the app's signature. Ad hoc builds
// get a new one every time; a stable Apple Development certificate keeps grants across rebuilds.

const APP_NAME = "T3 Code (Beta).app";
const MACH_O_MAGIC = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe]);

export class LocalInstallError extends Schema.TaggedError<LocalInstallError>()(
  "LocalInstallError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

const run = Effect.fn("run")(function* (command: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, { stdout: "ignore", stderr: "inherit" }),
  );
  const exitCode = Number(yield* child.exitCode);
  if (exitCode !== 0) {
    return yield* new LocalInstallError({ reason: `${command} exited with code ${exitCode}.` });
  }
});

const newestZip = Effect.fn("newestZip")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const release = path.join(yield* path.fromFileUrl(new URL("..", import.meta.url)), "release");
  const zips = (yield* fs.readDirectory(release).pipe(Effect.orElseSucceed(() => [])))
    .filter((name) => /^T3-Code-.*\.zip$/.test(name))
    .map((name) => path.join(release, name));
  let newest: { file: string; at: number } | undefined;
  for (const file of zips) {
    const at = Option.match((yield* fs.stat(file)).mtime, {
      onNone: () => 0,
      onSome: (d) => d.getTime(),
    });
    if (newest === undefined || at > newest.at) newest = { file, at };
  }
  if (newest === undefined) {
    return yield* new LocalInstallError({
      reason: "No build zip in release/. Run: vp run dist:desktop:dmg",
    });
  }
  return newest.file;
});

const signingIdentity = Effect.fn("signingIdentity")(function* () {
  const configured = yield* Config.option(Config.String("T3CODE_SIGN_IDENTITY"));
  if (Option.isSome(configured)) return configured.value;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const listing = yield* spawner.string(
    ChildProcess.make("security", ["find-identity", "-v", "-p", "codesigning"]),
  );
  const match = /"(Apple Development[^"]*)"/.exec(listing);
  if (match?.[1] === undefined) {
    return yield* new LocalInstallError({
      reason: "No Apple Development signing identity in the keychain.",
    });
  }
  return match[1];
});

const isMachO = Effect.fn("isMachO")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const handle = yield* fs.open(file, { flag: "r" });
  const header = new Uint8Array(4);
  if ((yield* handle.read(header)) < 4) return false;
  return MACH_O_MAGIC.has(new DataView(header.buffer).getUint32(0));
}, Effect.scoped);

// Loose Mach-O files (native modules, helpers) must be signed before the bundles that hold them.
const signLooseBinaries = Effect.fn("signLooseBinaries")(function* (app: string, identity: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const contents = path.join(app, "Contents");
  for (const relative of yield* fs.readDirectory(contents, { recursive: true })) {
    const file = path.join(contents, relative);
    const info = yield* fs.lstat(file);
    if (info.type !== "File") continue;
    const candidate =
      file.endsWith(".node") || file.endsWith(".dylib") || (info.mode & 0o100) !== 0;
    if (candidate && (yield* isMachO(file))) {
      yield* run("codesign", ["--force", "--sign", identity, "--timestamp=none", file]);
    }
  }
});

export const installLocalDesktop = Effect.fn("installLocalDesktop")(function* (
  zipArg: Option.Option<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const zip = Option.isSome(zipArg) ? path.resolve(zipArg.value) : yield* newestZip();
  const identity = yield* signingIdentity();
  const work = yield* fs.makeTempDirectoryScoped();
  const app = path.join(work, APP_NAME);
  const dest = path.join("/Applications", APP_NAME);

  yield* Console.log(`Unpacking ${zip}`);
  yield* run("ditto", ["-x", "-k", zip, work]);
  yield* Console.log(`Signing with ${identity}`);
  yield* signLooseBinaries(app, identity);
  yield* run("codesign", ["--force", "--deep", "--sign", identity, "--timestamp=none", app]);
  yield* run("codesign", ["--verify", "--deep", "--strict", app]);

  if (yield* fs.exists(dest)) {
    const home = yield* Config.String("HOME");
    const stamp = DateTime.formatIso(yield* DateTime.now)
      .replace(/[-:]/g, "")
      .replace("T", "-")
      .slice(0, 15);
    yield* fs.rename(dest, path.join(home, ".Trash", `T3 Code (Beta) old ${stamp}.app`));
  }
  yield* run("ditto", [app, dest]);
  yield* run("xattr", ["-dr", "com.apple.quarantine", dest]).pipe(Effect.ignore);
  yield* Console.log(`Installed ${dest}. Quit and reopen T3 Code to use it.`);
}, Effect.scoped);

const command = Command.make(
  "install-local-desktop",
  {
    zip: Argument.String("zip").pipe(
      Argument.withDescription("Build zip to install (defaults to the newest in release/)."),
      Argument.optional,
    ),
  },
  (input) => installLocalDesktop(input.zip),
).pipe(
  Command.withDescription(
    "Sign a local macOS desktop build with your Apple Development certificate and install it to /Applications.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
