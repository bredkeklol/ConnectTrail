# ConnectTrail Supabase kurulumu

ConnectTrail telefon + şifre hesabı ve ilk kulüp kaydı için Supabase Auth ve Supabase Postgres kullanır. Hesaplar telefon numarasından türetilen dahili e-posta ile yalnızca sunucudaki Supabase Admin API (`SUPABASE_SERVICE_ROLE_KEY`) üzerinden oluşturulur; public signup kapalı tutulmalıdır. Gerekli tablo tanımları, indeksler, yetkiler ve RLS politikaları kaynakta şu migration dosyasındadır:

`supabase/migrations/20261027115620_connecttrail_auth_club_schema.sql`

Bu migration `profiles`, `clubs` ve `club_members` tablolarını kurar. `supabaseCompleteOnboarding` fonksiyonunun kullandığı alanlar migration içinde tanımlanmıştır. Aynı SQL, ConnectTrail'in bağlı Supabase projesinde 27 Ekim 2026'da uygulanıp migration geçmişine kaydedildi. Migration yeniden çalıştırılabilir; mevcut tablo kayıtlarını silmez.

## Yeni Supabase projesine kurulum

1. Supabase'te bir proje oluşturun ve Authentication bölümünde Email sağlayıcısını açın. **Authentication → Sign In / Providers → Email → Allow new users to sign up (public signup) seçeneğini KAPATIN.** Public signup açıkken herhangi bir kişi publishable key ile istediği e-postaya hesap açıp oturum alabilir; bu da e-posta adresli davet ve `CLUB_OWNER_EMAIL` eşleşmelerini doğrulanmamış e-postayla taklit etmeye yol açar.
2. Supabase Dashboard'da **SQL Editor** açın, migration dosyasının tamamını çalıştırın. Alternatif olarak Supabase CLI ile projeyi bağlayıp migration'ı `supabase db push` üzerinden uygulayın.
3. Supabase projesinde **Data API** etkin olmalı; uygulama `/rest/v1/` üzerinden `profiles`, `clubs` ve `club_members` tablolarına erişir.
4. Yeni proje kullanılıyorsa `SUPABASE_URL` ve publishable key değerlerini `app/supabase-auth.ts` içindeki proje ayarlarıyla eşleştirin. Publishable key tarayıcıda kullanılabilir; `service_role` anahtarını uygulama kaynaklarına veya istemciye koymayın. Sunucu ortamına (Cloudflare gizli değişkenleri / yerel `.env`) `SUPABASE_SERVICE_ROLE_KEY` veya `SUPABASE_SECRET_KEY` ekleyin; hesap oluşturma ve şifre sıfırlama oturumu bu anahtarla yapılır.
5. Auth URL ayarlarında ConnectTrail giriş adresini **Site URL** ve **Redirect URLs** listesine ekleyin. Hesap oluşturma Admin API'de `email_confirm: true` ile yapıldığından SMTP veya doğrulama e-postası gerekmez.
6. Uygulamada telefon numarası + Netgsm SMS koduyla kayıt olun. Kod doğrulandıktan sonra sunucu Supabase hesabını Admin API ile telefon numarasından türetilen dahili e-posta üzerinden oluşturur; kendi `profiles` satırı, kulüp yöneticisi seçildiyse kendi `clubs` satırı ve `admin/approved` üyelik satırı oluşmalıdır.

## RLS erişim kuralları

- `profiles`: kullanıcı yalnızca kendi profilini okuyup ekleyebilir ve güncelleyebilir.
- `clubs`: oturum açmış kullanıcılar kulüp dizinini okuyabilir; yalnızca oluşturan kişi veya kulüp yöneticisi düzenleyebilir. Silme yalnızca kulübü oluşturan hesaba açıktır.
- `club_members`: kullanıcı kendi üyelik satırını görür; kulüp yöneticileri kendi kulüplerinin üyelerini görüp yönetir. Kullanıcı kendisi için yalnızca `member/pending` üyeliği isteyebilir. İlk `admin/approved` üyelik yalnızca kulübü oluşturan hesaba verilir.
- Uygulama gereği kullanılan `private.is_club_manager` fonksiyonu `private` şemasındadır; `search_path` sabittir ve fonksiyon anon rolüne açık değildir.

Migration tablolar için `authenticated` ve `service_role` Data API izinlerini açıkça verir; `anon` erişimini kapatır ve RLS'yi etkinleştirir. Bu izinler yeni Supabase projelerinde tabloların Data API'de otomatik açılmadığı durumda da giriş akışının çalışmasını sağlar.

## Supabase ve Cloudflare D1 ayrımı

Supabase bu kaynakta hesap kimliği, ilk profil ve Supabase kulüp üyeliği kaydını tutar. ConnectTrail'in yayımlanmış etkinlikleri, kulüp profili, rehber/duyuru kayıtları ve canlı yürüyüş verileri Cloudflare D1/R2 tarafındadır; D1 şeması `drizzle/` altındaki migration'lardadır. Her iki veritabanının kurulumu ayrı yapılır.
