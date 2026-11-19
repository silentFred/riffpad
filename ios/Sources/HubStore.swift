import Foundation
import Security

/// The hub this iPad is paired with: its Bonjour name (so a new IP address does not break it),
/// the last address that worked, and the access token (in the Keychain).
struct SavedHub: Codable, Equatable {
    var serviceName: String?
    var lastBase: URL
}

enum HubStore {
    private static let key = "riffpad.hub"
    private static let account = "riffpad-token"

    static var hub: SavedHub? {
        get { UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(SavedHub.self, from: $0) } }
        set {
            if let newValue, let data = try? JSONEncoder().encode(newValue) { UserDefaults.standard.set(data, forKey: key) }
            else { UserDefaults.standard.removeObject(forKey: key) }
        }
    }

    static var token: String? {
        get {
            var out: AnyObject?
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: account,
                                    kSecReturnData as String: true]
            guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
            return String(data: d, encoding: .utf8)
        }
        set {
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: account]
            SecItemDelete(q as CFDictionary)
            guard let newValue else { return }
            var add = q
            add[kSecValueData as String] = Data(newValue.utf8)
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            SecItemAdd(add as CFDictionary, nil)
        }
    }

    static func forget() { hub = nil; token = nil }

    /// A riffpad link (`http://pc:7420/?t=…`, the HTTPS one from the QR code, or a bare token) split into
    /// an HTTP base and the token. The HTTPS link maps to HTTP on the default port pair (port - 23).
    static func parse(link raw: String) -> (base: URL?, token: String)? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let c = URLComponents(string: s), let host = c.host,
              let t = c.queryItems?.first(where: { $0.name == "t" })?.value, !t.isEmpty else {
            return s.range(of: #"^[A-Za-z0-9_-]{16,64}$"#, options: .regularExpression) != nil ? (nil, s) : nil
        }
        var port = c.port ?? 7420
        if c.scheme == "https" { port -= 23 }
        return (URL(string: "http://\(host.contains(":") ? "[\(host)]" : host):\(port)"), t)
    }

    /// True when the hub at `base` accepts `token`.
    static func check(base: URL, token: String) async -> Bool {
        var req = URLRequest(url: base.appendingPathComponent("api/items"), timeoutInterval: 5)
        req.setValue(token, forHTTPHeaderField: "x-riffpad-token")
        guard let (_, res) = try? await URLSession.shared.data(for: req) else { return false }
        return (res as? HTTPURLResponse)?.statusCode == 200
    }
}
