// 편집 창 내부 플로팅 AI 대화 팝업.
//
// 메모를 보면서 로컬 터미널 AI(gemini, claude, agy)에 단건 질의를 보내고,
// 받아온 답변을 복사하거나 현재 메모 본문에 곧바로 반영한다.

export function createAiPanel({ getEditorText, onReplaceNote, onAppendNote, onReturnFocus }) {
  const popupEl = document.getElementById('ai-popup');
  const triggerBtn = document.getElementById('ai-btn');
  const openSettingsBtn = document.getElementById('ai-open-settings-btn');
  const switchBtns = document.querySelectorAll('#ai-provider-switch .ai-switch-btn');
  const keepContextBtn = document.getElementById('ai-keep-context-btn');
  const wideBtn = document.getElementById('ai-wide-btn');
  const clearBtn = document.getElementById('ai-clear-btn');
  const closeBtn = document.getElementById('ai-close-btn');

  const snapshotTitleEl = document.getElementById('ai-snapshot-title');
  const snapshotStateEl = document.getElementById('ai-snapshot-state');
  const refreshSnapBtn = document.getElementById('ai-refresh-snap');

  const messagesEl = document.getElementById('ai-messages');
  const errorCardEl = document.getElementById('ai-error-card');
  const errorTitleEl = document.getElementById('ai-error-title');
  const errorMsgEl = document.getElementById('ai-error-msg');
  const errorDetailEl = document.getElementById('ai-error-detail');
  const errorDismissBtn = document.getElementById('ai-error-dismiss');
  const errorSettingsBtn = document.getElementById('ai-error-settings');
  const errorLogBtn = document.getElementById('ai-error-log-btn');
  const errorRetryBtn = document.getElementById('ai-error-retry');

  const inputEl = document.getElementById('ai-input');
  const sendBtn = document.getElementById('ai-send-btn');

  const PROVIDER_NAMES = { gemini: 'Gemini', claude: 'Claude', agy: 'AGY' };

  let currentNoteId = null;
  let noteSnapshot = '';
  let keepContext = true;
  let messages = [];
  let config = {
    provider: null,
    providerLabel: null,
    contextTurns: 6,
    verifiedProviders: { gemini: false, claude: false, agy: false },
  };
  let running = false;
  let pendingState = null; // { question, startedAt, timer }
  let lastFailedQuestion = '';
  let clearConfirmTimer = null;

  /* ------------------------------------------------------------ 유틸 */

  function titleFromText(text) {
    const first = (text || '').split(/\r?\n/).find((line) => line.trim() !== '');
    return first ? first.trim().slice(0, 48) : '(빈 메모)';
  }

  function formatMsgTime(ts) {
    if (!ts) return '';
    return new Date(ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  function formatSec(ms) {
    return `${(Math.max(0, ms) / 1000).toFixed(1)}초`;
  }

  // 렌더링된 마크다운 HTML에서 문서 전체에 영향을 주거나 위험한 태그·속성을 걷어낸다.
  function putSafeMarkdown(container, html, fallbackText) {
    if (!html) {
      container.className = 'ai-msg-text';
      container.textContent = fallbackText || '';
      return;
    }
    container.className = 'ai-md';
    container.innerHTML = html;
    for (const el of container.querySelectorAll('script, style, link, base, meta, iframe, object, embed, form')) {
      el.remove();
    }
    for (const el of container.querySelectorAll('*')) {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        const val = (attr.value || '').trim().toLowerCase();
        if (name.startsWith('on') || ((name === 'href' || name === 'src') && val.startsWith('javascript:'))) {
          el.removeAttribute(attr.name);
        }
      }
    }
  }

  async function copyToClipboard(text, btn, defaultLabel) {
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = '복사됨 ✓';
      setTimeout(() => {
        btn.textContent = defaultLabel;
      }, 1200);
    } catch {
      btn.textContent = '복사 실패';
      setTimeout(() => {
        btn.textContent = defaultLabel;
      }, 1200);
    }
  }

  function autoResizeInput() {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(Math.max(inputEl.scrollHeight, 44), 112)}px`;
  }

  /* ------------------------------------------------------------ 상단 배지·스냅샷 */

  function hasAnyVerifiedProvider() {
    const vp = config.verifiedProviders || {};
    return Boolean(vp.gemini || vp.claude || vp.agy);
  }

  function renderKeepContextButton() {
    const turns = Number(config.contextTurns) || 0;
    keepContextBtn.classList.toggle('on', keepContext);
    if (keepContext) {
      keepContextBtn.textContent = `대화 유지 (${turns}건)`;
      keepContextBtn.title =
        turns > 0
          ? `이 메모는 직전 대화 최대 ${turns}건을 맥락으로 함께 보냅니다 (클릭하면 '대화 유지 안 함' 단건 모드로 변경)`
          : '이 메모는 대화 유지로 지정되어 있으나 전체 설정의 맥락 건수가 0건입니다 (클릭하여 전환)';
    } else {
      keepContextBtn.textContent = '대화 유지 안 함';
      keepContextBtn.title =
        '이 메모는 이전 대화를 보내지 않고 매번 메모 본문과 새 질문만 단건으로 전달합니다 (클릭하면 대화 유지로 변경)';
    }
  }

  function renderConfigBadges() {
    const vp = config.verifiedProviders || {};
    for (const btn of switchBtns) {
      const key = btn.dataset.provider;
      const label = PROVIDER_NAMES[key] || key;
      const verified = Boolean(vp[key]);
      const isActive = verified && config.provider === key;

      btn.classList.toggle('active', isActive);
      btn.disabled = !verified || running;
      btn.title = verified
        ? isActive
          ? `${label} (현재 선택됨)`
          : `${label}로 전환하여 질문하기`
        : `${label} — 상단 왼쪽 [✨ AI ⚙] 설정에서 연결 테스트를 완료하면 활성화됩니다`;
    }

    renderKeepContextButton();

    if (!running) {
      inputEl.placeholder = hasAnyVerifiedProvider()
        ? '질문 입력 (Enter 실행 · Shift+Enter 줄바꿈)'
        : '먼저 상단 왼쪽 [✨ AI ⚙]을 눌러 사용할 AI의 연결 테스트를 완료해 주세요';
    }
  }

  function updateSnapshotBanner(liveText) {
    const currentText = typeof liveText === 'string' ? liveText : getEditorText();
    snapshotTitleEl.textContent = titleFromText(noteSnapshot);
    const changed = currentText !== noteSnapshot;
    snapshotStateEl.textContent = changed ? '(본문 수정됨)' : '(열었을 때 기준)';
    snapshotStateEl.classList.toggle('stale', changed);
    refreshSnapBtn.classList.toggle('highlight', changed);
  }

  function refreshSnapshotFromEditor(feedback = false) {
    noteSnapshot = getEditorText();
    updateSnapshotBanner(noteSnapshot);
    if (feedback) {
      refreshSnapBtn.textContent = '갱신됨 ✓';
      setTimeout(() => {
        refreshSnapBtn.textContent = '메모 다시 읽기';
      }, 1000);
    }
  }

  /* ------------------------------------------------------------ 오류 카드 */

  function hideError() {
    errorCardEl.hidden = true;
    errorDetailEl.hidden = true;
    errorDetailEl.textContent = '';
    errorLogBtn.textContent = '원인 로그 보기';
  }

  function showError({ providerLabel, elapsedMs, message, detail, question }) {
    const label = providerLabel || config.providerLabel || 'AI';
    const secText = typeof elapsedMs === 'number' ? ` (${(elapsedMs / 1000).toFixed(2)}초)` : '';
    errorTitleEl.textContent = `⚠️ ${label} 질의를 사용할 수 없습니다${secText}`;
    errorMsgEl.textContent = message || '설정을 다시 확인해 주세요.';

    if (detail) {
      errorDetailEl.textContent = detail;
      errorDetailEl.hidden = true;
      errorLogBtn.hidden = false;
      errorLogBtn.textContent = '원인 로그 보기';
    } else {
      errorDetailEl.hidden = true;
      errorLogBtn.hidden = true;
    }

    lastFailedQuestion = question || '';
    errorCardEl.hidden = false;
  }

  /* ------------------------------------------------------------ 대화 목록 렌더링 */

  function resetClearConfirm() {
    clearTimeout(clearConfirmTimer);
    clearConfirmTimer = null;
    clearBtn.classList.remove('confirming');
    clearBtn.textContent = '전체 초기화';
  }

  function buildMessageCard(msg) {
    const card = document.createElement('div');
    card.className = `ai-msg ${msg.role}`;

    const top = document.createElement('div');
    top.className = 'ai-msg-top';

    const roleSpan = document.createElement('span');
    roleSpan.className = 'ai-msg-role';
    const timePart = formatMsgTime(msg.createdAt);
    if (msg.role === 'user') {
      roleSpan.textContent = timePart ? `나의 질문 · ${timePart}` : '나의 질문';
    } else {
      const who = msg.provider || config.providerLabel || 'AI';
      const elapsed = typeof msg.elapsedMs === 'number' && msg.elapsedMs > 0 ? ` · ${formatSec(msg.elapsedMs)}` : '';
      roleSpan.textContent = `${who}${elapsed}${timePart ? ` · ${timePart}` : ''}`;
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'ai-msg-del';
    delBtn.title = '이 대화 삭제 (다음 연속 질문 맥락에서도 제외됩니다)';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', async () => {
      if (!currentNoteId) return;
      const res = await api.ai.deleteMessage(currentNoteId, msg.id);
      if (res && res.ok) {
        messages = res.messages;
        renderMessages();
      }
    });

    top.append(roleSpan, delBtn);

    const body = document.createElement('div');
    if (msg.role === 'assistant') {
      putSafeMarkdown(body, msg.html, msg.content);
    } else {
      body.className = 'ai-msg-text';
      body.textContent = msg.content;
    }

    const actions = document.createElement('div');
    actions.className = 'ai-msg-actions';

    const copyLabel = '📋 복사하기';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'ai-act-btn';
    copyBtn.textContent = copyLabel;
    copyBtn.addEventListener('click', () => copyToClipboard(msg.content, copyBtn, copyLabel));
    actions.appendChild(copyBtn);

    if (msg.role === 'assistant') {
      const replaceBtn = document.createElement('button');
      replaceBtn.type = 'button';
      replaceBtn.className = 'ai-act-btn apply';
      replaceBtn.textContent = '📝 본문 교체';
      replaceBtn.title = '현재 메모 전체를 이 답변으로 교체합니다 (Ctrl+Z로 되돌리기 가능)';
      replaceBtn.addEventListener('click', () => {
        onReplaceNote(msg.content);
        refreshSnapshotFromEditor(false);
      });

      const appendBtn = document.createElement('button');
      appendBtn.type = 'button';
      appendBtn.className = 'ai-act-btn apply';
      appendBtn.textContent = '➕ 끝에 추가';
      appendBtn.title = '현재 메모 맨 끝에 이 답변을 이어 붙입니다 (Ctrl+Z로 되돌리기 가능)';
      appendBtn.addEventListener('click', () => {
        onAppendNote(msg.content);
        refreshSnapshotFromEditor(false);
      });

      actions.append(replaceBtn, appendBtn);
    }

    card.append(top, body, actions);
    return card;
  }

  function renderMessages() {
    messagesEl.textContent = '';

    if (messages.length === 0 && !pendingState) {
      const empty = document.createElement('div');
      empty.className = 'ai-empty';
      empty.textContent = hasAnyVerifiedProvider()
        ? '상단에서 원하는 AI를 고르고 질문이나 수정 요청을 입력해 보세요.\n메모마다 [대화 유지 / 대화 유지 안 함]을 따로 설정할 수 있습니다.'
        : '아직 연결 테스트가 완료된 AI가 없습니다.\n상단 왼쪽의 녹색 [✨ AI ⚙] 버튼을 눌러 사용할 AI의 [연결 테스트]를 완료하면 선택 버튼이 활성화됩니다.';
      messagesEl.appendChild(empty);
      return;
    }

    for (const msg of messages) {
      messagesEl.appendChild(buildMessageCard(msg));
    }

    if (pendingState) {
      const userPreview = document.createElement('div');
      userPreview.className = 'ai-msg user';
      const uTop = document.createElement('div');
      uTop.className = 'ai-msg-top';
      const uRole = document.createElement('span');
      uRole.className = 'ai-msg-role';
      uRole.textContent = '나의 질문 · 전송됨';
      uTop.appendChild(uRole);
      const uBody = document.createElement('div');
      uBody.className = 'ai-msg-text';
      uBody.textContent = pendingState.question;
      userPreview.append(uTop, uBody);

      const waiting = document.createElement('div');
      waiting.className = 'ai-msg pending';
      waiting.id = 'ai-pending-indicator';
      const elapsed = formatSec(Date.now() - pendingState.startedAt);
      waiting.textContent = `${config.providerLabel || 'AI'} 응답 대기 중 · ${elapsed}`;

      messagesEl.append(userPreview, waiting);
    }

    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  /* ------------------------------------------------------------ 실행 및 중지 */

  function updateRunningUi() {
    renderConfigBadges();
    if (!running || !pendingState) {
      sendBtn.classList.remove('running');
      sendBtn.textContent = '실행';
      inputEl.disabled = false;
      return;
    }
    const elapsed = formatSec(Date.now() - pendingState.startedAt);
    sendBtn.classList.add('running');
    sendBtn.textContent = `■ 중지 · ${elapsed}`;
    const indicator = document.getElementById('ai-pending-indicator');
    if (indicator) {
      indicator.textContent = `${config.providerLabel || 'AI'} 응답 대기 중 · ${elapsed}`;
    }
  }

  async function submitQuestion(overrideQuestion) {
    if (running) {
      await api.ai.cancel();
      return;
    }

    const question = (typeof overrideQuestion === 'string' ? overrideQuestion : inputEl.value).trim();
    if (!hasAnyVerifiedProvider() || !config.provider) {
      showError({
        providerLabel: 'AI',
        message: '연결 테스트가 완료된 AI가 없습니다. [⚙ AI 설정 열기]를 눌러 사용할 AI의 연결 테스트를 먼저 완료해 주세요.',
        detail: '',
        question,
      });
      return;
    }

    if (!question) {
      inputEl.focus();
      return;
    }

    hideError();
    resetClearConfirm();
    inputEl.value = '';
    autoResizeInput();

    running = true;
    const requestedNoteId = currentNoteId;
    pendingState = {
      question,
      startedAt: Date.now(),
      timer: setInterval(updateRunningUi, 200),
    };
    inputEl.disabled = true;
    renderMessages();
    updateRunningUi();

    try {
      const res = await api.ai.ask({
        noteId: requestedNoteId,
        noteSnapshot,
        question,
      });

      clearInterval(pendingState.timer);
      pendingState = null;
      running = false;
      updateRunningUi();

      // 빈 새 메모에서 첫 질문을 보내 메모 id가 새로 발급된 경우 맞춰 준다.
      if (!currentNoteId && res && res.noteId) {
        currentNoteId = res.noteId;
      }

      if (!res || !res.ok) {
        // 실패하거나 중지했을 때는 입력했던 질문을 날리지 않고 입력창에 그대로 되돌린다.
        if (!inputEl.value) {
          inputEl.value = question;
          autoResizeInput();
        }
        renderMessages();
        if (res && !res.cancelled) {
          showError({
            providerLabel: res.providerLabel,
            elapsedMs: res.elapsedMs,
            message: res.message,
            detail: res.detail,
            question,
          });
        }
        inputEl.focus();
        return;
      }

      // 응답 대기 중 다른 메모로 옮겨 가지 않았다면 방금 돌아온 대화 목록을 그린다.
      if (res.noteId === currentNoteId) {
        messages = res.messages || [];
      }
      renderMessages();
      inputEl.focus();
    } catch (err) {
      if (pendingState) clearInterval(pendingState.timer);
      pendingState = null;
      running = false;
      updateRunningUi();
      inputEl.value = question;
      autoResizeInput();
      renderMessages();
      showError({
        providerLabel: config.providerLabel,
        message: '질의 요청 처리 중 예기치 않은 오류가 발생했습니다.',
        detail: String((err && err.message) || err),
        question,
      });
    }
  }

  /* ------------------------------------------------------------ 세션 열기·전환 */

  async function syncSession({ resetSnapshot = true } = {}) {
    const session = await api.ai.getSession();
    currentNoteId = session.noteId;
    keepContext = session.keepContext !== false;
    messages = session.messages || [];
    if (session.config) {
      config = { ...config, ...session.config };
    }
    renderConfigBadges();
    if (resetSnapshot) {
      noteSnapshot = session.noteSnapshot || '';
    }
    updateSnapshotBanner(getEditorText());
    renderMessages();
  }

  async function openPopup() {
    popupEl.hidden = false;
    triggerBtn.classList.add('on');
    hideError();
    resetClearConfirm();
    await syncSession({ resetSnapshot: true });
    inputEl.focus();
  }

  function closePopup(restoreEditorFocus = true) {
    if (popupEl.hidden) return;
    popupEl.hidden = true;
    triggerBtn.classList.remove('on');
    resetClearConfirm();
    if (restoreEditorFocus) onReturnFocus();
  }

  function togglePopup() {
    if (popupEl.hidden) openPopup();
    else closePopup(true);
  }

  /* ------------------------------------------------------------ 이벤트 배선 */

  triggerBtn.addEventListener('click', togglePopup);
  openSettingsBtn.addEventListener('click', () => api.ai.openSettings());
  closeBtn.addEventListener('click', () => closePopup(true));

  keepContextBtn.addEventListener('click', async () => {
    const nextKeep = !keepContext;
    const res = await api.ai.setKeepContext(currentNoteId, nextKeep);
    if (res && res.ok) {
      keepContext = res.keepContext;
      renderKeepContextButton();
    }
  });

  for (const btn of switchBtns) {
    btn.addEventListener('click', async () => {
      const target = btn.dataset.provider;
      if (btn.disabled || running || target === config.provider) return;
      const res = await api.ai.selectProvider(target);
      if (res && res.ok && res.config) {
        config = { ...config, ...res.config };
        hideError();
        renderConfigBadges();
        inputEl.focus();
      }
    });
  }

  wideBtn.addEventListener('click', () => {
    const isWide = popupEl.classList.toggle('wide');
    wideBtn.textContent = isWide ? '기본 폭' : '넓게';
  });

  refreshSnapBtn.addEventListener('click', () => refreshSnapshotFromEditor(true));

  clearBtn.addEventListener('click', async () => {
    if (messages.length === 0 || !currentNoteId) return;
    if (!clearBtn.classList.contains('confirming')) {
      clearBtn.classList.add('confirming');
      clearBtn.textContent = '정말 비울까요?';
      clearConfirmTimer = setTimeout(resetClearConfirm, 2600);
      return;
    }
    resetClearConfirm();
    const res = await api.ai.clearHistory(currentNoteId);
    if (res && res.ok) {
      messages = [];
      renderMessages();
    }
  });

  errorDismissBtn.addEventListener('click', hideError);
  errorSettingsBtn.addEventListener('click', () => api.ai.openSettings());
  errorLogBtn.addEventListener('click', () => {
    const nextHidden = !errorDetailEl.hidden;
    errorDetailEl.hidden = nextHidden;
    errorLogBtn.textContent = nextHidden ? '원인 로그 보기' : '원인 로그 닫기';
  });
  errorRetryBtn.addEventListener('click', () => {
    const q = inputEl.value.trim() || lastFailedQuestion;
    if (q) submitQuestion(q);
  });

  sendBtn.addEventListener('click', () => submitQuestion());

  inputEl.addEventListener('input', autoResizeInput);

  // 흔한 AI 웹 채팅과 같이 Enter는 즉시 실행, Shift+Enter는 줄바꿈으로 동작한다.
  // 단, 한글 입력기가 글자를 조합하는 도중(isComposing)의 Enter는 글자 확정에 양보한다.
  inputEl.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!running) submitQuestion();
    }
  });

  api.ai.onConfig((nextConfig) => {
    if (!nextConfig) return;
    config = { ...config, ...nextConfig };
    renderConfigBadges();
    if (messages.length === 0 && !pendingState) renderMessages();
  });

  return {
    isOpen: () => !popupEl.hidden,
    toggle: togglePopup,
    close: closePopup,

    // 다른 메모를 열었을 때 팝업이 떠 있으면 그 메모의 대화 세션으로 곧바로 갈아탄다.
    onNoteLoaded(noteId, content) {
      currentNoteId = noteId;
      noteSnapshot = content || '';
      hideError();
      resetClearConfirm();
      if (!popupEl.hidden) {
        syncSession({ resetSnapshot: true });
      }
    },

    // 새 메모가 처음 저장되어 파일 id를 얻었을 때 맞춰 준다.
    onNoteSaved(noteId) {
      if (!currentNoteId && noteId) currentNoteId = noteId;
    },

    // 본문을 고치는 동안 팝업 상단의 '본문 수정됨 / 메모 다시 읽기' 표시를 갱신한다.
    onEditorChanged(liveText) {
      if (!popupEl.hidden) updateSnapshotBanner(liveText);
    },
  };
}
