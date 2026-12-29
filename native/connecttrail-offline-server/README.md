# @connecttrail/offline-server

ConnectTrail için Capacitor 7 eklentisi. Cihazdaki raster MBTiles dosyalarını yalnızca `127.0.0.1` üzerinde dinleyen yerel bir HTTP sunucusuyla WebView'a sunar. SQLite sorguları yerel tarafta yapılır; büyük MBTiles dosyaları `sql.js` belleğine yüklenmez.

## API

```ts
import { ConnectTrailOfflineServer } from "@connecttrail/offline-server";

await ConnectTrailOfflineServer.start({
  port: 0, // 0 = boş port seç
  maps: [{ id: "mbtiles-1", path: "file:///.../ConnectTrail/Maps/mbtiles-1.mbtiles", style: "map", minZoom: 10, maxZoom: 16 }],
});
// { baseUrl: "http://127.0.0.1:54321", port: 54321, maps: 1 }
await ConnectTrailOfflineServer.getStatus();
await ConnectTrailOfflineServer.stop();
```

- `GET /health` → `200 {"ok":true,"maps":N}`
- `GET /tile/{map|satellite|terrain}/{z}/{x}/{y}` → PNG/JPEG/WebP döşemesi; yoksa `404`.
- TMS satır düzeni varsayılandır; `metadata.scheme = xyz` ise XYZ kullanılır.
- CORS: `Access-Control-Allow-Origin: *` (rapor haritası canvas'ı için).

Uygulama bu eklentiyi `app/native-offline-server.ts` üzerinden kullanır; yerel sunucu başlatılamazsa otomatik olarak `sql.js` + WASM okuyucusuna düşer.

## Native proje kurulumu

1. Capacitor kabuğunu oluşturun (`npx cap add android`, `npx cap add ios`) ve `npx cap sync` çalıştırın. Bu paket kök `package.json` içinde `file:native/connecttrail-offline-server` bağımlılığı olarak kayıtlıdır.
2. **Android:** `android:networkSecurityConfig` eklenti manifestiyle uygulamaya birleşir; yalnızca `127.0.0.1` ve `localhost` için cleartext izin verir. Uygulama kendi `networkSecurityConfig` dosyasını tanımlıyorsa `127.0.0.1`/`localhost` domain-config'ini kendi dosyanıza ekleyin. WebView karışık içeriği engellerse `capacitor.config` içinde `android.allowMixedContent = true` kullanın.
3. **iOS:** `Info.plist` dosyasına yerel HTTP için ATS istisnası ekleyin:
   ```xml
   <key>NSAppTransportSecurity</key>
   <dict>
     <key>NSAllowsLocalNetworking</key>
     <true/>
   </dict>
   ```
4. Uygulamayı cihaz/emülatörde derleyin. Sunucu yalnızca loopback'te dinler ve uygulama kapanınca/plugin yok edilince kapanır.
