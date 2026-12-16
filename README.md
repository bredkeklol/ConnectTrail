# ConnectTrail

ConnectTrail (eski adı `patikayolcusu`), doğa yürüyüşü kulüplerinin etkinliklerini, katılımcı kayıtlarını ve canlı yürüyüş takibini tek uygulamada yönetmesini sağlayan tam yığın bir web uygulamasıdır. Katılımcı, kulüp yöneticisi ve rehber/artçı rolleri; rota planlama, yürüyüş arşivi, kulüp üyeliği, profil yönetimi, canlı konum paylaşımı, rota dışı/SOS uyarıları ve etkinlik fotoğrafları desteklenir.

## Teknoloji yığını

- **Uygulama:** Next.js 16 (App Router), React 19, vinext + Vite 8, Tailwind CSS 4, `country-state-city`
- **Çalışma zamanı:** Cloudflare Workers; veri için D1 (`DB`) ve nesne deposu için R2 (`BUCKET`)
- **Kimlik doğrulama:** Supabase Auth (e-posta/şifre, doğrulanmış e-posta zorunlu), profil ve ilk kulüp tabloları Supabase Postgres + RLS
- **ORM / şema:** Drizzle ORM (`drizzle/0000`–`0014` SQLite migration'ları)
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

1. Supabase projesinde Email sağlayıcısını açın.
2. `supabase/migrations/20261027115620_connecttrail_auth_club_schema.sql` dosyasını SQL Editor veya `supabase db push` ile uygulayın.
3. Site URL / Redirect URLs ve SMTP ayarlarını yapılandırın.
4. Uygulama kayıt akışında `profiles`, gerekiyorsa `clubs` + `club_members` (`admin/approved`) satırları oluşur.

Supabase hesap kimliği, profil ve ilk kulüp üyeliğini tutar. Etkinlikler, canlı yürüyüş verileri, rota arşivi ve kulüp kayıtları Cloudflare D1/R2 tarafındadır.

## Mimari özeti

- **İstemci (`app/page.tsx`):** Oturum `localStorage` içinde tutulur; API çağrıları `apiFetch` ile `Authorization: Bearer` ve `x-connecttrail-club-id` başlıklarını gönderir. Sunucu oturumu `/api/auth/session` üzerinden HttpOnly `ct_session` çerezine dönüştürülür (harita döşemeleri gibi `<img>` istekleri bu çerezi kullanır).
- **Kimlik doğrulama (`app/server-identity.ts`):** Her istekte Supabase `/auth/v1/user` üzerinden token doğrulanır. Yeni hesaplar Supabase e-posta doğrulaması kapalıyken oluşturulur ve girişten önce Netgsm OTP SMS koduyla telefon doğrulaması (`/api/phone/send`, `/api/phone/verify`) yapılır; isteğe bağlı olarak Supabase `account_approvals` tablosundan yönetici onayı da kullanılabilir. Cookie tabanlı mutasyonlarda `Origin` kontrolü yapılır.
- **Kulüp erişimi (`app/club-access-server.ts`):** Kullanıcılar yalnızca açık üyelik kaydı, davet veya yapılandırılmış kulüp sahibi e-postası ile kulübe bağlanır; otomatik üyelik yoktur. Çoklu kulüp seçimi `x-connecttrail-club-id` başlığıyla yapılır.
- **Etkinlikler (`app/api/events/route.ts`):** Yayınlama/iptal/onaylama kulüp yöneticilerine; canlı başlatma ve tamamlama yöneticilere veya atanmış ana rehbere; katılım yanıtı yalnızca yayındaki açık etkinliklere açıktır. Katılım onayı kullanıcı kimliği ile hedeflenir.
- **Canlı yürüyüş (`app/api/live-walkers/route.ts`):** Konum, SOS, rota dışı uyarıları, canlı rota ve ayarlar; kulüp yöneticisi/atanmış rehber/onaylı katılımcı yetkileriyle sınırlıdır.
- **Dış servis proxy'leri:** `/api/walking-route`, `/api/map-tile` ve `/api/route-elevation` kimlik doğrulaması ve hız sınırı uygular.
- **Gizlilik:** T.C. kimlik numarası `CLUB_DATA_ENCRYPTION_KEY` ile AES-GCM olarak şifrelenir; fotoğraflar özel R2 nesneleridir ve yetki kontrolleriyle sunulur. Kulüp logoları sürümlenmiş genel URL'lerle paylaşılır.

## Telefon SMS doğrulaması (Netgsm)

Yeni kullanıcı kayıt olduktan sonra uygulama otomatik giriş yapmaz; telefon numarasını girer ve Netgsm OTP SMS API'si ile gönderilen 6 haneli kodu doğrular. Kod D1'de `phone_verifications` tablosunda hash'lenerek 5 dakika saklanır; 60 saniye tekrar gönderme aralığı ve 5 deneme sınırı vardır. Netgsm access token'ı D1'deki `netgsm_tokens` tablosunda önbelleğe alınır (`drizzle/0015_modern_inhumans.sql` veya çalışma zamanında otomatik tablo oluşturma).

Kurulum:
1. Netgsm portalında OTP SMS paketi/aboneliği ve kayıtlı gönderici başlığı (`NETGSM_SENDER`) hazırlayın.
2. Portal → **Abonelik İşlemleri → Alt Kullanıcı Hesapları → API Anahtarı** ile API anahtarını alın (`NETGSM_REFRESH_TOKEN`).
3. Yerel `.env` dosyasına veya Cloudflare Sites ortam gizli değişkenlerine `NETGSM_REFRESH_TOKEN` ve `NETGSM_SENDER` ekleyin.
4. Supabase Authentication → Providers → Email bölümünde **Confirm email** kapalı olmalıdır (SMTP gerekmez). İsteğe bağlı yönetici onayı için `supabase/migrations/20261216120000_account_approval.sql` çalıştırılabilir.
5. Netgsm API anahtarını değiştirdiyseniz D1'deki `netgsm_tokens` satırını silin.

## Testler

```bash
npm test
```

Testler `tests/` altındadır: saf yardımcı modüller, Supabase Auth istemci akışı, D1/SQLite üzerinde kulüp erişimi ve etkinlik yetkileri, canlı güvenlik/ayarlar, yükselti servisi, proxy kimlik doğrulaması ve üretim HTML çıktısı.
