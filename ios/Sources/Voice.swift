import AVFoundation
import Foundation
import os
import Voz

/// Records voice notes with the iPad microphone. No HTTPS and no certificate: the app asks for the
/// microphone once.
@MainActor
final class Recorder {
    private var recorder: AVAudioRecorder?
    private var meter: Timer?
    private var started = Date()

    func start(level: @escaping (Float) -> Void) async throws {
        guard await AVAudioApplication.requestRecordPermission() else {
            throw Failure("Microphone access is off. Turn it on in Settings > riffpad.")
        }
        // Off the main thread: activating the session can block for a moment.
        try await Task.detached {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
            try session.setActive(true)
        }.value
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("note-\(UUID().uuidString).m4a")
        let r = try AVAudioRecorder(url: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ])
        r.isMeteringEnabled = true
        guard r.record() else { throw Failure("The microphone did not start") }
        recorder = r; started = Date()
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
        #if DEBUG
        if let fake = UserDefaults.standard.string(forKey: "RiffpadFakeAudio") { return (URL(fileURLWithPath: fake), max(ms, 1000)) }
        #endif
        return (r.url, ms)
    }
}

/// Voz on the Neural Engine. Loaded once and kept; the first load after the download prepares the model
/// for the Neural Engine (10-30 s), later loads take about 0.2 s.
actor VoiceEngine {
    static let shared = VoiceEngine()
    private var loading: Task<Voz, Error>?
    private(set) var loadMs: Int?

    func prepare() async throws -> Voz {
        if let loading { return try await loading.value }
        let t = Task { () throws -> Voz in
            let t0 = Date()
            let step = OSAllocatedUnfairLock(initialState: -1)
            let voz = try await Voz { p in
                let pct = Int(p.fraction * 10) * 10
                if step.withLock({ last in defer { last = pct }; return pct != last }) { log.info("voz download \(pct)%") }
            }
            let ms = Int(Date().timeIntervalSince(t0) * 1000)
            log.info("voz ready in \(ms) ms")
            await self.setLoadMs(ms)
            return voz
        }
        loading = t
        do { return try await t.value } catch { loading = nil; throw error }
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
