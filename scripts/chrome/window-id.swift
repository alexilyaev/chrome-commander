// Prints the window number of the first Chrome window whose title starts with
// the argument, for `screencapture -l`. Needs Screen Recording permission to
// see window titles.
import CoreGraphics

let windows = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []

for window in windows
where window[kCGWindowOwnerName as String] as? String == "Google Chrome"
  && window[kCGWindowLayer as String] as? Int == 0
  && (window[kCGWindowName as String] as? String ?? "").hasPrefix(CommandLine.arguments[1])
{
  print(window[kCGWindowNumber as String] ?? "")
  break
}
