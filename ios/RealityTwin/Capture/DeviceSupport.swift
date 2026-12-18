import ARKit

enum DeviceSupport {
    /// LiDAR devices support both scene depth and mesh reconstruction (iPhone 12 Pro and later Pro models, iPad Pro 2020+).
    static var lidarAvailable: Bool {
        ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)
            && ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh)
    }
    static var meshClassificationAvailable: Bool {
        ARWorldTrackingConfiguration.supportsSceneReconstruction(.meshWithClassification)
    }
}
