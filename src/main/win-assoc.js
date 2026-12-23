// 윈도우에서 특정 파일(확장자)에 사용자가 바로 열 수 있는 기본 프로그램이 지정되어 있는지 판별한다.
//
// 추적 폴더 목록에서 외부 파일을 클릭했을 때, 엑셀·PDF·이미지처럼 기본 프로그램이 정해진 파일은
// 곧바로 열어 주고, .class·.pyc 등 기본 프로그램이 지정되지 않아 매번 윈도우의
// '이 파일을 열 때 사용할 앱을 선택하세요(OpenWith)' 창이 뜨는 파일은 자동 실행을 건너뛰어
// 사용자가 원할 때만 왼쪽 화면의 [기본 프로그램으로 열기] 버튼으로 열 수 있게 한다.

const { execFile } = require('child_process');
const path = require('path');

// 목록 클릭만으로 자동 실행하지 않을 실행·설치 파일 확장자.
// 왼쪽 요약 카드의 [기본 프로그램으로 열기]를 직접 눌렀을 때만 실행된다.
const NEVER_AUTO_EXEC_EXTS = new Set(['.exe', '.com', '.msi', '.msp', '.scr', '.pif', '.cpl', '.vbs', '.vbe', '.jse', '.wsf', '.wsh', '.reg']);

const CACHE_TTL_MS = 30 * 1000;
// ext('.xlsx') -> { hasDefault: boolean, expiresAt: number }
const assocCache = new Map();

function runRegQuery(args) {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) {
        resolve('');
        return;
      }
      resolve(stdout);
    });
  });
}

function parseRegSections(output) {
  const sections = new Map();
  if (!output) return sections;

  let currentKey = '';
  for (const rawLine of output.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^HKEY_/i.test(trimmed)) {
      currentKey = trimmed.toLowerCase();
      if (!sections.has(currentKey)) sections.set(currentKey, []);
      continue;
    }

    if (!currentKey) continue;
    const match = /^(.+?)\s+(REG_[A-Z0-9_]+)\s*(.*)$/i.exec(trimmed);
    if (match) {
      sections.get(currentKey).push({
        name: match[1].trim(),
        type: match[2].trim(),
        value: (match[3] || '').trim(),
      });
    }
  }
  return sections;
}

function findRegValue(entries, targetName) {
  if (!entries) return '';
  const wantDefault = !targetName;
  for (const item of entries) {
    if (wantDefault) {
      if (/^\(default\)|^\(기본값\)$/i.test(item.name)) return item.value;
    } else if (item.name.toLowerCase() === targetName.toLowerCase()) {
      return item.value;
    }
  }
  return '';
}

function isPlaceholderProgId(progId) {
  if (!progId) return true;
  if (/^(unknown|undecided)$/i.test(progId)) return true;
  if (/openwith\.exe/i.test(progId)) return true;
  return false;
}

async function progIdExists(progId) {
  if (isPlaceholderProgId(progId)) return false;
  const out = await runRegQuery(['query', `HKCR\\${progId}`]);
  return Boolean(out);
}

async function computeWindowsDefaultApp(ext) {
  const feRoot = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${ext}`;
  const feFullKey = `hkey_current_user\\software\\microsoft\\windows\\currentversion\\explorer\\fileexts\\${ext}`;

  // 1) HKCU FileExts 하위 전체를 한 번에 조회해 UserChoice(사용자 지정 기본 앱)와 OpenWithProgids를 확인한다.
  const feOut = await runRegQuery(['query', feRoot, '/s']);
  const feSections = parseRegSections(feOut);

  const ucEntries = feSections.get(`${feFullKey}\\userchoice`);
  const ucLatestEntries = feSections.get(`${feFullKey}\\userchoicelatest\\progid`);
  const userChoiceProgId = findRegValue(ucEntries, 'ProgId') || findRegValue(ucLatestEntries, 'ProgId');

  if (userChoiceProgId && (await progIdExists(userChoiceProgId))) {
    return true;
  }

  // 2) UserChoice가 비어 있다면 HKCR\.ext 기본 ProgId와 후보 목록을 확인한다.
  //    후보가 없거나 복수 프로그램이 경합 중이면 윈도우 10/11은 앱 선택(OpenWith) 창을 띄우므로 false로 본다.
  const hkcrExtOut = await runRegQuery(['query', `HKCR\\${ext}`, '/s']);
  const hkcrFullKey = `hkey_classes_root\\${ext}`;
  const hkcrSections = parseRegSections(hkcrExtOut);

  const hkcrRootEntries = hkcrSections.get(hkcrFullKey);
  const hkcrDefault = findRegValue(hkcrRootEntries, '');
  if (!hkcrDefault || !(await progIdExists(hkcrDefault))) {
    return false;
  }

  const candidateLower = new Set([hkcrDefault.toLowerCase()]);
  const owpLists = [
    feSections.get(`${feFullKey}\\openwithprogids`) || [],
    hkcrSections.get(`${hkcrFullKey}\\openwithprogids`) || [],
  ];
  for (const list of owpLists) {
    for (const item of list) {
      if (!item.name || /^\(default\)|^\(기본값\)$/i.test(item.name)) continue;
      const key = item.name.toLowerCase();
      if (candidateLower.has(key)) continue;
      if (await progIdExists(item.name)) {
        candidateLower.add(key);
        if (candidateLower.size > 1) return false;
      }
    }
  }

  const cmdOut = await runRegQuery(['query', `HKCR\\${hkcrDefault}\\shell\\open\\command`]);
  const cmdSections = parseRegSections(cmdOut);
  const cmdEntries = cmdSections.get(`hkey_classes_root\\${hkcrDefault.toLowerCase()}\\shell\\open\\command`);
  const cmd = findRegValue(cmdEntries, '');
  const delegate = findRegValue(cmdEntries, 'DelegateExecute');
  if (!cmd && !delegate) return false;
  if (/openwith\.exe/i.test(cmd) || /^"?%1"?(\s|$)/i.test(cmd)) return false;

  return true;
}

async function hasDefaultExternalApp(absPath) {
  if (process.platform !== 'win32') return true;
  if (!absPath || typeof absPath !== 'string') return false;

  const ext = path.extname(absPath).toLowerCase();
  if (!ext || ext === '.') return false;
  if (NEVER_AUTO_EXEC_EXTS.has(ext)) return false;

  const now = Date.now();
  const cached = assocCache.get(ext);
  if (cached && cached.expiresAt > now) {
    return cached.hasDefault;
  }

  let hasDefault = false;
  try {
    hasDefault = await computeWindowsDefaultApp(ext);
  } catch {
    hasDefault = false;
  }
  assocCache.set(ext, { hasDefault, expiresAt: Date.now() + CACHE_TTL_MS });
  return hasDefault;
}

function invalidateDefaultAppCache(absPath) {
  if (!absPath || typeof absPath !== 'string') {
    assocCache.clear();
    return;
  }
  const ext = path.extname(absPath).toLowerCase();
  if (ext) assocCache.delete(ext);
}

// shell.openPath가 연결 프로그램 없음 오류를 돌려줄 때 윈도우 '열기 방식(앱 선택)' 대화상자를 직접 띄운다.
function openWithDialog(absPath) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !absPath) {
      resolve(false);
      return;
    }
    execFile('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', absPath], { windowsHide: false }, (err) => {
      resolve(!err);
    });
  });
}

module.exports = {
  hasDefaultExternalApp,
  invalidateDefaultAppCache,
  openWithDialog,
};
