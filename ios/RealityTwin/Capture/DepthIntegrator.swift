import ARKit
import CoreVideo
import RealityTwinCore

/// Converts ARKit scene-depth frames into world-space samples and fuses them into a
/// `VoxelAccumulator` (RealityTwinCore, unit-tested). Runs on its own serial queue; it copies
/// what it needs from each ARFrame synchronously and never retains frames (retaining ARFrames
/// starves ARKit's buffer pool and stalls tracking).
final class DepthIntegrator: @unchecked Sendable {
    struct Settings: Sendable {
        var voxel: Float = 0.005           // 5 mm
        var minConfidence: UInt8 = 1       // ARConfidenceLevel.medium
        var maxRange: Float = 4.0          // m; LiDAR error grows with range
        var pixelStride: Int = 2           // on the 256×192 depth map
        var minInterval: TimeInterval = 0.2 // ≤ 5 integrated frames per second
    }

    let queue = DispatchQueue(label: "rt.depth-integrator", qos: .userInitiated)
    private(set) var settings: Settings
    private var acc: VoxelAccumulator
    private var lastTimestamp: TimeInterval = 0
    private(set) var integratedFrames = 0

    init(settings: Settings = .init()) {
        self.settings = settings
        acc = VoxelAccumulator(voxel: settings.voxel, minConfidence: settings.minConfidence, maxRange: settings.maxRange)
    }

    /// Call on `queue`. Returns true when the frame was integrated.
    func integrate(_ frame: ARFrame, throttle: Double = 1) -> Bool {
        guard frame.timestamp - lastTimestamp >= settings.minInterval * throttle else { return false }
        guard case .normal = frame.camera.trackingState else { return false }
        guard let depth = frame.sceneDepth ?? frame.smoothedSceneDepth else { return false }
        lastTimestamp = frame.timestamp

        let depthMap = depth.depthMap
        let confMap = depth.confidenceMap
        let image = frame.capturedImage
        CVPixelBufferLockBaseAddress(depthMap, .readOnly)
        if let confMap { CVPixelBufferLockBaseAddress(confMap, .readOnly) }
        CVPixelBufferLockBaseAddress(image, .readOnly)
        defer {
            CVPixelBufferUnlockBaseAddress(depthMap, .readOnly)
            if let confMap { CVPixelBufferUnlockBaseAddress(confMap, .readOnly) }
            CVPixelBufferUnlockBaseAddress(image, .readOnly)
        }

        let dw = CVPixelBufferGetWidth(depthMap), dh = CVPixelBufferGetHeight(depthMap)
        let dRow = CVPixelBufferGetBytesPerRow(depthMap)
        guard let dBase = CVPixelBufferGetBaseAddress(depthMap) else { return false }
        let cBase = confMap.flatMap { CVPixelBufferGetBaseAddress($0) }
        let cRow = confMap.map { CVPixelBufferGetBytesPerRow($0) } ?? 0

        // Intrinsics refer to the captured-image resolution; rescale to the depth map.
        let res = frame.camera.imageResolution
        let sx = Float(dw) / Float(res.width), sy = Float(dh) / Float(res.height)
        let K = frame.camera.intrinsics
        let fx = K[0][0] * sx, fy = K[1][1] * sy, cx = K[2][0] * sx, cy = K[2][1] * sy
        let camToWorld = frame.camera.transform
        let camPos = SIMD3<Float>(camToWorld.columns.3.x, camToWorld.columns.3.y, camToWorld.columns.3.z)

        // Captured image is bi-planar YCbCr (420f): plane 0 = Y, plane 1 = interleaved CbCr at half resolution.
        let yBase = CVPixelBufferGetBaseAddressOfPlane(image, 0)?.assumingMemoryBound(to: UInt8.self)
        let uvBase = CVPixelBufferGetBaseAddressOfPlane(image, 1)?.assumingMemoryBound(to: UInt8.self)
        let yRow = CVPixelBufferGetBytesPerRowOfPlane(image, 0), uvRow = CVPixelBufferGetBytesPerRowOfPlane(image, 1)
        let iw = CVPixelBufferGetWidthOfPlane(image, 0), ih = CVPixelBufferGetHeightOfPlane(image, 0)

        let step = settings.pixelStride
        for v in stride(from: 0, to: dh, by: step) {
            let dRowPtr = (dBase + v * dRow).assumingMemoryBound(to: Float32.self)
            let cRowPtr = cBase.map { ($0 + v * cRow).assumingMemoryBound(to: UInt8.self) }
            for u in stride(from: 0, to: dw, by: step) {
                let d = dRowPtr[u]
                guard d.isFinite, d > 0 else { continue }
                let conf = cRowPtr?[u] ?? 2
                // Camera space: x right, y up, z towards the viewer (ARKit convention).
                let pc = SIMD4<Float>((Float(u) - cx) * d / fx, -(Float(v) - cy) * d / fy, -d, 1)
                let pw4 = camToWorld * pc
                let pw = SIMD3<Float>(pw4.x, pw4.y, pw4.z)
                var color: SIMD3<UInt8>? = nil
                if let yBase, let uvBase {
                    let ix = min(iw - 1, Int(Float(u) / sx)), iy = min(ih - 1, Int(Float(v) / sy))
                    let Y = Float(yBase[iy * yRow + ix])
                    let uvi = (iy / 2) * uvRow + (ix / 2) * 2
                    let cb = Float(uvBase[uvi]) - 128, cr = Float(uvBase[uvi + 1]) - 128
                    color = SIMD3(UInt8(clamping: Int(Y + 1.402 * cr)), UInt8(clamping: Int(Y - 0.344136 * cb - 0.714136 * cr)), UInt8(clamping: Int(Y + 1.772 * cb)))
                }
                acc.add(pw, color: color, confidence: conf, range: simd_length(pw - camPos))
            }
        }
        integratedFrames += 1
        return true
    }

    /// Call on `queue`.
    var stats: CaptureStats { acc.stats }
    /// Call on `queue`. Voxels seen in ≥ 2 frames (single-frame flyers suppressed).
    func cloud() -> PointCloud { acc.cloud(minObservations: 2) }
    func reset() { acc = VoxelAccumulator(voxel: settings.voxel, minConfidence: settings.minConfidence, maxRange: settings.maxRange); integratedFrames = 0; lastTimestamp = 0 }
}
