import { PROJECT_CONTAINER_PUBLISHED_PORTS_MAX } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

export type PublishedPortsParse =
  | { readonly ok: true; readonly ports: ReadonlyArray<number> }
  | {
      readonly ok: false;
      readonly problem: "invalid" | "range" | "duplicate";
      readonly value: string;
    }
  | { readonly ok: false; readonly problem: "too-many"; readonly value: null };

/** Ports separated by commas or spaces, checked as the contract checks them. */
export function parsePublishedPorts(text: string): PublishedPortsParse {
  const ports: number[] = [];
  for (const value of text.split(/[\s,]+/).filter((part) => part !== "")) {
    if (!/^\d+$/.test(value)) return { ok: false, problem: "invalid", value };
    const port = Number(value);
    if (port < 1 || port > 65535) return { ok: false, problem: "range", value };
    if (ports.includes(port)) return { ok: false, problem: "duplicate", value };
    ports.push(port);
  }
  if (ports.length > PROJECT_CONTAINER_PUBLISHED_PORTS_MAX) {
    return { ok: false, problem: "too-many", value: null };
  }
  return { ok: true, ports };
}

export function formatPublishedPorts(ports: ReadonlyArray<number> | undefined): string {
  return (ports ?? []).join(", ");
}

export function samePublishedPorts(
  a: ReadonlyArray<number> | undefined,
  b: ReadonlyArray<number> | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((port, index) => port === right[index]);
}

export function publishedPortsProblemMessage(
  parse: Extract<PublishedPortsParse, { ok: false }>,
  resolve: MessageResolver = m,
): string {
  switch (parse.problem) {
    case "invalid":
      return resolve(msg`${{ value: parse.value }} is not a port number.`);
    case "range":
      return resolve(msg`${{ value: parse.value }} is outside 1–65535.`);
    case "duplicate":
      return resolve(msg`${{ value: parse.value }} is listed twice.`);
    case "too-many":
      return resolve(msg`Publish at most ${{ max: PROJECT_CONTAINER_PUBLISHED_PORTS_MAX }} ports.`);
  }
}
