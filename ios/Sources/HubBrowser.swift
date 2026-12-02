import Foundation
import Network
import os

let log = Logger(subsystem: "io.github.silentfred.riffpad", category: "app")

/// Finds RiffPad hubs on the local network (`_riffpad._tcp`, announced by the hub) and turns a
/// service name into an HTTP base URL.
@MainActor
final class HubBrowser: ObservableObject {
    struct Found: Identifiable, Hashable { let name: String; let hubId: String?; var id: String { name } }
    @Published private(set) var found: [Found] = []
    private var browser: NWBrowser?

    func start() {
        guard browser == nil else { return }
        let b = NWBrowser(for: .bonjourWithTXTRecord(type: "_riffpad._tcp", domain: nil), using: .tcp)
        b.browseResultsChangedHandler = { [weak self] results, _ in
            var list: [Found] = []
            for r in results {
                guard case let .service(name, _, _, _) = r.endpoint, !list.contains(where: { $0.name == name }) else { continue }
                var id: String?
                if case let .bonjour(txt) = r.metadata { id = txt["id"] }
                list.append(Found(name: name, hubId: id))
            }
            list.sort { $0.name < $1.name }
            Task { @MainActor in self?.found = list }
        }
        b.stateUpdateHandler = { state in log.info("bonjour browser: \(String(describing: state), privacy: .public)") }
        b.start(queue: .main)
        browser = b
    }

    func stop() { browser?.cancel(); browser = nil }

    /// Resolve a hub's name to `http://<IPv4>:<port>` by connecting to it once.
    nonisolated static func resolve(_ name: String, timeout: TimeInterval = 4) async -> URL? {
        let params = NWParameters.tcp
        (params.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options)?.version = .v4
        let conn = NWConnection(to: .service(name: name, type: "_riffpad._tcp", domain: "local.", interface: nil), using: params)
        return await withCheckedContinuation { (cont: CheckedContinuation<URL?, Never>) in
            let once = OSAllocatedUnfairLock(initialState: false)
            let finish: @Sendable (URL?) -> Void = { url in
                guard once.withLock({ done in defer { done = true }; return !done }) else { return }
                conn.cancel(); cont.resume(returning: url)
            }
            conn.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if case let .hostPort(host, port) = conn.currentPath?.remoteEndpoint {
                        var h = "\(host)"
                        if let pct = h.firstIndex(of: "%") { h = String(h[..<pct]) }
                        finish(URL(string: "http://\(h.contains(":") ? "[\(h)]" : h):\(port.rawValue)"))
                    } else { finish(nil) }
                case .failed, .cancelled: finish(nil)
                default: break
                }
            }
            conn.start(queue: .global())
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { finish(nil) }
        }
    }
}
