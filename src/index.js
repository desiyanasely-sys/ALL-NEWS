const CATEGORIES = ["kripto", "finansial", "geopolitik"];
const MAX_FEED_BYTES = 900000;
const MAX_ITEMS_PER_FEED = 25;
const RETENTION_DAYS = 90;

const TRANSLATION_MODEL = "@cf/aisingapore/gemma-sea-lion-v4-27b-it";
const TRANSLATION_MAX_DAILY_NEURONS = 8500;
const TRANSLATION_BATCH_SIZE = 12;
const TRANSLATION_PROMPT = "Anda adalah penerjemah berita profesional bahasa Inggris ke bahasa Indonesia. Terjemahkan seluruh judul dan cuplikan secara setia, ringkas, dan alami. Jangan membiarkan kalimat bahasa Inggris utuh tanpa diterjemahkan kecuali nama diri atau istilah teknis. Jangan menambah, mengurangi, atau menafsirkan fakta. Pertahankan persis ejaan nama orang, nama perusahaan/organisasi, tempat, merek, simbol/ticker/koin, nama produk, dan semua angka, tanggal, persentase, nominal, satuan, rasio, rentang, serta nomor. Jangan menerjemahkan istilah teknis/keuangan seperti Bitcoin, ETF, staking, funding rate, blockchain, token, open interest, dan US LNG. Jangan hilangkan tingkat kepastian, atribusi, atau tuduhan: alleged/allegedly/suspected menjadi diduga/dugaan/dicurigai; claims/claimed menjadi mengklaim; says/said menjadi mengatakan/menyebut; reportedly menjadi dilaporkan; unconfirmed/not confirmed menjadi belum dikonfirmasi; according to menjadi menurut; accused/accuses menjadi dituduh/menuduh. Kembalikan hanya JSON valid dengan dua string: title dan snippet.";
function numberTokens(value) { return String(value || "").match(/\d[\d.,]*(?:%|x)?/gi) || []; }
function translationNumbersMatch(original, translated) {
  const a = numberTokens(original), b = numberTokens(translated);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
function translationCaveatsMatch(original, translated) {
  const checks = [
    [/\b(?:alleged|allegedly|suspected|suspicion)\b/i, /\b(?:diduga|dugaan|dicurigai)\b/i],
    [/\b(?:claim|claims|claimed|claiming)\b/i, /\b(?:mengklaim|klaim)\b/i],
    [/\b(?:says|said|say)\b/i, /\b(?:mengatakan|menyebut|ujar|kata)\b/i],
    [/\b(?:reportedly|reported)\b/i, /\b(?:dilaporkan|menurut laporan)\b/i],
    [/\b(?:unconfirmed|not confirmed|has not been confirmed)\b/i, /\b(?:belum dikonfirmasi|belum terkonfirmasi)\b/i],
    [/\baccording to\b/i, /\bmenurut\b/i],
    [/\b(?:accused|accuses|accusing)\b/i, /\b(?:dituduh|menuduh)\b/i]
  ];
  return checks.every(([src, dst]) => !src.test(original) || dst.test(translated));
}
function translationChanged(original, translated) {
  const normalize = value => String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return normalize(original) !== normalize(translated);
}
function parseTranslationOutput(result) {
  let value = result && (result.response || result.output_text || result.translated_text || result.text || (result.choices && result.choices[0] && result.choices[0].message && result.choices[0].message.content));
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/i, "").trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed.title === "string" && typeof parsed.snippet === "string") return { title: parsed.title.trim(), snippet: parsed.snippet.trim() };
  } catch {}
  const title = cleaned.match(/(?:^|\n)\s*Judul\s*:\s*([^\n]+)/i);
  const snippet = cleaned.match(/(?:^|\n)\s*Cuplikan\s*:\s*([\s\S]*)/i);
  return title && snippet ? { title: title[1].trim(), snippet: snippet[1].trim() } : null;
}
async function dailyNeuronsUsed(env) {
  const day = new Date().toISOString().slice(0, 10), key = "workers_ai_neurons_" + day;
  const row = await env.DB.prepare("SELECT value FROM app_settings WHERE key=?").bind(key).first();
  return { key, used: Number(row && row.value || 0) };
}
async function callTranslationModel(env, title, snippet, retry) {
  const budget = await dailyNeuronsUsed(env);
  if (budget.used >= TRANSLATION_MAX_DAILY_NEURONS - 100) return { paused: true, reason: "daily-soft-limit" };
  const system = TRANSLATION_PROMPT + (retry ? " Percobaan ulang tunggal: hasil sebelumnya tidak lolos pemeriksaan. Terjemahkan kalimat umum sepenuhnya; pertahankan seluruh angka dan kata penanda ketidakpastian/atribusi persis maknanya. Jangan mengubah angka menjadi kata." : "");
  const result = await env.AI.run(TRANSLATION_MODEL, {
    messages: [{ role: "system", content: system }, { role: "user", content: JSON.stringify({ title, snippet }) }],
    max_tokens: 320, temperature: 0
  });
  const neurons = Number(result && result.usage && result.usage.neurons || 0) || 60;
  await env.DB.prepare("INSERT OR REPLACE INTO app_settings(key,value,updated_at) VALUES(?,?,?)")
    .bind(budget.key, String(budget.used + neurons), nowIso()).run();
  return { translated: parseTranslationOutput(result), neurons, paused: false };
}
async function translateGroup(env, group) {
  if (["translated", "native", "untranslated"].includes(group.translation_status)) return { status: group.translation_status };
  const original = group.title + " " + (group.snippet || "");
  const valid = result => result && result.title && typeof result.snippet === "string" &&
    translationChanged(group.title, result.title) &&
    (!group.snippet || translationChanged(group.snippet, result.snippet)) &&
    translationNumbersMatch(original, result.title + " " + result.snippet) &&
    translationCaveatsMatch(original, result.title + " " + result.snippet);
  try {
    let attempt = await callTranslationModel(env, group.title, group.snippet || "", false);
    if (attempt.paused) return { status: "pending", paused: true, reason: attempt.reason };
    if (!valid(attempt.translated)) {
      attempt = await callTranslationModel(env, group.title, group.snippet || "", true);
      if (attempt.paused) return { status: "pending", paused: true, reason: attempt.reason };
      if (!valid(attempt.translated)) {
        await env.DB.prepare("UPDATE news_groups SET title_id=title,snippet_id=snippet,translation_status='untranslated',translated_at=?,translation_attempts=translation_attempts+2 WHERE id=?")
          .bind(nowIso(), group.id).run();
        return { status: "untranslated", retried: true };
      }
      await env.DB.prepare("UPDATE news_groups SET title_id=?,snippet_id=?,translation_status='translated',translated_at=?,translation_attempts=translation_attempts+2 WHERE id=?")
        .bind(attempt.translated.title, attempt.translated.snippet, nowIso(), group.id).run();
      return { status: "translated", retried: true };
    }
    await env.DB.prepare("UPDATE news_groups SET title_id=?,snippet_id=?,translation_status='translated',translated_at=?,translation_attempts=translation_attempts+1 WHERE id=?")
      .bind(attempt.translated.title, attempt.translated.snippet, nowIso(), group.id).run();
    return { status: "translated", retried: false };
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", phase: "translate", group_id: group.id, message: String(error && error.message || error).slice(0, 300) }));
    return { status: "pending", paused: true, reason: String(error && error.message || error).slice(0, 200) };
  }
}
async function processTranslationBacklog(env, limit) {
  const size = Math.max(1, Math.min(20, Number(limit || TRANSLATION_BATCH_SIZE)));
  const query = await env.DB.prepare("SELECT id,title,snippet,translation_status FROM news_groups WHERE translation_status='pending' ORDER BY latest_published_at DESC,id DESC LIMIT ?").bind(size).all();
  const rows = query.results || [], results = [];
  for (const group of rows) {
    const result = await translateGroup(env, group);
    results.push({ id: group.id, status: result.status, retried: !!result.retried });
    if (result.paused) break;
  }
  return { selected: rows.length, processed: results.length, results };
}


function json(data, status) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function text(body, status) {
  return new Response(body, { status: status || 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}
function html(body) {
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
function nowIso() { return new Date().toISOString(); }
function wibDate(value, withDate) {
  if (!value) return "Belum ada";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "Belum ada";
  const opts = withDate
    ? { timeZone: "Asia/Jakarta", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }
    : { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false };
  return new Intl.DateTimeFormat("id-ID", opts).format(d).replace(/\./g, ":");
}
function xmlDecode(value) {
  return String(value || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function cleanSnippet(value, maxLength) {
  let s = xmlDecode(value).replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const max = maxLength || 280;
  if (s.length > max) s = s.slice(0, max - 1).trimEnd() + "…";
  return s;
}
function xmlTag(block, names) {
  for (const name of names) {
    const re = new RegExp("<" + name + "\\b[^>]*>([\\s\\S]*?)<\\/" + name + ">", "i");
    const m = block.match(re);
    if (m && m[1]) return xmlDecode(m[1]);
  }
  return "";
}
function xmlLink(block) {
  const matches = [...block.matchAll(/<link\b([^>]*)\/?>/gi)];
  for (const match of matches) {
    const attrs = match[1] || "";
    const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    const rel = attrs.match(/\brel\s*=\s*["']([^"']+)["']/i);
    if (href && (!rel || rel[1] === "alternate")) return xmlDecode(href[1].trim());
  }
  return xmlTag(block, ["link"]);
}
function parseFeed(xml) {
  if (!/<(?:rss|feed|rdf:RDF)\b/i.test(xml)) throw new Error("Respons bukan RSS/Atom/XML feed yang dikenali");
  let blocks = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map(m => m[1]);
  if (!blocks.length) blocks = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map(m => m[1]);
  return blocks.slice(0, 60).map(block => {
    const title = cleanSnippet(xmlTag(block, ["title"]), 250);
    const snippet = cleanSnippet(xmlTag(block, ["description", "summary", "subtitle"]), 280);
    const url = (xmlLink(block) || xmlTag(block, ["guid", "id"])).trim();
    const dateRaw = xmlTag(block, ["pubDate", "published", "updated", "dc:date"]);
    const parsed = Date.parse(dateRaw);
    return { title, snippet, url, publishedAt: Number.isFinite(parsed) ? new Date(parsed).toISOString() : null };
  }).filter(item => item.title && item.url && /^https?:\/\//i.test(item.url));
}
async function readLimited(response) {
  const length = Number(response.headers.get("content-length") || 0);
  if (length > MAX_FEED_BYTES) throw new Error("RSS terlalu besar untuk batas pemrosesan");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let result = "";
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > MAX_FEED_BYTES) { await reader.cancel(); throw new Error("RSS melewati batas ukuran 900 KB"); }
    result += decoder.decode(part.value, { stream: true });
  }
  result += decoder.decode();
  return result;
}
async function fetchFeed(url) {
  const started = Date.now();
  const response = await fetch(url, {
    headers: { "accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5", "user-agent": "BERITA/1.0 (+RSS reader)" },
    signal: AbortSignal.timeout(10000), redirect: "follow"
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const xml = await readLimited(response);
  const items = parseFeed(xml);
  return { items, status: response.status, duration: Date.now() - started };
}
function normalizeTitle(value) {
  return cleanSnippet(value, 260).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
const STOP_WORDS = new Set([
  "the","a","an","and","or","to","of","in","on","for","as","at","by","from","with","after","before","over","into",
  "is","are","was","were","be","been","has","have","had","will","would","could","may","might","it","its","this","that",
  "new","says","said","report","reports","update","live","latest","how","why","what","when","who","more","about",
  "dan","yang","di","ke","dari","ini","itu","pada","untuk","dengan","dalam","akan","telah","jadi","ada","oleh","world","news"
]);
function tokens(title) { return new Set(normalizeTitle(title).split(" ").filter(w => w.length > 2 && !STOP_WORDS.has(w))); }
function similarity(a, b) {
  const A = tokens(a), B = tokens(b);
  if (A.size < 2 || B.size < 2) return 0;
  let intersection = 0;
  for (const word of A) if (B.has(word)) intersection++;
  const minSize = Math.min(A.size, B.size);
  const jaccard = intersection / (A.size + B.size - intersection);
  const overlap = intersection / minSize;
  return intersection >= 3 && (overlap >= 0.72 || jaccard >= 0.48) ? Math.max(overlap, jaccard) : 0;
}
function classify(defaultCategory, title, snippet) {
  const s = (title + " " + snippet).toLowerCase();
  const geo = /\b(iran|tehran|israel|gaza|palestin|hamas|hezbollah|houthi|middle east|ukraine|russia|nato|missile|ceasefire|war|military|nuclear deal|sanction|diplom|pentagon|white house|trump|xi jinping|taiwan|conflict|airstrike|invasion)\b/i.test(s);
  const crypto = /\b(bitcoin|btc|ethereum|ether|crypto|cryptocurrency|blockchain|solana|memecoin|stablecoin|defi|token|altcoin|binance|coinbase|digital asset|web3)\b/i.test(s);
  const finance = /\b(stock|stocks|shares|market|markets|wall street|fed|federal reserve|interest rate|inflation|economy|economic|gdp|bond|bonds|treasury|forex|currency|dollar|oil price|central bank|earnings|recession|banking|finance|financial)\b/i.test(s);
  if (geo) return "geopolitik";
  if (crypto) return "kripto";
  if (finance) return "finansial";
  return CATEGORIES.includes(defaultCategory) ? defaultCategory : "finansial";
}
async function logSource(env, sourceId, status, httpStatus, itemCount, duration, errorMessage) {
  const stamp = nowIso();
  await env.DB.prepare("INSERT INTO rss_logs(source_id,checked_at,status,http_status,item_count,duration_ms,error_message) VALUES(?,?,?,?,?,?,?)")
    .bind(sourceId, stamp, status, httpStatus || null, itemCount || 0, duration || null, errorMessage ? String(errorMessage).slice(0, 500) : null).run();
  await env.DB.prepare("UPDATE rss_sources SET status=?,last_checked_at=?,last_http_status=?,last_error=? WHERE id=?")
    .bind(status, stamp, httpStatus || null, errorMessage ? String(errorMessage).slice(0, 500) : null, sourceId).run();
}
function findGroup(groups, category, title) {
  let best = null, bestScore = 0;
  for (const group of groups) {
    if (group.category !== category && Number(group.manual_category) !== 1) continue;
    const score = similarity(title, group.title);
    if (score > bestScore) { best = group; bestScore = score; }
  }
  return best;
}
async function ingestItem(env, source, item, groups) {
  const existing = await env.DB.prepare("SELECT id FROM news_items WHERE source_id=? AND url=?").bind(source.id, item.url).first();
  if (existing) return false;
  const category = classify(source.category, item.title, item.snippet);
  const match = findGroup(groups, category, item.title);
  const published = item.publishedAt || nowIso();
  const stored = nowIso();
  let groupId, finalCategory = category;
  if (match) {
    groupId = match.id;
    if (Number(match.manual_category) === 1) finalCategory = match.category;
    const sourceAlready = await env.DB.prepare("SELECT 1 AS found FROM news_items WHERE group_id=? AND source_id=? LIMIT 1").bind(groupId, source.id).first();
    await env.DB.prepare("UPDATE news_groups SET first_published_at=CASE WHEN first_published_at>? THEN ? ELSE first_published_at END, latest_published_at=CASE WHEN latest_published_at<? THEN ? ELSE latest_published_at END, updated_at=?, media_count=media_count+? WHERE id=?")
      .bind(published, published, published, published, stored, sourceAlready ? 0 : 1, groupId).run();
    if (match.first_published_at > published) match.first_published_at = published;
    if (match.latest_published_at < published) match.latest_published_at = published;
    if (!sourceAlready) match.media_count = Number(match.media_count) + 1;
  } else {
    const nativeLanguage = source.language === "id";
    const group = await env.DB.prepare("INSERT INTO news_groups(category,title,snippet,first_published_at,latest_published_at,media_count,manual_category,created_at,updated_at,title_id,snippet_id,translation_status) VALUES(?,?,?,?,?,1,0,?,?,?,?,?) RETURNING id")
      .bind(category, item.title, item.snippet, published, published, stored, stored, nativeLanguage ? item.title : "", nativeLanguage ? item.snippet : "", nativeLanguage ? "native" : "pending").first();
    groupId = group.id;
    groups.push({ id: groupId, category, title: item.title, snippet: item.snippet, title_id: nativeLanguage ? item.title : "", snippet_id: nativeLanguage ? item.snippet : "", translation_status: nativeLanguage ? "native" : "pending", first_published_at: published, latest_published_at: published, media_count: 1, manual_category: 0 });
  }
  await env.DB.prepare("INSERT INTO news_items(group_id,source_id,title,snippet,url,published_at,stored_at,category) VALUES(?,?,?,?,?,?,?,?)")
    .bind(groupId, source.id, item.title, item.snippet, item.url, published, stored, finalCategory).run();
  return true;
}
async function ingestSource(env, source, groups) {
  const start = Date.now();
  try {
    const result = await fetchFeed(source.feed_url);
    let added = 0;
    const cutoff = Date.now() - RETENTION_DAYS * 86400000;
    const items = result.items.filter(item => Date.parse(item.publishedAt) >= cutoff)
      .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, MAX_ITEMS_PER_FEED);
    for (const item of items) {
      try { if (await ingestItem(env, source, item, groups)) added++; }
      catch (error) { console.log(JSON.stringify({ level: "error", source: source.id, phase: "save-item", message: String(error) })); }
    }
    const stamp = nowIso();
    await env.DB.prepare("UPDATE rss_sources SET status='active',is_active=1,last_checked_at=?,last_success_at=?,last_http_status=?,last_error=NULL WHERE id=?")
      .bind(stamp, stamp, result.status, source.id).run();
    await logSource(env, source.id, "success", result.status, items.length, Date.now() - start, null);
    return { source: source.name, status: "success", fetched: items.length, added };
  } catch (error) {
    await logSource(env, source.id, "error", null, 0, Date.now() - start, error.message || error);
    await env.DB.prepare("UPDATE rss_sources SET is_active=0 WHERE id=?").bind(source.id).run();
    return { source: source.name, status: "error", error: String(error.message || error) };
  }
}
async function runIngestion(env) {
  const setting = await env.DB.prepare("SELECT value FROM app_settings WHERE key='cron_cursor'").first();
  const query = await env.DB.prepare("SELECT * FROM rss_sources WHERE is_active=1 ORDER BY sort_order,id").all();
  const sources = query.results || [];
  if (!sources.length) {
    const stamp = nowIso();
    await env.DB.prepare("INSERT OR REPLACE INTO app_settings(key,value,updated_at) VALUES('last_update_at',?,?)").bind(stamp, stamp).run();
    const translations = await processTranslationBacklog(env, TRANSLATION_BATCH_SIZE);
    return { processed: 0, results: [], translations };
  }
  const cursor = Math.max(0, Number(setting && setting.value || 0)) % sources.length;
  const batch = [];
  for (let i = 0; i < Math.min(3, sources.length); i++) batch.push(sources[(cursor + i) % sources.length]);
  const cutoff = new Date(Date.now() - 3 * 86400000).toISOString();
  const previous = await env.DB.prepare("SELECT id,category,title,snippet,first_published_at,latest_published_at,media_count,manual_category FROM news_groups WHERE latest_published_at>=? ORDER BY latest_published_at DESC LIMIT 350").bind(cutoff).all();
  const groups = previous.results || [];
  const results = [];
  for (const source of batch) results.push(await ingestSource(env, source, groups));
  const nextCursor = (cursor + batch.length) % sources.length;
  const stamp = nowIso();
  await env.DB.prepare("INSERT OR REPLACE INTO app_settings(key,value,updated_at) VALUES('cron_cursor',?,?)").bind(String(nextCursor), stamp).run();
  await env.DB.prepare("INSERT OR REPLACE INTO app_settings(key,value,updated_at) VALUES('last_update_at',?,?)").bind(stamp, stamp).run();
  await env.DB.prepare("DELETE FROM news_items WHERE published_at < ?").bind(new Date(Date.now() - RETENTION_DAYS * 86400000).toISOString()).run();
  await env.DB.prepare("DELETE FROM news_groups WHERE id NOT IN (SELECT DISTINCT group_id FROM news_items)").run();
  const translations = await processTranslationBacklog(env, TRANSLATION_BATCH_SIZE);
  return { processed: batch.length, results, translations };
}
async function secureCompare(a, b) {
  if (!a || !b) return false;
  const encoder = new TextEncoder();
  const da = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(a)));
  const db = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(b)));
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i] ^ db[i];
  return diff === 0;
}
async function adminAuthorized(request, env) { return secureCompare(request.headers.get("x-admin-key") || "", env.ADMIN_SECRET || ""); }
async function apiAuthorized(request, env) { return secureCompare(request.headers.get("x-api-key") || "", env.API_SECRET || ""); }
async function testFeedBatch(env, batchNo) {
  const batch = Math.max(0, Math.min(2, Number(batchNo) || 0));
  const rows = await env.DB.prepare("SELECT * FROM rss_sources ORDER BY sort_order,id LIMIT 3 OFFSET ?").bind(batch * 3).all();
  const results = [];
  for (const source of rows.results || []) {
    const started = Date.now();
    try {
      const result = await fetchFeed(source.feed_url);
      const stamp = nowIso();
      await env.DB.prepare("UPDATE rss_sources SET is_active=1,status='active',last_checked_at=?,last_success_at=?,last_http_status=?,last_error=NULL WHERE id=?")
        .bind(stamp, stamp, result.status, source.id).run();
      await logSource(env, source.id, "test_success", result.status, result.items.length, Date.now() - started, null);
      results.push({ name: source.name, category: source.category, ok: true, http_status: result.status, parsed_items: result.items.length });
    } catch (error) {
      await env.DB.prepare("UPDATE rss_sources SET is_active=0,status='error',last_checked_at=?,last_http_status=NULL,last_error=? WHERE id=?")
        .bind(nowIso(), String(error.message || error).slice(0, 500), source.id).run();
      await logSource(env, source.id, "test_error", null, 0, Date.now() - started, error.message || error);
      results.push({ name: source.name, category: source.category, ok: false, error: String(error.message || error) });
    }
  }
  return { batch, tested: results.length, results };
}
async function getNews(env, category, limit) {
  const args = [];
  let where = "";
  if (CATEGORIES.includes(category)) { where = "WHERE ng.category=?"; args.push(category); }
  args.push(limit);
  const result = await env.DB.prepare(
    "SELECT ng.id,ng.category,CASE WHEN ng.translation_status IN ('translated','native') AND ng.title_id<>'' THEN ng.title_id ELSE ng.title END AS title,CASE WHEN ng.translation_status IN ('translated','native') THEN ng.snippet_id ELSE ng.snippet END AS snippet,ng.title AS original_title,ng.snippet AS original_snippet,ng.translation_status,ng.first_published_at,ng.latest_published_at,ng.media_count,GROUP_CONCAT(DISTINCT rs.name) AS sources,GROUP_CONCAT(DISTINCT ni.url) AS links " +
    "FROM news_groups ng JOIN news_items ni ON ni.group_id=ng.id JOIN rss_sources rs ON rs.id=ni.source_id " +
    where + " GROUP BY ng.id ORDER BY ng.media_count DESC,ng.latest_published_at DESC LIMIT ?"
  ).bind(...args).all();
  return result.results || [];
}
async function plainSummary(request, env) {
  if (request.method !== "GET") return text("Metode tidak diizinkan", 405);
  if (!(await apiAuthorized(request, env))) return text("Unauthorized", 401);
  const url = new URL(request.url);
  const category = (url.searchParams.get("kategori") || "").toLowerCase();
  const hours = Math.max(1, Math.min(168, Number(url.searchParams.get("jam") || 12)));
  const limit = Math.max(1, Math.min(25, Number(url.searchParams.get("limit") || 5)));
  if (!CATEGORIES.includes(category)) return text("Kategori tidak valid. Gunakan kripto, finansial, atau geopolitik.", 400);
  const cutoff = new Date(Date.now() - hours * 3600000).toISOString();
  const rows = await env.DB.prepare(
    "SELECT ng.id,CASE WHEN ng.translation_status IN ('translated','native') AND ng.title_id<>'' THEN ng.title_id ELSE ng.title END AS title,CASE WHEN ng.translation_status IN ('translated','native') THEN ng.snippet_id ELSE ng.snippet END AS snippet,ng.translation_status,ng.latest_published_at,ng.media_count,GROUP_CONCAT(DISTINCT rs.name) AS sources " +
    "FROM news_groups ng JOIN news_items ni ON ni.group_id=ng.id JOIN rss_sources rs ON rs.id=ni.source_id " +
    "WHERE ng.category=? AND ng.latest_published_at>=? GROUP BY ng.id ORDER BY ng.media_count DESC,ng.latest_published_at DESC LIMIT ?"
  ).bind(category, cutoff, limit).all();
  const last = await env.DB.prepare("SELECT value FROM app_settings WHERE key='last_update_at'").first();
  const lines = ["Pembaruan terakhir: " + wibDate(last && last.value, true) + " WIB"];
  const items = rows.results || [];
  if (!items.length) return text(lines[0] + "\n\nTidak ada berita baru");
  items.forEach((item, index) => {
    lines.push("");
    lines.push((index + 1) + ". " + (item.translation_status === "untranslated" ? "[belum diterjemahkan] " : item.translation_status === "pending" ? "[menunggu terjemahan] " : "") + item.title);
    if (item.snippet) lines.push(item.snippet);
    lines.push("Sumber: " + (item.sources || "Tidak diketahui"));
    lines.push("Waktu: " + wibDate(item.latest_published_at, false) + " WIB");
    lines.push("Jumlah media: " + item.media_count);
  });
  return text(lines.join("\n"));
}
async function correctCategory(request, env) {
  if (request.method !== "POST") return json({ error: "Metode tidak diizinkan" }, 405);
  if (!(await adminAuthorized(request, env))) return json({ error: "Unauthorized" }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ error: "JSON tidak valid" }, 400); }
  const id = Number(body.group_id), category = String(body.category || "").toLowerCase();
  if (!Number.isInteger(id) || id <= 0 || !CATEGORIES.includes(category)) return json({ error: "group_id atau kategori tidak valid" }, 400);
  const group = await env.DB.prepare("SELECT id FROM news_groups WHERE id=?").bind(id).first();
  if (!group) return json({ error: "Berita tidak ditemukan" }, 404);
  await env.DB.prepare("UPDATE news_groups SET category=?,manual_category=1,updated_at=? WHERE id=?").bind(category, nowIso(), id).run();
  await env.DB.prepare("UPDATE news_items SET category=? WHERE group_id=?").bind(category, id).run();
  return json({ ok: true, group_id: id, category });
}
const PAGE = [
'<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#0b1020"><meta name="application-name" content="BERITA"><title>BERITA — Arsip Berita</title>',
'<style>',
':root{color-scheme:dark;--bg:#080d18;--panel:#111a2b;--panel2:#172238;--line:#27344b;--muted:#93a4bd;--text:#edf3fb;--accent:#81b5ff;--green:#62d6a4}',
'*{box-sizing:border-box}body{margin:0;background:radial-gradient(900px 450px at 10% -10%,#172744 0%,transparent 60%),var(--bg);color:var(--text);font:15px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;padding-bottom:calc(28px + env(safe-area-inset-bottom))}',
'.wrap{max-width:920px;margin:0 auto;padding:20px 16px 0}.top{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:9px 2px 18px}.brand{display:flex;align-items:center;gap:11px}.logo{width:42px;height:42px;border-radius:14px;background:linear-gradient(135deg,#8cbcff,#4267a7);display:grid;place-items:center;color:#071326;font-weight:900;letter-spacing:-1px}.brand h1{font-size:19px;letter-spacing:1.5px;margin:0}.brand p{margin:1px 0 0;color:var(--muted);font-size:12px}.status{text-align:right;color:var(--muted);font-size:11px}.status strong{display:block;color:var(--green);font-size:12px;font-weight:600}',
'.intro{background:linear-gradient(145deg,#15243b,#10192a);border:1px solid var(--line);border-radius:20px;padding:18px;margin-bottom:16px}.intro h2{font-size:17px;margin:0 0 4px}.intro p{margin:0;color:var(--muted);font-size:13px}.tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:15px 0 12px}.tab{border:1px solid var(--line);border-radius:13px;background:#0e1727;color:#b7c6da;padding:11px 5px;font-weight:650;font-size:13px}.tab.active{background:#203b60;border-color:#4e79b3;color:#fff}',
'.toolbar{display:flex;justify-content:space-between;align-items:center;gap:10px;margin:10px 1px 13px}.muted{color:var(--muted);font-size:12px}.btn{border:1px solid var(--line);border-radius:11px;background:#17243a;color:#dbe8fb;padding:9px 12px;font-size:12px;font-weight:650}.btn.primary{background:#24466e;border-color:#426f9f}.feedlist{display:grid;gap:11px}.card{background:linear-gradient(160deg,#121e31,#101827);border:1px solid var(--line);border-radius:17px;padding:15px;box-shadow:0 8px 25px #0002}.meta{display:flex;justify-content:space-between;gap:10px;align-items:center;color:var(--muted);font-size:11px;margin-bottom:8px}.pill{color:#9ec5ff;background:#1b3150;border-radius:999px;padding:4px 8px;font-weight:700;font-size:10px;letter-spacing:.4px}.card h3{font-size:16px;line-height:1.38;margin:0 0 8px;letter-spacing:-.2px}.snippet{color:#b7c5d8;font-size:13px;line-height:1.55;margin:0 0 12px}.sources{display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid #26354b;padding-top:10px;color:#a9bad0;font-size:11px}.media{white-space:nowrap;color:var(--green);font-weight:700}.open{color:var(--accent);text-decoration:none;font-size:12px;font-weight:650}.correction{margin-top:12px;border-top:1px dashed #33445e;padding-top:10px;display:none}.admin-on .correction{display:flex;align-items:center;gap:8px}.correction select{min-width:0;flex:1;background:#0b1321;border:1px solid var(--line);color:var(--text);border-radius:9px;padding:8px}.empty{border:1px dashed #34445d;border-radius:16px;padding:28px 16px;text-align:center;color:var(--muted)}',
'.translation-actions{min-height:20px;margin:-2px 0 8px}.original-toggle{border:1px solid #31445f;border-radius:8px;background:#101b2b;color:#9fc7ff;padding:4px 8px;font-size:10px;font-weight:650}.translation-state{color:#d9b77b;font-size:10px}.foot{color:#667892;text-align:center;font-size:11px;margin:22px 0 8px}.admin-panel{display:none;background:#111d30;border:1px solid #496487;border-radius:15px;padding:13px;margin:12px 0}.admin-on .admin-panel{display:block}.admin-panel button{margin:4px 4px 4px 0}.admin-result{white-space:pre-wrap;color:#a9bdd8;font-size:11px;margin-top:8px;max-height:180px;overflow:auto}.spinner{color:var(--muted);padding:24px;text-align:center}@media(min-width:700px){.wrap{padding-top:28px}.card{padding:19px}.card h3{font-size:17px}}',
'</style></head><body><main class="wrap"><header class="top"><div class="brand"><div class="logo">B</div><div><h1>BERITA</h1><p>Arsip berita pribadi · sumber terbuka</p></div></div><div class="status"><strong>● ONLINE</strong><span id="updated">Memuat pembaruan…</span></div></header>',
'<section class="intro"><h2>Berita penting, satu tempat.</h2><p>Arsip judul dan cuplikan pendek dari media pilihan. Berita serupa dikelompokkan dan dihitung jumlah medianya.</p></section>',
'<nav class="tabs" aria-label="Kategori"><button class="tab active" data-category="kripto">Kripto</button><button class="tab" data-category="finansial">Finansial</button><button class="tab" data-category="geopolitik">Geopolitik</button></nav>',
'<div class="toolbar"><span id="count" class="muted">Memuat berita…</span><div><button id="adminToggle" class="btn">Mode pemilik</button> <button id="refresh" class="btn">↻ Muat ulang</button></div></div>',
'<section id="adminPanel" class="admin-panel"><strong>Panel pemilik</strong><p class="muted">Kunci admin hanya disimpan sementara di halaman ini dan tidak ditulis ke database browser.</p><button id="test0" class="btn primary">Uji RSS 1–3</button><button id="test1" class="btn">Uji RSS 4–6</button><button id="test2" class="btn">Uji RSS 7–9</button><button id="runOnce" class="btn primary">Jalankan 1 batch</button><div id="adminResult" class="admin-result"></div></section>',
'<section id="feedlist" class="feedlist"><div class="spinner">Memuat arsip berita…</div></section><footer class="foot">Waktu ditampilkan dalam WIB · Cuplikan dibatasi · Artikel tetap di situs penerbit</footer></main>',
'<script>',
'let category="kripto";let adminKey="";let adminOn=false;const labels={kripto:"KRIPTO",finansial:"FINANSIAL",geopolitik:"GEOPOLITIK"};',
'function esc(v){return String(v||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}',
'function fmt(v){if(!v)return "Waktu belum tersedia";try{return new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date(v)).replace(/\\./g,":")+" WIB"}catch(e){return ""}}',
'function render(items){const root=document.getElementById("feedlist");document.getElementById("count").textContent=items.length+" kelompok berita";if(!items.length){root.innerHTML="<div class=\\\"empty\\\">Belum ada berita dalam kategori ini.<br>Arsip akan terisi setelah feed RSS lolos pengujian dan jadwal berjalan.</div>";return;}root.innerHTML=items.map(function(x){const sources=(x.sources||"").split(",").filter(Boolean);const link=(x.links||"").split(",")[0]||"#";const translated=x.translation_status==="translated";const original=x.translation_status==="untranslated";const pending=x.translation_status==="pending";const action=translated?"<button class=\\\"original-toggle\\\" data-original-toggle data-original-title=\\\""+esc(x.original_title||"")+"\\\" data-original-snippet=\\\""+esc(x.original_snippet||"")+"\\\">Lihat asli</button>":(original?"<span class=\\\"translation-state\\\">Belum diterjemahkan</span>":(pending?"<span class=\\\"translation-state\\\">Menunggu terjemahan</span>":""));return "<article class=\\\"card\\\"><div class=\\\"meta\\\"><span class=\\\"pill\\\">"+labels[x.category]+"</span><span>"+esc(fmt(x.latest_published_at))+"</span></div><h3 class=\\\"story-title\\\">"+esc(x.title)+"</h3><p class=\\\"snippet story-snippet\\\">"+esc(x.snippet)+"</p><div class=\\\"translation-actions\\\">"+action+"</div><div class=\\\"sources\\\"><span>"+esc(sources.join(" · "))+"</span><span class=\\\"media\\\">"+Number(x.media_count||sources.length)+" MEDIA</span></div><div style=\\\"margin-top:10px\\\"><a class=\\\"open\\\" href=\\\""+esc(link)+"\\\" target=\\\"_blank\\\" rel=\\\"noopener\\\">Buka berita asli ↗</a></div>"+(adminOn?"<div class=\\\"correction\\\"><span class=\\\"muted\\\">Koreksi kategori</span><select data-correct=\\\""+x.id+"\\\"><option value=\\\"kripto\\\" "+(x.category==="kripto"?"selected":"")+">Kripto</option><option value=\\\"finansial\\\" "+(x.category==="finansial"?"selected":"")+">Finansial</option><option value=\\\"geopolitik\\\" "+(x.category==="geopolitik"?"selected":"")+">Geopolitik</option></select></div>":"")+"</article>";}).join("");}',
'async function load(){const root=document.getElementById("feedlist");root.innerHTML="<div class=\\"spinner\\">Memuat arsip berita…</div>";try{const r=await fetch("/api/news?category="+encodeURIComponent(category)+"&limit=60",{cache:"no-store"});if(!r.ok)throw new Error("HTTP "+r.status);const data=await r.json();render(data.items||[]);document.getElementById("updated").textContent="Update "+(data.last_update_wib||"belum tersedia");}catch(e){root.innerHTML="<div class=\\"empty\\">Gagal memuat data: "+esc(e.message)+"</div>";}}',
'async function status(){try{const r=await fetch("/api/status",{cache:"no-store"});const d=await r.json();document.getElementById("updated").textContent="Update "+(d.last_update_wib||"belum tersedia");}catch(e){}}',
'document.querySelectorAll(".tab").forEach(function(b){b.addEventListener("click",function(){category=b.dataset.category;document.querySelectorAll(".tab").forEach(function(t){t.classList.toggle("active",t===b)});load();});});',
'document.getElementById("refresh").addEventListener("click",function(){load();status();});',
'document.getElementById("adminToggle").addEventListener("click",function(){if(!adminOn){const k=window.prompt("Masukkan kunci pemilik untuk koreksi kategori dan uji RSS:");if(!k)return;adminKey=k;adminOn=true;document.body.classList.add("admin-on");this.textContent="Keluar mode pemilik";load();}else{adminKey="";adminOn=false;document.body.classList.remove("admin-on");this.textContent="Mode pemilik";load();}});',
'document.getElementById("feedlist").addEventListener("click",function(e){const btn=e.target.closest("[data-original-toggle]");if(!btn)return;const card=btn.closest(".card");const title=card.querySelector(".story-title");const snippet=card.querySelector(".story-snippet");if(btn.dataset.state==="original"){title.textContent=btn.dataset.translatedTitle;snippet.textContent=btn.dataset.translatedSnippet;btn.dataset.state="translated";btn.textContent="Lihat asli";}else{btn.dataset.translatedTitle=title.textContent;btn.dataset.translatedSnippet=snippet.textContent;title.textContent=btn.dataset.originalTitle;snippet.textContent=btn.dataset.originalSnippet;btn.dataset.state="original";btn.textContent="Lihat terjemahan";}});',
'document.getElementById("feedlist").addEventListener("change",async function(e){const id=e.target.dataset.correct;if(!id)return;if(!adminKey){alert("Aktifkan mode pemilik terlebih dahulu.");return;}try{const r=await fetch("/admin/category",{method:"POST",headers:{"content-type":"application/json","x-admin-key":adminKey},body:JSON.stringify({group_id:Number(id),category:e.target.value})});const d=await r.json();if(!r.ok)throw new Error(d.error||"Gagal");alert("Kategori berhasil dikoreksi.");load();}catch(err){alert("Koreksi gagal: "+err.message);}});',
'async function testBatch(n){if(!adminKey){alert("Aktifkan mode pemilik terlebih dahulu.");return;}const out=document.getElementById("adminResult");out.textContent="Menguji feed…";try{const r=await fetch("/admin/test-feeds?batch="+n,{headers:{"x-admin-key":adminKey},cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"Gagal");out.textContent=JSON.stringify(d.results,null,2);}catch(e){out.textContent="Gagal: "+e.message;}}\nasync function runOnce(){if(!adminKey){alert("Aktifkan mode pemilik terlebih dahulu.");return;}const out=document.getElementById("adminResult");out.textContent="Menjalankan satu batch (maksimal tiga feed)…";try{const r=await fetch("/admin/run-once",{method:"POST",headers:{"x-admin-key":adminKey},cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"Gagal");out.textContent=JSON.stringify(d,null,2);}catch(e){out.textContent="Gagal: "+e.message;}}',
'document.getElementById("test0").addEventListener("click",function(){testBatch(0)});document.getElementById("test1").addEventListener("click",function(){testBatch(1)});document.getElementById("test2").addEventListener("click",function(){testBatch(2)});document.getElementById("runOnce").addEventListener("click",runOnce);',
'load();status();setInterval(function(){load();status()},60000);',
'</script></body></html>'
].join("");

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/" || url.pathname === "/index.html") return html(PAGE);
      if (url.pathname === "/api/ringkas") return plainSummary(request, env);
      if (url.pathname === "/api/status" && request.method === "GET") {
        const last = await env.DB.prepare("SELECT value FROM app_settings WHERE key='last_update_at'").first();
        const sources = await env.DB.prepare("SELECT id,name,category,status,is_active,last_checked_at,last_success_at,last_error,last_http_status FROM rss_sources ORDER BY sort_order").all();
        const counts = await env.DB.prepare("SELECT category,COUNT(*) AS total,COALESCE(SUM(media_count),0) AS media_sum FROM news_groups GROUP BY category").all();
        return json({ last_update_at: last ? last.value : null, last_update_wib: wibDate(last && last.value, true) + " WIB", sources: sources.results || [], counts: counts.results || [] });
      }
      if (url.pathname === "/api/news" && request.method === "GET") {
        const category = (url.searchParams.get("category") || "kripto").toLowerCase();
        if (!CATEGORIES.includes(category)) return json({ error: "Kategori tidak valid" }, 400);
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") || 60)));
        const last = await env.DB.prepare("SELECT value FROM app_settings WHERE key='last_update_at'").first();
        return json({ items: await getNews(env, category, limit), last_update_at: last ? last.value : null, last_update_wib: wibDate(last && last.value, true) + " WIB" });
      }
      if (url.pathname === "/admin/category") return await correctCategory(request, env);
      if (url.pathname === "/admin/test-feeds" && request.method === "GET") {
        if (!(await adminAuthorized(request, env))) return json({ error: "Unauthorized" }, 401);
        return json(await testFeedBatch(env, url.searchParams.get("batch")));
      }
      if (url.pathname === "/admin/run-once" && request.method === "POST") {
        if (!(await adminAuthorized(request, env))) return json({ error: "Unauthorized" }, 401);
        const result = await runIngestion(env);
        const counts = await env.DB.prepare("SELECT category,COUNT(*) AS groups_count,COALESCE(SUM(media_count),0) AS media_mentions FROM news_groups GROUP BY category ORDER BY category").all();
        return json({ result, counts: counts.results || [] });
      }
      if (url.pathname === "/admin/test-feeds") return json({ error: "Metode tidak diizinkan" }, 405);
      return text("Not Found", 404);
    } catch (error) {
      console.log(JSON.stringify({ level: "error", path: url.pathname, message: String(error && error.stack || error) }));
      return json({ error: "Terjadi kesalahan internal" }, 500);
    }
  },
  async scheduled(controller, env, ctx) { ctx.waitUntil(runIngestion(env)); }
};