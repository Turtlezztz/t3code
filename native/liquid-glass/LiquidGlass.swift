import AppKit

// Puts Apple's Liquid Glass (NSGlassEffectView, macOS 26+) behind an Electron
// window's web contents. The desktop app loads this library with ffi-rs and
// calls it on the main thread with the pointer from getNativeWindowHandle().

private let glassIdentifier = NSUserInterfaceItemIdentifier("t3.liquidGlass")

private func hostView(_ handle: Int64) -> NSView? {
  guard let pointer = UnsafeMutableRawPointer(bitPattern: Int(handle)) else { return nil }
  let view = Unmanaged<NSView>.fromOpaque(pointer).takeUnretainedValue()
  return view.window?.contentView ?? view
}

@available(macOS 26.0, *)
private func existingGlass(in host: NSView) -> NSGlassEffectView? {
  host.subviews.first { $0.identifier == glassIdentifier } as? NSGlassEffectView
}

/// 1 when glass is in place, 0 when this macOS has no Liquid Glass, -1 on a bad call.
@_cdecl("t3_liquid_glass_attach")
public func t3LiquidGlassAttach(_ handle: Int64, _ cornerRadius: Double) -> Int32 {
  guard #available(macOS 26.0, *) else { return 0 }
  guard Thread.isMainThread, let host = hostView(handle) else { return -1 }
  if let glass = existingGlass(in: host) {
    glass.cornerRadius = cornerRadius
    return 1
  }
  let glass = NSGlassEffectView(frame: host.bounds)
  glass.identifier = glassIdentifier
  glass.autoresizingMask = [.width, .height]
  glass.cornerRadius = cornerRadius
  glass.style = .regular
  // Bottom of the stack, so the transparent web contents draw on top of the glass.
  host.addSubview(glass, positioned: .below, relativeTo: nil)
  return 1
}

/// Follows the overlay between its capsule and card shapes.
@_cdecl("t3_liquid_glass_set_corner_radius")
public func t3LiquidGlassSetCornerRadius(_ handle: Int64, _ cornerRadius: Double) -> Int32 {
  guard #available(macOS 26.0, *) else { return 0 }
  guard Thread.isMainThread, let host = hostView(handle), let glass = existingGlass(in: host)
  else { return -1 }
  glass.cornerRadius = cornerRadius
  return 1
}
