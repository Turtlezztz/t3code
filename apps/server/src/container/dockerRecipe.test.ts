import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { describe, expect, it } from "vite-plus/test";

import {
  CLAUDE_CODE_VERSION,
  containerConfigHash,
  containerName,
  containerRunArgs,
  distroArchitectures,
  dockerfile,
  extraMountFolders,
  imageBuild,
  projectFolderName,
  sharedFolderProblem,
  stateMarker,
  type ContainerRunSpec,
} from "./dockerRecipe.ts";

const spec: ContainerRunSpec = {
  name: "t3code-p-1",
  image: "t3code-project:ubuntu-arm64-abc",
  platform: "linux/arm64",
  projectId: "p-1",
  stateMarker: "marker",
  user: "501:20",
  mounts: [
    { path: "/Users/me/project", readOnly: false },
    { path: "/Users/me/.t3/userdata/attachments", readOnly: true },
  ],
  bridge: { publishedPorts: [3000, 5173] },
};

describe("dockerfile", () => {
  it.each(["ubuntu", "debian", "fedora", "archlinux", "alpine"] as const)(
    "%s pins Claude Code, ships the kill helper and adds the host user",
    (distro) => {
      const text = dockerfile(distro);
      expect(text).toContain(`@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}`);
      expect(text).toContain("@openai/codex@latest");
      expect(text).toContain("COPY t3-kill /usr/local/bin/t3-kill");
      expect(text).toContain("git config --system --add safe.directory '*'");
      expect(text).toContain("sh /tmp/create-user.sh");
      expect(text).toMatch(/gh|github-cli/);
    },
  );

  it("offers Arch Linux for amd64 only", () => {
    expect(distroArchitectures("archlinux")).toEqual(["amd64"]);
    expect(distroArchitectures("ubuntu")).toEqual(["amd64", "arm64"]);
  });
});

describe("imageBuild", () => {
  it("tags by distro, architecture and a hash of the recipe and user", () => {
    const build = imageBuild({ distro: "ubuntu", architecture: "arm64", uid: 501, gid: 20 });
    expect(build.tag).toMatch(/^t3code-project:ubuntu-arm64-[0-9a-f]{12}$/);
    expect(build.platform).toBe("linux/arm64");
    expect(build.buildArgs).toEqual({ T3_UID: "501", T3_GID: "20" });
    expect(Object.keys(build.context).toSorted()).toEqual([
      "Dockerfile",
      "create-user.sh",
      "t3-kill",
    ]);
    expect(imageBuild({ distro: "ubuntu", architecture: "arm64", uid: 501, gid: 20 }).tag).toBe(
      build.tag,
    );
    expect(
      imageBuild({ distro: "ubuntu", architecture: "arm64", uid: 1000, gid: 20 }).tag,
    ).not.toBe(build.tag);
    expect(
      imageBuild({ distro: "ubuntu", architecture: "arm64", uid: 501, gid: 20 }, "other").tag,
    ).toBe(build.tag.replace("t3code-project", "other"));
  });
});

describe("names", () => {
  it("names a container after its project and install, within Docker's alphabet", () => {
    const name = containerName("Project 1/Ä", "/state");
    expect(name).toMatch(/^t3code-project-1-[0-9a-f]{10}$/);
    expect(containerName("Project 1/Ä", "/state")).toBe(name);
    expect(containerName("Project 1/Ä", "/other-state")).not.toBe(name);
    expect(containerName("---", "/state")).toMatch(/^t3code-[0-9a-f]{10}$/);
    expect(stateMarker("/state")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("keeps a safe project id as a folder name and hashes anything else", () => {
    expect(projectFolderName("abc-123")).toBe("abc-123");
    expect(projectFolderName("../x")).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("containerRunArgs", () => {
  it("mounts at the same path, publishes on loopback and labels the container", () => {
    const args = containerRunArgs(spec);
    expect(args.slice(0, 3)).toEqual(["run", "-d", "--init"]);
    expect(args).toContain("type=bind,source=/Users/me/project,target=/Users/me/project");
    expect(args).toContain(
      "type=bind,source=/Users/me/.t3/userdata/attachments,target=/Users/me/.t3/userdata/attachments,readonly",
    );
    expect(args).toContain("127.0.0.1:3000:3000");
    expect(args).toContain("host.docker.internal:host-gateway");
    expect(args).toContain("t3code.project=p-1");
    expect(args).toContain("t3code.state=marker");
    expect(args).toContain(`t3code.config=${containerConfigHash(spec)}`);
    expect(args.slice(-3)).toEqual([spec.image, "sleep", "infinity"]);
  });

  it("never pulls and adds no capability", () => {
    const args = containerRunArgs(spec);
    expect(args.join(" ")).toContain("--pull never");
    expect(args).not.toContain("--cap-add");
    expect(args).not.toContain("--privileged");
  });

  it("shares the host's network on Linux", () => {
    const args = containerRunArgs({ ...spec, bridge: null });
    expect(args).toContain("host");
    expect(args).not.toContain("--publish");
  });

  it("quotes a mount path holding a comma", () => {
    const args = containerRunArgs({ ...spec, mounts: [{ path: "/a,b", readOnly: false }] });
    expect(args).toContain('type=bind,"source=/a,b","target=/a,b"');
  });

  it("changes the config hash only when the container would differ", () => {
    const hash = containerConfigHash(spec);
    expect(containerConfigHash({ ...spec, mounts: [...spec.mounts].reverse() })).toBe(hash);
    expect(containerConfigHash({ ...spec, bridge: { publishedPorts: [5173, 3000] } })).toBe(hash);
    expect(containerConfigHash({ ...spec, bridge: { publishedPorts: [3000] } })).not.toBe(hash);
    expect(containerConfigHash({ ...spec, image: "t3code-project:ubuntu-arm64-def" })).not.toBe(
      hash,
    );
  });
});

describe("shared folders", () => {
  const guarded = { home: "/Users/me", dataDirs: ["/Users/me/.t3", "/srv/t3-state"] };

  effectIt.effect("refuses the disk, the home folder, its ancestors and T3 Code's data", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      expect(sharedFolderProblem(path, "/", guarded)).toBe("root");
      expect(sharedFolderProblem(path, "/Users", guarded)).toBe("home");
      expect(sharedFolderProblem(path, "/Users/me", guarded)).toBe("home");
      expect(sharedFolderProblem(path, "/Users/me/.t3", guarded)).toBe("data");
      expect(sharedFolderProblem(path, "/Users/me/code/other", guarded)).toBeNull();
      expect(sharedFolderProblem(path, "/Users/me/.t3/userdata/x", guarded)).toBeNull();
      expect(sharedFolderProblem(path, "/srv", guarded)).toBe("data");
      expect(sharedFolderProblem(path, "/srv/t3-state", guarded)).toBe("data");
    }).pipe(Effect.provide(Path.layer)),
  );

  effectIt.effect("mounts only what no other mount holds, once", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      expect(
        extraMountFolders(
          path,
          [
            "/Users/me/project/api",
            "/Users/me/other",
            "/Users/me/other/nested",
            "/Users/me/other/",
            "/Users/me/lib",
          ],
          ["/Users/me/project", "/Users/me/.t3/worktrees"],
        ),
      ).toEqual(["/Users/me/lib", "/Users/me/other"]);
    }).pipe(Effect.provide(Path.layer)),
  );
});
