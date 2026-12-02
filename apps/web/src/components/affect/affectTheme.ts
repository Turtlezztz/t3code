/**
 * Maps affectUI's `--aui-*` variables to this app's theme tokens. Put it on an ancestor of any
 * component under `components/affect`; without it they fall back to affectUI's own palette,
 * which ignores the user's theme.
 */
export const AFFECT_THEME_CLASS = [
  "[--aui-ink:var(--foreground)]",
  "[--aui-muted:var(--muted-foreground)]",
  "[--aui-surface:var(--card)]",
  "[--aui-subtle:var(--accent)]",
  "[--aui-tile:var(--muted)]",
  "[--aui-code:var(--muted)]",
  "[--aui-track:var(--accent)]",
  "[--aui-border:var(--border)]",
  "[--aui-border-strong:color-mix(in_srgb,var(--muted-foreground)_55%,transparent)]",
  "[--aui-shadow-card:inset_0_0_0_1px_var(--border)]",
  "[--aui-primary:var(--primary)]",
  "[--aui-focus:var(--ring)]",
  "[--aui-danger:var(--error-foreground)]",
  "[--aui-red:var(--error)]",
  "[--aui-danger-soft:var(--error-surface)]",
  "[--aui-warning:var(--warning-foreground)]",
  "[--aui-orange:var(--warning-foreground)]",
  "[--aui-warning-soft:var(--warning-surface)]",
  "[--aui-success:var(--success-foreground)]",
  "[--aui-teal:var(--success-foreground)]",
  "[--aui-success-soft:color-mix(in_srgb,var(--success)_14%,transparent)]",
  "[--aui-info:var(--info-foreground)]",
  "[--aui-info-soft:color-mix(in_srgb,var(--info)_14%,transparent)]",
  "[--aui-font:inherit]",
  "[--aui-font-mono:var(--font-mono)]",
].join(" ");
