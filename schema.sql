-- ALL NEWS D1 schema. Stores headlines and short excerpts only; never full articles.
CREATE TABLE IF NOT EXISTS rss_sources (
 id TEXT PRIMARY KEY, name TEXT NOT NULL,
 category TEXT NOT NULL CHECK(category IN ('kripto','finansial','geopolitik')),
 feed_url TEXT NOT NULL UNIQUE, is_active INTEGER NOT NULL DEFAULT 1,
 status TEXT NOT NULL DEFAULT 'pending', sort_order INTEGER NOT NULL DEFAULT 0,
 last_checked_at TEXT, last_success_at TEXT, last_error TEXT,
 last_http_status INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS news_groups (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 category TEXT NOT NULL CHECK(category IN ('kripto','finansial','geopolitik')),
 title TEXT NOT NULL, snippet TEXT NOT NULL DEFAULT '',
 first_published_at TEXT NOT NULL, latest_published_at TEXT NOT NULL,
 media_count INTEGER NOT NULL DEFAULT 1, manual_category INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS news_items (
 id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL,
 source_id TEXT NOT NULL, title TEXT NOT NULL, snippet TEXT NOT NULL DEFAULT '',
 url TEXT NOT NULL, published_at TEXT NOT NULL, stored_at TEXT NOT NULL,
 category TEXT NOT NULL DEFAULT 'finansial', UNIQUE(source_id,url),
 FOREIGN KEY(group_id) REFERENCES news_groups(id) ON DELETE CASCADE,
 FOREIGN KEY(source_id) REFERENCES rss_sources(id)
);
CREATE TABLE IF NOT EXISTS rss_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL,
 checked_at TEXT NOT NULL, status TEXT NOT NULL, http_status INTEGER,
 item_count INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER, error_message TEXT,
 FOREIGN KEY(source_id) REFERENCES rss_sources(id)
);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_news_groups_category_latest ON news_groups(category,latest_published_at DESC);
CREATE INDEX IF NOT EXISTS idx_news_items_group ON news_items(group_id);
CREATE INDEX IF NOT EXISTS idx_news_items_published ON news_items(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_rss_logs_source_checked ON rss_logs(source_id,checked_at DESC);
INSERT OR IGNORE INTO rss_sources(id,name,category,feed_url,is_active,status,sort_order) VALUES
('coindesk','CoinDesk','kripto','https://www.coindesk.com/arc/outboundfeeds/rss/?outputType=xml',1,'pending',1),
('cointelegraph','Cointelegraph','kripto','https://cointelegraph.com/rss',1,'pending',2),
('decrypt','Decrypt','kripto','https://decrypt.co/feed',1,'pending',3),
('cnbc','CNBC','finansial','https://www.cnbc.com/id/100003114/device/rss/rss.html',1,'pending',4),
('bbc-business','BBC Business','finansial','https://feeds.bbci.co.uk/news/business/rss.xml',1,'pending',5),
('guardian-business','The Guardian Business','finansial','https://www.theguardian.com/business/rss',1,'pending',6),
('bbc-world','BBC World','geopolitik','https://feeds.bbci.co.uk/news/world/rss.xml',1,'pending',7),
('aljazeera','Al Jazeera English','geopolitik','https://www.aljazeera.com/xml/rss/all.xml',1,'pending',8),
('npr-world','NPR World','geopolitik','https://feeds.npr.org/1004/rss.xml',1,'pending',9);