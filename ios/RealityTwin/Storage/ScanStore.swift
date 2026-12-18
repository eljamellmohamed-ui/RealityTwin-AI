import Foundation
import CryptoKit
import UIKit
import RealityTwinCore

/// JSON sidecar stored next to each capture: provenance for the web workspace and reports.
struct CaptureSidecar: Codable, Sendable {
    struct Settings: Codable, Sendable { var voxelMetres: Double; var minConfidence: String; var maxRangeMetres: Double }
    struct Stats: Codable, Sendable {
        var voxels: Int, confirmedVoxels: Int, acceptedSamples: Int, lowConfidenceRatio: Double, outOfRangeRatio: Double
        init(_ s: CaptureStats) { voxels = s.voxels; confirmedVoxels = s.confirmedVoxels; acceptedSamples = s.acceptedSamples; lowConfidenceRatio = s.lowConfidenceRatio; outOfRangeRatio = s.outOfRangeRatio }
    }
    var schema = "realitytwin.capture/1"
    var captureId: String
    var output: String
    var startedAt: Date
    var duration: TimeInterval
    var device: DeviceInfo
    var settings: Settings
    var stats: Stats
    var meshAnchors: Int
    var coordinateFrame: String
    var interruptions: Int
    var accuracyStatement: String
    var sha256: String = ""
    var points: Int = 0
}

struct DeviceInfo: Codable, Sendable {
    var model: String, system: String, app: String
    @MainActor static var current: DeviceInfo {
        var u = utsname(); uname(&u)
        let id = withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        return DeviceInfo(model: id, system: "\(UIDevice.current.systemName) \(UIDevice.current.systemVersion)",
                          app: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?")
    }
}

struct StoredScan: Sendable, Identifiable {
    var id: String
    var plyURL: URL
    var sidecarURL: URL
    var sidecar: CaptureSidecar
}

/// Local-first capture storage in Application Support/Captures, protected with
/// NSFileProtectionComplete (unreadable while the device is locked) and excluded from backup
/// until the user exports. Nothing here touches the network.
@MainActor
final class ScanStore: ObservableObject {
    @Published private(set) var scans: [StoredScan] = []
    let root: URL

    init() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        root = base.appendingPathComponent("Captures", isDirectory: true)
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        var r = root; var v = URLResourceValues(); v.isExcludedFromBackup = true; try? r.setResourceValues(v)
    }

    func save(cloud: PointCloud, sidecar: CaptureSidecar) throws -> StoredScan {
        let data = PLY.write(cloud, comment: "RealityTwin native LiDAR capture \(sidecar.captureId)")
        var meta = sidecar
        meta.sha256 = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        meta.points = cloud.count
        let ply = root.appendingPathComponent("\(sidecar.captureId).ply")
        let json = root.appendingPathComponent("\(sidecar.captureId).json")
        try data.write(to: ply, options: [.atomic, .completeFileProtection])
        let enc = JSONEncoder(); enc.dateEncodingStrategy = .iso8601; enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        try enc.encode(meta).write(to: json, options: [.atomic, .completeFileProtection])
        let s = StoredScan(id: sidecar.captureId, plyURL: ply, sidecarURL: json, sidecar: meta)
        scans.append(s)
        return s
    }

    func saveCheckpoint(_ cloud: PointCloud, id: UUID) throws {
        try PLY.write(cloud, comment: "checkpoint").write(to: root.appendingPathComponent("\(id.uuidString).partial.ply"), options: [.atomic, .completeFileProtection])
    }

    func removeCheckpoint(_ id: UUID) {
        try? FileManager.default.removeItem(at: root.appendingPathComponent("\(id.uuidString).partial.ply"))
    }

    /// Checkpoints left by a crash/thermal shutdown, offered for recovery at next launch.
    var orphanedCheckpoints: [URL] {
        (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil))?.filter { $0.lastPathComponent.hasSuffix(".partial.ply") } ?? []
    }

    func file(named name: String) -> URL? {
        let url = root.appendingPathComponent(name)
        guard url.deletingLastPathComponent().standardizedFileURL == root.standardizedFileURL, FileManager.default.fileExists(atPath: url.path) else { return nil }
        return url
    }
}
