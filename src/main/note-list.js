// 목록 패널에 보낼 목록을 만든다. 검색어도 여기서 들고 있는다.
//
// 검색은 메인에서 한다. 화면 쪽에서 거르려면 모든 메모의 본문을 매번 넘겨야 하는데,
// 그 비용이 메모 수에 그대로 비례한다.

const { settings } = require('./settings-store');
const { readNotes, noteIdsByRecency } = require('./note-store');
const { getMessageCount } = require('./ai-store');

let listQuery = '';

function setQuery(query) {
  listQuery = typeof query === 'string' ? query.trim() : '';
}

// 목록은 즐겨찾기가 위, 나머지가 아래. 즐겨찾기는 별을 누른 순서로 자리가 고정된다.
// pendingEdit은 아직 저장되지 않은 편집 내용이다. 그것까지 넣어야 방금 친 글자가 검색에 걸린다.
function buildList(pendingEdit) {
  const favSet = new Set(settings.favorites);
  const viewSet = new Set(settings.viewOnlyNotes);
  const needle = listQuery ? listQuery.toLowerCase() : '';

  const rawNotes = readNotes(pendingEdit);
  const notes = [];
  for (const note of rawNotes) {
    if (needle && !note.title.toLowerCase().includes(needle) && !note.content.toLowerCase().includes(needle)) {
      continue;
    }
    notes.push({
      id: note.id,
      title: note.title,
      mtime: note.mtime,
      favorite: favSet.has(note.id),
      shortcut: settings.noteShortcuts[note.id] || null,
      viewOnly: viewSet.has(note.id),
      aiCount: getMessageCount(note.id),
    });
  }

  const byId = new Map(notes.map((n) => [n.id, n]));
  const favorites = settings.favorites.map((id) => byId.get(id)).filter(Boolean);
  const others = notes.filter((n) => !n.favorite).sort((a, b) => b.mtime - a.mtime);
  return { favorites, others, query: listQuery };
}

// 화면 목록과 같은 순서. 즐겨찾기가 위(별을 누른 순서), 나머지가 수정일시 최신순이다.
// buildList()와 같은 규칙이어야 Ctrl+PageUp/PageDown이 눈에 보이는 대로 움직인다.
function noteIdsInListOrder() {
  const recent = noteIdsByRecency();
  const recentSet = new Set(recent);
  const favorite = new Set(settings.favorites);
  const favorites = settings.favorites.filter((id) => recentSet.has(id));
  return [...favorites, ...recent.filter((id) => !favorite.has(id))];
}

module.exports = { setQuery, buildList, noteIdsInListOrder };
