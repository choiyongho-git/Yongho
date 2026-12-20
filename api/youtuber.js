/* ============================================================
   /api/youtuber — 유튜버 맛집 실시간 검색 (Vercel Serverless Function)

   GET /api/youtuber?q=육식맨
   · 유튜브 검색(ytInitialData)으로 해당 유튜버의 채널·영상·설명란을 읽고
   · 설명란·제목·해시태그에서 식당 후보를 뽑아 카카오 로컬 검색으로 실제 가게를 확인한 뒤
   · data/youtuber-spots.json 과 같은 스키마의 places + videos 를 돌려준다.
   · 유튜브·카카오 어느 쪽이 막혀도 나머지 결과는 정직하게 그대로 돌려준다(가짜 금지).

   응답: { ok:true, q, channel:{name,handle,url,subscribers}|null,
           videos:[{id,title,url,channel,published,thumb}],
           places:[{id,name,youtuber,youtuberSubscribers,region,address,lat,lng,
                    kakaoUrl,kakaoName,category,cuisine,rating,phone,hoursText,
                    videoId,videoTitle,videoUrl,source,note}],
           notice }
   ============================================================ */
'use strict';

var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
var UA_PC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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

function aborted(ms) {
  var ctrl = new AbortController();
  var t = setTimeout(function() { try { ctrl.abort(); } catch (e) {} }, ms || 6000);
  return { ctrl: ctrl, done: function() { clearTimeout(t); } };
}

async function fetchText(url, ms, headers) {
  var a = aborted(ms);
  try {
    var r = await fetch(url, {
      method: 'GET',
      signal: a.ctrl.signal,
      redirect: 'follow',
      headers: Object.assign({
        'User-Agent': UA,
        'Accept-Language': 'ko-KR,ko;q=0.9',
        'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Cookie': 'CONSENT=YES+cb; SOCS=CAI'
      }, headers || {})
    });
    if (!r.ok) return '';
    return await r.text();
  } catch (e) {
    return '';
  } finally {
    a.done();
  }
}

/* "ytInitialData = {...};" 같은 대입식에서 균형 잡힌 JSON 객체를 꺼내 파싱 */
function extractAssigned(html, name) {
  if (!html) return null;
  var m = html.match(new RegExp(name + '\\s*=\\s*'));
  if (!m) return null;
  var i = html.indexOf('{', m.index + m[0].length);
  if (i < 0) return null;
  var depth = 0, inStr = false, esc = false;
  var end = html.length;
  for (var p = i; p < end; p++) {
    var ch = html.charAt(p);
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(html.slice(i, p + 1)); } catch (e) { return null; }
      }
    }
  }
  return null;
}

function walk(o, fn) {
  if (!o || typeof o !== 'object') return;
  if (Array.isArray(o)) {
    for (var i = 0; i < o.length; i++) walk(o[i], fn);
    return;
  }
  fn(o);
  var keys = Object.keys(o);
  for (var k = 0; k < keys.length; k++) walk(o[keys[k]], fn);
}

function txt(o) {
  if (!o) return '';
  if (typeof o === 'string') return o;
  if (typeof o === 'object') {
    if (typeof o.simpleText === 'string') return o.simpleText;
    if (Array.isArray(o.runs)) {
      var s = '';
      for (var i = 0; i < o.runs.length; i++) s += (o.runs[i] && o.runs[i].text) || '';
      return s;
    }
    if (typeof o.content === 'string') return o.content;
  }
  return '';
}

function normName(s) {
  return String(s || '').toLowerCase().replace(/[\s\(\)\[\]\{\}\-·&'",\.:_\/~!?]/g, '');
}

/* ---------- YouTube ---------- */
async function youtubeSearch(query) {
  var url = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query) + '&hl=ko&gl=KR';
  var html = await fetchText(url, 6000);
  var data = extractAssigned(html, 'ytInitialData');
  var out = [];
  if (!data) return out;
  walk(data, function(node) {
    if (out.length >= 20) return;
    var vr = node.videoRenderer;
    if (!vr || !vr.videoId) return;
    var canon = '';
    var keys = ['ownerText', 'longBylineText'];
    for (var i = 0; i < keys.length; i++) {
      try {
        canon = vr[keys[i]].runs[0].navigationEndpoint.browseEndpoint.canonicalBaseUrl || '';
      } catch (e) { canon = ''; }
      if (canon) break;
    }
    var desc = '';
    try { desc = txt((vr.detailedMetadataSnippets || [{}])[0].snippetText); } catch (e) {}
    if (!desc) desc = txt(vr.descriptionSnippet);
    out.push({
      id: vr.videoId,
      title: txt(vr.title),
      channel: txt(vr.ownerText) || txt(vr.longBylineText),
      canon: canon,
      published: txt(vr.publishedTimeText),
      snippet: desc
    });
  });
  return out;
}

async function youtubeChannel(canon) {
  var out = { title: '', subscribers: '', videos: [] };
  if (!canon) return out;
  var url = 'https://www.youtube.com' + canon.replace(/\/+$/, '') + '/videos?hl=ko&gl=KR';
  var html = await fetchText(url, 6000);
  var data = extractAssigned(html, 'ytInitialData');
  if (!data) return out;
  walk(data, function(node) {
    if (!out.title && node.metadata && node.metadata.channelMetadataRenderer && node.metadata.channelMetadataRenderer.title) {
      out.title = String(node.metadata.channelMetadataRenderer.title);
    }
    if (!out.subscribers && node.pageHeaderViewModel) {
      walk(node.pageHeaderViewModel, function(n2) {
        if (!out.subscribers && typeof n2.accessibilityLabel === 'string') {
          var mm = n2.accessibilityLabel.match(/구독자\s*([0-9.,]+\s*[만천억]?명)/);
          if (mm) out.subscribers = mm[1].replace(/명$/, '').trim();
        }
      });
    }
    var lv = node.lockupViewModel;
    if (lv && lv.contentId && lv.metadata && lv.metadata.lockupMetadataViewModel) {
      var meta = lv.metadata.lockupMetadataViewModel;
      var title = (meta.title && meta.title.content) || '';
      var pub = '';
      try {
        var rows = meta.metadata.contentMetadataViewModel.metadataRows || [];
        for (var r = 0; r < rows.length; r++) {
          var parts = rows[r].metadataParts || [];
          for (var p = 0; p < parts.length; p++) {
            var t = parts[p].text && parts[p].text.content;
            if (t && /(전|시간|일|주|개월|년|방금)/.test(t)) pub = t;
          }
        }
      } catch (e) {}
      if (title) out.videos.push({ id: lv.contentId, title: title, published: pub });
    }
  });
  return out;
}

async function youtubeDescription(videoId) {
  var html = await fetchText('https://www.youtube.com/watch?v=' + encodeURIComponent(videoId) + '&hl=ko&gl=KR', 6000);
  if (!html) return '';
  var data = extractAssigned(html, 'ytInitialData');
  if (data) {
    var desc = '';
    walk(data, function(node) {
      if (!desc && node.attributedDescription && typeof node.attributedDescription.content === 'string') {
        desc = node.attributedDescription.content;
      }
    });
    if (desc) return desc;
  }
  /* 예전 형식/대체: ytInitialPlayerResponse.videoDetails.shortDescription */
  var player = extractAssigned(html, 'ytInitialPlayerResponse');
  if (player && player.videoDetails && typeof player.videoDetails.shortDescription === 'string') {
    return player.videoDetails.shortDescription;
  }
  return '';
}

/* ---------- 설명란·제목에서 식당 후보 뽑기 ---------- */
var PROV = '(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)';
var ADDR_RAW_RE = new RegExp('^' + PROV + '(?:특별시|광역시|특별자치시|특별자치도|도)?\\s+\\S+');
var ADDR_LABEL_RE = /^[\-\*•·>\s]*(?:주소|위치|소재지|가게\s*주소|매장\s*주소)\s*[:：]?\s*(.+)$/;
var NAME_LABEL_RE = /^[\-\*•·>\s]*(?:상호|가게\s*명|가게\s*이름|업체명|식당명|매장명|이름)\s*[:：]\s*(.+)$/;
var GENERIC_RE = /(맛집|먹방|추천|브이로그|리뷰|정리|총정리|모음|특집|대방출|코스|여행|일상|챌린지|순위|비교|공개|소개|리액션|먹어|가봤|다녀|방문|인기|최고|신상|핫플|웨이팅|오픈런|할인|이벤트|광고|협찬|밀키트|구매|링크|구독|좋아요|댓글|공식|채널|인스타|문의|비즈니스|저작권|영업시간|전화번호|가격|추첨|선물|실패|없음|이대로|진짜|완벽|최강|역대급|레전드|숨겨|충격|대박|가성비|먹어본|꿀맛|솔직|후기|체험|일기|정주행|몰아보기|하이라이트|모음집|스페셜|예고|티저|라이브|쇼츠|shorts|vlog|이슈|근황|인생|월클|동네친구|함께한|떠나|다녀온|먹어봤|해봤|알려드림|공개합니다)/i;
var NOISE_RE = /(https?:|www\.|naver\.me|smartstore|shopping\.naver|instagram|인스타|비즈니스|이메일|@|구독|좋아요|알림|댓글|이벤트|추첨|당첨|선물|광고|협찬|문의|제작|저작권|영상\s*편집|촬영|BGM|음원|라이선스|#)/i;
/* 설명란을 읽을 영상 우선순위: 식당 방문 영상은 앞으로, 상품 리뷰·출시 영상은 뒤로 */
var VISIT_TITLE_RE = /(맛집|식당|국밥|국수|칼국수|냉면|라면|찌개|구이|갈비|족발|보쌈|곱창|막창|순대|만두|김밥|횟집|초밥|스시|라멘|우동|돈까스|떡볶이|분식|치킨|피자|베이커리|빵집|카페|고기집|고깃집|호프|주점|이자카야|파스타|리조또|스테이크|오마카세|뷔페|백반|한정식|게장|해장국|장어|조개|해물|삼겹|숯불|한우|육회|정식|노포|로컬|현지|숨은|맛집\s*투어|먹방|탐방|방문기|먹어본|먹어봤|다녀온|가본|가봤)/;
var PRODUCT_TITLE_RE = /(라면\s*출시|밀키트|편의점|신제품|출시|쇼핑|마트|스낵|과자|음료|원두|가전|프라이팬|티타늄|냉동|간편식|언박싱|개봉기|가격\s*비교|할인|세일|쇼츠|shorts)/i;

function cleanCand(s) {
  return String(s || '')
    .replace(/^[\s\-•*·▶✔✅📍🔥⭐️↓⬇️]+/, '')
    .replace(/^[\[\(【]|[\]\)】]$/g, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F\u2B00-\u2BFF]/g, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function looksLikePlaceName(s) {
  if (!s) return false;
  var t = String(s).trim();
  if (t.length < 2 || t.length > 22) return false;
  if (/[!?~]/.test(t)) return false;
  if (/^(?:https?:|www\.|@)/i.test(t)) return false;
  if (/[0-9]{2,}[-)][0-9]{3,}/.test(t)) return false;
  if (/[:：]/.test(t)) return false;
  if (GENERIC_RE.test(t)) return false;
  if (/^(?:이|그|저|저기|여기|거기|오늘|내일|어제|우리|이번|다음|그냥|정말|너무|완전|그리고|그래서|하지만|근데|진짜로)\s/.test(t)) return false;
  if (/(해요|습니다|합니다|이에요|예요|했어요|입니다|고요|는데요|는데|거든요|드립니다|바랍니다|까요|네요|어요|아요)$/.test(t)) return false;
  if (!/[가-힣A-Za-z]{2}/.test(t)) return false;
  if (/^[0-9:]+$/.test(t)) return false;
  if (/^(?:1층|2층|3층|지하|주차|영업|휴무|오픈|마감|예약|포장|배달|택배)/.test(t)) return false;
  return true;
}

function cleanAddr(s) {
  return String(s || '')
    .replace(/^[\[\(]|[\]\)]$/g, '')
    .replace(/\s*(?:\/|·|\||,|\s{2,}).*$/, '')
    .replace(/\s+(?:1층|2층|3층|4층|지하\s*\d*층?|B\d).*$/, '')
    .replace(/^[\s\-•·]+|[\s\-•·]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAddrLine(ln) {
  if (!ln) return null;
  var m = ln.match(ADDR_LABEL_RE);
  if (m) {
    var a = cleanAddr(m[1]);
    if (a.length >= 4 && /[가-힣]/.test(a)) return a;
    return null;
  }
  if (ADDR_RAW_RE.test(ln) && ln.length <= 70 && !/[:：]/.test(ln) && !/https?:|@/.test(ln)) {
    if (/(로|길|동|읍|면|리|가)/.test(ln) || /\d/.test(ln)) return cleanAddr(ln);
  }
  return null;
}

function isNoiseLine(s) {
  if (!s) return true;
  if (NOISE_RE.test(s)) return true;
  if (/^(?:가게\s*정보|매장\s*정보|영업\s*시간|영업시간|운영\s*시간|운영시간|번호|연락처|전화|전화번호|예약|주차)/.test(s)) return true;
  return false;
}

function candidatesFromTitle(title, youNames) {
  var out = [];
  var raw = String(title || '').trim();
  if (!raw) return out;
  var segs = raw.split(/[\|｜ㅣ丨]|(?:\s-\s)|(?:\s:\s)/).map(function(x) { return x.trim(); }).filter(Boolean);
  /* 제목 끝쪽 꼬리에 식당 이름이 오는 경우가 많다 (예: "… 일식집 | 선릉역 몰타참치") */
  var tail = segs.length > 1 ? segs.slice(-2) : segs;
  tail.forEach(function(seg) {
    seg.split(/[,、·\/]/).forEach(function(part) {
      var c = cleanCand(part);
      /* "권상우가 간 그 집" 처럼 문장은 이름이 아니다: 공백 4개 이상은 제외 */
      if (c.split(' ').length > 4) return;
      if (!looksLikePlaceName(c)) return;
      var nc = normName(c);
      for (var i = 0; i < youNames.length; i++) {
        var yn = normName(youNames[i]);
        if (yn && (nc === yn || (nc.length >= 2 && (yn.indexOf(nc) >= 0 || nc.indexOf(yn) >= 0)))) return;
      }
      out.push(c);
    });
  });
  return out;
}

function scanNameAbove(lines, idx) {
  for (var j = idx - 1; j >= Math.max(0, idx - 3); j--) {
    var prev = lines[j];
    if (!prev || parseAddrLine(prev)) break;
    if (isNoiseLine(prev)) continue;
    var mm = prev.match(/^[\-\*•>]?\s*\[([^\]]{2,30})\]$/);
    if (mm) { var c1 = cleanCand(mm[1]); if (looksLikePlaceName(c1)) return c1; }
    mm = prev.match(/^\s*\d+\s*[\.\)]\s*(.+)$/) || prev.match(/^[\-\*•>]\s*(.+)$/);
    if (mm) { var c2 = cleanCand(mm[1]); if (looksLikePlaceName(c2)) return c2; }
    var p = cleanCand(prev);
    if (looksLikePlaceName(p) && p.split(' ').length <= 4) return p;
  }
  return '';
}

function candidatesFromDescription(desc, youNames) {
  var cands = [];
  var text = String(desc || '');
  if (!text) return cands;
  var lines = text.split(/\r?\n/).map(function(l) { return l.replace(/\u00a0/g, ' ').trim(); }).filter(Boolean);

  /* 1) "상호 : ○○" / "주소 : …" 이 따로 있는 경우 */
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    if (isNoiseLine(ln)) continue;
    var nmMatch = ln.match(NAME_LABEL_RE);
    if (nmMatch) {
      var nm = cleanCand(nmMatch[1]);
      var addr = null;
      for (var j = i + 1; j <= Math.min(i + 3, lines.length - 1); j++) {
        var a = parseAddrLine(lines[j]);
        if (a) { addr = a; break; }
      }
      if (looksLikePlaceName(nm)) cands.push({ name: nm, addrHint: addr });
      continue;
    }
    var a2 = parseAddrLine(ln);
    if (a2) {
      var nameAbove = scanNameAbove(lines, i);
      if (nameAbove) cands.push({ name: nameAbove, addrHint: a2 });
      else cands.push({ name: '', addrHint: a2 });
    }
  }

  /* 2) 해시태그 — 음식 종류로 끝나는 태그만 (#오씨칼국수 o / #미슐랭·#프라이팬·#와인 x) */
  var FOOD_TAG_RE = /(국밥|국수|칼국수|냉면|라면|탕|찌개|구이|갈비|족발|보쌈|곱창|막창|순대|만두|김밥|횟집|회|초밥|스시|라멘|우동|돈까스|떡볶이|분식|치킨|피자|베이커리|빵집|카페|고기집|고깃집|호프|주점|이자카야|파스타|리조또|스테이크|오마카세|뷔페|백반|한정식|게장|해장국|장어|조개|해물|삼겹|숯불|한우|육회|식당|노포)$/;
  var tags = text.match(/#[가-힣A-Za-z][가-힣A-Za-z0-9]{1,15}/g) || [];
  tags.forEach(function(t) {
    var c = cleanCand(t.slice(1));
    if (!looksLikePlaceName(c) || !FOOD_TAG_RE.test(c)) return;
    var nc = normName(c);
    for (var k = 0; k < youNames.length; k++) { if (normName(youNames[k]) === nc) return; }
    cands.push({ name: c, addrHint: null });
  });

  /* 3) 📍 핀으로 표시한 줄 */
  lines.forEach(function(ln2) {
    var mm = ln2.match(/📍\s*(.+)$/);
    if (!mm) return;
    var c = cleanCand(String(mm[1]).split(/[—\-–|(]/)[0]);
    if (looksLikePlaceName(c)) cands.push({ name: c, addrHint: null });
  });

  return cands;
}

/* ---------- 카카오 로컬 검증 ---------- */
function isFoodDoc(d) {
  var cat = String(d.category_name || '');
  if (/유흥|단란|노래|클럽|룸살롱|성인|마사지|사우나|모텔|호텔|장례|의원|약국|부동산|학원/.test(cat)) return false;
  var g = String(d.category_group_code || '');
  if (g === 'FD6' || g === 'CE7') return true;
  return /음식점|카페|제과|베이커리|주점|호프|분식|패스트푸드|일식|중식|한식|양식|뷔페|샐러드|도시락|떡|빵|아이스크림/.test(cat);
}

function shortRegion(addrHint) {
  if (!addrHint) return '';
  var t = String(addrHint).trim().split(/\s+/).filter(Boolean);
  if (!t.length) return '';
  var p = t[0].replace(/(특별시|광역시|특별자치시|특별자치도|도)$/, '');
  if (t.length >= 2) return p + ' ' + t[1];
  return p;
}

function nameScore(candName, placeName) {
  var c = normName(candName), p = normName(placeName);
  if (!c || !p) return 0;
  if (c === p) return 3;
  /* 부분 일치는 글자 수가 충분할 때만 (예: '팡도르' → '라팡도르' 같은 우연 일치 방지) */
  if ((c.length >= 4 || p.length >= 4) && Math.min(c.length, p.length) >= 4 && (c.indexOf(p) >= 0 || p.indexOf(c) >= 0)) return 2;
  var toks = String(candName).trim().split(/\s+/).map(normName).filter(function(t) { return t.length >= 2; });
  var last = toks.length ? toks[toks.length - 1] : '';
  if (last && last.length >= 4 && (p.indexOf(last) >= 0 || last.indexOf(p) >= 0)) return 2;
  var pBase = p.replace(/(본점|지점|직영점|점)$/, '');
  if (pBase.length >= 4 && c.length >= 4 && (c.indexOf(pBase) >= 0 || pBase.indexOf(c) >= 0)) return 1;
  return 0;
}

function addrScore(addrHint, d) {
  if (!addrHint) return 0;
  var a = normName(String(d.road_address_name || '') + ' ' + String(d.address_name || ''));
  var toks = String(addrHint).trim().split(/\s+/).map(normName).filter(function(t) { return t.length >= 1; });
  var sc = 0;
  for (var i = 0; i < toks.length; i++) {
    var t = toks[i].replace(/(특별시|광역시|특별자치시|특별자치도|도)$/, '');
    if (t.length >= 2 ? a.indexOf(t) >= 0 : (t.length === 2 && a.indexOf(t) >= 0)) sc++;
  }
  return sc;
}

async function kakaoKeyword(query, key) {
  if (!query) return [];
  var a = aborted(2500);
  try {
    var url = 'https://dapi.kakao.com/v2/local/search/keyword.json?query=' + encodeURIComponent(query) + '&size=5';
    var r = await fetch(url, { signal: a.ctrl.signal, headers: { Authorization: 'KakaoAK ' + key, Accept: 'application/json' } });
    if (!r.ok) return [];
    var b = await r.json();
    return (b && Array.isArray(b.documents)) ? b.documents : [];
  } catch (e) {
    return [];
  } finally {
    a.done();
  }
}

async function verifyCandidate(cand, key) {
  var docs = [];
  if (cand.name) {
    var q1 = cand.name + (cand.addrHint ? ' ' + shortRegion(cand.addrHint) : '');
    docs = await kakaoKeyword(q1, key);
    if (!docs.some(isFoodDoc) && cand.addrHint) docs = await kakaoKeyword(cand.name, key);
  } else if (cand.addrHint) {
    docs = await kakaoKeyword(cand.addrHint, key);
  }
  if (!docs.length) return null;
  var best = null, bestScore = 0;
  for (var i = 0; i < docs.length; i++) {
    var d = docs[i];
    if (!isFoodDoc(d)) continue;
    var ns = cand.name ? nameScore(cand.name, d.place_name) : 0;
    var as = addrScore(cand.addrHint, d);
    var sc = ns * 10 + as * 2;
    /* 이름 없는 주소 후보는 주소 일치가 충분해야 인정 */
    if (!cand.name) {
      var toks = cand.addrHint ? cand.addrHint.trim().split(/\s+/).length : 0;
      if (as < Math.min(2, toks)) continue;
      if (as < 1) continue;
    } else if (ns < 1) {
      continue;
    }
    if (sc > bestScore) { bestScore = sc; best = d; }
  }
  if (!best) return null;
  return { doc: best, score: bestScore };
}

/* 카카오맵 panel3: 실제 평점·영업시간(있을 때만) */
function panelHours(oh) {
  if (!oh || typeof oh !== 'object') return null;
  try {
    var week = oh.week_from_today && Array.isArray(oh.week_from_today.week_periods) ? oh.week_from_today.week_periods : null;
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
    if (today) {
      if (today.off_days_desc && !today.on_days) return String(today.off_days_desc || '휴무일');
      if (today.on_days) {
        var ht = String(today.on_days.start_end_time_desc || '').trim();
        if (ht) return ht;
      }
    }
  } catch (e) {}
  var hl = oh.headline || {};
  if (hl.display_text) return String(hl.display_text) + (hl.display_text_info ? ' (' + hl.display_text_info + ')' : '');
  return null;
}

async function kakaoPanel(placeId, ms) {
  var a = aborted(ms || 3000);
  try {
    var r = await fetch('https://place.map.kakao.com/places/panel3/' + encodeURIComponent(placeId), {
      signal: a.ctrl.signal,
      headers: {
        'Accept': 'application/json',
        'appVersion': '6.6.0',
        'pf': 'PC',
        'User-Agent': UA_PC,
        'Referer': 'https://place.map.kakao.com/' + placeId
      }
    });
    if (!r.ok) return null;
    var b = await r.json();
    var out = { rating: null, reviewCount: null, hoursText: null };
    var ps = b && b.kakaomap_review && b.kakaomap_review.score_set;
    var cnt = ps ? (parseInt(ps.review_count, 10) || 0) : 0;
    var avg = ps ? parseFloat(ps.average_score) : NaN;
    if (cnt > 0 && isFinite(avg) && avg > 0) out.rating = Math.round(avg * 10) / 10;
    if (cnt > 0) out.reviewCount = cnt;
    if (b && b.open_hours) out.hoursText = panelHours(b.open_hours);
    return out;
  } catch (e) {
    return null;
  } finally {
    a.done();
  }
}

function regionOfDoc(d) {
  var toks = String(d.address_name || '').split(/\s+/).filter(Boolean);
  return toks.slice(0, 3).join(' ') || String(d.address_name || '');
}

/* ---------- 메인 ---------- */
module.exports = async function handler(req, res) {
  if (req && req.method === 'OPTIONS') {
    res.statusCode = 204;
    Object.keys(CORS).forEach(function(k) { res.setHeader(k, CORS[k]); });
    res.end('');
    return;
  }
  if (!req || (req.method !== 'GET' && req.method !== 'POST')) {
    send(res, 405, { ok: false, reason: 'method_not_allowed', message: 'GET /api/youtuber?q=… 로 요청해 주세요.' });
    return;
  }
  var q = '';
  try {
    var u = new URL(req.url, 'https://local');
    q = String(u.searchParams.get('q') || '').trim();
  } catch (e) { q = ''; }
  if (q.length > 40) q = q.slice(0, 40);
  if (!q) {
    send(res, 400, { ok: false, reason: 'missing_q', message: 'q (유튜버 이름·검색어)를 넣어 주세요.' });
    return;
  }

  var key = (process.env.KAKAO_REST_API_KEY || '').trim();
  var yq = /(맛집|식당|먹방|카페|맥주|주점)/.test(q) ? q : (q + ' 맛집');

  try {
    /* 1) 유튜브 검색 + 채널 찾기 */
    var svids = await youtubeSearch(yq);
    var qn = normName(q);
    var chCount = {};
    svids.forEach(function(v) {
      var cn = normName(v.channel);
      if (cn && qn && (cn.indexOf(qn) >= 0 || qn.indexOf(cn) >= 0)) {
        var ck = v.canon || ('ch:' + v.channel);
        chCount[ck] = (chCount[ck] || 0) + 1;
      }
    });
    var canon = '', bestCnt = 0;
    Object.keys(chCount).forEach(function(c) { if (chCount[c] > bestCnt) { bestCnt = chCount[c]; canon = c; } });
    if (canon.indexOf('ch:') === 0) canon = '';

    var channel = null, cVideos = [];
    if (canon) {
      var ch = await youtubeChannel(canon);
      channel = {
        name: ch.title || (svids.filter(function(v) { return v.canon === canon; })[0] || {}).channel || q,
        handle: canon,
        url: 'https://www.youtube.com' + canon,
        subscribers: ch.subscribers || ''
      };
      cVideos = ch.videos || [];
    }

    /* 2) 영상 목록 합치기 (채널 최신 영상 먼저 → 검색 결과) */
    var seen = {};
    var videos = [];
    function pushVid(v, fromChannel, fromSearch) {
      if (!v || !v.id) return;
      if (seen[v.id]) { if (fromSearch) seen[v.id]._search = true; return; }
      var obj = {
        id: v.id,
        title: v.title || '',
        channel: fromChannel ? ((channel && channel.name) || '') : (v.channel || ''),
        published: v.published || '',
        url: 'https://www.youtube.com/watch?v=' + v.id,
        thumb: 'https://i.ytimg.com/vi/' + v.id + '/mqdefault.jpg',
        _ch: !!fromChannel,
        _search: !!fromSearch
      };
      seen[v.id] = obj;
      videos.push(obj);
    }
    cVideos.forEach(function(v) { pushVid(v, true, false); });
    svids.forEach(function(v) { pushVid(v, !!(canon && v.canon === canon), true); });

    /* 3) 설명란을 읽을 영상 고르기: 식당 방문 영상 제목을 우선(상품 리뷰·출시 영상은 뒤로)
          검색 결과 상위 4편 + 채널 최신 방문 영상 2편까지 6편을 병렬로 읽는다 */
    function recencyBonus(pub) {
      var mm = String(pub || '').match(/(\d+)\s*(분|시간|일|주|개월|년)\s*전/);
      if (!mm) return 0;
      var n = parseInt(mm[1], 10) || 0;
      var days = (mm[2] === '분' || mm[2] === '시간') ? 0 : (mm[2] === '일' ? n : (mm[2] === '주' ? n * 7 : (mm[2] === '개월' ? n * 30 : n * 365)));
      return Math.max(0, 2 - days / 90);
    }
    function rankVisit(v) {
      /* 설명란을 읽을 영상 고르기: 제목이 식당 방문 영상인지 (최신 여부는 보지 않는다) */
      var t = String(v.title || '');
      var sc = 0;
      if (VISIT_TITLE_RE.test(t)) sc += 3;
      if (PRODUCT_TITLE_RE.test(t)) sc -= 4;
      if (/(브이로그|vlog|투어|추천)/i.test(t)) sc += 0.5;
      return sc;
    }
    function rankList(v) {
      /* 화면에 보여 줄 영상 목록: 방문 영상 + 최신 영상 + 채널 영상 우선 */
      return rankVisit(v) + recencyBonus(v.published) + (v._ch ? 0.5 : 0);
    }
    var byVisit = function(a, b) { return rankVisit(b) - rankVisit(a); };
    var byList = function(a, b) { return rankList(b) - rankList(a); };
    var searchRanked = videos.filter(function(v) { return v._search && rankVisit(v) > 0; }).sort(byVisit);
    var channelRanked = videos.filter(function(v) { return v._ch && !v._search && rankVisit(v) > 0; }).sort(byVisit);
    var descTargets = [];
    var picked = {};
    searchRanked.slice(0, 5).concat(channelRanked.slice(0, 3)).forEach(function(v) {
      if (picked[v.id]) return; picked[v.id] = 1; if (descTargets.length < 8) descTargets.push(v);
    });
    var rankedAll = videos.slice().sort(byList);
    if (descTargets.length < 3) {
      rankedAll.slice(0, 5).forEach(function(v) { if (!picked[v.id] && descTargets.length < 6) { picked[v.id] = 1; descTargets.push(v); } });
    }
    var descs = await Promise.all(descTargets.map(function(v) { return youtubeDescription(v.id); }));

    /* 4) 후보 뽑기 (설명란 → 제목 → 영상 목록 스니펫) */
    var youNames = [q];
    if (channel && channel.name) youNames.push(channel.name);
    if (channel && channel.handle) youNames.push(channel.handle.replace(/^.*\//, ''));
    var vidById = {};
    videos.forEach(function(v) { vidById[v.id] = v; });

    var cands = [];
    var candSeen = {};
    function pushCand(name, addrHint, vid, videoTitle) {
      name = String(name || '').trim();
      addrHint = String(addrHint || '').trim();
      if (!name && !addrHint) return;
      var k = normName(name) + '|' + normName(addrHint);
      if (candSeen[k]) return;
      candSeen[k] = 1;
      cands.push({ name: name, addrHint: addrHint, vid: vid || null, videoTitle: videoTitle || '' });
    }

    descTargets.forEach(function(v, i) {
      var desc = descs[i] || '';
      if (!desc) return;
      candidatesFromDescription(desc, youNames).forEach(function(c) { pushCand(c.name, c.addrHint, v.id, v.title); });
    });
    videos.slice(0, 10).forEach(function(v) {
      candidatesFromTitle(v.title, youNames).forEach(function(c) { pushCand(c, '', v.id, v.title); });
    });
    /* 설명란 스니펫은 짧은 소개만 있어 이름 추출이 어려워 제목·설명란을 우선한다 */
    if (!cands.length) {
      svids.slice(0, 6).forEach(function(v) {
        candidatesFromTitle(v.title, youNames).forEach(function(c) { pushCand(c, '', v.id, v.title); });
      });
    }

    /* 5) 카카오 로컬 검증 (병렬, 최대 14개 후보) */
    var queryCands = cands.slice(0, 14);
    var verified = [];
    if (key && queryCands.length) {
      var results = await Promise.all(queryCands.map(function(c) {
        return verifyCandidate(c, key).catch(function() { return null; });
      }));
      var docSeen = {};
      results.forEach(function(r, i) {
        if (!r || !r.doc) return;
        var id = String(r.doc.id || '');
        if (!id || docSeen[id]) return;
        docSeen[id] = 1;
        verified.push({ cand: queryCands[i], doc: r.doc, score: r.score + (queryCands[i].vid ? 1 : 0) });
      });
    }
    verified.sort(function(a, b) { return b.score - a.score; });
    verified = verified.slice(0, 8);

    /* 6) 카카오맵 panel3 평점·영업시간 (병렬) */
    var panels = await Promise.all(verified.map(function(v) {
      return kakaoPanel(String(v.doc.id || ''), 3000).catch(function() { return null; });
    }));

    /* 7) spots 만들기 (data/youtuber-spots.json 과 같은 스키마) */
    var youLabel = (channel && channel.name) ? channel.name : q;
    var youSubs = (channel && channel.subscribers) ? channel.subscribers : '';
    var places = verified.map(function(v, i) {
      var d = v.doc;
      var p = panels[i] || {};
      var catName = String(d.category_name || '');
      var isCafe = d.category_group_code === 'CE7' || /카페|제과|베이커리/.test(catName);
      var cpart = catName.split('>').map(function(x) { return x.trim(); }).filter(Boolean);
      var cuisine = (!isCafe && cpart.length) ? cpart[cpart.length - 1] : '';
      if (cuisine.length > 12 || /기타/.test(cuisine)) cuisine = '';
      var vobj = v.cand.vid ? vidById[v.cand.vid] : null;
      return {
        id: 'ytl_' + String(d.id || ''),
        name: String(d.place_name || v.cand.name || ''),
        kakaoName: String(d.place_name || ''),
        youtuber: youLabel,
        youtuberSubscribers: youSubs,
        region: regionOfDoc(d),
        address: String(d.road_address_name || d.address_name || ''),
        lat: parseFloat(d.y),
        lng: parseFloat(d.x),
        menu: null,
        videoTitle: vobj ? vobj.title : (v.cand.videoTitle || ''),
        videoUrl: vobj ? vobj.url : (v.cand.vid ? ('https://www.youtube.com/watch?v=' + v.cand.vid) : ''),
        videoId: v.cand.vid || null,
        timestampSec: null,
        timestampLabel: null,
        kakaoUrl: d.place_url || ('https://place.map.kakao.com/' + String(d.id || '')),
        kakaoPlaceId: String(d.id || ''),
        category: isCafe ? '카페' : '식당',
        rating: (p && p.rating !== undefined) ? p.rating : null,
        phone: String(d.phone || '') || null,
        hoursText: (p && p.hoursText) ? p.hoursText : null,
        cuisine: cuisine || null,
        note: null,
        source: 'YouTube 실시간 검색',
        live: true
      };
    });

    var outVideos = rankedAll.slice(0, 8).map(function(v) {
      return { id: v.id, title: v.title, url: v.url, channel: v.channel, published: v.published, thumb: v.thumb };
    });

    var notice;
    if (!svids.length && !cVideos.length) {
      notice = '유튜브 검색 결과를 불러오지 못했어요. 잠시 뒤 다시 시도하거나 아래 유튜브·지도 검색으로 확인해 보세요.';
    } else if (!key) {
      notice = '실시간 카카오맵 확인이 설정되지 않아 유튜브 영상 후보만 보여 드려요.';
    } else if (!places.length) {
      notice = '유튜브 영상·설명란에서 식당 이름을 찾지 못했어요. 아래 영상 후보나 유튜브·지도 검색으로 확인해 보세요.';
    } else {
      notice = 'YouTube 실시간 검색 후보예요 · 영상·설명란의 식당을 카카오맵에서 확인했습니다 · 방문 전 영업시간을 확인해 주세요.';
    }

    send(res, 200, {
      ok: true,
      q: q,
      channel: channel,
      videos: outVideos,
      places: places,
      notice: notice,
      generatedAt: new Date().toISOString()
    });
  } catch (e) {
    send(res, 500, { ok: false, reason: 'server_error', message: String((e && e.message) || e) });
  }
};
