// Starwright for macOS: the game in a window of its own, with no terminal, no browser tab and no local server.
//
// The window is WebKit, which every Mac already has, so nothing is downloaded or bundled but the game's own files.
// They are read from inside the app through an address of the app's own, starwright://game/. That address never
// changes, and WebKit keeps saved games per address, so saves stay when the app is updated.
//
// desktop/mac/build.sh makes the app. desktop/mac/test.sh makes it with check.swift added, and flies in it.
import AppKit
import UniformTypeIdentifiers
import WebKit

let scheme = "starwright"
let home = URL(string: "starwright://game/index.html")!

/// Answers starwright://game/… with files from the app, the way tests/e2e/server.mjs does over HTTP.
final class GameFiles: NSObject, WKURLSchemeHandler {
    private let root: URL
    // WebKit has to be told what a module script is, and macOS has no opinion on some of these.
    private let types = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
        "json": "application/json; charset=utf-8", "svg": "image/svg+xml", "png": "image/png", "jpg": "image/jpeg",
        "webp": "image/webp",
    ]

    init(root: URL) { self.root = root.standardizedFileURL.resolvingSymlinksInPath() }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
        let file = root.appendingPathComponent(url.path).standardizedFileURL.resolvingSymlinksInPath()
        let inside = file.path.hasPrefix(root.path + "/")
        let data = inside ? try? Data(contentsOf: file) : nil
        let headers = [
            "Content-Type": types[file.pathExtension.lowercased()] ?? "application/octet-stream",
            "Content-Length": String(data?.count ?? 0),
            "Cache-Control": "no-store",
        ]
        if data == nil { NSLog("Not in the app: %@", url.path) }
        let answer = HTTPURLResponse(url: url, statusCode: data == nil ? 404 : 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(answer)
        // The game asks with HEAD whether a screen exists before it loads it.
        if let data, task.request.httpMethod != "HEAD" { task.didReceive(data) }
        task.didFinish()
    }

    // Every answer is complete before start returns, so there is nothing to stop.
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// WebKit hands back every key the game had no use for, and macOS would answer each one with a beep.
final class Window: NSWindow {
    override func keyDown(with event: NSEvent) {}
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private(set) var window: Window!
    private(set) var web: WKWebView!
    /// Where the save panel opens: the game tells people to look in their downloads.
    var saves = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
    /// Opens a web page in the player's browser.
    var browse: (URL) -> Void = { NSWorkspace.shared.open($0) }
    private var leaving = false

    func applicationDidFinishLaunching(_ note: Notification) {
        NSApp.mainMenu = makeMenu()

        let settings = WKWebViewConfiguration()
        settings.setURLSchemeHandler(GameFiles(root: Bundle.main.resourceURL!.appendingPathComponent("game")), forURLScheme: scheme)
        settings.mediaTypesRequiringUserActionForPlayback = []
        configure(settings)

        web = WKWebView(frame: .zero, configuration: settings)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.underPageBackgroundColor = NSColor(red: 0x0b / 255, green: 0x0f / 255, blue: 0x14 / 255, alpha: 1)
        if ProcessInfo.processInfo.environment["STARWRIGHT_INSPECT"] != nil, #available(macOS 13.3, *) {
            web.isInspectable = true        // Safari > Develop > this Mac, for people working on the game
        }

        let screen = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1440, height: 900)
        window = Window(contentRect: NSRect(x: 0, y: 0, width: min(1600, screen.width * 0.9), height: min(1000, screen.height * 0.95)),
                        styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Starwright"
        window.minSize = NSSize(width: 800, height: 520)
        window.collectionBehavior = .fullScreenPrimary
        window.backgroundColor = web.underPageBackgroundColor
        window.appearance = NSAppearance(named: .darkAqua)
        window.isReleasedWhenClosed = false
        window.contentView = web
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("Starwright")       // opens where it was left
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(web)
        NSApp.activate(ignoringOtherApps: true)
        web.load(URLRequest(url: home))
        started()
    }

    // MARK: leaving

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

    /// The game saves when its page goes away. Take the page away first, and quit once WebKit has written the save.
    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        if leaving { return .terminateLater }
        leaving = true
        web.evaluateJavaScript("window.dispatchEvent(new Event('pagehide'))") { [self] _, _ in
            web.configuration.websiteDataStore.fetchDataRecords(ofTypes: [WKWebsiteDataTypeLocalStorage]) { _ in
                app.reply(toApplicationShouldTerminate: true)
            }
        }
        // A page that no longer answers must not keep the app open.
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { app.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    // MARK: links, dialogs, files

    private func isOurs(_ url: URL?) -> Bool { url?.scheme == scheme || url?.scheme == "about" || url?.scheme == "blob" }

    private func openOutside(_ url: URL?) {
        if let url, url.scheme == "https" || url.scheme == "http" { browse(url) }
    }

    func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { return decisionHandler(.download) }
        if isOurs(action.request.url) { return decisionHandler(.allow) }
        openOutside(action.request.url)
        decisionHandler(.cancel)
    }

    /// A link that asks for a new tab goes to the browser.
    func webView(_ web: WKWebView, createWebViewWith settings: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        openOutside(action.request.url)
        return nil
    }

    /// WebKit's own process can be stopped by the system. The game's autosave is at most a minute old.
    func webViewWebContentProcessDidTerminate(_ web: WKWebView) { web.load(URLRequest(url: home)) }

    func webView(_ web: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.allowedContentTypes = [.json]
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func webView(_ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }

    /// Exported saves and screenshots: ask where they go.
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.directoryURL = saves
        panel.beginSheetModal(for: window) { answer in
            guard answer == .OK, let url = panel.url else { return completionHandler(nil) }
            // The panel has asked about replacing a file, and WebKit refuses to write over one.
            try? FileManager.default.removeItem(at: url)
            completionHandler(url)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as? URLError)?.code == .cancelled { return }
        NSAlert(error: error).beginSheetModal(for: window)
    }

    // MARK: menu

    /// Only what a Mac app must have. The game has keys for nearly everything, so nothing here takes one from it: undo
    /// is left out because Cmd+Z belongs to the assembly building.
    private func makeMenu() -> NSMenu {
        let bar = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            let holder = NSMenuItem()
            holder.submenu = menu
            bar.addItem(holder)
            return menu
        }
        func item(_ title: String, _ action: Selector, _ key: String, _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            return item
        }
        _ = menu("Starwright", [
            item("About Starwright", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""), .separator(),
            item("Hide Starwright", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]), .separator(),
            item("Quit Starwright", #selector(NSApplication.terminate(_:)), "q"),
        ])
        _ = menu("Edit", [
            item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a"),
        ])
        NSApp.windowsMenu = menu("Window", [
            item("Close", #selector(NSWindow.performClose(_:)), "w"),
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        return bar
    }
}

#if !CHECK
extension App {
    func configure(_ settings: WKWebViewConfiguration) {}
    func started() {}
}
#endif

let app = App()
NSApplication.shared.delegate = app
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.run()
