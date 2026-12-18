// swift-tools-version:5.9
// RealityTwinCore — Foundation-only geometry used by the iOS capture app.
// Builds and tests on Linux (CI) and Apple platforms; no ARKit dependency.
import PackageDescription

let package = Package(
    name: "RealityTwinCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "RealityTwinCore", targets: ["RealityTwinCore"])],
    targets: [
        .target(name: "RealityTwinCore"),
        .testTarget(name: "RealityTwinCoreTests", dependencies: ["RealityTwinCore"]),
    ]
)
