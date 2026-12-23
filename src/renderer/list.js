// 편집 창 오른쪽에 늘 붙어 있는 메모 · 다중 추적 폴더 목록 패널.
//
// [메모] 탭 옆에 원하는 폴더들을 탭으로 자유롭게 추가해 최근 파일·문서를 추적한다.
// 기본은 폴더 구분 없는 평면 최신순 목록이며, 하위 폴더 검색(자동완성)·폴더별 묶음·날짜 정렬/기간 필터를 지원한다.

import { prettyAccelerator } from './keycapture.js';

const NOTES_TEXT = {
  placeholder: '제목과 내용에서 찾기',
  foot: '클릭 열기 · Delete 삭제 · 우클릭 메뉴',
};

const FOLDER_TEXT = {
  placeholder: '전체/현재 폴더에서 파일명·경로·내용 찾기',
  foot: '클릭·Enter 열기 · ↑↓ 선택 · 탭 우클릭 관리',
};

// 긴 하위 경로에서 정작 중요한 맨 끝 폴더명이 잘리지 않도록 앞쪽 상위 경로를 줄인다.
export function formatTailPath(rawPath, maxLen = 28) {
  if (!rawPath || rawPath.length <= maxLen) return rawPath || '';
  const parts = rawPath.split('/');
  if (parts.length <= 1) return rawPath;
  let tail = parts[parts.length - 1];
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    const candidate = `${parts[i]}/${tail}`;
    if (candidate.length + 2 > maxLen) break;
    tail = candidate;
  }
  return `…/${tail}`;
}

function describeFolderFilter(filter) {
  if (!filter) return '';
  if (filter === '__root__') return '(최상위 폴더)';
  if (filter.startsWith('__match__:')) {
    return `'${filter.slice('__match__:'.length)}' 포함 폴더`;
  }
  return formatTailPath(filter, 24);
}

export function createNotePanel({
  onNotice = () => {},
  onOpenFolderDoc = () => {},
  onTabChange = () => {},
} = {}) {
  const panelEl = document.getElementById('side-list');
  const tabsEl = document.getElementById('side-tabs');
  const addTabBtn = document.getElementById('side-tab-add');
  const searchEl = document.getElementById('search');
  const toolsEl = document.getElementById('folder-list-tools');
  const comboEl = document.getElementById('subfolder-combo');
  const subfolderInput = document.getElementById('subfolder-input');
  const subfolderClearBtn = document.getElementById('subfolder-clear');
  const subfolderDropdownEl = document.getElementById('subfolder-dropdown');
  const groupToggleBtn = document.getElementById('folder-group-toggle');
  const sortSelectEl = document.getElementById('folder-sort');
  const dateFilterEl = document.getElementById('folder-date-filter');
  const refreshBtn = document.getElementById('folder-refresh-btn');
  const bodyEl = document.getElementById('body');
  const footEl = document.getElementById('side-foot');

  let data = { favorites: [], others: [], query: '' };
  let visible = [];
  let selectedId = null;
  let currentId = null;
  let menuEl = null;

  // activeTab은 'notes' 또는 추적 폴더 탭 id('tf-...')
  let activeTab = 'notes';
  let notesSearchQuery = '';
  let renamingTabId = null;

  let folderData = {
    state: 'unset',
    tabs: [],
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
  let folderVisible = [];
  // 폴더 탭별 클라이언트 표시 상태(선택 항목, 폴더별 묶음 여부, 접힌 하위 폴더)
  const folderUiMap = new Map();
  let previewTimer = null;

  // 하위 폴더 검색 드롭다운 상태
  let dropdownOpen = false;
  let dropdownOptions = [];
  let dropdownFocusIdx = 0;

  function uiStateOf(folderId) {
    if (!folderId) return { selectedId: null, groupByFolder: false, collapsed: new Set(), searchText: '' };
    let st = folderUiMap.get(folderId);
    if (!st) {
      st = { selectedId: null, groupByFolder: false, collapsed: new Set(), searchText: '' };
      folderUiMap.set(folderId, st);
    }
    return st;
  }

  function isFolderMode() {
    return activeTab !== 'notes';
  }

  /* ------------------------------------------------------------ 탭 바 그리기와 관리 */

  tabsEl.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        tabsEl.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false }
  );

  function paintTabs() {
    for (const child of [...tabsEl.children]) {
      if (child !== addTabBtn) child.remove();
    }

    const notesBtn = document.createElement('button');
    notesBtn.type = 'button';
    notesBtn.className = 'side-tab' + (activeTab === 'notes' ? ' on' : '');
    notesBtn.dataset.tab = 'notes';
    notesBtn.setAttribute('role', 'tab');
    notesBtn.setAttribute('aria-selected', activeTab === 'notes' ? 'true' : 'false');
    notesBtn.textContent = '메모';
    notesBtn.addEventListener('click', () => switchTab('notes'));
    tabsEl.insertBefore(notesBtn, addTabBtn);

    for (const tab of folderData.tabs || []) {
      if (renamingTabId === tab.id) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'tab-rename-input';
        input.value = tab.name;
        input.maxLength = 40;
        let finished = false;
        const commit = async (save) => {
          if (finished) return;
          finished = true;
          const nextName = input.value.trim();
          renamingTabId = null;
          if (save && nextName && nextName !== tab.name) {
            await api.folders.renameTab(tab.id, nextName);
            onNotice('탭 이름을 변경했습니다 ✓');
          } else {
            paintTabs();
          }
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            commit(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            commit(false);
          }
        });
        input.addEventListener('blur', () => commit(true));
        tabsEl.insertBefore(input, addTabBtn);
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
        continue;
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      const on = activeTab === tab.id;
      btn.className = 'side-tab folder-tab' + (on ? ' on' : '');
      btn.dataset.tab = tab.id;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.textContent = tab.name;
      btn.title = `${tab.name}\n${tab.path}\n(우클릭하여 탭 이름 변경·폴더 열기·제거)`;
      btn.addEventListener('click', () => switchTab(tab.id));
      btn.addEventListener('dblclick', (e) => {
        e.preventDefault();
        renamingTabId = tab.id;
        paintTabs();
      });
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        openFolderTabMenu(tab, e.clientX, e.clientY);
      });
      tabsEl.insertBefore(btn, addTabBtn);
    }
  }

  addTabBtn.addEventListener('click', async () => {
    const res = await api.folders.addTab();
    if (!res || res.canceled) return;
    if (!res.ok) {
      if (res.reason) onNotice(`폴더 추가 실패: ${res.reason}`);
      return;
    }
    if (res.folder && res.folder.id) {
      switchTab(res.folder.id);
      onNotice(
        res.existed
          ? `이미 등록된 폴더 탭입니다: ${res.folder.name}`
          : `폴더 탭을 추가했습니다: ${res.folder.name}`
      );
    }
  });

  function openFolderTabMenu(tab, x, y) {
    showMenu(x, y, (add, separator) => {
      add('탭 이름 바꾸기', () => {
        renamingTabId = tab.id;
        paintTabs();
      });
      add('탐색기에서 폴더 열기', () => api.folders.openRoot(tab.id));
      add('목록 새로고침', () => api.folders.refresh(tab.id));
      separator();
      add('추적 폴더 설정…', () => api.editor.openSettings());
      add(
        '탭 제거',
        async () => {
          const wasActive = activeTab === tab.id;
          const res = await api.folders.removeTab(tab.id);
          if (res && res.ok) {
            folderUiMap.delete(tab.id);
            if (wasActive) {
              const nextTab = res.remaining && res.remaining.length > 0 ? res.remaining[0].id : 'notes';
              switchTab(nextTab, { force: true });
            }
            onNotice(`'${tab.name}' 탭을 제거했습니다 (원본 파일은 유지됨)`);
          }
        },
        'danger'
      );
    });
  }

  /* ------------------------------------------------------------ 하위 폴더 검색 콤보박스 */

  function syncSubfolderInputDisplay() {
    if (dropdownOpen) return;
    const filter = folderData.folderFilter || '';
    const total = folderData.totalFiles || 0;
    const folderCount = (folderData.folders || []).length;
    if (filter) {
      subfolderInput.value = describeFolderFilter(filter);
      subfolderInput.title = filter === '__root__' ? '(최상위 폴더)' : filter.replace(/^__match__:/, '');
      subfolderInput.classList.add('filtered');
      subfolderClearBtn.hidden = false;
    } else {
      subfolderInput.value = '';
      subfolderInput.title = '클릭하거나 폴더명을 입력해 원하는 하위 폴더만 골라 봅니다';
      subfolderInput.placeholder =
        folderCount > 1 ? `전체 폴더 (${total}) · 폴더 검색` : `전체 폴더 (${total})`;
      subfolderInput.classList.remove('filtered');
      subfolderClearBtn.hidden = true;
    }
  }

  function applySubfolderFilter(nextFilter) {
    closeDropdown(false);
    if (!isFolderMode()) return;
    api.folders.setFolder(activeTab, nextFilter);
  }

  function buildDropdownOptions(rawQuery) {
    const q = (rawQuery || '').trim().toLowerCase();
    const folders = folderData.folders || [];
    const opts = [];

    if (!q) {
      opts.push({
        value: '',
        label: '전체 폴더',
        title: '하위 폴더 구분 없이 전체 파일 보기',
        count: folderData.totalFiles || 0,
      });
      for (const f of folders) {
        const isRoot = f.dir === '';
        opts.push({
          value: isRoot ? '__root__' : f.dir,
          label: isRoot ? '(최상위 폴더)' : formatTailPath(f.dir, 30),
          title: f.dir || '(최상위 폴더)',
          count: f.count,
        });
      }
      return opts;
    }

    const matched = folders.filter((f) => {
      const target = f.dir === '' ? '(최상위 폴더)' : f.dir.toLowerCase();
      return target.includes(q);
    });

    if (matched.length > 1) {
      opts.push({
        value: `__match__:${rawQuery.trim()}`,
        label: `'${rawQuery.trim()}' 포함 폴더 모두 보기`,
        title: `하위 경로에 '${rawQuery.trim()}'이(가) 들어간 모든 파일`,
        count: null,
      });
    }

    for (const f of matched) {
      const isRoot = f.dir === '';
      opts.push({
        value: isRoot ? '__root__' : f.dir,
        label: isRoot ? '(최상위 폴더)' : formatTailPath(f.dir, 30),
        title: f.dir || '(최상위 폴더)',
        count: f.count,
      });
    }
    return opts;
  }

  function renderDropdown() {
    dropdownOptions = buildDropdownOptions(subfolderInput.value);
    dropdownFocusIdx = Math.min(Math.max(dropdownFocusIdx, 0), Math.max(dropdownOptions.length - 1, 0));
    subfolderDropdownEl.textContent = '';

    if (dropdownOptions.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'subfolder-empty';
      empty.textContent = '일치하는 하위 폴더가 없습니다.';
      subfolderDropdownEl.appendChild(empty);
      return;
    }

    dropdownOptions.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'subfolder-opt' +
        (idx === dropdownFocusIdx ? ' focused' : '') +
        (opt.value === (folderData.folderFilter || '') ? ' selected' : '');
      btn.title = opt.title;

      const nameSpan = document.createElement('span');
      nameSpan.className = 'subfolder-opt-name';
      nameSpan.textContent = opt.label;
      btn.appendChild(nameSpan);

      if (opt.count !== null && opt.count !== undefined) {
        const countSpan = document.createElement('span');
        countSpan.className = 'subfolder-opt-count';
        countSpan.textContent = String(opt.count);
        btn.appendChild(countSpan);
      }

      btn.addEventListener('mousedown', (e) => {
        // blur보다 먼저 선택을 확정한다.
        e.preventDefault();
        applySubfolderFilter(opt.value);
      });
      subfolderDropdownEl.appendChild(btn);
    });

    const focusedEl = subfolderDropdownEl.querySelector('.subfolder-opt.focused');
    if (focusedEl) focusedEl.scrollIntoView({ block: 'nearest' });
  }

  function openDropdown() {
    if (!isFolderMode() || folderData.state !== 'ok') return;
    if (!dropdownOpen) {
      dropdownOpen = true;
      subfolderInput.value = '';
      subfolderInput.placeholder = '하위 폴더명 입력…';
      subfolderClearBtn.hidden = true;
      dropdownFocusIdx = 0;
    }
    subfolderDropdownEl.hidden = false;
    renderDropdown();
  }

  function closeDropdown(restoreBlur = false) {
    if (!dropdownOpen) return false;
    dropdownOpen = false;
    subfolderDropdownEl.hidden = true;
    subfolderDropdownEl.textContent = '';
    syncSubfolderInputDisplay();
    if (restoreBlur && document.activeElement === subfolderInput) {
      subfolderInput.blur();
    }
    return true;
  }

  subfolderInput.addEventListener('focus', () => openDropdown());
  subfolderInput.addEventListener('click', () => openDropdown());
  subfolderInput.addEventListener('input', () => {
    if (!dropdownOpen) openDropdown();
    dropdownFocusIdx = 0;
    renderDropdown();
  });
  subfolderInput.addEventListener('keydown', (e) => {
    if (!dropdownOpen) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (dropdownOptions.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      dropdownFocusIdx = (dropdownFocusIdx + step + dropdownOptions.length) % dropdownOptions.length;
      renderDropdown();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (dropdownOptions[dropdownFocusIdx]) {
        applySubfolderFilter(dropdownOptions[dropdownFocusIdx].value);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeDropdown(true);
    }
  });

  subfolderClearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!isFolderMode()) return;
    api.folders.setFolder(activeTab, '');
  });

  /* ------------------------------------------------------------ 날짜 정렬·기간·묶음 도구 바 */

  sortSelectEl.addEventListener('change', () => {
    if (!isFolderMode()) return;
    api.folders.setSort(activeTab, sortSelectEl.value);
  });

  dateFilterEl.addEventListener('change', () => {
    if (!isFolderMode()) return;
    api.folders.setDateFilter(activeTab, dateFilterEl.value);
  });

  groupToggleBtn.addEventListener('click', () => {
    if (!isFolderMode()) return;
    const st = uiStateOf(activeTab);
    st.groupByFolder = !st.groupByFolder;
    renderFolderDocs();
  });

  refreshBtn.addEventListener('click', () => {
    if (!isFolderMode()) return;
    api.folders.refresh(activeTab);
  });

  function paintFolderTools() {
    const showTools = isFolderMode() && folderData.state === 'ok';
    toolsEl.hidden = !showTools;
    if (!showTools) {
      closeDropdown(false);
      return;
    }
    const st = uiStateOf(activeTab);
    sortSelectEl.value = folderData.sortBy || 'mtime-desc';
    dateFilterEl.value = folderData.dateFilter || 'all';
    groupToggleBtn.classList.toggle('on', st.groupByFolder);
    syncSubfolderInputDisplay();
    if (dropdownOpen) renderDropdown();
  }

  /* ------------------------------------------------------------ 메모 목록 그리기 */

  function formatTime(ms) {
    const d = new Date(ms);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString('ko-KR', { year: '2-digit', month: '2-digit', day: '2-digit' });
  }

  function formatBytesShort(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n}B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
    return `${(n / (1024 * 1024)).toFixed(1)}MB`;
  }

  function buildNoteRow(note) {
    const row = document.createElement('div');
    row.className = 'row';
    row.tabIndex = 0;
    if (note.id === selectedId) row.classList.add('selected');
    if (note.id === currentId) row.classList.add('current');
    row.dataset.id = note.id;

    const star = document.createElement('button');
    star.type = 'button';
    star.className = 'star' + (note.favorite ? ' on' : '');
    star.textContent = note.favorite ? '★' : '☆';
    star.title = note.favorite ? '즐겨찾기 해제' : '즐겨찾기';
    star.addEventListener('click', (e) => {
      e.stopPropagation();
      api.list.toggleFavorite(note.id);
    });

    const main = document.createElement('div');
    main.className = 'main';

    const title = document.createElement('div');
    title.className = 'title' + (note.title ? '' : ' empty-title');
    title.textContent = note.title || '(빈 메모)';

    const meta = document.createElement('div');
    meta.className = 'meta';
    const time = document.createElement('span');
    time.textContent = formatTime(note.mtime);
    meta.appendChild(time);
    if (note.shortcut) {
      const key = document.createElement('span');
      key.className = 'key';
      key.textContent = prettyAccelerator(note.shortcut);
      meta.appendChild(key);
    }
    if (note.viewOnly) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = '미리보기';
      meta.appendChild(tag);
    }
    if (note.aiCount > 0) {
      const aiTag = document.createElement('span');
      aiTag.className = 'ai-tag';
      aiTag.textContent = `💬 ${note.aiCount}`;
      aiTag.title = `저장된 AI 대화 메시지 ${note.aiCount}개`;
      meta.appendChild(aiTag);
    }

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.textContent = '×';
    remove.title = '이 메모 삭제';
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      removeNote(note.id);
    });

    main.append(title, meta);
    row.append(star, main, remove);

    row.addEventListener('click', () => openNote(note.id));
    row.addEventListener('keydown', onNoteRowKey);
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      selectNote(note.id);
      openNoteMenu(note, e.clientX, e.clientY);
    });

    return row;
  }

  function groupLabel(text) {
    const el = document.createElement('div');
    el.className = 'group-label';
    el.textContent = text;
    return el;
  }

  function onNoteRowKey(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedId) openNote(selectedId);
      return;
    }
    if (e.key === 'Delete') {
      e.preventDefault();
      if (selectedId) removeNote(selectedId);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(e.key === 'ArrowDown' ? 1 : -1, true);
    }
  }

  function render() {
    paintTabs();
    if (isFolderMode()) {
      renderFolderDocs();
      return;
    }
    toolsEl.hidden = true;
    closeDropdown(false);
    closeMenu();

    const activeEl = document.activeElement;
    const keepFocus = Boolean(activeEl) && bodyEl.contains(activeEl) && activeEl.classList.contains('row');
    const { favorites, others, query } = data;
    visible = [...favorites, ...others];

    const searching = activeEl === searchEl && query !== '';
    if (searching) {
      if (!visible.some((n) => n.id === selectedId)) {
        selectedId = visible.length > 0 ? visible[0].id : null;
      }
    } else if (selectedId !== null && selectedId !== currentId && !visible.some((n) => n.id === selectedId)) {
      selectedId = null;
    }

    bodyEl.textContent = '';
    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = query ? '찾는 메모가 없습니다.' : '아직 메모가 없습니다.';
      bodyEl.appendChild(empty);
      return;
    }

    if (favorites.length > 0) {
      bodyEl.appendChild(groupLabel('즐겨찾기'));
      favorites.forEach((note) => bodyEl.appendChild(buildNoteRow(note)));
    }
    if (others.length > 0) {
      bodyEl.appendChild(groupLabel(favorites.length > 0 ? '나머지' : '전체'));
      others.forEach((note) => bodyEl.appendChild(buildNoteRow(note)));
    }

    if (keepFocus) {
      const row = bodyEl.querySelector('.row.selected');
      if (row) row.focus();
    }
  }

  /* ------------------------------------------------------------ 추적 폴더 목록 그리기 */

  function extBadgeText(ext) {
    if (!ext) return 'file';
    if (ext === 'htm') return 'html';
    if (ext === 'markdown') return 'md';
    return ext.slice(0, 5);
  }

  function buildFolderRow(item, { hideDir = false } = {}) {
    const st = uiStateOf(activeTab);
    const row = document.createElement('div');
    row.className = 'row folder-doc-row';
    row.tabIndex = 0;
    if (item.id === st.selectedId) row.classList.add('selected');
    row.dataset.id = item.id;

    const actionHint = item.inApp
      ? '클릭하여 메모장에서 보기'
      : '클릭하여 열기 (기본 프로그램 미지정 형식은 왼쪽에서 선택 열기)';
    row.title = `${item.id}\n크기: ${formatBytesShort(item.size)} · ${actionHint}`;

    const kind = document.createElement('span');
    kind.className = 'doc-kind' + (item.inApp ? ' in-app' : ' external');
    kind.textContent = extBadgeText(item.ext);

    const main = document.createElement('div');
    main.className = 'main';

    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = item.title;

    const meta = document.createElement('div');
    meta.className = 'meta';

    const useBtime = (folderData.sortBy || '').startsWith('btime');
    const time = document.createElement('span');
    time.className = 'doc-time';
    time.textContent = (useBtime ? '생성 ' : '') + formatTime(useBtime ? item.btime : item.mtime);
    meta.appendChild(time);

    const fileName = item.name || item.id.split('/').pop() || '';
    const dotAt = fileName.lastIndexOf('.');
    const stem = dotAt > 0 ? fileName.slice(0, dotAt) : fileName;
    if (fileName && item.title.trim().toLowerCase() !== stem.trim().toLowerCase()) {
      const nameSpan = document.createElement('span');
      nameSpan.className = 'doc-file';
      nameSpan.textContent = fileName;
      nameSpan.title = fileName;
      meta.appendChild(nameSpan);
    }

    if (item.dir && !hideDir) {
      const dir = document.createElement('span');
      dir.className = 'doc-dir';
      dir.textContent = formatTailPath(item.dir, 24);
      dir.title = item.dir;
      meta.appendChild(dir);
    }

    main.append(title, meta);
    row.append(kind, main);

    if (!item.inApp) {
      const extMark = document.createElement('span');
      extMark.className = 'ext-open-mark';
      extMark.textContent = '↗';
      extMark.title = '윈도우 기본 프로그램으로 열기';
      row.appendChild(extMark);
    }

    row.addEventListener('click', () => activateFolderDoc(item.id, false));
    row.addEventListener('keydown', onFolderRowKey);
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      selectFolderDoc(item.id);
      openFolderItemMenu(item, e.clientX, e.clientY);
    });
    return row;
  }

  function buildFolderGroupHead(dir, count, collapsed) {
    const st = uiStateOf(activeTab);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'folder-group-head' + (collapsed ? ' collapsed' : '');
    btn.title = dir || '(최상위 폴더)';

    const arrow = document.createElement('span');
    arrow.className = 'folder-arrow';
    arrow.textContent = collapsed ? '▸' : '▾';

    const name = document.createElement('span');
    name.className = 'folder-name';
    name.textContent = dir === '' ? '(최상위 폴더)' : formatTailPath(dir, 32);

    const badge = document.createElement('span');
    badge.className = 'folder-count';
    badge.textContent = String(count);

    btn.append(arrow, name, badge);
    btn.addEventListener('click', () => {
      if (st.collapsed.has(dir)) st.collapsed.delete(dir);
      else st.collapsed.add(dir);
      renderFolderDocs();
    });
    return btn;
  }

  function folderNotice(text, buttonLabel, onButtonClick) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    const line = document.createElement('div');
    line.textContent = text;
    empty.appendChild(line);
    if (buttonLabel && onButtonClick) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'empty-action';
      button.textContent = buttonLabel;
      button.addEventListener('click', onButtonClick);
      empty.appendChild(button);
    }
    bodyEl.appendChild(empty);
  }

  function renderFolderDocs() {
    closeMenu();
    paintFolderTools();
    const st = uiStateOf(activeTab);
    const activeEl = document.activeElement;
    const keepFocus = Boolean(activeEl) && bodyEl.contains(activeEl) && activeEl.classList.contains('row');
    const { state, root, items, query, folderFilter, dateFilter, truncated } = folderData;

    bodyEl.textContent = '';
    if (state === 'unset') {
      folderVisible = [];
      folderNotice('상단 [+] 버튼을 눌러 추적할 폴더를 탭으로 추가하세요.', '+ 폴더 탭 추가', () => addTabBtn.click());
      return;
    }
    if (state === 'missing') {
      folderVisible = [];
      folderNotice(`추적 폴더를 찾을 수 없습니다.\n${root}`, '폴더 설정 열기', () => api.editor.openSettings());
      return;
    }
    if (items.length === 0) {
      folderVisible = [];
      const hasCond = Boolean(query || folderFilter || (dateFilter && dateFilter !== 'all'));
      folderNotice(
        hasCond ? '검색·필터 조건에 맞는 파일이 없습니다.' : '이 폴더에 표시할 파일이 없습니다.',
        hasCond ? '필터 초기화' : null,
        hasCond
          ? () => {
              if (searchEl.value) {
                searchEl.value = '';
                api.folders.search(activeTab, '');
              }
              if (folderFilter) api.folders.setFolder(activeTab, '');
              if (dateFilter && dateFilter !== 'all') api.folders.setDateFilter(activeTab, 'all');
            }
          : null
      );
      return;
    }

    if (st.groupByFolder) {
      const groups = new Map();
      for (const item of items) {
        let bucket = groups.get(item.dir);
        if (!bucket) {
          bucket = [];
          groups.set(item.dir, bucket);
        }
        bucket.push(item);
      }

      const navigable = [];
      for (const [dir, bucket] of groups.entries()) {
        if (!st.collapsed.has(dir)) {
          for (const item of bucket) navigable.push(item);
        }
      }
      folderVisible = navigable;

      const searching = activeEl === searchEl && query !== '';
      if (searching && !folderVisible.some((d) => d.id === st.selectedId)) {
        st.selectedId = folderVisible.length > 0 ? folderVisible[0].id : null;
      } else if (st.selectedId !== null && !items.some((d) => d.id === st.selectedId)) {
        st.selectedId = null;
      }

      for (const [dir, bucket] of groups.entries()) {
        const collapsed = st.collapsed.has(dir);
        bodyEl.appendChild(buildFolderGroupHead(dir, bucket.length, collapsed));
        if (!collapsed) {
          bucket.forEach((item) => bodyEl.appendChild(buildFolderRow(item, { hideDir: true })));
        }
      }
    } else {
      folderVisible = items;
      const searching = activeEl === searchEl && query !== '';
      if (searching && !folderVisible.some((d) => d.id === st.selectedId)) {
        st.selectedId = folderVisible.length > 0 ? folderVisible[0].id : null;
      } else if (st.selectedId !== null && !folderVisible.some((d) => d.id === st.selectedId)) {
        st.selectedId = null;
      }

      let label = `전체 ${folderVisible.length}개`;
      if (folderFilter) {
        label = `${describeFolderFilter(folderFilter)} · ${folderVisible.length}개`;
      } else if (folderData.cut) {
        label = `표시 ${folderVisible.length}개 (상위 항목)`;
      }
      if (truncated) label = `${folderVisible.length}개 (폴더가 커서 일부만 표시)`;

      bodyEl.appendChild(groupLabel(label));
      folderVisible.forEach((item) =>
        bodyEl.appendChild(
          buildFolderRow(item, {
            hideDir: folderFilter === item.dir || (folderFilter === '__root__' && item.dir === ''),
          })
        )
      );
    }

    if (keepFocus) {
      const row = bodyEl.querySelector('.row.selected');
      if (row) row.focus();
    }
  }

  function selectFolderDoc(id) {
    const st = uiStateOf(activeTab);
    st.selectedId = id;
    for (const row of bodyEl.querySelectorAll('.row')) {
      row.classList.toggle('selected', row.dataset.id === id);
    }
  }

  function activateFolderDoc(id, previewOnly = false) {
    if (!isFolderMode()) return;
    selectFolderDoc(id);
    if (!previewOnly) {
      const row = rowOf(id);
      if (row) row.focus();
    }
    clearTimeout(previewTimer);
    onOpenFolderDoc(activeTab, id, { previewOnly });
  }

  function onFolderRowKey(e) {
    const st = uiStateOf(activeTab);
    if (e.key === 'Enter') {
      e.preventDefault();
      if (st.selectedId) activateFolderDoc(st.selectedId, false);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(e.key === 'ArrowDown' ? 1 : -1, true);
    }
  }

  function openFolderItemMenu(item, x, y) {
    const folderId = activeTab;
    const extLabel =
      item.ext === 'html' || item.ext === 'htm' ? '브라우저로 열기' : '기본 프로그램으로 열기';
    showMenu(x, y, (add, separator) => {
      if (item.inApp) {
        add('메모장에서 보기', () => activateFolderDoc(item.id, false));
        add(extLabel, async () => {
          const res = await api.folders.openExternal(folderId, item.id);
          if (res && res.ok) onNotice(`기본 프로그램으로 열었습니다: ${res.name || item.name}`);
        });
      } else {
        add('기본 프로그램으로 열기', async () => {
          activateFolderDoc(item.id, true);
          const res = await api.folders.openExternal(folderId, item.id);
          if (res && res.ok) onNotice(`기본 프로그램으로 열었습니다: ${res.name || item.name}`);
        });
      }
      separator();
      add('파일 경로 복사', async () => {
        const res = await api.folders.copyPath(folderId, item.id);
        if (res && res.ok) onNotice('파일 경로를 복사했습니다 ✓');
      });
      add('폴더에서 보기', () => api.folders.reveal(folderId, item.id));
    });
  }

  /* ------------------------------------------------------------ 탭 전환 */

  function switchTab(nextTab, { force = false } = {}) {
    if (!nextTab) return;
    if (!force && nextTab === activeTab) return;

    // 떠나기 전 검색어 보관
    if (activeTab === 'notes') {
      notesSearchQuery = searchEl.value;
    } else {
      uiStateOf(activeTab).searchText = searchEl.value;
    }

    closeDropdown(false);
    clearTimeout(previewTimer);
    activeTab = nextTab;

    if (activeTab === 'notes') {
      searchEl.value = notesSearchQuery;
      searchEl.placeholder = NOTES_TEXT.placeholder;
      footEl.textContent = NOTES_TEXT.foot;
      render();
      onTabChange('notes', null);
      return;
    }

    const st = uiStateOf(activeTab);
    searchEl.value = st.searchText || '';
    searchEl.placeholder = FOLDER_TEXT.placeholder;
    footEl.textContent = FOLDER_TEXT.foot;
    api.folders.selectTab(activeTab);
    api.folders.refresh(activeTab);
    render();
    onTabChange(activeTab, st.selectedId);
  }

  /* ------------------------------------------------------------ 공통 행 선택·우클릭 메뉴 */

  function rowOf(id) {
    return bodyEl.querySelector(`.row[data-id="${CSS.escape(id)}"]`);
  }

  function selectNote(id) {
    selectedId = id;
    for (const row of bodyEl.querySelectorAll('.row')) {
      row.classList.toggle('selected', row.dataset.id === id);
    }
  }

  function openNote(id) {
    selectNote(id);
    const row = rowOf(id);
    if (row) row.focus();
    api.list.open(id);
  }

  async function removeNote(id) {
    const removed = await api.list.remove(id);
    if (!removed) return;
    selectNote(null);
  }

  function moveSelection(step, moveFocus) {
    const inFolder = isFolderMode();
    const list = inFolder ? folderVisible : visible;
    const current = inFolder ? uiStateOf(activeTab).selectedId : selectedId;
    if (list.length === 0) return;

    const at = list.findIndex((n) => n.id === current);
    const next = Math.min(Math.max(at + step, 0), list.length - 1);
    const id = list[next].id;
    if (inFolder) selectFolderDoc(id);
    else selectNote(id);

    const row = rowOf(id);
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      if (moveFocus) row.focus();
    }
    // 방향키 이동 시에는 외부 프로그램을 실행하지 않고 내장 뷰어/파일 요약 카드만 갱신한다.
    if (inFolder && id !== current) schedulePreviewOpen(activeTab, id);
  }

  function schedulePreviewOpen(folderId, id) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (activeTab === folderId && uiStateOf(folderId).selectedId === id) {
        onOpenFolderDoc(folderId, id, { previewOnly: true });
      }
    }, 120);
  }

  function closeMenu() {
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
      return true;
    }
    return false;
  }

  function openNoteMenu(note, x, y) {
    showMenu(x, y, (add, separator) => {
      add(note.favorite ? '즐겨찾기 해제' : '즐겨찾기', () => api.list.toggleFavorite(note.id));
      add(note.viewOnly ? '기본(편집)으로 열기' : '열 때 미리보기로 보기', () => api.list.toggleViewOnly(note.id));
      separator();
      add('삭제', () => removeNote(note.id), 'danger');
    });
  }

  function showMenu(x, y, build) {
    closeMenu();
    menuEl = document.createElement('div');
    menuEl.className = 'context-menu';

    const add = (label, handler, className) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      if (className) button.className = className;
      button.addEventListener('click', () => {
        closeMenu();
        handler();
      });
      menuEl.appendChild(button);
    };
    const separator = () => {
      const sep = document.createElement('div');
      sep.className = 'sep';
      menuEl.appendChild(sep);
    };

    build(add, separator);

    menuEl.style.visibility = 'hidden';
    document.body.appendChild(menuEl);
    const rect = menuEl.getBoundingClientRect();
    menuEl.style.left = `${Math.min(x, window.innerWidth - rect.width - 4)}px`;
    menuEl.style.top = `${Math.min(y, window.innerHeight - rect.height - 4)}px`;
    menuEl.style.visibility = 'visible';
  }

  document.addEventListener('mousedown', (e) => {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
    if (dropdownOpen && !comboEl.contains(e.target)) closeDropdown(false);
  });

  /* ------------------------------------------------------------ 검색 입력과 IPC 수신 */

  searchEl.addEventListener('input', () => {
    if (isFolderMode()) {
      uiStateOf(activeTab).searchText = searchEl.value;
      api.folders.search(activeTab, searchEl.value);
    } else {
      notesSearchQuery = searchEl.value;
      api.list.search(searchEl.value);
    }
  });

  searchEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(e.key === 'ArrowDown' ? 1 : -1, false);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (isFolderMode()) {
        const sel = uiStateOf(activeTab).selectedId;
        if (sel) activateFolderDoc(sel, false);
      } else if (selectedId) {
        openNote(selectedId);
      }
    }
  });

  api.list.onData((payload) => {
    data = payload;
    visible = [...data.favorites, ...data.others];
    if (!isFolderMode()) render();
    else paintTabs();
  });

  api.folders.onData((payload) => {
    if (!payload) return;
    folderData = payload;

    // 현재 보고 있던 폴더 탭이 설정 창 등에서 제거되었다면 남은 폴더 탭이나 메모 탭으로 안전하게 돌아간다.
    if (isFolderMode() && !(folderData.tabs || []).some((t) => t.id === activeTab)) {
      const fallbackTab = folderData.tabs && folderData.tabs.length > 0 ? folderData.tabs[0].id : 'notes';
      switchTab(fallbackTab, { force: true });
      return;
    }

    if (isFolderMode() && folderData.activeFolderId && folderData.activeFolderId !== activeTab) {
      // 다른 탭의 늦은 응답이면 탭 목록만 맞추고 본문은 현재 선택 탭 응답을 기다린다.
      paintTabs();
      return;
    }

    if (isFolderMode()) {
      if (document.activeElement !== searchEl && typeof folderData.query === 'string') {
        searchEl.value = folderData.query;
        uiStateOf(activeTab).searchText = folderData.query;
      }
      render();
    } else {
      paintTabs();
    }
  });

  return {
    closeOverlay() {
      if (closeMenu()) return true;
      if (closeDropdown(true)) return true;
      if (renamingTabId !== null) {
        renamingTabId = null;
        paintTabs();
        return true;
      }
      return false;
    },
    cancelPreview: () => clearTimeout(previewTimer),
    containsFocus: () => panelEl.contains(document.activeElement),

    clearSearch() {
      if (searchEl.value === '') return false;
      searchEl.value = '';
      searchEl.dispatchEvent(new Event('input'));
      return true;
    },

    visibleIds: () => visible.map((note) => note.id),
    activeTab: () => activeTab,
    isFolderMode,
    switchTab,

    setCurrent(id) {
      currentId = id;
      selectedId = id;
      if (isFolderMode()) switchTab('notes');
      else render();
    },

    syncNewCurrent(id) {
      if (currentId !== null || !id) return;
      currentId = id;
      selectedId = id;
      render();
    },
  };
}
