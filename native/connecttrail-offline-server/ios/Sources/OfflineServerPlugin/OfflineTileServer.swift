import Foundation
import Network
import SQLite3

struct TileMapEntry {
    let id: String
    let path: String
    let style: String
    let minZoom: Int
    let maxZoom: Int
}

enum OfflineTileServerError: Error {
    case cancelled
}

private final class CompletionGate {
    private let lock = NSLock()
    private var completed = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if completed { return false }
        completed = true
        return true
    }
}

final class OfflineTileServer {
    private let requestedPort: UInt16
    private var maps: [TileMapEntry]
    private let queue = DispatchQueue(label: "com.connecttrail.offlineserver", attributes: .concurrent)
    private let lock = NSLock()
    private var databases: [String: OpaquePointer] = [:]
    private var schemes: [String: String] = [:]
    private var listener: NWListener?
    private var stopped = false
    private var token: String = ""
    private(set) var port: UInt16 = 0

    var baseUrl: String { "http://127.0.0.1:\(port)" }

    var mapCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return maps.count
    }

    init(port: UInt16, maps: [TileMapEntry], token: String = "") throws {
        self.requestedPort = port
        self.maps = maps
        self.token = token
    }

    private var corsHeader: String {
        lock.lock()
        defer { lock.unlock() }
        return token.isEmpty ? "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\n" : ""
    }

    private func tokenMatches(_ target: String) -> Bool {
        lock.lock()
        let current = token
        lock.unlock()
        if current.isEmpty { return true }
        guard let query = target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).dropFirst().first.map(String.init) else { return false }
        for part in query.split(separator: "&") {
            let value = String(part)
            if !value.hasPrefix("token=") { continue }
            let raw = String(value.dropFirst(6))
            let supplied = raw.removingPercentEncoding ?? raw
            return supplied == current
        }
        return false
    }

    func start(completion: @escaping (Result<UInt16, Error>) -> Void) {
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        let endpointPort: NWEndpoint.Port = requestedPort == 0 ? .any : (NWEndpoint.Port(rawValue: requestedPort) ?? .any)
        parameters.requiredLocalEndpoint = NWEndpoint.hostPort(host: NWEndpoint.Host("127.0.0.1"), port: endpointPort)
        let created: NWListener
        do {
            created = try NWListener(using: parameters)
        } catch {
            completion(.failure(error))
            return
        }
        lock.lock()
        listener = created
        lock.unlock()
        let gate = CompletionGate()
        created.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                guard gate.claim() else { return }
                created.stateUpdateHandler = nil
                let assigned = created.port?.rawValue ?? self.requestedPort
                self.port = assigned
                completion(.success(assigned))
            case .failed(let error):
                guard gate.claim() else { return }
                created.stateUpdateHandler = nil
                self.lock.lock()
                self.listener = nil
                self.lock.unlock()
                completion(.failure(error))
            case .cancelled:
                if gate.claim() {
                    created.stateUpdateHandler = nil
                    completion(.failure(OfflineTileServerError.cancelled))
                }
            default:
                break
            }
        }
        created.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        created.start(queue: queue)
    }

    func updateMaps(_ nextMaps: [TileMapEntry], token nextToken: String? = nil) {
        lock.lock()
        if let nextToken { token = nextToken }
        let activeIds = Set(nextMaps.map { $0.id })
        let staleIds = databases.keys.filter { !activeIds.contains($0) }
        for id in staleIds {
            if let database = databases.removeValue(forKey: id) {
                sqlite3_close(database)
            }
            schemes.removeValue(forKey: id)
        }
        maps = nextMaps
        lock.unlock()
    }

    func stop() {
        lock.lock()
        stopped = true
        maps = []
        let currentListener = listener
        listener = nil
        for database in databases.values {
            sqlite3_close(database)
        }
        databases.removeAll()
        schemes.removeAll()
        lock.unlock()
        currentListener?.cancel()
    }

    deinit {
        stop()
    }

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        receive(connection, buffer: Data())
    }

    private func receive(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [weak self] data, _, isComplete, error in
            guard let self else {
                connection.cancel()
                return
            }
            var requestData = buffer
            if let data {
                requestData.append(data)
            }
            if let headerEnd = requestData.range(of: Data("\r\n\r\n".utf8)) {
                let header = requestData.subdata(in: 0..<headerEnd.lowerBound)
                let response = self.response(for: header)
                connection.send(content: response, completion: .contentProcessed { _ in
                    connection.cancel()
                })
                return
            }
            if requestData.count > 16_384 || isComplete || error != nil {
                connection.cancel()
                return
            }
            self.receive(connection, buffer: requestData)
        }
    }

    private func response(for header: Data) -> Data {
        let text = String(data: header, encoding: .ascii) ?? ""
        let requestLine = text.components(separatedBy: "\r\n").first ?? text.components(separatedBy: "\n").first ?? ""
        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2 else {
            return errorResponse(status: 400, reason: "Bad Request")
        }
        let method = parts[0].uppercased()
        let target = String(parts[1])
        guard target.hasPrefix("/") else {
            return errorResponse(status: 400, reason: "Bad Request")
        }
        let path = target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? target
        if method == "OPTIONS" {
            return emptyResponse(status: 204, reason: "No Content")
        }
        if method != "GET" {
            return errorResponse(status: 405, reason: "Method Not Allowed")
        }
        guard tokenMatches(target) else {
            return errorResponse(status: 403, reason: "Forbidden")
        }
        if path == "/health" {
            lock.lock()
            let count = maps.count
            lock.unlock()
            return jsonResponse("{\"ok\":true,\"maps\":\(count)}")
        }
        if path.hasPrefix("/tile/") {
            return tileResponse(path: path)
        }
        return errorResponse(status: 404, reason: "Not Found")
    }

    private func tileResponse(path: String) -> Data {
        let segments = path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        guard segments.count == 5, segments[0] == "tile" else {
            return errorResponse(status: 404, reason: "Not Found")
        }
        let style = segments[1]
        guard style == "map" || style == "satellite" || style == "terrain" else {
            return errorResponse(status: 404, reason: "Not Found")
        }
        guard let zoom = Int(segments[2]), let x = Int(segments[3]), let y = Int(segments[4]), zoom >= 0, zoom <= 24 else {
            return errorResponse(status: 400, reason: "Bad Request")
        }
        let maxIndex = (1 << zoom) - 1
        guard x >= 0, y >= 0, x <= maxIndex, y <= maxIndex else {
            return errorResponse(status: 400, reason: "Bad Request")
        }
        guard let tile = findTile(style: style, zoom: zoom, x: x, y: y) else {
            return errorResponse(status: 404, reason: "Not Found")
        }
        return binaryResponse(data: tile.data, contentType: tile.contentType)
    }

    private func findTile(style: String, zoom: Int, x: Int, y: Int) -> (data: Data, contentType: String)? {
        lock.lock()
        defer { lock.unlock() }
        if stopped { return nil }
        for entry in maps {
            if entry.style != style || zoom < entry.minZoom || zoom > entry.maxZoom { continue }
            guard let database = databaseLocked(for: entry) else { continue }
            let scheme = schemes[entry.id] ?? "tms"
            let row = Int64(scheme == "xyz" ? y : (1 << zoom) - 1 - y)
            var statement: OpaquePointer?
            guard sqlite3_prepare_v2(database, "SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 1", -1, &statement, nil) == SQLITE_OK else { continue }
            defer { sqlite3_finalize(statement) }
            sqlite3_bind_int(statement, 1, Int32(zoom))
            sqlite3_bind_int(statement, 2, Int32(x))
            sqlite3_bind_int64(statement, 3, row)
            if sqlite3_step(statement) == SQLITE_ROW {
                let length = Int(sqlite3_column_bytes(statement, 0))
                if length > 0, let pointer = sqlite3_column_blob(statement, 0) {
                    let data = Data(bytes: pointer, count: length)
                    return (data, contentType(for: data))
                }
            }
        }
        return nil
    }

    private func databaseLocked(for entry: TileMapEntry) -> OpaquePointer? {
        if let existing = databases[entry.id] {
            return existing
        }
        var database: OpaquePointer?
        guard sqlite3_open_v2(entry.path, &database, SQLITE_OPEN_READONLY, nil) == SQLITE_OK, let opened = database else {
            if let database {
                sqlite3_close(database)
            }
            return nil
        }
        databases[entry.id] = opened
        var statement: OpaquePointer?
        if sqlite3_prepare_v2(opened, "SELECT value FROM metadata WHERE name = 'scheme' LIMIT 1", -1, &statement, nil) == SQLITE_OK {
            if sqlite3_step(statement) == SQLITE_ROW, let text = sqlite3_column_text(statement, 0) {
                schemes[entry.id] = String(cString: text).lowercased()
            }
            sqlite3_finalize(statement)
        }
        return opened
    }

    private func contentType(for data: Data) -> String {
        let bytes = [UInt8](data.prefix(12))
        if bytes.count >= 4, bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4E, bytes[3] == 0x47 {
            return "image/png"
        }
        if bytes.count >= 2, bytes[0] == 0xFF, bytes[1] == 0xD8 {
            return "image/jpeg"
        }
        if bytes.count >= 12,
           bytes[0] == 0x52, bytes[1] == 0x49, bytes[2] == 0x46, bytes[3] == 0x46,
           bytes[8] == 0x57, bytes[9] == 0x45, bytes[10] == 0x42, bytes[11] == 0x50 {
            return "image/webp"
        }
        return "image/png"
    }

    private func binaryResponse(data: Data, contentType: String) -> Data {
        var response = Data()
        response.append(Data(("HTTP/1.1 200 OK\r\n" +
            "Content-Type: \(contentType)\r\n" +
            "Content-Length: \(data.count)\r\n" +
            "Cache-Control: public, max-age=86400\r\n" +
            corsHeader +
            "Connection: close\r\n\r\n").utf8))
        response.append(data)
        return response
    }

    private func errorResponse(status: Int, reason: String) -> Data {
        let body = Data(reason.utf8)
        var response = Data()
        response.append(Data(("HTTP/1.1 \(status) \(reason)\r\n" +
            "Content-Type: text/plain; charset=utf-8\r\n" +
            "Content-Length: \(body.count)\r\n" +
            corsHeader +
            "Connection: close\r\n\r\n").utf8))
        response.append(body)
        return response
    }

    private func jsonResponse(_ json: String) -> Data {
        let body = Data(json.utf8)
        var response = Data()
        response.append(Data(("HTTP/1.1 200 OK\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            "Content-Length: \(body.count)\r\n" +
            corsHeader +
            "Connection: close\r\n\r\n").utf8))
        response.append(body)
        return response
    }

    private func emptyResponse(status: Int, reason: String) -> Data {
        return Data(("HTTP/1.1 \(status) \(reason)\r\n" +
            "Content-Length: 0\r\n" +
            corsHeader +
            "Connection: close\r\n\r\n").utf8)
    }
}
