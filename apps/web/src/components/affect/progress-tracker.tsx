import type { ReactNode } from "react";

/*
 * Vendored from affectUI (https://www.affectui.com/components/progress-tracker, MIT).
 * Local changes: the tracker is controlled and read-only, because an agent's plan is ticked by
 * the agent and not by the reader. Steps take a `status` instead of toggling, the running step
 * is marked, and a step can show a value on the right. Auto play and the card chrome are gone,
 * and the type scale is the panel's. Colors read the --aui-* variables set by affectTheme.
 *
 * Progress Tracker – a checklist with a progress bar, in a single self-contained file.
 * The styles are injected below, so no extra files are needed.
 */

export type ProgressStep = {
  id: string;
  label: string;
  status: "pending" | "running" | "done";
  /** A short value on the right, e.g. how long the step took */
  meta?: ReactNode;
};

export type ProgressTrackerProps = {
  title: string;
  steps: readonly ProgressStep[];
  /** Text read out for the bar, e.g. "3 of 5 done" */
  progressLabel: string;
  /** Label for the running step's mark, read out before its text */
  runningLabel: string;
  /** Label read out before a finished step's text */
  doneLabel: string;
  className?: string;
};

export function ProgressTracker({
  title,
  steps,
  progressLabel,
  runningLabel,
  doneLabel,
  className,
}: ProgressTrackerProps) {
  const total = steps.length;
  const count = steps.filter((step) => step.status === "done").length;
  const progress = total ? count / total : 0;

  return (
    <div
      className={["ui-progress", className].filter(Boolean).join(" ")}
      data-complete={count === total || undefined}
    >
      {/* React 19 hoists this into <head> once, no matter how many trackers render */}
      <style href="ui-progress-tracker" precedence="default">
        {css}
      </style>

      <div className="ui-progress__head">
        <h3 className="ui-progress__title" dir="auto" title={title}>
          {title}
        </h3>
        <span className="ui-progress__count" aria-hidden="true">
          <span className="ui-progress__digit" key={count}>
            {num.format(count)}
          </span>
          /{num.format(total)}
        </span>
      </div>

      <div
        className="ui-progress__bar"
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={count}
        aria-valuetext={progressLabel}
      >
        <span className="ui-progress__fill" style={{ transform: `scaleX(${progress})` }}>
          {/* A new key replays the shine each time progress grows */}
          <span className="ui-progress__shine" key={count} />
        </span>
      </div>

      <ol className="ui-progress__list">
        {steps.map((step) => (
          <li key={step.id} className="ui-progress__step" data-status={step.status}>
            <span className="ui-progress__check" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M6.5 12.5l3.5 3.5 7.5-8" pathLength={1} />
              </svg>
            </span>
            <span className="ui-progress__label">
              {step.status === "pending" ? null : (
                <span className="ui-progress__sr">
                  {step.status === "running" ? runningLabel : doneLabel}:{" "}
                </span>
              )}
              <span className="ui-progress__text" dir="auto">
                {step.label}
              </span>
            </span>
            {step.meta != null && <span className="ui-progress__meta">{step.meta}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

// 1284 → "1,284"
const num = new Intl.NumberFormat("en");

/* ---------- Styles ---------- */

const css = /* css */ `
/* Colors and motion as variables – override them on .ui-progress (see Theming in the docs) */
.ui-progress {
  --ui-pg-ink: var(--aui-ink, #171717);
  --ui-pg-muted: var(--aui-muted, #a3a3a3);
  --ui-pg-ring: var(--aui-border-strong, #8f8f8f);
  --ui-pg-track: var(--aui-track, #f0f0f0);
  --ui-pg-accent: var(--aui-primary, var(--ui-pg-ink));
  --ui-pg-ease: var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1));

  box-sizing: border-box;
  width: 100%;
  font-family: var(--aui-font, "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  color: var(--ui-pg-ink);
  -webkit-font-smoothing: antialiased;
}
.ui-progress *,
.ui-progress *::before,
.ui-progress *::after {
  box-sizing: border-box;
}

.ui-progress__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.ui-progress__title {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
}
.ui-progress__count {
  font-size: 12px;
  color: var(--ui-pg-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* The number rolls in from below whenever it changes */
.ui-progress__digit {
  display: inline-block;
  animation: ui-progress-roll 560ms var(--ui-pg-ease);
}

.ui-progress__bar {
  position: relative;
  height: 6px;
  margin: 10px 0 8px;
  border-radius: 999px;
  background: var(--ui-pg-track);
  overflow: hidden;
}
.ui-progress__fill {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--ui-pg-ink);
  transform-origin: 0 50%;
  overflow: hidden;
  transition: transform 1100ms var(--ui-pg-ease);
}
.ui-progress__shine {
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent 30%, var(--aui-shine, rgba(255, 255, 255, 0.28)) 50%, transparent 70%) 0 0 / 220% 100%
    no-repeat;
  animation: ui-progress-shine 1400ms ease-out both;
}

.ui-progress__list {
  display: grid;
  /* One column that never grows past the panel, so long labels wrap instead of pushing rows out */
  grid-template-columns: minmax(0, 1fr);
  margin: 0;
  padding: 0;
  list-style: none;
}

.ui-progress__step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 5px 0;
  font-size: 13px;
  line-height: 18px;
}

/* Check: the ring fills and pops, then the tick draws itself */
.ui-progress__check {
  position: relative;
  flex: none;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  margin-top: 1px;
  border: 1.5px solid var(--ui-pg-ring);
  border-radius: 50%;
  background: transparent;
  transition:
    background-color 220ms var(--ui-pg-ease),
    border-color 220ms var(--ui-pg-ease);
}
.ui-progress__check svg {
  width: 11px;
  height: 11px;
  fill: none;
  stroke: var(--aui-surface, #ffffff);
  stroke-width: 2.6;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 1;
  stroke-dashoffset: 1;
  transition: stroke-dashoffset 120ms ease-in;
}
.ui-progress__step[data-status="done"] .ui-progress__check {
  background: var(--ui-pg-ink);
  border-color: var(--ui-pg-ink);
  animation: ui-progress-pop 560ms var(--ui-pg-ease);
}
.ui-progress__step[data-status="done"] .ui-progress__check svg {
  stroke-dashoffset: 0;
  transition: stroke-dashoffset 420ms var(--ui-pg-ease) 160ms;
}
/* Running: the ring takes the accent and holds a dot. It stays still, so it costs no repaints. */
.ui-progress__step[data-status="running"] .ui-progress__check {
  border-color: var(--ui-pg-accent);
}
.ui-progress__step[data-status="running"] .ui-progress__check::after {
  content: "";
  position: absolute;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ui-pg-accent);
}

/* Label: grays out while a line strikes through it, line by line */
.ui-progress__label {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--ui-pg-muted);
  transition: color 300ms ease;
}
.ui-progress__step[data-status="running"] .ui-progress__label {
  color: var(--ui-pg-ink);
  font-weight: 500;
}
.ui-progress__text {
  background: linear-gradient(currentColor, currentColor) 0 58% / 0% 1px no-repeat;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
  transition: background-size 380ms var(--ui-pg-ease);
}
.ui-progress__step[data-status="done"] .ui-progress__text {
  background-size: 100% 1px;
  transition: background-size 620ms var(--ui-pg-ease) 220ms;
}
.ui-progress__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.ui-progress__meta {
  flex: none;
  color: var(--ui-pg-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

@keyframes ui-progress-pop {
  0% { transform: scale(0.9); }
  60% { transform: scale(1.06); }
  100% { transform: scale(1); }
}
@keyframes ui-progress-roll {
  from { opacity: 0; transform: translateY(60%); }
  to { opacity: 1; transform: none; }
}
@keyframes ui-progress-shine {
  from { background-position: 120% 0; opacity: 1; }
  to { background-position: -20% 0; opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .ui-progress,
  .ui-progress *,
  .ui-progress *::before,
  .ui-progress *::after {
    animation: none !important;
    transition-duration: 1ms !important;
    transition-delay: 0ms !important;
  }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-progress {
  --ui-pg-ink: var(--aui-ink, #ededed);
  --ui-pg-muted: var(--aui-muted, #8f8f8f);
  --ui-pg-ring: var(--aui-border-strong, #6b6b70);
  --ui-pg-track: var(--aui-track, rgba(255, 255, 255, 0.1));
}
/* The filled check is light in dark mode, so the tick turns dark */
:where(.dark, [data-theme="dark"]) .ui-progress__check svg { stroke: var(--aui-surface, #121213); }
`;
