import Foundation

/// Rigid transform x' = R·x + t (row-major 3×3).
public struct RigidTransform: Sendable, Equatable {
    public var r: [Double]   // 9, row-major
    public var t: SIMD3<Double>
    public static let identity = RigidTransform(r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: .zero)
    public init(r: [Double], t: SIMD3<Double>) { self.r = r; self.t = t }

    public func apply(_ p: SIMD3<Double>) -> SIMD3<Double> {
        SIMD3(r[0] * p.x + r[1] * p.y + r[2] * p.z + t.x, r[3] * p.x + r[4] * p.y + r[5] * p.z + t.y, r[6] * p.x + r[7] * p.y + r[8] * p.z + t.z)
    }
    public func apply(_ p: SIMD3<Float>) -> SIMD3<Float> { SIMD3<Float>(apply(d3(p))) }

    /// self ∘ other (apply `other` first).
    public func compose(_ o: RigidTransform) -> RigidTransform {
        var m = [Double](repeating: 0, count: 9)
        for i in 0..<3 {
            for j in 0..<3 {
                var acc = 0.0
                for k in 0..<3 { acc += r[i * 3 + k] * o.r[k * 3 + j] }
                m[i * 3 + j] = acc
            }
        }
        return RigidTransform(r: m, t: apply(o.t))
    }

    /// Rotation angle in degrees.
    public var angleDegrees: Double { acos(max(-1, min(1, (r[0] + r[4] + r[8] - 1) / 2))) * 180 / .pi }

    public static func fromAxisAngle(_ axis: SIMD3<Double>, degrees: Double, t: SIMD3<Double> = .zero) -> RigidTransform {
        let a = normalize(axis), th = degrees * .pi / 180, c = cos(th), s = sin(th), C = 1 - c
        return RigidTransform(r: [c + a.x * a.x * C, a.x * a.y * C - a.z * s, a.x * a.z * C + a.y * s,
                                  a.y * a.x * C + a.z * s, c + a.y * a.y * C, a.y * a.z * C - a.x * s,
                                  a.z * a.x * C - a.y * s, a.z * a.y * C + a.x * s, c + a.z * a.z * C], t: t)
    }

    static func fromQuaternion(_ w: Double, _ x: Double, _ y: Double, _ z: Double) -> [Double] {
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
         2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
         2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]
    }
}

/// Jacobi eigen-decomposition of a symmetric n×n matrix (row-major). Eigenvalues ascending.
public func symmetricEigen(_ a0: [Double], n: Int) -> (values: [Double], vectors: [[Double]]) {
    var a = a0
    var v = [Double](repeating: 0, count: n * n)
    for i in 0..<n { v[i * n + i] = 1 }
    for _ in 0..<100 {
        var off = 0.0
        for i in 0..<n { for j in (i + 1)..<n { off += a[i * n + j] * a[i * n + j] } }
        if off < 1e-22 { break }
        for p in 0..<n {
            for q in (p + 1)..<n where abs(a[p * n + q]) > 1e-300 {
                let theta = (a[q * n + q] - a[p * n + p]) / (2 * a[p * n + q])
                let t = (theta >= 0 ? 1.0 : -1.0) / (abs(theta) + (theta * theta + 1).squareRoot())
                let c = 1 / (t * t + 1).squareRoot(), s = t * c
                for k in 0..<n {
                    let akp = a[k * n + p], akq = a[k * n + q]
                    a[k * n + p] = c * akp - s * akq; a[k * n + q] = s * akp + c * akq
                }
                for k in 0..<n {
                    let apk = a[p * n + k], aqk = a[q * n + k]
                    a[p * n + k] = c * apk - s * aqk; a[q * n + k] = s * apk + c * aqk
                }
                for k in 0..<n {
                    let vkp = v[k * n + p], vkq = v[k * n + q]
                    v[k * n + p] = c * vkp - s * vkq; v[k * n + q] = s * vkp + c * vkq
                }
            }
        }
    }
    let order = (0..<n).sorted { a[$0 * n + $0] < a[$1 * n + $1] }
    return (order.map { a[$0 * n + $0] }, order.map { j in (0..<n).map { v[$0 * n + j] } })
}
