import type { EnvironmentId, RunId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { part, plural, useGT, useMessages } from "gt-react";
import { TerminalIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../affect/badge";
import { ToolCallCard, ToolCallGroup, type ToolCallStatus } from "../affect/tool-call-card";
import { CommandOutputPanel, useCommandOutputStreaming } from "../chat/CommandOutputPanel";
import { normalizeCommand, type ActivityCommand } from "./activity.logic";
import { ActivityEmpty, ActivitySection } from "./ActivitySection";

/** Cards kept open to view at once; a long turn folds its older commands into the group below. */
const MAX_SHOWN = 25;
const MAX_EARLIER = 50;

const isLive = (command: ActivityCommand) =>
  command.phase === "running" || command.phase === "waiting";

function cardStatus(command: ActivityCommand): ToolCallStatus {
  if (isLive(command)) return "running";
  return command.phase === "done" ? "success" : "error";
}

/**
 * One command. `status`, `duration` and `icon` are props, not derived here, because
 * `ToolCallGroup` reads them off its children to write its summary line.
 */
function ActivityCommandCard({
  command,
  environmentId,
  streamsOutput,
  status,
  duration,
  icon,
}: {
  readonly command: ActivityCommand;
  readonly environmentId: EnvironmentId;
  readonly streamsOutput: boolean;
  readonly status: ToolCallStatus;
  readonly duration: number | undefined;
  readonly icon: React.ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const line = normalizeCommand(command.command);
  const { estimate } = command;
  const estimateNote = !isLive(command)
    ? null
    : estimate === null
      ? gt`No estimate yet: this command has not finished in this project before.`
      : estimate.basis === "exact"
        ? gt`Expected about ${{ duration: formatDuration(estimate.ms, m) }}, from ${plural(
            { count: estimate.samples },
            {
              "=1": "the last time this command ran",
              other: part`the last ${{ count: estimate.samples }} times this command ran`,
            },
          )}.`
        : gt`Expected about ${{ duration: formatDuration(estimate.ms, m) }}, from ${{ count: estimate.samples }} earlier runs of ${{ program: command.label }}.`;
  const error =
    command.phase === "stopped"
      ? gt`Stopped before it finished.`
      : command.exitCode !== null && command.exitCode !== 0
        ? gt`Exited with code ${{ code: command.exitCode }}.`
        : gt`The command failed.`;
  // A running command has no final output yet, and a long one arrives without it.
  const streams = streamsOutput && (isLive(command) || command.output === null);
  return (
    <ToolCallCard
      name={command.label}
      summary={
        command.phase === "waiting" ? (
          gt({ context: "command that has not started" })`Waiting to start`
        ) : line === command.label ? undefined : (
          // The name already shows the program, so the rest of the line is enough beside it.
          <span className="font-mono text-xs">
            {line.startsWith(`${command.label} `) ? line.slice(command.label.length + 1) : line}
          </span>
        )
      }
      icon={icon}
      status={status}
      error={error}
      startedAt={command.startedAtMs ?? undefined}
      duration={duration}
      expectedDuration={command.phase === "running" ? estimate?.ms : undefined}
      open={open}
      onOpenChange={setOpen}
      argsLabel={gt({ context: "heading above a shell command" })`Command`}
      resultLabel={gt({ context: "heading above a command's output" })`Output`}
      // Closed cards skip their code blocks: each one measures itself with a ResizeObserver.
      args={open ? command.command : undefined}
      result={open && !streams && command.output !== null ? command.output : undefined}
    >
      {open && (estimateNote !== null || streams) ? (
        <>
          {estimateNote === null ? null : (
            <p className="font-sans text-xs text-muted-foreground text-pretty">{estimateNote}</p>
          )}
          {streams ? (
            <div className="break-words whitespace-pre-wrap">
              <CommandOutputPanel
                environmentId={environmentId}
                threadId={command.threadId}
                itemId={command.id}
              />
            </div>
          ) : null}
        </>
      ) : null}
    </ToolCallCard>
  );
}

/** The commands the agent ran: this turn's as cards, newest first, older ones folded below. */
export function ActivityCommands({
  environmentId,
  commands,
  latestRunId,
}: {
  readonly environmentId: EnvironmentId;
  readonly commands: ReadonlyArray<ActivityCommand>;
  readonly latestRunId: RunId | null;
}) {
  const gt = useGT();
  const streamsOutput = useCommandOutputStreaming(environmentId);
  const title = gt({ context: "shell commands the agent ran" })`Commands`;
  if (commands.length === 0) {
    return (
      <ActivitySection title={title}>
        <ActivityEmpty>
          {gt`No commands yet. Shell commands the agent runs show here with their status, how long they took, and how long a running one is expected to take.`}
        </ActivityEmpty>
      </ActivitySection>
    );
  }
  const inTurn = commands.filter(
    (command) => isLive(command) || (latestRunId !== null && command.runId === latestRunId),
  );
  const shown = inTurn.slice(-MAX_SHOWN).toReversed();
  const shownIds = new Set<string>(shown.map((command) => command.id));
  const older = commands.filter((command) => !shownIds.has(command.id));
  const earlier = older.slice(-MAX_EARLIER).toReversed();
  const running = commands.filter((command) => command.phase === "running").length;
  const card = (command: ActivityCommand) => (
    <ActivityCommandCard
      key={command.id}
      command={command}
      environmentId={environmentId}
      streamsOutput={streamsOutput}
      status={cardStatus(command)}
      duration={command.durationMs ?? undefined}
      icon={<TerminalIcon />}
    />
  );
  return (
    <ActivitySection
      title={title}
      aside={
        running > 0 ? (
          <Badge tone="info" dot live>
            {gt`${{ count: running }} running`}
          </Badge>
        ) : (
          <Badge>
            {gt`${plural(
              { count: commands.length },
              {
                one: part`${{ count: commands.length }} command`,
                other: part`${{ count: commands.length }} commands`,
              },
            )}`}
          </Badge>
        )
      }
    >
      <div className="flex flex-col gap-2">
        {shown.length === 0 ? (
          <ActivityEmpty>{gt`No commands in this turn yet.`}</ActivityEmpty>
        ) : (
          shown.map(card)
        )}
        {earlier.length === 0 ? null : (
          <ToolCallGroup
            label={
              older.length > earlier.length
                ? gt`Earlier: last ${{ shown: earlier.length }} of ${{ total: older.length }} commands`
                : gt`Earlier: ${plural(
                    { count: earlier.length },
                    {
                      one: part`${{ count: earlier.length }} command`,
                      other: part`${{ count: earlier.length }} commands`,
                    },
                  )}`
            }
          >
            {earlier.map(card)}
          </ToolCallGroup>
        )}
      </div>
    </ActivitySection>
  );
}
