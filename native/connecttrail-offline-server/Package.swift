// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ConnectTrailOfflineServer",
    platforms: [.iOS(.v14)],
    products: [
        .library(
            name: "ConnectTrailOfflineServer",
            targets: ["OfflineServerPlugin"]
        )
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "7.0.0")
    ],
    targets: [
        .target(
            name: "OfflineServerPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm")
            ],
            path: "ios/Sources/OfflineServerPlugin",
            linkerSettings: [
                .linkedLibrary("sqlite3")
            ]
        )
    ]
)
