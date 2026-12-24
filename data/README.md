# 가는중인곳 — 인증·방송 맛집 데이터 (`data/`)

> 가이드(미쉐린·블루리본) · 방송(생활의 달인·백반기행·흑백요리사) · 유튜브(먹을텐데·또간집 등) · 공공인증(백년가게)을
> **한 곳에 모으고 중복 식당을 하나로 합친** 통합 데이터입니다.

## 파일 구성

| 파일 | 역할 |
| --- | --- |
| `verified-awards.json` | **정식(canonical) 통합 데이터.** 식당 1곳 = 레코드 1개, 여러 인증은 `awards` / `mediaAppearances` 배열로 병합 |
| `blueribbon.json` | 블루리본 서베이 보기용 호환 파일 (`verified-awards.json`에서 같은 스크립트로 생성) |
| `michelin.json` | 미쉐린 가이드 보기용 호환 파일 (같은 스크립트로 생성) |
| `youtuber-spots.json` | 기존 유튜버 맛집 728곳 원본 (2026-12-20 검증). 통합 데이터의 유튜브 항목은 이 파일을 그대로 재사용 |

### 생성 방법 (재현 가능)

```bash
python3 scripts/awards/build_awards_data.py
```

- 원본 목록: `scripts/awards/curated.py` (미쉐린·블루리본 공식 발표), `scripts/awards/extras.py` (방송·공공인증), `scripts/awards/michelin_2026.json` (guide.michelin.com 2026 목록 파싱 결과)
- `blueribbon.json` · `michelin.json` · `verified-awards.json` 세 파일은 **같은 스크립트에서 동시에 생성**되므로 중복 편집하지 마세요. 수정은 `curated.py` / `extras.py`에서.

## 검증 규칙 (STRICT)

1. **지어내지 않는다.** 식당 이름·주소·등급·연도·영업시간은 공식 웹페이지·보도자료·공공데이터의 공개 목록에서 확인된 것만 수록합니다.
2. **출처 URL 필수.** 모든 award는 `sourceUrl`과 `verified: true`, `lastChecked`(마지막 확인일, `YYYY-MM-DD`)를 가집니다.
3. **폐업은 지운다.** 공식 공지·보도로 영업 종료가 확인된 식당은 데이터셋에서 제외하고 `AUDIT_LOG.md`에 이름·사유·출처를 남깁니다.
4. **확인 안 되면 단정하지 않는다.** 최근 공식 명단에 없는 식당은 `status: "확인필요"`, 최근 연도(2026/2027) 명단에 있으면 `"영업중"`.
5. **영업시간은 확인된 것만.** 공식 발간 목록·공개 기사에 적힌 경우에만 `hours` / `breakTime` / `closedDays`에 기록하고, 없으면 `null`.
6. **로그인·결제 우회 금지.** 블루리본 1·2리본 전체 명단처럼 로그인 후에만 보이는 데이터는 수집하지 않습니다.

## 스키마 — `verified-awards.json`

```jsonc
{
  "meta": {
    "schemaVersion": "1.0.0",
    "lastChecked": "2026-12-24",
    "totalRestaurants": 1184,
    "awardCountByCategory": { "가이드": 406, "유튜브": 728, "방송": 69, "공공인증": 88 },
    "countByYear": { "2020": 107, "...": 0, "2027": 61 },
    "multiAwardRestaurants": 89
  },
  "restaurants": [
    {
      "id": "aw-3c6e2d3a",          // 고유 id (aw- + 해시)
      "name": "밍글스",              // 식당 이름
      "region": "서울",              // 시·도 (서울/부산/경기/… 전국)
      "area": "강남구",              // 시·군·구 (없으면 "")
      "cuisine": "한식",             // 음식 종류 (없으면 null)
      "address": "서울 강남구 도산대로67길 19",
      "phone": null,
      "hours": "12:00~22:00 ...",   // 확인된 경우에만, 없으면 null
      "breakTime": null,            // 예: "브레이크 타임 15:00~18:00"
      "closedDays": null,           // 예: "매주 월요일 휴무"
      "naverMapUrl": "https://map.naver.com/p/search/...",
      "michelinUrl": "https://guide.michelin.com/kr/ko/...", // 없으면 null
      "status": "영업중",            // "영업중" | "확인필요"
      "lastChecked": "2026-12-24",
      "verified": true,
      "badgeCount": 4,
      "firstYear": 2020,
      "latestYear": 2027,
      "categories": ["가이드", "방송", "유튜브"],
      "awards": [                     // 가이드·공공인증
        {
          "category": "가이드",        // "가이드" | "공공인증"
          "source": "블루리본 서베이",  // "미쉐린 가이드" | "블루리본 서베이" | "중소벤처기업부 백년가게" …
          "label": "블루리본",         // UI 배지 이름 (미쉐린/블루리본/백년가게 …)
          "distinction": "3리본",      // 3리본·2리본·새 맛집 / 3스타·2스타·1스타·빕 구르망 / 백년가게
          "year": 2027,               // 가장 최근 연도
          "years": [2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027],
          "sourceUrl": "https://www.bluer.co.kr/magazine/675",
          "lastChecked": "2026-12-24",
          "status": "영업중",
          "verified": true
        }
      ],
      "mediaAppearances": [           // 방송·유튜브
        {
          "category": "유튜브",        // "방송" | "유튜브"
          "source": "유튜버 맛집",
          "label": "먹을텐데",         // 생생정보·생활의 달인·백반기행·흑백요리사·먹을텐데·또간집 …
          "distinction": "성시경의 먹을텐데",
          "year": 2026,
          "years": [2026],
          "sourceUrl": "https://www.youtube.com/watch?v=...",
          "lastChecked": "2026-12-24",
          "status": "영업중",
          "verified": true
        }
      ]
    }
  ]
}
```

### `blueribbon.json` / `michelin.json` (호환 파일)

공통: `id`, `name`, `region`, `area`, `cuisine`, `years[]`, `latestYear`, `status`, `naverMapUrl`, `sourceUrl`, `lastChecked`, `verified`.
- `blueribbon.json`: `distinction` (`3리본` | `2리본` | `새 맛집`), `ribbon` (3·2·0), `distinctionByYear`, `hours`·`breakTime`·`closedDays`
- `michelin.json`: `distinction` (歷代 최고 등급), `latestDistinction`, `distinctionByYear`, `michelinUrl`, `hours`

## 새 항목 추가 템플릿 (복사용)

새 식당을 **새로** 넣을 때는 `scripts/awards/extras.py`의 맞는 목록에 추가하고 `python3 scripts/awards/build_awards_data.py`를 다시 실행합니다.

```jsonc
{
  "id": "aw-새식당해시",
  "name": "식당이름",
  "region": "서울",
  "area": "마포구",
  "cuisine": "한식",
  "address": "서울 마포구 ... (지번)",
  "phone": "02-000-0000",
  "hours": "11:00~21:00 (브레이크 타임 15:00~17:00)",
  "breakTime": "브레이크 타임 15:00~17:00",
  "closedDays": "매주 월요일 휴무",
  "naverMapUrl": "https://map.naver.com/p/search/식당이름%20마포구",
  "michelinUrl": null,
  "status": "확인필요",            // 최근 공식 명단에 있으면 "영업중"
  "lastChecked": "2026-12-24",
  "verified": true,
  "awards": [
    {
      "category": "가이드",          // 가이드 | 공공인증
      "source": "블루리본 서베이",    // 출처 이름
      "label": "블루리본",
      "distinction": "1리본",
      "year": 2026,
      "years": [2026],
      "sourceUrl": "https://www.bluer.co.kr/magazine/...",
      "lastChecked": "2026-12-24",
      "status": "확인필요",
      "verified": true
    }
  ],
  "mediaAppearances": []
}
```

> ⚠️ `verified: true`는 **공식 공개 페이지에서 직접 확인한 경우에만** 붙입니다. 확인하지 못한 값은 추가하지 마세요.
