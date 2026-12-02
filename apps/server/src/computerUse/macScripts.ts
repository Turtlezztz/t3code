// JXA run by /usr/bin/osascript. Each script takes one JSON argument and prints one result.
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

/** Posts a list of input steps in global display points. Prints "permission" without Accessibility access. */
export const MAC_INPUT_SCRIPT = `
ObjC.import("CoreGraphics");
ObjC.import("Foundation");
ObjC.bindFunction("CGPreflightPostEventAccess", ["bool", []]);
ObjC.bindFunction("CGRequestPostEventAccess", ["bool", []]);
ObjC.bindFunction("CGEventKeyboardSetUnicodeString", ["void", ["void *", "unsigned long", "void *"]]);
const MOUSE = { left: { down: 1, up: 2, drag: 6 }, right: { down: 3, up: 4, drag: 7 } };
function run(argv) {
  if (!$.CGPreflightPostEventAccess()) {
    $.CGRequestPostEventAccess();
    return "permission";
  }
  for (const step of JSON.parse(argv[0])) {
    if (step.type === "wait") {
      delay(step.seconds);
    } else if (step.type === "mouse") {
      const type = step.event === "move" ? 5 : MOUSE[step.button][step.event];
      const event = $.CGEventCreateMouseEvent(
        null,
        type,
        $.CGPointMake(step.x, step.y),
        step.button === "right" ? 1 : 0,
      );
      if (step.clickState) $.CGEventSetIntegerValueField(event, $.kCGMouseEventClickState, step.clickState);
      $.CGEventPost($.kCGHIDEventTap, event);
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
  return "ok";
}`;

/**
 * Shows a click-through cursor with an optional label, its tip at (x, y) in global display points,
 * gliding from (fromX, fromY) when given, then fades out after \`seconds\`.
 */
export const MAC_POINTER_SCRIPT = `
ObjC.import("AppKit");
ObjC.import("QuartzCore");
function run(argv) {
  const input = JSON.parse(argv[0]);
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const primaryHeight = $.NSScreen.screens.objectAtIndex(0).frame.size.height;
  const width = 380;
  const height = 80;
  // The glow needs room inside the window, and the tip stops short of the target so the
  // pointer does not cover what it points at.
  const margin = 14;
  const gap = 8;
  const frameAt = (x, y) =>
    $.NSMakeRect(x + gap - margin, primaryHeight - (y + gap - margin) - height, width, height);
  const start = input.fromX === undefined ? frameAt(input.x, input.y) : frameAt(input.fromX, input.fromY);
  const win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    start,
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
  const view = win.contentView;
  view.wantsLayer = true;
  const accent = $.CGColorCreateGenericRGB(1, 0.42, 0.1, 1);
  const path = $.CGPathCreateMutable();
  // A triangle leaning up and to the left, its tip just below and right of the target.
  const tipY = height - margin;
  $.CGPathMoveToPoint(path, null, margin, tipY);
  $.CGPathAddLineToPoint(path, null, margin + 5, tipY - 21);
  $.CGPathAddLineToPoint(path, null, margin + 21, tipY - 6);
  $.CGPathCloseSubpath(path);
  const cursor = $.CAShapeLayer.layer;
  cursor.path = path;
  cursor.fillColor = accent;
  // A stroke in the fill color rounds the corners without drawing a border.
  cursor.strokeColor = accent;
  cursor.lineWidth = 3;
  cursor.lineJoin = "round";
  cursor.shadowColor = $.CGColorCreateGenericRGB(1, 0.12, 0.08, 1);
  cursor.shadowOpacity = 0.85;
  cursor.shadowRadius = 6;
  cursor.shadowOffset = $.CGSizeMake(0, 0);
  view.layer.addSublayer(cursor);
  if (input.label) {
    const label = $.NSTextField.labelWithString(input.label);
    label.font = $.NSFont.systemFontOfSizeWeight(13, $.NSFontWeightSemibold);
    label.textColor = $.NSColor.labelColor;
    label.lineBreakMode = $.NSLineBreakByTruncatingTail;
    label.sizeToFit;
    const textSize = label.frame.size;
    const pillWidth = Math.min(textSize.width + 24, width - 24);
    const pillHeight = textSize.height + 10;
    const pillFrame = $.NSMakeRect(margin + 20, tipY - 24 - pillHeight, pillWidth, pillHeight);
    // Liquid Glass on macOS 26 and later; a blurred material before it.
    const glass = $.NSClassFromString("NSGlassEffectView").isNil()
      ? undefined
      : $.NSGlassEffectView.alloc.initWithFrame(pillFrame);
    const pill = glass ?? $.NSVisualEffectView.alloc.initWithFrame(pillFrame);
    if (glass) {
      glass.cornerRadius = pillHeight / 2;
      glass.tintColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(1, 0.42, 0.1, 0.25);
    } else {
      pill.material = $.NSVisualEffectMaterialHUDWindow;
      pill.state = $.NSVisualEffectStateActive;
      pill.wantsLayer = true;
      pill.layer.cornerRadius = pillHeight / 2;
      pill.layer.masksToBounds = true;
    }
    const content = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, pillWidth, pillHeight));
    label.frame = $.NSMakeRect(12, 5, pillWidth - 24, textSize.height);
    content.addSubview(label);
    if (glass) glass.contentView = content;
    else pill.addSubview(content);
    view.addSubview(pill);
  }
  win.alphaValue = 0;
  win.orderFrontRegardless;
  $.NSAnimationContext.currentContext.duration = 0.15;
  win.animator.alphaValue = 1;
  if (input.fromX !== undefined) win.setFrameDisplayAnimate(frameAt(input.x, input.y), true, true);
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(input.seconds));
  win.animator.alphaValue = 0;
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.3));
  return "ok";
}`;
