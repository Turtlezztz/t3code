// JXA run by /usr/bin/osascript.
// Selection and coordinate math stay in TypeScript; these only talk to macOS.
// NSColor.CGColor and NSBezierPath.CGPath are not bridged to JXA, and assigning them kills the
// process, so the pointer builds its colors and path with CoreGraphics functions.

/** Displays, and with `{ windows: true }` the running apps and their on-screen windows, front to back. */
export const MAC_INSPECT_SCRIPT = `
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]);
ObjC.bindFunction("CGRequestScreenCaptureAccess", ["bool", []]);
function run(argv) {
  const input = JSON.parse(argv[0]);
  if (!$.CGPreflightScreenCaptureAccess()) {
    $.CGRequestScreenCaptureAccess();
    return JSON.stringify({ screenRecording: false, displays: [], apps: [], windows: [] });
  }
  const screens = $.NSScreen.screens;
  const primaryHeight = screens.objectAtIndex(0).frame.size.height;
  const displays = [];
  for (let i = 0; i < screens.count; i++) {
    const screen = screens.objectAtIndex(i);
    const frame = screen.frame;
    displays.push({
      name: String(screen.localizedName.js || ""),
      x: frame.origin.x,
      y: primaryHeight - frame.origin.y - frame.size.height,
      width: frame.size.width,
      height: frame.size.height,
    });
  }
  const apps = [];
  const windows = [];
  if (input.windows) {
    const running = $.NSWorkspace.sharedWorkspace.runningApplications;
    for (let i = 0; i < running.count; i++) {
      const app = running.objectAtIndex(i);
      if (Number(app.activationPolicy) !== 0) continue;
      apps.push({
        pid: Number(app.processIdentifier),
        name: String(app.localizedName.js || ""),
        bundleId: String(app.bundleIdentifier.js || ""),
        active: Boolean(app.active),
      });
    }
    const list = $.CGWindowListCopyWindowInfo(
      $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements,
      $.kCGNullWindowID,
    );
    $.CFMakeCollectable(list);
    const count = $.CFArrayGetCount(list);
    for (let i = 0; i < count; i++) {
      const w = ObjC.castRefToObject($.CFArrayGetValueAtIndex(list, i));
      if (Number(w.objectForKey("kCGWindowLayer").js) !== 0) continue;
      if (Number(w.objectForKey("kCGWindowAlpha").js) <= 0) continue;
      const b = ObjC.deepUnwrap(w.objectForKey("kCGWindowBounds"));
      windows.push({
        id: Number(w.objectForKey("kCGWindowNumber").js),
        pid: Number(w.objectForKey("kCGWindowOwnerPID").js),
        title: String(ObjC.unwrap(w.objectForKey("kCGWindowName")) || ""),
        x: b.X,
        y: b.Y,
        width: b.Width,
        height: b.Height,
      });
    }
  }
  return JSON.stringify({ screenRecording: true, displays, apps, windows });
}`;

/**
 * Lives as long as the server. Plays one JSON command per stdin line and prints "ok",
 * "permission", or with `waitForClick` seconds `clicked <x> <y>` (global points) or "timeout".
 * The click-through pointer is left out of screenshots and fades `hold` seconds after the command.
 */
export const MAC_POINTER_SCRIPT = `
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.import("QuartzCore");
ObjC.import("ApplicationServices");
ObjC.bindFunction("CGPreflightPostEventAccess", ["bool", []]);
ObjC.bindFunction("CGRequestPostEventAccess", ["bool", []]);
ObjC.bindFunction("CGEventKeyboardSetUnicodeString", ["void", ["void *", "unsigned long", "void *"]]);
ObjC.bindFunction("getppid", ["int", []]);
const MOUSE = { left: { down: 1, up: 2, drag: 6 }, right: { down: 3, up: 4, drag: 7 } };
const lines = [];
let buffer = "";
let closed = false;
ObjC.registerSubclass({
  name: "T3PointerInput",
  methods: {
    "read:": {
      types: ["void", ["id"]],
      implementation: function (note) {
        const data = note.userInfo.objectForKey($.NSFileHandleNotificationDataItem);
        if (Number(data.length) === 0) {
          closed = true;
          return;
        }
        buffer += $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
        let end;
        while ((end = buffer.indexOf("\\n")) >= 0) {
          lines.push(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
        }
        note.object.readInBackgroundAndNotify;
      },
    },
  },
});

// The target sits INSET points in from the window's top-left so the ripple has room; the tip
// stops GAP points short of it so the pointer does not cover what it points at.
const WIDTH = 420;
const HEIGHT = 120;
const INSET = 34;
const GAP = 8;
const ACCENT = $.CGColorCreateGenericRGB(1, 0.42, 0.1, 1);
let primaryHeight = 0;
let win;
let view;
let cursor;
let pill;
let current;
let visible = false;
let hideAt = 0;

const now = () => Date.now() / 1000;
const pump = (seconds) =>
  $.NSRunLoop.currentRunLoop.runModeBeforeDate(
    $.NSDefaultRunLoopMode,
    $.NSDate.dateWithTimeIntervalSinceNow(seconds),
  );
const wait = (seconds) => {
  const until = now() + seconds;
  while (now() < until) pump(Math.min(0.02, until - now()));
};
const mouseLocation = () => {
  const location = $.CGEventGetLocation($.CGEventCreate(null));
  return { x: location.x, y: location.y };
};
const place = (point) => {
  current = point;
  win.setFrameOrigin($.NSMakePoint(point.x - INSET, primaryHeight - point.y - (HEIGHT - INSET)));
};

function setUp() {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  primaryHeight = $.NSScreen.screens.objectAtIndex(0).frame.size.height;
  win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, WIDTH, HEIGHT),
    $.NSWindowStyleMaskBorderless,
    $.NSBackingStoreBuffered,
    false,
  );
  win.opaque = false;
  win.backgroundColor = $.NSColor.clearColor;
  win.hasShadow = false;
  win.ignoresMouseEvents = true;
  win.sharingType = 0;
  win.level = 1000;
  win.collectionBehavior = 1 | 16 | 256;
  win.alphaValue = 0;
  view = win.contentView;
  view.wantsLayer = true;
  // A triangle leaning up and to the left. The layer's anchor is the tip, so a press shrinks
  // it toward the target.
  const path = $.CGPathCreateMutable();
  $.CGPathMoveToPoint(path, null, 4, 26);
  $.CGPathAddLineToPoint(path, null, 9, 5);
  $.CGPathAddLineToPoint(path, null, 25, 20);
  $.CGPathCloseSubpath(path);
  cursor = $.CAShapeLayer.layer;
  cursor.bounds = $.CGRectMake(0, 0, 30, 30);
  cursor.anchorPoint = $.CGPointMake(4 / 30, 26 / 30);
  cursor.position = $.CGPointMake(INSET + GAP, HEIGHT - INSET - GAP);
  cursor.path = path;
  cursor.fillColor = ACCENT;
  // A stroke in the fill color rounds the corners without drawing a border.
  cursor.strokeColor = ACCENT;
  cursor.lineWidth = 3;
  cursor.lineJoin = "round";
  cursor.shadowColor = $.CGColorCreateGenericRGB(1, 0.12, 0.08, 1);
  cursor.shadowOpacity = 0.85;
  cursor.shadowRadius = 6;
  cursor.shadowOffset = $.CGSizeMake(0, 0);
  view.layer.addSublayer(cursor);
}

function setLabel(text) {
  if (pill) {
    pill.removeFromSuperview;
    pill = undefined;
  }
  if (!text) return;
  const label = $.NSTextField.labelWithString(text);
  label.font = $.NSFont.systemFontOfSizeWeight(13, $.NSFontWeightSemibold);
  label.textColor = $.NSColor.labelColor;
  label.lineBreakMode = $.NSLineBreakByTruncatingTail;
  label.sizeToFit;
  const size = label.frame.size;
  const left = INSET + GAP + 20;
  const width = Math.min(size.width + 24, WIDTH - left - 8);
  const height = size.height + 10;
  const frame = $.NSMakeRect(left, HEIGHT - INSET - GAP - 24 - height, width, height);
  // Liquid Glass on macOS 26 and later; a blurred material before it.
  const glass = $.NSClassFromString("NSGlassEffectView").isNil()
    ? undefined
    : $.NSGlassEffectView.alloc.initWithFrame(frame);
  pill = glass ?? $.NSVisualEffectView.alloc.initWithFrame(frame);
  if (glass) {
    glass.cornerRadius = height / 2;
    glass.tintColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(1, 0.42, 0.1, 0.25);
  } else {
    pill.material = $.NSVisualEffectMaterialHUDWindow;
    pill.state = $.NSVisualEffectStateActive;
    pill.wantsLayer = true;
    pill.layer.cornerRadius = height / 2;
    pill.layer.masksToBounds = true;
  }
  const content = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, height));
  label.frame = $.NSMakeRect(12, 5, width - 24, size.height);
  content.addSubview(label);
  if (glass) glass.contentView = content;
  else pill.addSubview(content);
  view.addSubview(pill);
}

function show(at) {
  if (visible) return;
  place(at);
  visible = true;
  win.orderFrontRegardless;
  $.NSAnimationContext.currentContext.duration = 0.15;
  win.animator.alphaValue = 1;
}

// Eases the pointer to a point over a time that grows with the distance.
function glide(to) {
  const from = visible ? current : mouseLocation();
  show(from);
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  if (distance < 1) {
    place(to);
  } else {
    const duration = Math.min(0.75, 0.22 + distance / 2200);
    const start = now();
    for (;;) {
      const t = Math.min(1, (now() - start) / duration);
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const point = { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
      place(point);
      if (t >= 1) break;
      pump(1 / 120);
    }
  }
}

// A ring that spreads from the target and fades, and a quick squeeze of the pointer.
function ripple(button) {
  const ring = $.CAShapeLayer.layer;
  const radius = 20;
  ring.bounds = $.CGRectMake(0, 0, radius * 2, radius * 2);
  ring.position = $.CGPointMake(INSET, HEIGHT - INSET);
  ring.path = $.CGPathCreateWithEllipseInRect($.CGRectMake(0, 0, radius * 2, radius * 2), null);
  ring.fillColor = $.CGColorCreateGenericRGB(1, 0.42, 0.1, button === "right" ? 0 : 0.25);
  ring.strokeColor = ACCENT;
  ring.lineWidth = 2.5;
  ring.opacity = 0;
  view.layer.insertSublayerBelow(ring, cursor);
  const grow = $.CABasicAnimation.animationWithKeyPath("transform.scale");
  grow.fromValue = $.NSNumber.numberWithDouble(0.2);
  grow.toValue = $.NSNumber.numberWithDouble(1);
  const fade = $.CABasicAnimation.animationWithKeyPath("opacity");
  fade.fromValue = $.NSNumber.numberWithDouble(1);
  fade.toValue = $.NSNumber.numberWithDouble(0);
  const group = $.CAAnimationGroup.animation;
  group.animations = $([grow, fade]);
  group.duration = 0.45;
  group.timingFunction = $.CAMediaTimingFunction.functionWithName($.kCAMediaTimingFunctionEaseOut);
  ring.addAnimationForKey(group, "ripple");
  const squeeze = $.CABasicAnimation.animationWithKeyPath("transform.scale");
  squeeze.toValue = $.NSNumber.numberWithDouble(0.75);
  squeeze.duration = 0.08;
  squeeze.autoreverses = true;
  cursor.addAnimationForKey(squeeze, "press");
  rings.push({ ring, removeAt: now() + 0.5 });
}
const rings = [];

// The app that would take a click at a point, by the Accessibility hit test, when the point is
// in one of its ordinary windows. Not over the menu bar, the Dock and other system layers, which
// only take clicks from the real cursor. The window list alone is no use: the Dock keeps an
// invisible full-screen window above every app.
function appUnder(at) {
  const element = Ref();
  if ($.AXUIElementCopyElementAtPosition($.AXUIElementCreateSystemWide(), at.x, at.y, element) !== 0) return undefined;
  const owner = Ref();
  if ($.AXUIElementGetPid(element[0], owner) !== 0) return undefined;
  const pid = Number(owner[0]);
  const list = $.CGWindowListCopyWindowInfo(
    $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements,
    $.kCGNullWindowID,
  );
  $.CFMakeCollectable(list);
  const count = $.CFArrayGetCount(list);
  for (let i = 0; i < count; i++) {
    const w = ObjC.castRefToObject($.CFArrayGetValueAtIndex(list, i));
    if (Number(w.objectForKey("kCGWindowOwnerPID").js) !== pid) continue;
    const b = ObjC.deepUnwrap(w.objectForKey("kCGWindowBounds"));
    if (at.x < b.X || at.y < b.Y || at.x > b.X + b.Width || at.y > b.Y + b.Height) continue;
    return Number(w.objectForKey("kCGWindowLayer").js) === 0 ? pid : undefined;
  }
  return undefined;
}

// Mouse input goes straight to the app under the pointer so the user keeps their cursor. Clicks
// outside app windows need the real cursor, which then goes back where the user left it.
let target;
function postMouse(step) {
  const at = { x: step.x, y: step.y };
  if (step.event === "move") {
    glide(at);
    target = { pid: appUnder(at) };
    if (target.pid === undefined) target.restore = mouseLocation();
    else {
      // Clicks posted to an app do not bring it forward, and typing goes to the frontmost app.
      const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(target.pid);
      if (!app.isNil() && !app.active) {
        const element = $.AXUIElementCreateApplication(target.pid);
        $.AXUIElementSetAttributeValue(element, $("AXFrontmost"), $.kCFBooleanTrue);
        wait(0.15);
      }
      const hover = $.CGEventCreateMouseEvent(null, 5, $.CGPointMake(at.x, at.y), 0);
      $.CGEventPostToPid(target.pid, hover);
    }
    return;
  }
  show(at);
  place(at);
  const event = $.CGEventCreateMouseEvent(
    null,
    MOUSE[step.button][step.event],
    $.CGPointMake(step.x, step.y),
    step.button === "right" ? 1 : 0,
  );
  if (step.clickState) $.CGEventSetIntegerValueField(event, $.kCGMouseEventClickState, step.clickState);
  if (target && target.pid !== undefined) $.CGEventPostToPid(target.pid, event);
  else $.CGEventPost($.kCGHIDEventTap, event);
  if (step.event === "down") ripple(step.button);
}

function restoreCursor() {
  if (target && target.restore) {
    $.CGWarpMouseCursorPosition($.CGPointMake(target.restore.x, target.restore.y));
  }
  target = undefined;
}

function post(step) {
  if (step.type === "mouse") {
    postMouse(step);
  } else if (step.type === "key") {
    const event = $.CGEventCreateKeyboardEvent(null, step.keyCode, step.down);
    $.CGEventSetFlags(event, step.flags);
    $.CGEventPost($.kCGHIDEventTap, event);
  } else if (step.type === "text") {
    const text = $.NSString.alloc.initWithString(step.text);
    const bytes = text.dataUsingEncoding($.NSUTF16LittleEndianStringEncoding).bytes;
    for (const down of [true, false]) {
      const event = $.CGEventCreateKeyboardEvent(null, 0, down);
      $.CGEventKeyboardSetUnicodeString(event, text.length, bytes);
      $.CGEventPost($.kCGHIDEventTap, event);
    }
  }
}

function perform(command) {
  const posts = command.steps.some((step) => step.type !== "wait" && step.type !== "pointer");
  if (posts && !$.CGPreflightPostEventAccess()) {
    $.CGRequestPostEventAccess();
    return "permission";
  }
  setLabel(command.label);
  try {
    for (const step of command.steps) {
      if (step.type === "wait") wait(step.seconds);
      else if (step.type === "pointer") {
        if (step.x === undefined) show(visible ? current : mouseLocation());
        else glide({ x: step.x, y: step.y });
      } else post(step);
    }
  } finally {
    restoreCursor();
  }
  if (command.waitForClick) return awaitClick(command);
  hideAt = now() + command.hold;
  return "ok";
}

// Polls the button state, which needs no permission, unlike an event tap or global monitor.
function awaitClick(command) {
  hideAt = Infinity;
  const until = now() + command.waitForClick;
  let wasDown = Number($.NSEvent.pressedMouseButtons) !== 0;
  let press;
  while (now() < until && !closed) {
    pump(0.02);
    const down = Number($.NSEvent.pressedMouseButtons) !== 0;
    if (down && !wasDown) press = mouseLocation();
    if (!down && press) {
      hideAt = now() + command.hold;
      return "clicked " + press.x + " " + press.y;
    }
    wasDown = down;
  }
  hideAt = now() + command.hold;
  return "timeout";
}

function reply(text) {
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(
    $.NSString.alloc.initWithString(text + "\\n").dataUsingEncoding($.NSUTF8StringEncoding),
  );
}

function run() {
  setUp();
  const stdin = $.NSFileHandle.fileHandleWithStandardInput;
  const reader = $.T3PointerInput.alloc.init;
  $.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(
    reader,
    "read:",
    $.NSFileHandleReadCompletionNotification,
    stdin,
  );
  stdin.readInBackgroundAndNotify;
  // Stops when the server closes stdin or exits without closing it.
  while (!closed && $.getppid() !== 1) {
    while (lines.length > 0) {
      let result;
      try {
        result = perform(JSON.parse(lines.shift()));
      } catch (error) {
        result = "error " + String(error).replace(/\\s+/g, " ");
      }
      reply(result);
    }
    while (rings.length > 0 && rings[0].removeAt <= now()) rings.shift().ring.removeFromSuperlayer;
    if (visible && now() >= hideAt) {
      visible = false;
      $.NSAnimationContext.currentContext.duration = 0.3;
      win.animator.alphaValue = 0;
    }
    pump(visible || rings.length > 0 ? 0.05 : 0.5);
  }
  return "";
}`;
