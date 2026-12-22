// 화면에서 들어오는 요청을 알맞은 곳에 넘긴다.
//
// 여기서는 일을 하지 않는다. 채널과 동작을 이어 주기만 하므로, 무슨 요청이 오갈 수 있는지
// 이 파일 하나만 보면 전부 드러난다. 채널 이름은 shared/channels.js에서 preload와 함께 쓴다.

const { ipcMain } = require('electron');
const { EDITOR, LIST, FOLDERS, SETTINGS, AI, AI_SETTINGS, STORAGE, CAPTURE } = require('../../shared/channels');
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
    session.refreshTrackedFolders();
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

  /* -------------------------------------------------------------- 추적 폴더 탭과 문서 보기 */

  ipcMain.on(FOLDERS.SELECT_TAB, (_e, folderId) => session.selectTrackedFolderTab(folderId));
  ipcMain.handle(FOLDERS.ADD_TAB, () => session.addTrackedFolderTab());
  ipcMain.handle(FOLDERS.RENAME_TAB, (_e, payload) => session.renameTrackedFolderTab(payload || {}));
  ipcMain.handle(FOLDERS.REMOVE_TAB, (_e, folderId) => session.removeTrackedFolderTab(folderId));
  ipcMain.on(FOLDERS.OPEN_ROOT, (_e, folderId) => session.openTrackedFolderRoot(folderId));

  ipcMain.on(FOLDERS.SEARCH, (_e, payload) => session.searchTrackedFolders(payload || {}));
  ipcMain.on(FOLDERS.SET_FOLDER, (_e, payload) => session.filterTrackedSubfolder(payload || {}));
  ipcMain.on(FOLDERS.SET_SORT, (_e, payload) => session.sortTrackedFolders(payload || {}));
  ipcMain.on(FOLDERS.SET_DATE_FILTER, (_e, payload) => session.filterTrackedDate(payload || {}));
  ipcMain.on(FOLDERS.REFRESH, (_e, folderId) => session.reloadTrackedFolders(folderId));

  ipcMain.handle(FOLDERS.OPEN, (_e, payload) => session.openTrackedDoc(payload || {}));
  ipcMain.handle(FOLDERS.OPEN_EXTERNAL, (_e, payload) => session.openTrackedDocExternal(payload || {}));
  ipcMain.handle(FOLDERS.COPY_PATH, (_e, payload) => session.copyTrackedDocPath(payload || {}));
  ipcMain.on(FOLDERS.CLOSE, () => session.closeTrackedDoc());
  ipcMain.on(FOLDERS.REVEAL, (_e, payload) => session.revealTrackedDoc(payload || {}));
  ipcMain.handle(FOLDERS.FIND_IN_FRAME, (_e, payload) => windows.findInDocFrame(payload || {}));
  ipcMain.on(FOLDERS.CLEAR_FRAME_FIND, () => windows.clearDocFrameFind());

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

  /* -------------------------------------------------------------- 저장 위치·추적 폴더 설정 */

  ipcMain.on(STORAGE.OPEN_ACTIVE_DIR, () => session.openActiveStorageFolder());
  ipcMain.handle(STORAGE.PICK_DIR, (_e, initialPath) => session.pickStorageDirectory(initialPath));
  ipcMain.handle(STORAGE.INSPECT, (_e, targetPath) => session.inspectStoragePath(targetPath));
  ipcMain.handle(STORAGE.SAVE, (_e, next) => session.saveAndSwitchStorage(next));
  ipcMain.handle(STORAGE.PICK_TRACKED_DIR, (_e, initialPath) => session.pickTrackedDirectory(initialPath));
  ipcMain.handle(STORAGE.INSPECT_TRACKED_DIR, (_e, targetPath) => session.inspectTrackedPath(targetPath));
  ipcMain.handle(STORAGE.SAVE_TRACKED_FOLDERS, (_e, folders) => session.saveTrackedFoldersConfig(folders));

  /* -------------------------------------------------------------- 조합 받아내기 */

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
