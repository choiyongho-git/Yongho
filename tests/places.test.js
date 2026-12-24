'use strict';
/* /api/places 캐시·응답 헤더 회귀 테스트 (외부 네트워크 없음 · fetch 모킹)
   실행: /workspace/.local/bin/node --test tests/places.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');

const ENV_KEYS = ['KAKAO_REST_API_KEY', 'NAVER_CLIENT_ID', 'NAVER_CLIENT_SECRET', 'NCP_API_KEY_ID', 'NCP_API_KEY', 'NAVER_API_HUB_KEY_ID', 'NAVER_API_HUB_KEY', 'NAVER_API_MODE', 'GOOGLE_PLACES_API_KEY'];
const saved = {};
for (const k of ENV_KEYS) saved[k] = process.env[k];
process.env.KAKAO_REST_API_KEY = 'test-key';
for (const k of ENV_KEYS) if (k !== 'KAKAO_REST_API_KEY') delete process.env[k];

const origFetch = global.fetch;
let calls = [];
let failMode = null;

function jsonRes(status, body) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body)
  });
}
function addrDoc() {
  return {
    address_name: '서울특별시 성동구 성수동1가 1',
    road_address_name: '서울특별시 성동구 성수이로 1',
    x: '127.0500', y: '37.5400',
    address: { region_1depth_name: '서울특별시', region_2depth_name: '성동구', region_3depth_name: '성수동1가', region_4depth_name: '' }
  };
}
function placeDoc(id, name, code, cn) {
  return {
    id: id, place_name: name, category_name: cn || '음식점 > 한식', category_group_code: code || 'FD6',
    address_name: '서울특별시 성동구 성수동1가 10', road_address_name: '서울특별시 성동구 성수이로 10',
    x: '127.0502', y: '37.5402', place_url: 'https://place.map.kakao.com/' + id, phone: ''
  };
}
function panelBody() {
  return {
    kakaomap_review: { score_set: { review_count: '12', average_score: '4.5' }, reviews: [] },
    blog_review: { review_count: 3, reviews: [] },
    open_hours: null,
    photos: { photos: [] },
    place_add_info: {}
  };
}
function mockFetch(url) {
  calls.push(String(url));
  if (failMode === 'auth') return jsonRes(401, { msg: 'invalid key' });
  if (url.indexOf('/v2/local/search/address.json') >= 0) {
    return jsonRes(200, { documents: [addrDoc()] });
  }
  if (url.indexOf('/v2/local/search/keyword.json') >= 0) {
    return jsonRes(200, { documents: [placeDoc('kw-1', '성수 테스트식당', 'FD6')] });
  }
  if (url.indexOf('/v2/local/search/category.json') >= 0) {
    return jsonRes(200, { documents: [placeDoc('cat-1', '성수 테스트식당', 'FD6')] });
  }
  if (url.indexOf('/v2/search/blog.json') >= 0 || url.indexOf('/v2/search/web.json') >= 0) {
    return jsonRes(200, { documents: [] });
  }
  if (url.indexOf('place.map.kakao.com/places/panel3/') >= 0) {
    return jsonRes(200, panelBody());
  }
  return jsonRes(200, { documents: [] });
}

global.fetch = function (url) { return mockFetch(String(url)); };
const places = require('../api/places.js');

function makeRes() {
  const rec = { status: 200, headers: {}, body: '' };
  const res = {
    set statusCode(v) { rec.status = v; },
    get statusCode() { return rec.status; },
    setHeader(k, v) { rec.headers[String(k).toLowerCase()] = v; },
    end(chunk) { rec.body = chunk === undefined ? '' : String(chunk); rec.done = true; }
  };
  return { res, rec };
}
async function call(url) {
  const m = makeRes();
  await places({ method: 'GET', url }, m.res);
  let json = null;
  try { json = JSON.parse(m.rec.body); } catch (e) {}
  return { status: m.rec.status, headers: m.rec.headers, body: m.rec.body, json };
}

test.after(() => {
  global.fetch = origFetch;
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

test('정상 응답: 200 · places 있음 · s-maxage=180 / stale-while-revalidate=600', async () => {
  calls = [];
  const r = await call('/api/places?q=캐시테스트동&cat=all');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(r.json.places.length >= 1, 'places returned');
  assert.equal(r.headers['cache-control'], 'public, max-age=0, s-maxage=180, stale-while-revalidate=600');
  const afterFirst = calls.length;
  assert.ok(afterFirst > 0);

  /* 같은 URL 반복: 모듈 내부 핫 캐시 히트(X-Hot-Cache: HIT · 본문 그대로) */
  const r2 = await call('/api/places?q=캐시테스트동&cat=all');
  assert.equal(r2.status, 200);
  assert.equal(r2.headers['x-hot-cache'], 'HIT');
  assert.equal(r2.headers['cache-control'], 'public, max-age=0, s-maxage=180, stale-while-revalidate=600');
  assert.equal(r2.body, r.body);

  /* 다른 쿼리스트링(캐시버스터)은 핫 캐시를 우회해 다시 실행한다 */
  const r3 = await call('/api/places?q=캐시테스트동&cat=all&_cb=2');
  assert.equal(r3.status, 200);
  assert.equal(r3.headers['x-hot-cache'], undefined);
  assert.equal(r3.headers['cache-control'], 'public, max-age=0, s-maxage=180, stale-while-revalidate=600');
});

test('dbg=1 응답에는 단계별 timings 가 붙고 핫 캐시에 저장되지 않는다', async () => {
  calls = [];
  const r = await call('/api/places?q=타이밍테스트동&cat=all&dbg=1');
  assert.equal(r.status, 200);
  assert.ok(r.json.timings && typeof r.json.timings.total === 'number', 'timings.total');
  const r2 = await call('/api/places?q=타이밍테스트동&cat=all&dbg=1');
  assert.equal(r2.headers['x-hot-cache'], undefined);
  assert.ok(r2.json.timings && typeof r2.json.timings.total === 'number');
});

test('오류 응답(401 → 502)은 no-store 이고 캐시되지 않는다', async () => {
  failMode = 'auth';
  calls = [];
  const r = await call('/api/places?q=오류테스트동&cat=all');
  assert.equal(r.status, 502);
  assert.equal(r.json.ok, false);
  assert.equal(r.headers['cache-control'], 'no-store');
  const c = calls.length;
  const r2 = await call('/api/places?q=오류테스트동&cat=all');
  assert.equal(r2.status, 502);
  assert.ok(calls.length > c, 'error response is not cached');
  failMode = null;
});

test('빈 결과(ok:false no_result)는 no-store 이고 캐시되지 않는다', async () => {
  global.fetch = function (url) { calls.push(String(url)); return jsonRes(200, { documents: [] }); };
  calls = [];
  const r = await call('/api/places?q=없는지역동&cat=all');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.reason, 'no_result');
  assert.equal(r.headers['cache-control'], 'no-store');
  global.fetch = function (url) { return mockFetch(String(url)); };
});

test('ok:true 이지만 장소가 0곳인 빈 응답은 no-store (캐시 대상 아님)', async () => {
  var otherAddr = addrDoc();
  otherAddr.x = '129.0500'; otherAddr.y = '35.5400';
  otherAddr.address_name = '부산광역시 해운대구 빈결과동 1';
  global.fetch = function (url) {
    calls.push(String(url));
    if (url.indexOf('/v2/local/search/address.json') >= 0) return jsonRes(200, { documents: [otherAddr] });
    if (url.indexOf('/v2/local/search/') >= 0) return jsonRes(200, { documents: [placeDoc('junk-2', '빈결과 주민센터', 'FD6', '음식점 > 한식')] });
    if (url.indexOf('panel3/') >= 0) return jsonRes(200, panelBody());
    return jsonRes(200, { documents: [] });
  };
  const r = await call('/api/places?q=빈결과동&cat=all');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.count, 0);
  assert.equal(r.headers['cache-control'], 'no-store');
  global.fetch = function (url) { return mockFetch(String(url)); };
});
