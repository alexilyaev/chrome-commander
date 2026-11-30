// crop-corner.swift <in.png> <out.png> <width> <height>: keeps the bottom-left
// corner, where the options page shows its version. `sips` ignores its crop
// offset, so it cannot do this.
import CoreGraphics
import Foundation
import ImageIO

let args = CommandLine.arguments
let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil)!
let image = CGImageSourceCreateImageAtIndex(source, 0, nil)!
let width = min(Int(args[3])!, image.width)
let height = min(Int(args[4])!, image.height)
let corner = image.cropping(to: CGRect(x: 0, y: image.height - height, width: width, height: height))!
let target = CGImageDestinationCreateWithURL(
  URL(fileURLWithPath: args[2]) as CFURL, "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(target, corner, nil)
CGImageDestinationFinalize(target)
