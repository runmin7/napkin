// 미리보기(#reader) 안에서 단어 찾기(Ctrl+F).
// 편집 모드에서는 CodeMirror의 찾기 패널이 동작하고, 미리보기 모드에서는 이 모듈이
// 렌더링된 DOM의 텍스트 노드를 훑어 <mark>로 강조하고 이전/다음으로 이동한다.

export function createReaderSearch({ readerEl, mdEl }) {
  const barEl = document.getElementById('reader-search');
  const inputEl = document.getElementById('reader-search-input');
  const countEl = document.getElementById('reader-search-count');
  const prevBtn = document.getElementById('reader-search-prev');
  const nextBtn = document.getElementById('reader-search-next');
  const closeBtn = document.getElementById('reader-search-close');

  let matches = [];
  let activeIndex = -1;

  function clearHighlights() {
    for (const mark of mdEl.querySelectorAll('mark.reader-match')) {
      mark.replaceWith(document.createTextNode(mark.textContent));
    }
    mdEl.normalize();
    matches = [];
    activeIndex = -1;
  }

  function setActive(index) {
    if (matches.length === 0) return;
    if (activeIndex >= 0 && matches[activeIndex]) {
      matches[activeIndex].classList.remove('active');
    }
    activeIndex = index;
    const current = matches[activeIndex];
    current.classList.add('active');
    current.scrollIntoView({ block: 'center', behavior: 'smooth' });
    countEl.textContent = `${activeIndex + 1} / ${matches.length}`;
  }

  function step(delta) {
    if (matches.length === 0) return;
    const next = (activeIndex + delta + matches.length) % matches.length;
    setActive(next);
  }

  function applySearch(rawQuery) {
    clearHighlights();
    const query = rawQuery || '';
    if (!query) {
      countEl.textContent = '';
      return;
    }

    const needle = query.toLowerCase();
    const textNodes = [];
    const walker = document.createTreeWalker(mdEl, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeValue) textNodes.push(node);
    }

    const created = [];
    for (const node of textNodes) {
      const text = node.nodeValue;
      const lower = text.toLowerCase();
      let pos = 0;
      let idx = lower.indexOf(needle, pos);
      if (idx === -1) continue;

      const frag = document.createDocumentFragment();
      while (idx !== -1) {
        if (idx > pos) frag.appendChild(document.createTextNode(text.slice(pos, idx)));
        const mark = document.createElement('mark');
        mark.className = 'reader-match';
        mark.textContent = text.slice(idx, idx + query.length);
        frag.appendChild(mark);
        created.push(mark);
        pos = idx + query.length;
        idx = lower.indexOf(needle, pos);
      }
      if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
      node.replaceWith(frag);
    }

    matches = created;
    if (matches.length > 0) {
      setActive(0);
    } else {
      countEl.textContent = '0 / 0';
    }
  }

  function open() {
    barEl.hidden = false;
    if (inputEl.value) applySearch(inputEl.value);
    inputEl.focus();
    inputEl.select();
  }

  function close(returnFocus = false) {
    clearHighlights();
    barEl.hidden = true;
    countEl.textContent = '';
    if (returnFocus) readerEl.focus();
  }

  inputEl.addEventListener('input', () => applySearch(inputEl.value));
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    }
  });

  prevBtn.addEventListener('click', () => step(-1));
  nextBtn.addEventListener('click', () => step(1));
  closeBtn.addEventListener('click', () => close(true));

  return {
    open,
    close,
    step,
    isOpen: () => !barEl.hidden,
  };
}
