#!/usr/bin/env python3
import json, re, os, collections, datetime

GAJ = "/workspace/_scratch/candidates_gajago.json"
OTH = "/workspace/_scratch/candidates_other.json"
OUT = "/workspace/all-korea-guide/data/youtuber-spots.json"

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

K_OVERRIDE = {
 "엄마순대": {"name":"엄마24시순대","id":"k27133985","addr":"서울 광진구 뚝섬로 472","lat":37.53663768590743,"lng":127.0628406888746,"cat":"food","rating":3.6,"phone":"02-468-5658","hoursText":"11:00 ~ 02:00","sub":"자양동 · 뚝섬로"},
 "소문난보배곱창": {"name":"보배곱창","id":"k16648902","addr":"서울 도봉구 도봉로129길 20","lat":37.6554180953453,"lng":127.037315628858,"cat":"food","rating":4.3,"phone":"02-900-7288","hoursText":"16:00 ~ 23:00","sub":"쌍문동 · 도봉로129길"},
 "쌍문동꽈배기 BY꽈백최선생": {"name":"꽈백최선생 쌍문역점","id":"k780185669","addr":"서울 도봉구 도봉로113길 6","lat":37.6480392032924,"lng":127.03380374461247,"cat":"food","rating":4.4,"phone":"02-999-5797","hoursText":"09:30 ~ 21:30","sub":"쌍문동 · 도봉로113길"},
 "북촌통닭 쌍문세라믹점": {"name":"북촌통닭","id":"k582256025","addr":"서울 도봉구 노해로63다길 24","lat":37.654063447747184,"lng":127.04627425572406,"cat":"food","rating":None,"phone":"","hoursText":"11:00 ~ 23:00","sub":"창동 · 노해로63다길"},
 "뼉따구아지매육칼": {"name":"뼉다구아지매육칼 봉담직영점","id":"k936543320","addr":"경기 화성시 효행구 기안말길 79-9","lat":37.2285457761737,"lng":126.986684253213,"cat":"food","rating":2.4,"phone":"031-233-0110","hoursText":"10:00 ~ 21:00","sub":"기안동 · 기안말길"},
 "반할만떡": {"name":"반할만떡 대구본점","id":"k19974667","addr":"대구 동구 율하동로24길 73","lat":35.8690881465299,"lng":128.710266020647,"cat":"food","rating":3.4,"phone":"053-962-0789","hoursText":"11:00 ~ 19:30","sub":"서호동 · 율하동로24길"},
}
GAJ_DROP = {"서울집","연옥식당","서대문외할머니라면","달래해장 방이본점","파고다집","케이찹사라다커피 망원점","계림닭도리","할매충무김밥"}
OTH_DROP = {"이가네건어물","소담그릴 청담점","원조닭꼬치","오랭관","마끼","면마을","온누리육식당"}

def kakao_from(k):
    return {"id":k.get("id"),"name":k.get("name"),"addr":k.get("addr"),"lat":k.get("lat"),"lng":k.get("lng"),
            "cat":k.get("cat"),"rating":k.get("rating"),"phone":k.get("phone"),"hoursText":k.get("hoursText"),"sub":k.get("sub")}

spots = []

def build(c, src):
    name = c["name"]
    k = kakao_from(c.get("kakao") or {})
    kakaoName = k.get("name")
    if name in K_OVERRIDE:
        k = dict(K_OVERRIDE[name]); kakaoName = k.get("name")
    if name == "이삭손칼국수":
        name = "이삭손칼국수손만두수제돈까스"
    if name == "쌍문동꽈배기 BY꽈백최선생":
        pass
    ts = c.get("timestampSec")
    vid = c["videoId"]
    url = f"https://www.youtube.com/watch?v={vid}" + (f"&t={int(ts)}s" if ts else "")
    note_bits = []
    if c.get("quote"): note_bits.append(f"“{c['quote']}”")
    if c.get("note"): note_bits.append(c["note"])
    if name != kakaoName and kakaoName and norm(name) != norm(kakaoName):
        note_bits.append(f"카카오맵 등록명: {kakaoName}")
    note = " — ".join(dict.fromkeys(note_bits)) if note_bits else None
    if c.get("youtuber") == "떵개떵" and name == "우리빵":
        note = (note or "").replace("直接在", "직접")
    row = {
        "id": None,
        "name": name,
        "youtuber": c["youtuber"],
        "youtuberChannel": c.get("channelName"),
        "youtuberSubscribers": c.get("subscribers"),
        "region": region_of(c.get("region"), k.get("sub")),
        "address": k.get("addr"),
        "lat": round(float(k["lat"]), 7) if k.get("lat") is not None else None,
        "lng": round(float(k["lng"]), 7) if k.get("lng") is not None else None,
        "menu": c.get("menus") or None,
        "videoTitle": c.get("videoTitle"),
        "videoUrl": url,
        "videoId": vid,
        "timestampSec": ts,
        "timestampLabel": ts_label(ts),
        "kakaoUrl": f"https://place.map.kakao.com/{str(k.get('id')).lstrip('k')}" if k.get("id") else None,
        "kakaoPlaceId": str(k.get("id")).lstrip("k") if k.get("id") else None,
        "kakaoName": kakaoName,
        "category": {"food":"식당","cafe":"카페"}.get(k.get("cat"), k.get("cat")),
        "rating": k.get("rating"),
        "phone": (k.get("phone") or None),
        "hoursText": k.get("hoursText"),
        "cuisine": c.get("cuisine"),
        "note": note,
        "source": ("gajagoapp(가자고) 영상 장소 태그" if src == "gajago" else "유튜브 영상 설명란·제목"),
        "timestampEvidence": ("가자고(gajagoapp) 표기" if (src=="gajago" and ts) else
                              ("유튜브 설명란 타임라인(챕터)" if (src=="other" and c.get("youtuber")=="떡볶퀸" and ts) else
                               ("단독 식당 리뷰 영상(00:00 시작)" if ts == 0 else None)))
    }
    return row

gaj = json.load(open(GAJ, encoding="utf-8"))
for c in gaj:
    if not (c.get("videoOk") and c.get("kakaoOk")): continue
    if c["name"] in GAJ_DROP: continue
    spots.append(build(c, "gajago"))

oth = json.load(open(OTH, encoding="utf-8"))
# add 성해반점 (대림동 영상 설명란)
oth.append({
 "source":"youtube_description","youtuber":"이자반","channelName":"이자반","subscribers":"48.7만 (사용자 지정)",
 "name":"성해반점","region":"서울 영등포구","addressHint":"서울 영등포구 디지털로37길 26","cuisine":"중식",
 "menus":"꽈배기","quote":None,"timestampSec":None,"videoId":"6jDyaGfgUGg","videoOk":True,
 "videoTitle":"서울에서 가장 위험하다는 지역, 대림동 중국음식 먹방 브이로그","videoAuthor":"이자반",
 "kakaoOk":True,"kakao":{"id":"k15189905","name":"성해반점","addr":"서울 영등포구 디지털로37길 26","lat":37.490822435064,"lng":126.898213716765,"cat":"food","rating":4,"phone":"02-831-9269","hoursText":"05:00 ~ 17:00","sub":"대림동 · 디지털로37길"},
 "note":"대림동 중국음식 먹방에서 들른 꽈배기집",
})
for c in oth:
    if c["name"] in OTH_DROP: continue
    if not c.get("videoOk"): continue
    k = c.get("kakao") or {}
    if not c.get("kakaoOk") and c["name"] not in K_OVERRIDE: continue
    row = build(c, "other")
    if c["name"] == "성해반점":
        row["source"] = "유튜브 영상 설명란"
        row["timestampEvidence"] = None
    spots.append(row)

# ids: kakao place id; duplicates get youtuber suffix
cnt = collections.Counter(s["kakaoPlaceId"] for s in spots)
for s in spots:
    pid = s["kakaoPlaceId"]
    if cnt[pid] == 1:
        s["id"] = pid
    else:
        s["id"] = f"{pid}-{re.sub(r'[^a-z0-9]+','', s['youtuber'].lower())[:12]}"

# order: by youtuber roster order then name
order = ["이자반","떵개떵","성시경의 먹을텐데","풍자 또간집","쯔양","히밥","맛있겠다 Yummy","김사원세끼","먹보스 쭈엽이","맵하니 Maphany","정육왕","떡볶퀸","야식이","백종원"]
spots.sort(key=lambda s: (order.index(s["youtuber"]) if s["youtuber"] in order else 99, s["name"]))

spot_counts = collections.Counter(s["youtuber"] for s in spots)
youtubers = [
 {"name":"이자반","channel":"이자반","handle":"@dragonizi","channelId":"UC0JzvO3F90Bur0_B2VfvUIQ","subscribers":"약 48.7만","subscriberCount":487000,"is30kPlus":True,"userRequested":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"떵개떵","channel":"떵개떵","handle":"@user-pq8xn3oq9y","channelId":"UC-i2ywiuvjvpTy2zW-tXfkw","subscribers":"약 543만","subscriberCount":5430000,"is30kPlus":True,"userRequested":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"성시경의 먹을텐데","channel":"성시경 SUNG SI KYUNG","subscribers":"약 233만","subscriberCount":2330000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"풍자 또간집","channel":"스튜디오 수제 · 또간집","subscribers":"약 126만 (또간집 별도 채널 118만)","subscriberCount":1260000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"쯔양","channel":"tzuyang쯔양","handle":"@tzuyang6145","subscribers":"약 1360만","subscriberCount":13600000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"히밥","channel":"히밥heebab","handle":"@heebab","subscribers":"약 175만","subscriberCount":1750000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"맛있겠다 Yummy","channel":"맛있겠다 Yummy","subscribers":"약 51만","subscriberCount":510000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"김사원세끼","channel":"김사원세끼","subscribers":"약 43만","subscriberCount":430000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"먹보스 쭈엽이","channel":"먹보스 쭈엽이","subscribers":"약 67만","subscriberCount":670000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"맵하니 Maphany","channel":"맵하니Maphany","subscribers":"약 39만","subscriberCount":390000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"정육왕","channel":"정육왕 MeatCreator","handle":"@meatcreator","subscribers":"약 83.2만","subscriberCount":832000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"떡볶퀸","channel":"떡볶퀸 Tteokbokqueen","handle":"@tteokbokqueen","subscribers":"약 65.7만","subscriberCount":657000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"야식이","channel":"야식이","handle":"@yasigi","subscribers":"약 116만","subscriberCount":1160000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
 {"name":"백종원","channel":"백종원 PAIK JONG WON","handle":"@paik_jongwon","channelId":"UCyn-K7rZLXjGl7VXGweIlcA","subscribers":"약 579만","subscriberCount":5790000,"is30kPlus":True,"subscriberCheckedAt":"2026-12-20"},
]
for y in youtubers:
    y["spotCount"] = spot_counts.get(y["name"], 0)

excluded = [
 {"name":"최자로드","channel":"CHOIZA ROAD - 최자로드 (@choizaroad_official)","subscribers":"약 6.78만","reason":"구독자 30만 명 미만(2026-12-20 기준)이라 메인 로스터에서 제외"},
 {"name":"입짧은햇님","channel":"입짧은햇님 (@hamzy_official)","subscribers":"약 162만","reason":"구독자 30만+ 이지만 집밥·배달 먹방 중심이어서 방문 식당(장소)을 확인할 수 있는 영상이 없어 제외"},
 {"name":"산적TV 밥굽남","channel":"산적TV 밥굽남 (@babgubnam)","subscribers":"약 115만","reason":"구독자 30만+ 이지만 집에서 직접 굽는·요리하는 콘텐츠 중심이어서 방문 식당 확인 불가로 제외"},
 {"name":"할매식당 Grandma's kitchen","channel":"할매식당","subscribers":"약 7만","reason":"구독자 30만 미만"},
 {"name":"잡식맨 JOBXICMAN","channel":"잡식맨 JOBXICMAN","subscribers":"약 21만","reason":"구독자 30만 미만"},
 {"name":"살찐삼촌 이장우","channel":"살찐삼촌 이장우","subscribers":"약 12만","reason":"구독자 30만 미만"},
]

meta = {
 "title": "유튜버 맛집 — 유튜브에서 유튜버가 다녀간 실제 식당",
 "generatedAt": datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).isoformat(timespec="seconds"),
 "criteria": {"subscribers":"유튜브 공개 구독자 30만 명 이상 채널(사용자 지정: 이자반·떵개떵 포함)","verification":"모든 항목은 (1) 실제 유튜브 영상·채널 확인(oEmbed/YouTube 검색), (2) 카카오 로컬 검색(카카오맵)으로 상호·주소·좌표 확인을 모두 통과"},
 "totalSpots": len(spots),
 "youtuberCount": len([y for y in youtubers if y["spotCount"]>0]),
 "countsByYoutuber": dict(spot_counts),
 "youtubers": youtubers,
 "excludedYoutubers": excluded,
 "timestampPolicy": "timestampSec·timestampLabel은 (a) 유튜브 설명란 타임라인(챕터) 또는 (b) 가자고(gajagoapp)에 표기된 등장 시각이 확인된 경우에만 채움. 단독 식당 리뷰 영상은 0(00:00). 확인 불가한 경우 null(추측 금지).",
 "sources": {
   "kakaoLocal": "https://yongho-zeta.vercel.app/api/places (카카오 로컬 프록시)로 상호·주소·좌표·전화·영업시간 조회",
   "gajagoapp": "https://gajagoapp.com 채널 페이지(식당·영상ID·타임스탬프)",
   "youtube": "YouTube oEmbed / YouTube 검색 / 영상 설명란(RSS·페이지)"
 }
}

os.makedirs(os.path.dirname(OUT), exist_ok=True)
json.dump({"meta": meta, "spots": spots}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("spots:", len(spots))
for y in youtubers: print(f"  {y['name']}: {y['spotCount']}")
print("ts known:", sum(1 for s in spots if s['timestampSec'] not in (None,)), "ts>0:", sum(1 for s in spots if s['timestampSec']))
print("dupe ids:", [(k,v) for k,v in cnt.items() if v>1])
print("missing lat/lng:", sum(1 for s in spots if s['lat'] is None))
