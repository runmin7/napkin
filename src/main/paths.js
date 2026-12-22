// 앱이 건드리는 모든 경로가 여기서 나온다.
//
// 어디를 데이터 폴더로 쓸지를 담은 storage-config.json 자체와 AI 임시 실행 폴더(ai-workdir)는
// 늘 로컬 AppData에 고정해 두고, 실제 메모(notes)·AI 대화(ai-chats)·설정(settings.json)은
// 지정된 저장 폴더(비워 두면 기본 로컬 AppData 폴더)를 동적으로 가리킨다.

const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const { writeAtomic } = require('./atomic-write');

/* ---------------------------------------------------------------- 고정 로컬 경로 */

const LOCAL_DEFAULT_DIR = path.join(app.getPath('appData'), '빠른메모');
const STORAGE_CONFIG_PATH = path.join(LOCAL_DEFAULT_DIR, 'storage-config.json');
// CLI 에이전트가 도는 빈 격리 작업 폴더는 클라우드 동기화와 부딪히지 않게 늘 로컬에 둔다.
const AI_WORKDIR = path.join(LOCAL_DEFAULT_DIR, 'ai-workdir');

const DEFAULT_STORAGE_CONFIG = {
  // 비워 두면 LOCAL_DEFAULT_DIR을 쓰고, 직접 적으면 그 경로(로컬 폴더·OneDrive 등)를 쓴다.
  customPath: '',
  // 탭으로 등록해 최근 파일·문서를 읽기 전용으로 추적할 폴더 목록([{ id, name, path }]).
  // 메모 폴더와 달리 PC마다 경로가 다를 수 있어, 동기화되는 settings.json이 아니라 여기(로컬)에 둔다.
  trackedFolders: [],
};

const storageConfig = {
  customPath: '',
  trackedFolders: [],
};

function makeTrackedFolderId() {
  return `tf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeTrackedDir(rawPath) {
  if (typeof rawPath !== 'string') return '';
  return rawPath.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '');
}

function normalizeTrackedFolders(rawList) {
  if (!Array.isArray(rawList)) return [];
  const result = [];
  const seenPaths = new Set();
  const seenIds = new Set();

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const normPath = normalizeTrackedDir(item.path);
    if (!normPath) continue;
    const pathKey = path.resolve(normPath).toLowerCase();
    if (seenPaths.has(pathKey)) continue;
    seenPaths.add(pathKey);

    let id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seenIds.has(id)) id = makeTrackedFolderId();
    seenIds.add(id);

    const rawName = typeof item.name === 'string' ? item.name.trim() : '';
    const fallbackName = path.basename(normPath) || normPath;
    result.push({
      id,
      name: (rawName || fallbackName).slice(0, 40),
      path: normPath,
    });
  }
  return result;
}

// 사용자가 실수로 상위 데이터 폴더가 아니라 그 안의 notes 하위 폴더를 골랐다면 한 단계 위로 바로잡는다.
function normalizeStorageDir(rawPath) {
  if (typeof rawPath !== 'string') return '';
  let cleaned = rawPath.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '');
  if (!cleaned) return '';

  if (path.basename(cleaned).toLowerCase() === 'notes') {
    const parent = path.dirname(cleaned);
    const hasChildNotes = fs.existsSync(path.join(cleaned, 'notes'));
    const parentLooksLikeRoot =
      fs.existsSync(path.join(parent, 'settings.json')) || fs.existsSync(path.join(parent, 'ai-chats'));
    if (!hasChildNotes && parentLooksLikeRoot) {
      cleaned = parent;
    }
  }
  return cleaned;
}

function isSamePath(a, b) {
  if (!a || !b) return false;
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function loadStorageConfig() {
  fs.mkdirSync(LOCAL_DEFAULT_DIR, { recursive: true });
  try {
    if (fs.existsSync(STORAGE_CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORAGE_CONFIG_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        // 이전 형식(mode / localPath / onenotePath)으로 저장된 파일도 매끄럽게 읽어들인다.
        let raw = typeof parsed.customPath === 'string' ? parsed.customPath : '';
        if (!raw && parsed.mode === 'onenote' && typeof parsed.onenotePath === 'string') {
          raw = parsed.onenotePath;
        } else if (!raw && typeof parsed.localPath === 'string') {
          raw = parsed.localPath;
        }
        const normalized = normalizeStorageDir(raw);
        storageConfig.customPath = isSamePath(normalized, LOCAL_DEFAULT_DIR) ? '' : normalized;
        if (Array.isArray(parsed.trackedFolders)) {
          storageConfig.trackedFolders = normalizeTrackedFolders(parsed.trackedFolders);
        } else if (typeof parsed.aiDocsPath === 'string' && parsed.aiDocsPath.trim()) {
          // 이전 단일 'AI 문서 폴더(aiDocsPath)' 설정을 첫 번째 추적 폴더 탭으로 자동 이관한다.
          storageConfig.trackedFolders = normalizeTrackedFolders([{ path: parsed.aiDocsPath }]);
        } else {
          storageConfig.trackedFolders = [];
        }
        return;
      }
    }
  } catch (err) {
    console.warn('저장 위치 설정을 읽지 못해 기본 경로로 시작합니다:', err.message);
  }
  storageConfig.customPath = '';
  storageConfig.trackedFolders = [];
}

// 넘어온 항목만 바꾼다. 메모 폴더를 바꿀 때 추적 폴더가, 추적 폴더를 바꿀 때 메모 폴더가 지워지지 않게 한다.
function saveStorageConfig(next) {
  const patch = typeof next === 'string' ? { customPath: next } : next || {};
  if ('customPath' in patch) {
    const normalized = normalizeStorageDir(patch.customPath);
    storageConfig.customPath = isSamePath(normalized, LOCAL_DEFAULT_DIR) ? '' : normalized;
  }
  if ('trackedFolders' in patch) {
    storageConfig.trackedFolders = normalizeTrackedFolders(patch.trackedFolders);
  }

  fs.mkdirSync(LOCAL_DEFAULT_DIR, { recursive: true });
  return writeAtomic(STORAGE_CONFIG_PATH, JSON.stringify(storageConfig, null, 2), '저장 위치 설정 저장 실패');
}

function getStorageConfig() {
  const activeDir = getDataDir();
  return {
    customPath: storageConfig.customPath,
    defaultPath: LOCAL_DEFAULT_DIR,
    activeDir,
    isDefault: !storageConfig.customPath,
    trackedFolders: storageConfig.trackedFolders.map((f) => ({ ...f })),
  };
}

/* ---------------------------------------------------------------- 동적 데이터 경로 */

function getDataDir() {
  return storageConfig.customPath || LOCAL_DEFAULT_DIR;
}

function getNotesDir() {
  return path.join(getDataDir(), 'notes');
}

function getAiChatsDir() {
  return path.join(getDataDir(), 'ai-chats');
}

function getSettingsPath() {
  return path.join(getDataDir(), 'settings.json');
}

function getBackupPath() {
  return path.join(getDataDir(), 'settings.backup.json');
}

function inspectStorageDir(targetDir) {
  const normalized = normalizeStorageDir(targetDir);
  if (!normalized) return { exists: false, noteCount: 0, normalized: '' };
  try {
    const notesDir = path.join(normalized, 'notes');
    if (!fs.existsSync(normalized)) return { exists: false, noteCount: 0, normalized };
    const noteCount = fs.existsSync(notesDir)
      ? fs.readdirSync(notesDir).filter((f) => f.endsWith('.txt')).length
      : 0;
    return { exists: true, noteCount, normalized };
  } catch {
    return { exists: false, noteCount: 0, normalized };
  }
}

/* ---------------------------------------------------------------- 앱 자신의 파일 */

// 이 파일은 src/main/ 안에 있다. 앱 뿌리는 두 단계 위다.
const ROOT_DIR = path.join(__dirname, '..', '..');
const PRELOAD_PATH = path.join(ROOT_DIR, 'renderer', 'bundle', 'preload.js');

function unpackedOrRoot(...segments) {
  const unpacked = path.join(`${ROOT_DIR}.unpacked`, ...segments);
  if (fs.existsSync(unpacked)) return unpacked;
  return path.join(ROOT_DIR, ...segments);
}

function rendererFile(name) {
  return path.join(ROOT_DIR, 'renderer', name);
}

function assetFile(name) {
  return unpackedOrRoot('assets', name);
}

/* ---------------------------------------------------------------- 폴더 준비와 정리 */

function ensureDirs() {
  fs.mkdirSync(LOCAL_DEFAULT_DIR, { recursive: true });
  fs.mkdirSync(getNotesDir(), { recursive: true });
  fs.mkdirSync(getAiChatsDir(), { recursive: true });
  fs.mkdirSync(AI_WORKDIR, { recursive: true });

  // Gemini CLI가 격리 폴더에서 실행될 때 IDE 워크스페이스 불일치 에러를 내지 않도록 막아 둔다.
  try {
    const geminiDir = path.join(AI_WORKDIR, '.gemini');
    const geminiSettings = path.join(geminiDir, 'settings.json');
    fs.mkdirSync(geminiDir, { recursive: true });
    if (!fs.existsSync(geminiSettings)) {
      fs.writeFileSync(
        geminiSettings,
        JSON.stringify({ ide: { enabled: false }, context: { includeDirectoryTree: false } }, null, 2),
        'utf8'
      );
    }
  } catch {
    /* 설정 파일을 미리 못 만들어도 실행 시 환경변수로 한 번 더 차단한다 */
  }
}

function listNoteFiles() {
  try {
    return fs.readdirSync(getNotesDir()).filter((f) => f.endsWith('.txt'));
  } catch {
    return null;
  }
}

function sweepDirTemps(dir, suffix) {
  let leftovers;
  try {
    leftovers = fs.readdirSync(dir).filter((f) => f.endsWith(suffix));
  } catch {
    return;
  }
  for (const name of leftovers) {
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {
      /* 지우지 못한 것은 다음에 켤 때 다시 시도한다 */
    }
  }
}

function sweepTempNotes() {
  sweepDirTemps(getNotesDir(), '.txt.tmp');
  sweepDirTemps(getAiChatsDir(), '.json.tmp');
}

module.exports = {
  LOCAL_DEFAULT_DIR,
  STORAGE_CONFIG_PATH,
  AI_WORKDIR,
  PRELOAD_PATH,
  makeTrackedFolderId,
  normalizeTrackedDir,
  normalizeTrackedFolders,
  normalizeStorageDir,
  loadStorageConfig,
  saveStorageConfig,
  getStorageConfig,
  inspectStorageDir,
  getDataDir,
  getNotesDir,
  getAiChatsDir,
  getSettingsPath,
  getBackupPath,
  rendererFile,
  assetFile,
  ensureDirs,
  listNoteFiles,
  sweepTempNotes,
};
