'use strict';
/* 프로바이더 어댑터 단위 테스트 (Mock fetch · 외부 네트워크 없음)
   실행: node --test tests/llm.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const llm = require('../api/lib/llm');

const ENV_KEYS = ['AI_PROVIDER', 'AI_MODEL', 'AI_BASE_URL', 'AI_API_KEY', 'AI_TIMEOUT_MS',
  'OPENAI_API_KEY', 'OPENAI_MODEL', 'GEMINI_API_KEY', 'GEMINI_MODEL',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'CUSTOM_MODEL'];

function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}

function jsonResponse(obj, ok = true, status = 200) {
  return {
    ok, status,
    async json() { return obj; },
    async text() { return JSON.stringify(obj); }
  };
}

test.beforeEach(() => {
  clearEnv();
  delete global.fetch;
});

test.after(() => { clearEnv(); });

test('키가 없으면 provider=local, configured=false', () => {
  const cfg = llm.resolveConfig();
  assert.equal(cfg.provider, 'local');
  assert.equal(cfg.configured, false);
  assert.equal(llm.isConfigured(), false);
  const pub = llm.publicConfig();
  assert.deepEqual(pub, { provider: 'local', model: null, configured: false, requested: 'auto' });
});

test('auto 우선순위: Gemini → OpenAI → Anthropic → custom', () => {
  process.env.GEMINI_API_KEY = 'g-key';
  process.env.OPENAI_API_KEY = 'o-key';
  assert.equal(llm.resolveConfig().provider, 'gemini');
  delete process.env.GEMINI_API_KEY;
  assert.equal(llm.resolveConfig().provider, 'openai');
  delete process.env.OPENAI_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'a-key';
  assert.equal(llm.resolveConfig().provider, 'anthropic');
  delete process.env.ANTHROPIC_API_KEY;
  process.env.AI_BASE_URL = 'https://example.test/v1';
  process.env.AI_API_KEY = 'c-key';
  assert.equal(llm.resolveConfig().provider, 'custom');
});

test('AI_PROVIDER 명시 선택과 모델 오버라이드', () => {
  process.env.OPENAI_API_KEY = 'o-key';
  process.env.ANTHROPIC_API_KEY = 'a-key';
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_MODEL = 'claude-test-model';
  const cfg = llm.resolveConfig();
  assert.equal(cfg.provider, 'anthropic');
  assert.equal(cfg.model, 'claude-test-model');

  process.env.AI_PROVIDER = 'local';
  assert.equal(llm.resolveConfig().provider, 'local');
  assert.equal(llm.isConfigured(), false);

  /* custom 은 base URL 이 없으면 선택되지 않는다 */
  process.env.AI_PROVIDER = 'custom';
  assert.equal(llm.resolveConfig().provider, 'local');
  process.env.AI_BASE_URL = 'https://example.test/v1';
  process.env.AI_API_KEY = 'c-key';
  assert.equal(llm.resolveConfig().provider, 'custom');
});

test('OpenAI 호출 성공: URL·헤더·본문·응답 파싱', async () => {
  process.env.OPENAI_API_KEY = 'o-test-key';
  let seen = null;
  global.fetch = async (url, init) => {
    seen = { url, init };
    return jsonResponse({ choices: [{ message: { role: 'assistant', content: '안녕하세요' } }] });
  };
  const out = await llm.generate({
    system: '시스템',
    messages: [{ role: 'user', content: '질문' }],
    maxTokens: 300, temperature: 0.2
  });
  assert.equal(out.ok, true);
  assert.equal(out.text, '안녕하세요');
  assert.equal(out.provider, 'openai');
  assert.equal(out.model, 'gpt-4o-mini');
  assert.equal(out.fallback, false);
  assert.equal(seen.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(seen.init.headers.Authorization, 'Bearer o-test-key');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, 'gpt-4o-mini');
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].content, '질문');
  assert.equal(body.max_tokens, 300);
});

test('Gemini 호출 성공: URL·systemInstruction·parts 파싱', async () => {
  process.env.GEMINI_API_KEY = 'g-test-key';
  let seen = null;
  global.fetch = async (url, init) => {
    seen = { url, init };
    return jsonResponse({ candidates: [{ content: { parts: [{ text: '제미나이 ' }, { text: '답변' }] } }] });
  };
  const out = await llm.generate({ system: '시스템', messages: [{ role: 'user', content: '질문' }] });
  assert.equal(out.ok, true);
  assert.equal(out.text, '제미나이 답변');
  assert.equal(out.provider, 'gemini');
  assert.equal(out.model, 'gemini-2.5-flash');
  assert.match(seen.url, /models\/gemini-2\.5-flash:generateContent\?key=g-test-key/);
  const body = JSON.parse(seen.init.body);
  assert.equal(body.systemInstruction.parts[0].text, '시스템');
  assert.equal(body.contents[0].role, 'user');
  assert.equal(body.contents[0].parts[0].text, '질문');
});

test('Anthropic 호출 성공: x-api-key·anthropic-version·content 파싱', async () => {
  process.env.ANTHROPIC_API_KEY = 'a-test-key';
  let seen = null;
  global.fetch = async (url, init) => {
    seen = { url, init };
    return jsonResponse({ content: [{ type: 'text', text: '클로드 답변' }] });
  };
  const out = await llm.generate({ system: '시스템', messages: [{ role: 'user', content: '질문' }] });
  assert.equal(out.ok, true);
  assert.equal(out.text, '클로드 답변');
  assert.equal(out.provider, 'anthropic');
  assert.equal(out.model, 'claude-3-5-haiku-latest');
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init.headers['x-api-key'], 'a-test-key');
  assert.equal(seen.init.headers['anthropic-version'], '2023-06-01');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.system, '시스템');
  assert.equal(body.messages[0].role, 'user');
});

test('custom(OpenAI 호환) 호출 성공: AI_BASE_URL 정규화', async () => {
  process.env.AI_PROVIDER = 'custom';
  process.env.AI_BASE_URL = 'https://my-llm.example/openai/v1/';
  process.env.AI_API_KEY = 'custom-key';
  process.env.AI_MODEL = 'my-model';
  let seen = null;
  global.fetch = async (url, init) => {
    seen = { url, init };
    return jsonResponse({ choices: [{ message: { content: '커스텀 답변' } }] });
  };
  const out = await llm.generate({ system: 'S', messages: [{ role: 'user', content: 'Q' }] });
  assert.equal(out.ok, true);
  assert.equal(out.text, '커스텀 답변');
  assert.equal(out.provider, 'custom');
  assert.equal(out.model, 'my-model');
  assert.equal(seen.url, 'https://my-llm.example/openai/v1/chat/completions');
  assert.equal(seen.init.headers.Authorization, 'Bearer custom-key');

  assert.equal(llm._internal.customChatUrl('https://a.test'), 'https://a.test/v1/chat/completions');
  assert.equal(llm._internal.customChatUrl('https://a.test/v1/chat/completions'), 'https://a.test/v1/chat/completions');
});

test('타임아웃 시 로컬 폴백 (provider=local, fallback=true)', async () => {
  process.env.OPENAI_API_KEY = 'o-test-key';
  process.env.AI_TIMEOUT_MS = '100';
  global.fetch = () => new Promise(() => { /* never resolves */ });
  const started = Date.now();
  const out = await llm.generate({ system: 'S', messages: [{ role: 'user', content: 'Q' }] });
  assert.ok(Date.now() - started < 2000);
  assert.equal(out.ok, false);
  assert.equal(out.text, '');
  assert.equal(out.provider, 'local');
  assert.equal(out.model, null);
  assert.equal(out.fallback, true);
  assert.equal(out.code, 'timeout');
});

test('HTTP 4xx/5xx · 잘못된 JSON · 빈 답변 → 폴백', async () => {
  process.env.OPENAI_API_KEY = 'o-test-key';

  global.fetch = async () => jsonResponse({ error: 'nope' }, false, 500);
  let out = await llm.generate({ system: 'S', messages: [{ role: 'user', content: 'Q' }] });
  assert.equal(out.ok, false);
  assert.equal(out.provider, 'local');
  assert.equal(out.fallback, true);
  assert.equal(out.code, 'http_error');

  global.fetch = async () => ({ ok: true, status: 200, async json() { throw new Error('bad json'); } });
  out = await llm.generate({ system: 'S', messages: [{ role: 'user', content: 'Q' }] });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'bad_json');
  assert.equal(out.provider, 'local');

  global.fetch = async () => jsonResponse({ choices: [{ message: { content: '   ' } }] });
  out = await llm.generate({ system: 'S', messages: [{ role: 'user', content: 'Q' }] });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'empty_answer');
  assert.equal(out.fallback, true);

  global.fetch = async () => { throw new Error('network down'); };
  out = await llm.generate({ system: 'S', messages: [{ role: 'user', content: 'Q' }] });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'network');
  assert.equal(out.provider, 'local');
});

test('키가 없으면 fetch 를 호출하지 않고 즉시 로컬 폴백', async () => {
  let called = 0;
  global.fetch = async () => { called++; return jsonResponse({}); };
  const out = await llm.generate({ system: 'S', messages: [{ role: 'user', content: 'Q' }] });
  assert.equal(called, 0);
  assert.equal(out.ok, false);
  assert.equal(out.provider, 'local');
  assert.equal(out.model, null);
  assert.equal(out.fallback, true);
  assert.equal(out.code, 'no_provider');
});

test('publicConfig 는 키·URL 을 노출하지 않는다', () => {
  process.env.OPENAI_API_KEY = 'SECRET-SHOULD-NOT-APPEAR';
  process.env.AI_BASE_URL = 'https://secret-base.test/v1';
  const pub = llm.publicConfig();
  const s = JSON.stringify(pub);
  assert.equal(s.includes('SECRET-SHOULD-NOT-APPEAR'), false);
  assert.equal(s.includes('secret-base'), false);
});

test('입력 정리: 긴 메시지·연속 역할 병합·첫 메시지 user', () => {
  const msgs = llm._internal.cleanMessages([
    { role: 'assistant', content: '앞선 인사' },
    { role: 'user', content: '하나' },
    { role: 'user', content: '둘' },
    { role: 'assistant', content: 'x'.repeat(5000) }
  ]);
  assert.equal(msgs[0].role, 'user');
  assert.equal(msgs[0].content, '하나\n둘');
  assert.equal(msgs[msgs.length - 1].content.length, 4000);
});
