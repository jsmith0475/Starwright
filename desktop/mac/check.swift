// Flies in the app and reports what works. Built in by test.sh only, never into the app people get.
//
// Two runs: `play` starts a program, launches a rocket with real key events, exports the save and quits in flight.
// `resume` opens the app again and finds the same flight. The check app has an identifier of its own, so it never
// touches the saves of the real one.
import AppKit
import WebKit

private let env = ProcessInfo.processInfo.environment
private let out = URL(fileURLWithPath: env["CHECK_OUT"] ?? NSTemporaryDirectory())
private var problems = 0

private func check(_ good: Bool, _ what: String) {
    print("  \(good ? "✓" : "✗") \(what)")
    if !good { problems += 1 }
}

extension App {
    func configure(_ settings: WKWebViewConfiguration) {
        // Keeps whatever the page complains about.
        settings.userContentController.addUserScript(WKUserScript(source: """
            window.__complaints = [];
            const plain = console.error;
            console.error = (...a) => { window.__complaints.push(a.map(x => x && x.stack || String(x)).join(' ')); plain(...a); };
            addEventListener('error', e => window.__complaints.push(e.message || 'could not load ' + (e.target.src || e.target.href)), true);
            addEventListener('unhandledrejection', e => window.__complaints.push(String(e.reason && e.reason.stack || e.reason)));
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func started() {
        setvbuf(stdout, nil, _IOLBF, 0)
        // Not on the main queue: a stuck app must not hold up its own time limit.
        DispatchQueue.global().asyncAfter(deadline: .now() + 180) { print("  ✗ finished within three minutes"); exit(1) }
        Task { @MainActor in
            do { if env["CHECK"] == "resume" { try await resume() } else { try await play() } }
            catch { check(false, "the run reached its end: \(error)") }
            for line in (try? await js("return window.__complaints") as? [String]) ?? [] { check(false, "no complaint in the console: \(line)") }
            // Quitting ends with exit code 0 whatever happened here, so a file says how it went.
            try? String(problems).write(to: out.appendingPathComponent("problems"), atomically: true, encoding: .utf8)
            // The way the menu calls it. Called from this task, quitting would wait for the task to end, and never does.
            NSApp.perform(#selector(NSApplication.terminate(_:)), with: nil, afterDelay: 0)
        }
    }

    // MARK: the two runs

    @MainActor private func play() async throws {
        try await ready()
        let kept = try await js("return Object.keys(localStorage).filter(k => k.includes('save'))") as? [String]
        check(kept == [], "a new player starts with nothing saved")
        check(try await yes("return !!window.__sw.app.renderer && window.__sw.app.renderer.capabilities.isWebGL2"), "WebGL 2 draws")
        await pause(2)
        try await picture("1-title")

        try await click("[data-action=\"new\"]")
        try await click(".sw-mode[data-mode=\"sandbox\"]")
        try await click(".sw-modal .sw-btn.primary")
        try await until("the Flight Center opens", "window.__sw.app.currentName === 'hub'")
        await pause(2)
        try await picture("2-flight-center")

        try await click(".sw-card[data-goto=\"launch\"]")
        try await click(".sw-item[data-craft=\"Skylark II\"]")
        try await click("[data-action=\"launch\"]")
        try await until("the rocket stands on the pad", "window.__sw.app.currentName === 'flight' && window.__sw.world && window.__sw.world.active")
        let pool = try await js("const { getPool } = await import('./js/render/workpool.js'); const p = getPool(); return [p.workers.filter(w => w.ready).length, p.failed ? 1 : 0]") as? [Int] ?? []
        check(pool.first ?? 0 > 0 && pool.last == 0, "terrain is made in the background, by \(pool.first ?? 0) workers")
        await pause(4)
        try await picture("3-pad")

        // Real keys through the window, the way they come from the keyboard.
        press("z", 6)
        try await until("Z opens the throttle", "window.__sw.world.active.ctrl.throttle === 1")
        press(" ", 49)
        try await until("Space lights the engine", "window.__sw.world.active.thrust > 0")
        try await until("the rocket climbs", "window.__sw.world.active.altitude > 500")
        try await picture("4-climb")
        let from = try await js("return window.__sw.app.frame") as? Double ?? 0
        await pause(5)
        let rate = ((try await js("return window.__sw.app.frame") as? Double ?? 0) - from) / 5
        let size = web.convertToBacking(web.bounds).size
        check(rate > 25, "it runs smoothly: \(Int(rate.rounded())) pictures a second in a window of \(Int(size.width)) × \(Int(size.height))")

        saves = out
        // An exported save goes through the same link and the same panel as from the menu. The player takes a while.
        let file = out.appendingPathComponent("export.json")
        try? FileManager.default.removeItem(at: file)
        _ = try await js("const { downloadText } = await import('./js/ui/careerui.js'); downloadText('export.json', window.__sw.career.exportSave())")
        await pause(4)
        if let panel = window.attachedSheet as? NSSavePanel {
            check(panel.nameFieldStringValue.hasPrefix("export"), "exporting a save asks where to put it")
            window.endSheet(panel, returnCode: .OK)
            await pause(2)
        } else { check(false, "exporting a save asks where to put it") }
        let saved = (try? Data(contentsOf: file)).flatMap { try? JSONSerialization.jsonObject(with: $0) }
        check(saved != nil, "the exported save is a whole file")

        // Paused, so the moment written down is the moment saved. Then straight to quitting, with no time to spare.
        let now = try await js("""
            const w = window.__sw.world; window.__sw.app.flight.setPaused?.(true);
            window.__sw.app.current.update = () => {};
            return JSON.stringify({ ut: w.ut, name: w.active.name, altitude: w.active.altitude });
            """) as? String ?? ""
        try now.write(to: out.appendingPathComponent("flight.json"), atomically: true, encoding: .utf8)
    }

    @MainActor private func resume() async throws {
        try await ready()
        struct Flight: Decodable { let ut: Double; let name: String; let altitude: Double }
        let before = try JSONDecoder().decode(Flight.self, from: Data(contentsOf: out.appendingPathComponent("flight.json")))
        let save = try await js("return localStorage.getItem('starwright.save.v1')") as? String
        check(save != nil, "the program is still there after quitting")
        guard let save, let all = try JSONSerialization.jsonObject(with: Data(save.utf8)) as? [String: Any] else { return }
        let ut = all["ut"] as? Double ?? (all["career"] as? [String: Any])?["ut"] as? Double ?? -1
        check(abs(ut - before.ut) < 0.5, "saved at the moment of quitting: \(before.name) at \(Int(before.altitude)) m, \(String(format: "%.1f", ut)) s against \(String(format: "%.1f", before.ut)) s")
        await pause(1)
        try await picture("5-back-again")

        // A link to the web belongs in the browser, and the game stays where it is.
        var asked: [URL] = []
        browse = { asked.append($0) }
        for target in ["_blank", "_self"] {
            _ = try await js("const a = document.createElement('a'); a.href = 'https://example.org/'; a.target = '\(target)'; document.body.append(a); a.click(); a.remove()")
            await pause(0.5)
        }
        check(asked.map(\.host) == ["example.org", "example.org"] && web.url == home, "links to the web go to the browser")

        // Undo in the assembly building: the menu must leave Cmd+Z alone.
        _ = try await js("window.__keys = []; addEventListener('keydown', e => __keys.push([e.metaKey, e.code].join(' ')))")
        press("z", 6, .command)
        await pause(0.5)
        check(try await js("return __keys") as? [String] == ["true KeyZ"], "Cmd+Z reaches the game")

        // Importing. Nothing can choose a file in Apple's panel but a hand, so this one says Cancel.
        _ = try await js("const { pickTextFile } = await import('./js/ui/careerui.js'); pickTextFile().then(f => { window.__picked = f ? 'a file' : 'nothing'; })")
        await pause(1)
        if let panel = window.attachedSheet as? NSOpenPanel {
            window.endSheet(panel, returnCode: .cancel)
            try await until("importing a save asks for the file, and Cancel is heard", "window.__picked === 'nothing'", seconds: 5)
        } else { check(false, "importing a save asks for the file") }
    }

    // MARK: hands and eyes

    private func js(_ body: String) async throws -> Any? { try await web.callAsyncJavaScript(body, arguments: [:], in: nil, contentWorld: .page) }
    private func yes(_ body: String) async throws -> Bool { (try await js(body) as? Bool) ?? false }
    private func pause(_ seconds: Double) async { try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9)) }

    private struct Late: Error, CustomStringConvertible { let description: String }

    @MainActor private func until(_ what: String?, _ test: String, seconds: Double = 60) async throws {
        let end = Date().addingTimeInterval(seconds)
        while !((try? await yes("return !!(\(test))")) ?? false) {
            if Date() > end { throw Late(description: "waited \(Int(seconds)) s for: \(what ?? test)") }
            await pause(0.1)
        }
        if let what { check(true, what) }
    }

    @MainActor private func ready() async throws {
        try await until("the game starts", "document.body && document.body.dataset.ready === '1'")
    }

    @MainActor private func click(_ selector: String) async throws {
        let quoted = String(data: try JSONEncoder().encode(selector), encoding: .utf8)!
        try await until(nil, "document.querySelector(\(quoted))")
        _ = try await js("document.querySelector(\(quoted)).click()")
        await pause(0.4)
    }

    private func press(_ key: String, _ code: UInt16, _ modifiers: NSEvent.ModifierFlags = []) {
        for kind in [NSEvent.EventType.keyDown, .keyUp] {
            NSApp.sendEvent(NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: modifiers, timestamp: ProcessInfo.processInfo.systemUptime,
                                              windowNumber: window.windowNumber, context: nil, characters: key, charactersIgnoringModifiers: key,
                                              isARepeat: false, keyCode: code)!)
        }
    }

    @MainActor private func picture(_ name: String) async throws {
        let image = try await web.takeSnapshot(configuration: nil)
        guard let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return }
        try png.write(to: out.appendingPathComponent(name + ".png"))
    }
}
