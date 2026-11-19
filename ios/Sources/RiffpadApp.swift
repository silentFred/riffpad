import SwiftUI
import VisionKit

@main
struct RiffpadApp: App {
    @StateObject private var model = AppModel()
    var body: some Scene {
        WindowGroup { RootView().environmentObject(model).task { await model.connect() } }
    }
}

@MainActor
final class AppModel: ObservableObject {
    enum Phase: Equatable { case finding, board(URL), unreachable(String), pairing }
    @Published var phase: Phase = .finding
    let browser = HubBrowser()

    init() {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-RiffpadForget") { HubStore.forget() }
        #endif
        browser.start()
        Task.detached { _ = try? await VoiceEngine.shared.prepare() }   // download and warm Voz early
    }

    /// Back to the paired hub: by Bonjour name first (survives a new IP address), else the last address.
    func connect() async {
        guard let hub = HubStore.hub, let token = HubStore.token else { phase = .pairing; return }
        phase = .finding
        var base = hub.lastBase
        if let name = hub.serviceName {
            for _ in 0..<3 {
                if let u = await HubBrowser.resolve(name) { base = u; break }
                try? await Task.sleep(for: .seconds(1))
            }
        }
        guard await HubStore.check(base: base, token: token) else {
            phase = .unreachable("riffpad is not answering at \(base.host() ?? base.absoluteString). Is it running on your computer, on the same network?")
            return
        }
        if base != hub.lastBase { HubStore.hub = SavedHub(serviceName: hub.serviceName, lastBase: base) }
        phase = .board(Self.boardURL(base, token))
    }

    /// Pair with a link or QR code, optionally for a hub found on the network. Returns an error to show.
    func pair(link: String, serviceName: String?) async -> String? {
        guard let parsed = HubStore.parse(link: link) else { return "That is not a riffpad link. Run `riffpad url` on your computer and copy the link." }
        var base = parsed.base
        if let serviceName, let u = await HubBrowser.resolve(serviceName) { base = u }
        guard let base else { return "Pick your computer from the list first." }
        guard await HubStore.check(base: base, token: parsed.token) else { return "riffpad at \(base.host() ?? "") did not accept that link." }
        HubStore.token = parsed.token
        HubStore.hub = SavedHub(serviceName: serviceName ?? (browser.found.count == 1 ? browser.found[0].name : nil), lastBase: base)
        phase = .board(Self.boardURL(base, parsed.token))
        return nil
    }

    func forget() { HubStore.forget(); phase = .pairing }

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
            ProgressView("Finding riffpad on your network…")
        case .board(let url):
            BoardView(url: url) { err in model.phase = .unreachable(err) }.ignoresSafeArea()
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
    @State private var selected: String?
    @State private var link = ""
    @State private var error: String?
    @State private var busy = false
    @State private var scanning = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if model.browser.found.isEmpty {
                        Label("Looking for riffpad on this network…", systemImage: "antenna.radiowaves.left.and.right").foregroundStyle(.secondary)
                    }
                    ForEach(model.browser.found) { hub in
                        Button { selected = hub.name } label: {
                            HStack { Label(hub.name, systemImage: "desktopcomputer"); Spacer(); if selected == hub.name { Image(systemName: "checkmark") } }
                        }
                    }
                } header: { Text("Your computer") } footer: { Text("Start riffpad on your computer with `riffpad start`.") }
                Section {
                    TextField("http://…:7420/?t=…", text: $link).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    if DataScannerViewController.isSupported {
                        Button { scanning = true } label: { Label("Scan the QR code", systemImage: "qrcode.viewfinder") }
                    }
                } header: { Text("Link") } footer: { Text("Once only. Run `riffpad url` on your computer, or scan the QR code from `riffpad setup`.") }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                Section {
                    Button { submit(link) } label: { busy ? AnyView(ProgressView()) : AnyView(Text("Connect").bold()) }.disabled(link.isEmpty || busy)
                }
            }
            .navigationTitle("Connect riffpad")
            .sheet(isPresented: $scanning) {
                QRScanner { code in scanning = false; link = code; submit(code) }.ignoresSafeArea()
            }
            .onAppear { if selected == nil, model.browser.found.count == 1 { selected = model.browser.found[0].name } }
            .onChange(of: model.browser.found) { _, f in if selected == nil, f.count == 1 { selected = f[0].name } }
        }
    }

    private func submit(_ s: String) {
        busy = true; error = nil
        Task { error = await model.pair(link: s, serviceName: selected); busy = false }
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
