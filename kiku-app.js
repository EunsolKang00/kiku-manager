import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut as fbSignOut } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import { getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot, query, orderBy, where, limit, runTransaction, serverTimestamp, arrayUnion, arrayRemove } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { getStorage, ref, uploadBytes, getDownloadURL, deleteObject, listAll } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-storage.js';
import { parseWiki, sectionRange, diffLines, diffHtml, diffStats, wikiPlain, chosung, isChosungQuery, groupByIndex, normTitle, titleError, wikiNs, parentTitle, ytId } from './kiku-wiki.js';

const firebaseConfig = {
  apiKey: "AIzaSyAUd5S0LBl9NtmGIk53n4twgOs0jKkWGN4",
  authDomain: "kiku-manager.firebaseapp.com",
  projectId: "kiku-manager",
  storageBucket: "kiku-manager.firebasestorage.app",
  messagingSenderId: "519300206278",
  appId: "1:519300206278:web:9878d84638cf3088b2d1c7"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);
const provider = new GoogleAuthProvider();

const ADMIN_EMAILS = ['qeqe147258@gmail.com'];
let currentUser = null;
let isAdmin = false;

const TODAY = new Date();
let members = [], bungs = [], notices = [], playlist = [], seasonAwards = [];
let posts = [], currentBoardType = 'free', currentPostId = null, postComments = [];
let postImageFiles = [], editPostImageFiles = [], editPostExistingImages = [];
let nextMemberId = 1, nextBungId = 1;
let calYear = TODAY.getFullYear(), calMonth = TODAY.getMonth();
let selectedMemberId = null;
let unsubscribers = [];
// 사이드바 버튼 순서와 동일해야 함 (switchTab에서 인덱스로 매칭)
const TABS = ['dashboard','notice','board','settlement','members','bung','ghost','stats','hall','wiki','playground','calendar','profile','gallery','updates'];
let currentTab = 'dashboard';
// 회원 명단이 서버에서 실제로 도착했는지. 도착 전에는 "연결 안 된 계정"으로 잘못 판단하지 않도록 함.
// (예전에는 로그인 0.6초 뒤 무조건 확인해서, 휴대폰처럼 데이터가 늦게 오면 이미 연결된 계정에도
//  "내 프로필 연결" 팝업이 빈 명단과 함께 떴음)
let membersLoaded = false;
let profileLinkCheckPending = false;

// ── 공통 헬퍼 ─────────────────────────────────────────────────────
// 사용자가 입력한 글(이름·제목·메모 등)을 innerHTML에 넣기 전에 반드시 거치는 이스케이프.
// 게시글 제목 등에 <script>/<img onerror> 같은 HTML이 섞여 들어가 실행되는 것을 막는다.
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
// onclick="fn(...)" 같은 인라인 핸들러에 문자열 인자를 넣을 때 사용 (따옴표가 들어간 이름도 안전)
function jsArg(s) { return esc(JSON.stringify(String(s ?? ''))); }

// 날짜는 항상 "기기 현지 날짜" 기준 YYYY-MM-DD 문자열로 다룬다.
// (toISOString은 UTC 기준이라 한국 시간 오전 9시 전에는 어제 날짜가 나옴)
function toDateStr(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function todayStr() { return toDateStr(TODAY); }
function parseDateStr(s) { const [y,m,d] = String(s).split('-').map(Number); return new Date(y, (m||1)-1, d||1); }
function daysUntil(dateStr) { return Math.round((parseDateStr(dateStr) - parseDateStr(todayStr())) / 86400000); }

// 이름 비교용 정규화: 대소문자·띄어쓰기 무시 (Hyeon = hyeon = HYEON, "고 의석" = "고의석")
function normName(s) { return String(s ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ''); }
function memberAliases(m) { return Array.isArray(m?.aliases) ? m.aliases.filter(Boolean) : []; }
function memberKeys(m) { return [m.name, ...memberAliases(m)].map(normName).filter(Boolean); }
function memberMatchesQuery(m, q) {
  const key = normName(q);
  return !key || memberKeys(m).some(k => k.includes(key));
}
function sortMembersByName(list) { return [...list].sort((a,b) => (a.name||'').localeCompare(b.name||'', 'ko')); }
// 입력한 이름/별명으로 회원 찾기. 1) 이름 정확히 일치 2) 별명 정확히 일치
// 3) (2글자 이상일 때) 이름·별명에 포함되는 회원이 딱 1명이면 그 회원.
// 결과: {member} 이거나, 후보가 여러 명이면 {candidates}, 없으면 {}
function resolveMemberInput(q) {
  const key = normName(q);
  if (!key) return {};
  const byName = members.filter(m => normName(m.name) === key);
  if (byName.length === 1) return {member: byName[0]};
  if (byName.length > 1) return {candidates: byName};
  const byAlias = members.filter(m => memberAliases(m).some(a => normName(a) === key));
  if (byAlias.length === 1) return {member: byAlias[0]};
  if (byAlias.length > 1) return {candidates: byAlias};
  if ([...key].length < 2) return {};
  const partial = members.filter(m => memberKeys(m).some(k => k.includes(key)));
  if (partial.length === 1) return {member: partial[0]};
  if (partial.length > 1) return {candidates: partial};
  return {};
}
function parseAliasInput(str, ownName) {
  const own = normName(ownName);
  const seen = new Set();
  return String(str ?? '').split(/[,，、\n]+/).map(s => s.trim()).filter(s => {
    const k = normName(s);
    if (!k || k === own || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 10);
}
// 다른 회원 이름/별명과 겹치는 별명 찾기 (겹치면 입력할 때 누구인지 헷갈리므로 저장 전에 알려줌)
function findAliasConflicts(aliases, selfId) {
  const out = [];
  aliases.forEach(a => {
    const k = normName(a);
    members.forEach(m => { if (m.id !== selfId && memberKeys(m).includes(k)) out.push(`"${a}" ↔ ${m.name}`); });
  });
  return out;
}

// 한글 입력(IME) 중 엔터를 누르면 마지막 글자가 입력칸에 남거나 두 번 실행되는 문제를 피하는 엔터 처리
function onEnterKey(e, fn) {
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  const el = e.target;
  if (e.isComposing) {
    // 조합이 끝난 뒤 실행 (compositionend가 오지 않는 키보드도 있어서 잠시 후 한 번 더 시도, 실행은 한 번만)
    let fired = false;
    const run = () => { if (!fired) { fired = true; setTimeout(fn, 0); } };
    el._kkEnterAt = Date.now();
    el.addEventListener('compositionend', run, {once: true});
    setTimeout(run, 300);
    return;
  }
  // macOS 한글 입력기는 조합 중 엔터 직후 일반 엔터를 한 번 더 보냄 → 위에서 이미 예약했으니 건너뜀
  if (el._kkEnterAt && Date.now() - el._kkEnterAt < 600) { el._kkEnterAt = 0; return; }
  fn();
}
window.onEnterKey = onEnterKey;

// 화면 하단에 잠깐 떴다 사라지는 알림
function toast(msg, type = 'success') {
  let wrap = document.getElementById('toast-wrap');
  if (!wrap) { wrap = document.createElement('div'); wrap.id = 'toast-wrap'; document.body.appendChild(wrap); }
  const icon = type === 'error' ? 'alert-circle' : type === 'info' ? 'info-circle' : 'circle-check';
  const t = document.createElement('div');
  t.className = 'toast toast-' + type;
  t.setAttribute('role', 'status');
  t.innerHTML = `<i class="ti ti-${icon}"></i><span>${esc(msg)}</span>`;
  wrap.appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 260); }, type === 'error' ? 3200 : 2200);
}

// 저장 버튼을 빠르게 두 번 눌러 같은 데이터가 두 번 저장되는 것을 막는다.
// 같은 동작·같은 대상(예: 같은 회원 삭제)이 처리 중이면 막고, 다른 대상은 그대로 진행.
// 처리 중에는 누른 버튼을 잠깐 비활성화(로딩 표시)하고, 끝나면 원래대로 돌린다.
const _busyActions = new Set();
function guardAction(name) {
  const fn = window[name];
  window[name] = async function(...args) {
    const key = name + ':' + JSON.stringify(args);
    if (_busyActions.has(key)) { toast('처리 중이에요. 잠시만 기다려주세요', 'info'); return; }
    const btn = window.event?.target?.closest?.('button');
    _busyActions.add(key);
    if (btn) { btn.disabled = true; btn.classList.add('is-busy'); }
    try { return await fn.apply(this, args); }
    catch (e) { console.error(e); toast('처리 중 오류가 발생했습니다: ' + (e.message || e), 'error'); }
    finally {
      _busyActions.delete(key);
      if (btn && btn.isConnected) { btn.disabled = false; btn.classList.remove('is-busy'); }
    }
  };
}

window.signInWithGoogle = async function() {
  const agreeEl = document.getElementById('terms-agree');
  if (agreeEl && !agreeEl.checked) {
    document.getElementById('login-status').textContent = '개인정보 수집·이용에 동의해주세요.';
    return;
  }
  document.getElementById('login-status').textContent = '로그인 중...';
  try {
    await signInWithPopup(auth, provider);
  } catch(e) {
    // 팝업이 막히거나 지원되지 않는 환경(일부 인앱 브라우저 등)이면 리다이렉트로 폴백
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment' || e.code === 'auth/cancelled-popup-request') {
      try {
        await signInWithRedirect(auth, provider);
      } catch(e2) {
        document.getElementById('login-status').textContent = '로그인 실패: ' + e2.message;
      }
    } else if (e.code === 'auth/popup-closed-by-user') {
      document.getElementById('login-status').textContent = '';
    } else {
      document.getElementById('login-status').textContent = '로그인 실패: ' + e.message + ' (' + (e.code||'') + ')';
    }
  }
};

window.openTermsModal = function() {
  openModal(`<div class="modal-title"><i class="ti ti-shield-check" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>개인정보 수집·이용 안내</div>
    <div style="font-size:13px;line-height:1.8;max-height:50vh;overflow-y:auto;margin-bottom:16px">
      <p><strong>1. 수집 항목</strong><br>Google 계정의 이름, 이메일 주소, 프로필 사진(선택 시)</p>
      <p><strong>2. 수집 목적</strong><br>KIKU 소모임 회원 식별 및 회원 프로필 연동, 운영진 권한 확인</p>
      <p><strong>3. 보유 및 이용 기간</strong><br>회원 탈퇴 또는 연결 해제 요청 시까지 보관하며, 요청 시 즉시 삭제합니다.</p>
      <p><strong>4. 제3자 제공</strong><br>수집된 정보는 외부에 제공되지 않으며, 운영진 확인 목적으로만 사용됩니다.</p>
      <p><strong>5. 동의 거부 권리</strong><br>동의하지 않을 경우 Google 로그인 기반 기능(프로필 연동 등) 이용이 제한되며, 로그인 없이도 일부 정보 열람은 가능합니다.</p>
      <p><strong>6. 문의</strong><br>운영진 이메일(qeqe147258@gmail.com)로 문의해주세요.</p>
    </div>
    <div class="flex" style="justify-content:flex-end"><button class="btn btn-primary" onclick="closeModal()">확인</button></div>`);
};

window.enterAsGuest = function() {
  currentUser = null;
  isAdmin = false;
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('app').style.display = 'flex';
  document.getElementById('sidebar-user').innerHTML = `<i class="ti ti-eye" style="font-size:12px"></i>게스트 (둘러보기)`;
  const authBtn = document.getElementById('auth-action-btn');
  if (authBtn) authBtn.innerHTML = '<i class="ti ti-login"></i> 로그인';
  if (authBtn) authBtn.setAttribute('onclick', 'exitGuestMode()');
  updateEditMode();
  initTheme();
  loadData();
  restoreTabFromHash();
};

function hideBootSplash() {
  const el = document.getElementById('boot-splash');
  if (!el || el.classList.contains('hide')) return;
  el.classList.add('hide');
  setTimeout(() => el.remove(), 400);
}

window.exitGuestMode = function() {
  unsubscribers.forEach(u => u());
  unsubscribers = [];
  document.getElementById('app').style.display = 'none';
  document.getElementById('login-screen').style.display = 'flex';
};

window.requireLogin = function(msg) {
  alert(msg || '로그인이 필요한 기능입니다.');
  return false;
};

window.signOut = async function() {
  if (!confirm('로그아웃 하시겠습니까?')) return;
  unsubscribers.forEach(u => u());
  unsubscribers = [];
  hideAccessGate();
  await fbSignOut(auth);
};

function resetAuthActionBtn() {
  const authBtn = document.getElementById('auth-action-btn');
  if (!authBtn) return;
  authBtn.innerHTML = '<i class="ti ti-logout"></i> 로그아웃';
  authBtn.setAttribute('onclick', 'signOut()');
}

initTheme();

onAuthStateChanged(auth, async user => {
  try {
    await getRedirectResult(auth);
  } catch(e) {
    const statusEl = document.getElementById('login-status');
    if (statusEl) statusEl.textContent = '로그인 실패: ' + e.message + ' (' + (e.code||'') + ')';
  }
  hideBootSplash();
  if (user) {
    currentUser = user;
    isAdmin = ADMIN_EMAILS.includes(user.email);
    document.getElementById('login-screen').style.display = 'none';
    document.getElementById('app').style.display = 'flex';
    resetAuthActionBtn();
    updateSidebarUserDisplay();
    updateEditMode();
    initTheme();
    // 프로필 연결 확인은 회원 명단이 실제로 도착한 뒤에 (loadData의 회원 목록 수신 시점에서 실행)
    profileLinkCheckPending = true;
    await loadData();
    restoreTabFromHash();
  } else {
    currentUser = null;
    isAdmin = false;
    membersLoaded = false;
    hideAccessGate();
    profileLinkCheckPending = false;
    document.getElementById('login-screen').style.display = 'flex';
    document.getElementById('app').style.display = 'none';
  }
});

function updateSidebarUserDisplay() {
  const sidebarUser = document.getElementById('sidebar-user');
  if (!sidebarUser || !currentUser) return;
  const name = authorDisplayName();
  sidebarUser.innerHTML = `<i class="ti ti-user" style="font-size:12px"></i>${esc(name)}${isAdmin?'<span style="font-size:10px;background:var(--warn-bg);color:var(--warn);padding:1px 5px;border-radius:3px;margin-left:4px">운영진</span>':''}`;
}

function refreshAdminStatus() {
  if (!currentUser) return;
  const me = members.find(m => m.linkedUid === currentUser.uid);
  isAdmin = ADMIN_EMAILS.includes(currentUser.email) || (me && (me.role === 'admin' || me.role === 'host'));
  updateEditMode();
  updateSidebarUserDisplay();
}

async function loadData() {
  setSyncStatus('loading', '데이터 불러오는 중...');
  membersLoaded = false;
  // 실시간 연결이 끊기거나 권한 오류가 나면 상단 상태 표시줄에 알려줌 (예전에는 조용히 멈춤)
  const onSnapError = e => {
    // 회원 전용 보호가 켜져 있고 아직 연결 안 된 계정이면 연결 요청 화면으로
    if (handleAccessDenied(e)) return;
    setSyncStatus('disconnected', '연결 오류: ' + (e?.message || e) + ' — 새로고침해주세요');
  };
  try {
    const memberUnsub = onSnapshot(collection(db, 'members'), snap => {
      members = snap.docs.map(d => ({id: d.id, ...d.data()}));
      // 오프라인일 때 오는 "빈 캐시" 결과는 실제 명단으로 보지 않음
      if (!(snap.metadata?.fromCache && snap.empty)) membersLoaded = true;
      membersFromServer = !snap.metadata?.fromCache;
      nextMemberId = members.length > 0 ? Math.max(...members.map(m => parseInt(m.numId)||0)) + 1 : 1;
      refreshAdminStatus();
      renderAll();
      checkAndFinalizeSeasonAwards();
      onMembersUpdatedForProfileLink();
      scheduleAclSync();
    }, onSnapError);
    const bungUnsub = onSnapshot(query(collection(db, 'bungs'), orderBy('date', 'desc')), snap => {
      bungs = snap.docs.map(d => ({id: d.id, ...d.data()}));
      nextBungId = bungs.length > 0 ? Math.max(...bungs.map(b => parseInt(b.numId)||0)) + 1 : 1;
      renderAll();
    }, onSnapError);
    const noticeUnsub = onSnapshot(query(collection(db, 'notices'), orderBy('createdAt', 'desc')), snap => {
      notices = snap.docs.map(d => ({id: d.id, ...d.data()}));
      renderNotices();
      updateNoticeDot();
    });
    const postUnsub = onSnapshot(query(collection(db, 'posts'), orderBy('createdAt', 'desc')), snap => {
      posts = snap.docs.map(d => ({id: d.id, ...d.data()}));
      renderBoardList();
      renderTodaySong();
    });
    const playlistUnsub = onSnapshot(collection(db, 'playlist'), snap => {
      playlist = snap.docs.map(d => ({id: d.id, ...d.data()}));
      renderTodaySong();
      renderPlaylistManager();
    });
    const seasonAwardUnsub = onSnapshot(collection(db, 'seasonAwards'), snap => {
      seasonAwards = snap.docs.map(d => ({id: d.id, ...d.data()}));
      renderDashboardAchievements();
      checkAndFinalizeSeasonAwards();
    });
    // 유령 정리 완료 기록 (다른 운영진이 정리를 마치거나 취소하면 내 화면도 같이 바뀜). 읽기 권한이 없으면 무시.
    const ghostDoneUnsub = onSnapshot(doc(db, 'settings', 'ghostCleanup'), snap => {
      if (snap.exists() && setGhostDoneCycleLocal(snap.data().doneCycle)) { ghostSelectedOffset = null; renderAll(); }
    }, () => {});
    unsubscribers = [memberUnsub, bungUnsub, noticeUnsub, postUnsub, playlistUnsub, seasonAwardUnsub, ghostDoneUnsub];
    setSyncStatus('connected', '실시간 동기화 중');
  } catch(e) {
    setSyncStatus('disconnected', '연결 실패: ' + e.message);
  }
}

function setSyncStatus(state, msg) {
  document.getElementById('sync-dot').className = 'drive-dot ' + state;
  document.getElementById('sync-status').textContent = msg;
}

window.exportBackup = async function() {
  // 화면에 로드된 데이터 + 정산 내역까지 함께 백업
  let settlements = [];
  try { settlements = (await getDocs(collection(db, 'settlements'))).docs.map(d => ({id: d.id, ...d.data()})); } catch(e) {}
  const data = {members, bungs, notices, posts, playlist, seasonAwards, settlements, exportedAt: new Date().toISOString()};
  const blob = new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const d = new Date();
  a.href = url;
  a.download = `kiku_backup_${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast('백업 파일을 저장했어요');
};

// 공지 빨간 점: 마지막으로 공지 탭을 본 이후 새 공지가 있을 때만 표시
function latestNoticeSeconds() { return notices.reduce((mx, n) => Math.max(mx, n.createdAt?.seconds || 0), 0); }
function markNoticesSeen() {
  try { localStorage.setItem('kiku-notice-seen', String(latestNoticeSeconds())); } catch(e) {}
}
function updateNoticeDot() {
  const dot = document.getElementById('notice-dot');
  if (!dot) return;
  if (currentTab === 'notice') markNoticesSeen();
  let seen = 0;
  try { seen = parseInt(localStorage.getItem('kiku-notice-seen') || '0', 10) || 0; } catch(e) {}
  dot.style.display = notices.some(n => (n.createdAt?.seconds || 0) > seen) ? '' : 'none';
}

function renderNotices() {
  const el = document.getElementById('notice-list');
  if (!el) return;
  if (notices.length === 0) {
    el.innerHTML = '<div class="empty-state"><i class="ti ti-speakerphone"></i>등록된 공지사항이 없습니다.</div>';
    return;
  }
  const pinned = notices.filter(n => n.pinned);
  const normal = notices.filter(n => !n.pinned);
  const sorted = [...pinned, ...normal];
  el.innerHTML = sorted.map(n => {
    const date = n.createdAt ? new Date(n.createdAt.seconds * 1000) : new Date();
    const tagClass = n.pinned ? 'pinned' : n.important ? 'important' : 'normal';
    const tagLabel = n.pinned ? '📌 고정' : n.important ? '❗ 중요' : '📢 공지';
    return `<div class="notice-card ${n.pinned ? 'notice-pinned' : ''}" onclick="openNoticeDetail('${n.id}')">
      <div class="flex-between mb-1">
        <div class="flex" style="min-width:0;flex:1">
          <span class="notice-tag ${tagClass}" style="flex-shrink:0">${tagLabel}</span>
          <strong style="font-size:14px">${esc(n.title)}</strong>
        </div>
        <div class="flex" style="gap:4px;flex-shrink:0">
          ${isAdmin ? `<button class="btn btn-sm edit-only" onclick="event.stopPropagation();openEditNotice('${n.id}')"><i class="ti ti-edit"></i></button>
          <button class="btn btn-sm btn-danger edit-only" onclick="event.stopPropagation();deleteNotice('${n.id}')"><i class="ti ti-trash"></i></button>` : ''}
        </div>
      </div>
      <div style="font-size:13px;color:var(--text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-bottom:6px">${esc(n.content)}</div>
      <div style="font-size:11px;color:var(--text3)">${esc(resolveAuthorName(n.authorUid, n.authorName) || '운영진')} · ${formatDate(date)}</div>
    </div>`;
  }).join('');
}

window.openNoticeDetail = function(id) {
  const n = notices.find(x => x.id === id);
  if (!n) return;
  const date = n.createdAt ? new Date(n.createdAt.seconds * 1000) : new Date();
  openModal(`<div class="modal-title">${n.pinned ? '📌 ' : ''}${esc(n.title)}</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:12px">${esc(resolveAuthorName(n.authorUid, n.authorName) || '운영진')} · ${formatDate(date)}</div>
    <div style="font-size:13px;line-height:1.8;margin-bottom:16px">${renderClampedText(n.content, 500)}</div>
    <div class="flex" style="justify-content:flex-end"><button class="btn btn-primary" onclick="closeModal()">닫기</button></div>`);
};

window.openAddNotice = function() {
  openModal(`<div class="modal-title"><i class="ti ti-speakerphone" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>공지 작성</div>
    <div class="form-group"><label>제목</label><input type="text" id="n-title" placeholder="공지 제목" autofocus></div>
    <div class="form-group"><label>내용</label><textarea id="n-content" placeholder="공지 내용을 입력하세요" style="min-height:120px"></textarea></div>
    <div class="flex" style="gap:16px;margin-bottom:12px">
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer"><input type="checkbox" id="n-pinned"> 상단 고정</label>
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer"><input type="checkbox" id="n-important"> 중요 표시</label>
    </div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="addNotice()">등록</button></div>`);
};

window.addNotice = async function() {
  const title = document.getElementById('n-title').value.trim();
  const content = document.getElementById('n-content').value.trim();
  if (!title || !content) { alert('제목과 내용을 입력해주세요.'); return; }
  await addDoc(collection(db, 'notices'), {
    title, content,
    pinned: document.getElementById('n-pinned').checked,
    important: document.getElementById('n-important').checked,
    authorName: authorDisplayName(),
    authorUid: currentUser.uid,
    authorEmail: currentUser.email,
    createdAt: serverTimestamp(),
  });
  closeModal();
  toast('공지를 등록했어요');
};

window.openEditNotice = function(id) {
  const n = notices.find(x => x.id === id);
  if (!n) return;
  openModal(`<div class="modal-title"><i class="ti ti-edit" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>공지 수정</div>
    <div class="form-group"><label>제목</label><input type="text" id="en-title" value="${esc(n.title)}"></div>
    <div class="form-group"><label>내용</label><textarea id="en-content" style="min-height:120px">${esc(n.content)}</textarea></div>
    <div class="flex" style="gap:16px;margin-bottom:12px">
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer"><input type="checkbox" id="en-pinned" ${n.pinned?'checked':''}> 상단 고정</label>
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer"><input type="checkbox" id="en-important" ${n.important?'checked':''}> 중요 표시</label>
    </div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="editNotice('${id}')">저장</button></div>`);
};

window.editNotice = async function(id) {
  const title = document.getElementById('en-title').value.trim();
  const content = document.getElementById('en-content').value.trim();
  if (!title || !content) { alert('제목과 내용을 입력해주세요.'); return; }
  await updateDoc(doc(db, 'notices', id), {
    title, content,
    pinned: document.getElementById('en-pinned').checked,
    important: document.getElementById('en-important').checked,
  });
  closeModal();
  toast('공지를 수정했어요');
};

window.deleteNotice = async function(id) {
  const n = notices.find(x => x.id === id);
  if (!n || !confirm(`"${n.title}" 공지를 삭제할까요?`)) return;
  await deleteDoc(doc(db, 'notices', id));
};

// ── 게시판 (자유게시판/건의사항) ──────────────────────────────────
// ── 긴 텍스트 처리 (글자 수 제한 + 더보기) ──────────────────────────
let clampIdCounter = 0;
function renderClampedText(text, limit) {
  const safe = (text||'').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  if (safe.length <= limit) return `<span style="white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word">${safe}</span>`;
  const id = `clamp-${clampIdCounter++}`;
  const short = safe.slice(0, limit);
  return `<span id="${id}" style="white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word" data-full="${encodeURIComponent(safe)}" data-short="${encodeURIComponent(short)}" data-expanded="0">${short}<span style="color:var(--info)">... </span><a href="#" onclick="event.preventDefault();toggleClamp('${id}')" style="color:var(--info);font-size:12px;text-decoration:underline">더보기</a></span>`;
}
window.toggleClamp = function(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const expanded = el.getAttribute('data-expanded') === '1';
  const full = decodeURIComponent(el.getAttribute('data-full'));
  const short = decodeURIComponent(el.getAttribute('data-short'));
  if (expanded) {
    el.innerHTML = `${short}<span style="color:var(--info)">... </span><a href="#" onclick="event.preventDefault();toggleClamp('${id}')" style="color:var(--info);font-size:12px;text-decoration:underline">더보기</a>`;
    el.setAttribute('data-expanded', '0');
  } else {
    el.innerHTML = `${full} <a href="#" onclick="event.preventDefault();toggleClamp('${id}')" style="color:var(--info);font-size:12px;text-decoration:underline">접기</a>`;
    el.setAttribute('data-expanded', '1');
  }
};

const MAX_POST_IMAGES = 4;

function insertAtCursor(textarea, text) {
  const start = textarea.selectionStart, end = textarea.selectionEnd;
  const val = textarea.value;
  textarea.value = val.slice(0, start) + text + val.slice(end);
  const pos = start + text.length;
  textarea.selectionStart = textarea.selectionEnd = pos;
  textarea.focus();
}

window.handlePostImageSelect = function(input) {
  const textarea = document.getElementById('p-content');
  const files = [...input.files];
  for (const file of files) {
    if (postImageFiles.length >= MAX_POST_IMAGES) { alert(`사진은 최대 ${MAX_POST_IMAGES}장까지 첨부할 수 있습니다.`); break; }
    const idx = postImageFiles.length + 1;
    postImageFiles.push(file);
    insertAtCursor(textarea, `\n[이미지${idx}]\n`);
  }
  input.value = '';
  renderPostImagePreview();
};

function renderPostImagePreview() {
  const el = document.getElementById('p-image-preview');
  if (!el) return;
  el.innerHTML = postImageFiles.map((f,i) => `<div style="position:relative">
    <img src="${URL.createObjectURL(f)}" style="width:60px;height:60px;object-fit:cover;border-radius:var(--radius)">
    <span style="position:absolute;top:-6px;right:-6px;background:var(--danger);color:#fff;border-radius:50%;width:18px;height:18px;font-size:11px;display:flex;align-items:center;justify-content:center;cursor:pointer" onclick="removePostImage(${i})">×</span>
    <span style="position:absolute;bottom:-2px;left:-2px;background:rgba(0,0,0,0.6);color:#fff;font-size:9px;padding:0 4px;border-radius:3px">${i+1}</span>
  </div>`).join('');
}

window.removePostImage = function(i) {
  postImageFiles.splice(i, 1);
  renderPostImagePreview();
};

window.removeEditPostImage = function(i, isExisting) {
  if (isExisting) editPostExistingImages.splice(i, 1);
  else editPostImageFiles.splice(i, 1);
  renderEditPostImagePreview();
};

function renderEditPostImagePreview() {
  const el = document.getElementById('ep-image-preview');
  if (!el) return;
  const existingHtml = editPostExistingImages.map((url,i) => `<div style="position:relative">
    <img ${imgSrcAttr(url)} style="width:60px;height:60px;object-fit:cover;border-radius:var(--radius)">
    <span style="position:absolute;top:-6px;right:-6px;background:var(--danger);color:#fff;border-radius:50%;width:18px;height:18px;font-size:11px;display:flex;align-items:center;justify-content:center;cursor:pointer" onclick="removeEditPostImage(${i},true)">×</span>
  </div>`).join('');
  const newHtml = editPostImageFiles.map((f,i) => `<div style="position:relative">
    <img src="${URL.createObjectURL(f)}" style="width:60px;height:60px;object-fit:cover;border-radius:var(--radius)">
    <span style="position:absolute;top:-6px;right:-6px;background:var(--danger);color:#fff;border-radius:50%;width:18px;height:18px;font-size:11px;display:flex;align-items:center;justify-content:center;cursor:pointer" onclick="removeEditPostImage(${i},false)">×</span>
    <span style="position:absolute;bottom:-2px;left:-2px;background:rgba(0,0,0,0.6);color:#fff;font-size:9px;padding:0 4px;border-radius:3px">new</span>
  </div>`).join('');
  el.innerHTML = existingHtml + newHtml;
}

window.handleEditPostImageSelect = function(input) {
  const textarea = document.getElementById('ep-content');
  const files = [...input.files];
  for (const file of files) {
    if (editPostExistingImages.length + editPostImageFiles.length >= MAX_POST_IMAGES) { alert(`사진은 최대 ${MAX_POST_IMAGES}장까지 첨부할 수 있습니다.`); break; }
    const idx = editPostExistingImages.length + editPostImageFiles.length + 1;
    editPostImageFiles.push(file);
    insertAtCursor(textarea, `\n[이미지${idx}]\n`);
  }
  input.value = '';
  renderEditPostImagePreview();
};

async function uploadPostImages(files) {
  const urls = [];
  for (const file of files) {
    urls.push(await uploadImage(file, `posts/${Date.now()}_${Math.random().toString(36).slice(2)}_${file.name}`, { maxSide: 1600 }));
  }
  return urls;
}

// 본문 텍스트 안의 [이미지N] 자리에 실제 이미지를 끼워넣어 렌더링
function renderPostBodyWithImages(content, images) {
  const safe = (content||'').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const parts = safe.split(/\[이미지(\d+)\]/g);
  let html = '';
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      html += `<span style="white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word">${parts[i]}</span>`;
    } else {
      const imgIdx = parseInt(parts[i]) - 1;
      const url = (images||[])[imgIdx];
      if (url) html += `<img ${imgSrcAttr(url)} style="max-width:100%;border-radius:var(--radius-lg);margin:10px 0;display:block" loading="lazy">`;
    }
  }
  return html;
}

function authorDisplayName() {
  const me = getMyMember();
  return me ? me.name : (currentUser.displayName || currentUser.email);
}

// uid로 현재 연결된 프로필 닉네임을 실시간 조회. 연결된 프로필이 없으면 저장된 이름(fallback) 사용.
// 회원이 닉네임을 바꿔도 과거 글/댓글/메시지에 항상 최신 닉네임이 표시되도록 함.
function resolveAuthorName(uid, fallback) {
  if (uid) {
    const m = members.find(x => x.linkedUid === uid);
    if (m) return m.name;
  }
  return fallback || '회원';
}

window.switchBoardType = function(type) {
  currentBoardType = type;
  document.querySelectorAll('.board-tab').forEach(b => b.classList.toggle('active', b.dataset.type === type));
  const descMap = {free:'자유롭게 이야기를 나눠보세요.', suggestion:'운영진에게 건의사항을 전달해보세요. 익명 작성이 가능합니다.', song:'함께 부르고 싶은 노래를 추천해보세요. 추천곡은 대시보드 "오늘의 노래"에도 노출됩니다.'};
  document.getElementById('board-desc').textContent = descMap[type] || '';
  document.getElementById('board-detail').style.display = 'none';
  document.getElementById('board-list').style.display = '';
  renderBoardList();
};

function renderBoardList() {
  const el = document.getElementById('board-list');
  if (!el) return;
  const list = posts.filter(p => p.type === currentBoardType);
  if (list.length === 0) {
    el.innerHTML = `<div class="empty-state"><i class="ti ti-message-2"></i>등록된 글이 없습니다.</div>`;
    return;
  }
  el.innerHTML = list.map(p => {
    const date = p.createdAt ? new Date(p.createdAt.seconds * 1000) : new Date();
    const displayName = p.anonymous ? '익명' : resolveAuthorName(p.authorUid, p.authorName);
    const canManage = isAdmin || (currentUser && p.authorUid === currentUser.uid);
    const titleHtml = p.type === 'song' ? `<i class="ti ti-music" style="color:var(--purple);margin-right:4px"></i>${esc(p.title)}` : esc(p.title);
    const previewText = esc((p.content||'').replace(/\[이미지\d+\]/g, '📷 ').trim());
    return `<div class="notice-card" onclick="openPostDetail('${p.id}')">
      <div class="flex-between mb-1">
        <strong style="font-size:14px;min-width:0">${titleHtml}</strong>
        <div class="flex" style="gap:4px;flex-shrink:0">
          ${canManage ? `<button class="btn btn-sm" onclick="event.stopPropagation();openEditPost('${p.id}')"><i class="ti ti-edit"></i></button>
          <button class="btn btn-sm btn-danger" onclick="event.stopPropagation();deletePost('${p.id}')"><i class="ti ti-trash"></i></button>` : ''}
        </div>
      </div>
      <div style="font-size:13px;color:var(--text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-bottom:6px">${previewText}${p.images&&p.images.length>0?` <span style="color:var(--text3);font-size:11px">(사진 ${p.images.length}장)</span>`:''}</div>
      <div style="font-size:11px;color:var(--text3);display:flex;gap:8px;align-items:center">
        <span>${esc(displayName)} · ${formatDate(date)}</span>
        <span><i class="ti ti-message-circle" style="font-size:11px;vertical-align:-1px"></i> ${p.commentCount||0}</span>
      </div>
    </div>`;
  }).join('');
}

window.searchYoutubeFor = function(songId, artistId) {
  const song = document.getElementById(songId)?.value.trim()||'';
  const artist = document.getElementById(artistId)?.value.trim()||'';
  if (!song) { alert('곡명을 먼저 입력해주세요.'); return; }
  const q = encodeURIComponent(`${song} ${artist}`.trim());
  window.open(`https://www.youtube.com/results?search_query=${q}`, '_blank');
};

window.openAddPost = function() {
  if (!currentUser) return requireLogin('글쓰기는 로그인 후 이용할 수 있습니다.');
  const isSuggestion = currentBoardType === 'suggestion';
  const isSong = currentBoardType === 'song';
  if (isSong) {
    openModal(`<div class="modal-title"><i class="ti ti-music" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>노래 추천하기</div>
      <div class="form-row">
        <div class="form-group"><label>곡명</label><input type="text" id="p-song" placeholder="예: Lemon" autofocus></div>
        <div class="form-group"><label>아티스트</label><input type="text" id="p-artist" placeholder="예: 요네즈 켄시"></div>
      </div>
      <div class="form-group"><label>유튜브 링크 (선택)</label>
        <div class="flex" style="gap:6px">
          <input type="text" id="p-youtube" placeholder="https://youtu.be/..." style="flex:1">
          <button type="button" class="btn btn-sm" onclick="searchYoutubeFor('p-song','p-artist')"><i class="ti ti-search"></i> 유튜브에서 찾기</button>
        </div>
        <div style="font-size:11px;color:var(--text2);margin-top:4px">⚠️ 유튜브 링크가 없으면 이 곡은 노래 이상형월드컵 후보에 들어갈 수 없어요.</div>
      </div>
      <div class="form-group"><label>추천 이유 (선택)</label><textarea id="p-content" placeholder="이 노래를 추천하는 이유를 적어주세요" style="min-height:100px"></textarea></div>
      <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="addPost()">등록</button></div>`);
    return;
  }
  openModal(`<div class="modal-title"><i class="ti ti-edit" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>${isSuggestion?'건의사항':'자유게시판'} 글쓰기</div>
    <div class="form-group"><label>제목</label><input type="text" id="p-title" placeholder="제목을 입력하세요" autofocus></div>
    <div class="form-group"><label>내용</label><textarea id="p-content" placeholder="내용을 입력하세요" style="min-height:140px"></textarea></div>
    <div class="form-group">
      <label>사진 첨부 (최대 4장)</label>
      <input type="file" id="p-images" accept="image/*" multiple onchange="handlePostImageSelect(this)">
      <div style="font-size:11px;color:var(--text2);margin-top:4px">사진을 선택하면 본문 커서 위치에 <code>[이미지]</code> 표시가 들어갑니다. 글 안에서 원하는 자리로 옮겨도 됩니다.</div>
      <div id="p-image-preview" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"></div>
    </div>
    ${isSuggestion?`<label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;margin-bottom:12px"><input type="checkbox" id="p-anon"> 익명으로 작성</label>`:''}
    <div id="p-upload-status" style="font-size:12px;color:var(--text2);margin-bottom:8px"></div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="addPost()">등록</button></div>`);
  postImageFiles = [];
};

window.addPost = async function() {
  const isSong = currentBoardType === 'song';
  let title, songName, artistName, youtubeUrl='';
  if (isSong) {
    songName = document.getElementById('p-song').value.trim();
    artistName = document.getElementById('p-artist').value.trim();
    if (!songName) { alert('곡명을 입력해주세요.'); return; }
    title = artistName ? `${songName} - ${artistName}` : songName;
    youtubeUrl = document.getElementById('p-youtube').value.trim();
    if (youtubeUrl && !getYoutubeId(youtubeUrl)) { alert('유튜브 링크 형식이 올바르지 않아요. 링크를 다시 확인해주세요.'); return; }
  } else {
    title = document.getElementById('p-title').value.trim();
  }
  const content = document.getElementById('p-content').value.trim();
  if (!isSong && (!title || !content)) { alert('제목과 내용을 입력해주세요.'); return; }
  const anon = document.getElementById('p-anon')?.checked || false;
  const statusEl = document.getElementById('p-upload-status');
  let images = [];
  if (postImageFiles.length > 0) {
    if (statusEl) statusEl.textContent = `사진 업로드 중... (0/${postImageFiles.length})`;
    try {
      images = await uploadPostImages(postImageFiles);
    } catch(e) {
      if (statusEl) statusEl.textContent = '사진 업로드 실패: ' + e.message;
      return;
    }
  }
  const data = {
    type: currentBoardType, title, content,
    images,
    anonymous: anon,
    authorName: authorDisplayName(),
    authorUid: currentUser.uid,
    authorEmail: currentUser.email,
    commentCount: 0,
    createdAt: serverTimestamp(),
  };
  if (isSong) { data.songName = songName; data.artistName = artistName; data.youtubeUrl = youtubeUrl; }
  await addDoc(collection(db, 'posts'), data);
  postImageFiles = [];
  closeModal();
  toast(isSong ? '노래를 추천했어요 🎵' : '글을 등록했어요');
};

window.openEditPost = function(id) {
  const p = posts.find(x => x.id === id);
  if (!p) return;
  editPostExistingImages = [...(p.images||[])];
  editPostImageFiles = [];
  openModal(`<div class="modal-title"><i class="ti ti-edit" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>글 수정</div>
    <div class="form-group"><label>제목</label><input type="text" id="ep-title" value="${esc(p.title)}"></div>
    <div class="form-group"><label>내용</label><textarea id="ep-content" style="min-height:140px">${esc(p.content)}</textarea></div>
    <div class="form-group">
      <label>사진 첨부 (최대 4장)</label>
      <input type="file" id="ep-images" accept="image/*" multiple onchange="handleEditPostImageSelect(this)">
      <div style="font-size:11px;color:var(--text2);margin-top:4px">사진을 선택하면 본문 커서 위치에 <code>[이미지]</code> 표시가 들어갑니다.</div>
      <div id="ep-image-preview" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"></div>
    </div>
    <div id="ep-upload-status" style="font-size:12px;color:var(--text2);margin-bottom:8px"></div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="editPost('${id}')">저장</button></div>`);
  renderEditPostImagePreview();
};

window.editPost = async function(id) {
  const title = document.getElementById('ep-title').value.trim();
  const content = document.getElementById('ep-content').value.trim();
  if (!title || !content) { alert('제목과 내용을 입력해주세요.'); return; }
  const statusEl = document.getElementById('ep-upload-status');
  let images = [...editPostExistingImages];
  if (editPostImageFiles.length > 0) {
    if (statusEl) statusEl.textContent = '사진 업로드 중...';
    try {
      const uploaded = await uploadPostImages(editPostImageFiles);
      images = images.concat(uploaded);
    } catch(e) {
      if (statusEl) statusEl.textContent = '사진 업로드 실패: ' + e.message;
      return;
    }
  }
  await updateDoc(doc(db, 'posts', id), {title, content, images});
  editPostImageFiles = []; editPostExistingImages = [];
  closeModal();
  toast('글을 수정했어요');
};

window.deletePost = async function(id) {
  const p = posts.find(x => x.id === id);
  if (!p || !confirm(`"${p.title}" 글을 삭제할까요?`)) return;
  await deleteDoc(doc(db, 'posts', id));
};

window.openPostDetail = async function(id) {
  currentPostId = id;
  document.getElementById('board-list').style.display = 'none';
  const wrap = document.getElementById('board-detail');
  wrap.style.display = '';
  wrap.innerHTML = `<div style="font-size:13px;color:var(--text2)">불러오는 중...</div>`;
  await loadComments(id);
  renderPostDetail();
};

async function loadComments(postId) {
  const snap = await getDocs(query(collection(db, 'posts', postId, 'comments'), orderBy('createdAt', 'asc')));
  postComments = snap.docs.map(d => ({id: d.id, ...d.data()}));
}

function renderPostDetail() {
  const p = posts.find(x => x.id === currentPostId);
  const wrap = document.getElementById('board-detail');
  if (!p || !wrap) return;
  const date = p.createdAt ? new Date(p.createdAt.seconds * 1000) : new Date();
  const displayName = p.anonymous ? '익명' : resolveAuthorName(p.authorUid, p.authorName);
  wrap.innerHTML = `
    <button class="btn btn-sm" style="margin-bottom:12px" onclick="closePostDetail()"><i class="ti ti-arrow-left"></i> 목록으로</button>
    <div class="notice-card" style="cursor:default">
      <div style="font-size:17px;font-weight:500;margin-bottom:6px">${esc(p.title)}</div>
      <div style="font-size:12px;color:var(--text3);margin-bottom:14px">${esc(displayName)} · ${formatDate(date)}</div>
      <div style="font-size:14px;line-height:1.8">${(p.images&&p.images.length>0) ? renderPostBodyWithImages(p.content, p.images) : renderClampedText(p.content, 500)}</div>
    </div>
    <div style="margin-top:16px">
      <div style="font-size:13px;font-weight:500;margin-bottom:10px">댓글 ${postComments.length}개</div>
      <div id="comment-list" style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px">
        ${postComments.length===0?'<div style="font-size:13px;color:var(--text2)">첫 댓글을 남겨보세요.</div>':postComments.map(c=>{
          const cdate = c.createdAt ? new Date(c.createdAt.seconds*1000) : new Date();
          const canDel = isAdmin || (currentUser && c.authorUid === currentUser.uid);
          return `<div style="background:var(--bg2);border-radius:var(--radius);padding:10px 12px">
            <div class="flex-between"><span style="font-size:12px;font-weight:500">${esc(resolveAuthorName(c.authorUid, c.authorName))}</span>
            ${canDel?`<button class="btn btn-sm" style="padding:2px 6px" onclick="deleteComment('${c.id}')"><i class="ti ti-trash" style="font-size:12px"></i></button>`:''}</div>
            <div style="font-size:13px;margin-top:4px">${renderClampedText(c.content, 300)}</div>
            <div style="font-size:10px;color:var(--text3);margin-top:4px">${formatDate(cdate)}</div>
          </div>`;
        }).join('')}
      </div>
      <div class="flex" style="gap:8px">
        <input type="text" id="comment-input" placeholder="댓글을 입력하세요" style="flex:1" onkeydown="onEnterKey(event, addComment)">
        <button class="btn btn-primary btn-sm" onclick="addComment()">등록</button>
      </div>
    </div>`;
}

window.closePostDetail = function() {
  currentPostId = null;
  document.getElementById('board-detail').style.display = 'none';
  document.getElementById('board-list').style.display = '';
};

window.addComment = async function() {
  if (!currentUser) return requireLogin('댓글 작성은 로그인 후 이용할 수 있습니다.');
  const input = document.getElementById('comment-input');
  const content = input.value.trim();
  if (!content) return;
  await addDoc(collection(db, 'posts', currentPostId, 'comments'), {
    content,
    authorName: authorDisplayName(),
    authorUid: currentUser.uid,
    createdAt: serverTimestamp(),
  });
  await updateDoc(doc(db, 'posts', currentPostId), {commentCount: postComments.length + 1});
  input.value = '';
  await loadComments(currentPostId);
  renderPostDetail();
};

window.deleteComment = async function(commentId) {
  if (!confirm('댓글을 삭제할까요?')) return;
  await deleteDoc(doc(db, 'posts', currentPostId, 'comments', commentId));
  await updateDoc(doc(db, 'posts', currentPostId), {commentCount: Math.max(0, postComments.length - 1)});
  await loadComments(currentPostId);
  renderPostDetail();
};

// ── 회원 CRUD ─────────────────────────────────────────────────────
const ALIAS_HINT = '벙 참석자·정산 이름을 입력할 때 별명으로도 찾을 수 있어요. 대소문자·띄어쓰기는 구분하지 않아요.';

window.openAddMember = function() {
  openModal(`<div class="modal-title"><i class="ti ti-user-plus" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>회원 추가</div>
    <div class="form-row"><div class="form-group"><label>이름</label><input type="text" id="m-name" placeholder="닉네임" autofocus></div><div class="form-group"><label>가입일</label><input type="date" id="m-join" value="${todayStr()}"></div></div>
    <div class="form-group"><label>별명 (선택)</label><input type="text" id="m-aliases" placeholder="예: 의석, uiseok — 쉼표로 여러 개"><div class="settle-hint">${ALIAS_HINT}</div></div>
    <div class="form-group"><label>메모 (선택)</label><textarea id="m-memo" placeholder="특이사항 등"></textarea></div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="addMember()">추가</button></div>`);
};

// 이름/별명이 다른 회원과 겹치면 입력할 때 누구인지 헷갈리므로 저장 전에 한 번 확인.
// 수정할 때는 새로 바뀐 이름·새로 추가한 별명만 확인 (메모만 고쳐도 매번 묻지 않도록)
function newlyAddedAliases(aliases, prev) {
  const before = new Set(memberAliases(prev).map(normName));
  return aliases.filter(a => !before.has(normName(a)));
}
function confirmNameAndAliases(name, aliases, selfId, prev) {
  const k = normName(name);
  if (!prev || normName(prev.name) !== k) {
    const sameName = members.find(m => m.id !== selfId && normName(m.name) === k);
    if (sameName && !confirm(`이미 "${sameName.name}" 회원이 있어요. 같은 이름으로 저장할까요?`)) return false;
    const aliasOwner = members.find(m => m.id !== selfId && memberAliases(m).some(a => normName(a) === k));
    if (aliasOwner && !confirm(`"${name}"은(는) ${aliasOwner.name} 회원의 별명이에요. 그래도 이 이름으로 저장할까요?`)) return false;
  }
  const conflicts = findAliasConflicts(prev ? newlyAddedAliases(aliases, prev) : aliases, selfId);
  if (conflicts.length && !confirm(`다른 회원과 겹치는 별명이 있어요.\n${conflicts.join('\n')}\n\n그래도 저장할까요? (겹치는 별명으로 입력하면 누구인지 직접 골라야 해요)`)) return false;
  return true;
}

window.addMember = async function() {
  const name = document.getElementById('m-name').value.trim();
  const joinDate = document.getElementById('m-join').value;
  if (!name || !joinDate) { alert('이름과 가입일을 입력해주세요.'); return; }
  const aliases = parseAliasInput(document.getElementById('m-aliases').value, name);
  if (!confirmNameAndAliases(name, aliases, null)) return;
  const memo = document.getElementById('m-memo').value.trim();
  const numId = nextMemberId++;
  await addDoc(collection(db, 'members'), {numId, name, aliases, joinDate, lastAttend: null, contacted: false, memo});
  closeModal();
  toast(`${name} 회원을 추가했어요`);
};

window.openEditMember = function(id) {
  const m = members.find(x => x.id === id);
  if (!m) return;
  openModal(`<div class="modal-title"><i class="ti ti-edit" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>회원 수정 — ${esc(m.name)}</div>
    <div class="form-row"><div class="form-group"><label>이름</label><input type="text" id="e-name" value="${esc(m.name)}"></div><div class="form-group"><label>가입일</label><input type="date" id="e-join" value="${esc(m.joinDate)}"></div></div>
    <div class="form-group"><label>별명</label><input type="text" id="e-aliases" value="${esc(memberAliases(m).join(', '))}" placeholder="예: 의석, uiseok — 쉼표로 여러 개"><div class="settle-hint">${ALIAS_HINT}</div></div>
    <div class="form-group"><label>최근 참여일</label><input type="date" id="e-attend" value="${esc(m.lastAttend||'')}"></div>
    <div class="form-group"><label>생일 (선택)</label><input type="date" id="e-birthday" value="${esc(m.birthday||'')}"></div>
    <div class="form-group"><label>메모</label><textarea id="e-memo">${esc(m.memo||'')}</textarea></div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="editMember('${id}')">저장</button></div>`);
};

window.editMember = async function(id) {
  const m = members.find(x => x.id === id);
  if (!m) return;
  const name = document.getElementById('e-name').value.trim() || m.name;
  const aliases = parseAliasInput(document.getElementById('e-aliases').value, name);
  if (!confirmNameAndAliases(name, aliases, id, m)) return;
  await updateDoc(doc(db, 'members', id), {
    name, aliases,
    joinDate: document.getElementById('e-join').value || m.joinDate,
    lastAttend: document.getElementById('e-attend').value || null,
    birthday: document.getElementById('e-birthday').value || null,
    memo: document.getElementById('e-memo').value.trim(),
  });
  closeModal();
  toast('회원 정보를 저장했어요');
};

// 회원 명단의 "별명" 칸에서 바로 여는 간단 편집창
window.openEditAliases = function(id) {
  const m = members.find(x => x.id === id);
  if (!m) return;
  openModal(`<div class="modal-title"><i class="ti ti-tags" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>별명 — ${esc(m.name)}</div>
    <div class="form-group"><label>별명 (쉼표로 여러 개)</label><input type="text" id="alias-input" value="${esc(memberAliases(m).join(', '))}" placeholder="예: 의석, uiseok" autofocus onkeydown="onEnterKey(event, () => saveAliases(${jsArg(id)}))"><div class="settle-hint">${ALIAS_HINT}</div></div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="saveAliases(${jsArg(id)})">저장</button></div>`);
};

window.saveAliases = async function(id) {
  const m = members.find(x => x.id === id);
  const input = document.getElementById('alias-input');
  if (!m || !input) return;
  const aliases = parseAliasInput(input.value, m.name);
  const conflicts = findAliasConflicts(newlyAddedAliases(aliases, m), id);
  if (conflicts.length && !confirm(`다른 회원과 겹치는 별명이 있어요.\n${conflicts.join('\n')}\n\n그래도 저장할까요?`)) return;
  await updateDoc(doc(db, 'members', id), {aliases});
  closeModal();
  toast(aliases.length ? `${m.name}: ${aliases.join(', ')}` : `${m.name} 별명을 비웠어요`);
};

// 전체 회원 별명을 한 화면에서 몰아서 입력
window.openAliasManager = function() {
  if (!isAdmin) return;
  const list = sortMembersByName(members);
  openModal(`<div class="modal-title"><i class="ti ti-tags" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>별명 관리</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:12px;line-height:1.6">${ALIAS_HINT}<br>쉼표로 여러 개를 넣을 수 있어요. (예: 고의석 → <span class="alias-chip">의석</span><span class="alias-chip">uiseok</span>)</div>
    <input type="search" placeholder="회원 찾기" oninput="filterAliasManager(this.value)" style="margin-bottom:10px">
    <div id="alias-manager-list" style="display:flex;flex-direction:column;gap:6px;max-height:50vh;overflow-y:auto;margin-bottom:14px;padding-right:2px">
      ${list.map(m => `<label class="alias-row" data-search="${esc(memberKeys(m).join(' '))}" style="display:flex;align-items:center;gap:10px">
        <span style="font-size:13px;font-weight:500;min-width:84px;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(m.name)}</span>
        <input type="text" class="alias-manager-input" data-id="${m.id}" value="${esc(memberAliases(m).join(', '))}" placeholder="별명 없음" style="flex:1;min-width:0">
      </label>`).join('')}
    </div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">닫기</button><button class="btn btn-primary" onclick="saveAliasManager()">저장</button></div>`, 'lg');
};

window.filterAliasManager = function(q) {
  const key = normName(q);
  document.querySelectorAll('#alias-manager-list .alias-row').forEach(row => {
    row.classList.toggle('is-hidden', !!key && !(row.dataset.search || '').includes(key));
  });
};

window.saveAliasManager = async function() {
  const changes = [];
  document.querySelectorAll('.alias-manager-input').forEach(input => {
    const m = members.find(x => x.id === input.dataset.id);
    if (!m) return;
    const aliases = parseAliasInput(input.value, m.name);
    if (aliases.join('\u0000') !== memberAliases(m).join('\u0000')) changes.push({m, aliases});
  });
  if (changes.length === 0) { closeModal(); return; }
  // 저장 후의 상태 기준으로 겹치는 별명 확인
  const next = members.map(m => ({...m, aliases: (changes.find(c => c.m.id === m.id) || {}).aliases || memberAliases(m)}));
  const conflicts = [];
  changes.forEach(({m, aliases}) => newlyAddedAliases(aliases, m).forEach(a => {
    const k = normName(a);
    next.forEach(o => { if (o.id !== m.id && memberKeys(o).includes(k)) conflicts.push(`"${a}" (${m.name}) ↔ ${o.name}`); });
  }));
  if (conflicts.length && !confirm(`겹치는 별명이 있어요.\n${[...new Set(conflicts)].join('\n')}\n\n그래도 저장할까요?`)) return;
  for (const {m, aliases} of changes) await updateDoc(doc(db, 'members', m.id), {aliases});
  closeModal();
  toast(`${changes.length}명의 별명을 저장했어요`);
};

window.deleteMember = async function(id) {
  const m = members.find(x => x.id === id);
  if (!m || !confirm(`"${m.name}" 회원을 삭제할까요?`)) return;
  await deleteDoc(doc(db, 'members', id));
  for (const b of bungs) {
    if (b.attendees && b.attendees.includes(id)) {
      await updateDoc(doc(db, 'bungs', b.id), {
        attendees: b.attendees.filter(a => a !== id),
        ...(b.hostId === id ? {hostId: null} : {})
      });
    }
  }
  toast(`${m.name} 회원을 삭제했어요`, 'info');
};

window.toggleContact = async function(id, val) {
  await updateDoc(doc(db, 'members', id), {contacted: val});
};

// ── 프로필 연동 (계정 ↔ 회원 매칭) ──────────────────────────────────
function getMyMember() {
  if (!currentUser) return null;
  return members.find(m => m.linkedUid === currentUser.uid) || null;
}

function hasPendingLink() {
  return !!currentUser && members.some(m => m.linkPendingUid === currentUser.uid);
}
function onMembersUpdatedForProfileLink() {
  if (!currentUser || !membersLoaded) return;
  if (profileLinkCheckPending) {
    profileLinkCheckPending = false;
    setTimeout(checkProfileLink, 400);
  }
  // 연결 팝업이 떠 있는데 연결이 확인되면(운영진 승인 등) 자동으로 닫음
  if (document.getElementById('link-profile-modal') && (getMyMember() || hasPendingLink())) closeModal();
}

function checkProfileLink() {
  if (!currentUser || !membersLoaded) return;
  // 이미 다른 팝업을 보고 있으면 그 위에 덮어쓰지 않음
  if (document.getElementById('modal-backdrop').classList.contains('open')) return;
  if (getMyMember() || hasPendingLink()) return;
  openLinkProfileModal();
}

window.openLinkProfileModal = function() {
  if (!currentUser) return requireLogin('프로필 연결은 로그인 후 이용할 수 있습니다.');
  if (!membersLoaded) { toast('회원 명단을 불러오는 중이에요. 잠시 후 다시 눌러주세요', 'info'); return; }
  if (getMyMember()) { alert('이미 프로필이 연결되어 있습니다.'); return; }
  if (hasPendingLink()) { alert('이미 연결 요청을 보냈어요. 운영진 확인 후 적용돼요.'); return; }
  const unlinked = members.filter(m => !m.linkedUid && !m.linkPendingUid);
  openModal(`<div class="modal-title" id="link-profile-modal"><i class="ti ti-user-circle" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>내 프로필 연결</div>
    <div style="font-size:13px;color:var(--text2);margin-bottom:14px;line-height:1.7">${isAdmin?'명단에서 본인 이름을 선택해주세요. 운영진 계정은 즉시 연결됩니다.':'처음 로그인하셨네요! 명단에서 본인 이름을 선택해주세요.<br>운영진 확인 후 연결이 확정됩니다.'}</div>
    <div class="form-group"><label>본인 이름 선택</label>
      <select id="link-member-select"><option value="">선택하세요</option>
      ${sortMembersByName(unlinked).map(m=>`<option value="${m.id}">${esc(m.name)}</option>`).join('')}
      </select>
    </div>
    ${unlinked.length===0?'<div class="alert alert-info" style="margin-bottom:12px">연결 가능한 명단이 없습니다. 운영진에게 문의해주세요.</div>':''}
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">나중에</button><button class="btn btn-primary" onclick="requestProfileLink()">${isAdmin?'바로 연결':'연결 요청'}</button></div>`);
};

window.requestProfileLink = async function() {
  const id = document.getElementById('link-member-select').value;
  if (!id) { alert('이름을 선택해주세요.'); return; }
  if (isAdmin) {
    await updateDoc(doc(db, 'members', id), { linkedUid: currentUser.uid });
    closeModal();
    toast('프로필이 연결되었어요');
    return;
  }
  await updateDoc(doc(db, 'members', id), {
    linkPendingUid: currentUser.uid,
    linkPendingEmail: currentUser.email,
    linkPendingName: currentUser.displayName || currentUser.email,
  });
  closeModal();
  toast('연결 요청을 보냈어요. 운영진 확인 후 적용돼요.', 'info');
};

window.approveProfileLink = async function(id) {
  const m = members.find(x => x.id === id);
  if (!m || !m.linkPendingUid) return;
  if (!confirm(`"${m.name}" 회원을 ${m.linkPendingName}(${m.linkPendingEmail}) 계정과 연결할까요?`)) return;
  await updateDoc(doc(db, 'members', id), {
    linkedUid: m.linkPendingUid,
    linkPendingUid: null, linkPendingEmail: null, linkPendingName: null,
  });
};

window.rejectProfileLink = async function(id) {
  const m = members.find(x => x.id === id);
  if (!m || !confirm('연결 요청을 거부할까요?')) return;
  await updateDoc(doc(db, 'members', id), {linkPendingUid: null, linkPendingEmail: null, linkPendingName: null});
};

window.unlinkProfile = async function(id) {
  const m = members.find(x => x.id === id);
  if (!m || !confirm(`"${m.name}" 회원의 계정 연결을 해제할까요?`)) return;
  await updateDoc(doc(db, 'members', id), {linkedUid: null});
};


// ── 회원 전용 보호 ───────────────────────────────────────────────────
// Firestore 규칙(firestore.rules)이 accessControl/main의 회원 목록으로 접근을 막는다.
// 이 목록은 운영진이 앱을 열 때(회원 명단을 서버에서 받은 뒤) 자동으로 맞춘다.
// 연결 안 된 사람은 accessControl/directory에서 이름을 골라 연결 요청만 할 수 있다.
let membersFromServer = false;
let _aclSyncTimer = null, _aclLastKey = '', _aclShrinkBlocked = null;
function scheduleAclSync() { clearTimeout(_aclSyncTimer); _aclSyncTimer = setTimeout(() => syncAccessControl(), 1500); }
function computeAcl() {
  const memberUids = new Set(members.map(m => m.linkedUid).filter(Boolean));
  const adminUids = new Set(members.filter(m => m.linkedUid && (m.role === 'admin' || m.role === 'host')).map(m => m.linkedUid));
  if (currentUser && ADMIN_EMAILS.includes(currentUser.email)) { memberUids.add(currentUser.uid); adminUids.add(currentUser.uid); }
  const directory = sortMembersByName(members.filter(m => !m.linkedUid)).map(m => ({ id:m.id, name:m.name || '', pendingUid:m.linkPendingUid || null }));
  return { memberUids:[...memberUids].sort(), adminUids:[...adminUids].sort(), directory };
}
async function syncAccessControl(opts = {}) {
  // 명단을 서버에서 제대로 받은 운영진만 (오프라인 캐시·빈 명단으로 목록을 덮어쓰면 회원들이 잠길 수 있음)
  if (!isAdmin || !currentUser || !membersLoaded || !membersFromServer || !members.length) return { skipped:'not-ready' };
  const acl = computeAcl();
  const key = JSON.stringify(acl);
  if (!opts.force && key === _aclLastKey) return { ok:true, cached:true, ...acl };
  try {
    const cur = await getDoc(doc(db, 'accessControl', 'main'));
    const curD = cur.exists() ? cur.data() : null;
    // 안전장치: 한꺼번에 여러 명이 빠지면 자동으로는 반영하지 않고 운영진에게 확인받음
    if (curD && Array.isArray(curD.memberUids) && !opts.allowShrink) {
      const removed = curD.memberUids.filter(u => !acl.memberUids.includes(u));
      if (removed.length > Math.max(3, curD.memberUids.length * 0.3)) { _aclShrinkBlocked = removed.length; return { skipped:'shrink', removed:removed.length }; }
    }
    _aclShrinkBlocked = null;
    const same = (a, b) => JSON.stringify([...(a||[])].sort()) === JSON.stringify(b);
    if (!curD || !same(curD.memberUids, acl.memberUids) || !same(curD.adminUids, acl.adminUids))
      await setDoc(doc(db, 'accessControl', 'main'), { memberUids:acl.memberUids, adminUids:acl.adminUids, updatedAt:serverTimestamp() });
    const dir = await getDoc(doc(db, 'accessControl', 'directory'));
    if (!dir.exists() || JSON.stringify(dir.data().members || []) !== JSON.stringify(acl.directory))
      await setDoc(doc(db, 'accessControl', 'directory'), { members:acl.directory, updatedAt:serverTimestamp() });
    _aclLastKey = key;
    return { ok:true, ...acl };
  } catch (e) { console.warn('접근 목록을 맞추지 못했어요', e); return { error:e }; }
}

// 운영진: 회원 명단 탭 → 🔒 접근 보호
window.openAccessControl = async function() {
  if (!isAdmin) return;
  openModal(`<div class="modal-title">🔒 회원 전용 보호</div><div style="font-size:13px;color:var(--text2)">확인하는 중...</div>`, 'lg');
  const r = await syncAccessControl({ force:true });
  let main = null, rules = '';
  try { const s = await getDoc(doc(db, 'accessControl', 'main')); main = s.exists() ? s.data() : null; } catch (e) {}
  // 규칙 파일의 OWNER_EMAILS 자리에 앱에 설정된 운영진 이메일을 채워서 보여줌 (저장소 파일에는 이메일을 적지 않음)
  try { const res = await fetch('firestore.rules', { cache:'no-store' }); if (res.ok) rules = (await res.text()).replace(/OWNER_EMAILS/g, ADMIN_EMAILS.map(e => `'${e}'`).join(', ')); } catch (e) {}
  const linked = members.filter(m => m.linkedUid);
  const unlinked = members.filter(m => !m.linkedUid);
  const pending = members.filter(m => m.linkPendingUid);
  const updated = main?.updatedAt?.seconds ? formatDate(new Date(main.updatedAt.seconds * 1000)) : '';
  const ready = !!main && (main.memberUids || []).length > 0;
  openModal(`<div class="modal-title">🔒 회원 전용 보호</div>
    <div style="font-size:13px;color:var(--text2);line-height:1.7;margin-bottom:12px">지금은 구글 계정으로 로그인만 하면 <b>누구나</b> 회원 정보·게시글을 볼 수 있어요. 보호를 켜면 <b>프로필이 연결된 회원만</b> 앱을 쓸 수 있고, 처음 온 사람은 이름을 골라 연결 요청 → 운영진 승인 후에 들어올 수 있어요.</div>
    <div class="${ready ? 'alert alert-info' : 'alert alert-warning'}" style="font-size:13px"><i class="ti ti-${ready ? 'circle-check' : 'alert-triangle'}"></i><div>
      ${ready ? `<b>1단계 완료 — 회원 목록 준비됨</b><br>연결된 회원 ${(main.memberUids||[]).length}명 · 운영진 ${(main.adminUids||[]).length}명이 등록돼 있어요${updated ? ` (${updated} 갱신)` : ''}. 회원이 연결·해제되면 운영진이 앱을 열 때 자동으로 맞춰져요.`
        : `<b>회원 목록을 아직 만들지 못했어요.</b> ${r.error ? esc(awardsDbError(r.error)) : '회원 명단을 다 불러온 뒤 다시 열어주세요.'}`}
      ${r.skipped === 'shrink' ? `<br><span style="color:var(--danger)">⚠️ 회원 ${r.removed}명이 한꺼번에 목록에서 빠지게 돼서 자동 갱신을 멈췄어요. 회원 정리를 한 게 맞다면 <a href="#" onclick="forceAclSync();return false">그래도 갱신</a>을 눌러주세요.</span>` : ''}
    </div></div>
    ${unlinked.length ? `<div class="alert alert-warning" style="font-size:12px"><i class="ti ti-user-question"></i><div>프로필이 <b>연결 안 된 회원 ${unlinked.length}명</b>은 보호를 켜면 연결 요청 화면만 보게 돼요. 먼저 단톡방에 "앱 로그인 → 내 프로필 연결"을 안내해주세요.${pending.length ? ` (지금 승인 대기 ${pending.length}명 — 회원 명단 탭 위에서 승인)` : ''}<br><span style="color:var(--text2)">${unlinked.slice(0, 30).map(m => esc(m.name)).join(', ')}${unlinked.length > 30 ? ' …' : ''}</span></div></div>` : ''}
    <div style="font-size:13px;font-weight:600;margin:14px 0 6px">2단계 — Firebase에 규칙 붙여넣기</div>
    <ol style="font-size:13px;line-height:1.9;padding-left:20px;margin-bottom:10px">
      <li><a href="https://console.firebase.google.com/project/kiku-manager/firestore/rules" target="_blank" rel="noopener">Firebase 콘솔 → Firestore Database → 규칙</a> 열기</li>
      <li>원래 있던 내용을 전부 지우고, 아래 규칙을 <b>복사해서 붙여넣기</b></li>
      <li><b>게시</b> 누르기 — 1분 안에 적용돼요</li>
    </ol>
    ${rules ? `<textarea readonly class="rules-box" id="rules-text">${esc(rules)}</textarea>
      <div class="flex" style="justify-content:flex-end;margin:6px 0 12px"><button class="btn btn-sm btn-primary" onclick="copyText(document.getElementById('rules-text').value,this)"><i class="ti ti-copy"></i> 규칙 복사</button></div>`
      : `<div class="alert alert-warning" style="font-size:12px">규칙 파일을 불러오지 못했어요. 저장소의 firestore.rules 파일 내용을 붙여넣어 주세요.</div>`}
    <details style="font-size:12px;color:var(--text2);margin-bottom:12px"><summary style="cursor:pointer">되돌리고 싶다면</summary>
      <div style="margin-top:6px">규칙 화면 왼쪽의 예전 버전(로그인만 하면 허용)을 눌러 다시 게시하면 원래대로 돌아가요. 모임 주인 계정(앱에 등록된 운영진 이메일)은 규칙이 어떻든 항상 들어올 수 있어서 잠길 일은 없어요.</div></details>
    <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">닫기</button></div>`, 'lg');
};
window.forceAclSync = async function() {
  if (!confirm('목록에서 빠지는 회원은 앱을 쓸 수 없게 돼요. 그래도 지금 명단대로 갱신할까요?')) return;
  const r = await syncAccessControl({ force:true, allowShrink:true });
  toast(r.ok ? '회원 목록을 갱신했어요' : '갱신하지 못했어요', r.ok ? 'success' : 'error');
  if (r.ok) openAccessControl();
};

// ── 연결 안 된 사람이 보는 화면 (규칙이 켜져 있을 때) ──
let _gateUnsub = null;
function isPermissionDenied(e) { return e?.code === 'permission-denied' || /insufficient permissions/i.test(e?.message || ''); }
function handleAccessDenied(e) {
  if (!isPermissionDenied(e) || !currentUser) return false;
  showAccessGate();
  return true;
}
function hideAccessGate() {
  if (_gateUnsub) { _gateUnsub(); _gateUnsub = null; }
  document.getElementById('access-gate')?.remove();
}
async function showAccessGate() {
  if (document.getElementById('access-gate')) return;
  const el = document.createElement('div');
  el.id = 'access-gate';
  el.className = 'access-gate';
  el.innerHTML = `<div class="access-card"><div style="font-size:42px">🎤</div><div style="font-size:13px;color:var(--text2)">확인하는 중...</div></div>`;
  document.body.appendChild(el);
  setSyncStatus('connected', '회원 승인 대기 중');
  // 운영진이 승인해서 목록에 내 계정이 들어오면 바로 앱 열기
  _gateUnsub = onSnapshot(doc(db, 'accessControl', 'main'), snap => {
    if ((snap.data()?.memberUids || []).includes(currentUser?.uid)) {
      hideAccessGate();
      unsubscribers.forEach(u => u()); unsubscribers = [];
      loadData();
      toast('승인됐어요! KIKU에 온 걸 환영해요 🎤');
    }
  }, () => {});
  renderAccessGate();
}
async function renderAccessGate() {
  const el = document.getElementById('access-gate');
  if (!el || !currentUser) return;
  let dir = [];
  try { const s = await getDoc(doc(db, 'accessControl', 'directory')); dir = s.exists() ? (s.data().members || []) : []; } catch (e) {}
  let requested = null;
  try { requested = JSON.parse(localStorage.getItem('kiku-link-request') || 'null'); } catch (e) {}
  if (requested && requested.uid !== currentUser.uid) requested = null;
  const mine = dir.find(d => d.pendingUid === currentUser.uid) || (requested && dir.find(d => d.id === requested.id));
  const choices = dir.filter(d => !d.pendingUid || d.pendingUid === currentUser.uid);
  el.innerHTML = `<div class="access-card">
    <div style="font-size:42px;margin-bottom:6px">🎤</div>
    <div style="font-size:18px;font-weight:600;margin-bottom:6px">KIKU 회원 전용이에요</div>
    <div style="font-size:13px;color:var(--text2);line-height:1.7;margin-bottom:16px">${esc(currentUser.email || '')} 계정은 아직 회원 명단과 연결되지 않았어요.</div>
    ${mine ? `<div class="alert alert-info" style="text-align:left;font-size:13px"><i class="ti ti-clock"></i><div><b>"${esc(mine.name)}"</b>(으)로 연결 요청을 보냈어요.<br>운영진이 승인하면 이 화면이 자동으로 열려요.</div></div>
      <button class="btn btn-sm" style="margin-top:4px" onclick="localStorage.removeItem('kiku-link-request');renderAccessGate()">다른 이름으로 다시 요청</button>`
    : `<div style="text-align:left;margin-bottom:10px"><label style="font-size:12px;color:var(--text2)">명단에서 본인 이름을 골라주세요</label>
        <select id="gate-member" style="margin-top:4px"><option value="">선택하세요</option>${choices.map(d => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select></div>
      ${choices.length ? '' : '<div style="font-size:12px;color:var(--warn);margin-bottom:10px">연결할 수 있는 이름이 없어요. 운영진에게 명단 추가를 부탁해주세요.</div>'}
      <button class="btn btn-primary" style="width:100%" onclick="requestLinkFromGate()">연결 요청 보내기</button>`}
    <div style="font-size:12px;color:var(--text3);margin-top:16px">다른 계정으로 로그인했다면 <a href="#" onclick="signOut();return false">로그아웃</a></div>
  </div>`;
}
window.renderAccessGate = renderAccessGate;
window.requestLinkFromGate = async function() {
  const id = document.getElementById('gate-member')?.value;
  if (!id) { alert('이름을 골라주세요.'); return; }
  try {
    await updateDoc(doc(db, 'members', id), {
      linkPendingUid: currentUser.uid, linkPendingEmail: currentUser.email, linkPendingName: currentUser.displayName || currentUser.email,
    });
    try { localStorage.setItem('kiku-link-request', JSON.stringify({ uid:currentUser.uid, id })); } catch (e) {}
    toast('연결 요청을 보냈어요. 운영진 승인 후 열려요', 'info');
    renderAccessGate();
  } catch (e) {
    alert(isPermissionDenied(e) ? '이 이름은 이미 다른 계정과 연결돼 있어요. 운영진에게 문의해주세요.' : '요청하지 못했어요: ' + e.message);
  }
};

// ── 역할 부여 (운영진/모임장) ────────────────────────────────────
window.openSetRole = function(id) {
  if (!isAdmin) return;
  const m = members.find(x => x.id === id);
  if (!m) return;
  openModal(`<div class="modal-title"><i class="ti ti-crown" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>역할 지정 — ${esc(m.name)}</div>
    <div style="font-size:13px;color:var(--text2);margin-bottom:14px;line-height:1.7">운영진과 모임장은 동일한 관리 권한을 가집니다. 역할을 가진 회원은 계정 연결 시 자동으로 운영진 권한이 부여됩니다.</div>
    <div class="form-group"><label>역할</label>
      <select id="role-select">
        <option value="" ${!m.role?'selected':''}>일반 회원</option>
        <option value="admin" ${m.role==='admin'?'selected':''}>운영진</option>
        <option value="host" ${m.role==='host'?'selected':''}>모임장</option>
      </select>
    </div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="saveRole('${id}')">저장</button></div>`);
};

window.saveRole = async function(id) {
  if (!isAdmin) return;
  const role = document.getElementById('role-select').value || null;
  await updateDoc(doc(db, 'members', id), {role});
  closeModal();
  toast('역할을 저장했어요');
};

// ── 프로필 커스텀 (본인만 수정 가능) ────────────────────────────────
window.openEditMyProfile = function(id) {
  const m = members.find(x => x.id === id);
  if (!m || !currentUser || m.linkedUid !== currentUser.uid) { alert('본인 프로필만 수정할 수 있습니다.'); return; }
  openModal(`<div class="modal-title"><i class="ti ti-user-circle" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>내 프로필 수정</div>
    <div class="form-group"><label>닉네임</label><input type="text" id="mp-name" value="${esc(m.name)}"></div>
    <div class="form-group"><label>프로필 사진</label>
      <div class="flex" style="gap:10px;align-items:center">
        ${m.photoURL?`<img ${imgSrcAttr(m.photoURL)} style="width:44px;height:44px;border-radius:50%;object-fit:cover">`:''}
        <input type="file" id="mp-photo" accept="image/*" style="flex:1">
      </div>
    </div>
    <div class="form-group"><label>한줄소개</label><input type="text" id="mp-bio" value="${esc(m.bio||'')}" placeholder="나를 소개해보세요" maxlength="60"></div>
    <div class="form-row">
      <div class="form-group"><label>최애 아티스트</label><input type="text" id="mp-artist" value="${esc(m.favArtist||'')}" placeholder="예: 요네즈 켄시"></div>
      <div class="form-group"><label>최애곡</label><input type="text" id="mp-song" value="${esc(m.favSong||'')}" placeholder="예: Lemon"></div>
    </div>
    <div class="form-group"><label>🎤 애창곡 (18번) — 한 줄에 한 곡, 최대 10곡</label><textarea id="mp-sig" rows="4" placeholder="Lemon - 요네즈 켄시&#10;Dry Flower - 유우리 https://youtu.be/...">${esc(signatureSongsText(m))}</textarea><div class="settle-hint">"노래 - 가수" 형식으로 적고, 유튜브 링크를 붙이면 인트로 퀴즈에도 나와요. 노래방 도우미의 "오늘 뭐 부르지?"에서 뽑혀요.</div></div>
    <div class="form-group"><label>생일 (선택)</label><input type="date" id="mp-birthday" value="${esc(m.birthday||'')}"></div>
    <div id="mp-status" style="font-size:12px;color:var(--text2);margin-bottom:8px"></div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="saveMyProfile('${id}')">저장</button></div>`);
};

window.saveMyProfile = async function(id) {
  const m = members.find(x => x.id === id);
  if (!m || !currentUser || m.linkedUid !== currentUser.uid) return;
  const name = document.getElementById('mp-name').value.trim();
  if (!name) { alert('닉네임을 입력해주세요.'); return; }
  const bio = document.getElementById('mp-bio').value.trim();
  const favArtist = document.getElementById('mp-artist').value.trim();
  const favSong = document.getElementById('mp-song').value.trim();
  const birthday = document.getElementById('mp-birthday').value || null;
  const file = document.getElementById('mp-photo').files[0];
  const statusEl = document.getElementById('mp-status');
  const signatureSongs = parseSignatureSongs(document.getElementById('mp-sig')?.value || '');
  const updates = {name, bio, favArtist, favSong, birthday, signatureSongs};
  try {
    if (file) {
      statusEl.textContent = '사진 업로드 중...';
      updates.photoURL = await uploadImage(file, `profiles/${id}_${Date.now()}_${file.name}`, { maxSide: 480, quality: 0.85 });
    }
    await updateDoc(doc(db, 'members', id), updates);
    if (file && m.photoURL && m.photoURL !== updates.photoURL) deleteKkImage(m.photoURL); // DB에 있던 예전 프로필 사진 정리
    closeModal();
    toast('프로필을 저장했어요');
    // 보고 있던 내 프로필 화면도 바로 갱신 (예전에는 다른 화면에 갔다 와야 바뀌었음)
    setTimeout(() => { if (currentTab === 'profile' && selectedMemberId === id) renderMemberProfile(id); }, 300);
  } catch(e) {
    statusEl.textContent = '저장 실패: ' + e.message;
  }
};

// ── 벙 CRUD ───────────────────────────────────────────────────────
// 참석자 선택기: 체크박스 목록과 위쪽 태그(선택한 순서)를 attendeeOrder로 동기화한다.
const attendeeOrder = {add: [], edit: []};

function memberSelectHTML(mode, checkedIds=[]) {
  attendeeOrder[mode] = checkedIds.filter(id => members.some(m => m.id === id));
  return `<div style="display:flex;gap:6px;margin-bottom:6px">
    <input type="text" id="member-search${mode==='edit'?'-edit':''}" placeholder="이름·별명 입력 후 엔터 (쉼표로 여러 명)" autocomplete="off" style="flex:1;min-width:0" oninput="onAttendeeQuery('${mode}')" onkeydown="handleAttendeeInput(event,'${mode}')">
    <button class="btn btn-sm" onclick="handleAttendeeAdd('${mode}')" type="button" style="flex-shrink:0">추가</button>
  </div>
  <div class="picker-msg" id="${mode}-picker-msg"></div>
  <div id="${mode}-tag-area" class="tag-area">${attendeeTagsHTML(mode)}</div>
  <div class="attendee-scroll" id="${mode}-attendee-list">${sortMembersByName(members).map(m => {
    const aliases = memberAliases(m);
    return `<label class="attendee-label" data-id="${m.id}" data-search="${esc(memberKeys(m).join('|'))}"><input type="checkbox" class="attend-check" value="${m.id}" ${checkedIds.includes(m.id)?'checked':''} onchange="onAttendeeCheck('${mode}',this)"> ${esc(m.name)}${aliases.length?` <span class="alias-hint">${esc(aliases.join(', '))}</span>`:''}</label>`;
  }).join('')}</div>`;
}

function defaultBungName(dateStr, type) {
  const d = parseDateStr(dateStr);
  return isNaN(d) ? type : `${d.getMonth()+1}월 ${d.getDate()}일 ${type}`;
}
// 예전에 입력했던 장소·시간·주제를 자동완성 후보로 제공 (최근 것부터)
function recentBungValues(field) {
  const seen = new Set(), out = [];
  [...bungs].sort((a,b) => (b.date||'').localeCompare(a.date||'')).forEach(b => {
    const v = (b[field]||'').trim();
    if (v && !seen.has(v)) { seen.add(v); out.push(v); }
  });
  return out.slice(0, 20);
}
function bungDatalistsHTML() {
  return ['place','time','topic'].map(f => `<datalist id="bung-${f}-list">${recentBungValues(f).map(v => `<option value="${esc(v)}"></option>`).join('')}</datalist>`).join('');
}
window.updateBungNamePlaceholder = function() {
  const nameEl = document.getElementById('b-name');
  if (nameEl) nameEl.placeholder = defaultBungName(document.getElementById('b-date').value, document.getElementById('b-type').value);
};

window.openAddBung = function(presetDate) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(presetDate || '') ? presetDate : todayStr();
  openModal(`<div class="modal-title"><i class="ti ti-calendar-plus" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>벙 추가</div>
    <div class="form-row"><div class="form-group"><label>벙 이름</label><input type="text" id="b-name" placeholder="${esc(defaultBungName(date, '번개'))}" autofocus></div><div class="form-group"><label>날짜</label><input type="date" id="b-date" value="${date}" onchange="updateBungNamePlaceholder()"></div></div>
    <div class="settle-hint" style="margin:-6px 0 12px">이름을 비워두면 날짜·구분으로 자동으로 지어져요. (예: ${esc(defaultBungName(date, '번개'))})</div>
    <div class="form-row"><div class="form-group"><label>구분</label><select id="b-type" onchange="updateBungNamePlaceholder()"><option value="번개" selected>번개</option><option value="정모">정모</option></select></div><div class="form-group"><label>장소</label><input type="text" id="b-place" placeholder="홍대 코인노래방" list="bung-place-list" autocomplete="off"></div></div>
    <div class="form-row"><div class="form-group"><label>시간</label><input type="text" id="b-time" placeholder="오후 7시 30분" list="bung-time-list" autocomplete="off"></div><div class="form-group"><label>주제</label><input type="text" id="b-topic" placeholder="노래방" list="bung-topic-list" autocomplete="off"></div></div>
    <div class="form-group"><label>참석자 선택</label>${memberSelectHTML('add')}</div>
    <div class="form-group"><label>벙주 (참석자 중 선택)</label><select id="b-host"><option value="">선택 안 함</option></select></div>
    <div class="form-group"><label>메모</label><textarea id="b-memo" placeholder="후기 등"></textarea></div>
    ${bungDatalistsHTML()}
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="addBung()">추가</button></div>`);
  updateHostSelect('add');
};

window.addBung = async function() {
  const date = document.getElementById('b-date').value;
  const type = document.getElementById('b-type').value;
  const name = document.getElementById('b-name').value.trim() || defaultBungName(date, type);
  if (!date) { alert('날짜를 입력해주세요.'); return; }
  const attendees = [...attendeeOrder.add];
  const hostVal = document.getElementById('b-host').value;
  const numId = nextBungId++;
  await addDoc(collection(db, 'bungs'), {
    numId, date, name, attendees,
    type,
    place: document.getElementById('b-place').value.trim(),
    time: document.getElementById('b-time').value.trim(),
    topic: document.getElementById('b-topic').value.trim(),
    hostId: hostVal || null,
    memo: document.getElementById('b-memo').value.trim(),
    createdAt: serverTimestamp(),
  });
  await applyAttendanceSideEffects(attendees, date);
  closeModal();
  toast(`"${name}" 벙을 추가했어요${attendees.length ? ` · 참석 ${attendees.length}명` : ''}`);
};

window.openEditBung = function(id) {
  const b = bungs.find(x => x.id === id);
  if (!b) return;
  openModal(`<div class="modal-title"><i class="ti ti-edit" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>벙 수정 — ${esc(b.name)}</div>
    <div class="form-row"><div class="form-group"><label>벙 이름</label><input type="text" id="eb-name" value="${esc(b.name)}"></div><div class="form-group"><label>날짜</label><input type="date" id="eb-date" value="${esc(b.date)}"></div></div>
    <div class="form-row"><div class="form-group"><label>구분</label><select id="eb-type"><option value="번개" ${b.type==='번개'?'selected':''}>번개</option><option value="정모" ${b.type==='정모'?'selected':''}>정모</option></select></div><div class="form-group"><label>장소</label><input type="text" id="eb-place" value="${esc(b.place||'')}" list="bung-place-list" autocomplete="off"></div></div>
    <div class="form-row"><div class="form-group"><label>시간</label><input type="text" id="eb-time" value="${esc(b.time||'')}" list="bung-time-list" autocomplete="off"></div><div class="form-group"><label>주제</label><input type="text" id="eb-topic" value="${esc(b.topic||'')}" list="bung-topic-list" autocomplete="off"></div></div>
    <div class="form-group"><label>참석자 선택</label>${memberSelectHTML('edit', b.attendees||[])}</div>
    <div class="form-group"><label>벙주 (참석자 중 선택)</label><select id="eb-host"><option value="">선택 안 함</option>${(b.attendees||[]).map(aid=>{const m=members.find(x=>x.id===aid);return m?`<option value="${m.id}" ${b.hostId===m.id?'selected':''}>${esc(m.name)}</option>`:''}).join('')}</select></div>
    <div class="form-group"><label>메모</label><textarea id="eb-memo">${esc(b.memo||'')}</textarea></div>
    ${bungDatalistsHTML()}
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="editBung('${id}')">저장</button></div>`);
};

window.editBung = async function(id) {
  const b = bungs.find(x => x.id === id);
  if (!b) return;
  const attendees = [...attendeeOrder.edit];
  const hostVal = document.getElementById('eb-host').value;
  const newDate = document.getElementById('eb-date').value || b.date;
  await updateDoc(doc(db, 'bungs', id), {
    name: document.getElementById('eb-name').value.trim() || b.name,
    date: newDate,
    type: document.getElementById('eb-type').value,
    place: document.getElementById('eb-place').value.trim(),
    time: document.getElementById('eb-time').value.trim(),
    topic: document.getElementById('eb-topic').value.trim(),
    hostId: hostVal || null,
    attendees,
    memo: document.getElementById('eb-memo').value.trim(),
  });
  await recalcLastAttend();
  closeModal();
  toast('벙 정보를 저장했어요');
};

window.deleteBung = async function(id) {
  const b = bungs.find(x => x.id === id);
  if (!b || !confirm(`"${b.name}" 벙을 삭제할까요?`)) return;
  await deleteDoc(doc(db, 'bungs', id));
  await recalcLastAttend();
  toast(`"${b.name}" 벙을 삭제했어요`, 'info');
};

async function recalcLastAttend() {
  for (const m of members) {
    let last = null;
    bungs.forEach(b => {
      if ((b.attendees||[]).includes(m.id) && b.date && (!last || b.date > last)) last = b.date;
    });
    const newLast = last || null;
    const updates = {};
    if (newLast !== m.lastAttend) updates.lastAttend = newLast;
    // 부활 업적: 참여일이 "더 최근으로" 갱신되는데 그 시점 상태가 유령/경고였다면 기록
    // (참석자에서 빠져서 참여일이 앞당겨지는 경우는 부활이 아님)
    if (updates.lastAttend && (!m.lastAttend || updates.lastAttend > m.lastAttend)) {
      const prevStatus = getMemberStatus(m, TODAY);
      if ((prevStatus === 'ghost' || prevStatus === 'contacted') && !m.revivedFromGhost) updates.revivedFromGhost = true;
    }
    if (Object.keys(updates).length > 0) await updateDoc(doc(db, 'members', m.id), updates);
  }
}

// ── 참석 처리 공통: 최근 참여일 갱신 + 유령에서 돌아온 회원 표시 ──
async function applyAttendanceSideEffects(ids, date) {
  for (const id of ids) {
    const m = members.find(x => x.id === id);
    if (!m) continue;
    // 부활 업적: 참석 등록 직전 유령 대상/경고 상태였다면 영구 플래그로 기록
    const prevStatus = getMemberStatus(m, TODAY);
    const wasGhostish = (prevStatus === 'ghost' || prevStatus === 'contacted');
    const cur = m.lastAttend ? new Date(m.lastAttend) : null;
    const updates = {};
    if (!cur || new Date(date) > cur) updates.lastAttend = date;
    if (wasGhostish && !m.revivedFromGhost) updates.revivedFromGhost = true;
    if (Object.keys(updates).length > 0) await updateDoc(doc(db, 'members', id), updates);
  }
}

// ── 벙 가져오기 (카톡·소모임 글 붙여넣기 / 카톡 대화 내보내기 파일 / 스크린샷 글자 인식) ──
// 글에서 날짜·시간·장소·벙주·참석자를 찾아 벙으로 등록한다. 이름은 회원 이름·별명으로 찾고,
// 처음 보는 이름은 누구인지 골라주면 별명으로 저장해서 다음부터는 자동으로 알아본다.
const IMPORT_STOPWORDS = new Set(['참석','참석자','참가','참가자','명단','신청','신청자','장소','위치','시간','일시','날짜','벙주','정모','번개','모임','모임장','운영진','멤버','회원','주제','공지','인원','대기','대기자','불참','취소','확정','마감','오늘','내일','모레','오전','오후','저녁','점심','노래방','코노','코인노래방','벙','님','명','투표','댓글','좋아요','공유','채팅','더보기','전체','가입','팔로우','kiku','키쿠','참석멤버','참여','참여자','멤버목록','함께해요','최근','방문','온라인','알림','메시지','사진','앨범','게시판','정모일정','모임정보','채팅방','나','본인','미정','추가','완료','예정','마감임박']
  .map(s => s.toLowerCase()));
const IMPORT_FIELD_RE = /(장소|위치|어디|시간|일시|날짜|주제|회비|준비물|공지|📍|📌|⏰|🕖|🕗|🕘|📅|🗓|💰)/;

function stripDeco(s) {
  return String(s || '').replace(/[\p{Extended_Pictographic}️‍⃣]/gu, '').replace(/[★☆♡♥♪♬✔✓☑▶▷►◀◁•·●○◆◇■□※♣♠]/g, ' ').replace(/\s+/g, ' ').trim();
}
function cleanNameToken(t) {
  return stripDeco(t)
    .replace(/^\s*\d{1,3}\s*[.)\]:\-]\s*/, '')   // "1. 유우리", "2) 김하늘"
    .replace(/^\s*\d{1,2}\s+(?=\D)/, '')         // "1 유우리"
    .replace(/^[-–—*+~>]+\s*/, '')
    .replace(/[(\[（【<{][^)\]）】>}]*[)\]）】>}]/g, '')  // (벙주) [운영진]
    .replace(/(님|씨)\s*$/, '')
    .trim();
}
function editDistance(a, b) {
  a = [...a]; b = [...b];
  if (Math.abs(a.length - b.length) > 1) return 9;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    dp[i][j] = Math.min(dp[i-1][j] + 1, dp[i][j-1] + 1, dp[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return dp[a.length][b.length];
}
function buildMemberIndex() {
  const idx = new Map();
  members.forEach(m => [m.name, ...memberAliases(m)].forEach(k => {
    const kk = normName(stripDeco(k));
    if (!kk) return;
    if (!idx.has(kk)) idx.set(kk, new Set());
    idx.get(kk).add(m);
  }));
  return idx;
}
// 이름 한 조각 → 회원. how: exact(정확히) / fuzzy(한 글자 차이) / partial(앞뒤에 글자가 붙음) / ambiguous(여러 명)
function matchNameToken(tok, idx) {
  const k = normName(tok);
  if (!k) return null;
  const ex = idx.get(k);
  if (ex) return ex.size === 1 ? { member:[...ex][0], how:'exact' } : { candidates:[...ex], how:'ambiguous' };
  const len = [...k].length;
  if (len >= 3) {
    const near = new Set();
    idx.forEach((ms, key) => { const kl = [...key].length; if (kl >= 3 && Math.abs(kl - len) <= 1 && editDistance(key, k) <= 1) ms.forEach(m => near.add(m)); });
    if (near.size === 1) return { member:[...near][0], how:'fuzzy' };
    const inc = new Set();
    idx.forEach((ms, key) => { const kl = [...key].length; if (kl >= 2 && k.includes(key) && len - kl <= 4) ms.forEach(m => inc.add(m)); });
    if (inc.size === 1) return { member:[...inc][0], how:'partial' };
  }
  return null;
}

// 연도가 없는 날짜(12/5, 12월 5일)는 기준일과 가장 가까운 해로 (지난 2주 이내 날짜는 과거로 인정)
function inferYear(mo, d, ref) {
  const r = parseDateStr(toDateStr(ref));
  const cands = [-1, 0, 1].map(dy => new Date(r.getFullYear() + dy, mo - 1, d)).filter(x => x.getMonth() === mo - 1);
  const diff = x => Math.round((x - r) / 86400000);
  const recent = cands.filter(x => diff(x) >= -14).sort((a, b) => diff(a) - diff(b))[0];
  return recent || cands.sort((a, b) => Math.abs(diff(a)) - Math.abs(diff(b)))[0];
}
function validYmd(y, mo, d) { const x = new Date(y, mo - 1, d); return x.getFullYear() === y && x.getMonth() === mo - 1 && x.getDate() === d ? toDateStr(x) : null; }
function parseImportDate(lines, ref) {
  const keyLines = lines.filter(l => /(일시|날짜|📅|🗓|언제)/.test(l));
  const ordered = [...keyLines, ...lines.slice(0, 3), ...lines];
  for (const l of ordered) { const m = l.match(/(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/); if (m) { const v = validYmd(+m[1], +m[2], +m[3]); if (v) return v; } }
  for (const l of ordered) { const m = l.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/); if (m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) { const x = inferYear(+m[1], +m[2], ref); if (x) return toDateStr(x); } }
  // 12/5(토), 12.5 금 — 요일이 붙어 있거나, 날짜 줄·첫 줄에 있을 때만 (참석 "3/10명" 같은 숫자와 헷갈리지 않도록)
  const dm = /(?:^|[^\d/.])(\d{1,2})\s*[/.]\s*(\d{1,2})(?!\s*[\d/.:명])\s*(\(?\s*[월화수목금토일]\s*(?:요일)?\s*\)?)?/;
  for (const [i, l] of ordered.entries()) {
    const m = l.match(dm);
    if (!m) continue;
    const trusted = !!m[3] || i < keyLines.length + 3;
    if (trusted && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) { const x = inferYear(+m[1], +m[2], ref); if (x) return toDateStr(x); }
  }
  for (const l of [...keyLines, ...lines.slice(0, 3)]) {
    const r = parseDateStr(toDateStr(ref));
    if (/오늘/.test(l)) return toDateStr(r);
    if (/내일/.test(l)) { r.setDate(r.getDate() + 1); return toDateStr(r); }
    if (/모레/.test(l)) { r.setDate(r.getDate() + 2); return toDateStr(r); }
  }
  return null;
}
// "오후 7시 30분", "19:30", "7시반" → {h, m}. 오전/오후가 없으면 1~9시는 저녁으로 봄
function parseTimeText(s) {
  const t = String(s || '');
  const ampm = (ap, h) => {
    if (/오후|저녁|밤|PM|pm/.test(ap || '') && h < 12) return h + 12;
    if (/오전|새벽|아침|AM|am/.test(ap || '') && h === 12) return 0;
    if (!ap && h >= 1 && h <= 9) return h + 12;
    return h;
  };
  let m = t.match(/(오전|오후|저녁|밤|낮|새벽|아침|AM|PM|am|pm)?\s*(\d{1,2})\s*:\s*(\d{2})/);
  if (m && +m[2] <= 24 && +m[3] < 60) return { h: ampm(m[1], +m[2]) % 24, m: +m[3] };
  m = t.match(/(오전|오후|저녁|밤|낮|새벽|아침|AM|PM|am|pm)?\s*(\d{1,2})\s*시(?!간)\s*(반|(\d{1,2})\s*분)?/);
  if (m && +m[2] <= 24) return { h: ampm(m[1], +m[2]) % 24, m: m[3] === '반' ? 30 : (m[4] ? +m[4] : 0) };
  return null;
}
function formatTimeKo(t) { if (!t) return ''; const hh = t.h % 12 === 0 ? 12 : t.h % 12; return `${t.h < 12 ? '오전' : '오후'} ${hh}시${t.m ? ` ${t.m}분` : ''}`; }

function knownPlaces() {
  const seen = new Map();
  bungs.forEach(b => { const v = (b.place || '').trim(); if (v && !seen.has(normPlace(v))) seen.set(normPlace(v), v); });
  return [...seen.entries()];
}

// 글 하나(공지·명단·글자 인식 결과)를 벙 정보로 해석
function parseBungText(text, opts = {}) {
  const ref = opts.ref || TODAY;
  const idx = opts.idx || buildMemberIndex();
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
  const date = parseImportDate(lines, ref);
  const timeLine = lines.find(l => /(시간|일시|⏰|🕖|🕗|🕘)/.test(l));
  const t = parseTimeText(timeLine) || parseTimeText(lines.filter(l => !/^\d+\s*[.)]/.test(l)).join(' '));
  const type = /정모/.test(text) ? '정모' : '번개';
  // 장소: "장소: ..." 줄, 없으면 예전에 갔던 장소 이름이 글에 들어 있는지
  let place = '';
  const pl = lines.find(l => /(장소|위치|📍|📌)/.test(l));
  if (pl) place = stripDeco(pl.replace(/^.*?(장소|위치)\s*[:：]?\s*/, '')).replace(/^[:：\s-]+/, '').slice(0, 40);
  if (!place) {
    const nt = normPlace(text);
    const hit = knownPlaces().filter(([k]) => k.length >= 2 && nt.includes(k)).sort((a, b) => b[0].length - a[0].length)[0];
    if (hit) place = hit[1];
  }
  // 벙 이름: 첫 줄이 제목처럼 보이면 사용 (날짜·구분만 있는 제목이면 비워서 "12월 5일 번개"처럼 자동 이름)
  let name = '';
  const first = stripDeco(lines[0] || '').replace(/[\[\]【】<>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (first && first.length <= 40 && /(벙|번개|정모|모임|노래|파티|송년|회식)/.test(first)) {
    const rest = first.replace(/20\d{2}\s*[.\-/년]\s*\d{1,2}\s*[.\-/월]\s*\d{1,2}\s*일?/g, '').replace(/\d{1,2}\s*월\s*\d{1,2}\s*일/g, '')
      .replace(/\d{1,2}\s*[/.]\s*\d{1,2}/g, '').replace(/\(?\s*[월화수목금토일]\s*(요일)?\s*\)?/g, '').replace(/(정모|번개|벙|공지|모집|참석자?|참가자?|명단|신청|오늘|내일|모레|이번\s*주|주말)/g, '').trim();
    if (rest.replace(/[^\p{L}\p{N}]/gu, '').length >= 2) name = first;
  }
  const attendees = new Map(); // id → how
  const unknown = [], excluded = [];
  let hostId = null, section = 'in';
  const pushUnknown = raw => {
    const k = normName(raw);
    if (!k || unknown.some(u => normName(u.raw) === k) || excluded.includes(raw)) return;
    unknown.push({ raw, memberId:'', remember:true, candidates:[] });
  };
  lines.forEach(line => {
    let c = cleanNameToken(line);
    if (!c) return;
    // "불참" 아래(또는 "불참: ○○")에 적힌 이름은 참석자에서 제외, "참석"이 다시 나오면 다시 포함
    const head = c.match(/^(불참|미참|못\s*가요?|못\s*감|취소|대기|참석|참가|명단|신청|참여|확정)(자|인원|명단|멤버)?(?=$|[\s:：])\s*(자|인원|명단|멤버)?\s*[:：]?\s*/);
    if (head) {
      section = /^(불참|미참|못|취소|대기)/.test(head[1]) ? 'out' : 'in';
      c = c.slice(head[0].length).trim();
      if (!c) return;
    }
    // "유우리 모임장", "김하늘 운영진"처럼 이름 옆에 붙은 안내 단어는 떼고 봄
    const kept = c.split(/\s+/).filter(w => !IMPORT_STOPWORDS.has(normName(w)));
    if (kept.length && kept.length < c.split(/\s+/).length) c = kept.join(' ');
    const hostM = line.match(/(벙주|호스트|방장|모임장)\s*[:：]\s*(.+)$/);
    const isField = IMPORT_FIELD_RE.test(line) && !hostM;
    const words = c.split(/[\s,，、/|·]+/).map(cleanNameToken).filter(Boolean);
    const candidatesFromLine = [];
    const whole = matchNameToken(c, idx);
    if (whole?.member) candidatesFromLine.push({ m: whole.member, how: whole.how, raw: c });
    else {
      const parts = c.split(/[,，、/|·]+|\s{2,}/).map(cleanNameToken).filter(Boolean);
      parts.forEach(p => {
        const r = matchNameToken(p, idx);
        if (r?.member) { candidatesFromLine.push({ m: r.member, how: r.how, raw: p }); return; }
        p.split(/\s+/).map(cleanNameToken).filter(Boolean).forEach(w => {
          const r2 = matchNameToken(w, idx);
          if (r2?.member && !(isField && r2.how !== 'exact')) candidatesFromLine.push({ m: r2.member, how: r2.how, raw: w });
          else if (r2?.how === 'ambiguous' && section === 'in' && !isField) unknown.push({ raw: w, memberId:'', remember:false, candidates: r2.candidates.map(x => x.id) });
        });
      });
    }
    if (hostM) { const h = candidatesFromLine[0]; if (h) hostId = h.m.id; }
    if (section === 'out') { candidatesFromLine.forEach(x => excluded.push(x.m.name)); return; }
    candidatesFromLine.forEach(x => { if (!attendees.has(x.m.id) || x.how === 'exact') attendees.set(x.m.id, x.how); });
    // 회원으로 못 찾은 이름처럼 보이는 줄 (한 줄에 1~2단어, 숫자·안내 문구 아님)
    if (!candidatesFromLine.length && !isField && section === 'in' && words.length <= 2 && !/\d{2,}|[:：?!]|https?/.test(c)) {
      const cand = words.join(' ');
      const k = normName(cand);
      const len = [...k].length;
      // 글자 인식 찌꺼기(자음만 있거나 기호가 섞인 것)는 이름 후보에서 제외
      const hangul = (cand.match(/[가-힣]/g) || []).length, latin = (cand.match(/[A-Za-z]/g) || []).length;
      const looksLikeName = !/[ㄱ-ㅎㅏ-ㅣ]/.test(cand) && /^[가-힣A-Za-z0-9 ._'-]+$/.test(cand) && (hangul >= 2 || latin >= 3);
      if (looksLikeName && len >= 2 && len <= 12 && !IMPORT_STOPWORDS.has(k) && !words.some(w => IMPORT_STOPWORDS.has(normName(w)))
        && normPlace(cand) !== normPlace(place)) pushUnknown(cand);
    }
  });
  if (hostId && !attendees.has(hostId)) attendees.set(hostId, 'exact');
  return { date, time: formatTimeKo(t), place, type, name, hostId, attendees, unknown, excluded: [...new Set(excluded)] };
}

// ── 카카오톡 "대화 내보내기" 파일 해석 (PC·안드로이드·아이폰·맥 형식) ──
function parseKakaoExport(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const msgs = [];
  let curDate = null;
  const to24 = (ap, h) => { h = +h; if (/오후|PM/i.test(ap || '') && h < 12) h += 12; if (/오전|AM/i.test(ap || '') && h === 12) h = 0; return h; };
  const push = (date, h, mi, sender, body) => msgs.push({ date, time: `${String(h).padStart(2,'0')}:${String(mi).padStart(2,'0')}`, sender: sender.trim(), text: body });
  const reAndroid = /^(\d{4})년 (\d{1,2})월 (\d{1,2})일 (오전|오후) (\d{1,2}):(\d{2}), (.+?) : (.*)$/;
  const reIos = /^(\d{4})\. ?(\d{1,2})\. ?(\d{1,2})\.? (오전|오후) (\d{1,2}):(\d{2}), (.+?) : (.*)$/;
  const rePcHead = /^-{3,}\s*(\d{4})년 (\d{1,2})월 (\d{1,2})일/;
  const rePcMsg = /^\[(.+?)\] \[(오전|오후) (\d{1,2}):(\d{2})\] (.*)$/;
  const reCsv = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):\d{2},"((?:[^"]|"")*)","((?:[^"]|"")*)"?$/;
  const reDayHead = /^(\d{4})년 (\d{1,2})월 (\d{1,2})일 [월화수목금토일]요일$/;
  for (const raw of lines) {
    let m;
    if ((m = raw.match(reAndroid)) || (m = raw.match(reIos))) { curDate = validYmd(+m[1], +m[2], +m[3]); push(curDate, to24(m[4], m[5]), +m[6], m[7], m[8]); continue; }
    if ((m = raw.match(rePcHead)) || (m = raw.match(reDayHead))) { curDate = validYmd(+m[1], +m[2], +m[3]); continue; }
    if ((m = raw.match(rePcMsg)) && curDate) { push(curDate, to24(m[2], m[3]), +m[4], m[1], m[5]); continue; }
    if ((m = raw.match(reCsv))) { curDate = validYmd(+m[1], +m[2], +m[3]); push(curDate, +m[4], +m[5], m[6].replace(/""/g, '"'), m[7].replace(/""/g, '"').replace(/"$/, '')); continue; }
    if (msgs.length && raw.trim() && !/^(저장한 날짜|.+ 님과 카카오톡 대화$)/.test(raw)) msgs[msgs.length - 1].text += '\n' + raw.replace(/"$/, '');
  }
  return msgs.filter(x => x.date);
}
// 대화에서 벙 공지·참석 명단을 찾아 날짜별 후보로 묶기 (명단 이어쓰기면 가장 많이 채워진 마지막 명단 사용)
function extractKakaoCandidates(msgs) {
  const idx = buildMemberIndex();
  const byDate = new Map();
  msgs.forEach(msg => {
    const t = msg.text;
    if (t.split('\n').length < 3 || !/(벙|정모|번개|참석|명단|노래)/.test(t)) return;
    const p = parseBungText(t, { ref: parseDateStr(msg.date), idx });
    if (!p.date || p.attendees.size + p.unknown.length < 2) return;
    const score = p.attendees.size * 10 + p.unknown.length;
    const prev = byDate.get(p.date);
    if (!prev || score >= prev.score) {
      // 장소·시간·벙주는 앞선 공지에서 찾은 것도 이어받음
      if (prev) { p.place ||= prev.place; p.time ||= prev.time; p.hostId ||= prev.hostId; p.name ||= prev.name; }
      byDate.set(p.date, { ...p, score, source:`${msg.date} ${msg.time} · ${msg.sender}` });
    } else { prev.place ||= p.place; prev.time ||= p.time; prev.hostId ||= p.hostId; }
  });
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
}

// ── 스크린샷 글자 인식 (Tesseract.js, 처음 쓸 때만 불러옴) ──
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';
let _tessWorker = null, _ocrProgress = null;
async function getOcrWorker(onProgress) {
  _ocrProgress = onProgress || null;
  if (!window.Tesseract) {
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = TESSERACT_URL; s.onload = res; s.onerror = () => rej(new Error('글자 인식 도구를 불러오지 못했어요. 인터넷 연결을 확인해주세요.'));
      document.head.appendChild(s);
    });
  }
  if (!_tessWorker) _tessWorker = await window.Tesseract.createWorker(['kor', 'eng'], 1, { logger: m => _ocrProgress && _ocrProgress(m) });
  return _tessWorker;
}
// 어두운 화면(다크 모드) 스크린샷은 밝게 뒤집고, 흑백으로 바꿔서 인식률을 높임
async function prepareOcrImage(file) {
  const bmp = await createImageBitmap(file);
  const scale = bmp.width < 900 ? 2 : 1;
  const c = document.createElement('canvas');
  c.width = bmp.width * scale; c.height = bmp.height * scale;
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i+1] + 0.114 * d[i+2];
  const invert = sum / (d.length / 4) < 110;
  for (let i = 0; i < d.length; i += 4) {
    let g = 0.299 * d[i] + 0.587 * d[i+1] + 0.114 * d[i+2];
    if (invert) g = 255 - g;
    d[i] = d[i+1] = d[i+2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// ── 가져오기 화면 ──
let _imp = null; // {tab, candidates, cur, ocrText}
window.openBungImport = function(tab) {
  if (!isAdmin) return;
  _imp = { tab: tab || 'paste', candidates: [], cur: null };
  renderBungImport();
};
function importTabsHtml() {
  const t = _imp.tab;
  const tb = (id, label) => `<button class="btn btn-sm board-tab ${t===id?'active':''}" onclick="switchBungImportTab('${id}')">${label}</button>`;
  return `<div class="flex" style="gap:6px;margin-bottom:12px;flex-wrap:wrap">${tb('paste','📋 글 붙여넣기')}${tb('kakao','💬 카톡 대화 파일')}${tb('shot','📷 스크린샷')}</div>`;
}
window.switchBungImportTab = function(tab) { _imp.tab = tab; _imp.candidates = []; _imp.cur = null; renderBungImport(); };
function renderBungImport() {
  const t = _imp.tab;
  let body = '';
  if (t === 'paste') {
    body = `<div style="font-size:12px;color:var(--text2);line-height:1.7;margin-bottom:8px">카톡 공지·참석 명단을 길게 눌러 <b>복사</b>한 뒤 아래에 붙여넣어 주세요. 날짜·시간·장소·벙주·참석자를 알아서 찾아줘요.<br>소모임처럼 복사가 안 되는 앱은 <b>📷 스크린샷</b> 탭을 써보세요.</div>
      <textarea id="imp-text" placeholder="[12/5(금) 번개 🎤]&#10;📍 장소: 홍대 코인노래방&#10;⏰ 시간: 오후 7시 30분&#10;👑 벙주: 유우리&#10;1. 유우리&#10;2. 김하늘" style="width:100%;min-height:170px;margin-bottom:10px">${esc(_imp.text||'')}</textarea>
      <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">닫기</button><button class="btn btn-primary" onclick="analyzeImportPaste()"><i class="ti ti-wand"></i> 분석하기</button></div>`;
  } else if (t === 'kakao') {
    body = `<div style="font-size:12px;color:var(--text2);line-height:1.7;margin-bottom:10px">
        카톡 단톡방 대화를 파일로 내보내서 올리면, 그 안의 벙 공지·참석 명단을 날짜별로 찾아서 한꺼번에 등록할 수 있어요. (명단 이어쓰기를 했다면 가장 많이 채워진 마지막 명단을 사용)
        <details style="margin-top:6px"><summary style="cursor:pointer;color:var(--text)">대화 파일 내보내는 방법</summary>
          <div style="margin-top:6px">• <b>휴대폰</b>: 단톡방 → 오른쪽 위 ≡ → ⚙️ 설정 → <b>대화 내용 내보내기</b> → "텍스트만 보내기" → 내 파일/드라이브에 저장 (또는 나에게 메일로 보낸 뒤 첨부파일 저장)<br>• <b>PC</b>: 단톡방 → ≡ 메뉴 → <b>대화 내용 → 대화 내보내기</b> → .txt 저장<br>• 앱에 올린 파일은 이 기기 안에서만 읽고, 서버에 저장되지 않아요.</div>
        </details></div>
      <input type="file" id="imp-file" accept=".txt,.csv,text/plain,text/csv" style="width:100%;margin-bottom:10px">
      <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">닫기</button><button class="btn btn-primary" onclick="analyzeImportKakao()"><i class="ti ti-wand"></i> 분석하기</button></div>`;
  } else {
    body = `<div class="alert alert-info" style="margin-bottom:10px;font-size:12px;line-height:1.7"><i class="ti ti-bulb"></i><div><b>가장 정확한 방법: 휴대폰 기본 기능으로 글자 복사</b><br>
        • <b>아이폰</b>: 소모임 참석자 화면 캡처 → 사진 앱에서 열기 → 오른쪽 아래 <b>텍스트 인식 버튼(▣)</b> → "모두 복사" → <b>📋 글 붙여넣기</b>탭에 붙여넣기<br>
        • <b>갤럭시</b>: 캡처 → 갤러리에서 열기 → <b>T (텍스트 추출)</b> 버튼 → 모두 선택·복사 → 붙여넣기<br>
        • 그 밖의 안드로이드: Google 렌즈로 캡처를 열고 "텍스트" → 복사</div></div>
      <div style="font-size:12px;color:var(--text2);margin-bottom:8px">또는 여기서 바로 인식 — 캡처한 이미지를 골라주세요 (여러 장 가능, 처음 한 번은 인식 도구를 받느라 조금 걸려요)</div>
      <input type="file" id="imp-shots" accept="image/*" multiple style="width:100%;margin-bottom:8px">
      <div id="imp-ocr-status" style="font-size:12px;color:var(--text2);margin-bottom:10px;min-height:16px"></div>
      <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">닫기</button><button class="btn btn-primary" id="imp-ocr-btn" onclick="analyzeImportShots()"><i class="ti ti-scan"></i> 글자 인식하기</button></div>`;
  }
  openModal(`<div class="modal-title">📥 벙 가져오기</div>${importTabsHtml()}${body}`, 'lg');
}

function candidateFromParse(p, source) {
  return {
    date: p.date || todayStr(), dateFound: !!p.date, time: p.time, place: p.place, type: p.type, name: p.name, hostId: p.hostId,
    attendees: [...p.attendees.entries()].map(([id, how]) => ({ id, how })), unknown: p.unknown, excluded: p.excluded, source,
    selected: true,
  };
}
function bungsOnDate(date) { return bungs.filter(b => b.date === date); }

window.analyzeImportPaste = function() {
  const text = document.getElementById('imp-text').value;
  if (!text.trim()) { alert('붙여넣은 글이 없어요.'); return; }
  _imp.text = text;
  const p = parseBungText(text);
  _imp.candidates = [candidateFromParse(p, '붙여넣기')];
  _imp.cur = 0;
  renderImportReview();
};
window.analyzeImportKakao = async function() {
  const f = document.getElementById('imp-file').files[0];
  if (!f) { alert('대화 파일을 골라주세요.'); return; }
  const text = await f.text();
  const msgs = parseKakaoExport(text);
  if (!msgs.length) { alert('카카오톡 대화 내보내기 파일 형식이 아니에요. 내보낸 .txt(또는 .csv) 파일을 그대로 올려주세요.'); return; }
  const list = extractKakaoCandidates(msgs).map(p => {
    const c = candidateFromParse(p, p.source);
    const existing = bungsOnDate(c.date);
    const missing = existing.length ? c.attendees.filter(a => !existing.some(b => (b.attendees||[]).includes(a.id))) : c.attendees;
    c.mergeInto = existing.length === 1 ? existing[0].id : '';
    c.alreadyDone = existing.length > 0 && missing.length === 0;
    c.future = c.date > todayStr();
    c.selected = !c.alreadyDone && !c.future;
    return c;
  });
  if (!list.length) { alert(`대화 ${msgs.length}개를 읽었지만 벙 명단을 찾지 못했어요. 날짜와 참석자 이름이 함께 적힌 공지·명단이 있어야 해요.`); return; }
  _imp.candidates = list; _imp.cur = null; _imp.msgCount = msgs.length;
  renderImportList();
};
window.analyzeImportShots = async function() {
  const files = [...(document.getElementById('imp-shots').files || [])];
  if (!files.length) { alert('캡처한 이미지를 골라주세요.'); return; }
  const st = document.getElementById('imp-ocr-status'), btn = document.getElementById('imp-ocr-btn');
  btn.disabled = true;
  const texts = [];
  try {
    st.textContent = '글자 인식 도구를 준비하는 중... (처음 한 번은 몇 초 걸려요)';
    const worker = await getOcrWorker(m => { if (m.status === 'recognizing text' && st.isConnected) st.textContent = `글자 읽는 중... ${Math.round((m.progress||0)*100)}%`; });
    for (let i = 0; i < files.length; i++) {
      if (st.isConnected) st.textContent = `${i+1}/${files.length}번째 이미지 읽는 중...`;
      const canvas = await prepareOcrImage(files[i]);
      const { data } = await worker.recognize(canvas);
      texts.push(data.text || '');
    }
  } catch (e) {
    if (st.isConnected) { st.textContent = '인식 실패: ' + (e.message || e); btn.disabled = false; }
    return;
  }
  if (!document.getElementById('imp-ocr-status')) return; // 그 사이 창을 닫음
  const text = texts.join('\n');
  _imp.ocrText = text;
  const p = parseBungText(text);
  _imp.candidates = [candidateFromParse(p, '스크린샷')];
  _imp.cur = 0;
  renderImportReview();
};

function renderImportList() {
  const list = _imp.candidates;
  const row = (c, i) => {
    const ex = bungsOnDate(c.date);
    const names = c.attendees.map(a => members.find(m => m.id === a.id)?.name).filter(Boolean);
    const tag = c.alreadyDone ? '<span class="badge badge-safe">이미 반영됨</span>' : c.future ? '<span class="badge badge-new">예정 벙</span>' : ex.length ? '<span class="badge badge-bungae">기존 벙에 합치기</span>' : '<span class="badge badge-jeongmo">새 벙</span>';
    return `<div class="imp-row">
      <input type="checkbox" ${c.selected?'checked':''} onchange="_imp.candidates[${i}].selected=this.checked;updateImportBulkBtn()" aria-label="선택">
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:500">${formatDate(c.date)} ${esc(c.name || defaultBungName(c.date, c.type))} ${tag}</div>
        <div style="font-size:11px;color:var(--text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${[c.place, c.time].filter(Boolean).map(esc).join(' · ')}${c.place||c.time?' · ':''}참석 ${names.length}명: ${names.map(esc).join(', ')}</div>
        ${c.unknown.length?`<div style="font-size:11px;color:var(--warn)">모르는 이름 ${c.unknown.length}개: ${c.unknown.slice(0,5).map(u=>esc(u.raw)).join(', ')}${c.unknown.length>5?' …':''}</div>`:''}
        <div style="font-size:10px;color:var(--text3)">${esc(c.source||'')}</div>
      </div>
      <button class="btn btn-sm" onclick="openImportReview(${i})">검토</button>
    </div>`;
  };
  openModal(`<div class="modal-title">📥 벙 가져오기 · 카톡 대화</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:10px">대화 ${_imp.msgCount}개에서 벙 ${list.length}개를 찾았어요. 체크한 벙만 등록돼요. 모르는 이름이 있으면 <b>검토</b>를 눌러 누구인지 골라주세요 (바로 등록하면 모르는 이름은 빼고 등록).</div>
    <div style="max-height:55vh;overflow-y:auto;margin-bottom:12px">${list.map(row).join('')}</div>
    <div class="flex" style="justify-content:space-between;gap:8px;flex-wrap:wrap"><button class="btn" onclick="switchBungImportTab('kakao')">← 다른 파일</button>
      <div class="flex" style="gap:8px"><button class="btn" onclick="closeModal()">닫기</button><button class="btn btn-primary" id="imp-bulk-btn" onclick="saveImportBulk()"></button></div></div>`, 'lg');
  updateImportBulkBtn();
}
window.renderImportList = renderImportList;
window.updateImportBulkBtn = function() {
  const b = document.getElementById('imp-bulk-btn');
  if (!b) return;
  const n = _imp.candidates.filter(c => c.selected).length;
  b.textContent = `선택한 ${n}개 등록`;
  b.disabled = n === 0;
};
window.openImportReview = function(i) { _imp.cur = i; renderImportReview(); };

function renderImportReview() {
  const c = _imp.candidates[_imp.cur];
  const multi = _imp.candidates.length > 1 || _imp.tab === 'kakao';
  const ex = bungsOnDate(c.date);
  const memberOpts = sel => `<option value="">— 누구인지 고르기 (안 고르면 제외) —</option>${sortMembersByName(members).map(m => `<option value="${m.id}"${sel===m.id?' selected':''}>${esc(m.name)}</option>`).join('')}`;
  const chips = c.attendees.map(a => {
    const m = members.find(x => x.id === a.id);
    if (!m) return '';
    const unsure = a.how === 'fuzzy' || a.how === 'partial';
    return `<span class="attendee-tag${unsure?' imp-unsure':''}" title="${unsure?'비슷한 이름으로 찾았어요. 맞는지 확인해주세요':''}">${esc(m.name)}${unsure?' ?':''}<span class="tag-x" onclick="impRemoveAttendee('${a.id}')" title="빼기">×</span></span>`;
  }).join('');
  const notInList = sortMembersByName(members.filter(m => !c.attendees.some(a => a.id === m.id)));
  openModal(`<div class="modal-title">📥 벙 가져오기 · 확인</div>
    ${!c.dateFound?`<div class="alert alert-warning" style="font-size:12px"><i class="ti ti-calendar-question"></i>글에서 날짜를 찾지 못해서 오늘로 넣었어요. 날짜를 확인해주세요.</div>`:''}
    <div class="form-row"><div class="form-group"><label>날짜</label><input type="date" id="imp-date" value="${esc(c.date)}" onchange="impField('date',this.value)"></div>
      <div class="form-group"><label>구분</label><select id="imp-type" onchange="impField('type',this.value)"><option value="번개"${c.type==='번개'?' selected':''}>번개</option><option value="정모"${c.type==='정모'?' selected':''}>정모</option></select></div></div>
    <div class="form-row"><div class="form-group"><label>벙 이름</label><input type="text" id="imp-name" value="${esc(c.name)}" placeholder="${esc(defaultBungName(c.date, c.type))}" oninput="impField('name',this.value)"></div>
      <div class="form-group"><label>장소</label><input type="text" id="imp-place" value="${esc(c.place)}" list="bung-place-list" oninput="impField('place',this.value)"></div></div>
    <div class="form-row"><div class="form-group"><label>시간</label><input type="text" id="imp-time" value="${esc(c.time)}" list="bung-time-list" oninput="impField('time',this.value)"></div>
      <div class="form-group"><label>벙주</label><select id="imp-host" onchange="impField('hostId',this.value)"><option value="">선택 안 함</option>${c.attendees.map(a => { const m = members.find(x => x.id === a.id); return m ? `<option value="${m.id}"${c.hostId===m.id?' selected':''}>${esc(m.name)}</option>` : ''; }).join('')}</select></div></div>
    <div class="form-group"><label>찾은 참석자 (${c.attendees.length}명)</label>
      <div class="tag-area">${chips || '<span class="tag-empty">찾은 회원이 없어요</span>'}</div>
      <select onchange="if(this.value){impAddAttendee(this.value)}" style="margin-top:4px"><option value="">+ 빠진 회원 추가</option>${notInList.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select>
      ${c.attendees.some(a => a.how === 'fuzzy' || a.how === 'partial') ? '<div class="settle-hint">물음표(?)가 붙은 이름은 글자가 조금 달라서 비슷한 회원으로 찾은 거예요. 아니면 ×로 빼주세요.</div>' : ''}
    </div>
    ${c.unknown.length ? `<div class="form-group"><label>모르는 이름 ${c.unknown.length}개 — 누구인지 골라주세요</label>
      ${c.unknown.map((u, i) => `<div class="imp-unknown">
        <span class="imp-raw">${esc(u.raw)}</span>
        <select onchange="impMapUnknown(${i},this.value)">${u.candidates.length ? `<option value="">— 동명이인: 누구? —</option>${u.candidates.map(id => { const m = members.find(x => x.id === id); return m ? `<option value="${m.id}"${u.memberId===m.id?' selected':''}>${esc(m.name)}</option>` : ''; }).join('')}` : memberOpts(u.memberId)}</select>
        ${u.candidates.length ? '' : `<label class="imp-remember"><input type="checkbox" ${u.remember?'checked':''} onchange="_imp.candidates[_imp.cur].unknown[${i}].remember=this.checked"> 별명으로 기억</label>`}
      </div>`).join('')}
      <div class="settle-hint">"별명으로 기억"을 켜두면 다음부터 이 이름을 자동으로 알아봐요. 회원 이름이 아닌 글자(안내 문구 등)는 그냥 두면 빠져요.</div></div>` : ''}
    ${c.excluded.length ? `<div class="settle-hint" style="margin:-4px 0 10px">불참으로 적힌 ${c.excluded.length}명은 뺐어요: ${c.excluded.map(esc).join(', ')}</div>` : ''}
    ${ex.length ? `<div class="form-group"><label>이 날짜에 이미 벙이 있어요</label>
      <select onchange="impField('mergeInto',this.value)"><option value="">새 벙으로 따로 추가</option>${ex.map(b => `<option value="${b.id}"${c.mergeInto===b.id?' selected':''}>"${esc(b.name)}"에 참석자 합치기 (지금 ${(b.attendees||[]).length}명)</option>`).join('')}</select></div>` : ''}
    ${bungDatalistsHTML()}
    <div class="flex" style="justify-content:space-between;gap:8px;flex-wrap:wrap">
      <button class="btn" onclick="${multi ? 'renderImportList()' : `switchBungImportTab('${_imp.tab}')`}">← ${multi ? '목록으로' : '다시 입력'}</button>
      <div class="flex" style="gap:8px"><button class="btn" onclick="closeModal()">닫기</button><button class="btn btn-primary" onclick="saveImportCurrent()">${ex.length && c.mergeInto ? '참석자 합치기' : '벙 등록'}</button></div>
    </div>`, 'lg');
}
window.impField = function(k, v) {
  const c = _imp.candidates[_imp.cur];
  c[k] = v;
  if (k === 'date') { c.dateFound = true; const ex = bungsOnDate(v); c.mergeInto = ex.length === 1 ? ex[0].id : ''; renderImportReview(); }
  if (k === 'mergeInto') renderImportReview();
};
window.impRemoveAttendee = function(id) {
  const c = _imp.candidates[_imp.cur];
  c.attendees = c.attendees.filter(a => a.id !== id);
  if (c.hostId === id) c.hostId = null;
  renderImportReview();
};
window.impAddAttendee = function(id) {
  const c = _imp.candidates[_imp.cur];
  if (!c.attendees.some(a => a.id === id)) c.attendees.push({ id, how:'manual' });
  renderImportReview();
};
window.impMapUnknown = function(i, id) {
  const c = _imp.candidates[_imp.cur];
  c.unknown[i].memberId = id;
};

async function addAliasToMember(id, raw) {
  const m = members.find(x => x.id === id);
  const alias = cleanNameToken(raw);
  if (!m || !alias) return;
  const k = normName(alias);
  if (memberKeys(m).includes(k) || members.some(o => o.id !== id && memberKeys(o).includes(k))) return; // 다른 회원과 겹치면 저장 안 함
  const list = memberAliases(m);
  if (list.length >= 10) return;
  await updateDoc(doc(db, 'members', id), { aliases: [...list, alias] });
}
// 후보 하나 저장 (새 벙 추가 또는 기존 벙에 참석자 합치기)
async function saveImportCandidate(c) {
  for (const u of c.unknown) if (u.memberId && u.remember && !u.candidates.length) await addAliasToMember(u.memberId, u.raw);
  const ids = [...new Set([...c.attendees.map(a => a.id), ...c.unknown.filter(u => u.memberId).map(u => u.memberId)])].filter(id => members.some(m => m.id === id));
  const hostId = c.hostId && ids.includes(c.hostId) ? c.hostId : null;
  const target = c.mergeInto ? bungs.find(b => b.id === c.mergeInto) : null;
  if (target) {
    const merged = [...new Set([...(target.attendees||[]), ...ids])];
    const updates = { attendees: merged };
    if (!target.place && c.place) updates.place = c.place;
    if (!target.time && c.time) updates.time = c.time;
    if (!target.hostId && hostId) updates.hostId = hostId;
    await updateDoc(doc(db, 'bungs', target.id), updates);
    await applyAttendanceSideEffects(ids, target.date);
    return { merged:true, name:target.name, count:merged.length - (target.attendees||[]).length };
  }
  const name = (c.name || '').trim() || defaultBungName(c.date, c.type);
  await addDoc(collection(db, 'bungs'), {
    numId: nextBungId++, date: c.date, name, attendees: ids, type: c.type,
    place: (c.place||'').trim(), time: (c.time||'').trim(), topic: '', hostId, memo: '', createdAt: serverTimestamp(),
  });
  await applyAttendanceSideEffects(ids, c.date);
  return { merged:false, name, count:ids.length };
}
window.saveImportCurrent = async function() {
  const c = _imp.candidates[_imp.cur];
  if (!c.date) { alert('날짜를 입력해주세요.'); return; }
  const total = c.attendees.length + c.unknown.filter(u => u.memberId).length;
  if (!total && !confirm('참석자가 한 명도 없어요. 그래도 등록할까요?')) return;
  try {
    const r = await saveImportCandidate(c);
    toast(r.merged ? `"${r.name}"에 ${r.count}명을 더했어요` : `"${r.name}" 벙을 등록했어요 · 참석 ${r.count}명`);
    if (_imp.candidates.length > 1) {
      _imp.candidates.splice(_imp.cur, 1);
      _imp.cur = null;
      renderImportList();
    } else closeModal();
  } catch (e) { alert('저장 중 오류가 발생했어요: ' + e.message); }
};
window.saveImportBulk = async function() {
  const sel = _imp.candidates.filter(c => c.selected);
  if (!sel.length) return;
  const btn = document.getElementById('imp-bulk-btn');
  btn.disabled = true;
  let added = 0, merged = 0;
  try {
    for (let i = 0; i < sel.length; i++) {
      btn.textContent = `등록 중... (${i+1}/${sel.length})`;
      const r = await saveImportCandidate(sel[i]);
      r.merged ? merged++ : added++;
    }
    closeModal();
    toast(`새 벙 ${added}개 등록${merged ? ` · 기존 벙 ${merged}개에 참석자 합침` : ''}`);
  } catch (e) { alert('저장 중 오류가 발생했어요: ' + e.message); btn.disabled = false; updateImportBulkBtn(); }
};

// ── 갈게요(참석 예정) + 출석 코드 ─────────────────────────────────────
// 예정된 벙에 회원이 직접 "갈게요"를 누르고, 벙 당일엔 벙주·운영진이 띄운 4자리 코드를 입력해서 스스로 출석 체크.
// bungs/{id}.rsvp: [회원 id], bungs/{id}.checkin: {open, code, by}
function canManageBung(b) { const me = getMyMember(); return isAdmin || (!!me && b.hostId === me.id); }
function rsvpNames(b) { return (b.rsvp||[]).map(id => members.find(m => m.id === id)?.name).filter(Boolean); }
function needLinkedMember(action) {
  if (!currentUser) { requireLogin(`"${action}"는 로그인 후 이용할 수 있어요.`); return null; }
  const me = getMyMember();
  if (!me) { if (confirm(`"${action}"를 누르려면 먼저 내 프로필을 연결해야 해요. 지금 연결할까요?`)) openLinkProfileModal(); return null; }
  return me;
}

// 벙 카드·대시보드에 붙는 갈게요/출석 영역
function bungActionsHtml(b, opts = {}) {
  const today = todayStr();
  const me = getMyMember();
  const upcoming = b.date >= today;
  const isToday = b.date === today;
  const going = (b.rsvp||[]);
  const names = rsvpNames(b);
  const iGo = !!me && going.includes(me.id);
  const attended = !!me && (b.attendees||[]).includes(me.id);
  const notApplied = going.filter(id => !(b.attendees||[]).includes(id) && members.some(m => m.id === id));
  const open = !!b.checkin?.open && isToday;
  const parts = [];
  if (upcoming || names.length) {
    parts.push(`<span class="rsvp-names" title="${esc(names.join(', '))}">🙋 갈게요 <b>${names.length}</b>명${names.length ? `: ${names.slice(0, opts.compact ? 4 : 12).map(esc).join(', ')}${names.length > (opts.compact ? 4 : 12) ? ' …' : ''}` : ''}</span>`);
  }
  if (upcoming && currentUser) {
    parts.push(attended ? `<span class="badge badge-safe">✅ 출석 완료</span>`
      : `<button class="btn btn-sm ${iGo ? '' : 'btn-primary'}" onclick="toggleRsvp('${b.id}')">${iGo ? '갈게요 취소' : '🙋 갈게요'}</button>`);
  }
  if (upcoming && !opts.hero) parts.push(`<button class="btn btn-sm" onclick="openCalendarAdd('${b.id}')" title="내 캘린더에 추가">📅 캘린더</button>`);
  if (upcoming && opts.hero) parts.push(`<button class="btn btn-sm" onclick="openCalendarAdd('${b.id}')" title="내 캘린더에 추가">📅</button>`);
  if (open && currentUser && !attended) parts.push(`<button class="btn btn-sm btn-primary rsvp-pulse" onclick="openCheckinPrompt('${b.id}')">✅ 출석 체크</button>`);
  if (isToday && canManageBung(b)) parts.push(`<button class="btn btn-sm" onclick="openCheckinCode('${b.id}')">🔑 ${open ? '출석 코드 보기' : '출석 코드 열기'}</button>`);
  if (isAdmin && !opts.hero && notApplied.length && (b.date <= today)) parts.push(`<button class="btn btn-sm" onclick="applyRsvpToAttendees('${b.id}')" title="갈게요를 누른 회원을 참석자로 넣기">갈게요 ${notApplied.length}명 → 참석자로</button>`);
  if (!parts.length) return '';
  return `<div class="bung-actions${opts.hero ? ' hero' : ''}" onclick="event.stopPropagation()">${parts.join('')}</div>`;
}

window.toggleRsvp = async function(id) {
  const me = needLinkedMember('갈게요');
  if (!me) return;
  const b = bungs.find(x => x.id === id);
  if (!b) return;
  const going = (b.rsvp||[]).includes(me.id);
  try {
    await updateDoc(doc(db, 'bungs', id), { rsvp: going ? arrayRemove(me.id) : arrayUnion(me.id) });
    toast(going ? '갈게요를 취소했어요' : `"${b.name}" 갈게요! 🙋`, going ? 'info' : 'success');
  } catch (e) { alert('저장하지 못했어요: ' + e.message); }
};

window.applyRsvpToAttendees = async function(id) {
  const b = bungs.find(x => x.id === id);
  if (!b || !isAdmin) return;
  const add = (b.rsvp||[]).filter(x => !(b.attendees||[]).includes(x) && members.some(m => m.id === x));
  if (!add.length) return;
  const names = add.map(x => members.find(m => m.id === x).name);
  if (!confirm(`갈게요를 누른 ${add.length}명을 "${b.name}" 참석자로 넣을까요?\n${names.join(', ')}\n\n(실제로 안 온 사람은 나중에 수정에서 빼주세요)`)) return;
  await updateDoc(doc(db, 'bungs', id), { attendees: arrayUnion(...add) });
  await applyAttendanceSideEffects(add, b.date);
  toast(`참석자 ${add.length}명을 넣었어요`);
};

// 출석 코드 (벙주·운영진)
window.openCheckinCode = async function(id) {
  const b = bungs.find(x => x.id === id);
  if (!b || !canManageBung(b)) return;
  if (b.date !== todayStr()) { alert('출석 코드는 벙 당일에만 열 수 있어요.'); return; }
  if (!b.checkin?.open) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    try { await updateDoc(doc(db, 'bungs', id), { checkin: { open:true, code, by:currentUser.uid } }); }
    catch (e) { alert('출석 코드를 열지 못했어요: ' + e.message); return; }
    b.checkin = { open:true, code, by:currentUser.uid };
  }
  renderCheckinCodeModal(id);
};
function renderCheckinCodeModal(id) {
  const b = bungs.find(x => x.id === id);
  if (!b) return;
  const names = (b.attendees||[]).map(x => members.find(m => m.id === x)?.name).filter(Boolean);
  openModal(`<div class="modal-title" id="checkin-code-modal" data-bung="${b.id}">🔑 출석 코드 · ${esc(b.name)}</div>
    <div style="text-align:center;margin:6px 0 14px">
      <div style="font-size:12px;color:var(--text2)">회원들이 앱에서 <b>✅ 출석 체크</b>를 누르고 이 숫자를 입력하면 출석돼요</div>
      <div class="checkin-code">${b.checkin?.open ? esc(b.checkin.code) : '----'}</div>
      <div style="font-size:11px;color:var(--text3)">오늘(${formatDate(b.date)})만 쓸 수 있어요</div>
    </div>
    <div style="font-size:13px;font-weight:500;margin-bottom:6px">지금까지 출석 ${names.length}명</div>
    <div class="tag-area" style="margin-bottom:14px">${names.map(n => `<span class="attendee-tag">${esc(n)}</span>`).join('') || '<span class="tag-empty">아직 없어요</span>'}</div>
    <div class="flex" style="justify-content:flex-end;gap:8px">
      ${b.checkin?.open ? `<button class="btn btn-danger" onclick="closeCheckin('${b.id}')">코드 닫기</button>` : ''}
      <button class="btn" onclick="closeModal()">닫기</button>
    </div>`);
}
// 코드 창이 떠 있는 동안 누가 출석하면 명단 갱신 (renderAll에서 호출)
function refreshCheckinCodeModal() {
  const el = document.getElementById('checkin-code-modal');
  if (el && document.getElementById('modal-backdrop').classList.contains('open')) renderCheckinCodeModal(el.dataset.bung);
}
window.closeCheckin = async function(id) {
  const b = bungs.find(x => x.id === id);
  if (!b || !canManageBung(b)) return;
  await updateDoc(doc(db, 'bungs', id), { checkin: { open:false, code:'', by:currentUser.uid } });
  closeModal();
  toast('출석 체크를 마감했어요', 'info');
};

// 회원: 코드 입력
window.openCheckinPrompt = function(id) {
  const me = needLinkedMember('출석 체크');
  if (!me) return;
  const b = bungs.find(x => x.id === id);
  if (!b) return;
  openModal(`<div class="modal-title">✅ 출석 체크 · ${esc(b.name)}</div>
    <div style="font-size:13px;color:var(--text2);margin-bottom:12px">벙주·운영진이 알려준 4자리 숫자를 입력해주세요.</div>
    <input type="text" id="checkin-input" inputmode="numeric" maxlength="4" autocomplete="one-time-code" placeholder="0000" class="checkin-input" onkeydown="if(event.key==='Enter')submitCheckin('${b.id}')" autofocus>
    <div id="checkin-msg" class="picker-msg" style="margin-top:8px"></div>
    <div class="flex" style="justify-content:flex-end;gap:8px;margin-top:12px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="submitCheckin('${b.id}')">출석하기</button></div>`);
  setTimeout(() => document.getElementById('checkin-input')?.focus(), 50);
};
window.submitCheckin = async function(id) {
  const me = getMyMember();
  const b = bungs.find(x => x.id === id);
  const input = document.getElementById('checkin-input');
  const msg = document.getElementById('checkin-msg');
  if (!me || !b || !input) return;
  const code = input.value.replace(/\D/g, '');
  if (!b.checkin?.open || b.date !== todayStr()) { msg.textContent = '출석 체크가 열려 있지 않아요.'; return; }
  if (code !== b.checkin.code) { msg.textContent = '코드가 맞지 않아요. 다시 확인해주세요.'; input.select(); return; }
  try {
    await updateDoc(doc(db, 'bungs', id), { attendees: arrayUnion(me.id), rsvp: arrayUnion(me.id) });
    await applyAttendanceSideEffects([me.id], b.date);
    closeModal();
    toast(`출석 완료! 오늘도 즐거운 KIKU 🎤`);
  } catch (e) { msg.textContent = '저장하지 못했어요: ' + e.message; }
};

// ── 사진 저장소 (Storage가 막히면 DB에 줄여서 저장) ───────────────────────
// 2026년 2월부터 Firebase 무료(Spark) 요금제 프로젝트는 Storage(사진 저장소)를 쓸 수 없어서
// 사진을 올리면 "storage/quota-exceeded" 오류가 남. (요금제를 Blaze로 올리면 다시 쓸 수 있음)
// 그래서 Storage에 올리다 실패하면 사진을 알맞게 줄여서 Firestore(imageStore 컬렉션)에 저장하고,
// 글·라인업·프로필에는 "kkimg:문서ID" 주소를 넣어둔다. 화면에 그릴 때 이 주소를 실제 사진으로 채운다.
const KKIMG = 'kkimg:';
const KK_BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const STORAGE_BLOCK_KEY = 'kiku-storage-blocked';
let _storageBlockedAt = 0;
function storageBlocked() {
  let t = _storageBlockedAt;
  try { t = Math.max(t, +localStorage.getItem(STORAGE_BLOCK_KEY) || 0); } catch (e) {}
  return Date.now() - t < 12 * 3600e3; // 12시간 뒤엔 Storage를 다시 시도 (그새 요금제를 바꿨을 수 있음)
}
function markStorageBlocked() { _storageBlockedAt = Date.now(); try { localStorage.setItem(STORAGE_BLOCK_KEY, String(_storageBlockedAt)); } catch (e) {} }
function isStorageBlockError(e) {
  const code = String(e?.code || ''), msg = String(e?.message || '');
  return /quota-exceeded|unauthorized|unauthenticated|unknown|retry-limit-exceeded|project-not-found|bucket-not-found/.test(code) || /quota|billing|402|403/i.test(msg);
}
function isKkImg(u) { return typeof u === 'string' && u.startsWith(KKIMG); }

// 사진을 화면용 크기로 줄여서 data URL로 (DB 문서 하나의 한도 1MB 안에 들어가게)
async function shrinkImageToDataUrl(blob, maxSide = 1600, quality = 0.82) {
  if (blob.type === 'image/gif' && blob.size < 600000) { // 작은 움짤은 그대로 (움직임 유지)
    return await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('사진을 읽을 수 없어요 (지원하지 않는 형식일 수 있어요. JPG·PNG로 바꿔서 올려주세요)'));
      im.src = url;
    });
    const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
    if (!W || !H) throw new Error('사진 크기를 알 수 없어요');
    let side = maxSide, q = quality, out = '';
    for (let k = 0; k < 7; k++) {
      const sc = Math.min(1, side / Math.max(W, H));
      const cw = Math.max(1, Math.round(W * sc)), ch = Math.max(1, Math.round(H * sc));
      const cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0, cw, ch);
      out = cv.toDataURL('image/webp', q);
      if (!out.startsWith('data:image/webp')) { // WebP를 못 만드는 브라우저(아이폰 Safari 등)는 JPG로, 투명한 곳은 흰색
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, cw, ch);
        out = cv.toDataURL('image/jpeg', q);
      }
      if (out.length <= 880000) return out;
      side = Math.round(side * 0.75); q = Math.max(0.5, q - 0.08);
    }
    throw new Error('사진이 너무 커서 저장할 수 없어요');
  } finally { URL.revokeObjectURL(url); }
}
async function saveImageToDb(blob, folder, opts = {}) {
  const data = await shrinkImageToDataUrl(blob, opts.maxSide || 1600, opts.quality || 0.82);
  const id = `${String(folder || 'img').replace(/[^\w-]/g, '').slice(0, 20) || 'img'}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  await setDoc(doc(db, 'imageStore', id), { data, folder: folder || '', bytes: data.length, createdAt: serverTimestamp(), byUid: currentUser?.uid || null });
  _kkImgData.set(id, data);
  return KKIMG + id;
}
// 사진 올리기 공통: Storage에 먼저 올려보고, 막혀 있으면 DB에. 결과는 <img>에 쓰는 주소(https://… 또는 kkimg:…)
async function uploadImage(blob, path, opts = {}) {
  if (!storageBlocked()) {
    try {
      const r = ref(storage, path);
      await uploadBytes(r, blob);
      return await getDownloadURL(r);
    } catch (e) {
      console.warn('Storage에 올리지 못해서 DB에 저장합니다:', e.code || e.message);
      if (isStorageBlockError(e)) markStorageBlocked();
    }
  }
  return await saveImageToDb(blob, path.split('/')[0], opts);
}
async function deleteKkImage(u) {
  if (!isKkImg(u)) return;
  const id = u.slice(KKIMG.length);
  _kkImgData.delete(id);
  try { await deleteDoc(doc(db, 'imageStore', id)); } catch (e) {}
}

// DB 사진 보여주기: <img>에는 우선 투명 그림을 두고(data-kkimg), 사진 문서를 받아오면 채움 (한 번 받은 건 기억)
const _kkImgData = new Map(); // id → data URL
const _kkImgWait = new Map(); // id → 받아오는 중인 Promise
function kkImgValid(d) { return typeof d === 'string' && /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(d); }
function fetchKkImg(id) {
  if (_kkImgData.has(id)) return Promise.resolve(_kkImgData.get(id));
  if (!_kkImgWait.has(id)) {
    _kkImgWait.set(id, getDoc(doc(db, 'imageStore', id)).then(s => {
      const d = s.exists() ? s.data().data : null;
      if (kkImgValid(d)) { _kkImgData.set(id, d); return d; }
      return null;
    }).catch(() => null).finally(() => _kkImgWait.delete(id)));
  }
  return _kkImgWait.get(id);
}
// <img>의 src 속성 문자열 (일반 주소는 그대로)
function imgSrcAttr(u) {
  if (!isKkImg(u)) return `src="${esc(u)}"`;
  const id = u.slice(KKIMG.length), d = _kkImgData.get(id);
  return d ? `src="${d}" data-kkorig="${esc(u)}"` : `src="${KK_BLANK}" data-kkimg="${esc(id)}" data-kkorig="${esc(u)}"`;
}
function setImgSrc(img, u) {
  if (!img) return;
  if (!isKkImg(u)) { img.removeAttribute('data-kkimg'); img.removeAttribute('data-kkorig'); img.src = u; return; }
  img.dataset.kkorig = u;
  const id = u.slice(KKIMG.length);
  if (_kkImgData.has(id)) { img.removeAttribute('data-kkimg'); img.src = _kkImgData.get(id); return; }
  img.src = KK_BLANK;
  img.dataset.kkimg = id;
  fillKkImages();
}
let _kkFillQueued = false;
function fillKkImages() {
  if (_kkFillQueued) return;
  _kkFillQueued = true;
  queueMicrotask(() => {
    _kkFillQueued = false;
    document.querySelectorAll('img[data-kkimg]').forEach(img => {
      const id = img.dataset.kkimg;
      if (img._kkLoading === id) return;
      img._kkLoading = id;
      fetchKkImg(id).then(d => {
        img._kkLoading = null;
        if (img.dataset.kkimg !== id) return; // 그새 다른 사진으로 바뀜
        img.removeAttribute('data-kkimg');
        img.src = d || 'data:,'; // 못 받으면 깨진 그림 → 화면마다 있는 "이미지를 불러올 수 없어요" 대체 표시가 동작
      });
    });
  });
}
new MutationObserver(muts => { if (muts.some(m => m.addedNodes.length)) fillKkImages(); }).observe(document.documentElement, { childList: true, subtree: true });

// ── 갤러리 ────────────────────────────────────────────────────────
// 예전 사진: Storage의 gallery/ 폴더, Storage가 막힌 뒤 올린 사진: DB의 galleryPhotos (작은 미리보기 + 원본 사진 주소)
let galleryFiles = [];
let galleryStorageNote = '';
window.loadGallery = async function() {
  const el = document.getElementById('gallery-grid');
  if (!el) return;
  el.innerHTML = '<div style="color:var(--text2);font-size:13px">불러오는 중...</div>';
  const list = [];
  let storageOk = false, dbOk = false;
  galleryStorageNote = '';
  if (!storageBlocked()) {
    try {
      const res = await listAll(ref(storage, 'gallery/'));
      list.push(...await Promise.all(res.items.map(async item => ({ ref: item, name: item.name, url: await getDownloadURL(item), t: parseInt(item.name, 10) || 0 }))));
      storageOk = true;
    } catch (e) { if (isStorageBlockError(e)) markStorageBlocked(); }
  }
  if (!storageOk) galleryStorageNote = '📦 Firebase 사진 저장소(Storage)를 지금 쓸 수 없어서, 새로 올리는 사진은 앱 DB에 알맞은 크기로 줄여서 저장해요. 예전에 Storage에 올린 사진은 Firebase 요금제를 Blaze로 바꾸면 다시 보여요.';
  try {
    const snap = await getDocs(collection(db, 'galleryPhotos'));
    snap.docs.forEach(d => { const x = d.data(); list.push({ dbId: d.id, name: x.name || '', url: x.full || x.thumb || '', thumb: x.thumb || '', t: (x.createdAt?.seconds || 0) * 1000 || Date.now() }); });
    dbOk = true;
  } catch (e) {}
  if (!storageOk && !dbOk) { el.innerHTML = '<div style="color:var(--text2);font-size:13px">갤러리 불러오기 실패</div>'; return; }
  galleryFiles = list.filter(f => f.url).sort((a, b) => b.t - a.t);
  renderGallery();
};

function renderGallery() {
  const el = document.getElementById('gallery-grid');
  if (!el) return;
  const note = galleryStorageNote ? `<div style="grid-column:1/-1;font-size:12px;line-height:1.6;color:var(--text2);background:var(--bg2);border-radius:var(--radius);padding:8px 10px">${esc(galleryStorageNote)}</div>` : '';
  if (galleryFiles.length === 0) {
    el.innerHTML = note + '<div class="empty-state" style="grid-column:1/-1"><i class="ti ti-photo-off"></i>사진이 없습니다.</div>';
    return;
  }
  el.innerHTML = note + galleryFiles.map((f,i) => `
    <div class="gallery-tile" style="position:relative;aspect-ratio:1;overflow:hidden;border-radius:var(--radius-lg);background:var(--bg2);border:0.5px solid var(--border);cursor:pointer" onclick="openLightbox(${i})">
      <img ${imgSrcAttr(f.thumb || f.url)} style="width:100%;height:100%;object-fit:cover" loading="lazy" alt="${esc(f.name)}">
      ${isAdmin ? `<button onclick="event.stopPropagation();deletePhoto(${i})" style="position:absolute;top:6px;right:6px;background:rgba(0,0,0,0.55);color:#fff;border:none;border-radius:50%;width:26px;height:26px;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:12px" class="del-btn edit-only"><i class="ti ti-x"></i></button>` : ''}
    </div>`).join('');
}

// 사진 크게 보기: ← → 키 / 좌우 버튼 / 스와이프로 넘기기, Esc나 바깥 클릭으로 닫기
let lightboxIdx = 0;
window.closeLightbox = function(opts) {
  const lb = document.getElementById('kiku-lightbox');
  if (!lb || lb.dataset.closing) return;
  lb.dataset.closing = '1';
  lb.style.opacity = '0';
  setTimeout(() => lb.remove(), 180);
  if (!(opts && opts.fromHistory)) popOverlayHistory();
};
window.stepLightbox = function(dir) {
  if (galleryFiles.length === 0) return;
  lightboxIdx = (lightboxIdx + dir + galleryFiles.length) % galleryFiles.length;
  const img = document.getElementById('kiku-lightbox-img');
  const counter = document.getElementById('kiku-lightbox-count');
  if (img) { img.style.opacity = '0'; setTimeout(() => { setImgSrc(img, galleryFiles[lightboxIdx].url); img.style.opacity = '1'; }, 120); }
  if (counter) counter.textContent = `${lightboxIdx + 1} / ${galleryFiles.length}`;
};
window.openLightbox = function(idx) {
  const existing = document.getElementById('kiku-lightbox');
  if (existing) existing.remove();
  lightboxIdx = idx;
  const lb = document.createElement('div');
  lb.id = 'kiku-lightbox';
  // fill-mode를 backwards로 둬야 애니메이션이 끝난 뒤 opacity 전환(닫기·사진 넘기기 페이드)이 적용됨
  lb.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.9);z-index:300;display:flex;align-items:center;justify-content:center;padding:1rem;animation:kk-fade-in .2s ease backwards;transition:opacity .18s ease';
  const navBtn = 'position:absolute;top:50%;transform:translateY(-50%);color:#fff;font-size:26px;cursor:pointer;background:rgba(255,255,255,0.12);border:none;border-radius:50%;width:44px;height:44px;display:flex;align-items:center;justify-content:center';
  lb.innerHTML = `<button onclick="closeLightbox()" aria-label="닫기" style="position:absolute;top:1rem;right:1rem;color:#fff;font-size:24px;cursor:pointer;background:none;border:none"><i class="ti ti-x"></i></button>
    ${galleryFiles.length > 1 ? `<button onclick="stepLightbox(-1)" aria-label="이전 사진" style="${navBtn};left:1rem"><i class="ti ti-chevron-left"></i></button>
    <button onclick="stepLightbox(1)" aria-label="다음 사진" style="${navBtn};right:1rem"><i class="ti ti-chevron-right"></i></button>
    <div id="kiku-lightbox-count" style="position:absolute;bottom:1rem;left:0;right:0;text-align:center;color:rgba(255,255,255,.75);font-size:12px">${idx + 1} / ${galleryFiles.length}</div>` : ''}
    <img id="kiku-lightbox-img" ${imgSrcAttr(galleryFiles[idx].url)} style="max-width:100%;max-height:90vh;object-fit:contain;border-radius:var(--radius);transition:opacity .12s ease;animation:kk-modal-in .25s ease backwards" alt="">`;
  lb.addEventListener('click', e => { if (e.target === lb) closeLightbox(); });
  let touchX = null;
  lb.addEventListener('touchstart', e => { touchX = e.touches[0].clientX; }, {passive: true});
  lb.addEventListener('touchend', e => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 50) stepLightbox(dx < 0 ? 1 : -1);
    touchX = null;
  });
  document.body.appendChild(lb);
  pushOverlayHistory();
};

window.uploadPhotos = async function(event) {
  const files = [...event.target.files];
  if (!files.length) return;
  const statusEl = document.getElementById('gallery-status');
  const statusText = document.getElementById('gallery-status-text');
  const input = event.target;
  statusEl.style.display = 'flex';
  let done = 0;
  try {
    for (let i = 0; i < files.length; i++) {
      statusText.textContent = `업로드 중... (${i+1}/${files.length}) ${files[i].name}`;
      let stored = false;
      if (!storageBlocked()) {
        try {
          await uploadBytes(ref(storage, `gallery/${Date.now()}_${files[i].name}`), files[i]);
          stored = true;
        } catch (e) {
          console.warn('Storage에 올리지 못해서 DB에 저장합니다:', e.code || e.message);
          if (isStorageBlockError(e)) markStorageBlocked();
        }
      }
      if (!stored) {
        // Storage가 막힘 → 원본은 줄여서 DB에, 목록용 작은 미리보기는 목록 문서에 같이
        const full = await saveImageToDb(files[i], 'gallery', { maxSide: 1600 });
        const thumb = await shrinkImageToDataUrl(files[i], 360, 0.72);
        await addDoc(collection(db, 'galleryPhotos'), { full, thumb, name: files[i].name, createdAt: serverTimestamp(), byUid: currentUser?.uid || null });
      }
      done++;
    }
    statusText.textContent = '업로드 완료!';
    toast(`사진 ${done}장을 올렸어요`);
  } catch(e) {
    statusText.textContent = `업로드 실패 (${done}/${files.length}장 완료): ${e.message}`;
    toast('사진 업로드에 실패했어요', 'error');
  } finally {
    setTimeout(() => { statusEl.style.display = 'none'; }, 2500);
    input.value = '';
    await loadGallery();
  }
};

window.deletePhoto = async function(idx) {
  if (!confirm(`사진을 삭제할까요?`)) return;
  const f = galleryFiles[idx];
  if (f.dbId) { await deleteDoc(doc(db, 'galleryPhotos', f.dbId)); await deleteKkImage(f.url); }
  else await deleteObject(f.ref);
  galleryFiles.splice(idx, 1);
  renderGallery();
  toast('사진을 삭제했어요', 'info');
};
// ── 유틸 ──────────────────────────────────────────────────────────
function getCalcDate() {
  const m = TODAY.getMonth()+1, y = TODAY.getFullYear();
  if (m%2===0 && TODAY.getDate()===1) return new Date(y, m-1, 1);
  const ne = m%2===0 ? m+2 : m+1;
  if (ne > 12) return new Date(y+1, 1, 1);
  return new Date(y, ne-1, 1);
}
function isCalcDay() {
  const cd = getCalcDate();
  return TODAY.getDate()===cd.getDate() && TODAY.getMonth()===cd.getMonth() && TODAY.getFullYear()===cd.getFullYear();
}
// 유령 정리 탭 전용 기산일 탐색: offset 0 = 이번(가장 최근에 도래한) 정리 주기,
// offset -1 = 다음 정리 예정(미리보기), offset 1,2,3... = 그 이전 지난 주기들.
// getCalcDate()와 달리 기산일이 지나도 "이번 주기"가 미래로 튀지 않아 지난 주기 조회가 가능하다.
function getGhostCycleDate(offset) {
  const y = TODAY.getFullYear(), m = TODAY.getMonth()+1;
  const baseEvenMonth = m%2===0 ? m : m-1;
  const idx = (y*12 + (baseEvenMonth-1)) - offset*2;
  return new Date(Math.floor(idx/12), ((idx%12)+12)%12, 1);
}
function getGhostCycleOptions() {
  const opts = [{offset:-1, label:`다음 정리 예정 — ${formatDate(getGhostCycleDate(-1))} (미리보기)`}];
  for (let i=0;i<=11;i++) {
    opts.push({offset:i, label:(i===0?'이번 정리 — ':'지난 정리 — ')+formatDate(getGhostCycleDate(i))});
  }
  return opts;
}
let ghostSelectedOffset = null; // null = 아직 직접 고르지 않음 → 진행 상태에 맞는 기본값 사용

// ── 유령 정리 진행 상태 ──
// 기산일이 지난 뒤 이번 정리를 마치면(초기화 실행 또는 "이미 정리했어요") 그 기산일을 "완료"로 기록한다.
//  · 완료 전: 대시보드·회원 명단·유령 정리 탭 모두 "이번 기산일" 기준 (지금 정리해야 할 대상)
//  · 완료 후: "다음 기산일" 기준 미리보기 (다음 정리 때 위험한 회원)
// 예전에는 기산일 다음 날부터 바로 다음 기산일 기준으로 바뀌어서, 지난주에 온 회원까지 모두 "유령 대상"으로 보였음.
// 서버(settings/ghostCleanup)에 기록이 있으면 그 값이 기준이고, 없거나 읽을 수 없을 때만 이 기기 기록을 사용.
let ghostDoneCycle = (() => { try { return localStorage.getItem('kiku-ghost-done') || null; } catch(e) { return null; } })();
function setGhostDoneCycleLocal(v) {
  v = v || null;
  if (v === ghostDoneCycle) return false;
  ghostDoneCycle = v;
  try { v ? localStorage.setItem('kiku-ghost-done', v) : localStorage.removeItem('kiku-ghost-done'); } catch(e) {}
  return true;
}
// 정확히 "이번 기산일"이 완료로 기록된 경우만 완료 (다음 기산일이 되면 자동으로 새 정리 시작)
function isCurrentCycleDone() {
  return ghostDoneCycle === toDateStr(getGhostCycleDate(0));
}
// 앱 전체에서 회원 상태(정상/신규/유령)를 판단하는 기준 기산일
function getStatusCycle() {
  return isCurrentCycleDone() ? {date: getGhostCycleDate(-1), preview: true} : {date: getGhostCycleDate(0), preview: false};
}
function resolvedGhostOffset() {
  if (ghostSelectedOffset === null) return isCurrentCycleDone() ? -1 : 0;
  return ghostSelectedOffset;
}
function shortDate(d) { return `${d.getMonth()+1}.${String(d.getDate()).padStart(2,'0')}`; }
function getYoutubeId(url) {
  if (!url) return null;
  const m = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function formatDate(d) {
  if (!d) return '-';
  const dt = typeof d==='string' ? (/^\d{4}-\d{2}-\d{2}$/.test(d) ? parseDateStr(d) : new Date(d)) : d;
  if (isNaN(dt)) return '-';
  return `${dt.getFullYear()}.${String(dt.getMonth()+1).padStart(2,'0')}.${String(dt.getDate()).padStart(2,'0')}`;
}
function daysBetween(a, b) { return Math.floor((b-a)/(1000*60*60*24)); }

function getMemberStatus(m, calcDate) {
  const join = new Date(m.joinDate);
  const twoMonthsBefore = new Date(calcDate);
  twoMonthsBefore.setMonth(twoMonthsBefore.getMonth()-2);
  if (join > twoMonthsBefore) return 'new';
  const lastA = m.lastAttend ? new Date(m.lastAttend) : null;
  const twoMonthsAgo = new Date(calcDate);
  twoMonthsAgo.setMonth(twoMonthsAgo.getMonth()-2);
  if (lastA && lastA >= twoMonthsAgo) return 'safe';
  if (m.contacted) return 'contacted';
  return 'ghost';
}

function getMemberGrade(rate) {
  if (rate >= 60) return {label:'⭐ 우수', color:'var(--success)', bg:'var(--success-bg)'};
  if (rate >= 20) return {label:'✅ 활동', color:'var(--info)', bg:'var(--info-bg)'};
  return {label:'👤 일반', color:'var(--text2)', bg:'var(--bg2)'};
}

function getMemberStats() {
  const totalBungs = bungs.length;
  return members.map(m => {
    const attended = bungs.filter(b => (b.attendees||[]).includes(m.id)).length;
    const rate = totalBungs > 0 ? Math.round(attended/totalBungs*100) : 0;
    const grade = getMemberGrade(rate);
    return {...m, attended, rate, grade};
  }).sort((a,b) => b.rate-a.rate || b.attended-a.attended);
}

// 통계 탭의 "최근 2개월" = 오늘 기준 2개월 전 ~ 오늘.
// (예전에는 다음 기산일 기준으로 잘라서, 기산일 직후엔 기간이 며칠뿐이라 통계가 거의 비어 보였음)
function recentWindowStartStr() { const d = new Date(TODAY); d.setMonth(d.getMonth()-2); return toDateStr(d); }
function getRecentBungs() {
  const from = recentWindowStartStr(), to = todayStr();
  return bungs.filter(b => b.date && b.date >= from && b.date <= to);
}

function getRecentMemberStats() {
  const recentBungs = getRecentBungs();
  const totalBungs = recentBungs.length;
  return members.map(m => {
    const attended = recentBungs.filter(b => (b.attendees||[]).includes(m.id)).length;
    const rate = totalBungs > 0 ? Math.round(attended/totalBungs*100) : 0;
    const grade = getMemberGrade(rate);
    return {...m, attended, rate, grade};
  }).sort((a,b) => b.rate-a.rate || b.attended-a.attended);
}

// ── 업적 ──────────────────────────────────────────────────────────
// 아직 열리지 않은(미래) 벙은 업적·통계·시상에서 빼고 계산한다 (미리 등록된 참석 예정자가 업적을 먼저 받는 일 방지)
function heldBungsSorted() {
  const today = todayStr();
  return bungs.filter(b => b.date && b.date <= today).sort((a,b) => a.date.localeCompare(b.date));
}
function normPlace(s) { return String(s || '').normalize('NFC').toLowerCase().replace(/\s+/g, ''); }
function nextYm(ym) { const [y,m] = ym.split('-').map(Number); return m === 12 ? `${y+1}-01` : `${y}-${String(m+1).padStart(2,'0')}`; }
function prevYm(ym) { const [y,m] = ym.split('-').map(Number); return m === 1 ? `${y-1}-12` : `${y}-${String(m-1).padStart(2,'0')}`; }
function postDate(p) { return p.createdAt?.seconds ? new Date(p.createdAt.seconds * 1000) : null; }

// 업적 계산에 공통으로 쓰는 값은 데이터가 바뀔 때만 한 번 계산해서 재사용 (화면 곳곳에서 회원마다 여러 번 호출됨)
let _achvCtx = null;
function achvContext() {
  if (_achvCtx && _achvCtx.bungs === bungs && _achvCtx.members === members && _achvCtx.posts === posts) return _achvCtx;
  const sorted = heldBungsSorted();
  const yearFirst = {}, placeFirst = {}, monthBungs = {};
  sorted.forEach(b => {
    const y = b.date.slice(0,4);
    if (!yearFirst[y]) yearFirst[y] = b.date;
    const pk = normPlace(b.place);
    if (pk && !placeFirst[pk]) placeFirst[pk] = b;
    (monthBungs[b.date.slice(0,7)] ||= []).push(b);
  });
  _achvCtx = { bungs, members, posts, sorted, yearFirst, placeFirst, monthBungs, cache: new Map() };
  return _achvCtx;
}

// 회원 한 명의 활동 요약 (업적·프로필에서 사용)
function memberActivity(m) {
  const ctx = achvContext();
  if (ctx.cache.has(m.id)) return ctx.cache.get(m.id);
  const att = [], hosted = [];
  let maxStreak = 0, cur = 0;
  ctx.sorted.forEach(b => {
    if ((b.attendees||[]).includes(m.id)) { att.push(b); cur++; if (cur > maxStreak) maxStreak = cur; } else cur = 0;
    if (b.hostId === m.id) hosted.push(b);
  });
  const co = {};
  att.forEach(b => (b.attendees||[]).forEach(o => { if (o !== m.id) co[o] = (co[o]||0) + 1; }));
  const coVals = Object.values(co);
  const months = [...new Set(att.map(b => b.date.slice(0,7)))].sort();
  let monthRun = 0, run = 0, prev = null;
  months.forEach(ym => { run = (prev && nextYm(prev) === ym) ? run + 1 : 1; if (run > monthRun) monthRun = run; prev = ym; });
  const perMonth = {};
  att.forEach(b => { const k = b.date.slice(0,7); perMonth[k] = (perMonth[k]||0) + 1; });
  const places = {};
  att.forEach(b => { const k = normPlace(b.place); if (k) places[k] = (places[k]||0) + 1; });
  const dates = att.map(b => b.date);
  let maxGap = 0, sameDay2 = false, week3 = false;
  for (let i = 1; i < dates.length; i++) {
    const gap = daysBetween(parseDateStr(dates[i-1]), parseDateStr(dates[i]));
    if (gap > maxGap) maxGap = gap;
    if (gap === 0) sameDay2 = true;
    if (i >= 2 && daysBetween(parseDateStr(dates[i-2]), parseDateStr(dates[i])) <= 6) week3 = true;
  }
  let weekend = 0;
  att.forEach(b => { const d = parseDateStr(b.date).getDay(); if (d === 0 || d === 6) weekend++; });
  const perfectMonth = Object.entries(ctx.monthBungs).some(([, list]) => list.length >= 3 && list.every(b => (b.attendees||[]).includes(m.id)));
  const myPosts = m.linkedUid ? posts.filter(p => p.authorUid === m.linkedUid) : [];
  const namedPosts = myPosts.filter(p => !p.anonymous);
  const a = {
    attended: att, hosted, maxStreak, friends: Object.keys(co).length, bestie: coVals.length ? Math.max(...coVals) : 0,
    monthRun, maxPerMonth: Math.max(0, ...Object.values(perMonth)),
    placeCount: Object.keys(places).length, maxSamePlace: Math.max(0, ...Object.values(places)),
    jeongmo: att.filter(b => b.type !== '번개').length, bungae: att.filter(b => b.type === '번개').length,
    weekend, weekday: att.length - weekend,
    hostJeongmo: hosted.some(b => b.type === '정모'),
    bigParty: att.some(b => (b.attendees||[]).length >= 10),
    duo: att.some(b => (b.attendees||[]).length === 2),
    newYear: att.some(b => ctx.yearFirst[b.date.slice(0,4)] === b.date),
    yearEnd: att.some(b => b.date.slice(5) >= '12-20'),
    christmas: att.some(b => b.date.slice(5) === '12-24' || b.date.slice(5) === '12-25'),
    pioneer: att.filter(b => { const k = normPlace(b.place); return k && ctx.placeFirst[k] === b; }).length,
    maxGap, sameDay2, week3, perfectMonth,
    myPosts, namedPosts,
    songPosts: namedPosts.filter(p => p.type === 'song' && p.songName).length,
  };
  ctx.cache.set(m.id, a);
  return a;
}

const ACHV_CATEGORIES = [
  {id:'attend', label:'🎤 출석'}, {id:'type', label:'🎶 정모·번개'}, {id:'host', label:'👑 벙주'},
  {id:'social', label:'🤝 친목'}, {id:'special', label:'📅 특별한 날'}, {id:'community', label:'✏️ 게시판'},
  {id:'loyal', label:'🌟 함께한 시간'}, {id:'hidden', label:'❓ 히든'},
];

// val: 지금 수치, goal: 목표 (있으면 프로필에 "23/30" 진행도 표시)
const ACHV_DEFS = [
  {id:'first', cat:'attend', icon:'🎤', label:'첫 발걸음', desc:'첫 벙 참석', val:a=>a.attended.length, goal:1},
  {id:'attend10', cat:'attend', icon:'🎯', label:'10회 참석', desc:'벙 10회 참석', val:a=>a.attended.length, goal:10},
  {id:'attend30', cat:'attend', icon:'🎟️', label:'프리패스', desc:'벙 30회 참석', val:a=>a.attended.length, goal:30},
  {id:'attend50', cat:'attend', icon:'🏅', label:'KIKU의 기둥', desc:'벙 50회 참석', val:a=>a.attended.length, goal:50},
  {id:'attend100', cat:'attend', icon:'💯', label:'살아있는 전설', desc:'벙 100회 참석', val:a=>a.attended.length, goal:100},
  {id:'streak3', cat:'attend', icon:'🔥', label:'3연속 개근', desc:'벙 3번 연속 참석', val:a=>a.maxStreak, goal:3},
  {id:'streak5', cat:'attend', icon:'☄️', label:'5연속 개근', desc:'벙 5번 연속 참석', val:a=>a.maxStreak, goal:5},
  {id:'streak10', cat:'attend', icon:'🌋', label:'출석의 화신', desc:'벙 10번 연속 참석', val:a=>a.maxStreak, goal:10},
  {id:'master', cat:'attend', icon:'💎', label:'개근왕', desc:'전체 벙 참여율 80% 이상', test:(a,ctx)=>ctx.sorted.length>0 && a.attended.length/ctx.sorted.length>=0.8},
  {id:'month6', cat:'attend', icon:'📆', label:'출석 도장 6개월', desc:'6개월 연속 매달 1번 이상 참석', val:a=>a.monthRun, goal:6},
  {id:'month12', cat:'attend', icon:'🗓️', label:'365일 KIKU', desc:'12개월 연속 매달 1번 이상 참석', val:a=>a.monthRun, goal:12},

  {id:'jeongmo5', cat:'type', icon:'🏆', label:'정모 마스터', desc:'정모 5회 이상 참석', val:a=>a.jeongmo, goal:5},
  {id:'jeongmo15', cat:'type', icon:'🏛️', label:'정모 지킴이', desc:'정모 15회 이상 참석', val:a=>a.jeongmo, goal:15},
  {id:'bungae10', cat:'type', icon:'⚡', label:'번개맨', desc:'번개 10회 이상 참석', val:a=>a.bungae, goal:10},
  {id:'bungae30', cat:'type', icon:'🌩️', label:'번개의 신', desc:'번개 30회 이상 참석', val:a=>a.bungae, goal:30},
  {id:'weekend10', cat:'type', icon:'🌈', label:'주말 전사', desc:'주말(토·일) 벙 10회 참석', val:a=>a.weekend, goal:10},
  {id:'weekday10', cat:'type', icon:'💼', label:'퇴근 후 노래방', desc:'평일 벙 10회 참석', val:a=>a.weekday, goal:10},

  {id:'host', cat:'host', icon:'👑', label:'벙주 데뷔', desc:'첫 벙주 담당', val:a=>a.hosted.length, goal:1},
  {id:'host5', cat:'host', icon:'🎙️', label:'프로 벙주', desc:'벙주 5회 담당', val:a=>a.hosted.length, goal:5},
  {id:'host15', cat:'host', icon:'🎪', label:'벙 제조기', desc:'벙주 15회 담당', val:a=>a.hosted.length, goal:15},
  {id:'hostJeongmo', cat:'host', icon:'🏟️', label:'정모 벙주', desc:'정모 벙주 담당', test:a=>a.hostJeongmo},

  {id:'friends10', cat:'social', icon:'🤝', label:'마당발', desc:'서로 다른 회원 10명과 벙에서 만남', val:a=>a.friends, goal:10},
  {id:'friends30', cat:'social', icon:'🌐', label:'인싸 오브 인싸', desc:'서로 다른 회원 30명과 벙에서 만남', val:a=>a.friends, goal:30},
  {id:'bestie', cat:'social', icon:'👯', label:'단짝', desc:'같은 회원과 10번 이상 함께 참석', val:a=>a.bestie, goal:10},
  {id:'bigparty', cat:'social', icon:'🎉', label:'대규모 벙', desc:'10명 이상 모인 벙 참석', test:a=>a.bigParty},
  {id:'explorer', cat:'social', icon:'🗺️', label:'탐험가', desc:'서로 다른 장소 5곳에서 벙 참석', val:a=>a.placeCount, goal:5},
  {id:'regular', cat:'social', icon:'🏠', label:'단골집', desc:'같은 장소에서 10번 참석', val:a=>a.maxSamePlace, goal:10},

  {id:'newyear', cat:'special', icon:'🎍', label:'새해 첫 벙', desc:'그 해의 첫 벙 참석', test:a=>a.newYear},
  {id:'yearend', cat:'special', icon:'🎆', label:'송년 벙', desc:'12월 20일 이후 연말 벙 참석', test:a=>a.yearEnd},
  {id:'christmas', cat:'special', icon:'🎄', label:'메리 KIKU마스', desc:'크리스마스 이브·당일 벙 참석', test:a=>a.christmas},

  {id:'post1', cat:'community', icon:'✏️', label:'첫 글', desc:'게시판에 실명으로 첫 글 작성', val:a=>a.namedPosts.length, goal:1},
  {id:'post10', cat:'community', icon:'📝', label:'글쟁이', desc:'게시판에 실명으로 글 10개 작성', val:a=>a.namedPosts.length, goal:10},
  {id:'song5', cat:'community', icon:'🎵', label:'DJ 데뷔', desc:'노래 추천 5곡', val:a=>a.songPosts, goal:5},
  {id:'song20', cat:'community', icon:'🎧', label:'걸어다니는 플레이리스트', desc:'노래 추천 20곡', val:a=>a.songPosts, goal:20},

  {id:'anniv', cat:'loyal', icon:'🌟', label:'1주년 멤버', desc:'가입 1년 이상', test:(a,ctx,m)=>joinYears(m)>=1},
  {id:'anniv2', cat:'loyal', icon:'🌠', label:'2주년 멤버', desc:'가입 2년 이상', test:(a,ctx,m)=>joinYears(m)>=2},
  {id:'anniv3', cat:'loyal', icon:'🏵️', label:'3주년 멤버', desc:'가입 3년 이상', test:(a,ctx,m)=>joinYears(m)>=3},

  // 히든 업적 (달성 전까지 조건 비공개)
  {id:'h_dawn', icon:'🌙', label:'새벽의 전설', desc:'밤 12시~5시 사이 글 3회 이상 작성', hidden:true,
    test:a=>a.myPosts.map(postDate).filter(d=>d && d.getHours()<5).length>=3},
  {id:'h_birthday', icon:'🎂', label:'생일 출석', desc:'본인 생일에 벙 참석', hidden:true,
    test:(a,ctx,m)=>!!m.birthday && a.attended.some(b=>{ const bd=parseDateStr(b.date), birth=new Date(m.birthday); return bd.getMonth()===birth.getMonth() && bd.getDate()===birth.getDate(); })},
  {id:'h_revive', icon:'👻', label:'유령에서 부활', desc:'유령 판정 후 다시 돌아온 회원', hidden:true, test:(a,ctx,m)=>!!m.revivedFromGhost},
  {id:'h_feed', icon:'🗣️', label:'떡밥 제조기', desc:'내 글에 댓글 10개 이상 달림', hidden:true, test:a=>a.myPosts.some(p=>(p.commentCount||0)>=10)},
  {id:'h_photo', icon:'📸', label:'사진 부자', desc:'사진 4장 채운 글 3개 이상', hidden:true, test:a=>a.myPosts.filter(p=>(p.images||[]).length>=4).length>=3},
  {id:'h_anon', icon:'🤐', label:'익명의 건의자', desc:'건의사항 익명으로 3회 이상 작성', hidden:true, test:a=>a.myPosts.filter(p=>p.type==='suggestion'&&p.anonymous).length>=3},
  {id:'h_founder', icon:'🥇', label:'창립 멤버', desc:'소모임 초창기(첫 3개월 이내) 가입', hidden:true,
    test:(a,ctx,m)=>{ if (!ctx.sorted.length || !m.joinDate) return false; const c=parseDateStr(ctx.sorted[0].date); c.setMonth(c.getMonth()+3); return parseDateStr(m.joinDate)<=c; }},
  {id:'h_repeat', icon:'🔁', label:'돌고 돌아', desc:'같은 곡을 2번 이상 추천', hidden:true,
    test:a=>{ const c={}; return a.myPosts.filter(p=>p.type==='song'&&p.songName).some(p=>{ const k=p.songName.trim().toLowerCase(); c[k]=(c[k]||0)+1; return c[k]>=2; }); }},
  {id:'h_allrounder', icon:'💌', label:'전방위 멤버', desc:'정모·번개 모두 참석 + 게시글 작성 + 벙주까지 모두 경험', hidden:true,
    test:a=>a.jeongmo>=1 && a.bungae>=1 && a.myPosts.length>=1 && a.hosted.length>=1},
  {id:'h_marathon', icon:'🏃', label:'벙 마라톤', desc:'일주일 안에 벙 3번 참석', hidden:true, test:a=>a.week3},
  {id:'h_double', icon:'⏩', label:'하루 두 탕', desc:'같은 날 벙 2개 참석', hidden:true, test:a=>a.sameDay2},
  {id:'h_pioneer', icon:'🚩', label:'개척자', desc:'처음 가보는 장소의 첫 벙에 3번 참석', hidden:true, test:a=>a.pioneer>=3},
  {id:'h_duo', icon:'🫂', label:'단둘이 벙', desc:'딱 2명만 모인 벙 참석', hidden:true, test:a=>a.duo},
  {id:'h_perfect', icon:'🌕', label:'완벽한 한 달', desc:'벙이 3번 이상 있던 달에 전부 참석', hidden:true, test:a=>a.perfectMonth},
  {id:'h_comeback', icon:'🧭', label:'돌아온 탕아', desc:'90일 이상 공백 후 다시 벙 참석', hidden:true, test:a=>a.maxGap>=90},
  {id:'h_commute', icon:'🏢', label:'노래방 출근러', desc:'한 달에 벙 6번 이상 참석', hidden:true, test:a=>a.maxPerMonth>=6},
];

function joinYears(m) { return m.joinDate ? (TODAY - parseDateStr(m.joinDate)) / (1000*60*60*24*365) : 0; }

function getAchievements(m) {
  const ctx = achvContext();
  const a = memberActivity(m);
  return ACHV_DEFS.map(d => {
    const cur = d.val ? d.val(a, ctx, m) : null;
    const unlocked = d.val ? cur >= d.goal : !!d.test(a, ctx, m);
    return { id:d.id, cat:d.hidden ? 'hidden' : d.cat, icon:d.icon, label:d.label, desc:d.desc, hidden:!!d.hidden, unlocked,
      progress: d.val && !unlocked ? [Math.min(cur, d.goal), d.goal] : null };
  });
}

// 업적별 달성 인원 (도감의 희귀도 표시용)
function getAchievementHolders() {
  const holders = {};
  ACHV_DEFS.forEach(d => { holders[d.id] = []; });
  members.forEach(m => getAchievements(m).forEach(a => { if (a.unlocked) holders[a.id].push(m); }));
  return holders;
}
function achvRarity(count, total) {
  if (!count) return { label:'미발견', color:'var(--text3)' };
  const r = total ? count / total : 0;
  if (r <= 0.05 || count === 1) return { label:'전설', color:'#C2410C' };
  if (r <= 0.15) return { label:'영웅', color:'var(--purple)' };
  if (r <= 0.35) return { label:'희귀', color:'var(--info)' };
  return { label:'일반', color:'var(--text2)' };
}

function getGroupAchievements() {
  const held = heldBungsSorted();
  const totalAttend = held.reduce((s,b)=>s+(b.attendees||[]).length, 0);
  const firstDate = held[0]?.date;
  return [
    {icon:'🎉', label:'첫 정모 개최', unlocked:held.some(b=>b.type==='정모')},
    {icon:'🏟️', label:'벙 10회 달성', unlocked:held.length>=10},
    {icon:'🏰', label:'벙 50회 달성', unlocked:held.length>=50},
    {icon:'🗼', label:'벙 100회 달성', unlocked:held.length>=100},
    {icon:'👥', label:'회원 20명 돌파', unlocked:members.length>=20},
    {icon:'🎊', label:'회원 50명 돌파', unlocked:members.length>=50},
    {icon:'🎵', label:'참석 100명 돌파', unlocked:totalAttend>=100},
    {icon:'🎶', label:'참석 500명 돌파', unlocked:totalAttend>=500},
    {icon:'🎂', label:'KIKU 1주년', unlocked:!!firstDate && daysBetween(parseDateStr(firstDate), parseDateStr(todayStr()))>=365},
  ];
}

// ── 시즌 업적 (매달 칭호, 한번 확정되면 명예의 전당에 영구 기록) ──────────
const SEASON_AWARD_DEFS = [
  {id:'pioneer', icon:'🥇', label:'이달의 선구자', desc:'이번 달 첫 곡 추천'},
  {id:'latecomer', icon:'🐢', label:'막차 탑승', desc:'벙 마감 직전 신청'},
  {id:'planner', icon:'📅', label:'이달의 기획자', desc:'이번 달 벙주 최다 담당'},
  {id:'hottrack', icon:'🎤', label:'이달의 핫트랙', desc:'이번 달 가장 많이 추천된 곡의 추천자'},
  {id:'chatty', icon:'💬', label:'이달의 수다왕', desc:'이번 달 게시글+댓글 합산 최다'},
  {id:'sprout', icon:'🌱', label:'이달의 새싹', desc:'이번 달 가입 후 가장 빨리 첫 벙 참석한 신규 회원'},
];

function ymKey(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; }

// 특정 연-월(ym) 동안의 시즌 업적 수상자를 계산. 데이터 부족 시 해당 항목은 null.
function calcSeasonAwardsForMonth(ym) {
  const monthPosts = posts.filter(p => {
    if (!p.createdAt) return false;
    const d = new Date(p.createdAt.seconds*1000);
    return ymKey(d) === ym;
  });
  const monthBungs = bungs.filter(b => b.date && b.date.startsWith(ym));
  const result = {};

  // 1. 이달의 선구자 — 이번 달 첫 곡 추천 게시물 작성자
  const songPosts = monthPosts.filter(p => p.type === 'song' && p.songName)
    .sort((a,b) => a.createdAt.seconds - b.createdAt.seconds);
  if (songPosts.length > 0) {
    const p = songPosts[0];
    result.pioneer = {uid: p.authorUid, name: p.anonymous ? '익명' : resolveAuthorName(p.authorUid, p.authorName)};
  }

  // 2. 막차 탑승 — 이번 달 벙 중 "공지일 ~ 벙 날짜" 간격이 가장 짧았던(=급하게 잡힌) 벙에 참석한 회원 중,
  //    평소 참여율이 가장 낮은 회원에게 부여 (급벙에도 와준 의외의 참석자라는 의미)
  const bungsWithCreatedAt = monthBungs.filter(b => b.createdAt);
  if (bungsWithCreatedAt.length > 0) {
    const shortest = [...bungsWithCreatedAt].sort((a,b) => {
      const gapA = new Date(a.date) - new Date(a.createdAt.seconds*1000);
      const gapB = new Date(b.date) - new Date(b.createdAt.seconds*1000);
      return gapA - gapB;
    })[0];
    const attendees = (shortest.attendees||[]);
    if (attendees.length > 0) {
      const totalBungsCount = bungs.length;
      const candidates = attendees.map(id => {
        const mm = members.find(x=>x.id===id);
        if (!mm) return null;
        const cnt = bungs.filter(b=>(b.attendees||[]).includes(id)).length;
        const rate = totalBungsCount>0 ? cnt/totalBungsCount : 0;
        return {id, name: mm.name, uid: mm.linkedUid, rate};
      }).filter(Boolean);
      if (candidates.length > 0) {
        candidates.sort((a,b)=>a.rate-b.rate);
        result.latecomer = {uid: candidates[0].uid, name: candidates[0].name};
      }
    }
  }

  // 3. 이달의 기획자 — 이번 달 벙주 최다 담당
  const hostCounts = {};
  monthBungs.forEach(b => { if (b.hostId) hostCounts[b.hostId] = (hostCounts[b.hostId]||0)+1; });
  const hostEntries = Object.entries(hostCounts).sort((a,b)=>b[1]-a[1]);
  if (hostEntries.length > 0 && hostEntries[0][1] >= 1) {
    const mm = members.find(x=>x.id===hostEntries[0][0]);
    if (mm) result.planner = {uid: mm.linkedUid, name: mm.name, count: hostEntries[0][1]};
  }

  // 4. 이달의 핫트랙 — 이번 달 가장 많이 등록된 곡(중복 추천 포함) 추천자 중 첫 추천자
  const songCounts = {};
  songPosts.forEach(p => { const key=(p.songName||'').trim().toLowerCase(); if(key) songCounts[key]=(songCounts[key]||0)+1; });
  const topSongEntries = Object.entries(songCounts).sort((a,b)=>b[1]-a[1]);
  if (topSongEntries.length > 0 && topSongEntries[0][1] >= 1) {
    const topSongKey = topSongEntries[0][0];
    const firstPost = songPosts.find(p => (p.songName||'').trim().toLowerCase() === topSongKey);
    if (firstPost) result.hottrack = {uid: firstPost.authorUid, name: firstPost.anonymous?'익명':resolveAuthorName(firstPost.authorUid, firstPost.authorName), song: firstPost.songName};
  }

  // 5. 이달의 수다왕 — 이번 달 게시글+댓글 합산 최다 (댓글은 postComments 서브컬렉션이라 실시간 집계가 어려워 게시글 수로 근사)
  const postCounts = {};
  monthPosts.forEach(p => { if (p.authorUid) postCounts[p.authorUid] = (postCounts[p.authorUid]||0) + 1 + (p.commentCount||0); });
  const chattyEntries = Object.entries(postCounts).sort((a,b)=>b[1]-a[1]);
  if (chattyEntries.length > 0 && chattyEntries[0][1] >= 1) {
    const samplePost = monthPosts.find(p => p.authorUid === chattyEntries[0][0]);
    result.chatty = {uid: chattyEntries[0][0], name: samplePost?.anonymous?'익명':resolveAuthorName(chattyEntries[0][0], samplePost?.authorName), count: chattyEntries[0][1]};
  }

  // 6. 이달의 새싹 — 이번 달 가입한 회원 중 첫 벙 참석까지 걸린 기간이 가장 짧은 회원
  const newMembers = members.filter(m => m.joinDate && ymKey(new Date(m.joinDate)) === ym);
  if (newMembers.length > 0) {
    const candidates = newMembers.map(m => {
      const firstAttended = bungs.filter(b => (b.attendees||[]).includes(m.id))
        .sort((a,b)=>new Date(a.date)-new Date(b.date))[0];
      if (!firstAttended) return null;
      const days = Math.round((new Date(firstAttended.date) - new Date(m.joinDate)) / (1000*60*60*24));
      return {name: m.name, uid: m.linkedUid, days: Math.max(days,0)};
    }).filter(Boolean);
    if (candidates.length > 0) {
      candidates.sort((a,b)=>a.days-b.days);
      result.sprout = {uid: candidates[0].uid, name: candidates[0].name, days: candidates[0].days};
    }
  }

  return result;
}

// 지난 달이 끝났는데 아직 확정 기록이 없으면 자동으로 1회 확정 저장 (운영진 로그인 시점에 체크)
let seasonFinalizeChecking = false;
async function checkAndFinalizeSeasonAwards() {
  if (!isAdmin || seasonFinalizeChecking) return;
  seasonFinalizeChecking = true;
  try {
    const lastMonthDate = new Date(TODAY.getFullYear(), TODAY.getMonth()-1, 1);
    const lastYm = ymKey(lastMonthDate);
    const alreadyDone = seasonAwards.some(s => s.ym === lastYm);
    if (!alreadyDone) {
      const awards = calcSeasonAwardsForMonth(lastYm);
      if (Object.keys(awards).length > 0) {
        await setDoc(doc(db, 'seasonAwards', lastYm), {ym: lastYm, awards, finalizedAt: serverTimestamp()});
      }
    }
  } finally {
    seasonFinalizeChecking = false;
  }
}

// 현재 진행 중인 이번 달 시즌 업적 현황 (실시간, 미확정)
function getCurrentSeasonAwards() {
  return calcSeasonAwardsForMonth(ymKey(TODAY));
}

// ── 렌더링 ────────────────────────────────────────────────────────
function renderAll() {
  renderDashboard();
  renderTodaySong();
  renderDashboardAlerts();
  renderDashboardAchievements();
  renderMembers();
  renderLinkRequests();
  renderBungs();
  renderGhost();
  renderStats();
  renderReport();
  renderHall();
  renderUpdates();
  renderNotices();
  renderBoardList();
  // 따로 그려지는 탭은 지금 보고 있을 때만 갱신 (다른 운영진이 수정한 내용이 바로 반영되도록)
  if (currentTab === 'calendar') renderCalendar();
  if (currentTab === 'profile' && !selectedMemberId) renderProfileList();
  if (currentTab === 'wiki') wikiOnAppData(); // 회원정보·벙 매크로가 새 명단으로 다시 그려지도록
  refreshCheckinCodeModal();
}

function renderDashboard() {
  const sc = getStatusCycle();
  const cd = sc.date;
  const c = {total:members.length, ghost:0, warn:0, safe:0, new:0};
  members.forEach(m => {
    const s = getMemberStatus(m, cd);
    if (s==='ghost') c.ghost++;
    else if (s==='contacted') c.warn++;
    else if (s==='safe') c.safe++;
    else c.new++;
  });

  const heroEl = document.getElementById('dash-hero');
  if (heroEl) {
    // 오늘 있는 벙도 "다음 예정 벙"에 포함 (예전에는 오전 9시가 지나면 오늘 벙이 사라졌음)
    const today = todayStr();
    const upcoming = bungs.filter(b=>b.date && b.date>=today).sort((a,b)=>a.date.localeCompare(b.date));
    const nextBung = upcoming[0]||null;
    if (nextBung) {
      const daysLeft = daysUntil(nextBung.date);
      const d = parseDateStr(nextBung.date);
      const weekdays = ['일','월','화','수','목','금','토'];
      const host = nextBung.hostId ? members.find(x=>x.id===nextBung.hostId) : null;
      heroEl.innerHTML = `<div class="hero-card">
        <svg class="hero-wave" viewBox="0 0 300 200" xmlns="http://www.w3.org/2000/svg" width="300" height="200">
          <path d="M0,100 C30,60 60,140 90,100 C120,60 150,140 180,100 C210,60 240,140 270,100" stroke="var(--info)" stroke-width="3" fill="none"/>
          <path d="M0,130 C30,90 60,170 90,130 C120,90 150,170 180,130 C210,90 240,170 270,130" stroke="var(--purple)" stroke-width="2" fill="none"/>
          <circle cx="240" cy="50" r="30" stroke="var(--purple)" stroke-width="1.5" fill="none"/>
          <circle cx="240" cy="50" r="18" stroke="var(--purple)" stroke-width="1" fill="none"/>
          <line x1="240" y1="80" x2="240" y2="95" stroke="var(--purple)" stroke-width="1.5"/>
          <line x1="225" y1="90" x2="255" y2="90" stroke="var(--purple)" stroke-width="1.5"/>
        </svg>
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:16px;position:relative">
          <div>
            <div style="font-size:11px;color:var(--text2);font-weight:500;letter-spacing:0.5px;text-transform:uppercase;margin-bottom:8px">${daysLeft===0?'오늘의 벙':'다음 예정 벙'}</div>
            <div style="font-size:22px;font-weight:500;margin-bottom:10px">${esc(nextBung.name)}</div>
            <div style="display:flex;gap:14px;flex-wrap:wrap">
              <span style="font-size:12px;color:var(--text2);display:flex;align-items:center;gap:5px"><i class="ti ti-calendar" style="font-size:14px;color:var(--info)"></i>${d.getMonth()+1}월 ${d.getDate()}일(${weekdays[d.getDay()]})</span>
              ${nextBung.place?`<span style="font-size:12px;color:var(--text2);display:flex;align-items:center;gap:5px"><i class="ti ti-map-pin" style="font-size:14px;color:var(--danger)"></i>${esc(nextBung.place)}</span>`:''}
              ${nextBung.time?`<span style="font-size:12px;color:var(--text2);display:flex;align-items:center;gap:5px"><i class="ti ti-clock" style="font-size:14px;color:var(--success)"></i>${esc(nextBung.time)}</span>`:''}
              ${host?`<span style="font-size:12px;color:var(--text2);display:flex;align-items:center;gap:5px"><i class="ti ti-crown" style="font-size:14px;color:var(--warn)"></i>${esc(host.name)}</span>`:''}
              ${(nextBung.attendees||[]).length?`<span style="font-size:12px;color:var(--text2);display:flex;align-items:center;gap:5px"><i class="ti ti-users" style="font-size:14px;color:var(--purple)"></i>${(nextBung.attendees||[]).length}명</span>`:''}
            </div>
            ${bungActionsHtml(nextBung, { hero:true, compact:true })}
          </div>
          <div style="text-align:center;flex-shrink:0">
            ${daysLeft===0
              ? `<div class="hero-dday is-today">오늘</div><div style="font-size:13px;color:var(--danger);font-weight:500;margin-top:2px">D-DAY 🎤</div>`
              : `<div class="hero-dday">${daysLeft}</div><div style="font-size:13px;color:var(--info);font-weight:500;margin-top:2px">일 후</div>`}
          </div>
        </div>
      </div>`;
    } else {
      heroEl.innerHTML = `<div class="hero-card"><svg class="hero-wave" viewBox="0 0 300 200" xmlns="http://www.w3.org/2000/svg" width="300" height="200"><path d="M0,100 C30,60 60,140 90,100 C120,60 150,140 180,100 C210,60 240,140 270,100" stroke="var(--info)" stroke-width="3" fill="none"/></svg>
        <div style="position:relative"><div style="font-size:11px;color:var(--text2);font-weight:500;letter-spacing:0.5px;text-transform:uppercase;margin-bottom:8px">KIKU 회원 관리</div>
        <div style="font-size:22px;font-weight:500">예정된 벙이 없어요</div>
        <div style="font-size:13px;color:var(--text2);margin-top:6px">벙 관리 탭에서 새 벙을 추가해보세요</div></div></div>`;
    }
  }

  const statsEl = document.getElementById('dash-stats-card');
  if (statsEl) statsEl.innerHTML = `<div class="stat-card-big">
    <div class="stat-card-icon">👥</div>
    <div style="font-size:11px;color:var(--text2);font-weight:500;letter-spacing:0.5px;text-transform:uppercase;margin-bottom:12px">회원 현황</div>
    <div style="display:flex;gap:20px;margin-bottom:14px">
      <div><div style="font-size:36px;font-weight:500;line-height:1">${c.total}</div><div style="font-size:11px;color:var(--text2);margin-top:3px">전체 회원</div></div>
      <div style="width:0.5px;background:var(--border)"></div>
      <div><div style="font-size:36px;font-weight:500;line-height:1">${bungs.length}</div><div style="font-size:11px;color:var(--text2);margin-top:3px">총 벙</div></div>
    </div>
    <div style="display:flex;gap:8px">
      <span style="font-size:11px;padding:3px 8px;border-radius:20px;background:var(--success-bg);color:var(--success)">정상 ${c.safe}명</span>
      <span style="font-size:11px;padding:3px 8px;border-radius:20px;background:var(--info-bg);color:var(--info)">신규 ${c.new}명</span>
    </div>
    <button class="btn btn-sm" onclick="switchTab('members')" style="margin-top:12px;font-size:12px;width:100%">회원 명단 →</button>
  </div>`;

  const ghostEl = document.getElementById('dash-ghost-card');
  // 정리 완료 전에는 이번 기산일 대상(빨강), 완료 후에는 다음 기산일 기준 미리보기(주황)
  const hasGhost = !sc.preview && c.ghost>0;
  if (ghostEl) ghostEl.innerHTML = `<div class="stat-card-big" style="${hasGhost?'border-color:var(--danger-border)':''}">
    <div class="stat-card-icon">👻</div>
    <div style="font-size:11px;color:var(--text2);font-weight:500;letter-spacing:0.5px;margin-bottom:12px">유령 현황 · ${sc.preview?`다음 정리(${shortDate(cd)}) 미리보기`:`이번 정리(${shortDate(cd)}) 기준`}</div>
    <div style="display:flex;gap:20px;margin-bottom:10px">
      <div><div style="font-size:36px;font-weight:500;line-height:1;color:${c.ghost>0?(sc.preview?'var(--warn)':'var(--danger)'):'var(--text)'}">${c.ghost}</div><div style="font-size:11px;color:var(--text2);margin-top:3px">${sc.preview?'정리 위험':'퇴출 대상'}</div></div>
      <div style="width:0.5px;background:var(--border)"></div>
      <div><div style="font-size:36px;font-weight:500;line-height:1;color:${c.warn>0?'var(--purple)':'var(--text)'}">${c.warn}</div><div style="font-size:11px;color:var(--text2);margin-top:3px">연락 완료</div></div>
    </div>
    <div style="font-size:11px;color:var(--text2);margin-bottom:10px">${sc.preview?`이번 정리(${shortDate(getGhostCycleDate(0))}) 완료 ✓ · 다음 정리 전까지 참석이 없으면 대상이 돼요`:'정리를 마치고 유령 정리 탭에서 초기화하면 다음 정리 기준으로 바뀌어요'}</div>
    <button class="btn btn-sm ${hasGhost?'btn-danger':''}" onclick="switchTab('ghost')" style="font-size:12px;width:100%">유령 정리 탭 →</button>
  </div>`;

  const recentEl = document.getElementById('dash-recent-bung');
  if (recentEl) {
    const recent = [...bungs].filter(b=>b.date && b.date<=todayStr()).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,4);
    recentEl.innerHTML = `<div style="background:var(--bg);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1.25rem">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
        <div style="font-size:13px;font-weight:500">최근 벙</div>
        <button class="btn btn-sm" onclick="switchTab('bung')" style="font-size:11px">전체 →</button>
      </div>
      ${recent.length===0?'<div style="font-size:13px;color:var(--text2)">기록된 벙이 없습니다.</div>':
      recent.map((b,i)=>{
        const names=(b.attendees||[]).map(id=>{const m=members.find(x=>x.id===id);return m?esc([...(m.name||'?')][0]):'?'});
        const typeBadge=b.type==='번개'?'<span class="badge badge-bungae">번개</span>':'<span class="badge badge-jeongmo">정모</span>';
        return `<div class="timeline-item" style="${i===recent.length-1?'border-bottom:none':''}">
          <div style="display:flex;flex-direction:column;align-items:center;padding-top:4px">
            <div class="timeline-dot"></div>
            ${i<recent.length-1?'<div class="timeline-line" style="flex:1;margin-top:4px"></div>':''}
          </div>
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">${typeBadge}<strong style="font-size:13px">${esc(b.name)}</strong></div>
            <div style="font-size:12px;color:var(--text2);margin-bottom:6px">${formatDate(b.date)}${b.place?` · ${esc(b.place)}`:''}</div>
            <div style="display:flex;gap:2px;flex-wrap:wrap">${names.slice(0,8).map(n=>`<div class="avatar">${n}</div>`).join('')}${names.length>8?`<div class="avatar" style="background:var(--bg2);color:var(--text2)">+${names.length-8}</div>`:''}</div>
          </div>
          <div style="font-size:12px;color:var(--text2);flex-shrink:0">${(b.attendees||[]).length}명</div>
        </div>`;
      }).join('')}
    </div>`;
  }

  const mvpEl = document.getElementById('dash-mvp');
  if (mvpEl) {
    const thisMonth = `${TODAY.getFullYear()}-${String(TODAY.getMonth()+1).padStart(2,'0')}`;
    const thisMonthBungs = bungs.filter(b=>b.date.startsWith(thisMonth));
    let mvp = null;
    if (thisMonthBungs.length > 0) {
      const ac = {};
      thisMonthBungs.forEach(b=>(b.attendees||[]).forEach(id=>{ac[id]=(ac[id]||0)+1;}));
      const topId = Object.keys(ac).sort((a,b)=>ac[b]-ac[a])[0];
      const mvpMember = topId ? members.find(x=>x.id===topId) : null;
      if (mvpMember) mvp = {...mvpMember, count:ac[topId], total:thisMonthBungs.length};
    }
    mvpEl.innerHTML = `<div style="background:var(--bg);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1rem">
      <div style="font-size:12px;font-weight:500;color:var(--text2);letter-spacing:0.4px;text-transform:uppercase;margin-bottom:10px">⭐ 이달의 MVP</div>
      ${mvp?`<div style="display:flex;align-items:center;gap:10px">
        ${mvp.photoURL?`<img ${imgSrcAttr(mvp.photoURL)} style="width:40px;height:40px;border-radius:50%;object-fit:cover;flex-shrink:0">`:`<div style="width:40px;height:40px;border-radius:50%;background:linear-gradient(135deg,var(--warn-bg),var(--info-bg));display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:500;flex-shrink:0">${esc([...mvp.name][0]||'')}</div>`}
        <div><div style="font-weight:500">${esc(mvp.name)}</div><div style="font-size:12px;color:var(--text2);margin-top:2px">이번 달 ${mvp.count}/${mvp.total}회 참석</div></div>
        <div style="margin-left:auto;font-size:22px">🏆</div>
      </div>`:`<div style="font-size:13px;color:var(--text2)">이번 달 벙 기록 없음</div>`}
    </div>`;
  }

  const newbiesEl = document.getElementById('dash-newbies');
  if (newbiesEl) {
    const thisMonth = `${TODAY.getFullYear()}-${String(TODAY.getMonth()+1).padStart(2,'0')}`;
    const newbies = members.filter(m=>m.joinDate&&m.joinDate.startsWith(thisMonth));
    newbiesEl.innerHTML = `<div style="background:var(--bg);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1rem">
      <div style="font-size:12px;font-weight:500;color:var(--text2);letter-spacing:0.4px;text-transform:uppercase;margin-bottom:10px">🌱 이번 달 신규 (${newbies.length}명)</div>
      ${newbies.length===0?'<div style="font-size:13px;color:var(--text2)">신규 회원 없음</div>':
      `<div style="display:flex;flex-wrap:wrap;gap:6px">${newbies.map(m=>`<span style="font-size:12px;padding:3px 10px;border-radius:20px;background:var(--success-bg);color:var(--success);font-weight:500">${esc(m.name)}</span>`).join('')}</div>`}
    </div>`;
  }

  const annexEl = document.getElementById('dash-anniversary');
  if (annexEl) {
    const today0 = parseDateStr(todayStr());
    const upcoming14 = members.map(m=>{
      if (!m.joinDate) return null;
      const join = parseDateStr(m.joinDate);
      // 올해 기념일이 이미 지났으면 내년 기념일 기준 (12월 말에 1월 초 기념일도 보이도록)
      let anniv = new Date(today0.getFullYear(), join.getMonth(), join.getDate());
      if (anniv < today0) anniv = new Date(today0.getFullYear()+1, join.getMonth(), join.getDate());
      const years = anniv.getFullYear()-join.getFullYear();
      if (years < 1) return null;
      const diff = Math.round((anniv-today0)/(1000*60*60*24));
      if (diff > 14) return null;
      return {...m, years, diff};
    }).filter(Boolean).sort((a,b)=>a.diff-b.diff);
    annexEl.innerHTML = `<div style="background:var(--bg);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1rem">
      <div style="font-size:12px;font-weight:500;color:var(--text2);letter-spacing:0.4px;text-transform:uppercase;margin-bottom:10px">🎂 다가오는 기념일</div>
      ${upcoming14.length===0?'<div style="font-size:13px;color:var(--text2)">2주 내 기념일 없음</div>':
      `<div style="display:flex;flex-direction:column;gap:6px">${upcoming14.map(m=>`<div style="display:flex;align-items:center;justify-content:space-between">
        <div style="font-size:13px;font-weight:500">${esc(m.name)} <span style="font-size:11px;color:var(--warn)">${m.years}주년</span></div>
        <div style="font-size:12px;color:var(--text2)">${m.diff===0?'오늘!':m.diff+'일 후'}</div>
      </div>`).join('')}</div>`}
    </div>`;
  }
}

// ── 오늘의 노래 추천 ─────────────────────────────────────────────
function dateSeed(d) {
  const s = `${d.getFullYear()}${d.getMonth()}${d.getDate()}`;
  let h = 0;
  for (let i=0;i<s.length;i++) h = (h*31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function getSongPool() {
  const fromPlaylist = playlist.map(p => ({songName:p.songName, artistName:p.artistName||'', youtubeUrl:p.youtubeUrl||'', source:'playlist', addedBy:resolveAuthorName(p.addedByUid, p.addedBy)||'운영진'}));
  const fromBoard = posts.filter(p=>p.type==='song' && p.songName).map(p => ({songName:p.songName, artistName:p.artistName||'', youtubeUrl:p.youtubeUrl||'', source:'board', addedBy:p.anonymous?'익명':resolveAuthorName(p.authorUid, p.authorName)}));
  return [...fromPlaylist, ...fromBoard];
}

function renderTodaySong() {
  const el = document.getElementById('dash-song');
  if (!el) return;
  const pool = getSongPool();
  if (pool.length === 0) {
    el.innerHTML = `<div style="background:var(--bg);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1rem">
      <div style="font-size:12px;font-weight:500;color:var(--text2);letter-spacing:0.4px;text-transform:uppercase;margin-bottom:8px">🎵 오늘의 노래 추천</div>
      <div style="font-size:13px;color:var(--text2)">등록된 추천곡이 없습니다. ${isAdmin?'플레이리스트를 추가하거나 ':''}게시판에서 노래를 추천해보세요!</div>
      ${isAdmin?`<button class="btn btn-sm" style="margin-top:8px" onclick="openPlaylistManager()"><i class="ti ti-playlist"></i> 플레이리스트 관리</button>`:''}
    </div>`;
    return;
  }
  const idx = dateSeed(TODAY) % pool.length;
  const pick = pool[idx];
  const sourceLabel = pick.source === 'playlist' ? `운영진 플레이리스트` : `${pick.addedBy} 추천`;
  el.innerHTML = `<div style="background:linear-gradient(135deg,var(--purple-bg),var(--info-bg));border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1rem">
    <div class="flex-between" style="margin-bottom:8px">
      <div style="font-size:12px;font-weight:500;color:var(--text2);letter-spacing:0.4px;text-transform:uppercase">🎵 오늘의 노래 추천</div>
      ${isAdmin?`<button class="btn btn-sm" onclick="openPlaylistManager()"><i class="ti ti-playlist"></i> 관리</button>`:''}
    </div>
    <div style="font-size:18px;font-weight:600">${esc(pick.songName)}</div>
    ${pick.artistName?`<div style="font-size:13px;color:var(--text2);margin-top:2px">${esc(pick.artistName)}</div>`:''}
    <div style="font-size:11px;color:var(--text3);margin-top:8px">${esc(sourceLabel)} · 추천곡 ${pool.length}개 중 오늘의 선곡${getYoutubeId(pick.youtubeUrl)?` · <a href="https://youtu.be/${getYoutubeId(pick.youtubeUrl)}" target="_blank" rel="noopener" style="color:var(--info)"><i class="ti ti-brand-youtube" style="vertical-align:-2px"></i> 듣기</a>`:''}</div>
  </div>`;
}

window.openPlaylistManager = function() {
  if (!isAdmin) return;
  openModal(`<div class="modal-title"><i class="ti ti-playlist" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>플레이리스트 관리</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:12px">여기에 추가한 곡과 노래 추천 게시판에 올라온 곡이 함께 "오늘의 노래 추천" 풀에 들어갑니다.</div>
    <div class="form-row">
      <div class="form-group"><label>곡명</label><input type="text" id="pl-song" placeholder="예: Lemon"></div>
      <div class="form-group"><label>아티스트</label><input type="text" id="pl-artist" placeholder="예: 요네즈 켄시"></div>
    </div>
    <div class="form-group"><label>유튜브 링크 (선택)</label>
      <div class="flex" style="gap:6px">
        <input type="text" id="pl-youtube" placeholder="https://youtu.be/..." style="flex:1">
        <button type="button" class="btn btn-sm" onclick="searchYoutubeFor('pl-song','pl-artist')"><i class="ti ti-search"></i> 유튜브에서 찾기</button>
      </div>
      <div style="font-size:11px;color:var(--text2);margin-top:4px">⚠️ 유튜브 링크가 없으면 이 곡은 노래 이상형월드컵 후보에 들어갈 수 없어요.</div>
    </div>
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="addPlaylistSong()"><i class="ti ti-plus"></i> 추가</button>
    <div style="font-size:13px;font-weight:500;margin-bottom:8px">등록된 플레이리스트 (${playlist.length}곡)</div>
    <div id="playlist-manage-list" style="display:flex;flex-direction:column;gap:6px;max-height:240px;overflow-y:auto;margin-bottom:14px"></div>
    <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">닫기</button></div>`);
  renderPlaylistManager();
};

function renderPlaylistManager() {
  const el = document.getElementById('playlist-manage-list');
  if (!el) return;
  if (playlist.length === 0) { el.innerHTML = '<div style="font-size:13px;color:var(--text2)">등록된 곡이 없습니다.</div>'; return; }
  el.innerHTML = playlist.map(p => `<div class="flex-between" style="background:var(--bg2);border-radius:var(--radius);padding:8px 10px">
    <div><span style="font-size:13px;font-weight:500">${esc(p.songName)}</span>${p.artistName?`<span style="font-size:12px;color:var(--text2);margin-left:6px">${esc(p.artistName)}</span>`:''}${p.youtubeUrl?'<span style="font-size:11px;margin-left:6px" title="유튜브 링크 등록됨">🎬</span>':''}</div>
    <button class="btn btn-sm btn-danger" onclick="deletePlaylistSong('${p.id}')"><i class="ti ti-trash"></i></button>
  </div>`).join('');
}

window.addPlaylistSong = async function() {
  if (!isAdmin) return;
  const songName = document.getElementById('pl-song').value.trim();
  const artistName = document.getElementById('pl-artist').value.trim();
  const youtubeUrl = document.getElementById('pl-youtube').value.trim();
  if (!songName) { alert('곡명을 입력해주세요.'); return; }
  if (youtubeUrl && !getYoutubeId(youtubeUrl)) { alert('유튜브 링크 형식이 올바르지 않아요. 링크를 다시 확인해주세요.'); return; }
  await addDoc(collection(db, 'playlist'), {songName, artistName, youtubeUrl, addedBy: authorDisplayName(), addedByUid: currentUser.uid, createdAt: serverTimestamp()});
  document.getElementById('pl-song').value = '';
  document.getElementById('pl-artist').value = '';
  document.getElementById('pl-youtube').value = '';
  toast(`"${songName}" 추가했어요`);
};

window.deletePlaylistSong = async function(id) {
  if (!isAdmin) return;
  await deleteDoc(doc(db, 'playlist', id));
};

function renderDashboardAlerts() {
  const cd = getCalcDate();
  const el = document.getElementById('dashboard-alerts');
  if (!el) return;
  if (isCalcDay() && !isCurrentCycleDone()) {
    el.innerHTML = `<div class="alert alert-danger"><i class="ti ti-alert-triangle"></i><div><strong>오늘이 유령 회원 정리일입니다!</strong> 유령 정리 탭에서 조치 후 초기화를 진행해주세요.</div></div>`;
  } else if (isAdmin && !isCurrentCycleDone() && toDateStr(getGhostCycleDate(0)) < todayStr()) {
    // 기산일이 지났는데 아직 이번 정리를 마치지 않은 경우 (운영진에게만 표시)
    const cur = getGhostCycleDate(0);
    el.innerHTML = `<div class="alert alert-warning" style="align-items:center"><i class="ti ti-ghost"></i><div style="flex:1"><strong>이번 유령 정리(${formatDate(cur)} 기준)가 아직 남아 있어요.</strong> 정리 후 초기화하면 완료로 바뀌어요. <span style="opacity:.8">다음 정리일: ${formatDate(cd)}</span></div><button class="btn btn-sm btn-warn" onclick="switchTab('ghost')" style="flex-shrink:0">정리하기 →</button></div>`;
  } else {
    // 정리일 당일에 이미 정리를 마쳤으면 그 다음 정리일을 안내
    const next = isCalcDay() ? getGhostCycleDate(-1) : cd;
    const diff = daysUntil(toDateStr(next)); // 시각과 무관하게 달력 날짜 차이로 계산
    el.innerHTML = diff <= 7
      ? `<div class="alert alert-warning"><i class="ti ti-clock"></i>다음 유령 정리일까지 <strong>${diff}일</strong> 남았습니다. (${formatDate(next)})</div>`
      : `<div class="alert alert-info"><i class="ti ti-info-circle"></i>다음 유령 정리일: <strong>${formatDate(next)}</strong> (${diff}일 후)</div>`;
  }
}

function renderDashboardAchievements() {
  const el = document.getElementById('dash-achievements');
  if (!el) return;
  const group = getGroupAchievements();
  const memberAchievs = members.map(m=>({m, count:getAchievements(m).filter(a=>a.unlocked).length}))
    .sort((a,b)=>b.count-a.count).slice(0,3);
  // 12월·1월에는 연말 시상식 안내
  const awardsTeaser = (TODAY.getMonth() === 11 || TODAY.getMonth() === 0)
    ? `<button class="awards-teaser" onclick="switchTab('hall')"><span style="font-size:22px">🏆</span><span style="flex:1;text-align:left"><b>${defaultAwardsYear()} KIKU 어워즈</b><br><span style="font-size:11px;opacity:.8">올해의 상 · 인기상 투표 · 시상식 모드</span></span><span>→</span></button>` : '';
  el.innerHTML = `${awardsTeaser}<div style="background:var(--bg);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1.25rem">
    <div style="font-size:13px;font-weight:500;margin-bottom:14px">🏅 소모임 업적</div>
    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px">
      ${group.map(a=>`<div class="achievement-badge ${a.unlocked?'unlocked':''}"><span>${a.icon}</span><span>${a.label}</span></div>`).join('')}
    </div>
    ${memberAchievs.length>0?`<div style="font-size:13px;font-weight:500;margin-bottom:10px">🌟 업적 TOP 회원</div>
    <div style="display:flex;flex-direction:column;gap:8px">
      ${memberAchievs.map((x,i)=>{
        const medals=['🥇','🥈','🥉'];
        const achvs=getAchievements(x.m).filter(a=>a.unlocked);
        return `<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:0.5px solid var(--border)">
          <span style="font-size:18px">${medals[i]}</span>
          <div style="flex:1"><div style="font-size:13px;font-weight:500">${esc(x.m.name)}</div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px">${achvs.slice(0,12).map(a=>`<span title="${a.label}" style="font-size:16px">${a.icon}</span>`).join('')}${achvs.length>12?`<span style="font-size:11px;color:var(--text2);align-self:center">+${achvs.length-12}</span>`:''}</div></div>
          <div style="font-size:12px;color:var(--text2)">${x.count}개</div>
        </div>`;
      }).join('')}
    </div>`:''}
    <button class="btn btn-sm" onclick="switchTab('hall')" style="width:100%;margin-top:12px;font-size:12px">명예의 전당 →</button>
  </div>`;

  const feedEl = document.getElementById('dash-recent-achievements');
  if (feedEl) {
    const recentAchvs = [];
    members.forEach(m=>{getAchievements(m).filter(a=>a.unlocked).forEach(a=>recentAchvs.push({member:m.name,icon:a.icon,label:a.label}));});
    if (recentAchvs.length > 0) {
      const show = recentAchvs.slice(-6).reverse();
      feedEl.innerHTML = `<div style="background:var(--bg);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1rem">
        <div style="font-size:12px;font-weight:500;color:var(--text2);letter-spacing:0.4px;text-transform:uppercase;margin-bottom:10px">🎖️ 업적 현황</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          ${show.map(a=>`<div style="display:flex;align-items:center;gap:6px;background:var(--bg2);border-radius:var(--radius);padding:6px 10px;font-size:12px">
            <span style="font-size:16px">${a.icon}</span><span style="font-weight:500">${esc(a.member)}</span><span style="color:var(--text2)">${a.label}</span>
          </div>`).join('')}
        </div>
      </div>`;
    } else feedEl.innerHTML = '';
  }
}

function renderLinkRequests() {
  const el = document.getElementById('link-requests-area');
  if (!el) return;
  const pending = members.filter(m => m.linkPendingUid);
  if (pending.length === 0) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="alert alert-info" style="flex-direction:column;align-items:stretch;gap:8px;margin-bottom:1rem">
    <div style="font-weight:500"><i class="ti ti-user-plus"></i> 프로필 연결 요청 (${pending.length}건)</div>
    ${pending.map(m=>`<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--bg);border-radius:var(--radius);padding:8px 12px;flex-wrap:wrap">
      <span style="font-size:13px;min-width:0">"<strong>${esc(m.linkPendingName)}</strong>"님이 <strong>${esc(m.name)}</strong> 회원으로 연결을 요청했습니다.</span>
      <div class="flex" style="gap:6px;flex-shrink:0">
        <button class="btn btn-sm btn-primary" onclick="approveProfileLink('${m.id}')">승인</button>
        <button class="btn btn-sm btn-danger" onclick="rejectProfileLink('${m.id}')">거부</button>
      </div>
    </div>`).join('')}
  </div>`;
}

let memberSearchQuery = '';
function renderMembers() {
  const sc = getStatusCycle();
  const cd = sc.date;
  const tbody = document.getElementById('member-tbody');
  const empty = document.getElementById('member-empty');
  if (!tbody) return;
  const statusTh = document.getElementById('member-status-th');
  if (statusTh) {
    statusTh.innerHTML = `상태 <span style="font-weight:400;color:var(--text3)">· ${sc.preview?'다음':'이번'} 정리 ${shortDate(cd)}</span>`;
    statusTh.title = sc.preview ? `이번 정리를 마쳐서 다음 정리(${formatDate(cd)}) 기준으로 표시 중` : `이번 정리(${formatDate(cd)}) 기준으로 표시 중`;
  }
  if (members.length === 0) { tbody.innerHTML = ''; empty.style.display='block'; applyMemberFilter(); return; }
  empty.style.display = 'none';
  const sortVal = document.getElementById('member-sort')?.value || 'join';
  const attendCount = {};
  bungs.forEach(b => (b.attendees||[]).forEach(id => { attendCount[id] = (attendCount[id]||0) + 1; }));
  const sorted = [...members].sort((a,b)=>{
    if (sortVal==='name') return (a.name||'').localeCompare(b.name||'','ko');
    if (sortVal==='rate') return (attendCount[b.id]||0) - (attendCount[a.id]||0);
    return (a.joinDate||'').localeCompare(b.joinDate||'');
  });
  // 이번 정리 기준이면 "유령 대상"(빨간 줄), 정리를 마친 뒤 다음 정리 미리보기면 "정리 위험"(주황)
  const badgeMap = {ghost: sc.preview ? `<span class="badge badge-bungae" title="다음 정리(${shortDate(cd)}) 전까지 참석이 없으면 유령 대상">정리 위험</span>` : '<span class="badge badge-ghost">유령 대상</span>',contacted:'<span class="badge badge-contact">연락 완료</span>',safe:'<span class="badge badge-safe">정상</span>',new:'<span class="badge badge-new">신규</span>'};
  tbody.innerHTML = sorted.map(m=>{
    const status = getMemberStatus(m, cd);
    const rc = status==='ghost' && !sc.preview ?' class="member-row-ghost"':'';
    const attended = attendCount[m.id]||0;
    const rate = bungs.length>0?Math.round(attended/bungs.length*100):0;
    const grade = getMemberGrade(rate);
    const gradeBadge = `<span style="font-size:11px;padding:2px 8px;border-radius:var(--radius);background:${grade.bg};color:${grade.color};font-weight:500">${grade.label}</span>`;
    const memo = m.memo?`<div class="memo-text">📝 ${esc(m.memo)}</div>`:'<span style="color:var(--text3);font-size:12px">-</span>';
    const linkBadge = m.linkedUid ? `<i class="ti ti-link" style="color:var(--success);font-size:12px;margin-left:4px" title="계정 연결됨"></i>` : '';
    const roleLabel = m.role==='admin' ? '운영진' : m.role==='host' ? '모임장' : '';
    const roleBadge = roleLabel ? `<span style="font-size:10px;background:var(--warn-bg);color:var(--warn);padding:1px 5px;border-radius:3px;margin-left:4px">${roleLabel}</span>` : '';
    const aliases = memberAliases(m);
    const aliasCell = aliases.map(a => `<span class="alias-chip">${esc(a)}</span>`).join('')
      + (isAdmin ? `<button class="alias-edit-btn" onclick="openEditAliases('${m.id}')" title="별명 편집">${aliases.length ? '<i class="ti ti-pencil" style="font-size:11px;vertical-align:-1px"></i>' : '+ 별명'}</button>`
                 : (aliases.length ? '' : '<span style="color:var(--text3);font-size:12px">-</span>'));
    return `<tr${rc} data-search="${esc(memberKeys(m).join('|'))}"><td style="white-space:nowrap"><strong class="member-link" onclick="goToProfile('${m.id}')" title="프로필 보기">${esc(m.name)}</strong>${linkBadge}${roleBadge}</td><td style="max-width:180px">${aliasCell}</td><td>${formatDate(m.joinDate)}</td><td>${m.lastAttend?formatDate(m.lastAttend):'<span style="color:var(--text2)">없음</span>'}</td><td style="text-align:center"><input type="checkbox" class="contact-check" ${m.contacted?'checked':''} onchange="toggleContact('${m.id}',this.checked)" ${isAdmin?'':' disabled'}></td><td>${badgeMap[status]}</td><td>${gradeBadge}</td><td>${memo}</td><td class="edit-only"><div class="flex" style="gap:4px"><button class="btn btn-sm" onclick="openEditMember('${m.id}')"><i class="ti ti-edit"></i></button><button class="btn btn-sm" onclick="openSetRole('${m.id}')" title="역할 지정"><i class="ti ti-crown"></i></button>${m.linkedUid?`<button class="btn btn-sm" onclick="unlinkProfile('${m.id}')" title="연결 해제"><i class="ti ti-unlink"></i></button>`:''}<button class="btn btn-sm btn-danger" onclick="deleteMember('${m.id}')"><i class="ti ti-trash"></i></button></div></td></tr>`;
  }).join('');
  applyMemberFilter();
}
// 회원 명단 정렬 드롭다운(onchange="renderMembers()")에서 부를 수 있도록 전역에 노출
// (모듈 스크립트라 그동안 정렬을 바꿔도 동작하지 않았음)
window.renderMembers = renderMembers;

// 검색어는 이름·별명 모두에서, 대소문자 무시하고 찾음. 데이터가 바뀌어 목록이 다시 그려져도 검색 상태 유지.
window.filterMembers = function(q) { memberSearchQuery = q; applyMemberFilter(); };
function applyMemberFilter() {
  const key = normName(memberSearchQuery);
  let shown = 0;
  document.querySelectorAll('#member-tbody tr').forEach(row => {
    const ok = !key || (row.dataset.search || '').includes(key);
    row.classList.toggle('is-hidden', !ok);
    if (ok) shown++;
  });
  const countEl = document.getElementById('member-count');
  if (countEl) countEl.textContent = members.length === 0 ? '' : key ? `${shown} / ${members.length}명` : `${members.length}명`;
}
window.goToProfile = function(id) { switchTab('profile'); openProfile(id); };

let bungSearchQuery = '';
window.filterBungs = function(q) { bungSearchQuery = q; renderBungs(); };
function bungMatchesQuery(b, key) {
  if (!key) return true;
  const people = (b.attendees||[]).flatMap(id => { const m = members.find(x => x.id === id); return m ? [m.name, ...memberAliases(m)] : []; });
  return [b.name, b.place, b.topic, b.type, ...people].map(normName).join('|').includes(key);
}

function renderBungs() {
  const el = document.getElementById('bung-list');
  if (!el) return;
  if (bungs.length === 0) { el.innerHTML='<div class="empty-state"><i class="ti ti-calendar-off"></i>등록된 벙이 없습니다.</div>'; return; }
  const today = todayStr();
  const key = normName(bungSearchQuery);
  const list = [...bungs].sort((a,b) => (b.date||'').localeCompare(a.date||'')).filter(b => bungMatchesQuery(b, key));
  if (list.length === 0) { el.innerHTML = `<div class="empty-state"><i class="ti ti-search"></i>"${esc(bungSearchQuery)}"에 해당하는 벙이 없어요.</div>`; return; }
  let lastYm = '';
  el.innerHTML = list.map(b=>{
    // 월이 바뀌는 곳마다 구분선 (예: 2026년 10월 · 3개)
    const ym = (b.date||'').slice(0,7);
    let divider = '';
    if (ym !== lastYm) {
      lastYm = ym;
      const [y, mo] = ym.split('-');
      divider = `<div class="month-divider">${y}년 ${parseInt(mo)}월 · ${list.filter(x => (x.date||'').startsWith(ym)).length}개</div>`;
    }
    const isToday = b.date === today;
    const isPast = b.date < today;
    const names = (b.attendees||[]).map(id=>{const m=members.find(x=>x.id===id);return m?m.name:'?'});
    const host = b.hostId ? members.find(x=>x.id===b.hostId) : null;
    const typeBadge = b.type==='번개'?'<span class="badge badge-bungae">번개</span>':'<span class="badge badge-jeongmo">정모</span>';
    const statusBadge = isToday ? '<span class="badge badge-today">오늘</span>' : isPast ? '<span class="badge badge-safe">완료</span>' : `<span class="badge badge-new">예정 · D-${daysUntil(b.date)}</span>`;
    const settledBadge = b.settlement ? '<span class="badge badge-safe"><i class="ti ti-receipt-2" style="font-size:11px"></i> 정산완료</span>' : '';
    return divider + `<div class="bung-card${isToday?' is-today':''}">
      <div class="flex-between mb-1">
        <div class="flex" style="min-width:0;flex-wrap:wrap">${typeBadge}<strong>${esc(b.name)}</strong>${statusBadge}${settledBadge}</div>
        <div class="flex" style="gap:4px;flex-wrap:wrap">
          <button class="btn btn-sm btn-info" onclick="openTemplate('${b.id}')"><i class="ti ti-speakerphone"></i> 공지</button>
          ${(isPast||isToday)?`<button class="btn btn-sm" onclick="openBungRecap('${b.id}')"><i class="ti ti-sparkles"></i> 회고</button>`:''}
          <button class="btn btn-sm" onclick="openSettlement('${b.id}')"><i class="ti ti-calculator"></i> 정산</button>
          <button class="btn btn-sm edit-only" onclick="openEditBung('${b.id}')"><i class="ti ti-edit"></i> 수정</button>
          <button class="btn btn-sm btn-danger edit-only" onclick="deleteBung('${b.id}')"><i class="ti ti-trash"></i></button>
        </div>
      </div>
      <div style="font-size:12px;color:var(--text2);display:flex;gap:12px;flex-wrap:wrap;margin-top:4px">
        <span><i class="ti ti-calendar" style="font-size:13px"></i> ${formatDate(b.date)}${b.time?` ${esc(b.time)}`:''}</span>
        ${b.place?`<span><i class="ti ti-map-pin" style="font-size:13px"></i> ${esc(b.place)}</span>`:''}
        ${host?`<span><i class="ti ti-crown" style="font-size:13px"></i> ${esc(host.name)}</span>`:''}
        <span><i class="ti ti-users" style="font-size:13px"></i> ${names.map(esc).join(', ')||'없음'} (${names.length}명)</span>
      </div>
      ${b.memo?`<div class="memo-text" style="margin-top:6px">📝 ${esc(b.memo)}</div>`:''}
      ${bungActionsHtml(b)}
    </div>`;
  }).join('');
}

function renderGhost() {
  const offset = resolvedGhostOffset();
  const selEl = document.getElementById('ghost-period-select');
  if (selEl) selEl.innerHTML = getGhostCycleOptions().map(o=>`<option value="${o.offset}" ${o.offset===offset?'selected':''}>${o.label}${o.offset===0&&isCurrentCycleDone()?' ✓ 완료':''}</option>`).join('');
  const cd = getGhostCycleDate(offset);
  const isExactlyToday = toDateStr(cd) === todayStr();
  const isCurrentCycle = offset===0;
  const cycleDone = isCurrentCycle && isCurrentCycleDone();
  const twoMonthsAgo = new Date(cd);
  twoMonthsAgo.setMonth(twoMonthsAgo.getMonth()-2);
  const gcEl = document.getElementById('ghost-calc-info');
  if (gcEl) gcEl.textContent = `기산일: ${formatDate(cd)} | 대상: ${formatDate(twoMonthsAgo)} ~ ${formatDate(cd)}`;
  const resetBtn = document.getElementById('reset-btn');
  const doneBtn = document.getElementById('ghost-done-btn');
  const alertEl = document.getElementById('ghost-alert-area');
  if (alertEl) alertEl.innerHTML = offset===-1
    ? `<div class="alert alert-info"><i class="ti ti-clock"></i><div>다음 정리일(${formatDate(cd)})까지 <strong>${daysUntil(toDateStr(cd))}일</strong> 남았습니다. 지금 기록 기준으로 미리 본 목록이에요.${isCurrentCycleDone()?' <span style="opacity:.8">(이번 정리는 완료 ✓)</span>':''}</div></div>`
    : cycleDone
      ? `<div class="alert alert-success"><i class="ti ti-circle-check"></i><div><strong>이번 정리(기산일 ${formatDate(cd)})는 완료됐어요.</strong> 초기화 이후에는 연락 완료로 유예했던 회원도 다시 대상으로 보일 수 있으니 참고용으로만 보세요. 다음 정리 대상은 "다음 정리 예정"에서 확인할 수 있어요.</div></div>`
      : isCurrentCycle
        ? `<div class="alert alert-danger"><i class="ti ti-alert-triangle"></i><div><strong>${isExactlyToday?'오늘이 정리일입니다.':`이번 정리 주기입니다 (기산일 ${formatDate(cd)}).`}</strong> 목록 확인 후 조치를 마치면 초기화를 실행하세요. 초기화하면 이번 정리가 완료로 표시되고, 대시보드·회원 명단이 다음 정리 기준으로 바뀌어요.</div></div>`
        : `<div class="alert alert-info"><i class="ti ti-history"></i>지난 정리 주기(기산일 ${formatDate(cd)})를 조회 중입니다. 참고용입니다.</div>`;
  if (resetBtn) resetBtn.style.display = isCurrentCycle && !cycleDone ? '' : 'none';
  if (doneBtn) doneBtn.style.display = isCurrentCycle && !cycleDone ? '' : 'none';
  const undoBtn = document.getElementById('ghost-undo-btn');
  if (undoBtn) undoBtn.style.display = cycleDone ? '' : 'none';
  const ghostList = members.filter(m=>getMemberStatus(m,cd)==='ghost');
  const warnList = members.filter(m=>getMemberStatus(m,cd)==='contacted');
  const tableEl = document.getElementById('ghost-table-area');
  if (!tableEl) return;
  let html = '';
  if (ghostList.length===0 && warnList.length===0) {
    html = '<div style="font-size:13px;color:var(--text2);padding:1rem 0;text-align:center">유령 판정 대상자가 없습니다. ✓</div>';
  } else {
    if (ghostList.length>0) {
      html += `<div class="section-label">퇴출 대상 (${ghostList.length}명)</div>`;
      html += '<div style="border:0.5px solid var(--danger-border);border-radius:var(--radius-lg);overflow-x:auto;margin-bottom:1rem"><table style="min-width:520px"><thead><tr><th>이름</th><th>가입일</th><th>마지막 참여</th><th>조건1</th><th>조건2</th><th>조건3</th></tr></thead><tbody>';
      ghostList.forEach(m=>{
        const c1=new Date(m.joinDate)<=twoMonthsAgo?'<span style="color:var(--danger)">✗ 2달↑</span>':'<span style="color:var(--success)">✓ 신규</span>';
        const la=m.lastAttend?new Date(m.lastAttend):null;
        const c2=(!la||la<twoMonthsAgo)?'<span style="color:var(--danger)">✗ 미참여</span>':'<span style="color:var(--success)">✓ 참여</span>';
        const c3=m.contacted?'<span style="color:var(--success)">✓ 연락</span>':'<span style="color:var(--danger)">✗ 미연락</span>';
        html+=`<tr class="member-row-ghost"><td><strong>${esc(m.name)}</strong></td><td>${formatDate(m.joinDate)}</td><td>${m.lastAttend?formatDate(m.lastAttend):'없음'}</td><td>${c1}</td><td>${c2}</td><td>${c3}</td></tr>`;
      });
      html += '</tbody></table></div>';
    }
    if (warnList.length>0) {
      html += `<div class="section-label">연락 완료 — 유예 (${warnList.length}명)</div>`;
      html += '<div style="border:0.5px solid var(--warn-border);border-radius:var(--radius-lg);overflow-x:auto"><table style="min-width:320px"><thead><tr><th>이름</th><th>가입일</th><th>마지막 참여</th></tr></thead><tbody>';
      warnList.forEach(m=>{html+=`<tr><td><strong>${esc(m.name)}</strong></td><td>${formatDate(m.joinDate)}</td><td>${m.lastAttend?formatDate(m.lastAttend):'없음'}</td></tr>`;});
      html += '</tbody></table></div>';
    }
  }
  tableEl.innerHTML = html;
}
window.onGhostPeriodChange = function(v) {
  ghostSelectedOffset = parseInt(v, 10);
  renderGhost();
};

// ── 기간 선택 (통계·명예의 전당 공통) ─────────────────────────────
// 값: 'recent'(최근 2개월) | 'all'(전체 기간) | 'y:2026'(연도) | 'm:2026-11'(월)
let statsPeriod = 'recent';
let hallPeriod = null; // null이면 기본값 (이번 달, 이번 달에 아직 벙이 없으면 가장 최근에 벙이 있던 달)
function defaultHallPeriod() {
  const held = heldBungsSorted(), cur = ymKey(TODAY);
  if (!held.length || held.some(b => b.date.startsWith(cur))) return 'm:' + cur;
  return 'm:' + held[held.length-1].date.slice(0,7);
}
const DOW_LABELS = ['일','월','화','수','목','금','토'];

function fmtYm(ym) { const [y, m] = ym.split('-'); return `${y}년 ${+m}월`; }
function parsePeriod(v) {
  if (v === 'all') return { kind:'all', from:'0000-00-00', to:'9999-12-31', label:'전체 기간', short:'역대' };
  if (v === 'recent') return { kind:'recent', from:recentWindowStartStr(), to:todayStr(), label:'최근 2개월', short:'최근 2개월' };
  if (v.startsWith('y:')) { const y = +v.slice(2); return { kind:'year', year:y, from:`${y}-01-01`, to:`${y}-12-31`, label:`${y}년`, short:`${y}년` }; }
  const ym = v.slice(2), [y, mo] = ym.split('-').map(Number);
  return { kind:'month', ym, year:y, month:mo, from:`${ym}-01`, to:`${ym}-31`, label:`${y}년 ${mo}월`, short:`${mo}월` };
}
// 벙이 있었던 달 목록 (최신순, 이번 달은 항상 포함)
function activityMonths() {
  const set = new Set(heldBungsSorted().map(b => b.date.slice(0,7)));
  set.add(ymKey(TODAY));
  return [...set].sort().reverse();
}
function bungsInPeriod(p) { return heldBungsSorted().filter(b => b.date >= p.from && b.date <= p.to); }
// 연·월을 골랐을 때 그 기간이 끝난 뒤 가입한 회원은 순위에서 제외
function membersInPeriod(p) { return (p.kind === 'year' || p.kind === 'month') ? members.filter(m => !m.joinDate || m.joinDate <= p.to) : members; }
function periodMemberStats(p, pb) {
  const total = pb.length;
  return membersInPeriod(p).map(m => {
    const attended = pb.filter(b => (b.attendees||[]).includes(m.id)).length;
    const rate = total ? Math.round(attended / total * 100) : 0;
    return { ...m, attended, rate, grade:getMemberGrade(rate) };
  }).sort((a,b) => b.rate - a.rate || b.attended - a.attended);
}

function periodPickerHtml(target, value, withRecent) {
  const months = activityMonths();
  if (value.startsWith('m:') && !months.includes(value.slice(2))) { months.push(value.slice(2)); months.sort().reverse(); }
  const years = [...new Set(months.map(m => m.slice(0,4)))];
  const opt = (v, label) => `<option value="${v}"${v === value ? ' selected' : ''}>${label}</option>`;
  const p = parsePeriod(value);
  const canStep = p.kind === 'month' || p.kind === 'year';
  return `<div class="period-picker">
    <button class="btn btn-sm" title="이전 ${p.kind==='year'?'해':'달'}" aria-label="이전" ${canStep?'':'disabled'} onclick="stepPeriod('${target}',-1)"><i class="ti ti-chevron-left"></i></button>
    <select aria-label="기간 선택" onchange="setPeriod('${target}',this.value)">
      ${withRecent ? opt('recent','최근 2개월') : ''}${opt('all','전체 기간 (역대)')}
      <optgroup label="연도별">${years.map(y => opt('y:'+y, `${y}년 전체`)).join('')}</optgroup>
      <optgroup label="월별">${months.map(m => opt('m:'+m, fmtYm(m))).join('')}</optgroup>
    </select>
    <button class="btn btn-sm" title="다음 ${p.kind==='year'?'해':'달'}" aria-label="다음" ${canStep?'':'disabled'} onclick="stepPeriod('${target}',1)"><i class="ti ti-chevron-right"></i></button>
  </div>`;
}
window.setPeriod = function(target, v) {
  if (target === 'stats') { statsPeriod = v; renderStats(); }
  else { hallPeriod = v; renderHall(); }
};
window.stepPeriod = function(target, dir) {
  const cur = target === 'stats' ? statsPeriod : (hallPeriod || defaultHallPeriod());
  const p = parsePeriod(cur);
  const months = activityMonths();
  const first = months[months.length-1], last = months[0];
  let next = null;
  if (p.kind === 'month') { const ym = dir > 0 ? nextYm(p.ym) : prevYm(p.ym); if (ym >= first && ym <= last) next = 'm:' + ym; }
  else if (p.kind === 'year') { const y = String(p.year + dir); if (y >= first.slice(0,4) && y <= last.slice(0,4)) next = 'y:' + y; }
  if (next) setPeriod(target, next);
  else toast(dir > 0 ? '가장 최근 기간이에요' : '가장 오래된 기록이에요', 'info');
};
window.goStatsMonth = function(ym) {
  statsPeriod = 'm:' + ym; renderStats();
  document.getElementById('stats-content')?.scrollIntoView({ behavior:'smooth', block:'start' });
};

function avatarHtml(m, size) {
  const fs = Math.round(size * 0.42);
  return m?.photoURL
    ? `<img ${imgSrcAttr(m.photoURL)} style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex-shrink:0">`
    : `<div style="width:${size}px;height:${size}px;border-radius:50%;flex-shrink:0;background:linear-gradient(135deg,var(--warn-bg),var(--info-bg));display:flex;align-items:center;justify-content:center;font-size:${fs}px;font-weight:500">${esc([...(m?.name||'?')][0])}</div>`;
}

// 기간 하이라이트: 최다 인원 벙 / 인기 장소 / 인기 요일 / 벙주 왕
function periodHighlights(pb) {
  const biggest = pb.length ? [...pb].sort((a,b) => (b.attendees||[]).length - (a.attendees||[]).length || b.date.localeCompare(a.date))[0] : null;
  const placeCount = {}, placeName = {};
  pb.forEach(b => { const k = normPlace(b.place); if (k) { placeCount[k] = (placeCount[k]||0) + 1; placeName[k] ||= b.place.trim(); } });
  const pk = Object.keys(placeCount).sort((a,b) => placeCount[b] - placeCount[a])[0];
  const dow = [0,0,0,0,0,0,0];
  pb.forEach(b => dow[parseDateStr(b.date).getDay()]++);
  const topDow = dow.indexOf(Math.max(...dow));
  const hostCount = {};
  pb.forEach(b => { if (b.hostId && members.some(m => m.id === b.hostId)) hostCount[b.hostId] = (hostCount[b.hostId]||0) + 1; });
  const hk = Object.keys(hostCount).sort((a,b) => hostCount[b] - hostCount[a])[0];
  return {
    biggest,
    topPlace: pk ? { name: placeName[pk], count: placeCount[pk] } : null,
    topDow: pb.length ? { label: DOW_LABELS[topDow] + '요일', count: dow[topDow] } : null,
    topHost: hk ? { m: members.find(m => m.id === hk), count: hostCount[hk] } : null,
  };
}

function highlightTile(icon, label, value, sub) {
  return `<div class="hl-tile"><div class="hl-label">${icon} ${label}</div><div class="hl-value">${value}</div>${sub?`<div class="hl-sub">${sub}</div>`:''}</div>`;
}

function renderStats() {
  const el = document.getElementById('stats-content');
  if (!el) return;
  if (members.length === 0) { el.innerHTML = '<div class="empty-state"><i class="ti ti-chart-bar"></i>벙과 회원 데이터가 있어야 통계를 볼 수 있어요.</div>'; return; }
  const p = parsePeriod(statsPeriod);
  const pb = bungsInPeriod(p);
  const head = `<div class="flex-between" style="margin-bottom:12px"><h3 style="margin:0">📊 ${p.label} 활동 통계</h3>${periodPickerHtml('stats', statsPeriod, true)}</div>`;
  if (pb.length === 0) {
    el.innerHTML = head + `<div class="empty-state"><i class="ti ti-chart-bar"></i>${p.label}에는 진행된 벙이 없어요.<br><span style="font-size:12px">위에서 다른 달이나 연도를 골라보세요.</span></div>`;
    return;
  }
  const stats = periodMemberStats(p, pb);
  const top3 = stats.filter(s => s.attended > 0).slice(0,3);
  const medals = ['🥇','🥈','🥉'];
  const gradeCount = { 우수:stats.filter(s=>s.rate>=60).length, 활동:stats.filter(s=>s.rate>=20&&s.rate<60).length, 일반:stats.filter(s=>s.rate<20).length };
  const jeongmo = pb.filter(b => b.type !== '번개').length;
  const totalAttend = pb.reduce((s,b) => s + (b.attendees||[]).length, 0);
  const active = stats.filter(s => s.attended > 0).length;
  const newcomers = members.filter(m => m.joinDate && m.joinDate >= p.from && m.joinDate <= p.to).length;
  const hl = periodHighlights(pb);
  const rangeText = p.kind === 'all' ? '처음부터 지금까지' : `${formatDate(p.from)} ~ ${formatDate(p.to > todayStr() ? todayStr() : p.to)}`;
  // 연도를 고르면 월별 막대 (누르면 그 달 통계로 이동)
  let monthChart = '';
  if (p.kind === 'year') {
    const counts = Array.from({ length:12 }, (_, i) => pb.filter(b => +b.date.slice(5,7) === i+1).length);
    const max = Math.max(...counts, 1);
    monthChart = `<div style="margin-bottom:1.5rem"><h3>📅 ${p.year}년 월별 벙</h3>
      <div class="month-chart">${counts.map((c,i) => `<button class="month-bar" onclick="goStatsMonth('${p.year}-${String(i+1).padStart(2,'0')}')" title="${i+1}월 ${c}회 — 눌러서 자세히">
        <span class="month-bar-num">${c||''}</span><span class="month-bar-fill" style="height:${Math.round(c/max*70)}px"></span><span class="month-bar-label">${i+1}월</span></button>`).join('')}</div></div>`;
  }
  el.innerHTML = `${head}
  <div class="alert alert-info" style="margin-bottom:1.25rem"><i class="ti ti-info-circle"></i><div>${rangeText} 활동성 통계예요. ${p.kind==='recent'?'유령 판정 대상은 <strong>유령 정리</strong> 탭에서 확인하세요.':'<strong>◀ ▶</strong> 버튼으로 이전·다음 기간을 넘겨볼 수 있어요.'}</div></div>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:10px;margin-bottom:1rem">
    <div class="metric"><div class="metric-label">벙</div><div class="metric-value">${pb.length}회</div><div class="metric-label" style="margin:2px 0 0">정모 ${jeongmo} · 번개 ${pb.length-jeongmo}</div></div>
    <div class="metric"><div class="metric-label">평균 참석</div><div class="metric-value">${Math.round(totalAttend/pb.length*10)/10}명</div><div class="metric-label" style="margin:2px 0 0">연인원 ${totalAttend}명</div></div>
    <div class="metric"><div class="metric-label">참여한 회원</div><div class="metric-value">${active}명</div><div class="metric-label" style="margin:2px 0 0">새 회원 ${newcomers}명</div></div>
    <div class="metric"><div class="metric-label">⭐ 우수</div><div class="metric-value" style="color:var(--success)">${gradeCount.우수}명</div></div>
    <div class="metric"><div class="metric-label">✅ 활동</div><div class="metric-value" style="color:var(--info)">${gradeCount.활동}명</div></div>
    <div class="metric"><div class="metric-label">👤 일반</div><div class="metric-value" style="color:var(--text2)">${gradeCount.일반}명</div></div>
  </div>
  <div class="hl-grid" style="margin-bottom:1.5rem">
    ${hl.biggest ? highlightTile('🎉','최다 인원 벙', `${(hl.biggest.attendees||[]).length}명`, `${formatDate(hl.biggest.date)} ${esc(hl.biggest.name||'')}`) : ''}
    ${hl.topPlace ? highlightTile('📍','가장 많이 간 장소', esc(hl.topPlace.name), `${hl.topPlace.count}회`) : ''}
    ${hl.topDow ? highlightTile('📆','벙이 가장 많은 요일', hl.topDow.label, `${hl.topDow.count}회`) : ''}
    ${hl.topHost ? highlightTile('👑','벙주 왕', esc(hl.topHost.m.name), `${hl.topHost.count}회 벙주`) : ''}
  </div>
  ${monthChart}
  <div style="margin-bottom:1.5rem"><h3>🔥 ${p.label} 참여율 TOP 3</h3>
    <div style="display:flex;flex-direction:column;gap:8px">
      ${top3.length===0?'<div style="font-size:13px;color:var(--text2)">참여 기록이 없습니다.</div>':top3.map((s,i)=>`<div style="display:flex;align-items:center;gap:12px;background:var(--bg2);border-radius:var(--radius-lg);padding:10px 16px">
        <span style="font-size:20px">${medals[i]}</span>
        <div style="flex:1;min-width:0"><div style="font-weight:500">${esc(s.name)} <span style="font-size:11px;padding:2px 8px;border-radius:var(--radius);background:${s.grade.bg};color:${s.grade.color};font-weight:500">${s.grade.label}</span></div>
        <div style="font-size:12px;color:var(--text2);margin-top:2px">${s.attended}회 / ${pb.length}회</div></div>
        <div style="font-size:20px;font-weight:500;color:${s.grade.color}">${s.rate}%</div>
      </div>`).join('')}
    </div>
  </div>
  <div><h3>전체 회원 참여율 (${p.label})</h3>
    <div style="border:0.5px solid var(--border);border-radius:var(--radius-lg);overflow-x:auto">
      <table style="min-width:480px"><thead><tr><th>순위</th><th>이름</th><th>등급</th><th>참석</th><th>참여율</th><th>그래프</th></tr></thead><tbody>
      ${stats.map((s,i)=>`<tr><td style="color:var(--text2)">${i+1}</td><td><strong>${esc(s.name)}</strong></td>
        <td><span style="font-size:11px;padding:2px 8px;border-radius:var(--radius);background:${s.grade.bg};color:${s.grade.color};font-weight:500">${s.grade.label}</span></td>
        <td>${s.attended}회</td><td style="font-weight:500;color:${s.grade.color}">${s.rate}%</td>
        <td style="min-width:80px"><div style="background:var(--bg3);border-radius:4px;height:8px;overflow:hidden"><div class="bar-fill" style="width:${s.rate}%;background:${s.grade.color};height:100%;border-radius:4px;animation-delay:${Math.min(i,12)*30}ms"></div></div></td>
      </tr>`).join('')}
      </tbody></table>
    </div>
    <div style="font-size:12px;color:var(--text2);margin-top:8px">등급 기준: ⭐ 우수 60% 이상 | ✅ 활동 20~59% | 👤 일반 20% 미만 (선택한 기간의 벙 기준${p.kind==='year'||p.kind==='month'?', 기간이 끝난 뒤 가입한 회원은 제외':''})</div>
  </div>`;
}

// ── 명예의 전당 ───────────────────────────────────────────────────
function kingCardHtml(title, m, sub, emoji) {
  return `<div class="hall-card" style="margin-bottom:0"><h3>${title}</h3>
    ${m ? `<div style="display:flex;align-items:center;gap:14px;padding:6px 0">
      ${avatarHtml(m, 52)}
      <div style="min-width:0"><div style="font-size:18px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(m.name)}</div><div style="font-size:13px;color:var(--text2);margin-top:3px">${sub}</div></div>
      <div style="margin-left:auto;font-size:34px">${emoji}</div></div>`
      : '<div style="font-size:13px;color:var(--text2);padding:8px 0">기록 없음</div>'}
  </div>`;
}

function renderHall() {
  const el = document.getElementById('hall-content');
  if (!el) return;
  const pv = hallPeriod || defaultHallPeriod();
  const p = parsePeriod(pv);
  const pb = bungsInPeriod(p);
  const stats = periodMemberStats(p, pb);
  const medals = ['🥇','🥈','🥉'];
  const short = p.kind === 'month' ? `${p.month}월` : p.kind === 'year' ? `${p.year}년` : '역대';
  // 앞뒤 7일 이내 가입 기념일 (연말·연초에 걸쳐도 잡히도록 작년/올해/내년 기념일 중 가장 가까운 날 기준)
  const today0 = parseDateStr(todayStr());
  const anniversaries = members.map(m=>{
    if (!m.joinDate) return null;
    const join = parseDateStr(m.joinDate);
    const near = [-1,0,1].map(dy => new Date(today0.getFullYear()+dy, join.getMonth(), join.getDate()))
      .sort((a,b) => Math.abs(a-today0) - Math.abs(b-today0))[0];
    const years = near.getFullYear() - join.getFullYear();
    if (years < 1 || Math.abs(Math.round((near-today0)/86400000)) > 7) return null;
    return {...m, years};
  }).filter(Boolean);
  const hostRanking = members.map(m => {
    const hosted = pb.filter(b => b.hostId === m.id);
    return { ...m, hosted:hosted.length, jeongmoHosted:hosted.filter(b => b.type === '정모').length };
  }).filter(m => m.hosted > 0).sort((a,b) => b.hosted - a.hosted).slice(0,5);
  const attendKing = [...stats].sort((a,b) => b.attended - a.attended)[0];
  const top3 = stats.filter(s => s.attended > 0).slice(0,3);
  const streakRanking = membersInPeriod(p).map(m => {
    let max = 0, cur = 0;
    pb.forEach(b => { if ((b.attendees||[]).includes(m.id)) { cur++; if (cur > max) max = cur; } else cur = 0; });
    return { ...m, maxStreak:max };
  }).filter(m => m.maxStreak > 1).sort((a,b) => b.maxStreak - a.maxStreak).slice(0,5);
  // 월별 MVP (연도 → 그 해 12달, 전체 → 모든 달)
  const monthMVPs = [];
  if (p.kind !== 'month') {
    const yms = [...new Set(pb.map(b => b.date.slice(0,7)))].sort().reverse();
    yms.forEach(ym => {
      const mb = pb.filter(b => b.date.startsWith(ym));
      const ac = {};
      mb.forEach(b => (b.attendees||[]).forEach(id => { ac[id] = (ac[id]||0) + 1; }));
      const topId = Object.keys(ac).filter(id => members.some(m => m.id === id)).sort((a,b) => ac[b] - ac[a])[0];
      const mvp = topId ? members.find(x => x.id === topId) : null;
      if (mvp) monthMVPs.push({ ym, mvp, count:ac[topId], total:mb.length });
    });
  }
  el.innerHTML = `
  ${renderYearAwardsBanner()}
  ${anniversaries.length>0?`<div class="hall-card"><h3>🎂 이번 주 가입 기념일</h3>
    ${anniversaries.map(m=>`<div style="display:flex;align-items:center;gap:12px;padding:8px 0;border-bottom:0.5px solid var(--border)">
      <span style="font-size:24px">🎉</span><div><strong>${esc(m.name)}</strong><span class="anniversary-badge">${m.years}주년</span>
      <div style="font-size:12px;color:var(--text2)">가입일: ${formatDate(m.joinDate)}</div></div></div>`).join('')}
  </div>`:''}
  <div class="flex-between" style="margin:1.25rem 0 12px"><h3 style="margin:0">📜 ${p.kind==='all'?'역대 기록':p.label+' 기록'}</h3>${periodPickerHtml('hall', pv, false)}</div>
  ${pb.length === 0 ? `<div class="hall-card"><div class="empty-state" style="padding:1.5rem"><i class="ti ti-trophy"></i>${p.label}에는 진행된 벙이 없어요.<br><span style="font-size:12px">◀ ▶ 버튼이나 목록에서 다른 기간을 골라보세요.</span></div></div>` : `
  <div class="hall-2col">
    ${kingCardHtml(`👑 ${short} 벙주 왕`, hostRanking[0], hostRanking[0]?`${hostRanking[0].hosted}회 벙주`:'', '👑')}
    ${kingCardHtml(`🎯 ${short} 참석왕`, attendKing?.attended ? attendKing : null, attendKing?`${attendKing.attended}회 참석 / ${pb.length}회`:'', '🎤')}
  </div>
  <div class="hall-card"><h3>🏆 ${p.kind==='all'?'역대':p.label} 참여율 TOP 3</h3>
    ${top3.length===0?'<div style="font-size:13px;color:var(--text2)">참여 기록이 없습니다.</div>':
    `<div style="display:flex;flex-direction:column;gap:10px">${top3.map((s,i)=>`
      <div style="display:flex;align-items:center;gap:14px;background:var(--bg3);border-radius:var(--radius-lg);padding:12px 14px">
        <div style="font-size:28px">${medals[i]}</div>
        <div style="flex:1;min-width:0"><div style="font-weight:500">${esc(s.name)} <span style="font-size:11px;padding:2px 8px;border-radius:var(--radius);background:${s.grade.bg};color:${s.grade.color};font-weight:500">${s.grade.label}</span></div>
        <div style="font-size:12px;color:var(--text2);margin-top:2px">${s.attended}회 / ${pb.length}회</div>
        <div style="background:var(--bg);border-radius:4px;height:5px;overflow:hidden;margin-top:6px"><div class="bar-fill" style="width:${s.rate}%;background:${s.grade.color};height:100%;border-radius:4px;animation-delay:${i*80}ms"></div></div></div>
        <div style="font-size:22px;font-weight:500;color:${s.grade.color}">${s.rate}%</div>
      </div>`).join('')}</div>`}
  </div>
  ${streakRanking.length>0?`<div class="hall-card"><h3>🔥 연속 참석 스트릭 랭킹 (${short})</h3>
    <div style="border:0.5px solid var(--border);border-radius:var(--radius-lg);overflow-x:auto">
      <table style="min-width:380px"><thead><tr><th>순위</th><th>이름</th><th>최장 연속</th><th>그래프</th></tr></thead><tbody>
      ${streakRanking.map((m,i)=>`<tr><td style="color:var(--text2)">${i+1}</td><td><strong>${esc(m.name)}</strong></td>
        <td style="color:var(--warn);font-weight:500">${m.maxStreak}회</td>
        <td style="min-width:80px"><div style="background:var(--bg3);border-radius:4px;height:7px;overflow:hidden"><div class="bar-fill" style="width:${Math.round(m.maxStreak/streakRanking[0].maxStreak*100)}%;background:var(--warn);height:100%;border-radius:4px;animation-delay:${i*60}ms"></div></div></td>
      </tr>`).join('')}
      </tbody></table></div></div>`:''}
  ${hostRanking.length>0?`<div class="hall-card"><h3>🎙️ 벙주 랭킹 (${short})</h3>
    <div style="border:0.5px solid var(--border);border-radius:var(--radius-lg);overflow-x:auto">
      <table style="min-width:340px"><thead><tr><th>순위</th><th>이름</th><th>전체</th><th>정모</th></tr></thead><tbody>
      ${hostRanking.map((m,i)=>`<tr><td>${i===0?'👑':i===1?'🥈':i===2?'🥉':i+1}</td><td><strong>${esc(m.name)}</strong></td>
        <td style="font-weight:500">${m.hosted}회</td><td style="color:var(--info)">${m.jeongmoHosted}회</td></tr>`).join('')}
      </tbody></table></div></div>`:''}
  ${monthMVPs.length>0?`<div class="hall-card"><h3>📅 월별 MVP${p.kind==='year'?` (${p.year}년)`:''}</h3>
    <div style="display:flex;flex-direction:column;gap:2px;${monthMVPs.length>12?'max-height:420px;overflow-y:auto':''}">${monthMVPs.map(x=>`
      <button class="mvp-row" onclick="setPeriod('hall','m:${x.ym}')" title="${fmtYm(x.ym)} 기록 보기">
        <span style="font-size:12px;color:var(--text2);min-width:84px;text-align:left">${fmtYm(x.ym)}</span>
        <span style="flex:1;text-align:left;font-weight:500">${esc(x.mvp.name)}</span>
        <span style="font-size:12px;color:var(--text2)">${x.count}/${x.total}회 <i class="ti ti-chevron-right" style="font-size:12px;vertical-align:-1px"></i></span>
      </button>`).join('')}</div></div>`:''}
  `}
  ${renderSeasonAwardsCard(p)}
  ${renderAchievementHall()}`;
}

// ── 이달의 칭호 (선택한 기간 기준) ──
function renderSeasonAwardsCard(p) {
  const thisYm = ymKey(TODAY);
  const records = seasonAwards.filter(s => s && typeof s.ym === 'string' && s.awards).sort((a,b) => b.ym.localeCompare(a.ym));
  const rowHtml = (def, a) => `<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:0.5px solid var(--border)">
      <span style="font-size:20px">${def.icon}</span>
      <div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:500">${def.label}</div><div style="font-size:11px;color:var(--text2)">${def.desc}</div></div>
      <div style="font-size:13px;font-weight:500;color:${a?'var(--warn)':'var(--text2)'}">${a?esc(a.name):'아직 없음'}</div>
    </div>`;
  if (p.kind === 'month') {
    if (p.ym > thisYm) return '';
    const rec = records.find(r => r.ym === p.ym);
    const awards = rec ? rec.awards : calcSeasonAwardsForMonth(p.ym);
    const note = p.ym === thisYm ? `${p.ym} 진행 중 — 월말에 확정되어 영구 기록됩니다`
      : rec ? `${fmtYm(p.ym)} 확정 기록` : `${fmtYm(p.ym)}은 확정 기록이 없어서 지금 데이터로 계산한 결과예요`;
    return `<div class="hall-card"><h3>🏆 ${p.month}월의 칭호 (시즌 업적)</h3>
      <div style="font-size:11px;color:var(--text2);margin-bottom:10px">${note}</div>
      ${SEASON_AWARD_DEFS.map(def => rowHtml(def, awards[def.id])).join('')}</div>`;
  }
  const inRange = records.filter(r => p.kind === 'all' || r.ym.startsWith(p.year + '-') || (p.kind === 'recent'));
  const live = (p.kind === 'all' || p.year === TODAY.getFullYear()) && !inRange.some(r => r.ym === thisYm)
    ? [{ ym:thisYm, awards:getCurrentSeasonAwards(), live:true }] : [];
  const list = [...live, ...inRange];
  if (!list.some(r => Object.keys(r.awards).length)) return '';
  // 칭호 최다 수상자
  const tally = {};
  list.filter(r => !r.live).forEach(r => Object.values(r.awards).forEach(a => { if (a?.name && a.name !== '익명') { const k = a.uid || a.name; (tally[k] ||= { name:a.name, count:0 }).count++; } }));
  const topCollectors = Object.values(tally).sort((a,b) => b.count - a.count).slice(0,3);
  return `<div class="hall-card"><h3>🏆 이달의 칭호 기록 (${p.kind==='all'?'전체':p.year+'년'})</h3>
    ${topCollectors.length?`<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">${topCollectors.map((t,i)=>`<span class="achievement-badge unlocked">${['🥇','🥈','🥉'][i]} ${esc(t.name)} · 칭호 ${t.count}개</span>`).join('')}</div>`:''}
    <div style="display:flex;flex-direction:column;gap:10px">
      ${list.map(rec => {
        const items = SEASON_AWARD_DEFS.filter(def => rec.awards[def.id]).map(def => {
          const a = rec.awards[def.id];
          return `<span title="${def.label} · ${esc(a.name)}" style="font-size:13px;background:var(--bg);border:0.5px solid var(--border);border-radius:20px;padding:3px 9px">${def.icon} ${esc(a.name)}</span>`;
        }).join('');
        if (!items) return '';
        return `<div>
          <div style="font-size:11px;color:var(--text2);margin-bottom:4px">${fmtYm(rec.ym)}${rec.live?' · 진행 중':''}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px">${items}</div>
        </div>`;
      }).join('')}
    </div></div>`;
}

// ── 업적 랭킹 + 업적 도감 ──
function renderAchievementHall() {
  if (members.length === 0) return `<div class="hall-card"><h3>🏅 업적</h3><div style="font-size:13px;color:var(--text2)">회원 데이터가 없습니다.</div></div>`;
  const holders = getAchievementHolders();
  const total = members.length;
  const rarityOrder = id => holders[id].length;
  const ranking = members.map(m => ({ m, list:getAchievements(m).filter(a => a.unlocked).sort((a,b) => rarityOrder(a.id) - rarityOrder(b.id)) }))
    .filter(x => x.list.length).sort((a,b) => b.list.length - a.list.length);
  const rankRow = (x, i) => `<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:0.5px solid var(--border)">
      <div style="width:22px;text-align:center;font-size:${i<3?16:12}px;color:var(--text2)">${i<3?['🥇','🥈','🥉'][i]:i+1}</div>
      ${avatarHtml(x.m, 30)}
      <div style="flex:1;min-width:0">
        <div style="display:flex;justify-content:space-between;gap:8px"><span style="font-size:13px;font-weight:500">${esc(x.m.name)}</span><span style="font-size:11px;color:var(--text2)">${x.list.length}/${ACHV_DEFS.length}</span></div>
        <div style="background:var(--bg3);border-radius:4px;height:5px;overflow:hidden;margin:4px 0"><div class="bar-fill" style="width:${Math.round(x.list.length/ACHV_DEFS.length*100)}%;background:var(--warn);height:100%;border-radius:4px"></div></div>
        <div style="display:flex;gap:3px;flex-wrap:wrap">${x.list.slice(0,14).map(a=>`<span title="${esc(a.label)}" style="font-size:15px">${a.icon}</span>`).join('')}${x.list.length>14?`<span style="font-size:11px;color:var(--text2);align-self:center">+${x.list.length-14}</span>`:''}</div>
      </div></div>`;
  const dex = ACHV_CATEGORIES.map(cat => {
    const defs = ACHV_DEFS.filter(d => (d.hidden ? 'hidden' : d.cat) === cat.id);
    if (!defs.length) return '';
    return `<div style="font-size:12px;font-weight:500;color:var(--text2);margin:14px 0 8px">${cat.label}</div>
      <div class="dex-grid">${defs.map(d => {
        const hs = holders[d.id];
        const secret = d.hidden && hs.length === 0;
        const r = achvRarity(hs.length, total);
        return `<details class="dex-item${hs.length?' got':''}">
          <summary><span class="dex-icon">${secret?'❓':d.icon}</span>
            <span style="flex:1;min-width:0"><span class="dex-name">${secret?'???':esc(d.label)}</span><span class="dex-desc">${secret?'아직 아무도 발견하지 못한 히든 업적':esc(d.desc)}</span></span>
            <span class="dex-rarity" style="color:${r.color}">${r.label}<br><span style="color:var(--text2);font-weight:400">${hs.length}명</span></span></summary>
          <div class="dex-holders">${hs.length?hs.map(m=>esc(m.name)).join(', '):'아직 달성한 회원이 없어요'}</div>
        </details>`;
      }).join('')}</div>`;
  }).join('');
  return `<div class="hall-card"><h3>🏅 업적 랭킹</h3>
    <div style="font-size:11px;color:var(--text2);margin-bottom:6px">전체 기간 기준 · 아이콘은 희귀한 업적부터 표시</div>
    ${ranking.length===0?'<div style="font-size:13px;color:var(--text2)">아직 업적을 달성한 회원이 없어요.</div>':
      ranking.slice(0,10).map(rankRow).join('') +
      (ranking.length>10?`<details style="margin-top:6px"><summary style="cursor:pointer;font-size:12px;color:var(--text2);padding:6px 0">나머지 ${ranking.length-10}명 보기</summary>${ranking.slice(10).map((x,i)=>rankRow(x,i+10)).join('')}</details>`:'')}
  </div>
  <div class="hall-card"><details><summary style="cursor:pointer;list-style:none"><h3 style="margin:0;display:inline">📖 업적 도감</h3> <span style="font-size:12px;color:var(--text2)">${ACHV_DEFS.length}종 · 눌러서 펼치기</span></summary>
    <div style="font-size:11px;color:var(--text2);margin-top:8px">각 업적을 누르면 달성한 회원을 볼 수 있어요. 희귀도는 전체 회원 중 달성한 비율로 정해져요 (전설 ≤5% · 영웅 ≤15% · 희귀 ≤35%).</div>
    ${dex}
  </details></div>`;
}

// ── KIKU 어워즈 (연말 시상식) ─────────────────────────────────────
// 1년치 벙·게시판 데이터로 "올해의 ~" 상을 자동으로 뽑고, 회원 투표로 인기상을 뽑아
// 전체 화면 시상식 모드(두구두구 → 발표 → 꽃가루)로 보여준다.
let awardsYear = null;
function defaultAwardsYear() { return TODAY.getMonth() === 0 ? TODAY.getFullYear() - 1 : TODAY.getFullYear(); }
function awardYears() {
  const ys = new Set(heldBungsSorted().map(b => +b.date.slice(0,4)));
  ys.add(defaultAwardsYear());
  return [...ys].sort((a,b) => b - a);
}
window.setAwardsYear = function(y) { awardsYear = +y; renderHall(); };

// 동점이면 공동 수상. entries: [{who:{name,m|ms}, value, tie}] (투표 인기상에서 사용)
function pickAward(entries, min = 1) {
  const list = rankEntries(entries, min);
  if (!list.length) return null;
  const winners = list.filter(e => sameRank(e, list[0]));
  return { winners, runners: list.filter(e => !winners.includes(e)).slice(0, 2) };
}
function rankEntries(entries, min = 1) { return entries.filter(e => e && e.value >= min).sort((a,b) => b.value - a.value || (b.tie||0) - (a.tie||0)); }
function sameRank(a, b) { return a.value === b.value && (a.tie||0) === (b.tie||0); }

// "상 골고루 나누기": 한 사람이 상을 휩쓸지 않도록 대상을 뺀 상은 한 사람당 최대 2개까지만 (기기별 설정)
const AWARD_SPREAD_LIMIT = 2;
function awardSpreadOn() { try { return localStorage.getItem('kiku-awards-spread') !== '0'; } catch (e) { return true; } }
window.setAwardSpread = function(on) { try { localStorage.setItem('kiku-awards-spread', on ? '1' : '0'); } catch (e) {} renderHall(); };
// 상을 정하는 순서 (중요한 상부터 먼저 주인을 정함). 화면에 발표하는 순서와는 별개.
const AWARD_PRIORITY = ['grand','host','streak','steady','rookie','insider','talker','jeongmo','bungae','weekday','weekend','growth','comeback','explorer','titles','hunter','dj','photo','owl','buzz','chemi'];

function calcYearAwards(year, spread = awardSpreadOn()) {
  const y = String(year);
  const held = heldBungsSorted();
  const yb = held.filter(b => b.date.startsWith(y + '-'));
  const byId = new Map(members.map(m => [m.id, m]));
  const who = m => ({ name: m.name, m });
  const S = new Map();
  const st = id => { if (!S.has(id)) S.set(id, { id, attend:0, host:0, jeongmo:0, bungae:0, weekend:0, weekday:0, months:new Set(), places:new Set(), co:new Set(), h1:0, h2:0, streak:0 }); return S.get(id); };
  const pairs = new Map();
  yb.forEach(b => {
    const att = [...new Set(b.attendees||[])].filter(id => byId.has(id));
    const dow = parseDateStr(b.date).getDay(), mo = +b.date.slice(5,7), pk = normPlace(b.place);
    att.forEach(id => {
      const s = st(id);
      s.attend++;
      if (b.type === '번개') s.bungae++; else s.jeongmo++;
      if (dow === 0 || dow === 6) s.weekend++; else s.weekday++;
      s.months.add(b.date.slice(0,7));
      if (pk) s.places.add(pk);
      if (mo <= 6) s.h1++; else s.h2++;
      att.forEach(o => { if (o !== id) s.co.add(o); });
    });
    for (let i = 0; i < att.length; i++) for (let j = i + 1; j < att.length; j++) {
      const k = [att[i], att[j]].sort().join('|');
      pairs.set(k, (pairs.get(k)||0) + 1);
    }
    if (b.hostId && byId.has(b.hostId)) st(b.hostId).host++;
  });
  members.forEach(m => {
    let cur = 0, max = 0;
    yb.forEach(b => { if ((b.attendees||[]).includes(m.id)) { cur++; if (cur > max) max = cur; } else cur = 0; });
    if (max) st(m.id).streak = max;
  });
  // 동점이면 기본적으로 그 해 참석 횟수가 많은 사람이 앞섬
  const fromStats = (fn, tieFn = s => s.attend) => [...S.values()].map(s => ({ who: who(byId.get(s.id)), value: fn(s), tie: tieFn(s) }));
  const yearAttend = id => S.get(id)?.attend || 0;
  // 게시판 (익명 글은 작성자를 드러내지 않도록 제외)
  const yp = posts.filter(p => !p.anonymous && p.authorUid && postDate(p)?.getFullYear() === +y);
  const P = new Map();
  yp.forEach(p => {
    if (!P.has(p.authorUid)) P.set(p.authorUid, { uid:p.authorUid, name:p.authorName, posts:0, songs:0, photos:0, comments:0, night:0 });
    const s = P.get(p.authorUid);
    s.posts++; s.comments += p.commentCount || 0; s.photos += (p.images||[]).length;
    if (p.type === 'song' && p.songName) s.songs++;
    if (postDate(p).getHours() < 5) s.night++;
  });
  const uidWho = (uid, fallback) => { const m = members.find(x => x.linkedUid === uid); return m ? who(m) : { name: resolveAuthorName(uid, fallback), m:null }; };
  const fromPosts = fn => [...P.values()].map(s => { const w = uidWho(s.uid, s.name); return { who:w, value:fn(s), tie: s.posts * 1000 + (w.m ? yearAttend(w.m.id) : 0) }; });

  const out = [];
  const add = (id, icon, title, desc, unit, entries, min = 1, extra) => {
    const ranked = rankEntries(entries, min);
    if (ranked.length) out.push({ id, icon, title, desc, unit, ranked, ...(extra||{}) });
  };

  add('rookie','🌱','올해의 신인상',`${y}년에 새로 들어온 식구 중 가장 많이 함께한 회원`, v=>`${v}회 참석`,
    members.filter(m => (m.joinDate||'').startsWith(y + '-') && S.has(m.id)).map(m => ({ who:who(m), value:S.get(m.id).attend, tie:S.get(m.id).months.size })));
  add('dj','🎧','올해의 DJ','노래 추천 게시판에 가장 많은 곡을 올린 회원', v=>`${v}곡 추천`, fromPosts(s => s.songs));
  add('photo','📸','올해의 사진작가','게시판에 사진을 가장 많이 올린 회원', v=>`사진 ${v}장`, fromPosts(s => s.photos));
  add('owl','🦉','올해의 올빼미','밤 12시 ~ 새벽 5시에 글을 가장 많이 쓴 회원', v=>`새벽 글 ${v}개`, fromPosts(s => s.night));
  const topPost = [...yp].sort((a,b) => (b.commentCount||0) - (a.commentCount||0))[0];
  if (topPost && (topPost.commentCount||0) >= 3) {
    add('buzz','🗣️','올해의 떡밥 제조기','댓글이 가장 많이 달린 글의 주인공', v=>`댓글 ${v}개`,
      [{ who:uidWho(topPost.authorUid, topPost.authorName), value:topPost.commentCount }], 1,
      { note:`"${(topPost.title || topPost.songName || '').slice(0,30)}"` });
  }
  add('weekend','🌈','올해의 주말 전사','주말(토·일) 벙에 가장 많이 나온 회원', v=>`주말 벙 ${v}회`, fromStats(s => s.weekend));
  add('weekday','💼','올해의 퇴근 후 노래방상','평일 벙에 가장 많이 나온 회원', v=>`평일 벙 ${v}회`, fromStats(s => s.weekday));
  add('bungae','⚡','올해의 번개맨','번개에 가장 많이 참석한 회원', v=>`번개 ${v}회`, fromStats(s => s.bungae));
  add('jeongmo','🏛️','올해의 정모 지킴이','정모에 가장 많이 참석한 회원', v=>`정모 ${v}회`, fromStats(s => s.jeongmo));
  add('explorer','🗺️','올해의 탐험가','가장 다양한 장소에서 벙을 즐긴 회원', v=>`${v}곳 방문`, fromStats(s => s.places.size), 3);
  // 컴백상: 그 해에 돌아온 날 기준으로 직전 참석과의 공백이 가장 길었던 회원 (60일 이상)
  add('comeback','🧭','올해의 컴백상','오랜 공백을 깨고 돌아온 반가운 얼굴', v=>`${v}일 만의 귀환`, members.map(m => {
    const ds = held.filter(b => (b.attendees||[]).includes(m.id)).map(b => b.date);
    let best = 0;
    for (let i = 1; i < ds.length; i++) if (ds[i].startsWith(y + '-')) best = Math.max(best, daysBetween(parseDateStr(ds[i-1]), parseDateStr(ds[i])));
    return { who:who(m), value:best, tie:yearAttend(m.id) };
  }), 60);
  if (yb.some(b => +b.date.slice(5,7) > 6)) {
    add('growth','📈','올해의 성장상','상반기보다 하반기에 훨씬 자주 나온 회원', v=>`하반기 +${v}회`, fromStats(s => s.h2 - s.h1), 2);
  }
  add('insider','🤝','올해의 인싸상','벙에서 가장 많은 회원을 만난 사람', v=>`${v}명과 함께`, fromStats(s => s.co.size));
  add('chemi','👯','올해의 케미상','가장 자주 함께 벙에 나온 환상의 짝꿍', v=>`${v}번 함께`, [...pairs.entries()].map(([k, v]) => {
    const [a, b] = k.split('|').map(id => byId.get(id));
    return { who:{ name:`${a.name} & ${b.name}`, ms:[a, b] }, value:v, tie:-(yearAttend(a.id) + yearAttend(b.id)) };
  }), 3);
  add('talker','💬','올해의 소통왕','글을 많이 쓰고 댓글도 많이 받은 회원', v=>`글+받은 댓글 ${v}`, fromPosts(s => s.posts + s.comments), 2);
  const titleTally = new Map();
  seasonAwards.filter(r => typeof r?.ym === 'string' && r.ym.startsWith(y + '-') && r.awards).forEach(r => Object.values(r.awards).forEach(a => {
    if (!a?.name || a.name === '익명') return;
    const m = (a.uid && members.find(x => x.linkedUid === a.uid)) || members.find(x => x.name === a.name);
    const k = m ? m.id : a.name;
    if (!titleTally.has(k)) titleTally.set(k, { who: m ? who(m) : { name:a.name, m:null }, value:0, tie: m ? yearAttend(m.id) : 0 });
    titleTally.get(k).value++;
  }));
  add('titles','🎖️','올해의 칭호 수집가','"이달의 칭호"를 가장 많이 받은 회원', v=>`칭호 ${v}개`, [...titleTally.values()], 2);
  add('hunter','🏅','업적 사냥꾼','업적을 가장 많이 모은 회원 (전체 기간)', v=>`업적 ${v}개`,
    members.map(m => ({ who:who(m), value:getAchievements(m).filter(a => a.unlocked).length, tie:memberActivity(m).attended.length })));
  add('steady','📅','올해의 꾸준상','가장 많은 달에 빠짐없이 얼굴을 비춘 회원', v=>`${v}개월 출석`, fromStats(s => s.months.size), 2);
  add('streak','🔥','올해의 불꽃상','가장 길게 연속으로 참석한 회원', v=>`${v}연속 참석`, fromStats(s => s.streak), 2);
  add('host','👑','올해의 벙주상','가장 많은 벙을 열어준 고마운 벙주', v=>`벙주 ${v}회`, fromStats(s => s.host));
  add('grand','🏆','올해의 대상','올 한 해 가장 많이 KIKU와 함께한 회원', v=>`${v}회 참석`, fromStats(s => s.attend, s => s.months.size), 1, { grand:true });

  // 수상자 정하기 (중요한 상부터). 골고루 나누기가 켜져 있으면 이미 2개 받은 사람은 다음 순위에게 양보
  const wins = new Map();
  const keyOf = e => e.who.ms ? null : e.who.m ? e.who.m.id : 'n:' + e.who.name;
  const order = [...out].sort((a,b) => (AWARD_PRIORITY.indexOf(a.id) + 1 || 99) - (AWARD_PRIORITY.indexOf(b.id) + 1 || 99));
  order.forEach(a => {
    const r = a.ranked, skipped = [];
    let i = 0, winners = [];
    while (i < r.length) {
      let j = i;
      while (j < r.length && sameRank(r[j], r[i])) j++;
      const group = r.slice(i, j);
      const ok = (!spread || a.grand) ? group : group.filter(e => { const k = keyOf(e); return !k || (wins.get(k)||0) < AWARD_SPREAD_LIMIT; });
      skipped.push(...group.filter(e => !ok.includes(e)));
      i = j;
      if (ok.length) { winners = ok; break; }
    }
    a.winners = winners;
    a.runners = r.slice(i, i + 2);
    if (skipped.length) a.yielded = `${skipped.slice(0,3).map(e => e.who.name).join(', ')}${skipped.length>3?' 외':''} 님은 이미 상을 ${AWARD_SPREAD_LIMIT}개 받아서 다음 순위에게 양보했어요`;
    if (!a.grand) winners.forEach(e => { const k = keyOf(e); if (k) wins.set(k, (wins.get(k)||0) + 1); });
  });
  return out.filter(a => a.winners.length);
}

function calcYearRecap(year) {
  const y = String(year);
  const yb = heldBungsSorted().filter(b => b.date.startsWith(y + '-'));
  if (!yb.length) return null;
  const memberIds = new Set(members.map(m => m.id));
  const totalAttend = yb.reduce((s,b) => s + (b.attendees||[]).length, 0);
  const unique = new Set(yb.flatMap(b => (b.attendees||[]).filter(id => memberIds.has(id)))).size;
  const monthCount = {};
  yb.forEach(b => { const k = b.date.slice(0,7); monthCount[k] = (monthCount[k]||0) + 1; });
  const busiest = Object.keys(monthCount).sort((a,b) => monthCount[b] - monthCount[a])[0];
  const hl = periodHighlights(yb);
  const songCount = {};
  posts.filter(p => p.type === 'song' && p.songName && postDate(p)?.getFullYear() === +y)
    .sort((a,b) => a.createdAt.seconds - b.createdAt.seconds)
    .forEach(p => { const k = p.songName.trim().toLowerCase(); if (!songCount[k]) songCount[k] = { song:p.songName.trim(), artist:p.artistName||'', count:0 }; songCount[k].count++; });
  const topSong = Object.values(songCount).sort((a,b) => b.count - a.count)[0] || null;
  return {
    year:+y, bungCount:yb.length, jeongmo:yb.filter(b => b.type !== '번개').length, bungae:yb.filter(b => b.type === '번개').length,
    totalAttend, avgAttend:Math.round(totalAttend / yb.length * 10) / 10, unique,
    newMembers:members.filter(m => (m.joinDate||'').startsWith(y + '-')).length,
    busiest: busiest ? { label:`${+busiest.slice(5)}월`, count:monthCount[busiest] } : null,
    biggest: hl.biggest, topPlace: hl.topPlace, topDow: hl.topDow, topSong,
    postCount: posts.filter(p => postDate(p)?.getFullYear() === +y).length,
  };
}

// ── 회원 투표 인기상 ──
// yearAwards/{연도}: {voteCategories, voteOpen, resultsOpen}, yearAwardVotes/{연도}_{uid}: {year, uid, votes:{부문id: 회원id}}
const DEFAULT_VOTE_CATEGORIES = [
  {id:'mood', icon:'🥳', title:'올해의 분위기 메이커', desc:'이 사람만 오면 벙이 살아난다'},
  {id:'vocal', icon:'🎤', title:'올해의 보컬상', desc:'귀가 호강했던 그 목소리'},
  {id:'reaction', icon:'👏', title:'올해의 리액션 장인', desc:'탬버린·박수·떼창 담당'},
  {id:'stage', icon:'🕺', title:'올해의 무대 장인', desc:'노래방을 콘서트장으로 만든 사람'},
  {id:'angel', icon:'💖', title:'올해의 천사상', desc:'늘 먼저 챙겨주고 배려해준 사람'},
  {id:'popular', icon:'⭐', title:'올해의 인기상', desc:'올해 KIKU를 가장 빛낸 단 한 사람'},
];
function awardsDbError(e) {
  return e?.code === 'permission-denied'
    ? '권한이 없어요. Firebase 콘솔 → Firestore Database → 규칙에서 yearAwards, yearAwardVotes 컬렉션 읽기/쓰기를 허용해야 투표 기능을 쓸 수 있어요.'
    : '오류가 발생했어요: ' + (e?.message || e);
}
async function loadAwardVoteState(year, withAllVotes) {
  const cfgSnap = await getDoc(doc(db, 'yearAwards', String(year)));
  const cfg = cfgSnap.exists() ? cfgSnap.data() : {};
  const state = {
    year, categories: Array.isArray(cfg.voteCategories) && cfg.voteCategories.length ? cfg.voteCategories : DEFAULT_VOTE_CATEGORIES,
    voteOpen: !!cfg.voteOpen, resultsOpen: !!cfg.resultsOpen, votes: [], myVote: null,
  };
  // 다른 사람이 누구를 뽑았는지는 운영진이거나 결과가 공개된 뒤에만 불러옴
  if (withAllVotes && (isAdmin || state.resultsOpen)) {
    const snap = await getDocs(collection(db, 'yearAwardVotes'));
    state.votes = snap.docs.map(d => d.data()).filter(v => String(v.year) === String(year));
  }
  if (currentUser) {
    const mine = await getDoc(doc(db, 'yearAwardVotes', `${year}_${currentUser.uid}`));
    state.myVote = mine.exists() ? mine.data() : null;
  }
  return state;
}
function voteResultAwards(vs) {
  return vs.categories.map(cat => {
    const tally = {};
    vs.votes.forEach(v => { const id = v.votes?.[cat.id]; if (id) tally[id] = (tally[id]||0) + 1; });
    const r = pickAward(Object.entries(tally).map(([id, c]) => { const m = members.find(x => x.id === id); return m ? { who:{ name:m.name, m }, value:c } : null; }));
    return r ? { id:'vote_' + cat.id, icon:cat.icon || '🗳️', title:cat.title, desc:cat.desc || '회원 투표로 뽑은 상', unit:v=>`${v}표`, vote:true, ...r } : null;
  }).filter(Boolean);
}

window.openAwardVote = async function(year) {
  if (!currentUser) { requireLogin('인기상 투표는 로그인 후 참여할 수 있어요.'); return; }
  openModal(`<div class="modal-title">🗳️ ${year} 인기상 투표</div><div style="font-size:13px;color:var(--text2)">불러오는 중...</div>`);
  let vs;
  try { vs = await loadAwardVoteState(year, true); }
  catch (e) { openModal(`<div class="modal-title">🗳️ ${year} 인기상 투표</div><div class="alert alert-warning">${esc(awardsDbError(e))}</div><div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">닫기</button></div>`); return; }
  const me = members.find(m => m.linkedUid === currentUser.uid);
  const mine = vs.myVote?.votes || {};
  const candidates = sortMembersByName(members.filter(m => !me || m.id !== me.id));
  if (!vs.voteOpen) {
    const results = vs.resultsOpen ? voteResultAwards(vs) : [];
    openModal(`<div class="modal-title">🗳️ ${year} 인기상 투표</div>
      <div class="alert alert-info"><i class="ti ti-info-circle"></i>${vs.resultsOpen ? '투표가 끝났어요. 결과를 확인해보세요!' : '아직 투표가 열리지 않았어요. 운영진이 투표를 열면 참여할 수 있어요.'}</div>
      ${results.map(a => `<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:0.5px solid var(--border)"><span style="font-size:20px">${a.icon}</span><div style="flex:1"><div style="font-size:13px;font-weight:500">${esc(a.title)}</div></div><div style="font-weight:500;color:var(--warn)">${a.winners.map(w => esc(w.who.name)).join(', ')} <span style="font-size:11px;color:var(--text2)">${a.unit(a.winners[0].value)}</span></div></div>`).join('')}
      <div class="flex" style="justify-content:flex-end;margin-top:12px"><button class="btn" onclick="closeModal()">닫기</button></div>`);
    return;
  }
  openModal(`<div class="modal-title">🗳️ ${year} 인기상 투표</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:12px">부문마다 한 명씩 골라주세요. 투표가 열려 있는 동안 언제든 바꿀 수 있고, 결과는 시상식에서 공개돼요.${me?' (본인은 뽑을 수 없어요)':''}</div>
    ${vs.categories.map(c => `<div style="margin-bottom:12px">
      <div style="font-size:13px;font-weight:500">${esc(c.icon||'🗳️')} ${esc(c.title)}</div>
      ${c.desc?`<div style="font-size:11px;color:var(--text2);margin-bottom:4px">${esc(c.desc)}</div>`:''}
      <select class="award-vote-select" data-cat="${esc(c.id)}" style="width:100%"><option value="">선택 안 함</option>${candidates.map(m => `<option value="${esc(m.id)}"${mine[c.id]===m.id?' selected':''}>${esc(m.name)}</option>`).join('')}</select>
    </div>`).join('')}
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" id="award-vote-submit" onclick="submitAwardVote(${year})">${vs.myVote?'투표 수정':'투표하기'}</button></div>`);
};
window.submitAwardVote = async function(year) {
  const votes = {};
  document.querySelectorAll('.award-vote-select').forEach(s => { if (s.value) votes[s.dataset.cat] = s.value; });
  if (!Object.keys(votes).length) { alert('한 부문 이상 골라주세요.'); return; }
  const btn = document.getElementById('award-vote-submit');
  btn.disabled = true;
  try {
    await setDoc(doc(db, 'yearAwardVotes', `${year}_${currentUser.uid}`), { year:+year, uid:currentUser.uid, votes, updatedAt:serverTimestamp() });
    closeModal();
    toast('투표했어요! 결과는 시상식에서 🎉');
  } catch (e) { alert(awardsDbError(e)); btn.disabled = false; }
};

let _awardVoteAdminCats = [];
window.openAwardVoteAdmin = async function(year) {
  if (!isAdmin) return;
  openModal(`<div class="modal-title">⚙️ ${year} 인기상 투표 관리</div><div style="font-size:13px;color:var(--text2)">불러오는 중...</div>`);
  let vs;
  try { vs = await loadAwardVoteState(year, true); }
  catch (e) { openModal(`<div class="modal-title">⚙️ 투표 관리</div><div class="alert alert-warning">${esc(awardsDbError(e))}</div><div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">닫기</button></div>`); return; }
  _awardVoteAdminCats = vs.categories.map(c => ({ ...c }));
  const results = voteResultAwards(vs);
  openModal(`<div class="modal-title">⚙️ ${year} 인기상 투표 관리</div>
    <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
      <label style="display:flex;align-items:center;gap:8px;font-size:13px"><input type="checkbox" id="av-open" ${vs.voteOpen?'checked':''}> 투표 받기 (켜두면 회원들이 투표할 수 있어요)</label>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px"><input type="checkbox" id="av-results" ${vs.resultsOpen?'checked':''}> 결과 공개 (끄면 운영진만 볼 수 있고, 시상식 모드에서는 운영진 화면에만 나와요)</label>
      <div style="font-size:12px;color:var(--text2)">지금까지 ${vs.votes.length}명 투표</div>
    </div>
    <div style="font-size:12px;font-weight:600;margin-bottom:6px">투표 부문</div>
    <div id="av-cats"></div>
    <button class="btn btn-sm" onclick="addAwardVoteCat()" style="margin-bottom:14px"><i class="ti ti-plus"></i> 부문 추가</button>
    <details style="margin-bottom:14px"><summary style="cursor:pointer;font-size:13px;font-weight:500">📊 결과 미리보기 (스포 주의)</summary>
      ${results.length ? results.map(a => `<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:0.5px solid var(--border);font-size:13px"><span>${a.icon}</span><span style="flex:1">${esc(a.title)}</span><strong>${a.winners.map(w => esc(w.who.name)).join(', ')}</strong><span style="color:var(--text2);font-size:11px">${a.unit(a.winners[0].value)}</span></div>`).join('') : '<div style="font-size:12px;color:var(--text2);padding:6px 0">아직 표가 없어요.</div>'}
    </details>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">닫기</button><button class="btn btn-primary" id="av-save" onclick="saveAwardVoteAdmin(${year})">저장</button></div>`);
  renderAwardVoteCats();
};
function renderAwardVoteCats() {
  const el = document.getElementById('av-cats');
  if (!el) return;
  el.innerHTML = _awardVoteAdminCats.map((c, i) => `<div style="display:flex;gap:6px;margin-bottom:6px;align-items:center">
    <input type="text" value="${esc(c.icon||'')}" maxlength="4" style="width:46px;text-align:center" oninput="_awardVoteCatEdit(${i},'icon',this.value)" aria-label="아이콘">
    <div style="flex:1;display:flex;flex-direction:column;gap:4px;min-width:0">
      <input type="text" value="${esc(c.title||'')}" placeholder="부문 이름" oninput="_awardVoteCatEdit(${i},'title',this.value)">
      <input type="text" value="${esc(c.desc||'')}" placeholder="한 줄 설명 (선택)" style="font-size:12px" oninput="_awardVoteCatEdit(${i},'desc',this.value)">
    </div>
    <span style="cursor:pointer;color:var(--text2);padding:0 4px;font-size:16px" title="부문 삭제" onclick="removeAwardVoteCat(${i})">×</span>
  </div>`).join('') || '<div style="font-size:12px;color:var(--text2);margin-bottom:6px">부문이 없어요.</div>';
}
window._awardVoteCatEdit = function(i, k, v) { if (_awardVoteAdminCats[i]) _awardVoteAdminCats[i][k] = v; };
window.addAwardVoteCat = function() { _awardVoteAdminCats.push({ id:'c' + Date.now().toString(36), icon:'🏅', title:'', desc:'' }); renderAwardVoteCats(); };
window.removeAwardVoteCat = function(i) { _awardVoteAdminCats.splice(i, 1); renderAwardVoteCats(); };
window.saveAwardVoteAdmin = async function(year) {
  const cats = _awardVoteAdminCats.map(c => ({ id:c.id, icon:(c.icon||'').trim() || '🏅', title:(c.title||'').trim(), desc:(c.desc||'').trim() })).filter(c => c.title);
  if (!cats.length) { alert('부문을 하나 이상 입력해주세요.'); return; }
  const btn = document.getElementById('av-save');
  btn.disabled = true;
  try {
    await setDoc(doc(db, 'yearAwards', String(year)), {
      year:+year, voteCategories:cats, voteOpen:document.getElementById('av-open').checked,
      resultsOpen:document.getElementById('av-results').checked, updatedAt:serverTimestamp()
    }, { merge:true });
    closeModal();
    toast('투표 설정을 저장했어요');
  } catch (e) { alert(awardsDbError(e)); btn.disabled = false; }
};

// ── 명예의 전당 상단 배너 ──
function renderYearAwardsBanner() {
  const y = awardsYear || defaultAwardsYear();
  const recap = calcYearRecap(y);
  return `<div class="awards-banner">
    <div class="awards-kicker">KIKU AWARDS ${y}</div>
    <div class="awards-title">🏆 ${y} 올해의 KIKU 시상식</div>
    <div class="awards-sub">${recap ? `${recap.bungCount}번의 벙, ${recap.unique}명이 함께한 한 해. 활동 기록으로 뽑은 '올해의 ~' 상과 회원 투표 인기상을 시상식처럼 하나씩 발표해보세요.` : `${y}년에는 아직 벙 기록이 없어요.`}</div>
    <div class="awards-actions">
      <select onchange="setAwardsYear(this.value)" aria-label="시상 연도">${awardYears().map(v => `<option value="${v}"${v===y?' selected':''}>${v}년</option>`).join('')}</select>
      <button class="btn btn-sm awards-btn-main" onclick="openAwardsCeremony(${y})" ${recap?'':'disabled'}>🎬 시상식 시작</button>
      <button class="btn btn-sm awards-btn" onclick="openAwardsResults(${y})" ${recap?'':'disabled'}>📋 수상 결과</button>
      <button class="btn btn-sm awards-btn" onclick="openYearRecap('',${y})">🎁 나의 결산 카드</button>
      <button class="btn btn-sm awards-btn" onclick="openAwardVote(${y})">🗳️ 인기상 투표</button>
      ${isAdmin?`<button class="btn btn-sm awards-btn" onclick="openAwardVoteAdmin(${y})">⚙️ 투표 관리</button>`:''}
    </div>
    <label class="awards-spread"><input type="checkbox" ${awardSpreadOn()?'checked':''} onchange="setAwardSpread(this.checked)"> 🎁 상 골고루 나누기 — 한 사람이 휩쓸지 않게 최대 ${AWARD_SPREAD_LIMIT}개까지 (대상 제외)</label>
  </div>`;
}

function awardWinnerAvatars(w, size) {
  const ms = w.who.ms || (w.who.m ? [w.who.m] : []);
  return ms.length ? ms.map(m => avatarHtml(m, size)).join('') : avatarHtml({ name:w.who.name }, size);
}

// ── 수상 결과 (스포 방지: 이름을 눌러야 보임) ──
window.openAwardsResults = async function(year) {
  const recap = calcYearRecap(year);
  if (!recap) return;
  const awards = calcYearAwards(year);
  let voteHtml = '';
  try {
    const vs = await loadAwardVoteState(year, true);
    const va = voteResultAwards(vs);
    voteHtml = (isAdmin || vs.resultsOpen) && va.length ? awardsGridHtml(va, '🗳️ 회원 투표 인기상')
      : `<div style="font-size:12px;color:var(--text2);margin-top:14px">🗳️ 회원 투표 인기상은 ${vs.voteOpen?'투표가 진행 중이에요. 결과는 시상식에서 공개돼요!':vs.resultsOpen?'아직 표가 없어요.':'시상식에서 공개돼요.'}</div>`;
  } catch (e) {}
  openModal(`<div class="modal-title">📋 ${year} KIKU 어워즈 수상 결과</div>
    <div class="hl-grid" style="margin-bottom:14px">
      ${highlightTile('🎤','벙', `${recap.bungCount}회`, `정모 ${recap.jeongmo} · 번개 ${recap.bungae}`)}
      ${highlightTile('👥','함께한 회원', `${recap.unique}명`, `연인원 ${recap.totalAttend}명 · 평균 ${recap.avgAttend}명`)}
      ${highlightTile('🌱','새 식구', `${recap.newMembers}명`, '')}
      ${recap.busiest?highlightTile('🔥','가장 뜨거웠던 달', recap.busiest.label, `벙 ${recap.busiest.count}회`):''}
      ${recap.topPlace?highlightTile('📍','올해의 성지', esc(recap.topPlace.name), `${recap.topPlace.count}회`):''}
      ${recap.topSong?highlightTile('🎵','올해의 노래', esc(recap.topSong.song), `${esc(recap.topSong.artist)} · ${recap.topSong.count}번 추천`):''}
    </div>
    <div class="flex-between" style="margin-bottom:6px"><span style="font-size:12px;color:var(--text2)">🙈 스포 방지 — 이름 부분을 누르면 공개돼요</span><button class="btn btn-sm" onclick="document.querySelectorAll('.spoiler').forEach(s=>s.classList.add('show'))">모두 공개</button></div>
    ${awardsGridHtml(awards, '🏆 활동 기록으로 뽑은 상')}
    ${voteHtml}
    <div class="flex" style="justify-content:flex-end;margin-top:14px"><button class="btn" onclick="closeModal()">닫기</button></div>`, 'lg');
};
function awardsGridHtml(list, heading) {
  return `<div style="font-size:13px;font-weight:600;margin:14px 0 8px">${heading}</div>
    <div class="award-grid">${list.map(a => `<div class="award-card${a.grand?' grand':''}">
      <div style="display:flex;align-items:center;gap:8px"><span style="font-size:24px">${a.icon}</span><div style="min-width:0"><div style="font-size:13px;font-weight:600">${esc(a.title)}</div><div style="font-size:11px;color:var(--text2)">${esc(a.desc)}</div></div></div>
      <button class="spoiler" onclick="this.classList.toggle('show')"><span>${a.winners.map(w => esc(w.who.name)).join(', ')}</span> <small>${a.unit(a.winners[0].value)}${a.winners.length>1?' · 공동 수상':''}</small>${a.yielded?`<br><small>🎁 ${esc(a.yielded)}</small>`:''}</button>
      ${a.note?`<div style="font-size:11px;color:var(--text2)">${esc(a.note)}</div>`:''}
    </div>`).join('')}</div>`;
}


// ── 나의 연말 결산 카드 ────────────────────────────────────────────────
// 한 해 동안의 내 KIKU 기록을 카드 한 장으로. 이미지(1080×1920)로 저장해서 카톡·인스타 스토리에 공유 가능.
function calcMemberYearRecap(m, year) {
  const y = String(year);
  const yb = heldBungsSorted().filter(b => b.date.startsWith(y + '-'));
  if (!yb.length) return null;
  const att = yb.filter(b => (b.attendees||[]).includes(m.id));
  const counts = members.map(x => yb.filter(b => (b.attendees||[]).includes(x.id)).length);
  const mine = att.length;
  const rank = 1 + counts.filter(c => c > mine).length;
  const active = counts.filter(c => c > 0).length;
  let streak = 0, cur = 0;
  yb.forEach(b => { if ((b.attendees||[]).includes(m.id)) { cur++; streak = Math.max(streak, cur); } else cur = 0; });
  const perMonth = {};
  att.forEach(b => { const k = +b.date.slice(5,7); perMonth[k] = (perMonth[k]||0) + 1; });
  const favMonth = Object.keys(perMonth).sort((a,b) => perMonth[b] - perMonth[a])[0];
  const co = {};
  att.forEach(b => (b.attendees||[]).forEach(o => { if (o !== m.id && members.some(x => x.id === o)) co[o] = (co[o]||0) + 1; }));
  const friends = Object.entries(co).sort((a,b) => b[1] - a[1]).slice(0, 3).map(([id, c]) => ({ m: members.find(x => x.id === id), count: c }));
  const hl = periodHighlights(att);
  const weekend = att.filter(b => { const d = parseDateStr(b.date).getDay(); return d === 0 || d === 6; }).length;
  const bungae = att.filter(b => b.type === '번개').length;
  const hosted = yb.filter(b => b.hostId === m.id).length;
  const myPosts = m.linkedUid ? posts.filter(p => p.authorUid === m.linkedUid && !p.anonymous && postDate(p)?.getFullYear() === +y) : [];
  const songs = myPosts.filter(p => p.type === 'song' && p.songName);
  const joinedThisYear = (m.joinDate||'').startsWith(y + '-');
  const awards = calcYearAwards(+y).filter(a => a.winners.some(w => w.who.m?.id === m.id || (w.who.ms || []).some(x => x.id === m.id)));
  const achv = getAchievements(m).filter(a => a.unlocked).length;
  // 나의 KIKU 타입 (재미용)
  const share = v => mine ? v / mine : 0;
  const type =
    mine === 0 ? { icon:'🌙', label:'숨은 고수', desc:'올해는 잠깐 쉬어갔지만, 내년엔 무대 위에서!' } :
    joinedThisYear && mine >= 3 ? { icon:'🌱', label:'쑥쑥 크는 새싹', desc:'올해 들어와서 벌써 이만큼! 내년이 더 기대돼요' } :
    mine / yb.length >= 0.6 ? { icon:'🔥', label:'개근 장인', desc:'KIKU 벙의 절반 이상에 출석한 진정한 기둥' } :
    hosted >= 3 ? { icon:'👑', label:'벙 만드는 사람', desc:'벙을 열어서 모두를 모이게 한 고마운 사람' } :
    share(bungae) >= 0.75 && mine >= 4 ? { icon:'⚡', label:'번개형 인간', desc:'번개 공지만 뜨면 제일 먼저 달려오는 타입' } :
    share(weekend) >= 0.6 && mine >= 4 ? { icon:'🌈', label:'주말 히어로', desc:'주말은 무조건 노래방에서' } :
    share(mine - weekend) >= 0.75 && mine >= 4 ? { icon:'💼', label:'퇴근길 가수', desc:'평일 저녁의 스트레스는 마이크로 푸는 타입' } :
    Object.keys(co).length >= 15 ? { icon:'🤝', label:'인싸 오브 인싸', desc:`올해 ${Object.keys(co).length}명과 함께 노래했어요` } :
    songs.length >= 3 ? { icon:'🎧', label:'걸어다니는 플레이리스트', desc:'추천곡으로 KIKU의 선곡을 책임진 사람' } :
    { icon:'🎤', label:'KIKU의 목소리', desc:'함께해서 더 즐거웠던 한 해' };
  return {
    year:+y, m, total:yb.length, attended:mine, rank, active, topPct: mine ? Math.max(1, Math.round(rank / Math.max(active, 1) * 100)) : null,
    months:Object.keys(perMonth).length, favMonth: favMonth ? { month:+favMonth, count:perMonth[favMonth] } : null,
    streak, hosted, friends, topPlace:hl.topPlace, topDow:hl.topDow, first:att[0]?.date || null, last:att[att.length-1]?.date || null,
    songs:songs.length, posts:myPosts.length, awards, achv, type, joinedThisYear,
  };
}

window.openYearRecap = function(memberId, year) {
  const y = +(year || awardsYear || defaultAwardsYear());
  const m = members.find(x => x.id === memberId) || getMyMember();
  if (!m) { if (currentUser) { if (confirm('내 결산을 보려면 먼저 프로필을 연결해야 해요. 지금 연결할까요?')) openLinkProfileModal(); } else requireLogin('로그인 후 볼 수 있어요.'); return; }
  const r = calcMemberYearRecap(m, y);
  if (!r) { alert(`${y}년에는 벙 기록이 없어요.`); return; }
  const years = awardYears();
  openModal(`<div class="modal-title">🎁 ${esc(m.name)}의 ${y} KIKU 결산</div>
    ${years.length > 1 ? `<div class="flex" style="gap:6px;margin-bottom:10px;flex-wrap:wrap">${years.map(v => `<button class="btn btn-sm board-tab ${v===y?'active':''}" onclick="openYearRecap('${m.id}',${v})">${v}년</button>`).join('')}</div>` : ''}
    ${yearRecapCardHtml(r)}
    <div class="flex" style="justify-content:flex-end;gap:8px;margin-top:12px;flex-wrap:wrap">
      <button class="btn" onclick="closeModal()">닫기</button>
      <button class="btn btn-primary" id="recap-save-btn" onclick="saveYearRecapImage('${m.id}',${y})"><i class="ti ti-download"></i> 이미지로 저장·공유</button>
    </div>`);
};

function yearRecapCardHtml(r) {
  const fr = r.friends.filter(f => f.m);
  return `<div class="wrap-card">
    <div class="wrap-kicker">KIKU ${r.year} 결산</div>
    <div class="wrap-name">${esc(r.m.name)}</div>
    <div class="wrap-big"><b>${r.attended}</b><span>번 벙에 나왔어요</span></div>
    <div class="wrap-sub">${r.attended ? `올해 벙 ${r.total}번 중 ${Math.round(r.attended / r.total * 100)}% · 출석 ${r.rank}위${r.topPct ? ` (상위 ${r.topPct}%)` : ''}` : `올해 벙은 ${r.total}번 있었어요`}</div>
    <div class="wrap-type"><span>${r.type.icon}</span><div><b>${esc(r.type.label)}</b><small>${esc(r.type.desc)}</small></div></div>
    <div class="wrap-grid">
      <div><b>${r.months}</b><span>개월 출석</span></div>
      <div><b>${r.streak}</b><span>연속 최고</span></div>
      <div><b>${r.hosted}</b><span>번 벙주</span></div>
      <div><b>${r.achv}</b><span>개 업적</span></div>
    </div>
    ${fr.length ? `<div class="wrap-sec">🤝 제일 많이 만난 사람</div><div class="wrap-friends">${fr.map((f, i) => `<div>${['🥇','🥈','🥉'][i]} <b>${esc(f.m.name)}</b> <small>${f.count}번</small></div>`).join('')}</div>` : ''}
    <div class="wrap-facts">
      ${r.topPlace ? `<div>📍 최애 장소 <b>${esc(r.topPlace.name)}</b> <small>${r.topPlace.count}번</small></div>` : ''}
      ${r.favMonth ? `<div>🔥 제일 열심이던 달 <b>${r.favMonth.month}월</b> <small>${r.favMonth.count}번</small></div>` : ''}
      ${r.first ? `<div>🎤 올해 첫 벙 <b>${formatDate(r.first)}</b></div>` : ''}
      ${r.songs ? `<div>🎵 추천한 노래 <b>${r.songs}곡</b></div>` : ''}
    </div>
    ${r.awards.length ? `<div class="wrap-sec">🏆 올해 받은 상</div><div class="wrap-awards">${r.awards.map(a => `<span>${a.icon} ${esc(a.title)}</span>`).join('')}</div>` : ''}
    <div class="wrap-foot">🎤 KIKU · 함께 노래해줘서 고마워요</div>
  </div>`;
}

// 1080×1920 이미지로 그리기 (스토리 비율)
function drawYearRecapCanvas(r) {
  const W = 1080, H = 1920, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  const F = (w, s) => `${w} ${s}px "Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR","Noto Sans CJK KR",system-ui,sans-serif`;
  const bg = x.createRadialGradient(W*0.3, 0, 50, W*0.5, H*0.4, H);
  bg.addColorStop(0, '#3b2a7a'); bg.addColorStop(0.45, '#17123a'); bg.addColorStop(1, '#07060f');
  x.fillStyle = bg; x.fillRect(0, 0, W, H);
  const glow = x.createRadialGradient(W*0.9, H*0.08, 10, W*0.9, H*0.08, 520);
  glow.addColorStop(0, 'rgba(245,196,81,.35)'); glow.addColorStop(1, 'rgba(245,196,81,0)');
  x.fillStyle = glow; x.fillRect(0, 0, W, H);
  // 반짝이
  for (let i = 0; i < 70; i++) { x.fillStyle = `rgba(255,255,255,${0.15 + Math.random()*0.5})`; x.beginPath(); x.arc(Math.random()*W, Math.random()*H, Math.random()*2.6, 0, Math.PI*2); x.fill(); }
  const fit = (text, max) => { let t = String(text); while (x.measureText(t).width > max && t.length > 1) t = t.slice(0, -1); return t === String(text) ? t : t.slice(0, -1) + '…'; };
  const txt = (t, px, py, font, color, align = 'left', max = W - 160) => { x.font = font; x.fillStyle = color; x.textAlign = align; x.fillText(fit(t, max), px, py); };
  const round = (rx, ry, rw, rh, rad, fill, stroke) => { x.beginPath(); if (x.roundRect) x.roundRect(rx, ry, rw, rh, rad); else x.rect(rx, ry, rw, rh); if (fill) { x.fillStyle = fill; x.fill(); } if (stroke) { x.strokeStyle = stroke; x.lineWidth = 2; x.stroke(); } };
  const L = 90;
  txt(`KIKU ${r.year} 결산`, L, 170, F('700', 40), '#F5C451');
  txt(r.m.name, L, 290, F('800', 104), '#ffffff');
  x.font = F('800', 250);
  const gold = x.createLinearGradient(0, 330, 0, 560); gold.addColorStop(0, '#ffffff'); gold.addColorStop(1, '#F5C451');
  x.fillStyle = gold; x.textAlign = 'left'; x.fillText(String(r.attended), L - 8, 560);
  const nw = x.measureText(String(r.attended)).width;
  txt('번 벙에 나왔어요', L + nw + 20, 540, F('700', 54), '#ffffff', 'left', W - L - nw - 100);
  txt(r.attended ? `올해 벙 ${r.total}번 중 ${Math.round(r.attended / r.total * 100)}% · 출석 ${r.rank}위${r.topPct ? ` (상위 ${r.topPct}%)` : ''}` : `올해 벙은 ${r.total}번 있었어요`, L, 630, F('500', 38), 'rgba(255,255,255,.75)');
  // 타입
  round(L, 690, W - L*2, 190, 32, 'rgba(255,255,255,.08)', 'rgba(255,255,255,.14)');
  txt(r.type.icon, L + 40, 815, F('400', 96), '#fff');
  txt(r.type.label, L + 170, 778, F('800', 54), '#F5C451', 'left', W - L*2 - 210);
  txt(r.type.desc, L + 170, 838, F('500', 32), 'rgba(255,255,255,.75)', 'left', W - L*2 - 210);
  // 숫자 4칸
  const cells = [[r.months, '개월 출석'], [r.streak, '연속 최고'], [r.hosted, '번 벙주'], [r.achv, '개 업적']];
  const cw = (W - L*2 - 3*24) / 4;
  cells.forEach(([v, l], i) => {
    const cx = L + i * (cw + 24);
    round(cx, 920, cw, 190, 28, 'rgba(255,255,255,.06)');
    txt(String(v), cx + cw/2, 1025, F('800', 76), '#F5C451', 'center', cw - 20);
    txt(l, cx + cw/2, 1078, F('500', 30), 'rgba(255,255,255,.75)', 'center', cw - 16);
  });
  let yy = 1180;
  const fr = r.friends.filter(f => f.m);
  if (fr.length) {
    txt('🤝 제일 많이 만난 사람', L, yy, F('700', 38), '#ffffff'); yy += 66;
    fr.forEach((f, i) => { txt(`${['🥇','🥈','🥉'][i]}  ${f.m.name}`, L, yy, F('700', 44), '#ffffff', 'left', 650); txt(`${f.count}번 함께`, W - L, yy, F('500', 36), 'rgba(255,255,255,.7)', 'right'); yy += 62; });
    yy += 20;
  }
  const facts = [
    r.topPlace && ['📍 최애 장소', r.topPlace.name],
    r.favMonth && ['🔥 제일 열심이던 달', `${r.favMonth.month}월 (${r.favMonth.count}번)`],
    r.awards.length && ['🏆 올해 받은 상', r.awards.map(a => a.title.replace(/^올해의\s*/, '')).join(' · ')],
  ].filter(Boolean);
  facts.forEach(([k, v]) => { if (yy > H - 200) return; txt(k, L, yy, F('600', 34), 'rgba(255,255,255,.7)'); txt(v, W - L, yy, F('700', 38), '#F5C451', 'right', 560); yy += 64; });
  txt('🎤 KIKU · 함께 노래해줘서 고마워요', W/2, H - 110, F('600', 34), 'rgba(255,255,255,.6)', 'center');
  return c;
}
window.saveYearRecapImage = async function(memberId, year) {
  const m = members.find(x => x.id === memberId);
  const r = m && calcMemberYearRecap(m, year);
  if (!r) return;
  const btn = document.getElementById('recap-save-btn');
  if (btn) btn.disabled = true;
  try {
    const canvas = drawYearRecapCanvas(r);
    const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
    const file = new File([blob], `KIKU_${year}_${m.name}.png`, { type:'image/png' });
    if (navigator.canShare && navigator.canShare({ files:[file] })) {
      try { await navigator.share({ files:[file], title:`${m.name}의 ${year} KIKU 결산` }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = file.name;
    a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    toast('결산 카드 이미지를 저장했어요');
  } catch (e) { alert('이미지를 만들지 못했어요: ' + e.message); }
  finally { if (btn) btn.disabled = false; }
};

// ── 시상식 모드 (전체 화면 발표) ──
let _cer = null;
window.openAwardsCeremony = async function(year) {
  const recap = calcYearRecap(year);
  if (!recap) { alert(`${year}년에는 벙 기록이 없어서 시상식을 열 수 없어요.`); return; }
  const awards = calcYearAwards(year);
  let voteAwards = [], voteNote = '';
  try {
    const vs = await loadAwardVoteState(year, true);
    if (isAdmin || vs.resultsOpen) voteAwards = voteResultAwards(vs);
    else if (vs.votes.length || vs.voteOpen) voteNote = '회원 투표 인기상은 결과가 공개된 뒤(또는 운영진 화면)에서 발표돼요.';
  } catch (e) {}
  const grand = awards.filter(a => a.grand), rest = awards.filter(a => !a.grand);
  const slides = [
    { t:'title', voteNote }, { t:'recap1' }, { t:'recap2' },
    ...rest.map(a => ({ t:'award', a })),
    ...(voteAwards.length ? [{ t:'section', icon:'🗳️', title:'회원 투표 인기상', sub:'회원들이 직접 뽑은 상을 발표합니다' }] : []),
    ...voteAwards.map(a => ({ t:'award', a })),
    ...(grand.length ? [{ t:'section', icon:'✨', title:'그리고 마지막 상', sub:'올해의 대상을 발표합니다' }] : []),
    ...grand.map(a => ({ t:'award', a })),
    { t:'end' },
  ];
  const awardSlides = slides.filter(s => s.t === 'award');
  awardSlides.forEach((s, i) => { s.no = i + 1; s.total = awardSlides.length; });
  _cer = { year, recap, slides, all:[...rest, ...voteAwards, ...grand], idx:0, revealed:new Set() };
  const el = document.createElement('div');
  el.id = 'kk-ceremony';
  el.className = 'cer';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', `${year} KIKU 어워즈 시상식`);
  el.innerHTML = `<div class="cer-top"><span class="cer-brand">KIKU AWARDS <b>${year}</b></span><span class="cer-count" id="cer-count"></span>
      <button class="cer-icon-btn" onclick="toggleCeremonyFullscreen()" title="전체 화면" aria-label="전체 화면"><i class="ti ti-maximize"></i></button>
      <button class="cer-icon-btn" onclick="closeAwardsCeremony()" title="닫기 (Esc)" aria-label="닫기"><i class="ti ti-x"></i></button></div>
    <div class="cer-stage" id="cer-stage" onclick="ceremonyNext()"></div>
    <div class="cer-nav"><button class="cer-nav-btn" onclick="ceremonyPrev()"><i class="ti ti-chevron-left"></i> 이전</button>
      <div class="cer-progress"><div id="cer-progress-fill"></div></div>
      <button class="cer-nav-btn" id="cer-next-btn" onclick="ceremonyNext()">다음 <i class="ti ti-chevron-right"></i></button></div>
    <div class="cer-confetti" id="cer-confetti" aria-hidden="true"></div>`;
  document.body.appendChild(el);
  document.body.classList.add('cer-open');
  pushOverlayHistory();
  renderCeremonySlide();
};
window.closeAwardsCeremony = function(opts) {
  const el = document.getElementById('kk-ceremony');
  if (!el) return;
  el.remove();
  document.body.classList.remove('cer-open');
  _cer = null;
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  if (!(opts && opts.fromHistory)) popOverlayHistory();
};
window.toggleCeremonyFullscreen = function() {
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  else document.getElementById('kk-ceremony')?.requestFullscreen?.().catch(() => toast('이 브라우저는 전체 화면을 지원하지 않아요', 'info'));
};
window.ceremonyNext = function() {
  if (!_cer) return;
  const s = _cer.slides[_cer.idx];
  if (s.t === 'award' && !_cer.revealed.has(_cer.idx)) { _cer.revealed.add(_cer.idx); renderCeremonySlide(true); return; }
  if (_cer.idx < _cer.slides.length - 1) { _cer.idx++; renderCeremonySlide(); }
};
window.ceremonyPrev = function() {
  if (!_cer || _cer.idx === 0) return;
  _cer.idx--; renderCeremonySlide();
};

function cerWinnerHtml(a) {
  const many = a.winners.length > 1;
  return `<div class="cer-winners${many?' many':''}">${a.winners.map(w => `<div class="cer-winner">
      <div class="cer-avatars">${awardWinnerAvatars(w, many ? 72 : 112)}</div>
      <div class="cer-name">${esc(w.who.name)}</div>
    </div>`).join('')}</div>
    <div class="cer-value">${a.unit(a.winners[0].value)}${many?' · 공동 수상':''}</div>
    ${a.note?`<div class="cer-note">${esc(a.note)}</div>`:''}
    ${a.yielded?`<div class="cer-note">🎁 상 골고루 나누기 — 순위가 더 높은 회원이 다른 상을 받게 되어 이 상은 다음 순위에게 돌아갔어요</div>`:''}
    ${a.runners.length?`<div class="cer-runners">${a.runners.map((r, i) => `<span>${a.winners.length + i + 1}위 ${esc(r.who.name)} <small>${a.unit(r.value)}</small></span>`).join('')}</div>`:''}`;
}

function renderCeremonySlide(justRevealed) {
  const c = _cer;
  if (!c) return;
  const stage = document.getElementById('cer-stage');
  const s = c.slides[c.idx];
  const r = c.recap;
  let html = '';
  if (s.t === 'title') {
    html = `<div class="cer-slide">
      <div class="cer-trophy">🏆</div>
      <div class="cer-kicker">THE ${c.year}</div>
      <div class="cer-h1">KIKU AWARDS</div>
      <div class="cer-p">올 한 해 함께 노래한 모두에게 보내는 작은 시상식</div>
      ${s.voteNote?`<div class="cer-small">${esc(s.voteNote)}</div>`:''}
      <div class="cer-hint">화면을 누르거나 → 키를 눌러 시작하세요</div></div>`;
  } else if (s.t === 'recap1') {
    html = `<div class="cer-slide">
      <div class="cer-kicker">${c.year} KIKU 결산</div>
      <div class="cer-h2">올해 우리는</div>
      <div class="cer-stats">
        <div><b data-count="${r.bungCount}">0</b><span>번의 벙</span></div>
        <div><b data-count="${r.totalAttend}">0</b><span>명이 모였고 (연인원)</span></div>
        <div><b data-count="${r.unique}">0</b><span>명이 함께했고</span></div>
        <div><b data-count="${r.newMembers}">0</b><span>명의 새 식구를 맞았어요</span></div>
      </div></div>`;
  } else if (s.t === 'recap2') {
    const items = [
      r.busiest && ['🔥','가장 뜨거웠던 달', r.busiest.label, `벙 ${r.busiest.count}번`],
      r.biggest && ['🎉','가장 북적였던 벙', `${(r.biggest.attendees||[]).length}명`, `${formatDate(r.biggest.date)} ${r.biggest.name||''}`],
      r.topPlace && ['📍','올해의 성지', r.topPlace.name, `${r.topPlace.count}번 방문`],
      r.topDow && ['📆','우리가 사랑한 요일', r.topDow.label, `벙 ${r.topDow.count}번`],
      r.topSong && ['🎵','올해의 노래', r.topSong.song, `${r.topSong.artist?r.topSong.artist+' · ':''}${r.topSong.count}번 추천`],
    ].filter(Boolean);
    html = `<div class="cer-slide">
      <div class="cer-kicker">${c.year} KIKU 결산</div>
      <div class="cer-h2">올해의 순간들</div>
      <div class="cer-moments">${items.map((it, i) => `<div class="cer-moment" style="animation-delay:${i*0.15}s"><span class="cer-moment-icon">${it[0]}</span><div><div class="cer-moment-label">${it[1]}</div><div class="cer-moment-value">${esc(it[2])}</div><div class="cer-moment-sub">${esc(it[3])}</div></div></div>`).join('')}</div></div>`;
  } else if (s.t === 'section') {
    html = `<div class="cer-slide"><div class="cer-trophy">${s.icon}</div><div class="cer-h2">${esc(s.title)}</div><div class="cer-p">${esc(s.sub)}</div></div>`;
  } else if (s.t === 'award') {
    const a = s.a, open = c.revealed.has(c.idx);
    html = `<div class="cer-slide${a.grand?' grand':''}">
      <div class="cer-kicker">${a.grand?'GRAND PRIZE':a.vote?'VOTE AWARD':'AWARD'} ${String(s.no).padStart(2,'0')} / ${s.total}</div>
      <div class="cer-award-icon${open?'':' float'}">${a.icon}</div>
      <div class="cer-h2">${esc(a.title)}</div>
      <div class="cer-p">${esc(a.desc)}</div>
      ${open ? `<div class="cer-reveal">${cerWinnerHtml(a)}</div>`
        : `<div class="cer-drum">두구두구두구<span>.</span><span>.</span><span>.</span></div><div class="cer-hint">눌러서 발표</div>`}
    </div>`;
  } else if (s.t === 'end') {
    html = `<div class="cer-slide">
      <div class="cer-trophy">💛</div>
      <div class="cer-h2">올해도 함께해줘서 고마워요</div>
      <div class="cer-p">${c.year + 1}년에도 KIKU에서 같이 노래해요 🎤</div>
      <div class="cer-summary">${c.all.map(a => `<div><span>${a.icon}</span><b>${esc(a.title)}</b><em>${a.winners.map(w => esc(w.who.name)).join(', ')}</em></div>`).join('')}</div>
    </div>`;
  }
  stage.innerHTML = html;
  const awardNow = s.t === 'award' && !c.revealed.has(c.idx);
  document.getElementById('cer-count').textContent = `${c.idx + 1} / ${c.slides.length}`;
  document.getElementById('cer-progress-fill').style.width = `${(c.idx + 1) / c.slides.length * 100}%`;
  const nextBtn = document.getElementById('cer-next-btn');
  nextBtn.innerHTML = awardNow ? '🥁 발표!' : c.idx === c.slides.length - 1 ? '끝' : '다음 <i class="ti ti-chevron-right"></i>';
  nextBtn.disabled = !awardNow && c.idx === c.slides.length - 1;
  stage.querySelectorAll('[data-count]').forEach(el => cerCountUp(el, +el.dataset.count));
  // 다음 상으로 넘어가면 앞 상의 꽃가루는 치워서 두구두구 화면을 깔끔하게
  if (!justRevealed) { const cf = document.getElementById('cer-confetti'); if (cf) cf.innerHTML = ''; }
  if (justRevealed) cerConfetti(s.a.grand ? 200 : 110);
  if (s.t === 'end') cerConfetti(160);
}

function cerCountUp(el, target) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || target <= 0) { el.textContent = target; return; }
  const start = performance.now(), dur = 1200;
  const tick = now => {
    if (!el.isConnected) return;
    const t = Math.min(1, (now - start) / dur);
    el.textContent = Math.round(target * (1 - Math.pow(1 - t, 3)));
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function cerConfetti(n) {
  const box = document.getElementById('cer-confetti');
  if (!box || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#F5C451','#FF6B8B','#7C9CFF','#5EE6B0','#FFFFFF','#FF9F43','#C084FC'];
  const frag = document.createDocumentFragment();
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    const size = 6 + Math.random() * 8;
    p.style.cssText = `left:${Math.random()*100}%;width:${size}px;height:${size*0.45}px;background:${colors[i % colors.length]};animation-duration:${2.4 + Math.random()*2.2}s;animation-delay:${Math.random()*0.5}s;--drift:${(Math.random()*2-1)*120}px;--spin:${(Math.random()*2-1)*900}deg`;
    frag.appendChild(p);
  }
  box.appendChild(frag);
  setTimeout(() => { if (box.isConnected) [...box.children].slice(0, n).forEach(x => x.remove()); }, 5200);
}

function renderReport() {
  const el = document.getElementById('report-content');
  if (!el) return;
  if (bungs.length===0) { el.innerHTML='<div class="empty-state"><i class="ti ti-report"></i>벙 데이터가 있어야 리포트를 볼 수 있어요.</div>'; return; }
  const monthMap = {};
  const allBungs = [...bungs].sort((a,b)=>new Date(a.date)-new Date(b.date));
  allBungs.forEach(b=>{
    const d = new Date(b.date);
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    if (!monthMap[key]) monthMap[key]={count:0,attendTotal:0,jeongmo:0,bungae:0};
    monthMap[key].count++;
    monthMap[key].attendTotal += (b.attendees||[]).length;
    if (b.type==='번개') monthMap[key].bungae++; else monthMap[key].jeongmo++;
  });
  const months = Object.keys(monthMap).sort();
  const maxCount = Math.max(...months.map(k=>monthMap[k].count), 1);
  const quarterMap = {};
  allBungs.forEach(b=>{
    const d = new Date(b.date);
    const q = Math.ceil((d.getMonth()+1)/3);
    const key = `${d.getFullYear()} Q${q}`;
    if (!quarterMap[key]) quarterMap[key]={count:0,attendTotal:0};
    quarterMap[key].count++;
    quarterMap[key].attendTotal += (b.attendees||[]).length;
  });
  const quarters = Object.keys(quarterMap).sort();
  el.innerHTML = `
  <div style="margin-bottom:1.5rem"><h3>📊 월별 벙 현황</h3>
    <div style="border:0.5px solid var(--border);border-radius:var(--radius-lg);overflow-x:auto;margin-bottom:12px">
      <table style="min-width:520px"><thead><tr><th>월</th><th>횟수</th><th>정모</th><th>번개</th><th>평균 참석</th><th>그래프</th></tr></thead><tbody>
      ${months.map(k=>{
        const m=monthMap[k];const avg=m.count>0?Math.round(m.attendTotal/m.count):0;const [y,mo]=k.split('-');
        return `<tr class="report-row" onclick="goStatsMonth('${k}')" title="${y}년 ${parseInt(mo)}월 통계 자세히 보기"><td><strong>${y}년 ${parseInt(mo)}월</strong></td><td>${m.count}회</td>
          <td><span class="badge badge-jeongmo">${m.jeongmo}</span></td><td><span class="badge badge-bungae">${m.bungae}</span></td><td>${avg}명</td>
          <td style="min-width:100px"><div style="background:var(--bg3);border-radius:4px;height:8px;overflow:hidden"><div class="bar-fill" style="width:${Math.round(m.count/maxCount*100)}%;background:var(--info);height:100%;border-radius:4px"></div></div></td>
        </tr>`;
      }).join('')}
      </tbody></table>
    </div>
  </div>
  <div><h3>📋 분기별 리포트</h3>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px">
      ${quarters.map(k=>{const q=quarterMap[k];const avg=q.count>0?Math.round(q.attendTotal/q.count):0;
        return `<div style="background:var(--bg2);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1rem">
          <div style="font-weight:500;margin-bottom:8px">${k}</div>
          <div style="font-size:13px;color:var(--text2);line-height:2">벙 횟수: <strong style="color:var(--text)">${q.count}회</strong><br>평균 참석: <strong style="color:var(--text)">${avg}명</strong></div>
        </div>`;
      }).join('')}
    </div>
  </div>`;
}

function renderCalendar() {
  const el = document.getElementById('calendar-content');
  if (!el) return;
  const y=calYear, m=calMonth;
  const firstDay=new Date(y,m,1).getDay();
  const daysInMonth=new Date(y,m+1,0).getDate();
  const daysInPrev=new Date(y,m,0).getDate();
  const weekdays=['일','월','화','수','목','금','토'];
  const ym=`${y}-${String(m+1).padStart(2,'0')}`;
  const monthBungs=bungs.filter(b=>b.date&&b.date.startsWith(ym));
  const isCurMonth = TODAY.getFullYear()===y && TODAY.getMonth()===m;
  let html=`<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px">
    <button class="btn btn-sm" onclick="calNav(-1)" aria-label="이전 달"><i class="ti ti-chevron-left"></i></button>
    <div class="flex" style="gap:8px"><div style="font-size:16px;font-weight:500">${y}년 ${m+1}월</div>${isCurMonth?'':'<button class="btn btn-sm" onclick="calToday()">오늘</button>'}</div>
    <button class="btn btn-sm" onclick="calNav(1)" aria-label="다음 달"><i class="ti ti-chevron-right"></i></button>
  </div>
  ${isAdmin?'<div style="font-size:11px;color:var(--text3);margin:-8px 0 10px;text-align:center">날짜를 누르면 그날 벙을 바로 추가할 수 있어요</div>':''}
  <div style="background:var(--bg);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1rem;margin-bottom:1rem">
    <div class="cal-grid" style="margin-bottom:4px">${weekdays.map(d=>`<div class="cal-header">${d}</div>`).join('')}</div>
    <div class="cal-grid">`;
  for(let i=firstDay-1;i>=0;i--) html+=`<div class="cal-day other-month"><div class="cal-day-num">${daysInPrev-i}</div></div>`;
  for(let d=1;d<=daysInMonth;d++){
    const dateStr=`${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const isToday=TODAY.getFullYear()===y&&TODAY.getMonth()===m&&TODAY.getDate()===d;
    const dayBungs=bungs.filter(b=>b.date===dateStr);
    html+=`<div class="cal-day${isToday?' today':''}${isAdmin?' clickable':''}"${isAdmin?` onclick="openAddBung('${dateStr}')"`:''}><div class="cal-day-num">${d}</div>${dayBungs.map(b=>`<div class="cal-event ${b.type==='번개'?'bungae':'jeongmo'}" onclick="event.stopPropagation();showCalBungDetail('${b.id}')" title="${esc(b.name)}">${esc(b.name)}</div>`).join('')}</div>`;
  }
  const remaining=(7-((firstDay+daysInMonth)%7))%7;
  for(let d=1;d<=remaining;d++) html+=`<div class="cal-day other-month"><div class="cal-day-num">${d}</div></div>`;
  html+=`</div></div>`;
  if(monthBungs.length>0){
    html+=`<div style="background:var(--bg);border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:1rem">
      <div style="font-size:13px;font-weight:500;margin-bottom:10px">${m+1}월 벙 목록</div>
      ${monthBungs.sort((a,b)=>a.date.localeCompare(b.date)).map(b=>{
        const host=b.hostId?members.find(x=>x.id===b.hostId):null;
        const isPast=b.date<=todayStr();
        return `<div style="display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:0.5px solid var(--border);cursor:pointer" onclick="showCalBungDetail('${b.id}')">
          ${b.type==='번개'?'<span class="badge badge-bungae">번개</span>':'<span class="badge badge-jeongmo">정모</span>'}
          <div style="flex:1"><div style="font-size:13px;font-weight:500">${esc(b.name)}</div>
          <div style="font-size:12px;color:var(--text2);margin-top:2px">${formatDate(b.date)}${b.place?` · ${esc(b.place)}`:''}${host?` · 벙주: ${esc(host.name)}`:''}</div></div>
          <div style="font-size:12px;color:var(--text2)">${isPast?(b.attendees||[]).length+'명':'예정'}</div></div>`;
      }).join('')}</div>`;
  }
  el.innerHTML=html;
}

function renderProfileList() {
  const el=document.getElementById('profile-content');
  if(!el)return;
  if(selectedMemberId){renderMemberProfile(selectedMemberId);return;}
  if(members.length===0){el.innerHTML='<div class="empty-state"><i class="ti ti-users"></i>등록된 회원이 없습니다.</div>';return;}
  const sorted=sortMembersByName(members);
  // 검색칸은 한 번만 만들고 아래 카드 목록만 다시 그림 (데이터가 바뀌어도 입력 중인 검색칸 포커스 유지)
  let grid=document.getElementById('profile-list-grid');
  if(!grid||!el.contains(grid)){
    el.innerHTML=`<div style="margin-bottom:12px"><input type="search" id="profile-search-input" placeholder="이름·별명 검색" value="${esc(profileSearchQuery)}" oninput="filterProfileList(this.value)" style="width:100%;max-width:300px"></div>
  <div id="profile-list-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px"></div>`;
    grid=document.getElementById('profile-list-grid');
  }
  grid.innerHTML=`
    ${sorted.map(m=>{
      const attended=bungs.filter(b=>(b.attendees||[]).includes(m.id)).length;
      const rate=bungs.length>0?Math.round(attended/bungs.length*100):0;
      const grade=getMemberGrade(rate);
      const achvCount=getAchievements(m).filter(a=>a.unlocked).length;
      return `<div class="profile-grid-card" data-search="${esc(memberKeys(m).join('|'))}" onclick="openProfile('${m.id}')">
        ${m.photoURL?`<img ${imgSrcAttr(m.photoURL)} style="width:44px;height:44px;border-radius:50%;object-fit:cover;margin-bottom:8px">`:`<div style="width:44px;height:44px;border-radius:50%;background:linear-gradient(135deg,var(--purple-bg),var(--info-bg));display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:500;margin-bottom:8px">${esc([...(m.name||'?')][0])}</div>`}
        <div style="font-size:13px;font-weight:500;margin-bottom:4px">${esc(m.name)}</div>
        <div style="font-size:11px;padding:2px 6px;border-radius:var(--radius);background:${grade.bg};color:${grade.color};font-weight:500;display:inline-block;margin-bottom:6px">${grade.label}</div>
        <div style="font-size:11px;color:var(--text2)">${rate}% · 업적 ${achvCount}개</div>
      </div>`;
    }).join('')}`;
  if (profileSearchQuery) filterProfileList(profileSearchQuery);
}

function renderMemberProfile(id) {
  const m=members.find(x=>x.id===id);
  if(!m)return;
  const el=document.getElementById('profile-content');if(!el)return;
  const attended=bungs.filter(b=>(b.attendees||[]).includes(m.id));
  const rate=bungs.length>0?Math.round(attended.length/bungs.length*100):0;
  const grade=getMemberGrade(rate);
  const hosted=bungs.filter(b=>b.hostId===m.id);
  const achvs=getAchievements(m);
  const unlocked=achvs.filter(a=>a.unlocked);
  const daysSinceJoin=m.joinDate?daysBetween(parseDateStr(m.joinDate),parseDateStr(todayStr())):0;
  const sortedBungs=[...bungs].sort((a,b)=>(a.date||'').localeCompare(b.date||''));
  let maxStreak=0,curStreak=0;
  sortedBungs.forEach(b=>{if((b.attendees||[]).includes(m.id)){curStreak++;if(curStreak>maxStreak)maxStreak=curStreak;}else curStreak=0;});
  const monthlyData=[];
  for(let i=5;i>=0;i--){
    const d=new Date(TODAY.getFullYear(),TODAY.getMonth()-i,1);
    const ym=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    const mb=bungs.filter(b=>b.date&&b.date.startsWith(ym));
    monthlyData.push({label:`${d.getMonth()+1}월`,total:mb.length,attend:mb.filter(b=>(b.attendees||[]).includes(m.id)).length});
  }
  const maxMonthly=Math.max(...monthlyData.map(d=>d.total),1);
  const attendedBungs=[...attended].sort((a,b)=>(b.date||'').localeCompare(a.date||''));
  const isMyProfile = currentUser && m.linkedUid === currentUser.uid;
  const aliases = memberAliases(m);
  el.innerHTML=`
  <div style="margin-bottom:12px;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><button class="btn btn-sm" onclick="backToProfileList()"><i class="ti ti-arrow-left"></i> 목록으로</button>
  <div class="flex" style="gap:6px;flex-wrap:wrap"><button class="btn btn-sm" onclick="wikiOpen(${jsArg(m.name)})">📖 키쿠위키</button><button class="btn btn-sm" onclick="openYearRecap('${m.id}')">🎁 ${defaultAwardsYear()} 결산 카드</button>
  ${isMyProfile?`<button class="btn btn-sm btn-primary" onclick="openEditMyProfile('${m.id}')"><i class="ti ti-edit"></i> 내 프로필 수정</button>`:''}</div></div>
  <div class="profile-card">
    <div style="display:flex;align-items:center;gap:16px;margin-bottom:16px">
      ${m.photoURL?`<img ${imgSrcAttr(m.photoURL)} style="width:64px;height:64px;border-radius:50%;object-fit:cover;flex-shrink:0">`:`<div class="profile-avatar">${esc([...(m.name||'?')][0])}</div>`}
      <div><div style="font-size:20px;font-weight:500">${esc(m.name)}</div>
      ${aliases.length?`<div style="margin-top:3px">${aliases.map(a=>`<span class="alias-chip">${esc(a)}</span>`).join('')}</div>`:''}
      <div style="margin-top:4px"><span style="font-size:12px;padding:3px 10px;border-radius:20px;background:${grade.bg};color:${grade.color};font-weight:500">${grade.label}</span></div>
      ${m.memo?`<div style="font-size:12px;color:var(--text2);margin-top:6px">📝 ${esc(m.memo)}</div>`:''}
    </div></div>
    ${m.bio?`<div style="font-size:13px;line-height:1.7;background:var(--bg2);border-radius:var(--radius);padding:10px 12px;margin-bottom:12px">${esc(m.bio)}</div>`:''}
    ${(m.signatureSongs||[]).length?`<div style="margin-bottom:12px"><div style="font-size:12px;color:var(--text2);margin-bottom:5px">🎤 애창곡 (18번)</div><div style="display:flex;gap:6px;flex-wrap:wrap">${m.signatureSongs.map(s=>`<a class="sig-chip" target="_blank" rel="noopener" href="${esc(s.youtubeUrl || 'https://www.youtube.com/results?search_query='+encodeURIComponent(s.song+' '+(s.artist||'')))}">${esc(s.song)}${s.artist?` <small>${esc(s.artist)}</small>`:''}</a>`).join('')}</div></div>`:''}
    ${(m.favSong||m.favArtist)?`<div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--text2);margin-bottom:12px">
      ${m.favArtist?`<span><i class="ti ti-microphone-2" style="color:var(--purple)"></i> 최애 아티스트: <strong style="color:var(--text)">${esc(m.favArtist)}</strong></span>`:''}
      ${m.favSong?`<span><i class="ti ti-music" style="color:var(--info)"></i> 최애곡: <strong style="color:var(--text)">${esc(m.favSong)}</strong></span>`:''}
    </div>`:''}
    <div class="profile-stat-grid">
      <div style="background:var(--bg2);border-radius:var(--radius);padding:10px;text-align:center"><div style="font-size:20px;font-weight:500;color:var(--info)">${rate}%</div><div style="font-size:11px;color:var(--text2);margin-top:2px">참여율</div></div>
      <div style="background:var(--bg2);border-radius:var(--radius);padding:10px;text-align:center"><div style="font-size:20px;font-weight:500">${attended.length}</div><div style="font-size:11px;color:var(--text2);margin-top:2px">참석 벙</div></div>
      <div style="background:var(--bg2);border-radius:var(--radius);padding:10px;text-align:center"><div style="font-size:20px;font-weight:500;color:var(--warn)">${maxStreak}</div><div style="font-size:11px;color:var(--text2);margin-top:2px">최장 연속</div></div>
      <div style="background:var(--bg2);border-radius:var(--radius);padding:10px;text-align:center"><div style="font-size:20px;font-weight:500;color:var(--purple)">${hosted.length}</div><div style="font-size:11px;color:var(--text2);margin-top:2px">벙주 횟수</div></div>
    </div>
    <div style="display:flex;gap:12px;margin-top:10px;font-size:12px;color:var(--text2)">
      <span><i class="ti ti-calendar" style="vertical-align:-1px"></i> 가입: ${formatDate(m.joinDate)}</span>
      <span><i class="ti ti-clock" style="vertical-align:-1px"></i> ${daysSinceJoin}일째 활동 중</span>
    </div>
  </div>
  <div class="profile-card">
    <div style="font-size:13px;font-weight:500;margin-bottom:12px">월별 참석 현황</div>
    <div style="display:flex;align-items:flex-end;gap:6px;height:80px;margin-bottom:6px">
      ${monthlyData.map(d=>{
        const barH=d.total>0?Math.round(d.total/maxMonthly*60):0;
        const attendH=d.total>0?Math.round(d.attend/d.total*barH):0;
        return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px">
          <div style="font-size:10px;color:var(--info);font-weight:500">${d.attend>0?d.attend:''}</div>
          <div style="width:100%;display:flex;flex-direction:column;justify-content:flex-end;height:60px">
            <div style="width:100%;background:var(--info);border-radius:3px 3px 0 0;height:${attendH}px"></div>
            <div style="width:100%;background:var(--bg3);height:${barH-attendH}px"></div>
          </div>
        </div>`;
      }).join('')}
    </div>
    <div style="display:flex;gap:6px">${monthlyData.map(d=>`<div style="flex:1;text-align:center;font-size:10px;color:var(--text2)">${d.label}</div>`).join('')}</div>
  </div>
  <div class="profile-card">
    <div style="font-size:13px;font-weight:500;margin-bottom:10px">출석 도장판 (전체 벙 ${sortedBungs.length}개 중 참석 ${attended.length}개)</div>
    ${sortedBungs.length===0?'<div style="font-size:13px;color:var(--text2)">아직 벙 기록이 없습니다.</div>':
    `<div style="display:flex;flex-wrap:wrap;gap:4px">${sortedBungs.map(b=>{
      const did=(b.attendees||[]).includes(m.id);
      return `<div title="${formatDate(b.date)} ${esc(b.name)}${did?' · 참석':' · 불참'}" style="width:13px;height:13px;border-radius:3px;background:${did?'var(--info)':'var(--bg3)'}"></div>`;
    }).join('')}</div>`}
  </div>
  ${(()=>{
    const coCounts={};
    bungs.forEach(b=>{
      if(!(b.attendees||[]).includes(m.id))return;
      (b.attendees||[]).forEach(oid=>{ if(oid===m.id)return; coCounts[oid]=(coCounts[oid]||0)+1; });
    });
    const coRanking=Object.entries(coCounts).map(([id,cnt])=>{
      const om=members.find(x=>x.id===id);
      return om?{name:om.name,photoURL:om.photoURL,count:cnt}:null;
    }).filter(Boolean).sort((a,b)=>b.count-a.count).slice(0,3);
    if(coRanking.length===0)return'';
    return `<div class="profile-card">
      <div style="font-size:13px;font-weight:500;margin-bottom:10px">🤝 같이 가장 많이 만난 멤버</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        ${coRanking.map((c,i)=>`<div style="display:flex;align-items:center;gap:8px;background:var(--bg2);border-radius:var(--radius);padding:8px 12px">
          <span style="font-size:13px">${['🥇','🥈','🥉'][i]}</span>
          ${c.photoURL?`<img ${imgSrcAttr(c.photoURL)} style="width:28px;height:28px;border-radius:50%;object-fit:cover">`:`<div style="width:28px;height:28px;border-radius:50%;background:linear-gradient(135deg,var(--purple-bg),var(--info-bg));display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:500">${esc([...(c.name||'?')][0])}</div>`}
          <div><div style="font-size:12px;font-weight:500">${esc(c.name)}</div><div style="font-size:11px;color:var(--text2)">${c.count}번 같이 참석</div></div>
        </div>`).join('')}
      </div>
    </div>`;
  })()}
  <div class="profile-card">
    <div style="font-size:13px;font-weight:500;margin-bottom:4px">업적 (${unlocked.length}/${achvs.length})</div>
    ${ACHV_CATEGORIES.map(cat=>{
      const list = achvs.filter(a=>a.cat===cat.id);
      if (!list.length) return '';
      return `<div style="font-size:11px;font-weight:500;color:var(--text2);margin:12px 0 6px">${cat.label} · ${list.filter(a=>a.unlocked).length}/${list.length}</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">${list.map(a=>{
        const isLockedHidden = a.hidden && !a.unlocked;
        const icon = isLockedHidden ? '❓' : a.icon;
        const label = isLockedHidden ? '???' : a.label;
        const desc = isLockedHidden ? '아직 발견되지 않은 히든 업적' : a.desc;
        return `<div style="display:flex;align-items:center;gap:6px;padding:7px 10px;border-radius:var(--radius);background:${a.unlocked?'var(--warn-bg)':'var(--bg2)'};border:0.5px solid ${a.unlocked?'var(--warn-border)':'var(--border)'};${a.unlocked?'':'opacity:0.55'}">
        <span style="font-size:18px">${icon}</span>
        <div><div style="font-size:12px;font-weight:500;color:${a.unlocked?'var(--warn)':'var(--text2)'}">${label}${a.progress?` <span style="font-weight:400;font-size:11px">${a.progress[0]}/${a.progress[1]}</span>`:''}</div><div style="font-size:11px;color:var(--text2)">${desc}</div></div>
      </div>`;
      }).join('')}</div>`;
    }).join('')}
    ${achvs.some(a=>a.hidden)?`<div style="font-size:11px;color:var(--text2);margin-top:8px">❓ 히든 업적은 달성 전까지 조건이 공개되지 않습니다.</div>`:''}
  </div>
  <div class="profile-card">
    <div style="font-size:13px;font-weight:500;margin-bottom:10px">참석 벙 목록 (${attended.length}개)</div>
    ${attendedBungs.length===0?'<div style="font-size:13px;color:var(--text2)">참석한 벙이 없습니다.</div>':
    `<div style="border:0.5px solid var(--border);border-radius:var(--radius-lg);overflow-x:auto">
      <table style="min-width:400px"><thead><tr><th>날짜</th><th>벙 이름</th><th>구분</th><th>장소</th></tr></thead><tbody>
      ${attendedBungs.slice(0,20).map(b=>`<tr>
        <td style="color:var(--text2)">${formatDate(b.date)}</td><td><strong>${esc(b.name)}</strong></td>
        <td>${b.type==='번개'?'<span class="badge badge-bungae">번개</span>':'<span class="badge badge-jeongmo">정모</span>'}</td>
        <td style="color:var(--text2)">${esc(b.place||'-')}</td></tr>`).join('')}
      </tbody></table></div>`}
  </div>
  <div class="profile-card">
    <div class="flex-between" style="margin-bottom:10px">
      <div style="font-size:13px;font-weight:500">💌 롤링페이퍼</div>
      <button class="btn btn-sm btn-primary" onclick="openAddRollingMessage('${m.id}')"><i class="ti ti-pencil"></i> 메시지 남기기</button>
    </div>
    <div id="rolling-paper-list"><div style="font-size:13px;color:var(--text2)">불러오는 중...</div></div>
  </div>`;
  loadRollingMessages(m.id);
}

let tournaments = [];
let activeTournamentUnsub = null;
let activeTournamentData = null;
async function loadTournaments() {
  try {
    const snap = await getDocs(query(collection(db,'tournaments'), orderBy('createdAt','desc')));
    tournaments = snap.docs.map(d=>({id:d.id,...d.data()}));
  } catch(e) { tournaments = []; }
  renderTournamentsCard();
}

function renderTournamentsCard() {
  const el = document.getElementById('tournament-card-content');
  if (!el) return;
  const ongoing = tournaments.filter(t=>t.status==='voting');
  const done = tournaments.filter(t=>t.status==='done').slice(0,5);
  el.innerHTML = `
    ${ongoing.length===0?'<div style="font-size:13px;color:var(--text2);margin-bottom:10px">진행 중인 토너먼트가 없습니다.</div>':
    ongoing.map(t=>{
      const roundNames=['16강','8강','4강','결승'];
      const totalRounds=Math.log2(t.candidates.length);
      const roundLabel=roundNames[totalRounds-1-((totalRounds-1)-t.currentRound)]||`${t.currentRound+1}라운드`;
      return `<div style="display:flex;align-items:center;justify-content:space-between;background:var(--bg2);border-radius:var(--radius);padding:10px 12px;margin-bottom:8px;flex-wrap:wrap;gap:8px">
        <div style="min-width:0"><div style="font-size:13px;font-weight:500">🎶 ${esc(t.title)}</div><div style="font-size:11px;color:var(--text2);margin-top:2px">${roundLabel} 진행 중 · 후보 ${t.candidates.length}곡</div></div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button class="btn btn-sm btn-primary" onclick="openTournamentVote('${t.id}')">투표하기</button>
          ${isAdmin?`<button class="btn btn-sm" onclick="advanceTournamentRound('${t.id}')">다음 라운드</button>`:''}
        </div>
      </div>`;
    }).join('')}
    ${isAdmin?`<button class="btn btn-sm" onclick="openCreateTournament()"><i class="ti ti-plus"></i> 새 토너먼트 시작</button>`:''}
    ${done.length>0?`<div style="font-size:12px;font-weight:500;color:var(--text2);margin-top:14px;margin-bottom:6px">역대 우승곡</div>
    ${done.map(t=>`<div style="display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:0.5px solid var(--border)">
      <span style="font-size:18px">🏆</span>
      <div style="flex:1"><div style="font-size:13px;font-weight:500">${esc(t.winner?.songName||'-')}${t.winner?.artistName?` <span style="color:var(--text2);font-weight:400">- ${esc(t.winner.artistName)}</span>`:''}</div>
      <div style="font-size:11px;color:var(--text2)">${esc(t.title)}</div></div>
    </div>`).join('')}`:''}
  `;
}


let playgroundSubTab = 'idealcup';
function renderPlayground() {
  const el = document.getElementById('playground-content');
  if (!el) return;
  el.innerHTML = `
    <div class="flex" style="gap:8px;margin-bottom:14px;flex-wrap:wrap">
      <button class="btn btn-sm board-tab ${playgroundSubTab==='idealcup'?'active':''}" data-type="idealcup" onclick="switchPlaygroundTab('idealcup')"><i class="ti ti-trophy"></i> 이상형 월드컵</button>
      <button class="btn btn-sm board-tab ${playgroundSubTab==='tournament'?'active':''}" data-type="tournament" onclick="switchPlaygroundTab('tournament')"><i class="ti ti-music"></i> 노래 토너먼트</button>
      <button class="btn btn-sm board-tab ${playgroundSubTab==='karaoke'?'active':''}" data-type="karaoke" onclick="switchPlaygroundTab('karaoke')"><i class="ti ti-dice-5"></i> 노래방 도우미</button>
      <button class="btn btn-sm board-tab ${playgroundSubTab==='quiz'?'active':''}" data-type="quiz" onclick="switchPlaygroundTab('quiz')"><i class="ti ti-headphones"></i> 인트로 퀴즈</button>
    </div>
    <div id="playground-sub-content"></div>`;
  renderPlaygroundSubContent();
}

window.switchPlaygroundTab = function(tab) {
  playgroundSubTab = tab;
  document.querySelectorAll('#playground-content .board-tab').forEach(b => b.classList.toggle('active', b.dataset.type === tab));
  renderPlaygroundSubContent();
};

function stopQuizPlayer() {
  if (_quizPlayer) { try { _quizPlayer.destroy(); } catch (e) {} _quizPlayer = null; }
  _quiz = null;
}
function renderPlaygroundSubContent() {
  const el = document.getElementById('playground-sub-content');
  if (!el) return;
  stopQuizPlayer();
  if (playgroundSubTab === 'karaoke') { renderKaraoke(); return; }
  if (playgroundSubTab === 'quiz') { renderQuizHome(); return; }
  if (playgroundSubTab === 'idealcup') {
    loadIdealCups();
    return;
  }
  el.innerHTML = `<div class="hall-card"><h3>🎶 노래 토너먼트</h3>
    <div id="tournament-card-content"><div style="font-size:13px;color:var(--text2)">불러오는 중...</div></div>
  </div>`;
  loadTournaments();
}

function getUniqueSongPool() {
  const pool = getSongPool();
  const seen = new Set();
  const unique = [];
  pool.forEach(p=>{
    const key=(p.songName||'').trim().toLowerCase()+'|'+(p.artistName||'').trim().toLowerCase();
    if(!(p.songName||'').trim() || seen.has(key)) return;
    seen.add(key); unique.push(p);
  });
  return unique;
}

let _tnPool = [];
window.openCreateTournament = function() {
  if (!isAdmin) return;
  _tnPool = getUniqueSongPool().filter(p=>getYoutubeId(p.youtubeUrl));
  if (_tnPool.length<2) { alert('유튜브 링크가 등록된 추천곡이 2곡 이상 필요합니다. 플레이리스트나 노래 추천 게시판에서 곡 등록 시 유튜브 링크를 함께 입력해주세요.'); return; }
  openModal(`<div class="modal-title">🎶 노래 이상형월드컵 시작</div>
    <input type="text" id="tn-title" placeholder="토너먼트 이름 (예: 2026년 6월 이상형월드컵)" style="width:100%;margin-bottom:10px">
    <div style="font-size:12px;color:var(--text2);margin-bottom:8px">참가곡을 선택하세요. 선택한 개수 중 2의 거듭수(최대 16곡)로 잘라 진행됩니다. (유튜브 링크가 등록된 곡만 표시됩니다)</div>
    <div style="max-height:260px;overflow-y:auto;border:0.5px solid var(--border);border-radius:var(--radius);padding:8px;margin-bottom:14px">
      ${_tnPool.map((p,i)=>`<label style="display:flex;align-items:center;gap:8px;padding:6px 4px;font-size:13px">
        <input type="checkbox" class="tn-song-check" value="${i}">
        <span>${esc(p.songName)}${p.artistName?` <span style="color:var(--text2)">- ${esc(p.artistName)}</span>`:''}</span>
      </label>`).join('')}
    </div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button>
    <button class="btn btn-primary" onclick="createTournamentConfirm()">시작</button></div>`);
};

window.createTournamentConfirm = async function() {
  const title = document.getElementById('tn-title').value.trim() || '노래 이상형월드컵';
  const checked = [...document.querySelectorAll('.tn-song-check:checked')].map(c=>parseInt(c.value));
  if (checked.length<2) { alert('2곡 이상 선택해주세요.'); return; }
  let selected = checked.map(i=>_tnPool[i]);
  for (let i=selected.length-1;i>0;i--) { const j=Math.floor(Math.random()*(i+1)); [selected[i],selected[j]]=[selected[j],selected[i]]; }
  let bracketSize=1;
  while (bracketSize*2<=selected.length && bracketSize*2<=16) bracketSize*=2;
  selected = selected.slice(0,bracketSize);
  const round0 = [];
  for (let i=0;i<selected.length;i+=2) {
    round0.push({a:{songName:selected[i].songName,artistName:selected[i].artistName||'',youtubeUrl:selected[i].youtubeUrl||''}, b:{songName:selected[i+1].songName,artistName:selected[i+1].artistName||'',youtubeUrl:selected[i+1].youtubeUrl||''}, votes:{}});
  }
  try {
    await addDoc(collection(db,'tournaments'), {
      title, candidates: selected.map(s=>({songName:s.songName,artistName:s.artistName||'',youtubeUrl:s.youtubeUrl||''})),
      rounds:[{matches:round0}], currentRound:0, status:'voting', winner:null, createdAt: serverTimestamp()
    });
    closeModal();
    loadTournaments();
  } catch(e) { alert('토너먼트 생성 중 오류가 발생했습니다: ' + e.message); }
};

window.openTournamentVote = function(id) {
  if (activeTournamentUnsub) { activeTournamentUnsub(); activeTournamentUnsub=null; }
  activeTournamentUnsub = onSnapshot(doc(db,'tournaments',id), snap=>{
    if (!snap.exists()) return;
    activeTournamentData = {id:snap.id, ...snap.data()};
    renderTournamentVoteModal();
  });
};

function renderTournamentVoteModal() {
  const t = activeTournamentData;
  if (!t) return;
  const round = (t.rounds[t.currentRound] || {}).matches || [];
  const totalRounds = Math.log2(t.candidates.length);
  const remaining = totalRounds - t.currentRound;
  const roundNames = {1:'결승',2:'4강',3:'8강',4:'16강'};
  const roundLabel = roundNames[remaining] || `${t.currentRound+1}라운드`;
  const myUid = currentUser ? currentUser.uid : null;
  const html = `<div class="modal-title">🎶 ${esc(t.title)} · ${roundLabel}</div>
    <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px">
    ${round.map((match,mi)=>{
      const votesA = Object.values(match.votes||{}).filter(v=>v==='a').length;
      const votesB = Object.values(match.votes||{}).filter(v=>v==='b').length;
      const myVote = myUid ? (match.votes||{})[myUid] : null;
      return `<div style="border:0.5px solid var(--border);border-radius:var(--radius-lg);padding:10px">
        <div style="display:flex;align-items:center;gap:8px">
          <div style="flex:1;display:flex;flex-direction:column;gap:4px">
            <button class="btn btn-sm" style="text-align:left;${myVote==='a'?'background:var(--info-bg);border-color:var(--info)':''}" onclick="castTournamentVote('${t.id}',${mi},'a')">
              ${esc(match.a.songName)}${match.a.artistName?` <span style="color:var(--text2);font-size:11px">- ${esc(match.a.artistName)}</span>`:''}<br><span style="font-size:11px;color:var(--text2)">${votesA}표</span>
            </button>
            ${match.a.youtubeUrl?`<button class="btn btn-sm" style="font-size:11px" onclick="toggleTournamentPlayer('tn-yt-${mi}a','${getYoutubeId(match.a.youtubeUrl)}')"><i class="ti ti-player-play"></i> 들어보기</button><div id="tn-yt-${mi}a"></div>`:''}
          </div>
          <span style="font-size:11px;color:var(--text2)">VS</span>
          <div style="flex:1;display:flex;flex-direction:column;gap:4px">
            <button class="btn btn-sm" style="text-align:left;${myVote==='b'?'background:var(--info-bg);border-color:var(--info)':''}" onclick="castTournamentVote('${t.id}',${mi},'b')">
              ${esc(match.b.songName)}${match.b.artistName?` <span style="color:var(--text2);font-size:11px">- ${esc(match.b.artistName)}</span>`:''}<br><span style="font-size:11px;color:var(--text2)">${votesB}표</span>
            </button>
            ${match.b.youtubeUrl?`<button class="btn btn-sm" style="font-size:11px" onclick="toggleTournamentPlayer('tn-yt-${mi}b','${getYoutubeId(match.b.youtubeUrl)}')"><i class="ti ti-player-play"></i> 들어보기</button><div id="tn-yt-${mi}b"></div>`:''}
          </div>
        </div>
      </div>`;
    }).join('')}
    </div>
    <div style="font-size:11px;color:var(--text2);margin-bottom:10px">곡을 클릭해서 투표하세요. 다시 클릭하면 투표를 바꿀 수 있습니다.</div>
    <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeTournamentVoteModal()">닫기</button></div>`;
  openModal(html);
}

window.toggleTournamentPlayer = function(containerId, videoId) {
  const el = document.getElementById(containerId);
  if (!el) return;
  const wasOpen = !!el.innerHTML;
  // 다른 곡이 재생 중이면 먼저 정지 (여러 곡 동시 재생 방지)
  document.querySelectorAll('[id^="tn-yt-"]').forEach(other => {
    if (other.id !== containerId) other.innerHTML = '';
  });
  if (wasOpen) { el.innerHTML = ''; return; }
  el.innerHTML = `<iframe width="100%" height="160" src="https://www.youtube.com/embed/${videoId}?autoplay=1" title="YouTube player" style="border:none;border-radius:var(--radius);margin-top:4px" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
};

window.castTournamentVote = async function(id, matchIdx, choice) {
  if (!currentUser) { requireLogin('투표하려면 로그인이 필요합니다.'); return; }
  const t = activeTournamentData;
  if (!t || t.id!==id) return;
  const rounds = JSON.parse(JSON.stringify(t.rounds));
  const match = rounds[t.currentRound].matches[matchIdx];
  if (!match.votes) match.votes={};
  match.votes[currentUser.uid] = choice;
  try { await updateDoc(doc(db,'tournaments',id), {rounds}); }
  catch(e) { alert('투표 중 오류가 발생했습니다: ' + e.message); }
};

window.closeTournamentVoteModal = function() {
  if (activeTournamentUnsub) { activeTournamentUnsub(); activeTournamentUnsub=null; }
  activeTournamentData = null;
  closeModal();
};

window.advanceTournamentRound = async function(id) {
  if (!isAdmin) return;
  if (!confirm('현재 라운드 투표를 마감하고 다음 라운드로 진행할까요?')) return;
  const tdoc = await getDoc(doc(db,'tournaments',id));
  if (!tdoc.exists()) return;
  const t = {id:tdoc.id, ...tdoc.data()};
  const round = t.rounds[t.currentRound].matches;
  const winners = round.map(match=>{
    const votesA = Object.values(match.votes||{}).filter(v=>v==='a').length;
    const votesB = Object.values(match.votes||{}).filter(v=>v==='b').length;
    if (votesA===votesB) return Math.random()<0.5?match.a:match.b;
    return votesA>votesB?match.a:match.b;
  });
  try {
    if (winners.length===1) {
      await updateDoc(doc(db,'tournaments',id), {status:'done', winner: winners[0]});
      alert(`🏆 우승곡: ${winners[0].songName}`);
    } else {
      const nextRound=[];
      for (let i=0;i<winners.length;i+=2) nextRound.push({a:winners[i], b:winners[i+1], votes:{}});
      const rounds=[...t.rounds, {matches:nextRound}];
      await updateDoc(doc(db,'tournaments',id), {rounds, currentRound: t.currentRound+1});
    }
    loadTournaments();
  } catch(e) { alert('라운드 진행 중 오류가 발생했습니다: ' + e.message); }
};


// ── 노래방 도우미 ─────────────────────────────────────────────────────
// 오늘 참가자로 부를 순서 정하기 · 룰렛으로 한 명 뽑기 · 팀 나누기 · "오늘 뭐 부르지?" 곡 뽑기
let _kh = null; // { people:[{id?, name}], order, teams, teamCount, pick, song }
function khInitPeople() {
  const today = todayStr();
  const todays = bungs.filter(b => b.date === today);
  const recent = todays.length ? todays : [...heldBungsSorted()].reverse().slice(0, 1);
  const ids = [...new Set(recent.flatMap(b => [...(b.attendees||[]), ...(b.rsvp||[])]))];
  return ids.map(id => members.find(m => m.id === id)).filter(Boolean).map(m => ({ id:m.id, name:m.name }));
}
function khState() {
  if (!_kh) _kh = { people: khInitPeople(), order:null, teams:null, teamCount:2, pick:null, song:null, songPool:'mine', withSinger:true };
  return _kh;
}
function renderKaraoke() {
  const el = document.getElementById('playground-sub-content');
  if (!el) return;
  const k = khState();
  const others = sortMembersByName(members.filter(m => !k.people.some(p => p.id === m.id)));
  const sigCount = k.people.reduce((s, p) => s + (members.find(m => m.id === p.id)?.signatureSongs || []).length, 0);
  el.innerHTML = `
  <div class="hall-card"><h3>👥 오늘 참가자 <span style="font-size:12px;font-weight:400;color:var(--text2)">${k.people.length}명</span></h3>
    <div class="tag-area">${k.people.map((p, i) => `<span class="attendee-tag${p.id ? '' : ' guest'}">${esc(p.name)}<span class="tag-x" onclick="khRemove(${i})" title="빼기">×</span></span>`).join('') || '<span class="tag-empty">참가자를 추가해주세요</span>'}</div>
    <div class="flex" style="gap:6px;flex-wrap:wrap">
      <select onchange="if(this.value)khAdd(this.value)" style="flex:1;min-width:140px;width:auto"><option value="">+ 회원 추가</option>${others.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select>
      <input type="text" id="kh-guest" placeholder="게스트 이름" style="flex:1;min-width:110px;width:auto" onkeydown="if(event.key==='Enter')khAddGuest()">
      <button class="btn btn-sm" onclick="khAddGuest()">추가</button>
      <button class="btn btn-sm" onclick="khReset()" title="오늘(또는 최근) 벙 참석자로 다시 채우기">벙 명단 불러오기</button>
    </div>
  </div>
  <div class="kh-grid">
    <div class="hall-card" style="margin:0"><h3>🎯 부를 순서</h3>
      <div id="kh-order" class="kh-order">${k.order ? k.order.map((n, i) => `<div><b>${i+1}</b>${esc(n)}</div>`).join('') : '<div class="kh-empty">버튼을 누르면 순서를 랜덤으로 정해요</div>'}</div>
      <button class="btn btn-primary" style="width:100%;margin-top:10px" onclick="khShuffleOrder()" ${k.people.length < 2 ? 'disabled' : ''}>🔀 순서 정하기</button>
    </div>
    <div class="hall-card" style="margin:0"><h3>🎡 한 명 뽑기</h3>
      <div class="kh-wheel-wrap"><canvas id="kh-wheel" width="300" height="300"></canvas><div class="kh-pointer">▼</div></div>
      <div id="kh-pick" class="kh-pick">${k.pick ? `🎤 ${esc(k.pick)}` : ''}</div>
      <button class="btn btn-primary" style="width:100%;margin-top:8px" id="kh-spin-btn" onclick="khSpin()" ${k.people.length < 2 ? 'disabled' : ''}>룰렛 돌리기</button>
    </div>
    <div class="hall-card" style="margin:0"><h3>🤝 팀 나누기</h3>
      <div class="flex" style="gap:6px;margin-bottom:10px">${[2,3,4].map(n => `<button class="btn btn-sm board-tab ${k.teamCount===n?'active':''}" onclick="khSetTeams(${n})">${n}팀</button>`).join('')}</div>
      <div class="kh-teams">${k.teams ? k.teams.map((t, i) => `<div><div class="kh-team-name">${['🔴','🔵','🟢','🟡'][i]} ${i+1}팀</div>${t.map(n => `<div>${esc(n)}</div>`).join('')}</div>`).join('') : '<div class="kh-empty">버튼을 누르면 인원을 고르게 나눠요</div>'}</div>
      <button class="btn btn-primary" style="width:100%;margin-top:10px" onclick="khMakeTeams()" ${k.people.length < 2 ? 'disabled' : ''}>팀 나누기</button>
    </div>
    <div class="hall-card" style="margin:0"><h3>🎵 오늘 뭐 부르지?</h3>
      <div class="flex" style="gap:6px;margin-bottom:8px;flex-wrap:wrap">
        <button class="btn btn-sm board-tab ${k.songPool==='mine'?'active':''}" onclick="khSongPool('mine')">참가자 애창곡 (${sigCount})</button>
        <button class="btn btn-sm board-tab ${k.songPool==='all'?'active':''}" onclick="khSongPool('all')">추천곡 전체 (${khAllSongs().length})</button>
      </div>
      <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text2);margin-bottom:8px"><input type="checkbox" ${k.withSinger?'checked':''} onchange="_kh.withSinger=this.checked"> 부를 사람도 같이 뽑기</label>
      <div id="kh-song" class="kh-song">${k.song ? khSongHtml(k.song) : '<div class="kh-empty">애창곡은 회원 프로필의 "내 프로필 수정"에서 등록할 수 있어요</div>'}</div>
      <button class="btn btn-primary" style="width:100%;margin-top:10px" onclick="khPickSong()">🎲 곡 뽑기</button>
    </div>
  </div>`;
  drawKaraokeWheel(0);
}
window.khAdd = function(id) { const m = members.find(x => x.id === id); if (m && !_kh.people.some(p => p.id === id)) _kh.people.push({ id, name:m.name }); renderKaraoke(); };
window.khAddGuest = function() { const v = document.getElementById('kh-guest').value.trim(); if (!v) return; _kh.people.push({ name:v.slice(0, 20) }); renderKaraoke(); };
window.khRemove = function(i) { _kh.people.splice(i, 1); renderKaraoke(); };
window.khReset = function() { _kh.people = khInitPeople(); _kh.order = _kh.teams = null; _kh.pick = null; renderKaraoke(); if (!_kh.people.length) toast('오늘·최근 벙 참석자가 없어요. 직접 추가해주세요', 'info'); };
window.khSetTeams = function(n) { _kh.teamCount = n; _kh.teams = null; renderKaraoke(); };
window.khSongPool = function(v) { _kh.songPool = v; renderKaraoke(); };
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

window.khShuffleOrder = function() {
  const names = _kh.people.map(p => p.name);
  const box = document.getElementById('kh-order');
  const final = shuffleArray(names);
  const finish = () => { _kh.order = final; renderKaraoke(); toast(`첫 번째는 ${final[0]}! 🎤`); };
  if (reduceMotion()) return finish();
  let n = 0;
  const t = setInterval(() => {
    if (!box.isConnected) { clearInterval(t); return; }
    box.innerHTML = shuffleArray(names).map((x, i) => `<div class="spinning"><b>${i+1}</b>${esc(x)}</div>`).join('');
    if (++n > 14) { clearInterval(t); finish(); }
  }, 80);
};
window.khMakeTeams = function() {
  const names = shuffleArray(_kh.people.map(p => p.name));
  const n = Math.min(_kh.teamCount, names.length);
  const teams = Array.from({ length:n }, () => []);
  names.forEach((x, i) => teams[i % n].push(x));
  _kh.teams = teams;
  renderKaraoke();
};

const KH_COLORS = ['#7C9CFF','#FF6B8B','#F5C451','#5EE6B0','#C084FC','#FF9F43','#4FD1C5','#F687B3'];
function drawKaraokeWheel(rot) {
  const c = document.getElementById('kh-wheel');
  if (!c) return;
  const x = c.getContext('2d'), names = _kh.people.map(p => p.name), n = names.length, R = 145, cx = 150, cy = 150;
  x.clearRect(0, 0, 300, 300);
  if (!n) { x.fillStyle = getComputedStyle(document.body).getPropertyValue('--bg2') || '#eee'; x.beginPath(); x.arc(cx, cy, R, 0, Math.PI*2); x.fill(); return; }
  const seg = Math.PI * 2 / n;
  names.forEach((name, i) => {
    const a0 = rot + i * seg - Math.PI / 2;
    x.beginPath(); x.moveTo(cx, cy); x.arc(cx, cy, R, a0, a0 + seg); x.closePath();
    x.fillStyle = KH_COLORS[i % KH_COLORS.length]; x.fill();
    x.strokeStyle = 'rgba(255,255,255,.7)'; x.lineWidth = 2; x.stroke();
    x.save(); x.translate(cx, cy); x.rotate(a0 + seg / 2);
    x.fillStyle = '#1a1440'; x.font = `600 ${n > 10 ? 11 : 14}px system-ui,sans-serif`; x.textAlign = 'right';
    x.fillText(name.length > 7 ? name.slice(0, 6) + '…' : name, R - 12, 5);
    x.restore();
  });
  x.beginPath(); x.arc(cx, cy, 22, 0, Math.PI*2); x.fillStyle = '#fff'; x.fill();
  x.font = '20px system-ui'; x.textAlign = 'center'; x.fillText('🎤', cx, cy + 7);
}
window.khSpin = function() {
  const n = _kh.people.length;
  if (n < 2) return;
  const btn = document.getElementById('kh-spin-btn');
  btn.disabled = true;
  const winner = Math.floor(Math.random() * n), seg = Math.PI * 2 / n;
  // 포인터(위쪽)에 winner 칸 가운데가 오도록: rot + winner*seg + seg/2 = 2πk
  const target = Math.PI * 2 * (5 + Math.floor(Math.random() * 3)) - (winner * seg + seg / 2) + (Math.random() - 0.5) * seg * 0.6;
  const done = () => { _kh.pick = _kh.people[winner].name; const el = document.getElementById('kh-pick'); if (el) { el.innerHTML = `🎤 ${esc(_kh.pick)}`; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); } if (btn.isConnected) btn.disabled = false; };
  if (reduceMotion()) { drawKaraokeWheel(target); return done(); }
  const start = performance.now(), dur = 4200;
  const tick = now => {
    const t = Math.min(1, (now - start) / dur);
    drawKaraokeWheel(target * (1 - Math.pow(1 - t, 4)));
    if (t < 1 && document.getElementById('kh-wheel')) requestAnimationFrame(tick); else done();
  };
  requestAnimationFrame(tick);
};

function khAllSongs() {
  const seen = new Set();
  return getSongPool().filter(s => { const k = normName(s.songName) + '|' + normName(s.artistName); if (seen.has(k)) return false; seen.add(k); return true; });
}
function khSongHtml(s) {
  const yt = s.youtubeUrl && getYoutubeId(s.youtubeUrl) ? s.youtubeUrl : `https://www.youtube.com/results?search_query=${encodeURIComponent(`${s.songName} ${s.artistName||''} 노래방`)}`;
  return `${s.singer ? `<div class="kh-singer">🎤 ${esc(s.singer)}</div>` : ''}<div class="kh-song-title">${esc(s.songName)}</div><div style="font-size:12px;color:var(--text2)">${esc(s.artistName||'')}${s.from ? ` · ${esc(s.from)}` : ''}</div>
    <a href="${esc(yt)}" target="_blank" rel="noopener" class="btn btn-sm" style="margin-top:8px;display:inline-flex"><i class="ti ti-brand-youtube"></i> 유튜브에서 듣기</a>`;
}
window.khPickSong = function() {
  const k = _kh;
  let pool = [];
  if (k.songPool === 'mine') {
    k.people.forEach(p => { const m = members.find(x => x.id === p.id); (m?.signatureSongs || []).forEach(s => pool.push({ songName:s.song, artistName:s.artist, youtubeUrl:s.youtubeUrl||'', from:`${m.name}의 애창곡`, owner:p.name })); });
    if (!pool.length) { toast('참가자 중 애창곡을 등록한 사람이 없어서 추천곡 전체에서 뽑을게요', 'info'); pool = khAllSongs(); }
  } else pool = khAllSongs();
  if (!pool.length) { alert('뽑을 노래가 없어요. 노래 추천 게시판에 곡을 올리거나 애창곡을 등록해주세요.'); return; }
  const s = { ...pool[Math.floor(Math.random() * pool.length)] };
  if (k.withSinger && k.people.length) s.singer = s.owner && Math.random() < 0.5 ? s.owner : k.people[Math.floor(Math.random() * k.people.length)].name;
  k.song = s;
  const box = document.getElementById('kh-song');
  if (!box || reduceMotion()) return renderKaraoke();
  let n = 0;
  const t = setInterval(() => {
    if (!box.isConnected) { clearInterval(t); return; }
    const r = pool[Math.floor(Math.random() * pool.length)];
    box.innerHTML = `<div class="kh-song-title spinning">${esc(r.songName)}</div>`;
    if (++n > 10) { clearInterval(t); renderKaraoke(); }
  }, 70);
};

// ── 애창곡(18번) ──
function parseSignatureSongs(text) {
  return String(text || '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, 10).map(l => {
    const url = (l.match(/https?:\/\/\S+/) || [''])[0];
    const rest = l.replace(url, '').trim();
    // "노래 - 가수" (띄어쓴 - 우선, 없으면 붙여 쓴 - 나 /)
    const m = rest.match(/^(.*?)\s+[-–—\/]\s+(.*)$/) || rest.match(/^(.*?)\s*[–—\/]\s*(.*)$/) || rest.match(/^(.*?)\s*-\s*([^-]+)$/);
    const song = m ? m[1] : rest, artist = m ? m[2] : '';
    return { song:song.trim().slice(0, 60), artist:artist.trim().slice(0, 40), youtubeUrl: getYoutubeId(url) ? url : '' };
  }).filter(s => s.song);
}
function signatureSongsText(m) { return (m.signatureSongs || []).map(s => [s.song, s.artist].filter(Boolean).join(' - ') + (s.youtubeUrl ? ' ' + s.youtubeUrl : '')).join('\n'); }

// ── 노래 인트로 퀴즈 ────────────────────────────────────────────────
// 유튜브 링크가 있는 노래(플레이리스트·추천곡·애창곡)의 앞부분 몇 초만 듣고 맞히기
let _quiz = null, _ytApi = null, _quizPlayer = null;
const QUIZ_POINTS = { 1:3, 3:2, 5:1.5, 10:1 };
function quizPool() {
  const seen = new Set(), out = [];
  const add = (song, artist, url) => { const vid = getYoutubeId(url || ''); if (!vid || !song || seen.has(vid)) return; seen.add(vid); out.push({ song:String(song).trim(), artist:String(artist||'').trim(), vid }); };
  playlist.forEach(p => add(p.songName, p.artistName, p.youtubeUrl));
  posts.filter(p => p.type === 'song').forEach(p => add(p.songName, p.artistName, p.youtubeUrl));
  members.forEach(m => (m.signatureSongs || []).forEach(s => add(s.song, s.artist, s.youtubeUrl)));
  return out;
}
function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (_ytApi) return _ytApi;
  _ytApi = new Promise((res, rej) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (prev) prev(); res(window.YT); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { _ytApi = null; rej(new Error('유튜브를 불러오지 못했어요')); };
    document.head.appendChild(s);
    setTimeout(() => { if (!(window.YT && window.YT.Player)) { _ytApi = null; rej(new Error('유튜브 응답이 없어요. 인터넷 연결을 확인해주세요')); } }, 15000);
  });
  return _ytApi;
}

async function renderQuizHome() {
  const el = document.getElementById('playground-sub-content');
  if (!el) return;
  if (_quizPlayer) { try { _quizPlayer.destroy(); } catch (e) {} _quizPlayer = null; }
  _quiz = null;
  const pool = quizPool();
  const cfg = (() => { try { return JSON.parse(localStorage.getItem('kiku-quiz-cfg') || '{}'); } catch (e) { return {}; } })();
  const sel = (name, opts, cur) => opts.map(([v, l]) => `<button class="btn btn-sm board-tab ${String(cur)===String(v)?'active':''}" onclick="setQuizCfg('${name}','${v}')">${l}</button>`).join('');
  const c = { mode:cfg.mode || 'solo', count:+cfg.count || 10, clip:+cfg.clip || 3, start:cfg.start || 'intro' };
  el.innerHTML = `<div class="hall-card"><h3>🎧 노래 인트로 퀴즈</h3>
    <div style="font-size:13px;color:var(--text2);line-height:1.7;margin-bottom:12px">노래 앞부분을 몇 초만 듣고 제목을 맞혀보세요! 문제는 플레이리스트·노래 추천 게시판·회원 애창곡 중 <b>유튜브 링크가 있는 노래 ${pool.length}곡</b>에서 나와요.</div>
    ${pool.length < 4 ? `<div class="alert alert-warning"><i class="ti ti-alert-triangle"></i>유튜브 링크가 있는 노래가 4곡 이상 있어야 퀴즈를 할 수 있어요. 노래 추천 게시판에 유튜브 링크와 함께 곡을 올려주세요.</div>` : `
    <div class="quiz-cfg"><span>방식</span><div class="flex" style="gap:6px;flex-wrap:wrap">${sel('mode', [['solo','🙋 혼자 풀기 (4지선다)'], ['party','🎉 다같이 (정답 외치기)']], c.mode)}</div></div>
    <div class="quiz-cfg"><span>문제 수</span><div class="flex" style="gap:6px">${sel('count', [[5,'5'], [10,'10'], [15,'15']], c.count)}</div></div>
    <div class="quiz-cfg"><span>듣는 시간</span><div class="flex" style="gap:6px;flex-wrap:wrap">${sel('clip', [[1,'1초 (3점)'], [3,'3초 (2점)'], [5,'5초 (1.5점)'], [10,'10초 (1점)']], c.clip)}</div></div>
    <div class="quiz-cfg"><span>시작 위치</span><div class="flex" style="gap:6px">${sel('start', [['intro','처음부터'], ['hook','1분 지점 (후렴 근처)']], c.start)}</div></div>
    <button class="btn btn-primary" style="width:100%;margin-top:8px" onclick="startQuiz()">▶ 퀴즈 시작</button>`}
  </div>
  <div class="hall-card"><h3>🏆 퀴즈 명예의 전당</h3><div id="quiz-board" style="font-size:13px;color:var(--text2)">불러오는 중...</div></div>`;
  loadQuizBoard();
}
window.renderQuizHome = renderQuizHome;
window.setQuizCfg = function(k, v) {
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('kiku-quiz-cfg') || '{}'); } catch (e) {}
  cfg[k] = v;
  try { localStorage.setItem('kiku-quiz-cfg', JSON.stringify(cfg)); } catch (e) {}
  renderQuizHome();
};
async function loadQuizBoard() {
  const el = document.getElementById('quiz-board');
  if (!el) return;
  let list = [];
  try { list = (await getDocs(collection(db, 'quizScores'))).docs.map(d => d.data()).sort((a,b) => (b.best||0) - (a.best||0)).slice(0, 10); } catch (e) {}
  if (!document.getElementById('quiz-board')) return;
  el.innerHTML = list.length ? list.map((s, i) => `<div style="display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:0.5px solid var(--border);color:var(--text)">
      <span style="width:24px;text-align:center">${['🥇','🥈','🥉'][i] || i+1}</span><span style="flex:1;font-weight:500">${esc(resolveAuthorName(s.uid, s.name))}</span>
      <span style="font-size:12px;color:var(--text2)">${s.plays||1}판</span><b style="color:var(--warn)">${s.best}점</b></div>`).join('')
    : '아직 기록이 없어요. 혼자 풀기로 첫 기록을 남겨보세요!';
}

window.startQuiz = async function() {
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('kiku-quiz-cfg') || '{}'); } catch (e) {}
  const pool = shuffleArray(quizPool());
  const count = Math.min(+cfg.count || 10, pool.length);
  _quiz = { mode:cfg.mode || 'solo', clip:+cfg.clip || 3, startAt:cfg.start === 'hook' ? 60 : 0, rounds:pool.slice(0, count).map(song => ({ song })), spare:pool.slice(count), all:pool, idx:0, score:0, correct:0, answered:false, played:false, party:{} };
  _quiz.rounds.forEach(r => r.choices = quizChoices(r.song, pool));
  const el = document.getElementById('playground-sub-content');
  el.innerHTML = `<div class="hall-card quiz-card">
    <div class="quiz-player-wrap"><div id="quiz-player"></div><div class="quiz-cover" id="quiz-cover"><div class="quiz-eq"><i></i><i></i><i></i><i></i><i></i></div><div id="quiz-cover-text">유튜브 준비 중...</div></div></div>
    <div id="quiz-stage"></div></div>`;
  try {
    const YT = await loadYouTubeApi();
    await new Promise((res, rej) => {
      _quizPlayer = new YT.Player('quiz-player', {
        width:'100%', height:'100%',
        playerVars:{ controls:0, disablekb:1, modestbranding:1, rel:0, playsinline:1, fs:0, iv_load_policy:3 },
        events:{ onReady:() => res(), onStateChange:onQuizState, onError:onQuizError },
      });
      setTimeout(() => rej(new Error('유튜브 플레이어를 준비하지 못했어요')), 15000);
    });
  } catch (e) {
    document.getElementById('quiz-stage').innerHTML = `<div class="alert alert-warning">${esc(e.message)}</div><button class="btn" onclick="renderQuizHome()">돌아가기</button>`;
    return;
  }
  renderQuizRound();
};
function quizChoices(song, pool) {
  const key = s => normName(s.song);
  const others = shuffleArray(pool.filter(s => key(s) !== key(song)));
  const picked = [];
  others.forEach(s => { if (picked.length < 3 && !picked.some(p => key(p) === key(s))) picked.push(s); });
  return shuffleArray([song, ...picked]);
}
function quizCover(on, text) {
  const c = document.getElementById('quiz-cover');
  if (!c) return;
  c.classList.toggle('off', !on);
  if (text != null) document.getElementById('quiz-cover-text').textContent = text;
}
function renderQuizRound() {
  const q = _quiz, st = document.getElementById('quiz-stage');
  if (!q || !st) return;
  if (q.idx >= q.rounds.length) return finishQuiz();
  const r = q.rounds[q.idx];
  q.answered = false; q.played = false;
  quizCover(true, `${q.clip}초 듣고 맞혀보세요`);
  try { _quizPlayer.stopVideo(); } catch (e) {}
  const head = `<div class="flex-between" style="margin:12px 0 10px"><b>${q.idx + 1} / ${q.rounds.length}번 문제</b>${q.mode === 'solo' ? `<span style="color:var(--warn);font-weight:600">${q.score}점</span>` : ''}</div>`;
  const players = (_kh?.people || []);
  st.innerHTML = head + `<button class="btn btn-primary quiz-play-btn" id="quiz-play" onclick="playQuizClip()">▶ ${q.clip}초 듣기</button>
    <div id="quiz-hint" class="settle-hint" style="text-align:center"></div>
    ${q.mode === 'solo'
      ? `<div class="quiz-choices">${r.choices.map((c, i) => `<button class="quiz-choice" data-i="${i}" onclick="answerQuiz(${i})"><b>${esc(c.song)}</b><small>${esc(c.artist)}</small></button>`).join('')}</div>`
      : `<div id="quiz-reveal"></div><button class="btn" style="width:100%;margin-top:10px" id="quiz-reveal-btn" onclick="revealQuiz()">🙈 정답 공개</button>
         ${players.length ? `<div class="settle-hint" style="margin-top:10px">맞힌 사람을 눌러 점수 주기 (노래방 도우미 참가자)</div><div class="flex" style="gap:6px;flex-wrap:wrap;margin-top:6px">${players.map(p => `<button class="btn btn-sm party-btn" data-pname="${esc(p.name)}" onclick="partyPoint(${jsArg(p.name)})">${esc(p.name)} <b>${q.party[p.name]||0}</b></button>`).join('')}</div>` : ''}`}
    <div class="flex" style="justify-content:space-between;margin-top:12px"><button class="btn btn-sm" onclick="if(confirm('퀴즈를 그만할까요?'))renderQuizHome()">그만하기</button><button class="btn btn-sm" id="quiz-next" onclick="nextQuizRound()" style="visibility:hidden">다음 문제 →</button></div>`;
}
let _quizClipTimer = null, _quizPlayWatch = null;
window.playQuizClip = function() {
  const q = _quiz;
  if (!q || !_quizPlayer) return;
  const r = q.rounds[q.idx];
  clearTimeout(_quizClipTimer); clearTimeout(_quizPlayWatch);
  q.clipStarted = false;
  if (!q.answered) quizCover(true, '🎵 듣는 중...');
  try {
    if (!q.played || q.loadedVid !== r.song.vid) { _quizPlayer.loadVideoById({ videoId:r.song.vid, startSeconds:q.startAt }); q.loadedVid = r.song.vid; }
    else { _quizPlayer.seekTo(q.startAt, true); _quizPlayer.playVideo(); }
  } catch (e) {}
  q.played = true;
  const btn = document.getElementById('quiz-play');
  if (btn) btn.textContent = `🔁 한 번 더 듣기 (${q.clip}초)`;
  // 아이폰 등에서 자동 재생이 막히면 가려진 영상을 직접 한 번 눌러야 함
  _quizPlayWatch = setTimeout(() => { if (!q.clipStarted) { const h = document.getElementById('quiz-hint'); if (h) h.textContent = '소리가 안 나오면 위 검은 화면을 한 번 눌러주세요'; } }, 2500);
};
function onQuizState(e) {
  const q = _quiz;
  if (!q || e.data !== 1 || q.clipStarted) return; // 1 = 재생 시작
  q.clipStarted = true;
  const h = document.getElementById('quiz-hint'); if (h) h.textContent = '';
  if (q.answered) return; // 정답 공개 뒤에는 끝까지 듣기
  clearTimeout(_quizClipTimer);
  _quizClipTimer = setTimeout(() => { try { if (!_quiz?.answered) _quizPlayer.pauseVideo(); } catch (er) {} if (!_quiz?.answered) quizCover(true, '어떤 노래일까요?'); }, q.clip * 1000);
}
function onQuizError() {
  const q = _quiz;
  if (!q) return;
  // 퍼가기가 막힌 영상 등 → 다른 곡으로 교체
  const spare = q.spare.shift();
  toast(spare ? '재생할 수 없는 영상이라 다른 곡으로 바꿨어요' : '재생할 수 없는 영상이라 건너뛸게요', 'info');
  if (spare) { q.rounds[q.idx] = { song:spare, choices:quizChoices(spare, q.all) }; renderQuizRound(); }
  else { q.rounds.splice(q.idx, 1); renderQuizRound(); }
}
window.answerQuiz = function(i) {
  const q = _quiz;
  if (!q || q.answered) return;
  q.answered = true;
  const r = q.rounds[q.idx], ok = r.choices[i].vid === r.song.vid;
  if (ok) { q.correct++; q.score += QUIZ_POINTS[q.clip] || 1; }
  document.querySelectorAll('.quiz-choice').forEach(b => {
    const c = r.choices[+b.dataset.i];
    b.disabled = true;
    if (c.vid === r.song.vid) b.classList.add('right'); else if (+b.dataset.i === i) b.classList.add('wrong');
  });
  quizShowAnswer(ok ? '⭕ 정답!' : '❌ 아쉬워요');
};
window.revealQuiz = function() {
  const q = _quiz;
  if (!q || q.answered) return;
  q.answered = true;
  const r = q.rounds[q.idx];
  const el = document.getElementById('quiz-reveal');
  if (el) el.innerHTML = `<div class="quiz-answer"><b>${esc(r.song.song)}</b><small>${esc(r.song.artist)}</small></div>`;
  document.getElementById('quiz-reveal-btn')?.remove();
  quizShowAnswer('🎉 정답 공개');
};
window.partyPoint = function(name) {
  _quiz.party[name] = (_quiz.party[name] || 0) + 1;
  document.querySelectorAll('.party-btn').forEach(b => { b.querySelector('b').textContent = _quiz.party[b.dataset.pname] || 0; });
};
function quizShowAnswer(label) {
  clearTimeout(_quizClipTimer);
  quizCover(false);
  try { _quizPlayer.playVideo(); } catch (e) {}
  const n = document.getElementById('quiz-next');
  if (n) { n.style.visibility = 'visible'; n.textContent = _quiz.idx + 1 >= _quiz.rounds.length ? '결과 보기 →' : '다음 문제 →'; }
  const h = document.getElementById('quiz-hint'); if (h) h.textContent = label;
}
window.nextQuizRound = function() { if (!_quiz) return; _quiz.idx++; renderQuizRound(); };
async function finishQuiz() {
  const q = _quiz, st = document.getElementById('quiz-stage');
  try { _quizPlayer.stopVideo(); } catch (e) {}
  quizCover(true, '🎉 끝!');
  if (q.mode === 'party') {
    const ranking = Object.entries(q.party).sort((a,b) => b[1] - a[1]);
    st.innerHTML = `<div style="text-align:center;margin:14px 0"><div style="font-size:40px">🎉</div><div style="font-size:18px;font-weight:700">${q.rounds.length}곡 끝!</div></div>
      ${ranking.length ? ranking.map(([n, v], i) => `<div style="display:flex;gap:10px;padding:6px 0;border-bottom:0.5px solid var(--border)"><span>${['🥇','🥈','🥉'][i]||i+1}</span><b style="flex:1">${esc(n)}</b><span>${v}곡</span></div>`).join('') : ''}
      <div class="flex" style="justify-content:center;gap:8px;margin-top:14px"><button class="btn" onclick="renderQuizHome()">처음으로</button><button class="btn btn-primary" onclick="startQuiz()">한 판 더</button></div>`;
    return;
  }
  const me = getMyMember();
  let best = null;
  if (currentUser && me) {
    try {
      const ref0 = doc(db, 'quizScores', currentUser.uid);
      const prev = await getDoc(ref0);
      const p = prev.exists() ? prev.data() : {};
      best = Math.max(p.best || 0, q.score);
      await setDoc(ref0, { uid:currentUser.uid, name:me.name, best, plays:(p.plays||0) + 1, updatedAt:serverTimestamp() });
      if (q.score > (p.best || 0)) toast('🏆 최고 기록 경신!');
    } catch (e) {}
  }
  if (!document.getElementById('quiz-stage')) return;
  st.innerHTML = `<div style="text-align:center;margin:14px 0">
      <div style="font-size:44px">${q.correct === q.rounds.length ? '👑' : q.correct >= q.rounds.length / 2 ? '🎉' : '🎤'}</div>
      <div style="font-size:22px;font-weight:800">${q.score}점</div>
      <div style="font-size:13px;color:var(--text2)">${q.rounds.length}문제 중 ${q.correct}개 정답 · ${q.clip}초 듣기${best != null ? ` · 내 최고 ${best}점` : ''}</div>
      ${!me ? '<div class="settle-hint">프로필을 연결하면 기록이 명예의 전당에 남아요</div>' : ''}
    </div>
    <div class="flex" style="justify-content:center;gap:8px"><button class="btn" onclick="renderQuizHome()">처음으로</button><button class="btn btn-primary" onclick="startQuiz()">한 판 더</button></div>`;
}

// ── 이상형 월드컵 ─────────────────────────────────────────────────
let idealCups = [];
let icSortMode = 'recent'; // 'popular' | 'recent'
let _icDraftLineups = [];

async function loadIdealCups() {
  const el = document.getElementById('playground-sub-content');
  if (el) el.innerHTML = `<div style="font-size:13px;color:var(--text2)">불러오는 중...</div>`;
  try {
    const snap = await getDocs(query(collection(db,'idealCups'), orderBy('createdAt','desc')));
    idealCups = snap.docs.map(d=>({id:d.id, ...d.data()}));
  } catch(e) { idealCups = []; }
  renderIdealCupList();
}

function renderIdealCupList() {
  const el = document.getElementById('playground-sub-content');
  if (!el) return;
  const sorted = [...idealCups].sort((a,b)=> icSortMode==='popular'
    ? (b.plays||0)-(a.plays||0)
    : (b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));
  el.innerHTML = `
    <div class="flex-between" style="margin-bottom:12px;flex-wrap:wrap;gap:8px">
      <div class="flex" style="gap:6px">
        <button class="btn btn-sm ${icSortMode==='popular'?'btn-primary':''}" onclick="setIcSortMode('popular')">인기순</button>
        <button class="btn btn-sm ${icSortMode==='recent'?'btn-primary':''}" onclick="setIcSortMode('recent')">최신순</button>
      </div>
      <button class="btn btn-sm btn-primary" onclick="openCreateIdealCup()"><i class="ti ti-plus"></i> 월드컵 만들기</button>
      ${currentUser?`<button class="btn btn-sm" onclick="openIdealCupDraftViewer()"><i class="ti ti-notes"></i> 임시저장 확인</button>`:''}
    </div>
    ${sorted.length===0
      ? `<div class="empty-state"><i class="ti ti-trophy"></i>아직 만들어진 이상형월드컵이 없습니다.</div>`
      : `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:12px">${sorted.map(c=>renderIdealCupCard(c)).join('')}</div>`}
  `;
}

window.setIcSortMode = function(mode) { icSortMode = mode; renderIdealCupList(); };

function renderIdealCupCard(c) {
  const thumbs = shuffleArray(c.lineups||[]).slice(0,2);
  const canManage = isAdmin || (currentUser && c.creatorUid===currentUser.uid);
  const isCreator = currentUser && c.creatorUid===currentUser.uid;
  return `<div class="hall-card" style="padding:0;overflow:hidden">
    <div style="display:flex;height:160px">
      ${thumbs.map(t=>`<div style="flex:1;background:var(--bg2);overflow:hidden;display:flex;align-items:center;justify-content:center">
        ${t.imageUrl?icImgHtml(t.imageUrl,'width:100%;height:100%;object-fit:contain',{lazy:true}):t.youtubeUrl?`<i class="ti ti-brand-youtube" style="color:var(--text2);font-size:20px"></i>`:`<i class="ti ti-photo-off" style="color:var(--text2);font-size:20px"></i>`}
      </div>`).join('')}
    </div>
    <div style="padding:10px 12px">
      <div style="font-size:13px;font-weight:600;margin-bottom:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.title)}</div>
      <div style="font-size:11px;color:var(--text2);margin-bottom:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.description||'')}</div>
      <div style="font-size:11px;color:var(--text2);margin-bottom:8px">참가 ${(c.lineups||[]).length}개 · ${esc(resolveAuthorName(c.creatorUid, c.creatorName))}</div>
      <div class="flex" style="gap:6px;flex-wrap:nowrap">
        <button class="btn btn-sm btn-primary" style="white-space:nowrap" onclick="openIdealCupPlay('${c.id}')"><i class="ti ti-player-play"></i> 시작</button>
        <button class="btn btn-sm" style="white-space:nowrap" onclick="openIdealCupRanking('${c.id}')"><i class="ti ti-list"></i> 랭킹</button>
        <button class="btn btn-sm" style="white-space:nowrap" onclick="openIdealCupComments('${c.id}')"><i class="ti ti-message-circle"></i> 댓글</button>
        ${isCreator?`<button class="btn btn-sm" style="flex:0 0 auto" onclick="openEditIdealCup('${c.id}')"><i class="ti ti-pencil"></i></button>`:''}
        ${canManage?`<button class="btn btn-sm btn-danger" style="flex:0 0 auto" onclick="deleteIdealCup('${c.id}')"><i class="ti ti-trash"></i></button>`:''}
      </div>
    </div>
  </div>`;
}

window.deleteIdealCup = async function(id) {
  if (!confirm('이 이상형월드컵을 삭제할까요? 등록된 사진도 함께 삭제됩니다.')) return;
  try {
    const cup = idealCups.find(c => c.id === id);
    await deleteDoc(doc(db,'idealCups',id));
    (cup?.lineups || []).forEach(l => deleteKkImage(l.imageUrl)); // DB에 저장된 라인업 사진 정리
    try {
      const folderRef = ref(storage, `idealcups/${id}`);
      const list = await listAll(folderRef);
      await Promise.all(list.items.map(item=>deleteObject(item)));
    } catch(e) {}
    loadIdealCups();
  } catch(e) { alert('삭제 중 오류가 발생했습니다: ' + e.message); }
};

// ── 이상형 월드컵 · 이미지 보관/깨짐 처리 ─────────────────────────────────
// 이미지 "링크"로 넣은 라인업은 원본 사이트에서 사진이 지워지거나 주소가 바뀌면 엑스박스가 된다.
// 그래서 링크 이미지는 받아올 수 있으면 앱 저장소(Firebase Storage)에 복사해서 보관하고,
// 그래도 깨진 이미지는 엑스박스 대신 "이미지를 불러올 수 없어요" 표시로 바꿔 보여준다.
// 대부분의 사이트는 다른 사이트에서 이미지를 받아가는 것(CORS)을 막아두기 때문에,
// 바로 못 받으면 공개 이미지 중계 서버(wsrv.nl)를 거쳐 한 번 더 시도한다.
const IC_IMG_PROXY = 'https://wsrv.nl/?n=-1&url=';

function isIcStoredUrl(url) { return isKkImg(url) || /^https:\/\/firebasestorage\.googleapis\.com\//i.test(url || ''); }
function isIcExternalImage(url) { return !!url && /^https?:\/\//i.test(url) && !isIcStoredUrl(url); }

async function fetchIcImageBlob(url) {
  const tryFetch = async (u) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(u, { signal: ctrl.signal, referrerPolicy: 'no-referrer', credentials: 'omit' });
      if (!res.ok) return null;
      const blob = await res.blob();
      return blob.size > 0 && /^image\//i.test(blob.type) ? blob : null;
    } catch (e) { return null; }
    finally { clearTimeout(timer); }
  };
  return await tryFetch(url) || await tryFetch(IC_IMG_PROXY + encodeURIComponent(url));
}

// 복사는 막혀 있어도 화면에 보이기만 하는 링크인지 확인 (아예 안 열리는 링크는 등록 단계에서 걸러냄)
function checkIcImageLoads(url) {
  return new Promise(resolve => {
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    const timer = setTimeout(() => resolve(false), 12000);
    img.onload = () => { clearTimeout(timer); resolve(img.naturalWidth > 0); };
    img.onerror = () => { clearTimeout(timer); resolve(false); };
    img.src = url;
  });
}

// 라인업 이미지를 저장소에 올리고 최종 주소를 돌려준다.
// 첨부 파일(또는 등록할 때 미리 받아둔 링크 이미지)은 그대로 업로드하고,
// 예전에 링크로만 저장된 이미지는 지금 받아올 수 있으면 복사해서 업로드한다 (못 받으면 링크 그대로).
async function storeIcLineupImage(l, folder) {
  let blob = l.file || null;
  if (!blob && isIcExternalImage(l.imageUrl) && !l.linkOnly && !l._broken) {
    blob = await fetchIcImageBlob(l.imageUrl);
    if (!blob) { l.linkOnly = true; return l.imageUrl; }
    try {
      l.imageUrl = await uploadImage(blob, `${folder}/${l.id}_${Date.now()}`, { maxSide: 900 });
    } catch (e) { l.linkOnly = true; }
    return l.imageUrl;
  }
  if (!blob) return l.imageUrl || '';
  // Storage가 막혀 있으면 uploadImage가 사진을 줄여서 DB에 저장함 (storage/quota-exceeded 오류로 만들기가 멈추던 문제)
  l.imageUrl = await uploadImage(blob, `${folder}/${l.id}_${Date.now()}`, { maxSide: 900 });
  l.file = null; l.linkOnly = false;
  return l.imageUrl;
}

// 목록 카드·랭킹·플레이 화면에서 깨진 이미지를 엑스박스 대신 안내 아이콘으로 바꿈
window.icImgFallback = function(img, big) {
  img.onerror = null;
  const ph = document.createElement('div');
  ph.style.cssText = img.style.cssText;
  Object.assign(ph.style, { display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:'6px', background:'var(--bg2)', color:'var(--text2)', textAlign:'center' });
  ph.title = '이미지를 불러올 수 없어요';
  ph.innerHTML = big
    ? '<i class="ti ti-photo-off" style="font-size:32px"></i><div style="font-size:12px">이미지를 불러올 수 없어요</div>'
    : '<i class="ti ti-photo-off" style="font-size:16px"></i>';
  img.replaceWith(ph);
};
// referrerpolicy="no-referrer": 다른 사이트에서 퍼가는 걸 막는(핫링크 차단) 사이트 중 일부는 이것만으로 다시 보임
function icImgHtml(url, style, opts = {}) {
  return `<img ${imgSrcAttr(url)} style="${style}" referrerpolicy="no-referrer"${opts.lazy?' loading="lazy"':''} onerror="icImgFallback(this,${opts.big?'true':'false'})">`;
}

// ── 이상형 월드컵 · 라인업 입력폼/목록 (만들기·수정 팝업 공통) ──────────────────
const IC_FORMS = {
  draft: { prefix: 'ic', list: () => _icDraftLineups },
  edit: { prefix: 'ic-edit', list: () => _icEditLineups },
};
const _icFormEditingId = { draft: null, edit: null }; // 입력폼에서 수정 중인 라인업 id
const _icOnlyBroken = { draft: false, edit: false };   // "깨진 것만 보기"
const _icBrokenRenderTimer = {};
let _icLineupSeq = 0;
// 예전에는 만들기 화면에서 'L'+순번으로 id를 붙여서, 삭제 후 임시저장 → 불러오기 하면 id가 겹칠 수 있었음
function newIcLineupId() { return 'L' + Date.now().toString(36) + '_' + (++_icLineupSeq); }
// id가 겹친 라인업이 있으면 뒤쪽 것에 새 id를 붙임 (투표 기록이 엉뚱한 라인업에 쌓이지 않도록)
function dedupeIcLineupIds(list) {
  const seen = new Set();
  list.forEach(l => { if (!l.id || seen.has(l.id)) l.id = newIcLineupId(); seen.add(l.id); });
  return list;
}

function icLineupFormHtml(mode) {
  const p = IC_FORMS[mode].prefix;
  return `<div style="font-size:12px;font-weight:600;margin-bottom:6px">라인업 <span id="${p}-lineup-count" style="color:var(--text2);font-weight:400">0개</span></div>
    <div id="${p}-ln-form" style="border:0.5px solid var(--border);border-radius:var(--radius);padding:10px;margin-bottom:10px">
      <div id="${p}-ln-editing" style="display:none;font-size:12px;margin-bottom:8px"></div>
      <input type="text" id="${p}-ln-name" placeholder="이름 (예: 유우리, 또는 김치찌개를 끓이는 티라노사우르스)" style="width:100%;margin-bottom:6px">
      <div id="${p}-ln-hint" style="font-size:11px;color:var(--text2);margin-bottom:4px">사진 첨부 / 이미지 링크 / 유튜브 링크 중 하나를 입력해주세요.</div>
      <div class="flex" style="gap:6px;margin-bottom:6px;flex-wrap:wrap">
        <input type="file" id="${p}-ln-file" accept="image/*" style="flex:1;min-width:120px;font-size:12px">
        <input type="text" id="${p}-ln-imgurl" placeholder="이미지 링크 (URL)" style="flex:1;min-width:120px">
        <input type="text" id="${p}-ln-yt" placeholder="유튜브 링크" style="flex:1;min-width:120px">
      </div>
      <div class="flex" style="gap:6px">
        <button class="btn btn-sm" id="${p}-ln-submit" onclick="submitIcLineupForm('${mode}')"><i class="ti ti-plus"></i> 라인업에 추가</button>
        <button class="btn btn-sm" id="${p}-ln-cancel" style="display:none" onclick="cancelIcLineupEdit('${mode}')">수정 취소</button>
      </div>
    </div>
    <div id="${p}-img-status" style="display:none;font-size:11px;line-height:1.6;margin-bottom:8px"></div>
    <div id="${p}-lineup-list" style="max-height:min(45vh,320px);overflow-y:auto;border:0.5px solid var(--border);border-radius:var(--radius);padding:6px;margin-bottom:14px"></div>`;
}

function icLineupRowHtml(mode, l, isEditing) {
  const box = 'width:36px;height:36px;border-radius:6px;flex-shrink:0;display:flex;align-items:center;justify-content:center';
  const thumb = l._broken
    ? `<div style="${box};background:var(--danger-bg)" title="이미지를 불러올 수 없어요"><i class="ti ti-photo-off" style="font-size:16px;color:var(--danger)"></i></div>`
    : l.previewUrl
      ? `<img ${imgSrcAttr(l.previewUrl)} style="width:36px;height:36px;border-radius:6px;flex-shrink:0;object-fit:cover" referrerpolicy="no-referrer" onerror="icLineupImgBroken(this,'${mode}',${jsArg(l.id)})">`
      : `<div style="${box};background:var(--bg2)"><i class="ti ti-${l.youtubeUrl?'brand-youtube':'photo-off'}" style="font-size:16px;color:var(--text2)"></i></div>`;
  const sub = [];
  if (l._broken) sub.push(`<span style="color:var(--danger)">이미지 깨짐 · <i class="ti ti-pencil"></i> 눌러서 교체</span>`);
  else if (!l.file && isIcExternalImage(l.imageUrl)) sub.push(l.linkOnly ? '🔗 링크 이미지 (복사가 막힌 사이트)' : '🔗 링크 이미지 (저장 시 앱에 보관)');
  if (l.matches > 0) sub.push(`${l.matches}전 ${l.wins}승 · 우승 ${l.championCount}회`);
  if (l.desc) sub.push(esc(l.desc));
  return `<div style="display:flex;align-items:center;gap:8px;padding:6px;border-bottom:0.5px solid var(--border);border-radius:6px;${isEditing?'background:var(--info-bg);':''}">
    ${thumb}
    <div style="flex:1;min-width:0">
      <div style="font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.name)}</div>
      ${sub.length?`<div style="font-size:11px;color:var(--text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${sub.join(' · ')}</div>`:''}
    </div>
    <button class="btn btn-sm" style="flex:0 0 auto;padding:3px 7px" title="수정" onclick="startIcLineupEdit('${mode}',${jsArg(l.id)})"><i class="ti ti-pencil"></i></button>
    <span style="cursor:pointer;color:var(--text2);padding:0 4px;font-size:16px" title="삭제" onclick="removeIcLineup('${mode}',${jsArg(l.id)})">×</span>
  </div>`;
}

function renderIcLineupList(mode) {
  const p = IC_FORMS[mode].prefix;
  const el = document.getElementById(`${p}-lineup-list`);
  if (!el) return;
  const list = IC_FORMS[mode].list();
  const broken = list.filter(l => l._broken).length;
  const pending = list.filter(l => !l._broken && !l.file && !l.linkOnly && isIcExternalImage(l.imageUrl)).length;
  const linkOnly = list.filter(l => !l._broken && !l.file && l.linkOnly && isIcExternalImage(l.imageUrl)).length;
  if (!broken) _icOnlyBroken[mode] = false;
  const shown = _icOnlyBroken[mode] ? list.filter(l => l._broken) : list;
  el.innerHTML = list.length === 0
    ? `<div style="font-size:12px;color:var(--text2)">${mode === 'edit' ? '라인업이 없습니다. 2개 이상 있어야 합니다.' : '아직 추가된 라인업이 없습니다.'}</div>`
    : shown.map(l => icLineupRowHtml(mode, l, l.id === _icFormEditingId[mode])).join('');
  const countEl = document.getElementById(`${p}-lineup-count`);
  if (countEl) countEl.textContent = `${list.length}개`;
  const st = document.getElementById(`${p}-img-status`);
  if (st) {
    const lines = [];
    if (broken) lines.push(`<div style="color:var(--danger)">⚠️ 이미지가 깨진 라인업 ${broken}개 — <i class="ti ti-pencil"></i> 버튼을 눌러 새 사진이나 링크로 바꿔주세요. (투표 기록은 그대로 유지)
      <label style="display:inline-flex;align-items:center;gap:4px;margin-left:6px;color:var(--text);cursor:pointer;white-space:nowrap"><input type="checkbox" ${_icOnlyBroken[mode]?'checked':''} onchange="toggleIcOnlyBroken('${mode}',this.checked)"> 깨진 것만 보기</label></div>`);
    if (pending) lines.push(`<div style="color:var(--text2)">🔗 링크로 넣은 이미지 ${pending}개는 "${mode === 'edit' ? '저장' : '만들기/임시저장'}"을 누르면 앱에 복사해서 보관해요. 원본 링크가 사라져도 계속 보여요.</div>`);
    if (linkOnly) lines.push(`<div style="color:var(--warn)">🔗 복사가 막힌 사이트의 링크 ${linkOnly}개는 링크로만 저장돼요. 원본이 지워지면 다시 깨질 수 있으니, 가능하면 사진을 저장해서 "사진 첨부"로 올려주세요.</div>`);
    st.innerHTML = lines.join('');
    st.style.display = lines.length ? '' : 'none';
  }
}

window.toggleIcOnlyBroken = function(mode, on) { _icOnlyBroken[mode] = !!on; renderIcLineupList(mode); };

window.icLineupImgBroken = function(img, mode, id) {
  img.onerror = null;
  const l = IC_FORMS[mode]?.list().find(x => x.id === id);
  // 그새 이미지를 교체했거나 목록이 다시 그려진 경우(예전 img의 에러)는 무시
  if (!l || l._broken || !img.isConnected || (img.dataset.kkorig || img.getAttribute('src')) !== l.previewUrl) return;
  l._broken = true;
  clearTimeout(_icBrokenRenderTimer[mode]);
  _icBrokenRenderTimer[mode] = setTimeout(() => renderIcLineupList(mode), 120);
};

function resetIcLineupForm(mode) {
  const p = IC_FORMS[mode].prefix;
  _icFormEditingId[mode] = null;
  ['ln-name', 'ln-imgurl', 'ln-yt', 'ln-file'].forEach(k => { const el = document.getElementById(`${p}-${k}`); if (el) el.value = ''; });
  const form = document.getElementById(`${p}-ln-form`);
  if (form) form.style.borderColor = 'var(--border)';
  const info = document.getElementById(`${p}-ln-editing`);
  if (info) { info.style.display = 'none'; info.innerHTML = ''; }
  const hint = document.getElementById(`${p}-ln-hint`);
  if (hint) hint.textContent = '사진 첨부 / 이미지 링크 / 유튜브 링크 중 하나를 입력해주세요.';
  const btn = document.getElementById(`${p}-ln-submit`);
  if (btn) btn.innerHTML = '<i class="ti ti-plus"></i> 라인업에 추가';
  const cancel = document.getElementById(`${p}-ln-cancel`);
  if (cancel) cancel.style.display = 'none';
}

// 목록의 연필 버튼: 해당 라인업을 위 입력폼으로 불러와서 이름/사진을 바로 고칠 수 있게 함 (id·투표 기록 유지)
window.startIcLineupEdit = function(mode, id) {
  const p = IC_FORMS[mode].prefix;
  const l = IC_FORMS[mode].list().find(x => x.id === id);
  if (!l) return;
  resetIcLineupForm(mode);
  _icFormEditingId[mode] = id;
  document.getElementById(`${p}-ln-name`).value = l.name;
  const current = l._broken ? '<span style="color:var(--danger)">깨져 있어요 — 새 사진을 첨부하거나 다른 이미지 링크를 넣어주세요</span>'
    : l.youtubeUrl ? '유튜브 영상' : l.previewUrl ? '사진' : '없음';
  const info = document.getElementById(`${p}-ln-editing`);
  info.innerHTML = `<b>✏️ "${esc(l.name)}" 수정 중</b> <span style="color:var(--text2)">· 현재 이미지: ${current}</span>`;
  info.style.display = '';
  document.getElementById(`${p}-ln-hint`).textContent = mode === 'edit'
    ? '사진/링크를 새로 넣으면 교체되고, 비워두면 지금 것을 그대로 써요. 투표 기록(승수·우승 횟수)은 그대로 유지돼요.'
    : '사진/링크를 새로 넣으면 교체되고, 비워두면 지금 것을 그대로 써요.';
  document.getElementById(`${p}-ln-submit`).innerHTML = '<i class="ti ti-check"></i> 수정 완료';
  document.getElementById(`${p}-ln-cancel`).style.display = '';
  const form = document.getElementById(`${p}-ln-form`);
  form.style.borderColor = 'var(--info-border)';
  form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  renderIcLineupList(mode);
};

window.cancelIcLineupEdit = function(mode) {
  resetIcLineupForm(mode);
  renderIcLineupList(mode);
};

// "라인업에 추가" / "수정 완료" 버튼
window.submitIcLineupForm = async function(mode) {
  const cfg = IC_FORMS[mode], p = cfg.prefix;
  const editingId = _icFormEditingId[mode];
  const target = editingId ? cfg.list().find(x => x.id === editingId) : null;
  if (editingId && !target) { cancelIcLineupEdit(mode); return; }
  const name = document.getElementById(`${p}-ln-name`).value.trim();
  if (!name) { alert('라인업 이름을 입력해주세요.'); return; }
  const file = document.getElementById(`${p}-ln-file`).files[0] || null;
  const imgUrlRaw = document.getElementById(`${p}-ln-imgurl`).value.trim();
  const ytRaw = document.getElementById(`${p}-ln-yt`).value.trim();
  const filledCount = [file, imgUrlRaw, ytRaw].filter(Boolean).length;
  if (filledCount > 1) { alert('사진 첨부 / 이미지 링크 / 유튜브 링크 중 하나만 입력해주세요.'); return; }
  if (filledCount === 0 && !target) { alert('사진을 첨부하거나, 이미지 링크 또는 유튜브 링크를 입력해주세요.'); return; }
  let youtubeUrl = '', imageUrl = '', blob = file, linkOnly = false;
  if (ytRaw) {
    if (!getYoutubeId(ytRaw)) { alert('유효한 유튜브 링크가 아닙니다.'); return; }
    youtubeUrl = ytRaw;
  } else if (imgUrlRaw) {
    if (!/^https?:\/\//i.test(imgUrlRaw)) { alert('유효한 이미지 링크(URL)가 아닙니다.'); return; }
    if (isIcStoredUrl(imgUrlRaw)) imageUrl = imgUrlRaw;
    else {
      // 링크 이미지는 등록할 때 바로 받아둠 → 저장할 때 앱 저장소에 올라가서 원본이 사라져도 유지됨
      const btn = document.getElementById(`${p}-ln-submit`);
      const btnHtml = btn.innerHTML;
      btn.disabled = true; btn.textContent = '이미지 확인 중...';
      try {
        blob = await fetchIcImageBlob(imgUrlRaw);
        if (!blob) {
          if (!(await checkIcImageLoads(imgUrlRaw))) {
            alert('이 링크에서 이미지를 불러올 수 없어요.\n이미지를 길게 누르거나 우클릭해서 "이미지 주소 복사"로 받은 링크인지 확인해주세요.');
            return;
          }
          imageUrl = imgUrlRaw; linkOnly = true;
        }
      } finally {
        if (btn.isConnected) { btn.disabled = false; btn.innerHTML = btnHtml; }
      }
      // 확인하는 사이 팝업을 닫았거나 다른 라인업 수정으로 바꾼 경우
      if (!document.getElementById(`${p}-ln-name`) || _icFormEditingId[mode] !== editingId) return;
    }
  }
  const media = filledCount > 0
    ? { file: blob, imageUrl, youtubeUrl, linkOnly, previewUrl: blob ? URL.createObjectURL(blob) : (imageUrl || null), _broken: false }
    : null;
  if (target) {
    if (media && target.previewUrl && target.previewUrl.startsWith('blob:')) URL.revokeObjectURL(target.previewUrl);
    target.name = name;
    if (media) Object.assign(target, media);
    toast(`"${name}" 수정했어요`);
  } else {
    cfg.list().push({ id: newIcLineupId(), name, desc: '', wins: 0, matches: 0, championCount: 0, ...media });
  }
  resetIcLineupForm(mode);
  renderIcLineupList(mode);
  if (linkOnly) toast('이 사이트는 이미지 복사를 막아둬서 링크로만 저장돼요', 'info');
};

window.removeIcLineup = function(mode, id) {
  const list = IC_FORMS[mode].list();
  const i = list.findIndex(x => x.id === id);
  if (i < 0) return;
  const l = list[i];
  if (l.matches > 0 && !confirm(`"${l.name}"은(는) 투표 기록이 있습니다. 삭제하면 해당 기록도 함께 사라집니다. 삭제할까요?`)) return;
  list.splice(i, 1);
  if (_icFormEditingId[mode] === id) resetIcLineupForm(mode);
  renderIcLineupList(mode);
};

// ── 이상형 월드컵 · 만들기 ─────────────────────────────────────────
function loadIdealCupDraftIntoState(d) {
  _icDraftLineups = dedupeIcLineupIds((d.lineups||[]).map(l => ({
    id: l.id, name: l.name, desc: l.desc||'', file: null,
    youtubeUrl: l.youtubeUrl||'', imageUrl: l.imageUrl||'', previewUrl: l.imageUrl||null
  })));
}

function openIdealCupCreateModal(draftTitle, draftDesc) {
  _icUnsavedActive = true;
  _icFormEditingId.draft = null; _icOnlyBroken.draft = false;
  openModal(`<div class="modal-title">🏆 이상형월드컵 만들기</div>
    <input type="text" id="ic-title" placeholder="제목 (예: J-pop 솔로 가수 이상형월드컵)" value="${esc(draftTitle||'')}" style="width:100%;margin-bottom:8px">
    <textarea id="ic-desc" placeholder="간단한 설명" style="width:100%;min-height:50px;margin-bottom:14px">${esc(draftDesc||'')}</textarea>
    ${icLineupFormHtml('draft')}
    <div class="flex" style="justify-content:flex-end;gap:8px">
      <button class="btn" onclick="closeModal()">취소</button>
      <button class="btn" id="ic-draft-btn" onclick="saveIdealCupDraft()"><i class="ti ti-device-floppy"></i> 임시저장</button>
      <button class="btn btn-primary" id="ic-submit-btn" onclick="submitIdealCup()">만들기</button>
    </div>`);
  renderIcLineupList('draft');
}

window.openCreateIdealCup = async function() {
  if (!currentUser) { requireLogin('이상형월드컵을 만들려면 로그인이 필요합니다.'); return; }
  _icDraftLineups = [];
  let draftTitle = '', draftDesc = '';
  try {
    const dsnap = await getDoc(doc(db,'idealCupDrafts',currentUser.uid));
    if (dsnap.exists() && confirm('작성 중이던 임시저장본이 있습니다. 불러올까요? ("취소"를 누르면 새로 시작합니다)')) {
      const d = dsnap.data();
      draftTitle = d.title || ''; draftDesc = d.description || '';
      loadIdealCupDraftIntoState(d);
    }
  } catch(e) {}
  openIdealCupCreateModal(draftTitle, draftDesc);
};

window.openIdealCupDraftViewer = async function() {
  if (!currentUser) { requireLogin('임시저장 확인에는 로그인이 필요합니다.'); return; }
  openModal(`<div class="modal-title">📝 임시저장</div><div style="font-size:13px;color:var(--text2)">불러오는 중...</div>`);
  let dsnap;
  try { dsnap = await getDoc(doc(db,'idealCupDrafts',currentUser.uid)); }
  catch(e) { closeModal(); alert('임시저장을 불러오지 못했습니다: ' + e.message); return; }
  if (!dsnap.exists()) {
    openModal(`<div class="modal-title">📝 임시저장</div>
      <div style="font-size:13px;color:var(--text2);margin-bottom:14px">저장된 임시저장본이 없습니다.</div>
      <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">닫기</button></div>`);
    return;
  }
  const d = dsnap.data();
  const lineups = d.lineups || [];
  const updated = d.updatedAt ? new Date(d.updatedAt.seconds*1000) : null;
  openModal(`<div class="modal-title">📝 임시저장</div>
    <div style="font-size:14px;font-weight:600;margin-bottom:4px">${esc(d.title || '(제목 없음)')}</div>
    ${d.description?`<div style="font-size:12px;color:var(--text2);margin-bottom:8px">${esc(d.description)}</div>`:''}
    <div style="font-size:11px;color:var(--text2);margin-bottom:12px">라인업 ${lineups.length}개${updated?' · '+formatDate(updated)+' 저장':''}</div>
    <div style="display:flex;gap:6px;overflow-x:auto;margin-bottom:16px;padding-bottom:4px">
      ${lineups.map(l=>`<div style="flex-shrink:0;width:48px;height:48px;border-radius:6px;overflow:hidden;background:var(--bg2);display:flex;align-items:center;justify-content:center">${l.imageUrl?icImgHtml(l.imageUrl,'width:100%;height:100%;object-fit:cover'):l.youtubeUrl?'<i class="ti ti-brand-youtube" style="color:var(--text2);font-size:14px"></i>':'<i class="ti ti-photo-off" style="color:var(--text2);font-size:14px"></i>'}</div>`).join('')}
    </div>
    <div class="flex" style="justify-content:flex-end;gap:8px">
      <button class="btn btn-danger" onclick="deleteIdealCupDraft()">삭제</button>
      <button class="btn" onclick="closeModal()">닫기</button>
      <button class="btn btn-primary" onclick="resumeIdealCupDraft()">이어서 작성</button>
    </div>`);
};

window.resumeIdealCupDraft = async function() {
  if (!currentUser) return;
  let dsnap;
  try { dsnap = await getDoc(doc(db,'idealCupDrafts',currentUser.uid)); }
  catch(e) { alert('임시저장을 불러오지 못했습니다: ' + e.message); return; }
  if (!dsnap.exists()) { closeModal(); return; }
  const d = dsnap.data();
  loadIdealCupDraftIntoState(d);
  openIdealCupCreateModal(d.title||'', d.description||'');
};

window.deleteIdealCupDraft = async function() {
  if (!currentUser) return;
  if (!confirm('임시저장본을 삭제할까요?')) return;
  try {
    await deleteDoc(doc(db,'idealCupDrafts',currentUser.uid));
    closeModal();
  } catch(e) { alert('삭제 중 오류가 발생했습니다: ' + e.message); }
};

// 저장 버튼 진행 표시 + 링크 이미지 보관 결과 집계
async function storeIcLineupImages(list, folder, btn, verb) {
  let copied = 0;
  for (let i=0; i<list.length; i++) {
    const l = list[i];
    const wasLink = !l.file && isIcExternalImage(l.imageUrl);
    if (l.file || (wasLink && !l.linkOnly && !l._broken)) btn.textContent = `${verb} 중... (${i+1}/${list.length})`;
    await storeIcLineupImage(l, folder);
    if (wasLink && isIcStoredUrl(l.imageUrl)) copied++;
  }
  const linkOnly = list.filter(l => isIcExternalImage(l.imageUrl)).length;
  return { copied, linkOnly };
}

function icImageSaveNotice({ copied, linkOnly }) {
  const parts = [];
  if (copied) parts.push(`링크 이미지 ${copied}개를 앱에 보관했어요`);
  if (linkOnly) parts.push(`${linkOnly}개는 링크로만 저장됐어요`);
  if (parts.length) toast(parts.join(' · '), linkOnly ? 'info' : 'success');
}

window.submitIdealCup = async function() {
  const title = document.getElementById('ic-title').value.trim();
  const description = document.getElementById('ic-desc').value.trim();
  if (!title) { alert('제목을 입력해주세요.'); return; }
  if (_icDraftLineups.length < 2) { alert('라인업은 2개 이상 등록해야 합니다.'); return; }
  if (_icFormEditingId.draft && !confirm('입력폼에서 수정 중인 라인업이 있어요. "수정 완료"를 누르지 않은 내용은 반영되지 않습니다. 계속할까요?')) return;
  const btn = document.getElementById('ic-submit-btn');
  btn.disabled = true;
  try {
    const cupRef = doc(collection(db,'idealCups'));
    const result = await storeIcLineupImages(_icDraftLineups, `idealcups/${cupRef.id}`, btn, '이미지 저장');
    const lineups = _icDraftLineups.map(l => ({ id:l.id, name:l.name, desc:l.desc||'', imageUrl:l.imageUrl||'', youtubeUrl:l.youtubeUrl||'', wins:0, matches:0, championCount:0 }));
    await setDoc(cupRef, {
      title, description, lineups,
      creatorUid: currentUser.uid, creatorName: authorDisplayName(),
      createdAt: serverTimestamp(), plays: 0
    });
    _icDraftLineups = [];
    try { await deleteDoc(doc(db,'idealCupDrafts',currentUser.uid)); } catch(e) {}
    _icUnsavedActive = false;
    closeModal();
    icImageSaveNotice(result);
    loadIdealCups();
  } catch(e) {
    alert('이상형월드컵 생성 중 오류가 발생했습니다: ' + e.message);
    btn.disabled = false; btn.textContent = '만들기';
  }
};

window.saveIdealCupDraft = async function() {
  if (!currentUser) { requireLogin('임시저장에는 로그인이 필요합니다.'); return; }
  const title = document.getElementById('ic-title').value.trim();
  const description = document.getElementById('ic-desc').value.trim();
  const btn = document.getElementById('ic-draft-btn');
  btn.disabled = true; btn.textContent = '저장 중...';
  try {
    await storeIcLineupImages(_icDraftLineups, `idealcups_drafts/${currentUser.uid}`, btn, '사진 업로드');
    const lineups = _icDraftLineups.map(l => ({ id:l.id, name:l.name, desc:l.desc||'', imageUrl:l.imageUrl||'', youtubeUrl:l.youtubeUrl||'' }));
    await setDoc(doc(db,'idealCupDrafts',currentUser.uid), { title, description, lineups, updatedAt: serverTimestamp() });
    renderIcLineupList('draft');
    alert('임시저장 되었습니다. 다음에 "월드컵 만들기"를 누르면 이어서 작성할 수 있어요.');
  } catch(e) {
    alert('임시저장 중 오류가 발생했습니다: ' + e.message);
  } finally {
    btn.disabled = false; btn.innerHTML = '<i class="ti ti-device-floppy"></i> 임시저장';
  }
};

// ── 이상형 월드컵 · 수정 (제작자 본인만) ───────────────────────────────
let _icEditCupId = null;
let _icEditLineups = [];

window.openEditIdealCup = function(cupId) {
  const cup = idealCups.find(c=>c.id===cupId);
  if (!cup) return;
  if (!currentUser || cup.creatorUid !== currentUser.uid) { alert('제작자 본인만 수정할 수 있습니다.'); return; }
  _icEditCupId = cupId;
  _icEditLineups = dedupeIcLineupIds((cup.lineups||[]).map(l=>({
    id: l.id, origId: l.id, name: l.name, desc: l.desc||'', file: null,
    youtubeUrl: l.youtubeUrl||'', imageUrl: l.imageUrl||'', previewUrl: l.imageUrl||null,
    wins: l.wins||0, matches: l.matches||0, championCount: l.championCount||0
  })));
  _icFormEditingId.edit = null; _icOnlyBroken.edit = false;
  _icUnsavedActive = true;
  openModal(`<div class="modal-title">✏️ 이상형월드컵 수정</div>
    <input type="text" id="ic-edit-title" placeholder="제목" value="${esc(cup.title||'')}" style="width:100%;margin-bottom:8px">
    <textarea id="ic-edit-desc" placeholder="간단한 설명" style="width:100%;min-height:50px;margin-bottom:14px">${esc(cup.description||'')}</textarea>
    <div style="font-size:11px;color:var(--text2);margin-bottom:10px">💡 라인업 옆 <i class="ti ti-pencil"></i> 버튼으로 이름·사진을 바로 바꿀 수 있어요 (투표 기록 유지). ⚠️ 라인업을 삭제하면 그동안 쌓인 투표 기록(승수/우승 횟수)도 함께 사라집니다.</div>
    ${icLineupFormHtml('edit')}
    <div class="flex" style="justify-content:flex-end;gap:8px">
      <button class="btn" onclick="closeModal()">취소</button>
      <button class="btn btn-primary" id="ic-edit-submit-btn" onclick="submitIdealCupEdit()">저장</button>
    </div>`);
  renderIcLineupList('edit');
};

window.submitIdealCupEdit = async function() {
  const title = document.getElementById('ic-edit-title').value.trim();
  const description = document.getElementById('ic-edit-desc').value.trim();
  if (!title) { alert('제목을 입력해주세요.'); return; }
  if (_icEditLineups.length < 2) { alert('라인업은 2개 이상 있어야 합니다.'); return; }
  if (_icFormEditingId.edit && !confirm('입력폼에서 수정 중인 라인업이 있어요. "수정 완료"를 누르지 않은 내용은 반영되지 않습니다. 계속 저장할까요?')) return;
  const btn = document.getElementById('ic-edit-submit-btn');
  btn.disabled = true;
  try {
    const result = await storeIcLineupImages(_icEditLineups, `idealcups/${_icEditCupId}`, btn, '이미지 저장');
    // 수정 팝업을 열어둔 사이에 다른 사람이 플레이한 기록이 덮어써지지 않도록 최신 투표 기록을 다시 읽어서 합침
    const fresh = new Map();
    try {
      const snap = await getDoc(doc(db,'idealCups',_icEditCupId));
      if (snap.exists()) (snap.data().lineups||[]).forEach(f => { if (!fresh.has(f.id)) fresh.set(f.id, f); });
    } catch(e) {}
    const lineups = _icEditLineups.map(l => {
      const s = (l.id === l.origId && fresh.get(l.id)) || l;
      return { id:l.id, name:l.name, desc:l.desc||'', imageUrl:l.imageUrl||'', youtubeUrl:l.youtubeUrl||'', wins:s.wins||0, matches:s.matches||0, championCount:s.championCount||0 };
    });
    await updateDoc(doc(db,'idealCups',_icEditCupId), { title, description, lineups });
    _icUnsavedActive = false;
    closeModal();
    icImageSaveNotice(result);
    loadIdealCups();
  } catch(e) {
    alert('수정 중 오류가 발생했습니다: ' + e.message);
    btn.disabled = false; btn.textContent = '저장';
    renderIcLineupList('edit');
  }
};

// ── 이상형 월드컵 · 플레이 ───────────────────────────────────────────
function shuffleArray(arr) {
  const a = [...arr];
  for (let i=a.length-1;i>0;i--) { const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; }
  return a;
}

function idealCupRoundLabel(matchCount) {
  const map = {1:'결승',2:'4강',4:'8강',8:'16강',16:'32강',32:'64강',64:'128강'};
  return map[matchCount] || `${matchCount*2}강`;
}

// 라인업 수가 2의 거듭수가 아니어도 대진표를 짤 수 있도록 부전승을 자동 배정
function buildBracketRound0(entries, size) {
  const byesCount = size - entries.length;
  const realRealCount = entries.length - size/2;
  const shuffled = shuffleArray(entries);
  const matches = [];
  let idx = 0;
  for (let i=0;i<realRealCount;i++) { matches.push({a:shuffled[idx], b:shuffled[idx+1], bye:false}); idx+=2; }
  for (let i=0;i<byesCount;i++) { matches.push({a:shuffled[idx], b:null, bye:true}); idx+=1; }
  return shuffleArray(matches);
}

let _icPlay = null;

window.openIdealCupPlay = function(cupId) {
  const cup = idealCups.find(c=>c.id===cupId);
  if (!cup) return;
  const total = (cup.lineups||[]).length;
  if (total < 2) { alert('라인업이 부족합니다.'); return; }
  let sizes = []; let p = 2;
  while (p < total) { sizes.push(p); p *= 2; }
  const maxEven = total % 2 === 0 ? total : total - 1;
  if (maxEven > (sizes[sizes.length-1] || 0)) sizes.push(maxEven);
  openModal(`<div class="modal-title">🏆 ${esc(cup.title)} 시작하기</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:10px">몇 강으로 진행할까요? (등록된 라인업 ${total}개)</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      ${sizes.map(s=>`<button class="btn" onclick="startIdealCupBracket('${cupId}',${s})">${s===2?'결승(2강)':`${s}강`}</button>`).join('')}
    </div>
    <div style="font-size:11px;color:var(--text2);margin-bottom:10px">${total}개 라인업이 선택한 강수에 정확히 맞지 않으면, 일부는 부전승으로 자동 진출합니다.</div>
    <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">취소</button></div>`);
};

window.startIdealCupBracket = function(cupId, size) {
  const cup = idealCups.find(c=>c.id===cupId);
  if (!cup) return;
  const total = cup.lineups.length;
  const entries = size < total ? shuffleArray(cup.lineups).slice(0, size) : [...cup.lineups];
  const matches0 = buildBracketRound0(entries, size);
  _icPlay = { cupId, cupTitle: cup.title, roundMatches: matches0, matchIdx: 0, roundWinners: [], history: [], finalWinner: null };
  _icUnsavedActive = true;
  renderIdealCupPlayMatch();
};

function renderIdealCupPlayMatch() {
  const p = _icPlay;
  if (!p) return;
  const match = p.roundMatches[p.matchIdx];
  if (!match) return;
  if (match.bye) { advanceIdealCupLocal(match.a, null, true); return; }
  const roundLabel = idealCupRoundLabel(p.roundMatches.length);
  openModal(`<div class="modal-title">🏆 ${esc(p.cupTitle)} · ${roundLabel}</div>
    <div style="font-size:11px;color:var(--text2);margin-bottom:10px">${p.matchIdx+1}/${p.roundMatches.length}경기</div>
    <div class="ic-vs-wrap" id="ic-vs-wrap">
      <div class="ic-vs-side" id="ic-side-a">
        ${renderIdealCupMedia(match.a)}
        <div style="font-size:14px;font-weight:600;text-align:center">${esc(match.a.name)}</div>
        ${match.a.desc?`<div style="font-size:11px;color:var(--text2);text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(match.a.desc)}</div>`:''}
        <button class="btn btn-primary" id="ic-btn-a" style="width:100%" onclick="chooseIdealCupWinner('a')">선택</button>
      </div>
      <div class="ic-vs-mid" id="ic-vs-mid">VS</div>
      <div class="ic-vs-side" id="ic-side-b">
        ${renderIdealCupMedia(match.b)}
        <div style="font-size:14px;font-weight:600;text-align:center">${esc(match.b.name)}</div>
        ${match.b.desc?`<div style="font-size:11px;color:var(--text2);text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(match.b.desc)}</div>`:''}
        <button class="btn btn-primary" id="ic-btn-b" style="width:100%" onclick="chooseIdealCupWinner('b')">선택</button>
      </div>
    </div>
    <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeIdealCupPlay()">그만하기</button></div>`, 'lg');
}

function renderIdealCupMedia(entry) {
  if (entry.youtubeUrl) {
    const vid = getYoutubeId(entry.youtubeUrl);
    return `<div class="ic-media-box" style="width:100%;aspect-ratio:16/9;border-radius:var(--radius);overflow:hidden;background:var(--bg2)"><iframe width="100%" height="100%" src="https://www.youtube.com/embed/${vid}" title="${esc(entry.name)}" style="border:none" allow="autoplay; encrypted-media" allowfullscreen></iframe></div>`;
  }
  return `<div class="ic-media-box" style="width:100%;aspect-ratio:1/1;border-radius:var(--radius);overflow:hidden;background:var(--bg2);display:flex;align-items:center;justify-content:center">${entry.imageUrl?icImgHtml(entry.imageUrl,'width:100%;height:100%;object-fit:contain',{big:true}):'<i class="ti ti-photo" style="color:var(--text2);font-size:24px"></i>'}</div>`;
}

window.chooseIdealCupWinner = function(key) {
  const p = _icPlay;
  if (!p) return;
  const match = p.roundMatches[p.matchIdx];
  const winner = match[key];
  const loser = match[key==='a'?'b':'a'];
  const winKey = key, loseKey = key==='a'?'b':'a';
  const sideWin = document.getElementById(`ic-side-${winKey}`);
  const sideLose = document.getElementById(`ic-side-${loseKey}`);
  const mid = document.getElementById('ic-vs-mid');
  const btnA = document.getElementById('ic-btn-a');
  const btnB = document.getElementById('ic-btn-b');
  if (btnA) btnA.disabled = true;
  if (btnB) btnB.disabled = true;
  if (!sideWin || !sideLose) { advanceIdealCupLocal(winner, loser, false); return; }
  sideWin.classList.add('ic-win');
  sideLose.classList.add('ic-lose');
  if (mid) mid.classList.add('ic-fade');
  setTimeout(() => {
    if (_icPlay !== p) return; // 그 사이에 그만하기 등으로 상태가 바뀐 경우 무시
    advanceIdealCupLocal(winner, loser, false);
  }, 700);
};

function advanceIdealCupLocal(winner, loser, isBye) {
  const p = _icPlay;
  if (!p) return;
  if (!isBye) p.history.push({ aId: winner.id, bId: loser.id, winnerId: winner.id });
  p.roundWinners.push(winner);
  p.matchIdx++;
  if (p.matchIdx >= p.roundMatches.length) {
    if (p.roundWinners.length === 1) { finishIdealCupPlay(p.roundWinners[0]); return; }
    const winners = p.roundWinners;
    const nextMatches = [];
    if (winners.length % 2 === 1) {
      // 2의 거듭제곱이 아닌 강수 선택 시, 라운드 중간에 인원이 홀수가 될 수 있음 — 한 명을 무작위로 부전승 처리
      const byeIdx = Math.floor(Math.random()*winners.length);
      nextMatches.push({ a: winners[byeIdx], b: null, bye: true });
      const rest = winners.filter((_,idx)=>idx!==byeIdx);
      for (let i=0;i<rest.length;i+=2) nextMatches.push({ a:rest[i], b:rest[i+1], bye:false });
    } else {
      for (let i=0;i<winners.length;i+=2) nextMatches.push({ a:winners[i], b:winners[i+1], bye:false });
    }
    p.roundMatches = nextMatches;
    p.matchIdx = 0;
    p.roundWinners = [];
  }
  renderIdealCupPlayMatch();
}

window.closeIdealCupPlay = function() {
  if (closeModal()) _icPlay = null;
};

function finishIdealCupPlay(winner) {
  const p = _icPlay;
  if (!p) return;
  p.finalWinner = winner;
  openModal(`<div class="modal-title">🏆 최종 우승!</div>
    <div style="display:flex;flex-direction:column;align-items:center;gap:10px;margin-bottom:16px">
      <div style="width:280px;max-width:80%">${renderIdealCupMedia(winner)}</div>
      <div style="font-size:17px;font-weight:700">${esc(winner.name)}</div>
      ${winner.desc?`<div style="font-size:12px;color:var(--text2)">${esc(winner.desc)}</div>`:''}
    </div>
    ${currentUser
      ? `<textarea id="ic-result-comment" placeholder="한 줄 코멘트를 남겨보세요 (선택)" style="width:100%;min-height:50px;margin-bottom:14px"></textarea>
         <div class="flex" style="justify-content:flex-end;gap:8px">
           <button class="btn" onclick="discardIdealCupResult()">닫기</button>
           <button class="btn btn-primary" id="ic-result-submit" onclick="submitIdealCupResult('${winner.id}')">결과 저장</button>
         </div>`
      : `<div style="font-size:12px;color:var(--text2);margin-bottom:14px">로그인하면 결과가 랭킹에 반영되고 코멘트를 남길 수 있어요.</div>
         <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="discardIdealCupResult()">닫기</button></div>`}
  `, 'lg');
}

window.discardIdealCupResult = function() {
  _icPlay = null;
  _icUnsavedActive = false;
  closeModal();
};

window.submitIdealCupResult = async function(winnerId) {
  const p = _icPlay;
  if (!p) return;
  if (!currentUser) { requireLogin('결과 저장에는 로그인이 필요합니다.'); return; }
  const comment = document.getElementById('ic-result-comment').value.trim();
  const btn = document.getElementById('ic-result-submit');
  btn.disabled = true; btn.textContent = '저장 중...';
  try {
    const cupRef = doc(db,'idealCups',p.cupId);
    const snap = await getDoc(cupRef);
    if (snap.exists()) {
      const cupData = snap.data();
      const lineups = (cupData.lineups||[]).map(l=>({...l}));
      p.history.forEach(h=>{
        const a = lineups.find(l=>l.id===h.aId); if (a) a.matches = (a.matches||0)+1;
        const b = lineups.find(l=>l.id===h.bId); if (b) b.matches = (b.matches||0)+1;
        const w = lineups.find(l=>l.id===h.winnerId); if (w) w.wins = (w.wins||0)+1;
      });
      const champ = lineups.find(l=>l.id===winnerId);
      if (champ) champ.championCount = (champ.championCount||0)+1;
      await updateDoc(cupRef, { lineups, plays: (cupData.plays||0)+1 });
    }
    if (comment) {
      await addDoc(collection(db,'idealCupComments'), {
        cupId: p.cupId, winnerLineupId: winnerId, winnerName: p.finalWinner?.name||'',
        comment, authorUid: currentUser.uid, authorName: authorDisplayName(), createdAt: serverTimestamp()
      });
    }
    _icPlay = null;
    _icUnsavedActive = false;
    closeModal();
    loadIdealCups();
  } catch(e) {
    alert('결과 저장 중 오류가 발생했습니다: ' + e.message);
    btn.disabled = false; btn.textContent = '결과 저장';
  }
};

window.openIdealCupRanking = async function(cupId) {
  openModal(`<div class="modal-title">📊 랭킹</div><div style="font-size:13px;color:var(--text2)">불러오는 중...</div>`);
  let cup;
  try {
    const snap = await getDoc(doc(db,'idealCups',cupId));
    if (!snap.exists()) { closeModal(); return; }
    cup = { id:snap.id, ...snap.data() };
  } catch(e) { closeModal(); alert('랭킹을 불러오지 못했습니다: ' + e.message); return; }
  const lineups = [...(cup.lineups||[])].sort((a,b)=>
    (b.championCount||0)-(a.championCount||0) || ((b.matches?(b.wins||0)/b.matches:0) - (a.matches?(a.wins||0)/a.matches:0)));
  openModal(`<div class="modal-title">📊 ${esc(cup.title)} · 랭킹</div>
    <div style="max-height:50vh;overflow-y:auto;margin-bottom:10px">
    ${lineups.length===0 ? `<div style="font-size:13px;color:var(--text2)">아직 플레이 기록이 없습니다.</div>` :
    lineups.map((l,i)=>{
      const rate = l.matches ? Math.round((l.wins||0)/l.matches*100) : 0;
      return `<div style="display:flex;align-items:center;gap:10px;padding:8px 4px;border-bottom:0.5px solid var(--border)">
        <div style="width:22px;text-align:center;font-weight:700;color:var(--text2)">${i+1}</div>
        <div style="width:36px;height:36px;border-radius:6px;overflow:hidden;background:var(--bg2);flex-shrink:0;display:flex;align-items:center;justify-content:center">${l.imageUrl?icImgHtml(l.imageUrl,'width:100%;height:100%;object-fit:cover'):l.youtubeUrl?'<i class="ti ti-brand-youtube" style="color:var(--text2);font-size:14px"></i>':'<i class="ti ti-photo-off" style="color:var(--text2);font-size:14px"></i>'}</div>
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.name)}</div>
          <div style="font-size:11px;color:var(--text2)">우승 ${l.championCount||0}회 · 매치 승률 ${rate}% (${l.wins||0}/${l.matches||0})</div>
        </div>
      </div>`;
    }).join('')}
    </div>
    <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">닫기</button></div>`);
};

window.openIdealCupComments = async function(cupId) {
  openModal(`<div class="modal-title">💬 댓글</div><div style="font-size:13px;color:var(--text2)">불러오는 중...</div>`);
  let comments = [];
  try {
    const snap = await getDocs(collection(db,'idealCupComments'));
    comments = snap.docs.map(d=>({id:d.id,...d.data()}))
      .filter(c=>c.cupId===cupId)
      .sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));
  } catch(e) {}
  const cup = idealCups.find(c=>c.id===cupId);
  openModal(`<div class="modal-title">💬 ${cup?esc(cup.title):''} · 댓글</div>
    <div style="max-height:50vh;overflow-y:auto;margin-bottom:10px">
    ${comments.length===0 ? `<div style="font-size:13px;color:var(--text2)">아직 댓글이 없습니다.</div>` :
    comments.map(c=>{
      const date = c.createdAt ? new Date(c.createdAt.seconds*1000) : null;
      return `<div style="padding:8px 4px;border-bottom:0.5px solid var(--border)">
        <div style="font-size:12px;color:var(--text2);margin-bottom:2px">🏆 ${esc(c.winnerName||'-')}</div>
        <div style="font-size:13px;margin-bottom:4px;white-space:pre-line">${esc(c.comment)}</div>
        <div style="font-size:11px;color:var(--text2)">${esc(resolveAuthorName(c.authorUid, c.authorName))}${date?' · '+formatDate(date):''}</div>
      </div>`;
    }).join('')}
    </div>
    <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">닫기</button></div>`);
};

let rollingMessages = [];
async function loadRollingMessages(memberId) {
  try {
    const snap = await getDocs(collection(db, 'rollingMessages'));
    rollingMessages = snap.docs.map(d=>({id:d.id,...d.data()}))
      .filter(r=>r.toMemberId===memberId)
      .sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));
  } catch(e) { rollingMessages = []; }
  renderRollingPaperList(memberId);
}

function renderRollingPaperList(memberId) {
  const el = document.getElementById('rolling-paper-list');
  if (!el) return;
  if (rollingMessages.length===0) { el.innerHTML='<div style="font-size:13px;color:var(--text2)">아직 남겨진 메시지가 없습니다. 첫 메시지를 남겨보세요!</div>'; return; }
  el.innerHTML = rollingMessages.map(r=>`<div style="background:var(--bg2);border-radius:var(--radius);padding:10px 12px;margin-bottom:8px">
    <div style="font-size:13px;line-height:1.6;white-space:pre-line;overflow-wrap:anywhere">${esc(r.message)}</div>
    <div class="flex-between" style="margin-top:6px">
      <div style="font-size:11px;color:var(--text2)">- ${r.anonymous?'익명':esc(resolveAuthorName(r.fromUid, r.fromName))}</div>
      ${(isAdmin||(currentUser&&r.fromUid===currentUser.uid))?`<button class="btn btn-sm btn-danger" onclick="deleteRollingMessage('${r.id}','${memberId}')"><i class="ti ti-trash" style="font-size:11px"></i></button>`:''}
    </div>
  </div>`).join('');
}

window.openAddRollingMessage = function(memberId) {
  if (!currentUser) { requireLogin('롤링페이퍼 메시지를 남기려면 로그인이 필요합니다.'); return; }
  openModal(`<div class="modal-title">💌 롤링페이퍼 메시지 남기기</div>
    <textarea id="rp-message" rows="4" placeholder="따뜻한 한마디를 남겨주세요" style="width:100%;margin-bottom:10px"></textarea>
    <label style="display:flex;align-items:center;gap:6px;font-size:13px;margin-bottom:14px"><input type="checkbox" id="rp-anon"> 익명으로 남기기</label>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button>
    <button class="btn btn-primary" onclick="submitRollingMessage('${memberId}')">남기기</button></div>`);
};

window.submitRollingMessage = async function(memberId) {
  const message = document.getElementById('rp-message').value.trim();
  if (!message) { alert('메시지를 입력해주세요.'); return; }
  const anonymous = document.getElementById('rp-anon').checked;
  await addDoc(collection(db,'rollingMessages'), {
    toMemberId: memberId, message, anonymous,
    fromUid: currentUser.uid, fromName: authorDisplayName(),
    createdAt: serverTimestamp()
  });
  closeModal();
  toast('메시지를 남겼어요 💌');
  loadRollingMessages(memberId);
};

window.deleteRollingMessage = async function(id, memberId) {
  if (!confirm('이 메시지를 삭제할까요?')) return;
  await deleteDoc(doc(db,'rollingMessages',id));
  loadRollingMessages(memberId);
};

const UPDATES=[
  {version:'v4.23.1',date:'2026.12.02',items:['🖥️ 키쿠위키 컴퓨터 화면 개선 — 넓은 화면에서 빈 공간 없이 가운데로 넓게 보이고, 문서 오른쪽에 "최근 바뀐 문서·최근 토론·둘러보기" 카드가 붙음 (휴대폰 화면은 그대로)','컴퓨터에서 편집할 때 왼쪽 편집 칸, 오른쪽 미리보기를 나란히 보여주고 쓰는 대로 바로 바뀜','틀에서 안 채운 " * " 목록이나 빈 인용문(">")은 빈 점·빈 상자로 보이지 않게 정리']},
  {version:'v4.23.0',date:'2026.12.01',items:['📖 키쿠위키 오픈 (명예의 전당 아래 탭) — 나무위키처럼 회원 누구나 문서를 만들고 고치는 KIKU 백과사전','나무위키 문법(나무마크) 지원: 문단(== ==, 접힌 문단 ==# #==, 자동 번호·목차), 굵게·기울임·밑줄·취소선·위/아래첨자·글자 크기·색(다크 모드 색 따로), 링크·빨간 링크·앵커·하위 문서, 각주(이름 붙은 각주, 누르면 팝업), 목록·인용·가로줄, 표(칸 합치기·정렬·배경색·표 너비), 접기·꾸민 상자, 유튜브·나이·디데이·루비 등 매크로, 틀(include + @인자@), 분류, 넘겨주기(#redirect), 주석','키쿠 전용 매크로: [회원정보(이름)] 회원 정보 상자(가입일·참석·벙주·애창곡·업적 자동), [벙(날짜)] 그날 벙과 참석자, [최근벙(5)], [회원목록]','문서마다 역링크·토론·편집·역사·더보기(RAW·이동·삭제·보호). 역사에서 두 판 비교(바뀐 글자 강조)와 되돌리기, 삭제한 문서도 되살리기 가능','편집기: 버튼으로 문법 넣기, 미리보기, 바뀐 점 보기, 문단만 편집, 사진 올리기, 편집 요약, 쓰던 글 자동 임시 저장, 동시에 고치면 편집 충돌 안내(덮어쓰기 방지)','대문(꾸밀 수 있는 키쿠위키:대문 문서 + 최근 바뀐 문서·최근 토론·문서가 필요한 회원), 검색(자동완성·초성 검색·본문 검색), 최근 변경·최근 토론, 특수 기능(모든 문서·분류 목록·작성이 필요한 문서·고립된 문서·분류 안 된 문서·오래된/짧은/긴 문서·회원 문서 현황·틀·넘겨주기·내 기여·랜덤)','회원 별명으로 검색·링크해도 그 회원 문서로 넘어가고, 회원 프로필에 "📖 키쿠위키" 버튼 추가. 주소(#wiki/w/문서이름)로 문서 링크 공유 가능']},
  {version:'v4.22.1',date:'2026.12.01',items:['📦 사진 업로드 오류(storage/quota-exceeded) 해결 — 2026년 2월부터 Firebase 무료(Spark) 요금제에서는 사진 저장소(Storage)를 쓸 수 없게 바뀌어서, 이상형월드컵 만들기·프로필 사진·게시글 사진·갤러리 업로드가 전부 실패하던 문제','이제 Storage가 막혀 있으면 사진을 알맞은 크기로 줄여서(WebP/JPG) 앱 DB(Firestore)에 대신 저장하고 화면에서 그대로 보여줌. 무료 요금제 그대로 사용 가능','갤러리는 예전 Storage 사진과 새로 DB에 올린 사진을 함께 보여주고, Storage를 쓸 수 없을 때 안내 문구 표시. 사진·이상형월드컵을 지우면 DB에 저장된 사진도 함께 정리']},
  {version:'v4.22.0',date:'2026.12.01',items:['💸 정산 문구를 사람 중심으로 변경 — 맨 위에 "인당 보낼 금액"만 간단히 보여주고, 아래 "📝 내역"에 "사탕 = 레드버튼(12,600) + 뇌산마을(15,050) + … = 37,150원"처럼 사람마다 어떤 항목이 얼마인지 설명','내역은 "항목별 자세히 / 묶어서 간단히 / 빼기" 중에 고를 수 있고, 예전처럼 "항목 금액 ÷ 인원" 줄도 넣을 수 있음 (고른 방식은 기기에 기억됨)','정산 항목에 "묶음" 칸 추가 — 음료·디저트를 "카페"로 묶는 식으로 간단히 보기에서 합쳐서 표시. 비워두면 "보겜 콜라·보겜 아이스티"처럼 앞 단어가 같은 항목끼리 자동으로 묶임','📋 텍스트로 정산 입력 — 영수증 메모·예전 정산 문구를 대충 붙여넣으면 항목·금액·사람을 알아서 정리 (88200 / 88,200원 / 8.5=8,500원 / 2만, "두개·2잔·x2" 수량, "전원·○○ 빼고", 괄호 속 이름, [카페] 같은 묶음 줄). 기존 항목 뒤에 추가하거나 통째로 바꾸기 선택','✏️ 저장된 정산 수정 — 정산 목록·보기 화면의 "수정"으로 계산기에 다시 불러와서 고친 뒤 저장 (운영진 또는 정산을 만든 사람)']},
  {version:'v4.21.0',date:'2026.12.01',items:['📥 벙 가져오기 (벙 관리 탭 → 가져오기) — 카톡·소모임의 벙 공지나 참석 명단을 복사해서 붙여넣으면 날짜·시간·장소·벙주·참석자를 알아서 찾아서 등록. 오타가 난 이름(예: 박서쥰 → 박서준)도 비슷한 회원으로 찾아주고, "불참" 아래 적힌 이름은 빼고, 처음 보는 닉네임은 누구인지 한 번 골라주면 별명으로 기억해서 다음부터 자동 인식','카톡 단톡방 "대화 내보내기" 파일(휴대폰·PC·아이폰·맥 형식)을 올리면 그 안의 벙 공지·명단을 날짜별로 찾아 한꺼번에 등록 (명단 이어쓰기는 가장 많이 채워진 마지막 명단 사용, 이미 있는 벙은 참석자만 합치기)','소모임처럼 복사가 안 되는 앱은 스크린샷으로 — 휴대폰 기본 글자 인식(아이폰 "텍스트 인식", 갤럭시 "텍스트 추출")으로 복사해 붙여넣거나, 앱에서 캡처 이미지를 골라 바로 글자 인식 (여러 장 가능, 다크 모드 캡처도 지원)','🙋 갈게요 — 예정된 벙에 회원이 직접 "갈게요"를 누르면 참석 예정자로 표시, 운영진은 "갈게요 N명 → 참석자로" 한 번에 반영','✅ 출석 코드 — 벙 당일 벙주·운영진이 4자리 코드를 열면 회원들이 자기 폰에서 코드를 입력해 스스로 출석 체크 (코드 화면에 출석한 사람이 실시간으로 뜸, 끝나면 코드 닫기)','🔒 회원 전용 보호 (회원 명단 탭 → 접근 보호) — 프로필이 연결된 회원만 앱을 쓸 수 있게 하는 보안 규칙 추가. 처음 온 사람은 명단에서 이름을 골라 연결 요청 → 운영진이 승인하면 화면이 자동으로 열림. 회원 목록은 운영진이 앱을 열 때 자동으로 맞춰지고, 한꺼번에 여러 명이 빠지는 실수는 막아둠 (Firebase 콘솔에 규칙을 붙여넣어야 켜짐)','🎁 나의 연말 결산 카드 — 올해 몇 번 왔는지, 출석 순위, 제일 많이 만난 사람, 최애 장소, 받은 상, "나의 KIKU 타입"을 카드 한 장으로. 이미지(1080×1920)로 저장·공유 가능 (프로필·명예의 전당에서)','🎲 노래방 도우미 (놀이터) — 오늘 참가자로 부를 순서 정하기, 룰렛으로 한 명 뽑기, 팀 나누기, "오늘 뭐 부르지?" 곡 뽑기(부를 사람까지 같이 뽑기)','🎤 애창곡(18번) — 내 프로필 수정에서 최대 10곡 등록, 프로필에 표시되고 노래방 도우미 곡 뽑기와 인트로 퀴즈에 사용','🎧 노래 인트로 퀴즈 (놀이터) — 유튜브 링크가 있는 추천곡·애창곡 앞부분을 1~10초만 듣고 맞히기. 혼자 풀기(4지선다, 짧게 들을수록 고득점, 퀴즈 명예의 전당)와 다같이 모드(정답 공개 + 맞힌 사람 점수) 지원, 재생이 막힌 영상은 자동으로 다른 곡으로 교체','📲 홈 화면에 앱으로 설치 (위쪽 "앱 설치") — 주소창 없이 앱처럼 열리고 인터넷이 잠깐 끊겨도 화면이 열림. 아이폰·안드로이드·카톡 브라우저별 설치 방법 안내','📅 캘린더 추가 — 예정 벙을 구글 캘린더에 바로 추가하거나 파일로 받아 아이폰·삼성 캘린더에 추가 (2시간 전 알림 포함), 다가오는 벙을 한 번에 받기도 가능','[버그 수정] 내 프로필을 저장해도 보고 있던 프로필 화면이 바로 바뀌지 않던 문제 수정']},
  {version:'v4.20.0',date:'2026.12.01',items:['🏆 KIKU 어워즈(연말 시상식) 추가 — 명예의 전당 맨 위에서 연도를 골라 "올해의 ~" 상을 확인. 1년 활동 기록으로 신인상·DJ·사진작가·올빼미·떡밥 제조기·주말 전사·퇴근 후 노래방상·번개맨·정모 지킴이·탐험가·컴백상·성장상·인싸상·케미상(짝꿍)·소통왕·칭호 수집가·업적 사냥꾼·꾸준상·불꽃상·벙주상·대상까지 자동으로 뽑음','"🎬 시상식 시작"을 누르면 전체 화면 시상식 모드 — 올해 결산(벙 횟수·연인원·새 식구·가장 뜨거웠던 달·올해의 성지·올해의 노래) 후 상마다 "두구두구" → 발표 → 꽃가루 순서로 하나씩 공개. 화면 터치·→·스페이스로 진행, ←로 이전, 전체 화면 버튼 지원 (빔프로젝터·TV 띄우기용)','"🎁 상 골고루 나누기"(기본 켜짐) — 한 사람이 상을 휩쓸지 않도록 대상 외에는 한 사람당 최대 2개까지, 넘치면 다음 순위에게 돌아감. 동점일 때는 참석 횟수 등으로 순위를 가려 공동 수상이 줄어들도록 함','🗳️ 회원 투표 인기상 — 분위기 메이커·보컬상·리액션 장인·무대 장인·천사상·인기상 (운영진이 부문 추가·수정, 투표 열기/닫기, 결과 공개 여부 설정). 결과는 시상식 모드에서 대상 직전에 발표','"📋 수상 결과"에서 전체 수상자를 한 번에 확인 (스포 방지로 이름을 눌러야 보임, "모두 공개" 가능)','통계 탭에 기간 선택 추가 — 최근 2개월 / 전체 기간 / 연도별 / 월별로 골라보고 ◀ ▶로 이전·다음 달(해) 넘기기. 기간별 최다 인원 벙·가장 많이 간 장소·인기 요일·벙주 왕 하이라이트, 연도를 고르면 월별 막대그래프(누르면 그 달로 이동), 아래 월별 리포트의 달을 눌러도 이동','명예의 전당에도 기간 선택 추가 — 지난 달·다른 달·연도별·역대 기록으로 벙주 왕·참석왕·참여율 TOP 3·연속 참석·벙주 랭킹·월별 MVP·이달의 칭호를 볼 수 있음 (기본은 이번 달, 이번 달에 아직 벙이 없으면 가장 최근 달). 월별 MVP를 누르면 그 달 기록으로 이동, 칭호 최다 수상자 표시','업적이 16개 → 53개로 대폭 추가 — 단계별 출석(10·30·50·100회)·연속 개근(3·5·10연속)·매달 출석(6·12개월)·정모/번개/주말/평일·벙주 단계·마당발/인싸/단짝/탐험가/단골집·새해 첫 벙/송년 벙/크리스마스·게시판/노래 추천·2·3주년, 새 히든 업적(벙 마라톤·하루 두 탕·개척자·단둘이 벙·완벽한 한 달·돌아온 탕아·노래방 출근러)','명예의 전당에 업적 랭킹(희귀한 업적부터 표시)과 📖 업적 도감 추가 — 업적마다 달성 인원과 희귀도(전설·영웅·희귀·일반), 눌러서 달성한 회원 보기. 프로필 업적은 분류별로 묶고 아직 못 딴 업적은 진행도(예: 23/30) 표시','12월·1월에는 대시보드에 KIKU 어워즈 바로가기 표시','통계·명예의 전당·업적·시상은 이미 진행된 벙만 계산 (미리 등록해둔 예정 벙의 참석자가 먼저 업적을 받던 문제 수정)']},
  {version:'v4.19.0',date:'2026.12.01',items:['이상형월드컵 이미지 링크가 엑스박스로 바뀌던 문제 대응 — 링크로 넣은 이미지는 이제 앱 저장소에 복사해서 보관하므로, 원본 사이트에서 사진이 지워지거나 주소가 바뀌어도 계속 보임. 이미 만들어둔 월드컵은 "수정" → "저장"을 한 번 누르면 아직 살아있는 링크 이미지가 모두 보관됨 (일부 사이트는 복사를 막아둬서 링크로만 저장되며, 이 경우 따로 안내)','이상형월드컵 수정 화면에서 라인업 옆 ✏️ 버튼으로 이름·사진·링크를 바로 바꿀 수 있음 — 더 이상 삭제 후 다시 추가할 필요 없고, 투표 기록(승수·우승 횟수)도 그대로 유지. 만들기 화면에서도 같은 방식으로 수정 가능','이미지가 깨진 라인업은 수정 화면에서 빨간색으로 표시되고 "깨진 것만 보기"로 모아볼 수 있음. 목록·플레이·랭킹 화면에서는 엑스박스 대신 "이미지를 불러올 수 없어요" 표시','이미지 링크를 추가할 때 열리지 않는 링크는 바로 알려줌, 다른 사이트에서 퍼가는 것을 막는 일부 사이트 이미지도 보이도록 개선','[버그 수정] 만들기 중 라인업을 삭제하고 임시저장 → 불러오기 후 새로 추가하면 라인업 id가 겹쳐 투표 기록이 엉뚱한 라인업에 쌓일 수 있던 문제 수정','[버그 수정] 수정 화면을 열어둔 사이에 다른 회원이 플레이한 투표 기록이 수정 저장 시 덮어써지던 문제 수정']},
  {version:'v4.18.1',date:'2026.11.30',items:['[버그 수정] 이미 프로필이 연결된 계정으로 로그인해도 "내 프로필 연결" 팝업이 뜨던 문제 수정 — 로그인 0.6초 뒤에 무조건 연결 여부를 확인해서, 휴대폰처럼 회원 명단이 늦게 도착하면 연결 안 된 계정으로 잘못 판단하고 빈 명단과 함께 팝업이 떴음. 이제 회원 명단을 실제로 받은 뒤에만 확인','연결 요청을 이미 보낸 상태면 팝업 대신 안내만 표시, 연결 팝업이 떠 있는 동안 운영진이 승인하면 팝업이 자동으로 닫힘, 명단을 불러오기 전에 "내 프로필 연결"을 누르면 잠시 후 다시 눌러달라고 안내']},
  {version:'v4.18.0',date:'2026.10.04',items:['화면 효과 추가 — 탭을 옮길 때 내용이 부드럽게 떠오르고, 팝업이 열리고 닫힐 때 자연스럽게 나타났다 사라지도록 변경','저장·삭제·복사 등을 하면 화면 아래에 잠깐 결과 알림(토스트)이 떴다 사라짐','앱을 처음 열 때 빈 화면 대신 🎤 로딩 화면 표시, 다크 모드도 첫 화면부터 바로 적용','오늘 있는 벙은 대시보드에 "오늘 · D-DAY"로 강조, 벙 목록에는 "오늘" 배지가 은은하게 깜빡임','참석자 태그가 추가될 때 톡 튀어나오는 효과, 통계·명예의 전당 막대그래프가 차오르는 효과, 카드에 마우스를 올리면 살짝 떠오르는 효과','다크/라이트 모드 전환 시 색이 부드럽게 바뀜, 버튼을 누르면 살짝 눌리는 느낌 추가, 저장 중인 버튼에는 로딩 표시','기기에서 "동작 줄이기"를 켜둔 경우에는 애니메이션이 자동으로 꺼짐']},
  {version:'v4.17.0',date:'2026.10.04',items:['유령 현황 기준 통일 — 기산일이 지난 뒤 정리를 마치기 전까지는 대시보드·회원 명단·유령 정리 탭이 모두 "이번 정리" 기준으로 표시되고, 초기화(또는 "이미 정리했어요")를 누르면 "다음 정리" 기준 미리보기로 바뀜 (예전에는 기산일 다음 날부터 지난주에 온 회원까지 전부 유령 대상으로 보였음). 정리 완료 상태는 서버에 저장되어 다른 운영진 화면에도 반영 (저장 권한이 없으면 완료를 누른 기기에만 반영된다고 알려줌), 실수로 완료했으면 "완료 취소"로 되돌릴 수 있음','운영진에게는 이번 정리가 남아 있으면 대시보드 상단에 "정리하기" 안내 표시, 다음 정리일까지 남은 날짜를 달력 날짜 기준으로 정확히 계산','벙 목록을 월별로 묶어 보여주고 벙 이름·장소·참석자(별명 포함)로 검색 가능, 예정 벙에는 D-day 표시','벙 추가·수정 시 예전에 입력했던 장소·시간·주제를 자동완성으로 추천, 벙 이름을 비워두면 "10월 4일 번개"처럼 자동으로 지어짐','캘린더에서 날짜를 누르면 그날 벙을 바로 추가(운영진), "오늘" 버튼으로 이번 달로 바로 이동, 벙 상세에서 바로 수정 가능','회원 명단에서 이름을 누르면 그 회원 프로필로 이동, 회원 수 표시, 검색은 이름·별명 모두에서 대소문자 무시','지금 보던 탭이 주소 끝(#members 등)에 기억되어 새로고침해도 그대로 유지되고, 휴대폰 뒤로가기로 이전 탭으로 돌아가거나 열린 팝업만 닫을 수 있음. Esc 키로도 팝업 닫기','갤러리 사진 크게 보기에서 좌우 버튼·키보드 화살표·스와이프로 사진 넘기기','공지사항 빨간 점은 마지막으로 확인한 뒤 새 공지가 올라왔을 때만 표시','통계 탭의 "최근 2개월"을 오늘 기준 최근 두 달로 변경 (기산일 직후에는 기간이 며칠뿐이라 통계가 거의 비어 보이던 문제)','백업 파일에 게시글·플레이리스트·시즌 업적·정산 내역까지 함께 저장','휴대폰에서 입력칸을 누를 때 화면이 확대되던 문제 방지, 금액 입력칸은 숫자 키패드로 열림','카카오톡 인앱 브라우저처럼 복사 기능이 막힌 환경에서도 공지·정산·회고·퇴출 메시지 복사가 되도록 보완','오늘의 노래 추천에 유튜브 링크가 있으면 바로 듣기 링크 표시, 연결이 끊기면 상단 상태줄에 오류 표시']},
  {version:'v4.16.1',date:'2026.10.04',items:['[버그 수정] 정산에서 "벙 선택"으로 시작했다가 "직접 입력"으로 바꾸면, 아무도 체크하지 않았는데 이전 벙 참석자 인원수로 나눠 계산되고 정산 텍스트에 회원 ID가 찍히던 문제 수정 — 모드나 벙을 바꾸면 항목 참여자가 새 참가자 기준으로 다시 맞춰짐','[버그 수정] 정산 직접 입력에서 참가자를 나중에 추가하면 이미 만든 항목에 포함되지 않던 문제 수정 (추가한 사람은 모든 항목에 자동 포함, 빠지는 항목만 체크 해제)','[버그 수정] 정산 저장 후 정산 탭 목록에 바로 안 보이던 문제, 항목명을 비워두면 금액은 계산되는데 저장 내역에서는 빠지던 문제 수정','[버그 수정] 벙 추가·수정 참석자 목록에서 체크박스를 직접 누르면 선택이 안 되고, 이름 글자를 눌러야만 선택되던 문제 수정 (체크박스와 위쪽 태그가 항상 같게 유지)','[버그 수정] 일반 회원·게스트에게도 화면이 다시 그려지면 벙·회원 수정/삭제 버튼이 보이던 문제 수정','[버그 수정] 한국 시간 오전 9시 전에 벙·회원을 추가하면 기본 날짜가 어제로 들어가던 문제, 오늘 있는 벙이 오전 9시 이후 "완료"로 바뀌고 대시보드에서 사라지던 문제 수정','[버그 수정] 회원 명단 정렬(가입일순/이름순/참여율순)을 바꿔도 아무 변화가 없던 문제 수정','[버그 수정] 회원 프로필 검색에서 프로필 사진이 있는 회원은 검색되지 않던 문제 수정','[버그 수정] 한글 입력 중 엔터를 누르면 마지막 글자가 입력칸에 남거나 댓글이 두 번 등록될 수 있던 문제 수정','[버그 수정] 저장 버튼을 빠르게 두 번 누르면 벙·회원·글이 두 개씩 저장되던 문제 수정 (처리 중에는 버튼 잠금)','[버그 수정] 노래 토너먼트 투표창을 바깥 클릭으로 닫으면 투표가 바뀔 때마다 창이 다시 뜨던 문제 수정','[버그 수정] 12월 말에 1월 초 가입 기념일이 보이지 않던 문제 수정, 참석자에서 빠져 최근 참여일이 앞당겨질 때 "유령에서 부활" 업적이 잘못 달리던 문제 수정','[보안] 게시글 제목·닉네임·메모 등에 HTML/스크립트를 넣으면 다른 사람 화면에서 실행될 수 있던 문제 수정 — 사용자가 입력한 글은 모두 글자 그대로 표시']},
  {version:'v4.16.0',date:'2026.10.04',items:['벙 추가 시 구분 기본값을 "번개"로 변경','회원 별명 기능 추가 — 회원 명단에 "별명" 칸이 생기고 회원 추가·수정 화면, 별명 칸의 편집 버튼, "별명 관리"(전체 회원 한 번에 입력)에서 별명을 넣을 수 있음 (예: 고의석 → 의석, uiseok)','벙 참석자·정산 이름 입력 시 대소문자·띄어쓰기를 구분하지 않고(hyeon → Hyeon), 별명으로도 입력 가능(의석 → 고의석). 두 글자 이상이면 일부만 입력해도 한 명으로 특정되면 바로 추가','입력하는 동안 아래 회원 목록이 이름·별명으로 바로 걸러지고, 여러 명이 해당되면 누구인지 고르라고 안내, 없는 이름은 안내 문구 표시','정산 직접 입력에서 이름을 치면 회원 추천이 뜨고, 회원 명단에 없는 이름은 게스트로 구분 표시. 직접 입력 정산에 이름을 붙일 수 있음','별명이 다른 회원 이름·별명과 겹치면 저장 전에 알려줌']},
  {version:'v4.15.0',date:'2026.08.03',items:['유령 정리 탭에 정리 주기 선택 드롭다운 추가 — 기산일이 지나면 이전 두 달 판정 기준을 더 이상 볼 수 없던 문제 수정, 이번 정리 주기가 지난 뒤에도(다음 짝수 달 1일 전까지) 목록 조회·초기화가 계속 가능하며 최근 12회분의 지난 정리 주기와 다음 정리 예정도 조회 가능']},
  {version:'v4.14.0',date:'2026.06.25',items:['이상형월드컵 카드에 "수정" 버튼 추가 — 제작자 본인만 제목/설명/라인업(추가·삭제)을 수정할 수 있음, 기존 라인업의 투표 기록(승수·우승 횟수)은 유지되며 라인업을 삭제하면 해당 기록도 함께 삭제된다는 안내 표시']},
  {version:'v4.13.1',date:'2026.06.25',items:['[버그 수정] 공지사항·게시판·댓글·이상형월드컵 댓글/제작자·롤링페이퍼·사이드바 등 앱 곳곳에 닉네임이 구글 계정 이름으로 표시되던 문제 수정 — 프로필이 연결된 회원은 항상 프로필 닉네임으로 표시되도록 통일','회원이 닉네임을 변경하면 과거에 작성한 글/댓글/롤링페이퍼에 표시되는 이름도 즉시 새 닉네임으로 함께 바뀌도록 변경 (작성 시점에 저장된 이름이 아니라 매번 최신 프로필 이름을 조회해서 표시)','사이드바 좌측 상단 사용자 표시명이 운영진 여부와 무관하게 항상 최신 프로필 닉네임으로 갱신되도록 수정 (기존에는 운영진 권한이 바뀔 때만 갱신되어 계속 구글 이름으로 남아있던 문제)']},
  {version:'v4.13.0',date:'2026.06.25',items:['이상형 월드컵 선택 애니메이션 방식을 변경 — 팝업 자체가 커지며 사진이 잘려 보이던 문제 해결 (영역 크기는 그대로 두고 사진만 확대/축소되는 방식으로 전환), 확대 후 화면을 보여주는 시간과 확대 애니메이션 속도를 살짤 늘림','이상형 월드컵 목록 카드의 썸네일 2장이 고정되지 않고 들어갈 때마다 라인업 중 무작위 2개로 표시되도록 변경','이상형 월드컵 강수 선택 옵션 개선 — 라인업 개수가 2의 거듭제곱이 아닐 때 무리하게 다음 거듭제곱(예: 37명에 64강)으로 건너뛰지 않고, 라인업 수에 맞는 가장 큰 짝수를 최대 옵션으로 제시 (예: 37명 → 4·8·16·32·36강, 41명 → 4·8·16·32·40강). 진행 중 인원이 홀수가 되는 라운드는 자동으로 한 명을 부전승 처리']},
  {version:'v4.12.0',date:'2026.06.25',items:['이상형 월드컵 플레이 화면에 선택 애니메이션 추가 — 후보 선택 시 고른 쪽이 화면을 가득 채우듯 커지고 반대쪽은 사라지는 모션 후 다음 대진으로 자동 전환 (사진/유튜브 영상 매치 모두 동일하게 적용)']},
  {version:'v4.11.2',date:'2026.06.25',items:['[버그 수정] 캘린더 탭에서 벙 이름이 길면 날짜 칸이 억지로 넓어지면서 모바일 화면이 깨지던 문제 수정 — CSS Grid 컬럼을 minmax(0,1fr)로 변경해 내용 길이와 상관없이 칸이 화면 폭에 맞춰 줄어들도록 함 (말줄임 처리는 원래도 있었지만 칸 자체가 늘어나 무용지물이었음)']},
  {version:'v4.11.1',date:'2026.06.25',items:['[버그 수정] 갤러리 사진 삭제(X) 버튼이 호버 시 보이도록 하는 CSS가 없어서 운영진도 버튼을 볼 수 없던 문제 수정 — 항상 표시되도록 변경 (모바일은 호버가 없어 이 방식이 맞음)']},
  {version:'v4.11.0',date:'2026.06.25',items:['반응형 개선 11단계: 회원 프로필 탭 — 프로필 상세의 4칸 통계(참여율/참석벙/연속/벙주)가 좁은 화면에서 너무 빡빡해지던 것을 2칸으로 전환','참석 벙 목록 테이블의 overflow:hidden → 가로 스크롤 방식으로 변경 (프로필 목록 그리드, 월별 차트, 도장판, 궁합카드, 롤링페이퍼는 기존부터 반응형이라 손 안 댐)']},
  {version:'v4.10.0',date:'2026.06.25',items:['반응형 개선 10단계: 놀이터 탭 — 진행 중인 노래 토너먼트 카드의 제목과 투표/다음라운드 버튼이 좁은 화면에서 줄바꿈되도록 수정 (이상형월드컵 카드/투표 화면은 이전 패치에서 이미 대응돼 있어 추가 수정 없음)']},
  {version:'v4.09.0',date:'2026.06.25',items:['반응형 개선 9단계: 명예의 전당 탭 — 연속참석 스트릭/벙주 랭킹 테이블의 overflow:hidden → 가로 스크롤 방식으로 변경해 좁은 화면에서 내용이 잘리지 않게 수정']},
  {version:'v4.08.0',date:'2026.06.25',items:['반응형 개선 8단계: 통계 탭 — 참여율 테이블, 월별 벙현황 테이블의 overflow:hidden → 가로 스크롤 방식으로 변경해 좁은 화면에서 그래프·숫자가 잘리지 않게 수정 (분기별 리포트 카드는 기존부터 반응형이라 손 안 댐)']},
  {version:'v4.07.0',date:'2026.06.25',items:['반응형 개선 7단계: 유령 정리 탭 — 퇴출 대상/연락완료 테이블도 회원 명단과 동일하게 overflow:hidden → 가로 스크롤 방식으로 변경해 좁은 화면에서 내용이 잘리지 않게 수정','상단 기산일 안내 텍스트 + 퇴출메시지/초기화 버튼 줄이 좁은 화면에서 줄바꿈되도록 수정']},
  {version:'v4.06.0',date:'2026.06.25',items:['반응형 개선 6단계: 벙 관리 탭 — 벙 카드의 버튼 줄(공지/회고/정산/수정/삭제, 최대 5개)이 좁은 화면에서 카드 밖으로 넘치지 않고 줄바꿈되도록 수정','벙 제목 영역도 좁아지면 줄어들도록 보강','벙 추가/수정 모달의 참석자 검색 입력칸 보강']},
  {version:'v4.05.0',date:'2026.06.25',items:['반응형 개선 5단계: 회원 명단 탭 — 8개 컬럼짜리 회원 테이블이 좁은 화면에서 내용이 잘려서 안 보이던 문제 수정 (overflow:hidden → 가로 스크롤 가능하게 변경, 테이블은 최소폭 유지해 글자도 안 눌림)','프로필 연결 요청 카드가 좁은 화면에서 줄바꿈되도록 보강']},
  {version:'v4.04.0',date:'2026.06.25',items:['반응형 개선 4단계: 정산 탭 — 정산 계산기의 항목명·금액 입력 줄이 좁은 화면에서 항목명 입력칸을 누르지 않고, 금액·원·삭제 버튼이 자동으로 다음 줄로 내려가도록 변경','참가자 직접입력 칸도 좁은 화면에서 눌리지 않게 보강','정산 목록 카드의 제목/보기·삭제 버튼 영역도 다른 탭과 동일하게 안 밀리도록 수정']},
  {version:'v4.03.0',date:'2026.06.25',items:['반응형 개선 3단계: 게시판 탭 — 자유게시판/건의사항/노래추천 서브탭 버튼 줄이 좁은 화면에서 페이지 전체를 가로로 밀어내지 않도록 그 줄만 가로 스크롤되게 변경','게시글 카드의 제목·수정/삭제 버튼 영역도 공지카드와 동일하게 제목은 줄어들고 버튼은 고정폭 유지되도록 수정']},
  {version:'v4.02.0',date:'2026.06.25',items:['반응형 개선 2단계: 공지사항 탭 — 공지 카드의 제목·태그 영역과 수정/삭제 버튼이 좁은 화면에서 서로 밀리지 않도록 영역 분리 (제목은 줄어들고 버튼은 항상 고정폭 유지)']},
  {version:'v4.01.0',date:'2026.06.25',items:['반응형 전면 개편 시작으로 대버전 4 시작 (앱 전체 탭을 순차적으로 모바일 대응시키는 대규모 작업)','반응형 개선 1단계: 대시보드 탭 — 회원현황/유령현황, 최근 벙/MVP·신규·기념일 카드가 좁은 화면(640px 이하)에서 2단 그리드 대신 1단으로 쌓이도록 변경','모바일 화면에서 본문 좌우 여백, 히어로 카드·통계 카드 내부 여백을 화면 폭에 맞게 축소']},
  {version:'v3.14.0',date:'2026.06.25',items:['버전 표기 체계를 X.YY.Z 방식으로 변경 — X: 구조 개편(Firebase 전환, 놀이터 탭 신설 등) 시점에만 증가 / YY: 기능 업데이트마다 증가, X가 오르면 01부터 다시 시작 / Z: [버그 수정] 항목에서만 증가, YY가 오르면 0으로 초기화','기존 v1.0 ~ v3.14 패치 내역도 새 체계 기준으로 전체 재정리 (날짜·내용은 그대로, 버전 번호만 변경)']},
  {version:'v3.13.2',date:'2026.06.24',items:['[버그 수정] 이상형월드컵 카드의 버튼(시작/랭킹/댓글/삭제)이 폭이 좁을 때 삭제 아이콘만 다음 줄로 내려가던 문제 수정 — 카드 최소 폭을 220px → 270px로 늘려 버튼 4개가 한 줄에 여유있게 들어가도록 조정']},
  {version:'v3.13.1',date:'2026.06.24',items:['[버그 수정] 노래 토너먼트 투표 화면에서 "들어보기"를 여러 곡 연속으로 누르면 모든 곡이 동시에 재생되던 문제 수정 — 새 곡을 재생하면 이전에 재생 중이던 곡은 자동으로 정지']},
  {version:'v3.13.0',date:'2026.06.24',items:['놀이터 탭 진입 시 "이상형 월드컵"이 먼저 보이도록 하위 탭 순서 변경']},
  {version:'v3.12.0',date:'2026.06.24',items:['이상형 월드컵 목록 카드의 썸네일 영역을 더 크게 키우고, 사진이 잘리지 않고 전체가 보이도록 수정','"시작하기" 버튼 텍스트가 줄바꿈되던 문제 수정 ("시작"으로 축약, 줄바꿈 방지 처리)']},
  {version:'v3.11.0',date:'2026.06.24',items:['이상형 월드컵 플레이/최종 결과 화면의 팝업 크기를 크게 확대','사진이 정사각형이 아니어도 잘리지 않고 전체가 보이도록 수정 (빈 공간은 배경색으로 채움)']},
  {version:'v3.10.0',date:'2026.06.24',items:['이상형 월드컵 라인업 등록 화면에서 "설명" 입력칸 제거 — 이름에 바로 설명을 적는 방식으로 통일 (예: "김치찌개를 끓이는 티라노사우르스")','라인업 등록 시 사진 첨부 / 이미지 링크 / 유튜브 링크 중 하나는 다시 필수로 변경 (직전 업데이트에서 선택사항으로 바꿨던 것을 되돌림)']},
  {version:'v3.9.0',date:'2026.06.24',items:['이상형 월드컵 라인업 등록 시 사진/링크 없이 이름만으로도 등록 가능 (예: "김치찌개를 끓이는 티라노사우르스" 처럼 이름에 직접 설명을 적는 방식)','사진·영상이 없는 라인업은 목록·랭킹·플레이 화면에서 빈 이미지 아이콘으로 표시']},
  {version:'v3.8.0',date:'2026.06.24',items:['이상형 월드컵 라인업 등록 시 "이미지 링크(URL)" 직접 입력 옵션 추가 — 사진 첨부 / 이미지 링크 / 유튜브 링크 중 하나 선택 가능']},
  {version:'v3.7.0',date:'2026.06.24',items:['이상형 월드컵 제작 중 / 플레이 중에는 바탕 클릭이나 "취소"·"그만하기" 버튼을 눌러도 한 번 더 확인하도록 변경 — 실수로 화면이 꺼져서 작업 내용이 날아가는 것을 방지']},
  {version:'v3.6.0',date:'2026.06.24',items:['이상형 월드컵 목록 화면에 "임시저장 확인" 버튼 추가 — 제목/설명/라인업 개수와 썸네일을 미리 보고 "이어서 작성" 또는 "삭제" 선택 가능']},
  {version:'v3.5.0',date:'2026.06.24',items:['이상형 월드컵 카드에 "댓글" 버튼 추가 — 플레이 후 남겨진 우승 코멘트를 모아서 최신순으로 확인 가능','이상형 월드컵 제작 중 "임시저장" 기능 추가 — 계정별로 1개씩 저장되며, 다음에 "월드컵 만들기"를 눌렀을 때 이어서 작성할지 선택할 수 있음 (사진도 임시저장 시점에 미리 업로드되어 유지됨)','월드컵 만들기 완료 시 임시저장본은 자동으로 삭제됨']},
  {version:'v3.4.0',date:'2026.06.24',items:['이상형 월드컵 플레이 기능 추가 — 강수 선택 후 랜덤 대진표 생성, 1대1로 클릭하며 진출하는 방식','라인업 개수가 선택한 강수에 딱 맞지 않으면 부전승을 자동 배정해 대진표를 맞춤','사진 라인업과 유튜브 영상 라인업 모두 동일하게 "선택" 버튼으로 통일 (영상은 큰 화면으로 그 자리에서 바로 재생)','최종 우승 결정 시 우승자를 사진과 함께 보여주고, 로그인 회원은 한줄 코멘트 작성 가능','랭킹 화면 추가 — 라인업별 최종 우승 횟수와 매치 승률을 함께 표시']},
  {version:'v3.3.0',date:'2026.06.24',items:['놀이터 탭에 하위 탭 구조 추가 — "노래 토너먼트"(기존 이상형월드컵, 명칭 변경)와 "이상형 월드컵"(신규) 분리','이상형 월드컵 신설 — 회원 누구나 주제/설명/라인업(사진 또는 유튜브 링크)을 등록해 직접 만들 수 있음, 라인업 개수 제한 없음','이상형 월드컵 목록에 인기순/최신순 정렬 및 카드형 리스트(썸네일/제목/설명/참가 인원수) 추가, 삭제는 제작자 본인 또는 운영진만 가능','(플레이/랭킹 기능은 다음 업데이트에서 제공)']},
  {version:'v3.2.0',date:'2026.06.23',items:['노래 추천 게시판·플레이리스트에 유튜브 링크 입력 추가, "유튜브에서 찾기" 버튼으로 검색 결과 새 탭 바로 열기','유튜브 링크 없는 곡은 이상형월드컵 후보 목록에서 자동 제외, 입력 화면에 안내 문구 표시','이상형월드컵 투표 화면에서 "들어보기" 버튼으로 곡을 그 자리에서 바로 재생 가능']},
  {version:'v3.1.1',date:'2026.06.23',items:['[버그 수정] 노래 이상형월드컵 "시작" 버튼이 반응 없던 문제 수정 — Firestore가 지원하지 않는 중첩 배열 구조가 원인, 데이터 구조 변경 및 오류 발생 시 알림 표시 추가']},
  {version:'v3.1.0',date:'2026.06.23',items:['"놀이터" 탭 신설 — 노래 이상형월드컵을 명예의 전당에서 분리해 독립 탭으로 이동','"리포트" 탭을 "통계" 탭에 통합 (월별/분기별 리포트는 통계 화면 하단에서 확인)']},
  {version:'v2.9.0',date:'2026.06.23',items:['노래 이상형월드컵 추가 — 명예의 전당 탭에서 운영진이 추천곡으로 토너먼트 개설, 회원 투표로 라운드 진행, 우승곡은 역대 우승곡 명단에 영구 기록','롤링페이퍼 추가 — 회원 프로필에서 서로에게 메시지 남기기 (익명 가능), 본인/운영진만 삭제 가능']},
  {version:'v2.8.0',date:'2026.06.23',items:['프로필에 "출석 도장판" 추가 — 전체 벙을 도장 형태로 표시, 참석/불참 한눈에 확인','프로필에 "같이 가장 많이 만난 멤버" TOP3 카드 추가','벙 카드에 "회고" 버튼 추가 — 참석 인원, 첫 참석자, 오랜만에 복귀한 멤버, 단골 멤버 등을 자동 정리해 카카오톡 공유용 텍스트로 생성']},
  {version:'v2.7.1',date:'2026.06.23',items:['[버그 수정] 정산 계산기에서 금액 입력 시 한 글자만 쳐도 커서가 사라지던 문제 수정']},
  {version:'v2.7.0',date:'2026.06.18',items:['모임비 정산 계산기 추가 — 사이드바 "정산" 탭, 항목별 금액·참가인원 입력 시 자동 분담 계산','벙 선택 모드(참석자 자동 연동) / 직접 입력 모드 둘 다 지원, 벙 카드에서도 바로 정산 진입 가능','정산 내역은 정산 탭에 저장되어 나중에 다시 확인 가능, 오픈채팅 송금용 복사 텍스트 자동 생성']},
  {version:'v2.6.0',date:'2026.06.18',items:['게시판(자유게시판/건의사항) 글쓰기·수정 시 사진 최대 4장 첨부 가능','사진은 본문 원하는 위치에 삽입 가능 (커서 위치에 [이미지] 표시 자동 삽입, 자유롭게 이동 가능)']},
  {version:'v2.5.0',date:'2026.06.18',items:['가로 스크롤 버그 근본 원인 수정 (레이아웃 구조 문제) + 긴 글은 일정 글자 수 이후 "더보기"로 처리','공지사항 작성자명도 연동된 프로필 이름을 우선 사용하도록 수정']},
  {version:'v2.4.0',date:'2026.06.18',items:['회원에게 운영진/모임장 역할 부여 기능 추가 (회원 명단에서 지정, 동일 관리 권한)','오늘의 노래 추천 — 대시보드에 매일 자동 추천 (운영진 플레이리스트 + 노래 추천 게시판 추천곡 합산)','노래 추천 게시판 추가 — 곡명/아티스트/추천 이유 입력','게시판·공지·댓글에 긴 글(줄바꿈 없는 텍스트) 작성 시 페이지가 가로로 길게 늘어나던 버그 수정']},
  {version:'v2.3.0',date:'2026.06.18',items:['모바일/사파리 로그인 오류 수정 (팝업 우선 방식 + 실패 시 원인 표시)','로그인 없이 둘러보기(게스트 모드) 추가','구글 로그인 시 개인정보 수집·이용 안내 동의 절차 추가','회원 프로필 "목록으로" 버튼 작동 오류 수정','프로필 사진이 전체 회원 목록·이달의 MVP·이달의 벙주 카드에도 반영되도록 수정','운영진 계정도 회원 프로필 연동 가능하도록 수정 (즉시 연결), 회원 명단 탭에 "내 프로필 연결" 버튼 추가']},
  {version:'v2.2.0',date:'2026.06.18',items:['게시판 기능 추가 — 자유게시판, 건의사항(익명 가능), 댓글 기능','회원 프로필 ↔ 구글 계정 연결 시스템 (운영진 승인 방식)','프로필 커스텀 — 닉네임, 사진, 한줄소개, 최애곡/아티스트 (본인만 수정 가능)','통계 탭 기준을 최근 2개월 활동성으로 변경, 명예의 전당(전체 역대)과 역할 구분']},
  {version:'v2.1.0',date:'2026.06.17',items:['Firebase 전환 — 실시간 동기화, 회원별 Google 로그인','공지사항 탭 추가 — 작성/수정/삭제, 상단 고정, 중요 표시','운영진/일반 회원 권한 분리','Firebase Storage로 갤러리 전환']},
  {version:'v1.5.0',date:'2026.06.17',items:['캘린더 탭 추가','회원 프로필 탭 추가']},
  {version:'v1.4.0',date:'2026.06.17',items:['명예의 전당 강화 — 스트릭 랭킹, 벙주 랭킹, 월별 MVP']},
  {version:'v1.3.0',date:'2026.06.17',items:['대시보드 오른쪽 하단 — MVP, 신규 회원, 기념일, 업적 피드']},
  {version:'v1.2.0',date:'2026.06.16',items:['대시보드 리디자인, 업적 시스템, 사이드바 레이아웃']},
  {version:'v1.1.0',date:'2026.06.15',items:['최초 출시']},
];

function renderUpdates() {
  const el=document.getElementById('updates-content');
  if(!el)return;
  el.innerHTML=`<h3 style="margin-bottom:1rem">📋 패치 내역</h3>`+UPDATES.map(u=>`
    <div class="update-item"><div class="update-version">${u.version}</div><div class="update-date">${u.date}</div>
    <div style="font-size:13px;color:var(--text);line-height:1.8">${u.items.map(i=>`• ${i}`).join('<br>')}</div></div>`).join('');
}

// ══ 키쿠위키 ═══════════════════════════════════════════════════════════
// 나무위키처럼 회원 누구나 문서를 만들고 고치는 KIKU 백과사전. 문법 해석은 kiku-wiki.js.
// 저장 구조 (Firestore, 회원 전용 보안 규칙이 그대로 적용됨)
//  wikiPages/{w_문서이름}     현재 판: title, hid, text, rev, size, categories, links, includes, redirect, protect, deleted, created*/updated*, summary
//  wikiRevs/{hid_판번호}       모든 판 기록: hid, title, rev, text, size, delta, summary, action(create·edit·revert·move·delete·restore), by, byUid, at
//  wikiThreads/{id}            토론 주제: hid, title, topic, status(open·closed), createdBy*, lastAt, count
//  wikiComments/{스레드_번호}  토론 댓글: threadId, num, text, by, byUid, at, hidden
// hid(문서 고유번호)는 문서 이름을 바꿔도(이동) 그대로라서 역사·토론이 같이 따라감.
// 저장은 트랜잭션으로 "내가 고치기 시작한 판 번호"를 확인해서, 그새 다른 사람이 저장했으면 편집 충돌로 알려줌.
const WIKI_HOME = '키쿠위키:대문';
const WIKI_HELP = '키쿠위키:문법 도움말';
const WIKI_MAX_TEXT = 100000;
const WIKI_ACTIONS = ['home', 'w', 'edit', 'history', 'rev', 'diff', 'backlinks', 'discuss', 'thread', 'search', 'recent', 'recentdisc', 'special'];
let wikiPages = new Map();      // 제목 → 문서 (삭제된 문서도 역사를 위해 남아 있음)
let wikiReady = false, wikiLoadError = null, wikiDrawnReady = false;
let wikiUnsubs = [];
let wikiThreads = [];
let wikiRoute = { a: 'home', args: [] };
let wikiCurrentHash = 'wiki';
let wikiEdit = null;            // 편집 중인 상태
let wikiCommentUnsub = null;
let wikiRenderTok = 0;
let wikiPendingAnchor = '', wikiPendingSecEdit = null;
let wikiSearchQ = '';
let wikiLastData = null, wikiLastSig = '';
let _wikiAliasMap = null, _wikiAliasMembers = null;
const _wikiPlainCache = new Map();
let _wikiConflict = null, _wikiHist = null, _wikiRecent = [], wikiRecentFilterKey = 'all', _wikiDraftTimer = null;

const WIKI_DEFAULT_HOME = `{{{+1 '''KIKU 사람들이 함께 만드는 우리만의 백과사전'''}}}
회원, 벙, 노래, 사건사고… 우리 모임의 모든 것을 기록해요. 누구나 문서를 만들고 고칠 수 있어요!

== 둘러보기 ==
 * [[KIKU]] — 우리 모임 소개
 * [[:분류:회원]] — 회원 문서 모음
 * [[:분류:벙]] — 벙 기록
 * [[:분류:노래]] — KIKU 명곡들
 * [[키쿠위키:문법 도움말]] — 문서 쓰는 법

== 최근 벙 ==
[최근벙(5)]`;

const WIKI_HELP_TEXT = `{{{+1 키쿠위키 문서를 쓰는 법이에요.}}}
키쿠위키는 나무위키의 문법(나무마크)을 거의 그대로 따라요. 편집 화면 위쪽 버튼을 눌러도 자동으로 넣어줘요.
[목차]

== 문단 ==
{{{== 큰 제목 ==
=== 작은 제목 ===
==# 처음부터 접혀 있는 제목 #==}}}
 * 등호(=)가 많을수록 작은 제목이에요. 번호(1. 1.1.)와 목차는 자동으로 붙어요.
 * 제목을 누르면 그 문단을 접었다 펼 수 있고, 제목 오른쪽 [편집]을 누르면 그 문단만 고칠 수 있어요.

== 글자 모양 ==
||<:> '''문법''' ||<:> '''결과''' ||
|| {{{'''굵게'''}}} || '''굵게''' ||
|| {{{''기울임''}}} || ''기울임'' ||
|| {{{__밑줄__}}} || __밑줄__ ||
|| {{{~~취소선~~}}} / {{{--취소선--}}} || ~~취소선~~ ||
|| {{{^^위첨자^^}}} / {{{,,아래첨자,,}}} || 위^^첨자^^ 아래,,첨자,, ||
|| {{{{{{+2 큰 글씨}}}}}} (+1~+5, -1~-5) || {{{+2 큰 글씨}}} ||
|| {{{{{{#ff0000 빨간 글씨}}}}}} / {{{{{{#red 빨강}}}}}} || {{{#ff0000 빨간 글씨}}} ||
|| {{{{{{#red,#ffaaaa 글씨}}}}}} || {{{#red,#ffaaaa 밝은 화면·어두운 화면 색 따로}}} ||
|| {{{{{{'''문법''' 무시}}}}}} || {{{'''문법''' 무시}}} ||
|| {{{\\'''}}} (기호 앞에 역슬래시) || \\''' 기호가 그대로 ||

== 링크 ==
||<:> '''문법''' ||<:> '''설명''' ||
|| {{{[[문서 이름]]}}} || 다른 문서로 가는 링크. 아직 없는 문서는 빨간색으로 보이고, 누르면 바로 새 문서를 쓸 수 있어요 ||
|| {{{[[문서 이름|보이는 글]]}}} || 링크 글자를 다르게 ||
|| {{{[[문서 이름#s-2]]}}} / {{{[[#개요]]}}} || 그 문서의 2번 문단 / 이 문서의 '개요' 문단으로 ||
|| {{{[[https://youtube.com|유튜브]]}}} || 바깥 사이트 링크 (주소만 써도 자동으로 링크돼요) ||
|| {{{[[/하위]]}}} / {{{[[../]]}}} || 하위 문서(지금문서/하위) / 상위 문서 ||
|| {{{[[분류:회원]]}}} || 이 문서를 '회원' 분류에 넣기 (문서 위쪽에 표시돼요) ||
|| {{{[[:분류:회원]]}}} || 분류 문서로 가는 링크 ||
|| {{{[[파일:사진주소|width=300&align=center]]}}} || 사진 넣기. 편집 화면의 사진 버튼으로 올리면 자동으로 들어가요 ||

== 각주 ==
{{{문장 끝에 각주를 달아요.[* 각주 내용은 문서 아래에 모여요.] 이름 붙은 각주[*A 이름은 A] 같은 각주 다시 쓰기[*A]}}}
문장 끝에 각주를 달아요.[* 각주 내용은 문서 아래에 모여요.] 이름 붙은 각주[*A 이름은 A] 같은 각주 다시 쓰기[*A]
 * 각주 번호를 누르면 내용이 바로 떠요. {{{[각주]}}}를 쓰면 그 자리에 지금까지의 각주를 모아 보여줘요.
[각주]

== 목록과 인용 ==
{{{ * 점 목록
  * 두 칸 띄우면 안쪽 목록
 1. 번호 목록
 1. 번호는 자동으로 늘어나요
> 인용문
> > 겹친 인용문
----  ← 하이픈 4개는 가로줄}}}
 * 점 목록
  * 두 칸 띄우면 안쪽 목록
 1. 번호 목록
 1. 번호는 자동으로 늘어나요
> 인용문
> > 겹친 인용문
----

== 표 ==
{{{||<-2><:> 가운데 · 두 칸 합치기 ||
||<|2> 세로 두 칸 || 오른쪽 위 ||
|| 오른쪽 아래 ||
||<#ffeeaa> 노란 배경 || 칸 ||}}}
||<-2><:> 가운데 · 두 칸 합치기 ||
||<|2> 세로 두 칸 || 오른쪽 위 ||
|| 오른쪽 아래 ||
||<#ffeeaa> 노란 배경 || 칸 ||
 * 칸 옵션: {{{<-숫자>}}} 가로 합치기, {{{<|숫자>}}} 세로 합치기, {{{<(>}}} {{{<:>}}} {{{<)>}}} 왼쪽·가운데·오른쪽, {{{<#색>}}} 또는 {{{<bgcolor=#색>}}} 배경, {{{<color=#색>}}} 글자색, {{{<width=100>}}}
 * 표 옵션(아무 칸에나): {{{<tablewidth=100%>}}} {{{<tablealign=center>}}} {{{<tablebgcolor=#색>}}} {{{<tablebordercolor=#색>}}}, 줄 옵션 {{{<rowbgcolor=#색>}}}
 * 칸 안 글자 앞뒤 띄어쓰기로도 정렬돼요: {{{|| 가운데 ||}}} {{{|| 오른쪽||}}} {{{||왼쪽 ||}}}
 * 첫 줄을 {{{|표 제목| 내용 || 내용 ||}}}처럼 쓰면 표 제목이 붙어요.

== 접기와 상자 ==
{{{{{{#!folding [ 펼치기 · 접기 ]
숨겨둘 내용
}}}}}}
{{{#!folding [ 펼치기 · 접기 ]
숨겨둔 내용이에요. '''문법'''도 그대로 쓸 수 있어요.
}}}
{{{{{{#!wiki style="border:2px solid #f9c; border-radius:8px; padding:8px"
꾸민 상자
}}}}}}
{{{#!wiki style="border:2px solid #f9c; border-radius:8px; padding:8px"
꾸민 상자 (style에는 색·테두리·여백·정렬 같은 꾸미기만 쓸 수 있어요)
}}}
 * 여러 줄을 {{{{{{ }}}}}}로 감싸면 문법이 적용되지 않는 코드 상자가 돼요.

== 매크로 ==
||<:> '''문법''' ||<:> '''결과''' ||
|| {{{[목차]}}} || 문단 목차 (문단이 2개 이상이면 자동으로도 나와요) ||
|| {{{[각주]}}} || 각주 모아 보기 ||
|| {{{[br]}}} || 줄바꿈 ||
|| {{{[date]}}} || [date] ||
|| {{{[age(2000-01-01)]}}} || 만 나이: [age(2000-01-01)] ||
|| {{{[dday(2026-01-01)]}}} || 그날부터 지난 날 수: [dday(2026-01-01)] (남은 날은 -로 나와요) ||
|| {{{[youtube(영상 주소)]}}} || 유튜브 영상 넣기 ({{{[youtube(주소, start=30)]}}}처럼 시작 초 지정) ||
|| {{{[ruby(漢字, ruby=かんじ)]}}} || [ruby(漢字, ruby=かんじ)] ||
|| {{{[anchor(이름)]}}} || {{{[[#이름]]}}}으로 갈 수 있는 책갈피 ||
|| {{{[include(틀:이름, 인자=값)]}}} || 틀 넣기 (아래 '틀' 참고) ||
|| {{{[pagecount]}}} || 지금 문서 수: [pagecount] ||

== 키쿠 전용 매크로 ==
||<:> '''문법''' ||<:> '''설명''' ||
|| {{{[회원정보(이름)]}}} || 회원 명단·벙 기록으로 자동으로 채워지는 정보 상자 (가입일, 참석 횟수, 애창곡 등) ||
|| {{{[벙(2026-11-28)]}}} / {{{[벙(2026-11)]}}} || 그날(그달)의 벙과 참석자 목록 ||
|| {{{[최근벙(5)]}}} || 최근에 열린 벙 5개 ||
|| {{{[회원목록]}}} || 전체 회원 문서 링크 (빨간 이름은 아직 문서가 없는 회원) ||

== 틀 ==
"틀:"로 시작하는 문서는 다른 문서에 끼워 넣는 틀이에요. 틀 안에 {{{@인자@}}} 또는 {{{@인자=기본값@}}}을 써두고, 문서에서 {{{[include(틀:이름, 인자=값)]}}}으로 불러와요. 틀에 쓴 분류는 불러온 문서에도 붙어요.

== 넘겨주기 · 하위 문서 · 주석 ==
 * 문서 첫 줄에 {{{#redirect 문서 이름}}} (또는 {{{#넘겨주기 문서 이름}}})을 쓰면 그 문서로 자동으로 넘어가요. 별명 문서를 만들 때 좋아요.
 * 회원 별명으로 검색하거나 링크해도 그 회원 문서로 자동으로 넘어가요.
 * {{{상위/하위}}}처럼 이름에 /를 넣으면 하위 문서가 되고, 위쪽에 상위 문서 링크가 생겨요.
 * 줄 맨 앞에 {{{##}}}를 쓰면 화면에 안 보이는 메모(주석)가 돼요.
 * 엔터 한 번이 줄바꿈 한 번이에요.

== 문서 기능 ==
 * '''역사''': 모든 판이 남아요. 두 판을 골라 '''비교'''하거나 예전 판으로 '''되돌리기'''할 수 있어요.
 * '''토론''': 문서마다 주제를 열고 댓글로 이야기해요. 댓글에 #2처럼 쓰면 2번 댓글로 가는 링크가 돼요.
 * '''역링크''': 이 문서를 링크하거나 틀로 쓰는 문서 목록이에요.
 * '''최근 변경''' / '''최근 토론''': 위키 전체에서 방금 바뀐 것들.
 * '''특수 기능''': 모든 문서, 분류 목록, 작성이 필요한 문서(빨간 링크), 고립된 문서, 분류 안 된 문서, 오래된·짧은·긴 문서, 회원 문서 현황, 내 기여 등.
 * 편집하는 사이 다른 사람이 먼저 저장하면 '''편집 충돌''' 안내가 떠서 서로의 글이 덮어써지지 않아요. 쓰던 글은 기기에 임시 저장돼요.
 * 운영진은 문서를 '''보호'''(운영진만 편집)할 수 있어요. 문서 삭제는 만든 사람과 운영진만 할 수 있고, 지워도 역사에서 되살릴 수 있어요.

== 함께 지킬 것 ==
 * 장난스러운 문서도 좋지만, 본인이 싫어할 만한 내용이나 개인정보(연락처, 사는 곳 등)는 쓰지 말아주세요.
 * 다른 사람이 쓴 내용을 크게 지울 때는 편집 요약에 이유를 남기거나 토론을 열어주세요.`;

const WIKI_TEMPLATES = [
  { key: 'basic', label: '일반 문서', text: t => `[목차]\n\n== 개요 ==\n'''${t}'''은(는) \n\n== 상세 ==\n\n== 여담 ==\n * \n` },
  { key: 'member', label: '회원 문서', text: t => `[회원정보(${t})]\n[목차]\n\n== 개요 ==\nKIKU의 회원.\n\n== 특징 ==\n * \n\n== 애창곡 ==\n * \n\n== 어록 ==\n> \n\n== 여담 ==\n * \n\n[[분류:회원]]` },
  { key: 'bung', label: '벙(모임) 문서', text: t => { const d = (t.match(/\d{4}-\d{2}-\d{2}/) || [todayStr()])[0]; return `[목차]\n\n== 개요 ==\n${d}에 열린 KIKU의 벙.\n\n== 참석자 ==\n[벙(${d})]\n\n== 있었던 일 ==\n * \n\n== 부른 노래 ==\n||<:> 순서 ||<:> 노래 ||<:> 부른 사람 ||\n|| 1 || || ||\n\n[[분류:벙]]`; } },
  { key: 'song', label: '노래 문서', text: t => `[목차]\n\n== 개요 ==\n'''${t}''' — (가수)\n\n[youtube(영상 주소)]\n\n== KIKU에서 ==\n * 처음 부른 사람: \n * 명장면: \n\n[[분류:노래]]` },
  { key: 'template', label: '틀', text: t => `||<tablewidth=100%><tablebordercolor=#c9a0dc><:><#f3e8fa> '''@제목=제목@''' ||\n|| @내용@ ||\n## 쓰는 법: [include(${t}, 제목=..., 내용=...)]` },
  { key: 'empty', label: '빈 문서', text: () => '' },
];
const WIKI_TOOLS = [
  ['bold', 'bold', '굵게 (Ctrl+B)'], ['italic', 'italic', '기울임 (Ctrl+I)'], ['underline', 'underline', '밑줄'], ['strike', 'strikethrough', '취소선'],
  ['heading', 'heading', '문단 제목'], ['link', 'link', '문서 링크'], ['ext', 'world', '바깥 링크'], ['fn', 'superscript', '각주'],
  ['list', 'list', '목록'], ['quote', 'quote', '인용'], ['table', 'table', '표'], ['fold', 'fold', '접기'], ['color', 'palette', '글자색'],
  ['big', 'text-size', '큰 글씨'], ['img', 'photo', '사진 올리기'], ['yt', 'brand-youtube', '유튜브'], ['member', 'id-badge-2', '회원정보 상자'],
  ['include', 'template', '틀 넣기'], ['cat', 'tag', '분류'],
];
const WIKI_SPECIALS = [
  ['all', '📚', '모든 문서', '위키의 모든 문서를 가나다순으로'],
  ['cats', '🗂️', '분류 목록', '분류마다 문서가 몇 개인지'],
  ['wanted', '🔴', '작성이 필요한 문서', '링크는 있는데 아직 없는 문서 (빨간 링크)'],
  ['orphan', '🏝️', '고립된 문서', '다른 문서에서 링크하지 않는 문서'],
  ['uncat', '🏷️', '분류되지 않은 문서', '분류가 하나도 없는 문서'],
  ['old', '🕸️', '오래된 문서', '오랫동안 안 바뀐 문서'],
  ['short', '📏', '짧은 문서', '내용이 짧은 문서 (살 붙이기 좋아요)'],
  ['long', '📜', '긴 문서', '내용이 긴 문서'],
  ['members', '🙋', '회원 문서 현황', '회원마다 문서가 있는지'],
  ['templates', '🧩', '틀 목록', '다른 문서에 끼워 넣는 틀'],
  ['redirects', '↪️', '넘겨주기 목록', '다른 문서로 넘겨주는 문서'],
  ['mine', '✍️', '내 기여', '내가 편집한 기록'],
  ['random', '🎲', '랜덤 문서', '아무 문서나 하나'],
  ['help', '❓', '문법 도움말', '문서 쓰는 법'],
];

// ── 기본 도우미 ──
function wikiDocId(title) { return 'w_' + encodeURIComponent(title); }
function wikiNewHid() { return 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function wikiGet(title) { const p = wikiPages.get(title); return p && !p.deleted ? p : null; }
// 회원 이름·별명으로 들어오면 그 회원 문서로 (예: [[별명]] → 회원 이름 문서)
function wikiAliasTarget(title) {
  if (!title || wikiGet(title)) return '';
  if (_wikiAliasMembers !== members || !_wikiAliasMap) {
    _wikiAliasMap = new Map();
    _wikiAliasMembers = members;
    members.forEach(m => { if (m.name) [m.name, ...memberAliases(m)].forEach(a => { const k = normName(a); if (k && !_wikiAliasMap.has(k)) _wikiAliasMap.set(k, m.name); }); });
  }
  const name = _wikiAliasMap.get(normName(title));
  return name && name !== title && wikiGet(name) ? name : '';
}
function wikiExists(title) { return title === WIKI_HELP || !!wikiGet(title) || !!wikiAliasTarget(title); }
function wikiCountPages() { let n = 0; wikiPages.forEach(p => { if (!p.deleted && !p.redirect) n++; }); return n; }
function wikiParseOpts(cur, extra = {}) {
  return { cur, exists: wikiExists, getText: t => (wikiGet(t)?.text ?? null), macro: wikiMacro, pageCount: wikiCountPages, now: new Date(), ...extra };
}
function wikiTs(ts) { return ts?.seconds ? new Date(ts.seconds * 1000) : null; }
function wikiTime(ts) {
  const d = wikiTs(ts);
  if (!d) return '방금';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function wikiAgoMs(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return Math.floor(s / 60) + '분 전';
  if (s < 86400) return Math.floor(s / 3600) + '시간 전';
  if (s < 86400 * 7) return Math.floor(s / 86400) + '일 전';
  return formatDate(new Date(ms));
}
function wikiAgo(ts) { const d = wikiTs(ts); return d ? wikiAgoMs(d.getTime()) : '방금'; }
function wikiTitleHtml(t) { const ns = wikiNs(t); return ns ? `<span class="wk-ns">${esc(ns)}:</span>${esc(t.slice(ns.length + 1))}` : esc(t); }
function wikiLinkHtml(t, label) {
  const ok = wikiExists(t);
  return `<a class="wk-link${ok ? '' : ' wk-red'}" href="#wiki/w/${encodeURIComponent(t)}" data-wl="${esc(t)}">${label != null ? label : esc(t)}</a>`;
}
function wikiNavJs(a, args = []) { return `wikiNav('${a}',[${args.map(x => jsArg(x)).join(',')}])`; }
function wikiA(a, args, label, cls = '') { return `<a href="#" class="${cls}" onclick="event.preventDefault();${wikiNavJs(a, args)}">${label}</a>`; }
function wikiHidTitle(hid) { for (const p of wikiPages.values()) if (p.hid === hid) return p.title; return ''; }
function wikiThreadsFor(title) { const p = wikiPages.get(title); return p?.hid ? wikiThreads.filter(t => t.hid === p.hid) : []; }
const wikiKo = (a, b) => a.localeCompare(b, 'ko');

// ── 키쿠 전용 매크로 ([회원정보(이름)], [벙(날짜)], [최근벙(n)], [회원목록]) ──
function wikiMacro(name, arg, cur, inl, addLink) {
  const k = name.toLowerCase();
  if (k === '회원정보') return arg == null ? null : wikiMemberBox(arg.trim());
  if (k === '벙') return arg == null ? null : wikiBungList(arg.trim(), addLink);
  if (k === '최근벙') return wikiBungItems(heldBungsSorted().slice(-Math.min(Math.max(parseInt(arg, 10) || 5, 1), 30)).reverse(), addLink);
  if (k === '회원목록') {
    const list = sortMembersByName(members.filter(m => m.name));
    list.forEach(m => addLink(m.name));
    return `<span class="wk-chips">${list.map(m => wikiLinkHtml(m.name)).join('')}</span>`;
  }
  return null;
}
function wikiMemberBox(q) {
  const r = resolveMemberInput(q), m = r.member;
  if (!m) return `<div class="wk-err">[회원정보: "${esc(q)}" 회원을 찾을 수 없어요${r.candidates ? ' — ' + r.candidates.map(c => esc(c.name)).join(', ') + ' 중 하나로 써주세요' : ''}]</div>`;
  const held = heldBungsSorted();
  const att = held.filter(b => (b.attendees || []).includes(m.id));
  const hosted = held.filter(b => b.hostId === m.id).length;
  const days = m.joinDate ? daysBetween(parseDateStr(m.joinDate), parseDateStr(todayStr())) : null;
  const songs = (m.signatureSongs || []).slice(0, 3);
  let achv = 0;
  try { achv = getAchievements(m).filter(a => a.unlocked).length; } catch (e) {}
  const row = (k2, v) => v ? `<tr><th>${k2}</th><td>${v}</td></tr>` : '';
  return `<div class="wk-infobox">
    <div class="wk-ib-title">${esc(m.name)}</div>
    <div class="wk-ib-photo">${m.photoURL ? `<img ${imgSrcAttr(m.photoURL)} alt="">` : `<div class="wk-ib-avatar">${esc([...(m.name || '?')][0])}</div>`}</div>
    <table>${row('별명', memberAliases(m).map(esc).join(', '))}
      ${row('가입', m.joinDate ? `${formatDate(m.joinDate)}${days != null ? ` <small>(${days}일째)</small>` : ''}` : '')}
      ${row('벙 참석', `${att.length}회${att.length ? ` <small>(마지막 ${formatDate(att[att.length - 1].date)})</small>` : ''}`)}
      ${row('벙주', hosted ? hosted + '회' : '')}
      ${row('최애 가수', esc(m.favArtist || ''))}
      ${row('애창곡', songs.map(s => esc(s.song) + (s.artist ? ` <small>- ${esc(s.artist)}</small>` : '')).join('<br>'))}
      ${row('업적', achv ? `🏅 ${achv}개` : '')}</table>
    <div class="wk-ib-foot"><a href="#" data-profile="${esc(m.id)}">회원 프로필 보기 →</a></div>
  </div>`;
}
function wikiBungItems(list, addLink) {
  if (!list.length) return '<div class="wk-err">[해당하는 벙이 없어요]</div>';
  return `<ul class="wk-list wk-bungs">${list.map(b => {
    const names = (b.attendees || []).map(id => members.find(m => m.id === id)?.name).filter(Boolean);
    names.forEach(addLink);
    const host = members.find(m => m.id === b.hostId)?.name;
    return `<li><b>${formatDate(b.date)}</b> ${esc(b.name || '')}${b.place ? ` <small>📍${esc(b.place)}</small>` : ''}${host ? ` <small>벙주 ${esc(host)}</small>` : ''}<br><span class="wk-chips">${names.map(n => wikiLinkHtml(n)).join('') || '<small>참석자 기록 없음</small>'}</span></li>`;
  }).join('')}</ul>`;
}
function wikiBungList(arg, addLink) {
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(arg)) return '<div class="wk-err">[벙: 날짜는 2026-11-28 또는 2026-11 처럼 써주세요]</div>';
  return wikiBungItems(bungs.filter(b => b.date && b.date.startsWith(arg)).sort((a, b) => a.date.localeCompare(b.date)), addLink);
}

// ── 데이터 (위키 탭을 처음 열 때부터 실시간 구독) ──
function ensureWiki() {
  if (wikiUnsubs.length && wikiUnsubs.every(u => unsubscribers.includes(u))) return;
  wikiUnsubs.forEach(u => { try { u(); } catch (e) {} });
  wikiReady = false;
  const pu = onSnapshot(collection(db, 'wikiPages'), snap => {
    const m = new Map();
    snap.docs.forEach(d => { const p = { id: d.id, ...d.data() }; if (p.title) m.set(p.title, p); });
    wikiPages = m;
    wikiReady = true;
    wikiLoadError = null;
    wikiOnData('pages');
  }, e => { wikiReady = true; wikiLoadError = e; if (!handleAccessDenied(e)) wikiOnData('pages'); });
  const tu = onSnapshot(collection(db, 'wikiThreads'), snap => {
    wikiThreads = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    wikiOnData('threads');
  }, () => {});
  wikiUnsubs = [pu, tu];
  unsubscribers.push(pu, tu);
}
function wikiSigOf(r) {
  const t = normTitle(r.args[0] || '');
  const p = wikiPages.get(t);
  const open = wikiThreadsFor(t).filter(x => x.status !== 'closed').length;
  return p ? `${p.rev}|${p.deleted ? 1 : 0}|${p.protect || ''}|${p.redirect || ''}|${open}` : 'none|' + wikiPages.size;
}
// 데이터가 바뀌면: 읽는 화면만 다시 그림 (편집·역사처럼 따로 불러온 화면은 그대로)
function wikiOnData(kind) {
  if (currentTab !== 'wiki') return;
  const a = wikiRoute.a;
  if (!wikiDrawnReady) { wikiRender(); return; }
  const aside = document.getElementById('wk-aside'); // 넓은 화면 오른쪽 카드는 문서를 다시 그리지 않고 따로 갱신
  if (aside) aside.innerHTML = wikiSideCards(false);
  if (a === 'edit' || a === 'history' || a === 'rev' || a === 'diff' || a === 'recent' || (a === 'special' && wikiRoute.args[0] === 'mine')) return;
  if (a === 'thread') { if (kind === 'threads') wikiRenderThreadHead(); return; }
  if (a === 'w' && wikiSigOf(wikiRoute) === wikiLastSig) return;
  wikiRender();
}
function wikiOnAppData() {
  if (!wikiReady || !wikiLastData || (wikiLastData.members === members && wikiLastData.bungs === bungs)) return;
  if (['home', 'w', 'special'].includes(wikiRoute.a) && wikiRoute.args[0] !== 'mine') wikiRender();
  else wikiLastData = { members, bungs };
}

// ── 주소 · 이동 ──
// #wiki (대문), #wiki/w/문서, #wiki/edit/문서[/문단], #wiki/history/문서, #wiki/rev/문서/판, #wiki/diff/문서/판/판,
// #wiki/backlinks/문서, #wiki/discuss/문서, #wiki/thread/ID, #wiki/search/검색어, #wiki/recent, #wiki/recentdisc, #wiki/special[/이름]
function wikiHash(r) { return r.a === 'home' ? 'wiki' : 'wiki/' + [r.a, ...(r.args || [])].map(x => encodeURIComponent(String(x))).join('/'); }
function wikiParseHash(raw) {
  if (!raw || !raw.startsWith('wiki/')) return { a: 'home', args: [] };
  const seg = raw.slice(5).split('/').map(x => { try { return decodeURIComponent(x); } catch (e) { return x; } });
  const a = seg.shift() || 'home';
  return WIKI_ACTIONS.includes(a) ? { a, args: seg } : { a: 'home', args: [] };
}
function wikiReplaceHash(r) {
  wikiRoute = r;
  wikiCurrentHash = wikiHash(r);
  try { history.replaceState({ tab: 'wiki' }, '', '#' + wikiCurrentHash); } catch (e) {}
}
function wikiOnTab() {
  ensureWiki();
  const raw = location.hash.slice(1);
  wikiCurrentHash = raw.startsWith('wiki') ? raw : 'wiki';
  wikiRoute = wikiParseHash(wikiCurrentHash);
  wikiRender();
}
function wikiLeaveOk() {
  if (!wikiEdit || !wikiEdit.dirty) return true;
  if (!confirm('편집 중인 글이 있어요. 나갈까요?\n(쓰던 글은 이 기기에 임시 저장돼서 다시 편집하면 불러올 수 있어요)')) return false;
  const ta = document.getElementById('wk-text');
  if (ta) wikiSaveDraft(ta.value);
  wikiEdit.dirty = false;
  return true;
}
window.wikiNav = function(a, args = [], opts = {}) {
  if (!wikiLeaveOk()) return;
  const r = { a: WIKI_ACTIONS.includes(a) ? a : 'home', args: (args || []).map(x => String(x ?? '')) };
  while (r.args.length && r.args[r.args.length - 1] === '') r.args.pop();
  const h = wikiHash(r);
  if (currentTab !== 'wiki') { switchTab('wiki', { wikiHash: h }); return; }
  try { history[opts.replace ? 'replaceState' : 'pushState']({ tab: 'wiki' }, '', '#' + h); } catch (e) {}
  wikiCurrentHash = h;
  wikiRoute = r;
  wikiRender();
  if (!opts.keepScroll) window.scrollTo(0, 0);
};
window.wikiOpen = function(title) { wikiNav('w', [title]); };
window.addEventListener('beforeunload', e => { if (wikiEdit?.dirty) { e.preventDefault(); e.returnValue = ''; } });

// ── 그리기 ──
function wikiTopBarHtml() {
  return `<div class="wk-top">
    <a class="wk-logo" href="#wiki" onclick="event.preventDefault();wikiNav('home')"><span>📖</span> 키쿠위키</a>
    <div class="wk-search"><i class="ti ti-search"></i><input id="wk-q" type="search" placeholder="문서 검색 (초성 검색 OK)" autocomplete="off" enterkeyhint="search" oninput="wikiSuggest()" onfocus="wikiSuggest()" onblur="setTimeout(wikiHideSuggest,150)" onkeydown="wikiSearchKey(event)"><div id="wk-ac" class="wk-ac"></div></div>
    <div class="wk-menu">
      <button class="btn btn-sm" onclick="wikiNav('recent')" title="최근 변경"><i class="ti ti-clock"></i><span>최근 변경</span></button>
      <button class="btn btn-sm" onclick="wikiNav('recentdisc')" title="최근 토론"><i class="ti ti-messages"></i><span>최근 토론</span></button>
      <button class="btn btn-sm" onclick="wikiNav('special')" title="특수 기능"><i class="ti ti-list-details"></i><span>특수 기능</span></button>
      <button class="btn btn-sm" onclick="wikiRandom()" title="랜덤 문서"><i class="ti ti-arrows-shuffle"></i><span>랜덤</span></button>
      <button class="btn btn-sm btn-primary" onclick="wikiNewDoc()" title="새 문서"><i class="ti ti-plus"></i><span>새 문서</span></button>
    </div>
  </div>`;
}
function wikiRender() {
  const el = document.getElementById('wiki-content');
  if (!el) return;
  if (!el.querySelector('.wk-top')) el.innerHTML = wikiTopBarHtml() + '<div id="wk-main" class="wk-main"></div>';
  const main = document.getElementById('wk-main');
  const r = wikiRoute;
  if (r.a !== 'edit') wikiEdit = null;
  if (r.a !== 'thread' && wikiCommentUnsub) { wikiCommentUnsub(); wikiCommentUnsub = null; }
  document.querySelectorAll('.wk-fn-pop').forEach(x => x.remove());
  wikiDrawnReady = wikiReady;
  wikiLastData = { members, bungs };
  const tok = ++wikiRenderTok;
  let html;
  if (!wikiReady) html = '<div class="wk-loading"><i class="ti ti-loader-2"></i> 키쿠위키를 불러오는 중...</div>';
  else if (wikiLoadError && !wikiPages.size) html = `<div class="wk-page"><div class="wk-note">위키를 불러오지 못했어요: ${esc(wikiLoadError.message || wikiLoadError)}</div></div>`;
  else {
    try { html = wikiViewHtml(r); }
    catch (e) { console.error(e); html = `<div class="wk-page"><div class="wk-note">화면을 그리는 중 오류가 났어요: ${esc(e.message)}</div></div>`; }
  }
  if (wikiRoute.a === 'w') wikiLastSig = wikiSigOf(wikiRoute);
  // 넓은 화면(컴퓨터)에서는 문서 오른쪽에 최근 바뀐 문서·최근 토론 카드 (대문·편집 화면은 제외, 좁은 화면에서는 CSS로 숨김)
  const withAside = wikiReady && !wikiLoadError && wikiRoute.a !== 'home' && wikiRoute.a !== 'edit';
  main.innerHTML = withAside ? `<div class="wk-layout"><div class="wk-col">${html}</div><aside class="wk-aside" id="wk-aside">${wikiSideCards(false)}</aside></div>` : html;
  wikiAfterRender(wikiRoute, tok);
}
function wikiViewHtml(r) {
  const t = normTitle(r.args[0] || '');
  switch (r.a) {
    case 'home': return wikiHomeHtml();
    case 'w': return wikiDocHtml(t || WIKI_HOME, r.args[1] || '', r.args[2] === '1');
    case 'edit': return wikiEditHtml(t, r.args[1]);
    case 'history': return wikiShell(t, '역사', '<div id="wk-async" class="wk-loading">역사를 불러오는 중...</div>', 'history');
    case 'rev': return wikiShell(t, `r${esc(r.args[1] || '')} 판`, '<div id="wk-async" class="wk-loading">불러오는 중...</div>', 'history');
    case 'diff': return wikiShell(t, '비교', '<div id="wk-async" class="wk-loading">불러오는 중...</div>', 'history');
    case 'backlinks': return wikiBacklinksHtml(t);
    case 'discuss': return wikiDiscussHtml(t);
    case 'thread': return wikiThreadHtml(r.args[0] || '');
    case 'search': return wikiSearchHtml(r.args[0] || '');
    case 'recent': return `<div class="wk-page"><h1 class="wk-title">🕒 최근 변경</h1><div id="wk-async" class="wk-loading">불러오는 중...</div></div>`;
    case 'recentdisc': return wikiRecentDiscHtml();
    case 'special': return wikiSpecialHtml(r.args[0] || '');
  }
  return wikiHomeHtml();
}
function wikiAfterRender(r, tok) {
  const t = normTitle(r.args[0] || '');
  if (r.a === 'edit' && wikiEdit) wikiEditMount();
  else if (r.a === 'history') wikiLoadHistory(tok, t);
  else if (r.a === 'rev') wikiLoadRev(tok, t, parseInt(r.args[1], 10));
  else if (r.a === 'diff') wikiLoadDiff(tok, t, parseInt(r.args[1], 10), parseInt(r.args[2], 10));
  else if (r.a === 'recent') wikiLoadRecent(tok);
  else if (r.a === 'special' && r.args[0] === 'mine') wikiLoadMine(tok);
  else if (r.a === 'thread') wikiMountThread(r.args[0] || '');
  if (wikiPendingAnchor) { const an = wikiPendingAnchor; wikiPendingAnchor = ''; setTimeout(() => wikiScrollTo(an), 60); }
  if (wikiPendingSecEdit != null) {
    const k = wikiPendingSecEdit;
    wikiPendingSecEdit = null;
    setTimeout(() => { const h = document.querySelector(`#wk-main [data-sec-edit="${k}"]`)?.closest('.wk-h'); if (h) h.scrollIntoView({ block: 'start' }); }, 60);
  }
}
function wikiActionBtns(t, active) {
  const ja = jsArg(t);
  const openN = wikiThreadsFor(t).filter(x => x.status !== 'closed').length;
  const b = (key, icon, label, onclick, primary) => `<button class="btn btn-sm${primary ? ' btn-primary' : ''}${active === key ? ' is-active' : ''}" onclick="${onclick}"><i class="ti ti-${icon}"></i><span>${label}</span></button>`;
  return [
    active !== 'w' ? b('w', 'file-text', '문서', wikiNavJs('w', [t])) : '',
    b('backlinks', 'link', '역링크', wikiNavJs('backlinks', [t])),
    b('discuss', 'messages', '토론' + (openN ? ` <b class="wk-badge">${openN}</b>` : ''), wikiNavJs('discuss', [t])),
    b('edit', 'pencil', '편집', wikiNavJs('edit', [t]), true),
    b('history', 'history', '역사', wikiNavJs('history', [t])),
    b('more', 'dots', '더보기', `wikiMore(${ja})`),
  ].join('');
}
function wikiShell(title, label, body, active) {
  return `<div class="wk-page"><div class="wk-head"><h1 class="wk-title">${wikiTitleHtml(title)} <small class="wk-sub">(${label})</small></h1><div class="wk-actions">${wikiPages.get(title) ? wikiActionBtns(title, active) : ''}</div></div>${body}</div>`;
}
function wikiCrumbs(title) {
  const parts = title.split('/');
  const out = [];
  for (let i = 1; i < parts.length; i++) { const t = parts.slice(0, i).join('/'); out.push(wikiLinkHtml(t, esc(parts[i - 1]))); }
  return '상위 문서: ' + out.join(' › ');
}
function wikiTitleList(titles) { return `<ul class="wk-tlist">${titles.map(t => `<li>${wikiLinkHtml(t)}</li>`).join('')}</ul>`; }
function wikiIndexGroups(titles) {
  if (!titles.length) return '<div class="wk-dim">없어요</div>';
  return `<div class="wk-idx">${groupByIndex(titles).map(([k, ts]) => `<div class="wk-idx-g"><div class="wk-idx-k">${esc(k)}</div><ul>${ts.map(t => { const p = wikiGet(t); return `<li>${wikiLinkHtml(t)}${p?.redirect ? ` <small class="wk-dim">→ ${esc(p.redirect)}</small>` : ''}</li>`; }).join('')}</ul></div>`).join('')}</div>`;
}
function wikiCategoryListHtml(cat) {
  const inCat = [...wikiPages.values()].filter(p => !p.deleted && (p.categories || []).includes(cat)).map(p => p.title);
  if (!inCat.length) return `<div class="wk-catlist"><div class="wk-catlist-h">'${esc(cat)}' 분류에 속한 문서가 아직 없어요.</div><div class="wk-dim">문서 안에 <code>[[분류:${esc(cat)}]]</code>를 쓰면 이 분류에 들어와요.</div></div>`;
  const subs = inCat.filter(t => wikiNs(t) === '분류'), docs = inCat.filter(t => wikiNs(t) !== '분류');
  return `<div class="wk-catlist">${subs.length ? `<div class="wk-catlist-h">하위 분류 ${subs.length}개</div>${wikiIndexGroups(subs)}` : ''}
    <div class="wk-catlist-h">'${esc(cat)}' 분류에 속하는 문서 ${docs.length}개</div>${wikiIndexGroups(docs)}</div>`;
}
function wikiSubpagesHtml(title) {
  const pre = title + '/';
  const subs = [...wikiPages.values()].filter(p => !p.deleted && p.title.startsWith(pre)).map(p => p.title).sort(wikiKo);
  return subs.length ? `<div class="wk-box2"><b>하위 문서 ${subs.length}개</b><ul class="wk-tlist">${subs.map(t => `<li>${wikiLinkHtml(t, esc(t.slice(pre.length)))}</li>`).join('')}</ul></div>` : '';
}

// ── 대문 ──
// 오른쪽 카드 (대문 옆, 넓은 화면에서는 문서 옆에도): 최근 바뀐 문서·최근 토론·(대문만) 문서가 필요한 회원·둘러보기
function wikiSideCards(home) {
  const pages = [...wikiPages.values()].filter(p => !p.deleted);
  const recent = [...pages].sort((a, b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0)).slice(0, 10);
  const threads = [...wikiThreads].sort((a, b) => (b.lastAt?.seconds || 0) - (a.lastAt?.seconds || 0)).slice(0, 5);
  const noPage = home ? sortMembersByName(members.filter(m => m.name && !wikiGet(m.name) && !wikiAliasTarget(m.name))) : [];
  return `<div class="wk-card"><div class="wk-card-h"><span>🕒 최근 바뀐 문서</span>${wikiA('recent', [], '더보기')}</div>${recent.length ? `<ul class="wk-mini">${recent.map(p => `<li>${wikiLinkHtml(p.title)}<span>${wikiAgo(p.updatedAt)}</span></li>`).join('')}</ul>` : '<div class="wk-dim">아직 문서가 없어요. 첫 문서를 만들어보세요!</div>'}</div>
    <div class="wk-card"><div class="wk-card-h"><span>💬 최근 토론</span>${wikiA('recentdisc', [], '더보기')}</div>${threads.length ? `<ul class="wk-mini">${threads.map(t => `<li>${wikiA('thread', [t.id], esc(t.topic))}<span>${esc(wikiHidTitle(t.hid) || t.title || '')}</span></li>`).join('')}</ul>` : '<div class="wk-dim">아직 토론이 없어요.</div>'}</div>
    ${noPage.length ? `<div class="wk-card"><div class="wk-card-h"><span>✍️ 문서가 필요한 회원 ${noPage.length}명</span></div><div class="wk-chips">${noPage.slice(0, 24).map(m => wikiLinkHtml(m.name)).join('')}${noPage.length > 24 ? wikiA('special', ['members'], `+${noPage.length - 24}명`) : ''}</div></div>` : ''}
    <div class="wk-card"><div class="wk-card-h"><span>🧭 둘러보기</span></div><div class="wk-links">
      <a href="#" onclick="event.preventDefault();wikiRandom()">🎲 랜덤 문서</a>
      ${wikiA('special', ['all'], '📚 모든 문서')}${wikiA('special', ['cats'], '🗂️ 분류 목록')}${wikiA('special', ['wanted'], '🔴 작성이 필요한 문서')}${wikiA('w', [WIKI_HELP], '❓ 문법 도움말')}${wikiA('special', [], '🧰 특수 기능')}
    </div></div>`;
}
function wikiHomeHtml() {
  const home = wikiGet(WIKI_HOME);
  const pages = [...wikiPages.values()].filter(p => !p.deleted);
  const today = todayStr();
  const todayEdits = pages.filter(p => { const d = wikiTs(p.updatedAt); return d && toDateStr(d) === today; }).length;
  const body = parseWiki(home ? home.text : WIKI_DEFAULT_HOME, wikiParseOpts(WIKI_HOME)).html;
  return `<div class="wk-home">
    <div class="wk-hero">
      <div><div class="wk-hero-t">📖 키쿠위키</div><div class="wk-hero-s">KIKU 사람들이 함께 만드는 우리만의 백과사전</div></div>
      <div class="wk-hero-n"><span><b>${wikiCountPages()}</b> 문서</span><span>오늘 바뀐 문서 <b>${todayEdits}</b></span></div>
    </div>
    <div class="wk-home-grid">
      <article class="wk-page wk-home-main">
        <div class="wk-head"><h1 class="wk-title">${wikiTitleHtml(WIKI_HOME)}</h1><div class="wk-actions">${home ? wikiActionBtns(WIKI_HOME, 'w') : `<button class="btn btn-sm btn-primary" onclick="${wikiNavJs('edit', [WIKI_HOME])}"><i class="ti ti-pencil"></i><span>대문 꾸미기</span></button>`}</div></div>
        <div class="wk-doc" data-title="${esc(WIKI_HOME)}">${body}</div>
      </article>
      <aside class="wk-side">${wikiSideCards(true)}</aside>
    </div>
  </div>`;
}

// ── 문서 보기 ──
function wikiDocHtml(title, from, noRedirect) {
  if (title === WIKI_HELP) return wikiPageHtml(title, { text: WIKI_HELP_TEXT, builtin: true }, '');
  const page = wikiPages.get(title);
  if ((!page || page.deleted) && !from) {
    const alias = wikiAliasTarget(title);
    if (alias) { wikiReplaceHash({ a: 'w', args: [alias, title] }); return wikiPageHtml(alias, wikiGet(alias), title); }
  }
  if (page && !page.deleted && page.redirect && !noRedirect && !from) {
    const tgt = page.redirect;
    if (tgt !== title && wikiExists(tgt)) {
      const ra = parseWiki(page.text, {}).redirect;
      if (ra?.anchor) wikiPendingAnchor = ra.anchor;
      wikiReplaceHash({ a: 'w', args: [tgt, title] });
      return wikiDocHtml(tgt, title, true);
    }
  }
  if (!page || page.deleted) return wikiMissingHtml(title, page);
  return wikiPageHtml(title, page, from);
}
function wikiPageHtml(title, page, from) {
  const builtin = !!page.builtin;
  const res = parseWiki(page.text || '', wikiParseOpts(title, { editable: !builtin && !!currentUser }));
  const meta = builtin ? '<div class="wk-meta"><span>키쿠위키에 들어 있는 도움말이에요.</span></div>'
    : `<div class="wk-meta"><span>최근 수정 ${wikiTime(page.updatedAt)}</span><span>r${page.rev} · ${esc(page.updatedBy || '')}</span>${page.protect === 'admin' ? '<span class="wk-lock">🔒 운영진만 편집</span>' : ''}</div>`;
  const fromHtml = from ? `<div class="wk-from">↪ <a href="#" data-wl-raw="${esc(from)}">${esc(from)}</a>에서 넘어왔어요</div>` : '';
  const catHtml = res.categories.length ? `<div class="wk-cats"><b>분류</b>${res.categories.map(c => wikiLinkHtml('분류:' + c, esc(c))).join('<span class="wk-sep">|</span>')}</div>` : '';
  const extra = (wikiNs(title) === '분류' ? wikiCategoryListHtml(title.slice(3)) : '') + (builtin ? '' : wikiSubpagesHtml(title));
  const foot = builtin ? '' : `<div class="wk-foot">이 문서는 ${wikiTime(page.updatedAt)}에 바뀐 r${page.rev} 판이에요.${page.createdBy ? ` 처음 만든 사람 ${esc(page.createdBy)}.` : ''} ${wikiA('history', [title], '역사 보기')}</div>`;
  return `<article class="wk-page">
    <div class="wk-head">${parentTitle(title) ? `<div class="wk-crumbs">${wikiCrumbs(title)}</div>` : ''}<h1 class="wk-title">${wikiTitleHtml(title)}</h1><div class="wk-actions">${builtin ? '' : wikiActionBtns(title, 'w')}</div></div>
    ${meta}${fromHtml}${catHtml}
    <div class="wk-doc" data-title="${esc(title)}">${res.html || '<p class="wk-dim">(빈 문서)</p>'}</div>
    ${extra}${foot}
  </article>`;
}
function wikiMissingHtml(title, page) {
  const err = titleError(title);
  const back = err ? { links: [] } : wikiBacklinks(title);
  const sr = err ? [] : wikiSearch(title).filter(x => x.title !== title).slice(0, 8);
  const isCat = wikiNs(title) === '분류';
  const msg = err ? `<p>${esc(err)}</p>`
    : page?.deleted ? `<p>🗑️ 이 문서는 삭제되었어요${page.updatedBy ? ` (${esc(page.updatedBy)}, ${wikiTime(page.updatedAt)})` : ''}.</p><p class="wk-dim">역사에서 예전 판을 보거나 되돌려서 다시 살릴 수 있어요.</p>`
    : `<p>'${esc(title)}' 문서가 아직 없어요.</p>`;
  return `<article class="wk-page">
    <div class="wk-head"><h1 class="wk-title">${wikiTitleHtml(title)}</h1><div class="wk-actions">${page ? wikiActionBtns(title, 'w') : ''}</div></div>
    <div class="wk-missing">${msg}${err ? '' : `<button class="btn btn-primary" onclick="${wikiNavJs('edit', [title])}"><i class="ti ti-plus"></i> ${page?.deleted ? '새로 쓰기' : isCat ? '분류 문서 만들기' : '이 문서 만들기'}</button>`}</div>
    ${isCat ? wikiCategoryListHtml(title.slice(3)) : ''}
    ${back.links.length ? `<div class="wk-box2"><b>이 문서를 링크한 문서 ${back.links.length}개</b>${wikiTitleList(back.links)}</div>` : ''}
    ${sr.length ? `<div class="wk-box2"><b>비슷한 문서</b>${wikiTitleList(sr.map(x => x.title))}</div>` : ''}
  </article>`;
}

// ── 역링크 ──
function wikiBacklinks(t) {
  const links = [], incl = [], redir = [];
  wikiPages.forEach(p => {
    if (p.deleted || p.title === t) return;
    if (p.redirect === t) redir.push(p.title);
    else if ((p.links || []).includes(t)) links.push(p.title);
    if ((p.includes || []).includes(t)) incl.push(p.title);
  });
  return { links: links.sort(wikiKo), incl: incl.sort(wikiKo), redir: redir.sort(wikiKo) };
}
function wikiBacklinksHtml(t) {
  const b = wikiBacklinks(t);
  const sec = (h, arr) => `<div class="wk-box2"><b>${h} ${arr.length}개</b>${arr.length ? wikiTitleList(arr) : '<div class="wk-dim">없어요</div>'}</div>`;
  return wikiShell(t, '역링크', sec('이 문서를 링크한 문서', b.links) + (b.incl.length || wikiNs(t) === '틀' ? sec('이 틀을 쓰는 문서', b.incl) : '') + sec('이 문서로 넘겨주는 문서', b.redir), 'backlinks');
}

// ── 검색 ──
function wikiPlainOf(p) {
  const c = _wikiPlainCache.get(p.title);
  if (c && c.rev === p.rev) return c.text;
  const text = wikiPlain(p.text || '');
  _wikiPlainCache.set(p.title, { rev: p.rev, text });
  return text;
}
function wikiSearch(q, opts = {}) {
  q = normTitle(q);
  if (!q) return [];
  const key = normName(q), low = q.toLowerCase();
  const cho = isChosungQuery(q) ? q.replace(/\s/g, '') : '';
  const out = [];
  const consider = (title, p) => {
    const nk = normName(title);
    let score = nk === key ? 100 : nk.startsWith(key) ? 60 : nk.includes(key) ? 40 : 0;
    if (!score && cho) { const c = chosung(title).replace(/\s/g, ''); score = c.startsWith(cho) ? 50 : c.includes(cho) ? 30 : 0; }
    let snippet = '';
    if (!opts.titleOnly && p && !p.redirect && !cho) {
      const plain = wikiPlainOf(p);
      const idx = plain.toLowerCase().indexOf(low);
      if (idx >= 0) { if (!score) score = 10; snippet = plain.slice(Math.max(0, idx - 40), idx + q.length + 70); }
    }
    if (score) out.push({ title, score: score - (p?.redirect ? 5 : 0), redirect: p?.redirect || '', snippet });
  };
  wikiPages.forEach(p => { if (!p.deleted) consider(p.title, p); });
  consider(WIKI_HELP, null);
  return out.sort((a, b) => b.score - a.score || wikiKo(a.title, b.title));
}
let wikiAcIdx = -1;
window.wikiSuggest = function() {
  const inp = document.getElementById('wk-q'), box = document.getElementById('wk-ac');
  if (!inp || !box) return;
  wikiSearchQ = inp.value;
  const q = inp.value.trim();
  wikiAcIdx = -1;
  if (!q) { box.innerHTML = ''; box.classList.remove('open'); return; }
  const res = wikiSearch(q, { titleOnly: true }).slice(0, 8);
  const alias = wikiAliasTarget(normTitle(q));
  box.innerHTML = (alias && !res.some(r => r.title === alias) ? `<div class="wk-ac-item" onmousedown="event.preventDefault();wikiHideSuggest(true);${wikiNavJs('w', [alias])}">${esc(alias)} <small>← ${esc(q)}</small></div>` : '')
    + res.map(r => `<div class="wk-ac-item" onmousedown="event.preventDefault();wikiHideSuggest(true);${wikiNavJs('w', [r.title])}">${wikiTitleHtml(r.title)}${r.redirect ? ` <small>→ ${esc(r.redirect)}</small>` : ''}</div>`).join('')
    + `<div class="wk-ac-item wk-ac-all" onmousedown="event.preventDefault();wikiDoSearch()"><i class="ti ti-search"></i> '${esc(q)}' 본문까지 검색</div>`;
  box.classList.add('open');
};
window.wikiHideSuggest = function(clear) {
  const box = document.getElementById('wk-ac');
  if (box) box.classList.remove('open');
  if (clear === true) { const i = document.getElementById('wk-q'); if (i) { i.value = ''; i.blur(); } wikiSearchQ = ''; }
};
window.wikiSearchKey = function(e) {
  const box = document.getElementById('wk-ac');
  const items = box ? [...box.querySelectorAll('.wk-ac-item')] : [];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!items.length) return;
    wikiAcIdx = (wikiAcIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((x, i) => x.classList.toggle('on', i === wikiAcIdx));
    return;
  }
  if (e.key === 'Escape') { wikiHideSuggest(); return; }
  if (e.key === 'Enter') onEnterKey(e, () => {
    if (wikiAcIdx >= 0 && items[wikiAcIdx]) { items[wikiAcIdx].dispatchEvent(new MouseEvent('mousedown', { cancelable: true })); return; }
    wikiDoSearch(true);
  });
};
window.wikiDoSearch = function(goExact) {
  const inp = document.getElementById('wk-q');
  const q = normTitle(inp?.value || '');
  if (!q) return;
  wikiHideSuggest(true);
  if (goExact && wikiExists(q)) { wikiNav('w', [q]); return; }
  wikiNav('search', [q]);
};
function wikiSearchHtml(q) {
  q = normTitle(q);
  const res = wikiSearch(q).slice(0, 60);
  const err = titleError(q);
  const low = q.toLowerCase();
  const hl = s => { const i = s.toLowerCase().indexOf(low); return i < 0 ? esc(s) : esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + q.length)) + '</mark>' + esc(s.slice(i + q.length)); };
  return `<div class="wk-page"><h1 class="wk-title">'${esc(q)}' 검색 결과 <small class="wk-sub">${res.length}개</small></h1>
    <div class="wk-search-top">${wikiExists(q) ? `👉 ${wikiLinkHtml(q)} 문서로 바로 가기` : err ? '' : `'${esc(q)}' 문서는 아직 없어요. <button class="btn btn-sm btn-primary" onclick="${wikiNavJs('edit', [q])}"><i class="ti ti-plus"></i> 새 문서 만들기</button>`}</div>
    ${res.length ? `<ul class="wk-sres">${res.map(r => `<li>${wikiLinkHtml(r.title)}${r.redirect ? ` <small class="wk-dim">→ ${esc(r.redirect)}</small>` : ''}${r.snippet ? `<div class="wk-snip">…${hl(r.snippet.replace(/\s+/g, ' '))}…</div>` : ''}</li>`).join('')}</ul>` : '<div class="wk-dim">검색 결과가 없어요.</div>'}
  </div>`;
}

// ── 편집 ──
function wikiDefaultTemplate(title) {
  if (wikiNs(title) === '틀') return 'template';
  if (members.some(m => normName(m.name) === normName(title))) return 'member';
  if (/\d{4}-\d{2}-\d{2}/.test(title) || /벙|정모/.test(title)) return 'bung';
  return 'basic';
}
function wikiEditHtml(title, secArg) {
  if (!currentUser) return `<div class="wk-page"><div class="wk-missing"><p>문서를 쓰거나 고치려면 로그인해주세요.</p><button class="btn btn-primary" onclick="exitGuestMode()">로그인하러 가기</button></div></div>`;
  const err = titleError(title);
  if (err) return `<div class="wk-page"><div class="wk-note">${esc(err)}</div></div>`;
  if (title === WIKI_HELP) return wikiShell(title, '편집', '<div class="wk-missing"><p>문법 도움말은 앱에 들어 있는 문서라 고칠 수 없어요.</p></div>', 'edit');
  const page = wikiPages.get(title);
  const live = !!page && !page.deleted;
  if (live && page.protect === 'admin' && !isAdmin) return wikiShell(title, '편집', `<div class="wk-missing"><p>🔒 운영진만 편집할 수 있게 보호된 문서예요.</p><p>고칠 내용이 있으면 ${wikiA('discuss', [title], '토론')}에 남겨주세요.</p><button class="btn" onclick="wikiShowRaw(${jsArg(title)})">원본(RAW) 보기</button></div>`, 'edit');
  const baseText = live ? page.text || '' : '';
  let section = secArg != null && secArg !== '' && live ? parseInt(secArg, 10) : null;
  let range = null, text = baseText;
  if (section != null) {
    range = Number.isFinite(section) ? sectionRange(baseText, section) : null;
    if (range) text = baseText.split('\n').slice(range.start, range.end).join('\n');
    else section = null;
  }
  let tplKey = '';
  if (!live) {
    if (title === WIKI_HOME) text = WIKI_DEFAULT_HOME;
    else if (wikiNs(title) === '분류') text = `'''${title.slice(3)}''' 분류에 속하는 문서들이에요.\n`;
    else { tplKey = wikiDefaultTemplate(title); text = WIKI_TEMPLATES.find(x => x.key === tplKey).text(title); }
  }
  const draft = wikiLoadDraft(title, section);
  wikiEdit = { title, baseRev: page ? (page.rev || 0) : 0, baseText, section, range, original: text, dirty: false, isNew: !live, draft };
  let mine = '';
  try { mine = sessionStorage.getItem('kiku-wiki-mine:' + title) || ''; } catch (e) {}
  const label = !live ? '새 문서' : section != null ? `${section + 1}번 문단 편집` : '편집';
  return `<div class="wk-page wk-editor">
    <div class="wk-head"><h1 class="wk-title">${wikiTitleHtml(title)} <small class="wk-sub">(${label})</small></h1><div class="wk-actions">${live ? wikiActionBtns(title, 'edit') : ''}</div></div>
    ${draft && draft.text !== text ? `<div class="wk-note" id="wk-draft-note">💾 ${wikiAgoMs(draft.at)}에 쓰다 만 글이 이 기기에 남아 있어요. <button class="btn btn-sm" onclick="wikiRestoreDraft()">불러오기</button> <button class="btn btn-sm" onclick="wikiDropDraft()">버리기</button></div>` : ''}
    ${mine ? `<details class="wk-note" open><summary>✍️ 편집 충돌 전에 내가 쓰던 글 — 필요한 부분을 복사해서 아래 칸에 합쳐주세요</summary><textarea class="wk-textarea wk-mine" readonly>${esc(mine)}</textarea><div class="flex" style="gap:6px;margin-top:6px"><button class="btn btn-sm" onclick="copyText(this.parentElement.previousElementSibling.value, this)">복사</button><button class="btn btn-sm" onclick="wikiDropMine(${jsArg(title)})">닫기</button></div></details>` : ''}
    ${page?.deleted ? '<div class="wk-note">🗑️ 삭제된 문서예요. 저장하면 다시 살아나고, 예전 역사도 이어져요.</div>' : ''}
    ${tplKey ? `<div class="wk-tpl"><span class="wk-dim">문서 틀</span>${WIKI_TEMPLATES.map(t => `<button class="btn btn-sm${t.key === tplKey ? ' is-active' : ''}" data-tpl="${t.key}" onclick="wikiApplyTemplate('${t.key}')">${t.label}</button>`).join('')}</div>` : ''}
    <div class="wk-edtabs"><button class="is-active" data-t="edit" onclick="wikiEdTab('edit')">✏️ 편집</button><button data-t="preview" onclick="wikiEdTab('preview')">👀 미리보기</button>${live ? `<button data-t="diff" onclick="wikiEdTab('diff')">🔍 바뀐 점</button>` : ''}</div>
    <div class="wk-toolbar" id="wk-toolbar">${WIKI_TOOLS.map(([k, icon, l]) => `<button type="button" class="wk-tool" title="${l}" aria-label="${l}" onclick="wikiTool('${k}')"><i class="ti ti-${icon}"></i></button>`).join('')}</div>
    <div class="wk-edarea" id="wk-edarea">
      <textarea id="wk-text" class="wk-textarea" spellcheck="false" autocapitalize="off" oninput="wikiEditInput()" onkeydown="wikiEditKey(event)">${esc(text)}</textarea>
      <div id="wk-preview" class="wk-doc wk-preview" data-title="${esc(title)}" hidden></div>
    </div>
    <div id="wk-ed-diff" hidden></div>
    <div class="wk-edfoot">
      <input id="wk-summary" type="text" maxlength="150" placeholder="편집 요약 — 무엇을 고쳤는지 짧게 (선택)" onkeydown="if(event.key==='Enter'){event.preventDefault();}">
      <div class="wk-edbtns"><span id="wk-count" class="wk-dim"></span><button class="btn" onclick="wikiCancelEdit()">취소</button><button class="btn btn-primary" onclick="wikiSave()"><i class="ti ti-device-floppy"></i> 저장</button></div>
    </div>
    <input type="file" id="wk-img-file" accept="image/*" hidden onchange="wikiUploadImage(this)">
    <div class="wk-dim wk-edhint">Ctrl+B 굵게 · Ctrl+I 기울임 · Ctrl+S 저장 · 문법은 <a href="#" onclick="event.preventDefault();wikiHelpPopup()">도움말</a>에서 볼 수 있어요</div>
  </div>`;
}
function wikiEditCount() {
  const ta = document.getElementById('wk-text'), c = document.getElementById('wk-count');
  if (ta && c) c.textContent = `${ta.value.length.toLocaleString()}자`;
}
// 넓은 화면(컴퓨터)에서는 편집 칸 오른쪽에 미리보기를 나란히 두고, 쓰는 대로 바로 바뀌게
function wikiEditSplit() { return !!document.getElementById('wk-edarea')?.classList.contains('is-split'); }
function wikiEditMount() {
  wikiEditCount();
  const area = document.getElementById('wk-edarea'), pv = document.getElementById('wk-preview');
  if (!area || !pv) return;
  const split = window.matchMedia('(min-width:1200px)').matches;
  area.classList.toggle('is-split', split);
  document.querySelector('.wk-edtabs [data-t="preview"]')?.toggleAttribute('hidden', split);
  if (split) { pv.hidden = false; wikiLivePreview(); }
}
let _wikiPvTimer = null;
function wikiLivePreview() {
  const pv = document.getElementById('wk-preview'), ta = document.getElementById('wk-text');
  if (!pv || !ta || !wikiEdit || !wikiEditSplit()) return;
  pv.innerHTML = parseWiki(ta.value, wikiParseOpts(wikiEdit.title)).html || '<p class="wk-dim">(쓰는 내용이 여기에 바로 보여요)</p>';
}
window.wikiEditInput = function() {
  const ta = document.getElementById('wk-text');
  if (!ta || !wikiEdit) return;
  wikiEdit.dirty = ta.value !== wikiEdit.original;
  wikiEditCount();
  clearTimeout(_wikiDraftTimer);
  _wikiDraftTimer = setTimeout(() => wikiSaveDraft(ta.value), 700);
  clearTimeout(_wikiPvTimer);
  _wikiPvTimer = setTimeout(wikiLivePreview, 250);
};
function wikiDraftKey(title, section) { return `kiku-wiki-draft:${title}:${section ?? 'all'}`; }
function wikiSaveDraft(text) {
  if (!wikiEdit) return;
  try {
    const k = wikiDraftKey(wikiEdit.title, wikiEdit.section);
    if (text === wikiEdit.original) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify({ text, at: Date.now(), baseRev: wikiEdit.baseRev }));
  } catch (e) {}
}
function wikiLoadDraft(title, section) {
  try { const d = JSON.parse(localStorage.getItem(wikiDraftKey(title, section)) || 'null'); return d && typeof d.text === 'string' ? d : null; } catch (e) { return null; }
}
function wikiClearDraft(E = wikiEdit) { if (!E) return; try { localStorage.removeItem(wikiDraftKey(E.title, E.section)); } catch (e) {} }
window.wikiRestoreDraft = function() {
  const ta = document.getElementById('wk-text');
  if (!ta || !wikiEdit?.draft) return;
  ta.value = wikiEdit.draft.text;
  document.getElementById('wk-draft-note')?.remove();
  wikiEditInput();
  toast('쓰다 만 글을 불러왔어요', 'info');
};
window.wikiDropDraft = function() { wikiClearDraft(); document.getElementById('wk-draft-note')?.remove(); };
window.wikiDropMine = function(title) { try { sessionStorage.removeItem('kiku-wiki-mine:' + title); } catch (e) {} document.querySelector('.wk-mine')?.closest('details')?.remove(); };
window.wikiApplyTemplate = function(key) {
  const ta = document.getElementById('wk-text'), tpl = WIKI_TEMPLATES.find(x => x.key === key);
  if (!ta || !wikiEdit || !tpl) return;
  if (ta.value !== wikiEdit.original && ta.value.trim() && !confirm('지금 쓴 내용을 지우고 이 틀로 바꿀까요?')) return;
  ta.value = tpl.text(wikiEdit.title);
  wikiEdit.original = ta.value;
  document.querySelectorAll('.wk-tpl [data-tpl]').forEach(b => b.classList.toggle('is-active', b.dataset.tpl === key));
  wikiEditInput();
};
window.wikiEdTab = function(t) {
  const ta = document.getElementById('wk-text'), pv = document.getElementById('wk-preview'), df = document.getElementById('wk-ed-diff'), tb = document.getElementById('wk-toolbar');
  if (!ta || !wikiEdit) return;
  document.querySelectorAll('.wk-edtabs button').forEach(b => b.classList.toggle('is-active', b.dataset.t === t));
  if (wikiEditSplit()) { // 나란히 보기: 편집 = 편집 칸 + 미리보기, 바뀐 점 = 비교만
    ta.hidden = pv.hidden = tb.hidden = t === 'diff'; df.hidden = t !== 'diff';
    if (t === 'diff') df.innerHTML = diffHtml(diffLines(wikiEdit.original, ta.value)); else wikiLivePreview();
    return;
  }
  ta.hidden = t !== 'edit'; tb.hidden = t !== 'edit'; pv.hidden = t !== 'preview'; df.hidden = t !== 'diff';
  if (t === 'preview') pv.innerHTML = parseWiki(ta.value, wikiParseOpts(wikiEdit.title)).html || '<p class="wk-dim">(빈 문서)</p>';
  if (t === 'diff') df.innerHTML = diffHtml(diffLines(wikiEdit.original, ta.value));
};
function wikiInsert(ta, text, sel) {
  const s = ta.selectionStart, e = ta.selectionEnd;
  ta.focus();
  ta.setSelectionRange(s, e);
  let ok = false;
  try { ok = document.execCommand('insertText', false, text); } catch (err) {}
  if (!ok || ta.value.slice(s, s + text.length) !== text) { ta.setRangeText(text, s, e, 'end'); }
  if (sel) ta.setSelectionRange(s + sel[0], s + sel[1]);
  wikiEditInput();
}
function wikiInsertBlock(ta, block) {
  const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
  const pre = s > 0 && v[s - 1] !== '\n' ? '\n' : '', post = e < v.length && v[e] !== '\n' ? '\n' : '';
  wikiInsert(ta, pre + block + post);
}
window.wikiTool = function(k) {
  const ta = document.getElementById('wk-text');
  if (!ta) return;
  if (k === 'img') { document.getElementById('wk-img-file')?.click(); return; }
  const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  const wrap = (a, b, ph) => wikiInsert(ta, a + (sel || ph) + b, sel ? null : [a.length, a.length + ph.length]);
  const lines = (fn, ph) => wikiInsertBlock(ta, (sel || ph).split('\n').map(fn).join('\n'));
  switch (k) {
    case 'bold': return wrap("'''", "'''", '굵은 글씨');
    case 'italic': return wrap("''", "''", '기울인 글씨');
    case 'underline': return wrap('__', '__', '밑줄 글씨');
    case 'strike': return wrap('~~', '~~', '취소선 글씨');
    case 'heading': return wikiInsertBlock(ta, `== ${sel || '문단 제목'} ==`);
    case 'link': return wrap('[[', ']]', '문서 이름');
    case 'ext': return wrap('[[https://주소|', ']]', '보이는 글');
    case 'fn': return wrap('[* ', ']', '각주 내용');
    case 'list': return lines(l => ' * ' + l, '항목');
    case 'quote': return lines(l => '> ' + l, '인용할 글');
    case 'table': return wikiInsertBlock(ta, '||<:> 제목 1 ||<:> 제목 2 ||\n|| 내용 || 내용 ||\n|| 내용 || 내용 ||');
    case 'fold': return wikiInsertBlock(ta, `{{{#!folding [ 펼치기 · 접기 ]\n${sel || '접어둘 내용'}\n}}}`);
    case 'color': return wrap('{{{#e5484d ', '}}}', '색 글씨');
    case 'big': return wrap('{{{+1 ', '}}}', '큰 글씨');
    case 'yt': { const u = prompt('유튜브 영상 주소를 붙여넣어주세요'); if (!u) return; const id = ytId(u); if (!id) { alert('유튜브 영상 주소를 확인해주세요.'); return; } return wikiInsertBlock(ta, `[youtube(${id})]`); }
    case 'member': { const n = prompt('회원 이름 (별명도 돼요)', wikiEdit?.title || ''); if (!n || !n.trim()) return; return wikiInsertBlock(ta, `[회원정보(${n.trim()})]`); }
    case 'include': return wrap('[include(틀:', ')]', '틀 이름');
    case 'cat': return wrap('[[분류:', ']]', '분류 이름');
  }
};
window.wikiEditKey = function(e) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); wikiSave(); }
  else if (k === 'b') { e.preventDefault(); wikiTool('bold'); }
  else if (k === 'i') { e.preventDefault(); wikiTool('italic'); }
};
window.wikiUploadImage = async function(input) {
  const f = input.files?.[0];
  input.value = '';
  if (!f) return;
  if (!/^image\//.test(f.type)) { alert('사진 파일만 올릴 수 있어요.'); return; }
  if (f.size > 20 * 1024 * 1024) { alert('20MB 이하의 사진만 올릴 수 있어요.'); return; }
  toast('사진 올리는 중...', 'info');
  const url = await uploadImage(f, `wiki/${Date.now()}_${f.name.replace(/[^\w.\-가-힣]/g, '_')}`, { maxSide: 1400 });
  const ta = document.getElementById('wk-text');
  if (!ta) return;
  wikiInsertBlock(ta, `[[파일:${url}|width=480]]`);
  toast('사진을 넣었어요 (width 숫자로 크기를 바꿀 수 있어요)');
};
window.wikiCancelEdit = function() {
  const E = wikiEdit;
  if (!E) return;
  if (E.dirty && !confirm('고친 내용을 버리고 나갈까요?')) return;
  E.dirty = false;
  wikiClearDraft(E);
  wikiNav('w', [E.title], { replace: true });
};
window.wikiHelpPopup = function() {
  openModal(`<div class="modal-title">❓ 키쿠위키 문법 도움말</div><div class="wk-doc" data-title="${esc(WIKI_HELP)}">${parseWiki(WIKI_HELP_TEXT, wikiParseOpts(WIKI_HELP)).html}</div><div class="flex" style="justify-content:flex-end;margin-top:12px"><button class="btn" onclick="closeModal()">닫기</button></div>`, 'lg');
};

// ── 저장 (트랜잭션: 판 번호 확인 → 현재 판 + 역사 기록을 한 번에) ──
async function wikiCommit(title, text, summary, baseRev, action = 'edit', extra = {}) {
  if (!currentUser) throw new Error('로그인이 필요해요');
  const meta = parseWiki(text, wikiParseOpts(title));
  const pref = doc(db, 'wikiPages', wikiDocId(title));
  const by = authorDisplayName(), byUid = currentUser.uid;
  await runTransaction(db, async tx => {
    const snap = await tx.get(pref);
    const cur = snap.exists() ? snap.data() : null;
    const curRev = cur?.rev || 0;
    if (baseRev != null && curRev !== baseRev) { const e = new Error('편집 충돌'); e.code = 'wiki-conflict'; e.latest = cur; throw e; }
    if (cur?.protect === 'admin' && !isAdmin) throw new Error('운영진만 편집할 수 있는 문서예요');
    const live = !!cur && !cur.deleted;
    if (live && cur.text === text) { const e = new Error('바뀐 내용이 없어요'); e.code = 'wiki-nochange'; throw e; }
    const hid = cur?.hid || wikiNewHid();
    const rev = curRev + 1;
    const page = {
      title, hid, text, rev, size: text.length, categories: meta.categories.slice(0, 30), links: meta.links.slice(0, 400), includes: meta.includes.slice(0, 50),
      redirect: meta.redirect ? meta.redirect.title : '', deleted: false, protect: cur?.protect || '', summary,
      updatedAt: serverTimestamp(), updatedBy: by, updatedByUid: byUid,
    };
    if (!cur) Object.assign(page, { createdAt: serverTimestamp(), createdBy: by, createdByUid: byUid });
    tx.set(pref, page, { merge: true });
    tx.set(doc(db, 'wikiRevs', `${hid}_${rev}`), {
      hid, title, rev, text, size: text.length, delta: text.length - (live ? (cur.text || '').length : 0), summary,
      action: live ? action : (cur ? 'restore' : 'create'), by, byUid, at: serverTimestamp(), ...extra,
    });
  });
}
window.wikiSave = async function() {
  const E = wikiEdit, ta = document.getElementById('wk-text');
  if (!E || !ta) return;
  if (!currentUser) return requireLogin();
  const text = ta.value.replace(/\r\n?/g, '\n');
  let full = text;
  if (E.section != null && E.range) {
    const lines = E.baseText.split('\n');
    full = [...lines.slice(0, E.range.start), ...text.split('\n'), ...lines.slice(E.range.end)].join('\n');
  }
  full = full.replace(/\s+$/, '');
  if (!full.trim()) { alert('내용이 비어 있어요. 문서를 지우려면 "더보기 → 문서 삭제"를 써주세요.'); return; }
  if (full.length > WIKI_MAX_TEXT) { alert(`문서가 너무 길어요 (${full.length.toLocaleString()}자). ${WIKI_MAX_TEXT.toLocaleString()}자 이하로 줄이거나 "문서/하위" 처럼 하위 문서로 나눠주세요.`); return; }
  const typed = (document.getElementById('wk-summary')?.value || '').trim().slice(0, 150);
  const summary = typed || (E.isNew ? '새 문서' : E.section != null ? `${E.section + 1}번 문단 편집` : '');
  try {
    await wikiCommit(E.title, full, summary, E.baseRev, 'edit');
  } catch (e) {
    if (e.code === 'wiki-conflict') { wikiShowConflict(E, full, e.latest, summary); return; }
    if (e.code === 'wiki-nochange') { toast('바뀐 내용이 없어요', 'info'); return; }
    throw e;
  }
  wikiClearDraft(E);
  try { sessionStorage.removeItem('kiku-wiki-mine:' + E.title); } catch (e) {}
  E.dirty = false;
  wikiEdit = null;
  toast(E.isNew ? '새 문서를 만들었어요 📖' : '저장했어요');
  wikiPendingSecEdit = E.section;
  wikiNav('w', [E.title], { replace: true });
};
function wikiShowConflict(E, myFull, latest, summary) {
  const theirs = latest && !latest.deleted ? latest.text || '' : '';
  _wikiConflict = { title: E.title, mine: myFull, latestRev: latest?.rev || 0, summary, E };
  openModal(`<div class="modal-title">⚠️ 편집 충돌</div>
    <div style="font-size:13px;line-height:1.7;margin-bottom:10px">편집하는 사이에 <b>${esc(latest?.updatedBy || '다른 회원')}</b>님이 먼저 이 문서를 고쳤어요 (r${E.baseRev} → r${latest?.rev || '?'}). 이대로 저장하면 그 사람이 고친 내용이 사라져요.</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:4px">그 사이에 바뀐 내용</div>
    ${diffHtml(diffLines(E.baseText, theirs))}
    <div class="flex" style="gap:6px;flex-wrap:wrap;justify-content:flex-end;margin-top:12px">
      <button class="btn" onclick="copyText(_wikiConflictMine(), this)">내 글 복사</button>
      <button class="btn btn-primary" onclick="wikiConflictReedit()">최신 판에서 다시 고치기</button>
      <button class="btn btn-danger" onclick="wikiConflictOverwrite()">그래도 내 글로 저장</button>
    </div>`, 'lg');
}
window._wikiConflictMine = () => _wikiConflict?.mine || '';
window.wikiConflictReedit = function() {
  const c = _wikiConflict;
  if (!c) return;
  try { sessionStorage.setItem('kiku-wiki-mine:' + c.title, c.mine); } catch (e) {}
  if (wikiEdit) { wikiEdit.dirty = false; wikiClearDraft(); }
  closeModal();
  setTimeout(() => wikiNav('edit', [c.title], { replace: true }), 80);
};
window.wikiConflictOverwrite = async function() {
  const c = _wikiConflict;
  if (!c || !confirm('다른 회원이 고친 내용을 덮어쓰고 내 글로 저장할까요?')) return;
  try { await wikiCommit(c.title, c.mine, c.summary, c.latestRev, 'edit'); }
  catch (e) { if (e.code === 'wiki-conflict') { toast('그새 또 바뀌었어요. "최신 판에서 다시 고치기"를 눌러주세요', 'error'); return; } if (e.code !== 'wiki-nochange') throw e; }
  wikiClearDraft(c.E);
  if (wikiEdit) wikiEdit.dirty = false;
  wikiEdit = null;
  _wikiConflict = null;
  closeModal();
  toast('저장했어요');
  setTimeout(() => wikiNav('w', [c.title], { replace: true }), 80);
};

// ── 더보기 (RAW·이동·삭제·보호) ──
window.wikiMore = function(title) {
  const page = wikiPages.get(title), live = !!page && !page.deleted, ja = jsArg(title);
  const canDel = live && !!currentUser && (isAdmin || page.createdByUid === currentUser.uid) && (page.protect !== 'admin' || isAdmin);
  const canMove = live && !!currentUser && (page.protect !== 'admin' || isAdmin);
  openModal(`<div class="modal-title">${wikiTitleHtml(title)}</div>
    <div class="wk-more">
      ${live ? `<button class="btn" onclick="wikiShowRaw(${ja})"><i class="ti ti-code"></i> 원본(RAW) 보기</button>` : ''}
      <button class="btn" onclick="wikiCopyLink(${ja}, this)"><i class="ti ti-link"></i> 문서 링크 복사</button>
      ${canMove ? `<button class="btn" onclick="wikiMove(${ja})"><i class="ti ti-arrow-forward"></i> 문서 이동 (이름 바꾸기)</button>` : ''}
      ${isAdmin && live ? `<button class="btn" onclick="wikiSetAcl(${ja}, '${page.protect === 'admin' ? '' : 'admin'}')">${page.protect === 'admin' ? '🔓 보호 풀기' : '🔒 보호하기 (운영진만 편집)'}</button>` : ''}
      ${canDel ? `<button class="btn btn-danger" onclick="wikiDelete(${ja})"><i class="ti ti-trash"></i> 문서 삭제</button>` : ''}
    </div>
    ${live ? `<div class="wk-dim" style="font-size:12px;margin-top:10px;line-height:1.7">r${page.rev} · ${(page.size || 0).toLocaleString()}자 · 처음 만든 사람 ${esc(page.createdBy || '-')} (${wikiTime(page.createdAt)})${!canDel && currentUser ? '<br>문서 삭제는 만든 사람과 운영진만 할 수 있어요.' : ''}</div>` : ''}
    <div class="flex" style="justify-content:flex-end;margin-top:12px"><button class="btn" onclick="closeModal()">닫기</button></div>`);
};
window.wikiShowRaw = function(title, text) {
  const t = text != null ? text : (wikiGet(title)?.text || '');
  openModal(`<div class="modal-title">${wikiTitleHtml(title)} <small class="wk-sub">(RAW)</small></div>
    <textarea class="wk-textarea" readonly style="min-height:50vh">${esc(t)}</textarea>
    <div class="flex" style="justify-content:flex-end;gap:6px;margin-top:10px"><button class="btn" onclick="copyText(this.parentElement.previousElementSibling.value, this)">복사</button><button class="btn" onclick="closeModal()">닫기</button></div>`, 'lg');
};
window.wikiShowRawRev = async function(rev) {
  const h = _wikiHist;
  if (!h) return;
  const r = h.revs.find(x => x.rev === +rev);
  if (r) wikiShowRaw(h.title, r.text || '');
};
window.wikiCopyLink = function(title, btn) {
  copyText(location.origin + location.pathname + '#wiki/w/' + encodeURIComponent(title), btn);
};
window.wikiSetAcl = async function(title, v) {
  if (!isAdmin) return;
  await updateDoc(doc(db, 'wikiPages', wikiDocId(title)), { protect: v });
  closeModal();
  toast(v === 'admin' ? '🔒 운영진만 편집할 수 있게 보호했어요' : '🔓 보호를 풀었어요', 'info');
};
window.wikiMove = async function(title) {
  const page = wikiGet(title);
  if (!page || !currentUser) return;
  const nw = normTitle(prompt(`'${title}' 문서의 새 이름`, title) || '');
  if (!nw || nw === title) return;
  const err = titleError(nw);
  if (err) { alert(err); return; }
  if (wikiGet(nw)) { alert('이미 있는 문서 이름이에요.'); return; }
  const leave = confirm(`'${title}' → '${nw}' 로 옮겨요.\n\n예전 이름으로 들어와도 새 문서로 가도록 넘겨주기 문서를 남길까요?\n(확인 = 남기기 / 취소 = 남기지 않기)`);
  const by = authorDisplayName(), byUid = currentUser.uid;
  const oldRef = doc(db, 'wikiPages', wikiDocId(title)), newRef = doc(db, 'wikiPages', wikiDocId(nw));
  await runTransaction(db, async tx => {
    const os = await tx.get(oldRef), ns = await tx.get(newRef);
    if (!os.exists() || os.data().deleted) throw new Error('옮길 문서를 찾을 수 없어요');
    if (ns.exists() && !ns.data().deleted) throw new Error('이미 있는 문서 이름이에요');
    const o = os.data();
    if (o.protect === 'admin' && !isAdmin) throw new Error('운영진만 옮길 수 있는 문서예요');
    const rev = (o.rev || 0) + 1, summary = `${title} → ${nw} 문서 이동`;
    tx.set(newRef, { ...o, title: nw, rev, summary, updatedAt: serverTimestamp(), updatedBy: by, updatedByUid: byUid });
    tx.set(doc(db, 'wikiRevs', `${o.hid}_${rev}`), { hid: o.hid, title: nw, rev, text: o.text || '', size: (o.text || '').length, delta: 0, summary, action: 'move', moveFrom: title, moveTo: nw, by, byUid, at: serverTimestamp() });
    if (leave) {
      const hid2 = wikiNewHid(), rt = `#redirect ${nw}`;
      tx.set(oldRef, { title, hid: hid2, text: rt, rev: 1, size: rt.length, categories: [], links: [nw], includes: [], redirect: nw, deleted: false, protect: '', summary: '문서 이동으로 남긴 넘겨주기', createdAt: serverTimestamp(), createdBy: by, createdByUid: byUid, updatedAt: serverTimestamp(), updatedBy: by, updatedByUid: byUid });
      tx.set(doc(db, 'wikiRevs', `${hid2}_1`), { hid: hid2, title, rev: 1, text: rt, size: rt.length, delta: rt.length, summary: '문서 이동으로 남긴 넘겨주기', action: 'create', by, byUid, at: serverTimestamp() });
    } else tx.delete(oldRef);
  });
  closeModal();
  toast(`'${nw}'(으)로 옮겼어요`);
  setTimeout(() => wikiNav('w', [nw], { replace: true }), 80);
};
window.wikiDelete = async function(title) {
  const page = wikiGet(title);
  if (!page || !currentUser) return;
  const reason = prompt(`'${title}' 문서를 삭제할까요?\n지워도 역사는 남아서 나중에 되살릴 수 있어요.\n\n삭제 이유를 적어주세요`, '');
  if (reason === null) return;
  const by = authorDisplayName(), byUid = currentUser.uid, pref = doc(db, 'wikiPages', wikiDocId(title));
  await runTransaction(db, async tx => {
    const s = await tx.get(pref);
    if (!s.exists() || s.data().deleted) throw new Error('이미 삭제된 문서예요');
    const cur = s.data(), rev = (cur.rev || 0) + 1, summary = reason.trim().slice(0, 150) || '문서 삭제';
    tx.set(pref, { deleted: true, text: '', size: 0, categories: [], links: [], includes: [], redirect: '', rev, summary, updatedAt: serverTimestamp(), updatedBy: by, updatedByUid: byUid }, { merge: true });
    tx.set(doc(db, 'wikiRevs', `${cur.hid}_${rev}`), { hid: cur.hid, title, rev, text: '', size: 0, delta: -(cur.text || '').length, summary, action: 'delete', by, byUid, at: serverTimestamp() });
  });
  closeModal();
  toast('문서를 삭제했어요', 'info');
  setTimeout(() => wikiNav('w', [title], { replace: true }), 80);
};

// ── 역사 · 판 보기 · 비교 · 되돌리기 ──
function wikiActionTag(r) {
  const m = { create: '새 문서', delete: '삭제', revert: `r${r.fromRev}(으)로 되돌림`, move: `${r.moveFrom} → ${r.moveTo}`, restore: r.fromRev ? `r${r.fromRev}(으)로 되살림` : '다시 만듦' };
  return m[r.action] ? `<span class="wk-tag wk-tag-${r.action}">${esc(m[r.action])}</span>` : '';
}
function wikiDelta(n) { n = n || 0; return `<span class="wk-delta${n > 0 ? ' plus' : n < 0 ? ' minus' : ''}">(${n > 0 ? '+' : ''}${n.toLocaleString()})</span>`; }
async function wikiRevsOf(hid) {
  const snap = await getDocs(query(collection(db, 'wikiRevs'), where('hid', '==', hid)));
  return snap.docs.map(d => d.data()).sort((a, b) => b.rev - a.rev);
}
async function wikiLoadHistory(tok, title) {
  const box = document.getElementById('wk-async');
  const page = wikiPages.get(title);
  if (!box) return;
  if (!page?.hid) { box.className = 'wk-dim'; box.textContent = '아직 만들어지지 않은 문서라 역사가 없어요.'; return; }
  let revs;
  try { revs = await wikiRevsOf(page.hid); }
  catch (e) { if (tok === wikiRenderTok) { box.className = 'wk-note'; box.textContent = '역사를 불러오지 못했어요: ' + e.message; } return; }
  if (tok !== wikiRenderTok) return;
  _wikiHist = { title, hid: page.hid, revs };
  const latest = page.rev;
  const canEdit = !!currentUser && (page.protect !== 'admin' || isAdmin);
  box.className = '';
  box.innerHTML = `<div class="wk-hist-top"><button class="btn btn-sm btn-primary" onclick="wikiCompareSelected()"><i class="ti ti-git-compare"></i> 고른 두 판 비교</button><span class="wk-dim">왼쪽 동그라미 = 예전 판, 오른쪽 = 새 판</span></div>
    <ul class="wk-hist">${revs.map((r, i) => `<li>
      <span class="wk-hist-radio"><input type="radio" name="wk-ra" value="${r.rev}" ${i === 1 ? 'checked' : ''} aria-label="예전 판 r${r.rev}"><input type="radio" name="wk-rb" value="${r.rev}" ${i === 0 ? 'checked' : ''} aria-label="새 판 r${r.rev}"></span>
      <span class="wk-hist-time">${wikiTime(r.at)}</span>
      <span class="wk-hist-links">(${wikiA('rev', [title, r.rev], '보기')} | <a href="#" onclick="event.preventDefault();wikiShowRawRev(${r.rev})">RAW</a>${r.rev > 1 ? ` | ${wikiA('diff', [title, r.rev - 1, r.rev], '비교')}` : ''}${canEdit && r.rev !== latest && r.action !== 'delete' && r.text ? ` | <a href="#" onclick="event.preventDefault();wikiRevert(${jsArg(title)}, ${r.rev})">되돌리기</a>` : ''})</span>
      <b class="wk-hist-rev">r${r.rev}</b>${wikiActionTag(r)}${wikiDelta(r.delta)}
      <span class="wk-hist-by">${esc(resolveAuthorName(r.byUid, r.by))}</span>
      ${r.summary ? `<span class="wk-hist-sum">(${esc(r.summary)})</span>` : ''}
    </li>`).join('')}</ul>`;
}
window.wikiCompareSelected = function() {
  const a = +document.querySelector('input[name="wk-ra"]:checked')?.value, b = +document.querySelector('input[name="wk-rb"]:checked')?.value;
  if (!a || !b || a === b) { alert('서로 다른 두 판을 골라주세요.'); return; }
  wikiNav('diff', [_wikiHist.title, Math.min(a, b), Math.max(a, b)]);
};
async function wikiLoadRev(tok, title, rev) {
  const box = document.getElementById('wk-async');
  const page = wikiPages.get(title);
  if (!box) return;
  if (!page?.hid || !rev) { box.className = 'wk-dim'; box.textContent = '그 판을 찾을 수 없어요.'; return; }
  let r;
  try { const d = await getDoc(doc(db, 'wikiRevs', `${page.hid}_${rev}`)); r = d.exists() ? d.data() : null; } catch (e) { r = null; }
  if (tok !== wikiRenderTok) return;
  if (!r) { box.className = 'wk-dim'; box.textContent = '그 판을 찾을 수 없어요.'; return; }
  const canEdit = !!currentUser && (page.protect !== 'admin' || isAdmin);
  box.className = '';
  box.innerHTML = `<div class="wk-note">📜 ${wikiTime(r.at)}에 ${esc(resolveAuthorName(r.byUid, r.by))}님이 저장한 <b>r${rev}</b> 판이에요${r.summary ? ` (${esc(r.summary)})` : ''}. 지금 판은 r${page.rev}이에요.
      <div class="flex" style="gap:6px;flex-wrap:wrap;margin-top:6px">${page.deleted ? '' : `<button class="btn btn-sm" onclick="${wikiNavJs('w', [title])}">지금 판 보기</button>`}${rev !== page.rev ? `<button class="btn btn-sm" onclick="${wikiNavJs('diff', [title, rev, page.rev])}">지금 판과 비교</button>` : ''}${canEdit && rev !== page.rev && r.text ? `<button class="btn btn-sm btn-primary" onclick="wikiRevert(${jsArg(title)}, ${rev})">이 판으로 되돌리기</button>` : ''}<button class="btn btn-sm" onclick="wikiShowRaw(${jsArg(title)}, _wikiRevText)">RAW</button></div></div>
    <div class="wk-doc" data-title="${esc(title)}">${r.text ? parseWiki(r.text, wikiParseOpts(title)).html : '<p class="wk-dim">(이 판은 비어 있어요 — 삭제된 판)</p>'}</div>`;
  window._wikiRevText = r.text || '';
}
async function wikiLoadDiff(tok, title, a, b) {
  const box = document.getElementById('wk-async');
  const page = wikiPages.get(title);
  if (!box) return;
  if (!page?.hid || !a || !b) { box.className = 'wk-dim'; box.textContent = '비교할 판을 찾을 수 없어요.'; return; }
  let ra = null, rb = null;
  try {
    const [da, db2] = await Promise.all([getDoc(doc(db, 'wikiRevs', `${page.hid}_${a}`)), getDoc(doc(db, 'wikiRevs', `${page.hid}_${b}`))]);
    ra = da.exists() ? da.data() : null; rb = db2.exists() ? db2.data() : null;
  } catch (e) {}
  if (tok !== wikiRenderTok) return;
  if (!ra || !rb) { box.className = 'wk-dim'; box.textContent = '비교할 판을 찾을 수 없어요.'; return; }
  const ops = diffLines(ra.text || '', rb.text || '');
  const st = diffStats(ops);
  box.className = '';
  box.innerHTML = `<div class="wk-diffhead"><span><b>r${a}</b> ${wikiTime(ra.at)} · ${esc(resolveAuthorName(ra.byUid, ra.by))}</span><i class="ti ti-arrow-right"></i><span><b>r${b}</b> ${wikiTime(rb.at)} · ${esc(resolveAuthorName(rb.byUid, rb.by))}</span><span class="wk-delta plus">+${st.add}줄</span><span class="wk-delta minus">−${st.del}줄</span></div>
    ${b === a + 1 && rb.summary ? `<div class="wk-dim" style="margin-bottom:6px">편집 요약: ${esc(rb.summary)}</div>` : ''}
    ${diffHtml(ops)}
    <div class="flex" style="gap:6px;justify-content:space-between;margin-top:10px">${a > 1 && b === a + 1 ? `<button class="btn btn-sm" onclick="${wikiNavJs('diff', [title, a - 1, a])}">◀ 이전 변경</button>` : '<span></span>'}${b < page.rev && b === a + 1 ? `<button class="btn btn-sm" onclick="${wikiNavJs('diff', [title, b, b + 1])}">다음 변경 ▶</button>` : ''}</div>`;
}
window.wikiRevert = async function(title, rev) {
  rev = +rev;
  const page = wikiPages.get(title);
  if (!page?.hid || !currentUser) return;
  if (page.protect === 'admin' && !isAdmin) { alert('운영진만 편집할 수 있는 문서예요.'); return; }
  if (!confirm(`r${rev} 판으로 되돌릴까요? (지금 판도 역사에 남아요)`)) return;
  const d = await getDoc(doc(db, 'wikiRevs', `${page.hid}_${rev}`));
  if (!d.exists()) { alert('그 판을 찾을 수 없어요.'); return; }
  const r = d.data();
  if (!r.text) { alert('비어 있는 판(삭제된 판)으로는 되돌릴 수 없어요.'); return; }
  try { await wikiCommit(title, r.text, `r${rev}(으)로 되돌림`, page.rev, 'revert', { fromRev: rev }); }
  catch (e) {
    if (e.code === 'wiki-nochange') { toast('이미 그 판과 같은 내용이에요', 'info'); return; }
    if (e.code === 'wiki-conflict') { toast('그새 문서가 바뀌었어요. 다시 해주세요', 'error'); return; }
    throw e;
  }
  toast(`r${rev}(으)로 되돌렸어요`);
  wikiNav('w', [title]);
};

// ── 최근 변경 · 내 기여 ──
function wikiRcList(list) {
  if (!list.length) return '<div class="wk-dim">아직 기록이 없어요.</div>';
  const hidTitle = new Map();
  wikiPages.forEach(p => { if (p.hid) hidTitle.set(p.hid, p.title); });
  return `<ul class="wk-rc">${list.map(r => {
    const t = hidTitle.get(r.hid) || r.title;
    return `<li><span class="wk-rc-time" title="${wikiTime(r.at)}">${wikiAgo(r.at)}</span><span class="wk-rc-title">${wikiLinkHtml(t)}</span>
      <span class="wk-hist-links">(${wikiA('history', [t], '역사')}${r.rev > 1 ? ` | ${wikiA('diff', [t, r.rev - 1, r.rev], '비교')}` : ''})</span>
      ${wikiActionTag(r)}${wikiDelta(r.delta)}<span class="wk-hist-by">${esc(resolveAuthorName(r.byUid, r.by))}</span>${r.summary ? `<span class="wk-hist-sum">(${esc(r.summary)})</span>` : ''}</li>`;
  }).join('')}</ul>`;
}
async function wikiLoadRecent(tok) {
  const box = document.getElementById('wk-async');
  if (!box) return;
  try {
    const snap = await getDocs(query(collection(db, 'wikiRevs'), orderBy('at', 'desc'), limit(150)));
    if (tok !== wikiRenderTok) return;
    _wikiRecent = snap.docs.map(d => d.data());
  } catch (e) { if (tok === wikiRenderTok) { box.className = 'wk-note'; box.textContent = '불러오지 못했어요: ' + e.message; } return; }
  wikiRenderRecent();
}
function wikiRenderRecent() {
  const box = document.getElementById('wk-async');
  if (!box) return;
  const f = wikiRecentFilterKey;
  const list = _wikiRecent.filter(r => f === 'all' || (f === 'edit' ? (!r.action || r.action === 'edit') : f === 'revert' ? (r.action === 'revert' || r.action === 'restore') : r.action === f));
  box.className = '';
  box.innerHTML = `<div class="wk-filters">${[['all', '전체'], ['create', '새 문서'], ['edit', '편집'], ['revert', '되돌림'], ['move', '이동'], ['delete', '삭제']].map(([k, l]) => `<button class="btn btn-sm${k === f ? ' is-active' : ''}" onclick="wikiRecentFilter('${k}')">${l}</button>`).join('')}</div>${wikiRcList(list)}`;
}
window.wikiRecentFilter = function(k) { wikiRecentFilterKey = k; wikiRenderRecent(); };
async function wikiLoadMine(tok) {
  const box = document.getElementById('wk-async');
  if (!box) return;
  if (!currentUser) { box.className = 'wk-dim'; box.textContent = '로그인하면 내가 편집한 기록을 볼 수 있어요.'; return; }
  try {
    const snap = await getDocs(query(collection(db, 'wikiRevs'), where('byUid', '==', currentUser.uid)));
    if (tok !== wikiRenderTok) return;
    const list = snap.docs.map(d => d.data()).sort((a, b) => (b.at?.seconds || 0) - (a.at?.seconds || 0));
    const docsN = new Set(list.map(r => r.hid)).size, added = list.reduce((s, r) => s + Math.max(0, r.delta || 0), 0);
    box.className = '';
    box.innerHTML = `<div class="wk-note">✍️ 지금까지 <b>${list.length}</b>번 편집 · 문서 <b>${docsN}</b>개 · 보탠 글자 <b>${added.toLocaleString()}</b>자</div>${wikiRcList(list.slice(0, 300))}`;
  } catch (e) { if (tok === wikiRenderTok) { box.className = 'wk-note'; box.textContent = '불러오지 못했어요: ' + e.message; } }
}

// ── 토론 ──
function wikiThreadBadge(t) { return t.status === 'closed' ? '<span class="wk-tag wk-tag-delete">닫힘</span>' : '<span class="wk-tag wk-tag-create">진행 중</span>'; }
function wikiRecentDiscHtml() {
  const list = [...wikiThreads].sort((a, b) => (b.lastAt?.seconds || 0) - (a.lastAt?.seconds || 0)).slice(0, 100);
  return `<div class="wk-page"><h1 class="wk-title">💬 최근 토론</h1>${list.length ? `<ul class="wk-rc">${list.map(t => `<li><span class="wk-rc-time">${wikiAgo(t.lastAt)}</span>${wikiA('thread', [t.id], `<b>${esc(t.topic)}</b>`)} <span class="wk-dim">— ${esc(wikiHidTitle(t.hid) || t.title || '')}</span> ${wikiThreadBadge(t)} <span class="wk-dim">댓글 ${t.count || 0}</span></li>`).join('')}</ul>` : '<div class="wk-dim">아직 토론이 없어요. 문서의 "토론" 버튼으로 주제를 열 수 있어요.</div>'}</div>`;
}
function wikiDiscussHtml(title) {
  const page = wikiPages.get(title);
  if (!page) return wikiShell(title, '토론', '<div class="wk-missing"><p>문서를 먼저 만들어야 토론을 열 수 있어요.</p></div>', 'discuss');
  const list = wikiThreads.filter(t => t.hid === page.hid).sort((a, b) => (b.lastAt?.seconds || 0) - (a.lastAt?.seconds || 0));
  const open = list.filter(t => t.status !== 'closed'), closed = list.filter(t => t.status === 'closed');
  const item = t => `<li>${wikiA('thread', [t.id], esc(t.topic))} ${wikiThreadBadge(t)} <span class="wk-dim">댓글 ${t.count || 0} · ${wikiAgo(t.lastAt)} · ${esc(resolveAuthorName(t.createdByUid, t.createdBy))}</span></li>`;
  return wikiShell(title, '토론', `<div class="wk-disc-top"><button class="btn btn-primary btn-sm" onclick="wikiNewThread(${jsArg(title)})"><i class="ti ti-plus"></i> 새 토론 주제</button><span class="wk-dim">문서 내용을 두고 의견이 갈리면 여기서 이야기해요.</span></div>
    <div class="wk-box2"><b>진행 중인 토론 ${open.length}개</b>${open.length ? `<ul class="wk-tlist">${open.map(item).join('')}</ul>` : '<div class="wk-dim">없어요</div>'}</div>
    ${closed.length ? `<div class="wk-box2"><b>닫힌 토론 ${closed.length}개</b><ul class="wk-tlist">${closed.map(item).join('')}</ul></div>` : ''}`, 'discuss');
}
window.wikiNewThread = function(title) {
  if (!currentUser) return requireLogin();
  openModal(`<div class="modal-title">💬 새 토론 — ${wikiTitleHtml(title)}</div>
    <div class="form-group"><label>주제</label><input id="wk-th-topic" type="text" maxlength="80" placeholder="예: 개요 문단 내용 정정 제안" autofocus></div>
    <div class="form-group"><label>첫 댓글</label><textarea id="wk-th-text" rows="5" maxlength="3000" placeholder="하고 싶은 이야기를 적어주세요. 위키 문법도 쓸 수 있어요."></textarea></div>
    <div class="flex" style="justify-content:flex-end;gap:6px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-primary" onclick="wikiStartThread(${jsArg(title)})">토론 시작</button></div>`);
};
window.wikiStartThread = async function(title) {
  const topic = (document.getElementById('wk-th-topic')?.value || '').trim(), text = (document.getElementById('wk-th-text')?.value || '').trim();
  if (!topic) { alert('주제를 적어주세요.'); return; }
  if (!text) { alert('첫 댓글을 적어주세요.'); return; }
  const page = wikiPages.get(title);
  if (!page?.hid) { alert('문서를 찾을 수 없어요.'); return; }
  const by = authorDisplayName(), byUid = currentUser.uid;
  const tref = await addDoc(collection(db, 'wikiThreads'), { hid: page.hid, title, topic: topic.slice(0, 80), status: 'open', createdAt: serverTimestamp(), createdBy: by, createdByUid: byUid, lastAt: serverTimestamp(), count: 1 });
  await setDoc(doc(db, 'wikiComments', `${tref.id}_1`), { threadId: tref.id, num: 1, text: text.slice(0, 3000), by, byUid, at: serverTimestamp() });
  closeModal();
  toast('토론을 열었어요');
  setTimeout(() => wikiNav('thread', [tref.id]), 80);
};
function wikiThreadHtml(id) {
  return `<div class="wk-page wk-thread"><div id="wk-th-head">${wikiThreadHeadHtml(id)}</div><div id="wk-cmts" class="wk-loading">댓글 불러오는 중...</div><div id="wk-th-reply"></div></div>`;
}
function wikiThreadHeadHtml(id) {
  const t = wikiThreads.find(x => x.id === id);
  if (!t) return '<div class="wk-dim">토론을 찾을 수 없어요.</div>';
  const title = wikiHidTitle(t.hid) || t.title;
  return `<div class="wk-crumbs">${wikiA('discuss', [title], `${wikiTitleHtml(title)} 토론 목록`)}</div>
    <h1 class="wk-title">${esc(t.topic)} ${wikiThreadBadge(t)}</h1>
    <div class="wk-meta"><span>${esc(resolveAuthorName(t.createdByUid, t.createdBy))}님이 ${wikiTime(t.createdAt)}에 시작</span><span>댓글 ${t.count || 0}</span>${wikiA('w', [title], '📄 문서 보기')}${isAdmin ? `<a href="#" onclick="event.preventDefault();wikiSetThreadStatus(${jsArg(id)},'${t.status === 'closed' ? 'open' : 'closed'}')">${t.status === 'closed' ? '🔓 다시 열기' : '🔒 토론 닫기'}</a>` : ''}</div>`;
}
function wikiRenderThreadHead() {
  const id = wikiRoute.args[0] || '';
  const h = document.getElementById('wk-th-head');
  if (h) h.innerHTML = wikiThreadHeadHtml(id);
  wikiRenderReplyBox(id);
}
function wikiRenderReplyBox(id) {
  const box = document.getElementById('wk-th-reply');
  if (!box) return;
  const t = wikiThreads.find(x => x.id === id);
  if (!t) { box.innerHTML = ''; return; }
  if (t.status === 'closed') { box.innerHTML = '<div class="wk-note">닫힌 토론이라 댓글을 달 수 없어요.</div>'; return; }
  if (!currentUser) { box.innerHTML = '<div class="wk-note">댓글을 달려면 로그인해주세요.</div>'; return; }
  if (box.querySelector('textarea')) return; // 쓰던 댓글 유지
  box.innerHTML = `<div class="wk-reply"><textarea id="wk-reply-text" rows="4" maxlength="3000" placeholder="댓글 (#2 처럼 쓰면 2번 댓글로 링크돼요)"></textarea><div class="flex" style="justify-content:flex-end;margin-top:6px"><button class="btn btn-primary" onclick="wikiAddComment(${jsArg(id)})"><i class="ti ti-send"></i> 댓글 달기</button></div></div>`;
}
function wikiCommentBody(text, title) {
  // 댓글 속 "#2" → 2번 댓글로 가는 링크
  const src = String(text || '').replace(/(^|[\s(])#(\d{1,4})(?=$|[\s.,!?)])/gm, '$1[[#cmt-$2|#$2]]');
  return parseWiki(src, wikiParseOpts(title)).html;
}
function wikiMountThread(id) {
  wikiRenderReplyBox(id);
  if (wikiCommentUnsub) wikiCommentUnsub();
  wikiCommentUnsub = onSnapshot(query(collection(db, 'wikiComments'), where('threadId', '==', id)), snap => {
    const box = document.getElementById('wk-cmts');
    if (!box) return;
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.num - b.num);
    const t = wikiThreads.find(x => x.id === id);
    const title = t ? (wikiHidTitle(t.hid) || t.title) : '';
    box.className = '';
    box.innerHTML = list.map(c => {
      const hidden = c.hidden && !isAdmin;
      return `<div class="wk-cmt${t && c.byUid === t.createdByUid ? ' is-op' : ''}${c.hidden ? ' is-hidden' : ''}" id="wk-cmt-${c.num}">
        <div class="wk-cmt-h"><a href="#" data-goto="cmt-${c.num}">#${c.num}</a> <b>${esc(resolveAuthorName(c.byUid, c.by))}</b>${t && c.byUid === t.createdByUid ? ' <span class="wk-tag">발제</span>' : ''} <span class="wk-dim">${wikiTime(c.at)}</span>${isAdmin ? ` <a href="#" class="wk-cmt-adm" onclick="event.preventDefault();wikiHideComment(${jsArg(c.id)}, ${c.hidden ? 'false' : 'true'})">${c.hidden ? '숨김 풀기' : '숨기기'}</a>` : ''}</div>
        <div class="wk-cmt-b wk-doc" data-title="${esc(title)}">${hidden ? '<span class="wk-dim">[운영진이 숨긴 댓글이에요]</span>' : wikiCommentBody(c.text, title)}</div></div>`;
    }).join('') || '<div class="wk-dim">댓글이 없어요.</div>';
  }, e => { const box = document.getElementById('wk-cmts'); if (box) { box.className = 'wk-note'; box.textContent = '댓글을 불러오지 못했어요: ' + e.message; } });
}
window.wikiAddComment = async function(id) {
  const ta = document.getElementById('wk-reply-text');
  const text = (ta?.value || '').trim();
  if (!text) { alert('댓글을 적어주세요.'); return; }
  if (!currentUser) return requireLogin();
  const by = authorDisplayName(), byUid = currentUser.uid, tref = doc(db, 'wikiThreads', id);
  await runTransaction(db, async tx => {
    const s = await tx.get(tref);
    if (!s.exists()) throw new Error('토론을 찾을 수 없어요');
    const t = s.data();
    if (t.status === 'closed') throw new Error('닫힌 토론이에요');
    const n = (t.count || 0) + 1;
    tx.set(doc(db, 'wikiComments', `${id}_${n}`), { threadId: id, num: n, text: text.slice(0, 3000), by, byUid, at: serverTimestamp() });
    tx.update(tref, { count: n, lastAt: serverTimestamp() });
  });
  if (ta) ta.value = '';
  toast('댓글을 달았어요');
};
window.wikiSetThreadStatus = async function(id, st) {
  if (!isAdmin) return;
  await updateDoc(doc(db, 'wikiThreads', id), { status: st });
  toast(st === 'closed' ? '토론을 닫았어요' : '토론을 다시 열었어요', 'info');
};
window.wikiHideComment = async function(cid, hide) {
  if (!isAdmin) return;
  await updateDoc(doc(db, 'wikiComments', cid), { hidden: !!hide, hiddenBy: hide ? authorDisplayName() : '' });
};

// ── 특수 기능 ──
function wikiSpecialHtml(name) {
  if (!name) return `<div class="wk-page"><h1 class="wk-title">🧰 특수 기능</h1><div class="wk-spgrid">${WIKI_SPECIALS.map(([k, ic, l, d]) => `<a href="#" class="wk-sp" onclick="event.preventDefault();${k === 'random' ? 'wikiRandom()' : k === 'help' ? wikiNavJs('w', [WIKI_HELP]) : wikiNavJs('special', [k])}"><span class="wk-sp-i">${ic}</span><b>${l}</b><small>${d}</small></a>`).join('')}</div></div>`;
  if (name === 'random') { setTimeout(wikiRandom, 0); return '<div class="wk-loading">랜덤 문서 고르는 중...</div>'; }
  const live = [...wikiPages.values()].filter(p => !p.deleted);
  const content = live.filter(p => !p.redirect);
  const info = WIKI_SPECIALS.find(x => x[0] === name);
  const wrap = (body, count) => `<div class="wk-page"><div class="wk-crumbs">${wikiA('special', [], '특수 기능')}</div><h1 class="wk-title">${info ? info[1] + ' ' + info[2] : esc(name)}${count != null ? ` <small class="wk-sub">${count}개</small>` : ''}</h1>${info ? `<div class="wk-dim" style="margin-bottom:10px">${info[3]}</div>` : ''}${body}</div>`;
  const rows = (arr, fmt) => arr.length ? `<ul class="wk-tlist">${arr.map(fmt).join('')}</ul>` : '<div class="wk-dim">해당하는 문서가 없어요.</div>';
  const byTime = (a, b) => (a.updatedAt?.seconds || 0) - (b.updatedAt?.seconds || 0);
  switch (name) {
    case 'all': {
      const groups = [['', '일반 문서'], ['틀', '틀'], ['분류', '분류'], ['키쿠위키', '키쿠위키'], ['사용자', '사용자']];
      return wrap(groups.map(([ns, label]) => { const ts = live.filter(p => wikiNs(p.title) === ns).map(p => p.title); return ts.length ? `<div class="wk-catlist-h">${label} ${ts.length}개</div>${wikiIndexGroups(ts)}` : ''; }).join('') || '<div class="wk-dim">아직 문서가 없어요.</div>', live.length);
    }
    case 'cats': {
      const m = new Map();
      live.forEach(p => (p.categories || []).forEach(c => m.set(c, (m.get(c) || 0) + 1)));
      live.filter(p => wikiNs(p.title) === '분류').forEach(p => { const c = p.title.slice(3); if (!m.has(c)) m.set(c, 0); });
      const arr = [...m.entries()].sort((a, b) => b[1] - a[1] || wikiKo(a[0], b[0]));
      return wrap(rows(arr, ([c, n]) => `<li>${wikiLinkHtml('분류:' + c, esc(c))} <span class="wk-dim">${n}개</span></li>`), arr.length);
    }
    case 'wanted': {
      const m = new Map();
      live.forEach(p => new Set(p.links || []).forEach(t => { if (!wikiExists(t)) { if (!m.has(t)) m.set(t, []); m.get(t).push(p.title); } }));
      const arr = [...m.entries()].sort((a, b) => b[1].length - a[1].length || wikiKo(a[0], b[0]));
      return wrap(rows(arr, ([t, from]) => `<li>${wikiLinkHtml(t)} <span class="wk-dim">${from.length}개 문서에서 링크 — ${from.slice(0, 3).map(esc).join(', ')}${from.length > 3 ? ' …' : ''}</span></li>`), arr.length);
    }
    case 'orphan': {
      const linked = new Set();
      live.forEach(p => { (p.links || []).forEach(t => linked.add(t)); (p.includes || []).forEach(t => linked.add(t)); if (p.redirect) linked.add(p.redirect); });
      const arr = content.filter(p => !linked.has(p.title) && !wikiNs(p.title)).map(p => p.title).sort(wikiKo);
      return wrap(rows(arr, t => `<li>${wikiLinkHtml(t)}</li>`), arr.length);
    }
    case 'uncat': {
      const arr = content.filter(p => !(p.categories || []).length && !wikiNs(p.title)).map(p => p.title).sort(wikiKo);
      return wrap(rows(arr, t => `<li>${wikiLinkHtml(t)}</li>`), arr.length);
    }
    case 'old': return wrap(rows([...content].sort(byTime).slice(0, 100), p => `<li>${wikiLinkHtml(p.title)} <span class="wk-dim">${wikiTime(p.updatedAt)}</span></li>`));
    case 'short': return wrap(rows([...content].sort((a, b) => (a.size || 0) - (b.size || 0)).slice(0, 100), p => `<li>${wikiLinkHtml(p.title)} <span class="wk-dim">${(p.size || 0).toLocaleString()}자</span></li>`));
    case 'long': return wrap(rows([...content].sort((a, b) => (b.size || 0) - (a.size || 0)).slice(0, 100), p => `<li>${wikiLinkHtml(p.title)} <span class="wk-dim">${(p.size || 0).toLocaleString()}자</span></li>`));
    case 'members': {
      const list = sortMembersByName(members.filter(m => m.name));
      const has = list.filter(m => wikiGet(m.name) || wikiAliasTarget(m.name)).length;
      return wrap(`<div class="wk-note">회원 ${list.length}명 중 <b>${has}</b>명이 문서가 있어요. 빨간 이름을 누르면 회원 문서 틀로 바로 쓸 수 있어요.</div>` + rows(list, m => { const p = wikiGet(m.name); return `<li>${wikiLinkHtml(m.name)} <span class="wk-dim">${p ? `r${p.rev} · ${(p.size || 0).toLocaleString()}자 · ${wikiAgo(p.updatedAt)}` : '문서 없음'}</span></li>`; }), list.length);
    }
    case 'templates': {
      const arr = live.filter(p => wikiNs(p.title) === '틀').map(p => p.title).sort(wikiKo);
      return wrap(rows(arr, t => `<li>${wikiLinkHtml(t)} <span class="wk-dim">${wikiBacklinks(t).incl.length}개 문서에서 사용</span></li>`), arr.length);
    }
    case 'redirects': {
      const arr = live.filter(p => p.redirect).sort((a, b) => wikiKo(a.title, b.title));
      return wrap(rows(arr, p => `<li><a href="#" data-wl-raw="${esc(p.title)}">${esc(p.title)}</a> → ${wikiLinkHtml(p.redirect)}</li>`), arr.length);
    }
    case 'mine': return wrap('<div id="wk-async" class="wk-loading">불러오는 중...</div>');
  }
  return wrap('<div class="wk-dim">없는 특수 기능이에요.</div>');
}
window.wikiRandom = function() {
  const arr = [...wikiPages.values()].filter(p => !p.deleted && !p.redirect && !wikiNs(p.title));
  if (!arr.length) { toast('아직 문서가 없어요', 'info'); return; }
  const cur = wikiRoute.a === 'w' ? wikiRoute.args[0] : '';
  let p = arr[Math.floor(Math.random() * arr.length)];
  if (arr.length > 1 && p.title === cur) p = arr.find(x => x.title !== cur);
  wikiNav('w', [p.title], { replace: wikiRoute.a === 'special' && wikiRoute.args[0] === 'random' });
};
window.wikiNewDoc = function() {
  if (!currentUser) return requireLogin();
  const t = normTitle(prompt('새 문서 이름을 적어주세요\n(예: 사탕, 2026-11-28 정모, 틀:회원)', wikiSearchQ.trim()) || '');
  if (!t) return;
  const err = titleError(t);
  if (err) { alert(err); return; }
  if (wikiGet(t)) { toast('이미 있는 문서라 그 문서로 갈게요', 'info'); wikiNav('w', [t]); return; }
  wikiNav('edit', [t]);
};

// ── 문서 안 클릭 (링크·각주·문단 접기·문단 편집) ──
function wikiReveal(el) {
  let p = el.closest('.wk-sec.is-folded');
  while (p) { p.classList.remove('is-folded'); p.previousElementSibling?.classList.remove('is-folded'); p = p.parentElement?.closest('.wk-sec.is-folded'); }
  const det = el.closest('details');
  if (det) det.open = true;
}
function wikiScrollTo(anchor, root) {
  root = root || document.querySelector('#wk-main .wk-doc');
  if (!anchor) return false;
  let el = null;
  const cm = /^cmt-(\d+)$/.exec(anchor);
  if (cm) el = document.getElementById('wk-cmt-' + cm[1]);
  else if (root) {
    if (anchor === 'toc') el = root.querySelector('.wk-toc');
    else if (/^s-[\d.]+$/.test(anchor)) el = root.querySelector(`[data-sec="${anchor.slice(2)}"]`);
    if (!el) el = root.querySelector(`[data-anchor="${CSS.escape(anchor)}"]`) || [...root.querySelectorAll('.wk-h')].find(h => h.dataset.htext === anchor);
  }
  if (!el) return false;
  wikiReveal(el);
  el.scrollIntoView({ behavior: 'smooth', block: cm ? 'center' : 'start' });
  if (cm) { el.classList.add('is-flash'); setTimeout(() => el.classList.remove('is-flash'), 1400); }
  return true;
}
function wikiShowFootnote(a) {
  document.querySelectorAll('.wk-fn-pop').forEach(x => x.remove());
  const id = a.dataset.fn, sel = `.wk-fn[data-fn-id="${CSS.escape(id)}"] .wk-fn-body`;
  const body = (a.closest('.wk-doc') || document).querySelector(sel) || document.querySelector(sel);
  const pop = document.createElement('div');
  pop.className = 'wk-fn-pop';
  pop.innerHTML = `<div class="wk-fn-pop-h"><b>각주 ${esc(a.textContent)}</b><button type="button" aria-label="닫기">×</button></div><div class="wk-doc">${body ? body.innerHTML : '(내용 없음)'}</div>`;
  document.body.appendChild(pop);
  const r = a.getBoundingClientRect(), w = Math.min(340, window.innerWidth - 24);
  pop.style.width = w + 'px';
  pop.style.left = Math.min(Math.max(12, r.left + r.width / 2 - w / 2), window.innerWidth - w - 12) + 'px';
  const h = pop.offsetHeight;
  pop.style.top = (r.bottom + 8 + h < window.innerHeight ? r.bottom + 8 : Math.max(8, r.top - h - 8)) + 'px';
  const close = () => { pop.remove(); document.removeEventListener('pointerdown', onDown, true); window.removeEventListener('scroll', close); };
  const onDown = ev => { if (!pop.contains(ev.target) && ev.target !== a) close(); };
  pop.querySelector('button').onclick = close;
  setTimeout(() => { document.addEventListener('pointerdown', onDown, true); window.addEventListener('scroll', close, { passive: true }); }, 0);
}
function wikiImageView(src) {
  openModal(`<div style="text-align:center"><img src="${esc(src)}" style="max-width:100%;max-height:78vh;border-radius:var(--radius)" alt=""></div><div class="flex" style="justify-content:flex-end;margin-top:10px"><button class="btn" onclick="closeModal()">닫기</button></div>`, 'lg');
}
document.addEventListener('click', e => {
  const t = e.target;
  if (!(t instanceof Element) || !t.closest('.wk-wrap, .wk-doc, .wk-fn-pop')) return;
  const inModal = !!t.closest('#modal-content');
  const go = fn => { if (inModal) { closeModal(); setTimeout(fn, 80); } else fn(); };
  const fnA = t.closest('a[data-fn]');
  if (fnA) { e.preventDefault(); wikiShowFootnote(fnA); return; }
  const fb = t.closest('a[data-fnback]');
  if (fb) {
    e.preventDefault();
    const ref2 = (fb.closest('.wk-doc') || document).querySelector(`a[data-fn="${CSS.escape(fb.dataset.fnback)}"]`);
    if (ref2) { wikiReveal(ref2); ref2.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    return;
  }
  const wl = t.closest('a[data-wl]');
  if (wl) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return; // 새 탭으로 열기는 그대로
    e.preventDefault();
    const title = wl.dataset.wl, anchor = wl.dataset.wa || '';
    // 나무위키처럼 빨간 링크(없는 문서)는 누르면 바로 새 문서 편집
    const red = wl.classList.contains('wk-red') && !!currentUser && !titleError(title) && !wikiPages.get(title);
    document.querySelectorAll('.wk-fn-pop').forEach(x => x.remove());
    go(() => { wikiPendingAnchor = anchor; wikiNav(red ? 'edit' : 'w', [title]); });
    return;
  }
  const raw = t.closest('a[data-wl-raw]');
  if (raw) { e.preventDefault(); go(() => wikiNav('w', [raw.dataset.wlRaw, '', '1'])); return; }
  const gt = t.closest('a[data-goto]');
  if (gt) { e.preventDefault(); wikiScrollTo(gt.dataset.goto, gt.closest('.wk-doc')); return; }
  const se = t.closest('a[data-sec-edit]');
  if (se) { e.preventDefault(); const title = se.closest('.wk-doc')?.dataset.title; if (title) go(() => wikiNav('edit', [title, se.dataset.secEdit])); return; }
  const pr = t.closest('a[data-profile]');
  if (pr) { e.preventDefault(); go(() => { if (!wikiLeaveOk()) return; switchTab('profile'); openProfile(pr.dataset.profile); }); return; }
  const img = t.closest('img.wk-img');
  if (img && !t.closest('a')) { wikiImageView(img.src); return; }
  const h = t.closest('.wk-h');
  if (h && !t.closest('a')) {
    h.classList.toggle('is-folded');
    const sec = h.nextElementSibling;
    if (sec?.classList.contains('wk-sec')) sec.classList.toggle('is-folded', h.classList.contains('is-folded'));
    return;
  }
  if (t.closest('a[href="#"]')) e.preventDefault();
});

// ── 공통 UI ───────────────────────────────────────────────────────
// 탭 이동: 주소 끝(#members 등)에 현재 탭을 남겨서 새로고침해도 그 탭이 유지되고,
// 휴대폰 뒤로가기로 이전 탭으로 돌아갈 수 있게 함.
window.switchTab = function(tab, opts = {}) {
  if (!TABS.includes(tab)) tab = 'dashboard';
  // 위키 편집 중에 다른 탭을 누르면 한 번 물어봄 (뒤로가기는 막을 수 없어서 쓰던 글은 임시 저장)
  if (currentTab === 'wiki' && tab !== 'wiki' && !opts.fromHistory && !wikiLeaveOk()) return;
  if (tab !== 'playground' && _quizPlayer) { try { _quizPlayer.stopVideo(); } catch (e) {} }
  const changed = tab !== currentTab;
  currentTab = tab;
  const navItems = document.querySelectorAll('.nav-item');
  navItems.forEach((t,i)=>t.classList.toggle('active', TABS[i]===tab));
  document.querySelectorAll('.section').forEach(s=>s.classList.remove('active'));
  const sec = document.getElementById('sec-'+tab);
  if (sec) { void sec.offsetWidth; sec.classList.add('active'); }
  // 위키는 주소 끝에 보고 있는 문서까지 남김 (#wiki/w/문서이름)
  const hash = tab === 'wiki' && opts.wikiHash ? opts.wikiHash : tab;
  if (!opts.fromHistory && location.hash.slice(1) !== hash) {
    try { history[(changed || tab === 'wiki') ? 'pushState' : 'replaceState']({tab}, '', '#' + hash); } catch(e) {}
  }
  if (changed) window.scrollTo(0, 0);
  // 모바일 하단 탭바에서 선택한 탭이 화면 밖에 있으면 보이도록 스크롤
  const activeNav = navItems[TABS.indexOf(tab)];
  if (activeNav && window.matchMedia('(max-width:640px)').matches) activeNav.scrollIntoView({inline:'center', block:'nearest', behavior:'smooth'});
  if(tab==='gallery') loadGallery();
  if(tab==='calendar') renderCalendar();
  if(tab==='profile') renderProfileList();
  if(tab==='board') renderBoardList();
  if(tab==='settlement') renderSettlementList();
  if(tab==='playground') renderPlayground();
  if(tab==='notice') { markNoticesSeen(); updateNoticeDot(); }
  if(tab==='wiki') wikiOnTab();
};

// 주소 끝(#...)에서 탭 이름 읽기 (잘린 링크처럼 잘못된 % 표기가 있어도 오류 없이)
function hashTab() {
  const raw = location.hash.slice(1);
  if (raw === 'wiki' || raw.startsWith('wiki/')) return 'wiki'; // 위키 문서 주소는 위키 쪽에서 따로 읽음
  try { return decodeURIComponent(raw); } catch(e) { return raw; }
}
// 지금 화면을 나타내는 주소 (위키면 보고 있는 문서까지)
function tabHash() { return currentTab === 'wiki' ? wikiCurrentHash : currentTab; }
function restoreTabFromHash() {
  const t = hashTab();
  if (TABS.includes(t) && t !== currentTab) switchTab(t, {fromHistory: true});
}

// 팝업(모달·사진 크게 보기)이 열릴 때 기록을 하나 쌓아서, 휴대폰 뒤로가기를 누르면 팝업만 닫히게 함
// (접속 직후 탭을 옮기기 전이라도 뒤로가기 한 번에 앱을 벗어나지 않음)
let overlayHistory = false; // 팝업용 기록이 지금 맨 위에 있는지
let skipPopstate = 0;       // 코드에서 history.back()을 부른 횟수만큼 popstate 무시
function pushOverlayHistory() {
  if (overlayHistory) return;
  try { history.pushState({tab: currentTab, overlay: true}, ''); overlayHistory = true; } catch(e) {}
}
function popOverlayHistory() {
  if (!overlayHistory) return;
  overlayHistory = false;
  skipPopstate++;
  try { history.back(); } catch(e) { skipPopstate--; }
}

window.addEventListener('popstate', () => {
  if (skipPopstate > 0) { skipPopstate--; return; }
  if (document.getElementById('app').style.display === 'none') return;
  // 시상식 모드에서 뒤로가기 → 시상식만 닫기
  if (document.getElementById('kk-ceremony')) {
    const hadOverlayEntry = overlayHistory;
    overlayHistory = false;
    if (!hadOverlayEntry) { try { history.pushState({tab: currentTab}, '', '#' + tabHash()); } catch(e) {} }
    closeAwardsCeremony({fromHistory: true});
    return;
  }
  // 팝업이 떠 있을 때 뒤로가기 → 팝업만 닫고 탭은 그대로
  const backdrop = document.getElementById('modal-backdrop');
  const lightbox = document.getElementById('kiku-lightbox');
  if (lightbox || (backdrop.classList.contains('open') && !backdrop.classList.contains('closing'))) {
    const hadOverlayEntry = overlayHistory;
    overlayHistory = false;
    // 팝업용 기록이 아니라 이전 탭 기록이 빠진 경우엔 지금 탭 기록을 되돌려 놓음
    if (!hadOverlayEntry) { try { history.pushState({tab: currentTab}, '', '#' + tabHash()); } catch(e) {} }
    if (lightbox) closeLightbox({fromHistory: true});
    else if (!closeModal({fromHistory: true})) pushOverlayHistory(); // 닫기를 취소하면 기록 복구
    return;
  }
  const t = hashTab();
  switchTab(TABS.includes(t) ? t : 'dashboard', {fromHistory: true});
});

let profileSearchQuery = '';
window.filterProfileList = function(q) {
  profileSearchQuery = q;
  const key = normName(q);
  document.querySelectorAll('#profile-list-grid > .profile-grid-card').forEach(card=>{
    card.classList.toggle('is-hidden', !!key && !(card.dataset.search || '').includes(key));
  });
};

window.openProfile = function(id) { selectedMemberId=id; renderMemberProfile(id); window.scrollTo(0, 0); };
window.backToProfileList = function() { selectedMemberId=null; renderProfileList(); };
window.calNav = function(dir) {
  calMonth+=dir;
  if(calMonth>11){calMonth=0;calYear++;}
  if(calMonth<0){calMonth=11;calYear--;}
  renderCalendar();
};
window.calToday = function() { calYear = TODAY.getFullYear(); calMonth = TODAY.getMonth(); renderCalendar(); };

window.showCalBungDetail = function(id) {
  const b=bungs.find(x=>x.id===id);if(!b)return;
  const host=b.hostId?members.find(x=>x.id===b.hostId):null;
  const names=(b.attendees||[]).map(id=>{const m=members.find(x=>x.id===id);return m?m.name:'?'});
  openModal(`<div class="modal-title">${esc(b.name)}</div>
    <div style="display:flex;flex-direction:column;gap:8px;font-size:13px;margin-bottom:16px">
      <div class="flex"><i class="ti ti-calendar" style="color:var(--info)"></i>${formatDate(b.date)}</div>
      ${b.place?`<div class="flex"><i class="ti ti-map-pin" style="color:var(--danger)"></i>${esc(b.place)}</div>`:''}
      ${b.time?`<div class="flex"><i class="ti ti-clock" style="color:var(--success)"></i>${esc(b.time)}</div>`:''}
      ${host?`<div class="flex"><i class="ti ti-crown" style="color:var(--warn)"></i>${esc(host.name)}</div>`:''}
      <div class="flex" style="align-items:flex-start"><i class="ti ti-users" style="color:var(--purple);margin-top:2px"></i><span>${names.map(esc).join(', ')||'없음'} (${names.length}명)</span></div>
      ${b.memo?`<div class="memo-text">📝 ${esc(b.memo)}</div>`:''}
    </div>
    <div class="flex" style="justify-content:flex-end;gap:8px">
      <button class="btn edit-only" onclick="closeModal();openEditBung('${b.id}')"><i class="ti ti-edit"></i> 수정</button>
      <button class="btn btn-primary" onclick="closeModal()">닫기</button>
    </div>`);
};

// ── 모임비 정산 계산기 ───────────────────────────────────────────
let settlementItems = [];
let settlementMode = 'bung';
let settlementBungId = null;
let settlementManualNames = [];
let settlementTitle = '';
let settlementPopName = null; // 방금 추가한 참가자 (태그 등장 효과용)
let settlementEditingId = null;     // 저장된 정산을 수정 중이면 그 id
let settlementEditingBungId = null; // 수정 시작할 때 연결돼 있던 벙 (벙을 바꾸면 예전 벙의 정산 표시를 지움)
let settlementNote = '';            // 계산기 위에 띄울 안내 (수정·붙여넣기 결과)
// 정산 문구 형식 (기기별 기억)
// detail: item(항목별 자세히) | group(묶어서 간단히) | none(내역 빼기), divide: 항목별 나누기(÷) 줄 포함
let settlementTextOpts = (() => {
  const base = { detail:'item', divide:false };
  try { return { ...base, ...JSON.parse(localStorage.getItem('kiku-settle-text') || '{}') }; } catch (e) { return base; }
})();
window.setSettlementTextOpt = function(k, v) {
  settlementTextOpts[k] = v;
  try { localStorage.setItem('kiku-settle-text', JSON.stringify(settlementTextOpts)); } catch (e) {}
  renderSettlementResult();
};

function settlementParticipants() {
  if (settlementMode === 'bung') {
    const b = bungs.find(x => x.id === settlementBungId);
    if (!b) return [];
    return (b.attendees||[]).map(id => { const m = members.find(x=>x.id===id); return m ? {key:m.id, name:m.name} : null; }).filter(Boolean);
  }
  return settlementManualNames.map(n => ({key:n, name:n}));
}

// 항목별 참여자는 항상 "지금 참가자 목록" 안에서만 유지한다.
// (예전에는 벙 선택 → 직접 입력으로 바꿔도 이전 벙 참석자가 항목에 그대로 남아서,
//  아무도 체크하지 않았는데 그 인원수로 나눠 계산되던 버그가 있었음)
// resetAll: 참가자 목록 자체가 바뀌었을 때(모드/벙 변경) 모든 항목을 "전원 참여"로 초기화
function syncSettlementItems(resetAll) {
  const keys = settlementParticipants().map(p => p.key);
  const valid = new Set(keys);
  settlementItems.forEach(it => {
    it.participants = resetAll ? [...keys] : it.participants.filter(k => valid.has(k));
  });
}
function itemParticipants(it) {
  const valid = new Set(settlementParticipants().map(p => p.key));
  return it.participants.filter(k => valid.has(k));
}
function settlementItemLabel(it, idx) { return (it.name || '').trim() || `항목 ${idx + 1}`; }

// "새 정산" 기본 벙: 오늘 이전에 끝난 벙 중 참석자가 있는 가장 최근 벙
function defaultSettlementBungId() {
  const today = todayStr();
  const sorted = [...bungs].filter(b => b.date).sort((a,b) => b.date.localeCompare(a.date));
  const pick = sorted.find(b => b.date <= today && (b.attendees||[]).length) || sorted.find(b => b.date <= today) || sorted[0];
  return pick ? pick.id : null;
}

window.openSettlement = function(bungId) {
  if (bungId) { switchTab('settlement'); }
  settlementEditingId = null; settlementEditingBungId = null; settlementNote = '';
  settlementItems = [];
  settlementMode = 'bung';
  settlementBungId = bungId || defaultSettlementBungId();
  settlementManualNames = [];
  settlementTitle = '';
  settlementPopName = null;
  renderSettlementModal();
};

function settlementTagsHTML() {
  if (!settlementManualNames.length) return '<span class="tag-empty">참가자를 입력해주세요</span>';
  return settlementManualNames.map(n => {
    const isMember = members.some(m => m.name === n);
    return `<span class="attendee-tag${isMember ? '' : ' guest'}${n === settlementPopName ? ' pop' : ''}"${isMember ? '' : ' title="회원 명단에 없는 이름 (게스트)"'}>${esc(n)}<span class="tag-x" onclick="removeSettlementManualName(${jsArg(n)})" title="빼기">×</span></span>`;
  }).join('') + `<span class="tag-empty" style="margin-left:2px">${settlementManualNames.length}명</span>`;
}

function settlementSourceHTML() {
  if (settlementMode === 'bung') {
    const list = [...bungs].filter(b => b.date).sort((a,b) => b.date.localeCompare(a.date));
    const ps = settlementParticipants();
    return `<select id="settlement-bung-select" onchange="onSettlementBungChange(this.value)">
        ${list.length===0 ? '<option value="">등록된 벙이 없습니다</option>' : list.map(b => `<option value="${b.id}" ${b.id===settlementBungId?'selected':''}>${formatDate(b.date)} · ${esc(b.name)} (${(b.attendees||[]).length}명)</option>`).join('')}
      </select>
      <div style="font-size:12px;color:var(--text2);margin-top:6px">참석자 ${ps.length}명: ${ps.map(p => esc(p.name)).join(', ') || '없음'}</div>`;
  }
  return `<input type="text" id="settlement-title" placeholder="정산 이름 (선택) — 예: 10월 4일 2차" value="${esc(settlementTitle)}" oninput="onSettlementTitleInput(this.value)" style="margin-bottom:8px">
    <div class="flex" style="gap:8px;margin-bottom:6px">
      <input type="text" id="settlement-name-input" placeholder="이름·별명 입력 후 엔터 (쉼표로 여러 명)" autocomplete="off" style="flex:1;min-width:0" oninput="renderSettlementSuggest()" onkeydown="onEnterKey(event, addSettlementManualName)">
      <button class="btn btn-sm" type="button" style="flex-shrink:0" onclick="addSettlementManualName()">추가</button>
    </div>
    <div class="picker-msg" id="settlement-name-msg"></div>
    <div class="name-suggest" id="settlement-suggest"></div>
    <div class="tag-area" id="settlement-name-tags">${settlementTagsHTML()}</div>
    <div class="settle-hint">회원 이름·별명으로 입력하면 회원 이름으로 들어가요 (대소문자·띄어쓰기 무시). 명단에 없는 이름은 게스트로 추가돼요.<br>추가한 참가자는 모든 항목에 자동 포함되고, 빠지는 항목만 체크를 해제하면 돼요.</div>`;
}

function renderSettlementModal() {
  openModal(`<div class="modal-title"><i class="ti ti-calculator" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>${settlementEditingId ? '정산 수정' : '모임비 정산 계산기'}</div>
    ${settlementNote ? `<div class="alert alert-info" style="font-size:12px;white-space:pre-line"><i class="ti ti-info-circle"></i><div>${esc(settlementNote)}</div></div>` : ''}
    <div class="flex" style="gap:8px;margin-bottom:12px">
      <button class="btn btn-sm ${settlementMode==='bung'?'btn-primary':''}" onclick="setSettlementMode('bung')">벙 선택</button>
      <button class="btn btn-sm ${settlementMode==='manual'?'btn-primary':''}" onclick="setSettlementMode('manual')">직접 입력</button>
    </div>
    <div id="settlement-source-area" style="margin-bottom:14px">${settlementSourceHTML()}</div>
    <div style="font-size:13px;font-weight:500;margin-bottom:8px">정산 항목</div>
    <div id="settlement-items-area" style="display:flex;flex-direction:column;gap:10px;margin-bottom:12px"></div>
    <div class="flex" style="gap:6px;margin-bottom:16px;flex-wrap:wrap">
      <button class="btn btn-sm" onclick="addSettlementItem()"><i class="ti ti-plus"></i> 항목 추가</button>
      <button class="btn btn-sm" onclick="openSettlementPaste()" title="영수증·메모·예전 정산 문구를 붙여넣으면 항목으로 정리"><i class="ti ti-clipboard-text"></i> 텍스트로 입력</button>
    </div>
    <div id="settlement-result-area"></div>
    <div class="flex" style="justify-content:flex-end;gap:8px;margin-top:16px"><button class="btn" onclick="closeModal()">닫기</button><button class="btn btn-primary" onclick="saveSettlement()"><i class="ti ti-device-floppy"></i> ${settlementEditingId ? '수정 저장' : '저장'}</button></div>`);
  if (settlementItems.length === 0) addSettlementItem();
  else renderSettlementItems();
}

window.onSettlementTitleInput = function(v) { settlementTitle = v; renderSettlementResult(); };

window.setSettlementMode = function(mode) {
  if (mode === settlementMode) return;
  settlementMode = mode;
  settlementPopName = null;
  syncSettlementItems(true);
  renderSettlementModal();
  if (mode === 'manual') document.getElementById('settlement-name-input')?.focus();
};

window.onSettlementBungChange = function(id) {
  settlementBungId = id;
  syncSettlementItems(true);
  renderSettlementModal();
};

// 참가자 목록이 바뀐 뒤 태그·항목·결과만 다시 그림 (입력칸 포커스는 유지)
function refreshSettlementParticipants() {
  const tags = document.getElementById('settlement-name-tags');
  if (tags) tags.innerHTML = settlementTagsHTML();
  renderSettlementItems();
  renderSettlementSuggest();
}

function addSettlementName(name) {
  if (!name || settlementManualNames.includes(name)) return false;
  settlementManualNames.push(name);
  // 새 참가자는 기존 항목 모두에 포함 (항목을 먼저 만들고 사람을 나중에 넣어도 같은 결과)
  settlementItems.forEach(it => { if (!it.participants.includes(name)) it.participants.push(name); });
  settlementPopName = name;
  return true;
}

window.addSettlementManualName = function() {
  const input = document.getElementById('settlement-name-input');
  if (!input) return;
  const tokens = input.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  if (!tokens.length) return;
  const keep = [], notes = [];
  tokens.forEach(t => {
    const r = resolveMemberInput(t);
    if (r.member) {
      if (!addSettlementName(r.member.name)) notes.push(`${r.member.name}님은 이미 들어가 있어요`);
    } else if (r.candidates) {
      keep.push(t);
      notes.push(`"${t}" → ${r.candidates.map(m => m.name).join(', ')} 중 누구인지 골라주세요`);
    } else {
      // 명단에 없는 이름은 게스트로 추가 (외부 인원 정산용)
      if (addSettlementName(t)) notes.push(`"${t}"은(는) 회원 명단에 없어서 게스트로 추가했어요`);
    }
  });
  input.value = keep.join(', ');
  refreshSettlementParticipants();
  const msg = document.getElementById('settlement-name-msg');
  if (msg) msg.textContent = notes.join(' · ');
  input.focus();
};

window.renderSettlementSuggest = function() {
  const input = document.getElementById('settlement-name-input');
  const box = document.getElementById('settlement-suggest');
  if (!input || !box) return;
  const msg = document.getElementById('settlement-name-msg');
  if (msg) msg.textContent = '';
  const token = input.value.split(/[,，]/).pop();
  if (!normName(token)) { box.innerHTML = ''; return; }
  const matches = sortMembersByName(members.filter(m => memberMatchesQuery(m, token) && !settlementManualNames.includes(m.name))).slice(0, 8);
  box.innerHTML = matches.map(m => {
    const al = memberAliases(m);
    return `<button type="button" class="suggest-chip" onclick="pickSettlementName(${jsArg(m.id)})">${esc(m.name)}${al.length ? `<small>${esc(al.join(', '))}</small>` : ''}</button>`;
  }).join('');
};

window.pickSettlementName = function(memberId) {
  const m = members.find(x => x.id === memberId);
  const input = document.getElementById('settlement-name-input');
  if (!m) return;
  if (input) { const parts = input.value.split(/[,，]/); parts.pop(); input.value = parts.map(s => s.trim()).filter(Boolean).join(', '); }
  addSettlementName(m.name);
  refreshSettlementParticipants();
  const msg = document.getElementById('settlement-name-msg');
  if (msg) msg.textContent = '';
  input?.focus();
};

window.removeSettlementManualName = function(name) {
  settlementManualNames = settlementManualNames.filter(n => n !== name);
  settlementItems.forEach(it => { it.participants = it.participants.filter(k => k !== name); });
  settlementPopName = null;
  refreshSettlementParticipants();
};

window.addSettlementItem = function() {
  const participants = settlementParticipants();
  settlementItems.push({ id: newSettlementItemId(), name:'', amount:0, group:'', participants: participants.map(p=>p.key) });
  renderSettlementItems();
}

window.removeSettlementItem = function(id) {
  settlementItems = settlementItems.filter(it => it.id !== id);
  renderSettlementItems();
};

function settlementPerText(it) {
  const n = itemParticipants(it).length;
  if (it.amount && n === 0) return '<span style="color:var(--warn)">⚠️ 참여자를 1명 이상 선택해주세요 (지금은 정산에서 빠져요)</span>';
  const per = n > 0 ? Math.round(it.amount / n) : 0;
  return `${n}명 참여 · 1인당 ${per.toLocaleString()}원`;
}

window.updateSettlementItemField = function(id, field, value) {
  const it = settlementItems.find(x => x.id === id);
  if (!it) return;
  it[field] = field === 'amount' ? (parseInt(String(value).replace(/[^0-9]/g,''))||0) : value;
  if (field === 'amount') {
    // 입력칸을 통째로 다시 그리면 커서가 사라지므로, 1인당 금액 표시만 갱신
    const perEl = document.getElementById('settlement-per-'+id);
    if (perEl) perEl.innerHTML = settlementPerText(it);
  }
  renderSettlementResult();
};

window.formatSettlementAmountInput = function(id, el) {
  const it = settlementItems.find(x => x.id === id);
  if (!it) return;
  el.value = it.amount ? it.amount.toLocaleString() : '';
};

window.toggleSettlementParticipant = function(itemId, key) {
  const it = settlementItems.find(x => x.id === itemId);
  if (!it) return;
  if (it.participants.includes(key)) it.participants = it.participants.filter(k => k !== key);
  else it.participants.push(key);
  renderSettlementItems();
};

window.toggleSettlementAll = function(itemId) {
  const it = settlementItems.find(x => x.id === itemId);
  if (!it) return;
  const keys = settlementParticipants().map(p => p.key);
  it.participants = itemParticipants(it).length === keys.length ? [] : [...keys];
  renderSettlementItems();
};

function renderSettlementItems() {
  const area = document.getElementById('settlement-items-area');
  if (!area) return;
  const participants = settlementParticipants();
  const autoGroups = settlementGroupMap();
  const groupNames = [...new Set(settlementItems.map(it => (it.group || '').trim()).filter(Boolean))];
  area.innerHTML = `<datalist id="settle-group-list">${groupNames.map(g => `<option value="${esc(g)}"></option>`).join('')}</datalist>` + settlementItems.map((it, idx) => {
    const allOn = participants.length > 0 && itemParticipants(it).length === participants.length;
    const auto = autoGroups.get(it.id);
    const groupHint = !it.group && auto && auto !== settlementItemLabel(it, idx) ? `묶음: ${auto} (자동)` : '묶음 (선택) 예: 카페';
    return `<div style="border:0.5px solid var(--border);border-radius:var(--radius);padding:12px">
      <div class="settle-item-row">
        <input type="text" class="settle-item-name" placeholder="항목명 (예: 노래방)" value="${esc(it.name)}" oninput="updateSettlementItemField('${it.id}','name',this.value)">
        <input type="text" class="settle-item-group" placeholder="${esc(groupHint)}" value="${esc(it.group || '')}" list="settle-group-list" title="간단히 보기에서 같은 묶음끼리 합쳐서 보여줘요 (예: 음료들을 카페로)" oninput="updateSettlementItemField('${it.id}','group',this.value)">
        <div class="settle-item-amount-group">
          <input type="text" inputmode="numeric" placeholder="금액" value="${it.amount?it.amount.toLocaleString():''}" style="width:110px;text-align:right" oninput="updateSettlementItemField('${it.id}','amount',this.value)" onblur="formatSettlementAmountInput('${it.id}',this)">
          <span style="font-size:13px;color:var(--text2)">원</span>
          <button class="btn btn-sm btn-danger" onclick="removeSettlementItem('${it.id}')" aria-label="항목 삭제"><i class="ti ti-trash"></i></button>
        </div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        ${participants.length===0?'<span style="font-size:12px;color:var(--text2)">참가자가 없습니다</span>':participants.map(p=>{
          const checked = it.participants.includes(p.key);
          return `<label style="display:flex;align-items:center;gap:4px;font-size:13px;border:0.5px solid var(--border);border-radius:var(--radius);padding:4px 10px;cursor:pointer;transition:background-color .15s,color .15s;${checked?'background:var(--bg2)':'color:var(--text3)'}"><input type="checkbox" ${checked?'checked':''} style="margin:0" onchange="toggleSettlementParticipant('${it.id}',${jsArg(p.key)})">${esc(p.name)}</label>`;
        }).join('')}
        ${participants.length>1?`<button type="button" class="alias-edit-btn" onclick="toggleSettlementAll('${it.id}')">${allOn?'모두 해제':'모두 선택'}</button>`:''}
      </div>
      <div id="settlement-per-${it.id}" style="font-size:12px;color:var(--text2);margin-top:8px">${settlementPerText(it)}</div>
    </div>`;
  }).join('');
  renderSettlementResult();
}

function computeSettlementTotals() {
  const participants = settlementParticipants();
  const totals = {};
  participants.forEach(p => totals[p.key] = 0);
  let grandTotal = 0;
  settlementItems.forEach(it => {
    const ps = itemParticipants(it);
    if (!it.amount || ps.length === 0) return;
    const per = Math.round(it.amount / ps.length);
    grandTotal += it.amount;
    ps.forEach(key => { totals[key] += per; });
  });
  return { totals, grandTotal, participants };
}

function renderSettlementResult() {
  const area = document.getElementById('settlement-result-area');
  if (!area) return;
  const { totals, grandTotal, participants } = computeSettlementTotals();
  if (participants.length === 0 || settlementItems.every(it=>!it.amount)) { area.innerHTML=''; return; }
  const sumCheck = Object.values(totals).reduce((a,b)=>a+b,0);
  area.innerHTML = `<div style="font-size:13px;font-weight:500;margin-bottom:8px">개인별 정산 결과</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin-bottom:8px">
      ${participants.map(p=>`<div style="background:var(--bg2);border-radius:var(--radius);padding:10px 12px">
        <div style="font-size:12px;color:var(--text2)">${esc(p.name)}</div>
        <div style="font-size:18px;font-weight:500">${(totals[p.key]||0).toLocaleString()}원</div>
      </div>`).join('')}
    </div>
    <div style="font-size:12px;color:var(--text3)">총 지출 ${grandTotal.toLocaleString()}원 · 분담 합계 ${sumCheck.toLocaleString()}원${sumCheck!==grandTotal?` (1원 단위 반올림 차이 ${Math.abs(sumCheck-grandTotal).toLocaleString()}원)`:''}</div>
    <div style="margin-top:12px">
      <div class="flex-between" style="margin-bottom:6px"><span style="font-size:13px;font-weight:500">오픈채팅 정산 요청 텍스트</span><button class="btn btn-sm" onclick="copySettlementText(this)"><i class="ti ti-copy"></i> 복사</button></div>
      <div class="settle-opts">
        <span>아래 내역</span>
        ${[['item','항목별 자세히'], ['group','묶어서 간단히'], ['none','빼기']].map(([v, l]) => `<button class="btn btn-sm board-tab ${settlementTextOpts.detail === v ? 'active' : ''}" onclick="setSettlementTextOpt('detail','${v}')">${l}</button>`).join('')}
        <label><input type="checkbox" ${settlementTextOpts.divide ? 'checked' : ''} onchange="setSettlementTextOpt('divide',this.checked)"> 항목별 나누기(÷) 줄도 넣기</label>
      </div>
      ${settlementTextOpts.detail === 'group' ? '<div class="settle-hint" style="margin:-2px 0 8px">항목마다 "묶음"을 적으면 같은 묶음끼리 합쳐서 보여줘요 (예: 음료·디저트를 "카페"로). 비워두면 "보겜 콜라·보겜 아이스티"처럼 앞 단어가 같은 항목끼리 자동으로 묶여요.</div>' : ''}
      <div class="template-box" id="settlement-text">${esc(buildSettlementText())}</div>
    </div>`;
}

function buildSettlementText(opts = settlementTextOpts) {
  const b = settlementMode === 'bung' ? bungs.find(x=>x.id===settlementBungId) : null;
  const title = b ? `${formatDate(b.date)} ${b.name} 정산 안내` : `${(settlementTitle||'').trim() || '모임비'} 정산 안내`;
  const { totals, participants } = computeSettlementTotals();
  const rows = settlementItems.map((it, idx) => ({ it, idx, ps: itemParticipants(it), label: settlementItemLabel(it, idx) }))
    .filter(x => x.it.amount && x.ps.length > 0)
    .map(x => ({ ...x, per: Math.round(x.it.amount / x.ps.length) }));
  // 1) 맨 위: 인당 보낼 금액만 간단히
  const totalLines = participants.map(p => `▸ ${p.name}: ${(totals[p.key]||0).toLocaleString()}원`).join('\n');
  // 2) 아래: 사람마다 어떤 항목이 얼마인지 (간단히: 같은 묶음끼리 합침, 항목 순서대로)
  let detailBlock = '';
  if (opts.detail !== 'none') {
    const groups = settlementGroupMap();
    const lines = participants.map(p => {
      const parts = [];
      rows.filter(r => r.ps.includes(p.key)).forEach(r => {
        const label = opts.detail === 'group' ? groups.get(r.it.id) : r.label;
        const hit = parts.find(x => x.label === label);
        if (hit) hit.amt += r.per; else parts.push({ label, amt: r.per });
      });
      const total = (totals[p.key]||0).toLocaleString();
      if (!parts.length) return `${p.name} = 0원`;
      if (parts.length === 1) return `${p.name} = ${parts[0].label} ${total}원`;
      return `${p.name} = ${parts.map(x => `${x.label}(${x.amt.toLocaleString()})`).join(' + ')} = ${total}원`;
    });
    detailBlock = `📝 내역\n${lines.join('\n')}`;
  }
  // 3) (선택) 항목별 나누기 계산
  const divideBlock = opts.divide ? `🧾 항목별 계산\n${rows.map(({ it, ps, label, per }) => {
    const names = ps.map(k => participants.find(p=>p.key===k)?.name || k).join(', ');
    return `${label} ${it.amount.toLocaleString()}원 ÷ ${ps.length}명 = ${per.toLocaleString()}원 (${names})`;
  }).join('\n')}` : '';
  return [title, `💸 인당 보낼 금액\n${totalLines}`, detailBlock, divideBlock, '오픈채팅 송금으로 보내주세요!'].filter(Boolean).join('\n\n');
}

// 묶음: 직접 적은 묶음 > 같은 첫 단어로 시작하는 항목이 2개 이상이면 그 첫 단어("보겜 콜라"·"보겜 아이스티" → 보겜) > 항목 이름
function settlementGroupMap() {
  const labels = settlementItems.map((it, idx) => settlementItemLabel(it, idx));
  const first = labels.map(l => { const w = l.split(/\s+/); return w.length > 1 ? w[0] : null; });
  const map = new Map();
  settlementItems.forEach((it, idx) => {
    const own = (it.group || '').trim();
    const shared = first[idx] && first.filter(f => f === first[idx]).length >= 2 ? first[idx] : null;
    map.set(it.id, own || shared || labels[idx]);
  });
  return map;
}
function newSettlementItemId() { return 'it' + Date.now() + Math.random().toString(36).slice(2, 6); }

// ── 정산: 대충 적은 텍스트를 붙여넣으면 항목으로 정리 ──────────────────
// 한 줄에 항목 하나: "항목 금액 사람들". 금액은 88200 / 88,200원 / 8.5(=8,500원) / 1.2만, 수량은 "두개·2잔·x2",
// 사람은 이름·별명, "전원/모두/다같이", "○○ 빼고", 괄호 속 이름. 예전 정산 문구(÷ 줄)를 그대로 붙여넣어도 됨.
// "[카페]"처럼 금액 없는 짧은 줄은 그 아래 항목들의 묶음이 됨. 인당 금액·내역·안내 문구 줄은 건너뜀.
const SETTLE_KO_NUM = { 한:1, 하나:1, 두:2, 둘:2, 세:3, 셋:3, 네:4, 넷:4, 다섯:5, 여섯:6, 일곱:7, 여덟:8, 아홉:9, 열:10 };
const SETTLE_ALL_RE = /^(전원|모두|다같이|다|전체|다들|n빵|엔빵|1\/n)$/i;
function settleMoney(num, unit) {
  const n = parseFloat(String(num).replace(/,/g, ''));
  if (!isFinite(n)) return 0;
  if (/만/.test(unit || '')) return Math.round(n * 10000);
  if (/천/.test(unit || '')) return Math.round(n * 1000);
  if (/원/.test(unit || '') || n >= 1000) return Math.round(n);
  return Math.round(n * 1000); // "8.5", "12" → 천 원 단위로 적은 것
}
function parseSettlementPaste(text, isPerson) {
  const out = { title:'', date:null, items:[], order:[] };
  let group = '', section = 'items';
  String(text || '').replace(/\r/g, '').split('\n').forEach(raw => {
    const line = raw.replace(/^[\s\-•·*▶▷►✔✓☑]+/, '').trim();
    if (!line) return;
    // 이 앱이 만든 정산 문구를 다시 붙여넣은 경우: 인당 금액·내역 칸은 결과라서 건너뛰고, 항목별 계산(÷) 칸만 읽음
    if (/^(💸|📝)/.test(raw.trim()) || /^(인당\s*보낼|내역$)/.test(line)) { section = 'skip'; return; }
    if (/^🧾/.test(raw.trim()) || /^항목별\s*계산/.test(line)) { section = 'items'; return; }
    // "▸ 사탕: 37,150원" 줄은 결과라서 건너뛰지만, 사람 순서는 기억해둠
    const arrow = raw.trim().match(/^▸\s*(.+?)\s*[:：=]/);
    if (arrow) { out.order.push(arrow[1].trim()); return; }
    if (section === 'skip' && !/÷/.test(line)) return;
    if (/^▸/.test(raw.trim()) || /^(오픈채팅|송금|계좌|입금|총\s*지출)/.test(line)) return;
    if (/정산\s*(안내|요청)?\s*$/.test(line) && !/\d+\s*원/.test(line.replace(/20\d{2}[.\-/]\s*\d{1,2}[.\-/]\s*\d{1,2}/, ''))) {
      out.title = line.replace(/정산\s*(안내|요청)?\s*$/, '').trim();
      const dm = line.match(/(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
      if (dm) out.date = validYmd(+dm[1], +dm[2], +dm[3]);
      return;
    }
    // 사람별 결과 줄("사탕 = …", "사탕: 37,150원")은 건너뜀
    const lead = line.match(/^(.+?)\s*[=:：]\s*(.*)$/);
    if (lead && !/÷/.test(line) && (isPerson(lead[1].trim()) || (!/\d/.test(lead[1]) && /\(\s*[\d,]+\s*\)|\s\+\s/.test(lead[2])))) return;
    // 금액이 없는 줄 → 묶음 제목("[카페]", "보겜:", 짧은 단어) 또는 맨 앞이면 정산 제목
    const hasMoney = /\d/.test(line.replace(/\d+\s*차(?![가-힣])|\d+\s*(차|번째|층)/g, ''));
    if (!hasMoney && !/(?:^|\s)(한|두|세|네)\s*(개|잔)/.test(line)) {
      const bracketed = /^[\[【<(].*[\]】>)]$/.test(line) || /[:：]$/.test(line);
      const g = line.replace(/[\[\]【】<>():：]/g, '').trim();
      const titleLike = /(정모|벙|번개|정산|모임|KIKU)/i.test(g);
      if (g && !SETTLE_ALL_RE.test(g) && !isPerson(g) && (bracketed || ([...g].length <= 8 && !(titleLike && !out.items.length)))) group = g;
      else if (!out.items.length && !out.title) out.title = line;
      return;
    }
    let rest = line, names = null;
    const pm = rest.match(/\(([^()]*)\)\s*$/);
    if (pm && /[^\d\s,원명]/.test(pm[1])) { names = pm[1]; rest = rest.slice(0, pm.index).trim(); }
    rest = rest.replace(/[÷]\s*\d+\s*명.*$/, '').replace(/=\s*[\d,]+\s*원?\s*$/, '').trim();
    // 수량: 두개, 2잔, x2
    let qty = 1;
    const qm = rest.match(/(?:^|\s)(\d+|한|하나|두|둘|세|셋|네|넷|다섯|여섯|일곱|여덟|아홉|열)\s*(개|잔|병|판|인분|그릇|조각|세트|접시)(?=\s|$|,)/) || rest.match(/(?:^|\s)[x×*]\s*(\d+)(?=\s|$)/i);
    if (qm) { qty = /\d/.test(qm[1]) ? +qm[1] : (SETTLE_KO_NUM[qm[1]] || 1); rest = (rest.slice(0, qm.index) + ' ' + rest.slice(qm.index + qm[0].length)).trim(); }
    // 금액: 단위(원·만·천)·쉼표·소수점이 있거나 1000 이상인 첫 숫자, 없으면 마지막 숫자
    // "2차", "3시간"처럼 숫자 바로 뒤에 다른 글자가 붙은 건 금액이 아님
    const nums = [...rest.matchAll(/([\d][\d,]*(?:\.\d+)?)\s*(만\s*원|만|천\s*원|천|원)?(?![\d가-힣])/g)];
    if (!nums.length) return;
    const money = nums.find(m => m[2] || /[,.]/.test(m[1]) || parseFloat(m[1].replace(/,/g, '')) >= 1000) || nums[nums.length - 1];
    const amount = settleMoney(money[1], money[2]) * qty;
    if (!amount) return;
    const name = rest.slice(0, money.index).replace(/[:：\-=]+\s*$/, '').trim();
    const after = rest.slice(money.index + money[0].length).trim();
    out.items.push({ name: name || '항목', amount, group, who: [names, after].filter(Boolean).join(', ') });
  });
  // "[카페]" 아래에 "보겜 콜라·보겜 아이스티"처럼 앞 단어가 같은 항목들이 이어지면 그건 따로 묶음(보겜)으로 둠
  const firstWord = n => { const w = n.split(/\s+/); return w.length > 1 ? w[0] : null; };
  out.items.forEach(it => {
    const fw = firstWord(it.name);
    if (it.group && fw && fw !== it.group && out.items.filter(o => firstWord(o.name) === fw).length >= 2) it.group = '';
  });
  return out;
}
window.openSettlementPaste = function() {
  const hasItems = settlementItems.some(it => it.amount);
  openModal(`<div class="modal-title">📋 텍스트로 정산 입력</div>
    <div style="font-size:12px;color:var(--text2);line-height:1.8;margin-bottom:8px">한 줄에 항목 하나씩 <b>"항목 금액 사람들"</b>로 대충 적거나 붙여넣으면 정리해줘요. 예전 정산 문구도 그대로 붙여넣어도 돼요.</div>
    <div class="template-box" style="font-size:12px;line-height:1.7;margin-bottom:8px">레드버튼 88200 전원
뇌산마을 테이블1 59,200원 (Hyeon, 노루, 승범준)
[카페]
초코 바스크 치즈케이크 8.5 두개 전원
아이스티 복숭아 12000 승범준 현
노래방 연장 2만 김보경 빼고</div>
    <div class="settle-hint" style="margin:-2px 0 8px">금액: 88200 · 88,200원 · 8.5(=8,500원) · 2만 / 수량: 두개·2잔·x2 / 사람: 이름·별명, 전원, "○○ 빼고" (안 적으면 전원) / [카페]처럼 금액 없는 줄은 아래 항목들의 묶음</div>
    <textarea id="settle-paste" style="width:100%;min-height:180px;margin-bottom:10px" placeholder="여기에 붙여넣기"></textarea>
    <div class="flex" style="justify-content:flex-end;gap:8px;flex-wrap:wrap">
      <button class="btn" onclick="renderSettlementModal()">취소</button>
      ${hasItems ? `<button class="btn" onclick="applySettlementPaste(false)">기존 항목 뒤에 추가</button>` : ''}
      <button class="btn btn-primary" onclick="applySettlementPaste(true)">${hasItems ? '항목 새로 바꾸기' : '정리하기'}</button>
    </div>`);
  setTimeout(() => document.getElementById('settle-paste')?.focus(), 50);
};
window.applySettlementPaste = function(replace, textArg) {
  const text = textArg != null ? textArg : (document.getElementById('settle-paste')?.value || '');
  if (!text.trim()) { alert('붙여넣은 내용이 없어요.'); return; }
  const personKey = name => {
    const k = normName(name);
    if (!k) return null;
    const ps = settlementParticipants();
    const hit = ps.find(p => normName(p.name) === k);
    if (hit) return hit.name;
    const r = resolveMemberInput(name);
    return r.member ? r.member.name : null;
  };
  const parsed = parseSettlementPaste(text, n => !!personKey(n));
  if (!parsed.items.length) { alert('금액이 적힌 항목을 찾지 못했어요. "항목 금액 사람들" 형식으로 한 줄씩 적어주세요.'); return; }
  // 제목에 날짜가 있고 그날 벙이 있으면 그 벙으로
  if (settlementMode === 'bung' && parsed.date) { const b = bungs.find(x => x.date === parsed.date); if (b && b.id !== settlementBungId) settlementBungId = b.id; }
  if (settlementMode === 'manual' && parsed.title && !settlementTitle) settlementTitle = parsed.title;
  // 각 항목의 사람 해석
  const notes = [], unknown = new Set(), notInBung = new Set(), defaulted = [];
  const resolved = parsed.items.map(it => {
    const tokens = it.who.split(/[,，、/·\s]+/).map(t => t.replace(/(님|씨)$/, '').trim()).filter(Boolean);
    let all = !tokens.length, except = false;
    const named = [];
    tokens.forEach(t => {
      if (SETTLE_ALL_RE.test(t)) { all = true; return; }
      if (/^(빼고|제외|빼구|말고)$/.test(t)) { except = true; return; }
      const m = t.match(/^(.+?)(빼고|제외|말고)$/);
      if (m) { except = true; t = m[1]; }
      const nm = personKey(t);
      if (nm) named.push(nm);
      else if (/[가-힣A-Za-z]/.test(t) && !/^\d/.test(t) && !/^(명|원|각|씩|인당)$/.test(t)) { named.push(t); unknown.add(t); }
    });
    if (!tokens.length) defaulted.push(it.name);
    return { ...it, all: all || except, except: except ? named : [], named: except ? [] : named };
  });
  // 직접 입력: 처음 보는 이름은 게스트로 추가 / 벙 선택: 벙 참석자가 아닌 이름은 빠짐
  if (settlementMode === 'manual') {
    // 붙여넣은 글에 "▸ 이름: 금액" 줄이 있으면 그 순서대로 참가자를 넣음
    const seen = resolved.flatMap(it => it.named.concat(it.except));
    const ordered = [...parsed.order.map(n => personKey(n) || n).filter(n => seen.includes(n)), ...seen];
    ordered.forEach(n => { if (!settlementManualNames.includes(n)) settlementManualNames.push(n); });
  }
  const ps = settlementParticipants();
  const keyOf = n => ps.find(p => p.name === n)?.key;
  const newItems = resolved.map(it => {
    let keys;
    if (it.all) keys = ps.map(p => p.key).filter(k => !it.except.some(n => keyOf(n) === k));
    else keys = it.named.map(n => { const k = keyOf(n); if (!k) notInBung.add(n); return k; }).filter(Boolean);
    return { id:newSettlementItemId(), name:it.name, amount:it.amount, group:it.group || '', participants:[...new Set(keys)] };
  });
  settlementItems = replace ? newItems : [...settlementItems.filter(it => it.amount || it.name), ...newItems];
  const total = newItems.reduce((s, it) => s + it.amount, 0);
  notes.push(`항목 ${newItems.length}개를 만들었어요 · 합계 ${total.toLocaleString()}원`);
  if (settlementMode === 'manual' && unknown.size) notes.push(`회원 명단에 없는 이름은 게스트로 넣었어요: ${[...unknown].join(', ')}`);
  if (settlementMode === 'bung' && notInBung.size) notes.push(`벙 참석자 명단에 없어서 뺀 이름: ${[...notInBung].join(', ')} — 벙 참석자에 추가하거나 "직접 입력"으로 바꿔서 다시 넣어주세요`);
  if (defaulted.length) notes.push(`사람이 안 적힌 항목은 전원으로 넣었어요: ${defaulted.slice(0, 5).join(', ')}${defaulted.length > 5 ? ' …' : ''}`);
  const empty = newItems.filter(it => !it.participants.length).map(it => it.name);
  if (empty.length) notes.push(`⚠️ 참여자를 못 찾은 항목: ${empty.join(', ')} — 아래에서 체크해주세요`);
  settlementNote = notes.join('\n');
  renderSettlementModal();
};

window.copySettlementText = function(btn) {
  copyText(document.getElementById('settlement-text').innerText, btn);
};

window.saveSettlement = async function() {
  const { totals, grandTotal, participants } = computeSettlementTotals();
  const validItems = settlementItems.map((it, idx) => ({it, idx, ps: itemParticipants(it)})).filter(x => x.it.amount && x.ps.length > 0);
  if (validItems.length === 0) { alert('금액과 참여자가 있는 정산 항목을 1개 이상 입력해주세요.'); return; }
  const b = settlementMode === 'bung' ? bungs.find(x => x.id === settlementBungId) : null;
  if (settlementMode === 'bung' && !b) { alert('정산할 벙을 선택해주세요.'); return; }
  const data = {
    mode: settlementMode,
    bungId: b ? b.id : null,
    title: b ? b.name : ((settlementTitle||'').trim() || '직접 입력 정산'),
    date: b ? b.date : todayStr(),
    items: validItems.map(({it, idx, ps}) => ({name: settlementItemLabel(it, idx), amount: it.amount, group: (it.group || '').trim(), participants: ps})),
    participants,
    totals,
    grandTotal,
    text: buildSettlementText(),
  };
  if (settlementEditingId) {
    const id = settlementEditingId;
    await updateDoc(doc(db, 'settlements', id), { ...data, updatedAt: serverTimestamp() });
    // 다른 벙으로 바꿨으면 예전 벙에 붙어 있던 "정산완료" 표시를 지움
    const prev = settlementEditingBungId && settlementEditingBungId !== (b ? b.id : null) ? bungs.find(x => x.id === settlementEditingBungId) : null;
    if (prev && prev.settlement && prev.settlement.settlementId === id) await updateDoc(doc(db, 'bungs', prev.id), { settlement: null });
    if (b) await updateDoc(doc(db, 'bungs', b.id), { settlement: { settlementId: id, grandTotal } });
    settlementEditingId = null; settlementEditingBungId = null; settlementNote = '';
    closeModal();
    toast(`정산을 수정했어요 · 총 ${grandTotal.toLocaleString()}원`);
    if (currentTab === 'settlement') renderSettlementList();
    return;
  }
  data.createdByUid = currentUser ? currentUser.uid : null;
  data.createdAt = serverTimestamp();
  const ref = await addDoc(collection(db, 'settlements'), data);
  if (b) await updateDoc(doc(db, 'bungs', b.id), { settlement: { settlementId: ref.id, grandTotal } });
  closeModal();
  toast(`정산을 저장했어요 · 총 ${grandTotal.toLocaleString()}원`);
  if (currentTab === 'settlement') renderSettlementList();
};

function renderSettlementList() {
  const el = document.getElementById('settlement-list');
  if (!el) return;
  getDocs(query(collection(db,'settlements'), orderBy('createdAt','desc'))).then(snap => {
    const items = snap.docs.map(d => ({id:d.id, ...d.data()}));
    if (items.length === 0) { el.innerHTML = '<div class="empty-state"><i class="ti ti-calculator"></i>정산 내역이 없습니다.<br><span style="font-size:12px">벙 카드의 "정산" 버튼이나 위의 "새 정산"으로 시작해보세요.</span></div>'; return; }
    el.innerHTML = items.map(s => `<div class="bung-card">
      <div class="flex-between mb-1">
        <div class="flex" style="min-width:0;flex:1;flex-wrap:wrap"><strong>${esc(s.title)}</strong><span style="font-size:12px;color:var(--text2)">${formatDate(s.date)}</span></div>
        <div class="flex" style="gap:4px;flex-shrink:0">
          <button class="btn btn-sm" onclick="viewSettlement('${s.id}')"><i class="ti ti-eye"></i> 보기</button>
          ${canEditSettlement(s) ? `<button class="btn btn-sm" onclick="editSettlement('${s.id}')"><i class="ti ti-edit"></i> 수정</button>` : ''}
          <button class="btn btn-sm btn-danger edit-only" onclick="deleteSettlement('${s.id}','${s.bungId||''}')"><i class="ti ti-trash"></i></button>
        </div>
      </div>
      <div style="font-size:12px;color:var(--text2)">총 ${(s.grandTotal||0).toLocaleString()}원 · ${(s.participants||[]).length}명 · ${(s.participants||[]).map(p=>esc(p.name)).join(', ')}</div>
    </div>`).join('');
  }).catch(e => { el.innerHTML = `<div class="empty-state"><i class="ti ti-alert-circle"></i>정산 내역을 불러오지 못했습니다.<br><span style="font-size:12px">${esc(e.message)}</span></div>`; });
}

window.viewSettlement = async function(id) {
  const snap = await getDoc(doc(db,'settlements',id));
  if (!snap.exists()) return;
  const s = snap.data();
  openModal(`<div class="modal-title"><i class="ti ti-receipt-2" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>${esc(s.title)}</div>
    <div class="template-box" style="margin-bottom:16px">${esc(s.text)}</div>
    <div class="flex" style="justify-content:flex-end;gap:8px">
      <button class="btn" onclick="closeModal()">닫기</button>
      ${canEditSettlement(s) ? `<button class="btn" onclick="editSettlement('${id}')"><i class="ti ti-edit"></i> 수정</button>` : ''}
      <button class="btn btn-primary" onclick="copyViewedSettlement(this)" data-text="${encodeURIComponent(s.text||'')}"><i class="ti ti-copy"></i> 복사</button>
    </div>`);
};

// 운영진, 또는 정산을 만든 사람만 수정 가능 (예전에 저장된 정산은 만든 사람 기록이 없어서 운영진만)
function canEditSettlement(s) { return isAdmin || (!!currentUser && !!s.createdByUid && s.createdByUid === currentUser.uid); }
// 저장된 정산을 계산기로 다시 불러와서 수정
window.editSettlement = async function(id) {
  const snap = await getDoc(doc(db, 'settlements', id));
  if (!snap.exists()) { alert('정산 내역을 찾을 수 없어요.'); return; }
  const s = snap.data();
  if (!canEditSettlement(s)) { alert('운영진이나 정산을 만든 사람만 수정할 수 있어요.'); return; }
  settlementEditingId = id;
  settlementEditingBungId = s.bungId || null;
  settlementNote = '';
  settlementPopName = null;
  const savedPs = s.participants || [];
  const b = s.mode !== 'manual' && s.bungId ? bungs.find(x => x.id === s.bungId) : null;
  if (b) {
    settlementMode = 'bung'; settlementBungId = b.id; settlementTitle = ''; settlementManualNames = [];
    settlementItems = (s.items || []).map(it => ({ id:newSettlementItemId(), name:it.name || '', amount:it.amount || 0, group:it.group || '', participants:[...(it.participants || [])] }));
    const now = new Set(b.attendees || []);
    const gone = savedPs.filter(p => !now.has(p.key)).map(p => p.name);
    if (gone.length) settlementNote = `정산할 때 있던 ${gone.join(', ')}님이 지금 벙 참석자 명단에 없어서 항목에서 빠졌어요. 다시 넣으려면 벙 참석자에 추가하거나 "직접 입력"으로 바꿔주세요.`;
  } else {
    // 직접 입력 정산 (또는 벙이 삭제된 정산): 참가자 이름 그대로 불러옴
    const nameOf = k => savedPs.find(p => p.key === k)?.name || k;
    settlementMode = 'manual'; settlementBungId = null;
    settlementTitle = s.title === '직접 입력 정산' ? '' : (s.title || '');
    settlementManualNames = savedPs.map(p => p.name);
    settlementItems = (s.items || []).map(it => ({ id:newSettlementItemId(), name:it.name || '', amount:it.amount || 0, group:it.group || '', participants:(it.participants || []).map(nameOf) }));
    if (s.mode !== 'manual') settlementNote = '연결된 벙이 삭제돼서 "직접 입력" 정산으로 불러왔어요.';
  }
  if (currentTab !== 'settlement') switchTab('settlement');
  renderSettlementModal();
};

window.copyViewedSettlement = function(btn) {
  copyText(decodeURIComponent(btn.getAttribute('data-text')), btn);
};

window.deleteSettlement = async function(id, bungId) {
  if (!confirm('이 정산 내역을 삭제할까요?')) return;
  await deleteDoc(doc(db,'settlements',id));
  if (bungId && bungs.some(b => b.id === bungId && b.settlement && b.settlement.settlementId === id)) await updateDoc(doc(db,'bungs',bungId), { settlement: null });
  renderSettlementList();
  toast('정산 내역을 삭제했어요', 'info');
};

// 클립보드 복사: 카카오톡 인앱 브라우저처럼 clipboard API가 막힌 환경에서도 동작하도록 예비 방식 사용
function copyText(text, btn) {
  const done = () => {
    if (btn) {
      if (!btn.dataset.orig) btn.dataset.orig = btn.innerHTML;
      btn.innerHTML = '<i class="ti ti-check"></i> 복사됨!';
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => { btn.innerHTML = btn.dataset.orig; }, 2000);
    }
    toast('복사했어요. 카카오톡에 붙여넣으세요');
  };
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch(e) {}
    ta.remove();
    if (ok) done(); else toast('복사하지 못했어요. 텍스트를 길게 눌러 직접 복사해주세요', 'error');
  };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, fallback);
  else fallback();
}
window.copyText = copyText;

window.openTemplate = function(id) {
  const b=bungs.find(x=>x.id===id);if(!b)return;
  const d=parseDateStr(b.date);
  const weekdays=['일','월','화','수','목','금','토'];
  const dateStr=`${d.getMonth()+1}월 ${d.getDate()}일(${weekdays[d.getDay()]})`;
  const template=`일시 : ${dateStr}\n장소 : ${b.place||'미정'}\n시간 : ${b.time||'미정'}\n인원 : ${(b.attendees||[]).length}명\n주제 : ${b.topic||'노래방'}${b.memo?`\n\n${b.memo}`:''}`;
  openModal(`<div class="modal-title"><i class="ti ti-speakerphone" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>벙 공지 템플릿</div>
    <div class="template-box" id="template-text">${esc(template)}</div>
    <div class="alert alert-info" style="margin-bottom:12px"><i class="ti ti-info-circle"></i>복사 후 카카오톡에 붙여넣으세요.</div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">닫기</button>
    <button class="btn btn-primary" onclick="copyTemplate(this)"><i class="ti ti-copy"></i> 복사</button></div>`);
};

window.copyTemplate = function(btn) {
  copyText(document.getElementById('template-text').innerText, btn);
};

window.openBungRecap = function(id) {
  const b = bungs.find(x=>x.id===id); if(!b) return;
  const allSorted = [...bungs].sort((a,c)=>(a.date||'').localeCompare(c.date||''));
  const idx = allSorted.findIndex(x=>x.id===id);
  const priorBungs = allSorted.slice(0, idx);
  const attendeeIds = b.attendees||[];
  const attendeeMembers = attendeeIds.map(aid=>members.find(x=>x.id===aid)).filter(Boolean);
  const firstTimers = attendeeMembers.filter(m=>!priorBungs.some(pb=>(pb.attendees||[]).includes(m.id)));
  let comeback=null, maxGap=-1;
  attendeeMembers.forEach(m=>{
    if(firstTimers.includes(m)) return;
    let lastIdx=-1;
    priorBungs.forEach((pb,i)=>{ if((pb.attendees||[]).includes(m.id)) lastIdx=i; });
    if(lastIdx===-1) return;
    const gap = priorBungs.length - 1 - lastIdx;
    if(gap>maxGap){ maxGap=gap; comeback={member:m, gap}; }
  });
  const host = b.hostId ? members.find(x=>x.id===b.hostId) : null;
  const totalSoFar = idx+1;
  const veteran = [...attendeeMembers].sort((a,c)=>{
    const ca = allSorted.slice(0,idx+1).filter(x=>(x.attendees||[]).includes(a.id)).length;
    const cc = allSorted.slice(0,idx+1).filter(x=>(x.attendees||[]).includes(c.id)).length;
    return cc-ca;
  })[0];
  const veteranCount = veteran ? allSorted.slice(0,idx+1).filter(x=>(x.attendees||[]).includes(veteran.id)).length : 0;

  const lines = [];
  lines.push(`🎤 ${b.name} 회고`);
  lines.push(`📅 ${formatDate(b.date)}${b.place?' · '+b.place:''}`);
  lines.push(`👥 참석 ${attendeeMembers.length}명: ${attendeeMembers.map(m=>m.name).join(', ')||'없음'}`);
  if(host) lines.push(`👑 벙주: ${host.name}`);
  if(firstTimers.length>0) lines.push(`🌱 첫 참석: ${firstTimers.map(m=>m.name).join(', ')}`);
  if(comeback && comeback.gap>=2) lines.push(`🎉 오랜만에 등장: ${comeback.member.name} (벙 ${comeback.gap}번 쉬고 복귀!)`);
  if(veteran && veteranCount>=3) lines.push(`💎 이 멤버 단골: ${veteran.name} (지금까지 ${veteranCount}번째 참석)`);
  lines.push(`📊 KIKU 통산 ${totalSoFar}번째 벙`);
  const recapText = lines.join('\n');

  openModal(`<div class="modal-title"><i class="ti ti-sparkles" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>벙 회고</div>
    <div class="template-box" id="recap-text" style="white-space:pre-line">${esc(recapText)}</div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">닫기</button>
    <button class="btn btn-primary" onclick="copyRecapText(this)"><i class="ti ti-copy"></i> 복사</button></div>`);
};

window.copyRecapText = function(btn) {
  copyText(document.getElementById('recap-text').innerText, btn);
};

window.openGhostMessage = function() {
  const cd=getGhostCycleDate(resolvedGhostOffset());
  const ghosts=members.filter(m=>getMemberStatus(m,cd)==='ghost');
  if(ghosts.length===0){openModal(`<div class="modal-title">퇴출 메시지</div><div class="alert alert-success"><i class="ti ti-check"></i>퇴출 대상자가 없습니다.</div><div class="flex" style="justify-content:flex-end"><button class="btn btn-primary" onclick="closeModal()">확인</button></div>`);return;}
  const nameList=ghosts.map(m=>`• ${m.name}`).join('\n');
  const msg=`안녕하세요! KIKU 운영진입니다 🎤\n\n${formatDate(cd)} 기준 유령 회원 정리를 진행합니다.\n\n아래 회원분들은 최근 2개월간 벙 참여 기록이 없어 퇴출 예정입니다.\n\n${nameList}\n\n계속 활동을 원하시는 분은 운영진에게 연락 주세요!\n연락 없으실 경우 자동 퇴출 처리됩니다. 🙏`;
  openModal(`<div class="modal-title">퇴출 메시지</div>
    <div class="template-box" id="ghost-msg-text">${esc(msg)}</div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">닫기</button>
    <button class="btn btn-primary" onclick="copyGhostMsg(this)"><i class="ti ti-copy"></i> 복사</button></div>`);
};

window.copyGhostMsg = function(btn) {
  copyText(document.getElementById('ghost-msg-text').innerText, btn);
};

window.confirmReset = function() {
  const cur = getGhostCycleDate(0);
  openModal(`<div class="modal-title" style="color:var(--danger)"><i class="ti ti-alert-triangle" style="font-size:17px;vertical-align:-3px;margin-right:4px"></i>초기화 확인</div>
    <div class="alert alert-danger" style="margin-bottom:12px"><div>모든 회원의 <strong>운영진 연락 여부</strong>를 초기화하고, 이번 정리(${formatDate(cur)})를 <strong>완료</strong>로 표시합니다.<br><span style="font-size:12px">퇴출 처리(회원 삭제)를 먼저 마친 뒤에 실행하세요.</span></div></div>
    <div class="flex" style="justify-content:flex-end;gap:8px"><button class="btn" onclick="closeModal()">취소</button><button class="btn btn-danger" onclick="doReset()">초기화 실행</button></div>`);
};

// 이번 정리 완료 여부를 기록 (이 기기 + 가능하면 Firestore에도 저장해서 다른 운영진 화면에도 반영)
// cycle이 null이면 완료 취소. 서버 저장에 실패하면 true를 돌려줌.
async function saveGhostDoneCycle(cycle) {
  setGhostDoneCycleLocal(cycle);
  let localOnly = false;
  try {
    await setDoc(doc(db, 'settings', 'ghostCleanup'), {doneCycle: cycle || null, doneAt: serverTimestamp(), doneBy: currentUser ? authorDisplayName() : ''});
  } catch(e) {
    localOnly = true;
    console.warn('정리 완료 상태를 서버에 저장하지 못했어요 (이 기기에만 기록됨):', e.message);
  }
  ghostSelectedOffset = null;
  renderAll();
  if (localOnly) toast('서버 저장 권한이 없어 이 기기에만 기록했어요. 다른 운영진 화면에는 반영되지 않아요', 'info');
  return localOnly;
}

window.doReset = async function() {
  const cycle = toDateStr(getGhostCycleDate(0));
  const targets = members.filter(m => m.contacted);
  for (const m of targets) await updateDoc(doc(db,'members',m.id),{contacted:false});
  closeModal();
  await saveGhostDoneCycle(cycle);
  toast(`이번 정리(${formatDate(cycle)}) 완료! ${targets.length ? `연락 여부 ${targets.length}명 초기화` : '초기화할 연락 기록은 없었어요'}`);
};

window.markGhostCycleDone = async function() {
  const cycle = toDateStr(getGhostCycleDate(0));
  if (!confirm(`이번 정리(${formatDate(cycle)})를 이미 마치셨나요?\n완료로 표시하면 대시보드·회원 명단이 다음 정리 기준으로 바뀌어요. (회원 데이터는 바뀌지 않아요)`)) return;
  await saveGhostDoneCycle(cycle);
  toast(`이번 정리(${formatDate(cycle)})를 완료로 표시했어요`);
};

// 실수로 완료 표시했을 때 되돌리기 (연락 여부 초기화는 되돌리지 않음)
window.undoGhostCycleDone = async function() {
  const cycle = toDateStr(getGhostCycleDate(0));
  if (!confirm(`이번 정리(${formatDate(cycle)})의 완료 표시를 취소할까요?\n대시보드·회원 명단이 다시 이번 정리 기준으로 바뀌어요. (초기화한 연락 여부는 되돌아오지 않아요)`)) return;
  await saveGhostDoneCycle(null);
  toast('완료 표시를 취소했어요', 'info');
};

// ── 벙 참석자 선택기 동작 ───────────────────────────────────────────
function attendeeTagsHTML(mode, popId) {
  const ids = attendeeOrder[mode].filter(id => members.some(m => m.id === id));
  if (ids.length === 0) return '<span class="tag-empty">아직 선택한 참석자가 없어요</span>';
  return ids.map(id => {
    const m = members.find(x => x.id === id);
    return `<span class="attendee-tag${id === popId ? ' pop' : ''}" data-id="${m.id}">${esc(m.name)}<span class="tag-x" onclick="removeAttendee('${mode}','${m.id}')" title="빼기">×</span></span>`;
  }).join('') + `<span class="tag-empty" style="margin-left:2px">${ids.length}명</span>`;
}

function setAttendee(mode, id, on) {
  const cb = document.querySelector(`#${mode}-attendee-list .attend-check[value="${id}"]`);
  if (cb) cb.checked = on;
  const order = attendeeOrder[mode];
  const idx = order.indexOf(id);
  if (on && idx === -1) order.push(id);
  if (!on && idx !== -1) order.splice(idx, 1);
  const area = document.getElementById(`${mode}-tag-area`);
  if (area) area.innerHTML = attendeeTagsHTML(mode, on ? id : null);
  updateHostSelect(mode);
}

window.onAttendeeCheck = function(mode, cb) { setAttendee(mode, cb.value, cb.checked); };
window.removeAttendee = function(mode, id) { setAttendee(mode, id, false); };

window.handleAttendeeInput = function(e, mode) {
  if ((e.key === ',' || e.key === '，') && !e.isComposing) { e.preventDefault(); handleAttendeeAdd(mode); return; }
  onEnterKey(e, () => handleAttendeeAdd(mode));
};

// 입력 중인 이름(마지막 쉼표 뒤)으로 아래 회원 목록을 바로 걸러서 보여줌 (이름·별명, 대소문자 무시)
window.onAttendeeQuery = function(mode) {
  const input = document.getElementById(mode === 'edit' ? 'member-search-edit' : 'member-search');
  const key = normName((input?.value || '').split(/[,，]/).pop());
  document.querySelectorAll(`#${mode}-attendee-list .attendee-label`).forEach(l => {
    l.classList.toggle('is-hidden', !!key && !(l.dataset.search || '').includes(key));
  });
  const msg = document.getElementById(`${mode}-picker-msg`);
  if (msg) msg.textContent = '';
};

window.handleAttendeeAdd = function(mode) {
  const input = document.getElementById(mode === 'edit' ? 'member-search-edit' : 'member-search');
  if (!input) return;
  const tokens = input.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  if (!tokens.length) return;
  const keep = [], notes = [];
  tokens.forEach(t => {
    const r = resolveMemberInput(t);
    if (r.member) setAttendee(mode, r.member.id, true);
    else if (r.candidates) { keep.push(t); notes.push(`"${t}" → ${r.candidates.map(m => m.name).join(', ')} 중 누구인지 아래 목록에서 골라주세요`); }
    else { keep.push(t); notes.push(`"${t}"에 해당하는 회원이 없어요 (회원 명단에서 별명을 등록해두면 별명으로도 찾을 수 있어요)`); }
  });
  input.value = keep.join(', ');
  onAttendeeQuery(mode);
  const msg = document.getElementById(`${mode}-picker-msg`);
  if (msg) msg.textContent = notes.join(' · ');
  if (keep.length) { input.classList.remove('shake'); void input.offsetWidth; input.classList.add('shake'); }
  input.focus();
};

window.updateHostSelect = function(mode){
  const prefix = mode==='add' ? 'b' : 'eb';
  const hostSel = document.getElementById(`${prefix}-host`);
  if (!hostSel) return;
  const currentVal = hostSel.value;
  hostSel.innerHTML = '<option value="">선택 안 함</option>' + attendeeOrder[mode].map(id => {
    const m = members.find(x => x.id === id);
    return m ? `<option value="${m.id}" ${currentVal===m.id?'selected':''}>${esc(m.name)}</option>` : '';
  }).join('');
};

// 운영진 전용 버튼은 body.is-admin 여부로 CSS에서 한 번에 보이기/숨기기 처리
// (예전에는 화면이 다시 그려지면 일반 회원에게도 수정/삭제 버튼이 보였음)
function updateEditMode(){
  document.body.classList.toggle('is-admin', !!isAdmin);
}

// ── 팝업(모달) ──────────────────────────────────────────────────────
let _modalCloseTimer = null;
function openModal(html, size){
  const backdrop = document.getElementById('modal-backdrop');
  const content = document.getElementById('modal-content');
  clearTimeout(_modalCloseTimer);
  // 닫히는 중에 다시 여는 경우(팝업 내용 교체)도 "새로 연 것"으로 보고 뒤로가기 기록을 다시 쌓음
  const wasOpen = backdrop.classList.contains('open') && !backdrop.classList.contains('closing');
  backdrop.classList.remove('closing');
  content.innerHTML = html;
  content.classList.toggle('modal-lg', size === 'lg');
  backdrop.classList.add('open');
  if (!wasOpen) { content.scrollTop = 0; pushOverlayHistory(); }
  // 첫 입력칸(autofocus)에 커서. 휴대폰에서는 키보드가 갑자기 올라오지 않도록 마우스 환경에서만.
  const af = content.querySelector('[autofocus]');
  if (af && window.matchMedia('(hover:hover) and (pointer:fine)').matches) setTimeout(() => af.focus(), 30);
}
let _icUnsavedActive = false; // 이상형월드컵 제작/플레이 중 닫기 보호
window.closeModal = function(opts){
  if (_icUnsavedActive) {
    if (!confirm('작성/진행 중인 내용이 사라집니다. 정말 닫을까요?')) return false;
    _icUnsavedActive = false;
  }
  // 노래 토너먼트 투표창을 바깥 클릭·Esc로 닫아도 실시간 구독이 남아 창이 다시 뜨는 일이 없도록 정리
  if (activeTournamentUnsub) { activeTournamentUnsub(); activeTournamentUnsub = null; activeTournamentData = null; }
  const backdrop = document.getElementById('modal-backdrop');
  if (!backdrop.classList.contains('open') || backdrop.classList.contains('closing')) return true;
  backdrop.classList.add('closing');
  clearTimeout(_modalCloseTimer);
  _modalCloseTimer = setTimeout(() => backdrop.classList.remove('open', 'closing'), 160);
  // 버튼·Esc·바깥 클릭으로 닫았으면 팝업용 뒤로가기 기록도 정리 (뒤로가기로 닫은 경우는 이미 빠져 있음)
  if (!(opts && opts.fromHistory)) popOverlayHistory();
  return true;
};
// 텍스트 드래그 중 마우스가 배경으로 나가서 click이 발생해도 닫히지 않도록,
// mousedown이 배경 자체에서 "시작"된 경우에만 닫히도록 처리 (드래그 시작점이 모달 내부면 무시)
let modalMouseDownOnBackdrop = false;
document.getElementById('modal-backdrop').addEventListener('mousedown',function(e){modalMouseDownOnBackdrop = (e.target===this);});
document.getElementById('modal-backdrop').addEventListener('click',function(e){if(e.target===this && modalMouseDownOnBackdrop)closeModal();modalMouseDownOnBackdrop=false;});

// Esc로 팝업/사진 닫기, 사진 보기에서는 ← → 로 넘기기
document.addEventListener('keydown', e => {
  if (e.isComposing) return;
  // 시상식 모드: → / 스페이스 / 엔터 = 다음(발표), ← = 이전, Esc = 닫기
  if (document.getElementById('kk-ceremony')) {
    if ((e.key === ' ' || e.key === 'Enter') && e.target.closest?.('#kk-ceremony button')) return; // 버튼 자체 클릭과 중복 방지
    if (e.key === 'Escape') closeAwardsCeremony();
    else if (['ArrowRight', ' ', 'Enter', 'PageDown'].includes(e.key)) { e.preventDefault(); ceremonyNext(); }
    else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); ceremonyPrev(); }
    return;
  }
  const lightbox = document.getElementById('kiku-lightbox');
  if (lightbox) {
    if (e.key === 'Escape') closeLightbox();
    else if (e.key === 'ArrowLeft') stepLightbox(-1);
    else if (e.key === 'ArrowRight') stepLightbox(1);
    return;
  }
  if (e.key !== 'Escape') return;
  const backdrop = document.getElementById('modal-backdrop');
  if (backdrop.classList.contains('open') && !backdrop.classList.contains('closing')) closeModal();
});

window.toggleTheme = function(){
  const root=document.documentElement;
  const next=root.getAttribute('data-theme')==='dark'?'light':'dark';
  root.classList.add('theme-anim');
  root.setAttribute('data-theme',next);
  try { localStorage.setItem('kiku-theme',next); } catch(e) {}
  document.getElementById('theme-icon').className=next==='dark'?'ti ti-sun':'ti ti-moon';
  setTimeout(() => root.classList.remove('theme-anim'), 400);
};

function initTheme(){
  let saved = null;
  try { saved = localStorage.getItem('kiku-theme'); } catch(e) {}
  const prefersDark=window.matchMedia('(prefers-color-scheme:dark)').matches;
  const theme=saved||(prefersDark?'dark':'light');
  document.documentElement.setAttribute('data-theme',theme);
  const icon=document.getElementById('theme-icon');
  if(icon)icon.className=theme==='dark'?'ti ti-sun':'ti ti-moon';
}

// 저장·삭제 버튼 중복 클릭 방지 (처리 중에는 버튼에 로딩 표시)
['addNotice','editNotice','addPost','editPost','addComment','addMember','editMember','saveAliases','saveAliasManager',
 'addBung','editBung','deleteBung','deleteMember','saveSettlement','submitRollingMessage','addPlaylistSong',
 'requestProfileLink','saveMyProfile','saveRole','doReset','markGhostCycleDone','undoGhostCycleDone',
 'wikiSave','wikiStartThread','wikiAddComment','wikiRevert','wikiMove','wikiDelete','wikiSetAcl','wikiConflictOverwrite','wikiUploadImage'].forEach(guardAction);

// ── 홈 화면에 앱으로 설치 (PWA) ─────────────────────────────────────────
let _installPrompt = null;
function isStandalone() { return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
function updateInstallButton() {
  const b = document.getElementById('install-btn');
  if (b) b.style.display = isStandalone() ? 'none' : '';
}
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); _installPrompt = e; updateInstallButton(); });
window.addEventListener('appinstalled', () => { _installPrompt = null; updateInstallButton(); toast('홈 화면에 KIKU 앱을 설치했어요 🎤'); });
window.openInstallGuide = async function() {
  if (_installPrompt) {
    _installPrompt.prompt();
    try { await _installPrompt.userChoice; } catch (e) {}
    _installPrompt = null;
    return;
  }
  const ua = navigator.userAgent;
  const inApp = /KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line\//i.test(ua);
  const ios = /iPhone|iPad|iPod/i.test(ua);
  const steps = inApp
    ? `<b>카카오톡 등 앱 안의 브라우저에서는 설치가 안 돼요.</b><br>오른쪽 아래(또는 위) <b>⋮ / 공유</b> 버튼 → <b>"다른 브라우저로 열기"</b>(아이폰은 Safari, 안드로이드는 Chrome)로 연 다음 다시 이 버튼을 눌러주세요.`
    : ios
      ? `1. Safari 아래쪽 <b>공유 버튼(□↑)</b>을 눌러요<br>2. 목록에서 <b>"홈 화면에 추가"</b>를 골라요<br>3. 오른쪽 위 <b>추가</b>를 누르면 끝!<br><span style="color:var(--text3)">※ 아이폰은 Safari에서만 설치할 수 있어요</span>`
      : `1. 브라우저 오른쪽 위 <b>⋮ 메뉴</b>를 눌러요<br>2. <b>"앱 설치"</b> 또는 <b>"홈 화면에 추가"</b>를 골라요<br><span style="color:var(--text3)">※ 메뉴에 없으면 Chrome·삼성 인터넷에서 열어주세요</span>`;
  openModal(`<div class="modal-title">📲 홈 화면에 KIKU 앱 설치</div>
    <div style="font-size:13px;color:var(--text2);margin-bottom:12px">설치하면 주소창 없이 앱처럼 열리고, 아이콘을 눌러 바로 들어올 수 있어요.</div>
    <div style="font-size:14px;line-height:2;background:var(--bg2);border-radius:var(--radius);padding:12px 14px;margin-bottom:14px">${steps}</div>
    <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">닫기</button></div>`);
};
updateInstallButton();

// ── 벙을 내 캘린더에 추가 ────────────────────────────────────────────────
// 시간은 한국 시간 기준. 시간이 적혀 있으면 3시간짜리 일정, 없으면 하루 종일 일정.
function bungEventTimes(b) {
  const t = parseTimeText(b.time);
  const [y, mo, d] = b.date.split('-').map(Number);
  if (!t) return { allDay:true, start:new Date(Date.UTC(y, mo - 1, d)), end:new Date(Date.UTC(y, mo - 1, d + 1)) };
  const start = new Date(Date.UTC(y, mo - 1, d, t.h - 9, t.m)); // KST = UTC+9
  return { allDay:false, start, end:new Date(start.getTime() + 3 * 3600 * 1000) };
}
const icsDate = dt => dt.toISOString().slice(0, 10).replace(/-/g, '');
const icsUtc = dt => dt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
function bungEventDesc(b) {
  const host = b.hostId ? members.find(m => m.id === b.hostId) : null;
  return [`KIKU ${b.type || '벙'}`, host ? `벙주: ${host.name}` : '', b.topic ? `주제: ${b.topic}` : '', b.memo || ''].filter(Boolean).join('\n');
}
function googleCalendarUrl(b) {
  const ev = bungEventTimes(b);
  const dates = ev.allDay ? `${icsDate(ev.start)}/${icsDate(ev.end)}` : `${icsUtc(ev.start)}/${icsUtc(ev.end)}`;
  const q = new URLSearchParams({ action:'TEMPLATE', text:`🎤 ${b.name}`, dates, details:bungEventDesc(b), location:b.place || '', ctz:'Asia/Seoul' });
  return `https://calendar.google.com/calendar/render?${q}`;
}
function bungsToIcs(list) {
  const escTxt = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const now = icsUtc(new Date());
  const events = list.map(b => {
    const ev = bungEventTimes(b);
    return ['BEGIN:VEVENT', `UID:bung-${b.id}@kiku-manager`, `DTSTAMP:${now}`,
      ev.allDay ? `DTSTART;VALUE=DATE:${icsDate(ev.start)}` : `DTSTART:${icsUtc(ev.start)}`,
      ev.allDay ? `DTEND;VALUE=DATE:${icsDate(ev.end)}` : `DTEND:${icsUtc(ev.end)}`,
      `SUMMARY:${escTxt('🎤 ' + b.name)}`, b.place ? `LOCATION:${escTxt(b.place)}` : '', `DESCRIPTION:${escTxt(bungEventDesc(b))}`,
      'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', `DESCRIPTION:${escTxt(b.name)}`, 'END:VALARM', 'END:VEVENT'].filter(Boolean).join('\r\n');
  });
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//KIKU//Manager//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:KIKU 벙', ...events, 'END:VCALENDAR'].join('\r\n');
}
function downloadIcs(list, filename) {
  const blob = new Blob([bungsToIcs(list)], { type:'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename; a.style.display = 'none';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
window.openCalendarAdd = function(id) {
  const b = bungs.find(x => x.id === id);
  if (!b) return;
  const upcoming = bungs.filter(x => x.date >= todayStr()).sort((a, c) => a.date.localeCompare(c.date));
  const ev = bungEventTimes(b);
  openModal(`<div class="modal-title">📅 캘린더에 추가 · ${esc(b.name)}</div>
    <div style="font-size:13px;color:var(--text2);margin-bottom:14px">${formatDate(b.date)} ${ev.allDay ? '(하루 종일 — 시간이 적혀 있지 않아요)' : esc(b.time)}${b.place ? ` · ${esc(b.place)}` : ''} · 2시간 전 알림</div>
    <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
      <a class="btn btn-primary" style="justify-content:center" href="${esc(googleCalendarUrl(b))}" target="_blank" rel="noopener"><i class="ti ti-brand-google"></i> 구글 캘린더에 추가</a>
      <button class="btn" style="justify-content:center" onclick="downloadBungIcs('${b.id}')"><i class="ti ti-calendar-plus"></i> 아이폰·삼성 캘린더 등 (파일로 받기)</button>
      ${upcoming.length > 1 ? `<button class="btn" style="justify-content:center" onclick="downloadUpcomingIcs()"><i class="ti ti-calendar-event"></i> 다가오는 벙 ${upcoming.length}개 한 번에 받기</button>` : ''}
    </div>
    <div class="settle-hint" style="margin-bottom:12px">파일로 받으면 휴대폰이 "캘린더에 추가할까요?"라고 물어봐요. 카카오톡 안에서는 파일 받기가 안 될 수 있으니 브라우저로 열어주세요.</div>
    <div class="flex" style="justify-content:flex-end"><button class="btn" onclick="closeModal()">닫기</button></div>`);
};
window.downloadBungIcs = function(id) { const b = bungs.find(x => x.id === id); if (b) { downloadIcs([b], `KIKU_${b.date}.ics`); toast('캘린더 파일을 받았어요'); } };
window.downloadUpcomingIcs = function() {
  const list = bungs.filter(x => x.date >= todayStr()).sort((a, c) => a.date.localeCompare(c.date));
  if (list.length) { downloadIcs(list, 'KIKU_다가오는_벙.ics'); toast(`벙 ${list.length}개를 캘린더 파일로 받았어요`); }
};
