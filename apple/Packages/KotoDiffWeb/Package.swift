// swift-tools-version: 6.2

import PackageDescription

let package = Package(
    name: "KotoDiffWeb",
    platforms: [
        .macOS(.v26),
        .iOS(.v26),
    ],
    products: [
        .library(
            name: "KotoDiffWeb",
            targets: ["KotoDiffWeb"]
        ),
    ],
    targets: [
        .target(
            name: "KotoDiffWeb",
            path: ".",
            exclude: [
                "Package.swift",
                "Tests",
            ],
            sources: [
                "Sources/KotoDiffWeb",
            ],
            resources: [
                .copy("Resources"),
                .copy("Reader"),
            ]
        ),
        .testTarget(
            name: "KotoDiffWebTests",
            dependencies: ["KotoDiffWeb"],
            path: "Tests/KotoDiffWebTests"
        ),
    ]
)
