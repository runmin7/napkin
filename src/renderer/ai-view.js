// 편집 창 왼쪽의 AI 문서 보기. 목록의 AI 문서 탭에서 고른 문서를 메모가 보이던 자리에 읽기 전용으로 띄운다.
//
// 따로 창을 띄우지 않는 이유: 문서를 바꿔 볼 때마다 창을 닫고 목록으로 돌아와야 했다. 이 자리에
// 띄우면 오른쪽 목록에서 고르는 대로(방향키로 훑어도) 왼쪽이 바로 바뀐다.
// 편집기와 미리보기(#editor·#reader)는 그동안 가려 두기만 한다. 편집 중인 메모는 그대로 뒤에 남아 있고
// 보기를 닫거나(×·Esc) 메모를 고르면 원래 모습으로 돌아온다. 메모의 자동 저장·AI 대화와는 섞이지 않는다.
//
// txt·md는 메인이 메모 미리보기와 같은 규칙으로 렌더링해 보내고, html은 iframe이 파일을 직접 연다.
// iframe은 sandbox(스크립트만 허용, 같은 출처 아님)라 문서의 스크립트가 이 창의 기능에 닿지 못한다.
// 고치는 기능은 두지 않는다. 문서는 AI가 원래 자리에서 고치고, 고쳐지면 메인이 다시 실어 보낸다.

const LOAD_MESSAGE = {
  missing: '문서를 찾을 수 없습니다. 옮겨졌거나 지워졌을 수 있습니다.',
  'too-large': '문서가 너무 커서 여기서 보여 주지 않습니다. [폴더에서 보기]로 여세요.',
  'read-failed': '문서를 읽지 못했습니다. AI가 쓰는 중일 수 있습니다. 잠시 뒤 다시 읽습니다.',
};

const COPY_MESSAGE = {
  empty: '빈 문서는 복사하지 않습니다.',
  missing: '문서를 찾을 수 없습니다.',
  'too-large': '너무 큰 문서라 복사하지 않았습니다.',
  'read-failed': '문서를 읽지 못했습니다. 잠시 뒤 다시 시도하세요.',
  'write-failed': '메모로 저장하지 못했습니다.',
};

export function createAiView({ workspaceEl, onOpened = () => {}, onClosed = () => {} }) {
  const viewEl = document.getElementById('ai-view');
  const modeBtn = document.getElementById('ai-view-mode');
  const copyBtn = document.getElementById('ai-view-copy');
  const statusEl = document.getElementById('ai-view-status');
  const bodyEl = document.getElementById('ai-view-body');
  const mdEl = document.getElementById('ai-view-md');
  const sourceEl = document.getElementById('ai-view-source');
  const frameEl = document.getElementById('ai-view-frame');

  let doc = null;
  let opened = false;
  let showSource = false;
  // 마지막으로 열어 달라고 한 문서 id. 닫으면 비운다.
  let wantedId = null;

  let statusTimer = null;
  function showStatus(text, sticky = false) {
    statusEl.textContent = text;
    statusEl.hidden = false;
    clearTimeout(statusTimer);
    if (!sticky) {
      statusTimer = setTimeout(() => {
        statusEl.hidden = true;
      }, 2400);
    }
  }

  function hideStatus() {
    clearTimeout(statusTimer);
    statusEl.hidden = true;
  }

  // 렌더링한 마크다운이 들고 온 태그가 편집 창의 생김새를 바꾸지 않게 한다(editor.js putHtml과 같은 규칙).
  function putHtml(html) {
    mdEl.innerHTML = html;
    for (const el of mdEl.querySelectorAll('style, link, base, meta, iframe, object, embed')) el.remove();
  }

  // iframe을 비운다. 가려 두기만 하면 이전 html 문서의 스크립트가 뒤에서 계속 돈다.
  function blankFrame() {
    if (frameEl.getAttribute('src') !== 'about:blank') frameEl.src = 'about:blank';
  }

  function show() {
    if (opened) return;
    opened = true;
    viewEl.hidden = false;
    workspaceEl.classList.add('ai-viewing');
    onOpened();
  }

  function paint({ keepScroll = false } = {}) {
    const scrollTop = keepScroll ? bodyEl.scrollTop : 0;
    mdEl.hidden = true;
    sourceEl.hidden = true;
    frameEl.hidden = true;

    const rendered = doc.isHtml ? Boolean(doc.fileUrl) : typeof doc.html === 'string' && doc.html.trim() !== '';
    const source = showSource || !rendered;
    modeBtn.textContent = source ? '서식 보기' : '원문 보기';
    modeBtn.disabled = !rendered;

    if (source || !doc.isHtml) blankFrame();

    if (source) {
      sourceEl.textContent = doc.source;
      sourceEl.hidden = false;
      mdEl.textContent = '';
    } else if (doc.isHtml) {
      // 같은 주소를 다시 넣으면 다시 읽지 않는다. AI가 고친 내용을 보이려면 한 번 비웠다가 넣는다.
      if (frameEl.src === doc.fileUrl) frameEl.src = 'about:blank';
      frameEl.src = doc.fileUrl;
      frameEl.hidden = false;
      mdEl.textContent = '';
    } else {
      putHtml(doc.html);
      mdEl.hidden = false;
    }
    bodyEl.scrollTop = scrollTop;
  }

  // 보기를 닫는다. notify가 참이면 메인에도 알린다(메인이 먼저 닫으라고 한 경우는 알리지 않는다).
  function close(notify = true) {
    // 열기를 청해 놓고 아직 내용이 오지 않은 경우도 닫은 것으로 친다.
    const pending = wantedId !== null;
    wantedId = null;
    if (!opened) {
      if (pending && notify) api.aiDocs.close();
      return;
    }
    opened = false;
    doc = null;
    showSource = false;
    hideStatus();
    blankFrame();
    mdEl.textContent = '';
    sourceEl.textContent = '';
    viewEl.hidden = true;
    workspaceEl.classList.remove('ai-viewing');
    if (notify) api.aiDocs.close();
    onClosed();
  }

  api.aiDocs.onLoad((payload) => {
    if (payload && payload.reset) {
      close(false);
      return;
    }
    // 사람이 고르지 않은 문서는 받지 않는다. 닫은 직후에 늦게 도착한 내용이 보기를 다시 여는 것을 막는다.
    // (메인은 닫힘을 받은 뒤라 그 문서를 더 이상 지켜보지 않으므로, 열어 두면 갱신이 끊긴 반쪽 화면이 된다.)
    if (!payload || payload.id !== wantedId) return;

    if (!payload.ok) {
      const sameDoc = Boolean(doc) && payload.id === doc.id;
      if (!sameDoc) {
        // 새로 고른 문서를 못 읽었다. 메인은 이제 이 문서를 지켜보다가 읽히면 다시 보내 주므로,
        // 이전 문서를 남겨 두지 않고 이 문서의 실패 화면으로 바꾼다(남겨 두면 메인과 보는 문서가 어긋난다).
        show();
        doc = null;
        blankFrame();
        mdEl.textContent = '';
        sourceEl.textContent = '';
        mdEl.hidden = true;
        sourceEl.hidden = true;
        frameEl.hidden = true;
        modeBtn.disabled = true;
        copyBtn.disabled = true;
      }
      showStatus(LOAD_MESSAGE[payload.reason] || '문서를 열지 못했습니다.', true);
      return;
    }

    // 같은 문서가 다시 왔다면 AI가 고친 것이다. 읽던 자리와 보던 방식을 그대로 둔다.
    const sameDoc = Boolean(doc) && doc.id === payload.id;
    if (!sameDoc) showSource = false;
    doc = payload;
    show();
    hideStatus();
    copyBtn.disabled = false;
    paint({ keepScroll: sameDoc });
    if (sameDoc) showStatus('문서가 바뀌어 다시 읽었습니다.');
  });

  function toggleMode() {
    if (!doc || modeBtn.disabled) return;
    const focusWasInFrame = document.activeElement === frameEl;
    showSource = !showSource;
    paint();
    // html 문서 안에 커서가 있었다면 iframe이 비워지며 커서가 갈 곳을 잃는다. 본문 칸으로 옮겨 둔다.
    if (focusWasInFrame) bodyEl.focus();
  }

  // 목록이 문서를 열어 달라고 할 때 거친다. 여기서 받은 id만 화면에 싣는다(onLoad 맨 앞 참고).
  function open(id) {
    wantedId = id;
    api.aiDocs.open(id);
  }

  // html 문서 안(iframe)에서 누른 키는 이 문서로 올라오지 않는다. 메인이 대신 잡아 보내 준다(windows.js).
  api.aiDocs.onKey((key) => {
    if (!opened) return;
    if (key === 'escape') close();
    else if (key === 'toggle') toggleMode();
  });

  modeBtn.addEventListener('click', toggleMode);

  copyBtn.addEventListener('click', async () => {
    if (!doc) return;
    copyBtn.disabled = true;
    try {
      const result = await api.aiDocs.copyToNote(doc.id);
      // 성공하면 사본이 편집기에 실리면서(note:load) 보기가 닫힌다. 결과는 편집 창 토스트가 알린다.
      if (result && !result.ok && COPY_MESSAGE[result.reason]) showStatus(COPY_MESSAGE[result.reason]);
    } catch {
      showStatus('내 메모로 복사하지 못했습니다.');
    } finally {
      copyBtn.disabled = !doc;
    }
  });

  // 상태바의 폴더 버튼이 부른다. 보고 있는 문서를 탐색기에서 골라 보여 준다.
  // 읽지 못한 문서라도 자리는 알 수 있으므로 열어 달라고 한 id를 쓴다.
  function reveal() {
    if (wantedId) api.aiDocs.reveal(wantedId);
  }

  return {
    isOpen: () => opened,
    open,
    close,
    reveal,
    toggleMode,
    // 지금 보고 있는 문서 id. 목록이 선택 표시를 맞출 때 쓴다.
    currentId: () => (doc ? doc.id : null),
  };
}
