// 편집 창. 본문 편집기, 상태바, 그리고 오른쪽 목록 패널(메모 · 추적 폴더 탭)을 한 화면에 엮는다.

import { createEditor } from '../editor-engine.js';
import { toAccelerator, prettyAccelerator, isCapturing } from './keycapture.js';
import { createNotePanel, formatTailPath } from './list.js';
import { createAiPanel } from './ai-panel.js';
import { createReaderSearch } from './reader-search.js';
import { createDocView } from './doc-view.js';

const shortcutEl = document.getElementById('shortcut');
const viewOnlyEl = document.getElementById('view-only');
const savedEl = document.getElementById('saved');
const countEl = document.getElementById('count');
const docViewPathEl = document.getElementById('doc-view-path');
const editorEl = document.getElementById('editor');
const readerEl = document.getElementById('reader');
const mdEl = document.getElementById('md');
const previewBtn = document.getElementById('preview');
const toastEl = document.getElementById('editor-toast');
const readerSearch = createReaderSearch({ readerEl, mdEl });

let toastTimer = null;
function showEditorToast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2200);
}

// 공백을 뺀 글자 수. 띄어쓰기·탭·줄바꿈을 모두 제외한다.
function updateCount(text) {
  const n = text.replace(/\s/g, '').length;
  countEl.textContent = n > 0 ? `${n.toLocaleString('ko-KR')}자` : '';
}

function setStatus(text, failed = false) {
  savedEl.textContent = text;
  savedEl.classList.toggle('failed', failed);
  if (!failed) savedEl.removeAttribute('title');
}

// 추적 폴더 탭과 왼쪽 읽기 전용 문서 보기(docView)를 함께 묶는다.
const openFolderBtn = document.getElementById('open-folder');
const OPEN_FOLDER_TITLE = {
  note: openFolderBtn.title,
  folderRoot: '현재 추적 폴더를 탐색기에서 열기',
  folderDoc: '선택한 파일을 탐색기 폴더에서 보기',
};

function exitFolderToNotes() {
  panel.switchTab('notes');
  focusEditor();
}

const panel = createNotePanel({
  onNotice: (message) => showEditorToast(message),
  onOpenFolderDoc: (folderId, id, opts) => docView.open(folderId, id, opts),
  onTabChange: (tab, selectedDocId) => {
    if (tab !== 'notes') {
      api.editor.flush();
      if (aiPanel.isOpen()) aiPanel.close(false);
      docView.enter();
      const cur = docView.currentDoc();
      if (cur && cur.folderId !== tab) {
        docView.clearDoc(false);
      }
      if (selectedDocId) {
        docView.open(tab, selectedDocId, { previewOnly: true });
      }
    } else {
      docView.close();
    }
  },
});

const docView = createDocView({
  shellEl: document.querySelector('.editor-shell'),
  onOpened: () => {
    openFolderBtn.title = OPEN_FOLDER_TITLE.folderRoot;
  },
  onClosed: () => {
    openFolderBtn.title = OPEN_FOLDER_TITLE.note;
    docViewPathEl.textContent = '';
    docViewPathEl.dataset.folderId = '';
    docViewPathEl.dataset.docId = '';
    docViewPathEl.removeAttribute('title');
    panel.cancelPreview();
    if (!panel.containsFocus()) focusEditor();
  },
  onDocChange: (doc) => {
    if (!docView.isOpen()) return;
    const relPath = doc && doc.id ? doc.id : '';
    const folderId = doc && doc.folderId ? doc.folderId : '';
    docViewPathEl.textContent = formatTailPath(relPath, 48);
    docViewPathEl.dataset.folderId = folderId;
    docViewPathEl.dataset.docId = relPath;
    if (relPath) docViewPathEl.title = `${relPath} (클릭하여 전체 경로 복사)`;
    else docViewPathEl.removeAttribute('title');
    openFolderBtn.title = relPath ? OPEN_FOLDER_TITLE.folderDoc : OPEN_FOLDER_TITLE.folderRoot;
  },
  onNotice: (message) => showEditorToast(message),
  onRequestExit: exitFolderToNotes,
});

docViewPathEl.addEventListener('click', async () => {
  const folderId = docViewPathEl.dataset.folderId;
  const id = docViewPathEl.dataset.docId;
  if (!id) return;
  const res = await api.folders.copyPath(folderId, id);
  if (res && res.ok) showEditorToast('파일 경로를 복사했습니다 ✓');
});

const editor = createEditor(editorEl, {
  placeholder: '생각나는 대로 적으세요. 저장은 알아서 됩니다.',
  onChange: (text) => {
    if (!savedEl.classList.contains('failed')) setStatus('');
    updateCount(text);
    api.editor.draft(text);
    aiPanel.onEditorChanged(text);
  },
});

const aiPanel = createAiPanel({
  getEditorText: () => editor.getText(),
  onReplaceNote: (text) => {
    if (reading) setReading(false);
    editor.replaceAll(text);
    showEditorToast('본문 교체 완료 ✓ (Ctrl+Z로 되돌리기 가능)');
  },
  onAppendNote: (text) => {
    if (reading) setReading(false);
    editor.appendText(text);
    showEditorToast('메모 끝에 추가 완료 ✓ (Ctrl+Z로 되돌리기 가능)');
  },
  onReturnFocus: () => focusEditor(),
});

function applyMeta(payload) {
  if (payload.shortcut) {
    shortcutEl.hidden = false;
    shortcutEl.textContent = prettyAccelerator(payload.shortcut);
  } else {
    shortcutEl.hidden = true;
    shortcutEl.textContent = '';
  }
  viewOnlyEl.hidden = !payload.viewOnly;
}

/* ---------------------------------------------------------------- 편집과 읽기 */

let reading = false;

function putHtml(html) {
  mdEl.innerHTML = html;
  for (const el of mdEl.querySelectorAll('style, link, base, meta')) el.remove();
  for (const img of mdEl.querySelectorAll('img')) {
    const src = (img.getAttribute('src') || '').trim();
    if (src && !/^data:image\//i.test(src)) img.removeAttribute('src');
  }
}

function setReading(next, html) {
  readerSearch.close(false);
  reading = next;
  readerEl.hidden = !next;
  editorEl.hidden = next;
  previewBtn.classList.toggle('on', next);
  previewBtn.title = next ? '편집 (Ctrl+E)' : '미리보기 (Ctrl+E)';

  if (next) {
    putHtml(html);
    readerEl.scrollTop = 0;
    return;
  }
  mdEl.textContent = '';
}

function focusEditor() {
  if (reading) readerEl.focus();
  else editor.focus();
}

/* ---------------------------------------------------------------- 메인에서 오는 것 */

api.editor.onLoad((payload) => {
  docView.close();
  editor.setText(payload.content);
  updateCount(payload.content);
  applyMeta(payload);

  setReading(Boolean(payload.html), payload.html);

  const keepPanelFocus = Boolean(payload.id) && panel.containsFocus();
  if (!keepPanelFocus) focusEditor();

  panel.setCurrent(payload.id);
  aiPanel.onNoteLoaded(payload.id, payload.content);
  setStatus(payload.id ? '' : '새 메모');
});

api.editor.onMeta(applyMeta);

api.editor.onSaved((payload) => {
  const at = new Date(payload.at);
  setStatus(`저장됨 ${at.toLocaleTimeString('ko-KR')}`);
  if (payload && payload.id) {
    panel.syncNewCurrent(payload.id);
    aiPanel.onNoteSaved(payload.id);
  }
});

api.editor.onSaveFailed((payload) => {
  setStatus('저장 실패', true);
  if (payload && payload.message) savedEl.title = payload.message;
});

const aiTriggerBtn = document.getElementById('ai-btn');
let appShortcuts = { toggleAi: 'Ctrl+J' };

api.editor.onShortcuts((next) => {
  if (!next || typeof next !== 'object') return;
  appShortcuts = { ...appShortcuts, ...next };
  const label = appShortcuts.toggleAi ? ` (${prettyAccelerator(appShortcuts.toggleAi)})` : '';
  aiTriggerBtn.title = `현재 메모 AI 대화 열기/닫기${label}`;
});

/* ---------------------------------------------------------------- 상태바 버튼 */

window.addEventListener('blur', () => api.editor.flush());

document.getElementById('new-note').addEventListener('click', () => {
  api.editor.newNote();
});

openFolderBtn.addEventListener('click', () => {
  if (docView.isOpen()) {
    docView.reveal(panel.isFolderMode() ? panel.activeTab() : '');
    return;
  }
  api.editor.openFolder();
  focusEditor();
});

document.getElementById('settings-btn').addEventListener('click', () => {
  api.editor.openSettings();
});

const PREVIEW_MESSAGE = {
  empty: '내용을 입력하면 미리볼 수 있습니다',
  nothing: '꾸며서 보여 줄 것이 없는 메모입니다',
  failed: '미리보기를 만들지 못했습니다',
};

async function togglePreview() {
  if (docView.isOpen()) {
    docView.toggleMode();
    return;
  }
  if (reading) {
    setReading(false);
    editor.focus();
    return;
  }

  const result = await api.editor.preview();
  if (!result.ok) {
    setStatus(PREVIEW_MESSAGE[result.reason] || PREVIEW_MESSAGE.failed);
    editor.focus();
    return;
  }
  setReading(true, result.html);
  readerEl.focus();
}

previewBtn.addEventListener('click', togglePreview);

/* ---------------------------------------------------------------- 창 안의 키 */

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (e.defaultPrevented) return;
  if (isCapturing()) return;

  e.preventDefault();

  if (panel.closeOverlay()) return;

  if (aiPanel.isOpen()) {
    aiPanel.close(true);
    return;
  }

  if (docView.isOpen()) {
    if (docView.isSearchOpen()) {
      docView.closeSearch(true);
      return;
    }
    if (panel.containsFocus() && panel.clearSearch()) return;
    exitFolderToNotes();
    return;
  }

  if (reading && readerSearch.isOpen()) {
    readerSearch.close(true);
    return;
  }

  if (panel.containsFocus()) {
    if (panel.clearSearch()) return;
    focusEditor();
    return;
  }

  api.editor.hide();
});

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  if (isCapturing()) return;

  const pressed = toAccelerator(e);
  if (pressed && appShortcuts.toggleAi && pressed === appShortcuts.toggleAi) {
    if (docView.isOpen()) return;
    e.preventDefault();
    aiPanel.toggle();
    return;
  }

  if (docView.isOpen() && !e.altKey && !e.metaKey) {
    if (e.ctrlKey && !e.shiftKey && e.code === 'KeyF') {
      e.preventDefault();
      docView.openSearch();
      return;
    }
    if (docView.isSearchOpen() && (e.code === 'F3' || (e.ctrlKey && e.code === 'KeyG'))) {
      e.preventDefault();
      docView.stepSearch(e.shiftKey ? -1 : 1);
      return;
    }
  }

  if (reading && !docView.isOpen() && !e.altKey && !e.metaKey) {
    if (e.ctrlKey && !e.shiftKey && e.code === 'KeyF') {
      e.preventDefault();
      readerSearch.open();
      return;
    }
    if (readerSearch.isOpen() && (e.code === 'F3' || (e.ctrlKey && e.code === 'KeyG'))) {
      e.preventDefault();
      readerSearch.step(e.shiftKey ? -1 : 1);
      return;
    }
  }

  if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;

  if (e.key === 'PageUp') {
    if (docView.isOpen()) return;
    api.editor.navigate('up', panel.visibleIds());
  } else if (e.key === 'PageDown') {
    if (docView.isOpen()) return;
    api.editor.navigate('down', panel.visibleIds());
  } else if (e.code === 'KeyN') {
    api.editor.newNote();
  } else if (e.code === 'KeyE') {
    togglePreview();
  } else {
    return;
  }

  e.preventDefault();
});

api.editor.ready();
