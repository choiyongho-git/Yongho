#!/usr/bin/env python3
"""네이버 지도(모바일 검색 SSR + PC맵 플레이스 상세) 조회/캐시 유틸."""
import subprocess, urllib.parse, re, json, html, os, time, hashlib, threading
_RL_LOCK = threading.Lock()
_RL_LAST = [0.0]
MIN_INTERVAL = float(os.environ.get("NAVER_MIN_INTERVAL", "1.6"))

UA_M = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"
UA_P = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
CACHE_DIR = "/workspace/_scratch/yt2/naver_cache"
os.makedirs(CACHE_DIR, exist_ok=True)

def _cpath(kind, key):
    h = hashlib.md5(key.encode("utf-8")).hexdigest()
    return os.path.join(CACHE_DIR, f"{kind}_{h}.json")

def _curl(url, ua, referer=None, timeout=12):
    with _RL_LOCK:
        now = time.time()
        wait = MIN_INTERVAL - (now - _RL_LAST[0])
        if wait > 0:
            time.sleep(wait)
        _RL_LAST[0] = time.time()
    cmd = ["curl", "-s", "-L", "-m", str(timeout), "-A", ua,
           "-H", "Accept-Language: ko-KR,ko;q=0.9", "-H", "Accept: text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8"]
    if referer:
        cmd += ["-H", "Referer: " + referer]
    cmd.append(url)
    p = subprocess.run(cmd, capture_output=True, text=True)
    return p.stdout

def norm(s):
    return re.sub(r"[\s,]+", "", (s or "")).lower()

def search_items(query, refresh=False):
    """모바일 네이버지도 검색 SSR JSON에서 items 추출."""
    cp = _cpath("search", query)
    if os.path.exists(cp) and not refresh:
        try:
            return json.load(open(cp, encoding="utf-8"))
        except Exception:
            pass
    url = "https://m.map.naver.com/search?query=" + urllib.parse.quote(query) + "&sm=hty&style=v5"
    h = _curl(url, UA_M, referer="https://m.map.naver.com/")
    items = []
    total = None
    objs = []
    for m in re.finditer(r'window\.__RQ_STREAMING_STATE__\.push\(', h):
        k = h.find('{', m.end())
        try:
            o, _ = json.JSONDecoder().raw_decode(h[k:])
            objs.append(o)
        except Exception:
            continue
    for obj in objs:
        def walk(o):
            nonlocal total
            if isinstance(o, dict):
                if "items" in o and isinstance(o["items"], list):
                    for it in o["items"]:
                        if isinstance(it, dict) and it.get("id") and it.get("name"):
                            items.append({
                                "id": str(it.get("id")), "name": it.get("name"), "category": it.get("category"),
                                "address": it.get("address") or "", "roadAddress": it.get("roadAddress") or "",
                                "tel": it.get("tel") or "", "lat": it.get("latitude"), "lng": it.get("longitude"),
                            })
                if "totalCount" in o and isinstance(o["totalCount"], int):
                    total = o["totalCount"]
                for v in o.values():
                    walk(v)
            elif isinstance(o, list):
                for v in o:
                    walk(v)
        walk(obj)
    # dedupe by id
    seen = set(); ded = []
    for it in items:
        if it["id"] in seen: continue
        seen.add(it["id"]); ded.append(it)
    out = {"query": query, "total": total if total is not None else len(ded), "items": ded,
           "closedHints": bool(re.search(r"폐업|영업\s*종료", re.sub(r"<[^>]+>", " ", h)))}
    # 빈 응답/차단 페이지(스트리밍 상태 없음)는 캐시하지 않는다
    if len(h) >= 5000 and "__RQ_STREAMING_STATE__" in h:
        json.dump(out, open(cp, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return out

def detail(place_id, refresh=False):
    """네이버 플레이스 상세(__APOLLO_STATE__)에서 별점·리뷰·상태 추출."""
    cp = _cpath("detail", str(place_id))
    if os.path.exists(cp) and not refresh:
        try:
            return json.load(open(cp, encoding="utf-8"))
        except Exception:
            pass
    url = f"https://m.place.naver.com/place/{place_id}/home?locale=ko"
    h = _curl(url, UA_M, referer="https://m.map.naver.com/")
    res = {"id": str(place_id), "ok": False}
    m = re.search(r"window\.__APOLLO_STATE__\s*=\s*", h)
    if m:
        k = h.find("{", m.end())
        try:
            obj, _ = json.JSONDecoder().raw_decode(h[k:])
        except Exception:
            obj = None
        if obj:
            base = None
            for kk, v in obj.items():
                if isinstance(v, dict) and str(v.get("id")) == str(place_id) and ("visitorReviewsTotal" in v or "roadAddress" in v):
                    base = v; break
            if base is None:
                for kk, v in obj.items():
                    if kk.startswith("PlaceDetailBase"):
                        base = v; break
            if base:
                status = None
                def find_status(o):
                    nonlocal status
                    if status is not None: return
                    if isinstance(o, dict):
                        if o.get("__typename") == "BusinessStatusDescription":
                            status = {"status": o.get("status"), "desc": o.get("description")}
                            return
                        for v in o.values(): find_status(v)
                    elif isinstance(o, list):
                        for v in o: find_status(v)
                find_status(obj)
                vrs = None
                for kk, v in obj.items():
                    if isinstance(v, dict) and v.get("__typename") == "VisitorReviewStats":
                        vrs = {"avgRating": v.get("avgRating"), "totalCount": v.get("totalCount")}; break
                res.update({
                    "ok": True, "name": base.get("name"), "category": base.get("category"),
                    "roadAddress": base.get("roadAddress"), "address": base.get("address"),
                    "phone": base.get("phone") or base.get("virtualPhone"),
                    "visitorReviewsTotal": base.get("visitorReviewsTotal"),
                    "visitorReviewsScore": base.get("visitorReviewsScore"),
                    "cafeBlogReviewsTotal": base.get("cafeBlogReviewsTotal"),
                    "visitorReviewStats": vrs,
                    "businessStatus": status,
                    "coord": base.get("coordinate"),
                    "closedHint": bool(re.search(r"폐업", re.sub(r"<[^>]+>", " ", h))),
                })
    if not res["ok"]:
        res["http_len"] = len(h)
        res["transient"] = len(h) < 20000  # 429/차단 페이지는 캐시하지 않음
        res["closedHint"] = bool(re.search(r"폐업|등록되지 않은|삭제된 장소", re.sub(r"<[^>]+>", " ", h)))
        if res["transient"]:
            return res
    json.dump(res, open(cp, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return res

def match(items, name, addr_hint="", region=""):
    """이름+주소 토큰으로 최적 매칭."""
    nn = norm(name)
    addr_all = (addr_hint or "") + " " + (region or "")
    parts = [p for p in re.split(r"\s+", addr_all) if p]
    # 주소 핵심 토큰: 도로명/지번 + 숫자 + 구/군/동
    strong = [norm(p) for p in parts if re.search(r"(로|길|대로|읍|면|동|가|리|구|시|군)$", p) or re.search(r"\d", p)]
    best = None
    for it in items:
        iname = norm(it.get("name"))
        if not iname: continue
        exact = (iname == nn)
        if not (exact or (len(nn) >= 2 and (nn in iname or iname in nn))):
            continue
        ia = norm((it.get("roadAddress") or "") + " " + (it.get("address") or ""))
        sc = 0
        if exact: sc += 3
        for t in strong:
            if t and t in ia: sc += 1.5
        if it.get("category"): sc += 0.2
        if best is None or sc > best[0]:
            best = (sc, it, exact)
    return best

if __name__ == "__main__":
    import sys
    for q in sys.argv[1:]:
        r = search_items(q)
        print(q, "total", r["total"], [ (i["id"], i["name"], i["roadAddress"] or i["address"]) for i in r["items"][:5]])

import math
def haversine(lat1, lng1, lat2, lng2):
    try:
        R = 6371000.0
        p1, p2 = math.radians(float(lat1)), math.radians(float(lat2))
        dphi = math.radians(float(lat2) - float(lat1))
        dl = math.radians(float(lng2) - float(lng1))
        a = math.sin(dphi/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
        return 2*R*math.asin(math.sqrt(a))
    except Exception:
        return None

def _addr_tokens(addr):
    return [norm(t) for t in re.split(r"\s+", (addr or "")) if t and (re.search(r"(로|길|대로|읍|면|동|가|리|구|시|군)$", t) or re.search(r"\d", t))]

BRANCH_RE = re.compile(r"(\d+시|본점|직영점|지점|호점|점|지점|영업점|지사|\d+호|\d+차|\d+|\s|\(.*?\)|\[.*?\])")
BAD_NAVER_CAT = re.compile(r"주차장|공원|교회|성당|자전거|부동산|중개업|장소대여|음악 연습실|공인중개|화장실|버스|정류소|은행|ATM|약국|병원|편의점|마트|학교|주유|충전소|세탁|미용실|네일|학원|관리사무소|아파트|빌라|오피스텔|우체국|경찰|소방|도서관|수영장|체육시설|대여소|주차")
def _name_key(s):
    return BRANCH_RE.sub("", (s or "")).lower()

def name_accept(name, iname, region="", addr="", nvcat=""):
    """후보명과 네이버 상호가 같은 곳인지 판정. 반환: 3(정확)/2(포함·지점표기)/0.6(의미있는 부분일치)/None(거부)"""
    nn = norm(name); inm = norm(iname)
    if not inm or not nn: return None
    if BAD_NAVER_CAT.search(nvcat or "") and not BAD_NAVER_CAT.search(name or ""):
        return None
    if inm == nn: return 3.0
    if len(nn) >= 2 and (nn in inm or inm in nn): return 2.0
    k1, k2 = _name_key(name), _name_key(iname)
    if k1 and k2 and (k1 in k2 or k2 in k1): return 2.0
    # 공통 접두: 행정/역명 토큰(지역·주소에 들어있는 말)을 걷어내고 2글자 이상 남을 때만 인정
    cp = 0
    for a, b in zip(k1, k2):
        if a == b: cp += 1
        else: break
    if cp >= 2:
        pref = k1[:cp]
        reg_toks = set()
        for t in re.split(r"\s+", ((region or "") + " " + (addr or ""))):
            for part in re.split(r"(?<=동|역|구|시|군|읍|면|리|가)\b", t):
                part = norm(part)
                if len(part) >= 2: reg_toks.add(part)
        for t in sorted(reg_toks, key=len, reverse=True):
            pref = pref.replace(t, "")
        # 흔한 접두 지역어(예: '을지로','삼각지','남영동','신당동','중랑역')도 제거
        pref = re.sub(r"(을지로|삼각지|남영동|신당동|중랑역|회현역|용산구|중구|서울)", "", pref)
        if len(pref) >= 2:
            return 0.6
    return None

def _score_item(it, name, addr_hint, region, lat=None, lng=None):
    iname = it.get("name") or ""
    if not iname: return None
    base = name_accept(name, iname, region, addr_hint, it.get("category") or "")
    if base is None: return None
    exact = (norm(name) == norm(iname))
    sc = base
    ia = norm((it.get("roadAddress") or "") + " " + (it.get("address") or ""))
    addr_hits = 0
    for t in _addr_tokens((addr_hint or "") + " " + (region or "")):
        if t and t in ia: sc += 1.0; addr_hits += 1
    dist = None
    if lat is not None and lng is not None and it.get("lat") is not None and it.get("lng") is not None:
        dist = haversine(lat, lng, it.get("lat"), it.get("lng"))
        if dist is not None:
            if dist <= 120: sc += 4.0
            elif dist <= 350: sc += 2.0
            elif dist <= 1000: sc += 0.5
            else: sc -= 2.0
    if base < 2.0 and addr_hits == 0 and (dist is None or dist > 350):
        return None
    return (sc, it, exact, dist)

def find_place(name, addr_hint="", region="", lat=None, lng=None, min_score=3.0, alt_names=None, dong=""):
    """여러 검색어 변형(짧은 것 우선)으로 네이버 플레이스 매칭을 시도한다."""
    names = []
    for nm in [name] + list(alt_names or []):
        if not nm: continue
        if nm not in names: names.append(nm)
        key = _name_key(nm)
        if key and key != nm and len(key) >= 2 and key not in names: names.append(key)
    rtoks = [t for t in (region or "").split() if t]
    rshort = rtoks[-1] if rtoks else ""
    road = None
    m = re.search(r"(\S+(?:로|길|대로)\s*\d+(?:-\d+)?)", addr_hint or "")
    if m: road = m.group(1)
    variants = []
    for nm in names:
        first = re.sub(r"\(.*?\)", " ", nm).strip().split()[0] if re.sub(r"\(.*?\)", " ", nm).strip() else nm
        if rshort: variants.append(f"{nm} {rshort}")
        if dong and dong != rshort: variants.append(f"{nm} {dong}")
        if first and first != nm and rshort: variants.append(f"{first} {rshort}")
        variants.append(nm)
        if road: variants.append(f"{nm} {road}")
        if region: variants.append(f"{nm} {region}")
        if addr_hint: variants.append(f"{nm} {addr_hint}")
    if road:
        variants.append(road)
        if rshort: variants.append(f"{road} {rshort}")
    seen_q = set(); best = None; tried = []
    for q in variants:
        q = re.sub(r"\s+", " ", q).strip()
        if not q or q in seen_q: continue
        seen_q.add(q); tried.append(q)
        r = search_items(q)
        for it in r.get("items") or []:
            s = None
            for nm in names:
                sc = _score_item(it, nm, addr_hint, region, lat, lng)
                if sc and (s is None or sc[0] > s[0]): s = sc
            if s and (best is None or s[0] > best[0]):
                best = s
        if best and best[0] >= max(min_score + 2, 5.0):
            break
        if len(tried) >= 4:
            break
    if best is None or best[0] < min_score:
        return {"ok": False, "queries": tried, "bestScore": best[0] if best else None}
    it = best[1]
    det = detail(it["id"])
    return {"ok": True, "item": it, "score": best[0], "exact": best[2], "distanceM": best[3],
            "detail": det, "queries": tried}
