import Foundation

/// Deterministic PRNG (mulberry32) so RANSAC/ICP results are reproducible.
public struct SeededRandom: RandomNumberGenerator, Sendable {
    var state: UInt32
    public init(seed: UInt32) { state = seed }
    public mutating func next() -> UInt64 {
        func step() -> UInt32 {
            state &+= 0x6D2B79F5
            var t = state
            t = (t ^ (t >> 15)) &* (t | 1)
            t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
            return t ^ (t >> 14)
        }
        return UInt64(step()) << 32 | UInt64(step())
    }
}

public struct PlaneFit: Sendable { public var normal: SIMD3<Double>; public var d: Double; public var inliers: [Int]; public var rms: Double }

public enum Ransac {
    /// Plane n·x + d = 0 by RANSAC, refined by least squares (PCA) on the inliers.
    public static func plane(_ pts: [SIMD3<Float>], threshold: Double, iterations: Int = 400, seed: UInt32 = 7) -> PlaneFit? {
        guard pts.count >= 3 else { return nil }
        var rng = SeededRandom(seed: seed)
        var best: (n: SIMD3<Double>, d: Double, count: Int)? = nil
        for _ in 0..<iterations {
            let a = d3(pts[Int.random(in: 0..<pts.count, using: &rng)]), b = d3(pts[Int.random(in: 0..<pts.count, using: &rng)]), c = d3(pts[Int.random(in: 0..<pts.count, using: &rng)])
            let n = cross(b - a, c - a); let l = length(n)
            guard l > 1e-12 else { continue }
            let nn = n / l, d = -dot(nn, a)
            var cnt = 0
            for p in pts where abs(dot(nn, d3(p)) + d) <= threshold { cnt += 1 }
            if cnt > (best?.count ?? 0) { best = (nn, d, cnt) }
        }
        guard let b = best else { return nil }
        let inl = pts.indices.filter { abs(dot(b.n, d3(pts[$0])) + b.d) <= threshold }
        // PCA refinement
        var c = SIMD3<Double>.zero; for i in inl { c += d3(pts[i]) }; c /= Double(inl.count)
        var cov = [Double](repeating: 0, count: 9)
        for i in inl { let v = d3(pts[i]) - c; for r in 0..<3 { for s in 0..<3 { cov[r * 3 + s] += v[r] * v[s] } } }
        let e = symmetricEigen(cov, n: 3)
        let n = normalize(SIMD3(e.vectors[0][0], e.vectors[0][1], e.vectors[0][2]))
        let d = -dot(n, c)
        let rms = (inl.reduce(0.0) { let r = dot(n, d3(pts[$1])) + d; return $0 + r * r } / Double(inl.count)).squareRoot()
        return PlaneFit(normal: n, d: d, inliers: inl, rms: rms)
    }
}

public struct ICPResult: Sendable {
    public var transform: RigidTransform
    /// RMS nearest-point distance of the retained (trimmed) correspondences. Includes sampling
    /// density effects (≈ spacing/2 for perfectly aligned but differently sampled scans).
    public var rmse: Double
    public var iterations: Int
    public var converged: Bool
    public var overlap: Double
}

public enum ICP {
    /// Closed-form rigid fit (Horn 1987, unit quaternions) minimising Σ‖R·s + t − d‖².
    public static func horn(_ src: [SIMD3<Double>], _ dst: [SIMD3<Double>]) -> RigidTransform {
        let n = Double(src.count)
        let cs = src.reduce(SIMD3<Double>.zero, +) / n, cd = dst.reduce(SIMD3<Double>.zero, +) / n
        var S = [Double](repeating: 0, count: 9)
        for i in src.indices { let a = src[i] - cs, b = dst[i] - cd; for r in 0..<3 { for c in 0..<3 { S[r * 3 + c] += a[r] * b[c] } } }
        let (xx, xy, xz, yx, yy, yz, zx, zy, zz) = (S[0], S[1], S[2], S[3], S[4], S[5], S[6], S[7], S[8])
        let N: [Double] = [xx + yy + zz, yz - zy, zx - xz, xy - yx,
                           yz - zy, xx - yy - zz, xy + yx, zx + xz,
                           zx - xz, xy + yx, -xx + yy - zz, yz + zy,
                           xy - yx, zx + xz, yz + zy, -xx - yy + zz]
        let e = symmetricEigen(N, n: 4)
        let q = e.vectors[3]
        let r = RigidTransform.fromQuaternion(q[0], q[1], q[2], q[3])
        let rot = RigidTransform(r: r, t: .zero)
        return RigidTransform(r: r, t: cd - rot.apply(cs))
    }

    /// Trimmed point-to-point ICP aligning `source` onto `target`.
    public static func align(source: [SIMD3<Float>], target: [SIMD3<Float>], targetTree: KDTree? = nil, initial: RigidTransform = .identity,
                             maxIterations: Int = 50, trim: Double = 0.9, tolerance: Double = 1e-7, sample: Int = 6000, maxCorrespondence: Double = .infinity) -> ICPResult {
        let tree = targetTree ?? KDTree(target)
        let step = max(1, source.count / sample)
        let src = stride(from: 0, to: source.count, by: step).map { d3(source[$0]) }
        var T = initial, prev = Double.infinity, rmse = Double.infinity, it = 0, converged = false, overlap = 0.0
        while it < maxIterations {
            it += 1
            var pairs: [(s: SIMD3<Double>, d: SIMD3<Double>, e: Double)] = []
            pairs.reserveCapacity(src.count)
            for s in src {
                let p = T.apply(s)
                let nn = tree.nearest(SIMD3<Float>(p))
                let e = Double(nn.dist2)
                if e.squareRoot() <= maxCorrespondence { pairs.append((p, d3(target[nn.index]), e)) }
            }
            guard pairs.count >= 3 else { break }
            pairs.sort { $0.e < $1.e }
            let keep = Array(pairs.prefix(max(3, Int(Double(pairs.count) * trim))))
            overlap = Double(pairs.count) / Double(src.count)
            rmse = (keep.reduce(0) { $0 + $1.e } / Double(keep.count)).squareRoot()
            let dT = horn(keep.map(\.s), keep.map(\.d))
            T = dT.compose(T)
            if abs(prev - rmse) < tolerance { converged = true; break }
            prev = rmse
        }
        return ICPResult(transform: T, rmse: rmse, iterations: it, converged: converged, overlap: overlap)
    }
}

public struct DeviationStats: Sendable, Equatable {
    public var count: Int, mean: Double, rms: Double, p50: Double, p95: Double, p99: Double, maxAbs: Double
    public var withinTolerance: Double?
}

public enum Deviation {
    /// Unsigned nearest-point distance from each test point to the reference cloud.
    /// (The web engine additionally provides signed point-to-plane deviation.)
    public static func nearestDistances(test: [SIMD3<Float>], reference: KDTree) -> [Double] {
        test.map { Double(reference.nearest($0).dist2).squareRoot() }
    }

    public static func stats(_ d: [Double], tolerance: Double? = nil) -> DeviationStats {
        guard !d.isEmpty else { return DeviationStats(count: 0, mean: 0, rms: 0, p50: 0, p95: 0, p99: 0, maxAbs: 0, withinTolerance: nil) }
        let a = d.map(abs).sorted()
        func q(_ p: Double) -> Double { a[min(a.count - 1, Int((Double(a.count - 1) * p).rounded()))] }
        let mean = d.reduce(0, +) / Double(d.count)
        let rms = (d.reduce(0) { $0 + $1 * $1 } / Double(d.count)).squareRoot()
        return DeviationStats(count: d.count, mean: mean, rms: rms, p50: q(0.5), p95: q(0.95), p99: q(0.99), maxAbs: a.last!,
                              withinTolerance: tolerance.map { t in Double(a.filter { $0 <= t }.count) / Double(a.count) })
    }
}
