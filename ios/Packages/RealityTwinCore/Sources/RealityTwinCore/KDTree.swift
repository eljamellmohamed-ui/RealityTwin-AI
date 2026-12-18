import Foundation

/// Static 3-D k-d tree over a point array (indices into the original array).
public final class KDTree: @unchecked Sendable {
    private let pts: [SIMD3<Float>]
    private var idx: [Int32]
    private var axisOf: [UInt8]

    public init(_ points: [SIMD3<Float>]) {
        pts = points
        idx = (0..<points.count).map(Int32.init)
        axisOf = [UInt8](repeating: 0, count: points.count)
        build(0, points.count)
    }

    private func build(_ lo: Int, _ hi: Int) {
        guard hi - lo > 1 else { return }
        var mn = SIMD3<Float>(repeating: .infinity), mx = SIMD3<Float>(repeating: -.infinity)
        for i in lo..<hi { let p = pts[Int(idx[i])]; mn = pointwiseMin(mn, p); mx = pointwiseMax(mx, p) }
        let ext = mx - mn
        let axis = ext.x >= ext.y && ext.x >= ext.z ? 0 : (ext.y >= ext.z ? 1 : 2)
        let mid = (lo + hi) / 2
        select(lo, hi - 1, mid, axis)
        axisOf[mid] = UInt8(axis)
        build(lo, mid); build(mid + 1, hi)
    }

    /// Quickselect so that idx[k] is the median along `axis` within [l, r].
    private func select(_ l0: Int, _ r0: Int, _ k: Int, _ axis: Int) {
        var l = l0, r = r0
        while l < r {
            let pivot = pts[Int(idx[(l + r) / 2])][axis]
            var i = l, j = r
            while i <= j {
                while pts[Int(idx[i])][axis] < pivot { i += 1 }
                while pts[Int(idx[j])][axis] > pivot { j -= 1 }
                if i <= j { idx.swapAt(i, j); i += 1; j -= 1 }
            }
            if k <= j { r = j } else if k >= i { l = i } else { return }
        }
    }

    /// Nearest neighbour (index, squared distance). `exclude` skips one index (self-queries).
    public func nearest(_ q: SIMD3<Float>, exclude: Int = -1) -> (index: Int, dist2: Float) {
        var best = (index: -1, dist2: Float.infinity)
        nn(0, pts.count, q, exclude, &best)
        return best
    }

    private func nn(_ lo: Int, _ hi: Int, _ q: SIMD3<Float>, _ ex: Int, _ best: inout (index: Int, dist2: Float)) {
        guard lo < hi else { return }
        let mid = (lo + hi) / 2
        let i = Int(idx[mid]), p = pts[i]
        if i != ex { let d = p - q; let d2 = (d * d).sum(); if d2 < best.dist2 { best = (i, d2) } }
        guard hi - lo > 1 else { return }
        let axis = Int(axisOf[mid]); let diff = q[axis] - p[axis]
        let (first, second) = diff < 0 ? ((lo, mid), (mid + 1, hi)) : ((mid + 1, hi), (lo, mid))
        nn(first.0, first.1, q, ex, &best)
        if diff * diff < best.dist2 { nn(second.0, second.1, q, ex, &best) }
    }

    /// k nearest neighbours sorted by distance.
    public func knn(_ q: SIMD3<Float>, k: Int, exclude: Int = -1) -> [(index: Int, dist2: Float)] {
        var heap: [(index: Int, dist2: Float)] = []
        heap.reserveCapacity(k + 1)
        knnRec(0, pts.count, q, k, exclude, &heap)
        return heap.sorted { $0.dist2 < $1.dist2 }
    }

    private func knnRec(_ lo: Int, _ hi: Int, _ q: SIMD3<Float>, _ k: Int, _ ex: Int, _ heap: inout [(index: Int, dist2: Float)]) {
        guard lo < hi else { return }
        let mid = (lo + hi) / 2
        let i = Int(idx[mid]), p = pts[i]
        if i != ex {
            let d = p - q; let d2 = (d * d).sum()
            if heap.count < k { heap.append((i, d2)) }
            else if let w = heap.indices.max(by: { heap[$0].dist2 < heap[$1].dist2 }), d2 < heap[w].dist2 { heap[w] = (i, d2) }
        }
        guard hi - lo > 1 else { return }
        let axis = Int(axisOf[mid]); let diff = q[axis] - p[axis]
        let (first, second) = diff < 0 ? ((lo, mid), (mid + 1, hi)) : ((mid + 1, hi), (lo, mid))
        knnRec(first.0, first.1, q, k, ex, &heap)
        let worst = heap.count < k ? Float.infinity : heap.map(\.dist2).max()!
        if diff * diff < worst { knnRec(second.0, second.1, q, k, ex, &heap) }
    }
}
