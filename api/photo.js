/* ============================================================
   /api/photo — 장소명 기반 실제 사진 검색 (Kakao v2/search/image)
   GET /api/photo?q=영미네곰탕집+동송읍
   ============================================================ */
'use strict';

var CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'Access-Control-Max-Age': '86400'
};

function send(res, status, body, cache) {
  res.statusCode = status;
  Object.keys(CORS).forEach(function(k) { res.setHeader(k, CORS[k]); });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cache || 'no-store');
  res.end(JSON.stringify(body));
}

function parseQuery(urlStr) {
  var out = {};
  var s = String(urlStr || '');
  var i = s.indexOf('?');
  if (i < 0) return out;
  s = s.slice(i + 1);
  s.split('&').forEach(function(part) {
    if (!part) return;
    var eq = part.indexOf('=');
    var k = eq >= 0 ? part.slice(0, eq) : part;
    var v = eq >= 0 ? part.slice(eq + 1) : '';
    try {
      k = decodeURIComponent(k.replace(/\+/g, ' '));
      v = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch (e) {}
    if (!(k in out)) out[k] = v;
  });
  return out;
}

module.exports = async function handler(req, res) {
  if (req && req.method === 'OPTIONS') {
    res.statusCode = 204;
    Object.keys(CORS).forEach(function(k) { res.setHeader(k, CORS[k]); });
    res.end();
    return;
  }
  var key = (process.env.KAKAO_REST_API_KEY || '').trim();
  if (!key) {
    send(res, 503, { ok: false, reason: 'no_api_key' });
    return;
  }
  var qp = parseQuery(req && req.url);
  var q = String(qp.q || '').trim();
  if (!q) {
    send(res, 400, { ok: false, reason: 'missing_query' });
    return;
  }
  try {
    var url = 'https://dapi.kakao.com/v2/search/image?query=' + encodeURIComponent(q) + '&size=5&sort=accuracy';
    var r = await fetch(url, {
      method: 'GET',
      headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
    });
    var body = await r.json().catch(function() { return null; });
    if (!r.ok || !body || !Array.isArray(body.documents)) {
      send(res, 502, { ok: false, reason: 'upstream_error', status: r.status });
      return;
    }
    var docs = body.documents.filter(function(d) {
      var u = d && (d.image_url || d.thumbnail_url);
      if (!u || typeof u !== 'string') return false;
      if (u.indexOf('http://') !== 0 && u.indexOf('https://') !== 0) return false;
      /* 너무 작거나 아이콘/로고류 배제 */
      if (d.width && d.height && (d.width < 220 || d.height < 160)) return false;
      return true;
    });
    if (!docs.length) docs = body.documents;
    var pick = docs[0];
    if (!pick) {
      send(res, 200, { ok: false, reason: 'no_photo' }, 'public, max-age=0, s-maxage=3600');
      return;
    }
    /* https 우선, 카카오 썸네일 프록시(thumbnail_url)는 항상 https라 핫링크 차단이 거의 없음 */
    var img = (pick.image_url && pick.image_url.indexOf('https://') === 0) ? pick.image_url : (pick.thumbnail_url || pick.image_url);
    var thumb = pick.thumbnail_url || img;
    send(res, 200, {
      ok: true,
      url: thumb,
      imageUrl: img,
      source: pick.display_sitename || ''
    }, 'public, max-age=0, s-maxage=86400, stale-while-revalidate=86400');
  } catch (e) {
    send(res, 500, { ok: false, reason: 'server_error', message: String((e && e.message) || e) });
  }
};
