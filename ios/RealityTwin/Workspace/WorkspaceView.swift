import SwiftUI
import WebKit
import Combine
import UniformTypeIdentifiers

/// Hosts the bundled web workspace (same code as the PWA) in a WKWebView.
///
/// The bundle is served through a custom scheme (rt-app://app/...) rather than file:// so the
/// page has a stable origin: IndexedDB persistence, ES modules and module workers need one.
/// Captured scans are served from the app's protected store under rt-app://app/captures/.
/// No remote content is loaded by this view.
struct WorkspaceView: UIViewRepresentable {
    @ObservedObject var bridge: WorkspaceBridge
    @EnvironmentObject private var store: ScanStore

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(BundleSchemeHandler(store: store), forURLScheme: BundleSchemeHandler.scheme)
        cfg.userContentController.add(bridge, name: "rtCapture")
        cfg.websiteDataStore = .default() // persistent IndexedDB
        let web = WKWebView(frame: .zero, configuration: cfg)
        web.isOpaque = false
        web.backgroundColor = .black
        web.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        bridge.webView = web
        web.load(URLRequest(url: URL(string: "\(BundleSchemeHandler.scheme)://app/index.html")!))
        return web
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

/// JS ⇄ native bridge. JS → native: {action:"capture", assetId, assetTag, lang}.
/// native → JS: window.rtNativeImport({url, name, assetId, sidecar}).
@MainActor
final class WorkspaceBridge: NSObject, ObservableObject, WKScriptMessageHandler {
    weak var webView: WKWebView?
    let captureRequests = PassthroughSubject<CaptureRequest, Never>()
    private var pendingAsset: String?

    /// WebKit delivers script messages on the main thread; `assumeIsolated` states that (and traps
    /// if it were ever violated) so this compiles whether or not the SDK marks the protocol @MainActor.
    nonisolated func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated {
            guard let body = message.body as? [String: Any], body["action"] as? String == "capture",
                  let assetId = body["assetId"] as? String, let tag = body["assetTag"] as? String else { return }
            let arabic = (body["lang"] as? String) == "ar"
            self.pendingAsset = assetId
            self.captureRequests.send(CaptureRequest(assetId: assetId, assetTag: tag, arabic: arabic))
        }
    }

    func deliver(_ scan: StoredScan) {
        let enc = JSONEncoder(); enc.dateEncodingStrategy = .iso8601
        let sidecar = (try? enc.encode(scan.sidecar)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
        let payload: [String: String] = ["url": "\(BundleSchemeHandler.scheme)://app/captures/\(scan.plyURL.lastPathComponent)",
                                         "name": "LiDAR \(scan.sidecar.output) \(ISO8601DateFormatter().string(from: scan.sidecar.startedAt)).ply",
                                         "assetId": pendingAsset ?? ""]
        let json = (try? JSONSerialization.data(withJSONObject: payload)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        webView?.evaluateJavaScript("window.rtNativeImport(Object.assign(\(json), {sidecar: \(sidecar)}))")
    }
}

/// Serves Bundle/Web/* and protected captures. Paths are confined to their roots.
final class BundleSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "rt-app"
    private let webRoot = Bundle.main.resourceURL!.appendingPathComponent("Web", isDirectory: true).standardizedFileURL
    private let store: ScanStore

    init(store: ScanStore) { self.store = store }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
        let path = url.path.removingPercentEncoding ?? url.path
        var file: URL?
        if path.hasPrefix("/captures/") {
            file = MainActor.assumeIsolated { store.file(named: String(path.dropFirst("/captures/".count))) }
        } else {
            let candidate = webRoot.appendingPathComponent(path == "/" ? "index.html" : String(path.dropFirst())).standardizedFileURL
            if candidate.path.hasPrefix(webRoot.path + "/") { file = candidate }
        }
        guard let file, let data = try? Data(contentsOf: file) else {
            task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: [:])!)
            task.didFinish(); return
        }
        let mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        let type = ["js": "text/javascript", "mjs": "text/javascript", "webmanifest": "application/manifest+json"][file.pathExtension] ?? mime
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                        headerFields: ["Content-Type": type, "Content-Length": "\(data.count)", "Cache-Control": "no-store"])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
