/* 우리 사무실 — 모바일 대시보드
 * 개인정보는 data.enc.json 안에만 있고, 비밀번호로 복호화한 뒤에만 그려집니다.
 * (소스에는 이름·이메일·일정 등 어떤 개인정보도 들어 있지 않습니다.)
 */
'use strict';

const KST = 'Asia/Seoul';
const DATA_FILE = 'data.enc.json';
const DONE_KEY = 'office_done_v1';

const state = {
  data: null,
  pin: null,          // 메모리에만 보관(새로고침하면 다시 입력)
  tab: 'office',
  mailFilter: 'all',
  lastFetch: 0,
  done: new Set(JSON.parse(localStorage.getItem(DONE_KEY) || '[]')),
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* ── 날짜 도우미 (모두 한국 시간 기준) ───────────────────── */
const ymdFmt = new Intl.DateTimeFormat('en-CA', { timeZone: KST, year: 'numeric', month: '2-digit', day: '2-digit' });
const hhmmFmt = new Intl.DateTimeFormat('ko-KR', { timeZone: KST, hour: 'numeric', minute: '2-digit', hour12: false });
const wdFmt = new Intl.DateTimeFormat('ko-KR', { timeZone: KST, weekday: 'short' });
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

const ymd = (iso) => ymdFmt.format(new Date(iso));
const hhmm = (iso) => hhmmFmt.format(new Date(iso));

function todayYmd() { return ymd(new Date()); }
function addDaysYmd(baseYmd, n) {
  const [y, m, d] = baseYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}
function dayTitle(s) {
  const [y, m, d] = s.split('-').map(Number);
  const wd = WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}월 ${d}일 (${wd})`;
}
function daysUntil(s) {
  const a = Date.parse(todayYmd() + 'T00:00:00+09:00');
  const b = Date.parse(s + 'T00:00:00+09:00');
  return Math.round((b - a) / 86400000);
}
function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ── 복호화 (Web Crypto: PBKDF2-SHA256 100,000 → AES-256-GCM) ── */
function b64d(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function decryptData(blob, pin) {
  if (!window.crypto?.subtle) throw new Error('이 브라우저는 암호화를 지원하지 않아요.');
  if (blob.v !== 1 || blob.kdf !== 'PBKDF2-SHA256') throw new Error('데이터 형식을 알 수 없어요.');
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b64d(blob.salt), iterations: blob.iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(blob.iv) }, key, b64d(blob.ciphertext));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function fetchBlob() {
  const res = await fetch(`${DATA_FILE}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('데이터를 불러오지 못했어요 (' + res.status + ')');
  return res.json();
}

/* ── 잠금 화면 ─────────────────────────────────────────── */
const lockEl = $('#lock');
const appEl = $('#app');
const pinEl = $('#pin');
const msgEl = $('#lockMsg');
const unlockBtn = $('#unlockBtn');

async function tryUnlock(e) {
  e?.preventDefault();
  const pin = pinEl.value.trim();
  if (!pin) { setLockMsg('비밀번호를 넣어 주세요.'); return; }
  unlockBtn.disabled = true;
  unlockBtn.textContent = '여는 중…';
  setLockMsg('');
  try {
    const blob = await fetchBlob();
    const data = await decryptData(blob, pin);
    state.data = data;
    state.pin = pin;
    state.lastFetch = Date.now();
    enterApp(blob.created);
  } catch (err) {
    if (err?.name === 'OperationError' || err?.message?.includes('decrypt')) {
      setLockMsg('비밀번호가 맞지 않아요. 다시 확인해 주세요.');
    } else {
      setLockMsg(err?.message || '열지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    }
    pinEl.value = '';
    lockEl.querySelector('.lock__card').classList.add('shake');
    setTimeout(() => lockEl.querySelector('.lock__card').classList.remove('shake'), 700);
    pinEl.focus();
  } finally {
    unlockBtn.disabled = false;
    unlockBtn.textContent = '열기';
  }
}

function setLockMsg(text) { msgEl.textContent = text; }

function enterApp(createdIso) {
  lockEl.hidden = true;
  appEl.hidden = false;
  renderAll(createdIso);
  scheduleAutoRefresh();
}

function lockNow() {
  state.data = null;
  state.pin = null;
  // 화면과 메모리에 남은 개인정보를 지우고 잠금 화면으로 되돌린다
  appEl.hidden = true;
  lockEl.hidden = false;
  $('#main').innerHTML = '';
  pinEl.value = '';
  setLockMsg('');
  setTimeout(() => location.reload(), 40);
}

/* ── 새로고침 ──────────────────────────────────────────── */
let refreshTimer = null;
function scheduleAutoRefresh() {
  clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    if (document.visibilityState !== 'visible' || !state.pin) return;
    if (Date.now() - state.lastFetch < 120000) return;
    refresh(true);
  }, 5 * 60 * 1000);
}

async function refresh(silent = false) {
  if (!state.pin) return;
  const btn = $('#refreshBtn');
  if (!silent && btn) btn.textContent = '…';
  try {
    const blob = await fetchBlob();
    const data = await decryptData(blob, state.pin);
    state.data = data;
    state.lastFetch = Date.now();
    renderAll(blob.created);
    if (!silent) flash('방금 새로 고쳤어요');
  } catch (err) {
    if (!silent) flash('새로 고치지 못했어요');
    console.warn(err);
  } finally {
    if (btn) btn.textContent = '↻';
  }
}

function flash(text) {
  const el = $('#updatedAt');
  if (!el) return;
  const prev = el.dataset.keep || el.textContent;
  el.textContent = text;
  setTimeout(() => { el.textContent = prev; }, 1600);
}

/* ── 렌더 ─────────────────────────────────────────────── */
function renderAll(createdIso) {
  const d = state.data;
  if (!d) return;
  const stamp = createdIso ? new Date(createdIso) : new Date(d.generated_at);
  const label = new Intl.DateTimeFormat('ko-KR', {
    timeZone: KST, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(stamp);
  $('#updatedAt').textContent = `마지막 업데이트 ${label}`;
  $('#updatedAt').dataset.keep = $('#updatedAt').textContent;
  renderOffice();
  renderEvents();
  renderTodos();
  renderMails();
  renderRoutines();
  showTab(state.tab);
}

function counts() {
  const d = state.data;
  const today = todayYmd();
  const todayEvents = d.events.filter((e) => ymd(e.start) === today);
  const importantMails = d.mails.filter((m) => m.priority === 1).length;
  const openTodos = d.todos.filter((t) => !state.done.has(t.id));
  return { todayEvents, importantMails, openTodos, today };
}

function renderOffice() {
  const d = state.data;
  const { todayEvents, importantMails, openTodos, today } = counts();

  $('#greetHello').textContent = `안녕하세요, ${d.owner.name}님`;
  $('#greetDate').textContent = `${dayTitle(today)} · 오늘 하루도 힘내세요!`;

  $('#floorEventNum').textContent = todayEvents.length;
  $('#floorMailNum').textContent = importantMails;
  $('#floorTodoNum').textContent = openTodos.length;

  const rows = [];

  const next = todayEvents.find((e) => new Date(e.end) > new Date());
  rows.push({
    ico: '🛎️',
    who: '1층 접수처',
    say: todayEvents.length
      ? next
        ? `오늘 일정 <b>${todayEvents.length}건</b>. 다음은 <b>${hhmm(next.start)} ${esc(next.summary)}</b>예요.`
        : `오늘 일정 <b>${todayEvents.length}건</b> 모두 마쳤어요. 수고하셨어요!`
      : '오늘은 비어 있는 하루예요. 사무실이 조용하네요.',
  });

  const topMail = d.mails.find((m) => m.priority === 1);
  rows.push({
    ico: '✉️',
    who: '2층 메일책상',
    say: importantMails
      ? `중요한 메일 <b>${importantMails}건</b>을 정리해 뒀어요. ${topMail ? `'${esc(topMail.subject.slice(0, 28))}${topMail.subject.length > 28 ? '…' : ''}'부터 보세요.` : ''}`
      : '새로 챙길 메일은 없어요. 책상이 깨끗합니다.',
  });

  const nearest = [...openTodos].sort((a, b) => a.due.localeCompare(b.due))[0];
  let todoSay;
  if (!openTodos.length) todoSay = '할 일을 모두 끝냈어요! 3층이 아주 편안하네요.';
  else if (nearest) {
    const dl = daysUntil(ymd(nearest.due));
    const when = dl < 0 ? `마감이 <b>${Math.abs(dl)}일</b> 지났어요` : dl === 0 ? '<b>오늘</b> 마감이에요' : `마감까지 <b>${dl}일</b> 남았어요`;
    todoSay = `남은 할 일 <b>${openTodos.length}개</b>. 가장 급한 건 '${esc(nearest.title)}' — ${when}.`;
  } else todoSay = '';
  rows.push({ ico: '📚', who: '3층 공부방', say: todoSay });

  $('#officeChat').innerHTML = rows
    .map(
      (r) => `<li class="chat__row"><span class="chat__ico">${r.ico}</span>
        <span class="chat__body"><span class="chat__who">${r.who}</span>
        <span class="chat__say">${r.say}</span></span></li>`
    )
    .join('');
}

function renderEvents() {
  const d = state.data;
  const today = todayYmd();

  const periodOf = (dl) => (dl < 0 ? '지난 일정' : dl === 0 ? '오늘' : dl === 1 ? '내일' : dl <= 7 ? '이번 주' : '다음 주');
  const order = ['오늘', '내일', '이번 주', '다음 주'];
  const groups = new Map(order.map((p) => [p, new Map()]));

  for (const ev of d.events) {
    const key = ymd(ev.start);
    if (key < today) continue;
    const period = periodOf(daysUntil(key));
    const bucket = groups.get(period);
    if (!bucket) continue;
    if (!bucket.has(key)) bucket.set(key, []);
    bucket.get(key).push(ev);
  }

  let html = '';
  let total = 0;
  for (const period of order) {
    const days = groups.get(period);
    if (!days || !days.size) continue;
    const n = [...days.values()].reduce((a, b) => a + b.length, 0);
    total += n;
    html += `<div class="sectionhead"><span class="sectionhead__t">${period}</span>
      <span class="sectionhead__n">${n}건</span></div>`;
    for (const key of [...days.keys()].sort()) {
      const list = days.get(key).sort((a, b) => a.start.localeCompare(b.start));
      html += `<div class="dayline">${dayTitle(key)}</div>`;
      for (const ev of list) {
        const past = new Date(ev.end) < new Date();
        const now = new Date(ev.start) <= new Date() && new Date(ev.end) >= new Date();
        html += `<article class="card ev ${now ? 'ev--now' : ''} ${past ? 'ev--past' : ''}">
          <div class="ev__time">${ev.allDay ? '종일' : hhmm(ev.start)}</div>
          <div class="ev__body">
            <div class="ev__title">${esc(ev.summary)}${ev.fromMail ? '<span class="badge badge--mail">메일 일정</span>' : ''}${now ? '<span class="badge">진행 중</span>' : ''}</div>
            ${ev.location ? `<div class="ev__meta">📍 ${esc(ev.location)}</div>` : ''}
            ${!ev.allDay ? `<div class="ev__meta">${hhmm(ev.start)} ~ ${hhmm(ev.end)}</div>` : ''}
            ${ev.description ? `<div class="ev__desc">${esc(ev.description)}</div>` : ''}
          </div>
        </article>`;
      }
    }
  }
  $('#eventsList').innerHTML = total ? html : '<div class="empty">표시할 일정이 없어요.</div>';
}

function renderTodos() {
  const d = state.data;
  const todos = [...d.todos].sort((a, b) => a.due.localeCompare(b.due));
  const open = todos.filter((t) => !state.done.has(t.id)).length;
  $('#todoProgress').textContent = `${todos.length}개 중 ${todos.length - open}개 완료 · 남은 ${open}개`;

  let html = '';
  for (const t of todos) {
    const done = state.done.has(t.id);
    const dl = daysUntil(ymd(t.due));
    const dday = dl < 0 ? `D+${Math.abs(dl)}` : dl === 0 ? 'D-day' : `D-${dl}`;
    const hot = dl <= 1;
    html += `<article class="card todo ${done ? 'todo--done' : ''}" data-id="${esc(t.id)}">
      <button class="todo__box ${done ? 'todo__box--on' : ''}" type="button" role="checkbox"
        aria-checked="${done}" aria-label="${esc(t.title)} 완료 표시">${done ? '✓' : ''}</button>
      <div class="todo__body">
        <div class="todo__title">${esc(t.title)}</div>
        <div class="todo__meta">
          <span class="dday ${hot && !done ? 'dday--hot' : ''}">${dday}</span>
          <span>${esc(t.category || '')}</span>
          <span>${dayTitle(ymd(t.due))} ${hhmm(t.due) !== '24:00' ? hhmm(t.due) : ''}</span>
        </div>
        ${t.note ? `<div class="todo__note">${esc(t.note)}</div>` : ''}
      </div>
    </article>`;
  }
  $('#todosList').innerHTML = html || '<div class="empty">할 일이 없어요.</div>';
}

function renderRoutines() {
  const rs = state.data.routines || [];
  const head = $('#routinesHead');
  const list = $('#routinesList');
  const mini = $('#routMini');
  if (!rs.length) {
    head.hidden = true; list.hidden = true; mini.hidden = true;
    return;
  }

  head.hidden = false;
  list.hidden = false;
  $('#routinesCount').textContent = `${rs.length}개 루틴`; 

  list.innerHTML = rs.map((r) => {
    const docBtn = r.link
      ? `<a class="rout__btn" href="${esc(r.link)}" target="_blank" rel="noopener">📄 ${esc(r.link_label || '문서 열기')}</a>` : '';
    const folderBtn = r.folder
      ? `<a class="rout__btn rout__btn--ghost" href="${esc(r.folder)}" target="_blank" rel="noopener">📁 폴더</a>` : '';
    return `<article class="card rout">
      <div class="rout__top"><span class="rout__ico">${esc(r.icon || '🔁')}</span>
        <span class="rout__title">${esc(r.title)}</span>
        ${r.progress ? `<span class="rout__prog">${esc(r.progress)}</span>` : ''}</div>
      <div class="rout__status">${esc(r.status)}</div>
      <div class="rout__next">⏰ 다음: <b>${esc(r.next || '')}</b></div>
      ${(docBtn || folderBtn) ? `<div class="rout__acts">${docBtn}${folderBtn}</div>` : ''}
    </article>`;
  }).join('');

  // ✅ 할 일 탭 위쪽: 같은 현황을 한 줄씩 간단히
  mini.hidden = false;
  $('#routMiniCnt').textContent = `${rs.length}개`;
  $('#routMiniList').innerHTML = rs.map((r) =>
    `<div class="routmini__row"><span class="routmini__ico">${esc(r.icon || '🔁')}</span>
      <span class="routmini__t">${esc(r.title)}</span>
      <span class="routmini__s">${esc(r.status)} · 다음 ${esc(r.next || '')}</span></div>`
  ).join('');
}

function renderMails() {
  const d = state.data;
  let list = [...d.mails].sort((a, b) => b.date.localeCompare(a.date));
  const f = state.mailFilter;
  if (f === 'naver' || f === 'gmail') list = list.filter((m) => m.account === f);
  if (f === 'important') list = list.filter((m) => m.priority === 1);

  $$('#mailFilters .chip').forEach((c) => c.classList.toggle('chip--on', c.dataset.filter === f));

  if (!list.length) { $('#mailsList').innerHTML = '<div class="empty">해당하는 메일이 없어요.</div>'; return; }

  $('#mailsList').innerHTML = list
    .map((m) => {
      const nm = m.account === 'naver' ? 'naver' : 'gmail';
      const dd = ymd(m.date);
      const dl = daysUntil(dd);
      const dateTxt = dl === 0 ? `오늘 ${hhmm(m.date)}` : dl === -1 ? `어제 ${hhmm(m.date)}` : `${dd.slice(5).replace('-', '/')} ${hhmm(m.date)}`;
      return `<article class="card">
        <div class="mail__top">
          <span class="mail__account mail__account--${nm}">${m.account === 'naver' ? '네이버' : 'Gmail'}</span>
          ${m.priority === 1 ? '<span class="mail__dot" title="중요"></span>' : ''}
          <span class="mail__date">${dateTxt}</span>
        </div>
        <div class="mail__sub">${esc(m.subject)}</div>
        <div class="mail__from">${esc(m.from)}</div>
        <div class="mail__sum">${esc(m.summary)}</div>
      </article>`;
    })
    .join('');
}

/* ── 탭 ───────────────────────────────────────────────── */
function showTab(name) {
  state.tab = name;
  $$('.tab').forEach((t) => { t.hidden = t.dataset.tab !== name; });
  $$('.nav__item').forEach((b) => b.classList.toggle('nav__item--on', b.dataset.tab === name));
  const titles = { office: '우리 사무실', events: '일정', todos: '할 일', mails: '메일' };
  $('#headerTitle').textContent = titles[name] || '우리 사무실';
  window.scrollTo(0, 0);
}

/* ── 이벤트 연결 ───────────────────────────────────────── */
$('#lockForm').addEventListener('submit', tryUnlock);
$('#lockBtn').addEventListener('click', lockNow);
$('#refreshBtn').addEventListener('click', () => refresh(false));

$$('.nav__item').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
$$('[data-jump]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.jump)));

$('#todosList').addEventListener('click', (e) => {
  const box = e.target.closest('.todo__box');
  if (!box) return;
  const card = box.closest('.todo');
  const id = card.dataset.id;
  if (state.done.has(id)) state.done.delete(id); else state.done.add(id);
  localStorage.setItem(DONE_KEY, JSON.stringify([...state.done]));
  renderTodos();
  renderOffice();
});

$('#clearDone').addEventListener('click', () => {
  const list = $('#todosList');
  list.classList.toggle('hide-done');
  const hidden = list.classList.contains('hide-done');
  $('#clearDone').textContent = hidden ? '완료 보기' : '완료 숨기기';
});

$('#mailFilters').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  state.mailFilter = chip.dataset.filter;
  renderMails();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.pin && Date.now() - state.lastFetch > 120000) refresh(true);
});

/* 홈 화면 설치 안내 */
const installTip = $('#installTip');
const installBtn = $('#installBtn');
let deferredPrompt = null;

if (installTip) {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const dismissed = localStorage.getItem('office_install_dismissed') === '1';
  if (!standalone && !dismissed) installTip.hidden = false;
  $('#installClose')?.addEventListener('click', () => {
    installTip.hidden = true;
    localStorage.setItem('office_install_dismissed', '1');
  });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    installBtn.hidden = false;
    $('#installDesc').innerHTML = '아래 버튼을 누르면 홈 화면에 바로 추가돼요.';
  });
  installBtn?.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    installTip.hidden = true;
  });
}

/* 서비스 워커 등록 (홈 화면 앱 + 오프라인) */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((reg) => reg.update())
      .catch(() => {});
  });
}

pinEl?.focus();
