import Foundation

/// Length unit of a cloud's coordinates. ARKit world space is always metres.
public enum LengthUnit: String, Codable, Sendable { case m, mm, cm, ft, inch = "in", unknown }

/// A point cloud in a single coordinate frame. Colors are optional 8-bit RGB.
public struct PointCloud: Sendable, Equatable {
    public var points: [SIMD3<Float>]
    public var colors: [SIMD3<UInt8>]?
    public var normals: [SIMD3<Float>]?
    /// Optional per-point capture confidence (ARKit ARConfidenceLevel raw value 0...2).
    public var confidence: [UInt8]?
    public var units: LengthUnit
    /// Triangle indices (3 per face) when the data is a mesh.
    public var faces: [UInt32]?

    public init(points: [SIMD3<Float>], colors: [SIMD3<UInt8>]? = nil, normals: [SIMD3<Float>]? = nil,
                confidence: [UInt8]? = nil, units: LengthUnit = .unknown, faces: [UInt32]? = nil) {
        self.points = points; self.colors = colors; self.normals = normals
        self.confidence = confidence; self.units = units; self.faces = faces
    }

    public var count: Int { points.count }

    public func subset(_ idx: [Int]) -> PointCloud {
        PointCloud(points: idx.map { points[$0] }, colors: colors.map { c in idx.map { c[$0] } },
                   normals: normals.map { n in idx.map { n[$0] } }, confidence: confidence.map { c in idx.map { c[$0] } },
                   units: units)
    }

    public var bounds: (min: SIMD3<Float>, max: SIMD3<Float>)? {
        guard var lo = points.first else { return nil }
        var hi = lo
        for p in points { lo = pointwiseMin(lo, p); hi = pointwiseMax(hi, p) }
        return (lo, hi)
    }

    public var centroid: SIMD3<Double> {
        var s = SIMD3<Double>.zero
        for p in points { s += SIMD3<Double>(p) }
        return points.isEmpty ? .zero : s / Double(points.count)
    }
}

@inline(__always) func d3(_ p: SIMD3<Float>) -> SIMD3<Double> { SIMD3<Double>(p) }
@inline(__always) func dot(_ a: SIMD3<Double>, _ b: SIMD3<Double>) -> Double { (a * b).sum() }
@inline(__always) func cross(_ a: SIMD3<Double>, _ b: SIMD3<Double>) -> SIMD3<Double> {
    SIMD3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x)
}
@inline(__always) func length(_ a: SIMD3<Double>) -> Double { dot(a, a).squareRoot() }
@inline(__always) func normalize(_ a: SIMD3<Double>) -> SIMD3<Double> { let l = length(a); return l > 0 ? a / l : a }
