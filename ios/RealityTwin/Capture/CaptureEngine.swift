import ARKit
import Combine
import RealityTwinCore

/// Owns the ARSession for one capture. Two outputs are produced from the same session:
///  • fused point cloud from per-pixel LiDAR depth (DepthIntegrator → VoxelAccumulator)
///  • ARKit's reconstructed mesh (ARMeshAnchor, with per-face classification when available)
/// Published state is main-actor; heavy work runs on the integrator's queue.
@MainActor
final class CaptureEngine: NSObject, ObservableObject {
    enum Phase: Equatable { case idle, scanning, paused, interrupted, finishing, failed(String) }

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var stats = CaptureStats(voxels: 0, confirmedVoxels: 0, acceptedSamples: 0, lowConfidenceRatio: 0, outOfRangeRatio: 0)
    @Published private(set) var tracking: String = "initializing"
    @Published private(set) var thermal: ProcessInfo.ThermalState = ProcessInfo.processInfo.thermalState
    @Published private(set) var meshAnchorCount = 0
    @Published private(set) var elapsed: TimeInterval = 0
    @Published private(set) var lastCheckpoint: Date?

    let session = ARSession()
    let captureId = UUID()
    private let integrator = DepthIntegrator()
    private var started: Date?
    private var timer: AnyCancellable?
    private var thermalObserver: NSObjectProtocol?
    private let store: ScanStore
    nonisolated(unsafe) private var throttle: Double = 1   // read on integrator queue; written on main
    nonisolated(unsafe) private var integrating = false

    init(store: ScanStore) {
        self.store = store
        super.init()
        session.delegate = self
        session.delegateQueue = integrator.queue
    }

    func start() {
        guard DeviceSupport.lidarAvailable else { phase = .failed("LiDAR scene depth is not supported on this device."); return }
        let config = ARWorldTrackingConfiguration()
        config.frameSemantics = [.sceneDepth]
        config.sceneReconstruction = DeviceSupport.meshClassificationAvailable ? .meshWithClassification : .mesh
        config.environmentTexturing = .none
        config.worldAlignment = .gravity // +Y up, metres
        session.run(config, options: [.resetTracking, .removeExistingAnchors])
        integrator.queue.async { self.integrator.reset() }
        started = Date()
        integrating = true
        phase = .scanning
        observeThermal()
        timer = Timer.publish(every: 1, on: .main, in: .common).autoconnect().sink { [weak self] _ in self?.tick() }
    }

    func pause() { integrating = false; phase = .paused }
    func resume() { integrating = true; phase = .scanning }

    /// Stops capture and writes the requested outputs. Returns the stored scan (PLY + JSON sidecar).
    func finish(output: CaptureOutput) async -> StoredScan? {
        integrating = false
        phase = .finishing
        timer = nil
        let meshes = session.currentFrame?.anchors.compactMap { $0 as? ARMeshAnchor } ?? []
        session.pause()
        let cloud: PointCloud = await withCheckedContinuation { cont in
            integrator.queue.async {
                switch output {
                case .fusedPoints: cont.resume(returning: self.integrator.cloud())
                case .mesh: cont.resume(returning: MeshExporter.cloud(from: meshes))
                }
            }
        }
        guard cloud.count > 0 else { phase = .failed("Nothing was captured. Move slowly and keep the subject within 0.3–4 m."); return nil }
        let meta = CaptureSidecar(captureId: captureId.uuidString, output: output.rawValue, startedAt: started ?? Date(), duration: elapsed,
                                  device: DeviceInfo.current, settings: .init(voxelMetres: 0.005, minConfidence: "medium", maxRangeMetres: 4),
                                  stats: .init(stats), meshAnchors: meshes.count, coordinateFrame: "ARKit world, gravity-aligned, +Y up, metres",
                                  interruptions: interruptions, accuracyStatement: "Not validated. Device LiDAR accuracy depends on range, surface and motion; verify with a reference measurement before using for acceptance.")
        do {
            let s = try store.save(cloud: cloud, sidecar: meta)
            store.removeCheckpoint(captureId)
            phase = .idle
            return s
        } catch {
            phase = .failed("Saving failed: \(error.localizedDescription)")
            return nil
        }
    }

    func cancel() {
        integrating = false
        session.pause()
        timer = nil
        store.removeCheckpoint(captureId)
    }

    private var interruptions = 0

    private func tick() {
        if let started { elapsed = Date().timeIntervalSince(started) }
        integrator.queue.async {
            let s = self.integrator.stats
            Task { @MainActor in self.stats = s }
        }
        // Autosave a checkpoint every 30 s so a crash or thermal shutdown does not lose the capture.
        if phase == .scanning, Int(elapsed) % 30 == 29 { checkpoint() }
    }

    private func checkpoint() {
        let id = captureId
        integrator.queue.async {
            let cloud = self.integrator.cloud()
            Task { @MainActor in
                if (try? self.store.saveCheckpoint(cloud, id: id)) != nil { self.lastCheckpoint = Date() }
            }
        }
    }

    private func observeThermal() {
        thermalObserver = NotificationCenter.default.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.applyThermal() }
        }
    }

    private func applyThermal() {
        thermal = ProcessInfo.processInfo.thermalState
        switch thermal {
        case .serious: throttle = 3          // integrate at most ~1.7 fps
        case .critical:
            checkpoint(); pause()            // protect the device; the user can finish with what was captured
        default: throttle = 1
        }
    }
}

enum CaptureOutput: String, CaseIterable, Identifiable, Sendable {
    case fusedPoints = "fused-points", mesh
    var id: String { rawValue }
}

extension CaptureEngine: ARSessionDelegate {
    nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
        // Runs on integrator.queue (session.delegateQueue).
        guard integrating else { return }
        _ = integrator.integrate(frame, throttle: throttle)
    }

    nonisolated func session(_ session: ARSession, cameraDidChangeTrackingState camera: ARCamera) {
        let text: String
        switch camera.trackingState {
        case .normal: text = "normal"
        case .notAvailable: text = "notAvailable"
        case .limited(let r):
            switch r {
            case .excessiveMotion: text = "excessiveMotion"
            case .insufficientFeatures: text = "insufficientFeatures"
            case .relocalizing: text = "relocalizing"
            case .initializing: text = "initializing"
            @unknown default: text = "limited"
            }
        }
        Task { @MainActor in self.tracking = text }
    }

    nonisolated func session(_ session: ARSession, didAdd anchors: [ARAnchor]) {
        let n = anchors.filter { $0 is ARMeshAnchor }.count
        if n > 0 { Task { @MainActor in self.meshAnchorCount += n } }
    }

    nonisolated func sessionWasInterrupted(_ session: ARSession) {
        Task { @MainActor in self.interruptions += 1; self.phase = .interrupted; self.checkpoint() }
    }

    /// Depth integration only resumes once tracking is `.normal` again (i.e. relocalized into
    /// the same world frame); frames during relocalization are skipped by DepthIntegrator.
    nonisolated func sessionInterruptionEnded(_ session: ARSession) {
        Task { @MainActor in if self.phase == .interrupted { self.phase = .scanning } }
    }

    nonisolated func sessionShouldAttemptRelocalization(_ session: ARSession) -> Bool { true }

    nonisolated func session(_ session: ARSession, didFailWithError error: Error) {
        Task { @MainActor in self.phase = .failed(error.localizedDescription) }
    }
}
