// 편집 창 왼쪽의 추적 폴더 문서 보기(#doc-view).
//
// 추적 폴더 탭이 열려 있는 동안 메모 편집기를 가리고 읽기 전용 화면을 띄운다.
// - .txt 및 순수 텍스트(.java·.patch·.sql·.js·.py·.xml·.log 등): 텍스트로 바로 표시 (상단 기본 프로그램으로 열기 지원)
// - .md / .markdown: 프론트매터·상대 이미지를 처리한 마크다운 서식으로 표시 (원문 보기 · 기본 프로그램으로 열기 지원)
// - .html / .htm: sandbox iframe으로 문서 자체를 표시 (브라우저로 열기 · 원문 보기 지원)
// - 그 밖의 확장자(엑셀, 이미지, PDF, 한글, 워드, 바이너리 등) 및 대용량 파일:
//   윈도우 기본 프로그램이 지정된 형식만 클릭·Enter 시 바로 열며, 미지정 형식은 왼쪽 요약 카드에서 직접 [기본 프로그램으로 열기]로 연다.

import { createPaneSearch } from './reader-search.js';

const LOAD_MESSAGE = {
  missing: '파일을 찾을 수 없습니다. 옮겨졌거나 삭제되었을 수 있습니다.',
  'too-large': '파일 크기가 커서 메모장 안에서는 미리보지 않습니다. 기본 프로그램으로 열어 확인하세요.',
  'read-failed': '파일을 읽지 못했습니다. 다른 프로그램이 사용 중일 수 있습니다.',
};

const EMPTY_GUIDE =
  '오른쪽 목록에서 파일을 선택하세요.\ntxt · md · html 및 java · sql · patch 등 텍스트 문서는 여기서 바로 보여 주고, 그 밖의 파일은 기본 프로그램으로 열립니다.';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatFullDate(ms) {
  if (!ms) return '-';
  const d = new Date(ms);
  return d.toLocaleString('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function createDocView({
  shellEl,
  onOpened = () => {},
  onClosed = () => {},
  onDocChange = () => {},
  onNotice = () => {},
  onRequestExit = () => {},
}) {
  const viewEl = document.getElementById('doc-view');
  const barEl = document.getElementById('doc-view-bar');
  const openExtBtn = document.getElementById('doc-view-open-ext');
  const modeBtn = document.getElementById('doc-view-mode');
  const statusEl = document.getElementById('doc-view-status');
  const bodyEl = document.getElementById('doc-view-body');
  const emptyEl = document.getElementById('doc-view-empty');
  const externalEl = document.getElementById('doc-view-external');
  const mdEl = document.getElementById('doc-view-md');
  const txtEl = document.getElementById('doc-view-txt');
  const sourceEl = document.getElementById('doc-view-source');
  const frameEl = document.getElementById('doc-view-frame');

  let doc = null;
  let opened = false;
  let showSource = false;
  let wantedFolderId = null;
  let wantedId = null;

  function isFrameActive() {
    return Boolean(doc && doc.isHtml && doc.fileUrl && !showSource && !frameEl.hidden);
  }

  function activeDomTarget() {
    if (!doc || !doc.inApp) return null;
    if (!txtEl.hidden) return txtEl;
    if (!mdEl.hidden) return mdEl;
    if (!sourceEl.hidden) return sourceEl;
    return null;
  }

  const docSearch = createPaneSearch({
    barEl: document.getElementById('doc-view-search'),
    inputEl: document.getElementById('doc-view-search-input'),
    countEl: document.getElementById('doc-view-search-count'),
    prevBtn: document.getElementById('doc-view-search-prev'),
    nextBtn: document.getElementById('doc-view-search-next'),
    closeBtn: document.getElementById('doc-view-search-close'),
    getTargetEl: activeDomTarget,
    isFrameMode: isFrameActive,
    findInFrame: (payload) => api.folders.findInFrame(payload),
    clearFrameFind: () => api.folders.clearFrameFind(),
    onReturnFocus: () => {
      if (!isFrameActive()) bodyEl.focus();
    },
  });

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

  function putHtml(html) {
    mdEl.innerHTML = html;
    for (const el of mdEl.querySelectorAll('style, link, base, meta, iframe, object, embed')) el.remove();
    for (const input of mdEl.querySelectorAll('input, textarea, select')) {
      input.disabled = true;
      input.readOnly = true;
    }
    for (const img of mdEl.querySelectorAll('img')) {
      const src = (img.getAttribute('src') || '').trim();
      if (!src) continue;
      if (!/^data:image\//i.test(src) && !/^file:\/\/\/[a-zA-Z]:\//.test(src)) {
        img.removeAttribute('src');
      }
    }
  }

  function blankFrame() {
    if (frameEl.getAttribute('src') !== 'about:blank') frameEl.src = 'about:blank';
  }

  function paintEmpty(showGuide = true) {
    docSearch.clearHighlights();
    barEl.hidden = true;
    openExtBtn.hidden = true;
    modeBtn.hidden = true;
    modeBtn.disabled = true;
    blankFrame();
    externalEl.textContent = '';
    mdEl.textContent = '';
    txtEl.textContent = '';
    txtEl.classList.remove('code-txt');
    sourceEl.textContent = '';
    externalEl.hidden = true;
    mdEl.hidden = true;
    txtEl.hidden = true;
    sourceEl.hidden = true;
    frameEl.hidden = true;
    emptyEl.textContent = EMPTY_GUIDE;
    emptyEl.hidden = !showGuide;
  }

  async function triggerExternalOpen(folderId, id) {
    if (!folderId || !id) return;
    const res = await api.folders.openExternal(folderId, id);
    if (res && res.ok) {
      onNotice(`기본 프로그램으로 열었습니다: ${res.name || id.split('/').pop()}`);
    } else if (res && res.error) {
      showStatus(`파일을 열지 못했습니다: ${res.error}`, true);
    }
  }

  function paintExternalCard(info, { isTooLarge = false } = {}) {
    docSearch.close(false);
    barEl.hidden = true;
    blankFrame();
    emptyEl.hidden = true;
    mdEl.hidden = true;
    txtEl.hidden = true;
    sourceEl.hidden = true;
    frameEl.hidden = true;
    mdEl.textContent = '';
    txtEl.textContent = '';
    sourceEl.textContent = '';

    externalEl.textContent = '';
    const card = document.createElement('div');
    card.className = 'ext-file-card';

    const head = document.createElement('div');
    head.className = 'ext-file-head';

    const badge = document.createElement('span');
    badge.className = 'ext-file-badge';
    badge.textContent = info.ext || 'FILE';

    const nameEl = document.createElement('div');
    nameEl.className = 'ext-file-name';
    nameEl.textContent = info.name || info.id.split('/').pop() || info.id;

    head.append(badge, nameEl);

    const meta = document.createElement('div');
    meta.className = 'ext-file-meta';
    const lines = [
      `폴더 위치: ${info.dir || '(최상위 폴더)'}`,
      `파일 크기: ${formatBytes(info.size)}`,
      `최근 수정: ${formatFullDate(info.mtime)}`,
      `파일 생성: ${formatFullDate(info.btime)}`,
    ];
    meta.innerText = lines.join('\n');

    const guide = document.createElement('p');
    guide.className = 'ext-file-guide';
    if (isTooLarge) {
      guide.textContent = '파일 크기가 8MB를 넘어 메모장 안에서는 미리보지 않습니다. 아래 [기본 프로그램으로 열기]로 확인하세요.';
    } else if (info.hasDefaultApp === false) {
      guide.textContent =
        '이 확장자에 지정된 윈도우 기본 프로그램이 없어 목록 클릭 시 자동으로 열지 않았습니다. 열어야 할 때 아래 [기본 프로그램으로 열기]를 눌러 외부 프로그램을 선택해 여세요.';
    } else {
      guide.textContent =
        '이 파일 형식은 지정된 윈도우 기본 프로그램(엑셀·이미지 뷰어·PDF 리더 등)으로 열립니다. 목록에서 클릭하거나 Enter를 누르면 바로 실행됩니다.';
    }

    const actions = document.createElement('div');
    actions.className = 'ext-file-actions';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'primary';
    openBtn.textContent = '기본 프로그램으로 열기';
    openBtn.addEventListener('click', () => triggerExternalOpen(info.folderId, info.id));

    const revealBtn = document.createElement('button');
    revealBtn.type = 'button';
    revealBtn.textContent = '폴더에서 보기';
    revealBtn.addEventListener('click', () => api.folders.reveal(info.folderId, info.id));

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = '경로 복사';
    copyBtn.addEventListener('click', async () => {
      const res = await api.folders.copyPath(info.folderId, info.id);
      if (res && res.ok) onNotice('파일 경로를 복사했습니다 ✓');
    });

    actions.append(openBtn, revealBtn, copyBtn);
    card.append(head, meta, guide, actions);
    externalEl.appendChild(card);
    externalEl.hidden = false;
  }

  function enter() {
    if (!opened) {
      opened = true;
      viewEl.hidden = false;
      shellEl.classList.add('doc-viewing');
      onOpened();
    }
    if (!doc && !wantedId) {
      paintEmpty(true);
      onDocChange(null);
    }
  }

  function paint({ keepScroll = false } = {}) {
    if (doc.kind === 'external') {
      paintExternalCard(doc, { isTooLarge: false });
      onDocChange(doc);
      return;
    }

    const scrollTop = keepScroll ? bodyEl.scrollTop : 0;
    docSearch.clearHighlights();
    emptyEl.hidden = true;
    externalEl.hidden = true;
    externalEl.textContent = '';
    mdEl.hidden = true;
    txtEl.hidden = true;
    sourceEl.hidden = true;
    frameEl.hidden = true;

    barEl.hidden = false;
    openExtBtn.hidden = false;
    openExtBtn.textContent = doc.isHtml ? '브라우저로 열기' : '기본 프로그램으로 열기';
    openExtBtn.title = doc.isHtml
      ? '기본 웹 브라우저에서 열기'
      : '윈도우 기본 프로그램이나 선택한 외부 프로그램으로 열기';

    if (doc.kind === 'txt') {
      modeBtn.hidden = true;
      modeBtn.disabled = true;
      blankFrame();
      mdEl.textContent = '';
      sourceEl.textContent = '';
      txtEl.classList.toggle('code-txt', Boolean(doc.isCodeTxt));
      txtEl.textContent = doc.source;
      txtEl.hidden = false;
      bodyEl.scrollTop = scrollTop;
      docSearch.refresh();
      onDocChange(doc);
      return;
    }

    txtEl.textContent = '';
    txtEl.classList.remove('code-txt');
    const rendered = doc.isHtml ? Boolean(doc.fileUrl) : typeof doc.html === 'string' && doc.html.trim() !== '';
    const source = showSource || !rendered;
    modeBtn.hidden = false;
    modeBtn.textContent = source ? '서식 보기' : '원문 보기';
    modeBtn.disabled = !rendered;

    if (source || !doc.isHtml) blankFrame();

    if (source) {
      sourceEl.textContent = doc.source;
      sourceEl.hidden = false;
      mdEl.textContent = '';
      bodyEl.scrollTop = scrollTop;
      docSearch.refresh();
    } else if (doc.isHtml) {
      if (frameEl.src === doc.fileUrl) frameEl.src = 'about:blank';
      frameEl.src = doc.fileUrl;
      frameEl.hidden = false;
      mdEl.textContent = '';
      sourceEl.textContent = '';
    } else {
      putHtml(doc.html);
      mdEl.hidden = false;
      sourceEl.textContent = '';
      bodyEl.scrollTop = scrollTop;
      docSearch.refresh();
    }
    onDocChange(doc);
  }

  frameEl.addEventListener('load', () => {
    if (!opened || !isFrameActive()) return;
    if (docSearch.isOpen()) docSearch.refresh();
  });

  function clearDoc(notify = true) {
    const pending = wantedId !== null || doc !== null;
    wantedFolderId = null;
    wantedId = null;
    doc = null;
    showSource = false;
    docSearch.close(false);
    hideStatus();
    if (opened) {
      paintEmpty(true);
      onDocChange(null);
    }
    if (pending && notify) api.folders.close();
  }

  function close(notify = true) {
    const pending = wantedId !== null;
    wantedFolderId = null;
    wantedId = null;
    docSearch.close(false);
    if (!opened) {
      if (pending && notify) api.folders.close();
      return;
    }
    opened = false;
    doc = null;
    showSource = false;
    hideStatus();
    paintEmpty(true);
    viewEl.hidden = true;
    shellEl.classList.remove('doc-viewing');
    onDocChange(null);
    if (notify) api.folders.close();
    onClosed();
  }

  api.folders.onLoad((payload) => {
    if (payload && payload.reset) {
      clearDoc(false);
      return;
    }
    if (!payload || payload.id !== wantedId || payload.folderId !== wantedFolderId) return;

    if (!payload.ok) {
      if (payload.reason === 'too-large') {
        enter();
        doc = { ...payload, kind: 'external', inApp: false };
        hideStatus();
        paintExternalCard(doc, { isTooLarge: true });
        onDocChange(doc);
        return;
      }
      const sameDoc = Boolean(doc) && payload.id === doc.id && payload.folderId === doc.folderId;
      if (!sameDoc) {
        enter();
        doc = null;
        paintEmpty(false);
        onDocChange({ folderId: payload.folderId, id: payload.id });
      }
      showStatus(LOAD_MESSAGE[payload.reason] || '파일을 열지 못했습니다.', true);
      return;
    }

    const sameDoc = Boolean(doc) && doc.id === payload.id && doc.folderId === payload.folderId;
    if (!sameDoc) showSource = false;
    doc = payload;
    enter();
    hideStatus();
    paint({ keepScroll: sameDoc });
    if (sameDoc && payload.inApp) showStatus('파일이 변경되어 다시 읽었습니다.');
  });

  function toggleMode() {
    if (!doc || !doc.inApp || doc.kind === 'txt' || modeBtn.disabled) return;
    const focusWasInFrame = document.activeElement === frameEl;
    showSource = !showSource;
    paint();
    if (focusWasInFrame) bodyEl.focus();
  }

  function openSearch() {
    if (!opened || !doc || !doc.inApp) return;
    docSearch.open();
  }

  async function open(folderId, id, { previewOnly = false } = {}) {
    if (!folderId || !id) return;
    enter();
    wantedFolderId = folderId;
    wantedId = id;
    const res = await api.folders.open(folderId, id, previewOnly);
    if (res && res.openedExternal) {
      if (res.ok) {
        onNotice(`기본 프로그램으로 열었습니다: ${res.name || id.split('/').pop()}`);
      } else if (res.error) {
        showStatus(`기본 프로그램으로 열지 못했습니다: ${res.error}`, true);
      }
    }
  }

  api.folders.onKey((key) => {
    if (!opened) return;
    if (key === 'escape') {
      if (docSearch.isOpen()) docSearch.close(false);
      else onRequestExit();
    } else if (key === 'toggle') {
      toggleMode();
    } else if (key === 'find') {
      openSearch();
    } else if (key === 'find-next') {
      docSearch.step(1);
    } else if (key === 'find-prev') {
      docSearch.step(-1);
    }
  });

  modeBtn.addEventListener('click', toggleMode);
  openExtBtn.addEventListener('click', () => {
    if (doc && doc.folderId && doc.id) triggerExternalOpen(doc.folderId, doc.id);
  });

  function reveal(fallbackFolderId = '') {
    api.folders.reveal(wantedFolderId || fallbackFolderId, wantedId || '');
  }

  return {
    isOpen: () => opened,
    enter,
    open,
    clearDoc,
    close,
    reveal,
    toggleMode,
    openSearch,
    stepSearch: (delta) => docSearch.step(delta),
    closeSearch: (returnFocus = false) => docSearch.close(returnFocus),
    isSearchOpen: () => docSearch.isOpen(),
    currentDoc: () => (doc ? { folderId: doc.folderId, id: doc.id } : wantedId ? { folderId: wantedFolderId, id: wantedId } : null),
  };
}
