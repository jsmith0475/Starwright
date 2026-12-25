// Draws the app's icon: the star from the game's page icon (index.html), on the same dark tile.
//   swift icon.swift Starwright.iconset      then: iconutil -c icns Starwright.iconset
import AppKit

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

func draw(_ pixels: Int) -> Data {
    let picture = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4,
                                   hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: picture)
    // The page icon is 32 by 32 with y pointing down. macOS wants some air around the tile.
    let move = NSAffineTransform()
    move.scale(by: CGFloat(pixels) / 1024)
    move.translateX(by: 100, yBy: 924)
    move.scaleX(by: 824 / 32, yBy: -824 / 32)
    move.concat()
    NSColor(red: 0x14 / 255, green: 0x1a / 255, blue: 0x22 / 255, alpha: 1).setFill()
    NSBezierPath(roundedRect: NSRect(x: 0, y: 0, width: 32, height: 32), xRadius: 7.2, yRadius: 7.2).fill()
    let star = NSBezierPath()
    func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: x, y: y) }
    star.move(to: point(16, 3))
    star.curve(to: point(29, 16), controlPoint1: point(17, 11), controlPoint2: point(21, 15))
    star.curve(to: point(16, 29), controlPoint1: point(21, 17), controlPoint2: point(17, 21))
    star.curve(to: point(3, 16), controlPoint1: point(15, 21), controlPoint2: point(11, 17))
    star.curve(to: point(16, 3), controlPoint1: point(11, 15), controlPoint2: point(15, 11))
    star.close()
    NSColor(red: 0x39 / 255, green: 0xd0 / 255, blue: 0xc0 / 255, alpha: 1).setFill()
    star.fill()
    NSGraphicsContext.current?.flushGraphics()
    return picture.representation(using: .png, properties: [:])!
}

for size in [16, 32, 128, 256, 512] {
    try draw(size).write(to: folder.appendingPathComponent("icon_\(size)x\(size).png"))
    try draw(size * 2).write(to: folder.appendingPathComponent("icon_\(size)x\(size)@2x.png"))
}
