#!/usr/bin/env python3
import json, os, re

SRC = "/workspace/_scratch/gajago"
OUT = "/workspace/_scratch/candidates_gajago.json"

# slug -> (youtuber label, channel label, max take)
CH = {
 "성시경-SUNG-SI-KYUNG": ("성시경의 먹을텐데", "성시경 SUNG SI KYUNG", "233만"),
 "스튜디오-수제": ("풍자 또간집", "스튜디오 수제 · 또간집", "126만 (또간집 별도 채널 118만)"),
 "tzuyang쯔양": ("쯔양", "tzuyang쯔양", "1360만"),
 "히밥heebab": ("히밥", "히밥heebab", "175만"),
 "맛있겠다-Yummy": ("맛있겠다 Yummy", "맛있겠다 Yummy", "51만"),
 "김사원세끼": ("김사원세끼", "김사원세끼", "43만"),
 "먹보스-쭈엽이": ("먹보스 쭈엽이", "먹보스 쭈엽이", "67만"),
 "맵하니Maphany": ("맵하니 Maphany", "맵하니Maphany", "39만"),
}
CAP = {"성시경-SUNG-SI-KYUNG": 24, "스튜디오-수제": 20, "tzuyang쯔양": 20, "히밥heebab": 16,
       "맛있겠다-Yummy": 12, "김사원세끼": 12, "먹보스-쭈엽이": 10, "맵하니Maphany": 12}

def norm(s):
    return re.sub(r"\s+", "", (s or "")).lower()

def main():
    out = []
    for slug, (ylab, chlab, subs) in CH.items():
        d = json.load(open(os.path.join(SRC, slug + ".json"), encoding="utf-8"))
        seen = set()
        picked = []
        places = [p for p in d["places"] if p.get("videoId") and p.get("addressHint")]
        # prefer timestamped first for coverage, keep original order otherwise
        for p in places:
            k = (norm(p["name"]), norm(p["addressHint"]))
            if k in seen: continue
            seen.add(k)
            region = (p.get("region") or "").split(" · ")[0].strip()
            picked.append({
                "source": "gajagoapp",
                "youtuber": ylab, "channelName": chlab, "subscribers": subs,
                "name": p["name"], "region": region, "cuisine": p.get("cuisine"),
                "menus": (p.get("menus") or "").replace(" · ", "·"),
                "quote": p.get("quote"),
                "timestampSec": p.get("timestampSec"), "videoId": p["videoId"],
                "videoTitleSource": p.get("videoTitle"),
                "addressHint": p["addressHint"], "gajagoUrl": p.get("gajagoUrl"),
            })
            if len(picked) >= CAP[slug]: break
        print(slug, len(picked), "of", len(places))
        out.extend(picked)
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("total", len(out))

if __name__ == "__main__":
    main()
