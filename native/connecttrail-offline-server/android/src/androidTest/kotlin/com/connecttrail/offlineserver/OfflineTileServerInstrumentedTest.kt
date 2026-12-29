package com.connecttrail.offlineserver

import android.database.sqlite.SQLiteDatabase
import android.security.NetworkSecurityPolicy
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

@RunWith(AndroidJUnit4::class)
class OfflineTileServerInstrumentedTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val databases = ArrayList<File>()
    private val servers = ArrayList<OfflineTileServer>()

    private val pngBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 13, 10, 26, 10, 1, 2, 3, 4)
    private val jpegBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 1, 2, 3)

    private data class TileFixture(val zoom: Int, val x: Int, val row: Int, val data: ByteArray)

    @Before
    fun setUp() {
        context.cacheDir.mkdirs()
    }

    @After
    fun tearDown() {
        servers.forEach { it.stop() }
        servers.clear()
        databases.forEach { file ->
            SQLiteDatabase.deleteDatabase(file)
            file.delete()
        }
        databases.clear()
    }

    @Test
    fun servesTilesHealthAndErrorsOverLoopback() {
        val file = createMbTiles(
            metadata = mapOf("name" to "Instrumented", "format" to "png", "minzoom" to "10", "maxzoom" to "12"),
            tiles = listOf(
                TileFixture(10, 570, 632, pngBytes),
                TileFixture(11, 1140, 782, jpegBytes),
            ),
        )
        val server = startServer(listOf(TileMapEntry("m1", file.absolutePath, "map", 10, 12)))

        val health = request(server.port, "/health")
        assertEquals(200, health.status)
        assertEquals("application/json; charset=utf-8", health.contentType)
        assertTrue(health.bodyText.contains("\"ok\":true"))
        assertTrue(health.bodyText.contains("\"maps\":1"))

        val png = request(server.port, "/tile/map/10/570/391")
        assertEquals(200, png.status)
        assertEquals("image/png", png.contentType)
        assertEquals("*", png.cors)
        assertArrayEquals(pngBytes, png.body)

        val jpeg = request(server.port, "/tile/map/11/1140/1265")
        assertEquals(200, jpeg.status)
        assertEquals("image/jpeg", jpeg.contentType)
        assertArrayEquals(jpegBytes, jpeg.body)

        assertEquals(404, request(server.port, "/tile/map/10/570/392").status)
        assertEquals(404, request(server.port, "/tile/satellite/10/570/391").status)
        assertEquals(400, request(server.port, "/tile/map/10/2048/391").status)
        assertEquals(404, request(server.port, "/unknown").status)

        val options = request(server.port, "/tile/map/10/570/391", "OPTIONS")
        assertEquals(204, options.status)
        assertEquals("*", options.cors)

        server.stop()
        servers.remove(server)
        assertTrue(connectFails(server.port, "/health"))
    }

    @Test
    fun supportsXyzSchemeAndMapUpdates() {
        val xyzFile = createMbTiles(
            metadata = mapOf("name" to "XYZ", "format" to "png", "minzoom" to "10", "maxzoom" to "10", "scheme" to "xyz"),
            tiles = listOf(TileFixture(10, 570, 391, pngBytes)),
        )
        val server = startServer(listOf(TileMapEntry("xyz", xyzFile.absolutePath, "terrain", 10, 10)))

        val xyzTile = request(server.port, "/tile/terrain/10/570/391")
        assertEquals(200, xyzTile.status)
        assertArrayEquals(pngBytes, xyzTile.body)
        assertEquals(404, request(server.port, "/tile/terrain/10/570/632").status)

        server.updateMaps(emptyList())
        assertEquals(0, server.mapCount)
        assertEquals(404, request(server.port, "/tile/terrain/10/570/391").status)
    }

    @Test
    fun networkSecurityConfigAllowsOnlyLoopbackCleartext() {
        val policy = NetworkSecurityPolicy.getInstance()
        assertTrue(policy.isCleartextTrafficPermitted("127.0.0.1"))
        assertTrue(policy.isCleartextTrafficPermitted("localhost"))
        assertFalse(policy.isCleartextTrafficPermitted("example.com"))
    }

    private fun createMbTiles(metadata: Map<String, String>, tiles: List<TileFixture>): File {
        val file = File(context.cacheDir, "test-${System.nanoTime()}.mbtiles")
        databases.add(file)
        val database = SQLiteDatabase.openOrCreateDatabase(file, null)
        try {
            database.execSQL("CREATE TABLE metadata (name TEXT, value TEXT)")
            database.execSQL("CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)")
            val metadataStatement = database.compileStatement("INSERT INTO metadata (name, value) VALUES (?, ?)")
            for ((name, value) in metadata) {
                metadataStatement.clearBindings()
                metadataStatement.bindString(1, name)
                metadataStatement.bindString(2, value)
                metadataStatement.executeInsert()
            }
            metadataStatement.close()
            val tileStatement = database.compileStatement("INSERT INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)")
            for (tile in tiles) {
                tileStatement.clearBindings()
                tileStatement.bindLong(1, tile.zoom.toLong())
                tileStatement.bindLong(2, tile.x.toLong())
                tileStatement.bindLong(3, tile.row.toLong())
                tileStatement.bindBlob(4, tile.data)
                tileStatement.executeInsert()
            }
            tileStatement.close()
            database.version = 1
        } finally {
            database.close()
        }
        return file
    }

    private fun startServer(maps: List<TileMapEntry>): OfflineTileServer {
        val server = OfflineTileServer(0, maps)
        val port = server.start()
        assertTrue(port in 1..65535)
        assertTrue(server.baseUrl.startsWith("http://127.0.0.1:"))
        servers.add(server)
        return server
    }

    private data class HttpResult(val status: Int, val contentType: String, val cors: String, val body: ByteArray) {
        val bodyText: String get() = body.toString(Charsets.UTF_8)
    }

    private fun request(port: Int, path: String, method: String = "GET"): HttpResult {
        val connection = URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = 5000
            connection.readTimeout = 5000
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.use { it.readBytes() } ?: ByteArray(0)
            val contentType = connection.contentType ?: ""
            val cors = connection.getHeaderField("Access-Control-Allow-Origin") ?: ""
            return HttpResult(status, contentType, cors, body)
        } finally {
            connection.disconnect()
        }
    }

    private fun connectFails(port: Int, path: String): Boolean {
        return try {
            val connection = URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection
            connection.connectTimeout = 1000
            connection.readTimeout = 1000
            try {
                connection.responseCode
            } finally {
                connection.disconnect()
            }
            false
        } catch (_: IOException) {
            true
        }
    }
}
