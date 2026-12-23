# ALL NEWS

Arsip berita pribadi berbasis Cloudflare Workers + D1 + Cron. Tidak menggunakan layanan AI berbayar.

## Resource Cloudflare
- Worker: `all-news-archive`
- D1: `all-news-archive`
- Binding D1: `DB`
- Cron: `*/30 * * * *`

## Fitur
- Mengambil tiga RSS sumber bergiliran setiap 30 menit.
- Menyimpan judul, cuplikan maksimal 280 karakter, sumber, URL, waktu terbit, dan kategori.
- Mengelompokkan judul yang mirip dari media berbeda dan menghitung jumlah media unik.
- Kegagalan satu sumber dicatat tanpa menghentikan sumber lain.
- Kategori ditentukan dari sumber dan kata kunci; pemilik dapat mengoreksi kategori.
- Tampilan gelap, responsif untuk iPhone, waktu WIB.
- Retensi 90 hari; tidak mengunduh artikel penuh.

## Secrets Worker — jangan masukkan ke repo
- `API_SECRET`: header `X-API-Key` untuk ringkasan iPhone.
- `ADMIN_SECRET`: header `X-Admin-Key` untuk pengujian RSS dan koreksi kategori.

## Endpoint
- `GET /` — halaman arsip.
- `GET /api/news?category=kripto&limit=60` — data halaman.
- `GET /api/status` — status terakhir dan sumber.
- `GET /api/ringkas?kategori=kripto&jam=12&limit=5` — teks polos, hanya GET, wajib `X-API-Key`.
- `GET /admin/test-feeds?batch=0` — uji tiga feed (batch 0, 1, 2), wajib `X-Admin-Key`.
- `POST /admin/category` — koreksi kategori, wajib `X-Admin-Key`.

## Feed
### Kripto
- CoinDesk: https://www.coindesk.com/arc/outboundfeeds/rss/?outputType=xml
- Cointelegraph: https://cointelegraph.com/rss
- Decrypt: https://decrypt.co/feed

### Finansial
- CNBC: https://www.cnbc.com/id/100003114/device/rss/rss.html
- BBC Business: https://feeds.bbci.co.uk/news/business/rss.xml
- The Guardian Business: https://www.theguardian.com/business/rss

### Geopolitik
- BBC World: https://feeds.bbci.co.uk/news/world/rss.xml
- Al Jazeera English: https://www.aljazeera.com/xml/rss/all.xml
- NPR World: https://feeds.npr.org/1004/rss.xml

Semua feed harus diuji dari Worker sebelum diaktifkan. Feed yang gagal dinonaktifkan dan error disimpan di D1.
