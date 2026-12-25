import AppKit
import ScreenCaptureKit
import CoreImage

func fail(_ reason:String) -> Never {
    FileHandle.standardError.write(Data((reason+"\n").utf8))
    exit(1)
}

// The only destination is a private Unix socket in the disposable scene's
// directory. Verify the exact Blender command before opening a capture stream.
func destination(_ pid:pid_t) -> String {
    var mib = [CTL_KERN,KERN_PROCARGS2,pid]
    var length = 262144
    var buffer = [UInt8](repeating:0,count:length)
    guard sysctl(&mib,3,&buffer,&length,nil,0) == 0, length > 4 else { fail("Missing Blender process") }
    let count = buffer.withUnsafeBytes { Int($0.loadUnaligned(as:Int32.self)) }
    guard count == 15 else { fail("Unexpected argument count") }
    let argv = buffer[4..<length].split(separator:0).dropFirst().prefix(count).map { String(decoding:$0,as:UTF8.self) }
    guard argv.count == count, argv[0] == "/Applications/Blender.app/Contents/MacOS/Blender",
          Array(argv[1...11]) == ["--factory-startup","--disable-autoexec","--window-geometry",
              "40","60","1100","700","--enable-event-simulate","--python-exit-code","1","--python"],
          argv[12].hasSuffix("/macos/screen.py"), argv[13] == "--",
          argv[14].hasPrefix("/private/tmp/glow-screen-"), !argv[14].dropFirst(13).contains("/")
    else { fail("Expected the disposable Glow Blender scene") }
    return argv[14]+"/video"
}

func connectVideo(_ path:String) -> FileHandle {
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let length = MemoryLayout<sockaddr_un>.size
    guard path.utf8.count < MemoryLayout.size(ofValue:addr.sun_path) else { fail("Socket path too long") }
    withUnsafeMutableBytes(of:&addr.sun_path) { $0.copyBytes(from:path.utf8) }
    let fd = socket(AF_UNIX,SOCK_STREAM,0)
    let status = withUnsafePointer(to:&addr) { p in
        p.withMemoryRebound(to:sockaddr.self,capacity:1) { connect(fd,$0,socklen_t(length)) }
    }
    guard status == 0 else { fail("Video socket unavailable") }
    return FileHandle(fileDescriptor:fd,closeOnDealloc:true)
}

final class Capture:NSObject, SCStreamOutput, SCStreamDelegate {
    let output:FileHandle
    let context = CIContext(options:[.cacheIntermediates:false])
    let color = CGColorSpace(name:CGColorSpace.sRGB)!
    let changed = NSCondition()
    var latest:CVPixelBuffer?
    var fresh = false
    init(_ output:FileHandle) { self.output = output }
    func stream(_ stream:SCStream,didStopWithError error:Error) { fail(error.localizedDescription) }
    func stream(_ stream:SCStream,didOutputSampleBuffer sample:CMSampleBuffer,of type:SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let info = (CMSampleBufferGetSampleAttachmentsArray(sample,createIfNecessary:false) as? [[SCStreamFrameInfo:Any]])?.first,
              let raw = info[.status] as? Int, raw == SCFrameStatus.complete.rawValue,
              let buffer = sample.imageBuffer else { return }
        changed.lock()
        latest = buffer
        fresh = true
        changed.signal()
        changed.unlock()
    }

    // Retain just the latest capture. Never discard an encoded reference frame.
    func serve() {
        var encoder = Encoder(VideoMode.modes[2])
        do {
            try output.write(contentsOf:Data([encoder == nil ? 0 : 1]))
            while let command = try output.read(upToCount:1)?.first {
                // Each mode has three commands: JPEG, AVC IDR and AVC delta.
                guard command < 9 else { fail("Invalid picture request") }
                let mode = VideoMode.modes[Int(command/3)]
                let operation = command%3
                changed.lock()
                let deadline = Date().addingTimeInterval(1)
                while latest == nil || (!fresh && operation != 1) {
                    if !changed.wait(until:deadline) { break }
                }
                guard let buffer = latest else {
                    changed.unlock()
                    try output.write(contentsOf:Data([0,0,0,0]))
                    continue
                }
                fresh = false
                changed.unlock()
                let start = DispatchTime.now().uptimeNanoseconds
                let data:Data = autoreleasepool {
                    let image = mode.scaled(CIImage(cvPixelBuffer:buffer).cropped(to:CGRect(x:0,y:0,width:1100,height:700)))
                    switch operation {
                    case 0:
                        guard let jpeg = context.jpegRepresentation(of:image,colorSpace:color,
                            options:[kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption:0.76])
                            else { fail("JPEG encoding failed") }
                        return jpeg
                    case 1,2:
                        if encoder?.mode.width != mode.width {
                            guard operation == 1 else { fail("Resolution change requires IDR") }
                            encoder = nil
                            encoder = Encoder(mode)
                        }
                        guard let encoder else { fail("Hardware AVC unavailable") }
                        return encoder.encode(image,key:operation == 1)
                    default: fail("Invalid picture request")
                    }
                }
                guard data.count <= 1048576 else { fail("Frame too large") }
                var elapsed = UInt32(clamping:(DispatchTime.now().uptimeNanoseconds-start)/1000).bigEndian
                var size = UInt32(data.count).bigEndian
                try output.write(contentsOf:Data(bytes:&size,count:4))
                try output.write(contentsOf:Data(bytes:&elapsed,count:4))
                try output.write(contentsOf:data)
            }
        } catch { exit(0) }
        exit(0)
    }
}

@main struct Main {
    static func main() async throws {
        _ = NSApplication.shared
        if CommandLine.arguments.last == "--check" {
            print(CGPreflightScreenCaptureAccess() ? "allowed" : "denied")
            return
        }
        guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]), pid > 1,
              let app = NSRunningApplication(processIdentifier:pid),
              app.bundleIdentifier == "org.blenderfoundation.blender",
              CGPreflightScreenCaptureAccess() else { fail("Expected capture permission and Blender PID") }
        let output = connectVideo(destination(pid))
        let list = try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
        let windows = list.windows.filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 && $0.frame.width > 500 && $0.frame.height > 300 }
        print("Blender window sizes",windows.map { $0.frame.size })
        fflush(stdout)
        guard windows.count == 1, let window = windows.first, window.frame.width == 1100,
              (700...780).contains(window.frame.height) else { fail("Expected one 1100 × 700 Blender workspace") }
        let filter = SCContentFilter(desktopIndependentWindow:window)
        let config = SCStreamConfiguration()
        config.width = 1100
        config.height = Int(window.frame.height)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        config.capturesAudio = false
        config.queueDepth = 3
        config.minimumFrameInterval = CMTime(value:1,timescale:30)
        let sink = Capture(output)
        let stream = SCStream(filter:filter,configuration:config,delegate:sink)
        try stream.addStreamOutput(sink,type:.screen,sampleHandlerQueue:DispatchQueue(label:"glow.capture"))
        try await stream.startCapture()
        DispatchQueue.global(qos:.userInitiated).async { sink.serve() }
        print("Capturing Blender",window.windowID)
        fflush(stdout)
        while !app.isTerminated && CGPreflightScreenCaptureAccess() {
            try await Task.sleep(nanoseconds:500_000_000)
            let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow,window.windowID) as? [[String:Any]]
            guard let row = rows?.first, let rect = row[kCGWindowBounds as String] as? NSDictionary,
                  CGRect(dictionaryRepresentation:rect)?.size == window.frame.size else { break }
        }
        try await stream.stopCapture()
        withExtendedLifetime(sink) {}
    }
}
