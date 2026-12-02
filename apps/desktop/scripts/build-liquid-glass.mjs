import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line t3code/no-global-process-runtime -- The Swift compiler targets the actual host; this script has no Effect runtime.
const hostArch = process.arch;
// oxlint-disable-next-line t3code/no-global-process-runtime -- Liquid Glass exists only in the macOS SDK.
const hostPlatform = process.platform;

const { values } = NodeUtil.parseArgs({
  options: { output: { type: "string" }, arch: { type: "string", default: hostArch } },
});

// Optional everywhere: without the library the status overlay keeps its vibrancy look.
if (hostPlatform === "darwin") {
  const targets = { arm64: ["arm64"], x64: ["x86_64"], universal: ["arm64", "x86_64"] }[
    values.arch
  ];
  if (targets === undefined) throw new Error(`Unsupported macOS architecture: ${values.arch}`);
  const root = NodeURL.fileURLToPath(new URL("../../../native/liquid-glass/", import.meta.url));
  const source = NodePath.resolve(root, "LiquidGlass.swift");
  const output =
    values.output ?? NodePath.resolve(root, "build", values.arch, "libt3-liquid-glass.dylib");
  let current = false;
  try {
    current =
      NodeFS.statSync(output).mtimeMs >=
      Math.max(
        NodeFS.statSync(source).mtimeMs,
        NodeFS.statSync(NodeURL.fileURLToPath(import.meta.url)).mtimeMs,
      );
  } catch {}
  if (!current) {
    NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
    const temporary = `${output}.${process.pid}.tmp`;
    const slices = targets.map((target) => `${temporary}.${target}`);
    try {
      targets.forEach((target, index) =>
        NodeChildProcess.execFileSync(
          "xcrun",
          [
            "swiftc",
            "-O",
            "-swift-version",
            "5",
            "-emit-library",
            "-module-name",
            "T3LiquidGlass",
            "-Xlinker",
            "-install_name",
            "-Xlinker",
            "@rpath/libt3-liquid-glass.dylib",
            // Loads on older macOS too; the glass class is weak-linked and checked at runtime.
            "-target",
            `${target}-apple-macos12.0`,
            source,
            "-o",
            slices[index],
          ],
          { stdio: "inherit" },
        ),
      );
      NodeChildProcess.execFileSync("xcrun", ["lipo", "-create", ...slices, "-output", temporary], {
        stdio: "inherit",
      });
      NodeFS.renameSync(temporary, output);
    } catch {
      console.warn(
        "Skipping the Liquid Glass library (needs Xcode 26 or later); the status overlay uses vibrancy instead.",
      );
    } finally {
      for (const file of [temporary, ...slices]) NodeFS.rmSync(file, { force: true });
    }
  }
}
