/* ============================================================
   /api/ask — 가는중인곳 AI 질문 (Vercel Serverless Function)

   POST /api/ask
   body: { question, context: { regionName, lat, lng, party, radius, timeStr }, history: [] }

   · 질문에서 지역명과 조건(테마)을 읽고 카카오 로컬 API 로 실제 장소를 찾는다.
   · GEMINI_API_KEY 또는 OPENAI_API_KEY 가 있으면 LLM 이 답한다 (engine:'llm').
   · 키가 없으면 조건 + 실제 카카오 장소를 조합해 스마트 로컬 답변 (engine:'smart-local').
   · 응답: { ok:true, engine, answer, area:{name,addr,lat,lng,source}, places:[...] }
   · places 각 항목: id, name, cat, area, addr, lat, lng, url, distM, reason (+ sub, label, place_url, …)
   ============================================================ */
'use strict';

var KAKAO_BASE = 'https://dapi.kakao.com/v2/local/search/';
var CAT_LABEL = { cafe: '카페', food: '맛집', play: '놀거리', see: '볼거리', event: '행사' };
var GROUP_ORDER = ['play', 'food', 'drink', 'cafe', 'see'];

var CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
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

function buildQuery(params) {
  var parts = [];
  Object.keys(params).forEach(function(k) {
    var v = params[k];
    if (v === undefined || v === null || v === '') return;
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
  });
  return parts.join('&');
}

async function kakaoLocal(endpoint, params, key) {
  var url = KAKAO_BASE + endpoint + '.json?' + buildQuery(params);
  var r = await withTimeout(fetch(url, {
    method: 'GET',
    headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
  }), 5000);
  var body = null;
  try { body = await r.json(); } catch (e) { body = null; }
  return { status: r.status, ok: !!r.ok, body: body };
}

async function kakaoBlogCount(name, areaShort, key) {
  try {
    var q = (name + ' ' + (areaShort || '')).trim();
    var url = 'https://dapi.kakao.com/v2/search/blog?query=' + encodeURIComponent(q) + '&size=1&sort=accuracy';
    var r = await withTimeout(fetch(url, {
      method: 'GET',
      headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
    }), 2500);
    if (!r.ok) return null;
    var b = await r.json().catch(function() { return null; });
    if (b && b.meta && typeof b.meta.total_count === 'number') return b.meta.total_count;
    return null;
  } catch (e) { return null; }
}

function docList(r) {
  if (!r || !r.body || !Array.isArray(r.body.documents)) return [];
  return r.body.documents;
}

function readBody(req) {
  return new Promise(function(resolve) {
    if (req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'object') { resolve(req.body); return; }
      try { resolve(JSON.parse(String(req.body))); return; } catch (e) { resolve(null); return; }
    }
    var chunks = [];
    var done = false;
    function finish() {
      if (done) return;
      done = true;
      var raw = '';
      try { raw = Buffer.concat(chunks).toString('utf8'); } catch (e) { raw = ''; }
      try { resolve(JSON.parse(raw || '{}')); } catch (e) { resolve(null); }
    }
    try {
      req.on('data', function(c) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); });
      req.on('end', finish);
      req.on('error', function() { if (!done) { done = true; resolve(null); } });
    } catch (e) { done = true; resolve(null); }
  });
}

/* ---------- 1) 질문에서 지역명 뽑기 ---------- */
var AREA_BLACK = {
  '놀거리': 1, '거리': 1, '요리': 1, '정리': 1, '물놀이': 1, '자리': 1, '머리': 1, '처리': 1, '논리': 1, '궁리': 1,
  '빨리': 1, '소리': 1, '다리': 1, '유리': 1, '허리': 1, '마리': 1, '사리': 1, '뿌리': 1, '조리': 1, '고리': 1,
  '부리': 1, '나리': 1, '그리': 1, '저리': 1, '이리': 1, '어리': 1, '노리': 1, '대리': 1, '관리': 1, '합리': 1,
  '분리': 1, '탈리': 1, '물리': 1, '심리': 1, '법리': 1, '수리': 1, '서리': 1, '두리': 1, '누리': 1, '미리': 1,
  '일리': 1, '만리': 1, '천리': 1, '백리': 1, '십리': 1, '친구': 1, '축구': 1, '야구': 1, '농구': 1, '배구': 1,
  '탁구': 1, '피구': 1, '족구': 1, '도구': 1, '기구': 1, '광고': 1, '연구': 1, '창구': 1, '전구': 1, '수구': 1,
  '가면': 1, '오면': 1, '보면': 1, '하면': 1, '되면': 1, '이면': 1, '지면': 1, '사면': 1, '자면': 1,
  '먹으면': 1, '마시면': 1, '찾으면': 1, '걸으면': 1, '앉으면': 1, '놀면': 1, '나오면': 1, '들어가면': 1,
  '그러면': 1, '저러면': 1, '이러면': 1, '보이면': 1, '싶으면': 1, '다니면': 1, '만나면': 1, '주면': 1, '두면': 1,
  '내가': 1, '네가': 1, '제가': 1, '뭐가': 1, '누가': 1, '어디가': 1, '여기가': 1, '거기가': 1, '저기가': 1, '뭔가': 1,
  '이게': 1, '그게': 1, '저게': 1, '분위기가': 1, '날씨가': 1, '사람이': 1, '음식이': 1, '가격이': 1, '시간이': 1,
  '혹시': 1, '잠시': 1, '도시': 1, '무시': 1, '실시': 1, '개시': 1, '주시': 1, '전시': 1, '동시': 1, '당시': 1,
  '일시': 1, '임시': 1, '수시': 1, '상시': 1, '항시': 1, '장군': 1, '대군': 1, '소군': 1, '공시': 1, '명시': 1,
  '제시': 1, '지시': 1, '유시': 1, '분시': 1, '시시': 1
};

var CITY_TOKENS = {
  '서울': 1, '부산': 1, '제주': 1, '경주': 1, '전주': 1, '강릉': 1, '철원': 1, '춘천': 1, '속초': 1, '원주': 1,
  '수원': 1, '인천': 1, '대전': 1, '대구': 1, '광주': 1, '울산': 1, '포항': 1, '창원': 1, '김해': 1, '진주': 1,
  '여수': 1, '순천': 1, '목포': 1, '군산': 1, '익산': 1, '천안': 1, '청주': 1, '파주': 1, '가평': 1, '양평': 1,
  '용인': 1, '성남': 1, '고양': 1, '일산': 1, '부천': 1, '안산': 1, '수지': 1, '분당': 1, '판교': 1,
  '강원': 1, '경북': 1, '경남': 1, '전북': 1, '전남': 1, '충북': 1, '충남': 1, '경기': 1, '제주도': 1
};

var KNOWN_AREAS = {
  '서울': '서울', '홍대': '홍대입구', '홍대입구': '홍대입구', '건대': '건대입구', '건대입구': '건대입구',
  '강남': '강남역', '잠실': '잠실', '여의도': '여의도', '신촌': '신촌', '이태원': '이태원', '압구정': '압구정',
  '청담': '청담동', '명동': '명동', '을지로': '을지로', '종로': '종로', '가로수길': '가로수길', '송리단길': '송리단길',
  '성수': '성수동', '연남': '연남동', '망원': '망원동', '합정': '합정', '상수': '상수', '공덕': '공덕', '왕십리': '왕십리',
  '사당': '사당', '교대': '교대', '역삼': '역삼', '선릉': '선릉', '삼성': '삼성역', '코엑스': '코엑스', '신사': '신사역',
  '논현': '논현', '반포': '반포', '양재': '양재', '대학로': '대학로', '혜화': '혜화', '광화문': '광화문', '북촌': '북촌',
  '서촌': '서촌', '익선동': '익선동', '한남동': '한남동', '서울숲': '서울숲', '한강': '한강', '한강공원': '한강공원',
  '부산': '부산', '서면': '서면', '해운대': '해운대', '광안리': '광안리', '전포': '전포', '남포동': '남포동',
  '제주': '제주', '서귀포': '서귀포', '애월': '애월', '성산': '성산', '중문': '중문',
  '경주': '경주', '황리단길': '황리단길', '보문': '보문', '전주': '전주', '한옥마을': '전주 한옥마을', '객리단길': '객리단길',
  '강릉': '강릉', '안목': '안목', '경포': '경포', '정동진': '정동진', '주문진': '주문진', '속초': '속초', '춘천': '춘천',
  '철원': '철원', '동송': '동송', '갈말': '갈말', '와수리': '와수리', '원주': '원주', '수원': '수원', '인천': '인천', '송도': '송도',
  '대전': '대전', '대구': '대구', '동성로': '동성로', '광주': '광주', '울산': '울산', '포항': '포항', '경산': '경산',
  '구미': '구미', '안동': '안동', '창원': '창원', '김해': '김해', '진주': '진주', '통영': '통영', '거제': '거제',
  '여수': '여수', '순천': '순천', '목포': '목포', '군산': '군산', '익산': '익산', '천안': '천안', '청주': '청주',
  '판교': '판교', '분당': '분당', '일산': '일산', '파주': '파주', '가평': '가평', '양평': '양평', '용인': '용인',
  '수지': '수지', '동탄': '동탄', '평택': '평택', '안산': '안산', '시흥': '시흥', '부천': '부천', '김포': '김포',
  '광명': '광명', '의정부': '의정부', '남양주': '남양주', '하남': '하남', '성남': '성남', '안양': '안양', '과천': '과천',
  '양주': '양주', '구리': '구리', '포천': '포천', '연천': '연천', '동두천': '동두천', '화성': '화성', '오산': '오산',
  '안성': '안성', '이천': '이천', '여주': '여주'
};

var PARTICLE_RE = /(에서|으로|로|에|은|는|이|가|도|의|와|과|만|까지|부터|쪽|쯤)$/;

function cleanToken(t) {
  return String(t || '').replace(/^[\s"'“”‘’()\[\]{}<>·~!?,.:;]+|[\s"'“”‘’()\[\]{}<>·~!?,.:;]+$/g, '');
}

function isAreaLike(tok) {
  if (!tok) return false;
  if (KNOWN_AREAS[tok]) return true;
  if (CITY_TOKENS[tok]) return true;
  if (AREA_BLACK[tok]) return false;
  if (tok.length < 2) return false;
  if (/^[가-힣0-9]{1,7}(동|읍|면|역|구)$/.test(tok)) return true;
  if (/^[가-힣]{2,6}(시|군)$/.test(tok)) return true;
  if (/^[가-힣0-9]{1,7}가$/.test(tok)) return true;
  if (/^[가-힣]{2,6}리$/.test(tok)) return true;
  return false;
}

function areaVariants(raw) {
  var t = cleanToken(raw);
  if (!t) return [];
  var out = [t];
  if (PARTICLE_RE.test(t)) {
    var s = t.replace(PARTICLE_RE, '');
    if (s && s.length >= 2) out.push(s);
  }
  return out;
}

function extractArea(question) {
  var q = String(question || '').replace(/[?!,~"'“”‘’()\[\]]/g, ' ');
  var rawTokens = q.split(/\s+/).filter(Boolean);
  var picked = [];
  rawTokens.forEach(function(rt) {
    var vs = areaVariants(rt);
    var hit = null;
    for (var i = 0; i < vs.length; i++) {
      if (isAreaLike(vs[i])) { hit = vs[i]; break; }
    }
    picked.push(hit);
  });

  /* 연속된 지역 토큰을 묶는다: "철원 동송읍", "부산 서면", "서울 마포구 연남동" */
  var runs = [];
  var cur = [];
  for (var i = 0; i <= picked.length; i++) {
    if (picked[i]) { cur.push(picked[i]); }
    else if (cur.length) { runs.push(cur); cur = []; }
  }
  if (!runs.length) return null;

  var best = runs[0];
  for (var r = 0; r < runs.length; r++) {
    var run = runs[r];
    var hasCity = CITY_TOKENS[run[0]] || KNOWN_AREAS[run[0]];
    if (hasCity && run.length >= best.length) { best = run; break; }
  }
  if (best.length > 3) best = best.slice(0, 3);
  var joined = best.join(' ');
  var search = joined;
  if (best.length === 1 && KNOWN_AREAS[best[0]]) search = KNOWN_AREAS[best[0]];
  return { name: joined, search: search, token: best[0] };
}

/* 행정구역 중심이 실제 상권과 어긍날 때(읍·면·리 등) 주변 실제 음식점·카페 밀집 지점으로 보정 */
async function refineAreaCenter(base, query, key) {
  var toks = String(query || '').trim().split(/\s+/).filter(Boolean);
  var tok = toks.length ? toks[toks.length - 1].replace(/\s+/g, '') : '';
  if (!tok) return base;
  try {
    var qs = [query, query + ' 맛집', query + ' 식당', query + ' 카페', query + ' 치킨', query + ' 피자'];
    var rs = await Promise.all(qs.map(function(qq) {
      return kakaoLocal('keyword', { query: qq, size: 15 }, key).then(function(r) { return r; }, function() { return null; });
    }));
    var docs = [], seen = {};
    rs.forEach(function(r) {
      docList(r).forEach(function(d) {
        if (!d || !d.id || seen[d.id]) return;
        var la = parseFloat(d.y), ln = parseFloat(d.x);
        if (!isFinite(la) || !isFinite(ln)) return;
        var hay = ((d.place_name || '') + ' ' + (d.address_name || '') + ' ' + (d.road_address_name || '')).replace(/\s+/g, '');
        if (hay.indexOf(tok) < 0) return;
        if (haversine(base, { lat: la, lng: ln }) > 15000) return;
        seen[d.id] = 1;
        var code = String(d.category_group_code || '');
        var w = code === 'FD6' ? 2 : (code === 'CE7' ? 1.6 : 1);
        docs.push({ lat: la, lng: ln, w: w });
      });
    });
    if (docs.length < 5) return base;
    var best = null, bs = 0;
    for (var i = 0; i < docs.length; i++) {
      var sc = 0;
      for (var j = 0; j < docs.length; j++) {
        var dd = haversine(docs[i], docs[j]);
        if (dd <= 300) sc += docs[j].w * (1 - dd / 500);
      }
      if (sc > bs) { bs = sc; best = docs[i]; }
    }
    if (!best || bs < 5) return base;
    var sw = 0, slat = 0, slng = 0;
    for (var k = 0; k < docs.length; k++) {
      var d2 = haversine(best, docs[k]);
      if (d2 <= 350) { var ww = docs[k].w / (1 + d2 / 150); sw += ww; slat += docs[k].lat * ww; slng += docs[k].lng * ww; }
    }
    if (!sw) return base;
    var nlat = slat / sw, nlng = slng / sw, shift = haversine(base, { lat: nlat, lng: nlng });
    var isV = /(리|읍|면)$/.test(tok);
    if ((!isV && shift > 5000) || shift > 12000) return base;
    return { lat: nlat, lng: nlng, addr: base.addr, matched: base.matched };
  } catch (e) { return base; }
}

/* ---------- 2) 지역명 → 중심 좌표 ---------- */
async function resolveArea(q, key) {
  var query = String(q || '').trim();
  if (!query) return null;

  try {
    var a = await kakaoLocal('address', { query: query, size: 1 }, key);
    if (a.status === 401 || a.status === 403) return { error: 'invalid_api_key', status: a.status };
    var ad = docList(a);
    if (ad.length) {
      var x = parseFloat(ad[0].x), y = parseFloat(ad[0].y);
      if (isFinite(x) && isFinite(y)) {
        var ac = { lat: y, lng: x, addr: ad[0].address_name || query, matched: ad[0].address_name || query };
        return await refineAreaCenter(ac, query, key);
      }
    }
  } catch (e) { /* fall through to keyword */ }

  try {
    var k = await kakaoLocal('keyword', { query: query, size: 5 }, key);
    if (k.status === 401 || k.status === 403) return { error: 'invalid_api_key', status: k.status };
    var kd = docList(k);
    if (kd.length) {
      var pick = null;
      var flatQ = query.replace(/\s+/g, '');
      for (var i = 0; i < kd.length; i++) {
        var hay = ((kd[i].place_name || '') + (kd[i].address_name || '') + (kd[i].road_address_name || '')).replace(/\s+/g, '');
        if (hay.indexOf(flatQ) >= 0) { pick = kd[i]; break; }
      }
      if (!pick) pick = kd[0];
      var x2 = parseFloat(pick.x), y2 = parseFloat(pick.y);
      if (isFinite(x2) && isFinite(y2)) {
        return { lat: y2, lng: x2, addr: pick.road_address_name || pick.address_name || query, matched: pick.place_name || query };
      }
    }
  } catch (e) { /* no center */ }

  return null;
}

async function reverseArea(lat, lng, key) {
  try {
    var url = 'https://dapi.kakao.com/v2/local/geo/coord2regioncode.json?' + buildQuery({ x: lng, y: lat });
    var r = await withTimeout(fetch(url, {
      method: 'GET',
      headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
    }), 3000);
    if (!r.ok) return null;
    var b = await r.json().catch(function() { return null; });
    var rd = (b && Array.isArray(b.documents)) ? b.documents : [];
    if (!rd.length) return null;
    var reg = rd.filter(function(x) { return x.region_type === 'H'; })[0] || rd[0];
    var d3 = String(reg.region_3depth_name || '');
    var d2 = String(reg.region_2depth_name || '');
    /* '종로1.2.3.4가동' 처럼 법정동 표기가 길고 지저분하면 구 이름으로 */
    if (!d3 || /[.0-9]/.test(d3) || d3.length > 7) d3 = d2 || d3;
    return {
      short: d3 || d2 || '',
      addr: reg.address_name || ''
    };
  } catch (e) { return null; }
}

/* ---------- 3) 질문 조건(테마) 파싱 ---------- */
function parseIntent(question) {
  var q = String(question || '');
  return {
    date: /데이트|연인|여친|남친|여자친구|남자친구|커플|기념일|프로포즈|썸|아내|남편/.test(q),
    solo: /혼자|혼밥|혼술|1인|솔로/.test(q),
    group: /친구|동창|모임|단체|여럿|다 같이|다같이|회식|[3-9]명|[1-9][0-9]명|팀|엠티|MT/.test(q),
    family: /가족|부모님|엄마|아빠|아이|아기|어린이|초등|할머니|할아버지|장모|장인/.test(q),
    indoor: /비\s*오|비가|비오|우천|실내|장마|눈\s*오|눈이|궂은|추워|더워|한파|폭염/.test(q),
    quiet: /조용|한적|고요|차분|힐링|여유|느긋|북적이지/.test(q),
    sens: /감성|분위기|인스타|사진|예쁜|아늑|포근|전망|레트로|빈티지/.test(q),
    activity: /방탈출|방 탈출|방탈|보드게임|공방|원데이|클래스|체험|PC방|피씨방|피시방|볼링|당구|포켓볼|클라이밍|스크린야구|스크린골프|오락실|아케이드|노래방|VR|브이알|만화카페|만화방|다트|사격|양궁|탁구|스케이트|카트|이색|액티비|액티비티|놀거리|놀 것|놀이|룸카페|향수|도자기|베이킹|터프팅|레진|캔들|양초|키링|마크라메|가죽공예|꽃꽂이|플라워|서핑|스키|눈썰매|썰매|짚라인|수영장|찜질방|사우나|스파/.test(q),
    food: /맛집|저녁|점심|밥|식당|먹거리|먹을|고기|삼겹|갈비|구이|초밥|스시|라멘|국밥|파스타|피자|치킨|분식|떡볶이|족발|보쌈|감자탕|냉면|국수|해물|횟집|물회|브런치|오마카세|한식|중식|양식|일식|버거|카레|쌀국수|덮밥|마라|만두|돈까스|우동|카츠|베트남|태국|인도/.test(q),
    drink: /술집|술 한잔|한잔|이자카야|호프|맥주|와인|칵테일|하이볼|포차|주점|막창|곱창|소주|펍|pub|위스키|사케|요리주점/i.test(q),
    cafe: /카페|커피|디저트|베이커리|빵집|빵|케이크|마카롱|젤라토|빙수|찻집|북카페|스터디카페|로스터리/.test(q),
    night: /야경|야간|노을|일몰|라이트|빛축제|밤바다|야시장|저녁\s*산책/.test(q),
    walk: /산책|걷기|걷고|걸어|공원|둘레길|트레킹|한강|자전거|피크닉|나들이/.test(q),
    culture: /전시|박물관|미술관|갤러리|볼거리|구경|공연|극장|영화|도서관|문화|역사|유적|체험관/.test(q),
    theater: /연극|연극장|소극장|뮤지컬|공연장|극장|아트홀|대학로|씨어터/.test(q),
    course: /코스|일정|동선|루트|플랜|짜줘|짜 \s*줘|계획|순서/.test(q)
  };
}

var ACTIVITY_KWS = [
  { re: /방탈출|방 탈출|방탈/, q: '방탈출', label: '방탈출' },
  { re: /보드게임/, q: '보드게임카페', label: '보드게임' },
  { re: /공방|원데이|클래스|체험/, q: '원데이클래스 공방', label: '공방 체험' },
  { re: /PC방|피씨방|피시방/i, q: 'PC방', label: 'PC방' },
  { re: /볼링/, q: '볼링장', label: '볼링' },
  { re: /당구|포켓볼/, q: '당구장', label: '당구' },
  { re: /클라이밍/, q: '클라이밍', label: '클라이밍' },
  { re: /스크린야구/, q: '스크린야구', label: '스크린야구' },
  { re: /스크린골프/, q: '스크린골프', label: '스크린골프' },
  { re: /오락실|아케이드/, q: '오락실', label: '오락실' },
  { re: /노래방/, q: '노래방', label: '노래방' },
  { re: /VR|브이알/, q: 'VR체험', label: 'VR' },
  { re: /만화카페|만화방/, q: '만화카페', label: '만화카페' },
  { re: /다트/, q: '다트', label: '다트' },
  { re: /사격|양궁/, q: '사격장 양궁', label: '사격·양궁' },
  { re: /탁구/, q: '탁구장', label: '탁구' },
  { re: /스케이트|빙상/, q: '스케이트장', label: '스케이트' },
  { re: /카트/, q: '카트', label: '카트' },
  { re: /룸카페/, q: '룸카페', label: '룸카페' },
  { re: /향수|조향/, q: '향수공방 조향', label: '조향' },
  { re: /도자기|도예/, q: '도자기공방', label: '도자기' },
  { re: /베이킹/, q: '베이킹클래스', label: '베이킹' },
  { re: /터프팅/, q: '터프팅', label: '터프팅' },
  { re: /레진|캔들|양초|키링|마크라메|가죽공예|꽃꽂이|플라워/, q: '공방 체험', label: '공예 체험' },
  { re: /찜질|사우나|스파/, q: '찜질방 스파', label: '찜질·스파' },
  { re: /수영/, q: '수영장', label: '수영' },
  { re: /서핑/, q: '서핑', label: '서핑' },
  { re: /스키|눈썰매|썰매/, q: '스키장 눈썰매', label: '스키·눈썰매' }
];

var FOOD_KWS = [
  { re: /삼겹|고기|구이|숯불|바비큐|BBQ/i, q: '숯불고기', label: '고기구이' },
  { re: /갈비/, q: '갈비', label: '갈비' },
  { re: /초밥|스시|사시미/, q: '초밥', label: '초밥' },
  { re: /라멘|우동|돈까스|카츠|일식/, q: '일식', label: '일식' },
  { re: /파스타|이탈리안|양식/, q: '파스타', label: '양식' },
  { re: /피자/, q: '피자', label: '피자' },
  { re: /치킨/, q: '치킨', label: '치킨' },
  { re: /국밥|설렁탕|곰탕/, q: '국밥', label: '국밥' },
  { re: /족발|보쌈/, q: '족발', label: '족발·보쌈' },
  { re: /감자탕/, q: '감자탕', label: '감자탕' },
  { re: /냉면|칼국수|국수|막국수|쌀국수/, q: '국수', label: '국수' },
  { re: /해물|해산물|횟집|물회|조개|게장/, q: '해산물', label: '해산물' },
  { re: /브런치/, q: '브런치', label: '브런치' },
  { re: /오마카세/, q: '오마카세', label: '오마카세' },
  { re: /한식|백반|찌개|비빔밥|정식/, q: '한식', label: '한식' },
  { re: /중식|짜장|마라|딤섬/, q: '중식 마라', label: '중식' },
  { re: /분식|떡볶이|김밥|만두/, q: '분식', label: '분식' },
  { re: /카레|인도|태국|베트남/, q: '카레 태국 음식', label: '아시아 음식' }
];

var DRINK_KWS = [
  { re: /이자카야|사케|요리주점/, q: '이자카야', label: '이자카야' },
  { re: /와인/, q: '와인바', label: '와인바' },
  { re: /칵테일|하이볼|위스키/, q: '칵테일바', label: '칵테일바' },
  { re: /호프|맥주|펍|pub/i, q: '호프집', label: '호프집' },
  { re: /막창|곱창/, q: '곱창', label: '곱창' },
  { re: /포차|주점|술집|한잔|소주/, q: '술집', label: '술집' }
];

var CAFE_KWS = [
  { re: /베이커리|빵집|빵|케이크|마카롱|디저트/, q: '베이커리 카페', label: '베이커리' },
  { re: /조용|한적|북카페|스터디카페/, q: '조용한 카페', label: '조용한 카페' },
  { re: /감성|분위기|인스타|사진|예쁜|아늑|뷰|전망/, q: '감성 카페', label: '감성 카페' },
  { re: /로스터리|커피|핸드드립/, q: '로스터리 카페', label: '커피' },
  { re: /빙수|젤라토/, q: '빙수 카페', label: '빙수·젤라토' }
];

function pickMatches(list, question) {
  var out = [];
  var used = {};
  list.forEach(function(item) {
    if (item.re.test(question) && !used[item.label]) { used[item.label] = 1; out.push(item); }
  });
  return out;
}

function pickKeywords(question) {
  return {
    acts: pickMatches(ACTIVITY_KWS, question),
    foods: pickMatches(FOOD_KWS, question),
    drinks: pickMatches(DRINK_KWS, question),
    cafes: pickMatches(CAFE_KWS, question)
  };
}

function hasTheme(intent, kws) {
  return !!(intent.date || intent.solo || intent.group || intent.family || intent.indoor || intent.quiet || intent.sens ||
    intent.activity || intent.food || intent.drink || intent.cafe || intent.night || intent.walk || intent.culture ||
    kws.acts.length || kws.foods.length || kws.drinks.length || kws.cafes.length);
}

/* ---------- 4) 업종 분류 · 정규화 ---------- */
var BAR_RE = /술집|호프|맥주|와인바|와인 ?바|칵테일|이자카야|주점|펍|pub|bar\b|하이볼|포차/i;
var CAFE_RE = /카페|커피|베이커리|제과|디저트|빙수|아이스크림|찻집|전통차|다방|케이크|도넛|마카롱|젤라토/;
var FOOD_RE = /음식점|한식|중식|일식|양식|분식|국밥|설렁탕|곰탕|해물|해산물|횟집|고기|구이|치킨|피자|파스타|레스토랑|뷔페|죽|떡볶이|돈까스|초밥|라멘|국수|냉면|족발|보쌈|감자탕|찌개|백반|마라|카레|쌀국수|덮밥|만두|우동|카츠|오마카세/;
var SEE_RE = /문화시설|박물관|미술관|전시|갤러리|도서관|공연장|극장|과학관|관광|명소|공원|해변|해수욕장|유적|사찰|전망대|폭포|생태|수목원|정원/;
var PLAY_RE = /테마파크|유원지|놀이공원|이색|체험|공방|원데이|클래스|향수|도자기|터프팅|베이킹|레저|스포츠|캠핑|수상|스키|골프|랜드|방탈출|보드게임|클라이밍|볼링|당구|포켓볼|사격|양궁|스크린야구|스크린골프|오락실|아케이드|PC방|피씨방|피시방|VR|브이알|만화카페|만화방|동물카페|고양이카페|강아지카페|노래방|코인노래방|스케이트|카트|탁구|낚시|스파|찜질|LP바|재즈바|시장|마켓|다트|룸카페|키즈카페|눈썰매|썰매장|짚라인/;
var SKIP_RE = /부동산|중개|병원|의원|약국|주차|주유|충전소|은행|ATM|학교|대학교|학원|어린이집|유치원|편의점|마트|백화점|숙박|호텔|모텔|펜션|리조트|공공기관|주민센터|우체국|경찰|소방|세탁|미용|이발|네일|사진관|통신|휴대폰|보험|증권|정비|카센터|세차|택배|우편/;

/* 20~30대 타겟: 관공서·복지·문화원·종교·유적·주거·주차·홍보관 같은 공공시설은 AI 추천에서도 제외 */
var YOUTH_DROP_RE = /문화원|소통관|홍보관|지원센터|주민센터|행정복지센터|자치센터|커뮤니티센터|청소년센터|청소년수련관|청소년문화의집|청소년회관|청소년상담|어린이회관|어린이도서관|유아|키즈카페|키즈|복지관|사회복지|복지센터|노인|경로당|경로식당|평생학습|여성회관|시민회관|구민회관|군민회관|보훈회관|장애인|수련원|연수원|어린이집|유치원|초등|중학교|고등학교|교육원|기념관|사적|유적|비석|전적비|동상|향교|서원|종교|교회|성당|사찰|주차장|아파트|오피스텔|부동산|정책관|안보관|교육관|문화관|체험관|역사관|관광안내소|안내소|약수터|구내식당|민원|세무서|보건소|소방서|경찰서|법원|검찰|우체국/;
function isYouthDrop(cn, pn) {
  var name = String(pn || '');
  var cat = String(cn || '');
  if (YOUTH_DROP_RE.test(name + ' ' + cat)) return true;
  if (/회관/.test(name)) {
    /* 식당 이름의 '~회관'(남촌회관 등)은 살리고, 공공·복지·문화·청소년 회관만 제외 */
    if (!/^음식점/.test(cat)) return true;
    if (/(노인|주민|마을|복지|문화|체육|시민|여성|자원|봉사|새마을|향우|동우|구민|군민|학생|청소년|보훈)회관/.test(name)) return true;
  }
  if (/(시청|구청|군청|도청)/.test(name) && !/(시청|구청|군청|도청)(역점|후문점|정문점|앞점|옆점|점|역|앞|인근|근처|옆)/.test(name)) return true;
  return false;
}

function catOf(doc, hint) {
  var code = String(doc.category_group_code || '');
  var cn = String(doc.category_name || '');
  var pn = String(doc.place_name || '');
  var hay = cn + ' ' + pn;
  if (SKIP_RE.test(hay)) return null;
  if (isYouthDrop(cn, pn)) return null;
  if (hint) return hint; /* 키워드 검색은 작업이 노린 업종으로 분류 */
  if (code === 'CE7') return 'cafe';
  if (code === 'FD6') return BAR_RE.test(cn) ? 'cafe' : 'food';
  if (code === 'AT4' || code === 'CT1') return 'see';
  if (code && code !== 'FD6' && code !== 'CE7' && code !== 'AT4' && code !== 'CT1') return null;
  if (PLAY_RE.test(hay)) return 'play';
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

function leafOf(cn) {
  var parts = String(cn || '').split('>').map(function(s) { return s.trim(); }).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function fmtDist(m) {
  if (m === null || m === undefined || !isFinite(m)) return '';
  if (m >= 1000) return (Math.round(m / 100) / 10).toFixed(1) + 'km';
  return Math.round(m / 10) * 10 + 'm';
}

function fmtCount(n) {
  if (n >= 10000) return (Math.round(n / 1000) / 10) + '만';
  if (n >= 1000) return (Math.round(n / 100) / 10) + '천';
  return String(n);
}

function haversine(a, b) {
  var R = 6371000;
  var dLat = (b.lat - a.lat) * Math.PI / 180, dLng = (b.lng - a.lng) * Math.PI / 180;
  var la1 = a.lat * Math.PI / 180, la2 = b.lat * Math.PI / 180;
  var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function normalize(doc, cat, distM, label) {
  var name = String(doc.place_name || '').trim();
  var cn = String(doc.category_name || '').trim();
  var rawAddr = String(doc.address_name || '').trim();
  var roadAddr = String(doc.road_address_name || '').trim();
  var addr = roadAddr || rawAddr;
  var area = shortSub(rawAddr, roadAddr);
  var leaf = leafOf(cn);
  var cleanLeaf = leaf.replace(/\s*,\s*/g, '·');
  var kindLabel = label || (cleanLeaf && cleanLeaf !== '음식점' && cleanLeaf !== '카페' ? cleanLeaf : '') || CAT_LABEL[cat] || '장소';
  return {
    id: 'k' + String(doc.id),
    name: name,
    cat: cat,
    label: kindLabel,
    area: area,
    sub: area,
    addr: addr,
    lat: parseFloat(doc.y),
    lng: parseFloat(doc.x),
    distM: Math.round(distM),
    distTxt: fmtDist(distM),
    url: doc.place_url || ('https://map.naver.com/p/search/' + encodeURIComponent(name + ' ' + (area || ''))),
    place_url: doc.place_url || '',
    category_name: cn,
    leaf: leaf,
    phone: doc.phone || '',
    reviews: []
  };
}

/* ---------- 5) 검색 작업 설계 ---------- */
function planJobs(intent, kws, center, radius, prefix) {
  var jobs = [];
  var x = center.lng, y = center.lat;

  function addCatJob(code, group, cat, size) {
    jobs.push({
      endpoint: 'category', group: group, hint: null, cat: cat, label: null,
      params: { category_group_code: code, x: x, y: y, radius: radius, size: size || 15, page: 1, sort: 'accuracy' }
    });
  }
  function addKwJob(q, group, cat, label, size) {
    jobs.push({
      endpoint: 'keyword', group: group, hint: cat, cat: cat, label: label || q,
      params: { query: q, x: x, y: y, radius: radius, size: size || 6, page: 1, sort: 'distance' }
    });
  }

  var want = { play: false, food: false, drink: false, cafe: false, see: false };
  want.play = !!(intent.activity || kws.acts.length || intent.date || (intent.group && intent.course) ||
    (intent.indoor && !intent.cafe && !intent.food && !kws.cafes.length && !kws.foods.length));
  want.food = !!(intent.food || kws.foods.length || intent.date || intent.family);
  want.drink = !!(intent.drink || kws.drinks.length);
  want.cafe = !!(intent.cafe || kws.cafes.length || intent.date || intent.quiet || intent.sens || intent.solo || intent.indoor || intent.family);
  want.see = !!(intent.night || intent.walk || intent.culture || intent.theater || intent.family);
  if (!want.play && !want.food && !want.drink && !want.cafe && !want.see) {
    want.play = want.food = want.cafe = true;
  }

  if (want.play) {
    if (kws.acts.length) {
      kws.acts.slice(0, 3).forEach(function(k) { addKwJob(k.q, 'play', 'play', k.label, 6); });
    } else {
      ['방탈출', '보드게임카페', '이색체험', '오락실'].slice(0, 3).forEach(function(q) {
        addKwJob(q, 'play', 'play', q === '보드게임카페' ? '보드게임' : q, 6);
      });
    }
  }
  if (want.food) {
    addCatJob('FD6', 'food', 'food', 15);
    kws.foods.slice(0, 2).forEach(function(k) { addKwJob(k.q, 'food', 'food', k.label, 6); });
  }
  if (want.drink) {
    if (kws.drinks.length) kws.drinks.slice(0, 2).forEach(function(k) { addKwJob(k.q, 'drink', 'cafe', k.label, 6); });
    else addKwJob('술집', 'drink', 'cafe', '술집', 6);
  }
  if (want.cafe) {
    addCatJob('CE7', 'cafe', 'cafe', 15);
    if (kws.cafes.length) kws.cafes.slice(0, 2).forEach(function(k) { addKwJob(k.q, 'cafe', 'cafe', k.label, 6); });
    else if (intent.quiet) addKwJob('조용한 카페', 'cafe', 'cafe', '조용한 카페', 6);
    else if (intent.sens) addKwJob('감성 카페', 'cafe', 'cafe', '감성 카페', 6);
  }
  if (want.see) {
    addCatJob('AT4', 'see', 'see', 8);
    if (intent.night) addKwJob('야경', 'see', 'see', '야경', 6);
    else if (intent.walk) addKwJob('산책 공원', 'see', 'see', '산책', 6);
    else if (intent.theater) {
      addKwJob('연극장', 'see', 'see', '연극·공연', 8);
      addKwJob('소극장', 'see', 'see', '소극장', 6);
      addKwJob('공연장', 'see', 'see', '공연장', 6);
    }
    else if (intent.culture) {
      addKwJob('전시 미술관', 'see', 'see', '전시·미술관', 8);
      addKwJob('갤러리 전시회', 'see', 'see', '갤러리·전시회', 6);
    }
  }

  if (jobs.length > 8) jobs = jobs.slice(0, 8);
  return { jobs: jobs, want: want };
}

function collectCandidates(settled, center, radius) {
  var seen = {};
  var all = [];
  settled.forEach(function(item) {
    var docs = docList(item.r);
    var job = item.job;
    docs.forEach(function(doc) {
      if (!doc || !doc.id) return;
      var id = 'k' + String(doc.id);
      var dLat = parseFloat(doc.y), dLng = parseFloat(doc.x);
      if (!isFinite(dLat) || !isFinite(dLng)) return;
      var cat = catOf(doc, job.hint);
      if (!cat) return;
      if (job.hint === null && job.cat && cat !== job.cat) return;
      var dist = (doc.distance !== undefined && doc.distance !== null && doc.distance !== '')
        ? parseFloat(doc.distance) : haversine(center, { lat: dLat, lng: dLng });
      if (!isFinite(dist)) dist = haversine(center, { lat: dLat, lng: dLng });
      if (dist > radius + 300) return;
      if (seen[id]) {
        var ex = seen[id];
        if (job.hint) {
          ex.kwHit = true;
          if (!ex._kwLabel && job.label) { ex._kwLabel = job.label; ex.label = job.label; }
        }
        return;
      }
      var p = normalize(doc, cat, dist, job.label);
      p.group = job.group || cat;
      p.kwHit = !!job.hint;
      p._kwLabel = job.label || '';
      seen[id] = p;
      all.push(p);
    });
  });
  return all;
}

function preselectForBlog(cands) {
  var byGroup = {};
  cands.forEach(function(c) {
    if (!byGroup[c.group]) byGroup[c.group] = [];
    byGroup[c.group].push(c);
  });
  Object.keys(byGroup).forEach(function(g) {
    byGroup[g].sort(function(a, b) {
      if (a.kwHit !== b.kwHit) return a.kwHit ? -1 : 1;
      return a.distM - b.distM;
    });
  });
  var groups = Object.keys(byGroup);
  var out = [];
  var idx = 0;
  while (out.length < 8) {
    var added = false;
    for (var gi = 0; gi < groups.length; gi++) {
      var list = byGroup[groups[gi]];
      if (list[idx] && out.length < 8) { out.push(list[idx]); added = true; }
    }
    idx++;
    if (!added) break;
  }
  return out;
}

/* 20~30대 찐 놀거리(방탈출·보드게임·사격·양궁·VR·클라이밍·공방 등) 가산 / 지루한 공원·전시관 감산 */
var FUN_PLAY_RE = /방탈출|보드게임|보드카페|사격|양궁|VR|브이알|클라이밍|볼더링|공방|향수|조향|반지|터프팅|도자기|도예|원데이|클래스|오락실|아케이드|코인노래방|노래방|PC방|피씨방|피시방|만화카페|만화방|동물카페|고양이카페|강아지카페|루프탑|포토부스|포토 ?스튜디오|사진관|소품|편집숍|편집샵|LP|레코드|볼링|당구|포켓볼|스크린야구|스크린골프|스케이트|카트|탁구|이색|체험|레저|서바이벌|짚라인|룸카페|다트/;
var BORING_RE = /공원|산책|둘레길|트레킹|전시|박물관|미술관|기념관|과학관|갤러리|도서관|수목원|정원|유적|사찰|성당|교회|서원|향교|광장|숲|호수|저수지|전망대|비석|동상/;
function scoreCands(cands) {
  cands.forEach(function(c) {
    var blog = (typeof c.blogCount === 'number' && isFinite(c.blogCount)) ? Math.log10(1 + c.blogCount) * 30 : 0;
    var near = Math.max(0, 25 - c.distM / 120);
    var txt = (c.name || '') + ' ' + (c._kwLabel || '');
    var fun = 0;
    if (c.group === 'play') fun = FUN_PLAY_RE.test(txt) ? 26 : (BORING_RE.test(txt) ? -18 : 0);
    else if (c.group === 'see') fun = BORING_RE.test(txt) ? -10 : 2;
    c._score = blog + near + (c.kwHit ? 15 : 0) + fun + (c._verifyScore || 0);
  });
}

/* ---------- 5-b) 교차 검증: 블루리본·지자체·지도·인스타·빠방·느좋 카페 (웹/블로그 병렬) ---------- */
function normalizeNameKey(s) {
  return String(s || '').replace(/\s+/g, '').replace(/[^\w가-힣]/g, '').toLowerCase();
}
function flattenDocAsk(d) {
  return [d.title, d.contents, d.url].join(' ').replace(/<[^>]+>/g, ' ');
}
async function kakaoSearchDocs(kind, query, key, ms) {
  try {
    var ep = kind === 'blog' ? 'blog' : 'web';
    var url = 'https://dapi.kakao.com/v2/search/' + ep + '.json?' + buildQuery({ query: query, size: 20, sort: 'accuracy' });
    var r = await withTimeout(fetch(url, {
      method: 'GET',
      headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' }
    }), ms || 2200);
    if (!r.ok) return [];
    var b = await r.json().catch(function() { return null; });
    return (b && Array.isArray(b.documents)) ? b.documents : [];
  } catch (e) { return []; }
}
var ESCAPE_BRAND_RE = /키이스케이프|제로월드|지구별방탈출|지구별|단편선|포인트나인|넥스트에디션|비트포비아|플레이더월드|상상락원|미스테리뮤지엄|셜록홈즈|이스케이프시티/;
async function enrichVerification(cands, area, key) {
  area = String(area || '').trim();
  if (!area || !cands.length) return;
  var queries = [
    { kind: 'blue', text: area + ' 블루리본', src: 'both' },
    { kind: 'gov', text: area + ' 구청 시청 업무추진비 맛집', src: 'both' },
    { kind: 'map', text: area + ' 네이버지도 구글맵 평점 맛집', src: 'web' },
    { kind: 'insta', text: area + ' 인스타그램 핫플', src: 'both' },
    { kind: 'insta', text: area + ' 인스타 핫플 카페 맛집 놀거리', src: 'blog' },
    { kind: 'bbabang', text: area + ' 빠방 방탈출 추천 인기', src: 'both' },
    { kind: 'nicafe', text: area + ' 느좋 카페', src: 'both' },
    { kind: 'nicafe', text: area + ' 감성 분위기 좋은 카페 추천', src: 'both' }
  ];
  var tasks = [];
  queries.forEach(function(qq) {
    if (qq.src === 'both' || qq.src === 'blog') tasks.push(kakaoSearchDocs('blog', qq.text, key, 2200).then(function(docs) { return { kind: qq.kind, docs: docs || [] }; }, function() { return { kind: qq.kind, docs: [] }; }));
    if (qq.src === 'both' || qq.src === 'web') tasks.push(kakaoSearchDocs('web', qq.text, key, 2200).then(function(docs) { return { kind: qq.kind, docs: docs || [] }; }, function() { return { kind: qq.kind, docs: [] }; }));
  });
  var res = [];
  try { res = await Promise.all(tasks); } catch (e) { res = []; }
  var hay = { blue: [], gov: [], map: [], insta: [], bbabang: [], nicafe: [] };
  res.forEach(function(g) {
    if (!g || !hay[g.kind]) return;
    (g.docs || []).forEach(function(d) { hay[g.kind].push(normalizeNameKey(flattenDocAsk(d))); });
  });
  Object.keys(hay).forEach(function(k) { hay[k] = hay[k].join('|'); });
  cands.forEach(function(c) {
    if (!c || !c.name || c.name.length < 2) return;
    if (c.cat === 'event' || c.cat === 'stay') return;
    var nk = normalizeNameKey(c.name);
    if (nk.length < 2) return;
    var badges = [];
    if (hay.blue.indexOf(nk) >= 0) badges.push('📘 블루리본');
    if (hay.gov.indexOf(nk) >= 0) badges.push('🏛️ 지자체·업무추진비');
    if (hay.insta.indexOf(nk) >= 0) badges.push('📸 인스타 핫플');
    if (hay.map.indexOf(nk) >= 0) badges.push('🗺️ 네이버·구글 언급');
    if (c.cat === 'play' && hay.bbabang.indexOf(nk) >= 0) badges.push('🔐 빠방 인기');
    if (c.cat === 'cafe' && hay.nicafe.indexOf(nk) >= 0 && !CHAIN_RE.test(c.name || '')) badges.push('☕ 느좋 카페');
    if (c.cat === 'play' && /방탈출|이스케이프|미스테리|탈출게임/.test((c.name || '') + ' ' + (c.category_name || '')) && ESCAPE_BRAND_RE.test(c.name || '')) {
      if (badges.indexOf('🔐 방탈출 추천') < 0) badges.push('🔐 방탈출 추천');
    }
    var score = 0;
    if (badges.indexOf('📘 블루리본') >= 0) score += 3.5;
    if (badges.indexOf('🏛️ 지자체·업무추진비') >= 0) score += 3;
    if (badges.indexOf('📸 인스타 핫플') >= 0) score += 2.5;
    if (badges.indexOf('🗺️ 네이버·구글 언급') >= 0) score += 1.2;
    if (badges.indexOf('🔐 빠방 인기') >= 0) score += 4;
    if (badges.indexOf('🔐 방탈출 추천') >= 0) score += 3.5;
    if (badges.indexOf('☕ 느좋 카페') >= 0) score += 3;
    if (badges.length) { c.verifyBadges = badges; c._verifyScore = score; }
  });
}

function compareCand(a, b) {
  if (b._score !== a._score) return b._score - a._score;
  return a.distM - b.distM;
}

function choosePlaces(cands, wantGroups, intent) {
  var byGroup = {};
  cands.forEach(function(c) {
    if (!byGroup[c.group]) byGroup[c.group] = [];
    byGroup[c.group].push(c);
  });
  Object.keys(byGroup).forEach(function(g) { byGroup[g].sort(compareCand); });

  var groups = GROUP_ORDER.filter(function(g) {
    return byGroup[g] && byGroup[g].length && (wantGroups.indexOf(g) >= 0);
  });
  if (!groups.length) {
    groups = GROUP_ORDER.filter(function(g) { return byGroup[g] && byGroup[g].length; });
  }
  if (!groups.length) return [];

  var out = [];
  var idx = {};
  function nextFrom(g) {
    var list = byGroup[g];
    var i = idx[g] || 0;
    if (i < list.length) { idx[g] = i + 1; return list[i]; }
    return null;
  }

  var course = intent.course || intent.date;
  if (course) {
    /* 코스: 업종별 대표 1곳씩 → 부족하면 최대 4곳까지 보충 */
    groups.forEach(function(g) {
      if (out.length < 5) { var c = nextFrom(g); if (c) out.push(c); }
    });
    var extras = ['cafe', 'play', 'food', 'drink', 'see'];
    var guard = 0;
    while (out.length < 4 && guard < 8) {
      guard++;
      var added = false;
      extras.forEach(function(g) {
        if (out.length < 4 && groups.indexOf(g) >= 0) {
          var c = nextFrom(g);
          if (c) { out.push(c); added = true; }
        }
      });
      if (!added) break;
    }
    out.sort(function(a, b) { return groups.indexOf(a.group) - groups.indexOf(b.group); });
    return out.slice(0, 5);
  }

  var guard2 = 0;
  while (out.length < 5 && guard2 < 25) {
    guard2++;
    var added2 = false;
    groups.forEach(function(g) {
      if (out.length < 5) {
        var c = nextFrom(g);
        if (c) { out.push(c); added2 = true; }
      }
    });
    if (!added2) break;
  }
  return out.slice(0, 5);
}

async function runSearch(key, intent, kws, center, radius, prefix) {
  var attempts = [radius];
  if (radius < 5000) attempts.push(Math.max(5000, radius * 2));
  if (attempts[attempts.length - 1] < 10000) attempts.push(10000);

  var last = null;
  for (var ai = 0; ai < attempts.length; ai++) {
    var rad = Math.max(300, Math.min(20000, attempts[ai]));
    var planned = planJobs(intent, kws, center, rad, prefix);
    var jobs = planned.jobs;
    var settled = await Promise.all(jobs.map(function(job) {
      return kakaoLocal(job.endpoint, job.params, key).then(function(r) {
        return { job: job, r: r };
      }, function() { return { job: job, r: null }; });
    }));

    var authFailed = settled.some(function(x) { return x.r && (x.r.status === 401 || x.r.status === 403); });
    var anyOk = settled.some(function(x) { return x.r && x.r.ok; });
    if (authFailed && !anyOk) return { error: 'invalid_api_key' };
    if (!anyOk) return { error: 'upstream_error' };

    var cands = collectCandidates(settled, center, rad);
    last = { cands: cands, radius: rad, want: planned.want };
    if (cands.length >= 3 || rad >= 10000) break;
  }
  return last;
}

/* ---------- 6) 답변 문구 ---------- */
function buildSituation(intent) {
  var parts = [];
  if (intent.indoor) parts.push('비 오는 날 실내');
  if (intent.date) parts.push('데이트');
  else if (intent.solo) parts.push('혼자');
  else if (intent.group) parts.push('여럿이');
  else if (intent.family) parts.push('가족');
  if (intent.night) parts.push('야경');
  else if (intent.walk) parts.push('산책');
  return parts.join(' ').trim();
}

function buildRequestLabel(intent, kws) {
  var parts = [];
  var hasQuietKw = kws.cafes.length && /조용/.test(kws.cafes[0].label);
  var hasSensKw = kws.cafes.length && /감성/.test(kws.cafes[0].label);
  if (intent.indoor) parts.push('비 오는 날 실내');
  if (intent.quiet && !hasQuietKw && !intent.indoor) parts.push('조용한');
  if (intent.sens && !hasSensKw && !hasQuietKw && !intent.indoor) parts.push('감성');
  if (intent.date) parts.push('데이트');
  else if (intent.group) parts.push('여럿이');
  else if (intent.family) parts.push('가족');
  else if (intent.solo) parts.push('혼자');

  var subs = [];
  function add(label) { if (label && subs.indexOf(label) < 0) subs.push(label); }
  kws.acts.forEach(function(k) { add(k.label); });
  if (!kws.acts.length && intent.activity) add('이색 놀거리');
  kws.foods.forEach(function(k) { add(k.label); });
  if (!kws.foods.length && intent.food) add('맛집');
  kws.drinks.forEach(function(k) { add(k.label); });
  if (!kws.drinks.length && intent.drink) add('술집');
  kws.cafes.forEach(function(k) { add(k.label); });
  if (!kws.cafes.length && intent.cafe) add('카페');
  if (intent.night) add('야경');
  if (intent.walk) add('산책');
  if (intent.theater) add('연극·공연');
  if (intent.culture) add('전시·볼거리');

  var subject;
  if (subs.length) subject = subs.slice(0, 3).join('·');
  else if (intent.course) subject = '코스';
  else subject = '놀거리·맛집·카페';

  if (intent.course && subject !== '코스' && !/코스/.test(subject)) subject += ' 코스';
  return (parts.length ? parts.join(' ') + ' ' : '') + subject;
}

function buildReason(c, situation) {
  var bits = [];
  var kind = c.label || c.leaf || CAT_LABEL[c.cat] || '장소';
  if (situation) {
    if (/이$/.test(situation)) bits.push(situation + ' 즐기기 좋은 ' + kind);
    else bits.push(situation + '용 ' + kind);
  } else {
    bits.push(kind + ' 추천');
  }
  /* 이동 시간은 계산하지 않고 거리만 표시(길찾기는 지도에서 확인) */
  bits.push(c.distTxt || fmtDist(c.distM));
  if (typeof c.blogCount === 'number' && c.blogCount >= 10) {
    bits.push('블로그 후기 ' + fmtCount(c.blogCount) + '건');
  }
  return bits.join(' · ');
}

function buildSmartAnswer(o) {
  var lines = [];
  var area = o.areaName || '지금 위치';
  var what = o.requestLabel || '놀거리';
  if (o.places.length) {
    lines.push('안녕하세요! ' + area + ' 기준으로 "' + what + '"에 맞는 실제 장소 ' + o.places.length + '곳을 찾았어요.');
    lines.push('');
    var names = o.places.map(function(p) { return p.name; });
    if (o.intent.course || o.intent.date) lines.push('추천 코스: ' + names.join(' → '));
    else lines.push('추천 장소: ' + names.join(', '));
    lines.push('');
    o.places.forEach(function(p, i) {
      var extra = [];
      if (ratingTextOf(p)) extra.push('★ ' + ratingTextOf(p));
      if (p.hoursText) extra.push('오늘 ' + p.hoursText + (p.openStatusText ? ' ' + p.openStatusText : ''));
      lines.push((i + 1) + '. ' + p.name + ' — ' + p.reason + (extra.length ? ' · ' + extra.join(' · ') : ''));
    });
    lines.push('');
    if (o.widened) lines.push('가까운 곳에서 못 찾아 반경 ' + Math.round(o.radius / 1000) + 'km까지 넓혀서 찾았어요.');
    lines.push('블루리본·지자체·지도·인스타 교차 검증 기준이에요. 별점·영업시간은 지도 정보 기준이며 변동될 수 있으니 방문 전에 한 번 더 확인해 주세요.');
    lines.push('마음에 드는 곳은 카드의 ♡를 눌러 보관함에 담아 둘 수 있어요.');
  } else {
    lines.push(area + ' 주변 ' + Math.max(1, Math.round(o.radius / 1000)) + 'km 안에서는 "' + what + '"에 맞는 곳을 찾지 못했어요.');
    lines.push('');
    lines.push('이렇게 다시 물어봐 주세요');
    lines.push('· "동네 이름 + 원하는 것"으로 다시 물어보면 더 정확해요. 예: "' + area + ' 카페"');
    lines.push('· 조건을 바꿔 보세요. 예: "실내 데이트" 대신 "맛집", "카페"');
  }
  lines.push('');
  lines.push('이어서 물어보기 좋은 것');
  lines.push('· "그럼 카페는?"처럼 앞 질문에 이어서 물어보셔도 돼요.');
  lines.push('· 인원·분위기(조용한/활기찬)·예산을 말해 주시면 더 좁혀 드릴게요.');
  lines.push('· 다른 동네도 비교해 드려요. 예: "홍대 저녁 맛집", "철원 동송읍 조용한 카페"');
  return lines.join('\n');
}

/* ---------- 6-b) 카카오맵 panel3 실제 평점·영업시간 조회 ----------
   카카오 로컬 검색은 별점·영업시간을 주지 않으므로, 카카오맵 상세(panel3)의
   kakaomap_review.score_set(별점·리뷰)과 open_hours(영업시간)를 실제로 읽는다.
   실패·미조회는 null 로 두고 가짜 값은 절대 만들지 않는다. */
var RATING_TTL = 30 * 60 * 1000;
var RATING_NEG_TTL = 60 * 1000;
var RATING_CACHE = {};
var RATING_MAX = 300;
var CHAIN_RE = /메가MGC|메가커피|컴포즈|빽다방|더벤티|매머드|바나프레소|이디야|스타벅스|투썸플레이스|커피빈|할리스|탐앤탐스|엔제리너스|파스쿠찌|폴바셋|공차|배스킨라빈스|던킨|파리바게뜨|뚜레쥬르|크리스피|설빙|맥도날드|버거킹|롯데리아|KFC|맘스터치|서브웨이|이삭토스트|김밥천국|고봉민|바르다김선생|싸움의고수|한솥|본죽|명랑핫도그|탕후루|올리브영|다이소/;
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
      return nowMin >= r.start || nowMin < r.end;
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
/* 카카오맵 panel3 공식 업체 사진 추출 (매장주 제공 MYSTORE → KMAPREVIEW 순서, 언론사 도메인 제외) */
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
    }), ms || 2500);
    diag.status = r.status;
    if (r.ok) {
      var body = null;
      try { body = await r.json(); } catch (e) { body = null; diag.err = 'bad_json'; }
      if (body) {
        var ps = body.kakaomap_review && body.kakaomap_review.score_set;
        var cnt = ps ? (parseInt(ps.review_count, 10) || 0) : 0;
        var avg = ps ? parseFloat(ps.average_score) : NaN;
        var blog = body.blog_review ? (parseInt(body.blog_review.review_count, 10) || 0) : 0;
        var oh = body.open_hours ? parseOpenHours(body.open_hours) : null;
        var photoUrl = pickPanelPhoto(body);
        var gcAsk = parseGovCertsAsk(body);
        var rvsAsk = parseReviewsAsk(body, placeId);
        v = {
          rating: (cnt > 0 && isFinite(avg) && avg > 0) ? Math.round(avg * 10) / 10 : null,
          reviewCount: cnt,
          blogReviewCount: blog,
          reviews: rvsAsk,
          photoUrl: photoUrl || null,
          govCerts: gcAsk,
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
    }
  } catch (e) { diag.err = String((e && e.message) || e).slice(0, 80); }
  if (v) {
    var keys = Object.keys(RATING_CACHE);
    if (keys.length > RATING_MAX) delete RATING_CACHE[keys[0]];
    RATING_CACHE[placeId] = { t: now, v: v };
  }
  return { v: withCurrentStatus(v), diag: diag };
}
/* 카카오맵 panel3 실제 방문자 리뷰 추출 (최대 3개 · 없으면 빈 배열 · 가짜 리뷰 금지) */
function cleanReviewTextAsk(s, maxLen) {
  var t = String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (maxLen && t.length > maxLen) t = t.slice(0, maxLen).replace(/\s+\S*$/, '') + '…';
  return t;
}
function parseReviewsAsk(body, placeId) {
  if (!body) return [];
  var out = [];
  var km = (body.kakaomap_review && Array.isArray(body.kakaomap_review.reviews)) ? body.kakaomap_review.reviews : [];
  km.forEach(function(r) {
    if (!r) return;
    var txt = cleanReviewTextAsk(r.contents, 160);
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
  out.sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
  out = out.slice(0, 3);
  if (out.length < 3 && body.blog_review && Array.isArray(body.blog_review.reviews)) {
    var blogs = [];
    body.blog_review.reviews.forEach(function(r) {
      if (!r) return;
      var title = cleanReviewTextAsk(r.title, 80);
      var content = cleanReviewTextAsk(r.contents, 140);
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

/* 지자체 공공 인증(gov_certifications) 파싱 */
function parseGovCertsAsk(body) {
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
function applyRatingToCand(c, v) {
  if (!c || !v) return;
  c.reviewCount = (v.reviewCount !== null && v.reviewCount !== undefined) ? v.reviewCount : null;
  c.reviews = Array.isArray(v.reviews) ? v.reviews : [];
  c.blogReviewCount = (v.blogReviewCount !== null && v.blogReviewCount !== undefined) ? v.blogReviewCount : null;
  if (v.rating !== null && v.rating !== undefined) c.rating = v.rating;
  if (v.photoUrl) c.photoUrl = v.photoUrl;
  if (Array.isArray(v.govCerts) && v.govCerts.length) c.govCerts = v.govCerts;
  if (v.hoursText || v.openStatusText) {
    c.hoursText = v.hoursText || null;
    c.breakText = v.breakText || null;
    c.isOpenNow = (v.isOpenNow === true || v.isOpenNow === false) ? v.isOpenNow : null;
    c.openStatusText = v.openStatusText || null;
    c.openInfo = v.openInfo || null;
  }
}
function ratingTextOf(c) {
  var r = (c && c.rating !== null && c.rating !== undefined) ? Number(c.rating) : NaN;
  if (!isFinite(r) || r <= 0) return '';
  r = Math.round(r * 10) / 10;
  var n = (c.reviewCount !== null && c.reviewCount !== undefined) ? Number(c.reviewCount) : NaN;
  return '★ ' + r.toFixed(1) + ((isFinite(n) && n > 0) ? ' (리뷰 ' + n + ')' : '');
}

/* ---------- 7) LLM (선택) ---------- */
var LLM_SYSTEM = [
  '너는 한국 전국 놀거리·휴가 가이드 앱 "가는중인곳"의 AI 도우미다.',
  '반드시 아래에 주어진 실시간 지도 검색 결과의 장소만 언급하고, 없는 장소나 정보를 지어내지 마라.',
  '한국어 존댓말로 친근하고 간결하게, 인사 → 요약 → 3~5곳 추천 이유와 코스 순서 → 이어서 물어볼 팁 2~3개 순서로 답한다.',
  '마크다운 기호(** 등)는 쓰지 말고 평문과 줄바꿈, 이모지만 사용한다.',
  '각 장소에 제공된 실제 별점·영업시간·영업중 여부는 그대로 활용하고, 제공되지 않은 평점이나 영업시간은 절대 지어내지 마라.'
].join(' ');

function buildLLMUserText(info) {
  var lines = [];
  lines.push('질문: ' + info.question);
  lines.push('기준 지역: ' + info.areaName + (info.areaAddr ? ' (' + info.areaAddr + ')' : ''));
  if (info.partyLabel || info.timeStr) {
    lines.push('상황: ' + [info.partyLabel, info.timeStr].filter(Boolean).join(' · '));
  }
  lines.push('요청 해석: ' + info.requestLabel);
  lines.push('');
  lines.push('실시간 지도 검색 결과 (이 중에서만 고르세요):');
  if (info.places.length) {
    info.places.forEach(function(p, i) {
      lines.push((i + 1) + '. ' + p.name + ' | ' + (p.label || CAT_LABEL[p.cat]) + ' | ' + p.area + ' | ' +
        p.addr + ' | ' + p.distTxt + ' | ' + p.reason +
        (ratingTextOf(p) ? ' | 평점 ' + ratingTextOf(p) : '') +
        (p.openStatusText ? ' | ' + p.openStatusText : '') +
        (p.hoursText ? ' | 오늘 영업시간 ' + p.hoursText + (p.breakText ? ' (브레이크 ' + p.breakText + ')' : '') : ''));
    });
  } else {
    lines.push('(검색 결과 없음 — 장소를 지어내지 말고, 동네 이름이나 조건을 바꿔 다시 물어보라고 안내하세요.)');
  }
  lines.push('');
  lines.push('위 결과를 바탕으로 답변을 쓰세요. 검색 결과에 없는 장소는 언급하지 마세요.');
  return lines.join('\n');
}

async function llmAnswer(info) {
  var gem = (process.env.GEMINI_API_KEY || '').trim();
  var oai = (process.env.OPENAI_API_KEY || '').trim();
  if (!gem && !oai) return null;
  var userText = buildLLMUserText(info);
  var hist = Array.isArray(info.history) ? info.history.slice(-6) : [];

  if (gem) {
    try {
      var model = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
      var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) +
        ':generateContent?key=' + encodeURIComponent(gem);
      var contents = [];
      hist.forEach(function(h) {
        var role = (h.role === 'assistant' || h.role === 'model') ? 'model' : 'user';
        var txt = String(h.content || '').trim().slice(0, 600);
        if (txt) contents.push({ role: role, parts: [{ text: txt }] });
      });
      contents.push({ role: 'user', parts: [{ text: userText }] });
      var body = {
        systemInstruction: { parts: [{ text: LLM_SYSTEM }] },
        contents: contents,
        generationConfig: { temperature: 0.7, maxOutputTokens: 900 }
      };
      var r = await withTimeout(fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }), 6500);
      if (r.ok) {
        var j = await r.json().catch(function() { return null; });
        var parts = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
        var text = Array.isArray(parts) ? parts.map(function(p) { return p && p.text ? p.text : ''; }).join('').trim() : '';
        if (text) return text;
      }
    } catch (e) { /* fall through to smart-local */ }
  }

  if (oai) {
    try {
      var model2 = (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim();
      var msgs = [{ role: 'system', content: LLM_SYSTEM }];
      hist.forEach(function(h) {
        var role = (h.role === 'assistant') ? 'assistant' : 'user';
        var txt = String(h.content || '').trim().slice(0, 600);
        if (txt) msgs.push({ role: role, content: txt });
      });
      msgs.push({ role: 'user', content: userText });
      var r2 = await withTimeout(fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + oai },
        body: JSON.stringify({ model: model2, messages: msgs, temperature: 0.7, max_tokens: 900 })
      }), 6500);
      if (r2.ok) {
        var j2 = await r2.json().catch(function() { return null; });
        var text2 = j2 && j2.choices && j2.choices[0] && j2.choices[0].message
          ? String(j2.choices[0].message.content || '').trim() : '';
        if (text2) return text2;
      }
    } catch (e) { /* fall through to smart-local */ }
  }
  return null;
}

function lastUserText(history) {
  for (var i = history.length - 1; i >= 0; i--) {
    var h = history[i];
    if (h && h.role === 'user' && h.content) return String(h.content);
  }
  return '';
}

var PARTY_LABEL = { solo: '혼자', duo: '둘이', group: '3~4명', large: '5명 이상' };

/* ---------- 8) 핸들러 ---------- */
module.exports = async function handler(req, res) {
  if (req && req.method === 'OPTIONS') {
    res.statusCode = 204;
    Object.keys(CORS).forEach(function(k) { res.setHeader(k, CORS[k]); });
    res.end('');
    return;
  }
  if (!req || req.method !== 'POST') {
    send(res, 405, { ok: false, reason: 'method_not_allowed', message: 'POST /api/ask 로 질문을 보내 주세요.' });
    return;
  }

  var key = (process.env.KAKAO_REST_API_KEY || '').trim();
  if (!key) {
    send(res, 503, { ok: false, reason: 'no_api_key', message: 'Vercel 환경변수 지도 검색 API 키(NAVER_CLIENT_ID·KAKAO_REST_API_KEY)를 설정해 주세요.' });
    return;
  }

  var body = await readBody(req);
  var question = String((body && body.question) || '').trim();
  if (!question) {
    send(res, 400, { ok: false, reason: 'missing_question', message: 'question 을 넣어 주세요.' });
    return;
  }
  if (question.length > 400) question = question.slice(0, 400);
  var context = (body && body.context && typeof body.context === 'object') ? body.context : {};
  var history = Array.isArray(body && body.history) ? body.history.slice(-8) : [];

  try {
    /* 1) 지역 정하기: 질문 속 지역명 → context 좌표 → context.regionName → 이전 대화 지역 */
    var areaInfo = extractArea(question);
    var center = null;
    var areaName = '';
    var areaAddr = '';
    var areaSource = 'question';

    var lat = parseFloat(context.lat), lng = parseFloat(context.lng);
    var hasCtxPoint = isFinite(lat) && isFinite(lng) && (lat !== 0 || lng !== 0);
    var ctxRegion = String(context.regionName || '').trim();

    if (areaInfo) {
      var resolved = await resolveArea(areaInfo.search, key);
      if (resolved && resolved.error) {
        send(res, 502, { ok: false, reason: resolved.error, message: '지도 검색 API 키가 올바르지 않아요.' });
        return;
      }
      if (resolved) {
        center = resolved; areaName = areaInfo.name; areaAddr = resolved.addr || ''; areaSource = 'question';
      }
    }

    if (!center && hasCtxPoint) {
      center = { lat: lat, lng: lng, addr: '' };
      areaSource = 'context';
      var rev = await reverseArea(lat, lng, key);
      if (rev) {
        center.addr = rev.addr || '';
      }
      var broadRegion = /^(서울|부산|대구|인천|광주|대전|울산|세종|제주|경기|강원|충북|충남|전북|전남|경북|경남)(특별시|광역시|특별자치시|특별자치도|도|시|도)?$/.test(ctxRegion);
      if (ctxRegion && !broadRegion) areaName = ctxRegion;
      else if (rev && rev.short) areaName = rev.short;
      if (!areaName) areaName = ctxRegion || '현재 위치';
      if (ctxRegion && center.addr) areaAddr = center.addr;
    }

    if (!center && ctxRegion) {
      var r2 = await resolveArea(ctxRegion, key);
      if (r2 && r2.error) {
        send(res, 502, { ok: false, reason: r2.error, message: '지도 검색 API 키가 올바르지 않아요.' });
        return;
      }
      if (r2) { center = r2; areaName = ctxRegion; areaAddr = r2.addr || ''; areaSource = 'context'; }
    }

    if (!center && history.length) {
      var prevArea = extractArea(lastUserText(history));
      if (prevArea) {
        var r3 = await resolveArea(prevArea.search, key);
        if (r3 && r3.error) {
          send(res, 502, { ok: false, reason: r3.error, message: '지도 검색 API 키가 올바르지 않아요.' });
          return;
        }
        if (r3) { center = r3; areaName = prevArea.name; areaAddr = r3.addr || ''; areaSource = 'history'; }
      }
    }

    if (!center) {
      send(res, 200, {
        ok: false, reason: 'no_area',
        message: '어느 동네인지 알려주시면 실제 장소를 찾아드릴게요. 예: "연남동 카페", "부산 서면 맛집"'
      });
      return;
    }

    /* 2) 질문 조건 파싱 */
    var intent = parseIntent(question);
    var kws = pickKeywords(question);
    if (!hasTheme(intent, kws) && history.length) {
      /* "그럼 카페는?" 같은 짧은 후속 질문은 직전 질문의 조건을 물려받는다 */
      var prevQ = lastUserText(history);
      if (prevQ) {
        var pi = parseIntent(prevQ), pk = pickKeywords(prevQ);
        if (hasTheme(pi, pk)) {
          Object.keys(pi).forEach(function(k) { if (pi[k]) intent[k] = true; });
          if (!kws.acts.length) kws.acts = pk.acts;
          if (!kws.foods.length) kws.foods = pk.foods;
          if (!kws.drinks.length) kws.drinks = pk.drinks;
          if (!kws.cafes.length) kws.cafes = pk.cafes;
        }
      }
    }

    var radius = parseInt(context.radius, 10);
    if (!radius || isNaN(radius)) radius = 2000;
    radius = Math.max(500, Math.min(20000, radius));

    var searchPrefix = areaName;
    if (!searchPrefix || searchPrefix === '현재 위치' || searchPrefix === '현위치') searchPrefix = '';
    if (areaSource === 'context' && center.matched) searchPrefix = areaName;

    /* 3) 카카오 실시간 검색 */
    var result = await runSearch(key, intent, kws, center, radius, searchPrefix);
    if (result && result.error === 'invalid_api_key') {
      send(res, 502, { ok: false, reason: 'invalid_api_key', message: '카카오 REST API 키가 올바르지 않아요.' });
      return;
    }
    if (result && result.error) {
      send(res, 502, { ok: false, reason: result.error, message: '카카오 로컬 API 호출에 실패했어요.' });
      return;
    }

    var cands = (result && result.cands) ? result.cands : [];
    var usedRadius = (result && result.radius) || radius;
    var wantGroups = result && result.want
      ? Object.keys(result.want).filter(function(g) { return result.want[g]; })
      : GROUP_ORDER;

    /* 4) 인기 신호(블로그 후기 수) + 블루리본·지자체·지도·인스타·빠방·느좋 카페 교차 검증 → 순위 → 3~5곳 선택 */
    var verifyArea = String(areaName || areaAddr || '').replace(/\s+/g, ' ').trim();
    var blogTop = preselectForBlog(cands);
    var preTasks = [];
    if (cands.length && verifyArea) preTasks.push(enrichVerification(cands, verifyArea, key));
    if (blogTop.length && hasBlogBudget) {
      preTasks.push(Promise.all(blogTop.map(function(c) {
        return kakaoBlogCount(c.name, verifyArea, key).then(function(n) { c.blogCount = n; });
      })));
    }
    if (preTasks.length) { try { await Promise.all(preTasks); } catch (e) {} }
    scoreCands(cands);

    var picked = choosePlaces(cands, wantGroups, intent);

    /* 추천 장소의 실제 카카오맵 평점·영업시간을 병렬 조회해 붙인다 (미조회는 null, 가짜 금지) */
    if (picked.length && typeof fetch === 'function') {
      try {
        var rStart = Date.now();
        var rateRes = await Promise.allSettled(picked.map(function(c) {
          return kakaoMapRating(String(c.id).replace(/^k/, ''), 2500);
        }));
        var failIdx = [];
        rateRes.forEach(function(r, i) {
          var v = (r.status === 'fulfilled' && r.value) ? r.value.v : null;
          if (v) applyRatingToCand(picked[i], v); else failIdx.push(i);
        });
        if (failIdx.length && hasBlogBudget && (Date.now() - rStart) < 3000) {
          var rateRetry = await Promise.allSettled(failIdx.map(function(i) {
            return kakaoMapRating(String(picked[i].id).replace(/^k/, ''), 1500);
          }));
          rateRetry.forEach(function(r, k) {
            var v = (r.status === 'fulfilled' && r.value) ? r.value.v : null;
            if (v) applyRatingToCand(picked[failIdx[k]], v);
          });
        }
      } catch (e) { /* 평점·영업시간 조회가 실패해도 추천은 유지 */ }
    }

    var situation = buildSituation(intent);
    var requestLabel = buildRequestLabel(intent, kws);

    /* 교차 검증·지자체 공공 인증 배지 정리 */
    picked.forEach(function(c) {
      var badges = (c.verifyBadges || []).slice();
      if (Array.isArray(c.govCerts)) {
        c.govCerts.forEach(function(g) {
          var t = String((g && g.title) || '');
          if (t && !/호텔등급/.test(t)) {
            var b = '🏛️ ' + t;
            if (badges.indexOf(b) < 0) badges.push(b);
          }
        });
      }
      c.badges = badges;
    });

    var placesOut = picked.map(function(c) {
      return {
        id: c.id,
        name: c.name,
        cat: c.cat,
        label: c.label,
        area: c.area,
        sub: c.sub,
        addr: c.addr,
        lat: c.lat,
        lng: c.lng,
        distM: c.distM,
        distTxt: c.distTxt,
        url: c.url,
        place_url: c.place_url,
        rating: (c.rating !== undefined ? c.rating : null),
        reviewCount: (c.reviewCount !== undefined ? c.reviewCount : null),
        reviews: (Array.isArray(c.reviews) ? c.reviews : []),
        blogReviewCount: (c.blogReviewCount !== undefined ? c.blogReviewCount : null),
        photoUrl: (c.photoUrl !== undefined ? c.photoUrl : null),
        hoursText: (c.hoursText !== undefined ? c.hoursText : null),
        breakText: (c.breakText !== undefined ? c.breakText : null),
        isOpenNow: (c.isOpenNow === true || c.isOpenNow === false) ? c.isOpenNow : null,
        openStatusText: (c.openStatusText !== undefined ? c.openStatusText : null),
        openInfo: (c.openInfo !== undefined ? c.openInfo : null),
        reason: buildReason(c, situation),
        badges: (c.badges || []),
        verifyBadges: (c.verifyBadges || []),
        govCerts: (c.govCerts || []),
        category_name: c.category_name,
        leaf: c.leaf,
        phone: c.phone
      };
    });

    var areaOut = {
      name: areaName,
      addr: areaAddr || center.addr || '',
      lat: center.lat,
      lng: center.lng,
      source: areaSource
    };

    var smartAnswer = buildSmartAnswer({
      areaName: areaName,
      intent: intent,
      requestLabel: requestLabel,
      places: placesOut,
      radius: usedRadius,
      widened: usedRadius > radius
    });

    /* 5) LLM 키가 있으면 LLM 답변, 없거나 실패하면 스마트 로컬 답변 */
    var info = {
      question: question,
      areaName: areaName,
      areaAddr: areaOut.addr,
      intent: intent,
      kws: kws,
      places: placesOut,
      history: history,
      partyLabel: PARTY_LABEL[String(context.party || '')] || '',
      timeStr: String(context.timeStr || '')
    };
    var llmText = await llmAnswer(info);
    var engine = llmText ? 'llm' : 'smart-local';
    var answer = llmText || smartAnswer;

    send(res, 200, {
      ok: true,
      engine: engine,
      answer: answer,
      area: areaOut,
      places: placesOut,
      generatedAt: new Date().toISOString()
    });
  } catch (e) {
    send(res, 500, { ok: false, reason: 'server_error', message: String((e && e.message) || e) });
  }
};

/* LLM 키가 있으면 블로그 보강을 짧게만 하고 LLM 에 시간을 남긴다 */
var hasBlogBudget = !((process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || '').trim());
