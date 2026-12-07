// 별도 저장 위치(로컬 / 원노트) 설정 창.

const modeCards = document.querySelectorAll('.mode-card');
const badgeLocal = document.getElementById('badge-local');
const badgeOnenote = document.getElementById('badge-onenote');
const sectionLocal = document.getElementById('section-local');
const sectionOnenote = document.getElementById('section-onenote');

const localInput = document.getElementById('local-path');
const onenoteInput = document.getElementById('onenote-path');
const localInfoEl = document.getElementById('local-info');
const onenoteInfoEl = document.getElementById('onenote-info');

const pickLocalBtn = document.getElementById('pick-local');
const resetLocalBtn = document.getElementById('reset-local');
const pickOnenoteBtn = document.getElementById('pick-onenote');
const statusEl = document.getElementById('status-msg');
const saveBtn = document.getElementById('save-btn');
const closeBtn = document.getElementById('close-btn');

let state = {
  savedMode: 'local',
  mode: 'local',
  localPath: '',
  onenotePath: '',
  defaultLocalPath: '',
};

function showStatus(text, isError = false) {
  statusEl.hidden = false;
  statusEl.className = isError ? 'st-status-msg error' : 'st-status-msg';
  statusEl.textContent = text;
}

function clearStatus() {
  statusEl.hidden = true;
  statusEl.textContent = '';
}

function formatDirInfo(info, fallbackLabel) {
  if (!info || !info.normalized) return fallbackLabel;
  if (info.exists) {
    return `✓ 확인됨: ${info.normalized} (저장된 메모 ${info.noteCount.toLocaleString('ko-KR')}개)`;
  }
  return `저장 시 폴더 생성 예정: ${info.normalized}`;
}

function paintModeSelection() {
  for (const card of modeCards) {
    card.classList.toggle('selected', card.dataset.mode === state.mode);
  }
  badgeLocal.hidden = state.savedMode !== 'local';
  badgeOnenote.hidden = state.savedMode !== 'onenote';

  sectionLocal.classList.toggle('dimmed', state.mode !== 'local');
  sectionOnenote.classList.toggle('dimmed', state.mode !== 'onenote');
}

async function refreshLocalInfo() {
  const custom = localInput.value.trim();
  const target = custom || state.defaultLocalPath;
  if (!target) return;
  const info = await api.storage.inspect(target);
  const prefix = custom ? '지정 로컬 경로' : '기본 로컬 경로';
  localInfoEl.textContent = info.exists
    ? `${prefix}: ${info.normalized} · 메모 ${info.noteCount.toLocaleString('ko-KR')}개`
    : `${prefix} (생성 예정): ${info.normalized || target}`;
  localInfoEl.classList.toggle('ok', Boolean(info.exists));
}

async function refreshOnenoteInfo() {
  const target = onenoteInput.value.trim();
  if (!target) {
    onenoteInfoEl.textContent = '원노트 동기화 폴더 경로를 입력하거나 [찾아보기]로 선택해 주세요.';
    onenoteInfoEl.classList.remove('ok');
    return;
  }
  const info = await api.storage.inspect(target);
  onenoteInfoEl.textContent = formatDirInfo(info, '');
  onenoteInfoEl.classList.toggle('ok', Boolean(info.exists));
}

api.storage.onData((payload) => {
  if (!payload) return;
  state = {
    savedMode: payload.mode || 'local',
    mode: payload.mode || 'local',
    localPath: payload.localPath || '',
    onenotePath: payload.onenotePath || '',
    defaultLocalPath: payload.defaultLocalPath || '',
  };

  localInput.value = state.localPath;
  localInput.placeholder = state.defaultLocalPath
    ? `비워 두면 기본 경로(${state.defaultLocalPath}) 사용`
    : '비워 두면 기본 로컬 경로를 사용합니다';
  onenoteInput.value = state.onenotePath;

  paintModeSelection();
  refreshLocalInfo();
  refreshOnenoteInfo();
});

for (const card of modeCards) {
  card.addEventListener('click', () => {
    state.mode = card.dataset.mode;
    paintModeSelection();
    clearStatus();
    if (state.mode === 'onenote' && !onenoteInput.value.trim()) {
      onenoteInput.focus();
    }
  });
}

let localTimer = null;
localInput.addEventListener('input', () => {
  clearTimeout(localTimer);
  localTimer = setTimeout(refreshLocalInfo, 180);
});

let onenoteTimer = null;
onenoteInput.addEventListener('input', () => {
  clearTimeout(onenoteTimer);
  onenoteTimer = setTimeout(refreshOnenoteInfo, 180);
});

pickLocalBtn.addEventListener('click', async () => {
  const res = await api.storage.pickDir(localInput.value.trim() || state.defaultLocalPath);
  if (res && !res.canceled && res.path) {
    localInput.value = res.path === state.defaultLocalPath ? '' : res.path;
    state.mode = 'local';
    paintModeSelection();
    refreshLocalInfo();
    clearStatus();
  }
});

resetLocalBtn.addEventListener('click', () => {
  localInput.value = '';
  refreshLocalInfo();
  showStatus('로컬 경로를 기본값으로 되돌렸습니다. [적용 및 저장]을 누르면 반영됩니다.');
});

pickOnenoteBtn.addEventListener('click', async () => {
  const res = await api.storage.pickDir(onenoteInput.value.trim());
  if (res && !res.canceled && res.path) {
    onenoteInput.value = res.path;
    state.mode = 'onenote';
    paintModeSelection();
    refreshOnenoteInfo();
    clearStatus();
  }
});

saveBtn.addEventListener('click', async () => {
  const next = {
    mode: state.mode,
    localPath: localInput.value.trim(),
    onenotePath: onenoteInput.value.trim(),
  };

  saveBtn.disabled = true;
  try {
    const res = await api.storage.save(next);
    if (res && res.ok) {
      state.savedMode = res.summary ? res.summary.mode : next.mode;
      paintModeSelection();
      const label = state.savedMode === 'onenote' ? '원노트' : '로컬';
      const dir = (res.summary && res.summary.activeDir) || '';
      showStatus(`✓ ${label} 저장소로 전환 및 적용되었습니다. (${dir})`);
    } else {
      showStatus(`⚠️ ${(res && res.reason) || '저장 위치를 변경하지 못했습니다.'}`, true);
    }
  } catch {
    showStatus('⚠️ 저장 위치 전환 중 오류가 발생했습니다.', true);
  } finally {
    saveBtn.disabled = false;
  }
});

closeBtn.addEventListener('click', () => api.storage.close());

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    api.storage.close();
  }
});

api.storage.ready();
