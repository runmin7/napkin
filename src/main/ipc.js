// 화면에서 들어오는 요청을 알맞은 곳에 넘긴다.
//
// 여기서는 일을 하지 않는다. 채널과 동작을 이어 주기만 하므로, 무슨 요청이 오갈 수 있는지
// 이 파일 하나만 보면 전부 드러난다. 채널 이름은 shared/channels.js에서 preload와 함께 쓴다.

const { ipcMain } = require('electron');
const { EDITOR, LIST, AI_DOCS, SETTINGS, AI, AI_SETTINGS, STORAGE, CAPTURE } = require('../../shared/channels');
const { settings } = require('./settings-store');
const { isNoteId } = require('./note-store');
const windows = require('./windows');
const session = require('./session');
const shortcuts = require('./shortcuts');

function registerIpc() {
  /* -------------------------------------------------------------- 편집 창 */

  ipcMain.on(EDITOR.READY, () => {
    session.sendEditorLoad();
    windows.sendToEditor(EDITOR.SHORTCUTS, { ...settings.shortcuts });
    session.refreshList();
    session.refreshAiDocs();
  });

  ipcMain.on(EDITOR.DRAFT, (_e, content) => {
    session.setDraftContent(content);
  });

  ipcMain.on(EDITOR.FLUSH, () => {
    session.flushDraft();
  });

  ipcMain.on(EDITOR.NAVIGATE, (_e, { direction, order } = {}) => {
    session.navigate(direction, order);
  });

  ipcMain.on(EDITOR.HIDE, () => {
    session.flushDraft();
    windows.hideEditor();
  });

  ipcMain.on(EDITOR.NEW, () => session.newNote());
  ipcMain.on(EDITOR.OPEN_FOLDER, () => session.openNotesFolder());
  ipcMain.on(EDITOR.OPEN_SETTINGS, () => session.openSettings('storage'));

  ipcMain.handle(EDITOR.PREVIEW, () => session.renderCurrent());

  /* -------------------------------------------------------------- 목록 패널 */

  ipcMain.on(LIST.OPEN, (_e, id) => session.openNote(id));
  ipcMain.on(LIST.TOGGLE_FAVORITE, (_e, id) => session.toggleFavorite(id));
  ipcMain.on(LIST.TOGGLE_VIEW_ONLY, (_e, id) => session.toggleViewOnly(id));
  ipcMain.on(LIST.SEARCH, (_e, query) => session.search(query));

  ipcMain.handle(LIST.DELETE, (_e, id) => session.deleteNote(id));

  /* -------------------------------------------------------------- AI 문서 탭과 보기 창 */

  ipcMain.on(AI_DOCS.SEARCH, (_e, query) => session.searchAiDocs(query));
  ipcMain.on(AI_DOCS.REFRESH, () => session.reloadAiDocs());
  ipcMain.on(AI_DOCS.OPEN, (_e, id) => session.openAiDoc(id));
  ipcMain.on(AI_DOCS.CLOSE, () => session.closeAiDoc());
  ipcMain.on(AI_DOCS.REVEAL, (_e, id) => session.revealAiDoc(id));
  ipcMain.handle(AI_DOCS.COPY_TO_NOTE, (_e, id) => session.copyAiDocToNote(id));

  /* -------------------------------------------------------------- 통합 설정 창 */

  ipcMain.on(SETTINGS.READY, () => {
    session.refreshStorageWindow();
    session.refreshSettingsWindow();
    session.refreshAiSettingsWindow();
    windows.flushPendingSettingsTab();
  });
  ipcMain.on(SETTINGS.CLOSE, () => windows.closeSettingsWindow());

  ipcMain.handle(SETTINGS.SAVE, (_e, next) => session.saveGlobalShortcuts(next));

  ipcMain.handle(SETTINGS.CLEAR_NOTE_SHORTCUT, (_e, id) => {
    if (!isNoteId(id)) return { ok: false };
    return session.clearNoteShortcut(id);
  });

  /* -------------------------------------------------------------- AI 대화와 설정 */

  ipcMain.handle(AI.SESSION, () => session.getAiSession());
  ipcMain.handle(AI.ASK, (_e, payload) => session.askAi(payload));
  ipcMain.handle(AI.CANCEL, () => session.cancelAi());
  ipcMain.handle(AI.SELECT_PROVIDER, (_e, provider) => session.selectAiProvider(provider));
  ipcMain.handle(AI.SET_KEEP_CONTEXT, (_e, payload) => session.setNoteKeepContext(payload || {}));
  ipcMain.handle(AI.DELETE_MESSAGE, (_e, { noteId, messageId } = {}) => session.deleteAiMessage(noteId, messageId));
  ipcMain.handle(AI.CLEAR_HISTORY, (_e, noteId) => session.clearAiHistory(noteId));
  ipcMain.on(AI.OPEN_SETTINGS, () => session.openAiSettings());

  ipcMain.handle(AI_SETTINGS.SAVE, (_e, nextAi) => session.saveAiSettings(nextAi));
  ipcMain.handle(AI_SETTINGS.TEST, (_e, payload) => session.testAndRecordAiConnection(payload || {}));

  /* -------------------------------------------------------------- 저장 위치 설정 */

  ipcMain.on(STORAGE.OPEN_ACTIVE_DIR, () => session.openActiveStorageFolder());
  ipcMain.handle(STORAGE.PICK_DIR, (_e, initialPath) => session.pickStorageDirectory(initialPath));
  ipcMain.handle(STORAGE.INSPECT, (_e, targetPath) => session.inspectStoragePath(targetPath));
  ipcMain.handle(STORAGE.SAVE, (_e, next) => session.saveAndSwitchStorage(next));
  ipcMain.handle(STORAGE.PICK_AI_DOCS_DIR, (_e, initialPath) => session.pickAiDocsDirectory(initialPath));
  ipcMain.handle(STORAGE.INSPECT_AI_DOCS, (_e, targetPath) => session.inspectAiDocsPath(targetPath));
  ipcMain.handle(STORAGE.SAVE_AI_DOCS, (_e, aiDocsPath) => session.saveAiDocsDir(aiDocsPath));

  /* -------------------------------------------------------------- 조합 받아내기 */

  // 받아내는 중에 그 화면이 사라지면 END가 올 길이 없다. 그대로 두면 전역 단축키가
  // 내려놓인 채 남아 트레이로 창을 부르는 길까지 막힌다. 창을 숨기거나 포커스가 넘어가는
  // 흔한 경우는 화면 쪽이 blur로 먼저 알려 주므로(keycapture.js), 여기는 그마저 오지 못하는
  // 경우를 받는 마지막 그물이다. 화면 하나에 한 번만 걸어 리스너가 쌓이지 않게 한다.
  const watched = new WeakSet();

  ipcMain.on(CAPTURE.BEGIN, (e) => {
    shortcuts.beginCapture();
    if (watched.has(e.sender)) return;
    watched.add(e.sender);
    e.sender.once('destroyed', () => shortcuts.endCapture());
  });

  ipcMain.on(CAPTURE.END, () => shortcuts.endCapture());
}

module.exports = { registerIpc };
