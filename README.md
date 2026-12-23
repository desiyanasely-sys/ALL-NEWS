# BERITA

Arsip berita pribadi berbasis Cloudflare Workers + D1 + Cron. Tidak menggunakan layanan AI berbayar.

Website: https://berita.desiyanasely.workers.dev

## Resource Cloudflare
- Worker: `berita`
- D1: `all-news-archive` (database lama, dipertahankan)
- Binding D1: `DB`
- Cron: `*/30 * * * *`
- Worker lama `all-news-archive`: Cron dimatikan; Worker tidak dihapus.

## Fitur
- Mengambil maksimal tiga RSS sumber bergiliran setiap 30 menit.
- Menyimpan judul dan cuplikan asli maksimal 280 karakter, serta versi bahasa Indonesia, sumber, URL, waktu terbit, dan kategori.
- Berita berbahasa Inggris diterjemahkan sekali saat masuk atau melalui antrean berita lama; hasil terjemahan disimpan di D1.
- Berita dari RSS berbahasa Indonesia tidak diterjemahkan ulang.
- Tombol `Lihat asli` menukar teks Indonesia dengan judul/cuplikannya yang asli.
- Mengelompokkan judul yang mirip dari media berbeda dan menghitung jumlah media unik.
- Kegagalan satu sumber dicatat tanpa menghentikan sumber lain.
- Kategori ditentukan dari sumber dan kata kunci; pemilik dapat mengoreksi kategori.
- Tampilan gelap, responsif untuk iPhone, waktu WIB.
- Retensi 90 hari; tidak mengunduh artikel penuh.

## Secrets Worker — pasang sendiri di dashboard
Secret lama tidak disalin ke Worker baru. Tambahkan dua secret ini pada Worker `berita`:
- `API_SECRET`: untuk endpoint AI/iPhone, header `X-API-Key`.
- `ADMIN_SECRET`: untuk Mode pemilik, uji RSS, koreksi kategori, dan pengambilan manual, header `X-Admin-Key`.

Langkah:
1. Buka Cloudflare Dashboard → Workers & Pages → pilih Worker `berita`.
2. Buka Settings → Variables and Secrets.
3. Pilih Add → Secret (Text).
4. Buat secret `API_SECRET`, masukkan nilai rahasia baru, lalu Save and Deploy.
5. Ulangi untuk secret `ADMIN_SECRET`. Jangan taruh nilainya dalam GitHub atau kode.

## Terjemahan Workers AI

- Model: `@cf/aisingapore/gemma-sea-lion-v4-27b-it`.
- Jatah Workers AI gratis Cloudflare: 10.000 Neurons per hari; aplikasi membatasi pemakaian terjemahan hingga 8.500 Neurons per hari untuk menyisakan ruang aman.
- Tidak mengaktifkan Workers Paid atau AI Gateway berbayar.
- Terjemahan dilakukan sekali saat berita masuk. Berita lama diproses bertahap, terbaru dahulu, melalui jadwal Cron yang sudah ada.
- D1 menyimpan `title`/`snippet` asli serta `title_id`/`snippet_id`, status, waktu, dan jumlah percobaan.
- Pemeriksaan angka dan kata atribusi/ketidakpastian dilakukan sebelum hasil digunakan. Jika gagal, model mencoba sekali lagi; bila tetap gagal, teks asli dipertahankan dengan status `untranslated`.
- Jika jatah harian habis, status tetap `pending` dan antrean dilanjutkan pada jadwal berikutnya.

## Endpoint
- `GET /` — halaman arsip.
- `GET /api/news?category=kripto&limit=60` — data halaman.
- `GET /api/status` — status terakhir dan sumber.
- `GET /api/ringkas?kategori=kripto&jam=12&limit=5` — teks polos berbahasa Indonesia, hanya GET, wajib `X-API-Key`.
- `GET /admin/test-feeds?batch=0` — uji tiga feed (batch 0, 1, 2), wajib `X-Admin-Key`.
- `POST /admin/category` — koreksi kategori, wajib `X-Admin-Key`.
- `POST /admin/run-once` — jalankan satu batch (maksimal tiga RSS), wajib `X-Admin-Key`.

## Feed
Kripto:
- CoinDesk: https://www.coindesk.com/arc/outboundfeeds/rss/?outputType=xml
- Cointelegraph: https://cointelegraph.com/feed
- Decrypt: https://decrypt.co/feed
- Pintu News (Indonesia): https://pintu.co.id/news/rss-feed.xml

Finansial:
- CNBC: https://www.cnbc.com/id/100003114/device/rss/rss.html
- BBC Business: https://feeds.bbci.co.uk/news/business/rss.xml
- The Guardian Business (UK): https://www.theguardian.com/uk/business/rss
- KONTAN Keuangan (Indonesia): https://keuangan.kontan.co.id/rss
- CNBC Indonesia: https://www.cnbcindonesia.com/rss

Geopolitik:
- BBC World: https://feeds.bbci.co.uk/news/world/rss.xml
- Al Jazeera English: https://www.aljazeera.com/xml/rss/all.xml
- NPR World: https://feeds.npr.org/1004/rss.xml
- CNN Indonesia Internasional: https://www.cnnindonesia.com/internasional/rss
- ANTARA Dunia - Internasional: https://www.antaranews.com/rss/dunia-internasional.xml

Sebelum digunakan, jalankan tiga tombol uji RSS di panel pemilik. Feed berhasil diaktifkan, feed gagal dinonaktifkan, dan setiap hasil dicatat di `rss_logs`.

## Retensi dan batasan
- Cuplikan RSS dipotong maksimal 280 karakter, tidak ada isi artikel penuh yang disimpan.
- Berita disimpan sampai 90 hari.
- Feed dibatasi 900 KB per respons dan 25 item per sumber per proses.
- Tiga RSS diproses per batch agar beban eksekusi tetap rendah.
