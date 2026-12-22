// 화면과 메인 프로세스 사이의 유일한 통로.
//
// 이 파일은 그대로 로드되지 않는다. esbuild가 renderer/bundle/preload.js로 묶어 주고
// 창은 그 번들을 preload로 쓴다. 번들을 거치는 이유가 있다.
//
// Electron 20부터 화면은 기본적으로 sandbox 안에서 돈다. sandbox 안의 preload는
// electron 말고 다른 모듈을 require할 수 없다. 여기서 ../shared/channels를 그대로
// require하면 "module not found"로 이 파일 전체가 죽고, window.api가 통째로 사라진다.
// 그러면 화면은 멀쩡히 떠 있는데 아무것도 동작하지 않는다.
//
// 번들이 shared/channels의 내용을 이 파일 안으로 넣어 주므로, 메인과 같은 상수를 쓰면서도
// sandbox를 끄지 않아도 된다. electron만 require로 남는다(esbuild --external:electron).
const { contextBridge, ipcRenderer } = require('electron');
const { EDITOR, NOTE, LIST, FOLDERS, SETTINGS, AI, AI_SETTINGS, STORAGE, CAPTURE } = require('../shared/channels');

// 파일 읽기·쓰기와 단축키 등록은 전부 메인 프로세스 안에서만 일어난다.
contextBridge.exposeInMainWorld('api', {
  editor: {
    ready: () => ipcRenderer.send(EDITOR.READY),
    draft: (content) => ipcRenderer.send(EDITOR.DRAFT, content),
    flush: () => ipcRenderer.send(EDITOR.FLUSH),
    navigate: (direction, order) => ipcRenderer.send(EDITOR.NAVIGATE, { direction, order }),
    hide: () => ipcRenderer.send(EDITOR.HIDE),
    newNote: () => ipcRenderer.send(EDITOR.NEW),
    preview: () => ipcRenderer.invoke(EDITOR.PREVIEW),
    onShortcuts: (handler) => ipcRenderer.on(EDITOR.SHORTCUTS, (_e, payload) => handler(payload)),
    openFolder: () => ipcRenderer.send(EDITOR.OPEN_FOLDER),
    openSettings: () => ipcRenderer.send(EDITOR.OPEN_SETTINGS),
    onLoad: (handler) => ipcRenderer.on(NOTE.LOAD, (_e, payload) => handler(payload)),
    onSaved: (handler) => ipcRenderer.on(NOTE.SAVED, (_e, payload) => handler(payload)),
    onSaveFailed: (handler) => ipcRenderer.on(NOTE.SAVE_FAILED, (_e, payload) => handler(payload)),
    onMeta: (handler) => ipcRenderer.on(NOTE.META, (_e, payload) => handler(payload)),
  },

  list: {
    open: (id) => ipcRenderer.send(LIST.OPEN, id),
    toggleFavorite: (id) => ipcRenderer.send(LIST.TOGGLE_FAVORITE, id),
    toggleViewOnly: (id) => ipcRenderer.send(LIST.TOGGLE_VIEW_ONLY, id),
    search: (query) => ipcRenderer.send(LIST.SEARCH, query),
    remove: (id) => ipcRenderer.invoke(LIST.DELETE, id),
    onData: (handler) => ipcRenderer.on(LIST.DATA, (_e, payload) => handler(payload)),
  },

  // 추적 폴더 탭들과 편집 창 왼쪽의 문서 보기. 읽기 전용으로만 동작하며 미지원 확장자는 시스템 기본 프로그램으로 연다.
  folders: {
    selectTab: (folderId) => ipcRenderer.send(FOLDERS.SELECT_TAB, folderId),
    addTab: () => ipcRenderer.invoke(FOLDERS.ADD_TAB),
    renameTab: (folderId, name) => ipcRenderer.invoke(FOLDERS.RENAME_TAB, { folderId, name }),
    removeTab: (folderId) => ipcRenderer.invoke(FOLDERS.REMOVE_TAB, folderId),
    openRoot: (folderId) => ipcRenderer.send(FOLDERS.OPEN_ROOT, folderId),
    search: (folderId, query) => ipcRenderer.send(FOLDERS.SEARCH, { folderId, query }),
    setFolder: (folderId, folder) => ipcRenderer.send(FOLDERS.SET_FOLDER, { folderId, folder }),
    setSort: (folderId, sortBy) => ipcRenderer.send(FOLDERS.SET_SORT, { folderId, sortBy }),
    setDateFilter: (folderId, dateFilter) => ipcRenderer.send(FOLDERS.SET_DATE_FILTER, { folderId, dateFilter }),
    refresh: (folderId) => ipcRenderer.send(FOLDERS.REFRESH, folderId),
    open: (folderId, id, previewOnly = false) => ipcRenderer.invoke(FOLDERS.OPEN, { folderId, id, previewOnly }),
    openExternal: (folderId, id) => ipcRenderer.invoke(FOLDERS.OPEN_EXTERNAL, { folderId, id }),
    copyPath: (folderId, id) => ipcRenderer.invoke(FOLDERS.COPY_PATH, { folderId, id }),
    close: () => ipcRenderer.send(FOLDERS.CLOSE),
    reveal: (folderId, id) => ipcRenderer.send(FOLDERS.REVEAL, { folderId, id }),
    findInFrame: (payload) => ipcRenderer.invoke(FOLDERS.FIND_IN_FRAME, payload),
    clearFrameFind: () => ipcRenderer.send(FOLDERS.CLEAR_FRAME_FIND),
    onData: (handler) => ipcRenderer.on(FOLDERS.DATA, (_e, payload) => handler(payload)),
    onLoad: (handler) => ipcRenderer.on(FOLDERS.LOAD, (_e, payload) => handler(payload)),
    onKey: (handler) => ipcRenderer.on(FOLDERS.KEY, (_e, key) => handler(key)),
  },

  settings: {
    ready: () => ipcRenderer.send(SETTINGS.READY),
    save: (shortcuts) => ipcRenderer.invoke(SETTINGS.SAVE, shortcuts),
    clearNoteShortcut: (id) => ipcRenderer.invoke(SETTINGS.CLEAR_NOTE_SHORTCUT, id),
    close: () => ipcRenderer.send(SETTINGS.CLOSE),
    onData: (handler) => ipcRenderer.on(SETTINGS.DATA, (_e, payload) => handler(payload)),
    onSelectTab: (handler) => ipcRenderer.on(SETTINGS.SELECT_TAB, (_e, tab) => handler(tab)),
  },

  ai: {
    getSession: () => ipcRenderer.invoke(AI.SESSION),
    ask: (payload) => ipcRenderer.invoke(AI.ASK, payload),
    cancel: () => ipcRenderer.invoke(AI.CANCEL),
    selectProvider: (provider) => ipcRenderer.invoke(AI.SELECT_PROVIDER, provider),
    setKeepContext: (noteId, keepContext) => ipcRenderer.invoke(AI.SET_KEEP_CONTEXT, { noteId, keepContext }),
    deleteMessage: (noteId, messageId) => ipcRenderer.invoke(AI.DELETE_MESSAGE, { noteId, messageId }),
    clearHistory: (noteId) => ipcRenderer.invoke(AI.CLEAR_HISTORY, noteId),
    openSettings: () => ipcRenderer.send(AI.OPEN_SETTINGS),
    onConfig: (handler) => ipcRenderer.on(AI.CONFIG, (_e, payload) => handler(payload)),
  },

  aiSettings: {
    save: (ai) => ipcRenderer.invoke(AI_SETTINGS.SAVE, ai),
    test: (payload) => ipcRenderer.invoke(AI_SETTINGS.TEST, payload),
    onData: (handler) => ipcRenderer.on(AI_SETTINGS.DATA, (_e, payload) => handler(payload)),
  },

  storage: {
    pickDir: (initialPath) => ipcRenderer.invoke(STORAGE.PICK_DIR, initialPath),
    inspect: (targetPath) => ipcRenderer.invoke(STORAGE.INSPECT, targetPath),
    save: (config) => ipcRenderer.invoke(STORAGE.SAVE, config),
    openActiveDir: () => ipcRenderer.send(STORAGE.OPEN_ACTIVE_DIR),
    pickTrackedDir: (initialPath) => ipcRenderer.invoke(STORAGE.PICK_TRACKED_DIR, initialPath),
    inspectTrackedDir: (targetPath) => ipcRenderer.invoke(STORAGE.INSPECT_TRACKED_DIR, targetPath),
    saveTrackedFolders: (folders) => ipcRenderer.invoke(STORAGE.SAVE_TRACKED_FOLDERS, folders),
    onData: (handler) => ipcRenderer.on(STORAGE.DATA, (_e, payload) => handler(payload)),
  },

  // 키 조합을 받아내는 작은 창이 떠 있는 동안 전역 단축키를 내려놓는다.
  capture: {
    begin: () => ipcRenderer.send(CAPTURE.BEGIN),
    end: () => ipcRenderer.send(CAPTURE.END),
  },
});
