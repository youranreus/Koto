// swift-tools-version: 6.2

import PackageDescription

let package = Package(
    name: "KotoDesign",
    platforms: [
        .macOS(.v26),
        .iOS(.v26),
    ],
    products: [
        .library(
            name: "KotoDesign",
            targets: ["KotoDesign"]
        ),
    ],
    dependencies: [
        .package(path: "../KotoCore"),
    ],
    targets: [
        .target(
            name: "KotoDesign",
            dependencies: [
                .product(name: "KotoCore", package: "KotoCore"),
            ]
        ),
        .testTarget(
            name: "KotoDesignTests",
            dependencies: ["KotoDesign"]
        ),
    ]
)
