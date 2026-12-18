import Foundation

public enum Filters {
    /// Voxel-grid downsample: one centroid per occupied voxel (colours averaged).
    public static func voxelDownsample(_ c: PointCloud, voxel: Float) -> PointCloud {
        precondition(voxel > 0)
        struct Acc { var p = SIMD3<Double>.zero; var c = SIMD3<Double>.zero; var n = 0 }
        var grid: [SIMD3<Int32>: Acc] = [:]
        var order: [SIMD3<Int32>] = []
        for (i, p) in c.points.enumerated() {
            let k = SIMD3<Int32>(Int32((p.x / voxel).rounded(.down)), Int32((p.y / voxel).rounded(.down)), Int32((p.z / voxel).rounded(.down)))
            if grid[k] == nil { order.append(k); grid[k] = Acc() }
            grid[k]!.p += d3(p); grid[k]!.n += 1
            if let col = c.colors?[i] { grid[k]!.c += SIMD3<Double>(Double(col.x), Double(col.y), Double(col.z)) }
        }
        let pts = order.map { k -> SIMD3<Float> in let a = grid[k]!; return SIMD3<Float>(a.p / Double(a.n)) }
        let cols = c.colors == nil ? nil : order.map { k -> SIMD3<UInt8> in let a = grid[k]!; let m = a.c / Double(a.n); return SIMD3(UInt8(m.x.rounded()), UInt8(m.y.rounded()), UInt8(m.z.rounded())) }
        return PointCloud(points: pts, colors: cols, units: c.units)
    }

    /// Statistical outlier removal: drop points whose mean k-NN distance exceeds mean + stdRatio·σ.
    public static func statisticalOutlierRemoval(_ c: PointCloud, k: Int = 16, stdRatio: Double = 2.0) -> (cloud: PointCloud, removed: Int) {
        guard c.count > k else { return (c, 0) }
        let tree = KDTree(c.points)
        let md = c.points.enumerated().map { (i, p) -> Double in
            let nb = tree.knn(p, k: k, exclude: i)
            return nb.reduce(0) { $0 + Double($1.dist2).squareRoot() } / Double(nb.count)
        }
        let mean = md.reduce(0, +) / Double(md.count)
        let sd = (md.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(md.count)).squareRoot()
        let lim = mean + stdRatio * sd
        let keep = md.indices.filter { md[$0] <= lim }
        return (c.subset(keep), c.count - keep.count)
    }

    /// Median nearest-neighbour spacing (sampled).
    public static func medianSpacing(_ c: PointCloud, tree: KDTree? = nil, sample: Int = 2000) -> Double {
        guard c.count > 1 else { return 0 }
        let t = tree ?? KDTree(c.points)
        let step = max(1, c.count / sample)
        var d: [Double] = []
        var i = 0
        while i < c.count { d.append(Double(t.nearest(c.points[i], exclude: i).dist2).squareRoot()); i += step }
        d.sort()
        return d[d.count / 2]
    }
}
