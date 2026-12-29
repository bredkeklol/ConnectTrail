import Capacitor
import Foundation

@objc(ConnectTrailOfflineServerPlugin)
public class ConnectTrailOfflineServerPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ConnectTrailOfflineServerPlugin"
    public let jsName = "ConnectTrailOfflineServer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise)
    ]

    private var server: OfflineTileServer?
    private let lock = NSLock()

    @objc func start(_ call: CAPPluginCall) {
        let rawPort = (call.getInt("port") ?? 0)
        let requestedPort = UInt16(min(65535, max(0, rawPort)))
        let rawMaps = call.getArray("maps") ?? []
        var entries: [TileMapEntry] = []
        for item in rawMaps {
            guard let map = item as? [String: Any],
                  let id = map["id"] as? String, !id.isEmpty,
                  let rawPath = map["path"] as? String, !rawPath.isEmpty else { continue }
            let rawStyle = map["style"] as? String ?? "map"
            let style = rawStyle == "satellite" || rawStyle == "terrain" ? rawStyle : "map"
            let rawMinZoom = (map["minZoom"] as? NSNumber)?.intValue ?? 0
            let rawMaxZoom = (map["maxZoom"] as? NSNumber)?.intValue ?? 24
            let minZoom = max(0, min(24, rawMinZoom))
            let maxZoom = max(minZoom, min(24, rawMaxZoom))
            entries.append(TileMapEntry(id: id, path: localPath(from: rawPath), style: style, minZoom: minZoom, maxZoom: maxZoom))
        }
        if entries.isEmpty {
            lock.lock()
            server?.stop()
            server = nil
            lock.unlock()
            call.resolve(statusFields(running: false, baseUrl: nil, port: 0, maps: 0))
            return
        }
        let token = (call.getString("token") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard token.count >= 16 else {
            call.reject("Yerel harita sunucusu oturum anahtarı gerekli.")
            return
        }
        lock.lock()
        let existing = server
        lock.unlock()
        if let existing {
            existing.updateMaps(entries, token: token)
            call.resolve(statusFields(running: true, baseUrl: existing.baseUrl, port: existing.port, maps: entries.count))
            return
        }
        do {
            let created = try OfflineTileServer(port: requestedPort, maps: entries, token: token)
            created.start { [weak self] result in
                guard let self else { return }
                switch result {
                case .success(let port):
                    self.lock.lock()
                    self.server = created
                    self.lock.unlock()
                    call.resolve(self.statusFields(running: true, baseUrl: created.baseUrl, port: port, maps: entries.count))
                case .failure(let error):
                    call.reject("Yerel harita sunucusu başlatılamadı: \(error.localizedDescription)")
                }
            }
        } catch {
            call.reject("Yerel harita sunucusu başlatılamadı: \(error.localizedDescription)")
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        lock.lock()
        server?.stop()
        server = nil
        lock.unlock()
        call.resolve()
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        lock.lock()
        let current = server
        lock.unlock()
        if let current {
            call.resolve(statusFields(running: true, baseUrl: current.baseUrl, port: current.port, maps: current.mapCount))
        } else {
            call.resolve(statusFields(running: false, baseUrl: nil, port: 0, maps: 0))
        }
    }

    deinit {
        server?.stop()
    }

    private func statusFields(running: Bool, baseUrl: String?, port: UInt16, maps: Int) -> [String: Any] {
        var result: [String: Any] = [
            "running": running,
            "port": Int(port),
            "maps": maps
        ]
        if let baseUrl {
            result["baseUrl"] = baseUrl
        }
        return result
    }

    private func localPath(from value: String) -> String {
        if let url = URL(string: value), url.isFileURL {
            return url.path
        }
        return value.removingPercentEncoding ?? value
    }
}
