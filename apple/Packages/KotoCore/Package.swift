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
        .package(url: "https://github.com/groue/GRDB.swift.git", from: "7.0.0"),
    ],
    targets: [
        .target(
            name: "KotoCore",
            dependencies: [
                .product(name: "KotoProtocol", package: "KotoProtocol"),
                .product(name: "GRDB", package: "GRDB.swift"),
            ]
        ),
        .testTarget(
            name: "KotoCoreTests",
            dependencies: ["KotoCore"]
        ),
    ]
)
