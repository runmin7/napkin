// 독립된 AI 설정 창.
//
// 여기서 [연결 테스트]를 통과한 항목만 기록되어 AI 대화창에서 선택할 수 있게 열리고,
// 아직 확인하지 않았거나 경로를 바꾼 항목은 미확인 상태로 남아 대화창에서 비활성화된다.

const PROVIDER_INFO = {
  gemini: { label: 'Gemini', defaultCmd: 'gemini' },
  claude: { label: 'Claude', defaultCmd: 'claude' },
  agy: { label: 'Antigravity (AGY)', defaultCmd: 'agy' },
};

const cards = document.querySelectorAll('.provider-card');
const turnsRange = document.getElementById('context-turns');
const turnsReadout = document.getElementById('turns-readout');
const providerTagEl = document.getElementById('selected-provider-tag');
const cmdInput = document.getElementById('cli-command');
const modelInput = document.getElementById('cli-model');
const timeoutInput = document.getElementById('timeout-sec');
const statusEl = document.getElementById('status-msg');
const testBtn = document.getElementById('test-btn');
const saveBtn = document.getElementById('save-btn');
const closeBtn = document.getElementById('close-btn');

function emptySlot() {
  return { command: '', model: '', verified: false, verifiedCommand: null };
}

let state = {
  provider: 'claude',
  contextTurns: 6,
  timeoutSec: 120,
  providers: {
    gemini: emptySlot(),
    claude: emptySlot(),
    agy: emptySlot(),
  },
};

function showStatus(text, isError = false) {
  statusEl.hidden = false;
  statusEl.className = isError ? 'ai-status-msg error' : 'ai-status-msg';
  statusEl.textContent = text;
}

function clearStatus() {
  statusEl.hidden = true;
  statusEl.textContent = '';
}

function updateTurnsLabel(turns) {
  const n = Number(turns) || 0;
  turnsReadout.textContent = n === 0 ? '0건 (단건만)' : `최근 ${n}건`;
}

function isSlotVerified(slot) {
  return Boolean(slot && slot.verified && slot.verifiedCommand !== null && slot.verifiedCommand === slot.command);
}

// 현재 화면 입력칸에 적힌 내용을 state 쪽 해당 provider 슬롯에 먼저 담아 둔다.
// 명령어가 테스트 통과 당시 값과 달라졌으면 검증 상태도 즉시 풀린다.
function syncInputsIntoState() {
  const current = state.providers[state.provider] || emptySlot();
  const nextCmd = cmdInput.value.trim();
  current.command = nextCmd;
  current.model = modelInput.value.trim();
  current.verified = Boolean(current.verified) && current.verifiedCommand !== null && current.verifiedCommand === nextCmd;
  if (!current.verified) current.verifiedCommand = null;
  state.providers[state.provider] = current;

  state.contextTurns = Number(turnsRange.value) || 0;
  const rawTimeout = timeoutInput.value.trim();
  state.timeoutSec = rawTimeout === '' ? null : Number(rawTimeout);
}

function paintCardBadges() {
  for (const card of cards) {
    const key = card.dataset.provider;
    card.classList.toggle('selected', key === state.provider);
    const badge = card.querySelector('.p-status');
    const verified = isSlotVerified(state.providers[key]);
    if (badge) {
      badge.textContent = verified ? '연결됨 ✓' : '미확인';
      badge.classList.toggle('ok', verified);
    }
  }
}

function paintForm() {
  const info = PROVIDER_INFO[state.provider] || PROVIDER_INFO.claude;
  paintCardBadges();

  turnsRange.value = String(state.contextTurns);
  updateTurnsLabel(state.contextTurns);

  providerTagEl.textContent = info.label;
  const providerCfg = state.providers[state.provider] || emptySlot();
  cmdInput.value = providerCfg.command || '';
  cmdInput.placeholder = `비워 두면 기본 명령어(${info.defaultCmd})를 PATH에서 자동 탐색합니다`;
  modelInput.value = providerCfg.model || '';

  timeoutInput.value =
    state.timeoutSec === null || state.timeoutSec === undefined || state.timeoutSec === ''
      ? ''
      : String(state.timeoutSec);
}

function applyLoadedAi(ai) {
  if (!ai) return;
  state = {
    provider: ai.provider || 'claude',
    contextTurns: typeof ai.contextTurns === 'number' ? ai.contextTurns : 6,
    timeoutSec: ai.timeoutSec,
    providers: {
      gemini: { ...emptySlot(), ...(ai.providers && ai.providers.gemini) },
      claude: { ...emptySlot(), ...(ai.providers && ai.providers.claude) },
      agy: { ...emptySlot(), ...(ai.providers && ai.providers.agy) },
    },
  };
  paintForm();
}

api.aiSettings.onData((payload) => {
  if (!payload || !payload.ai) return;
  applyLoadedAi(payload.ai);
});

for (const card of cards) {
  card.addEventListener('click', () => {
    syncInputsIntoState();
    state.provider = card.dataset.provider;
    paintForm();
    clearStatus();
  });
}

// 실행 경로를 고치면 테스트를 다시 거쳐야 하므로 카드 배지도 즉시 갱신한다.
cmdInput.addEventListener('input', () => {
  syncInputsIntoState();
  paintCardBadges();
});

turnsRange.addEventListener('input', () => {
  state.contextTurns = Number(turnsRange.value) || 0;
  updateTurnsLabel(state.contextTurns);
});

// 숫자 외의 문자는 들어가지 않게 걸러내고, 모두 지우면 placeholder('응답대기시간')가 그대로 드러난다.
timeoutInput.addEventListener('input', () => {
  const digitsOnly = timeoutInput.value.replace(/[^0-9]/g, '');
  if (timeoutInput.value !== digitsOnly) timeoutInput.value = digitsOnly;
});

testBtn.addEventListener('click', async () => {
  syncInputsIntoState();
  const providerKey = state.provider;
  const providerCfg = state.providers[providerKey] || emptySlot();
  testBtn.disabled = true;
  showStatus('로컬 CLI 연결을 확인하는 중입니다...');

  try {
    const res = await api.aiSettings.test({
      provider: providerKey,
      command: providerCfg.command,
      model: providerCfg.model,
    });

    if (res && res.ai) {
      // 맥락 건수·제한시간 등 화면에서 아직 저장 전이던 값만 유지한 채 검증 기록을 반영한다.
      const keepTurns = state.contextTurns;
      const keepTimeout = state.timeoutSec;
      applyLoadedAi(res.ai);
      state.contextTurns = keepTurns;
      state.timeoutSec = keepTimeout;
      state.provider = providerKey;
      paintForm();
    }

    if (res && res.ok) {
      showStatus(`✓ ${res.message} — 연결 완료로 기록되어 AI 대화창에서 선택할 수 있습니다.`);
    } else {
      showStatus(`⚠️ ${(res && res.message) || '연결 확인에 실패했습니다.'}`, true);
    }
  } catch {
    showStatus('⚠️ 연결 확인 중 오류가 발생했습니다.', true);
  } finally {
    testBtn.disabled = false;
  }
});

saveBtn.addEventListener('click', async () => {
  syncInputsIntoState();
  if (state.timeoutSec !== null && (state.timeoutSec < 10 || state.timeoutSec > 600)) {
    showStatus('⚠️ 응답 대기 제한 시간은 10초에서 600초 사이로 입력하거나 비워 두세요.', true);
    timeoutInput.focus();
    return;
  }

  const res = await api.aiSettings.save(state);
  if (res && res.ok) {
    if (res.ai) applyLoadedAi(res.ai);
    else paintForm();
    const verifiedNow = isSlotVerified(state.providers[state.provider]);
    showStatus(
      verifiedNow
        ? '✓ AI 설정을 저장했습니다.'
        : '✓ 설정을 저장했습니다. 대화창에서 이 AI를 선택하려면 [연결 테스트]를 완료해 주세요.'
    );
  } else {
    showStatus('⚠️ 설정을 저장하지 못했습니다.', true);
  }
});

closeBtn.addEventListener('click', () => api.aiSettings.close());

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    api.aiSettings.close();
  }
});

api.aiSettings.ready();
