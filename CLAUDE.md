# CLAUDE.md — 가는중인곳 (Claude Code용 짧은 엔트리)

이 저장소에서 작업하기 전에 **먼저 `AGENTS.md` 를 끝까지 읽으세요.** 구조·불변 규칙·환경변수·AI 모델 교체·배포·검증 체크리스트가 모두 그 문서에 있습니다.

핵심 요약:
- 빌드 없는 정적 사이트(`index.html` 단일 파일) + Vercel Serverless Functions(`api/*.js`). `main` push → Vercel 자동 배포.
- 라이브: https://ganeunjung-cyh.vercel.app · 저장소: https://github.com/choiyongho-git/Yongho
- 키·토큰·개인정보를 코드/문서/커밋에 절대 넣지 말 것. 키는 서버 `process.env` 에서만.
- LLM 키가 없거나 실패하면 기존 `smart-local` 답변으로 자동 폴백해야 한다(`api/lib/llm.js`). 기존 필드·동작 유지.
- 가짜 평점·리뷰·영업시간·사진 금지, `다른 조합` 0/6·전체 코스 카페 1곳·상권 중심 보정·숙소 공식사진·종료 행사/노이즈 필터 등 불변 규칙 유지.
- 검증: `node --check api/*.js api/lib/llm.js` + `node --test tests/llm.test.js`.

@AGENTS.md
