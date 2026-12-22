// 통합 환경 설정 창 (저장 위치·추적 폴더 · 단축키 · AI 연결).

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

/* ================================================================ 1. 저장 위치 · 추적 폴더 */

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

const trackedTagEl = document.getElementById('tracked-folders-tag');
const trackedListEl = document.getElementById('tracked-folders-list');
const trackedEmptyEl = document.getElementById('tracked-folders-empty');
const trackedPickAddBtn = document.getElementById('tracked-pick-add-btn');
const trackedManualAddBtn = document.getElementById('tracked-manual-add-btn');

let defaultPath = '';
let appliedMemoPath = null;
let appliedTrackedJson = null;
let trackedDraft = [];

function serializeTracked(list) {
  return JSON.stringify(
    (list || [])
      .map((f) => ({
        id: f.id || '',
        name: (f.name || '').trim(),
        path: (f.path || '').trim(),
      }))
      .filter((f) => f.path !== '')
  );
}

function basenameOfPath(rawPath) {
  const cleaned = (rawPath || '').trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]+/);
  return parts[parts.length - 1] || cleaned;
}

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

/* ---------------------------------------------------------------- 추적 폴더 탭 목록 편집 */

function updateTrackedBadge() {
  const validCount = trackedDraft.filter((f) => (f.path || '').trim() !== '').length;
  trackedTagEl.textContent = validCount > 0 ? `${validCount}개 사용 중` : '사용 안 함';
  trackedEmptyEl.hidden = trackedDraft.length > 0;
}

async function inspectTrackedRow(item, infoEl) {
  const target = (item.path || '').trim();
  if (!target) {
    infoEl.textContent = '추적할 폴더 경로를 입력하거나 [찾아보기]로 선택하세요. 비워 두면 저장 시 제외됩니다.';
    infoEl.classList.remove('ok');
    return;
  }
  const info = await api.storage.inspectTrackedDir(target);
  // 대기 중 값이 바뀌었다면 무시
  if ((item.path || '').trim() !== target) return;
  if (info.exists) {
    const more = info.truncated ? ' 이상' : '';
    infoEl.textContent = `✓ 폴더 확인됨 · 파일 ${info.count.toLocaleString('ko-KR')}개${more} (하위 폴더 포함)`;
    infoEl.classList.add('ok');
  } else {
    infoEl.textContent = '폴더를 찾을 수 없습니다. 실제 존재하는 폴더를 지정해 주세요.';
    infoEl.classList.remove('ok');
  }
}

function renderTrackedRows() {
  trackedListEl.textContent = '';
  updateTrackedBadge();

  trackedDraft.forEach((item, idx) => {
    const card = document.createElement('div');
    card.className = 'tf-row-card';

    const row = document.createElement('div');
    row.className = 'tf-row-inputs';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'tf-name-input';
    nameInput.placeholder = '탭 이름';
    nameInput.maxLength = 40;
    nameInput.value = item.name || '';
    nameInput.title = '편집 창 오른쪽에 표시될 탭 이름 (비워 두면 폴더 이름 사용)';

    const pathEl = document.createElement('input');
    pathEl.type = 'text';
    pathEl.className = 'tf-path-input';
    pathEl.placeholder = '예: C:\\업무문서\\2026년';
    pathEl.autocomplete = 'off';
    pathEl.spellcheck = false;
    pathEl.value = item.path || '';

    const browseBtn = document.createElement('button');
    browseBtn.type = 'button';
    browseBtn.className = 'st-btn';
    browseBtn.textContent = '찾아보기';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'tf-icon-btn';
    upBtn.textContent = '↑';
    upBtn.title = '탭 순서 위로';
    upBtn.disabled = idx === 0;

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'tf-icon-btn';
    downBtn.textContent = '↓';
    downBtn.title = '탭 순서 아래로';
    downBtn.disabled = idx === trackedDraft.length - 1;

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'tf-icon-btn danger';
    delBtn.textContent = '×';
    delBtn.title = '이 추적 폴더 탭 제거';

    const infoEl = document.createElement('p');
    infoEl.className = 'tf-row-info';

    nameInput.addEventListener('input', () => {
      item.name = nameInput.value;
    });

    let rowTimer = null;
    pathEl.addEventListener('input', () => {
      const prevDefault = basenameOfPath(item.path);
      item.path = pathEl.value;
      if (!nameInput.value.trim() || nameInput.value.trim() === prevDefault) {
        item.name = basenameOfPath(item.path);
        nameInput.value = item.name;
      }
      updateTrackedBadge();
      clearTimeout(rowTimer);
      rowTimer = setTimeout(() => inspectTrackedRow(item, infoEl), 220);
    });

    browseBtn.addEventListener('click', async () => {
      const res = await api.storage.pickTrackedDir(item.path || '');
      if (res && !res.canceled && res.path) {
        const prevDefault = basenameOfPath(item.path);
        item.path = res.path;
        pathEl.value = res.path;
        if (!item.name.trim() || item.name.trim() === prevDefault) {
          item.name = res.defaultName || basenameOfPath(res.path);
          nameInput.value = item.name;
        }
        updateTrackedBadge();
        inspectTrackedRow(item, infoEl);
        clearBanner(storageStatusEl);
      }
    });

    upBtn.addEventListener('click', () => {
      if (idx === 0) return;
      const tmp = trackedDraft[idx - 1];
      trackedDraft[idx - 1] = trackedDraft[idx];
      trackedDraft[idx] = tmp;
      renderTrackedRows();
    });

    downBtn.addEventListener('click', () => {
      if (idx >= trackedDraft.length - 1) return;
      const tmp = trackedDraft[idx + 1];
      trackedDraft[idx + 1] = trackedDraft[idx];
      trackedDraft[idx] = tmp;
      renderTrackedRows();
    });

    delBtn.addEventListener('click', () => {
      trackedDraft.splice(idx, 1);
      renderTrackedRows();
    });

    row.append(nameInput, pathEl, browseBtn, upBtn, downBtn, delBtn);
    card.append(row, infoEl);
    trackedListEl.appendChild(card);

    inspectTrackedRow(item, infoEl);
  });
}

function paintTrackedFolders(payload, { force = false } = {}) {
  const incoming = Array.isArray(payload.trackedFolders) ? payload.trackedFolders : [];
  const nextJson = serializeTracked(incoming);
  const untouched = appliedTrackedJson === null || serializeTracked(trackedDraft) === appliedTrackedJson;
  appliedTrackedJson = nextJson;
  if (!force && !untouched) return;
  trackedDraft = incoming.map((f) => ({ id: f.id || '', name: f.name || '', path: f.path || '' }));
  renderTrackedRows();
}

trackedPickAddBtn.addEventListener('click', async () => {
  const lastPath = trackedDraft.length > 0 ? trackedDraft[trackedDraft.length - 1].path : '';
  const res = await api.storage.pickTrackedDir(lastPath);
  if (!res || res.canceled || !res.path) return;

  const dup = trackedDraft.some((f) => (f.path || '').trim().toLowerCase() === res.path.trim().toLowerCase());
  if (dup) {
    setBanner(storageStatusEl, '이미 목록에 있는 폴더입니다. [저장 위치 적용]을 누르면 반영됩니다.');
    return;
  }
  trackedDraft.push({
    id: '',
    name: res.defaultName || basenameOfPath(res.path),
    path: res.path,
  });
  renderTrackedRows();
  setBanner(storageStatusEl, `'${res.defaultName || res.path}' 폴더를 목록에 추가했습니다. [저장 위치 적용]을 누르면 반영됩니다.`);
});

trackedManualAddBtn.addEventListener('click', () => {
  trackedDraft.push({ id: '', name: '', path: '' });
  renderTrackedRows();
  const inputs = trackedListEl.querySelectorAll('.tf-path-input');
  if (inputs.length > 0) inputs[inputs.length - 1].focus();
});

api.storage.onData((payload) => {
  if (!payload) return;
  paintCurrentStorage(payload);
  refreshStoragePreview();
  paintTrackedFolders(payload);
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

storageSaveBtn.addEventListener('click', async () => {
  storageSaveBtn.disabled = true;
  try {
    const cleanedTracked = trackedDraft
      .map((f) => ({
        id: f.id || '',
        name: (f.name || '').trim() || basenameOfPath(f.path),
        path: (f.path || '').trim(),
      }))
      .filter((f) => f.path !== '');

    let trackedNote = '';
    if (serializeTracked(cleanedTracked) !== appliedTrackedJson) {
      const tfRes = await api.storage.saveTrackedFolders(cleanedTracked);
      if (!tfRes || !tfRes.ok || !tfRes.payload) {
        setBanner(storageStatusEl, `⚠️ 추적 폴더: ${(tfRes && tfRes.reason) || '적용하지 못했습니다.'}`, true);
        return;
      }
      paintTrackedFolders(tfRes.payload, { force: true });
      const n = (tfRes.payload.trackedFolders || []).length;
      trackedNote = n > 0 ? ` · 추적 폴더 탭 ${n}개 적용됨` : ' · 추적 폴더 탭 모두 해제됨';
    } else if (cleanedTracked.length !== trackedDraft.length) {
      // 빈 줄만 추가했다가 저장한 경우 화면 정리
      trackedDraft = cleanedTracked;
      renderTrackedRows();
    }

    const res = await api.storage.save({ customPath: pathInput.value.trim() });
    if (res && res.ok && res.payload) {
      paintCurrentStorage(res.payload, { force: true });
      refreshStoragePreview();
      setBanner(storageStatusEl, `✓ 저장 설정을 적용했습니다. (${res.payload.activeDir})${trackedNote}`);
    } else {
      const reason = (res && res.reason) || '저장 위치를 변경하지 못했습니다.';
      setBanner(storageStatusEl, `⚠️ ${reason}${trackedNote ? ' (추적 폴더 탭은 적용됨)' : ''}`, true);
    }
  } catch {
    setBanner(storageStatusEl, '⚠️ 저장 설정 적용 중 오류가 발생했습니다.', true);
  } finally {
    storageSaveBtn.disabled = false;
  }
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
