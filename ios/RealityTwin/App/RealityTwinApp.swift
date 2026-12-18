import SwiftUI

/// RealityTwin 3.0 iOS shell: the shared web workspace (Atlas, Stage, Journey, QA, reports)
/// plus native ARKit/LiDAR capture that the workspace invokes for the selected asset.
@main
struct RealityTwinApp: App {
    @StateObject private var store = ScanStore()
    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .preferredColorScheme(.dark)
        }
    }
}

struct CaptureRequest: Identifiable, Equatable {
    let id = UUID()
    let assetId: String
    let assetTag: String
    let arabic: Bool
}

struct RootView: View {
    @EnvironmentObject private var store: ScanStore
    @State private var request: CaptureRequest?
    @State private var unsupported = false
    @StateObject private var bridge = WorkspaceBridge()

    var body: some View {
        WorkspaceView(bridge: bridge)
            .ignoresSafeArea()
            .onReceive(bridge.captureRequests) { req in
                if DeviceSupport.lidarAvailable { request = req } else { unsupported = true }
            }
            .fullScreenCover(item: $request) { req in
                CaptureView(request: req) { result in
                    request = nil
                    if let result { bridge.deliver(result) }
                }
                .environmentObject(store)
            }
            .alert("LiDAR not available", isPresented: $unsupported) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("This device has no LiDAR scanner (or scene depth is unsupported). Import scans from another device instead.")
            }
    }
}
