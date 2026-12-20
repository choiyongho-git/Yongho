#!/usr/bin/env python3
"""카카오 로컬 검색(사이트 Vercel 프록시 /api/places)으로 식당 실존·주소·좌표를 검증한다."""
import json, subprocess, os, sys, time, re, urllib.parse

API = "https://yongho-zeta.vercel.app/api/places"
CACHE = "/workspace/_scratch/kakao_cache.json"

def norm(s):
    return re.sub(r"\s+", "", (s or "")).lower()

def road_tokens(addr):
    # 도로명 + 번지 추출: '서울 중구 마른내로 74' -> ['마른내로','74']
    parts = (addr or "").split()
    toks = []
    for p in parts:
        if re.search(r"(로|길|대로|가)$", p): toks.append(p)
    digits = re.findall(r"\d+", addr or "")
    return toks, digits

def call(q, kw, limit=20):
    url = API + "?q=" + urllib.parse.quote(q) + "&kw=" + urllib.parse.quote(kw) + "&limit=%d" % limit
    p = subprocess.run(["curl", "-s", "-m", "45", url], capture_output=True, text=True)
    try:
        return json.loads(p.stdout)
    except Exception:
        return {"ok": False, "error": "bad_json", "raw": p.stdout[:200]}

def match_place(places, name, addressHint, region):
    nn = norm(name)
    rtoks, rdigits = road_tokens(addressHint)
    best = None
    for p in places:
        pn = norm(p.get("name"))
        if not pn: continue
        name_ok = (pn == nn) or (nn and (nn in pn or pn in nn))
        if not name_ok: continue
        pa = p.get("addr") or ""
        score = 0
        if rtoks and any(t in pa for t in rtoks): score += 3
        if rdigits and any(d == x for d in rdigits[:1] for x in re.findall(r"\d+", pa)): score += 2
        if region and region.split()[0] in pa: score += 1
        if pn == nn: score += 2
        if best is None or score > best[0]:
            best = (score, p)
    return best

def verify(cands, keyfield="addressHint"):
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    for i, c in enumerate(cands):
        name = c["name"]; addr = c.get(keyfield) or ""; region = c.get("region") or ""
        ck = norm(addr) + "|" + norm(name)
        if ck not in cache:
            d = call(addr, name, 20)
            time.sleep(0.25)
            hit = None
            if d.get("ok"):
                m = match_place(d.get("places") or [], name, addr, region)
                if m and m[0] >= 4: hit = m
            if hit is None:
                # fallback: region-level center search
                q2 = region or addr.split()[0]
                d2 = call(q2, name, 80)
                time.sleep(0.25)
                if d2.get("ok"):
                    m2 = match_place(d2.get("places") or [], name, addr, region)
                    if m2: hit = m2
                    else: d = d2
            if hit:
                p = hit[1]
                cache[ck] = {"ok": True, "score": hit[0], "kakao": {
                    "id": p.get("id"), "name": p.get("name"), "addr": p.get("addr"), "lat": p.get("lat"), "lng": p.get("lng"),
                    "cat": p.get("cat"), "rating": p.get("rating"), "hoursText": p.get("hoursText"),
                    "phone": p.get("phone"), "sub": p.get("sub"), "reviewCount": p.get("reviewCount")
                }}
            else:
                cache[ck] = {"ok": False, "center": (d.get("center") or {}).get("addr"), "count": d.get("count")}
            json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False)
        r = cache[ck]
        c["kakaoOk"] = r.get("ok", False)
        c["kakao"] = r.get("kakao")
        c["kakaoScore"] = r.get("score")
        if (i + 1) % 10 == 0:
            print(f"  {i+1}/{len(cands)} done; ok so far {sum(1 for x in cands[:i+1] if x.get('kakaoOk'))}", flush=True)
    return cands

if __name__ == "__main__":
    path = sys.argv[1]
    cands = json.load(open(path, encoding="utf-8"))
    # only verify video-verified entries
    verify(cands)
    json.dump(cands, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("kakao ok:", sum(1 for c in cands if c.get("kakaoOk")), "/", len(cands))
