# 유튜버 맛집 데이터 조사 스크립트 (2026-12-20, v2 대규모 확장)

산출물: `all-korea-guide/data/youtuber-spots.json` (meta + spots, 총 728곳 · 31명)

## v2 수집·검증 흐름 (2026-12-20 확장)
1. `gajago_fetch.py` — 가자고(gajagoapp.com) 채널 페이지에서 식당명·주소·메뉴·영상ID·등장 타임스탬프 파싱 (10만+ 채널)
2. `build_extra.py` — 가자고에 캐시된 채널 외 추가 채널(홍석천이원일·섬마을훈태TV·요정재형) 후보 수동 정리
3. `verify_oembed.py` / `verify_videos.py` — YouTube oEmbed → 실패 시 YouTube 검색(ID/제목)으로 영상 실존·채널 일치 확인
4. `verify_kakao_all.py` — 사이트 Vercel 프록시 `/api/places`(카카오 로컬 API)로 후보 식당 상호·주소·좌표 검증 (캐시·병렬)
5. `naver_util.py` — 네이버지도 1차 폐업 검증·별점 수집
   - `m.map.naver.com/search` SSR JSON에서 장소 id·상호·주소·좌표 파싱 후 상호/주소/좌표 매칭
   - `m.place.naver.com/place/{id}/home` 의 `__APOLLO_STATE__`에서 `visitorReviewsScore`(방문자 별점)·`visitorReviewsTotal`(방문자 리뷰 수)·`businessStatusDescription.status`(영업 상태) 파싱
   - 요청 간 최소 간격(기본 1.6초, 대량 배치는 4초)으로 과도한 접근 제한(429) 방지
6. `verify_naver_unique.py` — 카카오 place id 기준 유니크 식당을 네이버지도에서 검색·상세 조회해 영업 중 확인 (중단 후 재개 가능)
7. `kakao_util.py` — 카카오맵 공개 상세 `place.map.kakao.com/places/panel3/{id}`에서 영업상태(`summary.status==Y`), 별점(`kakaomap_review.score_set.average_score`/`review_count`), 영업 헤드라인 파싱
8. `backfill_naver_detail.py` — 일시적 실패(429 등)한 네이버 상세를 다시 채움
9. `assemble_v2.py` — 최종 JSON 조립
   - 기존 158곳: 폐업(업종변경 등) 확인 1곳(`청년고기장수 광주 용봉점`) 제거 후 유지
   - 신규: YouTube·카카오·네이버 3중 검증 통과분 추가
   - 별점: **네이버 방문자 별점 우선**(`ratingSource:"naver"`), 네이버가 별점 비공개인 곳은 **카카오맵 별점 보완**(`ratingSource:"kakao"`), 둘 다 없으면 `rating:null`
   - `reviewCount`, `naverUrl`(`https://map.naver.com/p/entry/place/{id}`), `naverPlaceId`, `kakaoRating`, `kakaoReviewCount`, `naverStatus`, `kakaoStatus` 등 포함

## 원칙
- 영상·카카오·네이버에서 확인되지 않은 식당은 넣지 않는다.
- 폐업 여부는 네이버지도(검색 등록 여부·영업상태)와 카카오맵(panel3 존재·상태 Y) 양쪽 교차 확인. 별점은 실제 조회값만(가짜 별점 금지).
- timestampSec/timestampLabel은 유튜브 설명란 타임라인 또는 가자고 표기에서 확인된 경우만. 단독 식당 리뷰 영상은 0(00:00). 그 외 null.
- videoUrl: 타임스탬프가 있으면 `&t=<초>s`.
