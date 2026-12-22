# 🧭 가는중인곳 — 전국 놀거리 가이드

**라이브: https://ganeunjung-cyh.vercel.app**

대한민국 전 지역(대도시 + 읍·면·리 외진 곳까지)에서 20~30대가 실제로 갈 만한
**카페 · 맛집 · 이색 놀거리 · 볼거리 · 진행 중 행사 · 숙소 · 유튜버 맛집**을 찾아 주는
모바일 우선 웹 가이드입니다. 지역만 고르면 실시간 지도/검색 데이터로 장소를 모으고,
블루리본·지자체·지도·인스타 교차 검증 배지, 추천 코스, 극한 룰렛, ✨ AI 질문까지 제공합니다.

## 기술 구조

- **빌드 없는 정적 사이트**: `index.html` 단일 파일에 HTML·CSS·바닐라 JS 인라인 (시드 장소 데이터 `SPOTS` 포함).
- **Vercel Serverless Functions** (Node CommonJS):
  - `api/places.js` — `/api/places` 지도·검색 실시간 프록시 (카카오 로컬 + 네이버 검색 API 훅 + Google Places 훅, 실시간 행사·전시 보강, 교차 검증, 숙소 3등급)
  - `api/ask.js` — `/api/ask` ✨ AI 질문 (지역·조건 파싱 → 실시간 검색 → 교차 검증 → 규칙 기반 `smart-local` 답변, LLM 키가 있으면 LLM 답변)
  - `api/photo.js` — `/api/photo` 장소 사진 검색 프록시 (숙소는 공식 panel3 사진만)
  - `api/youtuber.js` — `/api/youtuber` 유튜버 맛집 실시간 검색
  - `api/lib/llm.js` — LLM 프로바이더 어댑터 (OpenAI · Gemini · Anthropic · OpenAI 호환 custom · local)
- **정적 데이터**: `data/youtuber-spots.json` (유튜버 맛집 728곳 · 31명), `assets/` 대체 이미지.
- **조사 스크립트**: `scripts/yt_food/` (Python, 배포와 무관한 수동 배치).
- **설계 메모**: `architecture.md` (초기 조사 문서 — 현재 동작은 코드 기준).

## 배포

- `main` 브랜치에 `git push` → Vercel 자동 배포 (`vercel.json` 포함).
- 수동 배포: `npx vercel --prod`
- 라이브 확인: https://ganeunjung-cyh.vercel.app

## 환경변수 & AI 모델 교체 (요약)

모든 변수는 Vercel **Project Settings → Environment Variables** 에 넣고 Redeploy 하면 적용됩니다.
전체 목록과 설명은 `.env.example` / `AGENTS.md` 를 보세요. **실제 키는 절대 저장소에 커밋하지 마세요.**

| 하고 싶은 것 | 넣을 변수 |
|---|---|
| 기본 (LLM 없이 무료 내장 엔진) | 아무것도 안 넣음 (또는 `AI_PROVIDER=local`) |
| OpenAI | `AI_PROVIDER=openai`, `OPENAI_API_KEY=<키>`, (선택) `AI_MODEL=gpt-4o-mini` |
| Google Gemini | `AI_PROVIDER=gemini`, `GEMINI_API_KEY=<키>`, (선택) `AI_MODEL=gemini-2.5-flash` |
| Anthropic Claude | `AI_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=<키>`, (선택) `AI_MODEL=claude-3-5-haiku-latest` |
| OpenAI 호환 API | `AI_PROVIDER=custom`, `AI_BASE_URL=https://.../v1`, `AI_API_KEY=<키>`, `AI_MODEL=<모델>` |
| 자동 선택(기본) | `AI_PROVIDER=auto` 또는 생략 — Gemini → OpenAI → Anthropic → custom 순서, 없으면 local |

지도·검색 기능에는 `KAKAO_REST_API_KEY` 가 필요하며, 네이버 검색 API(NCP NAVER API HUB) · Google Places · LLM 키는 모두 선택 사항입니다.
LLM 호출이 실패·타임아웃되면 기존 `smart-local` 답변으로 자동 폴백하므로 키가 없어도 앱은 그대로 동작합니다.

## 검증

```bash
node --check api/lib/llm.js api/places.js api/ask.js api/photo.js api/youtuber.js
node --test tests/llm.test.js
```

배포 후:

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://ganeunjung-cyh.vercel.app
curl -s "https://ganeunjung-cyh.vercel.app/api/places?q=연희동&cat=all&limit=10"
curl -s -X POST https://ganeunjung-cyh.vercel.app/api/ask \
  -H 'Content-Type: application/json' -d '{"question":"연남동 카페"}'
```

## 이어서 개발하는 AI에게

**`AGENTS.md` 를 먼저 읽으세요.** (Claude Code 는 `CLAUDE.md` → `AGENTS.md` 로 연결됨)
불변 규칙(상권 중심 보정, `다른 조합` 0/6, 전체 코스 카페 최대 1곳, 숙소 공식사진 전용, 종료 행사/노이즈 필터, 가짜 데이터 금지 등)을 지켜 주세요.

> 이 서비스의 추천·평점·영업시간은 참고용이며 방문 전 지도·매장에서 다시 확인해야 합니다.
