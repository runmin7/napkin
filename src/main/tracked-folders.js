// 사용자가 탭으로 추가한 추적 폴더들을 읽기 전용으로 훑고 실시간 감시하는 모듈.
//
// 메모(notes)와는 완전히 다른 출처다. 메모는 이 앱이 만들고 고치고 지우는 파일이고,
// 추적 폴더는 업무 폴더·다운로드 폴더·산출물 폴더 등 사용자가 지정한 임의의 폴더(하위 폴더 포함)다.
// 여기서는 모든 확장자의 파일을 찾아 날짜 조건과 전체/하위폴더 조건으로 걸러 주며,
// 메모장에서 바로 열 수 있는 문서(.txt·.md·.html)만 본문을 읽고 나머지 파일(엑셀·PDF·이미지 등)은
// 메타데이터만 빠르게 다루어 시스템 기본 프로그램으로 열 수 있게 이어 준다.
// 원본 파일을 만들거나 고치거나 지우는 일은 일절 하지 않는다.

const fs = require('fs');
const path = require('path');
const { TextDecoder } = require('util');
const { pathToFileURL, fileURLToPath } = require('url');
const { parseFrontmatter } = require('./markdown');

const HTML_EXTS = new Set(['.html', '.htm']);
const MD_EXTS = new Set(['.md', '.markdown']);
// 첫 줄을 제목으로 삼는 일반 줄글 텍스트 확장자.
const PROSE_TXT_EXTS = new Set(['.txt', '.text']);
// 순수 텍스트로 이루어져 메모장 내장 txt 뷰어로 바로 열어 볼 수 있는 소스·패치·쿼리·설정·로그 확장자.
// (.csv·.tsv 등 엑셀로 여는 표 데이터와 .class·.pyc 등 바이너리는 제외한다.)
const CODE_TEXT_EXTS = new Set([
  // 패치 · 로그
  '.patch', '.diff', '.log', '.out', '.err',
  // 백엔드 · JVM
  '.java', '.kt', '.kts', '.groovy', '.gradle', '.scala',
  // 웹 · 스크립트 · 스타일 · 서버 템플릿
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx',
  '.css', '.scss', '.sass', '.less', '.vue', '.svelte',
  '.jsp', '.jspf', '.tag', '.ftl', '.vm', '.ejs', '.hbs', '.mustache',
  // 범용 프로그래밍 언어
  '.py', '.pyw', '.rb', '.go', '.rs', '.c', '.h', '.cpp', '.hpp', '.cc', '.cs', '.php', '.lua', '.r',
  // 데이터베이스 · SQL
  '.sql', '.ddl', '.dml', '.pls', '.plsql', '.prc', '.fnc', '.trg', '.vw',
  // 구조화 텍스트 · 설정 · 마크업
  '.xml', '.xsd', '.xsl', '.xslt', '.dtd', '.wsdl', '.pom',
  '.json', '.jsonl', '.jsonc', '.ndjson',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.env',
  '.editorconfig', '.npmrc', '.gitignore', '.gitattributes',
  // 셸 · 배치 · 빌드 스크립트
  '.sh', '.bash', '.zsh', '.bat', '.cmd', '.ps1',
  '.dockerfile', '.makefile', '.mk', '.cmake',
]);
// 확장자가 없지만 관례상 순수 텍스트인 대표 파일명.
const PLAIN_TEXT_NAMES = new Set([
  'dockerfile', 'makefile', 'jenkinsfile', 'procfile', 'gemfile', 'rakefile', 'license', 'notice', 'readme',
]);
// 이 메모장 안에서 바로 서식·원문·텍스트로 열어 볼 수 있는 모든 확장자 집합.
const IN_APP_EXTS = new Set([...HTML_EXTS, ...MD_EXTS, ...PROSE_TXT_EXTS, ...CODE_TEXT_EXTS]);

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });
let eucKrDecoder = null;
try {
  eucKrDecoder = new TextDecoder('euc-kr');
} catch {
  eucKrDecoder = null;
}
// 마크다운 문서 내부 상대 경로 이미지 렌더링 허용 확장자.
const MD_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif']);

// 일반적인 문서 탐색에서 제외할 빌드·캐시 폴더. 점(.)으로 시작하는 폴더(.git 등)도 함께 건너뛴다.
const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', 'build', 'out', '__pycache__', 'bin', 'obj']);
// 탐색기·오피스 임시 잠금 파일 등 최근 문서 목록에 방해만 되는 시스템 파일은 건너뛴다.
const SKIP_FILES = new Set(['thumbs.db', 'desktop.ini']);

const SORT_MODES = new Set(['mtime-desc', 'mtime-asc', 'btime-desc', 'btime-asc']);
const DATE_FILTERS = new Set(['all', 'today', '7d', '30d']);

// 상위 폴더를 잘못 골라 드라이브 전체를 훑는 일이 없도록 한도를 둔다.
const MAX_DEPTH = 12;
const MAX_FILES = 5000;
// 목록에 한 번에 그리는 개수. 선택한 날짜 정렬 순서대로 자른다.
const MAX_LIST = 500;
// 인앱 텍스트 문서(.txt·.md·.html)의 본문 검색과 제목 추출에 읽는 최대 크기.
const MAX_INDEX_BYTES = 1024 * 1024;
// 메모장 내장 뷰어에 싣는 최대 크기. 이보다 크면 시스템 기본 프로그램으로 열도록 안내한다.
const MAX_VIEW_BYTES = 8 * 1024 * 1024;

// folderId -> FolderState
const states = new Map();
let orderedIds = [];
let activeFolderId = '';
let onChange = () => {};

/* ---------------------------------------------------------------- 경로와 규칙 */

function normalizeDocsDir(rawPath) {
  if (typeof rawPath !== 'string') return '';
  return rawPath.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '');
}

function defaultFolderName(rawPath) {
  const norm = normalizeDocsDir(rawPath);
  if (!norm) return '폴더';
  const base = path.basename(norm);
  return base || norm;
}

function isInAppFile(name) {
  if (!name) return false;
  const ext = path.extname(name).toLowerCase();
  if (ext) return IN_APP_EXTS.has(ext);
  return PLAIN_TEXT_NAMES.has(path.basename(name).toLowerCase());
}

function isIgnoredDirName(name) {
  if (!name) return true;
  return name.startsWith('.') || SKIP_DIRS.has(name.toLowerCase());
}

function isIgnoredFileName(name) {
  if (!name) return true;
  if (name.startsWith('.') || name.startsWith('~$')) return true;
  const lower = name.toLowerCase();
  if (SKIP_FILES.has(lower)) return true;
  if (/\.(tmp|crdownload|part)$/i.test(lower)) return true;
  return false;
}

function shouldIgnoreWatchPath(relPath) {
  if (!relPath) return false;
  const parts = String(relPath).split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return false;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (isIgnoredDirName(parts[i])) return true;
  }
  const leaf = parts[parts.length - 1];
  // 폴더 자체 이벤트일 수도 있으므로 점/스킵 폴더 이름과 임시 파일 규칙을 모두 본다.
  if (leaf.startsWith('.') || leaf.startsWith('~$')) return true;
  if (SKIP_DIRS.has(leaf.toLowerCase()) || SKIP_FILES.has(leaf.toLowerCase())) return true;
  if (/\.(tmp|crdownload|part)$/i.test(leaf)) return true;
  return false;
}

function toId(relPath) {
  return relPath.split(path.sep).join('/');
}

function getState(folderId) {
  const id = folderId || activeFolderId;
  return id ? states.get(id) || null : null;
}

// 마크다운 문서 안의 상대 경로 이미지를 실제 파일 URL로 바꾼다.
// 원격 주소(http·UNC)나 해당 추적 폴더 바깥을 가리키는 경로는 모두 차단한다.
function resolveDocImage(folderId, docAbsPath, rawSrc) {
  const st = getState(folderId);
  if (!st || !st.root || !docAbsPath || typeof rawSrc !== 'string') return '';
  const trimmed = rawSrc.trim();
  if (!trimmed || /^(https?:|javascript:|data:|\/\/|\\\\)/i.test(trimmed)) return '';

  const withoutQuery = trimmed.split(/[?#]/)[0];
  if (!withoutQuery) return '';

  let candidate = '';
  try {
    if (/^file:\/\//i.test(withoutQuery)) {
      candidate = fileURLToPath(withoutQuery);
    } else {
      let decoded = withoutQuery;
      try {
        decoded = decodeURIComponent(withoutQuery);
      } catch {
        decoded = withoutQuery;
      }
      if (decoded.startsWith('\\\\') || decoded.startsWith('//')) return '';
      candidate = path.resolve(path.dirname(docAbsPath), decoded);
    }
    if (!MD_IMAGE_EXTS.has(path.extname(candidate).toLowerCase())) return '';
    const realRoot = fs.realpathSync(st.root);
    const real = fs.realpathSync(candidate);
    const rootPrefix = realRoot.endsWith(path.sep) ? realRoot.toLowerCase() : realRoot.toLowerCase() + path.sep;
    if (!real.toLowerCase().startsWith(rootPrefix) || !fs.statSync(real).isFile()) return '';
    return pathToFileURL(real).href;
  } catch {
    return '';
  }
}

// 화면에서 넘어온 상대 경로 id를 실제 파일 절대 경로로 바꾼다.
// 모든 확장자를 허용하되, 등록된 추적 폴더 안쪽 실제 파일인지(정션·심볼릭 링크 탈출 차단)와
// 무시 대상 임시 파일이 아닌지를 realpath 기준으로 검증한다.
function resolveDoc(folderId, relId) {
  const st = getState(folderId);
  if (!st || !st.root || typeof relId !== 'string' || relId === '' || relId.includes('\0')) return null;
  if (isIgnoredFileName(path.basename(relId))) return null;
  try {
    const realRoot = fs.realpathSync(st.root);
    const real = fs.realpathSync(path.resolve(realRoot, relId));
    const rootPrefix = realRoot.endsWith(path.sep) ? realRoot.toLowerCase() : realRoot.toLowerCase() + path.sep;
    if (!real.toLowerCase().startsWith(rootPrefix) || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- 폴더 훑기 */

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
      if (item.isDirectory()) {
        if (depth < MAX_DEPTH && !isIgnoredDirName(name)) {
          const childRel = rel ? path.join(rel, name) : name;
          stack.push({ abs: path.join(abs, name), rel: childRel, depth: depth + 1 });
        }
        continue;
      }
      if (!item.isFile() || isIgnoredFileName(name)) continue;
      if (found.length >= MAX_FILES) {
        hitLimit = true;
        break;
      }
      const childRel = rel ? path.join(rel, name) : name;
      try {
        const stat = fs.statSync(path.join(abs, name));
        const mtime = stat.mtimeMs;
        const btime = stat.birthtimeMs && stat.birthtimeMs > 0 ? stat.birthtimeMs : mtime;
        const rawExt = path.extname(name);
        found.push({
          id: toId(childRel),
          name,
          dir: toId(rel),
          ext: rawExt ? rawExt.slice(1).toLowerCase() : '',
          inApp: isInAppFile(name),
          mtime,
          btime,
          size: stat.size,
        });
      } catch {
        /* 훑는 사이에 사라진 파일은 건너뛴다 */
      }
    }
    if (hitLimit) break;
  }
  return { found, hitLimit };
}

function rescanIfDirty(st) {
  if (!st || !st.dirty) return;
  st.dirty = false;
  if (!st.root || !fs.existsSync(st.root)) {
    st.entries = [];
    st.truncated = false;
    st.indexCache.clear();
    return;
  }
  const { found, hitLimit } = walk(st.root);
  // 기본 저장 순서는 수정일 최신순으로 두어 빠른 초기 조회를 돕는다.
  found.sort((a, b) => b.mtime - a.mtime);
  st.entries = found;
  st.truncated = hitLimit;

  const alive = new Set(found.map((e) => e.id));
  for (const id of st.indexCache.keys()) {
    if (!alive.has(id)) st.indexCache.delete(id);
  }
}

/* ---------------------------------------------------------------- 제목과 본문 색인 */

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// 바이트 한도(MAX_INDEX_BYTES)로 잘라 읽었을 때 맨 끝 멀티바이트 UTF-8 문자가 반쪽만 잘린 경우를 걷어낸다.
function trimIncompleteUtf8Tail(sub) {
  const len = sub.length;
  if (len === 0) return sub;
  let i = len - 1;
  let cont = 0;
  while (i >= 0 && cont < 3 && (sub[i] & 0xc0) === 0x80) {
    i -= 1;
    cont += 1;
  }
  if (i < 0) return sub;
  const lead = sub[i];
  let expected = 1;
  if ((lead & 0x80) === 0) expected = 1;
  else if ((lead & 0xe0) === 0xc0) expected = 2;
  else if ((lead & 0xf0) === 0xe0) expected = 3;
  else if ((lead & 0xf8) === 0xf0) expected = 4;
  else return sub;

  const actual = len - i;
  return actual < expected ? sub.subarray(0, i) : sub;
}

function decodeTextBuffer(buf, length, truncated = false) {
  const rawSlice = buf.subarray(0, length);
  const utf8Slice = truncated ? trimIncompleteUtf8Tail(rawSlice) : rawSlice;
  try {
    return stripBom(utf8FatalDecoder.decode(utf8Slice));
  } catch {
    if (eucKrDecoder) {
      try {
        return stripBom(eucKrDecoder.decode(rawSlice));
      } catch {
        /* 아래 utf8 기본 디코딩으로 폴백 */
      }
    }
    return stripBom(rawSlice.toString('utf8'));
  }
}

function readHead(absPath, size) {
  const length = Math.min(size, MAX_INDEX_BYTES);
  if (length <= 0) return null;
  const fd = fs.openSync(absPath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const read = fs.readSync(fd, buf, 0, length, 0);
    // 확장자만 텍스트인 바이너리 파일이 깨진 글자로 읽히지 않도록 앞부분 NUL 바이트를 확인한다.
    const checkLen = Math.min(read, 4096);
    for (let i = 0; i < checkLen; i += 1) {
      if (buf[i] === 0) return null;
    }
    return decodeTextBuffer(buf, read, size > read);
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

function fileStem(name) {
  const ext = path.extname(name);
  return ext ? name.slice(0, name.length - ext.length) : name;
}

// 인앱 문서 중 .html·.md·.txt는 문서 안의 제목/첫 줄을 뽑고,
// 소스·패치·쿼리·설정 등 코드형 텍스트 파일과 외부 파일은 파일명을 그대로 제목으로 쓴다.
function titleFrom(entry, head) {
  const fallback = fileStem(entry.name) || entry.name;
  if (head === null || !entry.inApp) {
    return fallback.slice(0, 120);
  }
  const ext = path.extname(entry.name).toLowerCase();
  if (HTML_EXTS.has(ext)) {
    const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head);
    const title = match ? decodeEntities(match[1].replace(/\s+/g, ' ').trim()) : '';
    return (title || fallback).slice(0, 120);
  }
  if (MD_EXTS.has(ext)) {
    const fm = parseFrontmatter(head);
    if (fm) {
      const titleField = fm.fields.find((f) => /^(title|제목)$/i.test(f.key) && f.value);
      if (titleField) return titleField.value.slice(0, 120);
      const bodyLine = /[^\r\n]*\S[^\r\n]*/.exec(fm.body);
      const bodyTitle = bodyLine ? bodyLine[0].trim().replace(/^#{1,6}\s+/, '').trim() : '';
      if (bodyTitle) return bodyTitle.slice(0, 120);
      const nameField = fm.fields.find((f) => /^name$/i.test(f.key) && f.value);
      if (nameField) return nameField.value.slice(0, 120);
      return fallback.slice(0, 120);
    }
    const line = /[^\r\n]*\S[^\r\n]*/.exec(head);
    const title = line ? line[0].trim().replace(/^#{1,6}\s+/, '').trim() : '';
    return (title || fallback).slice(0, 120);
  }
  if (PROSE_TXT_EXTS.has(ext)) {
    const line = /[^\r\n]*\S[^\r\n]*/.exec(head);
    const rawLine = line ? line[0].trim() : '';
    return (rawLine || fallback).slice(0, 120);
  }
  return fallback.slice(0, 120);
}

function indexOf(st, entry) {
  const hit = st.indexCache.get(entry.id);
  if (hit && hit.mtime === entry.mtime) return hit;

  // 엑셀·이미지·PDF 등 바이너리 파일은 본문을 읽지 않아 대량 파일에서도 즉시 동작한다.
  if (!entry.inApp) {
    const index = { mtime: entry.mtime, title: titleFrom(entry, null), searchable: '' };
    st.indexCache.set(entry.id, index);
    return index;
  }

  let head = null;
  try {
    head = readHead(path.join(st.root, entry.id), entry.size);
  } catch {
    head = null;
  }
  const ext = path.extname(entry.name).toLowerCase();
  const searchable = head !== null && entry.size <= MAX_INDEX_BYTES && !HTML_EXTS.has(ext) ? head.toLowerCase() : '';
  const index = { mtime: entry.mtime, title: titleFrom(entry, head), searchable };
  st.indexCache.set(entry.id, index);
  return index;
}

/* ---------------------------------------------------------------- 정렬과 필터 */

function dateValueOf(entry, sortBy) {
  return sortBy.startsWith('btime') ? entry.btime : entry.mtime;
}

function compareEntries(a, b, sortBy) {
  const asc = sortBy.endsWith('-asc');
  const da = dateValueOf(a, sortBy);
  const db = dateValueOf(b, sortBy);
  if (da !== db) return asc ? da - db : db - da;
  return b.mtime - a.mtime;
}

function computeDateCutoff(dateFilter) {
  if (!dateFilter || dateFilter === 'all') return 0;
  const now = new Date();
  if (dateFilter === 'today') {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  }
  if (dateFilter === '7d') {
    return Date.now() - 7 * 24 * 60 * 60 * 1000;
  }
  if (dateFilter === '30d') {
    return Date.now() - 30 * 24 * 60 * 60 * 1000;
  }
  return 0;
}

function matchesFolder(dir, filter) {
  if (!filter) return true;
  if (filter === '__root__') return dir === '';
  if (filter.startsWith('__match__:')) {
    const kw = filter.slice('__match__:'.length).trim().toLowerCase();
    if (!kw) return true;
    return dir.toLowerCase().includes(kw);
  }
  return dir === filter || dir.startsWith(`${filter}/`);
}

function buildFolderSummaries(sortedEntries, sortBy) {
  // 상위 중간 폴더(예: 2026년/1분기 → '2026년'과 '2026년/1분기')도 모두 집계해 어느 깊이로든 폴더 검색·선택이 되게 한다.
  const folderMap = new Map();
  let rootDirectCount = 0;

  for (const entry of sortedEntries) {
    const dVal = dateValueOf(entry, sortBy);
    if (entry.dir === '') {
      rootDirectCount += 1;
      const prev = folderMap.get('');
      if (prev) prev.count += 1;
      else folderMap.set('', { dir: '', count: 1, dateVal: dVal });
      continue;
    }

    const parts = entry.dir.split('/');
    let acc = '';
    for (let i = 0; i < parts.length; i += 1) {
      acc = i === 0 ? parts[0] : `${acc}/${parts[i]}`;
      const prev = folderMap.get(acc);
      if (prev) prev.count += 1;
      else folderMap.set(acc, { dir: acc, count: 1, dateVal: dVal });
    }
  }

  return {
    folders: [...folderMap.values()],
    totalFiles: sortedEntries.length,
    rootDirectCount,
  };
}

/* ---------------------------------------------------------------- 상태 변경 API */

function tabsSummary() {
  return orderedIds
    .map((id) => {
      const st = states.get(id);
      return st ? { id: st.id, name: st.name, path: st.root } : null;
    })
    .filter(Boolean);
}

function setActiveFolder(folderId) {
  if (folderId && states.has(folderId)) {
    activeFolderId = folderId;
  } else if (!folderId) {
    activeFolderId = orderedIds[0] || '';
  }
  return activeFolderId;
}

function getActiveFolderId() {
  if (activeFolderId && states.has(activeFolderId)) return activeFolderId;
  activeFolderId = orderedIds[0] || '';
  return activeFolderId;
}

function setQuery(folderId, next) {
  const st = getState(folderId);
  if (!st) return;
  st.query = typeof next === 'string' ? next.trim() : '';
}

function setFolderFilter(folderId, next) {
  const st = getState(folderId);
  if (!st) return;
  st.folderFilter = typeof next === 'string' ? next.trim() : '';
}

function setSortBy(folderId, next) {
  const st = getState(folderId);
  if (!st) return;
  if (SORT_MODES.has(next)) st.sortBy = next;
}

function setDateFilter(folderId, next) {
  const st = getState(folderId);
  if (!st) return;
  if (DATE_FILTERS.has(next)) st.dateFilter = next;
}

/* ---------------------------------------------------------------- 목록·문서 내보내기 */

function buildList(requestedFolderId) {
  const tabs = tabsSummary();
  const targetId = requestedFolderId && states.has(requestedFolderId) ? requestedFolderId : getActiveFolderId();
  const st = targetId ? states.get(targetId) : null;

  if (!st) {
    return {
      state: 'unset',
      tabs,
      activeFolderId: '',
      folderName: '',
      root: '',
      items: [],
      folders: [],
      totalFiles: 0,
      folderFilter: '',
      query: '',
      sortBy: 'mtime-desc',
      dateFilter: 'all',
      truncated: false,
      cut: false,
    };
  }

  activeFolderId = st.id;
  rescanIfDirty(st);

  if (!st.root || !fs.existsSync(st.root)) {
    return {
      state: 'missing',
      tabs,
      activeFolderId: st.id,
      folderName: st.name,
      root: st.root,
      items: [],
      folders: [],
      totalFiles: 0,
      folderFilter: '',
      query: st.query,
      sortBy: st.sortBy,
      dateFilter: st.dateFilter,
      truncated: false,
      cut: false,
    };
  }

  // 날짜 조건에 따라 정렬된 사본을 만든다.
  const sorted = st.entries.slice().sort((a, b) => compareEntries(a, b, st.sortBy));
  const cutoff = computeDateCutoff(st.dateFilter);
  const dateFiltered = cutoff > 0 ? sorted.filter((e) => dateValueOf(e, st.sortBy) >= cutoff) : sorted;

  const { folders, totalFiles } = buildFolderSummaries(dateFiltered, st.sortBy);

  if (st.folderFilter && !st.entries.some((e) => matchesFolder(e.dir, st.folderFilter))) {
    st.folderFilter = '';
  }

  const needle = st.query.toLowerCase();
  const items = [];
  let cut = false;

  for (const entry of dateFiltered) {
    if (!matchesFolder(entry.dir, st.folderFilter)) continue;
    const index = indexOf(st, entry);
    if (
      needle &&
      !index.title.toLowerCase().includes(needle) &&
      !entry.name.toLowerCase().includes(needle) &&
      !entry.id.toLowerCase().includes(needle) &&
      !index.searchable.includes(needle)
    ) {
      continue;
    }
    if (items.length >= MAX_LIST) {
      cut = true;
      break;
    }
    items.push({
      id: entry.id,
      name: entry.name,
      title: index.title,
      dir: entry.dir,
      ext: entry.ext,
      inApp: entry.inApp,
      mtime: entry.mtime,
      btime: entry.btime,
      size: entry.size,
    });
  }

  return {
    state: 'ok',
    tabs,
    activeFolderId: st.id,
    folderName: st.name,
    root: st.root,
    items,
    folders,
    totalFiles,
    folderFilter: st.folderFilter,
    query: st.query,
    sortBy: st.sortBy,
    dateFilter: st.dateFilter,
    truncated: st.truncated,
    cut,
  };
}

// 왼쪽 보기 창에 실을 내용. 인앱 지원 문서(.txt·.md·.html)는 본문을 읽고,
// 그 밖의 확장자(엑셀·이미지·PDF 등)는 kind: 'external' 메타데이터만 돌려준다.
function readDoc(folderId, relId) {
  const absPath = resolveDoc(folderId, relId);
  if (!absPath) return { ok: false, reason: 'missing' };

  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, reason: 'missing' };
    return { ok: false, reason: 'read-failed', mtime: 0 };
  }

  const name = path.basename(absPath);
  const rawExt = path.extname(name);
  const ext = rawExt ? rawExt.slice(1).toLowerCase() : '';
  const dir = toId(path.dirname(relId)) === '.' ? '' : toId(path.dirname(relId));
  const mtime = stat.mtimeMs;
  const btime = stat.birthtimeMs && stat.birthtimeMs > 0 ? stat.birthtimeMs : mtime;
  const inApp = isInAppFile(name);

  if (!inApp) {
    return {
      ok: true,
      folderId,
      id: relId,
      path: absPath,
      name,
      dir,
      ext,
      kind: 'external',
      inApp: false,
      isHtml: false,
      title: (fileStem(name) || name).slice(0, 120),
      size: stat.size,
      mtime,
      btime,
    };
  }

  if (stat.size > MAX_VIEW_BYTES) {
    return {
      ok: false,
      reason: 'too-large',
      folderId,
      id: relId,
      path: absPath,
      name,
      dir,
      ext,
      size: stat.size,
      mtime,
      btime,
    };
  }

  let content;
  try {
    const buf = fs.readFileSync(absPath);
    const checkLen = Math.min(buf.length, 4096);
    for (let i = 0; i < checkLen; i += 1) {
      if (buf[i] === 0) {
        return {
          ok: true,
          folderId,
          id: relId,
          path: absPath,
          name,
          dir,
          ext,
          kind: 'external',
          inApp: false,
          isHtml: false,
          title: (fileStem(name) || name).slice(0, 120),
          size: stat.size,
          mtime,
          btime,
        };
      }
    }
    content = decodeTextBuffer(buf, buf.length, false);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, reason: 'missing' };
    console.warn(`문서를 읽지 못했습니다 (${relId}):`, err && err.message);
    return { ok: false, reason: 'read-failed', mtime };
  }

  const lowerExt = rawExt.toLowerCase();
  const kind = HTML_EXTS.has(lowerExt) ? 'html' : MD_EXTS.has(lowerExt) ? 'md' : 'txt';
  const isCodeTxt = kind === 'txt' && !PROSE_TXT_EXTS.has(lowerExt);
  return {
    ok: true,
    folderId,
    id: relId,
    path: absPath,
    name,
    dir,
    ext,
    kind,
    inApp: true,
    isHtml: kind === 'html',
    isCodeTxt,
    title: titleFrom({ name, inApp: true }, content.slice(0, MAX_INDEX_BYTES)),
    content,
    size: stat.size,
    mtime,
    btime,
  };
}

function docMtime(folderId, relId) {
  const absPath = resolveDoc(folderId, relId);
  if (!absPath) return 0;
  try {
    return fs.statSync(absPath).mtimeMs;
  } catch {
    return 0;
  }
}

function inspectDir(rawPath) {
  const normalized = normalizeDocsDir(rawPath);
  if (!normalized) return { exists: false, count: 0, normalized: '', defaultName: '', truncated: false };
  try {
    if (!fs.statSync(normalized).isDirectory()) {
      return { exists: false, count: 0, normalized, defaultName: defaultFolderName(normalized), truncated: false };
    }
  } catch {
    return { exists: false, count: 0, normalized, defaultName: defaultFolderName(normalized), truncated: false };
  }
  const { found, hitLimit } = walk(normalized, { timeLimitMs: 1200 });
  return {
    exists: true,
    count: found.length,
    normalized,
    defaultName: defaultFolderName(normalized),
    truncated: hitLimit,
  };
}

/* ---------------------------------------------------------------- 폴더 감시 */

function stopWatcherFor(st) {
  if (!st) return;
  clearTimeout(st.watchTimer);
  st.watchTimer = null;
  if (st.watcher) {
    try {
      st.watcher.close();
    } catch {
      /* 이미 닫힌 감시 */
    }
    st.watcher = null;
  }
}

function startWatcherFor(st) {
  stopWatcherFor(st);
  if (!st || !st.root || !fs.existsSync(st.root)) return;
  try {
    st.watcher = fs.watch(st.root, { recursive: true }, (_event, filename) => {
      if (filename && shouldIgnoreWatchPath(String(filename))) return;
      st.dirty = true;
      clearTimeout(st.watchTimer);
      st.watchTimer = setTimeout(() => onChange(st.id), 400);
    });
    st.watcher.on('error', (err) => {
      console.warn(`추적 폴더 감시가 끊겼습니다 (${st.name}):`, err && err.message);
      stopWatcherFor(st);
      st.dirty = true;
      onChange(st.id);
    });
  } catch (err) {
    console.warn(`추적 폴더를 감시하지 못했습니다 (${st.name}):`, err.message);
    st.watcher = null;
  }
}

function stopWatching() {
  for (const st of states.values()) {
    stopWatcherFor(st);
  }
}

// 설정에서 넘어온 추적 폴더 배열([{ id, name, path }])과 메모리 상태를 맞춘다.
// 경로가 그대로인 폴더는 캐시와 검색·정렬 상태를 그대로 유지한다.
function setFolders(folderList = []) {
  const incoming = Array.isArray(folderList) ? folderList : [];
  const nextIds = [];
  const keepSet = new Set();

  for (const raw of incoming) {
    if (!raw || typeof raw !== 'object') continue;
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
    const normPath = normalizeDocsDir(raw.path);
    if (!id || !normPath || keepSet.has(id)) continue;

    const name = (typeof raw.name === 'string' && raw.name.trim()) || defaultFolderName(normPath);
    keepSet.add(id);
    nextIds.push(id);

    const existing = states.get(id);
    if (existing && existing.root.toLowerCase() === normPath.toLowerCase()) {
      existing.name = name;
      existing.root = normPath;
      if (!existing.watcher) startWatcherFor(existing);
    } else {
      if (existing) stopWatcherFor(existing);
      const created = {
        id,
        name,
        root: normPath,
        query: '',
        folderFilter: '',
        sortBy: 'mtime-desc',
        dateFilter: 'all',
        entries: [],
        truncated: false,
        dirty: true,
        indexCache: new Map(),
        watcher: null,
        watchTimer: null,
      };
      states.set(id, created);
      startWatcherFor(created);
    }
  }

  for (const [id, st] of states.entries()) {
    if (!keepSet.has(id)) {
      stopWatcherFor(st);
      states.delete(id);
    }
  }

  orderedIds = nextIds;
  if (!activeFolderId || !states.has(activeFolderId)) {
    activeFolderId = orderedIds[0] || '';
  }
}

function getFolderRoot(folderId) {
  const st = getState(folderId);
  return st ? st.root : '';
}

function invalidate(folderId) {
  if (folderId) {
    const st = states.get(folderId);
    if (!st) return;
    st.dirty = true;
    if (!st.watcher) startWatcherFor(st);
    return;
  }
  for (const st of states.values()) {
    st.dirty = true;
    if (!st.watcher) startWatcherFor(st);
  }
}

function setChangeHandler(handler) {
  onChange = typeof handler === 'function' ? handler : () => {};
}

module.exports = {
  normalizeDocsDir,
  defaultFolderName,
  isInAppFile,
  setFolders,
  tabsSummary,
  setActiveFolder,
  getActiveFolderId,
  getFolderRoot,
  setQuery,
  setFolderFilter,
  setSortBy,
  setDateFilter,
  buildList,
  readDoc,
  docMtime,
  resolveDoc,
  resolveDocImage,
  inspectDir,
  invalidate,
  setChangeHandler,
  stopWatching,
};
