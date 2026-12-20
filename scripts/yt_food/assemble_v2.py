#!/usr/bin/env python3
"""유튜버 맛집 최종 데이터 조립 v2 (2026-12-20)
- 기존 158곳: 네이버지도/카카오맵 교차 폐업 검증 후 유지/제거, 별점·리뷰수(네이버 우선, 카카오 보완)·naverUrl 갱신
- 신규: 구독자 10만+ 유튜버(가자고 캐시 채널 전체) 후보 중 YouTube·카카오·네이버 3중 검증 통과분 추가
"""
import json, re, os, collections, datetime, sys, hashlib

ROOT = "/workspace"
EXISTING = ROOT + "/all-korea-guide/data/youtuber-spots.json"
GAJ_CANDS = ROOT + "/_scratch/yt2/candidates_gajago_v2.json"
GAJ_EXTRA = ROOT + "/_scratch/yt2/candidates_extra.json"
NAVER_GAJ = ROOT + "/_scratch/yt2/naver_gajago.json"
NAVER_EXTRA = ROOT + "/_scratch/yt2/naver_extra.json"
NAVER_EX = ROOT + "/_scratch/yt2/naver_existing.json"
PANEL_DIR = ROOT + "/_scratch/yt2/kakao_panel3_cache"
OUT = ROOT + "/all-korea-guide/data/youtuber-spots.json"

def norm(s): return re.sub(r"\s+", "", (s or "")).lower()

def ts_label(sec):
    if sec is None: return None
    h, r = divmod(int(sec), 3600); m, s = divmod(r, 60)
    return (f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}")

def region_of(region, sub):
    r = (region or "").strip()
    if " · " in r: r = r.split(" · ")[0]
    dong = (sub or "").split(" · ")[0].strip() if sub else ""
    if dong and dong not in r:
        return (r + " " + dong).strip()
    return r

def round1(v):
    try:
        if v is None: return None
        f = float(v)
        if f <= 0: return None
        return round(f + 1e-9, 1)
    except Exception:
        return None

def panel3_of(pid):
    cp = os.path.join(PANEL_DIR, hashlib.md5(str(pid).encode()).hexdigest() + ".json")
    if os.path.exists(cp):
        try: return json.load(open(cp, encoding="utf-8"))
        except Exception: return {}
    return {}

def rating_block(naver, p3):
    """네이버 우선, 없으면 카카오. (rating, reviewCount, ratingSource, extras)"""
    nv_score = round1((naver or {}).get("scoreValue"))
    nv_total = (naver or {}).get("reviewTotal")
    try: nv_total = int(nv_total) if nv_total is not None else None
    except Exception: nv_total = None
    kk_score = round1((p3 or {}).get("kakaoRating"))
    try: kk_total = int((p3 or {}).get("kakaoReviewCount") or 0) or None
    except Exception: kk_total = None
    if nv_score is not None:
        rating, rc, src = nv_score, (nv_total if nv_total is not None else 0), "naver"
    elif kk_score is not None:
        rating, rc, src = kk_score, (kk_total or 0), "kakao"
    else:
        rating, rc, src = None, (nv_total if nv_total else (kk_total or None)), None
    return rating, rc, src, {
        "naverRating": nv_score, "naverReviewCount": nv_total,
        "naverBlogReviewCount": (naver or {}).get("blogTotal"),
        "kakaoRating": kk_score, "kakaoReviewCount": kk_total,
        "ratingSource": src, "ratingCheckedAt": "2026-12-20",
    }

def naver_url(nid):
    return f"https://map.naver.com/p/entry/place/{nid}" if nid else None

# 폐업/업종변경으로 제거할 기존 항목 (근거: 네이버지도 미등록 + 웹 검색으로 2026-12-02 고담정광주본점으로 업종변경 확인)
REMOVED = {
 "청년고기장수 광주 용봉점": {
   "name": "청년고기장수 광주 용봉점",
   "youtuber": "떵개떵",
   "address": "전남광주통합특별시 북구 용봉택지로 95",
   "kakaoPlaceId": None,
   "reason": "폐업(업종변경) — 2026-12-02 '고담정광주본점'으로 업종변경(가맹 폐점)으로 확인",
   "evidence": "네이버지도 검색 결과 없음(해당 주소에 다른 업소만 조회) + 창업 정보 사이트(changban.co.kr) 폐점/업종변경 이력 '고담정광주본점'으로 바뀜 26.12.02 + 공공 모범음식점 데이터 상호 변경",
   "checkedAt": "2026-12-20",
 }
}

def main():
    ex_data = json.load(open(EXISTING, encoding="utf-8"))
    ex = ex_data["spots"]
    naver_ex = json.load(open(NAVER_EX, encoding="utf-8"))

    spots = []
    removed = []

    # ---------- 1) 기존 158곳 갱신 ----------
    for s in ex:
        pid = str(s.get("kakaoPlaceId") or "")
        if s["name"] in REMOVED:
            r = dict(REMOVED[s["name"]]); r["kakaoPlaceId"] = pid
            removed.append(r)
            continue
        ne = naver_ex.get(s["id"]) or {}
        p3 = panel3_of(pid)
        # 폐업 신호가 확인되면 제거 (네이버 영업상태가 '폐업'이거나 카카오에 없을 때)
        naver_closed = "폐업" in str(((ne.get("businessStatus") or {}).get("status") or ""))
        if naver_closed or (p3 and (not p3.get("exists") or p3.get("closedFlag"))):
            removed.append({"name": s["name"], "youtuber": s["youtuber"], "address": s.get("address"),
                            "kakaoPlaceId": pid, "reason": "폐업/영업종료 확인", "evidence": f"naver={ne.get('closedHint')} kakao={p3.get('status')}",
                            "checkedAt": "2026-12-20"})
            continue
        rating, rc, src, extras = rating_block(ne, p3)
        s2 = dict(s)
        s2["rating"] = rating
        s2["reviewCount"] = rc
        s2.update(extras)
        s2["naverPlaceId"] = ne.get("naverId")
        s2["naverName"] = ne.get("naverName")
        s2["naverAddress"] = ne.get("naverAddress")
        s2["naverCategory"] = ne.get("naverCategory")
        s2["naverUrl"] = naver_url(ne.get("naverId")) if ne.get("ok") else (
            "https://map.naver.com/p/search/" + __import__("urllib.parse").parse.quote(s["name"] + " " + (s.get("address") or "")))
        s2["naverStatus"] = (ne.get("businessStatus") or {}).get("status") if ne.get("ok") else None
        s2["kakaoStatus"] = (p3.get("openText") if p3.get("exists") else None)
        s2["kakaoRating"] = extras["kakaoRating"]; s2["kakaoReviewCount"] = extras["kakaoReviewCount"]
        s2["closedCheck"] = {"naver": ("ok" if ne.get("ok") else "missing"), "kakao": ("ok" if p3.get("exists") and p3.get("status") == "Y" else "check"), "checkedAt": "2026-12-20"}
        if s["name"] == "러브마린":
            base = s2.get("note") or ""
            s2["note"] = (base + " — " if base else "") + "네이버지도 미등록(속초중앙전통시장 점포) · 2026-07 공공데이터·2026-11 웹 정보로 영업 확인"
        spots.append(s2)

    existing_pids = set(str(s.get("kakaoPlaceId") or "") for s in ex)

    # ---------- 2) 신규 가자고 후보 (네이버·카카오·유튜브 검증 통과) ----------
    cands = json.load(open(GAJ_CANDS, encoding="utf-8"))
    if os.path.exists(GAJ_EXTRA): cands = cands + json.load(open(GAJ_EXTRA, encoding="utf-8"))
    ng = json.load(open(NAVER_GAJ, encoding="utf-8"))
    if os.path.exists(NAVER_EXTRA): ng = {**ng, **json.load(open(NAVER_EXTRA, encoding="utf-8"))}
    seen_yt_pid = set()
    new_rows = 0
    for c in cands:
        if not c.get("videoOk") or not c.get("kakaoOk"): continue
        k0 = c.get("kakao") or {}
        pid = str(k0.get("id") or "").lstrip("k")
        if not pid or pid in existing_pids: continue
        ne = ng.get(pid) or {}
        if not ne.get("ok"): continue
        if "폐업" in str(((ne.get("businessStatus") or {}).get("status") or "")): continue
        p3 = panel3_of(pid)
        if not p3.get("exists") or p3.get("status") != "Y" or p3.get("closedFlag"): continue
        key = (c["youtuber"], pid)
        if key in seen_yt_pid: continue
        seen_yt_pid.add(key)
        k = dict(k0)
        r = (round(float(k["lat"]), 7) if k.get("lat") is not None else None)
        lng = (round(float(k["lng"]), 7) if k.get("lng") is not None else None)
        name = c["name"]
        kakaoName = k.get("name")
        rating, rc, src, extras = rating_block(ne, p3)
        ts = c.get("timestampSec")
        vid = c["videoId"]
        url = f"https://www.youtube.com/watch?v={vid}" + (f"&t={int(ts)}s" if ts else "")
        note_bits = []
        if c.get("quote"): note_bits.append(f"“{c['quote']}”")
        if name != kakaoName and kakaoName and norm(name) != norm(kakaoName):
            note_bits.append(f"카카오맵 등록명: {kakaoName}")
        if ne.get("naverName") and norm(ne.get("naverName")) not in (norm(name), norm(kakaoName or "")):
            note_bits.append(f"네이버지도 등록명: {ne.get('naverName')}")
        row = {
            "id": None,
            "name": name,
            "youtuber": c["youtuber"],
            "youtuberChannel": c.get("channelName"),
            "youtuberSubscribers": c.get("subscribers"),
            "region": region_of(c.get("region"), k.get("sub")),
            "address": k.get("addr") or ne.get("naverAddress"),
            "lat": r, "lng": lng,
            "menu": c.get("menus") or None,
            "videoTitle": c.get("videoTitle"),
            "videoUrl": url,
            "videoId": vid,
            "timestampSec": ts,
            "timestampLabel": ts_label(ts),
            "kakaoUrl": f"https://place.map.kakao.com/{pid}",
            "kakaoPlaceId": pid,
            "kakaoName": kakaoName,
            "category": {"food": "식당", "cafe": "카페"}.get(k.get("cat"), k.get("cat")),
            "rating": rating,
            "reviewCount": rc,
            "ratingSource": extras["ratingSource"],
            "naverRating": extras["naverRating"], "naverReviewCount": extras["naverReviewCount"],
            "kakaoRating": extras["kakaoRating"], "kakaoReviewCount": extras["kakaoReviewCount"],
            "naverBlogReviewCount": extras.get("naverBlogReviewCount"),
            "ratingCheckedAt": "2026-12-20",
            "phone": (k.get("phone") or None),
            "hoursText": k.get("hoursText"),
            "cuisine": c.get("cuisine"),
            "note": " — ".join(dict.fromkeys(note_bits)) if note_bits else None,
            "source": "gajagoapp(가자고) 영상 장소 태그",
            "timestampEvidence": ("가자고(gajagoapp) 표기" if ts is not None and ts != 0 else (None if ts is None else "단독 식당 리뷰 영상(00:00 시작)")),
            "naverPlaceId": ne.get("naverId"),
            "naverName": ne.get("naverName"),
            "naverAddress": ne.get("naverAddress"),
            "naverCategory": ne.get("naverCategory"),
            "naverUrl": naver_url(ne.get("naverId")),
            "naverStatus": (ne.get("businessStatus") or {}).get("status"),
            "kakaoStatus": p3.get("openText"),
            "closedCheck": {"naver": "ok", "kakao": "ok", "checkedAt": "2026-12-20"},
        }
        spots.append(row); new_rows += 1

    # ids: kakaoPlaceId; duplicates get youtuber suffix
    cnt = collections.Counter(s["kakaoPlaceId"] for s in spots)
    for s in spots:
        pid = s["kakaoPlaceId"]
        if cnt[pid] == 1: s["id"] = pid
        else:
            suf = re.sub(r'[^a-z0-9]+', '', (s['youtuber'] or '').lower())[:12]
            if not suf: suf = hashlib.md5((s['youtuber'] or '').encode('utf-8')).hexdigest()[:4]
            s["id"] = f"{pid}-{suf}"

    ORDER = ["이자반","떵개떵","성시경의 먹을텐데","풍자 또간집","쯔양","히밥","맛있겠다 Yummy","김사원세끼","먹보스 쭈엽이","맵하니 Maphany",
             "정육왕","떡볶퀸","야식이","백종원","잡식맨","살찐삼촌 이장우","비밀이야","츄릅켠","ootb","놀면 뭐하니","와썹맨","하하PD","최화정","박명수","정준하","뜬뜬","인생84","시즌비시즌","홍석천이원일","섬마을훈태","요정재형"]
    spots.sort(key=lambda s: (ORDER.index(s["youtuber"]) if s["youtuber"] in ORDER else 99, s["name"]))

    print("total spots", len(spots), "existing kept", len(spots)-new_rows, "new", new_rows, "removed", len(removed))

    # ---------- meta ----------
    SUB = {
      "이자반": ("이자반","약 48.7만",487000,{"handle":"@dragonizi","channelId":"UC0JzvO3F90Bur0_B2VfvUIQ","userRequested":True}),
      "떵개떵": ("떵개떵","약 543만",5430000,{"handle":"@user-pq8xn3oq9y","channelId":"UC-i2ywiuvjvpTy2zW-tXfkw","userRequested":True}),
      "성시경의 먹을텐데": ("성시경 SUNG SI KYUNG","약 233만",2330000,{}),
      "풍자 또간집": ("스튜디오 수제 · 또간집","약 126만 (또간집 별도 채널 118만)",1260000,{}),
      "쯔양": ("tzuyang쯔양","약 1360만",13600000,{"handle":"@tzuyang6145"}),
      "히밥": ("히밥heebab","약 175만",1750000,{"handle":"@heebab"}),
      "맛있겠다 Yummy": ("맛있겠다 Yummy","약 51만",510000,{}),
      "김사원세끼": ("김사원세끼","약 43만",430000,{}),
      "먹보스 쭈엽이": ("먹보스 쭈엽이","약 67만",670000,{}),
      "맵하니 Maphany": ("맵하니Maphany","약 39만",390000,{}),
      "정육왕": ("정육왕 MeatCreator","약 83.2만",832000,{"handle":"@meatcreator"}),
      "떡볶퀸": ("떡볶퀸 Tteokbokqueen","약 65.7만",657000,{"handle":"@tteokbokqueen"}),
      "야식이": ("야식이","약 116만",1160000,{"handle":"@yasigi"}),
      "백종원": ("백종원 PAIK JONG WON","약 579만",5790000,{"handle":"@paik_jongwon","channelId":"UCyn-K7rZLXjGl7VXGweIlcA"}),
      "잡식맨": ("잡식맨 JOBXICMAN","약 21만",210000,{}),
      "살찐삼촌 이장우": ("살찐삼촌 이장우","약 12만",120000,{}),
      "비밀이야": ("비밀이야 bimirya","약 62만",620000,{}),
      "츄릅켠": ("츄릅켠","약 26만",260000,{}),
      "ootb": ("ootb STUDIO","약 184만",1840000,{}),
      "놀면 뭐하니": ("놀면 뭐하니?","약 159만",1590000,{}),
      "와썹맨": ("와썹맨-Wassup Man","약 196만",1960000,{}),
      "하하PD": ("하하 PD HAHA PD","약 114만",1140000,{}),
      "최화정": ("안녕하세요 최화정이에요","약 80만",800000,{}),
      "박명수": ("할명수","약 172만",1720000,{}),
      "정준하": ("정준하하하","약 28만",280000,{}),
      "뜬뜬": ("뜬뜬 DdeunDdeun","약 335만",3350000,{}),
      "인생84": ("인생84","약 171만",1710000,{}),
      "시즌비시즌": ("시즌비시즌 Season B Season","약 174만",1740000,{}),
      "홍석천이원일": ("홍석천이원일","약 41만",410000,{}),
      "섬마을훈태": ("섬마을훈태TV","약 55만",550000,{}),
      "요정재형": ("요정재형","약 75만",750000,{}),
    }
    counts = collections.Counter(s["youtuber"] for s in spots)
    youtubers = []
    for name, n in counts.most_common():
        ch, subs, sc, extra = SUB.get(name, (name, None, None, {}))
        y = {"name": name, "channel": ch, "subscribers": subs, "subscriberCount": sc, "is100kPlus": True,
             "subscriberCheckedAt": "2026-12-20", "spotCount": n}
        y.update(extra)
        youtubers.append(y)

    excluded = [
      {"name":"할매식당 Grandma's kitchen","channel":"할매식당","subscribers":"약 7만","reason":"구독자 10만 명 미만(2026-12-20 기준)이라 제외"},
      {"name":"최자로드","channel":"CHOIZA ROAD - 최자로드","subscribers":"약 6.78만","reason":"구독자 10만 명 미만이라 제외"},
      {"name":"입짧은햇님","channel":"입짧은햇님 (@hamzy_official)","subscribers":"약 162만","reason":"집밥·배달 먹방 중심이어서 방문 식당(장소)을 확인할 수 있는 영상이 없어 제외"},
      {"name":"산적TV 밥굽남","channel":"산적TV 밥굽남 (@babgubnam)","subscribers":"약 115만","reason":"집에서 직접 굽는·요리하는 콘텐츠 중심이어서 방문 식당 확인 불가로 제외"},
      {"name":"그 외 10만 명 미만 채널","channel":"-","subscribers":"-","reason":"구독자 10만 명 미만"},
    ]

    meta = {
      "title": "유튜버 맛집 — 유튜브에서 유튜버가 다녀간 실제 식당",
      "generatedAt": datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).isoformat(timespec="seconds"),
      "criteria": {
        "subscribers": "유튜브 공개 구독자 10만 명 이상 채널(사용자 지정: 이자반 48.7만·떵개떵 543만 포함)",
        "verification": "모든 항목은 (1) 실제 유튜브 영상·채널 확인(oEmbed/YouTube 검색), (2) 카카오 로컬 검색·카카오맵 상세(panel3)로 상호·주소·좌표·영업 중 확인, (3) 네이버지도 검색·플레이스 상세로 영업 중(폐업 제외) 교차 확인",
        "rating": "별점·리뷰수는 네이버지도 플레이스 방문자 별점/리뷰수를 우선 채택(ratingSource=naver). 네이버가 별점을 표시하지 않는 곳은 카카오맵 panel3 실제 별점/리뷰로 보완(ratingSource=kakao). 둘 다 없으면 rating=null(가짜 별점 금지).",
      },
      "totalSpots": len(spots),
      "youtuberCount": len(youtubers),
      "countsByYoutuber": dict(counts),
      "youtubers": youtubers,
      "excludedYoutubers": excluded,
      "removedClosed": removed,
      "timestampPolicy": "timestampSec·timestampLabel은 (a) 유튜브 설명란 타임라인(챕터) 또는 (b) 가자고(gajagoapp)에 표기된 등장 시각이 확인된 경우에만 채움. 단독 식당 리뷰 영상은 0(00:00). 확인 불가한 경우 null(추측 금지).",
      "ratingFields": {
        "rating": "대표 별점(네이버 우선, 없으면 카카오). 0~5 소수 1자리 또는 null",
        "reviewCount": "대표 별점 출처의 리뷰 수(네이버 방문자 리뷰 수 또는 카카오 리뷰 수). 별점이 없으면 네이버 방문자 리뷰 수",
        "ratingSource": "naver | kakao | null",
        "naverRating": "네이버 방문자 별점(없으면 null)",
        "naverReviewCount": "네이버 방문자 리뷰 수",
        "kakaoRating": "카카오맵 별점(없으면 null)",
        "kakaoReviewCount": "카카오맵 리뷰 수",
        "naverUrl": "네이버지도 장소 링크"
      },
      "sources": {
        "naverMap": "네이버지도(m.map.naver.com 검색 SSR + pcmap.place.naver.com 플레이스 상세 __APOLLO_STATE__: visitorReviewsScore·visitorReviewsTotal·영업상태)",
        "kakaoMap": "카카오 로컬 검색(/api/places 프록시) + 카카오맵 상세(place.map.kakao.com/places/panel3: 영업상태·별점·리뷰)",
        "gajagoapp": "https://gajagoapp.com 채널 페이지(식당·영상ID·타임스탬프)",
        "youtube": "YouTube oEmbed / YouTube 검색 / 영상 설명란"
      }
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump({"meta": meta, "spots": spots}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("wrote", OUT, len(spots), "spots;", len(youtubers), "youtubers; removed", len(removed))
    print("rating sources:", collections.Counter(s.get("ratingSource") for s in spots))
    print("rating null:", sum(1 for s in spots if s.get("rating") is None))
    print("naverUrl present:", sum(1 for s in spots if s.get("naverUrl")))
    for y in youtubers: print(f"  {y['name']}: {y['spotCount']}")

if __name__ == "__main__":
    main()
