/* ============================================================
   /api/photo — 장소명 기반 실제 사진 검색 (Kakao v2/search/image)
   GET /api/photo?q=영미네곰탕집+동송읍&cat=food

   · cat(food/cafe/stay/play/see)이 있으면 '외관' 맥락을 보강해 검색한다.
   · 언론사·뉴스 도메인, 명함·로고·배너·메뉴판·가격표 같은 엉뚱한 이미지는 거른다.
   ============================================================ */
'use strict';

var CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'Access-Control-Max-Age': '86400'
};

/* 언론사·뉴스 도메인 (링크·이미지 URL 공통) */
var NEWS_DOMAIN_RE = /(hankyung|mk\.co\.kr|chosun|joongang|donga|yna\.co\.kr|sedaily|edaily|fnnews|newsis|mt\.co\.kr|asiae|heraldcorp|khan\.co\.kr|hani\.co\.kr|seoul\.co\.kr|news1|news|press|ilbo|daily|sbs\.co\.kr|kbs\.co\.kr|mbc\.co\.kr|jtbc\.co\.kr|ytn\.co\.kr|etnews|zdnet|dt\.co\.kr|biz\.chosun)/i;
/* 언론사 표시 이름 */
var NEWS_NAME_RE = /경제신문|한국경제|매일경제|서울경제|머니투데이|파이낸셜|이데일리|아시아경제|헤럴드|조선일보|중앙일보|동아일보|한겨레|연합뉴스|뉴시스|뉴스1|신문|일보|뉴스|방송|데일리|투데이/;
/* 명함·로고·배너·메뉴판·가격표·지도 등 엉뚱한 이미지 */
var BAD_IMG_RE = /(logo|icon|favicon|sprite|banner|advert|sponsor|qrcode|qr_?code|business_?card|name_?card|myeongham|menu_?board|menu_?image|price_?table|staticmap|no_?image|placeholder|blank\.(gif|png)|spacer)/i;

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
  var h = s.indexOf('#');
  if (h >= 0) s = s.slice(0, h);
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

function acceptDoc(d) {
  if (!d) return false;
  var img = String(d.image_url || d.thumbnail_url || '');
  if (!/^https?:\/\//i.test(img)) return false;
  var sitename = String(d.display_sitename || '');
  var docurl = String(d.docurl || '');
  if (NEWS_DOMAIN_RE.test(docurl) || NEWS_DOMAIN_RE.test(img)) return false;
  if (NEWS_NAME_RE.test(sitename)) return false;
  if (BAD_IMG_RE.test(img)) return false;
  if (d.width && d.height) {
    if (d.width < 300 || d.height < 220) return false;
    var ar = d.width / d.height;
    if (ar > 2.6 || ar < 0.45) return false;
  }
  return true;
}

async function searchImages(query, key) {
  var url = 'https://dapi.kakao.com/v2/search/image?query=' + encodeURIComponent(query) + '&size=10&sort=accuracy';
  try {
    var r = await fetch(url, {
      method: 'GET',
      headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
    });
    var body = await r.json().catch(function() { return null; });
    if (!r.ok || !body || !Array.isArray(body.documents)) return null;
    return body.documents;
  } catch (e) { return null; }
}

module.exports = async function handler(req, res) {
  if (req && req.method === 'OPTIONS') {
    res.statusCode = 204;
    Object.keys(CORS).forEach(function(k) { res.setHeader(k, CORS[k]); });
    res.end('');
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
  var cat = String(qp.cat || '').trim().toLowerCase();
  /* 숙소는 카카오맵 공식(panel3) 사진만 사용 — 무관한 웹 풍경 사진이 붙지 않도록 이미지 검색을 거부한다 */
  if (cat === 'stay') {
    send(res, 200, { ok: false, reason: 'stay_official_only' }, 'public, max-age=0, s-maxage=600');
    return;
  }
  var CTX = { food: '음식점 외관', cafe: '카페 외관', stay: '호텔 숙소 외관', play: '가게 외관', see: '입구 풍경', event: '축제 현장' };
  var queries = [];
  if (CTX[cat]) queries.push(q + ' ' + CTX[cat]);
  else queries.push(q + ' 외관');
  if (queries.indexOf(q) < 0) queries.push(q);

  try {
    var pick = null;
    for (var qi = 0; qi < queries.length && !pick; qi++) {
      var docs = await searchImages(queries[qi], key);
      if (!docs) continue;
      var good = docs.filter(acceptDoc);
      if (good.length) pick = good[0];
    }
    if (!pick) {
      send(res, 200, { ok: false, reason: 'no_photo' }, 'public, max-age=0, s-maxage=600');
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
