'use strict';
/* 인증·방송 맛집 데이터 무결성 테스트 (외부 네트워크 없음)
   실행: /workspace/.local/bin/node --test tests/awards.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

const awards = readJson('data/verified-awards.json');
const blue = readJson('data/blueribbon.json');
const michelin = readJson('data/michelin.json');
const youtuber = readJson('data/youtuber-spots.json');

const CATS = new Set(['가이드', '방송', '유튜브', '공공인증']);
const STATUS = new Set(['영업중', '확인필요', '폐업']);
const CLOSED = ['소설한남', '코지마', '다이닝 인 스페이스', '가온'];

test('verified-awards.json: 메타·식당 수와 중복 없는 id', () => {
  assert.equal(awards.meta.lastChecked, '2026-12-24');
  assert.ok(awards.restaurants.length >= 1000, '1,000곳 이상');
  const ids = new Set();
  for (const r of awards.restaurants) {
    assert.ok(r.id && !ids.has(r.id), 'duplicate id: ' + r.id);
    ids.add(r.id);
    assert.ok(r.name && r.name.trim().length > 0);
    assert.ok(r.region && r.region.length > 0, r.name + ' region missing');
    assert.ok(r.naverMapUrl.startsWith('https://map.naver.com/'), r.name + ' naverMapUrl');
    assert.equal(r.verified, true);
    assert.equal(r.lastChecked, '2026-12-24');
    assert.ok(STATUS.has(r.status), r.name + ' status: ' + r.status);
    assert.ok(Array.isArray(r.awards) && Array.isArray(r.mediaAppearances), r.name + ' arrays');
    assert.ok(r.awards.length + r.mediaAppearances.length >= 1);
  }
});

test('verified-awards.json: 모든 award는 필수 필드·연도 2020~2027·공식 출처 URL', () => {
  let total = 0;
  for (const r of awards.restaurants) {
    for (const a of [...r.awards, ...r.mediaAppearances]) {
      total++;
      assert.ok(CATS.has(a.category), r.name + ' category ' + a.category);
      assert.ok(a.source, r.name + ' source');
      assert.ok(Number.isInteger(a.year) && a.year >= 2020 && a.year <= 2027, r.name + ' year ' + a.year);
      assert.ok(Array.isArray(a.years) && a.years.length > 0, r.name + ' years');
      for (const y of a.years) assert.ok(y >= 2020 && y <= 2027, r.name + ' years ' + y);
      assert.ok(/^https?:\/\//.test(a.sourceUrl), r.name + ' sourceUrl ' + a.sourceUrl);
      assert.equal(a.lastChecked, '2026-12-24');
      assert.ok(STATUS.has(a.status), r.name + ' award status');
      assert.equal(a.verified, true);
    }
  }
  assert.ok(total >= 1200, 'award entries: ' + total);
  assert.equal(awards.meta.awardCountByCategory['가이드'], awards.restaurants.reduce((n, r) => n + r.awards.filter(a => a.category === '가이드').length, 0));
});

test('verified-awards.json: 확인된 폐업 식당은 제외됨', () => {
  for (const r of awards.restaurants) {
    assert.ok(!CLOSED.includes(r.name), 'closed restaurant present: ' + r.name);
  }
});

test('verified-awards.json: 여러 인증 식당은 한 레코드로 합쳐짐 (다중 배지 89곳)', () => {
  const m = awards.restaurants.find(r => r.name === '밍글스');
  assert.ok(m, '밍글스 exists');
  const sources = m.awards.map(a => a.source);
  assert.ok(sources.includes('블루리본 서베이'));
  assert.ok(sources.includes('미쉐린 가이드'));
  assert.ok(m.awards.find(a => a.source === '블루리본 서베이').years.includes(2027));
  assert.ok(awards.meta.multiAwardRestaurants >= 50);
  assert.equal(awards.restaurants.filter(r => r.badgeCount >= 2).length, awards.meta.multiAwardRestaurants);
});

test('verified-awards.json: 연도별 커버리지 2020~2027 모두 존재', () => {
  for (let y = 2020; y <= 2027; y++) {
    assert.ok(awards.meta.countByYear[String(y)] > 0, 'year ' + y);
  }
});

test('verified-awards.json: 영업시간은 숫자가 있는 경우에만 기록', () => {
  for (const r of awards.restaurants) {
    if (r.hours !== null && r.hours !== undefined) {
      assert.ok(/\d/.test(r.hours), r.name + ' hours without digits: ' + r.hours);
    }
  }
});

test('blueribbon.json: 공식 매거진만 출처·등급 및 연도 유효', () => {
  assert.ok(blue.restaurants.length >= 200);
  const allowed = new Set(['3리본', '2리본', '새 맛집']);
  for (const r of blue.restaurants) {
    assert.ok(allowed.has(r.distinction), r.name + ' ' + r.distinction);
    assert.ok(r.years.every(y => y >= 2020 && y <= 2027), r.name + ' years');
    assert.ok(r.sourceUrl.includes('bluer.co.kr') || r.sourceUrl.includes('khan.co.kr'), r.name + ' sourceUrl');
    assert.ok(/^https:\/\//.test(r.naverMapUrl));
    assert.equal(r.verified, true);
  }
  assert.equal(blue.restaurants.filter(r => r.distinction === '1리본').length, 0, '공개 1리본 목록 없음');
  assert.ok(blue.meta.byYear['2020'] > 0 && blue.meta.byYear['2027'] > 0);
  assert.ok(blue.meta.officialSearchUrl.includes('bluer.co.kr'));
});

test('michelin.json: 등급·연도·출처 유효, 2026 3스타=밍글스', () => {
  const allowed = new Set(['3스타', '2스타', '1스타', '빕 구르망']);
  for (const r of michelin.restaurants) {
    assert.ok(allowed.has(r.distinction), r.name + ' ' + r.distinction);
    assert.ok(r.years.every(y => y >= 2020 && y <= 2026), r.name + ' years');
    assert.ok(/michelin|newswire\.co\.kr/.test(r.sourceUrl), r.name + ' sourceUrl');
    assert.ok(/^https:\/\//.test(r.naverMapUrl));
    assert.equal(r.verified, true);
  }
  const stars3 = michelin.restaurants.filter(r => r.distinction === '3스타').map(r => r.name);
  assert.ok(stars3.includes('밍글스'));
  assert.equal(michelin.meta.latest2026ByDistinction['3스타'], 1);
  assert.equal(michelin.meta.latest2026ByDistinction['2스타'], 10);
  assert.equal(michelin.meta.latest2026ByDistinction['빕 구르망'], 71);
  assert.ok(michelin.restaurants.some(r => r.region === '부산'));
});

test('검색·필터 시뮬레이션: 이름·지역·연도·등급 조건', () => {
  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '');
  const hit = awards.restaurants.filter(r => norm(r.name).includes('밍글스'));
  assert.equal(hit.length, 1);
  const seoul2027 = blue.restaurants.filter(r => r.region === '서울' && r.years.includes(2027) && r.distinction === '3리본');
  assert.ok(seoul2027.length >= 40, '2027 서울 3리본 ' + seoul2027.length);
  const busan = michelin.restaurants.filter(r => r.region === '부산' && r.years.includes(2026));
  assert.ok(busan.length >= 20);
  const bib = michelin.restaurants.filter(r => r.distinction === '빕 구르망' && r.years.includes(2026));
  assert.equal(bib.length, 71);
  const lab = awards.restaurants.filter(r => [...r.awards, ...r.mediaAppearances].some(a => a.label === '백년가게'));
  assert.ok(lab.length >= 50);
});

test('유튜브 데이터 재사용: youtuber-spots 728곳이 통합 데이터에 반영됨', () => {
  assert.equal(youtuber.spots.length, 728);
  const ytAwards = awards.restaurants.reduce((n, r) => n + r.mediaAppearances.filter(a => a.category === '유튜브').length, 0);
  assert.equal(ytAwards, 728);
  const labels = new Set(awards.restaurants.flatMap(r => r.mediaAppearances.filter(a => a.category === '유튜브').map(a => a.label)));
  assert.ok(labels.has('먹을텐데'));
  assert.ok(labels.has('또간집'));
});
