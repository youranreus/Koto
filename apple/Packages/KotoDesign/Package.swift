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
        .package(url: "https://github.com/gonzalezreal/textual.git", from: "0.5.0"),
    ],
    targets: [
        .target(
            name: "KotoDesign",
            dependencies: [
                .product(name: "KotoCore", package: "KotoCore"),
                .product(name: "Textual", package: "textual"),
            ],
            resources: [
                .process("Resources"),
            ]
        ),
        .testTarget(
            name: "KotoDesignTests",
            dependencies: ["KotoDesign"]
        ),
    ]
)
