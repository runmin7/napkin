// 메모별 AI 대화 이력을 디스크에 읽고 쓰는 곳.
//
// 모든 대화를 settings.json 하나에 몰아넣으면 대화가 쌓일수록 설정 읽기와 저장이 무거워진다.
// 메모 하나마다 ai-chats/<메모id>.json 하나를 두면 지금 보고 있는 메모의 대화만 건드리면 되고,
// 메모를 지울 때도 그 짝 파일만 함께 치우면 끝난다.

const fs = require('fs');
const path = require('path');
const { getAiChatsDir, listNoteFiles } = require('./paths');
const { isNoteId } = require('./note-store');
const { writeAtomic } = require('./atomic-write');

// 목록 패널이 그려질 때마다 모든 대화 JSON을 열지 않도록 메시지 개수를 기억해 둔다.
const countCache = new Map();
let countsPrimed = false;

function chatPath(noteId) {
  return path.join(getAiChatsDir(), `${noteId}.json`);
}

function makeMessageId() {
  return `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function sanitizeMessage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.role !== 'user' && raw.role !== 'assistant') return null;
  if (typeof raw.content !== 'string' || raw.content.trim() === '') return null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : makeMessageId(),
    role: raw.role,
    content: raw.content,
    provider: typeof raw.provider === 'string' ? raw.provider : '',
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    ...(typeof raw.elapsedMs === 'number' ? { elapsedMs: raw.elapsedMs } : {}),
  };
}

function readChatFile(noteId) {
  if (!isNoteId(noteId)) return [];
  const target = chatPath(noteId);
  if (!fs.existsSync(target)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    const list = parsed && Array.isArray(parsed.messages) ? parsed.messages : [];
    return list.map(sanitizeMessage).filter(Boolean);
  } catch (err) {
    console.warn(`AI 대화 이력을 읽지 못했습니다 (${noteId}):`, err.message);
    return [];
  }
}

function saveMessages(noteId, messages) {
  if (!isNoteId(noteId)) return false;
  const clean = messages.map(sanitizeMessage).filter(Boolean);

  if (clean.length === 0) {
    removeChatFile(noteId);
    return true;
  }

  const payload = {
    noteId,
    updatedAt: Date.now(),
    messages: clean,
  };
  const failure = writeAtomic(chatPath(noteId), JSON.stringify(payload, null, 2), 'AI 대화 저장 실패');
  if (failure) return false;

  countCache.set(noteId, clean.length);
  return true;
}

function removeChatFile(noteId) {
  if (!isNoteId(noteId)) return;
  countCache.delete(noteId);
  try {
    const target = chatPath(noteId);
    if (fs.existsSync(target)) fs.unlinkSync(target);
  } catch {
    /* 이미 지워졌거나 잠긴 파일은 다음 정리 때 치운다 */
  }
}

function primeCountsIfNeeded() {
  if (countsPrimed) return;
  countsPrimed = true;

  let files;
  try {
    files = fs.readdirSync(getAiChatsDir()).filter((f) => f.endsWith('.txt.json'));
  } catch {
    return;
  }

  for (const file of files) {
    const noteId = file.slice(0, -'.json'.length);
    if (!isNoteId(noteId)) continue;
    const msgs = readChatFile(noteId);
    if (msgs.length > 0) countCache.set(noteId, msgs.length);
  }
}

function getHistory(noteId) {
  if (!isNoteId(noteId)) return [];
  const messages = readChatFile(noteId);
  if (messages.length > 0) countCache.set(noteId, messages.length);
  else countCache.delete(noteId);
  return messages;
}

function getMessageCount(noteId) {
  if (!isNoteId(noteId)) return 0;
  primeCountsIfNeeded();
  return countCache.get(noteId) || 0;
}

function appendExchange(noteId, { question, answer, provider, elapsedMs }) {
  if (!isNoteId(noteId)) return { ok: false, messages: [] };
  const current = readChatFile(noteId);
  const now = Date.now();
  const userMsg = {
    id: makeMessageId(),
    role: 'user',
    content: question,
    provider,
    createdAt: now - (elapsedMs || 0),
  };
  const assistantMsg = {
    id: makeMessageId(),
    role: 'assistant',
    content: answer,
    provider,
    createdAt: now,
    elapsedMs: elapsedMs || 0,
  };
  const next = [...current, userMsg, assistantMsg];
  const saved = saveMessages(noteId, next);
  return { ok: saved, userMsg, assistantMsg, messages: next };
}

function deleteMessage(noteId, messageId) {
  if (!isNoteId(noteId) || typeof messageId !== 'string') return [];
  const current = readChatFile(noteId);
  const next = current.filter((m) => m.id !== messageId);
  saveMessages(noteId, next);
  return next;
}

function clearHistory(noteId) {
  if (!isNoteId(noteId)) return [];
  removeChatFile(noteId);
  return [];
}

// 탐색기에서 이미 지워진 메모에 딸린 대화 파일을 정리한다.
function pruneOrphanChats() {
  const notes = listNoteFiles();
  if (!notes) return;
  const alive = new Set(notes);

  let files;
  try {
    files = fs.readdirSync(getAiChatsDir()).filter((f) => f.endsWith('.txt.json'));
  } catch {
    return;
  }

  for (const file of files) {
    const noteId = file.slice(0, -'.json'.length);
    if (!alive.has(noteId)) removeChatFile(noteId);
  }
}

function resetAiStoreCache() {
  countCache.clear();
  countsPrimed = false;
}

module.exports = {
  getHistory,
  getMessageCount,
  appendExchange,
  deleteMessage,
  clearHistory,
  removeChatFile,
  pruneOrphanChats,
  resetAiStoreCache,
};
