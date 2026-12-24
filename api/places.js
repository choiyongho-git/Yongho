/* ============================================================
   /api/places — 카카오 로컬 API 실시간 검색 프록시 (Vercel Serverless Function)

   GET /api/places?q=연희동&cat=all&mode=now|trip&radius=2000
   GET /api/places?lat=37.5665&lng=126.9780&radius=2000   (좌표 직접 지정)

   · 환경변수 KAKAO_REST_API_KEY 가 없으면 503 { ok:false, reason:"no_api_key" }
   · 응답 장소는 index.html 의 SPOTS 와 같은 필드로 정규화해서 돌려준다.
   · GitHub Pages 등 다른 출처에서 부를 수 있도록 CORS 헤더를 항상 붙인다.
   ============================================================ */
'use strict';

var KAKAO_BASE = 'https://dapi.kakao.com/v2/local/search/';
var VALID_CATS = ['all', 'cafe', 'food', 'play', 'see', 'event', 'stay', 'cinema', 'walk', 'solo'];
var STAY = { food: 60, cafe: 45, play: 50, see: 40, event: 60, stay: 120, cinema: 120, walk: 40, solo: 60 };
var CAT_ORDER = { stay: 0, food: 1, cafe: 2, play: 3, see: 4, event: 5, cinema: 6, walk: 7, solo: 8 };
var STAY_TIERS = {
  all: { label: '전체', words: ['호텔', '모텔', '펜션', '게스트하우스', '리조트'] },
  budget: { label: '가성비', words: ['게스트하우스', '모텔', '호스텔', '여관'] },
  mid: { label: '적당히', words: ['펜션', '부티크 호텔', '비즈니스호텔', '감성숙소', '호텔'] },
  premium: { label: '프리미엄', words: ['호텔', '리조트', '풀빌라', '특급호텔', '4성급 호텔', '5성급 호텔'] }
};
/* 프리미엄: 3성급 이상(3·4·5성급·특급호텔·리조트·풀빌라). 모텔·여관·게스트하우스·호스텔·민박·1~2성급 제외 */
function isPremiumStay(p) {
  var text = (p && (p.name || p.place_name || '')) + ' ' + (p && (p.category_name || ''));
  var tags = Array.isArray(p && p.stayTags) ? p.stayTags.join(' ') : '';
  if (/풀빌라/.test(text)) return true;
  if (/모텔|여관|여인숙|게스트하우스|게스트 ?하우스|호스텔|유스호스텔|민박|고시원|원룸|모텔텔/.test(text)) return false;
  var grade = p && (p.hotelGrade !== null && p.hotelGrade !== undefined ? Number(p.hotelGrade) : NaN);
  if (isFinite(grade) && grade > 0) return grade >= 3;
  if (/리조트|특급|콘도/.test(text)) return true;
  if (/리조트|특급|럭셔리호텔/.test(tags)) return true;
  return false;
}
var STAY_RE = /숙박|호텔|모텔|펜션|리조트|게스트하우스|게스트 ?하우스|호스텔|풀빌라|민박|콘도|글램핑|캠핑장|스테이|풀리조트/;

/* ---------- 숙소 종류·가격대 분류 ----------
   kind: hotel(호텔·리조트) / motel(모텔·부티크) / pension(펜션·게하)
   tier: all(전체) / budget(가성비) / mid(적당히) / premium(3성급+ 호텔·리조트·풀빌라) */
function stayTextOf(p) {
  return String((p && p.name) || '') + ' ' + String((p && p.category_name) || '') + ' ' +
    (Array.isArray(p && p.stayTags) ? p.stayTags.join(' ') : '');
}
function stayKindOf(p) {
  var cn = String((p && p.category_name) || '');
  var nm = String((p && p.name) || '');
  var tags = Array.isArray(p && p.stayTags) ? p.stayTags.join(' ') : '';
  if (/여관|모텔/.test(cn)) return 'motel';
  if (/호텔|리조트|콘도/.test(cn)) return 'hotel';
  if (/펜션|게스트|호스텔|민박/.test(cn)) return 'pension';
  if (/펜션|게스트 ?하우스|게스트하우스|호스텔|민박|풀빌라|글램핑|독채|스테이|캠핑/.test(nm)) return 'pension';
  if (/모텔|여관|여인숙/.test(nm)) return 'motel';
  if (/호텔|리조트|콘도/.test(nm)) return 'hotel';
  if (/펜션|게스트|호스텔|민박|풀빌라|글램핑|스테이|감성숙소/.test(tags)) return 'pension';
  if (/모텔|여관/.test(tags)) return 'motel';
  return 'motel';
}
function isBoutiqueStay(p) {
  return /부티크|감성숙소|디자인호텔/.test(stayTextOf(p));
}
/* 4·5성급·특급호텔·럭셔리 브랜드는 '적당히' 이하에서 제외하고 프리미엄으로만 */
var STAY_LUXURY_RE = /롯데호텔|그랜드롯데|신라호텔|호텔신라|조선호텔|포시즌스|포시즌|메리어트|웨스틴|쉐라톤|힐튼|하얏트|인터컨티넨탈|콘래드|소피텔|노보텔|르메르디앙|르네상스|시그니엘|반얀트리|아난티|워커힐|더플라자|임피리얼팰리스|오크우드|켄싱턴|코트야드|알로프트|목시|풀만|페어몬트|드림타워/;
function stayGradeOf(p) {
  var g = p && p.hotelGrade;
  if (g === null || g === undefined || g === '') return NaN;
  return Number(g);
}
function stayPremiumLikely(p) {
  if (!p) return false;
  var kind = p.stayKind || stayKindOf(p);
  if (kind === 'hotel') return true;
  return /풀빌라|리조트|콘도|특급/.test(stayTextOf(p));
}
/* 가격대 3등급은 서로 배제된다(어느 숙소든 딱 하나의 등급).
   · premium : 3·4·5성급 또는 리조트·풀빌라·특급/럭셔리 브랜드
   · budget  : 모텔·여관·게스트하우스·호스텔·민박·쉐어하우스·1~2성급 (부티크·감성숙소 제외)
   · mid     : 그 밖의 일반/부티크/비즈니스 호텔·펜션·감성숙소·레지던스 */
var STAY_BUDGET_TEXT_RE = /모텔|여관|여인숙|게스트 ?하우스|게스트하우스|호스텔|유스호스텔|민박|쉐어하우스|고시원/;
var STAY_BOUTIQUE_RE = /부티크|감성숙소|디자인호텔/;
var STAY_PREMIUM_TEXT_RE = /풀빌라|리조트|콘도|특급/;
function stayTierOf(p) {
  if (!p) return 'mid';
  var txt = stayTextOf(p);
  var cn = String(p.category_name || '');
  var nm = String(p.name || '');
  var grade = stayGradeOf(p);
  /* 프리미엄: 3성급 이상 또는 리조트·풀빌라·특급/럭셔리 브랜드 */
  if (isFinite(grade) && grade >= 3) return 'premium';
  if (STAY_LUXURY_RE.test(txt) || STAY_PREMIUM_TEXT_RE.test(txt)) return 'premium';
  /* 1~2성급은 가성비 */
  if (isFinite(grade) && grade >= 1 && grade <= 2) return 'budget';
  /* 부티크·감성숙소는 적당히 (모텔 건물을 고친 부티크 호텔 포함) */
  if (STAY_BOUTIQUE_RE.test(txt)) return 'mid';
  /* 모텔·여관·게하·호스텔·민박은 가성비 */
  if (STAY_BUDGET_TEXT_RE.test(cn) || STAY_BUDGET_TEXT_RE.test(nm)) return 'budget';
  /* 일반 호텔·펜션·레지던스·기타 숙박은 적당히 */
  return 'mid';
}
function stayMatchesTier(p, tier) {
  if (!p) return false;
  if (tier === 'all') return true;
  return stayTierOf(p) === tier;
}

var CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'Access-Control-Max-Age': '86400'
};
/* 정상(ok:true·장소 있음) 200 응답에만 붙는 짧은 엣지 캐시 — 오류·빈 응답은 no-store */
var OK_CACHE_HEADER = 'public, max-age=0, s-maxage=180, stale-while-revalidate=600';

/* ---------- 응답/요청 유틸 ---------- */
function send(res, status, body, cache) {
  res.statusCode = status;
  Object.keys(CORS).forEach(function(k) { res.setHeader(k, CORS[k]); });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cache || 'no-store');
  res.end(JSON.stringify(body));
}
function writeJsonRaw(res, status, raw, cache) {
  res.statusCode = status;
  Object.keys(CORS).forEach(function(k) { res.setHeader(k, CORS[k]); });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cache || 'no-store');
  res.end(raw);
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
    } catch (e) { /* keep raw */ }
    if (!(k in out)) out[k] = v;
  });
  return out;
}

function buildQuery(params) {
  var parts = [];
  Object.keys(params).forEach(function(k) {
    var v = params[k];
    if (v === undefined || v === null || v === '') return;
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
  });
  return parts.join('&');
}

function withTimeout(promise, ms) {
  return new Promise(function(resolve, reject) {
    var done = false;
    var t = setTimeout(function() {
      if (done) return;
      done = true;
      reject(new Error('timeout'));
    }, ms);
    Promise.resolve(promise).then(function(v) {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve(v);
    }, function(e) {
      if (done) return;
      done = true;
      clearTimeout(t);
      reject(e);
    });
  });
}
/* 동시 실행 수를 제한해 한 호스트로의 TLS 연결 폭주를 막는다(연결 재사용으로 콜드 스타트 응답 단축).
   반환 형태는 Promise.allSettled 와 같은 [{status:'fulfilled'|'rejected', value|reason}] */
async function mapWithLimit(items, limit, fn) {
  var results = new Array(items.length);
  var next = 0;
  async function worker() {
    while (true) {
      var i = next++;
      if (i >= items.length) return;
      try { results[i] = { status: 'fulfilled', value: await fn(items[i], i) }; }
      catch (e) { results[i] = { status: 'rejected', reason: e }; }
    }
  }
  var workers = [];
  var n = Math.min(limit || 1, items.length);
  for (var w = 0; w < n; w++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

/* 카카오 로컬 응답 짧은 메모리 캐시(성공 응답만 · 동일 요청 동시 실행 병합)
   같은 요청 안/연속 요청에서 같은 주소·카테고리·키워드 조회가 두 번 나가지 않게 한다. */
var KAKAO_MEM_TTL = 10 * 60 * 1000;
var KAKAO_MEM_MAX = 400;
var KAKAO_MEM = {};
var KAKAO_MEM_INFLIGHT = {};
async function kakao(endpoint, params, key, ms) {
  var qs = buildQuery(params);
  var ck = endpoint + '?' + qs;
  var hit = KAKAO_MEM[ck];
  if (hit && (Date.now() - hit.t) < KAKAO_MEM_TTL) return hit.r;
  var flight = KAKAO_MEM_INFLIGHT[ck];
  if (!flight) {
    flight = (async function() {
      var url = KAKAO_BASE + endpoint + '.json?' + qs;
      var r = await withTimeout(fetch(url, {
        method: 'GET',
        headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
      }), ms || 5000);
      var body = null;
      try { body = await r.json(); } catch (e) { body = null; }
      return { status: r.status, ok: !!r.ok, body: body };
    })();
    KAKAO_MEM_INFLIGHT[ck] = flight;
    flight.then(function(res) {
      delete KAKAO_MEM_INFLIGHT[ck];
      if (res && res.ok && res.body) {
        var keys = Object.keys(KAKAO_MEM);
        if (keys.length >= KAKAO_MEM_MAX) delete KAKAO_MEM[keys[0]];
        KAKAO_MEM[ck] = { t: Date.now(), r: res };
      }
    }, function() { delete KAKAO_MEM_INFLIGHT[ck]; });
  }
  return await flight;
}

function docList(r) {
  if (!r || !r.body || !Array.isArray(r.body.documents)) return [];
  return r.body.documents;
}

/* ---------- 1) 지역명 → 중심 좌표 ----------
   원칙: 가게 상호보다 행정지명(읍·면·리·동)을 우선하고,
   같은 이름의 행정구역이 여러 도에 있으면 실제 생활권(주변 음식점·카페가 많은 곳)을 고른다. */
var RESOLVE_ADMIN_SUFFIX_RE = /(동|읍|면|리|가|시|군|구)$/;
function addrCenterFromDoc(doc) {
  if (!doc) return null;
  var x = parseFloat(doc.x), y = parseFloat(doc.y);
  if (!isFinite(x) || !isFinite(y)) return null;
  var addr = doc.address_name || doc.road_address_name || '';
  var a = doc.address || {};
  var regKey = [a.region_1depth_name, a.region_2depth_name, a.region_3depth_name, a.region_4depth_name].filter(Boolean).join(' ');
  return {
    lat: y, lng: x,
    addr: addr,
    matched: addr,
    region1: a.region_1depth_name || '',
    region2: a.region_2depth_name || '',
    region3: a.region_3depth_name || a.region_4depth_name || '',
    _rkey: regKey || addr || (y.toFixed(3) + ',' + x.toFixed(3))
  };
}
/* 동명 지역 후보 중 실제 생활권(주변 음식점·카페 밀도가 높은 곳)을 고른다.
   예: '내대리'는 충남 부여군과 강원 철원군에 둘 다 있어 밀도로 판별한다. */
async function pickLivingAreaCandidate(cands, key) {
  if (!cands.length) return null;
  if (cands.length === 1) return cands[0];
  var scored = await Promise.all(cands.map(function(c) {
    return Promise.all([
      kakao('category', { category_group_code: 'FD6', x: c.lng, y: c.lat, radius: 2500, size: 1 }, key, 3000),
      kakao('category', { category_group_code: 'CE7', x: c.lng, y: c.lat, radius: 2500, size: 1 }, key, 3000)
    ]).then(function(rs) {
      var total = 0, ok = false;
      rs.forEach(function(r) {
        if (r && r.ok && r.body && r.body.meta && isFinite(+r.body.meta.total_count)) { total += +r.body.meta.total_count; ok = true; }
      });
      return { c: c, n: ok ? total : -1 };
    }, function() { return { c: c, n: -1 }; });
  }));
  var best = scored[0];
  for (var i = 1; i < scored.length; i++) {
    if (scored[i].n > best.n) best = scored[i];
  }
  return best.c;
}
async function keywordCenterOf(q, key) {
  try {
    var k = await kakao('keyword', { query: q, size: 10 }, key);
    if (k.status === 401 || k.status === 403) return { error: 'invalid_api_key', status: k.status };
    var kd = docList(k);
    if (kd.length) {
      var pick = null;
      for (var i = 0; i < kd.length; i++) {
        var hay = (kd[i].place_name || '') + ' ' + (kd[i].address_name || '') + ' ' + (kd[i].road_address_name || '');
        if (hay.indexOf(q) >= 0) { pick = kd[i]; break; }
      }
      if (!pick) pick = kd[0];
      var x2 = parseFloat(pick.x), y2 = parseFloat(pick.y);
      if (isFinite(x2) && isFinite(y2)) {
        return {
          lat: y2, lng: x2,
          addr: pick.road_address_name || pick.address_name || q,
          matched: pick.place_name || q,
          category_name: pick.category_name || '',
          place_name: pick.place_name || ''
        };
      }
    }
  } catch (e) { /* no center */ }
  return null;
}
/* 키워드 추천 중심이 동네·역 같은 지명이 아니라 가게 상호인지 (예: '김화' → 김화칼국수 대전점) */
function isShopLikeCenter(c) {
  if (!c) return false;
  var cn = String(c.category_name || '');
  var nm = String(c.place_name || c.matched || '');
  if (/(음식점|카페|주점|술집|소매|숙박|호텔|모텔|미용|약국|의원|병원|부동산|학원|편의점|마트|주차장|세탁|제과)/.test(cn)) return true;
  if (/(식당|칼국수|막국수|국밥|고기|치킨|카페|커피|호프|포차|분식|빵집|베이커리|마트|약국|의원|학원|부동산|미용실|노래방|PC방)/.test(nm) && !/(역|터미널|시장|거리|공원|광장|마을)$/.test(nm)) return true;
  return false;
}
/* ---------- 1-b) 행정구역 중심 → 실제 상권(밀집) 중심 보정 ----------
   주소 검색 중심은 행정구역 경계의 기하학적 중심이라 읍·면·리에서 실제 가게가 몰린
   도로(상권)와 수 km 어긋날 수 있다. 같은 지역명으로 검색된 실제 음식점·카페 좌표들의
   최밀집 지점(가중 밀도 피크 + 주변 가중 평균)을 상권 중심으로 잡는다. (전 지역 공통) */
function _stripTags(s) { return String(s || '').replace(/<[^>]*>/g, '').trim(); }
function areaTokenOf(qs) {
  var toks = String(qs || '').trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return '';
  var last = toks[toks.length - 1];
  return last.replace(/\s+/g, '');
}
function areaMatchText(name, addr, tok) {
  if (!tok) return false;
  var hay = (String(name || '') + ' ' + String(addr || '')).replace(/\s+/g, '');
  return hay.indexOf(tok) >= 0;
}
function densityWeightOf(doc) {
  var code = String((doc && doc.category_group_code) || '');
  var cn = String((doc && doc.category_name) || '');
  if (code === 'FD6' || /음식점/.test(cn)) return 2.0;
  if (code === 'CE7' || /카페/.test(cn)) return 1.6;
  if (code === 'AD5' || /숙박/.test(cn)) return 0.6;
  return 1.0;
}
function clusterCenterOf(docs, tok) {
  var pts = [];
  docs.forEach(function(d) {
    var la = parseFloat(d.y), ln = parseFloat(d.x);
    if (!isFinite(la) || !isFinite(ln)) return;
    var addr = (d.address_name || d.road_address_name || '');
    var nm = d.place_name || '';
    var w = densityWeightOf(d);
    if (areaMatchText(nm, addr, tok)) w += 0.6;
    pts.push({ lat: la, lng: ln, w: w });
  });
  if (pts.length < 4) return null;
  var best = null, bestScore = 0;
  for (var i = 0; i < pts.length; i++) {
    var sc = 0;
    for (var j = 0; j < pts.length; j++) {
      var dd = haversine(pts[i], pts[j]);
      if (dd <= 300) sc += pts[j].w * (1 - dd / 500);
    }
    if (sc > bestScore) { bestScore = sc; best = pts[i]; }
  }
  if (!best || bestScore < 5) return null;
  var sw = 0, slat = 0, slng = 0, members = 0;
  for (var k = 0; k < pts.length; k++) {
    var d2 = haversine(best, pts[k]);
    if (d2 <= 350) {
      var ww = pts[k].w / (1 + d2 / 150);
      sw += ww; slat += pts[k].lat * ww; slng += pts[k].lng * ww; members++;
    }
  }
  if (!members || sw <= 0) return null;
  return { lat: slat / sw, lng: slng / sw, members: members, density: bestScore };
}
async function refineCommercialCenter(base, qs, key, preKwPromise) {
  if (!base || !isFinite(base.lat) || !isFinite(base.lng)) return base;
  var tok = areaTokenOf(qs);
  if (!tok) return base;
  try {
    var qlist = [qs, qs + ' 맛집', qs + ' 식당', qs + ' 카페', qs + ' 치킨', qs + ' 피자'];
    /* 읍·면·리는 키워드만으로 5곳을 못 채우는 경우가 대부분이라
       보완용 카테고리 조회(반경 6km)를 처음부터 함께 병렬로 보낸다. */
    var isVillageTok = /(리|읍|면)$/.test(tok);
    var catSpecs = [['FD6', 1], ['FD6', 2], ['FD6', 3], ['CE7', 1], ['CE7', 2]];
    var kwPromise = preKwPromise || Promise.all(qlist.map(function(kw) {
      return kakao('keyword', { query: kw, size: 15, page: 1, sort: 'accuracy' }, key, 3000)
        .then(function(r) { return r; }, function() { return null; });
    }));
    var catPromises = isVillageTok ? catSpecs.map(function(p) {
      return kakao('category', { category_group_code: p[0], x: base.lng, y: base.lat, radius: 6000, size: 15, page: p[1], sort: 'distance' }, key, 3000)
        .then(function(r) { return r; }, function() { return null; });
    }) : null;
    var rs = await kwPromise;
    var crs = catPromises ? await Promise.all(catPromises) : null;
    var docs = [], seen = {};
    rs.forEach(function(r) {
      if (r && (r.status === 401 || r.status === 403)) return;
      docList(r).forEach(function(d) {
        if (!d || !d.id || seen[d.id]) return;
        var la = parseFloat(d.y), ln = parseFloat(d.x);
        if (!isFinite(la) || !isFinite(ln)) return;
        var addr = String(d.address_name || '') + ' ' + String(d.road_address_name || '');
        if (!areaMatchText(d.place_name || '', addr, tok)) return;
        if (haversine(base, { lat: la, lng: ln }) > 15000) return; /* 동명 타지역 제외 */
        seen[d.id] = 1; docs.push(d);
      });
    });
    if (docs.length < 5) {
      /* 키워드만으로 부족하면 원래 중심 반경 6km의 실제 음식점·카페 중 주소 일치분을 보완 */
      if (!crs) {
        crs = await Promise.all(catSpecs.map(function(p) {
          return kakao('category', { category_group_code: p[0], x: base.lng, y: base.lat, radius: 6000, size: 15, page: p[1], sort: 'distance' }, key, 3000)
            .then(function(r) { return r; }, function() { return null; });
        }));
      }
      crs.forEach(function(r) {
        docList(r).forEach(function(d) {
          if (!d || !d.id || seen[d.id]) return;
          var addr = String(d.address_name || '') + ' ' + String(d.road_address_name || '');
          if (!areaMatchText(d.place_name || '', addr, tok)) return;
          var la = parseFloat(d.y), ln = parseFloat(d.x);
          if (!isFinite(la) || !isFinite(ln)) return;
          seen[d.id] = 1; docs.push(d);
        });
      });
    }
    var ctr = clusterCenterOf(docs, tok);
    if (!ctr) return base;
    var shift = haversine(base, ctr);
    var isVillage = /(리|읍|면)$/.test(tok);
    if (!isVillage && shift > 5000) return base;
    if (shift > 12000) return base;
    return {
      lat: Math.round(ctr.lat * 1e7) / 1e7,
      lng: Math.round(ctr.lng * 1e7) / 1e7,
      addr: base.addr || '', matched: base.matched || qs,
      region1: base.region1 || '', region2: base.region2 || '', region3: base.region3 || '',
      commercialRefined: true, commercialShiftM: Math.round(shift), commercialSamples: docs.length
    };
  } catch (e) { return base; }
}

async function resolveCenter(q, key) {
  var qs = String(q || '').trim();
  if (!qs) return null;
  /* 상권 중심 보정용 키워드 검색과 키워드 중심 조회는 주소 검색 결과를 기다릴 필요가 없어
     주소 검색과 동시에 시작한다(콜드 스타트에서 순차 대기 단계를 줄인다) */
  var preKwPromise = Promise.all([qs, qs + ' 맛집', qs + ' 식당', qs + ' 카페', qs + ' 치킨', qs + ' 피자'].map(function(kw) {
    return kakao('keyword', { query: kw, size: 15, page: 1, sort: 'accuracy' }, key, 3000)
      .then(function(r) { return r; }, function() { return null; });
  }));
  var preKwCenterPromise = keywordCenterOf(qs, key);
  var sq = qs.replace(/\s+/g, '');
  var variants = [qs];
  /* '내대'처럼 행정 접미사가 없는 짧은 이름은 '리·읍·면·동'을 붙여 행정지명으로 먼저 찾아본다
     (가게 이름 '내대막국수'보다 행정리 '내대리'를 우선하기 위함) */
  if (!RESOLVE_ADMIN_SUFFIX_RE.test(sq) && /^[가-힣]{2,4}$/.test(sq)) {
    ['리', '읍', '면', '동'].forEach(function(suf) {
      if (variants.indexOf(sq + suf) < 0) variants.push(sq + suf);
    });
  }
  /* 1-a) 주소 검색: '연희동', '정자동', '속초' 같은 행정구역명에 정확 */
  try {
    var addrResults = await Promise.all(variants.map(function(v) {
      return kakao('address', { query: v, size: 15 }, key, 4000).then(function(r) { return { v: v, r: r }; }, function() { return { v: v, r: null }; });
    }));
    var authErr = null;
    var exactCands = [], variantCands = [], candSeen = {};
    addrResults.forEach(function(x) {
      var r = x.r;
      if (r && (r.status === 401 || r.status === 403)) { authErr = r.status; return; }
      docList(r).forEach(function(d) {
        var c = addrCenterFromDoc(d);
        if (!c) return;
        if (candSeen[c._rkey]) return;
        candSeen[c._rkey] = 1;
        if (x.v === qs) exactCands.push(c); else variantCands.push(c);
      });
    });
    if (authErr && !exactCands.length && !variantCands.length) return { error: 'invalid_api_key', status: authErr };
    if (exactCands.length) {
      var picked = await pickLivingAreaCandidate(exactCands.slice(0, 5), key);
      if (picked) { delete picked._rkey; return await refineCommercialCenter(picked, qs, key, preKwPromise); }
    }
    if (variantCands.length) {
      /* 접미사를 붙여 찾은 행정지명 후보와 키워드 검색 결과(동네 이름·역·가게)를
         생활권 밀도로 비교한다. '신촌'(서울)이 '신촌리'(시골)로 튀지 않게 하기 위함. */
      var kwC = await preKwCenterPromise;
      if (kwC && kwC.error === 'invalid_api_key') return kwC;
      var pool = variantCands.slice(0, 4).slice();
      /* 키워드 결과가 가게 상호(예: 김화칼국수)면 행정지명 후보를 우선한다 */
      if (kwC && !isShopLikeCenter(kwC)) pool.push(kwC);
      var picked2 = await pickLivingAreaCandidate(pool, key);
      if (picked2) { delete picked2._rkey; return await refineCommercialCenter(picked2, qs, key, preKwPromise); }
    }
  } catch (e) { /* fall through to keyword */ }

  /* 1-b) 키워드 검색 폴백: '홍대', '성수' 처럼 행정동명이 아닌 동네 이름 */
  var kwCenter = await preKwCenterPromise;
  if (kwCenter && !kwCenter.error && !isShopLikeCenter(kwCenter)) {
    return await refineCommercialCenter(kwCenter, qs, key, preKwPromise);
  }
  return kwCenter;
}

/* ---------- 2) 업종 분류 · 정규화 ---------- */
var BAR_RE = /술집|호프|맥주|와인바|와인 ?바|칵테일|이자카야|주점|펍|pub|bar\b/i;
var CAFE_RE = /카페|커피|베이커리|제과|디저트|빙수|아이스크림|찻집|전통차|다방|케이크/;
var FOOD_RE = /음식점|한식|중식|일식|양식|분식|국밥|설렁탕|곰탕|해물|해산물|횟집|고기|구이|치킨|피자|파스타|레스토랑|뷔페|죽|떡볶이|돈까스|초밥|라멘|국수|냉면|족발|보쌈|감자탕|찌개|백반/;
var SEE_RE = /문화시설|박물관|미술관|전시|갤러리|도서관|공연장|극장|과학관|관광|명소|공원|해변|해수욕장|유적|사찰|전망대|폭포|생태|수목원|정원/;
var PLAY_RE = /테마파크|유원지|놀이공원|이색|체험|공방|원데이|원데이클래스|향수|도자기|터프팅|베이킹|레저|스포츠|캠핑|수상|스키|골프|랜드|방탈출|보드게임|보드카페|방탈출카페|애견카페|독서카페|클라이밍|볼더링|볼링|당구|포켓볼|사격|양궁|스크린야구|스크린골프|오락실|아케이드|PC방|피씨방|VR|만화카페|만화방|동물카페|고양이카페|강아지카페|노래방|코인노래방|스케이트|카트|탁구|낚시|스파|찜질|LP바|재즈바|시장|마켓/;
var SHOP_RE = /소품 ?샵|소품 ?가게|편집숍|편집샵|빈티지|구제|레코드 ?샵|레코드 ?숍|LP ?샵|음반|문구|팬시|플리 ?마켓|아트 ?샵|디자인 ?숍/;
var SKIP_RE = /부동산|중개|병원|의원|약국|주차|주유|충전소|은행|ATM|학교|대학교|학원|어린이집|유치원|편의점|마트|백화점|숙박|호텔|모텔|펜션|리조트|공공기관|주민센터|우체국|경찰|소방|세탁|미용|이발|네일|사진관|통신|휴대폰|보험|증권|정비|카센터|세차|택배|우편|화장실/;

/* 20~30대 타겟: 관공서·복지·문화원·종교·유적·주거·주차·홍보관 같은 '노잼' 공공시설은 추천에서 완전히 제외 */
var YOUTH_DROP_RE = /문화원|소통관|홍보관|지원센터|주민센터|행정복지센터|자치센터|커뮤니티센터|청소년센터|청소년수련관|청소년문화의집|청소년회관|청소년상담|어린이회관|어린이도서관|유아|키즈카페|키즈|복지관|사회복지|복지센터|노인|경로당|경로식당|평생학습|여성회관|시민회관|구민회관|군민회관|보훈회관|장애인|수련원|연수원|어린이|유치원|초등|중학교|고등학교|교육원|기념관|사적|유적|비석|전적비|동상|향교|서원|종교|교회|성당|사찰|주차장|아파트|오피스텔|부동산|정책관|안보관|교육관|문화관|체험관|역사관|관광안내소|안내소|약수터|구내식당|민원|세무서|보건소|소방서|경찰서|법원|검찰|우체국/;
var GOV_OFFICE_RE = /시청|구청|군청|도청|읍사무소|면사무소/;
var GOV_BRANCH_RE = /(시청|구청|군청|도청|읍사무소|면사무소)(역점|후문점|정문점|앞점|옆점|건너편점|점|역|앞|인근|근처|옆|후문|정문)/g;
var YOUTH_HALL_RE = /(노인|주민|마을|복지|문화|체육|시민|여성|자원|봉사|새마을|향우|동우|구민|군민|학생|청소년|보훈)회관/;
/* 20~30대 찐 놀거리(방탈출·보드게임·사격·양궁·VR·클라이밍·공방 등) 최상단 우선순위 */
var FUN_PLAY_RE = /방탈출|보드게임|보드카페|사격|양궁|VR|브이알|클라이밍|볼더링|공방|향수|조향|반지|터프팅|도자기|도예|원데이|클래스|오락실|아케이드|코인노래방|노래방|PC방|피씨방|피시방|만화카페|만화방|동물카페|고양이카페|강아지카페|루프탑|포토부스|포토 ?스튜디오|사진관|소품|편집숍|편집샵|LP|레코드|볼링|당구|포켓볼|스크린야구|스크린골프|스케이트|카트|탁구|이색|체험|레저|서바이벌|짚라인|룸카페|다트/;
var BORING_RE = /공원|산책|둘레길|트레킹|전시|박물관|미술관|기념관|과학관|갤러리|도서관|수목원|정원|유적|사찰|성당|교회|서원|향교|광장|숲|호수|저수지|전망대|비석|동상/;
function funScoreOf(p) {
  if (!p) return 0;
  var txt = (p.name || '') + ' ' + (p.category_name || '') + ' ' + (p.note || '');
  if (p.cat === 'play') {
    if (FUN_PLAY_RE.test(txt)) return 3;
    if (BORING_RE.test(txt)) return -3;
    return 0;
  }
  if (p.cat === 'see') return p.exhibition ? 3 : (BORING_RE.test(txt) ? -2 : 0);
  return 0;
}
function isYouthDrop(cn, pn) {
  var name = String(pn || '');
  var cat = String(cn || '');
  if (YOUTH_DROP_RE.test(name + ' ' + cat)) return true;
  if (/회관/.test(name)) {
    /* 식당 이름의 '~회관'(남촌회관 등)은 살리고, 공공·복지·문화 회관만 제외 */
    if (!/^음식점/.test(cat)) return true;
    if (YOUTH_HALL_RE.test(name)) return true;
  }
  if (GOV_OFFICE_RE.test(name)) {
    /* '시청역점'·'시청점' 같은 상호는 남기고 관공서 본청만 제외 */
    var stripped = name.replace(GOV_BRANCH_RE, '');
    if (GOV_OFFICE_RE.test(stripped)) return true;
  }
  return false;
}

/* ---------- 영화관 분류 ----------
   실제 영화 상영관(영화관·CGV·롯데시네마·메가박스·자동차극장·독립/작은영화관)만 남기고
   DVD방·멀티방·성인극장·노래방·만화카페 등은 제외한다. */
var CINEMA_DROP_RE = /DVD|디비디|멀티방|성인|성인용품|노래방|만화|비디오|오락|PC방|피씨방|피시방|룸카페|숙박|모텔|호텔|여관|펜션|키즈|유아|왁싱|마사지|스튜디오|제작사|촬영장|방송|본사|사옥|지사|기업|판매점|대리점|공간대여|전문대행|대여업|음식점|술집|호프|요리주점|카페|식당|주점|편의점|화장실|주차장/;
var CINEMA_CAT_RE = /영화관|영화 ?상영|상영관|시네마|영화,?\s*예술/;
var CINEMA_BRAND_RE = /CGV|씨지브이|롯데시네마|LOTTE ?CINEMA|메가박스|MEGABOX|씨네큐|CINEQ|자동차극장|드라이브인|드라이브 ?인|작은영화관|독립영화관|시네마테크|영화의전당/i;
function cinemaKindOf(doc) {
  var cn = String(doc.category_name || '');
  var pn = String(doc.place_name || '');
  var hay = cn + ' ' + pn;
  if (CINEMA_DROP_RE.test(hay)) return null;
  /* 연극·공연 소극장은 영화관이 아니다 */
  if (/연극|소극장|공연장|아트홀/.test(hay) && !/영화관|시네마|CGV|롯데시네마|메가박스/i.test(hay)) return null;
  /* 카카오 카테고리가 실제 영화관이면 통과 */
  if (CINEMA_CAT_RE.test(cn)) return 'cinema';
  /* 카테고리가 영화관이 아니어도, 상호 자체가 영화관 브랜드·명칭인 경우만 통과.
     '빽다방 강남역CGV점'·'오렌즈 강남CGV점' 같은 지점 상호는 제외한다. */
  var brandStart = /^(CGV|씨지브이|롯데시네마|LOTTE ?CINEMA|메가박스|MEGABOX|씨네큐|CINEQ|드라이브 ?인|자동차극장)/i.test(pn);
  var nameSelf = /영화관|자동차극장|드라이브인|작은영화관|독립영화관|시네마테크|커뮤니티시네마/.test(pn) && !/(점|지점)\s*$/.test(pn);
  if (!brandStart && !nameSelf) return null;
  return 'cinema';
}
function cinemaBrandOf(name) {
  var n = String(name || '');
  if (/CGV|씨지브이/i.test(n)) return 'CGV';
  if (/롯데시네마|LOTTE ?CINEMA/i.test(n)) return '롯데시네마';
  if (/메가박스|MEGABOX/i.test(n)) return '메가박스';
  if (/씨네큐|CINEQ/i.test(n)) return '씨네큐';
  if (/자동차극장|드라이브인|드라이브 ?인/i.test(n)) return '자동차극장';
  if (/작은영화관|독립영화관|시네마테크|커뮤니티시네마/i.test(n)) return '독립·작은영화관';
  return '영화관';
}

/* ---------- 연극장·소극장·공연장 분류 ----------
   실제 관객이 연극·뮤지컬·공연을 보러 가는 극장·소극장만 남긴다.
   · 카카오 카테고리 '문화,예술 > 문화시설 > 공연장,연극극장' 등 공연 계열이면 통과
   · 그 밖에는 문화,예술 계열이면서 상호가 극장·씨어터·아트홀·예술극장인 경우만 통과
   · 노래방·연습실·연기학원·기획사·무대대여·구민회관/다목적 강당·영화관·식당/카페 등은 제외 */
var THEATER_CAT_RE = /공연장|연극극장|연극|뮤지컬|예술극장|공연,?\s*연극/;
var THEATER_NAME_RE = /연극장|소극장|극장|씨어터|시어터|아트홀|아트 ?홀|아트센터|예술극장|뮤지컬|theater|theatre|playhouse/i;
var THEATER_DROP_RE = /노래방|노래연습장|연습실|연습장|연기학원|학원|아카데미|기획사|제작사|프로덕션|엔터테인먼트|매니지먼트|캐스팅|오디션|무대대여|대관|대여|렌탈|음향|조명|장비|강당|다목적|체육관|구민회관|군민회관|시민회관|주민센터|행정복지|복지관|문화원|문화의집|청소년|키즈|유아|영화관|영상관|상영관|시네마|CGV|롯데시네마|메가박스|씨네큐|DVD|성인|모텔|호텔|숙박|여관|부동산|병원|약국|카페|커피|음식점|주점|호프|식당|사진관|교회|성당|사찰|결혼|예식|연회|컨벤션|판매|대리점|본사|사옥|지사|운영실|지원센터|협회|공연기획|전시관|미술관|갤러리|화랑|박물관|소품|공연용품|무대장치|무대제작|무대설치|라운지/;
function theaterKindOf(doc) {
  var cn = String((doc && doc.category_name) || '');
  var pn = String((doc && doc.place_name) || '');
  var hay = cn + ' ' + pn;
  if (THEATER_DROP_RE.test(hay)) return null;
  if (/영화,영상|영상제작|배급/.test(cn)) return null; /* 영화 제작·배급사·영상관은 공연장이 아니다 */
  if (THEATER_CAT_RE.test(cn)) return 'theater';
  if (/^문화,예술/.test(cn) && THEATER_NAME_RE.test(pn)) return 'theater';
  return null;
}
function venueKindOf(doc) {
  if (theaterKindOf(doc)) return 'theater';
  if (cinemaKindOf(doc)) return 'cinema';
  return null;
}

/* ---------- 전시회·미술관·갤러리·전시관 분류 ----------
   실제 전시를 보러 가는 공간만 남긴다. 화방·액자점·인테리어 소품·기념품샵·사진관·
   행정복지관·문화원 로비·공연기획사·미술학원/공방 등은 제외한다. */
var EXHIBIT_CAT_RE = /미술관|전시관|전시장|전시실|화랑|갤러리|미술,?\s*공예|전통공예|박물관/;
var EXHIBIT_NAME_RE = /미술관|갤러리|전시관|전시장|전시|기획전|특별전|미디어아트|사진전|아트센터|아트 ?스페이스|뮤지엄|화랑|아트페어/i;
var EXHIBIT_DROP_RE = /화방|화구|미술용품|액자|프레임|인테리어|소품|기념품|선물|문구|판넬|사진관|스튜디오|인쇄|출력|복사|학원|교육|아카데미|클래스|공방|체험|판매|대여|렌탈|주민|복지|회관|구청|시청|도서관|쇼핑몰|백화점|카페|커피|음식점|주점|호프|미용|네일|병원|약국|부동산|여행사|기획사|대행|공연기획|운영실|지원센터|협회|로비|계단|복도|사무실|본사|사옥|지사|프린트|가구|조명|도장|페인트|철물|타일|필방|벼루|먹물|붓|표구|족자|서예|연습실|노래방|성인/;
function exhibitionKindOf(doc) {
  var cn = String((doc && doc.category_name) || '');
  var pn = String((doc && doc.place_name) || '');
  var hay = cn + ' ' + pn;
  if (EXHIBIT_DROP_RE.test(hay)) return null;
  if (!/^문화,예술/.test(cn)) return null;
  if (theaterKindOf(doc)) return null;
  if (EXHIBIT_CAT_RE.test(cn)) return 'exhibit';
  if (/문화시설|미술/.test(cn) && EXHIBIT_NAME_RE.test(pn)) return 'exhibit';
  return null;
}
/* 전시 키워드로 걸린 화방·액자점·미술도서관·공연기획사 같은 노이즈 */
function exhibitNoiseDoc(doc) {
  var cn = String((doc && doc.category_name) || '');
  var pn = String((doc && doc.place_name) || '');
  var hay = cn + ' ' + pn;
  if (/^(음식점|카페)/.test(cn)) return false;
  if (!/미술관|갤러리|전시|화랑|미술,?\s*공예|공예|박물관/.test(hay)) return false;
  return EXHIBIT_DROP_RE.test(hay);
}

/* ---------- 산책 스팟 분류 ----------
   산책로·공원·둘레길·하천길·호수공원·전망대·숲길·궁궐·성곽길·유원지 등 걷기 좋은 곳만 남긴다.
   아파트 어린이놀이터·주차장·행정시설·운동장 등은 제외한다. */
var WALK_DROP_RE = /아파트|어린이|놀이터|키즈|주차|단지|행정|주민센터|체육|운동장|축구|야구|테니스|골프|수영장|배드민턴|게이트볼|물놀이|유아|학교|병원|약국|상가|마트|음식|카페|숙박|호텔|모텔|펜션|상담|분양|부동산|사무소|복지|회관|주유|충전소|은행|학원|교회|성당|묘지|공동|정수장|하수|발전|송전|철탑|공업|산업|농장|축사|창고|공장|터미널|주유소|지하철|전철역|정류장|복권|판매|소매|입출구|출입구|족구|농구|배구|풋살|운동시설|공연장|문화센터|학습시설|도서관|서점|책방|분수|무대|화장실|매표소|안내소|먹자골목|맛집거리|주식회사/;
var WALK_NAME_RE = /산책로|산책길|둘레길|숲길|하천|천변|호수|수변|전망대|생태|습지|폭포|계곡|저수지|성곽|궁궐|유원지|공원|정원|광장|명소|관광지|유적|한옥마을|숲|산책|트레킹|강변|해안|해변|올레길|물길|수목원|문화재|사적지|테마거리|도보여행|마을/;
/* 카테고리가 산책·관광·자연 계열일 때만 산책 스팟으로 인정한다(복권방·출입구·운동시설 등 배제) */
var WALK_CAT_OK_RE = /공원|관광|명소|하천|호수|전망대|유원지|문화재|유적|해변|해수욕장|자연|숲|수목원|정원|\b산\b|테마거리|도보여행|폭포|계곡|저수지|성곽|궁궐|광장|휴양|생태/;
function walkKindOf(doc) {
  var cn = String(doc.category_name || '');
  var pn = String(doc.place_name || '');
  var hay = cn + ' ' + pn;
  if (WALK_DROP_RE.test(hay)) return null;
  /* 지점 상호(예: '연남숲길점')는 산책 스팟이 아니다 */
  if (/(점|지점)\s*$/.test(pn)) return null;
  if (!WALK_CAT_OK_RE.test(cn)) return null;
  if (/음식점|카페|제과|베이커리|주점|호프|편의점|의류|판매|소매|부동산|스포츠|교육|문화시설|교통/.test(cn)) return null;
  return 'walk';
}
/* 대표 산책 스팟 가산: 산책로·둘레길·호수·하천·궁궐·성곽·전망대 같은 '걷는 목적' 이름을 우선 */
function walkRankScore(p) {
  var txt = (p.name || '') + ' ' + (p.category_name || '');
  var s = ratingScoreOf(p) * 1.2;
  if (/산책로|둘레길|숲길|호수|수변|전망대|하천|천변|생태|성곽|궁궐|폭포|계곡|물길|올레길/.test(txt)) s += 1.3;
  else if (/공원|유원지|수목원|정원/.test(txt)) s += 0.8;
  if (p.rating !== null && p.rating !== undefined && Number(p.rating) >= 4.3) s += 0.5;
  return s;
}

/* ---------- 서점·책방 분류 ----------
   독립서점·북카페·교보문고·영풍문고·알라딘 중고서점 같은 실제 서점만 남기고
   문구점·참고서/학원교재 판매점·복사집은 제외한다. */
var BOOK_RE = /서점|책방|북카페|북 ?스토어|중고서적|고서점|독립서점|교보문고|영풍문고|알라딘|반디앤루니스|예스24|북스토어|책 ?가게/;
var BOOK_DROP_RE = /문구|문방구|참고서|교재|학원|교습|방문판매|복사|인쇄|프린트|학용품|완구|잡화|편의점|전산|OA|사무용품|물류|인수처|배송|창고|공연장|연극|극장|은행|ATM/;
function bookKindOf(doc) {
  var cn = String(doc.category_name || '');
  var pn = String(doc.place_name || '');
  var hay = cn + ' ' + pn;
  if (BOOK_DROP_RE.test(hay)) return false;
  if (!BOOK_RE.test(hay)) return false;
  if (/음식점|카페|주점|호프/.test(cn) && !/북카페/.test(hay)) return false;
  return true;
}

/* ---------- 혼자 놀기 분류 ----------
   조용한 카페·카공, 혼밥(라멘·돈까스·국밥·백반·카레·우동·덮밥), 만화카페·코인노래방·오락실·서점·전시·영화관·산책로.
   고기/구이/호프/술집/방탈출/단체석 같은 다인 위주 장소는 제외한다. */
var SOLO_DROP_RE = /고기|구이|삼겹|갈비|곱창|막창|족발|보쌈|호프|맥주|주점|이자카야|포차|술집|뷔페|방탈출|단체|모임|회식|파티|룸|키즈|유아|PC방|피씨방|피시방|당구|볼링|사우나|찜질방|아파트|부동산|병원|약국|학원|미용|네일|왁싱|마사지|세탁|스크린골프|노래연습장/;
var SOLO_GOOD_RE = /조용|카공|스터디|독서|1인|혼밥|혼자|혼놀|라멘|돈까스|국밥|백반|카레|우동|덮밥|카운터|바테이블|만화카페|코인노래방|오락실|서점|책방|북카페|독립서점|교보문고|영풍문고|알라딘|전시|미술관|갤러리|전시관|전시회|연극|소극장|극장|뮤지컬|씨어터|영화관|산책|공원|도서관/;
function soloAllowed(p) {
  var txt = (p.name || '') + ' ' + (p.category_name || '');
  if (SOLO_DROP_RE.test(txt)) {
    /* 혼밥·1인 명시된 곳은 예외적으로 살림 */
    if (!/혼밥|혼자|1인\s?(석|전용|식사)/.test(txt)) return false;
  }
  if (/노래방/.test(txt) && !/코인\s?노래방/.test(txt)) return false;
  if (/방탈출/.test(txt)) return false;
  return true;
}
function soloRankScore(p) {
  var txt = (p.name || '') + ' ' + (p.category_name || '') + ' ' + (p.soloTag || '');
  var s = ratingScoreOf(p) * 1.0;
  if (SOLO_GOOD_RE.test(txt)) s += 2.0;
  if (p.bookStore) s += 1.5;
  if (/카공|스터디|독서|조용|혼밥|혼자|1인/.test(txt)) s += 0.8;
  return s;
}
function soloTagOf(cat, p) {
  if (cat === 'cafe') return '☕ 카페';
  if (cat === 'food') return '🍜 혼밥';
  if (cat === 'play') return '🎮 혼놀';
  if (cat === 'cinema') return (p && p.venueKind === 'theater') ? '🎭 연극·공연' : '🎬 영화관';
  if (cat === 'walk') return '🌿 산책';
  if (cat === 'see') return (p && p.bookStore) ? '📚 서점' : ((p && p.exhibition) ? '🖼️ 전시·미술관' : '🖼️ 전시·문화');
  return '혼자';
}
/* 키워드 검색(kw) 전용 완화 분류: 일반 catOf가 놓치는 서점·산책·연극장·전시관도 잡아준다 */
function catOfLoose(doc) {
  var cn = String(doc.category_name || '');
  var pn = String(doc.place_name || '');
  if (SKIP_RE.test(cn + ' ' + pn)) return null;
  if (isYouthDrop(cn, pn)) return null;
  /* 공연장·연극장 → 영화·공연, 미술관·갤러리·전시관 → 전시·볼거리 */
  if (theaterKindOf(doc)) return 'cinema';
  if (exhibitionKindOf(doc)) return 'see';
  if (exhibitNoiseDoc(doc)) return null;
  if (cinemaKindOf(doc)) return 'cinema';
  var dc = catOf(doc, null);
  if (dc) return dc;
  if (bookKindOf(doc)) return 'see';
  if (walkKindOf(doc)) return 'walk';
  var code = String(doc.category_group_code || '');
  if (code === 'CE7') return 'cafe';
  if (code === 'FD6') return 'food';
  if (code === 'AD5') return null;
  if (/음식점|카페|제과|베이커리/.test(cn)) return /카페|커피|제과|베이커리|디저트/.test(cn) ? 'cafe' : 'food';
  if (/문화|예술|전시|미술|공연/.test(cn)) return 'see';
  return 'play';
}

/* 행사 분류: 팝업스토어·축제·전시·플리마켓·공연 등 실제 행사성 키워드
   '마켓'은 단독 단어(앞뒤가 공백·구두점·문자열 끝)일 때만 인정해
   슈퍼마켓·오아시스마켓·마켓리서치·골프존마켓 같은 일반 상호 오탐을 막는다 */
var EVENT_RE = /팝업|페스티벌|페스타|축제|행사|전시|전시회|플리마켓|플리 ?마켓|프리마켓|박람회|야시장|빛초롱|초롱|불꽃|공연|콘서트|아트페어|페어|쇼케이스|무대|팝업스토어|체험전|미디어아트|카운트다운|해맞이|크리스마스 ?마켓|(?:^|[^가-힣A-Za-z0-9])마켓(?:$|[^가-힣A-Za-z0-9])/;
/* 단독 '마켓'을 제외한 실제 행사성 키워드(마켓 키워드 오탐 판별용) */
var EVENT_STRONG_RE = /팝업|페스티벌|페스타|축제|행사|전시|전시회|플리마켓|플리 ?마켓|프리마켓|박람회|야시장|빛초롱|초롱|불꽃|공연|콘서트|아트페어|페어|쇼케이스|무대|팝업스토어|체험전|미디어아트|카운트다운|해맞이|크리스마스 ?마켓/;
var EVENT_MARKET_ONLY_RE = /(?:^|[^가-힣A-Za-z0-9])마켓(?:$|[^가-힣A-Za-z0-9])/;

function catOf(doc, hint) {
  var code = String(doc.category_group_code || '');
  var cn = String(doc.category_name || '');
  var pn = String(doc.place_name || '');

  if (hint === 'stay') {
    /* 실제 숙박 카테고리만 소개한다. 부동산·예약대행·관리업체·주차장·노인정·식당·골프장 등은 제외 */
    var stayTxt = cn + ' ' + pn;
    if (/부동산|중개|예약센터|숙박예약|예약대행|상담|분양|숙박시설관리|관리,운영|여행사|컨설팅/.test(stayTxt)) return null;
    if (isYouthDrop(cn, pn)) return null;
    if (code !== 'AD5' && !/숙박/.test(cn)) return null;
    if (code === 'AD5' || STAY_RE.test(stayTxt) || /호텔|리조트|펜션|풀빌라|숙소|스테이|모텔|게스트|호스텔/.test(stayTxt)) return 'stay';
    return null;
  }
  if (SKIP_RE.test(cn + ' ' + pn)) return null;
  if (isYouthDrop(cn, pn)) return null;
  if (hint === 'cinema') return venueKindOf(doc) ? 'cinema' : null;
  if (hint === 'exhibit') return exhibitionKindOf(doc) ? 'see' : null;
  if (hint === 'walk') return walkKindOf(doc) ? 'walk' : null;
  if (exhibitNoiseDoc(doc)) return null;
  if (hint === 'book') return bookKindOf(doc) ? 'see' : null;
  if (hint === 'event') {
    /* 상호에 '축제·행사'가 들어간 노래방·식당·인테리어·기획사·마트 같은 업체는 행사가 아니다 */
    if (/노래방|노래연습장|음식점|카페|제과|베이커리|주점|호프|부동산|인테리어|건설|건축|학원|교습|서비스,산업|판매|대행|광고|결혼|예식|웨딩|스튜디오|슈퍼마켓|대형마트|농협|하나로마트|코스트코|이마트|롯데마트|홈플러스|연구소|영상제작|영상,음향|격투기|골프용품|전자제품|생활용품점|액세서리|소매|도매|편의점/.test(cn)) return null;
    var evHay = cn + ' ' + pn;
    if (!EVENT_RE.test(evHay)) return null;
    /* '마켓' 키워드만 걸린 결과는 이벤트성 카테고리일 때만 행사로 본다 (마켓리서치·동네 가게 오탐 방지) */
    if (!EVENT_STRONG_RE.test(evHay)) {
      if (!EVENT_MARKET_ONLY_RE.test(pn)) return null;
      if (!/이슈\s*>\s*이벤트|페스티벌|축제|문화,예술|문화시설|시장/.test(cn)) return null;
    }
    return 'event';
  }
  if (SHOP_RE.test(cn + ' ' + pn)) return 'play';
  if (PLAY_RE.test(cn + ' ' + pn)) return 'play';
  if (code === 'CE7') return 'cafe';
  if (code === 'FD6') return BAR_RE.test(cn) ? 'cafe' : 'food';
  if (code === 'AT4') return 'see';
  if (code === 'CT1') return (theaterKindOf(doc) || cinemaKindOf(doc)) ? 'cinema' : 'see';
  if (code === 'AD5') return null; /* 숙박 */
  if (code && code !== 'FD6' && code !== 'CE7' && code !== 'AT4' && code !== 'CT1') return null;

  if (BAR_RE.test(cn)) return 'cafe';
  if (CAFE_RE.test(cn)) return 'cafe';
  if (FOOD_RE.test(cn)) return 'food';
  if (SEE_RE.test(cn)) return theaterKindOf(doc) ? 'cinema' : 'see';
  return null;
}

function shortSub(raw, road) {
  var dong = '';
  var toks = String(raw || '').split(/\s+/);
  var i;
  for (i = 0; i < toks.length; i++) {
    if (/(동|읍|면)\d*$/.test(toks[i]) || /가$/.test(toks[i])) { dong = toks[i]; break; }
  }
  if (!dong) {
    for (i = 0; i < toks.length; i++) {
      if (/(구|시|군)$/.test(toks[i])) { dong = toks[i]; break; }
    }
  }
  var roadName = '';
  var rt = String(road || '').split(/\s+/);
  for (i = 0; i < rt.length; i++) {
    if (/(로|길)$/.test(rt[i]) && !/^\d+$/.test(rt[i])) roadName = rt[i];
  }
  if (dong && roadName) return dong + ' · ' + roadName;
  return dong || roadName || raw || road || '';
}

function menuOf(cn) {
  var parts = String(cn || '').split('>').map(function(s) { return s.trim(); }).filter(Boolean);
  if (parts.length <= 1) return parts[0] || '';
  parts.shift();
  return parts.slice(-2).join(' · ');
}

function leafOf(cn) {
  var parts = String(cn || '').split('>').map(function(s) { return s.trim(); }).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function pickImg(cat, text) {
  var t = String(text || '');
  /* 숙소는 대표 풍경/폴백 이미지를 쓰지 않는다 — 카카오맵 panel3 공식 사진만 사용 (없으면 프론트에서 '등록된 사진 없음') */
  if (cat === 'stay') return null;
  if (cat === 'cafe') {
    if (BAR_RE.test(t) || /와인|칵테일/.test(t)) return './assets/cafe_wine.jpg';
    if (/베이커리|빵|제과|디저트|케이크|도넛/.test(t)) return './assets/cafe_bakery.jpg';
    if (/한옥|전통|찻집|다원/.test(t)) return './assets/cafe_hanok.jpg';
    if (/로스터리|핸드드립|원두|로스팅/.test(t)) return './assets/cafe_roastery.jpg';
    if (/루프탑|옥상/.test(t)) return './assets/cafe_rooftop.jpg';
    return './assets/cafe_latte.jpg';
  }
  if (cat === 'food') {
    if (/고기|구이|숯불|삼겹|갈비|바비큐|정육|스테이크/.test(t)) return './assets/food_bbq.jpg';
    if (/감자탕|뼈/.test(t)) return './assets/food_gamjatang.jpg';
    if (/김밥|분식|떡볶이/.test(t)) return './assets/food_gimbap.jpg';
    if (/국밥|설렁탕|곰탕|탕반/.test(t)) return './assets/food_gukbap.jpg';
    if (/일식|초밥|스시|돈까스|라멘|우동|사시미|덮밥/.test(t)) return './assets/food_japanese.jpg';
    if (/족발|보쌈/.test(t)) return './assets/food_jokbal.jpg';
    if (/순두부|두부/.test(t)) return './assets/food_sundubu.jpg';
    if (/파스타|이탈리안|피자|양식/.test(t)) return './assets/food_pasta.jpg';
    if (/국수|냉면|칼국수|막국수|쌀국수|국물/.test(t)) return './assets/food_noodles.jpg';
    if (/해물|해산물|회|조개|생선|물회|게|횟집|아구/.test(t)) return './assets/food_seafood.jpg';
    if (/한식|백반|가정식|찌개|비빔밥|정식/.test(t)) return './assets/food_korean.jpg';
    return './assets/food_korean.jpg';
  }
  if (cat === 'play') {
    if (/노래방|노래연습장|코인노래|노래빠/.test(t)) return './assets/play_karaoke.jpg';
    if (/PC방|PC ?카페|피씨방|피시방|인터넷카페/.test(t)) return './assets/play_pc.jpg';
    if (/볼링/.test(t)) return './assets/play_bowling.jpg';
    if (/방탈출|보드게임|보드카페|이스케이프/.test(t)) return './assets/play_escape.jpg';
    if (/오락실|아케이드|VR|브이알|게임장|만화카페|만화방|룸카페/.test(t)) return './assets/play_arcade.jpg';
    if (/시장|마켓/.test(t)) return './assets/play_market.jpg';
    if (/산책|둘레길|트레킹/.test(t)) return './assets/play_walk.jpg';
    if (/체험|공방|클래스|원데이|이색|실내/.test(t)) return './assets/play_experience.jpg';
    return './assets/play_leisure.jpg';
  }
  if (cat === 'event') return './assets/event_festival.jpg';
  if (cat === 'cinema') {
    if (/자동차|드라이브/.test(t)) return './assets/see_night.jpg';
    return './assets/see_museum.jpg';
  }
  if (cat === 'walk') {
    if (/야경|전망|밤|석촌|호수/.test(t)) return './assets/see_night.jpg';
    if (/해변|바다|해안|하천|천변|강변|폭포|계곡/.test(t)) return './assets/see_nature.jpg';
    if (/궁|한옥|성곽|유적/.test(t)) return './assets/see_hanok.jpg';
    return './assets/play_walk.jpg';
  }
  /* see */
  if (/해변|해수욕장|바다|해안|갯벌/.test(t)) return './assets/see_beach.jpg';
  if (/한옥|궁|고궁|전통|사찰|절|유적|서원|성당/.test(t)) return './assets/see_hanok.jpg';
  if (/박물관|미술관|전시|갤러리|문화관|기념관|과학관|도서관/.test(t)) return './assets/see_museum.jpg';
  if (/야경|전망대|타워|야외|밤|포토/.test(t)) return './assets/see_night.jpg';
  return './assets/see_nature.jpg';
}

function fmtDist(m) {
  if (m === null || m === undefined || !isFinite(m)) return '';
  if (m >= 1000) return (Math.round(m / 100) / 10).toFixed(1) + 'km';
  return Math.round(m / 10) * 10 + 'm';
}

function haversine(a, b) {
  var R = 6371000;
  var dLat = (b.lat - a.lat) * Math.PI / 180, dLng = (b.lng - a.lng) * Math.PI / 180;
  var la1 = a.lat * Math.PI / 180, la2 = b.lat * Math.PI / 180;
  var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function normalize(doc, cat, dist) {
  var name = String(doc.place_name || '').trim();
  var isStay = (cat === 'stay');
  var cn = String(doc.category_name || '').trim();
  var rawAddr = String(doc.address_name || '').trim();
  var roadAddr = String(doc.road_address_name || '').trim();
  var addr = roadAddr || rawAddr;
  var sub = shortSub(rawAddr, roadAddr);
  var menu = '';
  var leaf = leafOf(cn);
  var img = pickImg(cat, cn + ' ' + name);

  /* 카드 태그 다이어트: 일반 업종명(leaf)·거리 숫자는 배지로 넣지 않는다 (업종은 note에, 거리는 화면 kicker에 표시) */
  var badges = ['실시간'];
  if (isStay) badges.push('숙소');
  if (cat === 'cafe' && (BAR_RE.test(cn) || /와인|칵테일/.test(cn))) badges.push('한잔');
  var cinemaBrand = (cat === 'cinema') ? cinemaBrandOf(name + ' ' + cn) : null;
  var venueKind = (cat === 'cinema') ? (theaterKindOf(doc) ? 'theater' : 'cinema') : null;
  var exhibit = (cat === 'see' && !!exhibitionKindOf(doc));
  if (venueKind === 'theater') badges.push('🎭 연극·공연');
  else if (cat === 'cinema' && cinemaBrand && cinemaBrand !== '영화관') badges.push(cinemaBrand);
  var bookStore = bookKindOf(doc);
  if (bookStore) badges.push('📚 서점');
  if (exhibit) badges.push('🖼️ 전시·미술관');
  var dTxt = fmtDist(dist);
  if (dTxt) badges.push(dTxt);

  var cnTxt = cn ? cn.replace(/\s*>\s*/g, ' · ') : (cat === 'cafe' ? '카페' : cat === 'food' ? '음식점' : cat === 'play' ? '놀거리' : cat === 'event' ? '행사' : cat === 'stay' ? '숙소' : cat === 'cinema' ? (venueKind === 'theater' ? '공연장' : '영화관') : cat === 'walk' ? '산책 스팟' : '볼거리');
  var note = isStay ? (cnTxt + ' · 숙소 유형·등급 기준 추천이며 실시간 요금은 지도·예약처에서 확인해 주세요.')
                    : (cat === 'cinema' ? (venueKind === 'theater'
                        ? (cnTxt + ' · 🎟️ 공연·예매 버튼으로 공연 일정과 예매를 확인해 주세요.')
                        : (cnTxt + ' · 🎟️ 상영시간표 버튼으로 오늘의 상영 시간을 확인해 주세요.'))
                    : (exhibit ? (cnTxt + ' · 🎟️ 전시·예매 버튼으로 전시 일정과 관람료를 확인해 주세요.')
                    : (cat === 'walk' ? (cnTxt + ' · 방문 전 영업시간을 확인해 주세요.')
                    : (cnTxt + ' · 방문 전 영업시간을 확인해 주세요.'))));
  var timetableUrl = (cat === 'cinema' && venueKind === 'cinema') ? ('https://search.naver.com/search.naver?query=' + encodeURIComponent(name + ' 상영시간표')) : null;
  var ticketUrl = null;
  if (cat === 'cinema' && venueKind === 'theater') ticketUrl = 'https://search.naver.com/search.naver?query=' + encodeURIComponent(name + ' 공연 예매');
  else if (exhibit) ticketUrl = 'https://search.naver.com/search.naver?query=' + encodeURIComponent(name + ' 전시 예매');

  return {
    id: 'k' + String(doc.id),
    zone: 'rt',
    cat: cat,
    name: name,
    sub: sub,
    addr: addr,
    lat: parseFloat(doc.y),
    lng: parseFloat(doc.x),
    rating: null,
    reviews: [],
    reviewCount: null,
    blogReviewCount: null,
    photoUrl: null,
    hotelGrade: null,
    hotelGradeText: null,
    stayTags: null,
    stayFacilities: null,
    stayKind: null,
    hoursText: null,
    breakText: null,
    isOpenNow: null,
    openStatusText: null,
    openInfo: null,
    open: null,
    close: null,
    closed: [],
    hoursNote: null,
    price: null,
    stay: STAY[cat] || 50,
    badges: badges,
    note: note,
    menu: menu,
    img: img,
    place_url: doc.place_url || '',
    phone: doc.phone || '',
    category_name: cn,
    cinemaBrand: cinemaBrand || null,
    venueKind: venueKind,
    timetableUrl: timetableUrl || null,
    ticketUrl: ticketUrl || null,
    exhibition: !!exhibit,
    bookStore: !!bookStore,
    distance: (typeof dist === 'number' && isFinite(dist)) ? Math.round(dist) : null
  };
}

/* ---------- 2-b) 지자체·모범음식점·리뷰 참고 검색 ---------- */
function adminOf(addr, q) {
  var toks = String(addr || '').trim().split(/\s+/).filter(Boolean);
  for (var i = 0; i < toks.length; i++) { if (/(구|군)$/.test(toks[i])) return toks[i]; }
  for (var j = 0; j < toks.length; j++) { if (/시$/.test(toks[j])) return toks[j]; }
  return String(q || '').replace(/\s+/g, ' ').trim();
}
/* 카카오 웹·블로그 검색 짧은 메모리 캐시(성공·비어 있지 않은 응답만 · 동일 요청 동시 실행 병합)
   검증·행사·전시 보강 검색은 지역(구·군) 단위로 반복되므로 웜 인스턴스에서 재사용한다. */
var WEB_MEM_TTL = 5 * 60 * 1000;
var WEB_MEM_MAX = 200;
var WEB_MEM = {};
var WEB_MEM_INFLIGHT = {};
async function kakaoWebSearch(type, params, key, ms) {
  var qs = buildQuery(params);
  var ck = type + '?' + qs;
  var hit = WEB_MEM[ck];
  if (hit && (Date.now() - hit.t) < WEB_MEM_TTL) return hit.docs;
  var flight = WEB_MEM_INFLIGHT[ck];
  if (!flight) {
    flight = (async function() {
      try {
        var url = 'https://dapi.kakao.com/v2/search/' + type + '.json?' + qs;
        var r = await withTimeout(fetch(url, {
          method: 'GET',
          headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
        }), ms || 2200);
        var body = null;
        try { body = await r.json(); } catch (e) { body = null; }
        var docs = (body && Array.isArray(body.documents)) ? body.documents : [];
        return { ok: !!r.ok && !!body, docs: docs };
      } catch (e) { return { ok: false, docs: [] }; }
    })();
    WEB_MEM_INFLIGHT[ck] = flight;
    flight.then(function(res) {
      delete WEB_MEM_INFLIGHT[ck];
      if (res && res.ok && Array.isArray(res.docs)) {
        var keys = Object.keys(WEB_MEM);
        if (keys.length >= WEB_MEM_MAX) delete WEB_MEM[keys[0]];
        WEB_MEM[ck] = { t: Date.now(), docs: res.docs };
      }
    }, function() { delete WEB_MEM_INFLIGHT[ck]; });
  }
  var out = await flight;
  return (out && Array.isArray(out.docs)) ? out.docs : [];
}
function flattenDoc(d) {
  return [d.title, d.contents, d.url].join(' ').replace(/<[^>]+>/g, ' ');
}

/* ---------- 3) 검색 작업 목록 ---------- */
/* 키워드 검색 동의어·연관어: 흔한 일상 검색어를 병렬 조회해 빠지는 가게가 없게 한다 */
var KW_GROUPS = [
  { re: /^(노래방|코인노래방|노래연습장|노래타운|노래빠)$/, terms: ['노래방', '코인노래방', '노래연습장'] },
  { re: /^(pc방|pc|피시방|피씨방|컴퓨터방)$/i, terms: ['PC방', '피씨방', '피시방'] },
  { re: /^(카페|커피)$/, terms: ['카페', '디저트카페'] },
  { re: /^(술집|한잔|호프|이자카야|포차)$/, terms: ['술집', '호프', '이자카야', '포차'] },
  { re: /^(맛집|식당|음식점)$/, terms: ['맛집', '식당'] },
  { re: /^(당구장|당구|포켓볼)$/, terms: ['당구장', '포켓볼'] },
  { re: /^(영화관|영화|극장)$/, terms: ['영화관', 'CGV', '롯데시네마', '메가박스', '연극장', '소극장'] },
  { re: /^(연극|연극장|소극장|뮤지컬|공연장|공연|아트홀|대학로|대학로 ?극장|대학로 ?연극|씨어터)$/, terms: ['연극장', '소극장', '연극', '공연장', '뮤지컬'] },
  { re: /^(전시|전시회|미술관|갤러리|전시관|미디어아트|사진전)$/, terms: ['전시회', '미술관', '갤러리', '전시관'] },
  { re: /^(서점|책방)$/, terms: ['서점', '책방', '독립서점'] },
  { re: /^(베이커리|빵집|제과점|빵)$/, terms: ['베이커리', '빵집', '제과점'] },
  { re: /^(고기|고깃집|삼겹살|구이)$/, terms: ['고기', '숯불구이', '삼겹살'] },
  { re: /^(치킨|치킨집)$/, terms: ['치킨', '치킨집'] },
  { re: /^(라멘|라면집)$/, terms: ['라멘', '라면'] },
  { re: /^(방탈출|방탈출카페)$/, terms: ['방탈출', '방탈출카페'] },
  { re: /^(볼링|볼링장)$/, terms: ['볼링장', '볼링'] },
  { re: /^(오락실|게임장)$/, terms: ['오락실', '게임장'] },
  { re: /^(만화카페|만화방)$/, terms: ['만화카페', '만화방'] },
  { re: /^(목욕탕|사우나|찜질방)$/, terms: ['목욕탕', '사우나', '찜질방'] },
  { re: /^(미용실|헤어샵|헤어)$/, terms: ['미용실', '헤어샵'] },
  { re: /^(꽃집|플라워)$/, terms: ['꽃집', '플라워'] },
  { re: /^(파티룸|공간대여)$/, terms: ['파티룸', '공간대여'] },
  { re: /^(호텔|숙소)$/, terms: ['호텔', '모텔', '펜션'] },
  { re: /^(편의점)$/, terms: ['편의점'] }
];
function kwTermsOf(kw) {
  var raw = String(kw || '').trim();
  var key = raw.replace(/\s+/g, '').toLowerCase();
  var i, j;
  for (i = 0; i < KW_GROUPS.length; i++) {
    if (KW_GROUPS[i].re.test(key)) {
      var out = KW_GROUPS[i].terms.slice();
      if (out.indexOf(raw) < 0) out.unshift(raw);
      return out;
    }
  }
  /* '천호동 노래방'처럼 지역명이 붙은 검색어도 동의어까지 확장 */
  for (i = 0; i < KW_GROUPS.length; i++) {
    var terms = KW_GROUPS[i].terms;
    for (j = 0; j < terms.length; j++) {
      var tt = terms[j].toLowerCase();
      if (key.indexOf(tt) >= 0 && key.length <= tt.length + 8) {
        var merged = [raw];
        terms.forEach(function(t) { if (raw.replace(/\s+/g, '').toLowerCase() !== t.toLowerCase() && merged.indexOf(t) < 0) merged.push(t); });
        return merged;
      }
    }
  }
  return [raw];
}
/* 20km까지 한 번에 넓게 조회(거리순)한 뒤, 결과 밀도에 따라 실제 사용 반경(usedRadius: 2→5→10→20km)을 고른다 */
var KW_RADIUS_STEPS = [2000, 5000, 10000, 20000];
function buildKwJobs(kw, center, radius) {
  var terms = kwTermsOf(kw);
  var jobs = [];
  var qr = 20000; /* Kakao Local 최대 반경 */
  terms.slice(0, 4).forEach(function(t) {
    for (var page = 1; page <= 3; page++) {
      jobs.push({ endpoint: 'keyword', hint: 'kw', timeout: 6000,
        params: { query: t, x: center.lng, y: center.lat, radius: qr, size: 15, page: page, sort: 'distance' } });
    }
  });
  return jobs;
}
function buildJobs(cat, q, center, radius, tier, admin, regionCtx) {
  var jobs = [];
  var c = { x: center.lng, y: center.lat, radius: radius, size: 15 };

  if (cat === 'solo') {
    /* 혼자 놀기: 조용한 카페·카공 / 혼밥 메뉴 / 만화카페·코인노래방·오락실 / 서점 / 전시 / 영화관 / 산책 */
    var soloKws = [
      ['조용한 카페', null], ['카공 카페', null], ['독서 카페', null],
      ['혼밥', null], ['라멘', null], ['돈까스', null], ['국밥', null], ['백반', null], ['카레', null], ['우동', null], ['덮밥', null],
      ['만화카페', 'play'], ['코인노래방', 'play'], ['오락실', 'play'], ['전시', null],
      ['서점', 'book'], ['독립서점', 'book'], ['책방', 'book'], ['북카페', 'book'], ['교보문고', 'book'], ['영풍문고', 'book'], ['알라딘 중고서점', 'book'],
      ['미술관', null], ['갤러리', null], ['전시회', null], ['연극', 'cinema'], ['소극장', 'cinema'],
      ['영화관', 'cinema'], ['산책로', 'walk'], ['공원', 'walk']
    ];
    soloKws.forEach(function(pair) {
      jobs.push({ endpoint: 'keyword', hint: pair[1], params: { query: pair[0], x: center.lng, y: center.lat, radius: radius, size: 12, page: 1, sort: 'distance' } });
    });
    /* 혼자 가기 좋은 동네 카페·식당을 카테고리로도 넉넉히 모은다 */
    ['CE7', 'FD6'].forEach(function(code) {
      [1, 2].forEach(function(pg) {
        jobs.push({ endpoint: 'category', hint: null, params: { category_group_code: code, x: center.lng, y: center.lat, radius: radius, size: 15, page: pg, sort: 'distance' } });
      });
    });
    return jobs;
  }
  if (cat === 'cinema') {
    /* 영화·공연 탭: 영화관 체인 + 일반 영화관 + 자동차극장 + 독립·작은영화관 + 연극장·소극장·공연장·아트홀.
       모두 반경 내만 조회하고, 수집 후 cinemaKindOf / theaterKindOf 로 분류한다. */
    ['영화관', 'CGV', '롯데시네마', '메가박스', '자동차극장', '독립영화관', '작은영화관', '시네큐'].forEach(function(kw) {
      var isBrandKw = /^(CGV|롯데시네마|메가박스|시네큐)$/.test(kw);
      jobs.push({ endpoint: 'keyword', hint: 'cinema', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: isBrandKw ? 'accuracy' : 'distance' } });
      if (kw === '영화관') {
        jobs.push({ endpoint: 'keyword', hint: 'cinema', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 2, sort: 'distance' } });
      }
    });
    /* 대학로 같은 극장 밀집 지역의 연극장·소극장·공연장을 촘촘히 수집 */
    ['연극장', '소극장', '연극', '공연장', '공연', '극장', '아트홀', '뮤지컬', '대학로 극장', '대학로 연극', '씨어터', '예술극장', '예스24', '티오엠'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'cinema', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'distance' } });
      if (kw === '연극장' || kw === '소극장' || kw === '연극' || kw === '공연' || kw === '극장') {
        jobs.push({ endpoint: 'keyword', hint: 'cinema', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 2, sort: 'distance' } });
      }
    });
    /* 카카오 문화시설(CT1) 카테고리에서도 공연장을 넓게 추수해 필터로 골라낸다 */
    [1, 2, 3, 4].forEach(function(pg) {
      jobs.push({ endpoint: 'category', hint: 'cinema', params: { category_group_code: 'CT1', x: center.lng, y: center.lat, radius: radius, size: 45, page: pg, sort: 'distance' } });
    });
    return jobs;
  }
  if (cat === 'walk') {
    /* 산책 스팟: 반경 내 산책로·공원·둘레길·하천·호수공원·전망대·숲길·궁궐·유원지 등을 조회 */
    ['산책로', '공원', '둘레길', '하천', '호수공원', '전망대', '숲길', '야경', '수변공원', '생태공원', '궁궐', '궁', '고궁', '유원지', '폭포', '해변 산책', '도보여행', '성곽길', '가볼만한곳'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'walk', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'distance' } });
    });
    /* 카카오 관광명소(AT4) 카테고리도 90곳까지 조회해 궁궐·명소·산책길을 빠짐없이 */
    jobs.push({ endpoint: 'category', hint: 'walk', params: { category_group_code: 'AT4', x: center.lng, y: center.lat, radius: radius, size: 45, page: 1, sort: 'distance' } });
    jobs.push({ endpoint: 'category', hint: 'walk', params: { category_group_code: 'AT4', x: center.lng, y: center.lat, radius: radius, size: 45, page: 2, sort: 'distance' } });
    /* 코스 2·3코스용: 같은 반경 안의 실제 카페·식당을 함께 조회 (walkCompanion) */
    jobs.push({ endpoint: 'category', hint: null, params: { category_group_code: 'CE7', x: center.lng, y: center.lat, radius: radius, size: 12, page: 1, sort: 'distance' } });
    jobs.push({ endpoint: 'category', hint: null, params: { category_group_code: 'FD6', x: center.lng, y: center.lat, radius: radius, size: 6, page: 1, sort: 'distance' } });
    return jobs;
  }
  if (cat === 'stay') {
    /* 숙박(AD5) 카테고리를 45개씩 2페이지까지 + 호텔·모텔·펜션·게하·리조트 키워드를 넓게 조회해
       20~45곳 이상을 모은다. 가격대·종류 필터는 수집 후 분류(stayKindOf/stayMatchesTier)로 건다. */
    jobs.push({ endpoint: 'category', hint: 'stay', params: { category_group_code: 'AD5', x: center.lng, y: center.lat, radius: radius, size: 45, page: 1, sort: 'distance' } });
    jobs.push({ endpoint: 'category', hint: 'stay', params: { category_group_code: 'AD5', x: center.lng, y: center.lat, radius: radius, size: 45, page: 2, sort: 'distance' } });
    var stayKws = (tier === 'premium')
      ? ['호텔', '리조트', '풀빌라', '특급 호텔', '부티크 호텔']
      : ['호텔', '모텔', '펜션', '게스트하우스', '리조트', '여관', '풀빌라'];
    stayKws.forEach(function(kw) {
      /* '연희동 호텔'처럼 지역명을 붙이면 그 동네 이름의 업소만 걸리므로 키워드만 넣고 x·y·radius 로 반경 제한 */
      jobs.push({ endpoint: 'keyword', hint: 'stay', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'distance' } });
      jobs.push({ endpoint: 'keyword', hint: 'stay', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 2, sort: 'distance' } });
      if (kw === '호텔' || kw === '모텔' || kw === '펜션') {
        jobs.push({ endpoint: 'keyword', hint: 'stay', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 3, sort: 'distance' } });
      }
    });
    return jobs;
  }
  var wantFood = (cat === 'all' || cat === 'food' || cat === 'cafe'); /* 맛집·한잔(술집) 포함 */
  var wantCafe = (cat === 'all' || cat === 'cafe');
  var wantSee = (cat === 'all' || cat === 'see' || cat === 'play');
  var wantPlay = (cat === 'all' || cat === 'play' || cat === 'see');
  var wantEvent = (cat === 'event' || cat === 'all');

  var hotPrefix = q ? (q + ' ') : '';
  /* 카테고리 기본 조회: 개별 탭·전체는 페이지를 더 넘겨 근처 가게를 최대한 모은다
     (읍·면·리에서 반경을 넓혔을 때 음식점이 20곳 이상 채워지도록 FD6·CE7을 45곳씩 수집) */
  if (wantFood) {
    var fdPages = (cat === 'food' || cat === 'all') ? [1, 2, 3] : (cat === 'cafe' ? [1, 2] : [1]);
    fdPages.forEach(function(pg) {
      jobs.push({ endpoint: 'category', hint: null, params: Object.assign({ category_group_code: 'FD6', page: pg, sort: 'distance' }, c) });
    });
  }
  if (wantCafe) {
    var cePages = (cat === 'cafe') ? [1, 2, 3] : (cat === 'all' ? [1, 2] : [1]);
    cePages.forEach(function(pg) {
      jobs.push({ endpoint: 'category', hint: null, params: Object.assign({ category_group_code: 'CE7', page: pg, sort: 'distance' }, c) });
    });
  }
  if (wantSee) {
    var atPages = (cat === 'see') ? [1, 2, 3] : [1];
    atPages.forEach(function(pg) {
      jobs.push({ endpoint: 'category', hint: null, params: Object.assign({ category_group_code: 'AT4', page: pg, sort: 'distance' }, c) });
    });
  }
  if (wantSee && cat !== 'play') {
    var ctPages = (cat === 'see') ? [1, 2] : [1];
    ctPages.forEach(function(pg) {
      jobs.push({ endpoint: 'category', hint: null, params: { category_group_code: 'CT1', x: center.lng, y: center.lat, radius: radius, size: (cat === 'see' ? 15 : 8), page: pg, sort: 'distance' } });
    });
  }
  /* 서점·책방 보강 (볼거리/문화 탭): 독립서점·북카페·교보/영풍/알라딘 중고서점 */
  if (cat === 'see') {
    ['서점', '독립서점', '책방', '북카페', '교보문고', '영풍문고', '알라딘 중고서점'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'book', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'distance' } });
    });
    ['가볼만한곳', '명소', '공원', '미술관', '박물관', '전시', '전망대', '사찰', '궁궐', '유적', '체험관', '도서관', '야경'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: null, params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'distance' } });
    });
  }
  /* 전시회·미술관·갤러리 보강 (전시·볼거리 탭): 실제 전시 공간 위주로 촘촘히 수집 */
  if (cat === 'see') {
    ['전시회', '미술관', '갤러리', '전시관', '미디어아트', '아트센터', '사진전', '기획전', '특별전'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'exhibit', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'distance' } });
      if (kw === '전시회' || kw === '미술관' || kw === '갤러리') {
        jobs.push({ endpoint: 'keyword', hint: 'exhibit', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 2, sort: 'distance' } });
      }
    });
    /* 연극장·소극장도 볼거리 탭에 함께 (종로·대학로 등) */
    ['연극장', '소극장', '공연장'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'cinema', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 10, page: 1, sort: 'distance' } });
    });
  }
  /* 전체 코스에도 실제 전시·연극장이 섞이도록 */
  if (cat === 'all') {
    ['전시회', '미술관', '갤러리'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'exhibit', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 8, page: 1, sort: 'distance' } });
    });
    ['연극장', '소극장'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'cinema', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 6, page: 1, sort: 'distance' } });
    });
  }
  if (wantPlay) {
    if (cat === 'play') {
      /* 이색 놀거리 탭: 업종별 키워드를 넉넉히 병렬 조회 (지역명 접두어 없이 좌표·반경으로 제한) */
      ['방탈출카페', '방탈출', '보드게임카페', '보드게임', 'VR', '오락실', '코인노래방', '노래방', 'PC방', '만화카페', '볼링장', '당구장', '클라이밍', '공방', '원데이클래스', '이색체험', '포토부스', '소품샵', '편집숍', '스크린골프', '스크린야구', '동물카페', 'LP바', '탁구장', '사격장', '양궁장'].forEach(function(kw) {
        jobs.push({ endpoint: 'keyword', hint: 'play', params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'distance' } });
      });
    } else {
      var actPrefix = q ? (q + ' ') : '';
      ['방탈출카페', '보드게임카페', '사격 양궁 VR', '클라이밍 공방', '오락실 코인노래방', '만화카페 PC방', '이색체험 원데이클래스', '향수 도자기 반지공방 터프팅', '포토부스 소품샵 루프탑', '볼링장 당구장'].forEach(function(kw) {
        jobs.push({ endpoint: 'keyword', hint: 'play', params: { query: actPrefix + kw, x: center.lng, y: center.lat, radius: radius, size: 8, page: 1, sort: 'distance' } });
      });
    }
  }
  /* 20~30대가 실제 찾는 핫플 키워드 우선 조회 (감성카페·와인바·이자카야·핫플 거리·맛집) */
  if (wantCafe && (cat === 'cafe' || cat === 'all')) {
    ['감성카페', '와인바 이자카야'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: null, params: { query: hotPrefix + kw, x: center.lng, y: center.lat, radius: radius, size: 12, page: 1, sort: 'accuracy' } });
    });
  }
  /* 카페·한잔 탭: 카테고리 페이지(45곳) 밖의 카페·한잔까지 키워드로 넓게 수집 */
  if (cat === 'cafe') {
    ['디저트카페', '베이커리', '브런치', '로스터리', '한옥카페', '루프탑카페', '감성카페', '와인바', '이자카야', '호프', '칵테일바', '북카페'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: null, params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'distance' } });
    });
  }
  /* 검증 맛집 탭: 카테고리 페이지(45곳) 밖의 식당까지 업종 키워드로 넓게 수집 */
  if (cat === 'food') {
    ['맛집', '식당', '한식', '고기', '국밥', '라멘', '초밥', '돈까스', '파스타', '치킨', '분식', '냉면', '해물', '피자', '백반', '족발', '중식', '떡볶이', '김밥', '해장국', '보쌈', '버거'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: null, params: { query: kw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'distance' } });
    });
  }
  /* 동네명 직접 키워드 검색 병합: 'OO 맛집'·'OO 식당'·'OO 카페'처럼 지역명이 붙은 검색어는
     FD6 45개 캡 밖의 동네 핵심 가게까지 보완한다 (전 지역 공통) */
  if (q && (cat === 'all' || cat === 'food' || cat === 'cafe')) {
    var nq = [q + ' 맛집', q + ' 식당'];
    if (wantCafe) nq.push(q + ' 카페');
    if (cat === 'food') nq.push(q + ' 분식', q + ' 치킨', q + ' 피자');
    if (cat === 'all') nq.push(q + ' 피자', q + ' 치킨', q + ' 분식', q + ' 국밥');
    nq.forEach(function(nkw) {
      jobs.push({ endpoint: 'keyword', hint: null, params: { query: nkw, x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'accuracy' } });
    });
  }
  if (wantFood && (cat === 'food' || cat === 'all')) {
    jobs.push({ endpoint: 'keyword', hint: null, params: { query: hotPrefix + '핫플 맛집', x: center.lng, y: center.lat, radius: radius, size: 10, page: 1, sort: 'accuracy' } });
  }
  if (wantSee && cat !== 'play') {
    jobs.push({ endpoint: 'keyword', hint: null, params: { query: hotPrefix + '핫플', x: center.lng, y: center.lat, radius: radius, size: 12, page: 1, sort: 'accuracy' } });
  }
  if (q) {
    if (cat === 'all' || cat === 'see') {
      jobs.push({ endpoint: 'keyword', hint: null, params: { query: q + ' 가볼만한곳', x: center.lng, y: center.lat, radius: radius, size: 10, page: 1, sort: 'accuracy' } });
    }
  }
  /* 지금 행사: 팝업스토어·축제·전시회를 기준 지역(시·구·군) 키워드로 실시간 조회 (cat=event, all 공통)
     · 반경이 겹쳐도 다른 시·구·군 행사가 끼지 않도록 수집 후 주소 지역 일치 필터를 건다 */
  if (wantEvent) {
    var evPrefix = (regionCtx && regionCtx.queryRegion) ? (regionCtx.queryRegion + ' ') : (q ? (q + ' ') : (admin ? (admin + ' ') : ''));
    var evKw = (cat === 'event')
      ? ['팝업스토어', '축제', '전시회', '미술관 전시', '팝업 전시', '행사', '플리마켓', '공연', '페스티벌', '전시', '마켓', '문화행사']
      : ['팝업스토어', '축제 행사', '전시회', '축제', '행사'];
    evKw.forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'event', params: { query: evPrefix + kw, x: center.lng, y: center.lat, radius: Math.max(radius, 8000), size: 15, page: 1, sort: 'distance' } });
    });
  }
  /* 맛집 조회에는 해당 구·군의 모범음식점·현지인/공무원 언급 식당을 보조 풀로 병렬 조회한다 */
  if ((cat === 'food' || cat === 'all') && admin) {
    var gr = Math.max(radius, 3000);
    [
      { tag: 'model', kw: '모범음식점' },
      { tag: 'gov', kw: '현지인 맛집' },
      { tag: 'gov', kw: '공무원 맛집' },
      { tag: 'gov', kw: '업무추진비' }
    ].forEach(function(sx) {
      jobs.push({ endpoint: 'keyword', hint: null, tag: sx.tag, timeout: 2500,
        params: { query: admin + ' ' + sx.kw, x: center.lng, y: center.lat, radius: gr, size: 10, page: 1, sort: 'accuracy' } });
    });
  }
  return jobs;
}

/* ---------- 3-b) 카카오맵 실제 평점 조회 ----------
   카카오 로컬 검색(/v2/local/search)은 별점을 주지 않으므로, 카카오맵 상세(panel3)의
   kakaomap_review.score_set 에서 실제 별점·리뷰 수를 읽는다. 실패하면 null (가짜 평점 금지). */
var RATING_TTL = 30 * 60 * 1000;
var RATING_NEG_TTL = 60 * 1000; /* 조회 실패·리뷰 0곳은 1분만 기억해 바로 재시도 */
var RATING_CACHE = {};
var RATING_MAX = 400;
var CHAIN_RE = /메가MGC|메가커피|컴포즈|빽다방|더벤티|매머드|바나프레소|이디야|스타벅스|투썸플레이스|투썸|커피빈|할리스|탐앤탐스|엔제리너스|파스쿠찌|폴바셋|공차|배스킨라빈스|던킨|파리바게뜨|뚜레쥬르|크리스피|설빙|맥도날드|버거킹|롯데리아|KFC|맘스터치|서브웨이|이삭토스트|김밥천국|고봉민|바르다김선생|싸움의고수|한솥|본죽|명랑핫도그|탕후루|올리브영|다이소|커피베이|커피에반하다|달콤커피|카페베네|카페봄봄|커피명가|우지커피|텐퍼센트커피|스탠브루|아리스타커피|테라로사|홍콩다방|카페마마스|요거프레소|요거트월드|쥬씨|미스터빈|커피마마퀸|카페스톤|피자스쿨|도미노피자|피자헛|파파존스|또래오래|처갓집|자담치킨|굽네|네네치킨|BBQ|BHC|교촌|슈퍼크리스피|빈스킹|땅스부대찌개|놀부|푸라닭|60계|페리카나|호식이|신전떡볶이|엽기떡볶이|삼첩분식/;

/* ---------- 카페 프랜차이즈·무인/스터디/보드게임/테이크아웃 판별 (느좋 카페 제외 기준) ----------
   · 명시적 프랜차이즈 브랜드 + 카카오 카테고리 말단이 브랜드명인 경우('카페 > 커피전문점 > 스타벅스')
   · 무인카페·스터디카페·보드게임카페·PC카페·만화카페·단순 테이크아웃 매장 */
var CAFE_FRANCHISE_RE = /스타벅스|투썸플레이스|투썸|이디야|할리스|메가MGC|메가커피|컴포즈|빽다방|더벤티|매머드|바나프레소|커피빈|폴바셋|파스쿠찌|탐앤탐스|엔제리너스|커피베이|커피에반하다|달콤커피|카페베네|카페봄봄|커피명가|우지커피|텐퍼센트커피|스탠브루|아리스타커피|테라로사|홍콩다방|카페마마스|공차|요거프레소|요거트월드|쥬씨|미스터빈|커피마마퀸|카페스톤|커피할매|백억커피|더카페/;
var CAFE_GENERIC_LEAF_RE = /^(카페|커피전문점|커피 ?전문점|디저트카페|테마카페|갤러리카페|라이브카페|북카페|독서카페|애견카페|동물카페|보드게임카페|만화카페|룸카페|키즈카페|인터넷카페|PC카페|스터디카페|무인카페|브런치카페|한옥카페|루프탑카페|베이커리|제과|제과점|빵집|다방|찻집|전통차|와플|도넛|아이스크림|빙수|케이크|마카롱|타르트|츄러스|호프|요리주점|일본식주점|이자카야|포차|주점|술집|펍|와인바|칵테일바|바|디저트|음료|스무디|버블티)$/;
var CAFE_NO_SEAT_RE = /무인|스터디\s?카페|스터디\s?룸|보드게임|PC\s?방|피씨방|피시방|만화\s?카페|만화방|키즈\s?카페|룸\s?카페|셀프\s?카페|테이크\s?아웃|테이크아웃|포장\s?전문|픽업\s?전문|드라이브\s?스루|자판기|24시간?\s?무인/;
function isFranchiseCafe(p) {
  if (!p) return false;
  var nm = String(p.name || p.place_name || '');
  var cn = String(p.category_name || '');
  var hay = nm + ' ' + cn;
  if (CHAIN_RE.test(hay) || CAFE_FRANCHISE_RE.test(hay)) return true;
  var parts = cn.split('>').map(function(s) { return s.trim(); }).filter(Boolean);
  if (parts.length >= 3 && /카페|커피/.test(parts[1] || '')) {
    var leaf = parts[parts.length - 1];
    if (leaf && !CAFE_GENERIC_LEAF_RE.test(leaf)) {
      /* 카테고리 말단 브랜드명이 상호에도 들어 있을 때만 프랜차이즈로 본다 */
      var lb = leaf.replace(/\s+/g, '').toLowerCase();
      if (lb && nm.replace(/\s+/g, '').toLowerCase().indexOf(lb) >= 0) return true;
    }
  }
  return false;
}
function isNoSeatCafe(p) {
  if (!p) return false;
  return CAFE_NO_SEAT_RE.test(String(p.name || '') + ' ' + String(p.category_name || ''));
}
/* 카페 탭 정렬용 감점: 프랜차이즈는 도심에서도 완만하게(-1점)만 뒤로 밀고,
   읍·면·리 소규모 지역에서는 감점하지 않아 거리·평점순으로 자연스럽게 뜨게 한다.
   ✨ 느좋 배지에서는 강제로 제외된다(applyCafeFeelGood). */
function cafeDemoteScore(p, smallTown) {
  if (!p || p.cat !== 'cafe') return 0;
  if (isNoSeatCafe(p)) return smallTown ? -1.5 : -4;
  if (isFranchiseCafe(p)) return smallTown ? 0 : -1.0;
  return 0;
}
/* 스페셜티·로스터리·베이커리·한옥·루프탑·브런치·디저트·뷰 특화 라벨 */
function cafeSpecialtyOf(p) {
  if (!p) return '';
  var nm = String(p.name || '');
  var cn = String(p.category_name || '');
  var txt = nm + ' ' + cn + ' ' + String(p.menu || '');
  if (/로스터리|로스팅|핸드드립|스페셜티|싱글\s?오리진|원두\s?직접/.test(txt)) return '로스터리';
  if (/한옥/.test(txt)) return '한옥';
  if (/루프탑|옥상|테라스/.test(txt)) return '루프탑';
  if (/베이커리|제과점|빵집/.test(cn) || /베이커리|빵집|제과/.test(nm)) return '베이커리';
  if (/브런치/.test(txt)) return '브런치';
  if (/디저트카페/.test(cn) || /디저트|케이크|마카롱|타르트|푸딩|빙수|도넛|와플/.test(nm)) return '디저트';
  if (/뷰|전망|오션|한강|바다|호수|정원/.test(nm)) return '뷰';
  return '';
}

/* ---------- 카카오맵 panel3 open_hours 실제 영업시간 파싱 ----------
   가짜 영업시간은 만들지 않는다. panel3 응답에 open_hours 가 있을 때만 표시한다.
   · headline.code: OPEN | CLOSED | DAY_OFF | BREAK_TIME 등
   · week_from_today.week_periods[].days[] 중 is_highlight:true 가 오늘(패널 기준 KST 날짜) */
function kstMinutesNow() {
  var now = new Date();
  var k = new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 9 * 3600000);
  return k.getHours() * 60 + k.getMinutes();
}
function hhmmToMin(s) {
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  var h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
  if (!isFinite(h) || !isFinite(mi)) return null;
  if (h === 24 && mi === 0) return 1440;
  return h * 60 + mi;
}
function parseTimeRange(txt) {
  var s = String(txt || '');
  if (/24\s*시간|종일|상시/.test(s) && !/\d{1,2}:\d{2}/.test(s)) return { allDay: true };
  var m = /(\d{1,2}:\d{2})\s*(?:~|-|–|—|부터)\s*(\d{1,2}:\d{2})/.exec(s);
  if (!m) return null;
  var a = hhmmToMin(m[1]), b = hhmmToMin(m[2]);
  if (a === null || b === null) return null;
  return { start: a, end: b };
}
function parseOpenHours(oh) {
  if (!oh || typeof oh !== 'object') return null;
  var headline = oh.headline || {};
  var week = (oh.week_from_today && Array.isArray(oh.week_from_today.week_periods)) ? oh.week_from_today.week_periods : null;
  var today = null;
  if (week) {
    for (var i = 0; i < week.length && !today; i++) {
      var days = week[i] && week[i].days;
      if (!Array.isArray(days)) continue;
      for (var j = 0; j < days.length; j++) {
        if (days[j] && days[j].is_highlight) { today = days[j]; break; }
      }
    }
    if (!today) {
      for (var r = 0; r < week.length && !today; r++) {
        var d0 = week[r] && week[r].days && week[r].days[0];
        if (d0) today = d0;
      }
    }
  }
  var hoursText = '', breakText = '', offToday = false, allDay = false;
  var openRanges = [], breakRanges = [];
  if (today) {
    if (today.off_days_desc && !today.on_days) {
      offToday = true; hoursText = String(today.off_days_desc || '휴무일');
    } else if (today.on_days) {
      hoursText = String(today.on_days.start_end_time_desc || '').trim();
      var rg = parseTimeRange(hoursText);
      if (rg && rg.allDay) allDay = true;
      else if (rg) openRanges.push(rg);
      var bts = Array.isArray(today.on_days.break_times_desc) ? today.on_days.break_times_desc : [];
      bts.forEach(function(bt) {
        var brg = parseTimeRange(bt);
        if (brg && !brg.allDay) {
          breakRanges.push(brg);
          var clean = String(bt).replace(/\s*브레이크\s*타임\s*/g, '').trim();
          if (clean) breakText = breakText ? (breakText + ' / ' + clean) : clean;
        }
      });
    }
  }
  if (!hoursText && headline.display_text) {
    hoursText = String(headline.display_text) + (headline.display_text_info ? ' (' + headline.display_text_info + ')' : '');
  }
  if (!hoursText && !headline.code) return null;
  return {
    hoursText: hoursText || null,
    breakText: breakText || null,
    offToday: offToday,
    allDay: allDay,
    openRanges: openRanges,
    breakRanges: breakRanges,
    headlineCode: headline.code ? String(headline.code) : null,
    openInfo: headline.display_text_info ? String(headline.display_text_info) : null
  };
}
function statusFromSchedule(v, nowMin) {
  if (!v) return { isOpenNow: null, openStatusText: null };
  if (v.offToday) return { isOpenNow: false, openStatusText: '🔴 오늘 휴무' };
  if (v.allDay) return { isOpenNow: true, openStatusText: '🟢 영업중' };
  var ranges = Array.isArray(v.openRanges) ? v.openRanges : [];
  if (ranges.length) {
    var inRange = ranges.some(function(r) {
      if (r.start === r.end) return true;
      if (r.end > r.start) return nowMin >= r.start && nowMin < r.end;
      return nowMin >= r.start || nowMin < r.end; /* 자정 넘김(17:00~01:00) */
    });
    var breaks = Array.isArray(v.breakRanges) ? v.breakRanges : [];
    var inBreak = breaks.some(function(r) {
      if (r.end > r.start) return nowMin >= r.start && nowMin < r.end;
      return nowMin >= r.start || nowMin < r.end;
    });
    if (inBreak) return { isOpenNow: false, openStatusText: '🟡 브레이크타임' };
    if (inRange) return { isOpenNow: true, openStatusText: '🟢 영업중' };
    return { isOpenNow: false, openStatusText: '🔴 영업종료' };
  }
  var code = String(v.headlineCode || '');
  if (code === 'OPEN') return { isOpenNow: true, openStatusText: '🟢 영업중' };
  if (code === 'DAY_OFF') return { isOpenNow: false, openStatusText: '🔴 오늘 휴무' };
  if (code === 'BREAK_TIME') return { isOpenNow: false, openStatusText: '🟡 브레이크타임' };
  if (code === 'CLOSED' || code === 'PREPARING') return { isOpenNow: false, openStatusText: '🔴 영업종료' };
  return { isOpenNow: null, openStatusText: null };
}
/* ---------- 카카오맵 panel3 실제 방문자 리뷰 추출 (최대 3개 · 없으면 빈 배열 · 가짜 리뷰 금지) ---------- */
function cleanReviewText(s, maxLen) {
  var t = String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (maxLen && t.length > maxLen) t = t.slice(0, maxLen).replace(/\s+\S*$/, '') + '…';
  return t;
}
function parseReviews(body, placeId) {
  if (!body) return [];
  var out = [];
  var km = (body.kakaomap_review && Array.isArray(body.kakaomap_review.reviews)) ? body.kakaomap_review.reviews : [];
  km.forEach(function(r) {
    if (!r) return;
    var txt = cleanReviewText(r.contents, 160);
    if (!txt) return;
    var st = parseFloat(r.star_rating);
    out.push({
      source: 'kakaomap',
      rating: (isFinite(st) && st > 0) ? Math.min(5, Math.round(st * 10) / 10) : null,
      text: txt,
      date: String(r.registered_at || r.updated_at || '').slice(0, 10) || null,
      author: (r.meta && r.meta.owner && r.meta.owner.nickname) ? String(r.meta.owner.nickname) : null,
      url: 'https://place.map.kakao.com/' + encodeURIComponent(placeId)
    });
  });
  /* 카카오맵 방문자 리뷰를 우선(최신순), 부족하면 블로그 리뷰 스니펫으로 최대 3개 채움 */
  out.sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
  out = out.slice(0, 3);
  if (out.length < 3 && body.blog_review && Array.isArray(body.blog_review.reviews)) {
    var blogs = [];
    body.blog_review.reviews.forEach(function(r) {
      if (!r) return;
      var title = cleanReviewText(r.title, 80);
      var content = cleanReviewText(r.contents, 140);
      var txt = (title && content && content.indexOf(title) !== 0) ? (title + ' — ' + content) : (title || content);
      if (!txt) return;
      blogs.push({
        source: 'blog',
        rating: null,
        text: txt.length > 180 ? txt.slice(0, 180) + '…' : txt,
        date: String(r.registered_at || '').slice(0, 10) || null,
        author: r.author ? String(r.author) : null,
        url: r.origin_url || ('https://place.map.kakao.com/' + encodeURIComponent(placeId))
      });
    });
    blogs.sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
    out = out.concat(blogs.slice(0, 3 - out.length));
  }
  return out.slice(0, 3);
}

/* ---------- 카카오맵 panel3 공식 업체 사진 추출 ----------
   photos.photos[] 의 매장주 제공(MYSTORE) → 카카오맵 리뷰사진(KMAPREVIEW) 순서.
   언론사·뉴스 도메인 이미지는 공식 사진이라도 제외한다. */
var PHOTO_BLOCK_RE = /hankyung|mk\.co\.kr|chosun|joongang|donga|yna\.|sedaily|edaily|fnnews|newsis|mt\.co\.kr|asiae|heraldcorp|khan\.|hani\.|ilbo|daily|news|press/i;
function pickPanelPhoto(body) {
  var list = (body && body.photos && Array.isArray(body.photos.photos)) ? body.photos.photos : [];
  var order = ['MYSTORE', 'VENDOR', 'KMAPREVIEW'];
  for (var w = 0; w < order.length; w++) {
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || p.type !== order[w]) continue;
      if (p.media_type && p.media_type !== 'PHOTO') continue;
      var u = String(p.url || '');
      if (!/^https?:\/\//i.test(u)) continue;
      if (u.indexOf('http://') === 0) u = 'https://' + u.slice(7);
      if (PHOTO_BLOCK_RE.test(u)) continue;
      return u;
    }
  }
  var main = (body && body.summary && body.summary.main_photo_url) ? String(body.summary.main_photo_url) : '';
  if (main && /^https?:\/\//i.test(main) && !PHOTO_BLOCK_RE.test(main) && !/blog|postfiles|kakaocdn\.net\/dn/i.test(main)) {
    return main.indexOf('http://') === 0 ? ('https://' + main.slice(7)) : main;
  }
  return '';
}
/* panel3 의 한국관광협회중앙회 호텔등급(gov_certifications) + 추가 태그 */
/* panel3 의 시설 정보: store_facility_icons(무료주차·휠체어사용 등) + 편의시설 아이콘 + 태그 */
function parseStayFacilities(body) {
  var out = [], seen = {};
  function add(t) {
    t = String(t || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 16) return;
    if (/불가|없음|없습니다|금연|흡연실/.test(t)) return;
    var k = t.replace(/\s+/g, '');
    if (seen[k]) return;
    seen[k] = 1; out.push(t);
  }
  var pai = (body && body.place_add_info) || {};
  var icons = Array.isArray(pai.store_facility_icons) ? pai.store_facility_icons : [];
  icons.forEach(function(x) { if (x && x.text) add(x.text); });
  var fdi = Array.isArray(pai.full_detail_infos) ? pai.full_detail_infos : [];
  fdi.forEach(function(sec) {
    var title = String((sec && sec.title) || '');
    if (!/편의|시설|주차|부대|서비스/.test(title)) return;
    (Array.isArray(sec.items) ? sec.items : []).forEach(function(it) {
      var ic = (it && it.icon) || {};
      if (ic.text) add(ic.text);
      ((it && it.contents) || []).forEach(function(c) { if (c && c.label) add(c.label); });
    });
  });
  var tags = Array.isArray(pai.tags) ? pai.tags : [];
  tags.forEach(function(t) { add(t); });
  return out.slice(0, 14);
}
function parseHotelGrade(body) {
  var list = (body && (body.gov_certifications || body.certification_infos)) || [];
  var grade = null, gradeText = '';
  if (Array.isArray(list)) {
    list.forEach(function(g) {
      var t = String((g && g.title) || '');
      var m = /호텔등급\s*(\d)\s*성급/.exec(t) || /(\d)\s*성급/.exec(t);
      if (m) {
        var n = parseInt(m[1], 10);
        if (n >= 1 && n <= 5 && (grade === null || n > grade)) { grade = n; gradeText = t; }
      } else if (/특급/.test(t) && (grade === null || grade < 5)) {
        grade = grade || 5; gradeText = t;
      }
    });
  }
  var tags = (body && body.place_add_info && Array.isArray(body.place_add_info.tags)) ? body.place_add_info.tags.map(String) : [];
  return { hotelGrade: grade, hotelGradeText: gradeText || (grade ? grade + '성급' : null), stayTags: tags, stayFacilities: parseStayFacilities(body) };
}
function withCurrentStatus(v) {
  if (!v) return v;
  var st = statusFromSchedule(v, kstMinutesNow());
  var out = {};
  Object.keys(v).forEach(function(k) { out[k] = v[k]; });
  out.isOpenNow = st.isOpenNow;
  out.openStatusText = st.openStatusText;
  return out;
}

async function kakaoMapRating(placeId, ms) {
  var now = Date.now();
  var hit = RATING_CACHE[placeId];
  if (hit) {
    var ttl = (hit.v && (hit.v.rating !== null || hit.v.hoursText)) ? RATING_TTL : RATING_NEG_TTL;
    if ((now - hit.t) < ttl) return { v: withCurrentStatus(hit.v), diag: { id: placeId, cached: true } };
  }
  var url = 'https://place.map.kakao.com/places/panel3/' + encodeURIComponent(placeId);
  var v = null;
  var diag = { id: placeId, status: null, err: '' };
  try {
    var r = await withTimeout(fetch(url, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'appVersion': '6.6.0',
        'pf': 'PC',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Referer': 'https://place.map.kakao.com/' + placeId
      }
    }), ms || 1500);
    diag.status = r.status;
    if (r.ok) {
      var body = null;
      try { body = await r.json(); } catch (e) { body = null; diag.err = 'bad_json'; }
      if (body) {
        var ps = body.kakaomap_review && body.kakaomap_review.score_set;
        diag.review = !!ps;
        if (!ps) diag.msg = String(body.msg || body.gw_error_message || Object.keys(body).slice(0, 6).join(',')).slice(0, 120);
        var cnt = ps ? (parseInt(ps.review_count, 10) || 0) : 0;
        var avg = ps ? parseFloat(ps.average_score) : NaN;
        var blog = body.blog_review ? (parseInt(body.blog_review.review_count, 10) || 0) : 0;
        var oh = body.open_hours ? parseOpenHours(body.open_hours) : null;
        var photoUrl = pickPanelPhoto(body);
        var hg = parseHotelGrade(body);
        var gc = parseGovCerts(body);
        var rvs = parseReviews(body, placeId);
        diag.hours = !!oh;
        diag.reviews = rvs.length;
        v = {
          rating: (cnt > 0 && isFinite(avg) && avg > 0) ? Math.round(avg * 10) / 10 : null,
          reviewCount: cnt,
          blogReviewCount: blog,
          reviews: rvs,
          photoUrl: photoUrl || null,
          hotelGrade: hg.hotelGrade,
          hotelGradeText: hg.hotelGradeText,
          stayTags: hg.stayTags,
          stayFacilities: hg.stayFacilities,
          govCerts: gc,
          hoursText: oh ? oh.hoursText : null,
          breakText: oh ? oh.breakText : null,
          openInfo: oh ? oh.openInfo : null,
          offToday: oh ? !!oh.offToday : false,
          allDay: oh ? !!oh.allDay : false,
          openRanges: oh ? oh.openRanges : [],
          breakRanges: oh ? oh.breakRanges : [],
          headlineCode: oh ? oh.headlineCode : null
        };
      }
    } else {
      try { var t = await r.text(); diag.msg = String(t).slice(0, 140); } catch (e) { diag.err = diag.err || 'body_read_fail'; }
    }
  } catch (e) { diag.err = String((e && e.message) || e).slice(0, 80); }
  if (v) {
    var keys = Object.keys(RATING_CACHE);
    if (keys.length > RATING_MAX) delete RATING_CACHE[keys[0]];
    RATING_CACHE[placeId] = { t: now, v: v };
  }
  return { v: withCurrentStatus(v), diag: diag };
}

/* 숙소는 종류별(호텔·모텔·펜션)로 돌아가며 상위 45곳을 골라 평점·사진·시설·등급을 고르게 붙인다 */
function pickStayRatingTargets(out, cap, tier) {
  cap = cap || 60;
  function distOf(p) { return (p.distance === null || p.distance === undefined || !isFinite(p.distance)) ? 1e9 : p.distance; }
  var sorted = out.slice().sort(function(a, b) {
    if (tier === 'premium') {
      var pa = stayPremiumLikely(a) ? 0 : 1, pb = stayPremiumLikely(b) ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    var da = distOf(a), db = distOf(b);
    if (da !== db) return da - db;
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
  });
  if (tier === 'premium') return sorted.slice(0, cap);
  if (tier === 'budget' || tier === 'mid') {
    /* 호텔 후보의 호텔등급을 먼저 확인해 4·5성급·특급 브랜드가 가성비/적당히에 섞이지 않게 한다 */
    var htl = [], rest = [];
    sorted.forEach(function(p) {
      var k = p.stayKind || stayKindOf(p);
      if (k === 'hotel') htl.push(p); else rest.push(p);
    });
    return htl.concat(rest).slice(0, cap);
  }
  var buckets = { hotel: [], motel: [], pension: [] };
  sorted.forEach(function(p) {
    var k = p.stayKind || stayKindOf(p);
    (buckets[k] || buckets.motel).push(p);
  });
  var picked = [], i = 0;
  while (picked.length < cap) {
    var added = false;
    ['hotel', 'motel', 'pension'].forEach(function(k) {
      if (picked.length < cap && buckets[k][i]) { picked.push(buckets[k][i]); added = true; }
    });
    if (!added) break;
    i++;
  }
  return picked;
}
/* 상위 20~24곳을 골라 조회: 식당·카페 후보를 넓게 잡아 코스에 뽑히는 곳에 평점·영업시간이 빠지지 않게 한다 */
function pickRatingTargets(out, cat, cap, tier) {
  cap = cap || 24;
  if (cat === 'stay') return pickStayRatingTargets(out, cap, tier);
  var byCat = {};
  out.forEach(function(p) { (byCat[p.cat] || (byCat[p.cat] = [])).push(p); });
  function order(list) {
    return list.slice().sort(function(a, b) {
      if (cat === 'solo') {
        var sa = soloRankScore(a), sb = soloRankScore(b);
        if (sa !== sb) return sb - sa;
      }
      if (cat === 'cafe') {
        /* 카페 탭: 블로그·감성 매칭 또는 특화(로스터리·베이커리·한옥·디저트 등) 후보를 먼저 평점 조회 */
        var ca = (a._nicafeHit ? 1 : 0) + (cafeSpecialtyOf(a) ? 1 : 0);
        var cb = (b._nicafeHit ? 1 : 0) + (cafeSpecialtyOf(b) ? 1 : 0);
        if (ca !== cb) return cb - ca;
      }
      var fa = funScoreOf(a), fb = funScoreOf(b);
      if (fa !== fb) return fb - fa;
      var ra = a._refScore || 0, rb = b._refScore || 0;
      if (ra !== rb) return rb - ra;
      /* 여러 검색어에 반복 노출된 곳(동네 핵심 가게)을 평점 조회 우선순위로 올린다 */
      if (cat === 'all' || cat === 'food' || cat === 'cafe') {
        var ha = Math.min(4, a._hits || 1), hb = Math.min(4, b._hits || 1);
        if (ha !== hb) return hb - ha;
      }
      var da = a.distance === null ? 1e9 : a.distance;
      var db = b.distance === null ? 1e9 : b.distance;
      if (da !== db) return da - db;
      return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
    });
  }
  var quotas;
  if (cat === 'stay') quotas = { stay: cap };
  else if (cat === 'all') quotas = { food: 16, cafe: 8, play: 5, see: 3 };
  else if (cat === 'food') quotas = { food: 40 };
  else if (cat === 'cafe') quotas = { cafe: 40 };
  else if (cat === 'play') quotas = { play: 30 };
  else if (cat === 'see') quotas = { see: 30, cinema: 6 };
  else if (cat === 'event') quotas = { event: 24 };
  else if (cat === 'cinema') quotas = { cinema: cap };
  else if (cat === 'walk') quotas = { walk: 30, cafe: 6, food: 2 };
  else if (cat === 'solo') quotas = { solo: cap };
  else { quotas = {}; quotas[cat] = cap; }
  var picked = [], seen = {};
  function take(k, n) {
    var list = order(byCat[k] || []);
    var cnt = 0;
    for (var i = 0; i < list.length && cnt < n && picked.length < cap; i++) {
      var p = list[i];
      if (seen[p.id]) continue;
      seen[p.id] = 1; picked.push(p); cnt++;
    }
  }
  Object.keys(quotas).forEach(function(k) { take(k, quotas[k]); });
  ['food', 'cafe', 'play', 'see', 'stay', 'event', 'cinema', 'walk'].forEach(function(k) {
    if (picked.length >= cap) return;
    take(k, cap - picked.length);
  });
  return picked;
}

/* 정렬용: 실제 평점이 높고 리뷰가 많을수록 높은 점수
   - 리뷰가 너무 적은 5.0 은 4.0 쪽으로 수렴(베이지안 보정)시켜 소수 리뷰 후기가 1등을 차지하지 않게 한다
   - 평점 3.5 미만은 음수로 내려 미조회 식당보다 뒤로 보낸다 */
function ratingScoreOf(p, smallTown) {
  var sig = Number(p.signal || 0) || 0;
  var blog = Number(p.blogReviewCount || 0) || 0;
  var blogScore = blog > 0 ? Math.min(0.5, 0.18 * Math.log(blog + 1) / Math.LN10 + 0.12) : 0;
  if (p.rating === null || p.rating === undefined) {
    /* 별점이 아직 없는 동네 가게(프랜차이즈·분식·회관·국밥 등)가 무조건 최하위로 밀리지 않도록
       상권 중심·반복 검색 노출·블로그 리뷰 신호를 반영한다 */
    return 0.3 + blogScore * 0.7 + sig * (smallTown ? 1.05 : 0.35);
  }
  var r = Number(p.rating);
  if (!isFinite(r) || r <= 0) return 0.3 + blogScore * 0.7 + sig * (smallTown ? 1.05 : 0.35);
  var cnt = Math.max(0, Number(p.reviewCount || 0) || 0);
  var wr = (r * cnt + 4.0 * 15) / (cnt + 15);   /* 리뷰 15개 분량의 4.0점 사전분포로 보정 */
  var s = (wr - 3.3) + Math.min(1.6, Math.log(cnt + 1) / Math.LN10) * 0.45;
  s += blogScore * 0.6 + sig * (smallTown ? 0.8 : 0.25);
  if (r < 3.5) s -= 1.2;   /* 저평점은 미조회(0)보다 뒤로 */
  /* 프랜차이즈는 도심에서도 완만하게(-1점)만 감점, 읍·면·리 소규모 지역에서는 감점 없음 */
  if (!smallTown && CHAIN_RE.test((p.name || '') + ' ' + (p.category_name || ''))) s -= 1.0;
  return s;
}

/* ---------- 3-c) 지자체 공공 인증(gov_certifications) · 교차 검증(웹/블로그) · 실시간 행사 보강 ---------- */
function parseGovCerts(body) {
  var list = (body && (body.gov_certifications || body.certification_infos)) || [];
  var out = [], seen = {};
  if (Array.isArray(list)) {
    list.forEach(function(g) {
      if (!g) return;
      var t = String((typeof g === 'string') ? g : (g.title || g.name || g.text || '')).trim();
      if (!t) return;
      var key = t.replace(/\s+/g, '');
      if (seen[key]) return;
      seen[key] = 1;
      out.push({ title: t, source: String((g && g.source_name) || ''), text: String((g && g.text) || '').slice(0, 120) });
    });
  }
  return out;
}
function kstNowDate() {
  var now = new Date();
  return new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 9 * 3600000);
}
function kstYearMonth() {
  var k = kstNowDate();
  return k.getFullYear() + '년 ' + (k.getMonth() + 1) + '월';
}
function stripHtmlText(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, function(m, n) { var c = parseInt(n, 10); return (c > 0 && c < 1114112) ? String.fromCharCode(c) : ' '; }).replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
var EVENT_SPAM_RE = /(광고|제휴|쿠폰|대출|카지노|바카라|토토|먹튀|성인|도박|비아그라|유흥|룸싸롱|대리운전|보험료|렌탈|수익|부업|재테크|주식리딩|코인|비트코인|무료상담|출장|안마|휴대폰|요금제|인터넷가입|다이어트보조|한의원|치과|임플란트)/;
/* 행사·전시 웹검색에 섞여 드는 지자체 입찰·용역 공고문(축제 입찰공고 등)은 행사가 아니므로 제외 */
var PROCURE_NOTICE_RE = /입찰\s*공고|입찰공고|나라장터|개찰\s*일시|제안요청서|사전규격|수의계약|계약체결|낙찰|견적요청|용역\s*입찰|공사\s*입찰|구매\s*입찰|협상에\s*의한\s*계약|\d+\s*건\s*(외|입찰)/;
/* 행사·전시 웹검색 공용 잡음 차단 —
   · 문서/첨부파일(.pdf·.hwp 등) URL·제목, 20190228_2738... 같은 파일명 제목
   · go.kr 등 지자체·공공기관 게시판 첨부/공고
   · '가볼만한곳 - 인기순위' · '총정리' · 'TOP 10' · 'BEST 7' · '추천 5곳' 같은 목록/랭킹 낚시 글 */
var DOC_EXT_RE = /\.(?:pdf|hwp|hwpx|docx?|xlsx?|pptx?|zip)(?![a-z0-9])/i;
var DOC_FILENAME_TITLE_RE = /^\s*\d{6,8}[_\-\s]\d{3,}/;
var ADMIN_BOARD_URL_RE = /fileUpload|atchFile|fileDown|filedown|file_download|download\.do|down\.do|bbs\/.*(?:view|down)|board\/.*(?:view|down)/i;
var WEB_BLOCK_DOMAIN_RE = /namu\.wiki|dcinside\.com|fmkorea|todayhumor|ppomppu|instiz|theqoo|dogdrip|82cook|mlbpark|humoruniv|slrclub|soonwidot|rank\/board\.php/i;
var WEB_LISTICLE_RE = /인기\s*순위|순위\s*(?:닷|top\b|\d)|가볼만한곳\s*[-–—:|]?\s*(?:인기|순위|추천|베스트|top|\d)|가볼만한\s*곳\s*[-–—:|]?\s*인기|BEST\s*\d+|\bTOP\s*\d+|총정리|한눈에|모아\s*보는|모음|정리\s*모음|추천\s*\d+\s*(?:곳|선)|베스트\s*\d+|\d+\s*선\s*(?:추천|정리)|\d+\s*곳(?:$|[\s,·|])/i;
var WEB_RETAIL_NOISE_RE = /마켓\s*리서치|마켓\s*리포트|슈퍼마켓|대형마트|하나로마트|코스트코|이마트|롯데마트|홈플러스/;
function urlHostOf(url) {
  var u = String(url || '').trim();
  if (!u) return '';
  try { return (new URL(u)).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) {
    var mm = /^[a-z][a-z0-9+.-]*:\/\/([^\/?#]+)/i.exec(u);
    return mm ? mm[1].toLowerCase().replace(/^www\./, '') : '';
  }
}
function webResultNoise(url, title, host) {
  var u = String(url || '');
  var tt = String(title || '').trim();
  var h = String(host || urlHostOf(u)).toLowerCase();
  /* 1) 문서·첨부파일 확장자/파일명 제목 */
  if (DOC_EXT_RE.test(u) || DOC_EXT_RE.test(tt)) return true;
  if (DOC_FILENAME_TITLE_RE.test(tt)) return true;
  if (/(?:^|[\/_\-\s])\d{8}[_\-]\d{4,}/.test(tt)) return true;
  /* 2) go.kr 행정 게시판·첨부 URL, 커뮤니티·랭킹 사이트 */
  if (/(?:^|\.)go\.kr$/.test(h)) return true;
  if (ADMIN_BOARD_URL_RE.test(u)) return true;
  if (WEB_BLOCK_DOMAIN_RE.test(u.toLowerCase())) return true;
  /* 3) 목록/랭킹 낚시 글·마트/마켓리서치 잡음 */
  if (WEB_LISTICLE_RE.test(tt)) return true;
  if (WEB_RETAIL_NOISE_RE.test(tt)) return true;
  return false;
}
function hashKey(s) {
  var h = 2166136261;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function normalizeEventKey(s) {
  return stripHtmlText(s).replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, '').replace(/\s+/g, '').replace(/[^\w가-힣]/g, '').toLowerCase().slice(0, 40);
}
function normalizeNameKey(s) {
  return String(s || '').replace(/\s+/g, '').replace(/[^\w가-힣]/g, '').toLowerCase();
}
function kstTodayIso() {
  var k = kstNowDate();
  function p(n) { return n < 10 ? ('0' + n) : String(n); }
  return k.getFullYear() + '-' + p(k.getMonth() + 1) + '-' + p(k.getDate());
}
function ymdStr(y, m, d) {
  y = +y; m = +m; d = +d;
  /* 2019년 같은 과거 연도 기간도 버리지 않고 그대로 파싱해 expired 판정에 쓰도록 1990년부터 허용 */
  if (!(y >= 1990 && y <= 2099 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  return y + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
}
function inferEventYear(m, d, nowK) {
  var y = nowK.getFullYear();
  var nowT = Date.UTC(nowK.getFullYear(), nowK.getMonth(), nowK.getDate());
  var t = Date.UTC(y, m - 1, d);
  /* 45일 넘게 과거로 잡히면 내년 행사로 본다 (예: 12월 글의 '1.5') */
  if (t < nowT - 45 * 86400000) y += 1;
  return y;
}
/* 본문·제목에 올해 이전 연도만 명시돼 있으면 연도 없는 날짜·종료일은 그 해로 본다
   (예: '2019. 2. 23. ~ 3.31.'의 종료일을 2027년으로 착각하지 않도록) */
function pastBaseYearOf(t, nowK) {
  var curY = nowK.getFullYear();
  var ms = String(t || '').match(/(?:19|20)\d{2}/g) || [];
  var maxY = 0;
  for (var i = 0; i < ms.length; i++) {
    var y = +ms[i];
    if (y < 1990 || y > curY + 3) continue;
    if (y >= curY) return 0; /* 올해·내년 연도가 함께 있으면 과거 기준 연도를 강제하지 않는다 */
    if (y > maxY) maxY = y;
  }
  return maxY;
}
function nearestPrecedingYear(str, idx) {
  var before = String(str || '').slice(Math.max(0, idx - 80), idx);
  var re = /(?:19|20)\d{2}/g, mm, last = 0;
  while ((mm = re.exec(before))) {
    var y = +mm[0];
    if (y >= 1990 && y <= 2099) last = y;
  }
  return last;
}
/* 행사 기간 파싱 (KST 오늘 기준)
   반환: { from, to, expired, hasDate }
   · YYYY.MM.DD~YYYY.MM.DD / MM.DD~MM.DD / M월 D일~M월 D일 / ~12/18 / 12월 15일까지
   · 종료일이 오늘(KST)보다 이전이거나 '성황리 종료·지난·마감됨' 같은 문구가 있으면 expired=true */
function parseEventPeriod(text) {
  var t = String(text || '').replace(/\u00a0/g, ' ');
  var nowK = kstNowDate();
  var today = kstTodayIso();
  var ivs = [];
  var m;
  var pastBase = pastBaseYearOf(t, nowK);
  function inferFor(mo, dy) {
    return pastBase ? pastBase : inferEventYear(mo, dy, nowK);
  }
  /* 1) YYYY.MM.DD ~ [YYYY.]MM.DD  (날짜 뒤 마침표 표기 '2019. 2. 23. ~ 3.31.'도 인식)
        종료일 연도가 생략되면 시작 연도를 그대로 따르고, 월·일이 거꾸로일 때만 해를 넘긴다 */
  var reFull = /(20\d{2})\s*(?:년\s*|[.\-\/]\s*)(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*\.?\s*(?:~|∼|-|–|—|부터|to)\s*(?:(20\d{2})\s*(?:년\s*|[.\-\/]\s*))?(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*\.?/g;
  while ((m = reFull.exec(t))) {
    var fy = +m[1], fm = +m[2], fd = +m[3], ty = m[4] ? +m[4] : +m[1], tm = +m[5], td = +m[6];
    if (!m[4] && (tm < fm || (tm === fm && td < fd))) ty = fy + 1;
    var fa = ymdStr(fy, fm, fd), ea = ymdStr(ty, tm, td);
    if (fa && ea && fa <= ea) ivs.push({ from: fa, to: ea });
  }
  var tNoFull = t.replace(reFull, ' ');
  /* 2) MM.DD ~ MM.DD / MM/DD ~ MM/DD (연도 없음) */
  var reMd = /(?:^|[^\d.])(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*\.?\s*(?:~|∼|-|–|—|부터|to)\s*(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*\.?(?!\d)/g;
  while ((m = reMd.exec(tNoFull))) {
    var fm2 = +m[1], fd2 = +m[2], tm2 = +m[3], td2 = +m[4];
    if (fm2 < 1 || fm2 > 12 || tm2 < 1 || tm2 > 12 || fd2 < 1 || fd2 > 31 || td2 < 1 || td2 > 31) continue;
    var fy2 = inferFor(fm2, fd2);
    var ty2 = (tm2 < fm2 || (tm2 === fm2 && td2 < fd2)) ? (fy2 + 1) : fy2;
    var fb = ymdStr(fy2, fm2, fd2), eb = ymdStr(ty2, tm2, td2);
    if (fb && eb && fb <= eb) ivs.push({ from: fb, to: eb });
  }
  var tNoMd = tNoFull.replace(reMd, ' ');
  /* 3) [YYYY년] M월 D일 ~ [M월] D일 */
  var reKo = /(?:(20\d{2})\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일\s*(?:~|∼|-|–|—|부터|to)\s*(?:(20\d{2})\s*년\s*)?(?:(\d{1,2})\s*월\s*)?(\d{1,2})\s*일/g;
  while ((m = reKo.exec(tNoMd))) {
    var fm3 = +m[2], fd3 = +m[3], tm3 = m[5] ? +m[5] : +m[2], td3 = +m[6];
    if (fm3 < 1 || fm3 > 12 || tm3 < 1 || tm3 > 12) continue;
    var fy3 = m[1] ? +m[1] : inferFor(fm3, fd3);
    var ty3 = m[4] ? +m[4] : fy3;
    if (!m[4] && (tm3 < fm3 || (tm3 === fm3 && td3 < fd3))) ty3 = fy3 + 1;
    var fc = ymdStr(fy3, fm3, fd3), ec = ymdStr(ty3, tm3, td3);
    if (fc && ec && fc <= ec) ivs.push({ from: fc, to: ec });
  }
  var tNoKo = tNoMd.replace(reKo, ' ');
  /* 4) 종료일만 있는 경우: '~12/18', '~2027.03.31', '12월 15일까지', '12.15 마감'
        앞에 과거 연도가 명시돼 있으면(예: '2019 기획전 ~ 3.31.') 그 해를 따라 종료 처리한다 */
  var endCands = [];
  var reEnd1 = /(?:~|∼)\s*(?:(20\d{2})\s*(?:년\s*|[.\-\/]\s*))?(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*\.?(?!\d)/g;
  while ((m = reEnd1.exec(tNoKo))) {
    var em = +m[2], ed = +m[3];
    if (em >= 1 && em <= 12 && ed >= 1 && ed <= 31) endCands.push({ m: em, d: ed, y: m[1] ? +m[1] : 0, idx: m.index });
  }
  var reEnd2 = /(?:(20\d{2})\s*년\s*)?(?:(\d{1,2})\s*월\s*)?(\d{1,2})\s*일\s*\.?\s*(?:까지|마감|종료|폐막)/g;
  while ((m = reEnd2.exec(tNoKo))) {
    var em2 = m[2] ? +m[2] : (nowK.getMonth() + 1), ed2 = +m[3];
    if (em2 >= 1 && em2 <= 12 && ed2 >= 1 && ed2 <= 31) endCands.push({ m: em2, d: ed2, y: m[1] ? +m[1] : 0, idx: m.index });
  }
  var reEnd3 = /(?:(20\d{2})\s*(?:년\s*|[.\-\/]\s*))?(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*\.?\s*(?:까지|마감|종료|폐막)/g;
  while ((m = reEnd3.exec(tNoKo))) {
    var em3 = +m[2], ed3 = +m[3];
    if (em3 >= 1 && em3 <= 12 && ed3 >= 1 && ed3 <= 31) endCands.push({ m: em3, d: ed3, y: m[1] ? +m[1] : 0, idx: m.index });
  }
  if (!ivs.length && endCands.length) {
    for (var ci = 0; ci < endCands.length; ci++) {
      var ecand = endCands[ci];
      var ey = ecand.y || 0;
      if (!ey) {
        var prevY = nearestPrecedingYear(t, ecand.idx);
        if (prevY && prevY < nowK.getFullYear()) ey = prevY; /* 과거 연도가 기준이면 그 해로 */
      }
      if (!ey) ey = pastBase || inferEventYear(ecand.m, ecand.d, nowK);
      var ee = ymdStr(ey, ecand.m, ecand.d);
      if (ee) ivs.push({ from: null, to: ee });
    }
  }
  var out = { from: null, to: null, expired: false, hasDate: !!ivs.length };
  if (ivs.length) {
    ivs.sort(function(a, b) { return String(a.to).localeCompare(String(b.to)); });
    out.to = ivs[ivs.length - 1].to;
    var froms = ivs.map(function(x) { return x.from; }).filter(Boolean).sort();
    out.from = froms.length ? froms[0] : null;
  }
  var endedKw = /(성황리(?:에)?\s*종료|성황리에?\s*마무리|종료\s*됐|종료됨|종료\s*되었|종료되었|이미\s*종료|운영\s*종료|막을\s*내렸|폐막했|폐막\s*됨|끝났|마감\s*됐|마감되었|지난\s*(?:\d{1,2}\s*월|달|주|해|해의|가을|겨울|여름|봄)\s*(?:열린|열렸|개최|진행|축제|행사)?|지난\s*(?:달|주|해|가을|겨울|여름|봄)\s*(?:열린|열렸|개최|진행|축제|행사))/;
  if (endedKw.test(t)) out.expired = true;
  if (out.to && out.to < today) out.expired = true;
  if (out.from && out.from < today && out.to && out.to < today) out.expired = true;
  return out;
}

function extractEventDates(text) {
  var p = parseEventPeriod(text);
  var out = {};
  if (p.from) out.from = p.from;
  if (p.to) out.to = p.to;
  return out;
}
/* ---------- 3-c-0) 행사 지역 일치 필터 ----------
   "현위치 철원인데 종로구 행사가 나오면 어떡해" — 다른 시·도/구·군 행사가 섞이지 않게
   카카오 로컬 행사는 주소에 기준 지역명이 있어야 하고, 웹·블로그 보강 행사는 제목·스니펫에
   기준 지역명이 실제로 있어야 하며 다른 지역 지명이 있으면 탈락시킨다. */
var KR_REGION_GROUPS = {
  '서울': ['서울특별시', '서울', '종로구', '중구', '용산구', '성동구', '광진구', '동대문구', '중랑구', '성북구', '강북구', '도봉구', '노원구', '은평구', '서대문구', '마포구', '양천구', '강서구', '구로구', '금천구', '영등포구', '동작구', '관악구', '서초구', '강남구', '송파구', '강동구'],
  '부산': ['부산광역시', '부산', '중구', '서구', '동구', '영도구', '부산진구', '동래구', '남구', '북구', '해운대구', '사하구', '금정구', '강서구', '연제구', '수영구', '사상구', '기장군'],
  '대구': ['대구광역시', '대구', '중구', '동구', '서구', '남구', '북구', '수성구', '달서구', '달성군', '군위군'],
  '인천': ['인천광역시', '인천', '중구', '동구', '미추홀구', '연수구', '남동구', '부평구', '계양구', '서구', '강화군', '옹진군'],
  '광주': ['광주광역시', '광주', '동구', '서구', '남구', '북구', '광산구'],
  '대전': ['대전광역시', '대전', '동구', '중구', '서구', '유성구', '대덕구'],
  '울산': ['울산광역시', '울산', '중구', '남구', '동구', '북구', '울주군'],
  '세종': ['세종특별자치시', '세종시'],
  '경기': ['경기도', '수원시', '성남시', '고양시', '용인시', '부천시', '안산시', '안양시', '화성시', '평택시', '파주시', '김포시', '광명시', '군포시', '하남시', '오산시', '이천시', '안성시', '의정부시', '남양주시', '구리시', '포천시', '양주시', '동두천시', '과천시', '여주시', '연천군', '가평군', '양평군', '광주시', '시흥시', '분당구', '수정구', '중원구', '덕양구', '일산동구', '일산서구', '기흥구', '수지구', '처인구', '단원구', '상록구', '동안구', '만안구', '영통구', '권선구', '장안구', '팔달구', '소사구', '오정구', '원미구'],
  '강원': ['강원특별자치도', '강원도', '강원', '춘천시', '원주시', '강릉시', '동해시', '삼척시', '속초시', '태백시', '철원군', '화천군', '양구군', '인제군', '홍천군', '횡성군', '영월군', '평창군', '정선군', '고성군', '양양군'],
  '충북': ['충청북도', '충북', '청주시', '충주시', '제천시', '보은군', '옥천군', '영동군', '증평군', '진천군', '괴산군', '음성군', '단양군'],
  '충남': ['충청남도', '충남', '천안시', '공주시', '보령시', '아산시', '서산시', '논산시', '계룡시', '당진시', '금산군', '부여군', '서천군', '청양군', '홍성군', '예산군', '태안군'],
  '전북': ['전북특별자치도', '전라북도', '전북', '전주시', '군산시', '익산시', '정읍시', '남원시', '김제시', '완주군', '진안군', '무주군', '장수군', '임실군', '순창군', '고창군', '부안군'],
  '전남': ['전라남도', '전남', '목포시', '여수시', '순천시', '나주시', '광양시', '담양군', '곡성군', '구례군', '고흥군', '보성군', '화순군', '장흥군', '강진군', '해남군', '영암군', '무안군', '함평군', '영광군', '장성군', '완도군', '진도군', '신안군'],
  '경북': ['경상북도', '경북', '포항시', '경주시', '김천시', '안동시', '구미시', '영주시', '영천시', '상주시', '문경시', '경산시', '의성군', '청송군', '영양군', '영덕군', '청도군', '고령군', '성주군', '칠곡군', '예천군', '봉화군', '울진군', '울릉군'],
  '경남': ['경상남도', '경남', '창원시', '진주시', '통영시', '사천시', '김해시', '밀양시', '거제시', '양산시', '의령군', '함안군', '창녕군', '고성군', '남해군', '하동군', '산청군', '함양군', '거창군', '합천군'],
  '제주': ['제주특별자치도', '제주도', '제주시', '서귀포시', '제주']
};
var KR_PROVINCE_BASES = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주'];
/* 다른 지역 행사 글에서 자주 보이는 핫플 동네 이름 */
var KR_HOT_DONGS = ['성수동', '연남동', '연희동', '망원동', '합정동', '상수동', '익선동', '삼청동', '한남동', '이태원동', '압구정동', '청담동', '신사동', '논현동', '역삼동', '삼성동', '대치동', '잠실동', '문정동', '가산동', '영등포동', '여의도동', '신촌동', '혜화동', '동숭동', '이화동', '창천동', '서교동', '동교동', '화양동', '전포동', '광안동', '부전동', '정자동', '행신동', '화정동'];
/* '춘천시'가 아니라 '춘천'으로만 쓰는 경우에도 잡히도록, 일반 단어와 겹치지 않는 지명 축약형만 추가 */
var KR_SAFE_BASES = ['서울', '부산', '대구', '인천', '대전', '울산', '광주', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주',
  '춘천', '원주', '강릉', '삼척', '속초', '태백', '철원', '화천', '양구', '홍천', '횡성', '영월', '평창', '양양',
  '시흥', '하남', '과천', '광명', '군포', '의정부', '남양주', '부천', '안산', '안양', '파주', '김포', '평택', '용인', '성남', '동두천', '포천', '가평', '양평', '연천',
  '충주', '제천', '옥천', '증평', '진천', '괴산', '단양', '천안', '보령', '아산', '서산', '당진', '홍성', '태안', '계룡', '금산', '서천',
  '군산', '익산', '정읍', '남원', '김제', '진안', '무주', '임실', '순창', '고창', '부안', '목포', '나주', '담양', '곡성', '구례', '고흥', '보성', '화순', '장흥', '해남', '영암', '함평', '완도', '신안',
  '포항', '김천', '안동', '영주', '영천', '문경', '경산', '청송', '영덕', '청도', '칠곡', '예천', '울진', '울릉',
  '창원', '통영', '사천', '김해', '밀양', '거제', '의령', '함안', '창녕', '하동', '산청', '합천', '서귀포',
  '종로', '용산', '성동', '광진', '동대문', '중랑', '성북', '강북', '도봉', '노원', '은평', '서대문', '마포', '양천', '강서', '구로', '금천', '영등포', '관악', '서초', '강남', '송파', '강동'];
/* 일반 단어와 겹치는 지명 축약형: '사상 처음으로', '예산 편성' 같은 오탐을 막기 위해 지역명 매칭 토큰에서 제외 */
var KR_WEAK_BASES = ['사상', '예산', '부여', '영광', '진도', '경주', '구미', '상주', '영양', '고령', '양산', '함양', '거창', '음성', '청주', '동해', '정선', '전주', '완주', '장수', '인제', '논산', '화성', '고양', '양주', '구리', '수원', '오산', '여주', '안성', '이천', '성주', '봉화', '광양', '순천', '여수', '무안', '장성', '남해', '보은', '영동', '횡성', '강진', '진주', '중', '서', '남', '북', '동'];
var KR_HOT_DONG_DISTRICT = {
  '성수동': '성동구', '연남동': '마포구', '연희동': '서대문구', '망원동': '마포구', '합정동': '마포구', '상수동': '마포구',
  '서교동': '마포구', '동교동': '마포구', '익선동': '종로구', '삼청동': '종로구', '창천동': '서대문구', '신촌동': '서대문구',
  '혜화동': '종로구', '동숭동': '종로구', '이화동': '종로구', '한남동': '용산구', '이태원동': '용산구', '압구정동': '강남구',
  '청담동': '강남구', '신사동': '강남구', '논현동': '강남구', '역삼동': '강남구', '삼성동': '강남구', '대치동': '강남구',
  '잠실동': '송파구', '문정동': '송파구', '가산동': '금천구', '영등포동': '영등포구', '여의도동': '영등포구', '화양동': '광진구',
  '전포동': '부산진구', '광안동': '수영구', '부전동': '부산진구', '정자동': '분당구', '행신동': '덕양구', '화정동': '덕양구'
};
/* 동 접미사 없이 쓰는 핫플 이름: 앞뒤가 한글·영숫자가 아닐 때(공백·구두점·문자열 끝)만 지명으로 본다(성수기·홍대입구 오탐 방지) */
var KR_BOUNDARY_AREAS = {
  '성수': '성동구', '홍대': '마포구', '연남': '마포구', '익선': '종로구', '삼청': '종로구', '한남': '용산구', '이태원': '용산구',
  '압구정': '강남구', '청담': '강남구', '논현': '강남구', '역삼': '강남구', '잠실': '송파구', '여의도': '영등포구',
  '혜화': '종로구', '창천': '서대문구', '신촌': '서대문구', '전포': '부산진구', '광안': '수영구'
};
var KR_BOUNDARY_TERMS = Object.keys(KR_BOUNDARY_AREAS);
function containsBoundaryTerm(text, term) {
  var t = String(text || '');
  if (!term || term.length < 2) return false;
  var i = t.indexOf(term);
  while (i >= 0) {
    var before = i > 0 ? t.charAt(i - 1) : '';
    var after = (i + term.length) < t.length ? t.charAt(i + term.length) : '';
    var okB = !before || !/[가-힣A-Za-z0-9]/.test(before);
    var okA = !after || !/[가-힣A-Za-z0-9]/.test(after);
    if (okB && okA) return true;
    i = t.indexOf(term, i + 1);
  }
  return false;
}
var KR_SCAN_NAMES = (function() {
  var out = [], seen = {};
  Object.keys(KR_REGION_GROUPS).forEach(function(p) {
    KR_REGION_GROUPS[p].forEach(function(n) {
      if (!n || n.length < 2 || seen[n]) return;
      if (n === '서구') return; /* '서구적·서구식' 같은 일반 단어 오탐 방지 */
      seen[n] = 1; out.push(n);
    });
  });
  KR_SAFE_BASES.forEach(function(n) { if (n && n.length >= 2 && !seen[n]) { seen[n] = 1; out.push(n); } });
  return out;
})();
function stripAdminSuffix(s) {
  return String(s || '').trim().replace(/(특별자치도|특별자치시|특별시|광역시|도|시|군|구)$/g, '');
}
function cityLevelBaseOf(q) {
  var m = /^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)(특별시|광역시|특별자치시|특별자치도|도)?$/.exec(String(q || '').trim());
  return m ? m[1] : '';
}
var KR_CITY_SUFFIX_RE = /(특별시|광역시|특별자치시|특별자치도|도)$/;
var KR_DIST_SUFFIX_RE = /(시|군|구)$/;
var KR_TOWN_SUFFIX_RE = /(동|읍|면|리)$/;
function buildRegionCtx(center, q, admin) {
  var addr = String((center && center.addr) || '');
  var toks = addr.split(/\s+/).filter(Boolean);
  var cityTok = String((center && center.region1) || '');
  var admins = [], dongs = [], qDongs = [];
  toks.forEach(function(t) {
    if (KR_CITY_SUFFIX_RE.test(t)) { if (!cityTok) cityTok = t; return; }
    if (KR_DIST_SUFFIX_RE.test(t)) { if (admins.indexOf(t) < 0) admins.push(t); return; }
    if (KR_TOWN_SUFFIX_RE.test(t) && t.length >= 2) { if (dongs.indexOf(t) < 0) dongs.push(t); }
  });
  if (center && center.region2 && admins.indexOf(center.region2) < 0) admins.unshift(center.region2);
  if (center && center.region3 && dongs.indexOf(center.region3) < 0) dongs.unshift(center.region3);
  if (!cityTok) {
    for (var i = 0; i < toks.length; i++) {
      if (KR_PROVINCE_BASES.indexOf(stripAdminSuffix(toks[i])) >= 0) { cityTok = toks[i]; break; }
    }
  }
  var qs = String(q || '').trim();
  var cityBase = cityLevelBaseOf(qs);
  var cityLevel = !!cityBase;
  if (cityLevel) {
    cityTok = cityBase;
    admins = []; dongs = []; qDongs = [];
  } else if (qs) {
    qs.split(/\s+/).forEach(function(t) {
      if (/(동|읍|면)$/.test(t) && t.length >= 2) {
        if (qDongs.indexOf(t) < 0) qDongs.push(t);
        if (dongs.indexOf(t) < 0) dongs.push(t);
      }
    });
  }
  if (!admins.length && !cityLevel && admin && admin.length >= 2 && admin !== qs) admins.push(admin);
  var adminBases = [];
  admins.forEach(function(a) {
    var b = stripAdminSuffix(a);
    if (b && b.length >= 2 && adminBases.indexOf(b) < 0) adminBases.push(b);
  });
  var cityBaseName = stripAdminSuffix(cityTok);
  if (!cityBaseName && cityBase) cityBaseName = cityBase;
  if (cityBaseName === '제주도') cityBaseName = '제주';
  var tokens = [];
  function addTok(arr, x) { x = String(x || '').trim(); if (x && x.length >= 2 && arr.indexOf(x) < 0) arr.push(x); }
  if (cityLevel) {
    addTok(tokens, cityBaseName);
    addTok(tokens, cityTok);
  } else {
    admins.forEach(function(a) { addTok(tokens, a); });
    adminBases.forEach(function(b) { if (KR_WEAK_BASES.indexOf(b) < 0) addTok(tokens, b); });
    dongs.forEach(function(d) { addTok(tokens, d); });
  }
  /* 다른 지역 이름 판별: 기준 지역으로 허용되는 지명 집합 */
  var compat = {};
  function mark(n) { n = String(n || '').trim(); if (n.length >= 2) compat[n] = 1; }
  tokens.forEach(mark);
  admins.forEach(mark);
  adminBases.forEach(mark);
  if (cityBaseName) {
    mark(cityBaseName);
    mark(cityBaseName + '특별시'); mark(cityBaseName + '광역시'); mark(cityBaseName + '특별자치시');
    mark(cityBaseName + '특별자치도'); mark(cityBaseName + '도');
    if (cityBaseName === '제주') { mark('제주도'); mark('제주특별자치도'); }
    if (cityLevel) {
      (KR_REGION_GROUPS[cityBase] || []).forEach(function(n) {
        mark(n);
        var b = stripAdminSuffix(n);
        if (b && b.length >= 2 && KR_PROVINCE_BASES.indexOf(b) < 0) mark(b);
      });
    }
  }
  var queryRegion = cityLevel
    ? cityBase
    : [admins.join(' '), (qDongs.length ? qDongs.join(' ') : (q ? '' : ((center && center.region3) || '')))].filter(Boolean).join(' ').trim();
  if (!queryRegion) queryRegion = String(q || (center && (center.matched || center.addr)) || admin || '').trim();
  return {
    cityLevel: cityLevel, cityBase: cityBaseName, cityTok: cityTok,
    admins: admins, adminBases: adminBases, dongs: dongs, qDongs: qDongs,
    tokens: tokens, compat: compat, queryRegion: queryRegion, addr: addr
  };
}
function localEventInRegion(doc, ctx) {
  if (!ctx) return true;
  if (!ctx.tokens.length) return false;
  var addr = String((doc && doc.address_name) || '') + ' ' + String((doc && doc.road_address_name) || '');
  if (!addr.trim()) return false;
  for (var i = 0; i < ctx.tokens.length; i++) {
    if (ctx.tokens[i].length >= 2 && addr.indexOf(ctx.tokens[i]) >= 0) return true;
  }
  return false;
}
function otherRegionIn(text, ctx) {
  var t = String(text || '');
  if (!t || !ctx) return '';
  for (var i = 0; i < KR_SCAN_NAMES.length; i++) {
    var nm = KR_SCAN_NAMES[i];
    if (t.indexOf(nm) >= 0 && !ctx.compat[nm]) return nm;
  }
  if (!ctx.cityLevel) {
    for (var j = 0; j < KR_HOT_DONGS.length; j++) {
      var dn = KR_HOT_DONGS[j];
      if (t.indexOf(dn) < 0 || ctx.compat[dn]) continue;
      var dd = KR_HOT_DONG_DISTRICT[dn];
      if (dd && ctx.compat[dd]) continue; /* 같은 구·군 안의 동네는 허용 */
      return dn;
    }
  }
  for (var k = 0; k < KR_BOUNDARY_TERMS.length; k++) {
    var bt = KR_BOUNDARY_TERMS[k];
    if (!containsBoundaryTerm(t, bt) || ctx.compat[bt]) continue;
    var bd = KR_BOUNDARY_AREAS[bt];
    if (bd && ctx.compat[bd]) continue; /* 같은 구·군 안의 동네는 허용 */
    return bt;
  }
  return '';
}
function eventTextInRegion(text, ctx) {
  if (!ctx) return true;
  var t = String(text || '');
  if (!t) return false;
  var hit = false;
  for (var i = 0; i < ctx.tokens.length; i++) {
    if (ctx.tokens[i].length >= 2 && t.indexOf(ctx.tokens[i]) >= 0) { hit = true; break; }
  }
  if (!hit) return false;
  return !otherRegionIn(t, ctx);
}

function buildWebEvents(docs, center, regionLabel, query, rctx) {
  var out = [], seen = {};
  (docs || []).forEach(function(d, i) {
    if (!d) return;
    var title = stripHtmlText(d.title || '');
    var desc = stripHtmlText(d.contents || d.description || d.snippet || '');
    var url = String(d.url || d.link || '').trim();
    if (!title || title.length < 6) return;
    var webHost = urlHostOf(url);
    /* .pdf 등 문서·첨부파일 URL/파일명 제목, go.kr 행정 게시판, 인기순위·총정리·TOP N 랭킹 글 차단 */
    if (webResultNoise(url, title, webHost)) return;
    if (EVENT_SPAM_RE.test(title + ' ' + desc)) return;
    if (PROCURE_NOTICE_RE.test(title + ' ' + desc)) return;
    if (!EVENT_RE.test(title) && !(EVENT_RE.test(desc) && desc.length >= 40)) return;
    /* 현재 연·월(예: 2026년 12월)과 무관한 지난 행사·기사는 거른다 */
    var textAll = title + ' ' + desc;
    /* 전국 모음글 제외 + 기준 지역 일치: 제목·스니펫에 기준 지역명이 실제로 있어야 하고, 다른 지역이 있으면 탈락 */
    if (rctx && /전국/.test(title)) return;
    if (rctx && !eventTextInRegion(textAll, rctx)) return;
    var nowK = kstNowDate(), curY = nowK.getFullYear(), curM = nowK.getMonth() + 1;
    function p2(n) { n = String(n); return n.length < 2 ? ('0' + n) : n; }
    var textAll = title + ' ' + desc;
    /* KST 오늘 기준 기간 파싱: 종료일이 오늘보다 이전이거나 이미 종료 문구가 있으면 무조건 탈락 */
    var per = parseEventPeriod(textAll);
    if (per.expired) return;
    if (per.to && per.to > (curY + 1) + '-' + p2(curM) + '-' + p2(nowK.getDate())) return; /* 1년 넘게 먼 행사는 제외 */
    if (per.hasDate) {
      /* 날짜가 확인되었고 오늘 이후 종료라면 연·월 필터 없이 통과 */
    } else {
      var years = textAll.match(/20\d{2}/g) || [];
      if (years.length && years.indexOf(String(curY)) < 0) return;
      var mset = {};
      var mmre = /(?:^|[^\d])(\d{1,2})\s*월/g, mx;
      while ((mx = mmre.exec(textAll))) { var mn = parseInt(mx[1], 10); if (mn >= 1 && mn <= 12) mset[mn] = 1; }
      var mkeys = Object.keys(mset);
      if (mkeys.length && !mset[curM]) return;
    }
    var dates = { from: per.from, to: per.to };
    var key = normalizeEventKey(title);
    if (!key || seen[key]) return;
    seen[key] = 1;
    var host = '';
    try { host = (new URL(url)).hostname.replace(/^www\./, ''); } catch (e) { host = ''; }
    var name = title.replace(/\s*[-–:|]\s*(네이버\s*블로그|네이버\s*포스트|티스토리|다음\s*블로그|카카오\s*맵|인스타그램).*$/i, '').trim().slice(0, 70);
    if (!name) return;
    out.push({
      id: 'web_ev_' + hashKey(key),
      zone: 'rt', cat: 'event',
      name: name,
      sub: (regionLabel ? regionLabel + ' · ' : '') + '웹 행사 정보' + (host ? ' · ' + host : ''),
      addr: (center && center.addr) || regionLabel || '',
      lat: center ? +center.lat : 0,
      lng: center ? +center.lng : 0,
      rating: null, reviews: [], reviewCount: null, blogReviewCount: null, photoUrl: null,
      hotelGrade: null, hotelGradeText: null, stayTags: null,
      hoursText: null, breakText: null, isOpenNow: null, openStatusText: null, openInfo: null,
      open: null, close: null, closed: [], hoursNote: desc ? desc.slice(0, 80) : null,
      price: null, stay: 60,
      badges: ['실시간', '행사', '🌐 웹 실시간'],
      note: desc ? desc.slice(0, 120) : '실시간 웹·블로그 검색으로 찾은 행사 정보예요. 일정·장소는 출처에서 확인해 주세요.',
      menu: '', img: './assets/event_festival.jpg',
      place_url: url, phone: '', category_name: '행사',
      distance: 0, from: dates.from || null, to: dates.to || null,
      _refScore: 5 + Math.max(0, 12 - i),
      _sourceUrl: url, _sourceHost: host, _query: query
    });
  });
  return out;
}
/* ---------- 3-c-1) 실시간 웹·블로그 전시회 보강 ----------
   현재 연·월(KST) 지역명과 함께 검색한 전시회·미술관·갤러리 글 중
   · 기준 지역명이 실제로 들어 있고 다른 지역명이 없으며
   · parseEventPeriod() 날짜 필터를 통과한(종료된 전시 제외, 진행 기간 확인) 것만 카드로 만든다. */
var EXHIBIT_WEB_RE = /전시회|전시|미술관|갤러리|기획전|특별전|미디어아트|사진전|아트페어|팝업 ?전시|전시관/;
var EXHIBIT_WEB_DROP_RE = /화방|액자|인테리어|미술용품|기출문제|답안지|인강|강의|환불|수강|모집|채용|구인|알바|판매|중고|당근|쿠팡|특가|할인쿠폰|상세페이지|리뷰 ?이벤트|맛집|다이닝코드|망고플레이트|BEST\s*\d|TOP\s*\d|총정리|한눈에|모음|추천\s*\d|\d+\s*선/;
var EXHIBIT_WEB_BLOCK_DOMAIN_RE = /diningcode\.com|mangoplate\.com|siksinhot|yogiyo|baemin|tripadvisor|booking\.com|agoda|hotels\.com|yanolja|airbnb/i;
function buildWebExhibits(docs, center, regionLabel, query, rctx) {
  var out = [], seen = {};
  (docs || []).forEach(function(d, i) {
    if (!d) return;
    var title = stripHtmlText(d.title || '');
    var desc = stripHtmlText(d.contents || d.description || d.snippet || '');
    var url = String(d.url || d.link || '').trim();
    if (!title || title.length < 6) return;
    var textAll = title + ' ' + desc;
    var webHost = urlHostOf(url);
    /* .pdf 등 문서·첨부파일 URL/파일명 제목, go.kr 행정 게시판, 인기순위·총정리·TOP N 랭킹 글 차단 */
    if (webResultNoise(url, title, webHost)) return;
    if (EVENT_SPAM_RE.test(textAll) || EXHIBIT_WEB_DROP_RE.test(title)) return;
    if (PROCURE_NOTICE_RE.test(textAll)) return;
    if (EXHIBIT_WEB_BLOCK_DOMAIN_RE.test(url)) return;
    if (!EXHIBIT_WEB_RE.test(textAll)) return;
    if (rctx && /전국/.test(title)) return;
    if (rctx && !eventTextInRegion(textAll, rctx)) return;
    var per = parseEventPeriod(textAll);
    if (per.expired) return;
    if (!per.to && !per.from) return; /* 진행 기간이 확인된 전시만 포함 */
    var nowK = kstNowDate();
    if (per.to) {
      var lim = ymdFromDate(new Date(Date.UTC(nowK.getFullYear(), nowK.getMonth(), nowK.getDate() + 366)));
      if (lim && per.to > lim) return;
    }
    var key = normalizeEventKey(title);
    if (!key || seen[key]) return;
    seen[key] = 1;
    var host = '';
    try { host = (new URL(url)).hostname.replace(/^www\./, ''); } catch (e) { host = ''; }
    var name = title.replace(/\s*[-–:|]\s*(네이버\s*블로그|네이버\s*포스트|티스토리|다음\s*블로그|카카오\s*맵|인스타그램).*$/i, '').trim().slice(0, 70);
    if (!name) return;
    out.push({
      id: 'web_ex_' + hashKey(key),
      zone: 'rt', cat: 'see',
      name: name,
      sub: (regionLabel ? regionLabel + ' · ' : '') + '전시회 정보' + (host ? ' · ' + host : ''),
      addr: (center && center.addr) || regionLabel || '',
      lat: center ? +center.lat : 0,
      lng: center ? +center.lng : 0,
      rating: null, reviews: [], reviewCount: null, blogReviewCount: null, photoUrl: null,
      hotelGrade: null, hotelGradeText: null, stayTags: null,
      hoursText: null, breakText: null, isOpenNow: null, openStatusText: null, openInfo: null,
      open: null, close: null, closed: [], hoursNote: desc ? desc.slice(0, 80) : null,
      price: null, stay: 50,
      badges: ['🖼️ 전시회', '🌐 웹 실시간'],
      note: desc ? desc.slice(0, 120) : '실시간 웹·블로그 검색으로 찾은 전시 정보예요. 일정·장소는 출처에서 확인해 주세요.',
      menu: '', img: './assets/see_museum.jpg',
      place_url: url, phone: '', category_name: '전시회',
      distance: null, from: per.from || null, to: per.to || null,
      venueKind: null, timetableUrl: null,
      ticketUrl: 'https://search.naver.com/search.naver?query=' + encodeURIComponent(name + ' 예매'),
      exhibition: true, exhibitWeb: true,
      _refScore: 2, _sourceUrl: url, _sourceHost: host, _query: query
    });
  });
  return out;
}
function ymdFromDate(d) {
  function p(n) { return n < 10 ? ('0' + n) : String(n); }
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
}
/* 네이버 검색 API 훅: 네이버 키(openapi 또는 NCP API HUB)가 있으면 자동으로 함께 검증한다 */
async function naverSearch(kind, query, ms) {
  if (!hasNaverSearch()) return [];
  try {
    var ep = kind === 'local' ? 'local' : (kind === 'blog' ? 'blog' : (kind === 'cafe' ? 'cafe' : 'webkr'));
    var r = await naverFetchJson(ep, query, { display: 20, sort: 'sim', ms: ms || 2000 });
    if (!r || !r.ok) return [];
    return naverItemsOf(r.body).map(function(it) {
      return { title: it.title || '', contents: (it.description || it.content || ''), url: it.link || it.url || '' };
    });
  } catch (e) { return []; }
}
/* 네이버 검색 API 설정:
   ① NCP NAVER API HUB 키(NCP_API_KEY_ID / NCP_API_KEY 또는 NAVER_API_HUB_KEY_ID / NAVER_API_HUB_KEY)
      → https://naverapihub.apigw.ntruss.com/search/v1/{local|blog|webkr}
   ② 기존 NAVER_CLIENT_ID / NAVER_CLIENT_SECRET → https://openapi.naver.com/v1/search/{local|blog|webkr}.json
   ③ NAVER_API_MODE=hub 이면 NAVER_CLIENT_ID/SECRET 도 hub 키로 사용 */
function naverApiConfig() {
  var mode = String(process.env.NAVER_API_MODE || '').trim().toLowerCase();
  var ncpId = String(process.env.NCP_API_KEY_ID || process.env.NAVER_API_HUB_KEY_ID || '').trim();
  var ncpKey = String(process.env.NCP_API_KEY || process.env.NAVER_API_HUB_KEY || '').trim();
  var cid = String(process.env.NAVER_CLIENT_ID || '').trim();
  var csec = String(process.env.NAVER_CLIENT_SECRET || '').trim();
  if (ncpId && ncpKey) return { hub: true, id: ncpId, key: ncpKey };
  if (mode === 'hub') {
    if (cid && csec) return { hub: true, id: cid, key: csec };
    return null;
  }
  if (cid && csec) return { hub: false, id: cid, key: csec };
  return null;
}
function hasNaverSearch() {
  return !!naverApiConfig();
}
function naverItemsOf(body) {
  if (!body) return [];
  if (Array.isArray(body.items)) return body.items;
  if (Array.isArray(body.documents)) return body.documents;
  if (body.result && Array.isArray(body.result.items)) return body.result.items;
  return [];
}
async function naverFetchJson(ep, query, opts) {
  opts = opts || {};
  var cfg = naverApiConfig();
  if (!cfg) return { ok: false, status: 503, body: null };
  var isLocal = ep === 'local';
  var display = Math.max(1, Math.min(isLocal ? 5 : 100, opts.display || (isLocal ? 5 : 10)));
  var params = { query: query, display: display, start: 1 };
  if (!isLocal) params.sort = opts.sort || 'sim';
  var url, headers;
  if (cfg.hub) {
    url = 'https://naverapihub.apigw.ntruss.com/search/v1/' + ep + '?' + buildQuery(params);
    headers = { 'X-NCP-APIGW-API-KEY-ID': cfg.id, 'X-NCP-APIGW-API-KEY': cfg.key, Accept: 'application/json' };
  } else {
    url = 'https://openapi.naver.com/v1/search/' + ep + '.json?' + buildQuery(params);
    headers = { 'X-Naver-Client-Id': cfg.id, 'X-Naver-Client-Secret': cfg.key, Accept: 'application/json' };
  }
  try {
    var r = await withTimeout(fetch(url, { method: 'GET', headers: headers }), opts.ms || 3000);
    var body = null;
    try { body = await r.json(); } catch (e) { body = null; }
    return { ok: !!r.ok, status: r.status, body: body };
  } catch (e) {
    var ee = new Error('naver_net'); ee.status = 0; throw ee;
  }
}
function naverCoords(mapx, mapy) {
  var x = parseFloat(mapx), y = parseFloat(mapy);
  if (!isFinite(x) || !isFinite(y)) return null;
  /* 2023-08-25 이후 지역검색 API는 WGS84 좌표를 1e7배 한 정수로 준다 (예: 1269873882) */
  if (Math.abs(x) > 1e6 && Math.abs(y) > 1e6) {
    var lng = x / 1e7, lat = y / 1e7;
    if (lat >= 33 && lat <= 39 && lng >= 124 && lng <= 132) return { lat: lat, lng: lng };
  }
  return null; /* 구버전 KATEC 응답은 좌표를 지어내지 않고 생략 */
}
function naverCategoryCode(catTxt) {
  var t = String(catTxt || '');
  if (/숙박|호텔|모텔|펜션|리조트|게스트|호스텔|풀빌라/.test(t)) return 'AD5';
  if (/카페|디저트|제과|베이커리|베이크|빵|아이스크림|찻집|전통차|와인바|칵테일|호프|이자카야|요리주점|주점|펍/.test(t)) return 'CE7';
  if (/음식점|한식|중식|일식|양식|분식|치킨|피자|고기|구이|국밥|해물|횟집|떡볶이|카레|패스트푸드|뷔페|국수|냉면|족발|보쌈|감자탕|찌개|백반|돈까스|초밥|라멘|샐러드|샌드위치|버거|전골|오리|닭|돼지|소고기|참숯|곱창|막창|순대|해장국|김밥|만두|두부|떡국|맥주/.test(t)) return 'FD6';
  if (/영화관|공연장|연극|극장|미술관|갤러리|박물관|전시|도서관/.test(t)) return 'CT1';
  if (/방탈출|보드게임|노래방|PC방|피씨방|피시방|오락|볼링|당구|포켓볼|스크린|클라이밍|만화카페|사격|양궁|소품|편집숍|편집샵|원데이|공방|체험|이색|\bVR\b|카트|탁구|찜질/.test(t)) return '';
  if (/관광|명소|공원|유적|사찰|궁궐|해변|해수욕장|전망대|폭포|수목원|정원|테마파크|캠핑|휴양림|시장/.test(t)) return 'AT4';
  return '';
}
function naverDocFromItem(it, center, idx) {
  var name = _stripTags(it && it.title);
  if (!name) return null;
  var addr = String((it && it.address) || '').trim();
  var road = String((it && it.roadAddress) || '').trim();
  var c = naverCoords(it && it.mapx, it && it.mapy);
  if (!c) return null;
  var catTxt = String((it && it.category) || '');
  var link = String((it && it.link) || '').trim();
  if (!/^https?:\/\//i.test(link)) link = 'https://map.naver.com/p/search/' + encodeURIComponent(name + ' ' + (road || addr));
  var code = naverCategoryCode(catTxt);
  var id = 'nv' + hashKey(name + '|' + (road || addr || (c.lat + ',' + c.lng))).toString(36);
  return {
    id: id,
    place_name: name,
    category_name: catTxt,
    category_group_code: code,
    address_name: addr || road,
    road_address_name: road,
    x: c.lng, y: c.lat,
    place_url: link,
    phone: String((it && it.telephone) || '').trim(),
    distance: center ? haversine(center, c) : null,
    _naverItem: true,
    _naverDesc: String((it && it.description) || '')
  };
}
function naverQueriesFor(cat, qs, kw) {
  if (kw) return kwTermsOf(kw).slice(0, 4).map(function(t) { return qs + ' ' + t; });
  var terms;
  if (cat === 'stay') terms = ['호텔', '모텔', '펜션', '리조트', '게스트하우스', '풀빌라'];
  else if (cat === 'cafe') terms = ['카페', '디저트카페', '베이커리', '브런치', '찻집', '와인바', '호프', '이자카야', '칵테일바'];
  else if (cat === 'food') terms = ['맛집', '식당', '한식', '분식', '치킨', '피자', '국밥', '고기', '중식당', '돈까스', '해물', '냉면', '족발', '백반', '라멘', '초밥', '파스타', '떡볶이'];
  else if (cat === 'play') terms = ['방탈출', '보드게임', '노래방', '코인노래방', 'PC방', '오락실', '볼링장', '당구장', '공방', '원데이클래스', '클라이밍', '스크린골프', '사격장', '만화카페', '소품샵', '편집숍'];
  else if (cat === 'see') terms = ['미술관', '갤러리', '박물관', '전시회', '전시관', '공원', '명소', '사찰', '유적', '전망대', '도서관', '서점', '연극장', '소극장'];
  else if (cat === 'cinema') terms = ['영화관', 'CGV', '롯데시네마', '메가박스', '연극장', '소극장', '공연장', '뮤지컬', '극장'];
  else if (cat === 'walk') terms = ['산책로', '공원', '둘레길', '하천', '호수공원', '전망대', '숲길', '수변공원', '생태공원', '궁궐', '유원지', '폭포', '해변', '성곽길'];
  else if (cat === 'event') terms = ['축제', '행사', '팝업스토어', '전시회', '플리마켓', '공연', '페스티벌', '문화행사'];
  else if (cat === 'solo') terms = ['조용한 카페', '독서 카페', '혼밥', '라멘', '돈까스', '국밥', '백반', '카레', '우동', '덮밥', '만화카페', '코인노래방', '서점', '전시', '미술관', '영화관', '산책로', '공원'];
  else terms = ['맛집', '식당', '카페', '놀거리', '가볼만한곳', '명소', '전시회', '미술관', '공원', '영화관', '연극장', '방탈출', '축제', '호텔', '모텔', '펜션', '술집', '베이커리'];
  return [qs].concat(terms.map(function(t) { return qs + ' ' + t; }));
}
async function resolveCenterNaver(qs, key) {
  var qstr = String(qs || '').trim();
  if (!qstr) return null;
  var sq = qstr.replace(/\s+/g, '');
  var variants = [qstr];
  if (!RESOLVE_ADMIN_SUFFIX_RE.test(sq) && /^[가-힣]{2,4}$/.test(sq)) {
    ['리', '읍', '면', '동'].forEach(function(suf) { if (variants.indexOf(sq + suf) < 0) variants.push(sq + suf); });
  }
  var queries = variants.slice(0, 4).slice();
  queries.push(qstr + ' 맛집', qstr + ' 식당', qstr + ' 카페', qstr + ' 편의점');
  var results;
  try {
    results = await Promise.all(queries.map(function(qq) {
      return naverFetchJson('local', qq, { display: 5, ms: 3500 }).then(function(r) { return { q: qq, r: r }; }, function() { return { q: qq, r: null }; });
    }));
  } catch (e) { results = []; }
  var authErr = null;
  results.forEach(function(x) { if (x.r && (x.r.status === 401 || x.r.status === 403)) authErr = x.r.status; });
  if (authErr) return { error: 'invalid_api_key', status: authErr };
  var tok = areaTokenOf(qstr);
  var docs = [], seen = {}, addrBest = '', matchedBest = '';
  results.forEach(function(x) {
    var items = naverItemsOf(x.r && x.r.body);
    items.forEach(function(it) {
      var d = naverDocFromItem(it, null, 0);
      if (!d) return;
      var itAddr = String(it.address || '') + ' ' + String(it.roadAddress || '');
      if (!areaMatchText(d.place_name, itAddr, tok)) return;
      if (seen[d.id]) return;
      seen[d.id] = 1;
      docs.push(d);
      if (!addrBest) { addrBest = String(it.address || it.roadAddress || '').trim(); matchedBest = d.place_name; }
    });
  });
  if (!docs.length) {
    var firstItems = naverItemsOf(results[0] && results[0].r && results[0].r.body);
    for (var fi = 0; fi < firstItems.length; fi++) {
      var d0 = naverDocFromItem(firstItems[fi], null, 0);
      if (d0) return { lat: d0.y, lng: d0.x, addr: d0.road_address_name || d0.address_name || '', matched: d0.place_name };
    }
    return null;
  }
  var rawDocs = docs.map(function(d) {
    return { x: d.x, y: d.y, place_name: d.place_name, category_name: d.category_name, category_group_code: d.category_group_code,
      address_name: d.address_name, road_address_name: d.road_address_name };
  });
  var ctr = clusterCenterOf(rawDocs, tok);
  var baseDoc = docs[0];
  if (ctr) {
    return { lat: Math.round(ctr.lat * 1e7) / 1e7, lng: Math.round(ctr.lng * 1e7) / 1e7,
      addr: addrBest || baseDoc.address_name || '', matched: matchedBest || baseDoc.place_name,
      commercialRefined: true, commercialSamples: docs.length };
  }
  return { lat: baseDoc.y, lng: baseDoc.x, addr: addrBest || baseDoc.address_name || '', matched: matchedBest || baseDoc.place_name };
}
async function collectNaverRound(qs, cat, center, rd, tier, kw) {
  var queries = naverQueriesFor(cat, qs || '', kw);
  var settled = await Promise.all(queries.slice(0, 20).map(function(qq) {
    return naverFetchJson('local', qq, { display: 5, ms: 3500 }).then(function(r) { return { q: qq, r: r }; }, function() { return { q: qq, r: null }; });
  }));
  var authFailed = settled.some(function(x) { return x.r && (x.r.status === 401 || x.r.status === 403); });
  var anyOk = settled.some(function(x) { return x.r && x.r.ok; });
  if (!anyOk) return { ok: false, authFailed: authFailed, docs: [], hits: {} };
  var docs = [], seen = {}, hits = {};
  settled.forEach(function(x) {
    var items = naverItemsOf(x.r && x.r.body);
    items.forEach(function(it) {
      var d = naverDocFromItem(it, center, 0);
      if (!d) return;
      var k = (d.place_name + '|' + (d.road_address_name || d.address_name)).replace(/\s+/g, '');
      if (seen[k]) { hits[seen[k]] = (hits[seen[k]] || 1) + 1; return; }
      seen[k] = d.id; hits[d.id] = 1;
      docs.push(d);
    });
  });
  return { ok: true, docs: docs, hits: hits };
}
/* 웹·블로그 검색: 네이버 키가 있으면 네이버 검색 API를 우선 사용하고, 없을 때만 기존 검색으로 보완 */
async function searchWebDocs(type, query, size, sort, key, ms) {
  if (hasNaverSearch()) {
    try {
      var ep = (type === 'blog' || type === 'cafe') ? type : 'webkr';
      var r = await naverFetchJson(ep, query, { display: Math.min(20, size || 10), sort: 'sim', ms: ms || 2500 });
      if (r && r.ok && r.body && naverItemsOf(r.body).length) {
        return naverItemsOf(r.body).map(function(it) { return { title: it.title || '', contents: it.description || '', url: it.link || '' }; });
      }
    } catch (e) { /* 네이버 실패 시 임시 보완 경로 */ }
  }
  return kakaoWebSearch(type, { query: query, size: size, sort: sort }, key, ms);
}
/* 구글 Places API 훅: GOOGLE_PLACES_API_KEY 가 Vercel에 있으면 자동으로 함께 검증한다 */
async function googlePlacesSearch(query, ms) {
  var key = (process.env.GOOGLE_PLACES_API_KEY || '').trim();
  if (!key) return [];
  try {
    var r = await withTimeout(fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.googleMapsUri'
      },
      body: JSON.stringify({ textQuery: query, languageCode: 'ko', maxResultCount: 10 })
    }), ms || 2000);
    if (!r.ok) return [];
    var b = await r.json().catch(function() { return null; });
    return (b && Array.isArray(b.places)) ? b.places.map(function(p) {
      return {
        title: (p.displayName && p.displayName.text) || '',
        contents: (p.formattedAddress || '') + ' ★' + (p.rating || '') + ' (' + (p.userRatingCount || 0) + ')',
        url: p.googleMapsUri || ''
      };
    }) : [];
  } catch (e) { return []; }
}
async function collectVerifyDocs(admin, q, key) {
  var area = String(admin || q || '').trim();
  if (!area) return [];
  var queries = [
    { kind: 'blue', text: area + ' 블루리본', src: 'both' },
    { kind: 'gov', text: area + ' 구청 시청 업무추진비 맛집', src: 'both' },
    { kind: 'map', text: area + ' 네이버지도 구글맵 평점 맛집', src: 'web' },
    { kind: 'insta', text: area + ' 인스타그램 핫플', src: 'both' },
    { kind: 'insta', text: area + ' 인스타 핫플 카페 맛집 놀거리', src: 'blog' },
    { kind: 'insta', text: 'site:instagram.com ' + area, src: 'web' },
    /* 방탈출: 빠방(web.bbabang.net) 직검색 + 빠방 인기·추천 블로그 */
    { kind: 'bbabang', text: 'site:web.bbabang.net ' + area, src: 'web' },
    { kind: 'bbabang', text: area + ' 빠방 방탈출 추천 인기', src: 'both' },
    { kind: 'bbabang', text: area + ' 방탈출 추천', src: 'blog' },
    /* 느좋 카페: 블로그·웹에서 실제로 언급된 감성·인스타 카페 (평점 기준과 함께 통과한 곳만 배지) */
    { kind: 'nicafe', text: area + ' 느좋 카페', src: 'both' },
    { kind: 'nicafe', text: area + ' 감성 카페', src: 'both' },
    { kind: 'nicafe', text: area + ' 분위기 좋은 카페', src: 'both' },
    { kind: 'nicafe', text: area + ' 인스타 카페', src: 'both' }
  ];
  var tasks = [];
  var useNaver = hasNaverSearch();
  if (!useNaver) {
    /* 네이버 검색 API 키가 없을 때만 임시 보완 경로(키가 들어오면 네이버만 사용) */
    queries.forEach(function(qq) {
      if (qq.src === 'both' || qq.src === 'blog') {
        tasks.push(kakaoWebSearch('blog', { query: qq.text, size: 20, sort: 'accuracy' }, key, 2200).then(function(docs) { return { kind: qq.kind, docs: docs || [] }; }, function() { return { kind: qq.kind, docs: [] }; }));
      }
      if (qq.src === 'both' || qq.src === 'web') {
        tasks.push(kakaoWebSearch('web', { query: qq.text, size: 20, sort: 'accuracy' }, key, 2200).then(function(docs) { return { kind: qq.kind, docs: docs || [] }; }, function() { return { kind: qq.kind, docs: [] }; }));
      }
    });
  }
  if (useNaver) {
    queries.forEach(function(qq) {
      if (qq.src === 'both' || qq.src === 'blog') {
        tasks.push(naverSearch('blog', qq.text, 2200).then(function(docs) { return { kind: qq.kind, docs: docs || [] }; }, function() { return { kind: qq.kind, docs: [] }; }));
      }
      if (qq.src === 'both' || qq.src === 'web') {
        tasks.push(naverSearch('webkr', qq.text, 2200).then(function(docs) { return { kind: qq.kind, docs: docs || [] }; }, function() { return { kind: qq.kind, docs: [] }; }));
      }
    });
  }
  if ((process.env.GOOGLE_PLACES_API_KEY || '').trim()) {
    tasks.push(googlePlacesSearch(area + ' 핫플 맛집 카페', 2000).then(function(docs) { return { kind: 'map', docs: docs || [] }; }, function() { return { kind: 'map', docs: [] }; }));
  }
  try { return await Promise.all(tasks); } catch (e) { return []; }
}
function applyVerifyToPlaces(out, docGroups) {
  if (!docGroups || !docGroups.length) return;
  var hayByKind = { blue: [], gov: [], map: [], insta: [], bbabang: [], nicafe: [] };
  docGroups.forEach(function(g) {
    if (!g || !hayByKind[g.kind]) return;
    (g.docs || []).forEach(function(d) { hayByKind[g.kind].push(normalizeNameKey(flattenDoc(d))); });
  });
  Object.keys(hayByKind).forEach(function(k) { hayByKind[k] = hayByKind[k].join('|'); });
  out.forEach(function(p) {
    if (!p || !p.name || p.name.length < 2) return;
    if (p.cat === 'event' || p.cat === 'stay') return;
    var nk = normalizeNameKey(p.name);
    if (nk.length < 2) return;
    var badges = [];
    if (hayByKind.blue.indexOf(nk) >= 0) badges.push('📘 블루리본');
    if (hayByKind.gov.indexOf(nk) >= 0) badges.push('🏛️ 지자체·업무추진비');
    if (hayByKind.insta.indexOf(nk) >= 0) badges.push('📸 인스타 핫플');
    if (hayByKind.map.indexOf(nk) >= 0) badges.push('🗺️ 네이버·구글 언급');
    if (p.cat === 'play' && hayByKind.bbabang.indexOf(nk) >= 0) badges.push('🔐 빠방 인기');
    /* 느좋 카페는 여기서 배지를 확정하지 않는다. 평점 조회 후 applyCafeFeelGood 에서
       평점 기준 + (블로그·웹 매칭 또는 특화) 를 모두 통과한 곳에만 붙인다. */
    if (p.cat === 'cafe') p._nicafeHit = (hayByKind.nicafe.indexOf(nk) >= 0);
    if (!badges.length) return;
    p.verifyBadges = badges;
    var clean = (p.badges || []).filter(function(b) { return !/^실시간$/.test(b) && badges.indexOf(b) < 0; });
    p.badges = badges.concat(clean);
    p._verifyScore = (badges.indexOf('📘 블루리본') >= 0 ? 2.0 : 0) +
      (badges.indexOf('🏛️ 지자체·업무추진비') >= 0 ? 3 : 0) +
      (badges.indexOf('📸 인스타 핫플') >= 0 ? 2.5 : 0) +
      (badges.indexOf('🗺️ 네이버·구글 언급') >= 0 ? 1.2 : 0) +
      (badges.indexOf('🔐 빠방 인기') >= 0 ? 4 : 0);
  });
}
/* ---------- ✨ 느좋 카페 선발 (명확한 기준) ----------
   · 제외: 프랜차이즈, 무인·스터디·보드게임·PC·만화카페, 단순 테이크아웃(포장) 매장, 술집(한잔)
   · ① 카카오맵 실제 평점 4.0 이상 (또는 리뷰 10개 이상이면서 3.8 이상)
   · ② 블로그·웹 교차 검색(느좋/감성/분위기 좋은/인스타 카페)에 실제 매칭됐거나
     ③ 로스터리·베이커리·한옥·루프탑·브런치·디저트·뷰 특화가 확인된 곳
   · 최종 정렬은 _verifyScore 가산으로 최상단 */
function applyCafeFeelGood(out) {
  out.forEach(function(p) {
    if (!p || p.cat !== 'cafe') return;
    var cn = String(p.category_name || '');
    /* 한잔(술집·호프·이자카야·포차·와인바)은 느좋 카페 대상이 아니다 */
    if (/(술집|호프|요리주점|일본식주점|이자카야|포차|주점|와인바|칵테일|펍)/.test(cn) && !/카페|커피|디저트|베이커리|제과/.test(cn)) return;
    if (isFranchiseCafe(p) || isNoSeatCafe(p)) return;
    var r = Number(p.rating);
    var cnt = Number(p.reviewCount || 0) || 0;
    if (!isFinite(r) || r <= 0) return;
    var ratingOk = (r >= 4.0) || (cnt >= 10 && r >= 3.8);
    if (!ratingOk) return;
    var spec = cafeSpecialtyOf(p);
    var blogHit = !!p._nicafeHit;
    if (!spec && !blogHit) return;
    var reason = spec ? spec : '블로그 감성 후기';
    var badge = '✨ 느좋 · ' + reason + (spec ? ('·★' + (Math.round(r * 10) / 10)) : '');
    var rest = (p.badges || []).filter(function(b) { return !/느좋/.test(b); });
    p.badges = [badge].concat(rest);
    p.verifyBadges = [badge].concat((p.verifyBadges || []).filter(function(b) { return !/느좋/.test(b); }));
    p.feelGood = true;
    p.feelGoodReason = reason;
    p._verifyScore = (p._verifyScore || 0) + 4.5;
  });
}
/* 카페 탭 정렬용: ✨ 느좋은 최상단 가산을 유지하고, 그 밖의 교차검증 배지·인스타 매칭은
   평점·거리 중심 정렬을 방해하지 않도록 가볍게만 반영한다 */
function cafeSortVerify(p) {
  if (!p) return 0;
  if (p.feelGood) return (p._verifyScore || 0);
  return (p._verifyScore || 0) * 0.3;
}
/* 방탈출 추천: 빠방 매칭이 아니어도 빠방·코방에서 자주 언급되는 대표 브랜드 + 높은 평점이면 추천 상위로 */
var ESCAPE_BRAND_RE = /키이스케이프|제로월드|지구별방탈출|지구별|단편선|포인트나인|넥스트에디션|비트포비아|플레이더월드|상상락원|미스테리뮤지엄|셜록홈즈|이스케이프시티/;
function applyPlayRecommend(out) {
  out.forEach(function(p) {
    if (!p || p.cat !== 'play') return;
    var txt = (p.name || '') + ' ' + (p.category_name || '') + ' ' + (p.note || '');
    if (!/방탈출|이스케이프|미스테리|탈출게임/.test(txt)) return;
    var hasBbabang = (p.badges || []).indexOf('🔐 빠방 인기') >= 0;
    var brand = ESCAPE_BRAND_RE.test(p.name || '');
    var rv = (p.rating !== null && p.rating !== undefined) ? Number(p.rating) : NaN;
    var high = isFinite(rv) && rv >= 4.0;
    if (!hasBbabang && !(brand && (high || !isFinite(rv)))) return;
    var rest = (p.badges || []).filter(function(b) { return b !== '🔐 방탈출 추천' && b !== '🔐 빠방 인기'; });
    var head = ['🔐 빠방 인기'];
    if (hasBbabang || brand) head.push('🔐 방탈출 추천');
    p.badges = head.concat(rest);
    if (brand) p._verifyScore = (p._verifyScore || 0) + 3.5;
    if (high) p._verifyScore = (p._verifyScore || 0) + 1.5;
    if (!hasBbabang) p._verifyScore = (p._verifyScore || 0) + 1.0;
  });
}

/* ---------- 3-d) 반경 자동 확장 · 소규모(읍·면·리) 판별 ----------
   어느 작은 읍·면·리·외딴 현위치를 찍어도 주변 실제 음식점이 20곳 이상 나오도록,
   2km 결과가 부족하면 5→10→15→20km로 반경을 넓혀 재조회한다. */
var EXPAND_STEPS = [2000, 5000, 10000, 15000, 20000];
var EXPAND_MIN = {
  all: { food: 20 },
  food: { food: 20 },
  cafe: { cafe: 20 },
  play: { play: 15 },
  see: { see: 15 },
  event: { event: 10 },
  cinema: { cinema: 12 },
  walk: { walk: 8 },
  solo: { solo: 12 }
};
function meetsExpandNeed(list, cat, rad) {
  var spec = EXPAND_MIN[cat];
  if (!spec) return true;
  var within = list.filter(function(p) {
    return p.distance === null || p.distance === undefined || p.distance <= rad + 30;
  });
  for (var k in spec) {
    if (!Object.prototype.hasOwnProperty.call(spec, k)) continue;
    var n = 0;
    for (var i = 0; i < within.length; i++) { if (within[i].cat === k) n++; }
    if (n < spec[k]) return false;
  }
  return true;
}
/* 주소가 읍·면·리 단위인 소규모 지역인지 (예: 강원특별자치도 철원군 갈말읍 신철원리) */
function isSmallTownArea(center, q) {
  var txt = String((center && center.addr) || '');
  var toks = txt.split(/\s+/).filter(Boolean);
  for (var i = 0; i < toks.length; i++) {
    var t = toks[i];
    if (/(읍|면)$/.test(t)) return true;
    if (/리$/.test(t) && !/(로|길|고등학교|대학교)$/.test(t)) return true;
  }
  var qs = String(q || '').trim();
  if (qs && /(읍|면|리)$/.test(qs)) return true;
  return false;
}
/* 동네 핵심 가게 신호(0~1): 여러 검색어에 반복 노출 + 지역명 일치 + 블로그 리뷰 수.
   별점이 없는 가게도 상권 안에서의 존재감을 공정하게 반영하기 위한 공통 지표 */
function regionTokenOfQuery(q) {
  var toks = String(q || '').trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return '';
  var last = toks[toks.length - 1];
  if (/^(전체|맛집|식당|카페|놀거리|볼거리|행사|숙소|추천)$/.test(last) && toks.length > 1) last = toks[toks.length - 2];
  return last.replace(/(리|동|읍|면)$/, '') || last;
}
/* 소규모 동네 상권 중심(700m 안)에서 반복 노출·블로그 신호가 강한 생활밀착 가게 가산:
   별점이 아직 없는 프랜차이즈·분식·회관·국밥집도 동네 필수 가게로 위로 올린다 */
function stapleBonusOf(p, smallTown) {
  if (!smallTown || !p) return 0;
  if (p.cat !== 'food' && p.cat !== 'cafe') return 0;
  var sig = Number(p.signal || 0) || 0;
  if (sig < 0.55) return 0;
  if (p.distance !== null && p.distance !== undefined && p.distance > 700) return 0;
  var hasRating = (p.rating !== null && p.rating !== undefined && Number(p.rating) > 0);
  if (!hasRating) return 0.9;
  if (Number(p.reviewCount || 0) <= 2) return 0.55;
  return 0;
}
function computeSignals(out, q, smallTown) {
  var tok = regionTokenOfQuery(q);
  out.forEach(function(p) {
    /* 별점이 없고 블로그 신호도 없는 가게는 상호 일치만으로 붙은 교차검증 가산을 크게 줄인다
       (예: '기와집' 같은 흔한 상호가 블로그 글 한 줄에 걸려 1등으로 튀는 오탐 방지) */
    if (p.rating === null || p.rating === undefined) {
      var hasBlog = Number(p.blogReviewCount || 0) > 0;
      if (!hasBlog && p._verifyScore) p._verifyScore = p._verifyScore * 0.2;
    } else if (Number(p.rating) < 3.5 && p._verifyScore) {
      /* 평점이 낮은데 외부 검색 문구만 걸린 경우(흔한 상호 오탐 등)는 보조 신호로 약하게만 반영 */
      p._verifyScore = p._verifyScore * 0.35;
    }
    var hits = Math.max(1, Number(p._hits || 1));
    var s = Math.min(0.45, (hits - 1) * 0.12);
    if (tok) {
      var hay = String(p._addrAll || (String(p.name || '') + ' ' + String(p.addr || ''))).replace(/\s+/g, '');
      if (hay.indexOf(tok) >= 0) s += 0.25;
    }
    var blog = Number(p.blogReviewCount || 0) || 0;
    if (blog > 0) s += Math.min(0.4, 0.16 * Math.log(blog + 1) / Math.LN10 + 0.1);
    if (smallTown) s = Math.min(1, s * 1.15);
    p.signal = Math.round(Math.min(1, s) * 100) / 100;
  });
}

/* ---------- 4) 핸들러 ---------- */
async function handlePlaces(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    Object.keys(CORS).forEach(function(k) { res.setHeader(k, CORS[k]); });
    res.end('');
    return;
  }
  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, { ok: false, reason: 'method_not_allowed' });
    return;
  }

  var key = String(process.env.KAKAO_REST_API_KEY || '').trim();
  var naverMode = hasNaverSearch();
  if (!key && !naverMode) {
    send(res, 503, { ok: false, reason: 'no_api_key', message: 'Vercel 환경변수에 네이버 검색 API 키(NCP API HUB: NCP_API_KEY_ID·NCP_API_KEY 또는 NAVER_CLIENT_ID·NAVER_CLIENT_SECRET)를 설정해 주세요.' });
    return;
  }
  var provider = naverMode ? 'naver' : 'kakao-temporary';

  var qp = parseQuery(req.url || '');
  var q = String(qp.q || '').trim();
  var kw = String(qp.kw || '').trim().slice(0, 40);

  var lat = parseFloat(qp.lat), lng = parseFloat(qp.lng);
  var hasPoint = isFinite(lat) && isFinite(lng) && (lat !== 0 || lng !== 0);

  if (!q && !hasPoint) {
    send(res, 400, { ok: false, reason: 'missing_query', message: 'q(지역명) 또는 lat·lng 를 넣어 주세요.' });
    return;
  }

  var cat = String(qp.cat || 'all').trim().toLowerCase();
  if (VALID_CATS.indexOf(cat) < 0) cat = 'all';
  var isKw = !!kw;
  var isSolo = (cat === 'solo');
  var tier = String(qp.tier || 'all').trim().toLowerCase();
  if (!STAY_TIERS[tier]) tier = 'all';
  var mode = String(qp.mode || '').trim();
  if (mode !== 'now' && mode !== 'trip') mode = '';

  var radius = parseInt(qp.radius, 10);
  if (!radius || isNaN(radius)) radius = 2000;
  radius = Math.max(200, Math.min(20000, radius));

  var limit = parseInt(qp.limit, 10);
  if (!limit || isNaN(limit)) limit = 80;
  limit = Math.max(1, Math.min(120, limit));

  try {
    var tStart = Date.now();
    var timings = {};
    var center = null;
    if (hasPoint) {
      center = { lat: lat, lng: lng, addr: q || '', matched: q || '' };
      if (q) {
        /* 좌표가 있어도 지역명이 있으면 표시용 주소를 보강한다 */
        try {
          var ar = await kakao('address', { query: q, size: 1 }, key);
          var ad = docList(ar);
          if (ad.length) center.addr = ad[0].address_name || ad[0].road_address_name || '';
        } catch (e) { /* optional */ }
      } else {
        /* 좌표만 넘어온 현위치 검색이면 역지오코딩으로 동네 이름을 보강한다 */
        try {
          var rgUrl = 'https://dapi.kakao.com/v2/local/geo/coord2regioncode.json?' + buildQuery({ x: lng, y: lat });
          var rgRes = await withTimeout(fetch(rgUrl, {
            method: 'GET',
            headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
          }), 3000);
          var rgBody = null;
          try { rgBody = await rgRes.json(); } catch (e) { rgBody = null; }
          var rd = (rgBody && Array.isArray(rgBody.documents)) ? rgBody.documents : [];
          if (rd.length) {
            var reg = rd.find(function(x) { return x.region_type === 'H'; }) || rd[0];
            var shortName = [reg.region_2depth_name, reg.region_3depth_name].filter(Boolean).join(' ');
            center.addr = reg.address_name || shortName || '';
            center.matched = shortName || reg.address_name || '';
            center.region1 = reg.region_1depth_name || '';
            center.region2 = reg.region_2depth_name || '';
            center.region3 = reg.region_3depth_name || '';
          }
        } catch (e) { /* optional */ }
      }
    } else {
      center = naverMode ? await resolveCenterNaver(q, key) : await resolveCenter(q, key);
      if (center && center.error === 'invalid_api_key') {
        send(res, 502, { ok: false, reason: 'invalid_api_key', message: '지도 검색 API 키가 올바르지 않아요.' });
        return;
      }
      if (!center) {
        send(res, 200, {
          ok: false, reason: 'no_result', query: q, cat: cat, mode: mode || null,
          center: null, radius: radius, count: 0, places: [],
          message: '지역명으로 중심 좌표를 찾지 못했어요. 동·읍·면 이름으로 다시 검색해 보세요.'
        });
        return;
      }
    }

    var admin = adminOf(center.addr, q);
    var regionCtx = buildRegionCtx(center, q, admin);

    /* 지오코딩 전용: 우리집 등록 등에 쓸 좌표만 바로 돌려준다 */
    if (String(qp.geocode || '') === '1') {
      send(res, 200, {
        ok: true, geocode: true, query: q || null,
        center: { lat: center.lat, lng: center.lng, addr: center.addr || '', name: center.matched || q || '' }
      });
      return;
    }
    timings.center = Date.now() - tStart;

    /* 실시간 행사 보강: 현재 연·월(KST) + 기준 지역(시·구·군·동) 웹·블로그 검색 (로컬 검색과 병렬 실행) */
    var eventRegion = (regionCtx && regionCtx.queryRegion) ? regionCtx.queryRegion : String(q || center.matched || center.addr || admin || '').trim();
    var eventWebPromise = null;
    if (!isKw && (cat === 'event' || cat === 'all')) {
      var evQuery = kstYearMonth() + ' ' + eventRegion + ' 팝업스토어 축제 전시회 미술관 행사';
      var evTasks = [
        searchWebDocs('web', evQuery, 20, 'accuracy', key, 2500),
        searchWebDocs('blog', evQuery, 20, 'accuracy', key, 2500)
      ];
      if (!naverMode && (process.env.NAVER_CLIENT_ID || '').trim() && (process.env.NAVER_CLIENT_SECRET || '').trim()) {
        evTasks.push(naverSearch('blog', evQuery, 2500));
        evTasks.push(naverSearch('webkr', evQuery, 2500));
      }
      eventWebPromise = Promise.all(evTasks).then(function(arr) {
        var all = [];
        arr.forEach(function(a) { if (Array.isArray(a)) all = all.concat(a); });
        return all;
      }, function() { return []; });
    }
    /* 실시간 전시회 보강: 현재 연·월 + 기준 지역의 웹·블로그 전시회 글 (parseEventPeriod 날짜 필터 통과분만) */
    var exhibitWebPromise = null;
    var exhibitQuery = '';
    if (!isKw && (cat === 'see' || cat === 'all' || cat === 'event')) {
      exhibitQuery = kstYearMonth() + ' ' + eventRegion + ' 전시회 미술관 갤러리';
      var exTasks = [
        searchWebDocs('web', exhibitQuery, 20, 'accuracy', key, 2500),
        searchWebDocs('blog', exhibitQuery, 20, 'accuracy', key, 2500),
        searchWebDocs('web', kstYearMonth() + ' ' + eventRegion + ' 이번주 전시회 일정', 20, 'accuracy', key, 2500)
      ];
      if (!naverMode && (process.env.NAVER_CLIENT_ID || '').trim() && (process.env.NAVER_CLIENT_SECRET || '').trim()) {
        exTasks.push(naverSearch('blog', exhibitQuery, 2500));
        exTasks.push(naverSearch('webkr', exhibitQuery, 2500));
      }
      exhibitWebPromise = Promise.all(exTasks).then(function(arr) {
        var all = [];
        arr.forEach(function(a) { if (Array.isArray(a)) all = all.concat(a); });
        return all;
      }, function() { return []; });
    }

    /* 교차 검증: 블루리본·지자체 업무추진비·네이버/구글·인스타 핫플 (로컬 검색과 병렬 실행) */
    var verifyPromise = (!isKw && !isSolo && cat !== 'stay' && cat !== 'event' && cat !== 'cinema' && cat !== 'walk') ? collectVerifyDocs(admin, q, key) : Promise.resolve([]);

    /* 지자체 모범음식점·업무추진비 블로그 보강: 기준 행정구역(admin)만 알면 바로 병렬 조회를 시작한다
       (기존에는 로컬 검색·검증이 끝난 뒤 순차로 기다려 응답이 그만큼 늦어졌다) */
    var blogRefPromise = null;
    if (!isKw && admin && (cat === 'all' || cat === 'food')) {
      blogRefPromise = Promise.allSettled([
        searchWebDocs('blog', admin + ' 모범음식점', 20, 'accuracy', key, 2200),
        searchWebDocs('blog', admin + ' 업무추진비 맛집', 20, 'accuracy', key, 2200)
      ]).then(function(br) {
        var docs = [];
        br.forEach(function(r) {
          if (r.status === 'fulfilled' && Array.isArray(r.value)) docs = docs.concat(r.value);
        });
        return docs;
      }, function() { return []; });
    }

    var seen = {};
    var outById = {};
    var forcedTier = (cat === 'stay') ? tier : null;
    var rawCount = 0;
    var out = [];

    /* 라운드(반경 rd) 하나를 조회해 out 에 합친다. 반경 자동 확장 재조회에도 같은 함수를 쓴다 */
    async function collectRound(rd) {
    /* 네이버 검색 API 키가 있으면 네이버 지역 검색이 기본 베이스다 */
    if (naverMode) {
      var nres = await collectNaverRound(q, cat, center, rd, tier, isKw ? kw : '');
      if (!nres.ok) return { ok: false, authFailed: nres.authFailed, settled: [] };
      nres.docs.forEach(function(doc) {
        if (!doc || !doc.id || seen[doc.id]) return;
        seen[doc.id] = 1;
        var ndc = isKw ? catOfLoose(doc) : catOf(doc, null);
        if (!ndc) return;
        if (cat !== 'all' && ndc !== cat && !isSolo && !isKw) return;
        if (ndc === 'event' && !localEventInRegion(doc, regionCtx)) return;
        var ndLat = parseFloat(doc.y), ndLng = parseFloat(doc.x);
        if (!isFinite(ndLat) || !isFinite(ndLng)) return;
        var ndist = haversine(center, { lat: ndLat, lng: ndLng });
        if (!isFinite(ndist) || ndist > rd + 300) return;
        var nplace = normalize(doc, ndc, ndist);
        nplace._hits = nres.hits[doc.id] || 1;
        nplace._addrAll = String(doc.address_name || '') + ' ' + String(doc.road_address_name || '') + ' ' + String(doc.place_name || '');
        if (isSolo) {
          if (ndc === 'event' || !soloAllowed(nplace)) return;
          nplace.realCat = ndc;
          nplace.soloKind = ndc;
          nplace.soloTag = soloTagOf(ndc, nplace);
          nplace.cat = 'solo';
          nplace.badges = [nplace.soloTag].concat((nplace.badges || []).filter(function(b) { return b !== nplace.soloTag; }));
        }
        out.push(nplace);
        outById[nplace.id] = { place: nplace, model: false, gov: false, review: false, score: 0, hits: nplace._hits };
      });
      return { ok: true, authFailed: false };
    }
    var jobs = isKw ? buildKwJobs(kw, center, rd) : buildJobs(cat, q, center, rd, tier, admin, regionCtx);
    var settled = await Promise.all(jobs.map(function(job) {
      return kakao(job.endpoint, job.params, key, job.timeout || 4000).then(function(r) {
        return { job: job, r: r };
      }, function() {
        return { job: job, r: null };
      });
    }));

    var authFailed = settled.some(function(x) { return x.r && (x.r.status === 401 || x.r.status === 403); });
    var anyOk = settled.some(function(x) { return x.r && x.r.ok; });
    if (!anyOk) return { ok: false, authFailed: authFailed, settled: settled };
    settled.forEach(function(item) {
      var docs = docList(item.r);
      var jobRadius = (item.job.params && item.job.params.radius) ? Number(item.job.params.radius) : rd;
      var limitDist = item.job.tag ? Math.max(rd, 3000) + 300 : Math.max(rd, jobRadius || 0) + 300;
      docs.forEach(function(doc) {
        if (!doc || !doc.id) return;
        rawCount++;
        var tag = item.job.tag || '';
        if (seen[doc.id]) {
          var ex = outById['k' + String(doc.id)];
          if (ex) {
            ex.place._hits = (ex.place._hits || 1) + 1; /* 여러 검색어에 반복 노출된 동네 핵심 가게 신호 */
            ex.hits = ex.place._hits;
            if (tag && ex.place.cat === 'food') { if (tag === 'model') ex.model = true; else ex.gov = true; }
          }
          return;
        }
        seen[doc.id] = 1;
        /* 키워드 검색(kw): 유흥주점·나이트클럽·공간대여 같은 무관한 업종은 검색어가 그 계열이 아닐 때 제외 */
        if (isKw) {
          var kwHay = String(doc.category_name || '') + ' ' + String(doc.place_name || '');
          if (/유흥시설|유흥주점|나이트|클럽|룸살롱|룸싸롱/.test(kwHay) && !/유흥|나이트|클럽|룸살롱|주점|룸싸롱/.test(kw)) return;
          if (/공간대여|전문대행/.test(kwHay) && !/파티룸|공간|대여|연습실|스튜디오/.test(kw)) return;
        }
        var dc = isKw ? catOfLoose(doc) : catOf(doc, item.job.hint);
        if (!dc) return;
        /* 산책 코스용 동반 카페·식당(walkCompanion)은 cat=walk에서만 함께 허용한다 */
        var isWalkCompanion = (cat === 'walk' && dc !== 'walk' && (dc === 'cafe' || dc === 'food'));
        /* 전시·볼거리 탭에도 연극장·소극장은 함께 보여 준다 (영화관은 제외) */
        var isSeeTheater = (cat === 'see' && dc === 'cinema' && theaterKindOf(doc) === 'theater');
        if (cat !== 'all' && dc !== cat && !isWalkCompanion && !isSeeTheater && !isSolo && !isKw) return;
        /* 행사는 기준 지역(주소에 시·구·군·동 포함)에 실제로 있는 것만 남긴다 */
        if (dc === 'event' && !localEventInRegion(doc, regionCtx)) return;
        var dLat = parseFloat(doc.y), dLng = parseFloat(doc.x);
        if (!isFinite(dLat) || !isFinite(dLng)) return;
        var dist = (doc.distance !== undefined && doc.distance !== null && doc.distance !== '')
          ? parseFloat(doc.distance) : haversine(center, { lat: dLat, lng: dLng });
        if (!isFinite(dist)) dist = haversine(center, { lat: dLat, lng: dLng });
        if (dist > limitDist) return;
        var place = normalize(doc, dc, dist);
        place._hits = 1;
        place._addrAll = String(doc.address_name || '') + ' ' + String(doc.road_address_name || '') + ' ' + String(doc.place_name || '');
        if (isWalkCompanion) place.walkCompanion = true;
        if (isSolo) {
          /* 혼자 놀기: 다인 위주 장소는 제외하고, 원래 업종을 soloTag로 붙인다 */
          if (dc === 'event' || !soloAllowed(place)) return;
          place.realCat = dc;
          place.soloKind = dc;
          place.soloTag = soloTagOf(dc, place);
          place.cat = 'solo';
          place.badges = [place.soloTag].concat((place.badges || []).filter(function(b) { return b !== place.soloTag; }));
          if (dc === 'cinema' && !place.cinemaBrand) place.cinemaBrand = cinemaBrandOf(place.name + ' ' + place.category_name);
        } else if (item.job.hint === 'book' && dc === 'see') {
          /* 볼거리 탭의 서점 보강 결과 */
          place.bookStore = true;
          place._verifyScore = (place._verifyScore || 0) + 2.5;
          place.badges = ['📚 서점'].concat((place.badges || []).filter(function(b) { return b !== '📚 서점'; }));
        }
        /* 카카오 로컬 행사도 상호에 날짜·종료 문구가 있으면 KST 오늘 기준으로 걸러낸다 */
        if (dc === 'event') {
          var evPer = parseEventPeriod(String(doc.place_name || '') + ' ' + String(doc.category_name || ''));
          if (evPer.expired) return;
          if (evPer.from) place.from = evPer.from;
          if (evPer.to) place.to = evPer.to;
        }
        out.push(place);
        outById[place.id] = { place: place, model: (tag === 'model'), gov: (tag === 'gov'), review: false, score: 0, hits: 1 };
      });
    });
    return { ok: true, authFailed: false };
    }

    var round0 = await collectRound(radius);
    if (!round0.ok) {
      if (round0.authFailed) {
        send(res, 502, { ok: false, reason: 'invalid_api_key', message: '지도 검색 API 키가 올바르지 않아요.' });
        return;
      }
      var dbgMsg = String(qp.dbg || '') === '1' ? (' ' + (round0.settled || []).map(function(x) { return (x.r ? x.r.status : 'err'); }).join(',')) : '';
      send(res, 502, { ok: false, reason: 'upstream_error', message: '지도 검색 API 호출에 실패했어요.' + dbgMsg });
      return;
    }

    /* 숙소 종류 분류(호텔·리조트 / 모텔·부티크 / 펜션·게하) — 수집 직후 붙여 rating 대상 고를 때 쓴다 */
    if (cat === 'stay') out.forEach(function(p) { p.stayKind = stayKindOf(p); });

    /* 키워드 검색 반경 자동 확장: 2km→5km→10km→20km 중 결과가 15곳 이상인 최소 반경을 사용한다 */
    var usedRadius = radius;
    if (isKw) {
      var minReq = Math.max(1000, Math.min(20000, radius));
      var kwSteps = KW_RADIUS_STEPS.filter(function(r) { return r >= minReq; });
      if (!kwSteps.length) kwSteps = [minReq];
      usedRadius = kwSteps[kwSteps.length - 1];
      for (var ksi = 0; ksi < kwSteps.length; ksi++) {
        var cntWithin = 0;
        for (var koi = 0; koi < out.length; koi++) {
          var dR = out[koi].distance;
          if (dR === null || dR === undefined || dR <= kwSteps[ksi]) cntWithin++;
        }
        if (cntWithin >= 15) { usedRadius = kwSteps[ksi]; break; }
      }
      out = out.filter(function(p) { return p.distance === null || p.distance === undefined || p.distance <= usedRadius + 30; });
    } else if (EXPAND_MIN[cat]) {
      /* 읍·면·리·외딴 현위치 범용 반경 자동 확장:
         요청 반경 결과가 기준(음식점 20곳 등)에 못 미치면 5→10→15→20km로 넓혀 다시 조회한다 */
      var expSteps = EXPAND_STEPS.filter(function(r) { return r >= radius; });
      if (!expSteps.length) expSteps = [radius];
      for (var exi = 0; exi < expSteps.length; exi++) {
        var stR = expSteps[exi];
        if (stR > radius) {
          if (Date.now() - tStart > 5200) break; /* 서버리스 10초 제한 안에서 확장 */
          var rr = await collectRound(stR);
          if (!rr.ok) break;
        }
        usedRadius = stR;
        if (meetsExpandNeed(out, cat, stR)) break;
      }
      out = out.filter(function(p) { return p.distance === null || p.distance === undefined || p.distance <= usedRadius + 30; });
    }
    timings.collect = Date.now() - tStart;

    /* (행사·전시 웹 보강 결과는 교차 검증·블로그 보강 뒤, 평점 조회와 병렬로 합친다) */

    /* 교차 검증 배지·가산점 반영 (행사·전시 웹 보강보다 먼저 반영해 평점 조회 우선순위를 정한다) */
    var verifyGroups = [];
    try { verifyGroups = await verifyPromise; applyVerifyToPlaces(out, verifyGroups); } catch (e) { /* 검증 실패해도 기본 결과 유지 */ }
    timings.verify = Date.now() - tStart;

    /* 지자체 회계·모범음식점·리뷰 언급 (앞서 로컬 검색과 병렬로 시작해 둔 결과를 반영 · 실패해도 기본 결과 유지) */
    var foodRecs = out.filter(function(p) { return p.cat === 'food'; });
    if (foodRecs.length && admin && cat !== 'walk' && cat !== 'cinema' && !isSolo && !isKw) {
      var blogDocs = [];
      try {
        if (blogRefPromise) {
          blogDocs = await blogRefPromise;
        } else {
          var blogRes = await Promise.allSettled([
            searchWebDocs('blog', admin + ' 모범음식점', 20, 'accuracy', key, 2200),
            searchWebDocs('blog', admin + ' 업무추진비 맛집', 20, 'accuracy', key, 2200)
          ]);
          blogRes.forEach(function(r) {
            if (r.status === 'fulfilled' && Array.isArray(r.value)) blogDocs = blogDocs.concat(r.value);
          });
        }
      } catch (e) { blogDocs = []; }
      if (blogDocs.length) {
        blogDocs.forEach(function(d) {
          var txt = flattenDoc(d);
          var hasModel = /모범\s*음식점|모범음식점/.test(txt);
          var hasGov = /업무추진비|공무원|구청|군청|시청/.test(txt);
          if (!hasModel && !hasGov) return;
          foodRecs.forEach(function(p) {
            if (p.name.length < 2 || txt.indexOf(p.name) < 0) return;
            var meta = outById[p.id]; if (!meta) return;
            meta.review = true;
            if (hasModel) meta.model = true;
            if (hasGov) meta.gov = true;
          });
        });
      }
      out.forEach(function(p) {
        if (p.cat !== 'food') return;
        var meta = outById[p.id]; if (!meta) return;
        var refBadges = [];
        if (meta.gov) refBadges.push('🏛️ 지자체·공무원 참고');
        if (meta.model || meta.review) refBadges.push('🏅 모범·리뷰 참고');
        if (refBadges.length) {
          p.refBadges = refBadges;
          p.govRef = !!meta.gov;
          p.modelRef = !!(meta.model || meta.review);
          p.badges = refBadges.concat((p.badges || []).filter(function(b) { return b !== '실시간'; }));
          p.refNote = refBadges.join(' ') + ' 기준으로 추린 곳이에요. 방문 전 영업시간을 확인해 주세요.';
          p.note = p.refNote;
        }
        p._refScore = (meta.gov ? 2 : 0) + (meta.model ? 2 : 0) + (meta.review ? 1 : 0);
      });
    } else {
      out.forEach(function(p) { var meta = outById[p.id]; if (meta) p._refScore = (meta.model ? 2 : 0) + (meta.gov ? 2 : 0); });
    }

    /* 실제 평점·영업시간 조회: 상위 20~40곳(숙소는 60곳)을 2.5초 타임아웃으로 병렬 조회하고, 조회된 곳에만 붙인다
       행사·전시 웹 보강을 기다리지 않고 바로 시작해 두 작업을 병렬로 진행한다. */
    timings.blog = Date.now() - tStart;
    var debugRating = String(qp.dbg || '') === '1';
    var ratingDiag = [];
    var ratingCap = (cat === 'stay') ? 60 : (cat === 'all' ? 32 : (cat === 'cinema' ? 90 : 40));
    var ratingTargets = isKw
      ? out.slice().sort(function(a, b) { return (a.distance === null ? 1e9 : a.distance) - (b.distance === null ? 1e9 : b.distance); }).slice(0, 36)
      : pickRatingTargets(out, cat, ratingCap, tier).filter(function(p) { var id = String(p.id); return id.indexOf('web_ev_') !== 0 && id.indexOf('web_ex_') !== 0; });
    var ratedCount = 0;
    var hoursCount = 0;
    function applyRatingValue(p, outv) {
      if (debugRating && outv && outv.diag) ratingDiag.push(outv.diag);
      var v = outv && outv.v;
      if (!v) return false;
      p.reviewCount = (v.reviewCount !== null && v.reviewCount !== undefined) ? v.reviewCount : null;
      p.reviews = Array.isArray(v.reviews) ? v.reviews : [];
      p.blogReviewCount = (v.blogReviewCount !== null && v.blogReviewCount !== undefined) ? v.blogReviewCount : null;
      if (v.rating !== null && v.rating !== undefined) { p.rating = v.rating; ratedCount++; }
      if (v.photoUrl) p.photoUrl = v.photoUrl;
      if (v.hotelGrade !== null && v.hotelGrade !== undefined) { p.hotelGrade = v.hotelGrade; p.hotelGradeText = v.hotelGradeText || null; }
      if (Array.isArray(v.stayTags) && v.stayTags.length) p.stayTags = v.stayTags;
      if (Array.isArray(v.stayFacilities) && v.stayFacilities.length) p.stayFacilities = v.stayFacilities;
      if (Array.isArray(v.govCerts) && v.govCerts.length) p.govCerts = v.govCerts;
      if (v.hoursText || v.openStatusText) {
        p.hoursText = v.hoursText || null;
        p.breakText = v.breakText || null;
        p.isOpenNow = (v.isOpenNow === true || v.isOpenNow === false) ? v.isOpenNow : null;
        p.openStatusText = v.openStatusText || null;
        p.openInfo = v.openInfo || null;
        hoursCount++;
      }
      return true;
    }
    var ratingPromise = (async function() {
    if (naverMode) {
      /* 네이버 검색 API에는 별점이 없으므로 별점을 지어내지 않는다.
         대신 상위 가게의 네이버 블로그 리뷰 수(검색 신호)만 병렬로 조회해 붙인다. */
      var blogCap = (cat === 'all' || cat === 'food' || cat === 'cafe') ? 14 : 6;
      var blogTargets = out.slice().sort(function(a, b) {
        var ha = Math.min(4, a._hits || 1), hb = Math.min(4, b._hits || 1);
        if (ha !== hb) return hb - ha;
        return (a.distance === null ? 1e9 : a.distance) - (b.distance === null ? 1e9 : b.distance);
      }).slice(0, blogCap);
      await Promise.all(blogTargets.map(function(p) {
        var bq = (p.name + ' ' + (q || '')).trim();
        return naverFetchJson('blog', bq, { display: 1, ms: 1800 }).then(function(r) {
          var total = (r && r.ok && r.body) ? parseInt((r.body.total !== undefined ? r.body.total : (r.body.meta && (r.body.meta.totalCount !== undefined ? r.body.meta.totalCount : r.body.meta.total))), 10) : NaN;
          if (isFinite(total) && total >= 0) p.blogReviewCount = total;
        }, function() {});
      }));
    } else if (ratingTargets.length) {
      /* panel3 상세(30~40KB)는 한 건에 1초 이상 걸리므로 동시 수를 줄이면 파도가 늘어 오히려 느리다.
         전부 병렬로 보내고, 타임아웃·실패분만 1초 예산으로 짧게 한 번 더 시도한다. */
      var ratingPassT0 = Date.now();
      var ratingRes = await Promise.allSettled(ratingTargets.map(function(p) {
        return kakaoMapRating(String(p.id).replace(/^k/, ''), 2500);
      }));
      timings.ratingPass1 = Date.now() - ratingPassT0;
      var retryList = [];
      ratingRes.forEach(function(r, i) {
        if (r.status !== 'fulfilled' || !applyRatingValue(ratingTargets[i], r.value)) retryList.push(ratingTargets[i]);
      });
      timings.ratingRetryN = retryList.length;
      /* 서버리스 콜드 스타트에서 첫 병렬 조회가 느려 타임아웃된 곳만 한 번 더 시도 (전체 6.5초 예산 안에서) */
      if (retryList.length && (Date.now() - tStart) < 6500) {
        var retryT0 = Date.now();
        var retryRes = await mapWithLimit(retryList, 8, function(p) {
          return kakaoMapRating(String(p.id).replace(/^k/, ''), 1000);
        });
        retryRes.forEach(function(r, i) {
          if (r.status === 'fulfilled') applyRatingValue(retryList[i], r.value);
        });
        timings.ratingRetry = Date.now() - retryT0;
      }
    }
    })().catch(function() {});

    /* 실시간 웹·블로그에서 찾은 행사 보강 (평점 조회와 병렬로 진행 후 중복 제거) */
    if (eventWebPromise) {
      try {
        var evDocs = await eventWebPromise;
        if (evDocs && evDocs.length) {
          var webEvs = buildWebEvents(evDocs, center, eventRegion, evQuery, regionCtx);
          var evKeys = {};
          out.forEach(function(p) { if (p.cat === 'event') evKeys[normalizeEventKey(p.name)] = 1; });
          webEvs.forEach(function(ev) {
            var k = normalizeEventKey(ev.name);
            if (!k || evKeys[k]) return;
            evKeys[k] = 1;
            out.push(ev);
          });
        }
      } catch (e) { /* 행사 보강 실패해도 기본 결과 유지 */ }
    }

    /* 실시간 웹·블로그에서 찾은 전시회 보강 (평점 조회와 병렬로 진행 후 중복 제거) */
    if (exhibitWebPromise) {
      try {
        var exDocs = await exhibitWebPromise;
        if (exDocs && exDocs.length) {
          var webExs = buildWebExhibits(exDocs, center, eventRegion, exhibitQuery, regionCtx);
          var exKeys = {};
          out.forEach(function(p) { exKeys[normalizeEventKey(p.name)] = 1; });
          /* 평점 조회를 시작한 뒤 합쳐지는 웹 전시 카드에도 교차 검증 배지를 똑같이 적용 */
          try { if (verifyGroups && verifyGroups.length) applyVerifyToPlaces(webExs, verifyGroups); } catch (e2) { /* ignore */ }
          webExs.forEach(function(ex) {
            var k = normalizeEventKey(ex.name);
            if (!k || exKeys[k]) return;
            exKeys[k] = 1;
            if (cat === 'event') {
              /* 지금 행사 탭에서도 전시회 웹 결과를 행사 카드로 보여 준다 */
              ex.cat = 'event';
              ex.stay = 60;
              ex.img = './assets/event_festival.jpg';
              ex.id = 'web_ev_' + String(ex.id).replace(/^web_ex_/, '');
            }
            out.push(ex);
          });
        }
      } catch (e) { /* 전시 보강 실패해도 기본 결과 유지 */ }
    }

    await ratingPromise;
    timings.rating = Date.now() - tStart;

    /* 방탈출(빠방 인기·대표 브랜드) 추천 가산점 */
    applyPlayRecommend(out);

    /* ✨ 느좋 카페: 평점 조회가 끝난 뒤 명확한 기준으로 선발·배지 부여 */
    applyCafeFeelGood(out);

    /* 지자체 공공 인증(gov_certifications) 배지·가산점: 모범음식점·안심식당·백년가게·착한가격업소·위생등급 등 */
    out.forEach(function(p) {
      if (!Array.isArray(p.govCerts) || !p.govCerts.length) return;
      var certTitles = p.govCerts.map(function(c) { return String((c && c.title) || ''); }).filter(function(t) { return t && !/호텔등급/.test(t); });
      if (certTitles.length) {
        var certBadges = certTitles.map(function(t) { return '🏛️ ' + t; });
        p.badges = certBadges.concat((p.badges || []).filter(function(b) { return certBadges.indexOf(b) < 0; }));
      }
      var cscore = 0;
      p.govCerts.forEach(function(c) {
        var t = String((c && c.title) || '');
        if (/모범음식점|안심식당|백년가게|착한가격|위생등급|우수관광|관광식당|명인|명장|우수|인증/.test(t)) cscore += 3;
        else if (/호텔등급/.test(t)) cscore += 0.5;
        else cscore += 1.5;
      });
      p._certScore = cscore;
    });

    /* 숙소 가격대·종류 필터: panel3 호텔등급까지 반영해 최종 분류한다.
       all=전체(모텔·호텔·펜션 다) / budget·mid·premium = stayTierOf 로 100% 상호 배제 */
    var premiumEmpty = false;
    if (cat === 'stay') {
      out.forEach(function(p) { p.stayKind = stayKindOf(p); });
      if (tier !== 'all') out = out.filter(function(p) { return stayMatchesTier(p, tier); });
      if (tier === 'premium' && !out.length) premiumEmpty = true;
      var wantKind = String(qp.kind || '').trim().toLowerCase();
      if (wantKind === 'hotel' || wantKind === 'motel' || wantKind === 'pension') {
        out = out.filter(function(p) { return p.stayKind === wantKind; });
      }
    }

    /* 소규모 지역(읍·면·리 또는 2km 안에 음식점·카페가 드문 곳): 프랜차이즈 감점을 적용하지 않는다.
       대도시 핫플 도심에서는 프랜차이즈를 완만하게(-1점 내외)만 뒤로 보낸다. */
    var smallTown = isSmallTownArea(center, q);
    if (!smallTown && (cat === 'all' || cat === 'food' || cat === 'cafe')) {
      var nearCount = 0;
      for (var nci = 0; nci < out.length; nci++) {
        var np = out[nci];
        if ((np.cat === 'food' || np.cat === 'cafe') && np.distance !== null && np.distance !== undefined && np.distance <= 2000) nearCount++;
      }
      if (nearCount < 12) smallTown = true;
    }

    /* 별점이 없어도 상권 안 존재감(반복 노출·지역명 일치·블로그 리뷰)을 공통 점수로 반영 */
    computeSignals(out, q, smallTown);
  out.forEach(function(p) { p._stapleBonus = stapleBonusOf(p, smallTown); });

    out.sort(function(a, b) {
      /* 개별 탭·키워드 검색은 "근처 가게"가 우선이 되도록 거리 감점을 섞는다 (전체 코스·숙소는 기존 그대로) */
      var isTab = (cat !== 'all' && cat !== 'stay');
      function dPen(p, w) {
        var dd = (p.distance === null || p.distance === undefined) ? 0 : (+p.distance / 1000);
        if (!isFinite(dd) || dd < 0) dd = 0;
        return Math.min(20, dd) * w;
      }
      /* 키워드 검색 결과: 평점·교차검증 점수(거리 감점 반영) → 가까운 순
         연극·공연·전시 계열 검색어면 해당 유형(연극장·전시 공간)을 위로, 무관한 곳은 아래로 */
      if (isKw) {
        var kwT = /연극|연극장|소극장|뮤지컬|공연|극장|아트홀|대학로|씨어터/.test(kw);
        var kwE = /전시|미술관|갤러리|전시관|미디어아트|사진전|기획전|특별전/.test(kw);
        function kwRel(p) {
          if (kwT) return (p.cat === 'cinema') ? 3 : -2;
          if (kwE) return p.exhibition ? 3 : -2.5;
          return 0;
        }
        var kqa = ratingScoreOf(a, smallTown) + (a._verifyScore || 0) + (a._certScore || 0) + kwRel(a) - dPen(a, 0.45);
        var kqb = ratingScoreOf(b, smallTown) + (b._verifyScore || 0) + (b._certScore || 0) + kwRel(b) - dPen(b, 0.45);
        if (Math.abs(kqa - kqb) > 1e-9) return kqb - kqa;
        var kda = a.distance === null ? 1e9 : a.distance, kdb = b.distance === null ? 1e9 : b.distance;
        if (kda !== kdb) return kda - kdb;
        return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
      }
      /* 혼자 놀기: 혼놀 적합도 점수 우선 */
      if (cat === 'solo') {
        var sra = soloRankScore(a), srb = soloRankScore(b);
        if (sra !== srb) return srb - sra;
      }
      /* 전시·볼거리 탭: 전시회·미술관·갤러리 → 연극장·소극장 → 그 밖 전시·문화 → 서점 → 관광·공원 순 */
      if (cat === 'see') {
        function seeRank(p) {
          if (p.exhibition) return 0;
          if (p.cat === 'cinema') return 1;
          if (p.bookStore) return 4;
          if (p.cat === 'see' && /관광|명소|테마거리|도보여행|공원|하천|산$|광장/.test(String(p.category_name || ''))) return 5;
          return 3;
        }
        var vkr = seeRank(a) - seeRank(b);
        if (vkr !== 0) return vkr;
        var vqa = ratingScoreOf(a, smallTown) + (a._verifyScore || 0) + (a._certScore || 0) - dPen(a, 0.4);
        var vqb = ratingScoreOf(b, smallTown) + (b._verifyScore || 0) + (b._certScore || 0) - dPen(b, 0.4);
        if (Math.abs(vqa - vqb) > 1e-9) return vqb - vqa;
        var vda = a.distance === null ? 1e9 : a.distance, vdb = b.distance === null ? 1e9 : b.distance;
        if (vda !== vdb) return vda - vdb;
        return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
      }
      /* cat=all: 방탈출·보드게임·사격·VR·클라이밍·공방 같은 찐 놀거리(play)를 최상단으로 */
      function catRank(p) {
        if (cat === 'all' && p.cat === 'play' && funScoreOf(p) > 0) return 0.5;
        return CAT_ORDER[p.cat] === undefined ? 9 : CAT_ORDER[p.cat];
      }
      /* 산책 탭: 산책 스팟을 먼저, 동반 카페·식당은 뒤에 (각각 점수·거리순) */
      if (cat === 'walk' && (a.cat === 'walk') !== (b.cat === 'walk')) return a.cat === 'walk' ? -1 : 1;
      var ca = catRank(a), cb = catRank(b);
      if (ca !== cb) return ca - cb;
      /* 지금 행사 탭: 카카오 로컬 실제 행사 장소를 먼저, 웹 검색으로 보강한 행사는 그 뒤에 */
      if (a.cat === 'event' && b.cat === 'event') {
        var wa = String(a.id).indexOf('web_ev_') === 0 ? 1 : 0;
        var wb = String(b.id).indexOf('web_ev_') === 0 ? 1 : 0;
        if (wa !== wb) return wa - wb;
      }
      var isEat = (a.cat === 'food' || a.cat === 'cafe' || a.cat === 'stay' || a.cat === 'cinema' || a.cat === 'walk' || a.cat === 'solo');
      if (cat === 'all' && (a.exhibition !== b.exhibition)) return a.exhibition ? -1 : 1;
      /* 산책 스팟은 대표 걷기 스팟 우선 점수(walkRankScore)로 정렬 */
      if (cat === 'walk' && a.cat === 'walk' && b.cat === 'walk') {
        var wsa = walkRankScore(a), wsb = walkRankScore(b);
        if (wsa !== wsb) return wsb - wsa;
      }
      /* 식당·카페·숙소: 카카오맵 평점 + 교차검증·인증 가산점으로 정렬(별점 있는 숙소를 미조회 숙소보다 위로)
         카페 탭은 프랜차이즈·무인/스터디/보드게임/PC·테이크아웃 매장을 일반 추천 뒤로 내린다 */
      if (isEat) {
        var dWeight = smallTown ? 0.18 : 0.4;
        var qa = ratingScoreOf(a, smallTown) + (a._stapleBonus || 0) + (cat === 'cafe' ? cafeSortVerify(a) : (a._verifyScore || 0)) + (a._certScore || 0) + (a._refScore || 0) + (cat === 'cafe' ? cafeDemoteScore(a, smallTown) : 0) - (isTab ? dPen(a, dWeight) : 0);
        var qb = ratingScoreOf(b, smallTown) + (b._stapleBonus || 0) + (cat === 'cafe' ? cafeSortVerify(b) : (b._verifyScore || 0)) + (b._certScore || 0) + (b._refScore || 0) + (cat === 'cafe' ? cafeDemoteScore(b, smallTown) : 0) - (isTab ? dPen(b, dWeight) : 0);
        if (qa !== qb) return qb - qa;
      }
      /* 놀거리(play)는 방탈출·보드게임·사격·양궁·VR·클라이밍·공방을 최상단으로, 지루한 곳은 뒤로 */
      if (!isEat) {
        var fa = funScoreOf(a), fb = funScoreOf(b);
        if (fa !== fb) return fb - fa;
      }
      var ra = (a._refScore || 0) + (a._verifyScore || 0) + (a._certScore || 0) - (isTab ? dPen(a, 0.4) : 0), rb = (b._refScore || 0) + (b._verifyScore || 0) + (b._certScore || 0) - (isTab ? dPen(b, 0.4) : 0);
      if (ra !== rb) return rb - ra;
      if (!isEat) {
        var qa2 = ratingScoreOf(a, smallTown) - (isTab ? dPen(a, 0.4) : 0), qb2 = ratingScoreOf(b, smallTown) - (isTab ? dPen(b, 0.4) : 0);
        if (Math.abs(qa2 - qb2) > 1e-9) return qb2 - qa2;
      }
      var da = a.distance === null ? 1e9 : a.distance;
      var db = b.distance === null ? 1e9 : b.distance;
      if (da !== db) return da - db;
      return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
    });
    if (out.length > limit) {
      if (cat === 'all') {
        /* 전체 보기에서도 실시간 행사가 잘리지 않게 최대 8개까지 자리를 남겨 둔다 */
        var evKeep = out.filter(function(p) { return p.cat === 'event'; }).slice(0, 8);
        var nonEv = out.filter(function(p) { return p.cat !== 'event'; });
        var keepIds = {};
        nonEv.slice(0, Math.max(0, limit - evKeep.length)).forEach(function(p) { keepIds[p.id] = 1; });
        evKeep.forEach(function(p) { keepIds[p.id] = 1; });
        out = out.filter(function(p) { return keepIds[p.id]; }).slice(0, limit);
      } else if (cat === 'walk') {
        /* 산책 스팟은 모두 유지하고, 남는 자리는 동반 카페·식당으로 채운다 */
        var wKeep = out.filter(function(p) { return p.cat === 'walk'; }).slice(0, limit);
        var wComp = out.filter(function(p) { return p.cat !== 'walk'; }).slice(0, Math.max(0, limit - wKeep.length));
        out = wKeep.concat(wComp);
      } else {
        out = out.slice(0, limit);
      }
    }
    out.forEach(function(s, i) { delete s._refScore; delete s._verifyScore; delete s._certScore; delete s._nicafeHit; delete s._sourceUrl; delete s._sourceHost; delete s._query; delete s._hits; delete s._addrAll; delete s._stapleBonus; s.rank = i + 1; });
    timings.total = Date.now() - tStart;

    send(res, 200, {
      ok: true,
      query: q || null,
      kw: kw || null,
      cat: cat,
      tier: forcedTier,
      tierLabel: forcedTier ? STAY_TIERS[forcedTier].label : null,
      mode: mode || null,
      center: { lat: center.lat, lng: center.lng, addr: center.addr || '', name: center.matched || q || '' },
      radius: radius,
      usedRadius: usedRadius,
      expanded: (usedRadius > radius) || undefined,
      smallTown: smallTown || undefined,
      kwTerms: isKw ? kwTermsOf(kw) : undefined,
      count: out.length,
      rawCount: rawCount,
      admin: admin || null,
      provider: provider,
      providerLabel: naverMode ? 'naver' : 'kakao-temporary',
      naverConnected: naverMode,
      commercialRefined: center.commercialRefined || undefined,
      commercialSamples: center.commercialSamples || undefined,
      ratedCount: ratedCount,
      hoursCount: hoursCount,
      premiumEmpty: premiumEmpty,
      message: premiumEmpty ? '이 지역에는 3성급 이상 프리미엄 숙소가 없어요' : undefined,
      dbg: debugRating ? ratingDiag : undefined,
      timings: debugRating ? timings : undefined,
      ratingInfo: naverMode
        ? '네이버 검색 API에는 별점이 없어 별점을 지어내지 않습니다. 상위 가게의 네이버 블로그 리뷰 수만 표시합니다.'
        : '평점(★)과 리뷰 수는 지도 상세의 실제 별점이며, 실제로 조회된 곳에만 표시해요. 조회되지 않은 곳에는 숫자를 만들지 않습니다.',
      hoursInfo: '영업시간·영업중 여부는 확인된 곳에만 표시하며, 확인되지 않은 곳에는 표시하지 않습니다.',
      refInfo: '식당 배지(🏛️·🏅)는 해당 지자체 공개자료·모범음식점·리뷰 언급이 실제로 검색된 곳에만 표시되며, 참고용이에요. 방문 전 영업시간을 확인해 주세요.',
      generatedAt: new Date().toISOString(),
      places: out
    }, (out.length ? OK_CACHE_HEADER : 'no-store'));
  } catch (e) {
    send(res, 500, { ok: false, reason: 'server_error', message: String((e && e.message) || e) });
  }
}

/* ---------- 5) 모듈 내부 핫 캐시(짧은 TTL) + 동일 요청 병합 ----------
   · 정상 응답(ok:true 이고 places 가 비어 있지 않거나 geocode)만 캐시한다. 오류·빈 응답은 캐시하지 않는다.
   · Vercel 엣지 캐시(s-maxage=180, stale-while-revalidate=600) 앞단의 웜 인스턴스용 아주 짧은 캐시다. */
var HOT_TTL = 120 * 1000;
var HOT_MAX = 60;
var HOT_CACHE = {};
var HOT_INFLIGHT = {};
function hotCacheKeyOf(qp) {
  if (String(qp.dbg || '') === '1') return '';
  var keys = Object.keys(qp).sort();
  if (!keys.length) return '';
  return keys.map(function(k) { return k + '=' + String(qp[k]).trim(); }).join('&');
}
function makeRecorderRes() {
  var rec = { status: 200, headers: {}, body: '', done: false, waiters: [] };
  var res = {
    set statusCode(v) { rec.status = v; },
    get statusCode() { return rec.status; },
    setHeader: function(k, v) { rec.headers[String(k).toLowerCase()] = v; },
    getHeader: function(k) { return rec.headers[String(k).toLowerCase()]; },
    end: function(chunk) {
      rec.body = (chunk === undefined || chunk === null) ? '' : String(chunk);
      rec.done = true;
      var ws = rec.waiters; rec.waiters = [];
      ws.forEach(function(fn) { fn(); });
    }
  };
  return { rec: rec, res: res };
}
module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS' || (req.method && req.method !== 'GET' && req.method !== 'HEAD')) {
    return handlePlaces(req, res);
  }
  var qp = parseQuery(req.url || '');
  var hk = hotCacheKeyOf(qp);
  if (!hk) return handlePlaces(req, res);
  var now = Date.now();
  var hit = HOT_CACHE[hk];
  if (hit) {
    if ((now - hit.t) < HOT_TTL) {
      res.setHeader('X-Hot-Cache', 'HIT');
      writeJsonRaw(res, hit.status, hit.raw, hit.cache);
      return;
    }
    delete HOT_CACHE[hk];
  }
  var run = HOT_INFLIGHT[hk];
  if (!run) {
    var made = makeRecorderRes();
    var rec = made.rec;
    var finished = new Promise(function(resolve) {
      rec.waiters.push(function() { resolve(rec); });
    });
    run = Promise.resolve().then(function() { return handlePlaces(req, made.res); }).then(function() {
      return rec.done ? rec : finished;
    }, function(err) {
      if (!rec.done) {
        rec.status = 500;
        rec.headers['cache-control'] = 'no-store';
        rec.body = JSON.stringify({ ok: false, reason: 'server_error', message: String((err && err.message) || err) });
        rec.done = true;
      }
      return rec;
    }).then(function(r) {
      var cache = r.headers['cache-control'] || 'no-store';
      var cacheable = false;
      if (r.status === 200 && r.body) {
        try {
          var parsed = JSON.parse(r.body);
          if (parsed && parsed.ok === true && ((Array.isArray(parsed.places) && parsed.places.length > 0) || parsed.geocode === true)) cacheable = true;
        } catch (e) { cacheable = false; }
      }
      if (cacheable) {
        cache = OK_CACHE_HEADER;
        var keys = Object.keys(HOT_CACHE);
        if (keys.length >= HOT_MAX) delete HOT_CACHE[keys[0]];
        HOT_CACHE[hk] = { t: Date.now(), status: 200, raw: r.body, cache: cache };
      }
      return { status: r.status, raw: r.body, cache: cache };
    });
    HOT_INFLIGHT[hk] = run;
    run.then(function() { delete HOT_INFLIGHT[hk]; }, function() { delete HOT_INFLIGHT[hk]; });
  }
  var outv;
  try { outv = await run; }
  catch (e) {
    if (!res.headersSent) {
      writeJsonRaw(res, 500, JSON.stringify({ ok: false, reason: 'server_error', message: String((e && e.message) || e) }), 'no-store');
    }
    return;
  }
  writeJsonRaw(res, outv.status, outv.raw, outv.cache);
};
