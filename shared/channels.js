// 메인 프로세스와 화면 사이를 오가는 통로 이름.
//
// 이 이름들은 preload.js와 main 쪽 ipc.js가 글자 하나까지 똑같이 적어야 이어진다.
// 한쪽에만 오타가 나면 에러도 나지 않고 그저 아무 일도 일어나지 않는다. 그런 사고는
// 찾기가 유독 어려워서, 양쪽이 같은 상수를 보게 여기 한 곳에 모아 둔다.
//
// preload.js는 CommonJS로 읽히므로 이 파일도 CommonJS여야 한다.

// 편집 창이 메인에 거는 요청.
const EDITOR = {
  READY: 'editor:ready',
  DRAFT: 'editor:draft',
  FLUSH: 'editor:flush',
  NAVIGATE: 'editor:navigate',
  HIDE: 'editor:hide',
  NEW: 'editor:new',
  OPEN_FOLDER: 'editor:open-folder',
  OPEN_SETTINGS: 'editor:open-settings',
  PREVIEW: 'editor:preview',
  // 메인이 편집 창에 알리는 것
  SHORTCUTS: 'editor:shortcuts',
};

// 메모 하나의 내용과 상태. 전부 메인이 편집 창에 알리는 방향이다.
const NOTE = {
  LOAD: 'note:load',
  SAVED: 'note:saved',
  SAVE_FAILED: 'note:save-failed',
  META: 'note:meta',
};

// 목록 패널. 편집 창 오른쪽에 늘 붙어 있다.
const LIST = {
  OPEN: 'list:open',
  TOGGLE_FAVORITE: 'list:toggle-favorite',
  SEARCH: 'list:search',
  DELETE: 'list:delete',
  TOGGLE_VIEW_ONLY: 'list:toggle-view-only',
  // 메인이 목록에 알리는 것
  DATA: 'list:data',
};

// 목록 패널의 AI 문서 탭. AI가 만든 문서를 읽기 전용으로 보여 준다(src/main/ai-docs.js).
const AI_DOCS = {
  SEARCH: 'ai-docs:search',
  OPEN: 'ai-docs:open',
  COPY_TO_NOTE: 'ai-docs:copy-to-note',
  REVEAL: 'ai-docs:reveal',
  REFRESH: 'ai-docs:refresh',
  CLOSE: 'ai-docs:close',
  // 메인이 편집 창에 알리는 것: 목록, 그리고 왼쪽에 띄울 문서 내용
  DATA: 'ai-docs:data',
  LOAD: 'ai-docs:load',
  // html 문서(iframe) 안에서 눌린 Esc·Ctrl+E. 그 키는 편집 창 문서로 올라오지 않아 메인이 대신 전한다.
  KEY: 'ai-docs:key',
};

// 통합 환경 설정 창(저장 위치 · 단축키 · AI 연결).
const SETTINGS = {
  READY: 'settings:ready',
  SAVE: 'settings:save',
  CLEAR_NOTE_SHORTCUT: 'settings:clear-note-shortcut',
  CLOSE: 'settings:close',
  DATA: 'settings:data',
  SELECT_TAB: 'settings:select-tab',
};

// 편집 창 안의 AI 대화 팝업.
const AI = {
  SESSION: 'ai:session',
  ASK: 'ai:ask',
  CANCEL: 'ai:cancel',
  SELECT_PROVIDER: 'ai:select-provider',
  SET_KEEP_CONTEXT: 'ai:set-keep-context',
  DELETE_MESSAGE: 'ai:delete-message',
  CLEAR_HISTORY: 'ai:clear-history',
  OPEN_SETTINGS: 'ai:open-settings',
  // 메인이 편집 창에 알리는 것
  CONFIG: 'ai:config',
};

// 통합 설정 창 내 AI 연결 탭.
const AI_SETTINGS = {
  SAVE: 'ai-settings:save',
  TEST: 'ai-settings:test',
  DATA: 'ai-settings:data',
};

// 통합 설정 창 내 저장 위치 탭.
const STORAGE = {
  PICK_DIR: 'storage:pick-dir',
  INSPECT: 'storage:inspect',
  SAVE: 'storage:save',
  OPEN_ACTIVE_DIR: 'storage:open-active-dir',
  PICK_AI_DOCS_DIR: 'storage:pick-ai-docs-dir',
  INSPECT_AI_DOCS: 'storage:inspect-ai-docs',
  SAVE_AI_DOCS: 'storage:save-ai-docs',
  DATA: 'storage:data',
};

// 키 조합을 받아내는 작은 창이 떠 있는 동안. 목록 패널과 설정 창이 함께 쓴다.
// 받아내는 쪽은 둘이지만 하는 일이 같아서, 창마다 따로 두지 않고 한 곳에 모은다.
const CAPTURE = {
  BEGIN: 'capture:begin',
  END: 'capture:end',
};

module.exports = { EDITOR, NOTE, LIST, AI_DOCS, SETTINGS, AI, AI_SETTINGS, STORAGE, CAPTURE };
