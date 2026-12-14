// 마크다운 목록·인용 문법만 다루는 순수 함수 모음.
//
// md-table.js와 짝이 되는 파일이다. CodeMirror를 모르고, 줄 하나(문자열)를 받아
// 목록이나 인용의 어떤 줄인지 가려내는 일만 한다. 편집기에 붙이는 일은 editor-engine이 한다.
//
// 줄을 문법 트리가 아니라 글자로 판정하는 것도 md-table과 같은 이유다. 도와야 할
// 순간은 목록을 쓰고 있는 도중이고, 그때의 문서는 아직 문법이 다 맞지 않는다.

// 번호 항목. '2. 내용'과 '2) 내용'을 모두 받는다.
// 마커 뒤에 반드시 공백이 하나 이상 있어야 목록으로 본다. 공백 없는 '2026.'이나 '3.14',
// '1.'을 치다 만 줄까지 목록으로 잡으면 날짜·숫자를 고칠 때 줄이 통째로 지워진다.
// 이어쓰기가 만들어 놓는 빈 항목도 늘 '2. '(뒤 공백 포함)이므로 Tab·Enter·Backspace가 그대로 듣는다.
// 자릿수를 아홉 자리로 끊는 것은 CommonMark 규격과 같다.
const ORDERED_ITEM = /^( *)(\d{1,9})([.)])( +)/;

// 불릿 항목. Tab이 만드는 것은 -뿐이지만, 손으로 * 나 +를 쓴 줄도 다룰 수 있어야 한다.
// 마찬가지로 마커 뒤 공백을 요구해 '-', '---', '-500원' 같은 줄이 목록으로 오판되지 않게 한다.
const BULLET_ITEM = /^( *)([-*+])( +)/;

// 구분선('- - -', '* * *', '_ _ _' 등). 공백이 섞인 구분선은 겉모습이 '- '로 시작하므로
// 불릿보다 먼저 걸러 내야 Enter가 다음 줄에 불릿을 달지 않는다.
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;

// 체크목록(- [ ] 또는 - [x]). 불릿과 공백 뒤에 바로 이어질 때만 인식한다.
// 붙여 넣은 '- [ ]'(끝 공백 없음)도 빈 체크목록으로 알아봐야 Enter로 깔끔히 빠져나올 수 있다.
const TASK_MARKER = /^\[([ xX])\]( +|$)/;

// 인용문('> 내용', '>> 내용', 빈 '> '). '>100만원'이나 '>= 50%' 같은 비교 표기를 건드리지 않도록
// '>' 뒤에 공백이 있거나 줄 끝일 때만 인용문으로 본다.
const BLOCKQUOTE_LINE = /^( {0,3})((?:> *)*>)( +|$)/;

const LEADING_SPACE = /^ */;

// 번호를 되살릴 때 참고할 앞 항목이 없으면 이 기호를 쓴다.
export const DEFAULT_DELIMITER = '.';

// 줄 앞 공백의 칸 수. 같은 깊이의 항목인지 가리는 데 쓴다.
export function indentWidth(line) {
  return LEADING_SPACE.exec(line)[0].length;
}

export function isBlankLine(line) {
  return line.trim() === '';
}

export function isThematicBreak(line) {
  return THEMATIC_BREAK.test(line);
}

// 번호 항목이면 그 생김새를 돌려준다. 아니면 null.
// 오프셋은 줄 첫 글자를 0으로 센다.
export function orderedItem(line) {
  const match = ORDERED_ITEM.exec(line);
  if (!match) return null;

  const [all, lead, digits, delimiter] = match;
  const numberTo = lead.length + digits.length;
  return {
    kind: 'ordered',
    indent: lead.length,
    number: Number(digits),
    delimiter,
    // 숫자가 차지하는 구간의 끝. 번호만 다시 매길 때 [indent, numberTo)를 갈아끼운다.
    numberTo,
    // 구분 기호('.' 또는 ')') 직후 위치. Backspace가 숫자 편집('12.' → '1.')을 가로채지 않게 가른다.
    markerEnd: numberTo + delimiter.length,
    // 마커와 뒤따르는 공백을 지난 자리. 내용이 시작하는 곳이다.
    contentFrom: all.length,
  };
}

// 불릿 항목(체크목록 포함)이면 그 생김새를 돌려준다. 아니면 null.
export function bulletItem(line) {
  if (isThematicBreak(line)) return null;

  const match = BULLET_ITEM.exec(line);
  if (!match) return null;

  const indent = match[1].length;
  const marker = match[2];
  const bulletFrom = match[0].length;
  const task = TASK_MARKER.exec(line.slice(bulletFrom));

  return {
    kind: 'bullet',
    indent,
    // 깊이를 옮길 때 이 글자를 그대로 쓴다. 마커가 달라지면 마크다운에서 별개 목록이 된다.
    marker,
    markerEnd: indent + marker.length,
    // 불릿과 뒤 공백만 지난 자리('- ' 끝). 체크박스만 먼저 지울 때 여기까지 남긴다.
    bulletFrom,
    isTask: Boolean(task),
    taskChecked: task ? task[1] !== ' ' : false,
    contentFrom: task ? bulletFrom + task[0].length : bulletFrom,
  };
}

// 번호 항목 또는 불릿 항목이면 돌려준다. 아니면 null.
export function listItem(line) {
  return orderedItem(line) || bulletItem(line);
}

// 인용문 줄이면 그 생김새를 돌려준다. 아니면 null.
export function blockquoteLine(line) {
  const match = BLOCKQUOTE_LINE.exec(line);
  if (!match) return null;

  const [all, lead, rawMarkers] = match;
  // 다음 줄에 이어 붙일 때는 '> ' 또는 '>> '처럼 깔끔한 표준 꼴로 맞춘다.
  const compactMarkers = rawMarkers.replace(/ +/g, ' ');
  return {
    indent: lead.length,
    markerEnd: lead.length + rawMarkers.length,
    prefix: lead + compactMarkers + ' ',
    contentFrom: all.length,
  };
}
