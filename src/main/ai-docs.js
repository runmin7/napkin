// AI가 만든 문서를 읽기 전용으로 보여 주기 위한 곳.
//
// 메모(notes)와는 완전히 다른 출처다. 메모는 이 앱이 만들고 고치고 지우는 파일이고,
// 파일 이름이 곧 id라서 YYYYMMDD-HHMMSS.txt 형식만 믿는다(note-store.js). AI 문서는 AI가
// 작업 폴더 아래 아무 깊이에 아무 이름으로 만든다. 그래서 둘을 한 목록·한 id 체계로 섞지 않는다.
// 섞으면 설정 정리(pruneMissing)가 AI 문서에 붙인 표시를 메모가 아니라며 지워 버리고,
// 메모용 저장·삭제가 AI의 작업 기록을 건드릴 수 있다.
//
// 여기서는 읽기만 한다. 만들고 고치고 지우는 일은 AI가 원래 자리에서 한다.
// 사람이 직접 다듬고 싶으면 "내 메모로 복사"로 메모 쪽에 사본을 만든다(session.js).

const fs = require('fs');
const path = require('path');

// 보여 줄 문서 종류. txt는 메모와 같은 규칙으로 마크다운처럼 읽는다.
const DOC_EXTS = new Set(['.md', '.markdown', '.txt', '.html', '.htm']);
const HTML_EXTS = new Set(['.html', '.htm']);

// 문서가 들어 있을 리 없는 폴더. 점으로 시작하는 폴더(.git, .claude 등)도 함께 건너뛴다.
const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', 'build', 'out', '__pycache__']);

// 작업 폴더를 잘못 골라 드라이브 전체를 훑는 일이 없도록 한도를 둔다.
const MAX_DEPTH = 12;
const MAX_FILES = 5000;
// 목록에 한 번에 그리는 개수. 최신순으로 자르므로 오래된 문서만 빠진다.
const MAX_LIST = 500;
// 본문 검색과 제목 추출에 읽는 크기. 이보다 큰 파일은 제목·경로로만 찾는다.
const MAX_INDEX_BYTES = 1024 * 1024;
// 보기 창에 싣는 최대 크기. 이보다 크면 보기 대신 폴더에서 열도록 안내한다.
const MAX_VIEW_BYTES = 8 * 1024 * 1024;

let root = '';
let query = '';

// 마지막으로 훑은 결과. 폴더에 변화가 생기면 dirty만 세우고, 다음에 목록이 필요할 때 다시 훑는다.
let entries = [];
let truncated = false;
let dirty = true;

// 수정시각이 그대로인 문서는 다시 읽지 않는다. note-store.js의 noteCache와 같은 생각이다.
const indexCache = new Map();

let watcher = null;
let watchTimer = null;
let onChange = () => {};

/* ---------------------------------------------------------------- 경로 */

function normalizeDocsDir(rawPath) {
  if (typeof rawPath !== 'string') return '';
  return rawPath.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '');
}

function isDocFile(name) {
  return DOC_EXTS.has(path.extname(name).toLowerCase());
}

function toId(relPath) {
  return relPath.split(path.sep).join('/');
}

// 화면에서 넘어온 id를 경로로 바꾼다. 메모 id처럼 형식을 정해 둘 수 없으므로,
// 실제 위치가 등록한 폴더 안인지와 문서 확장자인지를 본다. 바로가기(정션)로 폴더 밖을
// 가리키는 경우까지 막으려고 양쪽 모두 실제 경로(realpath)로 바꿔 비교한다.
function resolveDoc(id) {
  if (!root || typeof id !== 'string' || id === '' || id.includes('\0')) return null;
  if (!isDocFile(id)) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(path.resolve(realRoot, id));
    const inside = real.toLowerCase().startsWith(realRoot.toLowerCase() + path.sep);
    if (!inside || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- 훑기 */

// timeLimitMs는 설정 창의 미리 세기처럼 정확한 수보다 빠른 응답이 중요할 때만 준다.
// 이 순회는 메인 프로세스에서 동기로 돈다. 입력 중에 C:\ 같은 상위 폴더가 잠깐 유효해져도
// 트레이·단축키·편집 창이 함께 멈추지 않도록 시간이 넘으면 거기서 끊는다.
function walk(dir, { timeLimitMs = 0 } = {}) {
  const found = [];
  let hitLimit = false;
  const stack = [{ abs: dir, rel: '', depth: 0 }];
  const deadline = timeLimitMs > 0 ? Date.now() + timeLimitMs : 0;

  while (stack.length > 0) {
    if (deadline && Date.now() > deadline) {
      hitLimit = true;
      break;
    }
    const { abs, rel, depth } = stack.pop();
    let items;
    try {
      items = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of items) {
      const name = item.name;
      if (name.startsWith('.') || name.startsWith('~$')) continue;
      const childRel = rel ? path.join(rel, name) : name;
      if (item.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(name.toLowerCase())) {
          stack.push({ abs: path.join(abs, name), rel: childRel, depth: depth + 1 });
        }
        continue;
      }
      if (!item.isFile() || !isDocFile(name)) continue;
      if (found.length >= MAX_FILES) {
        hitLimit = true;
        break;
      }
      try {
        const stat = fs.statSync(path.join(abs, name));
        found.push({ id: toId(childRel), name, dir: toId(rel), mtime: stat.mtimeMs, size: stat.size });
      } catch {
        /* 훑는 사이에 사라진 파일은 목록에서만 빠지면 된다 */
      }
    }
    if (hitLimit) break;
  }
  return { found, hitLimit };
}

function rescanIfDirty() {
  if (!dirty) return;
  dirty = false;
  if (!root || !fs.existsSync(root)) {
    entries = [];
    truncated = false;
    indexCache.clear();
    return;
  }
  const { found, hitLimit } = walk(root);
  found.sort((a, b) => b.mtime - a.mtime);
  entries = found;
  truncated = hitLimit;

  const alive = new Set(found.map((e) => e.id));
  for (const id of indexCache.keys()) {
    if (!alive.has(id)) indexCache.delete(id);
  }
}

/* ---------------------------------------------------------------- 제목과 본문 */

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function readHead(absPath, size) {
  const length = Math.min(size, MAX_INDEX_BYTES);
  if (length <= 0) return '';
  const fd = fs.openSync(absPath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const read = fs.readSync(fd, buf, 0, length, 0);
    return stripBom(buf.toString('utf8', 0, read));
  } finally {
    fs.closeSync(fd);
  }
}

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// html은 첫 줄이 <!DOCTYPE html>이라 메모처럼 첫 줄을 제목으로 쓸 수 없다. <title>을 본다.
// 마크다운은 첫 줄의 # 기호를 떼고 쓴다. 둘 다 없으면 파일 이름이 제목이다.
function titleFrom(entry, head) {
  const ext = path.extname(entry.name).toLowerCase();
  const fallback = entry.name.slice(0, entry.name.length - ext.length);
  if (HTML_EXTS.has(ext)) {
    const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head);
    const title = match ? decodeEntities(match[1].replace(/\s+/g, ' ').trim()) : '';
    return title || fallback;
  }
  const line = /[^\r\n]*\S[^\r\n]*/.exec(head);
  const title = line ? line[0].replace(/^\s*#{1,6}\s+/, '').trim() : '';
  return (title || fallback).slice(0, 120);
}

function indexOf(entry) {
  const hit = indexCache.get(entry.id);
  if (hit && hit.mtime === entry.mtime) return hit;

  let head = '';
  try {
    head = readHead(path.join(root, entry.id), entry.size);
  } catch {
    /* 읽지 못한 문서는 파일 이름으로만 보인다 */
  }
  const ext = path.extname(entry.name).toLowerCase();
  const searchable = entry.size <= MAX_INDEX_BYTES && !HTML_EXTS.has(ext) ? head.toLowerCase() : '';
  const index = { mtime: entry.mtime, title: titleFrom(entry, head), searchable };
  indexCache.set(entry.id, index);
  return index;
}

/* ---------------------------------------------------------------- 바깥에 내주는 것 */

function setQuery(next) {
  query = typeof next === 'string' ? next.trim() : '';
}

// 목록 패널에 보낼 것. state는 화면이 빈 목록을 어떻게 안내할지 정하는 데 쓴다.
function buildList() {
  if (!root) return { state: 'unset', root: '', items: [], query, truncated: false, cut: false };
  rescanIfDirty();
  if (!fs.existsSync(root)) return { state: 'missing', root, items: [], query, truncated: false, cut: false };

  const needle = query.toLowerCase();
  const items = [];
  let cut = false;
  for (const entry of entries) {
    if (items.length >= MAX_LIST) {
      cut = true;
      break;
    }
    const index = indexOf(entry);
    if (
      needle &&
      !index.title.toLowerCase().includes(needle) &&
      !entry.id.toLowerCase().includes(needle) &&
      !index.searchable.includes(needle)
    ) {
      continue;
    }
    items.push({
      id: entry.id,
      title: index.title,
      dir: entry.dir,
      ext: path.extname(entry.name).slice(1).toLowerCase(),
      mtime: entry.mtime,
    });
  }
  // truncated: 폴더가 너무 커서 훑기를 중간에 멈췄다(가장 새 문서가 빠졌을 수도 있다).
  // cut: 다 훑었지만 목록에 그리는 개수(MAX_LIST)에서 잘랐다(오래된 문서만 빠진다).
  return { state: 'ok', root, items, query, truncated, cut };
}

// 보기 창에 실을 내용. 마크다운 변환은 부르는 쪽(session)이 한다.
// 실패해도 예외를 올리지 않는다. 폴더 감시 타이머에서도 불리므로, 예외가 올라가면
// 메인 프로세스 오류 창이 뜬다. AI가 쓰는 중이라 잠긴 파일(EBUSY·EPERM)이 흔한 경우다.
function readDoc(id) {
  const absPath = resolveDoc(id);
  if (!absPath) return { ok: false, reason: 'missing' };
  let stat;
  let content;
  try {
    stat = fs.statSync(absPath);
    if (stat.size > MAX_VIEW_BYTES) return { ok: false, reason: 'too-large', path: absPath, mtime: stat.mtimeMs };
    content = stripBom(fs.readFileSync(absPath, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, reason: 'missing' };
    console.warn(`AI 문서를 읽지 못했습니다 (${id}):`, err && err.message);
    return { ok: false, reason: 'read-failed', mtime: stat ? stat.mtimeMs : 0 };
  }

  const name = path.basename(absPath);
  const ext = path.extname(name).toLowerCase();
  const entry = { name };
  return {
    ok: true,
    id,
    path: absPath,
    name,
    dir: toId(path.dirname(id)) === '.' ? '' : toId(path.dirname(id)),
    isHtml: HTML_EXTS.has(ext),
    title: titleFrom(entry, content.slice(0, MAX_INDEX_BYTES)),
    content,
    mtime: stat.mtimeMs,
  };
}

function docMtime(id) {
  const absPath = resolveDoc(id);
  if (!absPath) return 0;
  try {
    return fs.statSync(absPath).mtimeMs;
  } catch {
    return 0;
  }
}

// 설정 창에서 고른 폴더를 적용하기 전에 미리 보여 줄 정보.
function inspectDir(rawPath) {
  const normalized = normalizeDocsDir(rawPath);
  if (!normalized) return { exists: false, count: 0, normalized: '', truncated: false };
  try {
    if (!fs.statSync(normalized).isDirectory()) return { exists: false, count: 0, normalized, truncated: false };
  } catch {
    return { exists: false, count: 0, normalized, truncated: false };
  }
  const { found, hitLimit } = walk(normalized, { timeLimitMs: 1500 });
  return { exists: true, count: found.length, normalized, truncated: hitLimit };
}

/* ---------------------------------------------------------------- 폴더 감시 */

function stopWatching() {
  clearTimeout(watchTimer);
  watchTimer = null;
  if (watcher) {
    try {
      watcher.close();
    } catch {
      /* 이미 닫힌 감시 */
    }
    watcher = null;
  }
}

// AI가 문서를 쓰는 순간 목록에 보이게 한다. 저장 한 번에 이벤트가 여러 번 오므로 모아서 한 번만 알린다.
// 감시를 걸지 못해도(네트워크 드라이브 등) 기능은 돈다. 창을 다시 열 때 invalidate()로 다시 훑는다.
function startWatching() {
  stopWatching();
  if (!root || !fs.existsSync(root)) return;
  try {
    watcher = fs.watch(root, { recursive: true }, (_event, filename) => {
      if (filename && !isDocFile(String(filename)) && path.extname(String(filename)) !== '') return;
      dirty = true;
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => onChange(), 400);
    });
    // 감시하던 폴더가 지워지거나 드라이브가 끊긴 경우. 감시를 내려놓고 한 번 다시 훑어
    // 목록이 마지막 모습에 멈춰 있지 않게 한다(폴더가 없으면 '찾을 수 없음'으로 바뀐다).
    watcher.on('error', (err) => {
      console.warn('AI 문서 폴더 감시가 끊겼습니다. 창을 열 때 다시 걸어 봅니다:', err && err.message);
      stopWatching();
      dirty = true;
      onChange();
    });
  } catch (err) {
    console.warn('AI 문서 폴더를 감시하지 못했습니다. 창을 열 때마다 다시 읽습니다:', err.message);
    watcher = null;
  }
}

function setRoot(rawPath) {
  root = normalizeDocsDir(rawPath);
  entries = [];
  truncated = false;
  indexCache.clear();
  dirty = true;
  startWatching();
}

function getRoot() {
  return root;
}

function invalidate() {
  dirty = true;
  // 감시가 끊겨 있었다면(폴더가 나중에 생긴 경우 등) 이 기회에 다시 걸어 본다.
  if (!watcher) startWatching();
}

function setChangeHandler(handler) {
  onChange = typeof handler === 'function' ? handler : () => {};
}

module.exports = {
  normalizeDocsDir,
  setRoot,
  getRoot,
  setQuery,
  buildList,
  readDoc,
  docMtime,
  resolveDoc,
  inspectDir,
  invalidate,
  setChangeHandler,
  stopWatching,
};
