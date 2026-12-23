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
- Menyimpan judul, cuplikan maksimal 280 karakter, sumber, URL, waktu terbit, dan kategori.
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

## Endpoint
- `GET /` — halaman arsip.
- `GET /api/news?category=kripto&limit=60` — data halaman.
- `GET /api/status` — status terakhir dan sumber.
- `GET /api/ringkas?kategori=kripto&jam=12&limit=5` — teks polos, hanya GET, wajib `X-API-Key`.
- `GET /admin/test-feeds?batch=0` — uji tiga feed (batch 0, 1, 2), wajib `X-Admin-Key`.
- `POST /admin/category` — koreksi kategori, wajib `X-Admin-Key`.
- `POST /admin/run-once` — jalankan satu batch (maksimal tiga RSS), wajib `X-Admin-Key`.

## Feed
Kripto:
- CoinDesk: https://www.coindesk.com/arc/outboundfeeds/rss/?outputType=xml
- Cointelegraph: https://cointelegraph.com/feed
- Decrypt: https://decrypt.co/feed

Finansial:
- CNBC: https://www.cnbc.com/id/100003114/device/rss/rss.html
- BBC Business: https://feeds.bbci.co.uk/news/business/rss.xml
- The Guardian Business (UK): https://www.theguardian.com/uk/business/rss

Geopolitik:
- BBC World: https://feeds.bbci.co.uk/news/world/rss.xml
- Al Jazeera English: https://www.aljazeera.com/xml/rss/all.xml
- NPR World: https://feeds.npr.org/1004/rss.xml

Sebelum digunakan, jalankan tiga tombol uji RSS di panel pemilik. Feed berhasil diaktifkan, feed gagal dinonaktifkan, dan setiap hasil dicatat di `rss_logs`.

## Retensi dan batasan
- Cuplikan RSS dipotong maksimal 280 karakter, tidak ada isi artikel penuh yang disimpan.
- Berita disimpan sampai 90 hari.
- Feed dibatasi 900 KB per respons dan 25 item per sumber per proses.
- Tiga RSS diproses per batch agar beban eksekusi tetap rendah.
