// 단축키 설정 창에서 바꿀 수 있는 기본 단축키들의 이름과 동작 범위.
//
// 설정 창(단축키를 받아내는 팝업 제목)과 메인 프로세스(중복·등록 실패 안내)가 같은 이름을
// 불러야 한다. 따로 적어 두면 한쪽만 고쳐져 같은 단축키가 화면마다 다른 이름으로 불린다.
//
// toggleWindow는 다른 프로그램을 쓰는 중에도 동작하는 OS 전역 단축키이고,
// toggleAi는 빠른 메모 창이 열려 있을 때 동작하는 창 내부 단축키다(전역으로 걸면 다른 앱의
// 단축키까지 가로채기 때문이다).

const SHORTCUT_LABELS = {
  toggleWindow: '창 보이기 / 숨기기',
  toggleAi: 'AI 대화 열기 / 닫기',
};

const GLOBAL_SHORTCUT_KEYS = ['toggleWindow'];

module.exports = { SHORTCUT_LABELS, GLOBAL_SHORTCUT_KEYS };
