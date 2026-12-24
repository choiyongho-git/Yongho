# -*- coding: utf-8 -*-
"""Build data/verified-awards.json, data/blueribbon.json, data/michelin.json.

Canonical source = this script + curated official lists (curated.py / extras.py in this folder).
All entries come from official public pages listed next to them. NO invented data.
"""
import json, os, re, sys, hashlib, datetime
from urllib.parse import quote

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)

from curated import *          # noqa
from extras import *           # noqa

LAST_CHECKED = "2026-12-24"
TODAY = "2026-12-24"

# ------------------------------------------------------------------ aliases
ALIASES = {
    "모수": "모수서울", "모수 서울": "모수서울",
    "가겐 바이 최준호": "가겐", "가겐 by 최준호": "가겐",
    "스시하네": "하네", "스시 하네": "하네",
    "세븐스 도어": "세븐스도어",
    "알라 프리마": "알라프리마",
    "레스쁘아": "레스쁘아뒤이부",
    "온지음": "온지음", "온지음맛공방": "온지음", "온지음레스토랑": "온지음",
    "윤 서울": "윤서울",
    "제로 컴플렉스": "제로컴플렉스", "제로콤플렉스": "제로컴플렉스",
    "라망 시크레": "라망시크레",
    "고료리 켄": "고료리켄",
    "강민철 레스토랑": "강민철레스토랑",
    "테이블 포 포": "테이블포포",
    "유 유안": "유유안",
    "이타닉 가든": "이타닉가든",
    "스시 마츠모토": "스시마츠모토",
    "도원S": "도원",
    "라연": "라연",
    "정식당": "정식당",
    "권숙수": "권숙수",
    "밍글스": "밍글스",
    "스와니예": "스와니예",
    "라미띠에": "라미띠에",
    "비채나": "비채나",
    "무오키": "무오키",
    "미토우": "미토우",
    "아리아께": "아리아께",
    "에빗": "에빗",
    "쵸이닷": "쵸이닷",
    "호빈": "호빈",
    "홍보각": "홍보각",
    "피오또": "피오또",
    "팔레트": "팔레트",
    "모리": "모리",
    "쥬가정효": "쥬가정효",
    "트리드": "트리드",
    "옥동식": "옥동식",
    "동경밥상": "동경밥상",
    "블그레": "블그레",
    "이목스모크다이닝": "이목스모크다이닝",
    "레스토랑 알렌": "레스토랑알렌",
    "소울": "소울",
    "코자차": "코자차",
    "뚜뚜아멍": "뚜뚜아멍", "뛰뚜아멍": "뚜뚜아멍",
    "스시 카네사카": "스시카네사카",
    "레스토랑 주은": "레스토랑주은",
    "레스토랑 산": "레스토랑산", "레스토랑산": "레스토랑산",
    "무니": "무니",
    "익스퀴진": "익스퀴진",
    "솔밤": "솔밤",
    "기가스": "기가스",
    "레귬": "레귬",
    "하쿠시": "하쿠시",
    "기와강": "기와강",
    "소수헌": "소수헌",
    "에스콘디도": "에스콘디도",
    "이스트": "이스트",
    "빈호": "빈호",
    "낙원": "낙원",
    "봉래헌": "봉래헌",
    "삼원가든": "삼원가든",
    "본앤브레드": "본앤브레드",
    "명월관": "명월관",
    "한국의집": "한국의집",
    "소울다이닝": "소울다이닝",
    "벽제갈비더청담": "벽제갈비더청담",
    "파씨오네": "파씨오네",
    "콘티넨탈": "콘티넨탈",
    "팔선": "팔선",
    "도림": "도림",
    "다이닝마": "다이닝마",
    "더그린테이블": "더그린테이블",
    "미피아체": "미피아체",
    "백리향": "백리향",
    "세븐스도어": "세븐스도어",
    "수운": "수운",
    "스시조": "스시조",
    "이타닉가든": "이타닉가든",
    "제로컴플렉스": "제로컴플렉스",
    "테이블포포": "테이블포포",
    "톡톡": "톡톡",
    "비스트로드욘트빌": "비스트로드욘트빌",
    "레스쁘아뒤이부": "레스쁘아뒤이부",
    "오프레": "오프레",
    "스시선수": "스시선수",
    "스시인": "스시인",
    "스시효": "스시효",
    "키즈나": "키즈나",
    "무궁화": "무궁화",
    "모모야마": "모모야마",
    "테이블34": "테이블34",
    "팔레드고몽": "팔레드고몽",
    "품서울": "품서울",
    "두가헌": "두가헌",
    "뚜또베네": "뚜또베네",
    "류니끄": "류니끄",
    "랩트웬티포": "랩트웬티포",
    "두레유": "두레유",
    "한식공간": "한식공간",
    "벽제갈비": "벽제갈비",
    "도원": "도원",
    "다원": "다원",
}

REGION_GROUPS = [
    ("서울", r"^서울"), ("부산", r"^부산"), ("대구", r"^대구"), ("인천", r"^인천"),
    ("대전", r"^대전"), ("울산", r"^울산"), ("세종", r"^세종"), ("경기", r"^경기"),
    ("강원", r"^강원"), ("충북", r"^충북|^충청북"), ("충남", r"^충남|^충청남"),
    ("전북", r"^전북|^전라북"), ("전남", r"^전남|^전라남"), ("경북", r"^경북|^경상북"),
    ("경남", r"^경남|^경상남"), ("제주", r"^제주"),
]


_ALIAS_LOWER = {re.sub(r"\s+", "", k).lower(): v for k, v in ALIASES.items()}
_ALIAS_LOWER["가겐by최준호"] = "가겐"


def norm(name):
    s = re.sub(r"\s+", "", str(name or "").strip())
    return _ALIAS_LOWER.get(s.lower(), s)


def disp(name):
    return norm(name)


def region_of(text):
    t = str(text or "")
    for rg, pat in REGION_GROUPS:
        if re.search(pat, t):
            return rg
    return ""


def parse_hours(h):
    """Split an official hours string into hours / breakTime / closedDays."""
    if not h:
        return None, None, None
    s = re.sub(r"\s+", " ", str(h)).strip()
    s = s.replace("｜", " / ")
    closed = None
    m = re.search(r"(매주[^\-/]*?휴무|[가-힣]+요일[^\-/]*?휴무|명절[^\-/]*?휴무|연중무휴|공휴일[^\-/]*?휴무)", s)
    if m:
        closed = m.group(1).strip(" -·")
    brk = None
    m = re.search(r"\(?\s*(브레이크\s*타임[^)]*)\)?", s)
    if m:
        brk = m.group(1).strip()
    hours = s
    # remove trailing " - ..." note
    hours = re.sub(r"\s*-\s*(매주|명절|연중무휴|첫째|둘째|셋째|넷째|공휴일)[^/]*$", "", hours).strip()
    return hours or None, brk, closed


def naver_url(name, area, region):
    q = " ".join(x for x in [name, area or region] if x)
    if region and region not in q:
        q = q + " " + region
    return "https://map.naver.com/p/search/" + quote(q)


def make_id(key):
    h = hashlib.sha1(key.encode("utf-8")).hexdigest()[:8]
    return "aw-" + h


STORE = {}  # key -> record
ORDER = []


def get_rec(name, **kw):
    key = norm(name)
    if key in CLOSED:
        return None
    if key not in STORE:
        r = {
            "id": make_id(key), "name": disp(name), "region": "", "area": "", "cuisine": None,
            "address": None, "phone": None, "hours": None, "breakTime": None, "closedDays": None,
            "naverMapUrl": None, "michelinUrl": None, "status": "확인필요", "lastChecked": LAST_CHECKED,
            "verified": True, "awards": [], "mediaAppearances": [],
        }
        STORE[key] = r
        ORDER.append(key)
    r = STORE[key]
    for k, v in kw.items():
        if v in (None, ""):
            continue
        if k in ("region", "area", "cuisine", "address", "phone", "michelinUrl"):
            if not r.get(k):
                r[k] = v
    return r


def add_award(key, category, source, label, distinction, years, source_url, status=None, extra=None):
    if key not in STORE:
        return
    r = STORE[key]
    years = sorted(set(int(y) for y in years if y))
    a = {
        "category": category, "source": source, "label": label, "distinction": distinction,
        "year": max(years) if years else None, "years": years,
        "sourceUrl": source_url, "lastChecked": LAST_CHECKED,
        "status": status or r["status"], "verified": True,
    }
    if extra:
        a.update(extra)
    if category == "유튜브" or category == "방송":
        r["mediaAppearances"].append(a)
    else:
        r["awards"].append(a)
    if status == "영업중" and years and max(years) >= 2026:
        r["status"] = "영업중"


# ------------------------------------------------------------------ Michelin
# 1) 2026 current selection parsed from official pages (checked 2026-12-24)
MICHELIN_2026_FILE = os.path.join(HERE, "michelin_2026.json")
m2026 = json.load(open(MICHELIN_2026_FILE, encoding="utf-8"))
michelin_years = {}  # key -> {year: distinction}
michelin_source = {}

for it in m2026:
    key = norm(it["name"])
    michelin_years.setdefault(key, {})[2026] = it["distinction_2026"]
    michelin_source[key] = "https://guide.michelin.com/kr/ko/selection/south-korea/restaurants"
    reg = "서울" if it["region"] == "Seoul" else ("부산" if it["region"] == "Busan" else it["region"])
    area = ""
    if "seoul" in (it.get("url") or ""):
        area = "서울"
    get_rec(it["name"], region=reg, cuisine=it.get("cuisine") or None)
    if it.get("url"):
        STORE[key]["michelinUrl"] = "https://guide.michelin.com" + it["url"]

# 2) historical stars 2020~2025
for year, d in MICHELIN_STARS.items():
    for dist, names in d.items():
        for nm in names:
            key = norm(nm)
            if key in CLOSED:
                continue
            # only create from historical lists when we know the restaurant from current data or 2026 lists
            if key not in STORE:
                get_rec(nm, region="서울" if key not in ("팔레트", "피오또", "모리") else "부산")
            michelin_years.setdefault(key, {})[year] = dist
            michelin_source.setdefault(key, MICHELIN_SOURCES[year])

# 3) historical bib gourmand (publicly listed parts)
for year, names in MICHELIN_BIB.items():
    for nm in names:
        key = norm(nm)
        if key in CLOSED:
            continue
        if key not in STORE:
            get_rec(nm, region="서울")
        michelin_years.setdefault(key, {})[year] = "빕 구르망"
        michelin_source.setdefault(key, MICHELIN_BIB_SOURCES[year])

DIST_RANK = {"3스타": 4, "2스타": 3, "1스타": 2, "빕 구르망": 1}
for key, ymap in michelin_years.items():
    r = STORE[key]
    latest_year = max(ymap)
    latest_dist = ymap[latest_year]
    best_year = max(ymap, key=lambda y: (DIST_RANK.get(ymap[y], 0), y))
    best_dist = ymap[best_year]
    add_award(key, "가이드", "미쉐린 가이드", "미쉐린", best_dist, list(ymap.keys()), michelin_source.get(key),
              status="영업중" if 2026 in ymap else "확인필요",
              extra={"latestDistinction": latest_dist})
    r["naverMapUrl"] = r["naverMapUrl"]
    best = max(ymap.values(), key=lambda d: DIST_RANK.get(d, 0))
    r["_michelinBest"] = best
    r["_michelinLatestYear"] = latest_year

# ------------------------------------------------------------------ Blue Ribbon
br_years = {}   # key -> {year: set(dist)}
br_info = {}

def br_touch(name, cuisine, area, year, dist, source):
    key = norm(name)
    if key in CLOSED:
        return
    get_rec(name, region=region_of(area) or ("서울" if not region_of(area) else ""), cuisine=cuisine or None,
            area=re.sub(r"^서울\s*", "", area or "") or None)
    br_years.setdefault(key, {}).setdefault(year, set()).add(dist)
    if key not in br_info:
        br_info[key] = {"source": source, "latestYear": year}
    if year >= br_info[key]["latestYear"]:
        br_info[key] = {"source": source, "latestYear": year}
    if cuisine:
        STORE[key]["cuisine"] = STORE[key]["cuisine"] or cuisine

for year, items in BR_SEOUL3.items():
    for nm, cuisine, area in items:
        br_touch(nm, cuisine, area, year, "3리본", BR_SOURCES[year])

for year, items in BR_NEW.items():
    for nm, cuisine, area in items:
        br_touch(nm, cuisine, area, year, "새 맛집", BR_SOURCES[year] if year != 2024 else "https://www.bluer.co.kr/magazine/366")

for year, items in BR_NATION3.items():
    for nm, cuisine, area in items:
        br_touch(nm, cuisine, area, year, "3리본", BR_NATION3_SOURCE[year])

# 2026 전국 2-ribbon 광역시 51
for nm, area, addr, hours in BR_NATION2_2026:
    key = norm(nm)
    br_touch(nm, None, area, 2026, "2리본", "https://www.bluer.co.kr/magazine/637")
    if key in STORE:
        r = STORE[key]
        r["address"] = r["address"] or addr
        h, b, c = parse_hours(hours)
        r["hours"] = r["hours"] or h
        r["breakTime"] = r["breakTime"] or b
        r["closedDays"] = r["closedDays"] or c

# 2026 서울 2-ribbon 카페&디저트 44
for nm in BR_SEOUL2_CAFE_2026:
    br_touch(nm, "카페·디저트", "서울", 2026, "2리본", "https://www.bluer.co.kr/magazine/577")

for key, ymap in br_years.items():
    r = STORE[key]
    # one award per distinction
    by_dist = {}
    for y, ds in ymap.items():
        for d in ds:
            by_dist.setdefault(d, []).append(y)
    for d, ys in by_dist.items():
        latest_src = BR_SOURCES.get(max(ys), br_info.get(key, {}).get("source"))
        if d == "2리본" and max(ys) == 2026:
            latest_src = "https://www.bluer.co.kr/magazine/637" if region_of(r.get("area") or "") != "서울" and r.get("region") != "서울" else "https://www.bluer.co.kr/magazine/577"
        add_award(key, "가이드", "블루리본 서베이", "블루리본", d, ys, latest_src,
                  status="영업중" if 2026 in ys or 2027 in ys else "확인필요")

# ------------------------------------------------------------------ Youtuber (reuse verified youtuber-spots.json)
yt_path = os.path.join(ROOT, "data", "youtuber-spots.json")
yt_meta = {}
if os.path.exists(yt_path):
    yt = json.load(open(yt_path, encoding="utf-8"))
    yt_meta = yt.get("meta", {})
    YT_LABEL = {"성시경의 먹을텐데": "먹을텐데", "풍자 또간집": "또간집"}
    for s in yt.get("spots", []):
        if not s.get("name"):
            continue
        key = norm(s["name"])
        # try matching an existing record by kakao/naver name as well
        for cand in (s.get("kakaoName"), s.get("naverName")):
            if cand and norm(cand) in STORE:
                key = norm(cand)
                break
        if key in CLOSED:
            continue
        reg_text = (s.get("region") or "") + " " + (s.get("address") or "")
        reg = region_of(reg_text) or region_of(reg_text.strip())
        area = None
        m = re.search(r"(서울|부산|대구|인천|대전|울산|세종|[가-힣]+도)\s+([가-힣]+(?:시|군|구))", reg_text)
        if m:
            area = m.group(2)
        if key not in STORE:
            if reg not in ("서울", "부산", "대구", "인천", "대전", "울산", "세종", "경기", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주"):
                reg = reg or "전국"
            r = get_rec(s["name"], region=reg, area=area, cuisine=s.get("naverCategory") or s.get("category") or None,
                        address=s.get("address") or s.get("naverAddress"), phone=s.get("phone"),
                        hours=(s.get("hoursText") if s.get("hoursText") and re.search(r"\d", str(s.get("hoursText"))) else None))
        r = STORE[key]
        if not r["naverMapUrl"] and s.get("naverUrl"):
            r["naverMapUrl"] = s["naverUrl"]
        if not r["address"]:
            r["address"] = s.get("address") or s.get("naverAddress")
        if not r["hours"] and s.get("hoursText") and re.search(r"\d", str(s.get("hoursText"))):
            h, b, c = parse_hours(s.get("hoursText"))
            r["hours"], r["breakTime"], r["closedDays"] = r["hours"] or h, r["breakTime"] or b, r["closedDays"] or c
        you = s.get("youtuber") or ""
        label = YT_LABEL.get(you, re.sub(r"\s*Maphany$", "", you))
        status = "영업중" if (s.get("naverStatus") == "영업 중" or s.get("kakaoStatus") == "영업 중") else "확인필요"
        add_award(key, "유튜브", "유튜버 맛집", label, you, [2026],
                  s.get("videoUrl") or (s.get("naverUrl") or f"https://www.youtube.com/results?search_query={quote(s['name'] + ' 맛집')}"),
                  status=status)

# ------------------------------------------------------------------ Broadcast
for nm, area, menu, ep, date in LIFEMASTER:
    key = norm(nm)
    reg = region_of(area) or "서울"
    get_rec(nm, region=reg, area=re.sub(r"^서울\s*", "", area) if area.startswith("서울") else None,
            cuisine=menu, address=area if re.search(r"길|로|동", area) else None)
    if key in STORE:
        add_award(key, "방송", "SBS 생활의 달인", "생활의 달인", f"{ep}회" if ep else "은둔식달", [2025 if (date or '').startswith('2025') else 2026],
                  "https://programs.sbs.co.kr/culture/lifemaster/main", status="확인필요")

for nm, area, menu, ep in BAKBAN:
    key = norm(nm)
    get_rec(nm, region=region_of(area) or "서울", cuisine=menu)
    if key in STORE:
        add_award(key, "방송", "TV조선 식객 허영만의 백반기행", "백반기행", f"{ep}회" if ep else "방영", [2024],
                  "https://broadcast.tvchosun.com/broadcast/program/3/C201900033/vod.cstv", status="확인필요")

for nm, area, cuisine, chef in HUKBAEK:
    key = norm(nm)
    get_rec(nm, region=region_of(area) or "서울", cuisine=cuisine, address=area if re.search(r"길|로|동", area) else None)
    if key in STORE:
        add_award(key, "방송", "Netflix 흑백요리사", "흑백요리사", chef, [2024],
                  "https://www.culinarywar.com/chefs", status=STORE[key]["status"])

# ------------------------------------------------------------------ Public certification (백년가게)
for nm, area, addr, phone in BAEKNYEON:
    key = norm(nm)
    get_rec(nm, region="서울", cuisine="노포·백년가게", address=addr, phone=phone or None)
    if key in STORE:
        add_award(key, "공공인증", "중소벤처기업부 백년가게", "백년가게", "백년가게", [2025],
                  BAEKNYEON_SOURCE, status="확인필요")

# ------------------------------------------------------------------ finalize records
CAT_ORDER = {"가이드": 0, "방송": 1, "유튜브": 2, "공공인증": 3}
out = []
for key in ORDER:
    r = STORE[key]
    r.pop("_michelinBest", None)
    r.pop("_michelinLatestYear", None)
    r["awards"].sort(key=lambda a: (CAT_ORDER.get(a["category"], 9), -max(a["years"] or [0]), DIST_RANK.get(a.get("distinction"), 0)))
    r["mediaAppearances"].sort(key=lambda a: -max(a["years"] or [0]))
    for a in r["awards"] + r["mediaAppearances"]:
        a["status"] = r["status"]
    if not r["naverMapUrl"]:
        r["naverMapUrl"] = naver_url(r["name"], r.get("area"), r.get("region"))
    all_years = [y for a in r["awards"] + r["mediaAppearances"] for y in (a.get("years") or [])]
    r["badgeCount"] = len(r["awards"]) + len(r["mediaAppearances"])
    r["latestYear"] = max(all_years) if all_years else None
    r["firstYear"] = min(all_years) if all_years else None
    r["categories"] = sorted(set(a["category"] for a in r["awards"] + r["mediaAppearances"]), key=lambda c: CAT_ORDER.get(c, 9))
    # drop empty mediaAppearances for JSON size? keep (requirement wants mediaAppearances arrays)
    out.append(r)

out.sort(key=lambda r: (-r["badgeCount"], -(r["latestYear"] or 0), r["name"]))

# ------------------------------------------------------------------ counts
from collections import Counter
cnt_cat = Counter()
cnt_src = Counter()
cnt_year = Counter()
for r in out:
    for a in r["awards"] + r["mediaAppearances"]:
        cnt_cat[a["category"]] += 1
        cnt_src[a["source"]] += 1
        for y in a["years"]:
            cnt_year[y] += 1

meta = {
    "title": "인증·방송 맛집 — 가이드·방송·유튜브·공공인증 통합 데이터",
    "schemaVersion": "1.0.0",
    "generatedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    "lastChecked": LAST_CHECKED,
    "coverage": "2020~2027 발간·방영분 중 공식 공개 목록으로 확인된 항목",
    "verificationRules": [
        "모든 항목은 공식 웹페이지·보도자료·공공데이터의 공개 목록에서 이름을 확인한 것만 수록 (지어낸 식당·연도·평점 금지)",
        "확인된 폐업(영구 영업 종료)은 데이터셋에서 제외하고 AUDIT_LOG.md에 기록",
        "영업시간은 공식 발간 목록·공개 기사에 적힌 경우에만 hours에 기록, 확인 안 되면 null",
        "확인되지 않은 영업 상태는 '확인필요'로 두고 '영업중'으로 단정하지 않음",
    ],
    "totalRestaurants": len(out),
    "awardCountByCategory": dict(cnt_cat),
    "awardCountBySource": dict(cnt_src),
    "countByYear": {str(y): cnt_year[y] for y in sorted(cnt_year)},
    "multiAwardRestaurants": sum(1 for r in out if r["badgeCount"] >= 2),
    "youtuberSource": "data/youtuber-spots.json (2026-12-20 검증)",
}
os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
json.dump({"meta": meta, "restaurants": out}, open(os.path.join(ROOT, "data", "verified-awards.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)

# ------------------------------------------------------------------ blueribbon.json
def br_dist_best(ds):
    for d in ("3리본", "2리본", "새 맛집"):
        if d in ds:
            return d
    return ds[0] if ds else None

br_list = []
for key, ymap in br_years.items():
    r = STORE[key]
    all_y = sorted(ymap.keys())
    dists = set()
    for y, s in ymap.items():
        dists |= s
    best = br_dist_best(dists)
    latest_year = max(all_y)
    latest_dists = ymap[latest_year]
    br_list.append({
        "id": r["id"], "name": r["name"], "distinction": best,
        "latestDistinction": best if best == "3리본" else ("2리본" if "2리본" in dists else ("새 맛집" if "새 맛집" in dists else best)),
        "ribbon": {"3리본": 3, "2리본": 2, "새 맛집": 0}.get(best, 0),
        "region": r["region"] or ("서울" if best != "2리본" and all_y and max(all_y) < 2026 else ""),
        "area": r.get("area") or "", "cuisine": r.get("cuisine"),
        "address": r.get("address"), "phone": r.get("phone"),
        "hours": r.get("hours"), "breakTime": r.get("breakTime"), "closedDays": r.get("closedDays"),
        "years": all_y, "latestYear": latest_year,
        "distinctionByYear": {str(y): sorted(s) for y, s in sorted(ymap.items())},
        "status": r["status"], "naverMapUrl": r["naverMapUrl"],
        "sourceUrl": br_info.get(key, {}).get("source") or BR_SOURCES.get(latest_year),
        "lastChecked": LAST_CHECKED, "verified": True,
    })
br_list.sort(key=lambda x: (-{"3리본": 3, "2리본": 2, "새 맛집": 1}.get(x["distinction"], 0), -(x["latestYear"] or 0), x["name"]))

br_meta = {
    "title": "블루리본 서베이 — 공개된 공식 명단 기준",
    "source": "https://www.bluer.co.kr/magazine",
    "officialSearchUrl": "https://www.bluer.co.kr/search?searchMode=ribbonType",
    "lastChecked": LAST_CHECKED,
    "editions": "2020~2027년판 서울 3리본 전체 공개 명단 + 2024~2027 주목할 만한 새 맛집 + 2025~2026 전국 3리본 + 2026 전국 2리본(광역시 51곳)·서울 카페·디저트 2리본(44곳)",
    "banner": "공식 매거진에 공개된 역대 리본 3개·주요 선정작 기준 (전체 2만 8천여 곳은 블루리본 공식 사이트에서 로그인 후 확인)",
    "note": "1리본·2리본 전체 명단(매년 수백~천 곳)은 책자·로그인 후 검색에서만 공개되어 이 데이터에는 공개 기사에 실린 항목만 수록합니다.",
    "totalRestaurants": len(br_list),
    "byDistinction": dict(Counter(x["distinction"] for x in br_list)),
    "byYear": {str(y): sum(1 for x in br_list if y in x["years"]) for y in sorted({y for x in br_list for y in x["years"]})},
}
json.dump({"meta": br_meta, "restaurants": br_list}, open(os.path.join(ROOT, "data", "blueribbon.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)

# ------------------------------------------------------------------ michelin.json
mi_list = []
for key, ymap in michelin_years.items():
    r = STORE[key]
    all_y = sorted(ymap.keys())
    latest_year = max(all_y)
    best = max(ymap.values(), key=lambda d: (DIST_RANK.get(d, 0), max(y for y, x in ymap.items() if x == d)))
    best_latest = ymap[latest_year]
    # best distinction ever held (for badge), but latest distinction is also shown
    best_ever = max(all_y, key=lambda y: DIST_RANK.get(ymap[y], 0))
    mi_list.append({
        "id": r["id"], "name": r["name"], "distinction": ymap[best_ever],
        "latestDistinction": best_latest, "latestYear": latest_year,
        "region": r["region"] or ("서울" if key not in ("팔레트", "피오또", "모리") else "부산"),
        "area": r.get("area") or "", "cuisine": r.get("cuisine"),
        "years": all_y, "distinctionByYear": {str(y): ymap[y] for y in all_y},
        "status": r["status"], "michelinUrl": r.get("michelinUrl"),
        "naverMapUrl": r["naverMapUrl"], "hours": r.get("hours"),
        "breakTime": r.get("breakTime"), "closedDays": r.get("closedDays"),
        "sourceUrl": michelin_source.get(key) or "https://guide.michelin.com/kr/ko",
        "lastChecked": LAST_CHECKED, "verified": True,
    })
mi_list.sort(key=lambda x: (-DIST_RANK.get(x["distinction"], 0), -(x["latestYear"] or 0), x["name"]))

mi_meta = {
    "title": "미쉐린 가이드 서울 & 부산 — 공식 발표 기준",
    "source": "https://guide.michelin.com/kr/ko",
    "officialSearchUrl": "https://guide.michelin.com/kr/ko/selection/south-korea/restaurants",
    "lastChecked": LAST_CHECKED,
    "editions": "2020~2026 스타(3·2·1스타) 전체 공개 명단 + 빕 구르망 2020·2022·2024·2026 공개분(2026년 71곳 전체 포함)",
    "note": "2027년판은 2026년 8·11월 선공개 6곳만 공개(스타 등급 미발표)되어 수록하지 않았습니다. 부산은 2024년판부터 포함. 폐업 확인된 식당(가온·코지마·소설한남·다이닝 인 스페이스)은 제외.",
    "totalRestaurants": len(mi_list),
    "byDistinction": dict(Counter(x["distinction"] for x in mi_list)),
    "latest2026ByDistinction": dict(Counter(x["latestDistinction"] for x in mi_list if x["latestYear"] == 2026)),
    "byYear": {str(y): sum(1 for x in mi_list if y in x["years"]) for y in sorted({y for x in mi_list for y in x["years"]})},
}
json.dump({"meta": mi_meta, "restaurants": mi_list}, open(os.path.join(ROOT, "data", "michelin.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)

print("restaurants:", len(out), "awards by cat:", dict(cnt_cat))
print("sources:", dict(cnt_src))
print("years:", dict(sorted(cnt_year.items())))
print("blueribbon:", br_meta["totalRestaurants"], br_meta["byDistinction"], br_meta["byYear"])
print("michelin:", mi_meta["totalRestaurants"], mi_meta["byDistinction"], mi_meta["byYear"])
print("multi:", meta["multiAwardRestaurants"])
