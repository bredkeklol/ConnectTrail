package com.connecttrail.offlineserver

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import java.net.URI
import java.net.URLDecoder

@CapacitorPlugin(name = "ConnectTrailOfflineServer")
class ConnectTrailOfflineServerPlugin : Plugin() {
    private var server: OfflineTileServer? = null
    private val lock = Any()

    @PluginMethod
    fun start(call: PluginCall) {
        val requestedPort = call.getInt("port") ?: 0
        val mapsArray = call.getArray("maps") ?: JSONArray()
        val entries = ArrayList<TileMapEntry>()
        for (index in 0 until mapsArray.length()) {
            val item = mapsArray.optJSONObject(index) ?: continue
            val id = item.optString("id", "").trim()
            val rawPath = item.optString("path", "").trim()
            if (id.isEmpty() || rawPath.isEmpty()) continue
            val style = when (item.optString("style", "map")) {
                "satellite" -> "satellite"
                "terrain" -> "terrain"
                else -> "map"
            }
            val minZoom = item.optInt("minZoom", 0).coerceIn(0, 24)
            val maxZoom = item.optInt("maxZoom", 24).coerceIn(minZoom, 24)
            entries.add(TileMapEntry(id, resolveLocalPath(rawPath), style, minZoom, maxZoom))
        }
        if (entries.isEmpty()) {
            synchronized(lock) {
                server?.stop()
                server = null
            }
            call.resolve(statusObject(false, null, 0, 0))
            return
        }
        val token = call.getString("token")?.trim() ?: ""
        if (token.length < 16) {
            call.reject("Yerel harita sunucusu oturum anahtarı gerekli.")
            return
        }
        try {
            synchronized(lock) {
                val existing = server
                if (existing != null) {
                    existing.updateMaps(entries, token)
                    call.resolve(statusObject(true, existing.baseUrl, existing.port, entries.size))
                } else {
                    val created = OfflineTileServer(requestedPort, entries, token)
                    val port = created.start()
                    server = created
                    call.resolve(statusObject(true, created.baseUrl, port, entries.size))
                }
            }
        } catch (error: Exception) {
            call.reject("Yerel harita sunucusu başlatılamadı: ${error.message}", error)
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        synchronized(lock) {
            server?.stop()
            server = null
        }
        call.resolve()
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val current = server
        if (current != null) {
            call.resolve(statusObject(true, current.baseUrl, current.port, current.mapCount))
        } else {
            call.resolve(statusObject(false, null, 0, 0))
        }
    }

    override fun handleOnDestroy() {
        synchronized(lock) {
            server?.stop()
            server = null
        }
        super.handleOnDestroy()
    }

    private fun statusObject(running: Boolean, baseUrl: String?, port: Int, maps: Int): JSObject {
        val result = JSObject()
        result.put("running", running)
        if (baseUrl != null) result.put("baseUrl", baseUrl)
        result.put("port", port)
        result.put("maps", maps)
        return result
    }

    private fun resolveLocalPath(raw: String): String {
        if (!raw.startsWith("file://")) return raw
        return try {
            URI(raw).path ?: URLDecoder.decode(raw.removePrefix("file://"), "UTF-8")
        } catch (_: Exception) {
            URLDecoder.decode(raw.removePrefix("file://"), "UTF-8")
        }
    }
}
