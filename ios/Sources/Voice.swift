import AVFoundation
import DesertAnt
import Foundation
import os
import Voz

/// Records voice notes with the iPad microphone. No HTTPS and no certificate: the app asks for the
/// microphone once.
@MainActor
final class Recorder {
    private var recorder: AVAudioRecorder?
    private var prepared: AVAudioRecorder?
    private var meter: Timer?
    private var started = Date()

    private func makeRecorder() throws -> AVAudioRecorder {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("note-\(UUID().uuidString).m4a")
        let r = try AVAudioRecorder(url: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ])
        r.isMeteringEnabled = true
        return r
    }

    /// Get a recorder ready before the user taps the mic, so the first word is not lost while one is
    /// set up. Only once the microphone is allowed: this must never be what asks for it.
    func prewarm() {
        guard prepared == nil, recorder == nil, AVAudioApplication.shared.recordPermission == .granted else { return }
        try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
        if let r = try? makeRecorder(), r.prepareToRecord() { prepared = r }
    }

    func start(level: @escaping (Float) -> Void) async throws {
        let t0 = Date()
        guard await AVAudioApplication.requestRecordPermission() else {
            throw Failure("Microphone access is off. Turn it on in Settings > riffpad.")
        }
        // Off the main thread: activating the session can block for a moment.
        try await Task.detached {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
            try session.setActive(true)
        }.value
        let r = try prepared ?? makeRecorder()
        prepared = nil
        guard r.record() else { throw Failure("The microphone did not start") }
        recorder = r; started = Date()
        log.info("recording started \(Int(Date().timeIntervalSince(t0) * 1000)) ms after the tap")
        meter = Timer.scheduledTimer(withTimeInterval: 1 / 15, repeats: true) { _ in
            MainActor.assumeIsolated {
                guard let r = self.recorder else { return }
                r.updateMeters()
                level(pow(10, r.averagePower(forChannel: 0) / 20) * 4)   // dBFS -> 0...1-ish, like the web meter
            }
        }
    }

    /// Stops and returns the clip. A debug launch argument can swap in a file, so the Simulator can be tested
    /// without speaking: `-RiffpadFakeAudio /path/to/clip.wav`.
    func stop() throws -> (url: URL, durationMs: Int) {
        meter?.invalidate(); meter = nil
        guard let r = recorder else { throw Failure("Not recording") }
        r.stop(); recorder = nil
        Task.detached { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        let ms = Int(Date().timeIntervalSince(started) * 1000)
        prewarm()      // ready for the next note
        #if DEBUG
        if let fake = UserDefaults.standard.string(forKey: "RiffpadFakeAudio") { return (URL(fileURLWithPath: fake), max(ms, 1000)) }
        #endif
        return (r.url, ms)
    }
}

/// The Desert Ant API key (License 1.2: free, from platform.desertant.com). It comes from the build
/// (`DAL_API_KEY` in Secrets.xcconfig, see ios/README.md) or from the hub's `desertAntKey` setting, which
/// the app remembers. The SDK wants it before the first model loads, and works without one for trying out.
enum DesertAntKey {
    private static let stored = "riffpad.dalApiKey"
    private static let configured = OSAllocatedUnfairLock(initialState: "")

    static var known: String {
        if let k = Bundle.main.object(forInfoDictionaryKey: "DAL_API_KEY") as? String, !k.isEmpty { return k }
        return UserDefaults.standard.string(forKey: stored) ?? ""
    }

    static func configure() {
        let key = known
        guard !key.isEmpty, configured.withLock({ last in defer { last = key }; return last != key }) else { return }
        DesertAnt.configure(apiKey: key)
    }

    /// The key the paired hub has, or "" when it has none.
    static func learned(_ key: String) {
        UserDefaults.standard.set(key, forKey: stored)
        configure()
    }
}

/// Where the voice model stands, for the page to show while a note waits ("Getting the voice model… 40%").
@MainActor
final class VoiceStatus {
    static let shared = VoiceStatus()
    private(set) var state = "idle"        // idle, downloading, loading, ready
    private(set) var progress = 0.0
    var onChange: ((String, Double) -> Void)?
    func set(_ state: String, _ progress: Double = 0) {
        guard state != self.state || abs(progress - self.progress) >= 0.01 else { return }
        self.state = state; self.progress = progress
        onChange?(state, progress)
    }
}

/// Voz on the Neural Engine. Loaded once and kept; the first load after the download prepares the model
/// for the Neural Engine (10-30 s), later loads take about 0.2 s.
actor VoiceEngine {
    static let shared = VoiceEngine()
    private var loading: Task<Voz, Error>?
    private var downloading: Task<Void, Never>?
    private(set) var loadMs: Int?

    private static func report(_ p: DownloadProgress) {
        let f = p.fraction
        Task { @MainActor in VoiceStatus.shared.set(f < 1 ? "downloading" : "loading", f) }
    }

    /// Fetch the model without loading it: used before the app knows whether the hub has an API key.
    func download() async {
        if let downloading { return await downloading.value }
        guard loading == nil, !Voz.isDownloaded() else { return }
        let t = Task { _ = try? await Voz.download { p in Self.report(p) } }
        downloading = t
        await t.value
        downloading = nil
    }

    func prepare() async throws -> Voz {
        if let loading { return try await loading.value }
        let t = Task { () throws -> Voz in
            await self.downloading?.value
            DesertAntKey.configure()
            let t0 = Date()
            await MainActor.run { VoiceStatus.shared.set(Voz.isDownloaded() ? "loading" : "downloading") }
            let voz = try await Voz { p in Self.report(p) }
            let ms = Int(Date().timeIntervalSince(t0) * 1000)
            log.info("voz ready in \(ms) ms")
            await self.setLoadMs(ms)
            await MainActor.run { VoiceStatus.shared.set("ready", 1) }
            return voz
        }
        loading = t
        do { return try await t.value } catch { loading = nil; await MainActor.run { VoiceStatus.shared.set("idle") }; throw error }
    }
    private func setLoadMs(_ ms: Int) { loadMs = ms }

    /// The transcript in the shape the hub takes from a client (`clientTranscript` in src/hub.js).
    func transcribe(_ url: URL) async throws -> [String: Any] {
        let voz = try await prepare()
        let t0 = Date()
        let r = try await voz.transcribe(url)
        let ms = Int(Date().timeIntervalSince(t0) * 1000)
        log.info("voz: \(String(format: "%.1f", r.duration)) s of audio in \(ms) ms (\(String(format: "%.0f", r.realtimeFactor))x)")
        return [
            "text": r.text.trimmingCharacters(in: .whitespacesAndNewlines),
            "words": r.words.map { ["text": $0.text, "start": $0.start, "end": $0.end] as [String: Any] },
            "durationSec": r.duration, "ms": ms, "loadMs": loadMs ?? 0,
        ]
    }
}

struct Failure: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// `data:audio/mp4;base64,…` <-> files.
enum DataURL {
    static func encode(_ url: URL, mime: String) throws -> String {
        "data:\(mime);base64," + (try Data(contentsOf: url)).base64EncodedString()
    }
    static func decodeToFile(_ s: String) throws -> URL {
        guard s.hasPrefix("data:"), let comma = s.firstIndex(of: ","), let data = Data(base64Encoded: String(s[s.index(after: comma)...])) else {
            throw Failure("Not an audio data URL")
        }
        let mime = s[s.index(s.startIndex, offsetBy: 5)..<comma].split(separator: ";").first.map(String.init) ?? "audio/mp4"
        let ext = ["audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/aac": "aac", "audio/webm": "webm",
                   "video/quicktime": "mov", "video/mp4": "mp4"][mime] ?? "m4a"
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("clip-\(UUID().uuidString).\(ext)")
        try data.write(to: url)
        return url
    }
    static func mime(for url: URL) -> String {
        ["wav": "audio/wav", "mp3": "audio/mpeg", "aac": "audio/aac", "caf": "audio/x-caf"][url.pathExtension.lowercased()] ?? "audio/mp4"
    }
}
