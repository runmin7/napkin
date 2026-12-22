// 메모와 마크다운 문서를 읽기용 HTML로 옮긴다.
// 결과는 어디에도 저장하지 않는다. 보여 줄 때마다 여기서 다시 만들고 쓰고 버린다.

const { marked } = require('marked');

marked.setOptions({
  gfm: true,
  // 메모는 줄을 바꾼 대로 보이는 편이 자연스럽다. 마크다운 표준은 빈 줄이 있어야 문단을 나누지만
  // 메모장에서 그 규칙을 그대로 적용하면 쓴 대로 보이지 않는다.
  breaks: true,
});

// 마크다운에는 문단 바로 아래 ---를 그으면 그 문단이 통째로 제목이 되는 문법(Setext)이 있다.
// 메모에서는 ---를 구분선으로 긋는 일이 훨씬 잦은데, 그때마다 위에 쓴 글이 전부 제목으로 튄다.
// 편집 화면도 같은 이유로 이 문법을 빼 두었다(editor-engine.js의 remove: SetextHeading).
// 두 화면이 같은 글을 다르게 읽으면 안 되므로 여기서도 막는다.
function detachRuleLines(text) {
  const lines = text.split('\n');
  const out = [];
  let inFence = false;

  for (const line of lines) {
    // 코드 블록 안의 ---는 글이 아니라 내용이다. 한 글자도 건드리지 않는다.
    if (/^ {0,3}(```|~~~)/.test(line)) inFence = !inFence;

    // 네 칸 이상 들여쓴 줄은 그 자체가 코드라서 제목 문법이 되지 않는다. 그래서 세 칸까지만 본다.
    const isRule = !inFence && /^ {0,3}(-{3,}|={3,})\s*$/.test(line);
    const stuckToParagraph = out.length > 0 && out[out.length - 1].trim() !== '';
    if (isRule && stuckToParagraph) out.push('');

    out.push(line);
  }
  return out.join('\n');
}

marked.use({ hooks: { preprocess: detachRuleLines } });

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function unescapeAttr(text) {
  return String(text)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// 파일 첫머리가 --- 로 열리고 닫히며, 그 안이 YAML 키:값 모양일 때만 프론트매터로 인정한다.
// 일반 구분선(---)으로 감싼 평문을 프론트매터로 잘못 읽지 않도록 줄 모양을 함께 검사한다.
function parseFrontmatter(text) {
  if (typeof text !== 'string' || !text.startsWith('---')) return null;
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return null;

  const lines = match[1].split(/\r?\n/);
  const fields = [];
  let hasKey = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const kv = /^([A-Za-z0-9가-힣_.-]+)\s*:\s*(.*)$/.exec(line);
    if (kv) {
      hasKey = true;
      let val = kv[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1).trim();
      }
      fields.push({ key: kv[1], value: val });
    } else if (!/^\s+/.test(line) && !/^-\s+/.test(trimmed)) {
      return null;
    }
  }

  if (!hasKey) return null;
  return {
    fields,
    body: text.slice(match[0].length),
  };
}

function renderFrontmatterHtml(fields) {
  const visible = fields.filter((f) => f.value !== '' && f.value !== '|' && f.value !== '>');
  if (visible.length === 0) return '';
  const rows = visible
    .map(
      (f) =>
        `<div class="md-fm-row"><dt>${escapeHtml(f.key)}</dt><dd>${escapeHtml(f.value)}</dd></div>`
    )
    .join('');
  return `<dl class="md-frontmatter">${rows}</dl>`;
}

function rewriteImages(html, resolveImageUrl) {
  if (typeof resolveImageUrl !== 'function') return html;
  return html.replace(/<img\b([^>]*?)>/gi, (full, attrs) => {
    const srcMatch = /\bsrc=(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    if (!srcMatch) return full;
    const rawSrc = unescapeAttr(srcMatch[1] !== undefined ? srcMatch[1] : srcMatch[2]).trim();
    if (/^data:image\//i.test(rawSrc)) return full;

    const resolved = resolveImageUrl(rawSrc);
    if (!resolved) {
      // 외부 추적 이미지나 폴더 밖 경로는 로드하지 못하게 src를 제거한다.
      return `<img${attrs.replace(/\bsrc=(?:"[^"]*"|'[^']*')/i, 'data-blocked-src=""')}>`;
    }
    const safeAttr = `src="${escapeHtml(resolved)}"`;
    return `<img${attrs.replace(/\bsrc=(?:"[^"]*"|'[^']*')/i, safeAttr)}>`;
  });
}

function renderMarkdown(content) {
  return marked.parse(content);
}

// 추적 폴더 안의 .md 문서 전용 변환. 상단 YAML 프론트매터를 정돈해 보여 주고,
// 문서 옆에 함께 있는 상대 경로 이미지를 해당 추적 폴더 범위 안에서만 file:// 주소로 연결한다.
function renderDocMarkdown(content, { resolveImageUrl } = {}) {
  const fm = parseFrontmatter(content);
  const headHtml = fm ? renderFrontmatterHtml(fm.fields) : '';
  const bodyMd = fm ? fm.body : content;
  const bodyHtml = rewriteImages(marked.parse(bodyMd), resolveImageUrl);
  return headHtml + bodyHtml;
}

module.exports = { renderMarkdown, parseFrontmatter, renderDocMarkdown };
