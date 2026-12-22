// 읽기 화면(#reader·#doc-view) 안에서 단어 찾기(Ctrl+F).
// 일반 DOM 영역(md·txt·원문)은 텍스트 노드를 <mark>로 감싸 강조하고,
// sandbox iframe(html 문서)은 메인 프로세스에 요청해 프레임 내부만 강조한다.

export function createPaneSearch({
  barEl,
  inputEl,
  countEl,
  prevBtn,
  nextBtn,
  closeBtn,
  getTargetEl,
  isFrameMode = () => false,
  findInFrame = async () => ({ active: 0, total: 0 }),
  clearFrameFind = () => {},
  onReturnFocus = () => {},
}) {
  let matches = [];
  let activeIndex = -1;
  let highlightedContainer = null;
  let frameUsed = false;
  let requestSeq = 0;

  function clearDomHighlights() {
    if (highlightedContainer) {
      for (const mark of highlightedContainer.querySelectorAll('mark.reader-match')) {
        mark.replaceWith(document.createTextNode(mark.textContent));
      }
      highlightedContainer.normalize();
      highlightedContainer = null;
    }
    matches = [];
    activeIndex = -1;
  }

  function clearHighlights() {
    requestSeq += 1;
    clearDomHighlights();
    if (frameUsed) {
      frameUsed = false;
      clearFrameFind();
    }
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

  async function runFrameSearch(rawQuery, delta) {
    const query = rawQuery || '';
    clearDomHighlights();
    if (!query) {
      if (frameUsed) {
        frameUsed = false;
        clearFrameFind();
      }
      countEl.textContent = '';
      return;
    }

    const seq = ++requestSeq;
    frameUsed = true;
    const res = await findInFrame({ query, step: delta });
    if (seq !== requestSeq || barEl.hidden) return;
    const total = (res && res.total) || 0;
    const active = (res && res.active) || 0;
    countEl.textContent = total > 0 ? `${active} / ${total}` : '0 / 0';
  }

  function applyDomSearch(rawQuery) {
    if (frameUsed) {
      frameUsed = false;
      clearFrameFind();
    }
    clearDomHighlights();

    const query = rawQuery || '';
    if (!query) {
      countEl.textContent = '';
      return;
    }

    const container = getTargetEl ? getTargetEl() : null;
    if (!container) {
      countEl.textContent = '0 / 0';
      return;
    }

    const needle = query.toLowerCase();
    const textNodes = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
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

    highlightedContainer = created.length > 0 ? container : null;
    matches = created;
    if (matches.length > 0) {
      setActive(0);
    } else {
      countEl.textContent = '0 / 0';
    }
  }

  function applySearch(rawQuery) {
    if (isFrameMode()) {
      runFrameSearch(rawQuery, 0);
      return;
    }
    applyDomSearch(rawQuery);
  }

  function step(delta) {
    if (isFrameMode()) {
      if (inputEl.value) runFrameSearch(inputEl.value, delta);
      return;
    }
    if (matches.length === 0) return;
    const next = (activeIndex + delta + matches.length) % matches.length;
    setActive(next);
  }

  function open() {
    barEl.hidden = false;
    if (inputEl.value) applySearch(inputEl.value);
    inputEl.focus();
    inputEl.select();
  }

  function refresh() {
    if (barEl.hidden) return;
    if (inputEl.value) applySearch(inputEl.value);
    else countEl.textContent = '';
  }

  function close(returnFocus = false) {
    clearHighlights();
    barEl.hidden = true;
    countEl.textContent = '';
    if (returnFocus) onReturnFocus();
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
    refresh,
    clearHighlights,
    isOpen: () => !barEl.hidden,
  };
}

export function createReaderSearch({ readerEl, mdEl }) {
  return createPaneSearch({
    barEl: document.getElementById('reader-search'),
    inputEl: document.getElementById('reader-search-input'),
    countEl: document.getElementById('reader-search-count'),
    prevBtn: document.getElementById('reader-search-prev'),
    nextBtn: document.getElementById('reader-search-next'),
    closeBtn: document.getElementById('reader-search-close'),
    getTargetEl: () => mdEl,
    onReturnFocus: () => readerEl.focus(),
  });
}
