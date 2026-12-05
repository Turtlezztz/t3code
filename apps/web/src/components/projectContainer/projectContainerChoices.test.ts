import { PROJECT_CONTAINER_PUBLISHED_PORTS_MAX } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  selectableProjectContainerDistros,
  withSupportedArchitecture,
} from "./projectContainerDistros";
import { parsePublishedPorts, publishedPortsProblemMessage } from "./publishedPorts";

describe("parsePublishedPorts", () => {
  it("reads ports separated by commas or spaces", () => {
    expect(parsePublishedPorts(" 3000, 5173  8080,")).toEqual({
      ok: true,
      ports: [3000, 5173, 8080],
    });
    expect(parsePublishedPorts("")).toEqual({ ok: true, ports: [] });
  });

  it.each([
    ["3000, web", "invalid", "web"],
    ["80.5", "invalid", "80.5"],
    ["0", "range", "0"],
    ["65536", "range", "65536"],
    ["3000 3000", "duplicate", "3000"],
  ] as const)("%j is %s", (text, problem, value) => {
    expect(parsePublishedPorts(text)).toEqual({ ok: false, problem, value });
  });

  it("caps the list as the contract does", () => {
    const ports = Array.from(
      { length: PROJECT_CONTAINER_PUBLISHED_PORTS_MAX + 1 },
      (_, i) => 3000 + i,
    );
    const parsed = parsePublishedPorts(ports.join(","));
    expect(parsed).toEqual({ ok: false, problem: "too-many", value: null });
    if (!parsed.ok) {
      expect(publishedPortsProblemMessage(parsed)).toBe(
        `Publish at most ${PROJECT_CONTAINER_PUBLISHED_PORTS_MAX} ports.`,
      );
    }
  });
});

describe("selectableProjectContainerDistros", () => {
  it("offers Ubuntu alone unless experimental distros are on", () => {
    expect(selectableProjectContainerDistros(false)).toEqual(["ubuntu"]);
    expect(selectableProjectContainerDistros(true)).toEqual([
      "ubuntu",
      "debian",
      "fedora",
      "archlinux",
      "alpine",
    ]);
    // A project already on another distro still shows it.
    expect(selectableProjectContainerDistros(false, "alpine")).toEqual(["ubuntu", "alpine"]);
  });
});

describe("withSupportedArchitecture", () => {
  it("moves Arch Linux off arm64, including native on an arm64 host", () => {
    expect(
      withSupportedArchitecture({ distro: "archlinux", architecture: "native" }, "arm64"),
    ).toEqual({ distro: "archlinux", architecture: "amd64" });
    expect(
      withSupportedArchitecture({ distro: "archlinux", architecture: "arm64" }, "amd64"),
    ).toEqual({ distro: "archlinux", architecture: "amd64" });
    expect(
      withSupportedArchitecture({ distro: "archlinux", architecture: "native" }, "amd64"),
    ).toEqual({ distro: "archlinux", architecture: "native" });
    expect(withSupportedArchitecture({ distro: "ubuntu", architecture: "arm64" }, "amd64")).toEqual(
      { distro: "ubuntu", architecture: "arm64" },
    );
  });
});
