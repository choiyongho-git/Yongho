#!/usr/bin/env python3
"""카카오 로컬 검색(프록시) 검증 — 주소 힌트가 없거나 지역명뿐인 후보까지 처리."""
import json, subprocess, os, sys, time, re, urllib.parse
API = "https://yongho-zeta.vercel.app/api/places"
CACHE = "/workspace/_scratch/kakao_cache2.json"
CACHE1 = "/workspace/_scratch/kakao_cache.json"

def norm(s): return re.sub(r"\s+", "", (s or "")).lower()
def road_tokens(addr):
    toks = [p for p in (addr or "").split() if re.search(r"(로|길|대로|가)$", p)]
    digits = re.findall(r"\d+", addr or "")
    return toks, digits

def call(q, kw, limit=20):
    url = API + "?q=" + urllib.parse.quote(q) + "&kw=" + urllib.parse.quote(kw) + "&limit=%d" % limit
    p = subprocess.run(["curl", "-s", "-m", "45", url], capture_output=True, text=True)
    try: return json.loads(p.stdout)
    except Exception: return {"ok": False, "error": "bad_json"}

def match(places, name, addr, region, strict):
    nn = norm(name); rtoks, rdig = road_tokens(addr)
    best = None
    for p in places:
        pn = norm(p.get("name"))
        if not pn: continue
        exact = (pn == nn)
        if strict:
            name_ok = exact or (nn and (nn in pn or pn in nn))
        else:
            name_ok = exact or (nn and len(nn) >= 3 and (nn in pn))
        if not name_ok: continue
        pa = p.get("addr") or ""
        score = 0
        if rtoks and any(t in pa for t in rtoks): score += 3
        if rdig and any(d == x for d in rdig[:1] for x in re.findall(r"\d+", pa)): score += 2
        if region:
            toks = [t for t in region.split() if t]
            if all(t in pa for t in toks): score += 2
            elif any(t in pa for t in toks): score += 1
        if exact: score += 2
        if best is None or score > best[0]: best = (score, p)
    return best

def verify(cands):
    cache = {}
    for f in (CACHE1, CACHE):
        if os.path.exists(f): cache.update(json.load(open(f)))
    for i, c in enumerate(cands):
        name = c["name"]; addr = c.get("addressHint") or ""; region = c.get("region") or ""
        ck = norm(addr) + "|" + norm(name)
        if ck not in cache:
            strict = bool(re.search(r"\d", addr) or re.search(r"(로|길|대로)\s*\d", addr))
            d = call(addr if addr else region, name, 20 if strict else 80)
            time.sleep(0.25)
            hit = None
            if d.get("ok"):
                m = match(d.get("places") or [], name, addr, region, strict)
                if m and (m[0] >= (4 if strict else 3)): hit = m
            if hit is None and addr and addr != region:
                d2 = call(region or addr.split()[0], name, 80)
                time.sleep(0.25)
                if d2.get("ok"):
                    m2 = match(d2.get("places") or [], name, addr, region, strict)
                    if m2 and m2[0] >= (4 if strict else 3): hit = m2
                    else: d = d2
            if hit:
                p = hit[1]
                cache[ck] = {"ok": True, "score": hit[0], "kakao": {
                    "id": p.get("id"), "name": p.get("name"), "addr": p.get("addr"), "lat": p.get("lat"), "lng": p.get("lng"),
                    "cat": p.get("cat"), "rating": p.get("rating"), "hoursText": p.get("hoursText"),
                    "phone": p.get("phone"), "sub": p.get("sub"), "reviewCount": p.get("reviewCount")}}
            else:
                cache[ck] = {"ok": False, "center": (d.get("center") or {}).get("addr"), "count": d.get("count"),
                             "got": [x.get("name") for x in (d.get("places") or [])[:8]]}
            json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False)
        r = cache[ck]
        c["kakaoOk"] = r.get("ok", False); c["kakao"] = r.get("kakao"); c["kakaoScore"] = r.get("score")
        if (i + 1) % 10 == 0: print(f"  {i+1}/{len(cands)} ok={sum(1 for x in cands[:i+1] if x.get('kakaoOk'))}", flush=True)
    return cands

if __name__ == "__main__":
    path = sys.argv[1]
    cands = json.load(open(path, encoding="utf-8"))
    verify(cands)
    json.dump(cands, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("kakao ok:", sum(1 for c in cands if c.get("kakaoOk")), "/", len(cands))
