# ConnectTrail Supabase bağlantı bilgileri

Bu dosya, ConnectTrail v636 (kaynak paketi v215) koduna aittir.

- Supabase proje referansı: `xkddoyjoumfocphuoiqx`
- Proje URL'si: `https://xkddoyjoumfocphuoiqx.supabase.co`
- İstemci anahtarı: `sb_publishable_agpMHutJNkkaoqLHerKUVQ_EbTriAXq`
- Kimlik doğrulama API'si: `https://xkddoyjoumfocphuoiqx.supabase.co/auth/v1`
- REST API'si: `https://xkddoyjoumfocphuoiqx.supabase.co/rest/v1`

Uygulama bu bağlantı değerlerini `app/supabase-auth.ts` içinden kullanır. İstemci anahtarı Supabase'in herkese açık (publishable) anahtarıdır; yetkilendirme ve veri erişimi Supabase politikalarına bağlıdır.

Bu kaynak paketi kullanıcı kayıtlarını veya veritabanı dökümünü içermez. Gizli `service_role` anahtarı, kullanıcı parolaları ve oturum belirteçleri pakete eklenmemiştir. Yönetim anahtarlarını istemci kaynak koduna veya paylaşılabilir arşivlere koymayın.
