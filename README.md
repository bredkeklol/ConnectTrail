# ConnectTrail

ConnectTrail (eski adı `patikayolcusu`), doğa yürüyüşü kulüplerinin etkinliklerini, katılımcı kayıtlarını ve canlı yürüyüş takibini tek uygulamada yönetmesini sağlayan tam yığın bir web uygulamasıdır. Katılımcı, kulüp yöneticisi ve rehber/artçı rolleri; rota planlama, yürüyüş arşivi, kulüp üyeliği, profil yönetimi, canlı konum paylaşımı, rota dışı/SOS uyarıları ve etkinlik fotoğrafları desteklenir.

## Teknoloji yığını

- **Uygulama:** Next.js 16 (App Router), React 19, vinext + Vite 8, Tailwind CSS 4, `country-state-city`
- **Çalışma zamanı:** Cloudflare Workers; veri için D1 (`DB`) ve nesne deposu için R2 (`BUCKET`)
- **Kimlik doğrulama:** Supabase Auth (e-posta/şifre, doğrulanmış e-posta zorunlu), profil ve ilk kulüp tabloları Supabase Postgres + RLS
- **ORM / şema:** Drizzle ORM (`drizzle/0000`–`0021` SQLite migration'ları)
- **Mobil:** Capacitor eklentileri (konum, arka plan konum, dosya, bildirim, paylaşım)

Kaynak kodu `app/` altındadır; API uçları `app/api/*/route.ts` dosyalarındadır.

## Gereksinimler

- Node.js `>= 22.13.0` ve npm
- Supabase projesi (`SUPABASE_URL`, publishable key `app/supabase-auth.ts` içinde tanımlı)
- Cloudflare D1 (`DB`) ve R2 (`BUCKET`) bağlamaları (yerel geliştirmede `.openai/hosting.json` + Vite/Miniflare tarafından sağlanır)
- İsteğe bağlı ortam değişkenleri:
  - `CLUB_OWNER_EMAIL` — virgül/boşlukla ayrılmış ana kulüp sahibi e-posta adresleri; tanımlanmazsa ana kulüp oluşturulmaz
  - `CLUB_DATA_ENCRYPTION_KEY` — 64 hex karakter (32 bayt) AES-GCM anahtarı; T.C. kimlik numarası ve hassas kulüp kimlik verisi bununla şifrelenir
  - `MAPBOX_ACCESS_TOKEN` — tanımlıysa harita döşemeleri, rota ve yükselti servisleri Mapbox üzerinden kullanılır; tanımlı değilse açık Esri/OSM/terrain servisleri kullanılır
  - `NETGSM_REFRESH_TOKEN` — Netgsm portalından alınan API anahtarı (OTP SMS doğrulaması için)
  - `NETGSM_SENDER` — Netgsm hesabına kayıtlı gönderici başlığı (ör. `CONNECTTRAIL`, `NETGSM`)
  - `NETGSM_X_CLIENT` — yalnızca kurumsal OTP hesabı kullananlar için `enterprise` (isteğe bağlı)
  - `SUPABASE_SERVICE_ROLE_KEY` — Supabase `service_role`/secret gizli anahtarı; yalnızca sunucuda kullanılır. Üretimde zorunludur: telefonla yeni hesap oluşturma (`/api/auth/phone/register`) ve "Şifremi unuttum" kod doğrulamasından sonra Supabase oturumu oluşturma bu anahtar olmadan çalışmaz. Var olan hesapla telefon + şifre girişi anahtarsız çalışır.

`.env*` dosyaları ve sunucu gizli anahtarları depoya eklenmez. Supabase publishable key tarayıcıda kullanılmak üzere herkese açıktır; `service_role` anahtarı kaynak koduna konmaz.

## Kurulum

```bash
npm ci
npm run dev
```

Üretim derlemesi ve doğrulama:

```bash
npm run build
npm start
```

`npm run build` vinext derlemesini çalıştırır ve `dist/server/index.js` ile `dist/.openai/hosting.json` çıktısını doğrular. `npm test` önce derler, ardından `node --test` ile tüm testleri çalıştırır. Bu komutlar Linux/macOS/Windows üzerinde Node tabanlı yardımcı scriptler (`scripts/build.mjs`, `scripts/run.mjs`, `scripts/test.mjs`) ile çalışır.

Linux/Cloudflare Sites ortamı için `scripts/install-ci.sh`, `scripts/build-verified.sh` ve `scripts/validate-artifact.sh` (bash + GNU `timeout` + `flock`) ayrıca korunmuştur.

### Yerel geliştirme veritabanı

`drizzle/` altındaki SQL dosyaları D1 şemasını oluşturur. Cloudflare Sites ortamı bunları dağıtımla birlikte uygular. Yeni şema değişiklikleri için:

```bash
npm run db:generate
```

Canlı tablolar (`live_walkers`, `live_safety_alerts`, `live_route_tracks`, `live_event_settings`), kayıtlı rotalar (`saved_routes`), etkinlikler (`shared_events`, `event_responses`), kulüpler (`clubs`, `club_memberships`, `club_profiles`) ve kulüp kayıtları (`club_records_clean_v535`) `drizzle/` ve `db/schema.ts` içinde tanımlıdır.

## Supabase kurulumu

Ayrıntılar için [SUPABASE_KURULUM.md](./SUPABASE_KURULUM.md) ve [SUPABASE_BAGLANTI_BILGILERI.md](./SUPABASE_BAGLANTI_BILGILERI.md) dosyalarına bakın:

1. Supabase projesinde Email sağlayıcısını açın ve **Authentication → Sign In / Providers → Email → Allow new users to sign up (public signup) ayarını KAPALI** tutun. Hesap oluşturma yalnızca sunucuda `SUPABASE_SERVICE_ROLE_KEY` ile Supabase Admin API üzerinden yapılır. Public signup açık kalırsa herkes publishable key ile istediği e-postayla oturum alabilir ve e-posta adresli davetler / `CLUB_OWNER_EMAIL` eşleşmeleri doğrulanmamış e-postaya dayanır.
2. `supabase/migrations/20261027115620_connecttrail_auth_club_schema.sql` dosyasını SQL Editor veya `supabase db push` ile uygulayın.
3. Site URL / Redirect URLs ayarlarını yapılandırın; hesap oluşturma sunucu Admin API'sinde `email_confirm: true` ile yapıldığından SMTP veya doğrulama e-postası gerekmez.
4. Uygulama kayıt akışında telefon numarasından türetilen dahili e-posta ile `profiles`, gerekiyorsa `clubs` + `club_members` (`admin/approved`) satırları oluşur.

Supabase hesap kimliği, profil ve ilk kulüp üyeliğini tutar. Etkinlikler, canlı yürüyüş verileri, rota arşivi ve kulüp kayıtları Cloudflare D1/R2 tarafındadır.

## Mimari özeti

- **İstemci (`app/page.tsx`):** Erişim ve yenileme token'ları HttpOnly + Secure + SameSite=Strict `ct_session` / `ct_refresh` çerezlerinde tutulur; `localStorage` yalnızca token'sız kullanıcı özetini saklar. API çağrıları `apiFetch` ile çerez ve `x-connecttrail-request: 1` / `x-connecttrail-club-id` başlıklarını gönderir. Oturum `/api/auth/session` ve `/api/auth/refresh` uçlarıyla yenilenir; eski `localStorage` oturumları ilk açılışta çereze taşınıp yerelden silinir.
- **Kimlik doğrulama (`app/server-identity.ts`):** Her istekte Supabase `/auth/v1/user` üzerinden token doğrulanır. Giriş telefon numarası + şifre ile yapılır (`/api/auth/phone/login`). Yeni hesap formunda ad, telefon numarası, şifre, hesap türü ve kulüp adı alınır; Netgsm OTP SMS kodu gönderilir, kod doğrulandıktan sonra Supabase hesabı telefon numarasından türetilen dahili adresle sunucuda Admin API (`service_role`, `email_confirm: true`) üzerinden oluşturulur ve oturum açılır (`/api/auth/phone/register`, `/api/auth/phone/register/send`). Public signup kapalıdır; istemci Supabase signup ucunu kullanmaz. Şifre unutulduğunda kayıtlı telefon numarasına Netgsm ile giriş kodu gönderilir; kod doğrulanınca sunucu Supabase `service_role` ile oturum oluşturur (`/api/auth/phone-login/send`, `/api/auth/phone-login/verify`). SMS kodu yalnızca yeni hesap doğrulamasında ve şifre unutulduğunda istenir. İsteğe bağlı olarak Supabase `account_approvals` tablosundan yönetici onayı da kullanılabilir. Cookie tabanlı mutasyonlarda `Origin` kontrolü yapılır.
- **Kulüp erişimi (`app/club-access-server.ts`):** Kullanıcılar yalnızca açık üyelik kaydı, davet veya yapılandırılmış kulüp sahibi e-postası ile kulübe bağlanır; otomatik üyelik yoktur. Çoklu kulüp seçimi `x-connecttrail-club-id` başlığıyla yapılır.
- **Etkinlikler (`app/api/events/route.ts`):** Yayınlama/iptal/onaylama kulüp yöneticilerine; canlı başlatma ve tamamlama yöneticilere veya atanmış ana rehbere; katılım yanıtı yalnızca yayındaki açık etkinliklere açıktır. Katılım onayı kullanıcı kimliği ile hedeflenir.
- **Canlı yürüyüş (`app/api/live-walkers/route.ts`):** Konum, SOS, rota dışı uyarıları, canlı rota ve ayarlar; kulüp yöneticisi/atanmış rehber/onaylı katılımcı yetkileriyle sınırlıdır.
- **Dış servis proxy'leri:** `/api/walking-route`, `/api/map-tile` ve `/api/route-elevation` kimlik doğrulaması ve hız sınırı uygular.
- **Gizlilik:** T.C. kimlik numarası `CLUB_DATA_ENCRYPTION_KEY` ile AES-GCM olarak şifrelenir; fotoğraflar özel R2 nesneleridir ve yetki kontrolleriyle sunulur. Kulüp logoları sürümlenmiş genel URL'lerle paylaşılır.

## Çevrimdışı haritalar

- **Döşeme indirme (`app/offline-maps.ts`, `public/sw.js`):** Harita katmanı menüsünden **Çevrimdışı** seçilerek rota çevresi veya mevcut görünüm indirilir. Service worker indirilen döşemeleri, görüntülenen döşemeleri ve uygulama kabuğunu önbelleğe alır; internet yokken kayıtlı oturumla açılır.
- **MBTiles (`app/offline-mbtiles.ts`):** Aynı pencereden cihazdaki raster `.mbtiles` dosyası (PNG/JPEG/WebP) seçili katmana eklenir. Web'de dosya CacheStorage'da, Capacitor yerel kabuğunda `Filesystem` ile `Directory.Data/ConnectTrail/Maps` altında saklanır. Döşemeler `sql.js` + `public/sql-wasm.wasm` ile okunur ve yalnızca MBTiles kullanıldığında yüklenir; `tiles` tablosu, TMS/XYZ satır düzeni ve `metadata` (ad, zoom, sınırlar, format) desteklenir. Vektör `pbf` dosyaları desteklenmez, dosya başına üst sınır 400 MB'dir.
- **Harita katmanı çözümlemesi (`app/page.tsx`):** Döşemeler önce MBTiles, sonra indirilen/otomatik önbellek, en son `/api/map-tile` üzerinden çözülür; service worker yoksa (ör. bazı yerel WebView'lar) önbellekteki döşemeler blob URL olarak sunulur. Üretimde kullanılan MBTiles/tile kaynağının çevrimdışı kullanım lisansına uygun olduğundan emin olun.
- **Yerel HTTP sunucusu (`native/connecttrail-offline-server`, `app/native-offline-server.ts`):** Capacitor 7 eklentisi `@connecttrail/offline-server`, yalnızca `127.0.0.1` üzerinde rastgele bir portta dinleyen bir HTTP sunucusu açar ve native depodaki MBTiles dosyalarını SQLite ile doğrudan okur (`GET /tile/{style}/{z}/{x}/{y}`). WebView tarafında MBTiles önce bu sunucudan blob yüklemeden servis edilir; sunucu yoksa/başlatılamazsa otomatik olarak `sql.js` okuyucusuna düşer. Eksik döşeme 404 döndüğünde harita bileşeni `/api/map-tile` ve sağlayıcı yedeğini dener. Android için loopback cleartext ağ güvenliği yapılandırması eklenti manifestiyle birleşir; iOS'ta `Info.plist` içine `NSAppTransportSecurity → NSAllowsLocalNetworking = true` eklenmelidir. Kurulum ve API ayrıntıları `native/connecttrail-offline-server/README.md` içindedir.

## Telefon SMS doğrulaması (Netgsm)

Giriş telefon numarası + şifre ile yapılır. Yeni hesap oluşturma formunda telefon numarası zorunludur; Netgsm OTP SMS API'si ile 6 haneli kod gönderilir ve doğrulama ekranında girilir. Kod doğrulandıktan sonra Supabase hesabı sunucuda Admin API (`service_role`, `email_confirm: true`) ile oluşturulur ve oturum açılır. Şifre unutulduğunda "Şifremi unuttum" ekranından kayıtlı telefon numarası girilir; Netgsm ile giriş kodu gönderilir ve kod doğrulandığında Supabase oturumu açılır. Kodlar D1'de `phone_verifications`, `phone_signup_codes` ve `phone_login_codes` tablolarında hash'lenerek 5 dakika saklanır; 60 saniye tekrar gönderme aralığı ve 5 deneme sınırı vardır. Hesap oluşturma ve "Şifremi unuttum" oturumu için `SUPABASE_SERVICE_ROLE_KEY` zorunludur; var olan bir hesapla telefon + şifre girişi bu anahtar olmadan çalışır. Netgsm access token'ı D1'deki `netgsm_tokens` tablosunda önbelleğe alınır (`drizzle/0015_modern_inhumans.sql`, `drizzle/0016_phone_login_codes.sql` veya çalışma zamanında otomatik tablo oluşturma).

Kurulum:
1. Netgsm portalında OTP SMS paketi/aboneliği ve kayıtlı gönderici başlığı hazırlayın. Kod gönderimi, `NETGSM_SENDER` tanımlı değilse hesaptaki kullanılabilir ilk kayıtlı başlığı `GET /sms/v3/senders` üzerinden otomatik seçer.
2. Portal → **Abonelik İşlemleri → Alt Kullanıcı Hesapları → API Anahtarı** ile API anahtarını alın (`NETGSM_REFRESH_TOKEN`).
3. Yerel `.env` dosyasına veya Cloudflare Sites ortam gizli değişkenlerine `NETGSM_REFRESH_TOKEN` ekleyin; isterseniz belirli bir başlık için `NETGSM_SENDER` tanımlayın. Hesap oluşturma ve "Şifremi unuttum" akışı için ayrıca `SUPABASE_SERVICE_ROLE_KEY` veya `SUPABASE_SECRET_KEY` ekleyin (service_role/secret anahtarı istemciye asla verilmez).
4. Supabase Authentication → Sign In / Providers → Email bölümünde **Allow new users to sign up (public signup) kapalı** olmalıdır; hesap oluşturma yalnızca sunucudaki Admin API üzerinden yapılır. SMTP / doğrulama e-postası gerekmez. İsteğe bağlı yönetici onayı için `supabase/migrations/20261216120000_account_approval.sql` çalıştırılabilir.
5. Netgsm API anahtarını değiştirdiyseniz D1'deki `netgsm_tokens` satırını silin.
6. Eski e-posta hesaplarını Supabase'den silmek için `SUPABASE_SERVICE_ROLE_KEY` tanımlıyken önce deneme modunda (`node scripts/delete-supabase-accounts.mjs`), ardından `node scripts/delete-supabase-accounts.mjs --yes` komutunu çalıştırın.

## Testler

```bash
npm test
```

Testler `tests/` altındadır: saf yardımcı modüller, Supabase Auth istemci akışı, D1/SQLite üzerinde kulüp erişimi ve etkinlik yetkileri, canlı güvenlik/ayarlar, yükselti servisi, proxy kimlik doğrulaması ve üretim HTML çıktısı.
