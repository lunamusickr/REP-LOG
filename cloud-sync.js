/* Firebase account sync for REP LOG (Firebase Web SDK compat). */
(function () {
  'use strict';

  const CONFIG = {
    apiKey: 'AIzaSyAsX5HF3HWjhnXMB5m9HLFr3fhmAhetYhw',
    authDomain: 'replog-3ff95.firebaseapp.com',
    projectId: 'replog-3ff95',
    storageBucket: 'replog-3ff95.firebasestorage.app',
    messagingSenderId: '25110249499',
    appId: '1:25110249499:web:d929bd7318b96d0c78f8be'
  };
  const KEYS = [
    'rep-log-v1', 'rep-inbody-v1', 'rep-diet-v1', 'rep-food-library-v1',
    'rep-catalog-v1', 'rep-custom-exercises-v1', 'rep-diet-drafts-v1'
  ];
  const READY_KEY = 'rep-firebase-ready-uid-v2';
  let auth, db, activeUid = null, syncing = false;
  const writeTimers = new Map();
  const originalSetItem = Storage.prototype.setItem;

  function addStyles() {
    const style = document.createElement('style');
    style.textContent = `
      #repAuthPanel{position:fixed;inset:0;z-index:99999;background:rgba(8,12,9,.88);display:grid;place-items:center;padding:20px}
      #repAuthPanel[hidden]{display:none}#repAuthPanel .rep-auth-card{width:min(430px,100%);padding:26px;background:#171e1a;border:1px solid #2a352e;border-radius:18px;color:#edf3ee;box-shadow:0 22px 80px #0009}
      #repAuthPanel h2{margin:0 0 8px;font-size:22px}#repAuthPanel p{color:#8d9b91;line-height:1.6;font-size:13px}
      #repAuthPanel label{display:block;margin:14px 0 6px;color:#aab5ac;font-size:12px}#repAuthPanel input{width:100%;height:44px;padding:0 12px;background:#101512;border:1px solid #2a352e;border-radius:10px;color:#edf3ee}
      #repAuthPanel .rep-auth-actions{display:flex;gap:9px;margin-top:16px;flex-wrap:wrap}#repAuthPanel button{min-height:40px;padding:9px 13px;background:#c7f36b;color:#18210e;border:0;border-radius:9px;font-weight:800}
      #repAuthPanel button.secondary{background:#1d2621;color:#edf3ee;border:1px solid #2a352e}#repAuthPanel button:disabled{opacity:.55}
      #repAuthPanel .rep-auth-msg{min-height:20px;color:#ed8375;font-size:12px;margin-top:12px}#repAccountBar{display:flex;align-items:center;gap:8px;justify-content:flex-end;margin-top:8px;font-size:11px;color:#8d9b91}
      #repAccountBar button{background:#1d2621;color:#edf3ee;border:1px solid #2a352e;border-radius:8px;padding:6px 9px;font:inherit;white-space:nowrap}
      @media(max-width:650px){#repAccountBar span{display:none}#repAccountBar{margin-top:0}}
      #repCloseAuth{float:right;background:transparent!important;color:#8d9b91!important;border:1px solid #2a352e!important;padding:5px 9px!important;min-height:30px!important}
      #repAuthPanel .rep-google{width:100%;background:#fff;color:#202124;border:1px solid #dadce0}
    `;
    document.head.appendChild(style);
  }

  function makePanel() {
    addStyles();
    const panel = document.createElement('div');
    panel.id = 'repAuthPanel';
    panel.innerHTML = `<section class="rep-auth-card" role="dialog" aria-modal="true" aria-labelledby="repAuthTitle">
      <button type="button" id="repCloseAuth" aria-label="닫기">닫기</button><h2 id="repAuthTitle">REP LOG 계정</h2><p id="repAuthIntro">로그인하면 기록이 Firebase 계정에 저장되어 다른 기기에서도 확인할 수 있어요.</p>
      <div id="repAuthFields"><label for="repAuthEmail">이메일</label><input id="repAuthEmail" type="email" autocomplete="username" placeholder="name@example.com"><label for="repAuthPassword">비밀번호</label><input id="repAuthPassword" type="password" autocomplete="current-password" placeholder="6자 이상"></div>
      <div class="rep-auth-actions" id="repAuthButtons"><button id="repSignIn">로그인</button><button class="secondary" id="repSignUp">이메일로 가입</button><button class="secondary" id="repResetPassword">비밀번호 재설정</button></div>
      <div class="rep-auth-actions"><button type="button" class="rep-google" id="repGoogleSignIn">Google로 계속</button></div>
      <div class="rep-auth-msg" id="repAuthMessage" role="status"></div>
    </section>`;
    document.body.appendChild(panel);
    panel.hidden = true;
    document.getElementById('repCloseAuth').onclick = () => { panel.hidden = true; };
    return panel;
  }

  function message(text, error) {
    const el = document.getElementById('repAuthMessage');
    if (el) { el.textContent = text || ''; el.style.color = error ? '#ed8375' : '#c7f36b'; }
  }

  function accountBar(user) {
    let bar = document.getElementById('repAccountBar');
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'repAccountBar';
      document.querySelector('.top-right')?.insertAdjacentElement('afterend', bar);
    }
    if (user) {
      bar.innerHTML = `<span>${escapeHtml(user.email || 'Google 계정')} · Firebase 저장</span><button type="button" id="repSignOut">로그아웃</button>`;
      document.getElementById('repSignOut').onclick = async () => { sessionStorage.removeItem(READY_KEY); await auth.signOut(); location.reload(); };
    } else {
      bar.innerHTML = '<span>기기에 저장 중</span><button type="button" id="repOpenLogin">로그인</button>';
      document.getElementById('repOpenLogin').onclick = () => { const panel = document.getElementById('repAuthPanel'); if (panel) panel.hidden = false; };
    }
  }

  function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function docRef(uid, key) { return db.collection('users').doc(uid).collection('appData').doc(key); }

  // The editor uses [weight, reps] tuples. Firestore needs a map between arrays.
  function workoutSets(key, value, transform) {
    if (key !== 'rep-log-v1' || !Array.isArray(value)) return value;
    return value.map(row => Array.isArray(row.sets)
      ? { ...row, sets: row.sets.map(transform) } : row);
  }

  function cloudRecord(key, value) {
    return {
      value: workoutSets(key, value, set => Array.isArray(set) ? { values: set } : set),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
  }

  function localRecord(key, value) {
    return JSON.stringify(workoutSets(key, value, set =>
      Array.isArray(set?.values) ? set.values : set));
  }

  function scheduleCloudWrite(key, value) {
    if (!activeUid || syncing || !KEYS.includes(key)) return;
    clearTimeout(writeTimers.get(key));
    const uid = activeUid;
    writeTimers.set(key, setTimeout(async () => {
      try {
        await docRef(uid, key).set(cloudRecord(key, JSON.parse(value)));
      } catch (error) {
        console.error('Firebase save failed:', error);
        showToast('기기에만 저장됐어요. 클라우드 저장 실패 (' + (error.code || '오류') + ')');
      }
    }, 500));
  }

  Storage.prototype.setItem = function (key, value) {
    originalSetItem.call(this, key, value);
    if (this === localStorage) scheduleCloudWrite(String(key), String(value));
  };

  function showToast(text) {
    const toast = document.querySelector('.toast');
    if (toast) { toast.textContent = text; toast.classList.add('show'); setTimeout(() => toast.classList.remove('show'), 3000); }
    else console.warn(text);
  }

  async function uploadLocal(uid, keys, empty = false) {
    const records = new Map();
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (!empty && raw === null) continue;
      const fallback = key === 'rep-catalog-v1' ? null : ['rep-log-v1','rep-inbody-v1','rep-food-library-v1'].includes(key) ? [] : {};
      records.set(key, empty ? fallback : JSON.parse(raw));
    }
    await db.runTransaction(async transaction => {
      const current = await Promise.all([...records.keys()].map(key => transaction.get(docRef(uid, key))));
      for (const doc of current) {
        const value = doc.data()?.value;
        if (doc.exists && !(doc.id === 'rep-log-v1' && Array.isArray(value) && !value.length)) {
          throw new Error('다른 기기에서 기록이 변경됐어요. 새로고침 후 다시 시도해주세요.');
        }
      }
      for (const [key, value] of records) transaction.set(docRef(uid, key), cloudRecord(key, value));
    });
    if (empty) for (const [key, value] of records) originalSetItem.call(localStorage, key, JSON.stringify(value));
  }

  async function setupAccount(user, panel) {
    activeUid = null;
    panel.querySelector('.rep-auth-card').innerHTML = '<h2>기록을 불러오는 중</h2><p>Firebase 계정의 운동·InBody·식단 기록을 확인하고 있어요.</p><div class="rep-auth-msg" id="repAuthMessage"></div>';
    try {
      const snapshots = await Promise.all(KEYS.map(key => docRef(user.uid, key).get({ source: 'server' })));
      if (auth.currentUser?.uid !== user.uid) return;
      const hasCloudData = snapshots.some(snapshot => snapshot.exists);
      const ready = sessionStorage.getItem(READY_KEY) === user.uid;
      if (!ready && hasCloudData) {
        syncing = true;
        const missing = KEYS.filter((key, i) => {
          const local = JSON.parse(localStorage.getItem(key) || 'null');
          if (!local || !Object.keys(local).length) return false;
          if (!snapshots[i].exists) return true;
          const remote = snapshots[i].data().value;
          return key === 'rep-log-v1' && Array.isArray(remote) && !remote.length;
        });
        if (missing.length) {
          if (!confirm((user.email || '현재 계정') + '에 없는 항목이 이 기기에 있어요. 기존 기록을 계정으로 가져올까요? 취소하면 기기 기록을 유지하고 로그아웃합니다.')) {
            await auth.signOut();
            location.reload();
            return;
          }
          await uploadLocal(user.uid, missing);
        }
        for (let i = 0; i < KEYS.length; i++) {
          if (missing.includes(KEYS[i])) continue;
          if (snapshots[i].exists && Object.prototype.hasOwnProperty.call(snapshots[i].data(), 'value')) {
            originalSetItem.call(localStorage, KEYS[i], localRecord(KEYS[i], snapshots[i].data().value));
          }
        }
        syncing = false;
        sessionStorage.setItem(READY_KEY, user.uid);
        location.reload();
        return;
      }
      if (!ready && !hasCloudData) {
        panel.hidden = false;
        const hasLocal = KEYS.some(key => localStorage.getItem(key) !== null);
        panel.querySelector('.rep-auth-card').innerHTML = `<h2>${hasLocal ? '기존 기록 가져오기' : '계정 준비 완료'}</h2><p>${hasLocal ? '이 브라우저에 저장된 운동·InBody·식단 기록을 이 계정에 한 번 옮길까요? 기존 기록은 브라우저에도 그대로 남습니다.' : '이 계정에 기록을 저장할 준비가 됐어요. 이제 기록을 입력하면 자동으로 저장됩니다.'}</p><div class="rep-auth-actions">${hasLocal ? '<button id="repImportLocal">기존 기록 가져오기</button><button class="secondary" id="repStartEmpty">빈 계정으로 시작</button>' : '<button id="repStartEmpty">시작하기</button>'}<button class="secondary" id="repCancelImport">로그아웃</button></div><div class="rep-auth-msg" id="repAuthMessage"></div>`;
        const finish = async (importLocal) => {
          try {
            syncing = true;
            if (!importLocal && hasLocal && !confirm('이 기기의 기존 기록을 지우고 빈 계정으로 시작할까요?')) {
              syncing = false;
              return;
            }
            await uploadLocal(user.uid, KEYS, !importLocal);
            syncing = false; sessionStorage.setItem(READY_KEY, user.uid); location.reload();
          } catch (error) { syncing = false; message(error.message || '기록을 가져오지 못했어요. 다시 시도해주세요.', true); console.error(error); }
        };
        document.getElementById('repImportLocal')?.addEventListener('click', () => finish(true));
        document.getElementById('repStartEmpty')?.addEventListener('click', () => finish(false));
        document.getElementById('repCancelImport').onclick = async () => { sessionStorage.removeItem(READY_KEY); await auth.signOut(); location.reload(); };
        return;
      }
      sessionStorage.setItem(READY_KEY, user.uid);
      activeUid = user.uid;
      accountBar(user);
      panel.hidden = true;
    } catch (error) {
      syncing = false;
      panel.querySelector('.rep-auth-card').innerHTML = '<button type="button" id="repCloseAuth" aria-label="닫기">닫기</button><h2>Firebase 연결에 실패했어요</h2><p>Firestore 데이터베이스를 만들었는지, 보안 규칙을 게시했는지 확인해주세요. 로그인하지 않아도 이 기기에 기록할 수 있습니다.</p><div class="rep-auth-msg" id="repAuthMessage"></div><div class="rep-auth-actions"><button id="repTryAgain">다시 시도</button><button class="secondary" id="repLogOutError">로그아웃</button></div>';
      document.getElementById('repCloseAuth').onclick = () => { panel.hidden = true; };
      message(error.code === 'permission-denied' ? '권한이 거부됐어요. 아래 안내의 Firestore 규칙을 확인해주세요.' : (error.message || '연결 오류'), true);
      document.getElementById('repTryAgain').onclick = () => setupAccount(user, panel);
      document.getElementById('repLogOutError').onclick = async () => { sessionStorage.removeItem(READY_KEY); await auth.signOut(); location.reload(); };
      console.error('Firebase initialization/sync failed:', error);
    }
  }

  function showAuthForm(panel) {
    panel.hidden = true;
    accountBar(null);
    document.getElementById('repCloseAuth').onclick = () => { panel.hidden = true; };
    document.getElementById('repGoogleSignIn').onclick = async () => {
      try {
        const provider = new firebase.auth.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        message('Google 계정으로 연결 중…');
        await auth.signInWithPopup(provider);
      } catch (error) {
        if (error.code === 'auth/popup-blocked' || error.code === 'auth/operation-not-supported-in-this-environment') {
          try { await auth.signInWithRedirect(new firebase.auth.GoogleAuthProvider()); return; }
          catch (redirectError) { error = redirectError; }
        }
        message(authError(error), true);
      }
    };
    document.getElementById('repSignIn').onclick = async () => {
      const email = document.getElementById('repAuthEmail').value.trim(), password = document.getElementById('repAuthPassword').value;
      if (!email || !password) return message('이메일과 비밀번호를 입력해주세요.', true);
      try { message('로그인 중…'); await auth.signInWithEmailAndPassword(email, password); }
      catch (error) { message(authError(error), true); }
    };
    document.getElementById('repSignUp').onclick = async () => {
      const email = document.getElementById('repAuthEmail').value.trim(), password = document.getElementById('repAuthPassword').value;
      if (!email || !password) return message('이메일과 비밀번호를 입력해주세요.', true);
      if (password.length < 6) return message('비밀번호는 6자 이상 입력해주세요.', true);
      try { message('계정을 만드는 중…'); await auth.createUserWithEmailAndPassword(email, password); }
      catch (error) { message(authError(error), true); }
    };
    document.getElementById('repResetPassword').onclick = async () => {
      const email = document.getElementById('repAuthEmail').value.trim();
      if (!email) return message('비밀번호 재설정 링크를 받을 이메일을 입력해주세요.', true);
      try { await auth.sendPasswordResetEmail(email); message('비밀번호 재설정 이메일을 보냈어요.'); }
      catch (error) { message(authError(error), true); }
    };
  }

  function authError(error) {
    const messages = {
      'auth/invalid-email':'이메일 주소를 확인해주세요.', 'auth/user-not-found':'등록된 계정이 없어요. 계정을 먼저 만들어주세요.',
      'auth/wrong-password':'비밀번호가 맞지 않아요.', 'auth/invalid-credential':'이메일 또는 비밀번호가 맞지 않아요.',
      'auth/email-already-in-use':'이미 가입된 이메일이에요. 로그인해주세요.', 'auth/weak-password':'비밀번호를 6자 이상 입력해주세요.',
      'auth/unauthorized-domain':'Firebase 인증 설정의 승인된 도메인에 lunamusickr.github.io 를 추가해주세요.',
      'auth/operation-not-allowed':'Firebase Authentication에서 이 로그인 방식을 사용 설정해주세요.',
      'auth/account-exists-with-different-credential':'이 이메일은 다른 로그인 방식으로 이미 가입되어 있어요. 기존 방식으로 로그인해주세요.',
      'auth/popup-closed-by-user':'Google 로그인 창이 닫혔어요. 다시 시도해주세요.'
    };
    return messages[error.code] || error.message || '로그인에 실패했어요.';
  }

  async function start() {
    const panel = makePanel();
    accountBar(null);
    try {
      const loadSdk = url => new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = url; s.onload = resolve; s.onerror = reject; document.head.appendChild(s); });
      await loadSdk('https://www.gstatic.com/firebasejs/13.5.1/firebase-app-compat.js');
      await loadSdk('https://www.gstatic.com/firebasejs/13.5.1/firebase-auth-compat.js');
      await loadSdk('https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore-compat.js');
      const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(CONFIG);
      auth = app.auth(); db = app.firestore();
      showAuthForm(panel);
      auth.getRedirectResult().catch(error => message(authError(error), true));
      auth.onAuthStateChanged(user => {
        if (user) setupAccount(user, panel);
        else {
          activeUid = null;
          sessionStorage.removeItem(READY_KEY);
          if (document.getElementById('repSignIn')) showAuthForm(panel);
          else location.reload();
        }
      });
    } catch (error) {
      panel.querySelector('.rep-auth-card').innerHTML = '<h2>Firebase SDK를 불러올 수 없어요</h2><p>인터넷 연결을 확인한 뒤 페이지를 새로고침해주세요.</p><div class="rep-auth-msg"></div>';
      console.error(error);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
