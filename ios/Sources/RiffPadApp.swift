import Combine
import SwiftUI
import VisionKit

@main
struct RiffPadApp: App {
    @StateObject private var model = AppModel()
    var body: some Scene {
        WindowGroup {
            RootView().environmentObject(model)
                .task { await model.connect() }
                // riffpad://host:port/?t=… from `riffpad url`, AirDrop, Messages or Notes: pair with it.
                .onOpenURL { url in Task { await model.open(link: url.absoluteString) } }
        }
    }
}

@MainActor
final class AppModel: ObservableObject {
    enum Phase: Equatable { case finding, board(URL), unreachable(String), pairing }
    @Published var phase: Phase = .finding
    @Published var pairError: String?
    let browser = HubBrowser()
    private var browserChanges: AnyCancellable?

    init() {
        // Views watch this model; pass on the browser's changes so the list of computers updates at once.
        browserChanges = browser.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-RiffPadForget") { HubStore.forget() }
        #endif
        browser.start()
        // Voz: with an API key already known, load it now. Otherwise only download it, and load once the
        // hub has said whether it has a key (the SDK wants the key before the first model loads).
        DesertAntKey.configure()
        Task.detached {
            if DesertAntKey.known.isEmpty { await VoiceEngine.shared.download() } else { _ = try? await VoiceEngine.shared.prepare() }
        }
    }

    /// Back to the paired hub: found on the network by its id (or name), else at the last address.
    func connect() async {
        guard let hub = HubStore.hub, let token = HubStore.token else { phase = .pairing; return }
        phase = .finding
        var base = hub.lastBase
        for _ in 0..<3 {
            // The id survives a renamed computer; the name is for hubs paired before ids existed.
            let name = browser.found.first { $0.hubId != nil && $0.hubId == hub.hubId }?.name ?? hub.serviceName
            if let name, let u = await HubBrowser.resolve(name) { base = u; break }
            try? await Task.sleep(for: .seconds(1))
        }
        guard await HubStore.check(base: base, token: token) else {
            phase = .unreachable("RiffPad is not answering at \(base.host() ?? base.absoluteString). Is it running on your computer, on the same network?")
            return
        }
        var hubId = hub.hubId, name = browser.found.first { $0.hubId != nil && $0.hubId == hub.hubId }?.name ?? hub.serviceName
        let who = await HubStore.identity(base: base, token: token)
        if hubId == nil, let who { hubId = who.id; name = who.name ?? name }
        let now = SavedHub(serviceName: name, lastBase: base, hubId: hubId)
        if now != hub { HubStore.hub = now }
        warmVoice(key: who?.dalApiKey)
        phase = .board(Self.boardURL(base, token))
    }

    /// Pair with a code from `riffpad pair` (or the agent), for a hub found on the network.
    func pair(code: String, hub: HubBrowser.Found) async -> String? {
        guard let base = await HubBrowser.resolve(hub.name) else { return "Could not reach \(hub.name). Is the iPad on the same network?" }
        var req = URLRequest(url: base.appendingPathComponent("api/pair"), timeoutInterval: 8)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["code": code, "device": UIDevice.current.name])
        guard let (data, res) = try? await URLSession.shared.data(for: req) else { return "Could not reach \(hub.name)." }
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard (res as? HTTPURLResponse)?.statusCode == 200, let token = body["token"] as? String else {
            return body["error"] as? String ?? "This version of RiffPad on your computer cannot pair with a code. Update it, or use a link."
        }
        save(base: base, token: token, name: hub.name, hubId: body["id"] as? String ?? hub.hubId)
        return nil
    }

    /// Pair with a link or QR code: http(s)://…/?t=… or riffpad://…/?t=…, optionally for a hub found on
    /// the network. Returns an error to show.
    func pair(link: String, hub: HubBrowser.Found?) async -> String? {
        guard let parsed = HubStore.parse(link: link) else { return "That is not a RiffPad link. Run `riffpad url` on your computer and copy the link." }
        // Prefer the hub the link names, found on the network now; its address in the link may be stale.
        let named = browser.found.first { (parsed.hubId != nil && $0.hubId == parsed.hubId) || $0.name == parsed.name } ?? hub
        var base = parsed.base
        if let named, let u = await HubBrowser.resolve(named.name) { base = u }
        guard let base else { return "Pick your computer from the list first." }
        guard await HubStore.check(base: base, token: parsed.token) else { return "RiffPad at \(base.host() ?? "") did not accept that link." }
        save(base: base, token: parsed.token, name: named?.name ?? parsed.name ?? (browser.found.count == 1 ? browser.found[0].name : nil), hubId: parsed.hubId ?? named?.hubId)
        return nil
    }

    /// A RiffPad link opened from outside the app: pair with it, whatever was paired before.
    func open(link: String) async {
        pairError = nil
        if let error = await pair(link: link, hub: nil) { pairError = error; phase = .pairing }
    }

    private func save(base: URL, token: String, name: String?, hubId: String?) {
        HubStore.token = token
        HubStore.hub = SavedHub(serviceName: name, lastBase: base, hubId: hubId)
        pairError = nil
        phase = .board(Self.boardURL(base, token))
        Task { warmVoice(key: await HubStore.identity(base: base, token: token)?.dalApiKey) }
    }

    /// Take the hub's Desert Ant API key (nil when the hub could not be asked), then load Voz.
    private func warmVoice(key: String?) {
        if let key { DesertAntKey.learned(key) }
        Task.detached { _ = try? await VoiceEngine.shared.prepare() }
    }

    /// The name to show for the paired computer.
    var hubName: String {
        Self.computerName(HubStore.hub?.serviceName ?? HubStore.hub?.lastBase.host() ?? "your computer")
    }

    func forget() { HubStore.forget(); phase = .pairing }

    /// A hub's Bonjour name without its "RiffPad on " prefix: just the computer. Any case, because Bonjour
    /// names ignore case and a network can keep showing an older spelling.
    static func computerName(_ service: String) -> String {
        service.replacingOccurrences(of: "riffpad on ", with: "", options: [.caseInsensitive, .anchored])
    }

    static func boardURL(_ base: URL, _ token: String) -> URL {
        var c = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        c.path = "/"; c.queryItems = [URLQueryItem(name: "t", value: token)]
        return c.url!
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        switch model.phase {
        case .finding:
            VStack(spacing: 22) {
                Image("Logo").resizable().frame(width: 132, height: 132)
                ProgressView("Finding RiffPad on your network…")
            }
        case .board(let url):
            BoardView(url: url, hubName: model.hubName, onUnpair: { model.forget() }) { err in model.phase = .unreachable(err) }.ignoresSafeArea()
        case .unreachable(let why):
            VStack(spacing: 16) {
                Image(systemName: "wifi.exclamationmark").font(.system(size: 44)).foregroundStyle(.secondary)
                Text("Can't reach your computer").font(.title2.bold())
                Text(why).multilineTextAlignment(.center).foregroundStyle(.secondary).frame(maxWidth: 460)
                HStack {
                    Button("Try again") { Task { await model.connect() } }.buttonStyle(.borderedProminent)
                    Button("Pair again") { model.forget() }.buttonStyle(.bordered)
                }
            }.padding()
        case .pairing:
            PairView()
        }
    }
}

struct PairView: View {
    @EnvironmentObject var model: AppModel
    @State private var selected: HubBrowser.Found?
    @State private var code = ""
    @State private var link = ""
    @State private var error: String?
    @State private var busy = false
    @State private var scanning = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 16) {
                        Image("Logo").resizable().frame(width: 72, height: 72)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("RiffPad").font(.title2.bold())
                            Text("Point at things instead of describing them.").font(.subheadline).foregroundStyle(.secondary)
                        }
                    }.listRowBackground(Color.clear).listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4))
                }
                Section {
                    if model.browser.found.isEmpty {
                        Label("Looking for RiffPad on this network…", systemImage: "antenna.radiowaves.left.and.right").foregroundStyle(.secondary)
                    }
                    ForEach(model.browser.found) { hub in
                        Button { selected = hub } label: {
                            HStack { Label(AppModel.computerName(hub.name), systemImage: "desktopcomputer"); Spacer(); if selected?.name == hub.name { Image(systemName: "checkmark") } }
                        }
                    }
                } header: { Text("Your computer") } footer: { Text("Start RiffPad on your computer with `riffpad start`.") }

                if let selected {
                    Section {
                        TextField("123 456", text: $code)
                            .keyboardType(.numberPad).textContentType(.oneTimeCode)
                            .font(.system(size: 28, weight: .semibold, design: .monospaced))
                            .onChange(of: code) { _, v in
                                let digits = String(v.filter(\.isNumber).prefix(6))
                                if digits != v { code = digits }
                                if digits.count == 6, !busy { submit { await model.pair(code: digits, hub: selected) } }
                            }
                        Button { submit { await model.pair(code: code, hub: selected) } } label: { busy ? AnyView(ProgressView()) : AnyView(Text("Connect").bold()) }
                            .disabled(code.count != 6 || busy)
                    } header: { Text("Code") } footer: { Text("Run `riffpad pair` on your computer, or ask your agent to connect the iPad. The code works once.") }
                }

                if let error = error ?? model.pairError { Section { Text(error).foregroundStyle(.red) } }

                Section {
                    PasteButton(payloadType: String.self) { strings in
                        guard let s = strings.first?.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
                        Task { @MainActor in link = s; submit { await model.pair(link: s, hub: selected) } }
                    }
                    if DataScannerViewController.isSupported {
                        Button { scanning = true } label: { Label("Scan the QR code", systemImage: "qrcode.viewfinder") }
                    }
                    TextField("http://…:7420/?t=…", text: $link).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                        .onSubmit { submit { await model.pair(link: link, hub: selected) } }
                } header: { Text("Or use a link") } footer: { Text("Copy the link from `riffpad url` on your Mac and paste it here, scan the QR code from `riffpad setup`, or open the riffpad:// link it prints on the iPad (AirDrop, Messages, Notes).") }
            }
            .navigationTitle("Connect RiffPad")
            .sheet(isPresented: $scanning) {
                QRScanner { found in scanning = false; link = found; submit { await model.pair(link: found, hub: selected) } }.ignoresSafeArea()
            }
            .onAppear { if selected == nil, model.browser.found.count == 1 { selected = model.browser.found[0] } }
            .onChange(of: model.browser.found) { _, f in if selected == nil, f.count == 1 { selected = f[0] } }
        }
    }

    private func submit(_ attempt: @escaping () async -> String?) {
        guard !busy else { return }
        busy = true; error = nil
        Task { error = await attempt(); busy = false; if error != nil { code = "" } }
    }
}

struct QRScanner: UIViewControllerRepresentable {
    let onCode: (String) -> Void
    func makeCoordinator() -> C { C(onCode: onCode) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        vc.delegate = context.coordinator
        try? vc.startScanning()
        return vc
    }
    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {}
    final class C: NSObject, DataScannerViewControllerDelegate {
        let onCode: (String) -> Void; var done = false
        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }
        func dataScanner(_ s: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case let .barcode(b) in items { if let v = b.payloadStringValue, v.contains("t="), !done { done = true; onCode(v) } }
        }
    }
}
