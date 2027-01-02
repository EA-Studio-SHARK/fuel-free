import AppKit
let image = NSImage(contentsOfFile:"assets/logo.svg")!
for n in [16,32,128,256,512] {
    for scale in [1,2] {
        let w = n*scale
        let canvas = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:w,pixelsHigh:w,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep:canvas)
        image.draw(in:NSRect(x:0,y:0,width:w,height:w))
        NSGraphicsContext.restoreGraphicsState()
        let name = "icon_\(n)x\(n)" + (scale == 2 ? "@2x" : "") + ".png"
        let data = canvas.representation(using:.png,properties:[:])!
        try data.write(to:URL(fileURLWithPath:CommandLine.arguments[1]+"/"+name))
    }
}
