import SwiftUI
import ARKit
import RealityKit
import RealityTwinCore

/// Full-screen capture: live camera with ARKit's reconstructed mesh overlaid, a minimal HUD
/// (tracking, thermal, capture evidence, operator hints) and Start/Pause/Finish.
/// HUD numbers describe the capture process; they are not accuracy claims.
struct CaptureView: View {
    let request: CaptureRequest
    let onDone: (StoredScan?) -> Void
    @EnvironmentObject private var store: ScanStore
    @StateObject private var holder = EngineHolder()

    var body: some View {
        ZStack {
            if let engine = holder.engine {
                CaptureScreen(engine: engine, request: request, onDone: onDone)
            }
        }
        .background(Color.black)
        .environment(\.layoutDirection, request.arabic ? .rightToLeft : .leftToRight)
        .onAppear { holder.make(store: store); holder.engine?.start() }
    }
}

/// Observes the engine directly so the HUD re-renders on every published change
/// (an object nested inside another ObservableObject is not observed by SwiftUI).
private struct CaptureScreen: View {
    @ObservedObject var engine: CaptureEngine
    let request: CaptureRequest
    let onDone: (StoredScan?) -> Void
    @State private var output: CaptureOutput = .fusedPoints

    var body: some View {
        ZStack {
            ARViewContainer(session: engine.session).ignoresSafeArea()
            VStack(spacing: 10) {
                header(engine)
                Spacer()
                hints(engine)
                controls(engine)
            }
            .padding()
        }
    }

    private func header(_ e: CaptureEngine) -> some View {
        HStack {
            Button { e.cancel(); onDone(nil) } label: { Image(systemName: "xmark").font(.headline).padding(12) }
                .background(.ultraThinMaterial, in: Circle())
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text(request.assetTag).font(.headline.monospaced())
                Text("\(Int(e.elapsed)) s · \(e.stats.confirmedVoxels.formatted()) voxels · \(e.meshAnchorCount) mesh")
                    .font(.caption.monospaced()).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(.ultraThinMaterial, in: Capsule())
        }
        .foregroundStyle(.white)
    }

    @ViewBuilder private func hints(_ e: CaptureEngine) -> some View {
        let items = hintTexts(e)
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(items, id: \.self) { Label($0, systemImage: "exclamationmark.triangle").font(.callout) }
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 16))
            .foregroundStyle(.orange)
        }
        if case .failed(let msg) = e.phase {
            Text(msg).font(.callout).padding(12).background(.red.opacity(0.85), in: RoundedRectangle(cornerRadius: 14)).foregroundStyle(.white)
        }
    }

    private func hintTexts(_ e: CaptureEngine) -> [String] {
        var out: [String] = []
        if e.tracking != "normal" { out.append("Tracking: \(e.tracking) — slow down, add visible texture or light") }
        if e.thermal == .serious { out.append("Device is hot — capture rate reduced") }
        if e.thermal == .critical { out.append("Device too hot — capture paused, checkpoint saved") }
        if e.phase == .interrupted { out.append("Interrupted — return to the same view to relocalize") }
        for h in e.stats.hints {
            switch h {
            case "lowConfidence": out.append("Many low-confidence depth samples — move closer, avoid shiny or wet surfaces")
            case "tooFar": out.append("Much of the view is beyond 4 m — move closer to the asset")
            case "revisit": out.append("Sweep areas again from a second angle")
            default: break
            }
        }
        return out
    }

    private func controls(_ e: CaptureEngine) -> some View {
        VStack(spacing: 12) {
            Picker("Output", selection: $output) {
                Text("Fused LiDAR points").tag(CaptureOutput.fusedPoints)
                Text("ARKit mesh").tag(CaptureOutput.mesh)
            }
            .pickerStyle(.segmented)
            HStack(spacing: 16) {
                Button(e.phase == .paused ? "Resume" : "Pause") { e.phase == .paused ? e.resume() : e.pause() }
                    .buttonStyle(.bordered).tint(.white)
                Button {
                    Task { let s = await e.finish(output: output); if let s { onDone(s) } }
                } label: { Text("Finish & send to workspace").bold().frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent).tint(Color(red: 0.96, green: 0.65, blue: 0.14))
                    .disabled(e.phase == .finishing || e.stats.confirmedVoxels == 0)
            }
        }
        .padding(14)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 22))
    }
}

@MainActor final class EngineHolder: ObservableObject {
    @Published var engine: CaptureEngine?
    func make(store: ScanStore) { if engine == nil { engine = CaptureEngine(store: store) } }
}

/// RealityKit ARView bound to the engine's session, showing ARKit's scene-understanding mesh.
struct ARViewContainer: UIViewRepresentable {
    let session: ARSession
    func makeUIView(context: Context) -> ARView {
        let v = ARView(frame: .zero, cameraMode: .ar, automaticallyConfigureSession: false)
        v.session = session
        v.debugOptions.insert(.showSceneUnderstanding)
        v.renderOptions.insert(.disableMotionBlur)
        return v
    }
    func updateUIView(_ uiView: ARView, context: Context) {}
}
