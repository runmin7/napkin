// 지금 편집 중인 메모와, 그것을 둘러싼 동작들.
//
// 편집 중인 내용은 메인 프로세스가 들고 있다가 저장 시점마다 디스크로 내려쓴다.
// 렌더러에 저장을 요청하고 응답을 기다리는 구조였다면 창이 닫히는 순간의 저장을 놓칠 수 있다.
//
// 이 파일이 다루는 것은 전부 "지금 열려 있는 메모"를 중심으로 돈다. 저장, 다른 메모로
// 넘어가기, 목록 새로 그리기, 즐겨찾기와 단축키 걸기까지. 억지로 더 쪼개면 서로를 부르는
// 배선만 늘어 흐름을 따라가기가 오히려 어려워진다.

const { clipboard, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const {
  LOCAL_DEFAULT_DIR,
  makeTrackedFolderId,
  normalizeTrackedFolders,
  normalizeStorageDir,
  getStorageConfig,
  saveStorageConfig,
  inspectStorageDir,
  getNotesDir,
  ensureDirs,
  sweepTempNotes,
} = require('./paths');
const {
  AI_PROVIDERS,
  settings,
  loadSettings,
  normalizeAiSettings,
  saveSettings,
  pruneMissing,
  rememberLastNote,
} = require('./settings-store');
const {
  isNoteId,
  notePath,
  noteExists,
  createNoteId,
  readNote,
  writeNote,
  titleOf,
  noteIdsByRecency,
  clearNoteCache,
} = require('./note-store');
const { setQuery, buildList, noteIdsInListOrder } = require('./note-list');
const { SHORTCUT_LABELS, GLOBAL_SHORTCUT_KEYS, findAcceleratorOwner } = require('./accelerators');
const { applyShortcuts, registerShortcuts } = require('./shortcuts');
const { renderMarkdown, renderDocMarkdown } = require('./markdown');
const { pathToFileURL } = require('url');
const aiStore = require('./ai-store');
const aiRunner = require('./ai-runner');
const trackedFolders = require('./tracked-folders');
const { hasDefaultExternalApp, invalidateDefaultAppCache, openWithDialog } = require('./win-assoc');
const windows = require('./windows');
const saveFailure = require('./save-failure');
const { EDITOR, NOTE, LIST, AI, FOLDERS } = require('../../shared/channels');

// draft 객체는 참조를 고정한다. 내용을 갈아 끼울 때도 새 객체를 만들지 않고 덮어쓴다.
const draft = { id: null, content: '', savedContent: null };
let draftTimer = null;
const AUTOSAVE_DELAY = 600;

// 메모를 훑는 동안에는 목록 순서를 고정한다. 저장으로 수정시각이 바뀌어도 훑던 순서가 흔들리지 않는다.
let navOrder = null;
// 그 순서가 검색으로 걸러진 것이었는지. 걸러진 범위는 훑는 내내 지켜야 한다.
let navFiltered = false;

// 아직 파일 id가 없는 새 메모에서 미리 정해 둔 '대화 유지' 여부(기본값은 '대화 유지 안 함').
let pendingNewNoteKeepContext = false;

/* ---------------------------------------------------------------- 자동 저장 */

function replaceDraft(id, content, savedContent) {
  Object.assign(draft, { id, content, savedContent });
  pendingNewNoteKeepContext = false;
}

// 아직 디스크에 닿지 않은 편집 내용. 목록과 검색이 방금 친 글자까지 보게 한다.
function pendingEdit() {
  return draft.id ? { id: draft.id, content: draft.content } : null;
}

// 화면에만 있고 디스크에는 아직 없는 내용이 있는가.
function isDirty() {
  return draft.savedContent !== draft.content;
}

function setDraftContent(content) {
  draft.content = content;
  updateEditorTitle();
  scheduleAutosave();
}

function scheduleAutosave() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(flushDraft, AUTOSAVE_DELAY);
}

// 지금 바로 디스크에 내려쓴다. 저장된(또는 이미 저장되어 있던) 메모의 id를 돌려주고,
// 쓸 것이 없으면 null을 돌려준다.
function flushDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;

  if (draft.id === null) {
    // 빈 메모는 파일을 만들지 않는다. 첫 글자가 들어온 순간에야 파일이 생긴다.
    if (draft.content.trim() === '') return null;
    draft.id = createNoteId();
    draft.savedContent = null;
    if (pendingNewNoteKeepContext && !settings.keepContextAiNotes.includes(draft.id)) {
      settings.keepContextAiNotes.push(draft.id);
      saveSettings();
    }
    pendingNewNoteKeepContext = false;
  }
  // 내용이 그대로면 쓰지 않는다. 열어보기만 했을 때 수정시각이 밀려 목록 순서가 뒤바뀌는 것을 막는다.
  if (!isDirty()) return draft.id;

  const failure = writeNote(draft.id, draft.content);
  if (failure) {
    saveFailure.report(failure);
    return draft.id;
  }
  saveFailure.clear();

  draft.savedContent = draft.content;
  rememberLastNote(draft.id);

  windows.sendToEditor(NOTE.SAVED, { id: draft.id, at: Date.now() });
  refreshList();
  return draft.id;
}

function confirmLeaveUnsaved(detail) {
  return saveFailure.confirmLeaveUnsaved(detail, isDirty());
}

// 메모를 갈아 끼우기 직전에 부른다. 넘어가도 좋다고 답해야 true.
function mayReplaceDraft() {
  return confirmLeaveUnsaved(
    '지금 다른 메모로 넘어가면 방금 쓴 내용이 사라집니다.\n\n머물러서 내용을 다른 곳에 옮겨 두시기를 권합니다.'
  );
}

/* ---------------------------------------------------------------- 화면에 알리기 */

// 창 제목과 작업표시줄에 메모 첫 줄이 그대로 보이게 한다. 내용이 비면 앱 이름으로 돌아간다.
function updateEditorTitle() {
  windows.setEditorTitle(titleOf(draft.content) || '빠른 메모');
}

function editorPayload() {
  return {
    id: draft.id,
    content: draft.content,
    favorite: draft.id ? settings.favorites.includes(draft.id) : false,
    shortcut: draft.id ? settings.noteShortcuts[draft.id] || null : null,
    viewOnly: draft.id ? settings.viewOnlyNotes.includes(draft.id) : false,
  };
}

function sendEditorLoad() {
  updateEditorTitle();
  const payload = editorPayload();

  // 조회 전용으로 표시한 메모는 여는 순간 이미 렌더링된 모습이어야 한다. 본문과 같은 편에 실어
  // 보내면 편집기를 먼저 그렸다가 바꿔 끼우는 깜빡임이 없고, 화면과의 왕복도 한 번으로 끝난다.
  //
  // 표시가 없는 메모에서는 만들지 않는다. 메모를 열 때마다 쓰지도 않을 변환을 돌릴 이유가 없다.
  // 이 일을 editorPayload()가 아니라 여기서 하는 이유도 같다. 그쪽은 sendEditorMeta()도 쓰는데,
  // 거기에 html을 넣으면 별을 누를 때마다, 단축키를 걸 때마다 변환이 돈다.
  //
  // 표시는 걸려 있는데 보여 줄 것이 없는 메모는 편집기로 연다. 빈 화면을 주면 고장으로 보인다.
  // 변환이 실패해도 마찬가지다. 여기서 예외가 올라가면 note:load 자체가 나가지 못해, 화면은
  // 이전 메모를 띄운 채인데 메인은 이 메모를 쥔 어긋난 상태가 된다. 그대로 글을 치면
  // 이 메모 파일이 이전 메모의 내용으로 덮인다.
  if (payload.viewOnly) {
    try {
      const html = renderMarkdown(draft.content);
      if (html.trim() !== '') payload.html = html;
    } catch (err) {
      console.error('메모를 렌더링하지 못했습니다. 편집기로 엽니다:', err);
    }
  }

  windows.sendToEditor(NOTE.LOAD, payload);
}

// 편집 창의 별 표시 등 메모에 딸린 정보만 다시 보낸다. 본문은 건드리지 않는다.
function sendEditorMeta(id) {
  if (draft.id === id) windows.sendToEditor(NOTE.META, editorPayload());
}

function refreshList() {
  windows.sendToEditor(LIST.DATA, buildList(pendingEdit()));
}

function settingsPayload() {
  const entries = Object.entries(settings.noteShortcuts);
  const edit = pendingEdit();
  const noteShortcuts = entries.map(([id, accelerator]) => {
    const content = edit && edit.id === id ? edit.content : readNote(id);
    return { id, accelerator, title: titleOf(content) };
  });
  return { shortcuts: { ...settings.shortcuts }, noteShortcuts };
}

// 설정 창이 닫혀 있으면 내용을 만들지도 않는다. settingsPayload()가 메모 폴더를 훑으므로,
// 메모를 지우거나 단축키를 걸 때마다 보지도 않을 목록을 읽는 일이 생긴다.
function refreshSettingsWindow() {
  if (!windows.hasSettingsWindow()) return;
  windows.sendToSettings(settingsPayload());
}

/* ---------------------------------------------------------------- 메모 열기 */

// silent는 자동 실행으로 켜진 경우다. 메모를 읽어 쥐고만 있고 창은 띄우지 않는다.
// 나중에 트레이나 단축키로 창을 열면 editor:ready가 sendEditorLoad를 부르므로
// 지금 쥔 내용이 그때 그대로 실린다. 창이 없는 동안 보낼 곳도 없는 것은 보내지 않는다.
function loadIntoEditor(id, { silent = false } = {}) {
  const content = id ? readNote(id) : '';
  replaceDraft(id, content, id ? content : null);
  rememberLastNote(id);
  if (silent) return;
  windows.showEditor();
  sendEditorLoad();
}

// 목록 선택이나 메모 단축키처럼 탐색 밖에서 들어오는 진입. 훑던 순서는 여기서 버린다.
function openNote(id) {
  if (!isNoteId(id)) return;
  flushDraft();
  if (!mayReplaceDraft()) return;
  navOrder = null;

  // 앱이 켜져 있는 동안 탐색기에서 지운 메모일 수 있다. 딸린 설정까지 함께 정리한다.
  if (!noteExists(id)) {
    pruneMissing();
    saveSettings();
    applyShortcuts();
    refreshList();
    refreshSettingsWindow();
    return;
  }
  loadIntoEditor(id);
}

function newNote() {
  flushDraft();
  if (!mayReplaceDraft()) return;
  navOrder = null;
  replaceDraft(null, '', null);
  windows.showEditor();
  sendEditorLoad();
}

// 앱을 켤 때 무엇을 보여 줄지 정한다.
// 마지막으로 보던 메모가 우선이고, 그 기록이 없어졌더라도 메모가 남아 있다면
// 빈 새 메모 대신 가장 최근 메모를 연다. 쓰던 메모가 사라진 것처럼 보이지 않게 하기 위해서다.
function openInitialNote({ silent = false } = {}) {
  if (noteExists(settings.lastNote)) {
    loadIntoEditor(settings.lastNote, { silent });
    return;
  }
  const recent = noteIdsByRecency();
  if (recent.length > 0) {
    loadIntoEditor(recent[0], { silent });
    return;
  }
  // 메모가 하나도 없는 첫 실행. 조용히 켜는 중이라면 빈 메모만 쥐고 창은 열지 않는다.
  // newNote를 쓰지 않는 이유는 그쪽이 창을 띄우는 것까지 한 묶음이기 때문이다.
  if (silent) {
    loadIntoEditor(null, { silent });
    return;
  }
  newNote();
}

/* ---------------------------------------------------------------- 훑기 */

// 훑는 사이에 탐색기에서 지워진 메모는 건너뛴다. 지운 메모가 빈 창으로 되살아나지 않도록.
function nextExisting(order, from, step) {
  for (let i = from; i >= 0 && i < order.length; i += step) {
    if (noteExists(order[i])) return order[i];
  }
  return null;
}

// 화면에 보이는 목록을 그대로 훑는다. 검색으로 걸러진 목록이면 걸러진 것만 오간다.
// 그래서 순서는 화면 쪽에서 받아 온다. 메인이 따로 계산하면 화면과 어긋난다.
function navigate(direction, visibleOrder) {
  if (direction !== 'up' && direction !== 'down') return;

  // 훑기를 시작한 시점의 순서를 얼려 둔다. 저장이 수정시각을 바꿔도 훑던 순서가 흔들리지 않는다.
  if (!navOrder) {
    // 목록은 늘 떠 있으므로 화면에서 받은 순서를 그대로 쓴다. 배열이 아닌 것이 올 자리는
    // 없지만, 넘어온 값을 그대로 믿지는 않는다. 그때는 목록에 보일 순서를 여기서 만든다.
    const listOrder = noteIdsInListOrder();
    navOrder = Array.isArray(visibleOrder) ? visibleOrder.filter(isNoteId) : listOrder;
    navFiltered = navOrder.length !== listOrder.length;
  }
  flushDraft();
  if (!mayReplaceDraft()) return;
  // 방금 저장으로 생긴 메모는 화면 목록에 아직 없다. 그 메모까지 넣어 순서를 다시 잡는다.
  // 단 검색으로 걸러 둔 목록이라면 다시 잡지 않는다. 걸러 낸 메모들이 되살아나 버린다.
  if (!navFiltered && draft.id && !navOrder.includes(draft.id)) navOrder = noteIdsInListOrder();

  const order = navOrder;
  if (order.length === 0) return;

  const current = draft.id ? order.indexOf(draft.id) : -1;
  if (current === -1) {
    // 목록에 없는 메모(저장 전 새 메모, 검색에 걸러진 메모)에서 눌렀다면 맨 위부터 시작한다.
    const first = nextExisting(order, 0, 1);
    if (first) loadIntoEditor(first);
    return;
  }
  const step = direction === 'up' ? -1 : 1;
  const target = nextExisting(order, current + step, step);
  if (target) loadIntoEditor(target);
}

/* ---------------------------------------------------------------- 목록 패널 */

function search(query) {
  setQuery(query);
  // 보이는 목록이 달라졌으니 얼려 둔 이동 순서도 버린다.
  navOrder = null;
  refreshList();
}

/* ---------------------------------------------------------------- 즐겨찾기 */

function toggleFavorite(id) {
  if (!isNoteId(id)) return;
  const at = settings.favorites.indexOf(id);
  if (at === -1) settings.favorites.push(id);
  else settings.favorites.splice(at, 1);
  saveSettings();
  // 즐겨찾기는 목록 맨 위로 올라간다. 얼려 둔 이동 순서가 화면과 어긋나므로 버린다.
  navOrder = null;
  refreshList();
  sendEditorMeta(id);
}

/* ---------------------------------------------------------------- 조회 전용 */

// 다 쓰고 나면 읽기만 하는 메모에 거는 표시. 그 메모를 열면 편집기 대신 렌더링된 모습이 나온다.
// 잠그는 것이 아니라 여는 순간의 기본값이라, 화면에서 미리보기 버튼을 누르면 편집으로 돌아간다.
//
// 즐겨찾기와 달리 navOrder를 버리지 않는다. 이 표시는 목록에 보이는 순서를 바꾸지 않으므로
// 얼려 둔 이동 순서가 화면과 어긋나지 않는다. 버리면 훑던 자리만 이유 없이 처음으로 돌아간다.
function toggleViewOnly(id) {
  if (!isNoteId(id)) return;
  const at = settings.viewOnlyNotes.indexOf(id);
  if (at === -1) settings.viewOnlyNotes.push(id);
  else settings.viewOnlyNotes.splice(at, 1);
  saveSettings();
  refreshList();
  // 지금 그 메모를 열어 두고 있다면 상태바의 표시도 함께 바뀐다. 보고 있는 모습은 건드리지 않는다.
  sendEditorMeta(id);
}

/* ---------------------------------------------------------------- 폴더 */

function openNotesFolder() {
  // 저장된 메모를 보고 있으면 그 파일을 고른 채로 폴더를 연다. 어느 파일인지 바로 보인다.
  flushDraft();
  if (noteExists(draft.id)) {
    shell.showItemInFolder(notePath(draft.id));
    return;
  }
  shell.openPath(getNotesDir());
}

/* ---------------------------------------------------------------- 환경 설정 창 */

function openSettings(tab = 'storage') {
  flushDraft();
  windows.openSettingsWindow(tab);
}

function openAiSettings() {
  openSettings('ai');
}

function openActiveStorageFolder() {
  const dir = getStorageConfig().activeDir;
  ensureDirs();
  shell.openPath(dir);
}

// 지금 보고 있는 내용을 렌더링해 돌려준다. 띄우는 일은 편집 창이 한다 — 여기는 창을 모른다.
// 표가 격자로 보이고 제목이 제 크기로 보이는 모습이 이 결과다.
// 안 되는 이유를 함께 돌려준다. 화면이 그 이유대로 다른 말을 해 줘야,
// 내용이 멀쩡히 있는 메모에서 "내용을 입력하면"이라는 엉뚱한 안내가 뜨지 않는다.
// assignNoteShortcut()이 { ok, reason }을 돌려주는 것과 같은 모양이다.
function renderCurrent() {
  // 보고 있는 그대로를 만든다. 저장 전 내용이 빠지면 방금 쓴 부분이 없는 채로 보인다.
  flushDraft();
  if (draft.content.trim() === '') return { ok: false, reason: 'empty' };

  // 변환이 실패해도 버튼이 아무 반응 없이 끝나지는 않게 한다. 여기서 예외가 그대로 올라가면
  // 화면 쪽 await가 거부되는데 그쪽에는 받아낼 곳이 없어, 눌러도 아무 일이 없는 것처럼 보인다.
  // 메모를 열 때(sendEditorLoad)와 같은 원칙이다.
  let html;
  try {
    html = renderMarkdown(draft.content);
  } catch (err) {
    console.error('메모를 렌더링하지 못했습니다:', err);
    return { ok: false, reason: 'failed' };
  }

  // 글자는 있는데 보여 줄 것이 없는 경우가 있다. 링크 참조 정의처럼 마크다운이 화면에
  // 아무것도 내놓지 않는 문법만 적힌 메모다. 빈 화면 대신 편집기에 그대로 둔다.
  if (html.trim() === '') return { ok: false, reason: 'nothing' };
  return { ok: true, html };
}

/* ---------------------------------------------------------------- 삭제 */

async function deleteNote(id) {
  if (!isNoteId(id)) return false;

  const parent = windows.editorWindow();
  const { response } = await dialog.showMessageBox(parent, {
    type: 'question',
    buttons: ['삭제', '취소'],
    defaultId: 1,
    cancelId: 1,
    title: '메모 삭제',
    message: '이 메모를 휴지통으로 보낼까요?',
    detail: titleOf(readNote(id)) || '(빈 메모)',
  });
  if (response !== 0) return false;

  try {
    await shell.trashItem(notePath(id));
  } catch (err) {
    await dialog.showMessageBox(parent, {
      type: 'error',
      title: '삭제 실패',
      message: '메모를 휴지통으로 보내지 못했습니다.',
      detail: String(err.message || err),
    });
    return false;
  }

  settings.favorites = settings.favorites.filter((f) => f !== id);
  settings.viewOnlyNotes = settings.viewOnlyNotes.filter((v) => v !== id);
  settings.keepContextAiNotes = settings.keepContextAiNotes.filter((k) => k !== id);
  delete settings.noteShortcuts[id];
  if (settings.lastNote === id) settings.lastNote = null;
  aiStore.removeChatFile(id);
  saveSettings();
  applyShortcuts();
  navOrder = null;

  // 지워진 메모를 편집 중이었다면 빈 메모로 넘어간다.
  if (draft.id === id) {
    replaceDraft(null, '', null);
    sendEditorLoad();
  }
  refreshList();
  refreshSettingsWindow();
  return true;
}

/* ---------------------------------------------------------------- 단축키 */

// 메모별 단축키를 해제한 뒤 화면들을 맞춘다.
function clearNoteShortcut(id) {
  delete settings.noteShortcuts[id];
  saveSettings();
  applyShortcuts();
  refreshList();
  refreshSettingsWindow();
  sendEditorMeta(id);
  return { ok: true };
}

function saveGlobalShortcuts(next) {
  const previous = { ...settings.shortcuts };
  const keys = Object.keys(SHORTCUT_LABELS);

  for (const key of keys) {
    const accelerator = next[key];
    if (!accelerator) return { ok: false, reason: `${SHORTCUT_LABELS[key]} 단축키가 비어 있습니다.` };

    // 저장하려는 값끼리의 중복도, 메모에 걸어 둔 단축키와의 중복도 한 번에 걸러진다.
    const owner = findAcceleratorOwner(accelerator, { shortcuts: next, skipKey: key });
    if (owner) return { ok: false, reason: `${SHORTCUT_LABELS[key]} 조합이 이미 ${owner}에 쓰이고 있습니다.` };
  }

  // 지금 쓰이는 키만 골라 담는다. next를 통째로 넣으면 설정 창에서 없앤 항목이
  // 화면이 보낸 값을 타고 설정 파일에 되살아난다.
  settings.shortcuts = Object.fromEntries(keys.map((key) => [key, next[key]]));
  // OS 전역으로 등록하는 단축키만 등록 성공 여부를 확인한다(창 내부 단축키인 toggleAi는 OS에 걸지 않는다).
  const globalExpect = GLOBAL_SHORTCUT_KEYS.map((key) => next[key]).filter(Boolean);
  const failed = applyShortcuts({ expect: globalExpect });
  const failedKeys = GLOBAL_SHORTCUT_KEYS.filter((key) => failed.includes(settings.shortcuts[key]));
  if (failedKeys.length > 0) {
    // 하나라도 등록에 실패하면 통째로 되돌린다. 단축키가 반만 먹는 상태를 만들지 않는다.
    settings.shortcuts = previous;
    registerShortcuts();
    const names = failedKeys.map((key) => SHORTCUT_LABELS[key]).join(', ');
    return { ok: false, reason: `${names} 단축키를 등록하지 못했습니다. 다른 프로그램이 쓰고 있는 조합입니다.` };
  }
  saveSettings();
  refreshSettingsWindow();
  windows.sendToEditor(EDITOR.SHORTCUTS, { ...settings.shortcuts });
  return { ok: true };
}

/* ---------------------------------------------------------------- AI 대화와 설정 */

function decorateAiMessage(msg) {
  if (!msg || msg.role !== 'assistant') return msg;
  let html = '';
  try {
    html = renderMarkdown(msg.content);
  } catch {
    html = '';
  }
  return { ...msg, html };
}

function aiConfigSummary() {
  const verifiedProviders = {};
  for (const key of AI_PROVIDERS) {
    verifiedProviders[key] = Boolean(settings.ai.providers[key] && settings.ai.providers[key].verified);
  }
  const activeProvider = verifiedProviders[settings.ai.provider]
    ? settings.ai.provider
    : AI_PROVIDERS.find((key) => verifiedProviders[key]) || null;

  return {
    provider: activeProvider,
    providerLabel: activeProvider ? aiRunner.providerLabelOf(activeProvider) : null,
    contextTurns: settings.ai.contextTurns,
    timeoutSec: settings.ai.timeoutSec,
    verifiedProviders,
  };
}

function isNoteKeepContext(noteId) {
  if (!noteId) return pendingNewNoteKeepContext;
  return settings.keepContextAiNotes.includes(noteId);
}

function setNoteKeepContext({ noteId, keepContext } = {}) {
  const keep = Boolean(keepContext);
  if (!noteId) {
    pendingNewNoteKeepContext = keep;
    return { ok: true, noteId: null, keepContext: keep };
  }
  if (!isNoteId(noteId)) {
    return { ok: false, keepContext: false };
  }
  const idx = settings.keepContextAiNotes.indexOf(noteId);
  if (keep && idx === -1) {
    settings.keepContextAiNotes.push(noteId);
    saveSettings();
  } else if (!keep && idx !== -1) {
    settings.keepContextAiNotes.splice(idx, 1);
    saveSettings();
  }
  return { ok: true, noteId, keepContext: keep };
}

// AI 팝업을 열거나 다른 메모로 전환했을 때 부른다.
// 빈 새 메모는 열기만 해서는 파일을 만들지 않고, 실제로 첫 질문을 보낼 때 id를 확정한다.
function getAiSession() {
  flushDraft();
  const noteId = draft.id;
  const messages = noteId ? aiStore.getHistory(noteId).map(decorateAiMessage) : [];
  return {
    noteId,
    title: titleOf(draft.content) || '(빈 메모)',
    noteSnapshot: draft.content,
    keepContext: isNoteKeepContext(noteId),
    messages,
    config: aiConfigSummary(),
  };
}

// 빈 새 메모에서 곧바로 AI에게 초안 작성을 시키는 경우에도 대화가 남을 메모 id를 만들어 준다.
function ensureNoteForAi() {
  const flushed = flushDraft();
  if (flushed) return flushed;

  const id = createNoteId();
  const failure = writeNote(id, draft.content);
  if (failure) {
    saveFailure.report(failure);
    return null;
  }
  saveFailure.clear();
  draft.id = id;
  draft.savedContent = draft.content;
  if (pendingNewNoteKeepContext && !settings.keepContextAiNotes.includes(id)) {
    settings.keepContextAiNotes.push(id);
    saveSettings();
  }
  pendingNewNoteKeepContext = false;
  rememberLastNote(id);
  windows.sendToEditor(NOTE.SAVED, { id, at: Date.now() });
  refreshList();
  return id;
}

async function askAi({ noteId: requestedNoteId, noteSnapshot, question } = {}) {
  const trimmedQ = typeof question === 'string' ? question.trim() : '';
  if (!trimmedQ) {
    return { ok: false, errorCode: 'EMPTY_QUESTION', message: '질문 내용을 입력해 주세요.' };
  }

  const summary = aiConfigSummary();
  if (!summary.provider) {
    return {
      ok: false,
      errorCode: 'NOT_VERIFIED',
      providerLabel: 'AI',
      elapsedMs: 0,
      message: '아직 연결 테스트가 완료된 AI가 없습니다. [AI 설정]에서 사용할 AI의 연결 테스트를 먼저 완료해 주세요.',
      detail: '',
    };
  }

  // 현재 활성 provider가 검증된 항목을 가리키도록 맞춘다.
  if (settings.ai.provider !== summary.provider) {
    settings.ai.provider = summary.provider;
    saveSettings();
  }

  let targetId = isNoteId(requestedNoteId) && noteExists(requestedNoteId) ? requestedNoteId : null;
  if (!targetId) {
    targetId = ensureNoteForAi();
  }
  if (!targetId) {
    return { ok: false, errorCode: 'NOTE_SAVE_FAILED', message: '메모 파일을 준비하지 못해 질의를 시작할 수 없습니다.' };
  }

  const snapshot = typeof noteSnapshot === 'string' ? noteSnapshot : readNote(targetId);
  const history = aiStore.getHistory(targetId);
  const keepContext = isNoteKeepContext(targetId);
  const effectiveAiSettings = {
    ...settings.ai,
    contextTurns: keepContext ? settings.ai.contextTurns : 0,
  };

  const result = await aiRunner.runAiQuery({
    aiSettings: effectiveAiSettings,
    noteSnapshot: snapshot,
    history,
    question: trimmedQ,
  });

  if (!result.ok) {
    return {
      ok: false,
      cancelled: Boolean(result.cancelled),
      noteId: targetId,
      provider: result.provider,
      providerLabel: result.providerLabel,
      errorCode: result.errorCode,
      elapsedMs: result.elapsedMs,
      message: result.message,
      detail: result.detail || '',
    };
  }

  const appended = aiStore.appendExchange(targetId, {
    question: trimmedQ,
    answer: result.answer,
    provider: result.providerLabel,
    elapsedMs: result.elapsedMs,
  });
  refreshList();

  return {
    ok: true,
    noteId: targetId,
    userMsg: appended.userMsg,
    assistantMsg: decorateAiMessage(appended.assistantMsg),
    messages: appended.messages.map(decorateAiMessage),
  };
}

function deleteAiMessage(noteId, messageId) {
  if (!isNoteId(noteId)) return { ok: false, messages: [] };
  const next = aiStore.deleteMessage(noteId, messageId);
  refreshList();
  return { ok: true, noteId, messages: next.map(decorateAiMessage) };
}

function clearAiHistory(noteId) {
  if (!isNoteId(noteId)) return { ok: false, messages: [] };
  aiStore.clearHistory(noteId);
  refreshList();
  return { ok: true, noteId, messages: [] };
}

function aiSettingsPayload() {
  return {
    ai: JSON.parse(JSON.stringify(settings.ai)),
  };
}

function refreshAiSettingsWindow() {
  if (!windows.hasSettingsWindow()) return;
  windows.sendToAiSettings(aiSettingsPayload());
}

function selectAiProvider(provider) {
  if (!AI_PROVIDERS.includes(provider)) {
    return { ok: false, reason: '알 수 없는 AI 항목입니다.' };
  }
  const slot = settings.ai.providers && settings.ai.providers[provider];
  if (!slot || !slot.verified) {
    return { ok: false, reason: 'AI 설정에서 연결 테스트를 완료한 항목만 선택할 수 있습니다.' };
  }
  settings.ai.provider = provider;
  saveSettings();
  refreshAiSettingsWindow();
  const config = aiConfigSummary();
  windows.sendToEditor(AI.CONFIG, config);
  return { ok: true, config };
}

function saveAiSettings(nextAi) {
  settings.ai = normalizeAiSettings(nextAi);
  saveSettings();
  refreshAiSettingsWindow();
  windows.sendToEditor(AI.CONFIG, aiConfigSummary());
  return { ok: true, ai: JSON.parse(JSON.stringify(settings.ai)), config: aiConfigSummary() };
}

// 연결 테스트 결과를 즉시 설정에 기록한다. 통과한 항목만 대화창에서 활성화된다.
async function testAndRecordAiConnection({ provider, command, model } = {}) {
  const providerKey = AI_PROVIDERS.includes(provider) ? provider : settings.ai.provider;
  const trimmedCmd = typeof command === 'string' ? command.trim() : '';
  const res = await aiRunner.testCliConnection({ provider: providerKey, command: trimmedCmd });

  const slot = settings.ai.providers[providerKey] || { command: '', model: '', verified: false, verifiedCommand: null };
  slot.command = trimmedCmd;
  if (typeof model === 'string') slot.model = model.trim();

  if (res && res.ok) {
    slot.verified = true;
    slot.verifiedCommand = trimmedCmd;
    settings.ai.provider = providerKey;
  } else {
    slot.verified = false;
    slot.verifiedCommand = null;
  }
  settings.ai.providers[providerKey] = slot;
  settings.ai = normalizeAiSettings(settings.ai);
  saveSettings();

  const config = aiConfigSummary();
  windows.sendToEditor(AI.CONFIG, config);
  return {
    ...res,
    ai: JSON.parse(JSON.stringify(settings.ai)),
    config,
  };
}

/* ---------------------------------------------------------------- 추적 폴더 탭과 문서 보기 */

// 추적 폴더 탭에서 고른 문서는 편집 창 왼쪽(#doc-view)에 읽기 전용으로 띄운다.
// 지원 확장자(.txt·.md·.html 및 .java·.patch·.sql 등 순수 텍스트 파일)는 메모장 안에서 바로 보여 주고,
// 그 밖의 파일(엑셀·PDF·이미지 등)은 윈도우 기본 프로그램이 지정된 경우에만 목록 클릭 시 자동 실행한다.
// 기본 프로그램이 지정되지 않은 파일은 앱 선택 팝업이 반복해서 뜨지 않도록 왼쪽 요약 카드만 먼저 보여 준다.
let viewerFolderId = null;
let viewerDocId = null;
let viewerMtime = 0;
let viewerOpenSeq = 0;

function refreshTrackedFolders(folderId) {
  windows.sendToEditor(FOLDERS.DATA, trackedFolders.buildList(folderId));
}

function selectTrackedFolderTab(folderId) {
  const prevActive = trackedFolders.getActiveFolderId();
  const nextActive = trackedFolders.setActiveFolder(folderId);
  if (viewerFolderId && viewerFolderId !== nextActive) {
    resetDocView();
  }
  if (prevActive !== nextActive || nextActive) {
    refreshTrackedFolders(nextActive);
  }
}

async function addTrackedFolderTab() {
  const parent = windows.editorWindow() || windows.settingsWindow();
  const activeRoot = trackedFolders.getFolderRoot(trackedFolders.getActiveFolderId());
  const opts = {
    title: '추적할 폴더 선택',
    defaultPath: activeRoot && fs.existsSync(activeRoot) ? activeRoot : undefined,
    properties: ['openDirectory'],
  };
  const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths || res.filePaths.length === 0) return { canceled: true };

  const picked = trackedFolders.normalizeDocsDir(res.filePaths[0]);
  if (!picked) return { canceled: true };

  const currentList = getStorageConfig().trackedFolders;
  const pickedKey = path.resolve(picked).toLowerCase();
  const existing = currentList.find((f) => path.resolve(f.path).toLowerCase() === pickedKey);
  if (existing) {
    trackedFolders.setActiveFolder(existing.id);
    if (viewerFolderId && viewerFolderId !== existing.id) resetDocView();
    refreshTrackedFolders(existing.id);
    return { ok: true, existed: true, folder: existing };
  }

  const created = {
    id: makeTrackedFolderId(),
    name: trackedFolders.defaultFolderName(picked),
    path: picked,
  };
  const nextList = [...currentList, created];
  const writeErr = saveStorageConfig({ trackedFolders: nextList });
  if (writeErr) return { ok: false, reason: writeErr };

  const savedList = getStorageConfig().trackedFolders;
  const savedItem = savedList.find((f) => path.resolve(f.path).toLowerCase() === pickedKey) || created;
  trackedFolders.setFolders(savedList);
  trackedFolders.setActiveFolder(savedItem.id);
  resetDocView();
  refreshTrackedFolders(savedItem.id);
  refreshStorageWindow();
  return { ok: true, existed: false, folder: savedItem };
}

function renameTrackedFolderTab({ folderId, name } = {}) {
  if (!folderId) return { ok: false };
  const currentList = getStorageConfig().trackedFolders;
  const target = currentList.find((f) => f.id === folderId);
  if (!target) return { ok: false };

  const trimmed = typeof name === 'string' ? name.trim() : '';
  const nextName = (trimmed || trackedFolders.defaultFolderName(target.path)).slice(0, 40);
  const nextList = currentList.map((f) => (f.id === folderId ? { ...f, name: nextName } : f));
  const writeErr = saveStorageConfig({ trackedFolders: nextList });
  if (writeErr) return { ok: false, reason: writeErr };

  trackedFolders.setFolders(getStorageConfig().trackedFolders);
  refreshTrackedFolders();
  refreshStorageWindow();
  return { ok: true, name: nextName };
}

function removeTrackedFolderTab(folderId) {
  if (!folderId) return { ok: false };
  const currentList = getStorageConfig().trackedFolders;
  const nextList = currentList.filter((f) => f.id !== folderId);
  const writeErr = saveStorageConfig({ trackedFolders: nextList });
  if (writeErr) return { ok: false, reason: writeErr };

  if (viewerFolderId === folderId) resetDocView();
  const savedList = getStorageConfig().trackedFolders;
  trackedFolders.setFolders(savedList);
  refreshTrackedFolders();
  refreshStorageWindow();
  return { ok: true, remaining: savedList };
}

function openTrackedFolderRoot(folderId) {
  const root = trackedFolders.getFolderRoot(folderId);
  if (root && fs.existsSync(root)) shell.openPath(root);
}

function searchTrackedFolders({ folderId, query } = {}) {
  trackedFolders.setQuery(folderId, query);
  refreshTrackedFolders(folderId);
}

function filterTrackedSubfolder({ folderId, folder } = {}) {
  trackedFolders.setFolderFilter(folderId, folder);
  refreshTrackedFolders(folderId);
}

function sortTrackedFolders({ folderId, sortBy } = {}) {
  trackedFolders.setSortBy(folderId, sortBy);
  refreshTrackedFolders(folderId);
}

function filterTrackedDate({ folderId, dateFilter } = {}) {
  trackedFolders.setDateFilter(folderId, dateFilter);
  refreshTrackedFolders(folderId);
}

function reloadTrackedFolders(folderId) {
  trackedFolders.invalidate(folderId);
  refreshTrackedFolders(folderId);
  reloadViewerIfChanged();
}

function onTrackedFolderChanged(changedFolderId) {
  const activeId = trackedFolders.getActiveFolderId();
  if (!changedFolderId || changedFolderId === activeId) {
    refreshTrackedFolders(activeId);
  }
  if (!changedFolderId || changedFolderId === viewerFolderId) {
    reloadViewerIfChanged();
  }
}

function buildViewerPayloadFromDoc(doc, hasDefaultApp = true) {
  if (!doc.ok) {
    viewerMtime = doc.mtime || trackedFolders.docMtime(viewerFolderId, viewerDocId);
    return {
      ok: false,
      folderId: viewerFolderId,
      id: viewerDocId,
      reason: doc.reason,
      name: doc.name || '',
      dir: doc.dir || '',
      ext: doc.ext || '',
      size: doc.size || 0,
      mtime: doc.mtime || 0,
      btime: doc.btime || 0,
      hasDefaultApp: Boolean(hasDefaultApp),
    };
  }

  const payload = {
    ok: true,
    folderId: doc.folderId,
    id: doc.id,
    name: doc.name,
    dir: doc.dir,
    ext: doc.ext,
    title: doc.title,
    kind: doc.kind,
    inApp: doc.inApp,
    isHtml: doc.isHtml,
    isCodeTxt: Boolean(doc.isCodeTxt),
    hasDefaultApp: doc.kind === 'external' ? Boolean(hasDefaultApp) : true,
    size: doc.size,
    mtime: doc.mtime,
    btime: doc.btime,
    source: doc.content || '',
  };
  viewerMtime = doc.mtime;

  if (doc.kind === 'html') {
    payload.fileUrl = pathToFileURL(doc.path).href;
  } else if (doc.kind === 'md') {
    try {
      payload.html = renderDocMarkdown(doc.content, {
        resolveImageUrl: (rawSrc) => trackedFolders.resolveDocImage(doc.folderId, doc.path, rawSrc),
      });
    } catch (err) {
      console.error('마크다운 문서를 렌더링하지 못했습니다. 원문으로 보여 줍니다:', err);
    }
  }
  return payload;
}

async function sendViewerLoad() {
  if (!viewerFolderId || !viewerDocId) return null;
  const seq = viewerOpenSeq;
  const targetFolderId = viewerFolderId;
  const targetDocId = viewerDocId;

  const doc = trackedFolders.readDoc(targetFolderId, targetDocId);
  const needsExternal = !doc.ok ? doc.reason === 'too-large' : doc.kind === 'external';
  const hasDefaultApp = needsExternal && doc.path ? await hasDefaultExternalApp(doc.path) : true;

  if (seq !== viewerOpenSeq || viewerFolderId !== targetFolderId || viewerDocId !== targetDocId) {
    return null;
  }

  const payload = buildViewerPayloadFromDoc(doc, hasDefaultApp);
  if (payload.ok && payload.title) windows.setEditorTitle(payload.title);
  windows.setDocFrameAllowedUrl(payload.fileUrl || '');
  windows.sendToEditor(FOLDERS.LOAD, payload);
  return payload;
}

function reloadViewerIfChanged() {
  if (!viewerFolderId || !viewerDocId) return;
  if (trackedFolders.docMtime(viewerFolderId, viewerDocId) === viewerMtime) return;
  sendViewerLoad();
}

// 목록에서 항목을 고르거나 클릭·Enter로 열었을 때.
// previewOnly가 false(클릭·Enter)이고 메모장 내장 뷰어로 열 수 없는 확장자(또는 대용량 파일)라면,
// 윈도우 기본 프로그램이 지정되어 있는 경우에만 즉시 실행하고 미지정 파일은 왼쪽 요약 카드만 띄운다.
async function openTrackedDoc({ folderId, id, previewOnly = false } = {}) {
  const targetFolderId = folderId || trackedFolders.getActiveFolderId();
  const absPath = trackedFolders.resolveDoc(targetFolderId, id);
  if (!absPath) {
    reloadTrackedFolders(targetFolderId);
    return { ok: false, reason: 'missing' };
  }

  flushDraft();
  viewerOpenSeq += 1;
  viewerFolderId = targetFolderId;
  viewerDocId = id;
  viewerMtime = 0;
  const payload = await sendViewerLoad();
  if (!payload) {
    return { ok: false, reason: 'superseded' };
  }

  const needsExternal = payload.kind === 'external' || payload.reason === 'too-large';
  if (!previewOnly && needsExternal) {
    if (!payload.hasDefaultApp) {
      return {
        ok: true,
        openedExternal: false,
        noDefaultApp: true,
        name: payload.name || path.basename(absPath),
        kind: 'external',
      };
    }
    const errMsg = await shell.openPath(absPath);
    return {
      ok: !errMsg,
      openedExternal: true,
      name: payload.name || path.basename(absPath),
      error: errMsg || '',
    };
  }

  return {
    ok: Boolean(payload.ok),
    openedExternal: false,
    kind: payload.kind || '',
  };
}

function closeTrackedDoc() {
  viewerOpenSeq += 1;
  viewerFolderId = null;
  viewerDocId = null;
  viewerMtime = 0;
  windows.setDocFrameAllowedUrl('');
  updateEditorTitle();
}

function resetDocView() {
  if (!viewerDocId && !viewerFolderId) return;
  closeTrackedDoc();
  windows.sendToEditor(FOLDERS.LOAD, { reset: true });
}

function revealTrackedDoc({ folderId, id } = {}) {
  const targetFolderId = folderId || viewerFolderId || trackedFolders.getActiveFolderId();
  if (id) {
    const absPath = trackedFolders.resolveDoc(targetFolderId, id);
    if (absPath) {
      shell.showItemInFolder(absPath);
      return;
    }
  }
  const root = trackedFolders.getFolderRoot(targetFolderId);
  if (root && fs.existsSync(root)) shell.openPath(root);
}

async function openTrackedDocExternal({ folderId, id } = {}) {
  const targetFolderId = folderId || viewerFolderId || trackedFolders.getActiveFolderId();
  const absPath = trackedFolders.resolveDoc(targetFolderId, id);
  if (!absPath) return { ok: false, error: '파일을 찾을 수 없습니다.' };

  // 사용자가 방금 열기 대화상자에서 기본 프로그램을 새로 지정할 수 있으므로 캐시를 비운다.
  invalidateDefaultAppCache(absPath);
  const errMsg = await shell.openPath(absPath);
  if (!errMsg) {
    return { ok: true, name: path.basename(absPath), error: '' };
  }
  const openedChooser = await openWithDialog(absPath);
  if (openedChooser) {
    return { ok: true, openedChooser: true, name: path.basename(absPath), error: '' };
  }
  return { ok: false, name: path.basename(absPath), error: errMsg };
}

function copyTrackedDocPath({ folderId, id } = {}) {
  const targetFolderId = folderId || viewerFolderId || trackedFolders.getActiveFolderId();
  const absPath = trackedFolders.resolveDoc(targetFolderId, id);
  if (!absPath) return { ok: false };
  clipboard.writeText(absPath);
  return { ok: true, path: absPath };
}

async function pickTrackedDirectory(initialPath) {
  const parent = windows.settingsWindow() || windows.editorWindow();
  const start = trackedFolders.normalizeDocsDir(initialPath) || trackedFolders.getFolderRoot(trackedFolders.getActiveFolderId());
  const opts = {
    title: '추적할 폴더 선택',
    defaultPath: start && fs.existsSync(start) ? start : undefined,
    properties: ['openDirectory'],
  };
  const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths || res.filePaths.length === 0) return { canceled: true };
  const info = trackedFolders.inspectDir(res.filePaths[0]);
  return { canceled: false, path: info.normalized, defaultName: info.defaultName, info };
}

function inspectTrackedPath(targetPath) {
  return trackedFolders.inspectDir(targetPath);
}

function saveTrackedFoldersConfig(rawList) {
  const incoming = Array.isArray(rawList) ? rawList : [];
  for (const item of incoming) {
    if (!item || typeof item !== 'object') continue;
    const normPath = trackedFolders.normalizeDocsDir(item.path);
    if (!normPath) continue;
    if (!trackedFolders.inspectDir(normPath).exists) {
      return { ok: false, reason: `폴더를 찾을 수 없습니다: ${normPath}` };
    }
  }

  const normalizedList = normalizeTrackedFolders(incoming);
  const prevMap = new Map(getStorageConfig().trackedFolders.map((f) => [f.id, f.path]));
  const writeErr = saveStorageConfig({ trackedFolders: normalizedList });
  if (writeErr) return { ok: false, reason: writeErr };

  const savedList = getStorageConfig().trackedFolders;
  if (viewerFolderId) {
    const stillSame = savedList.find(
      (f) => f.id === viewerFolderId && prevMap.get(viewerFolderId) && prevMap.get(viewerFolderId).toLowerCase() === f.path.toLowerCase()
    );
    if (!stillSame) resetDocView();
  }

  trackedFolders.setFolders(savedList);
  refreshTrackedFolders();
  refreshStorageWindow();
  return { ok: true, payload: storagePayload() };
}

/* ---------------------------------------------------------------- 저장 위치 설정 */

function storagePayload() {
  const cfg = getStorageConfig();
  return {
    ...cfg,
    activeInfo: inspectStorageDir(cfg.activeDir),
  };
}

function refreshStorageWindow() {
  if (!windows.hasSettingsWindow()) return;
  windows.sendToStorage(storagePayload());
}

async function pickStorageDirectory(initialPath) {
  const parent = windows.settingsWindow() || windows.editorWindow();
  const defaultPath = normalizeStorageDir(initialPath) || getStorageConfig().activeDir;
  const opts = {
    title: '메모 저장 폴더 선택',
    defaultPath: fs.existsSync(defaultPath) ? defaultPath : LOCAL_DEFAULT_DIR,
    properties: ['openDirectory', 'createDirectory'],
  };
  const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
    return { canceled: true };
  }
  const normalized = normalizeStorageDir(res.filePaths[0]);
  return {
    canceled: false,
    path: normalized,
    info: inspectStorageDir(normalized),
  };
}

function inspectStoragePath(targetPath) {
  const normalized = normalizeStorageDir(targetPath) || LOCAL_DEFAULT_DIR;
  return inspectStorageDir(normalized);
}

function saveAndSwitchStorage(next = {}) {
  const raw = typeof next === 'string' ? next : next && next.customPath;
  const customPath = normalizeStorageDir(raw);
  const targetRoot = customPath || LOCAL_DEFAULT_DIR;

  try {
    fs.mkdirSync(path.join(targetRoot, 'notes'), { recursive: true });
    fs.mkdirSync(path.join(targetRoot, 'ai-chats'), { recursive: true });
  } catch (err) {
    return {
      ok: false,
      reason: `지정한 폴더에 접근하거나 생성할 수 없습니다: ${String(err.message || err)}`,
    };
  }

  flushDraft();
  if (!mayReplaceDraft()) {
    return { ok: false, reason: '현재 메모의 미저장 변경사항이 있어 경로 변경을 취소했습니다.' };
  }

  const writeErr = saveStorageConfig({ customPath });
  if (writeErr) return { ok: false, reason: writeErr };

  ensureDirs();
  sweepTempNotes();
  saveFailure.clear();
  clearNoteCache();
  aiStore.resetAiStoreCache();

  loadSettings({ preserveEnvOnEmpty: true });
  aiStore.pruneOrphanChats();
  applyShortcuts();
  navOrder = null;

  // 새 저장 폴더의 최근 메모(또는 빈 새 메모)를 편집기에 실어 보낸다.
  let nextId = null;
  if (noteExists(settings.lastNote)) {
    nextId = settings.lastNote;
  } else {
    const recent = noteIdsByRecency();
    if (recent.length > 0) nextId = recent[0];
  }
  const content = nextId ? readNote(nextId) : '';
  replaceDraft(nextId, content, nextId ? content : null);
  rememberLastNote(nextId);

  sendEditorLoad();
  refreshList();
  windows.sendToEditor(EDITOR.SHORTCUTS, { ...settings.shortcuts });
  windows.sendToEditor(AI.CONFIG, aiConfigSummary());
  refreshSettingsWindow();
  refreshAiSettingsWindow();
  refreshStorageWindow();

  return {
    ok: true,
    payload: storagePayload(),
  };
}

module.exports = {
  // 자동 저장
  setDraftContent,
  flushDraft,
  confirmLeaveUnsaved,

  // 화면에 알리기
  sendEditorLoad,
  refreshList,
  refreshSettingsWindow,
  settingsPayload,

  // 메모 열기
  openNote,
  newNote,
  openInitialNote,
  navigate,

  // 목록 패널
  search,

  // 즐겨찾기
  toggleFavorite,

  // 조회 전용
  toggleViewOnly,

  // 폴더
  openNotesFolder,
  openActiveStorageFolder,

  // 딸린 창과 렌더링
  openSettings,
  openAiSettings,
  renderCurrent,

  // 삭제와 단축키
  deleteNote,
  clearNoteShortcut,
  saveGlobalShortcuts,

  // 추적 폴더 탭과 문서 보기
  refreshTrackedFolders,
  selectTrackedFolderTab,
  addTrackedFolderTab,
  renameTrackedFolderTab,
  removeTrackedFolderTab,
  openTrackedFolderRoot,
  searchTrackedFolders,
  filterTrackedSubfolder,
  sortTrackedFolders,
  filterTrackedDate,
  reloadTrackedFolders,
  onTrackedFolderChanged,
  sendViewerLoad,
  openTrackedDoc,
  openTrackedDocExternal,
  copyTrackedDocPath,
  closeTrackedDoc,
  revealTrackedDoc,
  pickTrackedDirectory,
  inspectTrackedPath,
  saveTrackedFoldersConfig,

  // 저장 위치 설정
  storagePayload,
  refreshStorageWindow,
  pickStorageDirectory,
  inspectStoragePath,
  saveAndSwitchStorage,

  // AI 대화와 설정
  getAiSession,
  askAi,
  cancelAi: aiRunner.cancelActiveRun,
  selectAiProvider,
  setNoteKeepContext,
  deleteAiMessage,
  clearAiHistory,
  aiSettingsPayload,
  refreshAiSettingsWindow,
  saveAiSettings,
  testAndRecordAiConnection,
};
