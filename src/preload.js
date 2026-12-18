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
const { EDITOR, NOTE, LIST, AI_DOCS, SETTINGS, AI, AI_SETTINGS, STORAGE, CAPTURE } = require('../shared/channels');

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

  // AI 문서 탭과 편집 창 왼쪽의 AI 문서 보기. 읽기 전용이라 저장·삭제 통로는 두지 않는다.
  aiDocs: {
    search: (query) => ipcRenderer.send(AI_DOCS.SEARCH, query),
    refresh: () => ipcRenderer.send(AI_DOCS.REFRESH),
    open: (id) => ipcRenderer.send(AI_DOCS.OPEN, id),
    close: () => ipcRenderer.send(AI_DOCS.CLOSE),
    copyToNote: (id) => ipcRenderer.invoke(AI_DOCS.COPY_TO_NOTE, id),
    reveal: (id) => ipcRenderer.send(AI_DOCS.REVEAL, id),
    onData: (handler) => ipcRenderer.on(AI_DOCS.DATA, (_e, payload) => handler(payload)),
    onLoad: (handler) => ipcRenderer.on(AI_DOCS.LOAD, (_e, payload) => handler(payload)),
    onKey: (handler) => ipcRenderer.on(AI_DOCS.KEY, (_e, key) => handler(key)),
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
    pickAiDocsDir: (initialPath) => ipcRenderer.invoke(STORAGE.PICK_AI_DOCS_DIR, initialPath),
    inspectAiDocs: (targetPath) => ipcRenderer.invoke(STORAGE.INSPECT_AI_DOCS, targetPath),
    saveAiDocs: (aiDocsPath) => ipcRenderer.invoke(STORAGE.SAVE_AI_DOCS, aiDocsPath),
    onData: (handler) => ipcRenderer.on(STORAGE.DATA, (_e, payload) => handler(payload)),
  },

  // 키 조합을 받아내는 동안 전역 단축키를 내려놓는다. 목록 패널과 설정 창이 같은 통로를 쓴다.
  capture: {
    begin: () => ipcRenderer.send(CAPTURE.BEGIN),
    end: () => ipcRenderer.send(CAPTURE.END),
  },
});
