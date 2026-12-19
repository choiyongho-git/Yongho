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
var VALID_CATS = ['all', 'cafe', 'food', 'play', 'see', 'event', 'stay'];
var STAY = { food: 60, cafe: 45, play: 50, see: 40, event: 60, stay: 120 };
var CAT_ORDER = { stay: 0, food: 1, cafe: 2, play: 3, see: 4, event: 5 };
var STAY_TIERS = {
  budget: { label: '가성비', words: ['게스트하우스', '모텔', '호스텔'] },
  mid: { label: '적당히', words: ['펜션', '비즈니스호텔', '부티크 호텔', '감성숙소'] },
  premium: { label: '프리미엄', words: ['특급호텔', '리조트', '풀빌라'] }
};
var STAY_RE = /숙박|호텔|모텔|펜션|리조트|게스트하우스|게스트 ?하우스|호스텔|풀빌라|민박|콘도|글램핑|캠핑장|스테이|풀리조트/;

var CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'Access-Control-Max-Age': '86400'
};

/* ---------- 응답/요청 유틸 ---------- */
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

async function kakao(endpoint, params, key, ms) {
  var url = KAKAO_BASE + endpoint + '.json?' + buildQuery(params);
  var r = await withTimeout(fetch(url, {
    method: 'GET',
    headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
  }), ms || 5000);
  var body = null;
  try { body = await r.json(); } catch (e) { body = null; }
  return { status: r.status, ok: !!r.ok, body: body };
}

function docList(r) {
  if (!r || !r.body || !Array.isArray(r.body.documents)) return [];
  return r.body.documents;
}

/* ---------- 1) 지역명 → 중심 좌표 ---------- */
async function resolveCenter(q, key) {
  /* 1-a) 주소 검색: '연희동', '정자동', '속초' 같은 행정구역명에 정확 */
  try {
    var a = await kakao('address', { query: q, size: 1 }, key);
    if (a.status === 401 || a.status === 403) return { error: 'invalid_api_key', status: a.status };
    var ad = docList(a);
    if (ad.length) {
      var x = parseFloat(ad[0].x), y = parseFloat(ad[0].y);
      if (isFinite(x) && isFinite(y)) {
        return {
          lat: y, lng: x,
          addr: ad[0].address_name || ad[0].road_address_name || q,
          matched: ad[0].address_name || q
        };
      }
    }
  } catch (e) { /* fall through to keyword */ }

  /* 1-b) 키워드 검색 폴백: '홍대', '성수' 처럼 행정동명이 아닌 동네 이름 */
  try {
    var k = await kakao('keyword', { query: q, size: 5 }, key);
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
          matched: pick.place_name || q
        };
      }
    }
  } catch (e) { /* no center */ }

  return null;
}

/* ---------- 2) 업종 분류 · 정규화 ---------- */
var BAR_RE = /술집|호프|맥주|와인바|와인 ?바|칵테일|이자카야|주점|펍|pub|bar\b/i;
var CAFE_RE = /카페|커피|베이커리|제과|디저트|빙수|아이스크림|찻집|전통차|다방|케이크/;
var FOOD_RE = /음식점|한식|중식|일식|양식|분식|국밥|설렁탕|곰탕|해물|해산물|횟집|고기|구이|치킨|피자|파스타|레스토랑|뷔페|죽|떡볶이|돈까스|초밥|라멘|국수|냉면|족발|보쌈|감자탕|찌개|백반/;
var SEE_RE = /문화시설|박물관|미술관|전시|갤러리|도서관|공연장|극장|과학관|관광|명소|공원|해변|해수욕장|유적|사찰|전망대|폭포|생태|수목원|정원/;
var PLAY_RE = /테마파크|유원지|놀이공원|이색|체험|공방|원데이|클래스|향수|도자기|터프팅|베이킹|레저|스포츠|캠핑|수상|스키|골프|랜드|방탈출|보드게임|클라이밍|볼링|당구|포켓볼|사격|양궁|스크린야구|스크린골프|오락실|아케이드|PC방|피씨방|VR|만화카페|만화방|동물카페|고양이카페|강아지카페|노래방|코인노래방|스케이트|카트|탁구|낚시|스파|찜질|LP바|재즈바|시장|마켓/;
var SKIP_RE = /부동산|중개|병원|의원|약국|주차|주유|충전소|은행|ATM|학교|대학교|학원|어린이집|유치원|편의점|마트|백화점|숙박|호텔|모텔|펜션|리조트|공공기관|주민센터|우체국|경찰|소방|세탁|미용|이발|네일|사진관|통신|휴대폰|보험|증권|정비|카센터|세차|택배|우편/;

function catOf(doc, hint) {
  var code = String(doc.category_group_code || '');
  var cn = String(doc.category_name || '');
  var pn = String(doc.place_name || '');

  if (hint === 'stay') {
    /* 숙박(AD5) 또는 숙소 키워드 매칭만 소개한다. 부동산·예약대행·관리업체는 제외 */
    var stayTxt = cn + ' ' + pn;
    if (/부동산|중개|예약센터|숙박예약|예약대행|상담|분양|숙박시설관리|관리,운영|여행사|컨설팅/.test(stayTxt)) return null;
    if (code === 'AD5' || STAY_RE.test(stayTxt)) return 'stay';
    return null;
  }
  if (SKIP_RE.test(cn + ' ' + pn)) return null;
  if (hint === 'event') {
    return /축제|행사|공연|전시|페스티벌/.test(cn + ' ' + pn) ? 'event' : null;
  }
  if (PLAY_RE.test(cn + ' ' + pn)) return 'play';
  if (code === 'CE7') return 'cafe';
  if (code === 'FD6') return BAR_RE.test(cn) ? 'cafe' : 'food';
  if (code === 'AT4') return 'see';
  if (code === 'CT1') return 'see';
  if (code === 'AD5') return null; /* 숙박 */
  if (code && code !== 'FD6' && code !== 'CE7' && code !== 'AT4' && code !== 'CT1') return null;

  if (BAR_RE.test(cn)) return 'cafe';
  if (CAFE_RE.test(cn)) return 'cafe';
  if (FOOD_RE.test(cn)) return 'food';
  if (SEE_RE.test(cn)) return 'see';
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
  if (cat === 'stay') {
    if (/풀빌라|리조트|호텔/.test(t)) return './assets/see_night.jpg';
    return './assets/see_nature.jpg';
  }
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
    if (/시장|마켓/.test(t)) return './assets/play_market.jpg';
    if (/체험|공방|클래스|원데이|방탈출|실내/.test(t)) return './assets/play_experience.jpg';
    if (/산책|둘레길|트레킹|길/.test(t)) return './assets/play_walk.jpg';
    return './assets/play_leisure.jpg';
  }
  if (cat === 'event') return './assets/event_festival.jpg';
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

  var badges = ['실시간'];
  if (isStay) badges.push('숙소');
  if (cat === 'cafe' && (BAR_RE.test(cn) || /와인|칵테일/.test(cn))) badges.push('한잔');
  if (leaf && leaf !== '음식점' && leaf !== '카페' && leaf !== '숙박' && badges.indexOf(leaf) < 0) badges.push(leaf);
  var dTxt = fmtDist(dist);
  if (dTxt) badges.push(dTxt);

  var cnTxt = cn ? cn.replace(/\s*>\s*/g, ' · ') : (cat === 'cafe' ? '카페' : cat === 'food' ? '음식점' : cat === 'play' ? '놀거리' : cat === 'event' ? '행사' : cat === 'stay' ? '숙소' : '볼거리');
  var note = isStay ? (cnTxt + ' · 숙소 유형·등급 기준 추천이며 실시간 요금은 지도·예약처에서 확인해 주세요.')
                    : (cnTxt + ' · 방문 전 영업시간을 확인해 주세요.');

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
    reviews: null,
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
async function kakaoWebSearch(type, params, key, ms) {
  try {
    var url = 'https://dapi.kakao.com/v2/search/' + type + '.json?' + buildQuery(params);
    var r = await withTimeout(fetch(url, {
      method: 'GET',
      headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
    }), ms || 2200);
    var body = null;
    try { body = await r.json(); } catch (e) { body = null; }
    return (body && Array.isArray(body.documents)) ? body.documents : [];
  } catch (e) { return []; }
}
function flattenDoc(d) {
  return [d.title, d.contents, d.url].join(' ').replace(/<[^>]+>/g, ' ');
}

/* ---------- 3) 검색 작업 목록 ---------- */
function buildJobs(cat, q, center, radius, tier, admin) {
  var jobs = [];
  var c = { x: center.lng, y: center.lat, radius: radius, size: 15 };

  if (cat === 'stay') {
    var t = STAY_TIERS[tier] || STAY_TIERS.mid;
    var stayPrefix = q ? (q + ' ') : '';
    t.words.forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'stay', params: { query: stayPrefix + kw, x: center.lng, y: center.lat, radius: radius, size: 8, page: 1, sort: 'distance' } });
    });
    jobs.push({ endpoint: 'category', hint: 'stay', params: { category_group_code: 'AD5', x: center.lng, y: center.lat, radius: radius, size: 10, page: 1, sort: 'distance' } });
    return jobs;
  }
  var wantFood = (cat === 'all' || cat === 'food' || cat === 'cafe'); /* 맛집·한잔(술집) 포함 */
  var wantCafe = (cat === 'all' || cat === 'cafe');
  var wantSee = (cat === 'all' || cat === 'see' || cat === 'play');
  var wantPlay = (cat === 'all' || cat === 'play' || cat === 'see');
  var wantEvent = (cat === 'event');

  if (wantFood) {
    jobs.push({ endpoint: 'category', hint: null, params: Object.assign({ category_group_code: 'FD6', page: 1, sort: 'distance' }, c) });
  }
  if (wantCafe) {
    jobs.push({ endpoint: 'category', hint: null, params: Object.assign({ category_group_code: 'CE7', page: 1, sort: 'distance' }, c) });
  }
  if (wantSee) {
    jobs.push({ endpoint: 'category', hint: null, params: Object.assign({ category_group_code: 'AT4', page: 1, sort: 'distance' }, c) });
  }
  if (wantSee && cat !== 'play') {
    jobs.push({ endpoint: 'category', hint: null, params: { category_group_code: 'CT1', x: center.lng, y: center.lat, radius: radius, size: 8, page: 1, sort: 'distance' } });
  }
  if (wantPlay) {
    var actPrefix = q ? (q + ' ') : '';
    ['이색체험', '원데이클래스 공방', '향수 도자기', '만화카페', 'PC방', '노래방 코인노래방', '사격 양궁 VR', '방탈출', '보드게임', '볼링장 당구장', '클라이밍 스크린야구'].forEach(function(kw) {
      jobs.push({ endpoint: 'keyword', hint: 'play', params: { query: actPrefix + kw, x: center.lng, y: center.lat, radius: radius, size: 6, page: 1, sort: 'distance' } });
    });
  }
  if (q) {
    if (cat === 'all' || cat === 'see') {
      jobs.push({ endpoint: 'keyword', hint: null, params: { query: q + ' 가볼만한곳', x: center.lng, y: center.lat, radius: radius, size: 10, page: 1, sort: 'accuracy' } });
    }
    if (wantEvent) {
      jobs.push({ endpoint: 'keyword', hint: 'event', params: { query: q + ' 축제', x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'accuracy' } });
      jobs.push({ endpoint: 'keyword', hint: 'event', params: { query: q + ' 행사', x: center.lng, y: center.lat, radius: radius, size: 15, page: 1, sort: 'accuracy' } });
    }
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

/* ---------- 4) 핸들러 ---------- */
module.exports = async function handler(req, res) {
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

  var key = process.env.KAKAO_REST_API_KEY;
  if (!key || !String(key).trim()) {
    send(res, 503, { ok: false, reason: 'no_api_key', message: 'Vercel 환경변수 KAKAO_REST_API_KEY 를 설정해 주세요.' });
    return;
  }
  key = String(key).trim();

  var qp = parseQuery(req.url || '');
  var q = String(qp.q || '').trim();

  var lat = parseFloat(qp.lat), lng = parseFloat(qp.lng);
  var hasPoint = isFinite(lat) && isFinite(lng) && (lat !== 0 || lng !== 0);

  if (!q && !hasPoint) {
    send(res, 400, { ok: false, reason: 'missing_query', message: 'q(지역명) 또는 lat·lng 를 넣어 주세요.' });
    return;
  }

  var cat = String(qp.cat || 'all').trim().toLowerCase();
  if (VALID_CATS.indexOf(cat) < 0) cat = 'all';
  var tier = String(qp.tier || 'mid').trim().toLowerCase();
  if (!STAY_TIERS[tier]) tier = 'mid';
  var mode = String(qp.mode || '').trim();
  if (mode !== 'now' && mode !== 'trip') mode = '';

  var radius = parseInt(qp.radius, 10);
  if (!radius || isNaN(radius)) radius = 2000;
  radius = Math.max(200, Math.min(20000, radius));

  var limit = parseInt(qp.limit, 10);
  if (!limit || isNaN(limit)) limit = 80;
  limit = Math.max(1, Math.min(120, limit));

  try {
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
          }
        } catch (e) { /* optional */ }
      }
    } else {
      center = await resolveCenter(q, key);
      if (center && center.error === 'invalid_api_key') {
        send(res, 502, { ok: false, reason: 'invalid_api_key', message: '카카오 REST API 키가 올바르지 않아요.' });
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
    var jobs = buildJobs(cat, q, center, radius, tier, admin);
    var settled = await Promise.all(jobs.map(function(job) {
      return kakao(job.endpoint, job.params, key, job.timeout).then(function(r) {
        return { job: job, r: r };
      }, function() {
        return { job: job, r: null };
      });
    }));

    var authFailed = settled.some(function(x) { return x.r && (x.r.status === 401 || x.r.status === 403); });
    var anyOk = settled.some(function(x) { return x.r && x.r.ok; });
    if (authFailed && !anyOk) {
      send(res, 502, { ok: false, reason: 'invalid_api_key', message: '카카오 REST API 키가 올바르지 않아요.' });
      return;
    }
    if (!anyOk) {
      send(res, 502, { ok: false, reason: 'upstream_error', message: '카카오 로컬 API 호출에 실패했어요.' });
      return;
    }

    var seen = {};
    var outById = {};
    var forcedTier = (cat === 'stay') ? tier : null;
    var rawCount = 0;
    var out = [];
    settled.forEach(function(item) {
      var docs = docList(item.r);
      var limitDist = item.job.tag ? Math.max(radius, 3000) + 300 : radius + 300;
      docs.forEach(function(doc) {
        if (!doc || !doc.id) return;
        rawCount++;
        var tag = item.job.tag || '';
        if (seen[doc.id]) {
          var ex = outById['k' + String(doc.id)];
          if (ex && tag && ex.place.cat === 'food') { if (tag === 'model') ex.model = true; else ex.gov = true; }
          return;
        }
        seen[doc.id] = 1;
        var dc = catOf(doc, item.job.hint);
        if (!dc) return;
        if (cat !== 'all' && dc !== cat) return;
        if (cat === 'stay') {
          /* 이름·분류에 티어 키워드가 맞는 곳만 남긴다(AD5 전체도 키워드 매칭 시만) */
          var tName = String(doc.place_name || '') + ' ' + String(doc.category_name || '');
          var tKeys = STAY_TIERS[forcedTier].words;
          var hit = item.job.hint !== 'stay' ? false : (item.job.params && item.job.params.query ? tKeys.some(function(k) { return tName.indexOf(k) >= 0 || String(item.job.params.query).indexOf(k) >= 0; }) : false);
          if (!hit) return;
        }
        var dLat = parseFloat(doc.y), dLng = parseFloat(doc.x);
        if (!isFinite(dLat) || !isFinite(dLng)) return;
        var dist = (doc.distance !== undefined && doc.distance !== null && doc.distance !== '')
          ? parseFloat(doc.distance) : haversine(center, { lat: dLat, lng: dLng });
        if (!isFinite(dist)) dist = haversine(center, { lat: dLat, lng: dLng });
        if (dist > limitDist) return;
        var place = normalize(doc, dc, dist);
        out.push(place);
        outById[place.id] = { place: place, model: (tag === 'model'), gov: (tag === 'gov'), review: false, score: 0 };
      });
    });

    /* 지자체 회계·모범음식점·리뷰 언급을 짧은 타임아웃으로 병렬 확인 (실패해도 기본 결과 유지) */
    var foodRecs = out.filter(function(p) { return p.cat === 'food'; });
    if (foodRecs.length && admin) {
      var blogDocs = [];
      try {
        var blogQueries = [
          kakaoWebSearch('blog', { query: admin + ' 모범음식점', size: 20, sort: 'accuracy' }, key, 2200),
          kakaoWebSearch('blog', { query: admin + ' 업무추진비 맛집', size: 20, sort: 'accuracy' }, key, 2200)
        ];
        var blogRes = await Promise.allSettled(blogQueries);
        blogRes.forEach(function(r) {
          if (r.status === 'fulfilled' && Array.isArray(r.value)) blogDocs = blogDocs.concat(r.value);
        });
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

    out.sort(function(a, b) {
      var ca = CAT_ORDER[a.cat] === undefined ? 9 : CAT_ORDER[a.cat];
      var cb = CAT_ORDER[b.cat] === undefined ? 9 : CAT_ORDER[b.cat];
      if (ca !== cb) return ca - cb;
      var ra = a._refScore || 0, rb = b._refScore || 0;
      if (ra !== rb) return rb - ra;
      var da = a.distance === null ? 1e9 : a.distance;
      var db = b.distance === null ? 1e9 : b.distance;
      if (da !== db) return da - db;
      return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
    });
    if (out.length > limit) out = out.slice(0, limit);
    out.forEach(function(s, i) { delete s._refScore; s.rank = i + 1; });

    send(res, 200, {
      ok: true,
      query: q || null,
      cat: cat,
      tier: forcedTier,
      tierLabel: forcedTier ? STAY_TIERS[forcedTier].label : null,
      mode: mode || null,
      center: { lat: center.lat, lng: center.lng, addr: center.addr || '', name: center.matched || q || '' },
      radius: radius,
      count: out.length,
      rawCount: rawCount,
      admin: admin || null,
      refInfo: '식당 배지(🏛️·🏅)는 해당 지자체 공개자료·모범음식점·리뷰 언급이 실제로 검색된 곳에만 표시되며, 참고용이에요. 방문 전 영업시간을 확인해 주세요.',
      generatedAt: new Date().toISOString(),
      places: out
    }, 'public, max-age=0, s-maxage=300, stale-while-revalidate=600');
  } catch (e) {
    send(res, 500, { ok: false, reason: 'server_error', message: String((e && e.message) || e) });
  }
};
