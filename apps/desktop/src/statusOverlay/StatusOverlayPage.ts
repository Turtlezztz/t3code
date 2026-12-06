/**
 * The status overlay's page: an inline document with no app code, fed snapshots
 * through `window.statusOverlay` (see status-overlay-preload.ts). The native
 * window supplies the blur; this page adds the glass rim, tint and highlight.
 */

export interface StatusOverlayPageCopy {
  readonly noChats: string;
  readonly needsApproval: string;
  readonly needsAnswer: string;
  readonly working: string;
  readonly waiting: string;
  readonly failed: string;
  readonly limited: string;
  readonly done: string;
  readonly allow: string;
  readonly deny: string;
  readonly open: string;
  readonly chats: string;
  readonly limits: string;
  readonly session: string;
  readonly weekly: string;
  readonly left: string;
  readonly resets: string;
  readonly hide: string;
  readonly more: string;
  readonly needYou: string;
}

const STYLE = String.raw`
:root {
  color-scheme: light dark;
  --fg: rgba(18, 18, 22, 0.92);
  --fg-dim: rgba(18, 18, 22, 0.56);
  --fg-faint: rgba(18, 18, 22, 0.34);
  --tint-top: rgba(255, 255, 255, 0.55);
  --tint-bottom: rgba(255, 255, 255, 0.22);
  --rim: rgba(255, 255, 255, 0.85);
  --rim-low: rgba(255, 255, 255, 0.25);
  --edge: rgba(0, 0, 0, 0.12);
  --row-hover: rgba(0, 0, 0, 0.06);
  --card: rgba(255, 255, 255, 0.42);
  --code: rgba(0, 0, 0, 0.06);
  --attention: #e08a00;
  --attention-glow: rgba(255, 170, 0, 0.55);
  --working: #0a84ff;
  --done: #1fa64a;
  --failed: #e5372d;
  --limited: #f27b00;
  --waiting: rgba(18, 18, 22, 0.4);
}
@media (prefers-color-scheme: dark) {
  :root {
    --fg: rgba(255, 255, 255, 0.94);
    --fg-dim: rgba(255, 255, 255, 0.6);
    --fg-faint: rgba(255, 255, 255, 0.36);
    --tint-top: rgba(255, 255, 255, 0.14);
    --tint-bottom: rgba(255, 255, 255, 0.03);
    --rim: rgba(255, 255, 255, 0.42);
    --rim-low: rgba(255, 255, 255, 0.08);
    --edge: rgba(0, 0, 0, 0.35);
    --row-hover: rgba(255, 255, 255, 0.08);
    --card: rgba(255, 255, 255, 0.07);
    --code: rgba(0, 0, 0, 0.22);
    --attention: #ffb340;
    --working: #64b5ff;
    --done: #3ddc6f;
    --failed: #ff6961;
    --limited: #ff9f0a;
    --waiting: rgba(255, 255, 255, 0.4);
  }
}
* { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0; background: transparent; overflow: hidden;
  font: 12px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  color: var(--fg); -webkit-font-smoothing: antialiased; user-select: none; cursor: default;
}
#root { display: inline-block; }
.glass {
  position: relative; overflow: hidden; border-radius: 17px;
  background: linear-gradient(180deg, var(--tint-top), var(--tint-bottom));
  box-shadow:
    inset 0 1px 0.5px var(--rim),
    inset 0 -1px 1px var(--rim-low),
    inset 0 0 0 0.5px var(--rim-low),
    0 0 0 0.5px var(--edge);
}
/* The specular sweep across the top edge that reads as a curved glass surface. */
.glass::before {
  content: ""; position: absolute; inset: 0; pointer-events: none; border-radius: inherit;
  background:
    radial-gradient(120% 60% at 18% -10%, rgba(255,255,255,0.55), transparent 55%),
    radial-gradient(80% 50% at 110% 120%, rgba(255,255,255,0.18), transparent 60%);
  mix-blend-mode: soft-light;
}
/* Real Liquid Glass sits behind the page: no painted tint, rim or highlight on top of it. */
.native .glass { background: transparent; box-shadow: none; }
.native .glass::before { display: none; }
.native .ask { background: color-mix(in srgb, var(--card) 70%, transparent); }
.glass.attention::after {
  content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
  box-shadow: inset 0 0 0 1.5px var(--attention), inset 0 0 14px var(--attention-glow);
  animation: pulse 1.6s ease-in-out infinite;
}
.glass.arrived { animation: nudge 0.5s ease-out 2; }
@keyframes pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
@keyframes nudge {
  0%, 100% { transform: translateX(0); } 25% { transform: translateX(-3px); } 75% { transform: translateX(3px); }
}
@media (prefers-reduced-motion: reduce) {
  .glass.attention::after { animation: none; opacity: 1; }
  .glass.arrived { animation: none; }
  .dot.working { animation: none; }
}
.pill {
  position: relative; display: flex; align-items: center; gap: 7px;
  height: 34px; padding: 0 13px 0 12px; white-space: nowrap; max-width: 360px;
}
.pill .label { font-weight: 600; flex: none; }
.pill .title { color: var(--fg-dim); overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.pill .meta { color: var(--fg-faint); flex: none; font-variant-numeric: tabular-nums; }
.badge {
  flex: none; min-width: 17px; height: 17px; padding: 0 5px; border-radius: 9px;
  background: var(--attention); color: #1a1200; font-size: 10.5px; font-weight: 700;
  display: inline-flex; align-items: center; justify-content: center;
}
.warn { flex: none; color: var(--limited); font-weight: 600; font-variant-numeric: tabular-nums; }
.dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--waiting); }
.dot.approval, .dot.input { background: var(--attention); box-shadow: 0 0 6px var(--attention-glow); }
.dot.working { background: var(--working); animation: breathe 1.2s ease-in-out infinite; }
.dot.done { background: var(--done); }
.dot.failed { background: var(--failed); }
.dot.limited { background: var(--limited); }
@keyframes breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.mini {
  position: relative; display: flex; align-items: center; gap: 5px; height: 26px; padding: 0 10px;
  white-space: nowrap;
}
/* The box stays put when the sprite is resized, so the capsule never changes size. */
.art {
  flex: none; display: flex; align-items: center; justify-content: center; width: 28px; height: 24px;
  color: var(--waiting);
}
.art.approval, .art.input { color: var(--attention); }
.art.working { color: var(--working); }
.art.done { color: var(--done); }
.art.failed { color: var(--failed); }
.art.limited { color: var(--limited); }
.mini .badge { min-width: 15px; height: 15px; font-size: 9.5px; }
.mini .warn { font-size: 10.5px; }
.grab { cursor: grab; }
.dragging, .dragging * { cursor: grabbing !important; }
.panel { position: relative; width: 340px; padding: 0 6px 6px; }
.panel .pill { padding-left: 8px; padding-right: 8px; max-width: none; }
.section { padding: 4px 4px 2px; color: var(--fg-faint); font-size: 10px; font-weight: 600;
  letter-spacing: 0.04em; text-transform: uppercase; }
.row {
  display: flex; align-items: center; gap: 7px; height: 26px; padding: 0 6px; border-radius: 8px;
}
.row:hover { background: var(--row-hover); }
.row .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .status { flex: none; color: var(--fg-dim); font-size: 11px; }
.row .time { flex: none; width: 28px; text-align: right; color: var(--fg-faint); font-size: 11px;
  font-variant-numeric: tabular-nums; }
.ask {
  margin: 2px 0 6px; padding: 8px; border-radius: 11px; background: var(--card);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--attention) 55%, transparent);
}
.ask .head { display: flex; align-items: center; gap: 7px; margin-bottom: 5px; }
.ask .head .title { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; }
.ask .kind { flex: none; color: var(--attention); font-size: 11px; font-weight: 600; }
.ask .text { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 84px; overflow: hidden;
  -webkit-mask-image: linear-gradient(180deg, #000 70%, transparent); }
.ask .detail {
  margin-top: 5px; padding: 5px 7px; border-radius: 7px; background: var(--code);
  font: 11px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap;
  overflow-wrap: anywhere; max-height: 66px; overflow: hidden;
}
.ask .actions { display: flex; gap: 6px; margin-top: 7px; }
button {
  font: inherit; font-weight: 600; font-size: 11.5px; height: 24px; padding: 0 11px; border: 0;
  border-radius: 12px; color: var(--fg); background: var(--row-hover); cursor: default;
  box-shadow: inset 0 0.5px 0 var(--rim), inset 0 0 0 0.5px var(--rim-low);
}
button:hover { filter: brightness(1.15); }
button.primary { background: var(--attention); color: #1a1200; }
button.ghost { background: transparent; box-shadow: none; color: var(--fg-dim); margin-left: auto; }
.limit { display: flex; align-items: center; gap: 7px; height: 24px; padding: 0 6px; }
.limit .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.limit .left { flex: none; font-weight: 600; color: var(--limited); font-variant-numeric: tabular-nums; }
.limit .reset { flex: none; color: var(--fg-faint); font-size: 11px; }
.foot { display: flex; justify-content: flex-end; padding: 3px 4px 0; }
.foot button { height: 20px; padding: 0 8px; font-size: 10.5px; font-weight: 500; color: var(--fg-faint);
  background: transparent; box-shadow: none; }
.empty { padding: 4px 6px 6px; color: var(--fg-faint); }
`;

// Plain browser script; the copy object and limits are injected as JSON.
const SCRIPT = String.raw`
const COPY = __COPY__;
const STATUS_LABEL = {
  approval: COPY.needsApproval, input: COPY.needsAnswer, working: COPY.working,
  waiting: COPY.waiting, failed: COPY.failed, limited: COPY.limited, done: COPY.done,
};
const MAX_ROWS = 8;
const root = document.getElementById("root");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let snapshot = { threads: [], limits: [] };
// "mini" is the face alone, hover adds the status text, a click opens the panel.
let mode = "mini";
let hoverTimer = 0;
let lastAttentionKeys = new Set();
let arrivedUntil = 0;
let frame = 0;
let ticker = 0;
let drag = null;
let swallowClick = false;

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));
const ago = (iso) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  return Math.floor(s / 86400) + "d";
};
const until = (iso) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, (t - Date.now()) / 1000);
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + "m";
  if (s < 86400) return Math.round(s / 3600) + "h";
  return Math.round(s / 86400) + "d";
};
const key = (t) => t.environmentId + "/" + t.threadId;
const needsYou = (t) => t.status === "approval" || t.status === "input";
const windowName = (l) => (l.window === "weekly" ? COPY.weekly : COPY.session);

// A 14x12 pixel cat; "#" is fur, and each mood clears eye pixels and may add a mark.
const CAT = [
  ".#.....#......", ".##...##......", ".#######......", "#########.....",
  "#########.....", "#########.....", ".#######......", "..#####.......",
  ".#######......", ".########.....", ".########.....", ".##.#.##......",
];
const TAILS = [
  [[10, 9], [10, 10], [9, 11], [8, 11], [7, 11], [6, 12]],
  [[10, 9], [10, 10], [10, 11], [9, 12], [8, 12], [7, 12]],
];
const EYES = {
  open: [[3, 2], [4, 2], [3, 6], [4, 6]],
  shut: [[4, 1], [4, 2], [4, 6], [4, 7]],
  happy: [[3, 2], [4, 1], [4, 3], [3, 6], [4, 5], [4, 7]],
  dead: [[3, 1], [3, 3], [4, 2], [5, 1], [5, 3], [3, 5], [3, 7], [4, 6], [5, 5], [5, 7]],
  sad: [[3, 1], [4, 2], [3, 7], [4, 6], [5, 2], [6, 2]],
};
const MARKS = { "!": ["#", "#", "#", ".", "#"], "?": ["##.", "..#", ".#.", "...", ".#."], z: ["###", ".#.", "###"] };
const LOOK = {
  approval: ["open", "!"], input: ["open", "?"], working: ["open", null], done: ["happy", null],
  failed: ["dead", null], limited: ["sad", null], idle: ["shut", "z"],
};
const plot = (on, rows, dx) =>
  rows.forEach((r, y) => [...r].forEach((c, x) => { if (c === "#") on.add(y + "," + (x + dx)); }));
// Working wags its tail and blinks now and then; the sprite never changes size.
function catSvg(m) {
  const [eyes, mark] = LOOK[m];
  const working = m === "working";
  const on = new Set();
  plot(on, CAT, 0);
  for (const [y, x] of EYES[working && frame % 16 === 15 ? "shut" : eyes]) on.delete(y + "," + x);
  for (const [y, x] of TAILS[working ? (frame >> 1) % 2 : 0]) on.add(y + "," + x);
  if (mark) plot(on, MARKS[mark], 14 - MARKS[mark][0].length);
  let d = "";
  for (const k of on) { const [y, x] = k.split(","); d += "M" + x + " " + y + "h1v1h-1z"; }
  return '<svg width="21" height="18" viewBox="0 0 14 12" shape-rendering="crispEdges">' +
    '<path fill="currentColor" d="' + d + '"/></svg>';
}

/** What the face shows: anything asking for you, else anything running, else how the last chat ended. */
function mood() {
  const ask = snapshot.threads.find(needsYou);
  if (ask) return ask.status;
  if (snapshot.threads.some((t) => t.status === "working")) return "working";
  const latest = snapshot.threads[0];
  if (latest && (latest.status === "failed" || latest.status === "limited" || latest.status === "done")) {
    return latest.status;
  }
  return "idle";
}

const artHtml = (m) => '<span class="art ' + m + '">' + catSvg(m) + "</span>";

function warnHtml() {
  const lowest = snapshot.limits.reduce((a, l) => (a === null || l.leftPercent < a.leftPercent ? l : a), null);
  return lowest === null ? "" :
    '<span class="warn" title="' + esc(lowest.provider + " · " + windowName(lowest)) + '">⚠ ' +
    Math.round(lowest.leftPercent) + "%</span>";
}

function miniHtml() {
  const asks = snapshot.threads.filter(needsYou);
  return '<div class="mini">' + artHtml(mood()) +
    (asks.length > 1 ? '<span class="badge">' + asks.length + "</span>" : "") + warnHtml() + "</div>";
}

function pillHtml(inPanel) {
  const asks = snapshot.threads.filter(needsYou);
  const face = artHtml(mood());
  const warn = warnHtml();
  const act = inPanel ? ' data-act="collapse"' : "";
  if (asks.length > 0 && inPanel) {
    // The cards below say what each one wants; the header only counts them.
    return '<div class="pill grab"' + act + ">" + face + '<span class="label">' +
      esc(COPY.needYou.replace("{count}", String(asks.length))) + "</span>" + warn + "</div>";
  }
  if (asks.length > 0) {
    const first = asks[0];
    return '<div class="pill">' + face +
      '<span class="label">' + esc(STATUS_LABEL[first.status]) + "</span>" +
      '<span class="title">' + esc(first.title) + "</span>" +
      (asks.length > 1 ? '<span class="badge">' + asks.length + "</span>" : "") + warn + "</div>";
  }
  const latest = snapshot.threads[0];
  if (latest === undefined) {
    return '<div class="pill' + (inPanel ? " grab" : "") + '"' + act + ">" + face +
      '<span class="title">' + esc(COPY.noChats) + "</span>" + warn + "</div>";
  }
  return '<div class="pill' + (inPanel ? " grab" : "") + '"' + act + ">" + face +
    '<span class="label">' + esc(STATUS_LABEL[latest.status]) + "</span>" +
    '<span class="title">' + esc(latest.title) + "</span>" +
    (inPanel ? "" : '<span class="meta">' + esc(ago(latest.at)) + "</span>") + warn + "</div>";
}

function askHtml(t) {
  const r = t.request;
  const buttons = r && r.canRespond && r.requestId
    ? '<button class="primary" data-act="accept">' + esc(COPY.allow) + "</button>" +
      '<button data-act="decline">' + esc(COPY.deny) + "</button>"
    : "";
  return '<div class="ask" data-key="' + esc(key(t)) + '">' +
    '<div class="head"><span class="dot ' + t.status + '"></span><span class="title">' + esc(t.title) +
    '</span><span class="kind">' + esc(STATUS_LABEL[t.status]) + "</span></div>" +
    (r && r.text ? '<div class="text">' + esc(r.text) + "</div>" : "") +
    (r && r.detail ? '<div class="detail">' + esc(r.detail) + "</div>" : "") +
    '<div class="actions">' + buttons + '<button class="' + (buttons ? "ghost" : "primary") +
    '" data-act="open">' + esc(COPY.open) + "</button></div></div>";
}

function rowHtml(t) {
  return '<div class="row" data-key="' + esc(key(t)) + '" data-act="open">' +
    '<span class="dot ' + t.status + '"></span><span class="title">' + esc(t.title) + "</span>" +
    '<span class="status">' + esc(STATUS_LABEL[t.status]) + "</span>" +
    '<span class="time">' + esc(ago(t.at)) + "</span></div>";
}

function limitHtml(l) {
  return '<div class="limit"><span class="title">' + esc(l.provider + " · " + windowName(l)) + "</span>" +
    '<span class="left">' + Math.round(l.leftPercent) + "% " + esc(COPY.left) + "</span>" +
    (l.resetsAt ? '<span class="reset">' + esc(COPY.resets) + " " + esc(until(l.resetsAt)) + "</span>" : "") +
    "</div>";
}

function render() {
  const asks = snapshot.threads.filter(needsYou);
  const attention = asks.length > 0;
  const attentionKeys = new Set(asks.map(key));
  if ([...attentionKeys].some((k) => !lastAttentionKeys.has(k))) arrivedUntil = Date.now() + 1000;
  lastAttentionKeys = attentionKeys;
  const classes = "glass" + (attention ? " attention" : "") + (Date.now() < arrivedUntil ? " arrived" : "");
  if (mode === "mini") {
    root.innerHTML = '<div class="' + classes + ' grab">' + miniHtml() + "</div>";
  } else if (mode === "pill") {
    root.innerHTML = '<div class="' + classes + ' grab">' + pillHtml(false) + "</div>";
  } else {
    const rest = snapshot.threads.filter((t) => !needsYou(t));
    const shown = rest.slice(0, MAX_ROWS);
    let html = '<div class="' + classes + '"><div class="panel">' + pillHtml(true);
    html += asks.map(askHtml).join("");
    if (shown.length > 0) {
      html += '<div class="section">' + esc(COPY.chats) + "</div>" + shown.map(rowHtml).join("");
      if (rest.length > shown.length) {
        html += '<div class="empty">' + esc(COPY.more.replace("{count}", String(rest.length - shown.length))) + "</div>";
      }
    } else if (asks.length === 0) {
      html += '<div class="empty">' + esc(COPY.noChats) + "</div>";
    }
    if (snapshot.limits.length > 0) {
      html += '<div class="section">' + esc(COPY.limits) + "</div>" + snapshot.limits.map(limitHtml).join("");
    }
    html += '<div class="foot"><button data-act="hide">' + esc(COPY.hide) + "</button></div></div></div>";
    root.innerHTML = html;
  }
  const glass = root.firstElementChild;
  const expanded = mode === "panel";
  // A capsule when collapsed, a rounded card when open.
  glass.style.borderRadius = expanded ? "18px" : "999px";
  const box = glass.getBoundingClientRect();
  window.statusOverlay.resize({ width: Math.ceil(box.width), height: Math.ceil(box.height), expanded });
  syncTicker();
}

// Only a working face moves; an idle one stays still and costs nothing.
function syncTicker() {
  const animate = mood() === "working" && !reducedMotion.matches;
  if (animate && ticker === 0) {
    ticker = setInterval(() => {
      frame += 1;
      const svg = catSvg("working");
      for (const el of root.querySelectorAll(".art.working")) el.innerHTML = svg;
    }, 220);
  } else if (!animate && ticker !== 0) {
    clearInterval(ticker);
    ticker = 0;
  }
}

function setMode(next, delay) {
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    if (mode === next) return;
    mode = next;
    render();
  }, delay);
}

document.documentElement.addEventListener("mouseenter", () => {
  clearTimeout(hoverTimer);
  if (mode === "mini") setMode("pill", 60);
});
document.documentElement.addEventListener("mouseleave", () => {
  if (drag === null) setMode("mini", 280);
});

// Dragging moves the window by screen deltas; a press that never moves is a click.
root.addEventListener("pointerdown", (event) => {
  swallowClick = false;
  if (event.button !== 0 || !event.target.closest(".grab") || event.target.closest("button")) return;
  drag = { id: event.pointerId, x: event.screenX, y: event.screenY, moved: false };
});
root.addEventListener("pointermove", (event) => {
  if (drag === null || event.pointerId !== drag.id) return;
  const dx = event.screenX - drag.x;
  const dy = event.screenY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  if (!drag.moved) {
    // Captured only once it is a drag, so a plain click keeps its real target.
    root.setPointerCapture(event.pointerId);
    document.documentElement.classList.add("dragging");
  }
  drag.moved = true;
  drag.x = event.screenX;
  drag.y = event.screenY;
  window.statusOverlay.move({ dx, dy });
});
const endDrag = (event) => {
  if (drag === null || event.pointerId !== drag.id) return;
  swallowClick = drag.moved;
  drag = null;
  document.documentElement.classList.remove("dragging");
};
root.addEventListener("pointerup", endDrag);
root.addEventListener("pointercancel", endDrag);

root.addEventListener("click", (event) => {
  if (swallowClick) { swallowClick = false; return; }
  const target = event.target.closest("[data-act]");
  if (!target) {
    if (mode !== "panel") setMode("panel", 0);
    return;
  }
  const act = target.getAttribute("data-act");
  if (act === "hide") { window.statusOverlay.act({ type: "hide" }); return; }
  if (act === "collapse") { setMode("pill", 0); return; }
  const host = target.closest("[data-key]");
  if (!host) return;
  const thread = snapshot.threads.find((t) => key(t) === host.getAttribute("data-key"));
  if (!thread) return;
  if (act === "open") {
    window.statusOverlay.act({ type: "open", environmentId: thread.environmentId, threadId: thread.threadId });
  } else if ((act === "accept" || act === "decline") && thread.request && thread.request.requestId) {
    target.disabled = true;
    window.statusOverlay.act({
      type: "respond", environmentId: thread.environmentId, threadId: thread.threadId,
      requestId: thread.request.requestId, decision: act,
    });
  }
});

window.statusOverlay.onSnapshot((next) => {
  if (!next || !Array.isArray(next.threads) || !Array.isArray(next.limits)) return;
  snapshot = next;
  render();
});
reducedMotion.addEventListener("change", syncTicker);
// Keeps "2m ago" honest without a snapshot.
setInterval(() => { if (mode === "pill") render(); }, 30000);
render();
`;

export function buildStatusOverlayDataUrl(
  copy: StatusOverlayPageCopy,
  options: { readonly nativeGlass: boolean } = { nativeGlass: false },
): string {
  // JSON in a script must not be able to close the script element.
  const copyJson = JSON.stringify(copy).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html${options.nativeGlass ? ' class="native"' : ""}>
  <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
    <style>${STYLE}</style>
  </head>
  <body>
    <div id="root"></div>
    <script>${SCRIPT.replace("__COPY__", copyJson)}</script>
  </body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
