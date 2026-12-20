#!/usr/bin/env python3
"""카카오맵 panel3(비로그인 공개 상세) 조회·캐시 — 상태/별점/리뷰/영업시간/폐업 신호."""
import subprocess, json, os, hashlib, re

UA_M = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"
CACHE_DIR = "/workspace/_scratch/yt2/kakao_panel3_cache"
os.makedirs(CACHE_DIR, exist_ok=True)

def _cp(pid):
    return os.path.join(CACHE_DIR, hashlib.md5(str(pid).encode()).hexdigest() + ".json")

def panel3(pid, refresh=False):
    cp = _cp(pid)
    if os.path.exists(cp) and not refresh:
        try:
            return json.load(open(cp, encoding="utf-8"))
        except Exception:
            pass
    url = "https://place.map.kakao.com/places/panel3/" + str(pid)
    p = subprocess.run(["curl", "-s", "-m", "25", "-A", UA_M, "-H", "Accept-Language: ko-KR,ko;q=0.9", url],
                       capture_output=True, text=True)
    res = {"id": str(pid), "exists": False, "http_len": len(p.stdout or "")}
    try:
        d = json.loads(p.stdout)
    except Exception:
        d = None
    if isinstance(d, dict):
        if d.get("code") == "NONE" or d.get("message"):
            res["message"] = d.get("message") or d.get("code")
            json.dump(res, open(cp, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
            return res
        summary = d.get("summary") or {}
        kmr = (d.get("kakaomap_review") or {}).get("score_set") or {}
        cnt = int(kmr.get("review_count") or 0)
        avg = kmr.get("average_score")
        oh = d.get("open_hours") or {}
        headline = oh.get("headline") or {}
        raw_text = json.dumps(summary, ensure_ascii=False)
        res = {
            "id": str(pid), "exists": True,
            "name": summary.get("name"), "status": summary.get("status"),
            "category": (summary.get("category") or {}).get("name"),
            "categoryGroup": (summary.get("category") or {}).get("name1"),
            "address": summary.get("address"),
            "roadAddress": summary.get("road_address") or summary.get("roadAddress") or (summary.get("road_view") or {}).get("address") if isinstance(summary.get("road_view"), dict) else None,
            "lat": (summary.get("point") or {}).get("lat") or (summary.get("point") or {}).get("y"),
            "lng": (summary.get("point") or {}).get("lon") or (summary.get("point") or {}).get("x"),
            "phone": (summary.get("phone_numbers") or [None])[0] if isinstance(summary.get("phone_numbers"), list) and summary.get("phone_numbers") else summary.get("phone"),
            "kakaoRating": (round(float(avg), 1) if (cnt > 0 and avg is not None and float(avg) > 0) else None),
            "kakaoReviewCount": cnt if cnt > 0 else 0,
            "kakaoScoreSetPresent": bool(kmr),
            "blogReviewCount": (d.get("blog_review") or {}).get("review_count"),
            "openCode": headline.get("code"), "openText": headline.get("display_text"),
            "openInfo": headline.get("display_text_info"),
            "closedFlag": bool(re.search(r"폐업|폐점|영업\s*종료(?!\s*\d)|영업종료", raw_text)),
            "rawStatus": summary.get("status"),
        }
        # summary status codes: Y=정상. keep raw for inspection
    json.dump(res, open(cp, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return res

if __name__ == "__main__":
    import sys
    for pid in sys.argv[1:]:
        print(json.dumps(panel3(pid), ensure_ascii=False)[:500])
