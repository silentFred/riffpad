import SwiftUI
import WebKit

/// The hub's own web app in a full-screen web view. The app adds what a Safari tab cannot do:
/// the microphone without HTTPS, Voz on the Neural Engine, and a hub found by name.
struct BoardView: UIViewRepresentable {
    let url: URL
    let hubName: String
    let onUnpair: () -> Void
    let onFail: (String) -> Void

    func makeCoordinator() -> Bridge { Bridge(hubName: hubName, onUnpair: onUnpair, onFail: onFail) }

    func makeUIView(context: Context) -> UIView {
        let config = WKWebViewConfiguration()
        // The page draws 2D items natively when it sees this (web/stage2d-native.js).
        // `-RiffPadWebInk YES` keeps the page's own canvas, to compare the two.
        if !UserDefaults.standard.bool(forKey: "RiffPadWebInk") {
            config.userContentController.addUserScript(WKUserScript(source: "window.__riffpadNativeCaps = { stage2d: true };", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "riffpadNative")
        let web = BoardWebView(frame: .zero, configuration: config)
        web.isInspectable = true                      // Safari > Develop, for measuring on the real iPad
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator            // links that leave the board (createWebViewWith below)
        web.allowsBackForwardNavigationGestures = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        // Keep the web view opaque and its scroll view as Safari has it. A non-opaque web view with a
        // disabled scroll view showed every second Pencil stroke late on an M1 iPad Pro (iPadOS 26.6);
        // the page already stops scrolling and zooming itself (touch-action, gesturestart).
        // The native 2D stage sits behind the page, which turns transparent over it.
        let root = UIView(), stage = Stage2DView()
        for v in [stage, web] as [UIView] { v.frame = root.bounds; v.autoresizingMask = [.flexibleWidth, .flexibleHeight]; root.addSubview(v) }
        stage.send = { [weak web] event in
            guard let data = try? JSONSerialization.data(withJSONObject: event), let json = String(data: data, encoding: .utf8) else { return }
            web?.evaluateJavaScript("window.__riffpadS2D?.(\(json))", completionHandler: nil)
        }
        context.coordinator.web = web
        context.coordinator.stage = stage
        context.coordinator.load(url)
        return root
    }

    func updateUIView(_ root: UIView, context: Context) {
        if context.coordinator.loadedURL != url { context.coordinator.load(url) }
    }

    final class Bridge: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
        weak var web: BoardWebView?
        weak var stage: Stage2DView?
        var loadedURL: URL?
        private let onFail: (String) -> Void
        private let onUnpair: () -> Void
        private let hubName: String
        private let recorder = Recorder()
        private var loadStart = Date()

        init(hubName: String, onUnpair: @escaping () -> Void, onFail: @escaping (String) -> Void) {
            self.hubName = hubName; self.onUnpair = onUnpair; self.onFail = onFail
            super.init()
            // The page shows where the voice model stands while a note waits for it.
            Task { @MainActor [weak self] in
                VoiceStatus.shared.onChange = { state, progress in
                    self?.web?.evaluateJavaScript("window.__riffpadVoice?.({ state: '\(state)', progress: \(progress) })", completionHandler: nil)
                }
            }
        }

        func load(_ url: URL) {
            loadedURL = url; loadStart = Date()
            web?.load(URLRequest(url: url))
        }

        // MARK: calls from web/app.js (window.webkit.messageHandlers.riffpadNative.postMessage)

        @MainActor
        func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
            guard let body = message.body as? [String: Any], let cmd = body["cmd"] as? String else { return (nil, "bad call") }
            do {
                switch cmd {
                case "start":
                    try await recorder.start { [weak self] v in
                        self?.web?.evaluateJavaScript("window.__riffpadLevel?.(\(v.isFinite ? v : 0))", completionHandler: nil)
                    }
                    Task.detached { _ = try? await VoiceEngine.shared.prepare() }   // load while the user talks
                    return (["ok": true], nil)
                case "stop":
                    let (url, ms) = try recorder.stop()
                    return (["audio": try DataURL.encode(url, mime: DataURL.mime(for: url)), "durationMs": ms], nil)
                case "transcribe":
                    guard let audio = body["audio"] as? String else { return (nil, "audio required") }
                    let file = try DataURL.decodeToFile(audio)
                    defer { try? FileManager.default.removeItem(at: file) }
                    return (try await VoiceEngine.shared.transcribe(file), nil)
                case let c where c.hasPrefix("s2d."):
                    stage2D(c, body)
                    return (["ok": true], nil)
                case "menu":
                    showMenu(at: body["rect"] as? [NSNumber])
                    return (["ok": true], nil)
                case "status":
                    let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
                    return (["shell": "ios", "version": v, "webProcessCrashes": Metrics.webProcessCrashes,
                             "voice": ["state": VoiceStatus.shared.state, "progress": VoiceStatus.shared.progress]], nil)
                default:
                    return (nil, "unknown call \(cmd)")
                }
            } catch {
                log.error("bridge \(cmd, privacy: .public): \(error.localizedDescription, privacy: .public)")
                return (nil, error.localizedDescription)
            }
        }

        // MARK: the app's own menu, opened from the page's sidebar

        @MainActor
        private func showMenu(at rect: [NSNumber]?) {
            guard let web, var top = web.window?.rootViewController else { return }
            while let next = top.presentedViewController { top = next }
            let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
            let host = loadedURL.flatMap { u in u.host().map { "\($0):\(u.port ?? 80)" } } ?? ""
            let sheet = UIAlertController(title: hubName, message: "Connected at \(host)\nRiffPad \(version)", preferredStyle: .actionSheet)
            sheet.addAction(UIAlertAction(title: "Reload the board", style: .default) { [weak web] _ in web?.reload() })
            sheet.addAction(UIAlertAction(title: "Pair with another computer…", style: .destructive) { [weak self] _ in self?.onUnpair() })
            sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            if let pop = sheet.popoverPresentationController {
                let r = rect?.map { CGFloat($0.doubleValue) } ?? []
                pop.sourceView = web
                pop.sourceRect = r.count == 4 ? CGRect(x: r[0], y: r[1], width: r[2], height: r[3]) : CGRect(x: 40, y: web.bounds.maxY - 60, width: 1, height: 1)
            }
            top.present(sheet, animated: true)
        }

        // MARK: native 2D stage (web/stage2d-native.js)

        @MainActor
        private func stage2D(_ cmd: String, _ m: [String: Any]) {
            guard let stage, let web, let id = m["id"] as? String else { return }
            func num(_ k: String) -> CGFloat { CGFloat((m[k] as? NSNumber)?.doubleValue ?? 0) }
            func rect(_ a: Any?) -> CGRect? {
                guard let v = (a as? [NSNumber])?.map({ CGFloat($0.doubleValue) }), v.count == 4 else { return nil }
                return CGRect(x: v[0], y: v[1], width: v[2], height: v[3])
            }
            func image(_ a: Any?) -> UIImage? {
                guard let s = a as? String, let comma = s.firstIndex(of: ","), let d = Data(base64Encoded: String(s[s.index(after: comma)...])) else { return nil }
                return UIImage(data: d)
            }
            if cmd == "s2d.open" {
                stage.open(id: id, docW: num("docW"), docH: num("docH"), underlay: image(m["underlay"]), stageColor: (m["stageColor"] as? String).map { UIColor(hex: $0) }, dotColor: (m["dotColor"] as? String).flatMap { $0.isEmpty ? nil : UIColor(hex: $0) })
                setTransparent(true)
                return
            }
            guard id == stage.itemId else { return }      // a message from a stage that has since closed
            switch cmd {
            case "s2d.close":
                stage.close(id: id); web.passRect = nil; setTransparent(false)
            case "s2d.layout":
                guard let r = rect(m["rect"]) else { return }
                let insets = (m["insets"] as? [NSNumber])?.map { CGFloat($0.doubleValue) } ?? [8, 0]
                web.passRect = r
                web.holes = (m["holes"] as? [Any] ?? []).compactMap(rect)
                web.blocked = m["blocked"] as? Bool ?? false
                stage.layout(rect: r, top: insets.first ?? 8, bottom: insets.last ?? 0)
            case "s2d.ui":
                stage.setUI(tool: m["tool"] as? String ?? "pen", colorHex: m["color"] as? String ?? "#ff3b30", width: max(1, num("width")), fingerDraw: m["fingerDraw"] as? Bool ?? false, shapes: m["shapes"] as? String ?? "")
            case "s2d.state":
                stage.setState(order: m["order"] as? [String] ?? [], add: m["add"] as? [[String: Any]] ?? [], pins: m["pins"] as? [[String: Any]] ?? [], underlay: image(m["underlay"]))
            case "s2d.preview":
                stage.showSnap(gesture: (m["gesture"] as? NSNumber)?.intValue ?? -1, paths: m["paths"] as? [[[Double]]] ?? [], colorHex: m["color"] as? String ?? "#ff3b30", width: max(1, num("width")))
            case "s2d.fit":
                stage.fit()
            case "s2d.view":
                stage.setView(s: max(0.01, num("s")), tx: num("tx"), ty: num("ty"))
            default: break
            }
        }

        /// See through the page to the native stage. Opaque again for everything else: the page's own
        /// canvas showed Pencil strokes late in a see-through web view (docs/NATIVE-IOS-HANDOVER.md).
        @MainActor
        private func setTransparent(_ on: Bool) {
            guard let web else { return }
            web.isOpaque = !on
            web.backgroundColor = on ? .clear : .systemBackground
            web.scrollView.backgroundColor = on ? .clear : .systemBackground
        }

        // MARK: links out of the board

        // The board is the only page this web view shows. A link to anywhere else (the Desert Ant Labs
        // credit, a link in an agent's message) opens in the browser. `target="_blank"` links arrive here;
        // without this a web view drops them silently.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction,
                     windowFeatures: WKWindowFeatures) -> WKWebView? {
            MainActor.assumeIsolated { openOutside(navigationAction.request.url) }
            return nil
        }
        // The same for a plain link the user taps that would take the board itself to another site.
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard navigationAction.navigationType == .linkActivated, navigationAction.targetFrame?.isMainFrame == true,
                  let url = navigationAction.request.url, url.host != loadedURL?.host else { return .allow }
            openOutside(url)
            return .cancel
        }
        @MainActor private func openOutside(_ url: URL?) {
            guard let url, let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) else { return }
            UIApplication.shared.open(url)
        }

        // MARK: navigation

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            // A reload forgets the page's stage: put the native one away until the page opens it again.
            MainActor.assumeIsolated {
                if let stage, let id = stage.itemId { stage.close(id: id) }
                web?.passRect = nil
                setTransparent(false)
            }
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            log.info("board loaded in \(Int(Date().timeIntervalSince(self.loadStart) * 1000)) ms")
            MainActor.assumeIsolated { recorder.prewarm() }
        }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            log.error("board did not load: \(error.localizedDescription, privacy: .public)")
            onFail(error.localizedDescription)
        }
        /// The web content process was killed, usually for memory (big models). Safari shows this as a tab
        /// reload; here it is counted, so the native question has a number.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            Metrics.webProcessCrashes += 1
            log.error("web content process ended (\(Metrics.webProcessCrashes) so far), reloading")
            webView.reload()
        }
    }
}

enum Metrics {
    static var webProcessCrashes: Int {
        get { UserDefaults.standard.integer(forKey: "riffpad.webProcessCrashes") }
        set { UserDefaults.standard.set(newValue, forKey: "riffpad.webProcessCrashes") }
    }
}

/// The page's web view. Over the native 2D stage it lets touches through to the canvas behind it,
/// except where the page floats something of its own (the tool palette, the Agent panel, a menu).
final class BoardWebView: WKWebView {
    var passRect: CGRect?
    var holes: [CGRect] = []
    var blocked = false

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        if let passRect, !blocked, passRect.contains(point), !holes.contains(where: { $0.contains(point) }) { return nil }
        return super.hitTest(point, with: event)
    }
}
