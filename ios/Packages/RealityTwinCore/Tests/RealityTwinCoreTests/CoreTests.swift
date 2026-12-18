import XCTest
@testable import RealityTwinCore

/// Synthetic data with known ground truth (labelled; never presented as LiDAR captures).
enum Synth {
    static func cylinder(radius: Double = 0.5, length: Double = 2, n: Int = 8000, noise: Double = 0.0, seed: UInt32 = 1) -> [SIMD3<Float>] {
        var rng = SeededRandom(seed: seed)
        return (0..<n).map { _ in
            let th = Double.random(in: 0..<(2 * .pi), using: &rng), h = Double.random(in: -length / 2...length / 2, using: &rng)
            let r = radius + (noise > 0 ? Double.random(in: -noise...noise, using: &rng) : 0)
            return SIMD3<Float>(Float(r * cos(th)), Float(h), Float(r * sin(th)))
        }
    }
    /// Asymmetric object (box corner + cylinder) so rigid registration is fully observable.
    static func asymmetric(n: Int = 9000, seed: UInt32 = 3) -> [SIMD3<Float>] {
        var rng = SeededRandom(seed: seed)
        var pts = cylinder(radius: 0.4, length: 1.5, n: n / 3, seed: seed)
        for _ in 0..<(n / 3) { pts.append(SIMD3<Float>(Float.random(in: 0.6...1.6, using: &rng), -0.75, Float.random(in: -0.5...0.8, using: &rng))) }
        for _ in 0..<(n / 3) { pts.append(SIMD3<Float>(0.6, Float.random(in: -0.75...0.4, using: &rng), Float.random(in: -0.5...0.8, using: &rng))) }
        return pts
    }
}

final class PLYTests: XCTestCase {
    func testBinaryRoundTripWithColorsConfidenceAndFaces() throws {
        let c = PointCloud(points: [SIMD3(0, 0, 0), SIMD3(1, 0, 0), SIMD3(0, 1, 0.5)], colors: [SIMD3(255, 0, 0), SIMD3(0, 255, 0), SIMD3(1, 2, 3)],
                           confidence: [2, 1, 0], units: .m, faces: [0, 1, 2])
        let r = try PLY.read(PLY.write(c))
        XCTAssertEqual(r, c)
    }

    func testReadsAsciiWithQuadFaceAndBigEndian() throws {
        let ascii = "ply\nformat ascii 1.0\ncomment units mm\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n1 1 0\n0 1 0\n4 0 1 2 3\n"
        let a = try PLY.read(Data(ascii.utf8))
        XCTAssertEqual(a.count, 4); XCTAssertEqual(a.units, .mm); XCTAssertEqual(a.faces, [0, 1, 2, 0, 2, 3])
        var be = Data("ply\nformat binary_big_endian 1.0\nelement vertex 1\nproperty double x\nproperty double y\nproperty double z\nend_header\n".utf8)
        for v in [1.5, -2.25, 3.0] { var b = v.bitPattern.bigEndian; withUnsafeBytes(of: &b) { be.append(contentsOf: $0) } }
        XCTAssertEqual(try PLY.read(be).points, [SIMD3<Float>(1.5, -2.25, 3)])
    }

    func testRejectsTruncatedAndNonPLY() {
        XCTAssertThrowsError(try PLY.read(Data("hello world, not a ply".utf8)))
        let full = PLY.write(PointCloud(points: [SIMD3(1, 2, 3), SIMD3(4, 5, 6)]))
        XCTAssertThrowsError(try PLY.read(full.prefix(full.count - 5)))
    }

    /// Byte-compatibility with the web app's PLY reader contract (header layout).
    func testHeaderMatchesWebContract() {
        let d = PLY.write(PointCloud(points: [SIMD3(0, 0, 0)], units: .m))
        let header = String(decoding: d.prefix(160), as: UTF8.self)
        XCTAssertTrue(header.hasPrefix("ply\nformat binary_little_endian 1.0\n"))
        XCTAssertTrue(header.contains("comment units m\n"))
    }
}

final class KDTreeTests: XCTestCase {
    func testNearestAndKnnMatchBruteForce() {
        var rng = SeededRandom(seed: 11)
        let pts = (0..<3000).map { _ in SIMD3<Float>(Float.random(in: -1...1, using: &rng), Float.random(in: -1...1, using: &rng), Float.random(in: -1...1, using: &rng)) }
        let tree = KDTree(pts)
        for _ in 0..<200 {
            let q = SIMD3<Float>(Float.random(in: -1.2...1.2, using: &rng), Float.random(in: -1.2...1.2, using: &rng), Float.random(in: -1.2...1.2, using: &rng))
            let bf = pts.indices.map { i -> (Int, Float) in let d = pts[i] - q; return (i, (d * d).sum()) }.sorted { $0.1 < $1.1 }
            XCTAssertEqual(tree.nearest(q).dist2, bf[0].1, accuracy: 1e-9)
            XCTAssertEqual(tree.knn(q, k: 8).map(\.dist2), bf.prefix(8).map(\.1))
        }
    }
}

final class FilterTests: XCTestCase {
    func testVoxelDownsampleOnePointPerVoxel() {
        let pts = (0..<1000).map { i in SIMD3<Float>(Float(i % 10) * 0.01 + 0.001, Float(i / 100) * 0.01 + 0.001, 0.001) }
        let d = Filters.voxelDownsample(PointCloud(points: pts), voxel: 0.05)
        XCTAssertEqual(d.count, 2 * 2) // x: 0..0.091 → 2 voxels, y: 0..0.091 → 2 voxels
    }

    func testSORRemovesInjectedOutliersOnly() {
        var pts = Synth.cylinder(n: 4000, noise: 0.001)
        let clean = pts.count
        pts.append(contentsOf: [SIMD3(3, 3, 3), SIMD3(-4, 2, 1), SIMD3(2, -5, 0), SIMD3(0, 6, 0)])
        let r = Filters.statisticalOutlierRemoval(PointCloud(points: pts), k: 16, stdRatio: 3)
        XCTAssertGreaterThanOrEqual(r.removed, 4)
        XCTAssertLessThan(r.removed, 4 + clean / 100) // < 1 % of genuine points
        XCTAssertFalse(r.cloud.points.contains(SIMD3(3, 3, 3)))
    }
}

final class FusionTests: XCTestCase {
    func testConfidenceAndRangeGatingAndAveraging() {
        var acc = VoxelAccumulator(voxel: 0.01, minConfidence: 1, maxRange: 4)
        acc.add(SIMD3(0.0012, 0.0012, 0.0012), color: SIMD3(100, 0, 0), confidence: 2, range: 1)
        acc.add(SIMD3(0.0018, 0.0018, 0.0018), color: SIMD3(200, 0, 0), confidence: 1, range: 1)
        acc.add(SIMD3(0.5, 0.5, 0.5), confidence: 0, range: 1)       // low confidence → rejected
        acc.add(SIMD3(0.9, 0.9, 0.9), confidence: 2, range: 6)       // beyond max range → rejected
        acc.add(SIMD3(0.3, 0.3, 0.3), confidence: 2, range: 1)       // single observation
        XCTAssertEqual(acc.voxelCount, 2)
        XCTAssertEqual(acc.rejectedLowConfidence, 1); XCTAssertEqual(acc.rejectedRange, 1)
        let c = acc.cloud(minObservations: 2)
        XCTAssertEqual(c.count, 1)
        XCTAssertEqual(c.points[0].x, 0.0015, accuracy: 1e-6)
        XCTAssertEqual(c.colors?[0], SIMD3(150, 0, 0))
        XCTAssertEqual(c.confidence?[0], 2)
        XCTAssertEqual(c.units, .m)
        XCTAssertEqual(acc.stats.confirmedVoxels, 1)
    }

    /// 40 noisy observations (±7 mm uniform) of a planar patch.
    private func fusePlane(z0: Float) -> PointCloud {
        var rng = SeededRandom(seed: 5)
        var acc = VoxelAccumulator(voxel: 0.02)
        for _ in 0..<40 { for i in 0..<400 {
            let x = Float(i % 20) * 0.02 + 0.01, y = Float(i / 20) * 0.02 + 0.01
            acc.add(SIMD3(x, y, z0 + Float.random(in: -0.007...0.007, using: &rng)), confidence: 2, range: 1.2)
        } }
        return acc.cloud(minObservations: 5)
    }

    func testFusionReducesNoiseWhenSurfaceInsideVoxel() {
        let c = fusePlane(z0: 1.01) // plane at a voxel centre
        XCTAssertLessThan(c.points.map { abs($0.z - 1.01) }.max()!, 0.003)
    }

    /// Documented limitation: a surface on a voxel boundary is split into two cells whose
    /// means are biased towards each side (up to ~σ/2); the combined surface stays unbiased.
    func testFusionBoundarySplitIsBoundedAndUnbiasedOverall() {
        let c = fusePlane(z0: 1.0)
        XCTAssertGreaterThan(c.count, 400)
        XCTAssertLessThan(c.points.map { abs($0.z - 1.0) }.max()!, 0.0075)
        let mean = c.points.reduce(0.0) { $0 + Double($1.z) } / Double(c.count)
        XCTAssertEqual(mean, 1.0, accuracy: 0.001)
    }
}

final class RegistrationTests: XCTestCase {
    func testHornExactRecovery() {
        let src = Synth.asymmetric(n: 600).map { SIMD3<Double>($0) }
        let truth = RigidTransform.fromAxisAngle(SIMD3(0.3, 1, 0.2), degrees: 17, t: SIMD3(0.4, -0.2, 1.1))
        let T = ICP.horn(src, src.map(truth.apply))
        for i in 0..<9 { XCTAssertEqual(T.r[i], truth.r[i], accuracy: 1e-9) }
        XCTAssertEqual(length(T.t - truth.t), 0, accuracy: 1e-9)
    }

    func testICPRecoversSmallMotionOnObservableObject() {
        let target = Synth.asymmetric(n: 12000, seed: 3)
        let source0 = Synth.asymmetric(n: 9000, seed: 99) // independent sampling of the same surfaces
        let motion = RigidTransform.fromAxisAngle(SIMD3(0, 1, 0.3), degrees: 4, t: SIMD3(0.05, 0.02, -0.04))
        let source = source0.map(motion.apply)
        let r = ICP.align(source: source, target: target, maxIterations: 80)
        let residual = r.transform.compose(motion)  // should be ≈ identity
        XCTAssertLessThan(residual.angleDegrees, 0.3, "rotation error \(residual.angleDegrees)°")
        XCTAssertLessThan(length(residual.t), 0.01)
        XCTAssertGreaterThan(r.overlap, 0.95)
    }

    func testPlaneRansacWithOutliers() {
        var rng = SeededRandom(seed: 9)
        var pts = (0..<2000).map { _ in SIMD3<Float>(Float.random(in: -1...1, using: &rng), Float.random(in: -1...1, using: &rng), 0.5 + Float.random(in: -0.002...0.002, using: &rng)) }
        pts += (0..<500).map { _ in SIMD3<Float>(Float.random(in: -1...1, using: &rng), Float.random(in: -1...1, using: &rng), Float.random(in: -1...1, using: &rng)) }
        let f = Ransac.plane(pts, threshold: 0.005)!
        XCTAssertEqual(abs(f.normal.z), 1, accuracy: 1e-3)
        XCTAssertEqual(abs(f.d), 0.5, accuracy: 2e-3)
        XCTAssertGreaterThanOrEqual(f.inliers.count, 2000)
        XCTAssertLessThan(f.rms, 0.002)
    }

    func testDeviationStatsDetectsKnownOffset() {
        let ref = Synth.cylinder(radius: 0.5, n: 20000, seed: 1)
        let test = Synth.cylinder(radius: 0.52, n: 4000, seed: 2) // 20 mm radial growth (known)
        let d = Deviation.nearestDistances(test: test, reference: KDTree(ref))
        let s = Deviation.stats(d, tolerance: 0.01)
        XCTAssertEqual(s.p50, 0.02, accuracy: 0.004)
        XCTAssertEqual(s.withinTolerance!, 0, accuracy: 0.02)
    }
}

/// Writes a fixture for the cross-implementation interop check (tests/interop/swift_ply.sh)
/// when RT_INTEROP_OUT is set; otherwise a no-op.
final class InteropFixtureTests: XCTestCase {
    func testWriteInteropFixture() throws {
        guard let dir = ProcessInfo.processInfo.environment["RT_INTEROP_OUT"] else { return }
        let c = PointCloud(points: [SIMD3(0, 0, 0), SIMD3(1.5, 0, 0), SIMD3(0, 2.25, -0.5), SIMD3(1, 1, 1)],
                           colors: [SIMD3(255, 0, 0), SIMD3(0, 255, 0), SIMD3(0, 0, 255), SIMD3(10, 20, 30)],
                           confidence: [2, 2, 1, 0], units: .m, faces: [0, 1, 2, 0, 2, 3])
        try PLY.write(c).write(to: URL(fileURLWithPath: dir).appendingPathComponent("swift_written.ply"))
    }
}
