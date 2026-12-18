import Foundation

/// Accumulates world-space LiDAR depth samples into a sparse voxel grid while capturing.
/// One running-mean point per voxel bounds memory (a 10-minute capture does not grow
/// without limit) and averages sensor noise. Samples below `minConfidence` are rejected.
///
/// The ARKit side (CaptureEngine) unprojects `ARFrame.sceneDepth` pixels with the camera
/// intrinsics and pose, then feeds them here. This type is platform-independent so the
/// fusion logic is unit-tested on Linux CI.
public struct VoxelAccumulator: Sendable {
    public struct Cell: Sendable { public var sum: SIMD3<Double>; public var color: SIMD3<Double>; public var n: UInt32; public var maxConfidence: UInt8 }
    public let voxel: Float
    public let minConfidence: UInt8
    public let maxRange: Float
    public private(set) var cells: [SIMD3<Int32>: Cell] = [:]
    public private(set) var acceptedSamples = 0
    public private(set) var rejectedLowConfidence = 0
    public private(set) var rejectedRange = 0

    /// - Parameters:
    ///   - voxel: cell size in metres (5 mm default: below LiDAR noise at 1–3 m, keeps memory bounded).
    ///   - minConfidence: ARConfidenceLevel raw value to accept (0 low, 1 medium, 2 high).
    ///   - maxRange: discard samples farther than this from the camera (LiDAR accuracy degrades past ~5 m).
    public init(voxel: Float = 0.005, minConfidence: UInt8 = 1, maxRange: Float = 5.0) {
        precondition(voxel > 0)
        self.voxel = voxel; self.minConfidence = minConfidence; self.maxRange = maxRange
    }

    @inline(__always) func key(_ p: SIMD3<Float>) -> SIMD3<Int32> {
        SIMD3<Int32>(Int32((p.x / voxel).rounded(.down)), Int32((p.y / voxel).rounded(.down)), Int32((p.z / voxel).rounded(.down)))
    }

    /// Add one sample. `range` is its distance from the camera.
    public mutating func add(_ p: SIMD3<Float>, color: SIMD3<UInt8>? = nil, confidence: UInt8, range: Float) {
        guard confidence >= minConfidence else { rejectedLowConfidence += 1; return }
        guard range.isFinite, range > 0, range <= maxRange else { rejectedRange += 1; return }
        let k = key(p)
        let c = color.map { SIMD3<Double>(Double($0.x), Double($0.y), Double($0.z)) } ?? .zero
        if var cell = cells[k] {
            cell.sum += d3(p); cell.color += c; cell.n += 1; cell.maxConfidence = max(cell.maxConfidence, confidence)
            cells[k] = cell
        } else {
            cells[k] = Cell(sum: d3(p), color: c, n: 1, maxConfidence: confidence)
        }
        acceptedSamples += 1
    }

    public var voxelCount: Int { cells.count }

    /// Cells observed at least `minObservations` times (suppresses single-frame flyers).
    public func cloud(minObservations: UInt32 = 2, withColor: Bool = true) -> PointCloud {
        var pts: [SIMD3<Float>] = [], cols: [SIMD3<UInt8>] = [], conf: [UInt8] = []
        pts.reserveCapacity(cells.count)
        for cell in cells.values where cell.n >= minObservations {
            let n = Double(cell.n)
            pts.append(SIMD3<Float>(cell.sum / n))
            let m = cell.color / n
            cols.append(SIMD3(UInt8(clamping: Int(m.x.rounded())), UInt8(clamping: Int(m.y.rounded())), UInt8(clamping: Int(m.z.rounded()))))
            conf.append(cell.maxConfidence)
        }
        return PointCloud(points: pts, colors: withColor ? cols : nil, confidence: conf, units: .m)
    }

    /// Live capture metrics for the HUD. These describe the capture, not its accuracy.
    public var stats: CaptureStats {
        let total = acceptedSamples + rejectedLowConfidence + rejectedRange
        let multi = cells.values.lazy.filter { $0.n >= 2 }.count
        return CaptureStats(voxels: cells.count, confirmedVoxels: multi, acceptedSamples: acceptedSamples,
                            lowConfidenceRatio: total == 0 ? 0 : Double(rejectedLowConfidence) / Double(total),
                            outOfRangeRatio: total == 0 ? 0 : Double(rejectedRange) / Double(total))
    }
}

public struct CaptureStats: Sendable, Equatable {
    public var voxels: Int
    /// Voxels seen in ≥ 2 samples (robust surface evidence).
    public var confirmedVoxels: Int
    public var acceptedSamples: Int
    public var lowConfidenceRatio: Double
    public var outOfRangeRatio: Double

    public init(voxels: Int, confirmedVoxels: Int, acceptedSamples: Int, lowConfidenceRatio: Double, outOfRangeRatio: Double) {
        self.voxels = voxels; self.confirmedVoxels = confirmedVoxels; self.acceptedSamples = acceptedSamples
        self.lowConfidenceRatio = lowConfidenceRatio; self.outOfRangeRatio = outOfRangeRatio
    }

    /// Guidance for the operator. Wording matches the web app: advice, not an accuracy claim.
    public var hints: [String] {
        var h: [String] = []
        if lowConfidenceRatio > 0.35 { h.append("lowConfidence") }   // move closer / slow down / avoid reflective surfaces
        if outOfRangeRatio > 0.30 { h.append("tooFar") }
        if voxels > 0 && Double(confirmedVoxels) / Double(voxels) < 0.5 { h.append("revisit") } // sweep areas again
        return h
    }
}
