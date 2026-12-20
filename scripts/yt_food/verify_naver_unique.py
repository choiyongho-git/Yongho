#!/usr/bin/env python3
"""유니크 식당(카카오 place id 기준) 목록을 네이버지도에서 검색·상세 조회해 영업/별점/리뷰 확인."""
import sys, json, time, os, re
from concurrent.futures import ThreadPoolExecutor, as_completed
sys.path.insert(0, '/workspace/_scratch/yt2')
import naver_util as nv

def build_items(cands, existing_spots=None):
    """카카오 pid 기준 유니크 목록 생성. 각 항목: pid, names, address, region, lat, lng"""
    items = {}
    for c in cands:
        if not c.get('kakaoOk'): continue
        k = c.get('kakao') or {}
        pid = str(k.get('id') or '').lstrip('k')
        if not pid: continue
        names = [c.get('name')]
        if k.get('name'): names.append(k.get('name'))
        it = items.setdefault(pid, {'pid': pid, 'names': [], 'address': k.get('addr') or c.get('addressHint') or '',
                                     'region': c.get('region') or '', 'lat': k.get('lat'), 'lng': k.get('lng'),
                                     'kakaoName': k.get('name'), 'kakaoSub': k.get('sub') or ''})
        for n in names:
            if n and n not in it['names']: it['names'].append(n)
        if not it.get('address') and k.get('addr'): it['address'] = k.get('addr')
        if it.get('lat') is None and k.get('lat') is not None: it['lat'] = k.get('lat'); it['lng'] = k.get('lng')
    if existing_spots:
        for s in existing_spots:
            pid = str(s.get('kakaoPlaceId') or '')
            if not pid: continue
            it = items.setdefault(pid, {'pid': pid, 'names': [], 'address': s.get('address') or '',
                                         'region': s.get('region') or '', 'lat': s.get('lat'), 'lng': s.get('lng'),
                                         'kakaoName': s.get('kakaoName'), 'kakaoSub': ''})
            for n in [s.get('name'), s.get('kakaoName')]:
                if n and n not in it['names']: it['names'].append(n)
    return list(items.values())

def check_one(it):
    names = it['names']; primary = names[0] if names else ''
    alts = names[1:]
    try:
        dong = (it.get('kakaoSub') or '').split(' · ')[0].strip()
        r = nv.find_place(primary, it.get('address') or '', it.get('region') or '', it.get('lat'), it.get('lng'), alt_names=alts, dong=dong)
    except Exception as e:
        return it['pid'], {'ok': False, 'error': str(e)}
    finally:
        time.sleep(0.35)
    d = r.get('detail') or {}
    item = r.get('item') or {}
    return it['pid'], {
        'ok': r.get('ok'), 'score': r.get('score'), 'distanceM': r.get('distanceM'),
        'naverId': item.get('id'), 'naverName': d.get('name') or item.get('name'),
        'naverAddress': d.get('roadAddress') or d.get('address') or item.get('roadAddress') or item.get('address'),
        'naverCategory': d.get('category') or item.get('category'),
        'scoreValue': d.get('visitorReviewsScore'), 'reviewTotal': d.get('visitorReviewsTotal'),
        'blogTotal': d.get('cafeBlogReviewsTotal'),
        'businessStatus': d.get('businessStatus'), 'closedHint': d.get('closedHint'),
        'detailOk': d.get('ok'),
    }

def run(cands_path, out_path, existing_path=None, budget=250, workers=3):
    cands = json.load(open(cands_path, encoding='utf-8'))
    existing = json.load(open(existing_path, encoding='utf-8'))['spots'] if existing_path else []
    items = build_items(cands, existing)
    out = json.load(open(out_path, encoding='utf-8')) if os.path.exists(out_path) else {}
    # seed from naver_existing if present
    ne_path = '/workspace/_scratch/yt2/naver_existing.json'
    if os.path.exists(ne_path):
        ne = json.load(open(ne_path, encoding='utf-8'))
        for s in existing:
            pid = str(s.get('kakaoPlaceId') or '')
            if pid and s.get('id') in ne and pid not in out:
                out[pid] = ne[s['id']]
    pending = [it for it in items if it['pid'] not in out]
    print(f"unique {len(items)} cached {len(items)-len(pending)} pending {len(pending)}")
    t0 = time.time(); done = 0
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(check_one, it) for it in pending]
        for fut in as_completed(futs):
            if time.time() - t0 > budget:
                for f in futs: f.cancel()
                break
            pid, r = fut.result()
            out[pid] = r; done += 1
            if done % 10 == 0:
                json.dump(out, open(out_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
                print(f"  {done} done ({time.time()-t0:.0f}s) ok={sum(1 for v in out.values() if v.get('ok'))}", flush=True)
    json.dump(out, open(out_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    ok = sum(1 for v in out.values() if v.get('ok'))
    print(f"final {len(out)}/{len(items)} ok={ok} new={done} elapsed={time.time()-t0:.0f}s")

if __name__ == '__main__':
    run(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None,
        budget=int(sys.argv[4]) if len(sys.argv) > 4 else 250, workers=int(sys.argv[5]) if len(sys.argv) > 5 else 3)
