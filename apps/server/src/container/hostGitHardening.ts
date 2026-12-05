/**
 * Host Git in a Docker project's folders: a container process can write the repositories'
 * config, so the server overrides every key it knows starts a command there. Pure; the two Git
 * spawn points read the config and apply these.
 */

/** Set on every host Git call there, the config read included. */
export const HOST_GIT_FIXED_CONFIG: ReadonlyArray<readonly [string, string]> = [
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
  ["core.gitProxy", ""],
  ["core.alternateRefsCommand", ""],
  // Ignored where `--no-ext-diff` is passed, which the diff commands get below.
  ["diff.external", ""],
  ["protocol.ext.allow", "never"],
];

const READ_PATTERN = [
  "hook\\..+\\.(command|event)",
  "remote\\..+\\.(uploadpack|receivepack)",
  "submodule\\..+\\.update",
  "credential\\.(.+\\.)?helper",
  "gpg\\.((openpgp|x509|ssh)\\.)?program",
  "gpg\\.ssh\\.defaultkeycommand",
  "core\\.(sshcommand|askpass|editor)",
  "sequence\\.editor",
].join("|");

/** Lists, with where each comes from, the keys whose values decide the overrides. */
export const HOST_GIT_CONFIG_READ_ARGS: ReadonlyArray<string> = [
  "config",
  "--null",
  "--show-scope",
  "--get-regexp",
  `^(${READ_PATTERN})$`,
];

export interface ScopedConfigEntry {
  readonly scope: string;
  /** Section and name lowercase, the subsection as written. */
  readonly key: string;
  readonly value: string | null;
}

/** Parses `git config --null --show-scope --get-regexp`: `scope\0key\nvalue\0` per entry. */
export const parseScopedConfig = (stdout: string): ReadonlyArray<ScopedConfigEntry> => {
  const fields = stdout.split("\0");
  const entries: Array<ScopedConfigEntry> = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const scope = fields[index]!;
    const record = fields[index + 1]!;
    const newline = record.indexOf("\n");
    entries.push({
      scope,
      key: newline === -1 ? record : record.slice(0, newline),
      value: newline === -1 ? null : record.slice(newline + 1),
    });
  }
  return entries;
};

// What a repository's own files (and what they include) say; the rest is the host user's.
const UNTRUSTED_SCOPES = new Set(["local", "worktree", "submodule"]);
const trusted = (entry: ScopedConfigEntry) => !UNTRUSTED_SCOPES.has(entry.scope);

const lastTrusted = (entries: ReadonlyArray<ScopedConfigEntry>, keys: ReadonlyArray<string>) =>
  entries.findLast((entry) => trusted(entry) && entry.value !== null && keys.includes(entry.key))
    ?.value ?? null;

/**
 * The overrides after the fixed ones. Fixed-name keys are pinned to the host user's own value
 * (system or global config, or the server's environment) or a harmless default, so a repository
 * cannot change them. Keys with a name in them can only be overridden once seen.
 */
export const hostGitConfigOverrides = (
  entries: ReadonlyArray<ScopedConfigEntry>,
): ReadonlyArray<readonly [string, string]> => {
  const overrides: Array<readonly [string, string]> = [];
  const editor = lastTrusted(entries, ["core.editor"]) ?? ":";
  overrides.push(
    ["core.sshCommand", lastTrusted(entries, ["core.sshcommand"]) ?? "ssh"],
    ["core.askPass", lastTrusted(entries, ["core.askpass"]) ?? ""],
    ["core.editor", editor],
    ["sequence.editor", lastTrusted(entries, ["sequence.editor"]) ?? editor],
    // `gpg.program` and `gpg.openpgp.program` set one value: the last one read wins.
    ["gpg.openpgp.program", lastTrusted(entries, ["gpg.program", "gpg.openpgp.program"]) ?? "gpg"],
    ["gpg.x509.program", lastTrusted(entries, ["gpg.x509.program"]) ?? "gpgsm"],
    ["gpg.ssh.program", lastTrusted(entries, ["gpg.ssh.program"]) ?? "ssh-keygen"],
    ["gpg.ssh.defaultKeyCommand", lastTrusted(entries, ["gpg.ssh.defaultkeycommand"]) ?? ""],
    // An empty helper clears the list; the host user's helpers are added again in order.
    ["credential.helper", ""],
  );
  for (const entry of entries) {
    if (trusted(entry) && entry.value !== null && /^credential\.(.+\.)?helper$/.test(entry.key)) {
      overrides.push([entry.key, entry.value]);
    }
  }
  const named = new Map<string, string>();
  for (const entry of entries) {
    const hook = /^hook\.(.+)\.(command|event)$/.exec(entry.key);
    if (hook !== null) {
      named.set(`hook.${hook[1]}.enabled`, "false");
      continue;
    }
    const remote = /^remote\.(.+)\.(uploadpack|receivepack)$/.exec(entry.key);
    if (remote !== null && !trusted(entry)) {
      named.set(
        entry.key,
        lastTrusted(entries, [entry.key]) ??
          (remote[2] === "uploadpack" ? "git-upload-pack" : "git-receive-pack"),
      );
      continue;
    }
    // `!command` is only read from the repository's own config.
    if (/^submodule\..+\.update$/.test(entry.key) && entry.value?.startsWith("!") === true) {
      named.set(entry.key, "checkout");
    }
  }
  overrides.push(...named);
  return overrides;
};

const DIFF_COMMANDS = new Set(["diff", "log", "show", "whatchanged"]);
// Global options whose value is the next argument.
const OPTIONS_WITH_VALUE = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--exec-path",
]);

/**
 * Inserts `--no-ext-diff --no-textconv` after a diff-producing command, so neither an external
 * diff nor a text conversion driver from the repository's attributes and config runs.
 */
export const hostGitArgs = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  let index = 0;
  while (index < args.length && args[index]!.startsWith("-")) {
    index += OPTIONS_WITH_VALUE.has(args[index]!) ? 2 : 1;
  }
  if (index >= args.length) return args;
  let command = index;
  if (args[index] === "stash" && args[index + 1] === "show") command = index + 1;
  else if (!DIFF_COMMANDS.has(args[index]!)) return args;
  return [
    ...args.slice(0, command + 1),
    "--no-ext-diff",
    "--no-textconv",
    ...args.slice(command + 1),
  ];
};
