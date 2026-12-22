# AGENTS.md — 가는중인곳 (전국 놀거리 가이드)

> 어떤 AI 도구(ChatGPT · Claude Code · Cursor · Codex · GitHub Copilot 등)가 이 저장소를 열어도
> 바로 구조·규칙·환경변수·배포·검증 방법을 이해하고 이어서 작업할 수 있도록 정리한 인수인계 문서다.
> **작업 전에 이 파일을 끝까지 읽어라.** 값(키·토큰·비밀번호)은 절대 문서·코드·커밋에 쓰지 않는다.

## 0. 한눈에

| 항목 | 내용 |
|---|---|
| 서비스 | 전국 놀거리·맛집·카페·볼거리·행사·숙소·유튜버 맛집 가이드 (한국어, 모바일 우선) |
| 라이브 | https://ganeunjung-cyh.vercel.app |
| 저장소 | https://github.com/choiyongho-git/Yongho (기본 브랜치 `main`) |
| 스택 | 빌드 없는 정적 사이트(`index.html` 단일 파일, HTML/CSS/바닐라 JS 인라인) + Vercel Serverless Functions(`api/*.js`, Node CommonJS) + 정적 데이터(`data/`, `assets/`) |
| 배포 | `git push origin main` → Vercel 자동 배포. 수동: `npx vercel --prod` |
| 검증 | `node --check api/*.js api/lib/llm.js`, `node --test tests/llm.test.js` |

## 1. 절대 규칙 (깨면 안 되는 것)

1. **비밀값 금지**: 실제 API 키·토큰·비밀번호·개인정보를 코드·문서·예시·테스트·커밋에 넣지 않는다.
   서버 코드에서만 `process.env.*` 로 읽고, 브라우저(`index.html`)에 키를 심지 않는다.
   `.env.local` / `.env` 는 커밋하지 않는다(`.gitignore`).
2. **가짜 데이터 금지**: 조회되지 않은 평점·리뷰 수·영업시간·사진·행사 날짜를 만들어 표시하지 않는다.
   값이 없으면 `null`/미표시로 둔다. 실패한 API 호출은 화면을 깨지 않고 폴백한다.
3. **무키 동작 유지**: 지도/검색 키가 없어도, LLM 키가 없어도 앱이 동작해야 한다.
   - `/api/ask`: `KAKAO_REST_API_KEY` 가 없으면 503. 키가 있고 LLM 키가 없으면 `engine:"smart-local"` 규칙 기반 답변이 기본.
   - LLM(OpenAI·Gemini·Claude·커스텀)은 **선택 사항**이며, 타임아웃·4xx/5xx·잘못된 JSON·빈 답변이면 반드시 `smart-local` 로 폴백한다.
4. **코드 로직 불변 규칙** (실제 구현 위치와 함께 유지):
   - **상권 중심 보정**: `api/places.js` `resolveCenter()` → `refineCommercialCenter()`/`clusterCenterOf()`. 행정구역 기하학적 중심이 아니라 실제 음식점·카페가 밀집한 상권 좌표로 보정한다(읍·면·리 포함). `api/ask.js` `refineAreaCenter()` 도 동일 원칙.
   - **`다른 조합` 0/6**: `index.html` `buildCourse()` 의 `variant > 0` 규칙. 직전 조합 6곳은 아이디·상호 기준 완전 제외(겹침 0/6). 이력이 바닥나면 앞선 이력은 풀고 **직전 조합만 제외**해 재순환하며, 극소형(후보 12곳 미만)에서만 겹침을 최소화한다.
   - **`전체(cat=all)` 추천 코스 카페 최대 1곳**: `COURSE_CAP = {cafe:1, play:2, food:2, seeG:2, other:2}`, `allMix` 분기. 놀거리 2 · 맛집 1~2 · 볼거리그룹(전시·영화·공연·산책·행사) 1~2.
   - **개별 탭 120곳 + 거리 칩**: `/api/places` `limit` 최대 120(기본 80), 각 카드에 기준점 대비 거리 칩 표시.
   - **숙소**: `/api/photo` 는 `cat=stay` 요청을 `stay_official_only` 로 거부한다(웹 풍경 사진이 붙지 않도록). 숙소 사진은 카카오맵 panel3 공식 사진만. 숙소 3등급(`all/budget/mid/premium`)은 서로 자동 배제되며 `premium` 은 3성급 이상·리조트·풀빌라·특급 브랜드. 프리미엄 후보가 없으면 `premiumEmpty:true` + "3성급 이상 프리미엄 숙소가 없어요" 안내.
   - **지도 버튼**: 네이버지도가 기본 강조(`_mapPref = 'naver'`, localStorage), 구글지도 병행, 카카오맵 보조. 길찾기는 딥링크로 위임.
   - **종료 행사 필터 · PDF/과거연도 노이즈 차단**: `parseEventPeriod()` (KST 오늘 기준 `expired`), `pastBaseYearOf()`, `webResultNoise()` (`DOC_EXT_RE`·`webResultNoise`·`WEB_LISTICLE_RE`), 지자체 입찰/용역 공고 제외(`PROCURE_NOTICE_RE`). `localEventInRegion()` 으로 다른 시·구·군 행사가 섞이지 않게 한다.
   - **읍·면·리 프랜차이즈 감점 완화**: `ratingScoreOf(p, smallTown)` — `smallTown` 이면 `CHAIN_RE` 감점(-1.0)을 적용하지 않는다(도심에서만 완만한 감점). 소규모 동네 무평점 생활밀착 가게 가산(`_stapleBonus`) 유지.
   - **테마**: 기본 화이트(Toss풍) `:root`, 다크는 `[data-theme="dark"]`, 토글 저장 키 `localStorage['akg.theme']`.
   - **20~30대 타겟 필터**: 공공·복지·문화원·종교·유적·주차·홍보관 등 `YOUTH_DROP_RE` 제외, `FUN_PLAY_RE`(방탈출·보드게임·사격·VR·클라이밍·공방 등) 우선.
5. **빌드 도구 없음**: `index.html` 은 단일 파일 그대로 배포된다. 번들러·프레임워크·별도 JS 파일로 쪼개지 말 것.

## 2. 디렉터리 / 아키텍처

```
all-korea-guide/
├── index.html            # 전체 프런트(HTML+CSS+JS 인라인, 시드 SPOTS 배열 포함). 화면: 🏠 추천(설정/결과)·📺 유튜버·🏨 숙소·🎰 룰렛·✨ AI·보관함
├── api/
│   ├── places.js         # GET /api/places — 지도/검색 실시간 프록시 (카카오 로컬 + 네이버 검색 훅 + Google Places 훅)
│   ├── ask.js            # POST /api/ask — AI 질문. 지역 파싱→실시간 검색→교차검증→smart-local 답변→(선택) LLM 답변
│   ├── photo.js          # GET /api/photo — 장소 사진 검색 프록시 (카카오 이미지 검색, stay 공식사진 전용)
│   ├── youtuber.js       # GET /api/youtuber — 유튜버 맛집 실시간 검색(YouTube ytInitialData → 카카오 검증 → panel3)
│   └── lib/llm.js        # (공용 규약) LLM 프로바이더 어댑터 — OpenAI·Gemini·Anthropic·OpenAI 호환 custom·local
├── data/
│   └── youtuber-spots.json  # 유튜버 맛집 검증 데이터 728곳 · 31명 (meta + spots, 2026-12-20)
├── assets/               # 카테고리별 정적 대체 이미지 34개 (cafe/food/play/see …)
├── scripts/yt_food/      # 유튜버 맛집 조사·검증 Python 파이프라인 (수동 배치용, 배포와 무관). README 참고
├── architecture.md       # 초기 설계 조사 문서(2026-12-17). 일부 계획은 실제 구현과 다를 수 있음 → 동작은 코드 기준
├── vercel.json           # functions.maxDuration (places 10s, ask 10s, youtuber 20s), 캐시 헤더
├── robots.txt / sitemap.xml
└── tests/llm.test.js     # 프로바이더 어댑터 단위 테스트 (Mock fetch)
```

### 화면/요청 흐름
- 첫 화면 `🏠 추천`(`state.screen = 'setup'`): 지역·언제(지금/여행)·인원·카테고리 선택 → `renderResult()` → `GET /api/places?...` 로 실시간 장소 수집(RT 상태) → 카드 목록·추천 코스(`buildCourse`)·룰렛 등.
- `✨ AI`(`#s-ai`, `renderAI/askAI`): `POST /api/ask` body `{question, context:{regionName,lat,lng,party,radius,timeStr}, history}`. 응답 `{ok, engine, provider, model, fallback, answer, area, places, generatedAt}`.
- `📺 유튜버`: `loadYouTube()` → `data/youtuber-spots.json` + `GET /api/youtuber?q=이름`.
- `🏨 숙소`: `GET /api/places?q=지역&cat=stay&tier=all|budget|mid|premium` + `GET /api/photo?q=...&cat=stay`(거부됨 → panel3 공식사진만).
- `🎰 룰렛`: 클라이언트 계산(극한 룰렛/구슬 룰렛/전국 다트). 서버 호출 없음.

### 주요 응답 필드
- `/api/places`: `ok, query, kw, cat, tier, mode, center, radius, usedRadius, expanded, smallTown, count, rawCount, admin, provider('naver'|'kakao-temporary'), providerLabel, naverConnected, commercialRefined, ratedCount, hoursCount, premiumEmpty, ratingInfo, hoursInfo, refInfo, generatedAt, places[]`.
  - `places[]`: `id, rank, cat, name, sub, addr, lat, lng, distance, rating(null 가능), reviewCount, reviews[], blogReviewCount, hoursText, breakText, isOpenNow, openStatusText, openInfo, photoUrl, hotelGrade, stayTags, stayFacilities, stayTier, badges[], verifyBadges[], govCerts[], place_url, url, phone, ...`
  - `provider`: 네이버 검색 API 키(NCP API HUB 또는 기존 openapi)가 설정되면 `naver`, 없으면 `kakao-temporary`(카카오 로컬 임시 경로). 네이버 지역검색에는 별점이 없어 별점을 지어내지 않고 블로그 리뷰 수 등을 표시.
- `/api/ask`: `places[]` 항목은 위 필드 중 평점·리뷰·영업시간·배지·이유(`reason`) 포함.
- `/api/youtuber`: `{ok, q, channel:{name,handle,url,subscribers}|null, videos[], places[], notice, generatedAt}`.

## 3. 환경변수 (이름과 용도만 — 값 금지)

`.env.example` 을 참고해 Vercel **Project Settings → Environment Variables** 에 넣는다. 로컬은 `.env.local`(커밋 금지).

| 변수 | 필수 | 사용처 | 용도 |
|---|---|---|---|
| `KAKAO_REST_API_KEY` | 현재 실서비스 필수 | places.js, ask.js, photo.js, youtuber.js | 카카오 로컬(주소·키워드·카테고리 검색, 역지오코딩) + 카카오맵 panel3 상세(평점·영업시간·리뷰·사진) + 카카오 이미지/블로그/웹 검색. 없으면 places/ask 503, photo `no_api_key`, youtuber 는 유튜브 후보만. |
| `NCP_API_KEY_ID` / `NCP_API_KEY` | 선택(권장) | places.js | NCP **NAVER API HUB** 검색 API 인증(`X-NCP-APIGW-API-KEY-ID`/`-KEY`, `naverapihub.apigw.ntruss.com/search/v1/{local|blog|webkr}`). 2026-07-30 기존 네이버 개발자센터 Search API 신규 중단 대응. 두 키가 모두 있으면 자동으로 네이버 경로 활성화. |
| `NAVER_API_HUB_KEY_ID` / `NAVER_API_HUB_KEY` | 선택 | places.js | 위 NCP 키의 별칭(같은 용도). |
| `NAVER_CLIENT_ID` / `NAVER_CLIENT_SECRET` | 선택(레거시) | places.js | 기존 `openapi.naver.com/v1/search/*` 호환. `NAVER_API_MODE=hub` 설정 시 두 값을 hub 키로 해석. |
| `NAVER_API_MODE` | 선택 | places.js | `hub` 이면 `NAVER_CLIENT_ID/SECRET` 을 NAVER API HUB 키로 사용. |
| `GOOGLE_PLACES_API_KEY` | 선택 | places.js | Google Places API (New) `places:searchText` 교차검증 훅. |
| `AI_PROVIDER` | 선택 | api/lib/llm.js (ask.js) | `auto`(기본) / `openai` / `gemini` / `anthropic` / `custom` / `local`. |
| `AI_MODEL` | 선택 | llm.js | 모델명 오버라이드(미설정 시 프로바이더 기본값). |
| `AI_BASE_URL` | 선택(custom만) | llm.js | OpenAI 호환 엔드포인트 기준 URL (예: `https://openrouter.ai/api/v1`, `https://.../v1`). |
| `AI_API_KEY` | 선택(custom만) | llm.js | custom 용 키(없으면 `OPENAI_API_KEY` 대체). |
| `OPENAI_API_KEY` | 선택 | llm.js | OpenAI 키. `OPENAI_MODEL`(레거시 모델명). |
| `GEMINI_API_KEY` | 선택 | llm.js | Google Gemini 키. `GEMINI_MODEL`(레거시 모델명). |
| `ANTHROPIC_API_KEY` | 선택 | llm.js | Anthropic Claude 키. `ANTHROPIC_MODEL`(선택). |
| `AI_TIMEOUT_MS` | 선택 | llm.js | LLM 타임아웃 ms, 기본 8000(100~9000 보정). `ask.js` maxDuration 10s 안에 폴백되도록 9000 초과 불가. |

> ⚠️ `KAKAO_REST_API_KEY` 같은 지도 키는 현재 `api/ask.js` 의 `places` 검색·`panel3` 조회에도 쓰인다.
> 키가 없을 때 `/api/ask` 가 503을 돌려주는 것은 의도된 동작(프런트에서 안내 문구 표시).

## 4. AI 모델 갈아끼우기 (Vercel 환경변수만으로 1분)

**원리**: `api/lib/llm.js` 가 `AI_PROVIDER` 와 존재하는 키를 보고 프로바이더를 고른다. 키가 없거나 실패하면 기존 `smart-local` 답변으로 자동 폴백(`engine:"smart-local"`, `provider:"local"`, `fallback:true`). `auto` 순서는 **Gemini → OpenAI → Anthropic → custom** (기존 동작 유지).

| 하고 싶은 것 | Vercel 환경변수에 넣을 것 | 비고 |
|---|---|---|
| 기본(무료 내장 엔진만) | 아무것도 안 넣음 (또는 `AI_PROVIDER=local`) | `smart-local` 규칙·실시간 카카오 검색 |
| OpenAI | `AI_PROVIDER=openai`, `OPENAI_API_KEY=<키>`, (선택) `AI_MODEL=gpt-4o-mini` | 기본 모델 `gpt-4o-mini` |
| Google Gemini | `AI_PROVIDER=gemini`, `GEMINI_API_KEY=<키>`, (선택) `AI_MODEL=gemini-2.5-flash` | 기본 모델 `gemini-2.5-flash` |
| Anthropic Claude | `AI_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=<키>`, (선택) `AI_MODEL=claude-3-5-haiku-latest` | 기본 모델 `claude-3-5-haiku-latest` |
| OpenAI 호환 API | `AI_PROVIDER=custom`, `AI_BASE_URL=https://.../v1`, `AI_API_KEY=<키>`, `AI_MODEL=<모델명>` | `AI_BASE_URL` 뒤에 `/chat/completions` 자동 보정 |
| 자동 선택 | `AI_PROVIDER=auto` 또는 생략 | 키가 있는 첫 프로바이더, 없으면 local |

**적용 순서**: Vercel → 프로젝트 → Settings → Environment Variables 에 추가/수정 → **Deployments → Redeploy** (환경변수는 새 배포부터 적용). push 없이도 Redeploy 가능.
**확인**: `POST /api/ask` 응답의 `engine`(`llm`/`smart-local`), `provider`, `model`, `fallback` 확인. 화면 AI 답변 하단에도 `✨ AI 답변 (OpenAI · gpt-4o-mini)` 형태로 표시된다.

## 5. 수정·검증 체크리스트

1. 서버 함수 문법: `node --check api/lib/llm.js api/places.js api/ask.js api/photo.js api/youtuber.js`
2. 단위 테스트: `node --test tests/llm.test.js` (프로바이더 선택·성공 4종·타임아웃·HTTP 오류·잘못된 JSON·무키 폴백·키 비노출)
3. 인라인 스크립트 문법: `index.html` 의 `<script>` 본문을 꺼내 `node --check` (또는 브라우저 콘솔 에러 0 확인)
4. 로컬 실행: `npx vercel dev`(권장, `.env.local` 에 키) 또는 `python3 -m http.server` 로 정적 화면만 확인(`/api` 미동작).
5. 배포: `git status` → `git add <파일>` → `git diff --cached` 로 비밀값·개인정보 0건 확인 → `git commit` → `git push origin main` → Vercel 자동 배포.
6. 배포 후 스모크:
   - `curl -s -o /dev/null -w "%{http_code}" https://ganeunjung-cyh.vercel.app` → 200
   - `curl -s "https://ganeunjung-cyh.vercel.app/api/places?q=연희동&cat=all&limit=10"` → `ok:true`, `count>0`
   - `curl -s -X POST https://ganeunjung-cyh.vercel.app/api/ask -H 'Content-Type: application/json' -d '{"question":"연남동 카페"}'` → HTTP 200, `ok:true`, `engine`, `provider`, `fallback`, `answer` 확인
   - 모바일 390px: 첫 화면 로드, 콘솔 에러 0, 테마 토글, AI 질문 1회, 카드 거리 칩·지도 버튼 확인.

## 6. 자주 하는 실수 방지

- ❌ `index.html` 에 API 키를 넣거나, `.env*` 를 커밋. → 서버 `process.env` 만 사용, `.env.local` 은 ignore.
- ❌ LLM 실패 시 500을 내거나 `smart-local` 답변을 깨뜨림. → `llm.generate()` 는 예외를 삼키고 `{text:'',provider:'local',fallback:true}` 반환. 핸들러는 항상 200 + `smart-local` 폴백.
- ❌ 에러 원문·키·업스트림 응답을 클라이언트에 노출. → 응답 메타는 `provider/model/fallback` 만.
- ❌ 가짜 별점·리뷰·영업시간 생성, 미조회 값을 4.0 등으로 채움. → `null` 유지. 네이버 모드에서는 별점을 아예 지어내지 않음.
- ❌ `다른 조합`/카페 1곳/상권 보정/종료 행사·노이즈 필터/숙소 공식사진 원칙을 "개선"이라며 제거.
- ❌ `api/places.js`·`api/ask.js` maxDuration 10s 를 넘기게 외부 타임아웃을 길게 늘림. LLM 타임아웃은 `AI_TIMEOUT_MS`(≤9000)로.
- ❌ `_research/`, 임시 스크린샷, 로컬 로그를 커밋에 섞음. (`.gitignore` 확인)
- ❌ `data/youtuber-spots.json` 은 검증된 실데이터만 수록 — 손으로 임의 항목 추가 금지.

## 7. 최근 변경 요약

- LLM 프로바이더 어댑터(`api/lib/llm.js`) 추가: `AI_PROVIDER`/`AI_MODEL`/`AI_BASE_URL`/`AI_API_KEY`/`OPENAI_API_KEY`/`GEMINI_API_KEY`/`ANTHROPIC_API_KEY`/`AI_TIMEOUT_MS` 지원, 실패 시 기존 `smart-local` 자동 폴백. `/api/ask` 응답에 `provider`, `model`, `fallback` 메타 추가(기존 필드 유지).
- AI 질문 입력 길이 제한(질문 500자, 히스토리 메시지 400자, 컨텍스트 문자열 상한) 추가.
- 인수인계 문서(`AGENTS.md`, `CLAUDE.md`, `README.md`, `.env.example`) 정비.
