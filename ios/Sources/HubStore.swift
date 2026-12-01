import Foundation
import Security

/// The hub this iPad is paired with: its Bonjour name (so a new IP address does not break it),
/// the last address that worked, and the access token (in the Keychain).
struct SavedHub: Codable, Equatable {
    var serviceName: String?
    var lastBase: URL
    var hubId: String? = nil      // the hub's fixed id from its Bonjour record (see `hubId` in src/hub.js)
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

    /// A RiffPad link split into an HTTP base, the token, and the hub's name and id when the link has them.
    /// Takes `http://pc:7420/?t=…`, the HTTPS one from the QR code (HTTP is on port - 23), the app link
    /// `riffpad://pc:7420/?t=…&name=…&id=…`, or a bare token.
    static func parse(link raw: String) -> (base: URL?, token: String, name: String?, hubId: String?)? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let c = URLComponents(string: s), let host = c.host,
              let t = c.queryItems?.first(where: { $0.name == "t" })?.value, !t.isEmpty else {
            return s.range(of: #"^[A-Za-z0-9_-]{16,64}$"#, options: .regularExpression) != nil ? (nil, s, nil, nil) : nil
        }
        var port = c.port ?? 7420
        if c.scheme == "https" { port -= 23 }
        let q = { (k: String) in c.queryItems?.first(where: { $0.name == k })?.value }
        return (URL(string: "http://\(host.contains(":") ? "[\(host)]" : host):\(port)"), t, q("name"), q("id"))
    }

    /// The hub's fixed id and name (for apps paired before hubs had ids) and its Desert Ant API key, if any.
    static func identity(base: URL, token: String) async -> (id: String, name: String?, dalApiKey: String)? {
        var req = URLRequest(url: base.appendingPathComponent("api/status"), timeoutInterval: 5)
        req.setValue(token, forHTTPHeaderField: "x-riffpad-token")
        guard let (data, _) = try? await URLSession.shared.data(for: req),
              let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let id = j["id"] as? String else { return nil }
        return (id, j["name"] as? String, j["dalApiKey"] as? String ?? "")
    }

    /// True when the hub at `base` accepts `token`.
    static func check(base: URL, token: String) async -> Bool {
        var req = URLRequest(url: base.appendingPathComponent("api/items"), timeoutInterval: 5)
        req.setValue(token, forHTTPHeaderField: "x-riffpad-token")
        guard let (_, res) = try? await URLSession.shared.data(for: req) else { return false }
        return (res as? HTTPURLResponse)?.statusCode == 200
    }
}
