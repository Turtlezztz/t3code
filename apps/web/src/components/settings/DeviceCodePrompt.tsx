import { msg, T, useGT, Var } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";

/** The device code, one cell per character, as GitHub prints it. */
function DeviceCode(props: { readonly code: string }) {
  return (
    <div className="flex items-center gap-1 font-mono text-lg font-medium">
      <span className="sr-only">{props.code}</span>
      {Array.from(props.code, (char, index) =>
        char === "-" ? (
          <span key={index} aria-hidden className="px-0.5 text-muted-foreground">
            –
          </span>
        ) : (
          <span
            key={index}
            aria-hidden
            className="grid h-10 w-8 place-items-center rounded-md border border-border bg-background shadow-xs"
          >
            {char}
          </span>
        ),
      )}
    </div>
  );
}

/** A GitHub device sign-in waiting for approval: the code, copy, open GitHub, and expiry. */
export function DeviceCodePrompt(props: {
  readonly userCode: string;
  readonly verificationUri: string;
  /** Epoch milliseconds or an ISO date. */
  readonly expiresAt: number | string;
  readonly className?: string;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "sign-in code",
      unavailableMessage: msg("Clipboard API is unavailable while copying sign-in code."),
      failureMessage: msg("Failed to copy sign-in code to the clipboard."),
    },
  });
  const expiryTime = formatShortTimestamp(new Date(props.expiresAt).toISOString(), timestampFormat);
  return (
    <div
      className={cn(
        "grid gap-4 border-t border-border bg-muted/40 px-3 py-4 sm:grid-cols-[auto_1fr] sm:items-center sm:gap-6",
        props.className,
      )}
    >
      <div className="flex items-center gap-2">
        <DeviceCode code={props.userCode} />
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Copy code`}
          onClick={() => copyToClipboard(props.userCode, undefined)}
        >
          {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
        </Button>
      </div>
      <div className="grid gap-2 sm:justify-items-end">
        <Button
          size="sm"
          render={<a href={props.verificationUri} target="_blank" rel="noreferrer noopener" />}
          onClick={() => copyToClipboard(props.userCode, undefined)}
        >
          <T>Copy code & open GitHub</T>
          <ExternalLinkIcon aria-hidden className="size-3.5" />
        </Button>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden className="size-1.5 rounded-full bg-warning" />
          <T>
            Waiting for approval · code expires at <Var>{expiryTime}</Var>
          </T>
        </p>
      </div>
    </div>
  );
}
