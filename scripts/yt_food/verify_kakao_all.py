#!/usr/bin/env python3
"""카카오 로컬 검색(Vercel 프록시 /api/places)으로 후보 식당 검증 — 대량 병렬 + 캐시."""
import json, subprocess, os, sys, time, re, urllib.parse, threading
from concurrent.futures import ThreadPoolExecutor, as_completed

API = "https://yongho-zeta.vercel.app/api/places"
CACHE_FILES = ["/workspace/_scratch/kakao_cache.json", "/workspace/_scratch/kakao_cache2.json", "/workspace/_scratch/yt2/kakao_cache_all.json"]
LOCK = threading.Lock()

def norm(s): return re.sub(r"\s+", "", (s or "")).lower()
def road_tokens(addr):
    toks = [p for p in (addr or "").split() if re.search(r"(로|길|대로|가)$", p)]
    digits = re.findall(r"\d+", addr or "")
    return toks, digits

def call(q, kw, limit=20):
    url = API + "?q=" + urllib.parse.quote(q) + "&kw=" + urllib.parse.quote(kw) + "&limit=%d" % limit
    p = subprocess.run(["curl", "-s", "-m", "40", url], capture_output=True, text=True)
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

def one(c, cache):
    name = c["name"]; addr = c.get("addressHint") or ""; region = c.get("region") or ""
    ck = norm(addr) + "|" + norm(name)
    if ck in cache:
        return ck, cache[ck]
    strict = bool(re.search(r"\d", addr) or re.search(r"(로|길|대로|가)\s*\d", addr))
    d = call(addr if addr else region, name, 20 if strict else 80)
    time.sleep(0.15)
    hit = None
    if d.get("ok"):
        m = match(d.get("places") or [], name, addr, region, strict)
        if m and (m[0] >= (4 if strict else 3)): hit = m
    if hit is None and addr and addr != region:
        d2 = call(region or addr.split()[0], name, 80)
        time.sleep(0.15)
        if d2.get("ok"):
            m2 = match(d2.get("places") or [], name, addr, region, strict)
            if m2 and m2[0] >= (4 if strict else 3): hit = m2
    if hit:
        p = hit[1]
        r = {"ok": True, "score": hit[0], "kakao": {
            "id": p.get("id"), "name": p.get("name"), "addr": p.get("addr"), "lat": p.get("lat"), "lng": p.get("lng"),
            "cat": p.get("cat"), "rating": p.get("rating"), "hoursText": p.get("hoursText"),
            "phone": p.get("phone"), "sub": p.get("sub"), "reviewCount": p.get("reviewCount")}}
    else:
        r = {"ok": False, "count": d.get("count"), "got": [x.get("name") for x in (d.get("places") or [])[:5]]}
    return ck, r

def run(in_path, out_path, budget=260, workers=3):
    cands = json.load(open(in_path, encoding="utf-8"))
    if isinstance(cands, dict) and "candidates" in cands: cands = cands["candidates"]
    cache = {}
    for f in CACHE_FILES:
        if os.path.exists(f):
            try: cache.update(json.load(open(f, encoding="utf-8")))
            except Exception: pass
    t0 = time.time()
    pending = []
    for c in cands:
        if not c.get("videoOk"): continue
        ck = norm(c.get("addressHint") or "") + "|" + norm(c["name"])
        if ck in cache: continue
        pending.append(c)
    print(f"pending {len(pending)} of {len(cands)}")
    done = 0
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(one, c, cache): c for c in pending}
        for fut in as_completed(futs):
            if time.time() - t0 > budget:
                # stop scheduling new; cancel remaining
                for f in futs: f.cancel()
                break
            ck, r = fut.result()
            with LOCK:
                cache[ck] = r
                done += 1
                if done % 25 == 0:
                    print(f"  {done} done ({time.time()-t0:.0f}s)", flush=True)
                    json.dump(cache, open(CACHE_FILES[-1], "w", encoding="utf-8"), ensure_ascii=False)
    json.dump(cache, open(CACHE_FILES[-1], "w", encoding="utf-8"), ensure_ascii=False)
    # annotate
    ok = 0
    for c in cands:
        ck = norm(c.get("addressHint") or "") + "|" + norm(c["name"])
        r = cache.get(ck) or {}
        c["kakaoOk"] = bool(r.get("ok")); c["kakao"] = r.get("kakao"); c["kakaoScore"] = r.get("score")
        if r.get("ok"): ok += 1
    json.dump(cands, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"annotated ok={ok}/{len(cands)} new_done={done} elapsed={time.time()-t0:.0f}s")

if __name__ == "__main__":
    run(sys.argv[1], sys.argv[2], budget=int(sys.argv[3]) if len(sys.argv) > 3 else 250, workers=int(sys.argv[4]) if len(sys.argv) > 4 else 3)
