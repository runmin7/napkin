// 로컬에 설치된 터미널 AI(gemini, claude, agy)를 단건으로 실행하고 응답을 받아오는 곳.
//
// 메모 본문과 질문에는 줄바꿈·따옴표·파이프(|)·퍼센트(%) 같은 글자가 늘 섞인다.
// 이것을 명령줄 인자로 넘기면 Windows cmd 길이 제한(8,191자)에 걸리거나 특수문자 해석이 깨진다.
// 그래서 명령줄에는 고정된 옵션만 두고, 본문과 질문은 전부 표준 입력(stdin)으로 흘려보낸다.

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { AI_WORKDIR } = require('./paths');
const { DEFAULT_TIMEOUT_SEC } = require('./settings-store');

const PROVIDER_META = {
  gemini: {
    label: 'Gemini',
    defaultCommand: 'gemini',
    buildArgs: (model) => {
      // --skip-trust로 ai-workdir/.gemini/settings.json(IDE 연동 비활성화)을 적용하고,
      // -e none으로 불필요한 확장·IDE 플러그인 로딩을 건너뛰어 속도와 안정성을 높인다.
      const args = [
        '--skip-trust',
        '-e',
        'none',
        '-p',
        '위 입력의 지시와 질문에 한국어로 명확하게 답변해 주세요.',
        '-o',
        'text',
      ];
      if (model) args.push('-m', model);
      return args;
    },
  },
  claude: {
    label: 'Claude',
    defaultCommand: 'claude',
    buildArgs: (model) => {
      // --tools ""로 주변 파일 탐색이나 권한 승인 대기를 원천 차단한다.
      const args = ['-p', '--output-format', 'text', '--tools', '', '--no-session-persistence'];
      if (model) args.push('--model', model);
      return args;
    },
  },
  agy: {
    label: 'AGY',
    defaultCommand: 'agy',
    buildArgs: (model) => {
      // 메모 안의 '/문구'가 CLI 슬래시 명령으로 해석되지 않게 막는다.
      const args = ['-p', '--output-format', 'text', '--disable-slash-commands'];
      if (model) args.push('--model', model);
      return args;
    },
  },
};

// 시작프로그램으로 조용히 켜진 앱은 터미널보다 PATH가 좁을 수 있다.
// 흔히 CLI가 깔리는 사용자 경로를 보태 두어 터미널에서는 되는데 앱에서는 못 찾는 일을 줄인다.
function buildAugmentedEnv() {
  const env = { ...process.env };
  const extraDirs = [
    process.env.APPDATA && path.join(process.env.APPDATA, 'npm'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'agy', 'bin'),
    process.env.NVM_SYMLINK,
    'C:\\nvm4w\\nodejs',
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'nodejs'),
  ].filter(Boolean);

  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'Path';
  const current = env[pathKey] || '';
  const lowerCurrent = current.toLowerCase();
  const missing = extraDirs.filter((dir) => !lowerCurrent.includes(dir.toLowerCase()) && fs.existsSync(dir));

  if (missing.length > 0) {
    env[pathKey] = `${current}${current.endsWith(';') ? '' : ';'}${missing.join(';')}`;
  }

  // IDE 내부 터미널 등에서 물려받은 환경변수가 있으면 Gemini CLI가 IDE 워크스페이스 불일치 에러를 낸다.
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GEMINI_CLI_IDE_')) {
      delete env[key];
    }
  }

  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.NO_COLOR = '1';
  env.FORCE_COLOR = '0';
  env.CI = '1';
  env.PYTHONIOENCODING = 'utf-8';
  return env;
}

// ANSI 색상·커서 제어 시퀀스를 걷어낸다.
function stripAnsi(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '')
    .replace(/\r\n/g, '\n');
}

// Windows의 where.exe는 확장자 없는 셸 스크립트(Git Bash용)를 첫 줄에 내놓기도 한다.
// 실제로 Windows가 바로 실행할 수 있는 .exe → .cmd → .bat 순서로 고른다.
function pickWindowsExecutable(candidates) {
  const order = ['.exe', '.cmd', '.bat', '.com'];
  for (const ext of order) {
    const hit = candidates.find((p) => p.toLowerCase().endsWith(ext) && fs.existsSync(p));
    if (hit) return hit;
  }
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function resolveExecutable(commandInput, env) {
  return new Promise((resolve) => {
    const trimmed = (commandInput || '').trim().replace(/^"(.*)"$/, '$1');
    if (!trimmed) {
      resolve(null);
      return;
    }

    // 경로가 직접 적혀 있으면 디스크만 확인하고 바로 끝낸다.
    if (trimmed.includes('\\') || trimmed.includes('/') || path.isAbsolute(trimmed)) {
      if (fs.existsSync(trimmed)) {
        resolve(trimmed);
        return;
      }
      const withExts = ['.exe', '.cmd', '.bat'].map((ext) => `${trimmed}${ext}`);
      resolve(pickWindowsExecutable(withExts));
      return;
    }

    execFile('where.exe', [trimmed], { env, windowsHide: true, timeout: 3000 }, (err, stdout) => {
      if (err || !stdout) {
        resolve(null);
        return;
      }
      const lines = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      resolve(pickWindowsExecutable(lines));
    });
  });
}

// .cmd 배치 파일은 Node 20+ 보안 패치 이후 직접 spawn하면 EINVAL이 난다.
// 고정 옵션만 넘기고 사용자 입력은 전부 stdin으로만 보내므로 cmd.exe 래핑이 안전하다.
function spawnCliProcess(resolvedPath, args, env) {
  const lower = resolvedPath.toLowerCase();
  const isBatch = lower.endsWith('.cmd') || lower.endsWith('.bat');

  if (!isBatch) {
    return spawn(resolvedPath, args, {
      cwd: AI_WORKDIR,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }

  const quoteArg = (arg) => {
    if (arg === '') return '""';
    if (!/[\s"&|<>^()]/.test(arg)) return arg;
    return `"${arg.replace(/"/g, '""')}"`;
  };
  const cmdLine = `"${resolvedPath}" ${args.map(quoteArg).join(' ')}`;

  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], {
    cwd: AI_WORKDIR,
    env,
    windowsHide: true,
    windowsVerbatimArguments: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  try {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.on('error', () => {
      try {
        child.kill();
      } catch {
        /* 이미 종료됨 */
      }
    });
  } catch {
    try {
      child.kill();
    } catch {
      /* 이미 종료됨 */
    }
  }
}

function classifyFailure(label, combinedOutput) {
  const sample = (combinedOutput || '').toLowerCase();

  if (
    /auth|login|sign[\s-]?in|unauthenticated|unauthorized|api[\s_-]?key|credential|not logged in|token.*expired|인증|로그인/.test(
      sample
    )
  ) {
    return {
      errorCode: 'AUTH_REQUIRED',
      message: `로컬 ${label} CLI 로그인이 되어 있지 않거나 인증이 만료되었습니다. 터미널에서 먼저 로그인 상태를 확인하거나 AI 설정에서 다른 AI로 변경해 주세요.`,
    };
  }

  if (/model.*not found|invalid model|unknown model|unknown option|unrecognized|invalid argument|bad flag/.test(sample)) {
    return {
      errorCode: 'INVALID_CONFIG',
      message: `${label} 설정의 모델명 또는 실행 옵션이 올바르지 않습니다. AI 설정 창에서 모델 지정 칸을 비우거나 다시 확인해 주세요.`,
    };
  }

  if (/quota|rate[\s_-]?limit|429|enotfound|etimedout|econnrefused|network|fetch failed|overloaded|503/.test(sample)) {
    return {
      errorCode: 'NETWORK_OR_QUOTA',
      message: `${label} 응답 대기 중 네트워크 오류 또는 사용량 한도 초과가 발생했습니다. 잠시 후 다시 시도하거나 다른 AI를 선택해 주세요.`,
    };
  }

  return {
    errorCode: 'EXEC_FAILED',
    message: `${label} CLI에서 응답을 가져오지 못했습니다. 로컬 터미널에서 해당 명령어가 정상 동작하는지 또는 AI 설정을 다시 확인해 주세요.`,
  };
}

// 설정된 contextTurns(최근 질문·답변 세트 수)만큼만 이전 대화를 추려 프롬프트를 조립한다.
const MAX_HISTORY_CHARS = 18000;

function selectRecentHistory(history, contextTurns) {
  const turns = Math.max(0, Math.min(20, Number(contextTurns) || 0));
  if (turns === 0 || !Array.isArray(history) || history.length === 0) return [];

  // 1건(턴)은 질문+답변 한 쌍(최대 2개 메시지)에 해당한다.
  const maxMessages = turns * 2;
  const sliced = history.slice(-maxMessages);

  const picked = [];
  let totalChars = 0;
  for (let i = sliced.length - 1; i >= 0; i -= 1) {
    const msg = sliced[i];
    const len = (msg.content || '').length;
    if (picked.length > 0 && totalChars + len > MAX_HISTORY_CHARS) break;
    picked.unshift(msg);
    totalChars += len;
  }
  return picked;
}

function buildPromptPayload({ provider, noteSnapshot, history, contextTurns, question }) {
  const sections = [
    "당신은 '빠른 메모' 앱의 메모 작성·수정 도우미입니다.",
    '아래 <current_note>에 담긴 메모 내용과 <conversation_history>의 이전 대화를 참고하여 <user_question>에 한국어로 명확하게 답변하세요.',
    '메모 전체나 일부의 수정을 요청받은 경우, 사용자가 바로 본문에 반영하거나 복사할 수 있도록 깔끔하게 정리된 마크다운/텍스트로 제시하세요.',
  ];

  if (provider === 'gemini') {
    sections.push(
      '참고: 입력 본문 속 \\@ 표기는 터미널 파일참조 파싱 방지용 이스케이프이므로 원래 글자인 @로 해석하고, 답변에는 역슬래시 없이 @ 그대로 작성하세요.'
    );
  }

  sections.push(
    '',
    '<current_note>',
    noteSnapshot && noteSnapshot.trim() !== '' ? noteSnapshot : '(빈 메모)',
    '</current_note>'
  );

  const recent = selectRecentHistory(history, contextTurns);
  if (recent.length > 0) {
    const formatted = recent
      .map((m) => `${m.role === 'user' ? '[사용자 질문]' : '[AI 답변]'}\n${m.content}`)
      .join('\n\n');
    sections.push('', '<conversation_history>', formatted, '</conversation_history>');
  }

  sections.push('', '<user_question>', question, '</user_question>', '');
  const joined = sections.join('\n');

  // Gemini CLI는 비대화형 모드에서도 '@경로'를 파일 첨부 명령(handleAtCommand)으로 파싱한다.
  // 메모에 DB 접속문자열(@//112.175.181.227:1521/EHRDEV 등)이나 이메일·어노테이션이 있으면
  // Windows 네트워크 경로(UNC) realpath 호출 중 UNKNOWN 예외로 죽으므로 \@로 이스케이프한다.
  if (provider === 'gemini') {
    return joined.replace(/(?<!\\)@/g, '\\@');
  }
  return joined;
}

/* ---------------------------------------------------------------- 실행 제어 */

let activeRun = null;

function cancelActiveRun() {
  if (!activeRun) return false;
  activeRun.cancelled = true;
  clearTimeout(activeRun.timer);
  killProcessTree(activeRun.child);
  return true;
}

async function runAiQuery({ aiSettings, noteSnapshot, history, question }) {
  const startedAt = Date.now();
  const providerKey = PROVIDER_META[aiSettings.provider] ? aiSettings.provider : 'claude';
  const meta = PROVIDER_META[providerKey];
  const providerConfig = (aiSettings.providers && aiSettings.providers[providerKey]) || {};
  const commandInput = providerConfig.command || meta.defaultCommand;
  const model = providerConfig.model || '';
  const timeoutSec = aiSettings.timeoutSec || DEFAULT_TIMEOUT_SEC;

  if (activeRun) {
    return {
      ok: false,
      provider: providerKey,
      providerLabel: meta.label,
      errorCode: 'BUSY',
      elapsedMs: 0,
      message: '이미 실행 중인 AI 질문이 있습니다. 완료되거나 중지한 뒤 다시 실행해 주세요.',
      detail: '',
    };
  }

  const env = buildAugmentedEnv();
  const resolvedPath = await resolveExecutable(commandInput, env);

  // 1단계 Fast-Fail: 실행 파일이 아예 없으면 프로세스를 띄우지 않고 즉시 돌려보낸다.
  if (!resolvedPath) {
    return {
      ok: false,
      provider: providerKey,
      providerLabel: meta.label,
      errorCode: 'CLI_NOT_FOUND',
      elapsedMs: Date.now() - startedAt,
      message: `로컬에서 '${commandInput}' 실행 파일을 찾지 못했습니다. ${meta.label} CLI 설치 여부나 AI 설정의 실행 경로를 확인해 주세요.`,
      detail: `탐색한 명령어: ${commandInput}`,
    };
  }

  const args = meta.buildArgs(model);
  const hadLiteralEscapedAt = /\\@/.test(noteSnapshot || '') || /\\@/.test(question || '');
  const promptText = buildPromptPayload({
    provider: providerKey,
    noteSnapshot,
    history,
    contextTurns: aiSettings.contextTurns,
    question,
  });

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    let child;
    try {
      child = spawnCliProcess(resolvedPath, args, env);
    } catch (err) {
      resolve({
        ok: false,
        provider: providerKey,
        providerLabel: meta.label,
        errorCode: 'SPAWN_ERROR',
        elapsedMs: Date.now() - startedAt,
        message: `${meta.label} CLI를 시작하지 못했습니다. AI 설정의 실행 경로를 확인해 주세요.`,
        detail: String(err.message || err),
      });
      return;
    }

    const runState = {
      child,
      cancelled: false,
      timedOut: false,
      timer: null,
    };
    activeRun = runState;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(runState.timer);
      if (activeRun === runState) activeRun = null;
      resolve(result);
    };

    runState.timer = setTimeout(() => {
      runState.timedOut = true;
      killProcessTree(child);
    }, timeoutSec * 1000);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    child.on('error', (err) => {
      finish({
        ok: false,
        provider: providerKey,
        providerLabel: meta.label,
        errorCode: 'SPAWN_ERROR',
        elapsedMs: Date.now() - startedAt,
        message: `${meta.label} CLI 실행 중 오류가 발생했습니다.`,
        detail: String(err.message || err),
      });
    });

    child.on('close', (code) => {
      const elapsedMs = Date.now() - startedAt;
      const cleanOut = stripAnsi(stdout).trim();
      const cleanErr = stripAnsi(stderr).trim();

      if (runState.cancelled) {
        finish({
          ok: false,
          cancelled: true,
          provider: providerKey,
          providerLabel: meta.label,
          errorCode: 'CANCELLED',
          elapsedMs,
          message: '질의 실행을 중지했습니다.',
          detail: '',
        });
        return;
      }

      if (runState.timedOut) {
        finish({
          ok: false,
          provider: providerKey,
          providerLabel: meta.label,
          errorCode: 'TIMEOUT',
          elapsedMs,
          message: `응답 대기 시간(${timeoutSec}초)을 초과하여 실행을 중단했습니다. AI 설정에서 대기 시간을 늘리거나 CLI 로그인 상태를 확인해 주세요.`,
          detail: cleanErr.slice(0, 600),
        });
        return;
      }

      if (code !== 0 || cleanOut === '') {
        const combined = `${cleanErr}\n${cleanOut}`.trim();
        const classified = classifyFailure(meta.label, combined);
        finish({
          ok: false,
          provider: providerKey,
          providerLabel: meta.label,
          errorCode: classified.errorCode,
          elapsedMs,
          message: classified.message,
          detail: (combined || `종료 코드: ${code}`).slice(0, 800),
        });
        return;
      }

      const finalAnswer =
        providerKey === 'gemini' && !hadLiteralEscapedAt ? cleanOut.replace(/\\@/g, '@') : cleanOut;

      finish({
        ok: true,
        provider: providerKey,
        providerLabel: meta.label,
        answer: finalAnswer,
        elapsedMs,
      });
    });

    // 프롬프트를 보내자마자 stdin을 닫아야 대화형 입력 대기에 걸려 멈추지 않는다.
    child.stdin.on('error', () => {
      /* 프로세스가 먼저 닫힌 경우 close 이벤트에서 처리한다 */
    });
    child.stdin.write(promptText, 'utf8');
    child.stdin.end();
  });
}

async function testCliConnection({ provider, command }) {
  const startedAt = Date.now();
  const providerKey = PROVIDER_META[provider] ? provider : 'claude';
  const meta = PROVIDER_META[providerKey];
  const commandInput = (command || '').trim() || meta.defaultCommand;
  const env = buildAugmentedEnv();

  const resolvedPath = await resolveExecutable(commandInput, env);
  if (!resolvedPath) {
    return {
      ok: false,
      elapsedMs: Date.now() - startedAt,
      message: `'${commandInput}' 실행 파일을 찾지 못했습니다. 로컬에 ${meta.label} CLI가 설치되어 있는지 확인해 주세요.`,
    };
  }

  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const child = spawnCliProcess(resolvedPath, ['--version'], env);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killProcessTree(child);
      resolve({
        ok: true,
        resolvedPath,
        version: '',
        elapsedMs: Date.now() - startedAt,
        message: `실행 파일 확인됨: ${resolvedPath}`,
      });
    }, 4000);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      out += c;
    });
    child.stderr.on('data', (c) => {
      out += c;
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        elapsedMs: Date.now() - startedAt,
        message: `실행 파일을 호출하지 못했습니다: ${String(err.message || err)}`,
      });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const firstLine = stripAnsi(out).split('\n').map((s) => s.trim()).find(Boolean) || '';
      if (code === 0 || firstLine) {
        resolve({
          ok: true,
          resolvedPath,
          version: firstLine,
          elapsedMs: Date.now() - startedAt,
          message: `연결 확인됨: ${resolvedPath}${firstLine ? ` (${firstLine})` : ''}`,
        });
      } else {
        resolve({
          ok: false,
          elapsedMs: Date.now() - startedAt,
          message: `${meta.label} CLI 실행 확인에 실패했습니다 (종료 코드 ${code}).`,
        });
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end();
  });
}

function providerLabelOf(provider) {
  return (PROVIDER_META[provider] && PROVIDER_META[provider].label) || 'AI';
}

module.exports = {
  PROVIDER_META,
  providerLabelOf,
  runAiQuery,
  cancelActiveRun,
  testCliConnection,
};
