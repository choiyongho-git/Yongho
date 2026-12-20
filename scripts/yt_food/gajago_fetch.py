#!/usr/bin/env python3
"""가자고(gajagoapp.com) 채널 페이지에서 식당 목록 + 영상ID + 타임스탬프를 파싱한다."""
import re, json, subprocess, sys, os, html, urllib.parse

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36"
OUT = "/workspace/_scratch/gajago"
os.makedirs(OUT, exist_ok=True)

def get(url):
    p = subprocess.run(["curl", "-s", "-A", UA, "-H", "Accept-Language: ko-KR,ko;q=0.9", url],
                       capture_output=True, text=True, timeout=60)
    return p.stdout

def clean(t):
    t = re.sub(r"<!--.*?-->", "", t)
    t = re.sub(r"<[^>]+>", "", t)
    return html.unescape(t).strip()

def parse_ts(label):
    if not label: return None
    m = re.match(r"^(\d+):(\d{2})(?::(\d{2}))?$", label.strip())
    if not m: return None
    a, b, c = m.groups()
    if c is not None: return int(a)*3600 + int(b)*60 + int(c)
    return int(a)*60 + int(b)

def parse_channel(slug):
    url = "https://gajagoapp.com/channel/" + urllib.parse.quote(slug)
    raw = get(url)
    path = os.path.join(OUT, slug.replace("/", "_") + ".html")
    open(path, "w", encoding="utf-8").write(raw)
    # header
    name = re.search(r"<h1[^>]*>(.*?)</h1>", raw)
    name = clean(name.group(1)) if name else slug
    subs = None
    m = re.search(r"구독자\s*([0-9.]+\s*[만천억]?명?)", clean_html(raw))
    if m: subs = m.group(1)
    m2 = re.search(r"맛집\s*(\d+)곳\s*·\s*영상\s*(\d+)편", clean_html(raw))
    # JSON-LD items
    ld = {}
    for m in re.finditer(r'<script type="application/ld\+json">(.*?)</script>', raw, re.S):
        try:
            d = json.loads(m.group(1))
        except Exception:
            continue
        g = d.get("@graph") if isinstance(d, dict) else None
        if not g: continue
        for node in g:
            if node.get("@type") == "ItemList":
                for it in node.get("itemListElement", []):
                    r = it.get("item", {})
                    a = r.get("address", {})
                    pm = re.search(r"/place/(\d+)/", r.get("url", ""))
                    ld[r.get("name")] = {
                        "placeId": pm.group(1) if pm else None,
                        "name": r.get("name"), "cuisine": r.get("servesCuisine"),
                        "address": a.get("streetAddress"), "region": (a.get("addressRegion") or "") + " " + (a.get("addressLocality") or ""),
                        "url": r.get("url"),
                    }
    # HTML list items
    places = []
    for m in re.finditer(r'<li><a[^>]+href="(/place/(\d+)/[^"]+)"[^>]*>(.*?)</a></li>', raw, re.S):
        href, pid, inner = m.group(1), m.group(2), m.group(3)
        vid = re.search(r"video=([A-Za-z0-9_-]{6,})", href)
        b = re.search(r'<b[^>]*>(.*?)</b>', inner)
        spans = re.findall(r'<span class="block[^"]*">(.*?)</span>', inner, re.S)
        spans = [clean(x) for x in spans]
        # spans: [name? via b not span], region·cuisine, menu—quote, ▶ ts · title
        region = next((s for s in spans if re.search(r"( · )", s) and "▶" not in s and not s.startswith("닭") and len(s) < 40), None)
        line = next((s for s in spans if "▶" in s), "")
        ts = None; vtitle = ""
        mm = re.match(r"▶\s*([0-9:]+)\s*·\s*(.*)", line)
        if mm:
            ts = parse_ts(mm.group(1)); vtitle = mm.group(2).strip()
        else:
            vtitle = line.replace("▶", "").strip()
        menu_line = None
        for s in spans:
            if s and "▶" not in s and s != region and s != (clean(b.group(1)) if b else ""):
                menu_line = s
        menus = quote = None
        if menu_line:
            if "—" in menu_line:
                menus, quote = menu_line.split("—", 1); menus = menus.strip(); quote = quote.strip().strip("“”\"")
            else:
                menus = menu_line
        nm = clean(b.group(1)) if b else None
        if not nm:
            # b may be inside <span><b> — fall back to slug
            nm = ld.get("", {}).get("name")
        info = ld.get(nm, {})
        places.append({
            "gajagoPlaceId": pid, "name": nm, "region": region, "cuisine": info.get("cuisine"),
            "menus": menus, "quote": quote, "timestampLabel": None, "timestampSec": ts,
            "videoTitle": vtitle, "videoId": vid.group(1) if vid else None,
            "addressHint": info.get("address"), "gajagoUrl": "https://gajagoapp.com" + href.split("?")[0],
        })
    # fill timestampLabel
    for p in places:
        p["timestampLabel"] = None
    # re-scan for template "▶ 3:03" labels stored separately
    out = {"slug": slug, "channel": name, "subscribers": subs, "count": len(places), "places": places}
    json.dump(out, open(os.path.join(OUT, slug.replace("/", "_") + ".json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return out

def clean_html(raw):
    t = re.sub(r"<script.*?</script>", " ", raw, flags=re.S)
    t = re.sub(r"<style.*?</style>", " ", t, flags=re.S)
    return clean(t)

if __name__ == "__main__":
    for slug in sys.argv[1:]:
        o = parse_channel(slug)
        print(o["slug"], "|", o["channel"], "|", o["subscribers"], "| places:", o["count"])
