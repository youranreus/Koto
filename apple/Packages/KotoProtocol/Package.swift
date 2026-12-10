// swift-tools-version: 6.2

import PackageDescription

let package = Package(
    name: "KotoProtocol",
    platforms: [
        .macOS(.v26),
        .iOS(.v26),
    ],
    products: [
        .library(
            name: "KotoProtocol",
            targets: ["KotoProtocol"]
        ),
    ],
    targets: [
        .target(
            name: "KotoProtocol"
        ),
        .testTarget(
            name: "KotoProtocolTests",
            dependencies: ["KotoProtocol"]
        ),
    ]
)
