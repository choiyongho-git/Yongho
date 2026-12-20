# 유튜버 맛집 데이터 조사 스크립트 (2026-12-20)

산출물: `all-korea-guide/data/youtuber-spots.json` (meta + spots)

## 수집·검증 흐름
1. `gajago_fetch.py` — 가자고(gajagoapp.com) 채널 페이지에서 식당명·주소·메뉴·영상ID·등장 타임스탬프 파싱 (구독자 30만+ 채널만 채택)
2. `step_a_gajago_select.py` — 채널별 상한을 두고 후보 선별
3. `build_candidates_other.py` — 가자고에 없는 채널(이자반·떵개떵·야식이·떡볶퀸·정육왕·백종원)의 유튜브 영상 설명란/제목/RSS에서 후보 작성
4. `verify_videos.py` — YouTube oEmbed → 실패 시 YouTube 검색(ID/제목)으로 영상 실존·채널 일치 확인
5. `verify_kakao.py` / `verify_kakao2.py` — 사이트 Vercel 프록시 `/api/places`(카카오 로컬 API)로 상호·주소·좌표·전화·영업시간 검증
6. `assemble.py` — 최종 JSON 조립(수동 확인한 지점 보정 포함, 검증 실패 항목 제외)

## 원칙
- 영상·카카오 양쪽에서 확인되지 않은 식당은 넣지 않는다.
- timestampSec/timestampLabel은 유튜브 설명란 챕터 또는 가자고 표기에서 확인된 경우만. 단독 식당 리뷰 영상은 0(00:00). 그 외 null.
- videoUrl: 타임스탬프가 있으면 `&t=<초>s`를 붙인다.
