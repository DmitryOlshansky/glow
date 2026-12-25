import AppKit
import ApplicationServices

// One short, fixed experiment. No event tap, cursor warping or global posting.
struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ text: String) { description = text }
}
func require(_ ok: Bool, _ reason: String) throws {
    if !ok { throw Failure(reason) }
}
func report(_ data: [String: Any]) {
    let bytes = try! JSONSerialization.data(withJSONObject: data)
    FileHandle.standardOutput.write(bytes + Data([10]))
}

struct Target: Decodable {
    let pid, launcher: Int32
    let width, height, x, y: Double
}

struct Window: Equatable {
    let id: CGWindowID
    let bounds: CGRect
    let scale: CGFloat

    // Blender reports bottom-left workspace pixels, excluding the native title bar.
    // Infer native pixel density from the full-width workspace.
    func point(_ t: Target) throws -> CGPoint {
        try require(t.width > 0 && t.height > 0 && bounds.width > 0 &&
                    t.x >= 0 && t.y >= 0 && t.x < t.width && t.y < t.height, "Invalid workspace")
        let density = t.width / bounds.width
        try require(abs(density - scale) < 0.02 || abs(density - 1) < 0.02, "Unexpected backing scale")
        let inset = bounds.height - t.height / density
        try require(inset >= -1 && inset <= 80, "Unexpected window decorations")
        return CGPoint(x: bounds.minX + t.x / density, y: bounds.maxY - (t.y + 1) / density)
    }
}

func window(_ app: NSRunningApplication) throws -> Window {
    let pid = app.processIdentifier
    try require(!app.isTerminated && NSWorkspace.shared.frontmostApplication == app, "Blender lost focus")
    let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID)
    let windows = (info as? [[String:Any]] ?? []).filter {
        $0[kCGWindowOwnerPID as String] as? Int32 == pid &&
        $0[kCGWindowLayer as String] as? Int == 0 &&
        ($0[kCGWindowAlpha as String] as? Double ?? 0) > 0
    }
    guard windows.count == 1, let id = windows[0][kCGWindowNumber as String] as? UInt32,
          let rect = windows[0][kCGWindowBounds as String] as? NSDictionary,
          let bounds = CGRect(dictionaryRepresentation: rect),
          let screen = NSScreen.screens.first(where: { screen in
              guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32 else { return false }
              return CGDisplayBounds(number).contains(bounds)
          }) else { throw Failure("Need one visible Blender window entirely on one display") }
    return Window(id:id,bounds:bounds,scale:screen.backingScaleFactor)
}

enum Action { case move, leftDown, leftUp, middleDown, drag, middleUp, wheel }
struct Step {
    let action: Action
    let point: CGPoint
    let delay: TimeInterval
}
func gesture(_ origin: CGPoint) -> [Step] {
    var steps = [Step(action:.move,point:origin,delay:0.1),
                 Step(action:.leftDown,point:origin,delay:0.12),
                 Step(action:.leftUp,point:origin,delay:0.06),
                 Step(action:.middleDown,point:origin,delay:0.45)]
    for i in 1...16 {
        steps.append(Step(action:.drag,point:CGPoint(x:origin.x+CGFloat(i*5),y:origin.y+CGFloat(i*2)),delay:0.022))
    }
    let end = steps.last!.point
    steps.append(Step(action:.middleUp,point:end,delay:0.04))
    steps.append(Step(action:.move,point:origin,delay:0.45))
    steps.append(Step(action:.wheel,point:origin,delay:0.15))
    return steps
}

func event(_ step: Step, previous: CGPoint) throws -> CGEvent {
    let e: CGEvent?
    if step.action == .wheel {
        e = CGEvent(scrollWheelEvent2Source:nil,units:.line,wheelCount:1,wheel1:2,wheel2:0,wheel3:0)
        e?.location = step.point
    } else {
        let kind: CGEventType
        switch step.action {
        case .move: kind = .mouseMoved
        case .leftDown: kind = .leftMouseDown
        case .leftUp: kind = .leftMouseUp
        case .middleDown: kind = .otherMouseDown
        case .drag: kind = .otherMouseDragged
        case .middleUp: kind = .otherMouseUp
        case .wheel: throw Failure("Invalid mouse event")
        }
        let middle = step.action == .middleDown || step.action == .drag || step.action == .middleUp
        e = CGEvent(mouseEventSource:nil,mouseType:kind,mouseCursorPosition:step.point,mouseButton:middle ? .center : .left)
        if step.action == .drag || step.action == .move {
            e?.setIntegerValueField(.mouseEventDeltaX,value:Int64(step.point.x - previous.x))
            e?.setIntegerValueField(.mouseEventDeltaY,value:Int64(step.point.y - previous.y))
        } else { e?.setIntegerValueField(.mouseEventClickState,value:1) }
    }
    guard let result = e else { throw Failure("Could not construct event") }
    result.flags = []
    return result
}

// Keep cleanup independent of validation so a lost focus cannot leave a drag active.
func execute(_ steps: [Step], validate: (Step) throws -> Void,
             send: (Step,CGPoint) throws -> Void) throws {
    guard var last = steps.first?.point else { return }
    var release: Action?
    defer {
        if let up = release { try? send(Step(action:up,point:last,delay:0),last) }
    }
    for step in steps {
        try validate(step)
        try send(step,last)
        last = step.point
        switch step.action {
        case .leftDown: release = .leftUp
        case .middleDown: release = .middleUp
        case .leftUp,.middleUp: release = nil
        default: break
        }
    }
}

func launchedBy(_ pid: pid_t, _ launcher: pid_t) -> Bool {
    var info = kinfo_proc()
    var length = MemoryLayout<kinfo_proc>.size
    var mib = [CTL_KERN,KERN_PROC,KERN_PROC_PID,pid]
    return sysctl(&mib,4,&info,&length,nil,0) == 0 && length > 0 &&
        launcher > 1 && info.kp_eproc.e_ppid == launcher
}

// LaunchServices starts us independently. Verify the launcher's child and the
// exact disposable startup script before considering any window for input.
func isProbe(_ pid: pid_t) -> Bool {
    guard let path = Bundle.main.path(forResource:"scene",ofType:"py") else { return false }
    var mib = [CTL_KERN,KERN_PROCARGS2,pid]
    var length = 262144
    var buffer = [UInt8](repeating:0,count:length)
    guard sysctl(&mib,3,&buffer,&length,nil,0) == 0, length > 4 else { return false }
    let count = buffer.withUnsafeBytes { Int($0.loadUnaligned(as:Int32.self)) }
    guard count == 14 else { return false }
    let argv = buffer[4..<length].split(separator:0).dropFirst().prefix(count).map { String(decoding:$0,as:UTF8.self) }
    return argv.count == count && Array(argv[1...11]) == [
        "--factory-startup","--disable-autoexec","--window-geometry","40","60","1100","700",
        "--python-exit-code","1","--python",path
    ] && argv[12] == "--"
}

func run(_ t: Target, live: Bool) throws {
    guard t.pid > 1, launchedBy(t.pid,t.launcher), isProbe(t.pid), let app = NSRunningApplication(processIdentifier:t.pid),
          app.bundleIdentifier == "org.blenderfoundation.blender",
          app.executableURL?.path == "/Applications/Blender.app/Contents/MacOS/Blender"
    else { throw Failure("Unexpected target application") }
    let original = try window(app)
    let start = try original.point(t)
    let steps = gesture(start)
    try require(steps.allSatisfy { original.bounds.insetBy(dx:8,dy:8).contains($0.point) }, "Outside window")
    report(["window":original.id,"scale":original.scale,"steps":steps.count,"live":live])
    if !live { report(["inspected":true]); return }
    try require(CGPreflightPostEventAccess(), "Event posting permission missing")
    var stopped = false
    let sources = [SIGINT,SIGTERM].map { number -> DispatchSourceSignal in
        signal(number,SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal:number,queue:.main)
        source.setEventHandler { stopped = true }
        source.resume()
        return source
    }
    defer { for source in sources { source.cancel() } }
    let deadline = ProcessInfo.processInfo.systemUptime + 4
    try execute(steps,validate: { step in
        RunLoop.current.run(until: Date(timeIntervalSinceNow:step.delay))
        try require(!stopped && launchedBy(t.pid,t.launcher) && ProcessInfo.processInfo.systemUptime < deadline, "Experiment expired")
        let now = try window(app)
        try require(now == original && CGPreflightPostEventAccess(), "Window or permission changed")
    },send: { step,last in
        try require(!app.isTerminated && launchedBy(t.pid,t.launcher), "Target exited")
        let e = try event(step,previous:last)
        e.setIntegerValueField(.mouseEventWindowUnderMousePointer,value:Int64(original.id))
        e.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent,value:Int64(original.id))
        e.setIntegerValueField(.eventTargetUnixProcessID,value:Int64(t.pid))
        e.postToPid(t.pid)
    })
    report(["posted":steps.count])
}

do {
    switch CommandLine.arguments.dropFirst().first {
    case "--check":
        report(["post":CGPreflightPostEventAccess()])
    case "--test":
        let w = Window(id:1,bounds:CGRect(x:-1400,y:20,width:1280,height:830),scale:2)
        let p = try w.point(Target(pid:2,launcher:3,width:2560,height:1600,x:1280,y:799))
        try require(p == CGPoint(x:-760,y:450), "Retina conversion")
        let steps = gesture(p)
        try require(steps.filter { $0.action == .drag }.count == 16 && steps.last?.action == .wheel, "Gesture")
        let bad = Target(pid:2,launcher:3,width:2560,height:1600,x:2560,y:0)
        try require((try? w.point(bad)) == nil, "Out-of-bounds point")
        var actions = [Action]()
        do {
            try execute(steps,validate: { step in
                if step.action == .drag { throw Failure("Simulated focus loss") }
            },send: { step,_ in actions.append(step.action) })
        } catch let e as Failure where e.description == "Simulated focus loss" {}
        try require(actions == [.move,.leftDown,.leftUp,.middleDown,.middleUp], "Release on focus loss")
        report(["geometry":"ok","gesture":"ok","release":"ok"])
    case "--inspect","--live":
        let input = FileHandle.standardInput.readDataToEndOfFile()
        let t = try JSONDecoder().decode(Target.self,from:input)
        try run(t,live:CommandLine.arguments[1] == "--live")
    default: throw Failure("Expected --check, --test, --inspect or --live")
    }
} catch {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(1)
}
