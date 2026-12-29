export type LegalLanguage = "tr" | "en";

export type LegalSection = {
  title: string;
  paragraphs?: string[];
  bullets?: string[];
};

export type LegalDocument = {
  title: string;
  warning?: string;
  sections: LegalSection[];
};

export type ConsentKey = "liveLocation" | "backgroundLocation" | "health" | "clubSharing" | "promotional" | "whatsapp";

export type ConsentContent = {
  title: string;
  intro: string[];
  toggles: Array<{ key: ConsentKey; title: string; description: string }>;
  notesTitle: string;
  notes: string[];
};

export type LegalContent = {
  lastUpdated: string;
  back: string;
  menu: Array<{ id: "terms" | "privacy" | "kvkk" | "consent" | "data"; title: string; description: string }>;
  terms: LegalDocument;
  privacy: LegalDocument;
  kvkk: LegalDocument;
  consent: ConsentContent;
};

const CONTACT = "kayhankopar@gmail.com";

const turkish: LegalContent = {
  lastUpdated: "Son güncelleme: 28 Aralık 2026",
  back: "← Yasal ve Gizlilik",
  menu: [
    { id: "terms", title: "Kullanım Koşulları", description: "Uygulama kuralları ve sorumluluklar" },
    { id: "privacy", title: "Gizlilik Politikası", description: "Toplanan veriler ve kullanım amaçları" },
    { id: "kvkk", title: "KVKK Aydınlatma Metni", description: "Veri işleme, aktarım ve başvuru hakları" },
    { id: "consent", title: "Açık Rıza ve İzinler", description: "Konum, sağlık ve iletişim tercihleri" },
    { id: "data", title: "Verilerim ve Hesabım", description: "Hesap ve verileri silme" },
  ],
  terms: {
    title: "Kullanım Koşulları",
    sections: [
      {
        title: "Yürürlük ve kabul",
        paragraphs: [
          "Bu Kullanım Koşulları, ConnectTrail uygulamasını kullanmadan önce kabul etmeniz gereken kuralları düzenler. Uygulamaya giriş yaparak veya hesap oluşturarak bu koşulları kabul etmiş sayılırsınız. Koşulları kabul etmiyorsanız uygulamayı kullanmayınız.",
        ],
      },
      {
        title: "Hizmetin tanımı",
        paragraphs: [
          "ConnectTrail; doğa yürüyüşü kulüplerinin etkinlik oluşturmasını, katılımcı kayıtlarını, rota planlama ve arşivini, canlı konum paylaşımını, güvenlik uyarılarını (SOS ve rota dışı uyarıları) ve etkinlik fotoğraflarını yönetmesini sağlayan dijital bir platformdur. Uygulama üzerinden düzenlenen yürüyüşlerin planlanması, güvenliği ve icrası ilgili kulüp, rehber ve katılımcıların sorumluluğundadır.",
        ],
      },
      {
        title: "Hesap ve güvenlik",
        paragraphs: [
          "Hesap oluştururken doğru, güncel ve size ait bilgiler vermelisiniz. Şifrenizin ve hesabınızın güvenliğinden, hesabınız üzerinden yapılan işlemlerden siz sorumlusunuz. Yetkisiz kullanım fark ettiğinizde durumu derhal bildirin. 18 yaşından küçük kullanıcılar uygulamayı yalnızca yasal temsilci onayıyla kullanabilir.",
        ],
      },
      {
        title: "Kullanıcı yükümlülükleri",
        bullets: [
          "Yürürlükteki mevzuata, genel ahlak kurallarına ve üçüncü kişilerin haklarına uymak.",
          "Etkinlik ve güvenlik talimatlarına uymak; sağlık durumunuz ve kullandığınız ilaçlarla ilgili doğru bilgi vermek.",
          "Başkalarının fotoğrafını, konumunu veya kişisel verisini rızası olmadan paylaşmamak, kaydetmemek veya yaymamak.",
          "Uygulamanın güvenliğini bozacak, izinsiz erişim sağlayacak, otomatik veri çekecek veya sistemleri aşırı yükleyecek davranışlarda bulunmamak.",
          "Kulüp yöneticisi veya rehber olarak sahip olduğunuz yetkileri kulüp amacına, mevzuata ve katılımcı haklarına uygun kullanmak.",
        ],
      },
      {
        title: "Kullanıcı içerikleri ve fikri mülkiyet",
        paragraphs: [
          "Fotoğraf, rota, yorum, etkinlik bilgisi ve benzeri içeriklerin hukuka uygunluğundan bunları yükleyen kullanıcı sorumludur. İçerik yükleyerek, ilgili içeriği uygulamanın hizmetlerini sunmak amacıyla işlemesi için gerekli izni vermiş olursunuz. Uygulamanın yazılımı, arayüzü, veritabanı yapısı ve markası ConnectTrail'e aittir; yazılı izin olmadan kopyalanamaz, çoğaltılamaz veya ticari amaçla kullanılamaz.",
        ],
      },
      {
        title: "GPS, sağlık ve acil durum sınırı",
        paragraphs: [
          "Canlı konum, pil, hız, irtifa ve rota bilgileri yardımcı niteliktedir; GPS hatası, bağlantı kesintisi, cihaz ayarları veya kapsama sorunları nedeniyle kesintiye uğrayabilir. Uygulama profesyonel arama-kurtarma, tıbbi teşhis veya acil yardım hizmetinin yerine geçmez. Acil durumda 112 veya bulunduğunuz ülkenin acil yardım hattını arayın. Sağlık ve acil durum bilgileriniz, yalnızca gerekli olduğunda ve yetkili kulüp yöneticisi/rehberlerle paylaşılır.",
        ],
      },
      {
        title: "Kulüp ve rehber sorumlulukları",
        paragraphs: [
          "Kulüp yöneticileri üyelik başvurularının değerlendirilmesi, etkinlik ilanları, katılımcı listeleri, kontenjan ve canlı yürüyüş ayarlarının doğruluğundan sorumludur. Rehber ve artçı rehberler yürüyüşün güvenli planlanması, yönlendirilmesi ve yürütülmesinden sorumludur. Kulüp içi kurallar ve kararlar ilgili kulübün yönetimine aittir.",
        ],
      },
      {
        title: "Hesabın askıya alınması ve silinmesi",
        paragraphs: [
          "Bu koşullara uymayan, başkalarının güvenliğini veya kişisel verilerini riske atan ya da hukuka aykırı davranan hesaplar önceden bildirim yapılmadan sınırlandırılabilir veya kapatılabilir. Kullanıcı hesabını uygulama içinden şifresini doğrulayarak kalıcı olarak silebilir. Hesap silme işleminde kişisel verileriniz silinir; yasal olarak saklanması zorunlu kayıtlar mevzuatta öngörülen süre boyunca saklanabilir.",
        ],
      },
      {
        title: "Sorumluluğun sınırlandırılması",
        paragraphs: [
          "Uygulama mevcut haliyle sunulur. İnternet veya operatör kesintileri, üçüncü taraf hizmet sağlayıcılarındaki arızalar, doğal afetler, kullanıcı hatası, kulüp veya rehber organizasyonundan kaynaklanan aksamalar nedeniyle oluşabilecek zararlardan yürürlükteki hukukun izin verdiği ölçüde ConnectTrail sorumlu tutulamaz. Tüketici ve tüketici işlemi kapsamındaki zorunlu haklar saklıdır.",
        ],
      },
      {
        title: "Değişiklikler, uygulanacak hukuk ve iletişim",
        paragraphs: [
          "Bu koşullar uygulamada duyurulmak suretiyle güncellenebilir; önemli değişikliklerde yeniden onay istenebilir. Uyuşmazlıklarda Türkiye Cumhuriyeti hukuku uygulanır; yetkili mahkeme ve icra dairelerine ilişkin zorunlu kurallar saklıdır. Soru ve talepleriniz için: " + CONTACT,
        ],
      },
    ],
  },
  privacy: {
    title: "Gizlilik Politikası",
    warning: "Bu politika, 6698 sayılı Kişisel Verilerin Korunması Kanunu ve yürürlükteki mevzuat kapsamında kişisel verilerinizin nasıl işlendiğini açıklar. KVKK Aydınlatma Metni ile birlikte okunmalıdır.",
    sections: [
      {
        title: "Veri sorumlusu ve iletişim",
        paragraphs: [
          "Veri sorumlusu, ConnectTrail uygulamasını işleten taraftır. Başvuru ve iletişim kanalı: " + CONTACT + ". Resmî ticaret unvanı ve tebligat adresi, hizmeti yürüten tüzel kişilik kesinleştiğinde bu metinde ayrıca güncellenecektir.",
        ],
      },
      {
        title: "İşlediğimiz veriler",
        bullets: [
          "Kimlik ve iletişim verileri: ad soyad, telefon numarası, e-posta, isteğe bağlı T.C. kimlik numarası, ülke, il/eyalet ve ilçe/şehir bilgisi.",
          "Hesap ve doğrulama verileri: şifre özeti, oturum belirteçleri, telefona gönderilen tek kullanımlık doğrulama kodları (hash ve tuz ile), hesap türü, onay durumu, cihaz ve tarayıcı bilgisi, IP adresi ve erişim güvenlik logları.",
          "Kulüp ve etkinlik verileri: üyelik ve rol bilgisi, davetler, etkinlik ilanı/katılım yanıtı, kontenjan durumu, kulüp değerlendirmeleri ve etkinlik fotoğrafları.",
          "Konum ve yürüyüş verileri: canlı yürüyüş sırasında paylaşılan GPS koordinatları, rota noktaları, irtifa, hız, pil seviyesi, zaman damgası ve canlı yürüyüş güvenlik ayarları.",
          "Sağlık ve acil durum verileri (özel nitelikli): isteğe bağlı sağlık durumu bilgisi, hastalık/alerji notları, kullanılan ilaç ve konumu, acil durum talimatı ve acil durum kişisi bilgisi.",
          "Görsel veriler: profil fotoğrafı, kulüp logosu, etkinlik ve rota fotoğrafları.",
          "Teknik ve yerel veriler: çerezler (ct_session, ct_refresh), hız sınırı sayaçları, çevrimdışı harita döşemeleri, Service Worker önbelleği ve cihazda tutulan rota/tercih taslakları.",
        ],
      },
      {
        title: "İşleme amaçları",
        bullets: [
          "Hesap oluşturma, telefon doğrulama (OTP SMS), giriş, oturum yönetimi ve şifre işlemlerinin yürütülmesi.",
          "Kulüp üyeliği, davet ve onay süreçleri ile etkinlik planlama, yayınlama ve katılım yönetiminin sağlanması.",
          "Canlı yürüyüş takibi, rota dışı ve SOS güvenlik uyarılarının oluşturulması ve acil durum iletişiminin sağlanması.",
          "Rota planlama, yürüyüş raporu ve arşivi ile etkinlik fotoğraflarının paylaşılması.",
          "Hizmet güvenliği, kötüye kullanımın önlenmesi, hız sınırları, hata giderme ve hizmet kalitesinin geliştirilmesi.",
          "Yasal yükümlülüklerin yerine getirilmesi, yetkili kurum taleplerinin yanıtlanması ve uyuşmazlıkların çözümü.",
          "Açık rızanız bulunması halinde duyuru, bilgilendirme ve tanıtım mesajlarının gönderilmesi.",
        ],
      },
      {
        title: "Hukuki sebepler",
        paragraphs: [
          "Verileriniz; sözleşmenin kurulması veya ifası, hukuki yükümlülüğün yerine getirilmesi, meşru menfaat veya bir hakkın tesisi/kullanılması hukuki sebeplerine dayanılarak KVKK m.5 kapsamında işlenir. Sağlık verileri gibi özel nitelikli veriler ile konum paylaşımı, fotoğraf paylaşımı ve tanıtım mesajları gibi isteğe bağlı işlemeler bakımından KVKK m.6 başta olmak üzere ilgili mevzuat kapsamında açık rızanız esas alınır. Açık rızanızı dilediğiniz zaman geri çekebilirsiniz; geri çekme öncesinde yapılan işlemelerin hukuka uygunluğu etkilenmez, ancak ilgili özellikler bundan sonra çalışmayabilir.",
        ],
      },
      {
        title: "Verilerin toplanma yöntemleri",
        paragraphs: [
          "Veriler doğrudan sizden (kayıt, profil, etkinlik yanıtı ve sağlık formları, cihaz izinleri), kulüp yöneticileri ve rehberlerden (üyelik, davet ve etkinlik bilgileri), cihazınızdan (GPS, çerezler, Service Worker ve teknik kayıtlar) ve teknik hizmet sağlayıcılarımızdan elektronik ortamda toplanır.",
        ],
      },
      {
        title: "Çerezler, yerel depolama ve çevrimdışı kullanım",
        paragraphs: [
          "Oturum bilgileriniz tarayıcı JavaScript'i tarafından okunamayan HttpOnly, Secure ve SameSite=Strict ct_session ve ct_refresh çerezlerinde tutulur. Tarayıcınızda kullanıcı özeti, tercihler, çevrimdışı rota/etkinlik taslakları, rota fotoğrafı önbellekleri ve indirdiğiniz harita döşemeleri/Service Worker önbelleği saklanabilir. Sağlık ve T.C. kimlik bilgileri tarayıcı yerel depolamasına kaydedilmez. Çıkış yaptığınızda veya hesabınızı sildiğinizde kullanıcıya özel yerel anahtarlar ve çevrimdışı önbellekler temizlenir; tarayıcı ayarlarından kalan verileri silebilirsiniz (bu durumda oturumunuz kapanır).",
        ],
      },
      {
        title: "Paylaşım ve alıcı grupları",
        bullets: [
          "Kulüp yöneticileri ve yardımcıları: üyelik, etkinlik, üye profili ve ilgili kulüp kayıtları; T.C. kimlik numarası yardımcı yöneticilere maskeli gösterilir.",
          "Atanmış ana rehber ve artçı rehber: canlı yürüyüş sırasında konum, katılımcı adı ve acil durum için gerekli sağlık bilgileri.",
          "Aynı etkinlikteki yetkili katılımcılar: canlı haritada ad/konum, etkinlik fotoğrafları ve etkinlik bilgileri.",
          "Teknik hizmet sağlayıcıları: Cloudflare (Workers, D1, R2), Supabase (kimlik doğrulama ve veritabanı), Netgsm (SMS/OTP), Mapbox/OpenStreetMap/Esri (harita döşemeleri), Open-Meteo (hava durumu) ve Vercel (dağıtım/önizleme altyapısı).",
          "Yetkili kamu kurum ve kuruluşları, mahkemeler ve mevzuat gereği talep yetkisi bulunan diğer merciler.",
        ],
      },
      {
        title: "Yurt dışına aktarım",
        paragraphs: [
          "Teknik hizmet sağlayıcılarının küresel sunucu altyapıları nedeniyle kişisel verileriniz yurt dışında işlenebilir veya aktarılabilir. Bu aktarımlar KVKK m.9 kapsamında açık rızanıza veya mevzuatta öngörülen uygun güvence mekanizmalarına dayanılarak, amaçla sınırlı ve gerekli güvenlik önlemleriyle yapılır.",
        ],
      },
      {
        title: "Saklama süreleri ve silme",
        bullets: [
          "Hesap ve profil verileri hesabınız açık kaldığı sürece; hesap silme işleminden sonra yalnızca yasal saklama zorunluluğu bulunan kayıtlar için mevzuatta öngörülen süre boyunca saklanır.",
          "Canlı konum, güvenlik uyarısı ve canlı rota kayıtları kulübünüzün seçtiği saklama süresine göre (7, 30 veya 90 gün ya da yürüyüşün tamamlanmasıyla hemen silme) saklanır; süre sonunda otomatik olarak silinir.",
          "Sağlık ve acil durum kayıtları ilgili kulübün saklama süresine ve etkinlik sonuna kadar saklanır; süre dolduğunda veya hesap silindiğinde silinir.",
          "Etkinlik katılım kayıtları ve yürüyüş raporları kulüp yönetimi ve yasal süreler boyunca; güvenlik logları ve hız sınırı kayıtları makul güvenlik süresi boyunca saklanır.",
          "Süre sonunda veriler silinir, yok edilir veya anonim hale getirilir; mevzuat gereği saklanması zorunlu kayıtlar yalnızca bu amaçla ve süreyle sınırlı tutulur.",
        ],
      },
      {
        title: "Güvenlik önlemleri",
        paragraphs: [
          "Verilerinizin güvenliği için HTTPS/HSTS, HttpOnly ve Secure oturum çerezleri, rol tabanlı erişim kontrolleri, T.C. kimlik ve sağlık verileri için AES-GCM şifreleme, özel R2 nesneleri için yetki kontrolleri, hız sınırları ve denetim kayıtları gibi idari ve teknik tedbirler uygulanır. Hiçbir elektronik sistem tamamen güvenli değildir; yetkisiz erişim veya güvenlik ihlali şüphesinde durumu derhal bildirmenizi rica ederiz.",
        ],
      },
      {
        title: "Haklarınız, çocuklar ve değişiklikler",
        paragraphs: [
          "KVKK m.11 kapsamındaki haklarınızın ayrıntıları KVKK Aydınlatma Metni'nde yer alır. Taleplerinizi " + CONTACT + " adresine iletebilirsiniz; talepler en geç 30 gün içinde yanıtlanır. Uygulama 18 yaşından küçüklerin yasal temsilci onayı olmadan kullanımına yönelik değildir. Bu politika mevzuat veya hizmet değişikliklerinde güncellenebilir; önemli değişiklikler uygulamada duyurulur ve gerektiğinde yeniden onay istenir.",
        ],
      },
    ],
  },
  kvkk: {
    title: "KVKK Aydınlatma Metni",
    warning: "Bu aydınlatma metni, 6698 sayılı Kişisel Verilerin Korunması Kanunu'nun 10. maddesi kapsamında hazırlanmıştır. Resmî ticaret unvanı ve tebligat adresi, hizmeti yürüten tüzel kişilik kesinleştiğinde bu metinde güncellenecektir.",
    sections: [
      {
        title: "Veri sorumlusu ve iletişim",
        paragraphs: [
          "Veri sorumlusu ConnectTrail uygulamasını işleten taraftır. Aydınlatma ve başvuru kanalı: " + CONTACT + ". Başvurularınızı uygulama içindeki hesap ayarları üzerinden de iletebilirsiniz.",
        ],
      },
      {
        title: "İşlenen kişisel veriler",
        bullets: [
          "Kimlik ve iletişim verileri: ad soyad, telefon numarası, e-posta adresi, isteğe bağlı T.C. kimlik numarası, ülke, il/eyalet, ilçe/şehir ve acil durum kişisi bilgileri.",
          "Hesap ve işlem güvenliği verileri: şifre hash'i, oturum belirteçleri, tek kullanımlık SMS kodları (tuzlanmış hash), hesap türü, onay durumu, IP adresi, cihaz/tarayıcı bilgisi ve erişim logları.",
          "Kulüp ve etkinlik verileri: kulüp üyeliği, rol, davet ve onay durumu, etkinlik ilanı, katılım yanıtı, kontenjan bilgisi, kulüp değerlendirmeleri ve yorumları.",
          "Konum verileri: canlı yürüyüş sırasında toplanan GPS koordinatları, rota noktaları, hız, irtifa, pil seviyesi, zaman damgası ve canlı yürüyüş ayarları.",
          "Sağlık ve acil durum verileri (özel nitelikli): sağlık durumu, hastalık ve alerji bilgileri, kullanılan ilaç ve konumu, acil durum talimatı ve acil durum kişisi bilgileri.",
          "Görsel ve işitsel veriler: profil fotoğrafı, kulüp logosu, etkinlik ve rota fotoğrafları.",
          "Teknik ve yerel veriler: çerezler, hız sınırı sayaçları, çevrimdışı harita önbelleği ve cihazda tutulan rota/tercih kayıtları.",
        ],
      },
      {
        title: "İşleme amaçları",
        bullets: [
          "Hesap oluşturma, telefon doğrulama, giriş, oturum yönetimi ve şifre işlemlerinin yürütülmesi.",
          "Kulüp üyeliği, davet ve onay süreçleri ile etkinlik planlama, yayınlama ve katılım yönetimi.",
          "Canlı yürüyüş takibi, rota dışı ve SOS güvenlik uyarıları ile acil durum iletişiminin sağlanması.",
          "Sağlık ve acil durum bilgilerinin acil durumda yetkili rehber ve kulüp yöneticileriyle paylaşılması.",
          "Rota planlama, yürüyüş raporu ve arşivi, etkinlik fotoğrafı paylaşımı.",
          "Hizmet güvenliği, kötüye kullanımın önlenmesi, hız sınırları, hata giderme ve hizmet kalitesinin geliştirilmesi.",
          "Yasal yükümlülüklerin yerine getirilmesi, yetkili kurum taleplerinin yanıtlanması ve uyuşmazlıkların çözümü.",
          "Açık rıza bulunması halinde duyuru, bilgilendirme ve tanıtım mesajlarının gönderilmesi.",
        ],
      },
      {
        title: "Hukuki sebepler (KVKK m.5 ve m.6)",
        bullets: [
          "Sözleşmenin kurulması veya ifası (m.5/2-c): hesap, üyelik, etkinlik ve canlı yürüyüş hizmetlerinin sunulması.",
          "Hukuki yükümlülüğün yerine getirilmesi (m.5/2-ç): mevzuat gereği saklama, yetkili kurum talepleri ve güvenlik kayıtları.",
          "Meşru menfaat (m.5/2-f): hizmet güvenliği, kötüye kullanımın önlenmesi, hata giderme ve hizmetin geliştirilmesi.",
          "Açık rıza (m.5/1 ve özel nitelikli veriler için m.6/3): sağlık verileri, canlı ve arka plan konum paylaşımı, fotoğraf paylaşımı ve tanıtım iletileri gibi isteğe bağlı işlemeler. Rıza vermemeniz halinde ilgili özellikler çalışmayabilir; rızanızı dilediğiniz zaman geri çekebilirsiniz.",
        ],
      },
      {
        title: "Toplama yöntemi",
        paragraphs: [
          "Kişisel verileriniz; kayıt, profil, etkinlik ve sağlık formları ile cihaz izinleri üzerinden doğrudan sizden, üyelik/davet ve etkinlik süreçleri kapsamında kulüp yöneticileri ve rehberlerden, GPS/çerez/Service Worker gibi cihaz kaynaklarından ve teknik hizmet sağlayıcılarımızdan elektronik ortamda toplanır.",
        ],
      },
      {
        title: "Aktarım ve yurt dışına aktarım",
        bullets: [
          "Kulüp yöneticileri ve yardımcıları, atanmış ana rehber ve artçı rehber ile aynı etkinlikteki yetkili katılımcılar: canlı harita, etkinlik ve fotoğraf paylaşımı için gerekli bilgiler.",
          "Teknik hizmet sağlayıcıları: Cloudflare (Workers, D1, R2), Supabase (kimlik doğrulama ve veritabanı), Netgsm (SMS/OTP), Mapbox/OpenStreetMap/Esri (harita döşemeleri), Open-Meteo (hava durumu) ve Vercel (dağıtım/önizleme).",
          "Yetkili kamu kurum ve kuruluşları, mahkemeler ile mevzuat gereği talep yetkisi olan merciler.",
          "Yurt dışına aktarım: sağlayıcıların küresel sunucuları nedeniyle veriler yurt dışında işlenebilir veya aktarılabilir. Bu aktarımlar KVKK m.9 kapsamında açık rızanıza veya mevzuatta öngörülen uygun güvencelere dayanılarak, amaçla sınırlı ve gerekli güvenlik önlemleriyle yapılır.",
        ],
      },
      {
        title: "Saklama süreleri ve imha",
        bullets: [
          "Hesap ve profil verileri hesabınız açık kaldığı sürece; hesap silme sonrasında yalnızca yasal zorunluluk bulunan kayıtlar mevzuatta öngörülen süre boyunca saklanır.",
          "Canlı konum, güvenlik uyarısı ve canlı rota kayıtları kulüp ayarındaki 7, 30 veya 90 günlük süreye ya da yürüyüş bitiminde silme seçeneğine göre saklanır; süre sonunda otomatik silinir.",
          "Sağlık ve acil durum kayıtları ilgili kulübün saklama süresine ve etkinlik sonuna kadar saklanır; süre dolduğunda veya hesap silindiğinde silinir.",
          "Etkinlik katılım ve rapor kayıtları kulüp yönetimi ve yasal süreler boyunca; güvenlik logları ve hız sınırı kayıtları makul güvenlik süresi boyunca saklanır.",
          "Saklama süresi sona eren veriler silinir, yok edilir veya anonim hale getirilir.",
        ],
      },
      {
        title: "KVKK m.11 kapsamındaki haklarınız",
        bullets: [
          "Kişisel verilerinizin işlenip işlenmediğini öğrenme.",
          "Kişisel verileriniz işlenmişse buna ilişkin bilgi talep etme.",
          "İşleme amacını ve verilerin amacına uygun kullanılıp kullanılmadığını öğrenme.",
          "Yurt içinde veya yurt dışında verilerin aktarıldığı üçüncü kişileri bilme.",
          "Eksik veya yanlış işlenmiş verilerin düzeltilmesini ve bu işlemin ilgili üçüncü kişilere bildirilmesini isteme.",
          "Kanuni şartların ortadan kalkması halinde verilerin silinmesini veya yok edilmesini ve ilgili üçüncü kişilere bildirilmesini isteme.",
          "Otomatik sistemlerle analiz sonucu aleyhinize çıkan bir sonuca itiraz etme.",
          "Kanuna aykırı işleme nedeniyle zarara uğramanız halinde zararın giderilmesini talep etme.",
        ],
      },
      {
        title: "Başvuru yöntemi",
        paragraphs: [
          "Taleplerinizi " + CONTACT + " adresine veya uygulama içi hesap ayarları üzerinden iletebilirsiniz. Başvurunuzda ad soyad, kayıtlı telefon/e-posta ve talep konusunu belirtmeniz, kimliğinizi tevsik edici bilgi paylaşmanız gerekir. Talepleriniz en geç 30 gün içinde ücretsiz olarak yanıtlanır; mevzuatta öngörülen hallerde işlem ücreti alınabilir. Başvuru hakkını kötüye kullanan talepler reddedilebilir.",
        ],
      },
      {
        title: "Güvenlik ve değişiklikler",
        paragraphs: [
          "Verilerinizi yetkisiz erişim, kayıp ve kötüye kullanıma karşı korumak için HTTPS/HSTS, HttpOnly ve Secure oturum çerezleri, rol tabanlı yetki kontrolleri, AES-GCM şifreleme, özel depolama erişim kontrolleri, hız sınırları, loglama ve yedekleme gibi teknik ve idari tedbirler uygulanır. Bu aydınlatma metni mevzuat veya hizmet değişikliklerinde güncellenir; önemli değişiklikler uygulamada duyurulur.",
        ],
      },
    ],
  },
  consent: {
    title: "Açık Rıza ve İzinler",
    intro: [
      "Aşağıdaki her tercih ayrı ayrı yönetilir. İsteğe bağlı açık rızanızı dilediğiniz zaman geri çekebilirsiniz; geri çekme, öncesinde yapılan işlemlerin hukuka uygunluğunu etkilemez. Güvenlik ve SOS bildirimleri hizmetin güvenliği için zorunlu olarak işlenebilir.",
      "Sağlık ve acil durum bilgileri özel nitelikli kişisel veridir; yalnızca açık rızanızla ve acil durum/etkinlik güvenliği amacıyla işlenir. Konum paylaşımı yürüyüş süresince seçtiğiniz katılımcı, rehber ve artçı rehberlerle sınırlıdır.",
    ],
    toggles: [
      { key: "liveLocation", title: "Canlı konum paylaşımı", description: "Aktif yürüyüşte atanmış rehber, artçı ve onaylı katılımcılarla paylaşılır." },
      { key: "backgroundLocation", title: "Arka planda konum", description: "Ekran kapalıyken yürüyüş güvenliği ve rota kaydı için konumunuzu işler." },
      { key: "health", title: "Sağlık ve acil durum bilgileri", description: "Yalnızca acil durumda yetkili rehber ve kulüp yöneticilerine gösterilir (özel nitelikli veri)." },
      { key: "clubSharing", title: "Kulüple profil paylaşımı", description: "Ad, telefon ve profil fotoğrafınız kulüp yönetimi ve ilgili kulüp üyeleriyle paylaşılır." },
      { key: "promotional", title: "Tanıtım mesajları", description: "Kampanya, duyuru ve tanıtım iletileri için tarafınıza mesaj gönderilebilir." },
      { key: "whatsapp", title: "WhatsApp bilgilendirmeleri", description: "Etkinlik, kulüp ve rota duyuruları WhatsApp üzerinden iletilebilir." },
    ],
    notesTitle: "Rıza geri çekme ve saklama",
    notes: [
      "Rızanızı bu ekrandaki ilgili tercihi kapatarak geri çekebilirsiniz. Geri çekme, ilgili özelliğin çalışmamasına yol açabilir.",
      "Rıza vermemeniz halinde canlı haritada görünme, fotoğraf paylaşma veya tanıtım mesajı alma gibi isteğe bağlı işlevler sınırlanabilir; hesabın kullanımı ve yasal yükümlülükler için gerekli işlemeler devam eder.",
      "İşleme ve haklarınız hakkında ayrıntılı bilgi için Gizlilik Politikası ve KVKK Aydınlatma Metni'ni inceleyin. Başvuru: " + CONTACT,
    ],
  },
};

const english: LegalContent = {
  lastUpdated: "Last updated: 28 December 2026",
  back: "← Legal & Privacy",
  menu: [
    { id: "terms", title: "Terms of Use", description: "App rules and responsibilities" },
    { id: "privacy", title: "Privacy Policy", description: "Data collected and purposes of use" },
    { id: "kvkk", title: "KVKK Disclosure Text", description: "Processing, transfers and your rights" },
    { id: "consent", title: "Explicit Consent and Permissions", description: "Location, health and communication choices" },
    { id: "data", title: "My Data and Account", description: "Delete account and data" },
  ],
  terms: {
    title: "Terms of Use",
    sections: [
      {
        title: "Effective date and acceptance",
        paragraphs: [
          "These Terms of Use govern the rules you must accept before using the ConnectTrail application. By signing in or creating an account, you are deemed to have accepted these terms. Do not use the application if you do not accept them.",
        ],
      },
      {
        title: "Description of the service",
        paragraphs: [
          "ConnectTrail is a digital platform that helps hiking clubs manage events, participant registrations, route planning and archives, live location sharing, safety alerts (SOS and off-route alerts) and event photos. The planning, safety and execution of hikes organized through the application remain the responsibility of the relevant club, guide and participants.",
        ],
      },
      {
        title: "Account and security",
        paragraphs: [
          "You must provide accurate, current information that belongs to you when creating an account. You are responsible for keeping your password and account secure and for all activity under your account. Notify us immediately if you notice unauthorized use. Users under 18 may use the application only with the consent of their legal guardian.",
        ],
      },
      {
        title: "User obligations",
        bullets: [
          "Comply with applicable laws, public order and third-party rights.",
          "Follow event and safety instructions and provide accurate information about your health and medication.",
          "Do not share, record or distribute another person's photos, location or personal data without their consent.",
          "Do not attempt unauthorized access, scrape data automatically or interfere with the security or availability of the application.",
          "Use club manager or guide permissions only for club purposes, in accordance with the law and participants' rights.",
        ],
      },
      {
        title: "User content and intellectual property",
        paragraphs: [
          "The user who uploads photos, routes, reviews, event details or similar content is responsible for its lawfulness. By uploading content, you grant the permission necessary to process it for providing the application's services. The software, interface, database structure and brand of the application belong to ConnectTrail and may not be copied or commercially used without written permission.",
        ],
      },
      {
        title: "GPS, health and emergency limits",
        paragraphs: [
          "Live location, battery, speed, elevation and route data are supportive only and may be interrupted by GPS errors, connectivity loss, device settings or coverage gaps. The application is not a substitute for professional search and rescue, medical diagnosis or emergency services. In an emergency, call 112 or your local emergency number. Your health and emergency information is shared only when necessary with authorized club managers and guides.",
        ],
      },
      {
        title: "Club and guide responsibilities",
        paragraphs: [
          "Club managers are responsible for membership applications, event announcements, participant lists, capacity and live-walk settings. Lead and sweep guides are responsible for the safe planning, guidance and execution of the hike. Club rules and decisions are managed by the relevant club.",
        ],
      },
      {
        title: "Suspension and deletion of accounts",
        paragraphs: [
          "Accounts that breach these terms, endanger the safety or personal data of others or engage in unlawful activity may be restricted or closed without prior notice. Users may permanently delete their account in the application after verifying their password. Personal data is deleted as part of account deletion; records that must legally be retained may be kept for the period required by law.",
        ],
      },
      {
        title: "Limitation of liability",
        paragraphs: [
          "The application is provided as is. To the extent permitted by applicable law, ConnectTrail is not liable for disruptions caused by internet or operator outages, third-party service failures, natural disasters, user error or club/guide organization. Mandatory consumer rights remain reserved.",
        ],
      },
      {
        title: "Changes, governing law and contact",
        paragraphs: [
          "These terms may be updated by announcing the change in the application; significant changes may require renewed acceptance. Turkish law applies to disputes, without prejudice to mandatory rules on jurisdiction. For questions and requests: " + CONTACT,
        ],
      },
    ],
  },
  privacy: {
    title: "Privacy Policy",
    warning: "This policy explains how your personal data is processed under the Turkish Personal Data Protection Law (KVKK) and applicable legislation. It should be read together with the KVKK Disclosure Text.",
    sections: [
      {
        title: "Data controller and contact",
        paragraphs: [
          "The data controller is the party operating the ConnectTrail application. Contact channel: " + CONTACT + ". The official trade name and registered address will be added here once the legal entity operating the service is finalized.",
        ],
      },
      {
        title: "Data we process",
        bullets: [
          "Identity and contact data: full name, phone number, email, optional national ID number, country, state/province and district/city.",
          "Account and verification data: password hash, session tokens, one-time SMS codes (hashed and salted), account type, approval status, device/browser information, IP address and security logs.",
          "Club and event data: membership and role, invitations, event announcements and attendance responses, capacity, club reviews and event photos.",
          "Location and hike data: GPS coordinates shared during a live hike, route points, elevation, speed, battery level, timestamps and live safety settings.",
          "Health and emergency data (special category): optional health conditions, allergy notes, medication and location, emergency instructions and emergency contact.",
          "Visual data: profile photo, club logo, event and route photos.",
          "Technical and local data: cookies (ct_session, ct_refresh), rate-limit counters, offline map tiles, Service Worker cache and locally stored route/preference drafts.",
        ],
      },
      {
        title: "Purposes of processing",
        bullets: [
          "Creating accounts, phone verification (OTP SMS), sign-in, session management and password operations.",
          "Club membership, invitations and approvals, event planning, publishing and attendance management.",
          "Live hike tracking, off-route and SOS safety alerts and emergency communication.",
          "Route planning, hike reports and archives and event photo sharing.",
          "Service security, abuse prevention, rate limiting, troubleshooting and service quality improvement.",
          "Compliance with legal obligations, responding to authority requests and resolving disputes.",
          "Sending announcements and promotional messages only when you have given explicit consent.",
        ],
      },
      {
        title: "Legal bases",
        paragraphs: [
          "Your data is processed under KVKK Art. 5 on the bases of performance of a contract, compliance with a legal obligation, legitimate interest or establishment/exercise of a right. Special-category data such as health data, and optional processing such as location or photo sharing and promotional messages, rely on your explicit consent under KVKK Art. 6 and related legislation. You may withdraw explicit consent at any time; withdrawal does not affect the lawfulness of prior processing, but the related feature may stop working.",
        ],
      },
      {
        title: "Collection methods",
        paragraphs: [
          "Data is collected electronically directly from you (registration, profile, event response and health forms, device permissions), from club managers and guides (membership, invitations and event details), from your device (GPS, cookies, Service Worker and technical logs) and from our technical service providers.",
        ],
      },
      {
        title: "Cookies, local storage and offline use",
        paragraphs: [
          "Session data is kept in HttpOnly, Secure and SameSite=Strict ct_session and ct_refresh cookies that cannot be read by browser JavaScript. Your browser may store a user summary, preferences, offline route/event drafts, route photo caches and downloaded map tiles/Service Worker caches. Health and national ID data are not written to browser local storage. When you sign out or delete your account, user-specific local keys and offline caches are cleared; you may also remove remaining data in your browser settings (this ends your session).",
        ],
      },
      {
        title: "Sharing and recipients",
        bullets: [
          "Club managers and assistants: membership, event, member profile and related club records; national ID numbers are masked for assistant managers.",
          "Assigned lead and sweep guides: location, participant name and health information needed for emergencies during a live hike.",
          "Authorized participants of the same event: name/location on the live map, event photos and event details.",
          "Technical service providers: Cloudflare (Workers, D1, R2), Supabase (authentication and database), Netgsm (SMS/OTP), Mapbox/OpenStreetMap/Esri (map tiles), Open-Meteo (weather) and Vercel (deployment/preview infrastructure).",
          "Authorized public institutions, courts and other authorities legally entitled to request data.",
        ],
      },
      {
        title: "International transfers",
        paragraphs: [
          "Because technical providers operate global server infrastructure, your data may be processed or transferred outside your country. Such transfers rely on your explicit consent or appropriate safeguards under KVKK Art. 9, are limited to the purpose and are carried out with necessary security measures.",
        ],
      },
      {
        title: "Retention and deletion",
        bullets: [
          "Account and profile data is kept while your account is open; after account deletion, only records subject to a legal retention obligation are kept for the period required by law.",
          "Live location, safety alert and live route records are kept according to your club's retention setting (7, 30 or 90 days, or immediate deletion when the hike ends) and are deleted automatically afterwards.",
          "Health and emergency records are kept for the relevant club's retention period and until the end of the event, then deleted or removed on account deletion.",
          "Event attendance records and hike reports are kept for club administration and legal periods; security logs and rate-limit records are kept for a reasonable security period.",
          "At the end of the retention period, data is deleted, destroyed or anonymized; records that must be kept by law are stored only for that purpose and period.",
        ],
      },
      {
        title: "Security measures",
        paragraphs: [
          "We apply administrative and technical measures such as HTTPS/HSTS, HttpOnly and Secure session cookies, role-based access controls, AES-GCM encryption for national ID and health data, authorization checks for private R2 objects, rate limits and audit logs. No electronic system is completely secure; please report any suspected unauthorized access or security incident immediately.",
        ],
      },
      {
        title: "Your rights, children and changes",
        paragraphs: [
          "The details of your rights under KVKK Art. 11 are set out in the KVKK Disclosure Text. You can send requests to " + CONTACT + "; requests are answered within 30 days at the latest. The application is not intended for use by under-18s without legal guardian consent. This policy may be updated for legal or service changes; significant changes are announced in the application and renewed consent may be requested where necessary.",
        ],
      },
    ],
  },
  kvkk: {
    title: "KVKK Disclosure Text",
    warning: "This disclosure text has been prepared under Article 10 of the Turkish Personal Data Protection Law No. 6698 (KVKK). The official trade name and registered address will be added here once the legal entity operating the service is finalized.",
    sections: [
      {
        title: "Data controller and contact",
        paragraphs: [
          "The data controller is the party operating the ConnectTrail application. Disclosure and contact channel: " + CONTACT + ". You may also submit requests through the account settings in the application.",
        ],
      },
      {
        title: "Personal data processed",
        bullets: [
          "Identity and contact data: full name, phone, email, optional national ID number, country, state/province, district/city and emergency contact details.",
          "Account and transaction security data: password hash, session tokens, one-time SMS codes (salted hash), account type, approval status, IP address, device/browser information and access logs.",
          "Club and event data: club membership, role, invitation and approval status, event details, attendance response, capacity, club reviews and comments.",
          "Location data: GPS coordinates collected during live hikes, route points, speed, elevation, battery level, timestamps and live safety settings.",
          "Health and emergency data (special category): health conditions, illness and allergy information, medication and its location, emergency instructions and emergency contact.",
          "Visual and audio data: profile photo, club logo, event and route photos.",
          "Technical and local data: cookies, rate-limit counters, offline map cache and locally stored route/preference records.",
        ],
      },
      {
        title: "Purposes of processing",
        bullets: [
          "Account creation, phone verification, sign-in, session management and password operations.",
          "Club membership, invitation and approval processes, event planning, publishing and attendance management.",
          "Live hike tracking, off-route and SOS safety alerts and emergency communication.",
          "Sharing health and emergency information with authorized guides and club managers in an emergency.",
          "Route planning, hike reports and archives, event photo sharing.",
          "Service security, abuse prevention, rate limiting, troubleshooting and service quality improvement.",
          "Compliance with legal obligations, responding to authority requests and resolving disputes.",
          "Sending announcements and promotional messages only with explicit consent.",
        ],
      },
      {
        title: "Legal bases (KVKK Art. 5 and 6)",
        bullets: [
          "Performance of a contract (Art. 5/2-c): providing account, membership, event and live hike services.",
          "Compliance with a legal obligation (Art. 5/2-ç): legally required retention, authority requests and security records.",
          "Legitimate interest (Art. 5/2-f): service security, abuse prevention, troubleshooting and service improvement.",
          "Explicit consent (Art. 5/1 and Art. 6/3 for special-category data): optional processing such as health data, live and background location sharing, photo sharing and promotional messages. If you do not consent, the related features may not work; you may withdraw consent at any time.",
        ],
      },
      {
        title: "Collection methods",
        paragraphs: [
          "Your personal data is collected electronically directly from you through registration, profile, event and health forms and device permissions; from club managers and guides for membership, invitations and events; from device sources such as GPS, cookies and Service Worker; and from our technical service providers.",
        ],
      },
      {
        title: "Transfers and international transfers",
        bullets: [
          "Club managers and assistants, assigned lead and sweep guides and authorized participants of the same event: information needed for the live map, event and photo sharing.",
          "Technical service providers: Cloudflare (Workers, D1, R2), Supabase (authentication and database), Netgsm (SMS/OTP), Mapbox/OpenStreetMap/Esri (map tiles), Open-Meteo (weather) and Vercel (deployment/preview).",
          "Authorized public institutions, courts and authorities legally entitled to request data.",
          "International transfers: due to global server infrastructure, data may be processed or transferred abroad. Such transfers are made under KVKK Art. 9 based on your explicit consent or appropriate safeguards, limited to the purpose and with necessary security measures.",
        ],
      },
      {
        title: "Retention periods and destruction",
        bullets: [
          "Account and profile data is kept while your account is open; after deletion, only records subject to a legal obligation are kept for the statutory period.",
          "Live location, safety alert and live route records are kept according to the club's 7, 30 or 90-day setting or deletion at the end of the hike, and are deleted automatically after the period.",
          "Health and emergency records are kept for the relevant club's retention period and until the end of the event, then deleted when the period expires or the account is deleted.",
          "Event attendance and report records are kept for club administration and legal periods; security logs and rate-limit records are kept for a reasonable security period.",
          "Data whose retention period has expired is deleted, destroyed or anonymized.",
        ],
      },
      {
        title: "Your rights under KVKK Art. 11",
        bullets: [
          "To learn whether your personal data is processed.",
          "To request information if your data has been processed.",
          "To learn the purpose of processing and whether it is used in accordance with that purpose.",
          "To know the third parties to whom data is transferred domestically or abroad.",
          "To request correction of incomplete or inaccurate data and notification of the correction to relevant third parties.",
          "To request deletion or destruction when legal conditions cease to exist and notification to relevant third parties.",
          "To object to a result against you arising from analysis by automated systems.",
          "To request compensation for damages arising from unlawful processing.",
        ],
      },
      {
        title: "Application method",
        paragraphs: [
          "You can send requests to " + CONTACT + " or through account settings in the application. Please state your full name, registered phone/email and the subject of your request, and provide information verifying your identity. Requests are answered free of charge within 30 days at the latest; a fee may be charged where permitted by law. Requests that abuse the right of application may be rejected.",
        ],
      },
      {
        title: "Security and changes",
        paragraphs: [
          "We apply technical and administrative measures to protect your data against unauthorized access, loss and misuse, including HTTPS/HSTS, HttpOnly and Secure session cookies, role-based authorization, AES-GCM encryption, private storage access controls, rate limits, logging and backups. This disclosure text is updated for legal or service changes; significant changes are announced in the application.",
        ],
      },
    ],
  },
  consent: {
    title: "Explicit Consent and Permissions",
    intro: [
      "Each preference below is managed separately. You may withdraw optional explicit consent at any time; withdrawal does not affect the lawfulness of processing carried out before withdrawal. Safety and SOS notifications may be processed as necessary for service security.",
      "Health and emergency information is special-category personal data and is processed only with your explicit consent for emergency and event safety purposes. Location sharing is limited to the participants, guides and sweep guides you are connected with during the hike.",
    ],
    toggles: [
      { key: "liveLocation", title: "Live location sharing", description: "Shared during an active hike with the assigned guide, sweep guide and approved participants." },
      { key: "backgroundLocation", title: "Background location", description: "Processes your location while the screen is off for hike safety and route recording." },
      { key: "health", title: "Health and emergency information", description: "Shown only to authorized guides and club managers in an emergency (special-category data)." },
      { key: "clubSharing", title: "Share profile with club", description: "Shares your name, phone and profile photo with club management and relevant club members." },
      { key: "promotional", title: "Promotional messages", description: "Messages may be sent to you for campaigns, announcements and promotions." },
      { key: "whatsapp", title: "WhatsApp notifications", description: "Event, club and route announcements may be sent via WhatsApp." },
    ],
    notesTitle: "Withdrawing consent and retention",
    notes: [
      "You can withdraw consent by turning off the relevant preference on this screen. Withdrawal may cause the related feature to stop working.",
      "Without consent, optional features such as appearing on the live map, sharing photos or receiving promotional messages may be limited; processing necessary for account use and legal obligations continues.",
      "See the Privacy Policy and KVKK Disclosure Text for details about processing and your rights. Contact: " + CONTACT,
    ],
  },
};

export const legalContent: Record<LegalLanguage, LegalContent> = { tr: turkish, en: english };
