// 편집 창 오른쪽에 늘 붙어 있는 메모 목록 패널.
//
// 편집 창과 같은 문서 안에서 돌지만 서로를 직접 부르지는 않는다. 바깥에 내주는 것은
// createNotePanel이 돌려주는 객체뿐이다.

import { prettyAccelerator } from './keycapture.js';

// 탭마다 다른 검색 안내와 바닥 안내. AI 문서는 읽기 전용이라 삭제 안내가 없다.
const TAB_TEXT = {
  notes: { placeholder: '제목과 내용에서 찾기', foot: '클릭 열기 · Delete 삭제 · 우클릭 메뉴' },
  aiDocs: { placeholder: 'AI 문서 제목·경로·내용에서 찾기', foot: '클릭·↑↓ 왼쪽에 보기 · 우클릭 메뉴 · 읽기 전용' },
};

// 내 메모로 복사가 안 됐을 때 알릴 말. 'unsaved'는 메인이 이미 대화상자로 알렸으므로 따로 말하지 않는다.
const COPY_MESSAGE = {
  empty: '빈 문서는 복사하지 않습니다',
  missing: '문서를 찾을 수 없습니다. 목록을 다시 읽습니다',
  'too-large': '너무 큰 문서라 복사하지 않았습니다',
  'read-failed': '문서를 읽지 못했습니다. 잠시 뒤 다시 시도하세요',
  'write-failed': '메모로 저장하지 못했습니다',
};

// onOpenAiDoc: AI 문서를 왼쪽에 띄워 달라는 요청. 편집 창이 보기(ai-view.js)로 잇는다.
export function createNotePanel({ onNotice = () => {}, onOpenAiDoc = (id) => api.aiDocs.open(id) } = {}) {
  const panelEl = document.getElementById('side-list');
  const searchEl = document.getElementById('search');
  const bodyEl = document.getElementById('body');
  const footEl = document.getElementById('side-foot');
  const tabButtons = [...panelEl.querySelectorAll('.side-tab')];

  let data = { favorites: [], others: [], query: '' };
  let visible = [];
  let selectedId = null;
  let currentId = null;
  let menuEl = null;

  // AI 문서 탭. 메모와 id 체계가 달라서(AI 문서 id는 폴더 기준 상대 경로) 선택 상태도 따로 든다.
  let activeTab = 'notes';
  let aiData = { state: 'unset', root: '', items: [], query: '', truncated: false, cut: false };
  let aiVisible = [];
  let aiSelectedId = null;
  // 방향키로 훑을 때 잠깐 모았다가 여는 타이머(scheduleAiOpen). 보기를 닫으면 취소한다(cancelAiOpen).
  let aiOpenTimer = null;
  // 탭을 오가도 각자 치던 검색어가 남아 있게 한다.
  const tabQuery = { notes: '', aiDocs: '' };

  /* ------------------------------------------------------------ 그리기 */

  function formatTime(mtime) {
    const d = new Date(mtime);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString('ko-KR', { year: '2-digit', month: '2-digit', day: '2-digit' });
  }

  function buildRow(note) {
    const row = document.createElement('div');
    row.className = 'row';
    // 행이 포커스를 받아야 Delete 같은 키를 목록 쪽에서 해석할 수 있다.
    row.tabIndex = 0;
    if (note.id === selectedId) row.classList.add('selected');
    // 지금 편집 중인 메모는 따로 표시해 둔다. 목록만 훑다가 제자리를 잃지 않도록.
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

    // 한 번 클릭하면 바로 열린다. 다만 포커스는 목록에 남겨 둔다.
    // 포커스가 본문으로 넘어가면 이어서 누르는 Delete가 글자를 지워 버린다.
    row.addEventListener('click', () => open(note.id));
    row.addEventListener('keydown', onRowKey);
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      select(note.id);
      openMenu(note, e.clientX, e.clientY);
    });

    return row;
  }

  function groupLabel(text) {
    const el = document.createElement('div');
    el.className = 'group-label';
    el.textContent = text;
    return el;
  }

  function onRowKey(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedId) open(selectedId);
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
    if (activeTab === 'aiDocs') {
      renderAiDocs();
      return;
    }
    closeMenu();
    // 목록을 다시 그리면 포커스가 날아간다. 행 위에서 키로 고르던 중이었다면 되돌려 준다.
    // 별이나 삭제 버튼(×)을 눌렀을 때는 행 탐색 중이 아니므로 포커스를 행으로 옮기지 않는다.
    const activeEl = document.activeElement;
    const keepFocus = Boolean(activeEl) && bodyEl.contains(activeEl) && activeEl.classList.contains('row');
    // 검색은 메인이 마쳐서 보내 준다. 여기서는 받은 것을 그대로 그린다.
    const { favorites, others, query } = data;
    visible = [...favorites, ...others];

    // 검색창에서 검색어를 입력하는 중에만 첫 항목을 고른다(바로 Enter로 열 수 있게).
    // 삭제 등으로 선택된 항목이 사라졌을 때는 다른 항목으로 자동 이동하지 않는다.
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
      favorites.forEach((note) => bodyEl.appendChild(buildRow(note)));
    }
    if (others.length > 0) {
      bodyEl.appendChild(groupLabel(favorites.length > 0 ? '나머지' : '전체'));
      others.forEach((note) => bodyEl.appendChild(buildRow(note)));
    }

    if (keepFocus) {
      const row = bodyEl.querySelector('.row.selected');
      if (row) row.focus();
    }
  }

  /* ------------------------------------------------------------ AI 문서 탭 (읽기 전용) */

  function buildAiRow(item) {
    const row = document.createElement('div');
    row.className = 'row ai-doc-row';
    row.tabIndex = 0;
    if (item.id === aiSelectedId) row.classList.add('selected');
    row.dataset.id = item.id;
    row.title = item.id;

    // 메모 행의 별 자리에 문서 종류를 놓는다. 즐겨찾기·삭제는 AI 문서에 없다.
    const kind = document.createElement('span');
    kind.className = 'doc-kind';
    kind.textContent = item.ext === 'htm' ? 'html' : item.ext;

    const main = document.createElement('div');
    main.className = 'main';

    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = item.title;

    const meta = document.createElement('div');
    meta.className = 'meta';
    const time = document.createElement('span');
    time.textContent = formatTime(item.mtime);
    meta.appendChild(time);
    if (item.dir) {
      const dir = document.createElement('span');
      dir.className = 'doc-dir';
      dir.textContent = item.dir;
      meta.appendChild(dir);
    }

    main.append(title, meta);
    row.append(kind, main);

    row.addEventListener('click', () => openAiDoc(item.id));
    row.addEventListener('keydown', onAiRowKey);
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      selectAi(item.id);
      openAiMenu(item, e.clientX, e.clientY);
    });
    return row;
  }

  function aiNotice(text, withSettingsButton) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    const line = document.createElement('div');
    line.textContent = text;
    empty.appendChild(line);
    if (withSettingsButton) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'empty-action';
      button.textContent = 'AI 문서 폴더 지정';
      button.addEventListener('click', () => api.editor.openSettings());
      empty.appendChild(button);
    }
    bodyEl.appendChild(empty);
  }

  function renderAiDocs() {
    closeMenu();
    const activeEl = document.activeElement;
    const keepFocus = Boolean(activeEl) && bodyEl.contains(activeEl) && activeEl.classList.contains('row');
    const { state, root, items, query, truncated } = aiData;
    aiVisible = items;

    const searching = activeEl === searchEl && query !== '';
    if (searching && !aiVisible.some((d) => d.id === aiSelectedId)) {
      aiSelectedId = aiVisible.length > 0 ? aiVisible[0].id : null;
    } else if (aiSelectedId !== null && !aiVisible.some((d) => d.id === aiSelectedId)) {
      aiSelectedId = null;
    }

    bodyEl.textContent = '';
    if (state === 'unset') {
      aiNotice('AI가 만든 문서를 모아 볼 폴더를 지정하세요. 하위 폴더까지 모두 보여 줍니다.', true);
      return;
    }
    if (state === 'missing') {
      aiNotice(`AI 문서 폴더를 찾을 수 없습니다.\n${root}`, true);
      return;
    }
    if (aiVisible.length === 0) {
      aiNotice(query ? '찾는 문서가 없습니다.' : 'AI 문서 폴더에 문서(txt·md·html)가 없습니다.', false);
      return;
    }

    let label = `전체 ${aiVisible.length}개`;
    if (aiData.cut) label = `최근 ${aiVisible.length}개`;
    if (truncated) label = `${aiVisible.length}개 (폴더가 커서 일부만 표시)`;
    bodyEl.appendChild(groupLabel(label));
    aiVisible.forEach((item) => bodyEl.appendChild(buildAiRow(item)));

    if (keepFocus) {
      const row = bodyEl.querySelector('.row.selected');
      if (row) row.focus();
    }
  }

  function selectAi(id) {
    aiSelectedId = id;
    for (const row of bodyEl.querySelectorAll('.row')) {
      row.classList.toggle('selected', row.dataset.id === id);
    }
  }

  function openAiDoc(id) {
    selectAi(id);
    const row = rowOf(id);
    if (row) row.focus();
    clearTimeout(aiOpenTimer);
    onOpenAiDoc(id);
  }

  async function copyAiDoc(id) {
    let result;
    try {
      result = await api.aiDocs.copyToNote(id);
    } catch {
      onNotice('내 메모로 복사하지 못했습니다');
      return;
    }
    if (result && result.ok) {
      onNotice('내 메모로 복사했습니다 ✓');
      return;
    }
    const reason = result && result.reason;
    if (reason === 'missing') api.aiDocs.refresh();
    if (COPY_MESSAGE[reason]) onNotice(COPY_MESSAGE[reason]);
  }

  function onAiRowKey(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (aiSelectedId) openAiDoc(aiSelectedId);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(e.key === 'ArrowDown' ? 1 : -1, true);
    }
  }

  function openAiMenu(item, x, y) {
    showMenu(x, y, (add, separator) => {
      add('보기', () => openAiDoc(item.id));
      add('내 메모로 복사', () => copyAiDoc(item.id));
      separator();
      add('폴더에서 보기', () => api.aiDocs.reveal(item.id));
    });
  }

  function switchTab(tab) {
    if (tab === activeTab || !TAB_TEXT[tab]) return;
    tabQuery[activeTab] = searchEl.value;
    activeTab = tab;
    searchEl.value = tabQuery[tab];
    searchEl.placeholder = TAB_TEXT[tab].placeholder;
    footEl.textContent = TAB_TEXT[tab].foot;
    for (const button of tabButtons) {
      const on = button.dataset.tab === tab;
      button.classList.toggle('on', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    render();
    // AI 문서는 감시가 놓친 변화가 있을 수 있어 탭을 열 때 한 번 디스크 기준으로 맞춘다.
    if (tab === 'aiDocs') api.aiDocs.refresh();
  }

  for (const button of tabButtons) {
    button.addEventListener('click', () => switchTab(button.dataset.tab));
  }

  /* ------------------------------------------------------------ 행 고르기 */

  function rowOf(id) {
    return bodyEl.querySelector(`.row[data-id="${CSS.escape(id)}"]`);
  }

  function select(id) {
    selectedId = id;
    for (const row of bodyEl.querySelectorAll('.row')) {
      row.classList.toggle('selected', row.dataset.id === id);
    }
  }

  function open(id) {
    select(id);
    // 포커스를 목록에 붙들어 둔다. 계속 훑거나 Delete로 지울 수 있게.
    const row = rowOf(id);
    if (row) row.focus();
    api.list.open(id);
  }

  async function removeNote(id) {
    const removed = await api.list.remove(id);
    if (!removed) return;
    // 메모를 지운 뒤에는 목록의 어떤 항목도 선택된 것처럼 보이지 않게 한다.
    select(null);
  }

  // moveFocus는 목록 안에서 키로 옮겨 다닐 때만 켠다.
  // 검색창에서 훑는 중에는 포커스를 뺏으면 이어서 타이핑할 수 없다.
  function moveSelection(step, moveFocus) {
    const onAi = activeTab === 'aiDocs';
    const list = onAi ? aiVisible : visible;
    const current = onAi ? aiSelectedId : selectedId;
    if (list.length === 0) return;
    const at = list.findIndex((n) => n.id === current);
    const next = Math.min(Math.max(at + step, 0), list.length - 1);
    const id = list[next].id;
    if (onAi) selectAi(id);
    else select(id);
    const row = rowOf(id);
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      if (moveFocus) row.focus();
    }
    // AI 문서는 읽기만 하므로 고르는 대로 왼쪽에 띄운다. 방향키로 훑으며 바로 읽을 수 있게 하려는 것이다.
    // 키를 누르고 있으면 연달아 오므로, 멈춘 문서만 읽도록 잠깐 모았다가 연다.
    if (onAi && id !== current) scheduleAiOpen(id);
  }

  function scheduleAiOpen(id) {
    clearTimeout(aiOpenTimer);
    aiOpenTimer = setTimeout(() => {
      if (activeTab === 'aiDocs' && aiSelectedId === id) onOpenAiDoc(id);
    }, 120);
  }

  /* ------------------------------------------------------------ 우클릭 메뉴 */

  function closeMenu() {
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
  }

  function openMenu(note, x, y) {
    showMenu(x, y, (add, separator) => {
      add(note.favorite ? '즐겨찾기 해제' : '즐겨찾기', () => api.list.toggleFavorite(note.id));
      add(note.viewOnly ? '기본(편집)으로 열기' : '열 때 미리보기로 보기', () => api.list.toggleViewOnly(note.id));
      separator();
      add('삭제', () => removeNote(note.id), 'danger');
    });
  }

  // 메모 탭과 AI 문서 탭이 같은 모양의 메뉴를 쓴다. 항목만 build가 채운다.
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
    // 화면 밖으로 나가지 않도록 잰 뒤에 놓는다.
    const rect = menuEl.getBoundingClientRect();
    menuEl.style.left = `${Math.min(x, window.innerWidth - rect.width - 4)}px`;
    menuEl.style.top = `${Math.min(y, window.innerHeight - rect.height - 4)}px`;
    menuEl.style.visibility = 'visible';
  }

  document.addEventListener('mousedown', (e) => {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
  });

  /* ------------------------------------------------------------ 입력 */

  searchEl.addEventListener('input', () => {
    // 거르는 일은 메인이 한다. 걸러진 목록이 되돌아와 다시 그려진다.
    if (activeTab === 'aiDocs') api.aiDocs.search(searchEl.value);
    else api.list.search(searchEl.value);
  });

  searchEl.addEventListener('keydown', (e) => {
    // 검색창에서는 고르기만 하고 포커스는 그대로 둔다. 계속 검색어를 고칠 수 있어야 한다.
    // Delete는 여기서 검색어를 지우는 키이므로 건드리지 않는다.
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(e.key === 'ArrowDown' ? 1 : -1, false);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (activeTab === 'aiDocs') {
        if (aiSelectedId) openAiDoc(aiSelectedId);
      } else if (selectedId) {
        open(selectedId);
      }
    }
  });

  api.list.onData((payload) => {
    data = payload;
    // AI 문서 탭을 보는 중에도 Ctrl+PageUp/PageDown은 메모를 훑는다. 그 순서는 늘 최신으로 둔다.
    visible = [...data.favorites, ...data.others];
    if (activeTab === 'notes') render();
  });

  api.aiDocs.onData((payload) => {
    aiData = payload;
    if (activeTab === 'aiDocs') render();
  });

  return {
    closeMenu,
    // 보기를 닫았다. 방향키로 걸어 둔 열기가 닫은 뒤에 보기를 다시 열지 않게 한다.
    cancelAiOpen: () => clearTimeout(aiOpenTimer),
    hasMenu: () => menuEl !== null,

    // 커서가 지금 목록 안에 있는가. 편집 창이 포커스를 가져갈지 정할 때 쓴다.
    containsFocus: () => panelEl.contains(document.activeElement),

    // 검색어가 남아 있으면 지우고 true. 이미 비어 있으면 false.
    // Esc를 한 겹씩 벗겨낼 때, 검색어부터 지우고 그다음에 편집기로 돌아가기 위한 것이다.
    clearSearch() {
      if (searchEl.value === '') return false;
      searchEl.value = '';
      searchEl.dispatchEvent(new Event('input'));
      return true;
    },

    // Ctrl+PageUp/PageDown이 훑을 순서. 검색으로 걸러졌다면 걸러진 것만 담긴다.
    visibleIds: () => visible.map((note) => note.id),

    // 메모가 편집기에 실렸다. AI 문서 탭을 보던 중이었다면(내 메모로 복사, 새 메모, 메모 훑기)
    // 지금 쓰는 메모가 보이도록 메모 탭으로 돌아온다.
    setCurrent(id) {
      currentId = id;
      selectedId = id;
      if (activeTab !== 'notes') switchTab('notes');
      else render();
    },

    // 아직 이름이 없던 새 메모가 처음 저장되어 id를 얻었을 때 목록의 현재/선택 표시를 맞춘다.
    // 이미 id가 있는 메모의 재저장에서는 목록 탐색 중이던 선택을 덮어쓰지 않는다.
    syncNewCurrent(id) {
      if (currentId !== null || !id) return;
      currentId = id;
      selectedId = id;
      render();
    },
  };
}
