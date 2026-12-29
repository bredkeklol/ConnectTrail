package com.connecttrail.offlineserver

import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal data class TileMapEntry(
    val id: String,
    val path: String,
    val style: String,
    val minZoom: Int,
    val maxZoom: Int,
)

internal class OfflineTileServer(
    private val requestedPort: Int,
    initialMaps: List<TileMapEntry>,
    initialToken: String = "",
) {
    private val serverSocket = ServerSocket()
    private val executor: ExecutorService = Executors.newFixedThreadPool(4) { runnable ->
        Thread(runnable, "connecttrail-offline-tiles").apply { isDaemon = true }
    }
    private val running = AtomicBoolean(false)
    private val databases = ConcurrentHashMap<String, SQLiteDatabase>()
    private val schemes = ConcurrentHashMap<String, String>()

    @Volatile
    private var maps: List<TileMapEntry> = initialMaps

    @Volatile
    private var token: String = initialToken

    val port: Int get() = serverSocket.localPort
    val baseUrl: String get() = "http://127.0.0.1:${serverSocket.localPort}"
    val mapCount: Int get() = maps.size

    fun start(): Int {
        serverSocket.reuseAddress = true
        serverSocket.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), requestedPort))
        running.set(true)
        Thread({ acceptLoop() }, "connecttrail-offline-http").apply { isDaemon = true }.start()
        return serverSocket.localPort
    }

    fun updateMaps(nextMaps: List<TileMapEntry>, nextToken: String = token) {
        token = nextToken
        maps = nextMaps
        val activeIds = nextMaps.map { it.id }.toSet()
        for (id in databases.keys.filter { it !in activeIds }) {
            databases.remove(id)?.let { closeDatabase(it) }
            schemes.remove(id)
        }
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) {
            closeAllDatabases()
            return
        }
        try {
            serverSocket.close()
        } catch (_: IOException) {
        }
        executor.shutdownNow()
        try {
            executor.awaitTermination(1, TimeUnit.SECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        closeAllDatabases()
    }

    private fun acceptLoop() {
        while (running.get()) {
            val socket = try {
                serverSocket.accept()
            } catch (_: SocketException) {
                break
            } catch (_: IOException) {
                if (!running.get()) break else continue
            }
            try {
                executor.execute { handleSocket(socket) }
            } catch (_: Exception) {
                try {
                    socket.close()
                } catch (_: IOException) {
                }
            }
        }
    }

    private fun handleSocket(socket: Socket) {
        try {
            socket.soTimeout = 5000
            val input = BufferedInputStream(socket.getInputStream())
            val output = BufferedOutputStream(socket.getOutputStream())
            val requestLine = readRequestLine(input)
            if (requestLine == null) {
                writeError(output, 400, "Bad Request")
                return
            }
            val parts = requestLine.split(" ")
            if (parts.size < 2) {
                writeError(output, 400, "Bad Request")
                return
            }
            val method = parts[0].uppercase()
            val target = parts[1]
            if (!target.startsWith("/")) {
                writeError(output, 400, "Bad Request")
                return
            }
            val path = target.substringBefore("?")
            when {
                method == "OPTIONS" -> writeEmpty(output, 204)
                method != "GET" -> writeError(output, 405, "Method Not Allowed")
                !tokenMatches(target) -> writeError(output, 403, "Forbidden")
                path == "/health" -> writeJson(output, "{\"ok\":true,\"maps\":${maps.size}}")
                path.startsWith("/tile/") -> handleTile(path, output)
                else -> writeError(output, 404, "Not Found")
            }
        } catch (_: IOException) {
        } catch (_: Exception) {
        } finally {
            try {
                socket.close()
            } catch (_: IOException) {
            }
        }
    }

    private fun readRequestLine(input: BufferedInputStream): String? {
        val buffer = StringBuilder()
        var total = 0
        while (total < 16384) {
            val value = input.read()
            if (value < 0) break
            total++
            buffer.append(value.toChar())
            val size = buffer.length
            if (size >= 4 &&
                buffer[size - 4] == '\r' && buffer[size - 3] == '\n' &&
                buffer[size - 2] == '\r' && buffer[size - 1] == '\n'
            ) break
            if (size >= 2 && buffer[size - 2] == '\n' && buffer[size - 1] == '\n') break
        }
        if (buffer.isEmpty()) return null
        val headers = buffer.toString()
        val firstLine = headers.substringBefore("\r\n").substringBefore("\n")
        return firstLine.trim().ifEmpty { null }
    }

    private fun tokenMatches(target: String): Boolean {
        if (token.isEmpty()) return true
        val query = target.substringAfter("?", "")
        if (query.isEmpty()) return false
        for (part in query.split("&")) {
            if (!part.startsWith("token=")) continue
            val supplied = try {
                URLDecoder.decode(part.substringAfter("token="), "UTF-8")
            } catch (_: Exception) {
                ""
            }
            return supplied == token
        }
        return false
    }

    private fun handleTile(path: String, output: BufferedOutputStream) {
        val segments = path.split('/')
        if (segments.size != 6 || segments[1] != "tile") {
            writeError(output, 404, "Not Found")
            return
        }
        val style = when (segments[2]) {
            "map", "satellite", "terrain" -> segments[2]
            else -> {
                writeError(output, 404, "Not Found")
                return
            }
        }
        val z = segments[3].toIntOrNull()
        val x = segments[4].toIntOrNull()
        val y = segments[5].toIntOrNull()
        if (z == null || x == null || y == null || z < 0 || z > 24) {
            writeError(output, 400, "Bad Request")
            return
        }
        val maxIndex = (1 shl z) - 1
        if (x < 0 || y < 0 || x > maxIndex || y > maxIndex) {
            writeError(output, 400, "Bad Request")
            return
        }
        val tile = findTile(style, z, x, y)
        if (tile == null) {
            writeError(output, 404, "Not Found")
            return
        }
        writeBytes(output, 200, "OK", tile.second, tile.first)
    }

    private fun findTile(style: String, zoom: Int, x: Int, y: Int): Pair<ByteArray, String>? {
        for (entry in maps) {
            if (entry.style != style || zoom < entry.minZoom || zoom > entry.maxZoom) continue
            val database = databaseFor(entry) ?: continue
            val row = if (schemes[entry.id] == "xyz") y else (1 shl zoom) - 1 - y
            var cursor: Cursor? = null
            try {
                cursor = database.rawQuery(
                    "SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 1",
                    arrayOf(zoom.toString(), x.toString(), row.toString()),
                )
                if (cursor.moveToFirst()) {
                    val bytes = cursor.getBlob(0)
                    if (bytes != null && bytes.isNotEmpty()) return bytes to contentType(bytes)
                }
            } catch (_: SQLiteException) {
            } catch (_: IllegalStateException) {
            } finally {
                cursor?.close()
            }
        }
        return null
    }

    private fun databaseFor(entry: TileMapEntry): SQLiteDatabase? {
        val existing = databases[entry.id]
        if (existing != null) {
            if (existing.isOpen) return existing
            databases.remove(entry.id)
        }
        val database = try {
            SQLiteDatabase.openDatabase(entry.path, null, SQLiteDatabase.OPEN_READONLY)
        } catch (_: Exception) {
            return null
        }
        databases[entry.id] = database
        schemes[entry.id] = readScheme(database)
        return database
    }

    private fun readScheme(database: SQLiteDatabase): String {
        var cursor: Cursor? = null
        return try {
            cursor = database.rawQuery("SELECT value FROM metadata WHERE name = 'scheme' LIMIT 1", null)
            if (cursor.moveToFirst()) cursor.getString(0)?.lowercase() ?: "tms" else "tms"
        } catch (_: Exception) {
            "tms"
        } finally {
            cursor?.close()
        }
    }

    private fun contentType(bytes: ByteArray): String {
        if (bytes.size >= 4 &&
            bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte()
        ) return "image/png"
        if (bytes.size >= 2 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte()) return "image/jpeg"
        if (bytes.size >= 12 &&
            bytes[0] == 0x52.toByte() && bytes[1] == 0x49.toByte() &&
            bytes[2] == 0x46.toByte() && bytes[3] == 0x46.toByte() &&
            bytes[8] == 0x57.toByte() && bytes[9] == 0x45.toByte() &&
            bytes[10] == 0x42.toByte() && bytes[11] == 0x50.toByte()
        ) return "image/webp"
        return "image/png"
    }

    private fun writeBytes(output: BufferedOutputStream, status: Int, reason: String, contentType: String, body: ByteArray) {
        val cors = if (token.isEmpty()) "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\n" else ""
        val header = "HTTP/1.1 $status $reason\r\n" +
            "Content-Type: $contentType\r\n" +
            "Content-Length: ${body.size}\r\n" +
            "Cache-Control: public, max-age=86400\r\n" +
            cors +
            "Connection: close\r\n\r\n"
        output.write(header.toByteArray(Charsets.US_ASCII))
        output.write(body)
        output.flush()
    }

    private fun writeError(output: BufferedOutputStream, status: Int, reason: String) {
        writeBytes(output, status, reason, "text/plain; charset=utf-8", reason.toByteArray(Charsets.UTF_8))
    }

    private fun writeJson(output: BufferedOutputStream, json: String) {
        writeBytes(output, 200, "OK", "application/json; charset=utf-8", json.toByteArray(Charsets.UTF_8))
    }

    private fun writeEmpty(output: BufferedOutputStream, status: Int) {
        writeBytes(output, status, "No Content", "text/plain; charset=utf-8", ByteArray(0))
    }

    private fun closeAllDatabases() {
        val existing = databases.values.toList()
        databases.clear()
        schemes.clear()
        existing.forEach { closeDatabase(it) }
    }

    private fun closeDatabase(database: SQLiteDatabase) {
        try {
            if (database.isOpen) database.close()
        } catch (_: Exception) {
        }
    }
}
