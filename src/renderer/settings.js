// 통합 환경 설정 창 (저장 위치 · 단축키 · AI 연결).

import { SHORTCUT_LABELS } from '../../shared/shortcut-labels.js';
import { captureShortcut, prettyAccelerator, isCapturing } from './keycapture.js';

/* ================================================================ 탭 전환 */

const navButtons = [...document.querySelectorAll('.nav-item[data-tab]')];
const tabPanels = [...document.querySelectorAll('.tab-panel[data-panel]')];

function selectTab(tabName) {
  const valid = navButtons.some((btn) => btn.dataset.tab === tabName) ? tabName : 'storage';
  for (const btn of navButtons) {
    const active = btn.dataset.tab === valid;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  for (const panel of tabPanels) {
    panel.hidden = panel.dataset.panel !== valid;
  }
}

for (const btn of navButtons) {
  btn.addEventListener('click', () => selectTab(btn.dataset.tab));
}

api.settings.onSelectTab((tab) => {
  if (tab) selectTab(tab);
});

for (const closeBtn of document.querySelectorAll('.js-close-settings')) {
  closeBtn.addEventListener('click', () => api.settings.close());
}

function setBanner(el, text, isError = false) {
  el.hidden = false;
  el.className = isError ? 'status-banner error' : 'status-banner';
  el.textContent = text;
}

function clearBanner(el) {
  el.hidden = true;
  el.textContent = '';
}

/* ================================================================ 1. 저장 위치 */

const activeTagEl = document.getElementById('active-tag');
const activeCountEl = document.getElementById('active-count');
const activeDirEl = document.getElementById('active-dir');
const openActiveDirBtn = document.getElementById('open-active-dir-btn');
const pathInput = document.getElementById('custom-path');
const previewInfoEl = document.getElementById('preview-info');
const pickBtn = document.getElementById('pick-btn');
const resetBtn = document.getElementById('reset-btn');
const storageStatusEl = document.getElementById('storage-status');
const storageSaveBtn = document.getElementById('storage-save-btn');

let defaultPath = '';
// 마지막으로 적용된 메모 폴더 값. 입력칸이 이 값 그대로일 때만 새 값으로 바꿔 쓴다.
// AI 문서 폴더를 적용해도 저장 위치 화면이 다시 그려지는데, 그때 아직 적용하지 않은 메모 폴더 입력을 지우지 않게 한다.
let appliedMemoPath = null;

function paintCurrentStorage(payload, { force = false } = {}) {
  defaultPath = payload.defaultPath || '';
  activeTagEl.textContent = payload.isDefault ? '기본 폴더' : '직접 지정한 폴더';
  const count = payload.activeInfo ? payload.activeInfo.noteCount : 0;
  activeCountEl.textContent = `메모 ${count.toLocaleString('ko-KR')}개`;
  activeDirEl.textContent = payload.activeDir || '';

  const nextPath = payload.customPath || '';
  if (force || appliedMemoPath === null || pathInput.value.trim() === appliedMemoPath) pathInput.value = nextPath;
  appliedMemoPath = nextPath;
  pathInput.placeholder = defaultPath
    ? `비워 두면 기본 폴더(${defaultPath}) 사용`
    : '비워 두면 내 PC 기본 폴더에 저장됩니다';
}

async function refreshStoragePreview() {
  const raw = pathInput.value.trim();
  const target = raw || defaultPath;
  if (!target) return;

  const info = await api.storage.inspect(target);
  const label = raw ? '변경할 폴더' : '기본 폴더';
  if (info.exists) {
    previewInfoEl.textContent = `✓ ${label} 확인됨 (${info.normalized}) · 메모 ${info.noteCount.toLocaleString('ko-KR')}개`;
    previewInfoEl.classList.add('ok');
  } else {
    previewInfoEl.textContent = `${label} — 아직 없는 폴더이며 저장 시 자동 생성됩니다 (${info.normalized || target})`;
    previewInfoEl.classList.remove('ok');
  }
}

api.storage.onData((payload) => {
  if (!payload) return;
  paintCurrentStorage(payload);
  refreshStoragePreview();
  paintAiDocs(payload);
});

let inspectTimer = null;
pathInput.addEventListener('input', () => {
  clearTimeout(inspectTimer);
  inspectTimer = setTimeout(refreshStoragePreview, 180);
});

openActiveDirBtn.addEventListener('click', () => {
  api.storage.openActiveDir();
});

pickBtn.addEventListener('click', async () => {
  const res = await api.storage.pickDir(pathInput.value.trim() || defaultPath);
  if (res && !res.canceled && res.path) {
    pathInput.value = res.path.toLowerCase() === defaultPath.toLowerCase() ? '' : res.path;
    refreshStoragePreview();
    clearBanner(storageStatusEl);
  }
});

resetBtn.addEventListener('click', () => {
  pathInput.value = '';
  refreshStoragePreview();
  setBanner(storageStatusEl, '입력값을 기본 폴더로 되돌렸습니다. [저장 위치 적용]을 누르면 반영됩니다.');
});

// [저장 위치 적용] 하나로 메모 폴더와 AI 문서 폴더를 함께 적용한다.
// AI 문서 폴더를 먼저 적용한다. 읽기만 하는 출처라 편집 중인 메모를 건드리지 않고, 폴더가 없으면
// 여기서 멈춰 메모 폴더도 바꾸지 않는다(한쪽만 적용된 어정쩡한 상태를 만들지 않는다).
// 바뀌지 않았으면 다시 적용하지 않는다. 적용할 때마다 폴더를 처음부터 다시 훑기 때문이다.
storageSaveBtn.addEventListener('click', async () => {
  storageSaveBtn.disabled = true;
  try {
    const aiDocsInput = aiDocsPathInput.value.trim();
    let aiDocsNote = '';
    if (aiDocsInput !== appliedAiDocsPath) {
      const aiRes = await api.storage.saveAiDocs(aiDocsInput);
      if (!aiRes || !aiRes.ok || !aiRes.payload) {
        setBanner(storageStatusEl, `⚠️ AI 문서 폴더: ${(aiRes && aiRes.reason) || '적용하지 못했습니다.'}`, true);
        return;
      }
      paintAiDocs(aiRes.payload, { force: true });
      aiDocsNote = aiRes.payload.aiDocsPath ? ' · AI 문서 폴더 적용됨' : ' · AI 문서 탭 사용 안 함';
    }

    const res = await api.storage.save({ customPath: pathInput.value.trim() });
    if (res && res.ok && res.payload) {
      paintCurrentStorage(res.payload, { force: true });
      refreshStoragePreview();
      setBanner(storageStatusEl, `✓ 저장 위치를 적용했습니다. (${res.payload.activeDir})${aiDocsNote}`);
    } else {
      const reason = (res && res.reason) || '저장 위치를 변경하지 못했습니다.';
      setBanner(storageStatusEl, `⚠️ ${reason}${aiDocsNote ? ` (AI 문서 폴더는 적용됨)` : ''}`, true);
    }
  } catch {
    setBanner(storageStatusEl, '⚠️ 저장 위치 변경 중 오류가 발생했습니다.', true);
  } finally {
    storageSaveBtn.disabled = false;
  }
});

/* ---------------------------------------------------------------- AI 문서 폴더 */

// 적용은 아래 [저장 위치 적용] 버튼이 메모 폴더와 함께 한다(위 storageSaveBtn).
const aiDocsTagEl = document.getElementById('ai-docs-tag');
const aiDocsPathInput = document.getElementById('ai-docs-path');
const aiDocsInfoEl = document.getElementById('ai-docs-info');
const aiDocsPickBtn = document.getElementById('ai-docs-pick-btn');
const aiDocsClearBtn = document.getElementById('ai-docs-clear-btn');

// 메모 폴더와 같은 이유로, 아직 적용하지 않은 입력은 남겨 둔다.
let appliedAiDocsPath = null;

function paintAiDocs(payload, { force = false } = {}) {
  const applied = payload.aiDocsPath || '';
  aiDocsTagEl.textContent = applied ? '사용 중' : '사용 안 함';
  const untouched = appliedAiDocsPath === null || aiDocsPathInput.value.trim() === appliedAiDocsPath;
  appliedAiDocsPath = applied;
  if (!force && !untouched) return;
  aiDocsPathInput.value = applied;
  refreshAiDocsPreview();
}

async function refreshAiDocsPreview() {
  const target = aiDocsPathInput.value.trim();
  if (!target) {
    aiDocsInfoEl.textContent = '비워 두면 AI 문서 탭을 쓰지 않습니다.';
    aiDocsInfoEl.classList.remove('ok');
    return;
  }
  const info = await api.storage.inspectAiDocs(target);
  if (info.exists) {
    const more = info.truncated ? ' 이상' : '';
    aiDocsInfoEl.textContent = `✓ 폴더 확인됨 · 문서 ${info.count.toLocaleString('ko-KR')}개${more} (하위 폴더 포함)`;
    aiDocsInfoEl.classList.add('ok');
  } else {
    aiDocsInfoEl.textContent = '폴더를 찾을 수 없습니다. 이미 있는 폴더를 지정하세요.';
    aiDocsInfoEl.classList.remove('ok');
  }
}

let aiDocsInspectTimer = null;
aiDocsPathInput.addEventListener('input', () => {
  clearTimeout(aiDocsInspectTimer);
  aiDocsInspectTimer = setTimeout(refreshAiDocsPreview, 250);
});

aiDocsPickBtn.addEventListener('click', async () => {
  const res = await api.storage.pickAiDocsDir(aiDocsPathInput.value.trim());
  if (res && !res.canceled && res.path) {
    aiDocsPathInput.value = res.path;
    refreshAiDocsPreview();
    clearBanner(storageStatusEl);
  }
});

aiDocsClearBtn.addEventListener('click', () => {
  aiDocsPathInput.value = '';
  refreshAiDocsPreview();
  setBanner(storageStatusEl, 'AI 문서 폴더를 비웠습니다. [저장 위치 적용]을 누르면 AI 문서 탭을 쓰지 않습니다.');
});

/* ================================================================ 2. 단축키 */

const noteCardEl = document.getElementById('note-shortcuts-card');
const noteListEl = document.getElementById('note-shortcuts');
const shortcutStatusEl = document.getElementById('shortcut-status');
const shortcutSaveBtn = document.getElementById('shortcut-save-btn');

let shortcuts = {};
let noteShortcuts = [];

function paintShortcutSlots() {
  for (const slot of document.querySelectorAll('.keyslot')) {
    slot.querySelector('.value').textContent = prettyAccelerator(shortcuts[slot.dataset.key]);
  }
}

function paintNoteShortcuts() {
  noteListEl.textContent = '';
  noteCardEl.hidden = noteShortcuts.length === 0;
  if (noteShortcuts.length === 0) return;

  for (const item of noteShortcuts) {
    const row = document.createElement('div');
    row.className = 'note-shortcut';

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = item.title || '(빈 메모)';

    const key = document.createElement('span');
    key.className = 'key';
    key.textContent = prettyAccelerator(item.accelerator);

    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'link';
    clear.textContent = '해제';
    clear.title = '이 메모의 단축키를 해제합니다';
    clear.addEventListener('click', async () => {
      await api.settings.clearNoteShortcut(item.id);
      setBanner(shortcutStatusEl, `✓ "${item.title || '(빈 메모)'}" 단축키를 해제했습니다.`);
    });

    row.append(name, key, clear);
    noteListEl.appendChild(row);
  }
}

api.settings.onData((payload) => {
  if (!payload) return;
  shortcuts = { ...payload.shortcuts };
  noteShortcuts = payload.noteShortcuts || [];
  paintShortcutSlots();
  paintNoteShortcuts();
});

for (const slot of document.querySelectorAll('.keyslot')) {
  slot.addEventListener('click', async () => {
    const key = slot.dataset.key;
    const isWindowScope = slot.dataset.scope === 'window';
    const picked = await captureShortcut({
      title: SHORTCUT_LABELS[key],
      target: isWindowScope
        ? '메모창 단축키 · 빠른 메모 창이 열려 있을 때 동작합니다'
        : '전역 단축키 · 다른 프로그램을 쓰는 중에도 동작합니다',
      current: shortcuts[key],
      verify: (accelerator) => {
        const duplicated = Object.keys(shortcuts).find((other) => other !== key && shortcuts[other] === accelerator);
        if (duplicated) return { ok: false, reason: `${SHORTCUT_LABELS[duplicated]}와 같은 조합입니다.` };
        return { ok: true };
      },
    });
    if (!picked) return;
    shortcuts[key] = picked;
    paintShortcutSlots();
    setBanner(shortcutStatusEl, '새 키 조합을 골랐습니다. [단축키 저장]을 누르면 적용됩니다.');
  });
}

shortcutSaveBtn.addEventListener('click', async () => {
  const result = await api.settings.save(shortcuts);
  if (result.ok) setBanner(shortcutStatusEl, '✓ 단축키 설정을 저장했습니다.');
  else setBanner(shortcutStatusEl, `⚠️ ${result.reason}`, true);
});

/* ================================================================ 3. AI 연결 */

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
const aiStatusEl = document.getElementById('ai-status');
const aiTestBtn = document.getElementById('ai-test-btn');
const aiSaveBtn = document.getElementById('ai-save-btn');

function emptySlot() {
  return { command: '', model: '', verified: false, verifiedCommand: null };
}

let aiState = {
  provider: 'claude',
  contextTurns: 6,
  timeoutSec: 120,
  providers: {
    gemini: emptySlot(),
    claude: emptySlot(),
    agy: emptySlot(),
  },
};

function updateTurnsLabel(turns) {
  const n = Number(turns) || 0;
  turnsReadout.textContent = n === 0 ? '0건 (이번 질문만)' : `최근 ${n}건`;
}

function isSlotVerified(slot) {
  return Boolean(slot && slot.verified && slot.verifiedCommand !== null && slot.verifiedCommand === slot.command);
}

function syncAiInputsIntoState() {
  const current = aiState.providers[aiState.provider] || emptySlot();
  const nextCmd = cmdInput.value.trim();
  current.command = nextCmd;
  current.model = modelInput.value.trim();
  current.verified = Boolean(current.verified) && current.verifiedCommand !== null && current.verifiedCommand === nextCmd;
  if (!current.verified) current.verifiedCommand = null;
  aiState.providers[aiState.provider] = current;

  aiState.contextTurns = Number(turnsRange.value) || 0;
  const rawTimeout = timeoutInput.value.trim();
  aiState.timeoutSec = rawTimeout === '' ? null : Number(rawTimeout);
}

function paintCardBadges() {
  for (const card of cards) {
    const key = card.dataset.provider;
    card.classList.toggle('selected', key === aiState.provider);
    const badge = card.querySelector('.p-status');
    const verified = isSlotVerified(aiState.providers[key]);
    if (badge) {
      badge.textContent = verified ? '연결됨 ✓' : '미연결';
      badge.classList.toggle('ok', verified);
    }
  }
}

function paintAiForm() {
  const info = PROVIDER_INFO[aiState.provider] || PROVIDER_INFO.claude;
  paintCardBadges();

  turnsRange.value = String(aiState.contextTurns);
  updateTurnsLabel(aiState.contextTurns);

  providerTagEl.textContent = info.label;
  const providerCfg = aiState.providers[aiState.provider] || emptySlot();
  cmdInput.value = providerCfg.command || '';
  cmdInput.placeholder = `비워 두면 기본 명령어(${info.defaultCmd})를 자동으로 찾습니다`;
  modelInput.value = providerCfg.model || '';

  timeoutInput.value =
    aiState.timeoutSec === null || aiState.timeoutSec === undefined || aiState.timeoutSec === ''
      ? ''
      : String(aiState.timeoutSec);
}

function applyLoadedAi(ai) {
  if (!ai) return;
  aiState = {
    provider: ai.provider || 'claude',
    contextTurns: typeof ai.contextTurns === 'number' ? ai.contextTurns : 6,
    timeoutSec: ai.timeoutSec,
    providers: {
      gemini: { ...emptySlot(), ...(ai.providers && ai.providers.gemini) },
      claude: { ...emptySlot(), ...(ai.providers && ai.providers.claude) },
      agy: { ...emptySlot(), ...(ai.providers && ai.providers.agy) },
    },
  };
  paintAiForm();
}

api.aiSettings.onData((payload) => {
  if (!payload || !payload.ai) return;
  applyLoadedAi(payload.ai);
});

for (const card of cards) {
  card.addEventListener('click', () => {
    syncAiInputsIntoState();
    aiState.provider = card.dataset.provider;
    paintAiForm();
    clearBanner(aiStatusEl);
  });
}

cmdInput.addEventListener('input', () => {
  syncAiInputsIntoState();
  paintCardBadges();
});

turnsRange.addEventListener('input', () => {
  aiState.contextTurns = Number(turnsRange.value) || 0;
  updateTurnsLabel(aiState.contextTurns);
});

timeoutInput.addEventListener('input', () => {
  const digitsOnly = timeoutInput.value.replace(/[^0-9]/g, '');
  if (timeoutInput.value !== digitsOnly) timeoutInput.value = digitsOnly;
});

aiTestBtn.addEventListener('click', async () => {
  syncAiInputsIntoState();
  const providerKey = aiState.provider;
  const providerCfg = aiState.providers[providerKey] || emptySlot();
  aiTestBtn.disabled = true;
  setBanner(aiStatusEl, 'AI 도구 연결을 확인하는 중입니다...');

  try {
    const res = await api.aiSettings.test({
      provider: providerKey,
      command: providerCfg.command,
      model: providerCfg.model,
    });

    if (res && res.ai) {
      const keepTurns = aiState.contextTurns;
      const keepTimeout = aiState.timeoutSec;
      applyLoadedAi(res.ai);
      aiState.contextTurns = keepTurns;
      aiState.timeoutSec = keepTimeout;
      aiState.provider = providerKey;
      paintAiForm();
    }

    if (res && res.ok) {
      setBanner(aiStatusEl, `✓ ${res.message} — 이제 메모창 AI 대화에서 선택할 수 있습니다.`);
    } else {
      setBanner(aiStatusEl, `⚠️ ${(res && res.message) || '연결 확인에 실패했습니다.'}`, true);
    }
  } catch {
    setBanner(aiStatusEl, '⚠️ 연결 확인 중 오류가 발생했습니다.', true);
  } finally {
    aiTestBtn.disabled = false;
  }
});

aiSaveBtn.addEventListener('click', async () => {
  syncAiInputsIntoState();
  if (aiState.timeoutSec !== null && (aiState.timeoutSec < 10 || aiState.timeoutSec > 600)) {
    setBanner(aiStatusEl, '⚠️ 최대 응답 대기 시간은 10초에서 600초 사이로 입력하거나 비워 두세요.', true);
    timeoutInput.focus();
    return;
  }

  const res = await api.aiSettings.save(aiState);
  if (res && res.ok) {
    if (res.ai) applyLoadedAi(res.ai);
    else paintAiForm();
    const verifiedNow = isSlotVerified(aiState.providers[aiState.provider]);
    setBanner(
      aiStatusEl,
      verifiedNow
        ? '✓ AI 설정을 저장했습니다.'
        : '✓ 설정을 저장했습니다. 메모창 대화에서 이 AI를 쓰려면 [연결 테스트]를 완료해 주세요.'
    );
  } else {
    setBanner(aiStatusEl, '⚠️ AI 설정을 저장하지 못했습니다.', true);
  }
});

/* ================================================================ 창 닫기 (Esc) */

document.addEventListener('keydown', (e) => {
  if (isCapturing()) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    api.settings.close();
  }
});

api.settings.ready();
