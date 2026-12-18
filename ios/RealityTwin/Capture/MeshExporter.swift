import ARKit
import RealityTwinCore

/// ARMeshAnchor → world-space mesh (vertices + triangles), merged into one PointCloud with faces.
/// Vertices are transformed by each anchor's transform (anchor-local → ARKit world, metres).
enum MeshExporter {
    static func cloud(from anchors: [ARMeshAnchor]) -> PointCloud {
        var points: [SIMD3<Float>] = []
        var faces: [UInt32] = []
        var normals: [SIMD3<Float>] = []
        for anchor in anchors {
            let g = anchor.geometry
            let base = UInt32(points.count)
            let T = anchor.transform
            let vb = g.vertices, nb = g.normals
            for i in 0..<vb.count {
                // ARKit stores vertices/normals as packed float3 (12-byte stride): read the three floats,
                // never a SIMD3<Float> (16-byte size/alignment) from these buffers.
                let p = float3(vb, i)
                let w = T * SIMD4<Float>(p, 1)
                points.append(SIMD3(w.x, w.y, w.z))
                let n = float3(nb, i)
                let wn = T * SIMD4<Float>(n, 0)
                normals.append(simd_normalize(SIMD3(wn.x, wn.y, wn.z)))
            }
            let f = g.faces
            precondition(f.indexCountPerPrimitive == 3)
            let ptr = f.buffer.contents()
            for t in 0..<f.count {
                for k in 0..<3 {
                    let off = (t * 3 + k) * f.bytesPerIndex
                    let idx: UInt32 = f.bytesPerIndex == 4 ? ptr.load(fromByteOffset: off, as: UInt32.self) : UInt32(ptr.load(fromByteOffset: off, as: UInt16.self))
                    faces.append(base + idx)
                }
            }
        }
        return PointCloud(points: points, normals: normals, units: .m, faces: faces)
    }

    private static func float3(_ src: ARGeometrySource, _ i: Int) -> SIMD3<Float> {
        let base = src.buffer.contents().advanced(by: src.offset + src.stride * i)
        return SIMD3(base.load(fromByteOffset: 0, as: Float.self), base.load(fromByteOffset: 4, as: Float.self), base.load(fromByteOffset: 8, as: Float.self))
    }

    /// Per-face ARMeshClassification raw values (wall, floor, ceiling, table, seat, window, door, none).
    static func classifications(from anchors: [ARMeshAnchor]) -> [UInt8] {
        var out: [UInt8] = []
        for a in anchors {
            guard let c = a.geometry.classification else { out += [UInt8](repeating: 0, count: a.geometry.faces.count); continue }
            for i in 0..<c.count { out.append(c.buffer.contents().advanced(by: c.offset + c.stride * i).load(as: UInt8.self)) }
        }
        return out
    }
}
