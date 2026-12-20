#!/usr/bin/env python3
"""네이버 상세(detail) 조회가 실패했던 항목들의 상세 정보를 다시 채운다."""
import sys, json, time, os
from concurrent.futures import ThreadPoolExecutor, as_completed
sys.path.insert(0, '/workspace/_scratch/yt2')
import naver_util as nv

FILES = ['/workspace/_scratch/yt2/naver_existing.json', '/workspace/_scratch/yt2/naver_gajago.json']

def refresh_one(naver_id):
    try:
        d = nv.detail(naver_id, refresh=True)
    except Exception as e:
        d = {'ok': False, 'error': str(e)}
    time.sleep(0.2)
    return naver_id, d

def main(budget=200, workers=3):
    targets = []
    for f in FILES:
        data = json.load(open(f, encoding='utf-8'))
        for k, v in data.items():
            if v.get('ok') and not v.get('detailOk') and v.get('naverId'):
                targets.append((f, k, str(v['naverId'])))
    print('detail backfill targets', len(targets))
    by_id = {}
    uniq = []
    for _, _, nid in targets:
        if nid not in by_id: by_id[nid] = None; uniq.append(nid)
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(refresh_one, nid) for nid in uniq]
        for fut in as_completed(futs):
            if time.time() - t0 > budget:
                for x in futs: x.cancel()
                break
            nid, d = fut.result()
            by_id[nid] = d
    updated = 0
    for f in FILES:
        data = json.load(open(f, encoding='utf-8'))
        changed = False
        for k, v in data.items():
            nid = str(v.get('naverId') or '')
            if v.get('ok') and not v.get('detailOk') and nid in by_id and by_id[nid] and by_id[nid].get('ok'):
                d = by_id[nid]
                v['detailOk'] = True
                v['naverName'] = d.get('name') or v.get('naverName')
                v['naverAddress'] = d.get('roadAddress') or d.get('address') or v.get('naverAddress')
                v['naverCategory'] = d.get('category') or v.get('naverCategory')
                v['scoreValue'] = d.get('visitorReviewsScore')
                v['reviewTotal'] = d.get('visitorReviewsTotal')
                v['blogTotal'] = d.get('cafeBlogReviewsTotal')
                v['businessStatus'] = d.get('businessStatus')
                v['closedHint'] = d.get('closedHint')
                changed = True; updated += 1
        if changed:
            json.dump(data, open(f, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f'updated {updated} entries in {time.time()-t0:.0f}s')

if __name__ == '__main__':
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 200, int(sys.argv[2]) if len(sys.argv) > 2 else 3)
