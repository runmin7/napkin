// 편집기 엔진 어댑터.
//
// CodeMirror를 아는 파일은 여기 하나뿐이다. 나머지 화면 코드는 아래 createEditor가
// 돌려주는 몇 개의 함수만 쓴다. 그래야 나중에 라이브러리를 갈아타거나 textarea로
// 되돌릴 때 이 파일만 다시 쓰면 된다.
//
// 이 파일은 그대로 로드되지 않는다. esbuild가 renderer/bundle/editor.js로
// 묶어 주고, editor.html은 그 번들을 불러 쓴다. (npm run bundle)

import { EditorState, EditorSelection } from '@codemirror/state';
import { EditorView, keymap, drawSelection, highlightActiveLine, placeholder as cmPlaceholder } from '@codemirror/view';
import { history, historyKeymap, defaultKeymap, indentWithTab, deleteLine } from '@codemirror/commands';
import { search, searchKeymap } from '@codemirror/search';
import { syntaxHighlighting, HighlightStyle, indentUnit, syntaxTree, Language, LanguageSupport } from '@codemirror/language';
import { markdownLanguage, pasteURLAsLink } from '@codemirror/lang-markdown';
import { tags } from '@lezer/highlight';
import {
  BLANK_CELL_CURSOR,
  cellRanges,
  countColumns,
  isBlankTableRow,
  isDelimiterRow,
  isRowTail,
  isTableRow,
  makeBlankRow,
  makeDelimiterRow,
} from './md-table.js';
import {
  DEFAULT_DELIMITER,
  blockquoteLine,
  bulletItem,
  indentWidth,
  isBlankLine,
  isThematicBreak,
  listItem,
  orderedItem,
} from './md-list.js';

// 마크다운 문법을 화면에서 어떻게 보이게 할지.
// 글자 자체는 건드리지 않는다. `**굵게**`는 파일에도 그대로 `**굵게**`로 남는다.
const markdownHighlight = HighlightStyle.define([
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },

  { tag: tags.heading1, fontSize: '1.45em', fontWeight: '700', lineHeight: '1.5' },
  { tag: tags.heading2, fontSize: '1.25em', fontWeight: '700', lineHeight: '1.5' },
  { tag: tags.heading3, fontSize: '1.1em', fontWeight: '700' },
  { tag: tags.heading4, fontWeight: '700' },
  { tag: tags.heading5, fontWeight: '700' },
  { tag: tags.heading6, fontWeight: '700' },

  // 표의 머리 행. TableHeader가 붙이는 태그가 heading이라 여기에 걸린다.
  // heading1~6이 더 구체적인 규칙이므로 본문 제목은 위 규칙들이 그대로 이긴다.
  { tag: tags.heading, fontWeight: '700' },
  // 체크목록의 [ ]와 [x]. 글자는 그대로 두고 표시만 눈에 띄게 한다.
  { tag: tags.atom, color: 'var(--accent)', fontWeight: '600' },

  { tag: tags.monospace, fontFamily: "'D2Coding', Consolas, monospace", color: 'var(--accent)' },
  { tag: tags.quote, color: 'var(--ink-soft)', fontStyle: 'italic' },
  { tag: tags.link, color: 'var(--accent)', textDecoration: 'underline' },
  { tag: tags.url, color: 'var(--accent)' },
  { tag: tags.list, color: 'var(--accent)' },
  { tag: tags.contentSeparator, color: 'var(--line-strong)' },

  // ** * # > ` | ~~ 같은 기호 자체. 지우려면 보여야 하므로 숨기지 않는다.
  // 굵기를 400으로 되돌리는 것은 **굵게** 안의 **까지 두꺼워지는 것을 막기 위해서다.
  // 기호는 바깥 strong의 700을 물려받으므로, 눌러 두지 않으면 본문과 같이 굵어진다.
  { tag: tags.processingInstruction, color: 'var(--syntax)', fontWeight: '400' },
]);

// 코드 블록(``` 또는 ~~~) 안에서는 표·목록·인용 자동 편집이 끼어들지 않게 막는다.
// diff나 yaml, 마크다운 예시를 코드 블록에 적을 때 '-', '+', '1.', '|'가 오동작하면 곤란하다.
function isInFencedCode(state, pos) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (node.name === 'FencedCode') return true;
  }
  return false;
}

// Ctrl+B. 고른 글자 좌우에 **를 붙인다. 이미 붙어 있으면 떼어낸다.
// 화면에 굵게 보이는 것은 위 하이라이트가 그렇게 그려 줄 뿐이고, 파일에는 **가 그대로 남는다.
const BOLD = '**';

function toggleBold(view) {
  const { state } = view;

  view.dispatch(
    state.changeByRange((range) => {
      const { from, to } = range;

      // 고른 글자가 없으면 빈 **를 놓고 그 사이에 커서를 둔다. 이어서 바로 칠 수 있다.
      if (from === to) {
        return {
          changes: { from, insert: BOLD + BOLD },
          range: EditorSelection.cursor(from + BOLD.length),
        };
      }

      // **까지 함께 골랐을 때(**굵게**)
      const picked = state.sliceDoc(from, to);
      if (picked.length >= BOLD.length * 2 && picked.startsWith(BOLD) && picked.endsWith(BOLD)) {
        return {
          changes: { from, to, insert: picked.slice(BOLD.length, -BOLD.length) },
          range: EditorSelection.range(from, to - BOLD.length * 2),
        };
      }

      // 글자만 골랐지만 바깥이 **로 감싸져 있을 때(**굵게** 중 '굵게')
      const left = state.sliceDoc(Math.max(0, from - BOLD.length), from);
      const right = state.sliceDoc(to, Math.min(state.doc.length, to + BOLD.length));
      if (left === BOLD && right === BOLD) {
        return {
          changes: [
            { from: from - BOLD.length, to: from },
            { from: to, to: to + BOLD.length },
          ],
          range: EditorSelection.range(from - BOLD.length, to - BOLD.length),
        };
      }

      return {
        changes: [
          { from, insert: BOLD },
          { from: to, insert: BOLD },
        ],
        range: EditorSelection.range(from + BOLD.length, to + BOLD.length),
      };
    }),
    { scrollIntoView: true, userEvent: 'input' }
  );
  return true;
}

// 표 안에서의 Enter와 Tab.
//
// 마크다운 표는 파이프와 구분선을 손으로 맞춰야 해서, 한 줄 쓸 때마다 문법을 먼저
// 떠올려야 한다. 머리 행 하나만 써 두면 나머지 뼈대는 여기서 만들어 준다.
// 표인지 아닌지를 가리는 글자 판정은 md-table.js에 있다.

// 커서가 놓인 줄이 표의 줄이면 그 줄을 돌려준다. 아니면 null.
function tableLineAt(state) {
  const range = state.selection.main;
  if (isInFencedCode(state, range.head)) return null;
  const line = state.doc.lineAt(range.head);
  // 여러 줄에 걸친 선택은 표가 거들 일이 아니다. 원래의 들여쓰기·줄바꿈에 넘긴다.
  // 한 줄 안의 선택은 그대로 받는다. Tab으로 칸을 옮겨 오면 글자가 골라진 채이므로,
  // 여기서 선택을 물리치면 이어지는 Tab과 Enter가 곧바로 표를 깨뜨린다.
  if (state.doc.lineAt(range.anchor).number !== line.number) return null;
  // 칸이 하나도 없는 줄(파이프 한 글자)은 아직 표라고 하기 어렵다. 표로 보면
  // 빈 행으로 오해해 Enter가 그 글자를 지워 버린다.
  return isTableRow(line.text) && countColumns(line.text) > 0 ? line : null;
}

function lineAt(state, number) {
  if (number < 1 || number > state.doc.lines) return null;
  return state.doc.line(number);
}

// 칸 안의 글자를 고른다. 빈 칸이면 그 가운데에 커서만 둔다.
// 이미 쓴 칸으로 옮겨 갔을 때 글자가 골라져 있어야 그대로 덮어쓸 수 있다.
function selectCell(view, line, cell) {
  const text = line.text.slice(cell.from, cell.to);
  const content = text.trim();
  const base = line.from + cell.from;
  const lead = text.length - text.trimStart().length;

  view.dispatch({
    selection:
      content === ''
        ? EditorSelection.cursor(base + Math.min(1, text.length))
        : EditorSelection.range(base + lead, base + lead + content.length),
    scrollIntoView: true,
  });
  return true;
}

// 줄 뒤에 새 행을 놓고 그 첫 칸으로 커서를 옮긴다.
// 머리 행 뒤라면 구분선까지 함께 놓는다. 그래야 머리 행만 쓰고 Enter 한 번으로
// 바로 내용을 칠 수 있다. 칸 수는 기준이 되는 줄에서 세므로 수가 어긋날 일이 없다.
function appendRowAfter(view, line) {
  const { state } = view;
  const columns = countColumns(line.text);
  const prev = lineAt(state, line.number - 1);
  const next = lineAt(state, line.number + 1);

  // 머리 행인지는 이웃으로 가린다. 위가 표가 아니어서 이 줄이 표의 첫 줄이고,
  // 아래에 아직 구분선이 없을 때만 머리 행이다.
  const isHeader =
    !isDelimiterRow(line.text) &&
    !isTableRow(prev ? prev.text : '') &&
    !isDelimiterRow(next ? next.text : '');

  const blank = makeBlankRow(columns);
  const added = isHeader ? [makeDelimiterRow(columns), blank] : [blank];
  const insert = '\n' + added.join('\n');

  view.dispatch({
    changes: { from: line.to, insert },
    // 커서는 마지막에 놓인 빈 행의 첫 칸 안으로.
    selection: { anchor: line.to + insert.length - blank.length + BLANK_CELL_CURSOR },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

// Enter와 Ctrl+Enter. 표의 줄 끝에서만 나선다.
function tableNewRow(view) {
  // 한글을 조합하는 중의 Enter는 글자를 확정하는 키다. 여기서 가로채면 '문서번호'를
  // 치다 말고 표가 생긴다.
  if (view.composing) return false;

  const { state } = view;
  const line = tableLineAt(state);
  if (!line) return false;
  // 줄 끝에서만 나선다. 고른 글자가 있을 수 있으므로 커서 자리가 아니라
  // 고른 구간의 끝에서 잰다. 무엇이 줄 끝인지는 md-table의 isRowTail이 안다.
  const rowEnd = Math.max(state.selection.main.anchor, state.selection.main.head);
  if (!isRowTail(state.doc.sliceString(rowEnd, line.to))) return false;

  // 테두리만 남은 행에서 또 쳤다면 표를 다 쓴 것이다. 그 행을 지우고 표 밖으로 나간다.
  // 목록에서 Enter를 한 번 더 쳐 빠져나오는 것과 같은 몸짓이다.
  if (isBlankTableRow(line.text)) {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: '' },
      selection: { anchor: line.from },
      scrollIntoView: true,
      userEvent: 'input',
    });
    return true;
  }

  return appendRowAfter(view, line);
}

// 옮겨 갈 이웃 행. 구분선은 고칠 일이 없으니 건너뛰고, 표가 끝나면 null.
function contentRowNear(state, line, step) {
  for (let n = line.number + step; n >= 1 && n <= state.doc.lines; n += step) {
    const candidate = state.doc.line(n);
    if (!isTableRow(candidate.text)) return null;
    if (!isDelimiterRow(candidate.text)) return candidate;
  }
  return null;
}

// 이웃한 내용 행으로 건너간다. Tab이면 그 행의 첫 칸, Shift+Tab이면 마지막 칸으로.
// 갈 곳이 없을 때 Tab은 이어서 쓸 행을 만들고, Shift+Tab은 아무것도 하지 않되
// 들여쓰기가 끼어들어 표가 깨지지 않도록 여기서 멈춘다.
function moveToNeighborRow(view, line, step) {
  const neighbor = contentRowNear(view.state, line, step);
  if (!neighbor) return step > 0 ? appendRowAfter(view, line) : true;

  const cells = cellRanges(neighbor.text);
  if (cells.length === 0) return false;
  return selectCell(view, neighbor, step > 0 ? cells[0] : cells[cells.length - 1]);
}

// Tab과 Shift+Tab. 표 밖이라면 false를 돌려줘 원래의 들여쓰기로 넘긴다.
function moveCell(view, step) {
  if (view.composing) return false;

  const { state } = view;
  const range = state.selection.main;
  const line = tableLineAt(state);
  if (!line) return false;

  // 구분선 위에 커서가 있다면 그 줄에는 고칠 칸이 없다. :--- 를 골라 놓고
  // 덮어쓰게 두는 대신 곧장 이웃 내용 행으로 건넌다.
  if (isDelimiterRow(line.text)) return moveToNeighborRow(view, line, step);

  const cells = cellRanges(line.text);
  if (cells.length === 0) return false;

  const offset = range.head - line.from;
  let index = cells.findIndex((cell) => offset >= cell.from && offset <= cell.to);
  // 파이프 바깥에 커서가 있는 경우. 줄 앞쪽이면 첫 칸 직전에, 뒤쪽이면 마지막 칸
  // 직후에 서 있는 것으로 친다.
  if (index === -1) index = offset < cells[0].from ? -1 : cells.length;

  const target = index + step;
  if (target >= 0 && target < cells.length) return selectCell(view, line, cells[target]);

  return moveToNeighborRow(view, line, step);
}

const tableNextCell = (view) => moveCell(view, 1);
const tablePrevCell = (view) => moveCell(view, -1);

// 목록과 인용문에서의 Enter, Shift+Enter, Tab, Shift+Tab, Backspace.
//
// @codemirror/lang-markdown의 기본 키맵(addKeymap)은 끄고 여기서 직접 다룬다.
// 기본 키맵은 두 번째 빈 항목에서 Enter를 치면 목록을 끝내는 대신 빈 줄을 끼워 넣어
// 느슨한 목록(non-tight list)으로 바꾸고, 그 뒤부터는 Enter마다 빈 줄을 두 줄씩 넣으며,
// Backspace로 마커를 지울 때도 공백을 남겨 두어 빠른 메모 흐름에서는 어색하기 때문이다.

// 들여쓰기 한 단계. 아래 indentUnit도 같은 값을 쓴다. 4칸이어야 '1. 상위' 아래에서도
// 미리보기(marked)와 편집기 모두 하위 목록으로 어긋남 없이 읽는다.
const INDENT = '    ';
const DEFAULT_BULLET_MARKER = '-';

// 한 줄 안에서 줄바꿈할 때 가르는 자리 양옆의 군더더기 공백을 걷어낸다.
// 단, 마커 직후 위치(minFrom)보다 왼쪽은 마커의 일부이므로 침범하지 않는다.
function trimSplitBounds(lineText, minFrom, rawFrom, rawTo) {
  let cutFrom = Math.max(minFrom, rawFrom);
  let cutTo = Math.max(cutFrom, rawTo);
  while (cutFrom > minFrom && lineText[cutFrom - 1] === ' ') cutFrom -= 1;
  while (cutTo < lineText.length && lineText[cutTo] === ' ') cutTo += 1;
  return { cutFrom, cutTo };
}

// 줄의 머리(들여쓰기 + 마커 + 뒤 공백)를 통째로 갈아끼운다. 뒤 항목의 번호 고침까지
// 한 번에 넣어야 Ctrl+Z 한 번으로 통째로 되돌아간다.
// 커서나 한 줄 선택은 본문 글자 기준 제자리에 유지하고, 머리 안에 있던 끝점은 본문 첫 글자로 옮긴다.
function replaceLineHead(view, line, contentFrom, head, following) {
  const range = view.state.selection.main;
  const shift = head.length - contentFrom;
  const mapOffset = (pos) => {
    const offset = pos - line.from;
    return line.from + Math.max(offset, contentFrom) + shift;
  };

  view.dispatch({
    changes: [{ from: line.from, to: line.from + contentFrom, insert: head }, ...following],
    selection: EditorSelection.range(mapOffset(range.anchor), mapOffset(range.head)),
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

// 같은 깊이의 뒤 항목 번호를 다시 매긴다. 같은 구분 기호('.' 또는 ')')로 firstNumber부터
// 하나씩 이어지는 동안만 delta를 더하고, 어긋나면 그 자리에서 멈춘다.
//
// 이미 번호가 차례대로 이어진 목록만 따라간다. '100. 현금 / 200. 예금' 같은 코드성 번호나
// 일부러 전부 '1.'로만 적어 둔 목록을 앱이 멋대로 덮어쓰지 않기 위해서다.
function renumberChanges(state, line, indent, firstNumber, delimiter, delta) {
  const changes = [];
  let expect = firstNumber;

  for (let n = line.number + 1; n <= state.doc.lines; n += 1) {
    const next = state.doc.line(n);
    if (isBlankLine(next.text)) break;

    const lead = indentWidth(next.text);
    if (lead > indent) continue; // 하위 항목이나 이어 쓴 본문. 이 깊이의 번호가 아니다.
    if (lead < indent) break; // 상위로 빠져나왔다.

    const item = orderedItem(next.text);
    if (!item || item.delimiter !== delimiter || item.number !== expect) break;

    changes.push({
      from: next.from + item.indent,
      to: next.from + item.numberTo,
      insert: String(Math.max(1, expect + delta)),
    });
    expect += 1;
  }

  return changes;
}

// 목표 깊이에서 이 줄과 나란히 설 형제를 한쪽 방향으로 찾는다. step이 -1이면 위, 1이면 아래.
// 거기에 맞춰 마커와 체크박스 여부를 고른다. 맞출 상대가 없으면 null.
function siblingToward(state, line, indent, step) {
  for (let n = line.number + step; n >= 1 && n <= state.doc.lines; n += step) {
    const near = state.doc.line(n);
    if (isBlankLine(near.text)) return null;

    const lead = indentWidth(near.text);
    if (lead > indent) continue;
    if (lead < indent) return null;

    const ordered = orderedItem(near.text);
    if (ordered) return { kind: 'ordered', number: ordered.number, delimiter: ordered.delimiter };

    const bullet = bulletItem(near.text);
    return bullet ? { kind: 'bullet', marker: bullet.marker, isTask: bullet.isTask } : null;
  }
  return null;
}

// Tab으로 한 단계 들어갈 목표 들여쓰기 칸 수를 구한다. 들어갈 수 없는 자리면 null.
//
// 첫 항목이거나 이미 윗 항목보다 한 단계 들어가 있는 항목을 또 밀어 넣으면 마크다운에서는
// 하위 목록이 아니라 4칸 코드 블록이나 줄바꿈으로 깨진다. 받쳐 줄 상위 항목이 위에 있을 때만
// 들여쓰기를 허용하고, AI 답변처럼 이미 2칸·3칸으로 짜인 하위 목록이 있으면 그 폭에 맞춘다.
function resolveIndentTarget(state, line, item) {
  let existingChildIndent = null;

  for (let n = line.number - 1; n >= 1; n -= 1) {
    const near = state.doc.line(n);
    if (isBlankLine(near.text)) return null;

    const nearItem = listItem(near.text);
    if (!nearItem) {
      if (indentWidth(near.text) > item.indent) continue;
      return null;
    }

    if (nearItem.indent > item.indent) {
      existingChildIndent =
        existingChildIndent === null ? nearItem.indent : Math.min(existingChildIndent, nearItem.indent);
      continue;
    }

    if (nearItem.indent === item.indent) {
      if (existingChildIndent !== null) return existingChildIndent;

      // 바로 아래에 이미 더 좁은 폭(예: 2칸)의 하위 항목이 달려 있으면 그 폭과 나란히 맞춘다.
      const nextLine = lineAt(state, line.number + 1);
      const nextItem = nextLine ? listItem(nextLine.text) : null;
      if (nextItem && nextItem.indent > item.indent && nextItem.indent < item.indent + INDENT.length) {
        return nextItem.indent;
      }

      return item.indent + INDENT.length;
    }

    // 가장 가까운 윗 항목이 이미 이 줄보다 바깥에 있다. 한 단계를 건너뛰게 되므로 막는다.
    return null;
  }

  return null;
}

// Shift+Tab으로 한 단계 나올 목표 들여쓰기 칸 수를 구한다.
// 기본은 4칸씩 줄이되, AI가 만든 2칸·3칸 중첩 목록처럼 바로 바깥 상위 항목이 그 사이에 있으면
// 상위 항목을 건너뛰지 않고 그 자리로 정확히 내어쓴다.
function resolveOutdentTarget(state, line, item) {
  const minIndent = Math.max(0, item.indent - INDENT.length);

  for (let n = line.number - 1; n >= 1; n -= 1) {
    const near = state.doc.line(n);
    if (isBlankLine(near.text)) break;

    const nearItem = listItem(near.text);
    if (!nearItem) {
      if (indentWidth(near.text) >= item.indent) continue;
      break;
    }

    if (nearItem.indent < item.indent) {
      return nearItem.indent > minIndent ? nearItem.indent : minIndent;
    }
  }

  return minIndent;
}

// 한 줄짜리 목록 항목을 한 단계 들여쓰기 위한 변경 명세를 계산한다.
// 목록 줄이 아니면 null, 더 들여쓸 수 없는 목록 줄이면 { noop: true }를 돌려준다.
function planIndentLine(state, line) {
  const item = listItem(line.text);
  if (!item) return null;

  const targetIndent = resolveIndentTarget(state, line, item);
  if (targetIndent === null) return { noop: true };

  const above = siblingToward(state, line, targetIndent, -1);
  const below = above ? null : siblingToward(state, line, targetIndent, 1);
  const sibling = above || below;

  const oldFollowing =
    item.kind === 'ordered'
      ? renumberChanges(state, line, item.indent, item.number + 1, item.delimiter, -1)
      : [];

  if (item.kind === 'ordered') {
    // 들어갈 자리에 이미 번호 하위 목록이 있으면 그 번호열에 합류하고, 없으면 하위 불릿으로 내린다.
    if (sibling && sibling.kind === 'ordered') {
      const number = above ? above.number + 1 : sibling.number;
      const head = ' '.repeat(targetIndent) + number + sibling.delimiter + ' ';
      const newFollowing = renumberChanges(state, line, targetIndent, number, sibling.delimiter, 1);
      return {
        head,
        contentFrom: item.contentFrom,
        deltaIndent: targetIndent - item.indent,
        following: [...oldFollowing, ...newFollowing],
      };
    }

    const marker = sibling && sibling.kind === 'bullet' ? sibling.marker : DEFAULT_BULLET_MARKER;
    const head = ' '.repeat(targetIndent) + marker + ' ';
    return {
      head,
      contentFrom: item.contentFrom,
      deltaIndent: targetIndent - item.indent,
      following: oldFollowing,
    };
  }

  const marker = sibling && sibling.kind === 'bullet' ? sibling.marker : item.marker;
  const task = item.isTask ? `[${item.taskChecked ? 'x' : ' '}] ` : '';
  const head = ' '.repeat(targetIndent) + marker + ' ' + task;
  return {
    head,
    contentFrom: item.contentFrom,
    deltaIndent: targetIndent - item.indent,
    following: [],
  };
}

// 한 줄짜리 목록 항목을 한 단계 내어쓰기 위한 변경 명세를 계산한다.
function planOutdentLine(state, line) {
  const item = listItem(line.text);
  if (!item) return null;
  if (item.indent === 0) return { noop: true };

  const targetIndent = resolveOutdentTarget(state, line, item);
  const above = siblingToward(state, line, targetIndent, -1);
  const below = above ? null : siblingToward(state, line, targetIndent, 1);
  const sibling = above || below;

  const oldFollowing =
    item.kind === 'ordered'
      ? renumberChanges(state, line, item.indent, item.number + 1, item.delimiter, -1)
      : [];

  const keepBullet = sibling ? sibling.kind === 'bullet' : item.kind === 'bullet';
  if (keepBullet) {
    const marker = sibling ? sibling.marker : item.kind === 'bullet' ? item.marker : DEFAULT_BULLET_MARKER;
    const isEmptyContent = line.text.slice(item.contentFrom).trim() === '';
    // 내용이 있는 체크목록을 Shift+Tab으로 올릴 때는 체크 상태를 잃지 않게 지키고,
    // 빈 하위 항목에서 Enter/Shift+Tab으로 올라올 때는 합류할 상위 목록의 모양을 따른다.
    let task = '';
    if (!isEmptyContent) {
      if (item.kind === 'bullet' && item.isTask) task = `[${item.taskChecked ? 'x' : ' '}] `;
    } else if (sibling) {
      if (sibling.isTask) task = '[ ] ';
    } else if (item.kind === 'bullet' && item.isTask) {
      task = '[ ] ';
    }

    const head = ' '.repeat(targetIndent) + marker + ' ' + task;
    return {
      head,
      contentFrom: item.contentFrom,
      deltaIndent: targetIndent - item.indent,
      following: oldFollowing,
    };
  }

  const number = above ? above.number + 1 : below ? below.number : 1;
  const delimiter = sibling ? sibling.delimiter : item.kind === 'ordered' ? item.delimiter : DEFAULT_DELIMITER;
  const head = ' '.repeat(targetIndent) + number + delimiter + ' ';
  const newFollowing = renumberChanges(state, line, targetIndent, number, delimiter, 1);

  return {
    head,
    contentFrom: item.contentFrom,
    deltaIndent: targetIndent - item.indent,
    following: [...oldFollowing, ...newFollowing],
  };
}

// 선택 영역이 걸친 시작 줄과 끝 줄 번호를 구한다.
// 줄 단위로 드래그하거나 Shift+Down으로 고르면 끝점이 다음 줄 맨 앞(col 0)에 놓이는데,
// 그 줄까지 함께 밀리면 눈으로 고르지 않은 줄이 움직이므로 제외한다.
function selectedLineSpan(state, range) {
  const startLine = state.doc.lineAt(range.from);
  const rawEndLine = state.doc.lineAt(range.to);
  const endNumber =
    !range.empty && range.to === rawEndLine.from && rawEndLine.number > startLine.number
      ? rawEndLine.number - 1
      : rawEndLine.number;
  return { startNumber: startLine.number, endNumber, rawEndLine };
}

// 여러 줄을 골라 Tab / Shift+Tab을 눌렀을 때 목록 블록이면 줄마다 차례로 계산해 한 번에 반영한다.
// 일반 문단이 섞여 있으면 false를 돌려줘 기본 블록 들여쓰기(indentWithTab)에 넘긴다.
function shiftListLines(view, planFn) {
  if (view.composing) return false;

  const { state } = view;
  if (state.selection.ranges.length > 1) return false;

  const range = state.selection.main;
  if (isInFencedCode(state, range.head)) return false;

  const { startNumber, endNumber, rawEndLine } = selectedLineSpan(state, range);

  if (startNumber === endNumber) {
    const line = state.doc.line(startNumber);
    const plan = planFn(state, line);
    if (!plan) return false;
    if (plan.noop) return true;
    return replaceLineHead(view, line, plan.contentFrom, plan.head, plan.following);
  }

  // 고른 구간이 목록(및 그 안에 딸린 이어 쓴 줄)으로 이루어져 있는지 먼저 확인한다.
  let hasListItem = false;
  for (let n = startNumber; n <= endNumber; n += 1) {
    const text = state.doc.line(n).text;
    if (isBlankLine(text)) continue;
    if (listItem(text)) {
      hasListItem = true;
      continue;
    }
    if (indentWidth(text) >= 2 && hasListItem) continue;
    return false;
  }
  if (!hasListItem) return false;

  let curState = state;
  let composed = null;
  let lastDeltaIndent = 0;

  for (let n = startNumber; n <= endNumber; n += 1) {
    const curLine = curState.doc.line(n);
    if (isBlankLine(curLine.text)) continue;

    const plan = planFn(curState, curLine);
    if (plan) {
      if (plan.noop) {
        lastDeltaIndent = 0;
        continue;
      }
      const stepChanges = [
        { from: curLine.from, to: curLine.from + plan.contentFrom, insert: plan.head },
        ...plan.following,
      ];
      const tr = curState.update({ changes: stepChanges });
      composed = composed ? composed.compose(tr.changes) : tr.changes;
      curState = tr.state;
      lastDeltaIndent = plan.deltaIndent;
    } else if (lastDeltaIndent !== 0) {
      // Shift+Enter 등으로 항목 아래에 맞춰 적어 둔 이어 쓴 줄도 부모 항목과 같은 폭만큼 함께 옮긴다.
      const lead = indentWidth(curLine.text);
      const nextLead = Math.max(0, lead + lastDeltaIndent);
      if (nextLead !== lead) {
        const tr = curState.update({
          changes: { from: curLine.from, to: curLine.from + lead, insert: ' '.repeat(nextLead) },
        });
        composed = composed ? composed.compose(tr.changes) : tr.changes;
        curState = tr.state;
      }
    }
  }

  if (!composed) return true;

  const toAssoc = !range.empty && range.to === rawEndLine.from && rawEndLine.number > startNumber ? -1 : 1;
  const newFrom = composed.mapPos(range.from, -1);
  const newTo = composed.mapPos(range.to, toAssoc);
  const selection =
    range.anchor <= range.head
      ? EditorSelection.range(newFrom, newTo)
      : EditorSelection.range(newTo, newFrom);

  view.dispatch({
    changes: composed,
    selection,
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

const indentListItem = (view) => shiftListLines(view, planIndentLine);
const outdentListItem = (view) => shiftListLines(view, planOutdentLine);

// Shift+Enter 등으로 들여써 놓은 줄이 위쪽 목록 항목에 딸린 본문인지 찾는다.
// 앞 공백이 없는 일반 문단(lead < 2)은 이미 목록을 빠져나와 쓴 글이므로 건드리지 않는다.
function enclosingListContext(state, line) {
  const lead = indentWidth(line.text);
  if (lead < 2) return null;
  if (isTableRow(line.text) || blockquoteLine(line.text) || isThematicBreak(line.text)) return null;
  if (/^ {0,3}#+\s/.test(line.text)) return null;

  for (let n = line.number - 1; n >= 1; n -= 1) {
    const prev = state.doc.line(n);
    if (isBlankLine(prev.text)) return null;
    if (isTableRow(prev.text) || blockquoteLine(prev.text) || isThematicBreak(prev.text)) return null;
    if (/^ {0,3}#+\s/.test(prev.text)) return null;

    const item = listItem(prev.text);
    if (item) return lead >= item.indent + 2 ? { parentLine: prev, parentItem: item } : null;

    if (indentWidth(prev.text) < 2) return null;
  }

  return null;
}

// 다음 줄에 놓을 목록 마커 문자열과 뒤따르는 번호 고침 목록을 만든다.
function nextListContinuation(state, anchorLine, item) {
  const indentStr = ' '.repeat(item.indent);
  if (item.kind === 'bullet') {
    return {
      nextHead: indentStr + item.marker + ' ' + (item.isTask ? '[ ] ' : ''),
      following: [],
    };
  }

  const nextNumber = item.number + 1;
  return {
    nextHead: indentStr + nextNumber + item.delimiter + ' ',
    following: renumberChanges(state, anchorLine, item.indent, nextNumber, item.delimiter, 1),
  };
}

// Enter. 목록 줄에서 다음 항목 이어쓰기, 빈 하위 항목 한 단계 내어쓰기, 빈 최상위 항목 빠져나오기를 처리한다.
function listNewline(view) {
  if (view.composing) return false;

  const { state } = view;
  if (state.selection.ranges.length > 1) return false;

  const range = state.selection.main;
  if (isInFencedCode(state, range.head)) return false;

  const line = state.doc.lineAt(range.head);
  if (state.doc.lineAt(range.anchor).number !== line.number) return false;

  const selFrom = Math.min(range.anchor, range.head) - line.from;
  const selTo = Math.max(range.anchor, range.head) - line.from;
  const item = listItem(line.text);

  if (item) {
    const content = line.text.slice(item.contentFrom);
    const selectedText = line.text.slice(selFrom, selTo);

    // 내용이 비어 있는 목록 줄에서 Enter를 치면:
    // 하위 항목은 한 단계 내어쓰고(예: '    - ' → '2. '), 최상위 항목은 마커를 지워 목록을 끝낸다.
    if (content.trim() === '' && selectedText.trim() === '') {
      if (item.indent > 0) return outdentListItem(view);

      const following =
        item.kind === 'ordered'
          ? renumberChanges(state, line, item.indent, item.number + 1, item.delimiter, -1)
          : [];
      view.dispatch({
        changes: [{ from: line.from, to: line.to, insert: '' }, ...following],
        selection: { anchor: line.from },
        scrollIntoView: true,
        userEvent: 'input',
      });
      return true;
    }

    // 내용이 있는 줄의 맨 앞(마커 왼쪽)에 커서를 두고 친 Enter는 목록 위에 빈 줄을 넣으려는 동작이다.
    if (selFrom <= item.indent && selTo <= item.indent) return false;

    const { cutFrom, cutTo } = trimSplitBounds(line.text, item.contentFrom, selFrom, selTo);
    const { nextHead, following } = nextListContinuation(state, line, item);
    const insert = '\n' + nextHead;

    view.dispatch({
      changes: [{ from: line.from + cutFrom, to: line.from + cutTo, insert }, ...following],
      selection: { anchor: line.from + cutFrom + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    });
    return true;
  }

  // Shift+Enter로 내려 쓴 부연 설명 줄에서 Enter를 치면 부모 항목의 다음 번호/불릿을 이어 준다.
  const enclosing = enclosingListContext(state, line);
  if (!enclosing) return false;

  if (line.text.trim() === '') {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: '' },
      selection: { anchor: line.from },
      scrollIntoView: true,
      userEvent: 'input',
    });
    return true;
  }

  const lead = indentWidth(line.text);
  if (selFrom < lead) return false;

  const { cutFrom, cutTo } = trimSplitBounds(line.text, lead, selFrom, selTo);
  const { nextHead, following } = nextListContinuation(state, line, enclosing.parentItem);
  const insert = '\n' + nextHead;

  view.dispatch({
    changes: [{ from: line.from + cutFrom, to: line.from + cutTo, insert }, ...following],
    selection: { anchor: line.from + cutFrom + insert.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

// Shift+Enter. 새 번호나 불릿을 붙이지 않고 현재 항목 본문 시작 열에 맞춰 부드럽게 줄을 바꾼다.
function listSoftNewline(view) {
  if (view.composing) return false;

  const { state } = view;
  if (state.selection.ranges.length > 1) return false;

  const range = state.selection.main;
  if (isInFencedCode(state, range.head)) return false;

  const line = state.doc.lineAt(range.head);
  if (state.doc.lineAt(range.anchor).number !== line.number) return false;

  const selFrom = Math.min(range.anchor, range.head) - line.from;
  const selTo = Math.max(range.anchor, range.head) - line.from;

  const item = listItem(line.text);
  if (item && selFrom >= item.contentFrom) {
    const { cutFrom, cutTo } = trimSplitBounds(line.text, item.contentFrom, selFrom, selTo);
    const insert = '\n' + ' '.repeat(item.contentFrom);
    view.dispatch({
      changes: { from: line.from + cutFrom, to: line.from + cutTo, insert },
      selection: { anchor: line.from + cutFrom + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    });
    return true;
  }

  const enclosing = enclosingListContext(state, line);
  if (!enclosing) return false;

  const lead = indentWidth(line.text);
  if (selFrom < lead) return false;

  const { cutFrom, cutTo } = trimSplitBounds(line.text, lead, selFrom, selTo);
  const insert = '\n' + ' '.repeat(lead);
  view.dispatch({
    changes: { from: line.from + cutFrom, to: line.from + cutTo, insert },
    selection: { anchor: line.from + cutFrom + insert.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

// Backspace. 목록 마커 직후에서 누르면 공백 잔여물 없이 마커 단위로 깔끔하게 지운다.
// 체크목록('- [ ] ')은 첫 번에 체크박스('[ ] ')만 벗겨 일반 불릿('- ')으로 바꾸고, 한 번 더 누르면 불릿을 지운다.
function listBackspace(view) {
  if (view.composing) return false;

  const { state } = view;
  if (state.selection.ranges.length > 1) return false;

  const range = state.selection.main;
  if (!range.empty) return false;
  if (isInFencedCode(state, range.head)) return false;

  const line = state.doc.lineAt(range.head);
  const item = listItem(line.text);
  if (!item) return false;

  const offset = range.head - line.from;

  // 들여쓴 목록의 마커 바로 앞('    |- 할일')에서 누르면 공백 한 칸만 깨뜨리는 대신 한 단계 내어쓴다.
  // 커서는 마커 뒤로 넘기지 않고 새로 줄어든 들여쓰기 끝(마커 바로 앞)에 그대로 두어야 연속 Backspace로 계속 당길 수 있다.
  if (item.indent > 0 && offset === item.indent) {
    const plan = planOutdentLine(state, line);
    if (!plan || plan.noop) return false;
    const nextIndent = Math.max(0, item.indent + plan.deltaIndent);
    view.dispatch({
      changes: [{ from: line.from, to: line.from + plan.contentFrom, insert: plan.head }, ...plan.following],
      selection: { anchor: line.from + nextIndent },
      scrollIntoView: true,
      userEvent: 'delete',
    });
    return true;
  }

  if (item.kind === 'bullet' && item.isTask && offset > item.bulletFrom && offset <= item.contentFrom) {
    view.dispatch({
      changes: { from: line.from + item.bulletFrom, to: line.from + item.contentFrom, insert: '' },
      selection: { anchor: line.from + item.bulletFrom },
      scrollIntoView: true,
      userEvent: 'delete',
    });
    return true;
  }

  // 마커 기호 뒤 공백 구간('12. |할일', '- |할일')에서만 마커를 통째로 지운다.
  // '1|2. 할일'이나 '12|. 할일'처럼 숫자를 직접 고치려는 자리에서는 기본 한 글자 지우기에 맡긴다.
  if (offset > item.markerEnd && offset <= item.contentFrom) {
    const following =
      item.kind === 'ordered'
        ? renumberChanges(state, line, item.indent, item.number + 1, item.delimiter, -1)
        : [];
    view.dispatch({
      changes: [{ from: line.from + item.indent, to: line.from + item.contentFrom, insert: '' }, ...following],
      selection: { anchor: line.from + item.indent },
      scrollIntoView: true,
      userEvent: 'delete',
    });
    return true;
  }

  return false;
}

// 인용문('> ')에서의 Enter와 Backspace.
// 빈 '> ' 줄에서는 Enter 한 번으로 곧장 인용문을 빠져나오게 한다.
function blockquoteNewline(view) {
  if (view.composing) return false;

  const { state } = view;
  if (state.selection.ranges.length > 1) return false;

  const range = state.selection.main;
  if (isInFencedCode(state, range.head)) return false;

  const line = state.doc.lineAt(range.head);
  if (state.doc.lineAt(range.anchor).number !== line.number) return false;

  const quote = blockquoteLine(line.text);
  if (!quote) return false;

  const selFrom = Math.min(range.anchor, range.head) - line.from;
  const selTo = Math.max(range.anchor, range.head) - line.from;
  const content = line.text.slice(quote.contentFrom);

  if (content.trim() === '' && line.text.slice(selFrom, selTo).trim() === '') {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: '' },
      selection: { anchor: line.from },
      scrollIntoView: true,
      userEvent: 'input',
    });
    return true;
  }

  if (selFrom <= quote.indent && selTo <= quote.indent) return false;

  const { cutFrom, cutTo } = trimSplitBounds(line.text, quote.contentFrom, selFrom, selTo);
  const insert = '\n' + quote.prefix;
  view.dispatch({
    changes: { from: line.from + cutFrom, to: line.from + cutTo, insert },
    selection: { anchor: line.from + cutFrom + insert.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

function blockquoteBackspace(view) {
  if (view.composing) return false;

  const { state } = view;
  if (state.selection.ranges.length > 1) return false;

  const range = state.selection.main;
  if (!range.empty) return false;
  if (isInFencedCode(state, range.head)) return false;

  const line = state.doc.lineAt(range.head);
  const quote = blockquoteLine(line.text);
  if (!quote) return false;

  const offset = range.head - line.from;
  if (offset > quote.markerEnd && offset <= quote.contentFrom) {
    view.dispatch({
      changes: { from: line.from + quote.indent, to: line.from + quote.contentFrom, insert: '' },
      selection: { anchor: line.from + quote.indent },
      scrollIntoView: true,
      userEvent: 'delete',
    });
    return true;
  }

  return false;
}

// 줄 앞 들여쓰기 공백 끝에 서 있을 때 Backspace를 누르면 한 칸씩 네 번 지우지 않고
// 들여쓰기 단위(최대 4칸)만큼 한 번에 당긴다.
function indentBackspace(view) {
  if (view.composing) return false;

  const { state } = view;
  if (state.selection.ranges.length > 1) return false;

  const range = state.selection.main;
  if (!range.empty) return false;
  if (isInFencedCode(state, range.head)) return false;

  const line = state.doc.lineAt(range.head);
  const offset = range.head - line.from;
  if (offset === 0 || offset !== indentWidth(line.text)) return false;

  const step = ((offset - 1) % INDENT.length) + 1;
  view.dispatch({
    changes: { from: range.head - step, to: range.head, insert: '' },
    selection: { anchor: range.head - step },
    scrollIntoView: true,
    userEvent: 'delete',
  });
  return true;
}

// Ctrl+D(현재 줄 지우기). 번호 목록 한 줄을 지울 때는 뒤따르는 번호도 함께 당겨 순서를 유지한다.
function deleteLineInEditor(view) {
  const { state } = view;
  if (state.selection.ranges.length === 1 && !isInFencedCode(state, state.selection.main.head)) {
    const range = state.selection.main;
    const line = state.doc.lineAt(range.head);
    if (state.doc.lineAt(range.anchor).number === line.number) {
      const item = orderedItem(line.text);
      if (item) {
        const following = renumberChanges(state, line, item.indent, item.number + 1, item.delimiter, -1);
        if (following.length > 0) {
          const col = range.head - line.from;
          const hasNext = line.number < state.doc.lines;
          const delFrom = hasNext ? line.from : Math.max(0, line.from - 1);
          const delTo = hasNext ? line.to + 1 : line.to;

          const tr = state.update({
            changes: [{ from: delFrom, to: delTo, insert: '' }, ...following],
          });
          const targetLineNumber = Math.min(line.number, tr.state.doc.lines);
          const targetLine = tr.state.doc.line(targetLineNumber);
          const cursor = targetLine.from + Math.min(col, targetLine.length);

          view.dispatch({
            changes: tr.changes,
            selection: { anchor: cursor },
            scrollIntoView: true,
            userEvent: 'delete',
          });
          return true;
        }
      }
    }
  }
  return deleteLine(view);
}

// 앱 색과 글꼴을 따르게 한다. CSS 변수를 그대로 쓰므로 다크 모드도 함께 따라온다.
const appTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '15px',
    color: 'var(--ink)',
    backgroundColor: 'transparent',
  },
  '.cm-content': {
    fontFamily: "'Malgun Gothic', 'Segoe UI', system-ui, sans-serif",
    lineHeight: '1.75',
    padding: '16px 18px',
    caretColor: 'var(--ink)',
  },
  '.cm-scroller': { overflow: 'auto' },
  '&.cm-focused': { outline: 'none' },
  '.cm-line': { padding: '0' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--select)',
  },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ink)' },
  '.cm-placeholder': { color: 'var(--ink-faint)' },

  // 찾기 패널(Ctrl+F). CodeMirror 기본 모습은 이 앱과 겉돌기 때문에 상태바와 같은 결로 맞춘다.
  '.cm-panels': { backgroundColor: 'var(--paper)', color: 'var(--ink)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--line)' },
  '.cm-search': {
    padding: '6px 8px',
    fontSize: '12px',
    fontFamily: "'Malgun Gothic', 'Segoe UI', system-ui, sans-serif",
  },
  '.cm-search label': { color: 'var(--ink-soft)' },
  '.cm-search input': {
    fontFamily: 'inherit',
    fontSize: '12px',
    padding: '2px 6px',
    border: '1px solid var(--line)',
    borderRadius: '3px',
    backgroundColor: 'var(--paper)',
    color: 'var(--ink)',
  },
  '.cm-search input:focus': { outline: '1px solid var(--accent)' },
  // 기본 버튼은 그라데이션 배경을 깔고 온다. 종이 같은 화면에 어울리지 않아 걷어낸다.
  '.cm-search button, .cm-button': {
    fontFamily: 'inherit',
    fontSize: '11.5px',
    padding: '2px 8px',
    border: '1px solid var(--line)',
    borderRadius: '3px',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    color: 'var(--ink-soft)',
    cursor: 'pointer',
  },
  '.cm-search button:hover, .cm-button:hover': { backgroundColor: 'var(--hover)', color: 'var(--accent)' },
  // 찾은 낱말은 한눈에 들어와야 한다. 글자색까지 고정하는 이유는 어두운 화면에서
  // 밝은 글자가 주황 바탕에 묻히기 때문이다.
  '.cm-searchMatch': { backgroundColor: 'var(--match)', color: 'var(--match-ink)' },
  // 지금 보고 있는 한 곳은 테두리로 한 번 더 구분한다.
  '.cm-searchMatch-selected': {
    backgroundColor: 'var(--match)',
    color: 'var(--match-ink)',
    outline: '1px solid var(--match-ink)',
  },
});

// markdown() 래퍼를 그대로 부르면 쓰지도 않는 HTML·CSS·JS 파서와 태그 자동완성(@codemirror/autocomplete 등 약 200KB)이
// 통째로 번들에 딸려 오고 '<'를 칠 때마다 태그 자동완성 창이 뜬다. GFM 마크다운 파서와 링크 붙여넣기만 가볍게 묶어 쓴다.
// SetextHeading을 빼는 이유는 '---' 구분선을 그을 때마다 윗줄이 제목으로 튀는 현상을 막기 위해서다.
const noteMarkdown = new LanguageSupport(
  new Language(
    markdownLanguage.data,
    markdownLanguage.parser.configure([{ remove: ['SetextHeading'] }]),
    [],
    'markdown'
  ),
  [pasteURLAsLink]
);

export function createEditor(parent, options = {}) {
  const { onChange, placeholder: placeholderText = '' } = options;

  // 메모를 열 때마다 state를 새로 만들어 끼우므로(setText 참고) 확장 목록은 따로 둔다.
  // 확장은 값일 뿐이라 state가 바뀌어도 그대로 다시 쓸 수 있고, 한 번만 만들어 두면
  // 메모를 넘길 때마다 마크다운 파서와 테마를 다시 지을 일이 없다.
  const extensions = [
    history(),
    drawSelection(),
    // Ctrl+D로 같은 낱말을 여러 개 고르려면 이것이 있어야 한다. CodeMirror는 기본적으로
    // 선택을 하나로 접기 때문에, 켜 두지 않으면 두 번째 Ctrl+D부터 아무 일도 일어나지 않는다.
    EditorState.allowMultipleSelections.of(true),
    highlightActiveLine(),
    // Tab을 편집기가 가져간다. 묶어 두지 않으면 CodeMirror 기본대로 포커스가 밖으로 빠져나간다.
    indentUnit.of(INDENT),
    // 표·목록·인용문에서는 Tab, Enter, Shift+Enter, Backspace를 여기서 먼저 잡는다.
    // 해당하지 않으면 false를 돌려주므로 뒤따르는 기본 동작(indentWithTab, defaultKeymap)이 그대로 산다.
    // 표를 목록보다 앞에 두는 이유는 표 안의 Tab이 칸 이동이어야 하기 때문이다.
    keymap.of([
      { key: 'Tab', run: tableNextCell },
      { key: 'Shift-Tab', run: tablePrevCell },
      { key: 'Tab', run: indentListItem },
      { key: 'Shift-Tab', run: outdentListItem },
      { key: 'Enter', run: tableNewRow },
      { key: 'Enter', run: listNewline },
      { key: 'Enter', run: blockquoteNewline },
      { key: 'Shift-Enter', run: listSoftNewline },
      { key: 'Backspace', run: listBackspace },
      { key: 'Backspace', run: blockquoteBackspace },
      { key: 'Backspace', run: indentBackspace },
      { key: 'Mod-Enter', run: tableNewRow },
      indentWithTab,
      { key: 'Mod-b', run: toggleBold },
      { key: 'Mod-d', run: deleteLineInEditor },
    ]),
    // 메모 안에서 찾기(Ctrl+F). 목록 패널의 검색은 "메모 찾기"이고 이쪽은 "메모 안에서 찾기"다.
    // 긴 메모에서는 이것이 없으면 눈으로 훑는 수밖에 없다.
    search({ top: true }),
    // Escape는 여기서 먼저 잡아야 찾기 패널이 닫힌다. defaultKeymap보다 앞에 둔 이유다.
    keymap.of(searchKeymap),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    noteMarkdown,
    syntaxHighlighting(markdownHighlight),
    EditorView.lineWrapping,
    // 맞춤법 검사를 끈다. Electron은 기본으로 켜 두는데(webPreferences.spellcheck 기본 true),
    // 메모에 빨간 물결선이 깔리기만 하고 한글에는 도움이 되지 않는다.
    EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
    appTheme,
    cmPlaceholder(placeholderText),
    // setText는 state를 통째로 갈아 끼우는데, 그 길에서는 이 listener가 불리지 않는다.
    // 메모를 여는 것만으로 "고쳤다"고 판단해 저장이 도는 일이 없는 이유다.
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      if (onChange) onChange(view.state.doc.toString());
    }),
  ];

  const view = new EditorView({ parent, state: EditorState.create({ doc: '', extensions }) });

  return {
    getText: () => view.state.doc.toString(),

    // 메모를 열 때 쓴다. 커서와 스크롤을 맨 위로 되돌린다.
    //
    // 내용만 갈아 끼우지 않고 state를 통째로 새로 만드는 이유는 되돌리기 기록에 있다.
    // 바꿔 끼우는 것을 dispatch로 보내면 그 교체가 되돌리기에 쌓인다. 그러면 메모를 연 직후
    // Ctrl+Z가 방금 연 메모를 직전 메모 내용으로 되돌려 놓고, 뒤이어 자동저장이 돌아
    // 이 메모 파일에 저 메모 내용이 쓰인다. 교체를 기록하지 않게만 해도(addToHistory) 모자란다.
    // 이전 메모에서 지운 글자가 새 문서 좌표로 옮겨 붙은 채 남아, Ctrl+Z 때 끼어들기 때문이다.
    // 되돌리기는 메모 하나 안에서만 뜻이 있으므로 기록째로 버린다. state가 바뀌면 그 안에 있던
    // 되돌리기 기록도 함께 사라진다.
    setText(text) {
      view.setState(EditorState.create({ doc: text, extensions }));
      view.scrollDOM.scrollTop = 0;
    },

    // AI 답변을 현재 메모에 반영할 때 쓴다. setText와 달리 편집 트랜잭션으로 넣어야
    // Ctrl+Z 한 번으로 수정 전 메모로 되돌아갈 수 있고 onChange 자동저장도 그대로 돈다.
    replaceAll(text) {
      const next = typeof text === 'string' ? text : '';
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next },
        selection: EditorSelection.cursor(next.length),
        scrollIntoView: true,
        userEvent: 'input',
      });
    },

    appendText(text) {
      const chunk = typeof text === 'string' ? text : '';
      if (!chunk) return;
      const current = view.state.doc.toString();
      const trimmedEnd = current.replace(/\s+$/, '');
      const insert = trimmedEnd === '' ? chunk : `${trimmedEnd}\n\n${chunk}`;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert },
        selection: EditorSelection.cursor(insert.length),
        scrollIntoView: true,
        userEvent: 'input',
      });
    },

    focus: () => view.focus(),
    hasFocus: () => view.hasFocus,
    contains: (node) => view.dom.contains(node),
  };
}
