// swift-tools-version: 6.2

import PackageDescription

let package = Package(
    name: "KotoCore",
    platforms: [
        .macOS(.v26),
        .iOS(.v26),
    ],
    products: [
        .library(
            name: "KotoCore",
            targets: ["KotoCore"]
        ),
    ],
    dependencies: [
        .package(path: "../KotoProtocol"),
    ],
    targets: [
        .target(
            name: "KotoCore",
            dependencies: [
                .product(name: "KotoProtocol", package: "KotoProtocol"),
            ]
        ),
        .testTarget(
            name: "KotoCoreTests",
            dependencies: ["KotoCore"]
        ),
    ]
)
