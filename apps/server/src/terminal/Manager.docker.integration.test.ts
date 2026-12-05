// Real Docker: set DOCKER_INTEGRATION_TESTS=1 to run. It starts and removes its own containers.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import type { ContainerExecTarget } from "@t3tools/provider-core/server/ContainerExec";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import { describe, expect } from "vite-plus/test";

import * as ProjectContainers from "../container/ProjectContainers.ts";
import * as ProcessRunner from "../processRunner.ts";
import { makeWithOptions } from "./Manager.ts";
import * as NodePtyAdapter from "./NodePtyAdapter.ts";

const enabled = process.env.DOCKER_INTEGRATION_TESTS === "1";
const images = (process.env.DOCKER_TEST_IMAGES ?? "ubuntu:24.04,alpine:3.20").split(",");
const docker = process.env.DOCKER_TEST_CLI ?? "docker";

// The image's own helper: SIGKILL every process whose environment carries the exec id.
const KILL_HELPER = `#!/bin/sh
[ -n "$1" ] || exit 2
for f in /proc/[0-9]*/environ; do
  pid=\${f#/proc/}; pid=\${pid%/environ}
  [ "$pid" = "$$" ] && continue
  tr '\\0' '\\n' < "$f" 2>/dev/null | grep -qx "T3CODE_EXEC_ID=$1" && kill -9 "$pid" 2>/dev/null
done
exit 0
`;

const services = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  ProcessRunner.layer.pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  NodePtyAdapter.layer.pipe(Layer.provide(NodeServices.layer)),
);

const run = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const result = yield* runner.run({ command: docker, args, timeout: "120 seconds" });
  if (result.code !== 0) {
    return yield* Effect.die(new Error(`docker ${args.join(" ")} failed: ${result.stderr}`));
  }
  return result.stdout;
});

/** A container whose shared folder is mounted at the same path, as project containers are. */
const startContainer = Effect.fnUntraced(function* (image: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scratch = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-b2-" }));
  const project = path.join(scratch, "project");
  yield* fs.makeDirectory(project);
  yield* fs.makeDirectory(path.join(scratch, "home"));
  const killHelper = path.join(scratch, "t3-kill");
  yield* fs.writeFileString(killHelper, KILL_HELPER);
  yield* fs.chmod(killHelper, 0o755);
  const random = yield* SecureRandom.SecureRandom;
  const name = `t3code-b2-test-${(yield* random.uuidV4()).slice(0, 8)}`;
  yield* Effect.acquireRelease(
    run([
      "run",
      "-d",
      "--init",
      "--name",
      name,
      "-v",
      `${scratch}:${scratch}`,
      "-v",
      `${killHelper}:/usr/local/bin/t3-kill:ro`,
      image,
      "sleep",
      "infinity",
    ]),
    () => run(["rm", "-f", name]).pipe(Effect.ignore),
  );
  const target: ContainerExecTarget = {
    dockerPath: docker,
    containerName: name,
    user: `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
    home: path.join(scratch, "home"),
    claudeConfigDir: path.join(scratch, "logins", "claude"),
    codexHome: path.join(scratch, "logins", "codex"),
    loopbackHost: null,
  };
  return { target, project, scratch };
});

const execProcessCount = (target: ContainerExecTarget, execId: string) =>
  run([
    "exec",
    "--user",
    target.user,
    target.containerName,
    "sh",
    "-c",
    `n=0; for f in /proc/[0-9]*/environ; do tr '\\0' '\\n' < "$f" 2>/dev/null | grep -qx "T3CODE_EXEC_ID=${execId}" && n=$((n+1)); done; echo $n`,
  ]).pipe(Effect.map((stdout) => Number(stdout.trim())));

describe.runIf(enabled)("terminals inside a real container", () => {
  it.layer(services, { excludeTestServices: true })("docker", (it) => {
    it.effect.each(images)("%s: runs, resizes and ends its shell inside the container", (image) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { target, project, scratch } = yield* startContainer(image);
        const containers = ProjectContainers.ProjectContainers.of({
          ...(yield* ProjectContainers.ProjectContainers.pipe(
            Effect.provide(ProjectContainers.layerHostOnly()),
          )),
          ensureForPath: (cwd) =>
            Effect.succeed(
              cwd.startsWith(scratch) ? Option.some(target) : Option.none<ContainerExecTarget>(),
            ),
        });
        // Its own scope, so the test can shut the manager down as the server does.
        const managerScope = yield* Scope.make();
        const manager = yield* makeWithOptions({
          logsDir: path.join(scratch, "logs"),
          ptyAdapter: yield* PtyAdapter.PtyAdapter,
          subprocessPollIntervalMs: 200,
          resolveContainer: containers.ensureForPath,
        }).pipe(Scope.provide(managerScope));

        let output = "";
        let waiting: { pattern: RegExp; done: Deferred.Deferred<string> } | null = null;
        const check = () => {
          const match = waiting?.pattern.exec(output);
          if (waiting && match) {
            // Completing resumes the test at once, which may already wait for the next pattern.
            const { done } = waiting;
            waiting = null;
            Deferred.doneUnsafe(done, Effect.succeed(match[0]));
          }
        };
        // The manager's poll reports a running command as activity, as the client sees it.
        const busy = new Map<string, Deferred.Deferred<void>>();
        const busyTerminal = (terminalId: string) => {
          const done = Deferred.makeUnsafe<void>();
          busy.set(terminalId, done);
          return Deferred.await(done);
        };
        yield* manager.subscribe((event) =>
          Effect.sync(() => {
            if (event.type === "output") {
              output += event.data;
              check();
            }
            if (event.type === "activity" && event.hasRunningSubprocess) {
              const done = busy.get(event.terminalId);
              if (done) Deferred.doneUnsafe(done, Effect.void);
            }
          }),
        );
        const expectOutput = (pattern: RegExp) =>
          Effect.gen(function* () {
            const done = yield* Deferred.make<string>();
            waiting = { pattern, done };
            check();
            return yield* Deferred.await(done).pipe(
              Effect.timeoutOrElse({
                duration: "60 seconds",
                orElse: () => Effect.die(new Error(`no ${pattern} in:\n${output}`)),
              }),
            );
          });
        const terminal = { threadId: "thread-docker", terminalId: "default" };
        const write = (data: string) => manager.write({ ...terminal, data });

        const opened = yield* manager.open({ ...terminal, cwd: project, cols: 100, rows: 30 });
        expect(opened.status).toBe("running");

        yield* write(
          "echo B2-$((40+2)); echo SH-$0; pwd; id -u; uname -s; echo $HOME; echo $T3CODE_THREAD_ID\r",
        );
        const answer = yield* expectOutput(/B2-42[\s\S]*thread-docker/);
        // A login shell: bash where the image has it, sh otherwise.
        expect(answer).toContain(image.startsWith("alpine") ? "SH-sh" : "SH-bash");
        expect(answer).toContain(project);
        expect(answer).toContain("Linux");
        expect(answer).toContain(String(process.getuid?.()));
        expect(answer).toContain(target.home);

        yield* manager.resize({ ...terminal, cols: 132, rows: 41 });
        // The Docker CLI passes SIGWINCH on to the daemon asynchronously.
        let size = "";
        for (let attempt = 0; attempt < 20 && size !== "SIZE-41 132-END"; attempt += 1) {
          yield* write(`echo SIZE-$(stty size)-${attempt}-END\r`);
          size = (yield* expectOutput(new RegExp(`SIZE-\\d+ \\d+-${attempt}-END`))).replace(
            `-${attempt}-`,
            "-",
          );
        }
        expect(size).toBe("SIZE-41 132-END");

        // The exec id is what the kill helper finds; read it from the shell itself.
        yield* write("echo ID-$T3CODE_EXEC_ID-END\r");
        const execId = (yield* expectOutput(/ID-t3-terminal-[0-9a-f-]+-END/)).slice(3, -4);

        // Observed inside the container: the shell's child is a running command.
        const firstBusy = busyTerminal(terminal.terminalId);
        yield* write("sleep 1000\r");
        yield* firstBusy;
        expect(yield* manager.hasActiveSubprocess({ threadId: terminal.threadId })).toBe(true);
        expect(yield* execProcessCount(target, execId)).toBeGreaterThanOrEqual(2);

        yield* manager.close(terminal);

        // Shutting the server down ends what its terminals left running inside, too.
        const second = { threadId: "thread-docker", terminalId: "second" };
        output = "";
        const secondBusy = busyTerminal(second.terminalId);
        yield* manager.open({ ...second, cwd: project });
        yield* manager.write({
          ...second,
          data: "echo ID-$T3CODE_EXEC_ID-END; sleep 2000 & sleep 3000\r",
        });
        const secondExecId = (yield* expectOutput(/ID-t3-terminal-[0-9a-f-]+-END/)).slice(3, -4);
        yield* secondBusy;
        expect(yield* execProcessCount(target, secondExecId)).toBeGreaterThanOrEqual(2);
        // Shutdown waits for the closed terminal's ending too, which the close only started.
        yield* Scope.close(managerScope, Exit.void);
        expect(yield* execProcessCount(target, execId)).toBe(0);
        expect(yield* execProcessCount(target, secondExecId)).toBe(0);
      }).pipe(Effect.scoped),
    );
  });
});
