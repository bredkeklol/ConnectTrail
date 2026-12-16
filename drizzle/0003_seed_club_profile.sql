INSERT INTO `club_profiles` (`id`, `name`, `description`, `phone`, `email`, `country`, `province`, `district`, `instagram`, `facebook`, `updated_at`)
VALUES ('primary-club', 'Ada Dağcılık Doğa Sporları İhtisas Kulübü', 'Doğayı sevenleri güvenli ve keyifli yürüyüşlerde buluşturuyoruz.', '+90 532 000 00 00', 'iletisim@patikakulubu.org', 'Türkiye', 'İstanbul', 'Kadıköy', '', '', CURRENT_TIMESTAMP)
ON CONFLICT(`id`) DO NOTHING;
