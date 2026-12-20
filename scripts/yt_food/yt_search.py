#!/usr/bin/env python3
"""YouTube 웹 검색 결과(ytInitialData)를 파싱해 영상 목록을 돌려준다. (로그인/API 키 불필요)"""
import sys, re, json, subprocess, urllib.parse, time, os

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"

def _get(url):
    p = subprocess.run(["curl", "-s", "-A", UA, "-H", "Accept-Language: ko-KR,ko;q=0.9", url],
                       capture_output=True, text=True, timeout=40)
    return p.stdout

def _initial_data(html):
    m = re.search(r'ytInitialData\s*=\s*', html)
    if not m: return None
    k = html.find("{", m.end())
    try:
        obj, _ = json.JSONDecoder().raw_decode(html[k:])
        return obj
    except Exception:
        return None

def _walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from _walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from _walk(v)

def _text(o):
    if not o: return ""
    if isinstance(o, str): return o
    if isinstance(o, dict):
        if "simpleText" in o: return o["simpleText"]
        if "runs" in o: return "".join(r.get("text", "") for r in o["runs"])
        if "content" in o: return str(o["content"])
    return ""

def search(q, limit=20):
    url = "https://www.youtube.com/results?search_query=" + urllib.parse.quote(q) + "&hl=ko&gl=KR"
    html = _get(url)
    data = _initial_data(html)
    out = []
    if not data: return out
    for node in _walk(data):
        if not isinstance(node, dict): continue
        vr = node.get("videoRenderer")
        if not vr: continue
        vid = vr.get("videoId")
        if not vid: continue
        title = _text(vr.get("title"))
        ch = _text(vr.get("ownerText")) or _text(vr.get("longBylineText"))
        pub = _text(vr.get("publishedTimeText"))
        desc = _text(vr.get("detailedMetadataSnippets", [{}])[0].get("snippetText", {})) if vr.get("detailedMetadataSnippets") else ""
        if not desc: desc = _text(vr.get("descriptionSnippet"))
        out.append({"id": vid, "title": title, "channel": ch, "published": pub,
                    "desc": desc, "url": "https://www.youtube.com/watch?v=" + vid})
        if len(out) >= limit: break
    return out

def channel_search(handle_or_id, q, limit=20):
    """채널 내 검색: https://www.youtube.com/@handle/search?query=..."""
    base = handle_or_id if handle_or_id.startswith("http") else "https://www.youtube.com/" + handle_or_id
    url = base.rstrip("/") + "/search?query=" + urllib.parse.quote(q) + "&hl=ko&gl=KR"
    html = _get(url)
    data = _initial_data(html)
    out = []
    if not data: return out
    for node in _walk(data):
        if not isinstance(node, dict): continue
        vr = node.get("videoRenderer")
        if not vr: continue
        vid = vr.get("videoId")
        if not vid: continue
        out.append({"id": vid, "title": _text(vr.get("title")),
                    "channel": _text(vr.get("ownerText")) or _text(vr.get("longBylineText")),
                    "published": _text(vr.get("publishedTimeText")), "desc": "",
                    "url": "https://www.youtube.com/watch?v=" + vid})
        if len(out) >= limit: break
    return out

if __name__ == "__main__":
    q = " ".join(sys.argv[1:])
    for r in search(q):
        print(r["id"], "|", r["channel"], "|", r["title"], "|", r["published"], "|", r["desc"][:100])
