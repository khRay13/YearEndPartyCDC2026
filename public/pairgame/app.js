'use strict';
// 翻牌對對碰 — three rounds of a memory game; everybody plays their own copy of the same layout at the same time.
// Cards turn over on this phone at once, without waiting for the network; every two cards go to the server
// (WebSocket /ws/pairgame), which checks them and keeps the clock and the scores.
const $ = id => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
function el(tag, className, ...children) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    e.append(...children);
    return e;
}

let messageTimer = null;
function showMessage(text) {
    $('message').textContent = text;
    $('message').classList.add('show');
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => $('message').classList.remove('show'), 3000);
}

// ---- connection ------------------------------------------------------------------------------------------------
let ws = null;
let state = null; // the latest room state (null: not in a room)
let offset = 0;
let resync = true; // take the matched cards from the server instead of keeping our own (after a reconnect or a refusal)
const nowMs = () => Date.now() + offset; // the server's clock, as far as we can tell

function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(msg)); return true; }
    showMessage('連線中斷，請稍候再試');
    return false;
}

function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/pairgame`);
    ws.onopen = () => { $('conn').hidden = true; };
    ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'hello') offset = m.serverNow - Date.now();
        else if (m.t === 'state') onState(m.state);
        else if (m.t === 'move') stage.move(m);
        else if (m.t === 'error') {
            showMessage(m.message || '發生錯誤');
            if (m.ref === 'try' && state) { resync = true; render(state); }
        }
    };
    ws.onclose = () => { resync = true; stage.resync(); $('conn').hidden = false; setTimeout(connect, 1000); };
}
setInterval(() => { if (ws?.readyState === WebSocket.OPEN) ws.send('{"t":"ping"}'); }, 25000);

function onState(s) {
    if (!window.__firstState) { window.__firstState = true; setTimeout(() => document.dispatchEvent(new Event('app-ready')), 0); } // nav.js waits for this
    if (s) offset = s.serverNow - Date.now();
    state = s;
    $('entry').hidden = !!s;
    $('game').hidden = !s;
    if (s) return render(s);
    document.body.classList.remove('in-play', 'is-spectator');
    stopConfetti();
    boardKey = lastPhase = '';
    stage.reset();
}

// ---- controls --------------------------------------------------------------------------------------------------
try { $('name').value = localStorage.getItem('nick') || ''; } catch { /* storage blocked */ }
const store = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } };
const nickname = () => { const n = $('name').value.trim(); store('nick', n); return n; };
$('code').oninput = (e) => { e.target.value = e.target.value.replace(/\D/g, ''); };
$('create').onclick = () => send({ t: 'create', nickname: nickname() });
$('join').onclick = () => send({ t: 'join', roomId: $('code').value, nickname: nickname() });
$('watch').onclick = () => send({ t: 'join', roomId: $('code').value, nickname: nickname() || '觀眾', watch: true });
$('code').onkeydown = (e) => { if (e.key === 'Enter') $('join').click(); };
$('leave').onclick = () => send({ t: 'leave' });
$('addBot').onclick = () => send({ t: 'addBot' });
$('start').onclick = $('restart').onclick = () => send({ t: 'start' });
$('copyCode').onclick = async () => {
    try { await navigator.clipboard.writeText(state.roomId); showMessage('房號已複製'); } catch { showMessage(`無法自動複製，房號是 ${state.roomId}`); }
};

// ---- sound -----------------------------------------------------------------------------------------------------
// The effects are made on the spot with the Web Audio API (nothing to download, no delay). The music plays from this
// page's first touch until it is left and never stops in between. It sits well below the effects, and dips for a moment
// under the ones that matter.
const SFX_VOLUME = 2;
const BGM_VOLUME = .14;
const DUCK = .35; // the share of its volume the music keeps during a dip
const BGM_LOOP = { start: .2, end: 139.95 }; // seconds: without the silence and the fading tail at the ends of the file
let soundOn = true;
try { soundOn = localStorage.getItem('pairgame-sound') !== 'off'; } catch { /* storage blocked */ }
let audio = null;
let master = null; // everything: the 🔊 button
let sfx = null;
let bgm = null;
let bgmBuffer = null;
let bgmSource = null;

function unlockAudio() { // browsers allow sound only after a touch
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audio) {
        audio = new AC();
        const limiter = audio.createDynamicsCompressor(); // several notes at once must not crackle
        limiter.threshold.value = -6;
        limiter.ratio.value = 12;
        limiter.attack.value = .002;
        limiter.release.value = .1;
        const gain = (v, to) => { const g = audio.createGain(); g.gain.value = v; g.connect(to); return g; };
        master = gain(soundOn ? 1 : 0, audio.destination);
        limiter.connect(master);
        sfx = gain(SFX_VOLUME, limiter);
        bgm = gain(BGM_VOLUME, master);
        fetch('/pairgame/sound/bgm.mp3').then(r => r.arrayBuffer()).then(d => audio.decodeAudioData(d)).then(b => { bgmBuffer = b; startMusic(); }).catch(() => {});
    }
    if (audio.state !== 'running' && !document.hidden) audio.resume().then(startMusic, () => {});
}
function startMusic() {
    if (bgmSource || !bgmBuffer || audio.state !== 'running') return;
    bgmSource = audio.createBufferSource();
    bgmSource.buffer = bgmBuffer;
    bgmSource.loop = true;
    bgmSource.loopStart = BGM_LOOP.start;
    bgmSource.loopEnd = Math.min(BGM_LOOP.end, bgmBuffer.duration);
    bgmSource.connect(bgm);
    bgmSource.start(0, BGM_LOOP.start);
}
for (const type of ['pointerdown', 'touchend', 'click', 'keydown']) document.addEventListener(type, unlockAudio, true);
// another app or tab in front: no music from a phone in a pocket
document.addEventListener('visibilitychange', () => { if (audio) (document.hidden ? audio.suspend() : audio.resume()).catch(() => {}); });

function duck(seconds) {
    if (audio?.state !== 'running') return;
    const t = audio.currentTime;
    bgm.gain.cancelScheduledValues(t);
    bgm.gain.setTargetAtTime(BGM_VOLUME * DUCK, t, .03);
    bgm.gain.setTargetAtTime(BGM_VOLUME, t + seconds, .15);
}

function tone(freq, { at = 0, len = .18, vol = .2, type = 'sine', to = freq } = {}) {
    if (audio?.state !== 'running') return;
    const t = audio.currentTime + at;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + len);
    gain.gain.setValueAtTime(.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + .008);
    gain.gain.exponentialRampToValueAtTime(.0001, t + len);
    osc.connect(gain).connect(sfx);
    osc.start(t);
    osc.stop(t + len + .02);
}
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21]; // each pair in a row sounds one step higher
const note = n => 523.25 * 2 ** (n / 12);
const sounds = {
    flip: () => tone(520, { len: .08, vol: .24, type: 'triangle', to: 950 }),
    miss: () => { duck(.4); tone(260, { at: .2, len: .24, vol: .26, type: 'triangle', to: 150 }); }, // (low notes sound softer, small speakers more so)
    match(combo) {
        duck(.6);
        const root = SCALE[Math.min(combo, SCALE.length) - 1];
        const chord = combo >= 3 ? [0, 4, 7, 12] : [0, 7];
        chord.forEach((n, i) => tone(note(root + n), { at: .12 + i * .07, len: .32, vol: .2 }));
        if (combo >= 2) tone(note(root + 24), { at: .12 + chord.length * .07, len: .45, vol: .07, type: 'triangle' });
    },
    tick: () => tone(1250, { len: .05, vol: .16, type: 'triangle' }),
    clear: () => { duck(1); [0, 4, 7, 12, 16].forEach((n, i) => tone(note(n), { at: .35 + i * .09, len: .4, vol: .2, type: 'triangle' })); },
    go: () => tone(note(12), { len: .35, vol: .2, type: 'triangle' }),
    win: () => { duck(1.5); [0, 0, 0, 5, 9, 7, 9, 12].forEach((n, i) => tone(note(n), { at: i * .13, len: .4, vol: .18, type: 'triangle' })); },
};
function renderSoundButtons() {
    for (const b of document.querySelectorAll('.sound-toggle')) {
        b.textContent = soundOn ? '🔊' : '🔇';
        b.setAttribute('aria-label', soundOn ? '關閉聲音' : '開啟聲音');
    }
}
for (const b of document.querySelectorAll('.sound-toggle')) b.onclick = () => {
    soundOn = !soundOn;
    store('pairgame-sound', soundOn ? 'on' : 'off');
    if (master) master.gain.setTargetAtTime(soundOn ? 1 : 0, audio.currentTime, .02);
    renderSoundButtons();
};
renderSoundButtons();

// ---- the board -------------------------------------------------------------------------------------------------
const MISS_MS = 1000; // how long two different cards stay open (turning another card closes them sooner)
let boardKey = ''; // which game and round the cards on the table belong to
let cards = [];
let matched = new Set();
let open = []; // the first card of a pair
let missed = []; // two different cards about to close
let missTimer = null;
let combo = 0;

const canPlay = () => state?.status === 'PLAYING' && state.phase === 'PLAY' && !state.spectator && !!state.board;

function buildBoard(s) {
    const key = `${s.gameNo}:${s.round}`;
    if (key === boardKey) return;
    boardKey = key;
    clearTimeout(missTimer);
    matched = new Set();
    open = [];
    missed = [];
    combo = 0;
    resync = true;
    $('status').textContent = '';
    $('board').classList.remove('is-hot');
    cards = s.spectator ? [] : Array.from({ length: s.pairs * 2 }, (_, i) => {
        const b = el('button', 'card', el('span', 'sheet', el('span', 'side back'), el('span', 'side face')));
        b.type = 'button';
        b.addEventListener('pointerdown', (e) => { if (e.button === 0) turn(i); }); // at the touch, not at the release
        b.addEventListener('click', (e) => { if (e.detail === 0) turn(i); }); // the keyboard
        return b;
    });
    $('board').replaceChildren(...cards);
    $('board').className = `board fit-${s.roundTheme.fit}`;
    for (const f of s.faces) new Image().src = f.src; // in the phone's hands before the cards turn
    layout();
}

/** The biggest square cards that fit, in whichever number of columns fills the grid. */
function layout() {
    const n = cards.length;
    if (!n) return;
    const { clientWidth: w, clientHeight: h } = $('table');
    let best = { cell: 0, cols: 4 };
    const gap = Math.min(w, h) < 420 ? 8 : 12;
    for (const cols of [2, 3, 4, 5, 6, 8, 10]) {
        if (n % cols) continue;
        const rows = n / cols;
        const cell = Math.floor(Math.min((w - 8 - gap * (cols - 1)) / cols, (h - 12 - gap * (rows - 1)) / rows, 170));
        if (cell > best.cell) best = { cell, cols };
    }
    const style = $('board').style;
    style.setProperty('--cell', `${best.cell}px`);
    style.setProperty('--gap', `${gap}px`);
    style.gridTemplateColumns = `repeat(${best.cols}, var(--cell))`;
}
new ResizeObserver(layout).observe($('table'));

function paint() {
    const s = state;
    cards.forEach((card, i) => {
        const face = s.board ? s.faces[s.board[i]] : null;
        const side = card.querySelector('.face');
        if (face && !side.firstChild) {
            const img = el('img');
            img.src = face.src;
            img.alt = '';
            img.draggable = false;
            side.append(img);
        }
        const up = !!face && (s.phase === 'PREVIEW' || matched.has(i) || open.includes(i) || missed.includes(i));
        card.classList.toggle('is-open', up);
        card.classList.toggle('is-matched', matched.has(i));
        card.setAttribute('aria-label', `第 ${i + 1} 張${up ? `：${face.label}` : ''}`);
    });
}

function closeMissed() {
    clearTimeout(missTimer);
    for (const i of missed) cards[i]?.classList.remove('is-miss');
    missed = [];
}

function turn(i) {
    if (!canPlay() || matched.has(i) || open.includes(i) || nowMs() >= state.phaseEndsAt) return;
    if (missed.length) {
        const again = missed.includes(i);
        closeMissed();
        if (again) return paint(); // touching an open card just closes the two
    }
    const first = open[0];
    if (first !== undefined && !send({ t: 'try', a: first, b: i, game: state.gameNo, round: state.round })) return;
    sounds.flip();
    if (first === undefined) { open = [i]; return paint(); }
    open = [];
    const { board, faces } = state;
    if (board[first] === board[i]) {
        matched.add(first).add(i);
        combo += 1;
        celebrate([first, i], faces[board[i]].label);
    } else {
        combo = 0;
        missed = [first, i];
        for (const k of missed) cards[k].classList.add('is-miss');
        $('board').classList.remove('is-hot');
        $('status').textContent = '不一樣，再想想';
        sounds.miss();
        missTimer = setTimeout(() => { closeMissed(); paint(); }, MISS_MS);
    }
    paint();
    if (matched.size === board.length) { sounds.clear(); renderCover(state); }
}

// ---- pair and combo effects --------------------------------------------------------------------------------------
function celebrate(pair, label) {
    const points = Math.min(10 + (combo - 1) * 5, 30); // the same sum as on the server, which keeps the real score
    $('status').textContent = `配對成功：${label}　+${points}`;
    sounds.match(combo);
    const heat = Math.min(combo - 1, 5);
    for (const i of pair) {
        cards[i].classList.add('is-hit');
        setTimeout((c) => c.classList.remove('is-hit'), 600, cards[i]);
        sparks(cards[i], 6 + heat * 4, heat);
    }
    if (combo < 2) return;
    const c = $('combo');
    c.style.setProperty('--heat', heat);
    c.replaceChildren(el('b', '', `${combo} 連擊`), el('span', '', `+${points}`));
    c.classList.remove('pop');
    void c.offsetWidth; // restart the animation
    c.classList.add('pop');
    $('board').style.setProperty('--heat', heat);
    $('board').classList.toggle('is-hot', combo >= 3);
}

function sparks(card, count, heat) {
    if (reduceMotion.matches) return;
    const table = $('table').getBoundingClientRect();
    const r = card.getBoundingClientRect();
    for (let n = 0; n < count; n++) {
        const s = el('i', 'spark');
        s.style.left = `${r.left - table.left + r.width / 2 - 4}px`;
        s.style.top = `${r.top - table.top + r.height / 2 - 4}px`;
        s.style.background = ['#e8542f', '#1d7672', '#f0a024'][n % 3];
        $('table').append(s);
        const a = Math.random() * Math.PI * 2;
        const d = r.width * (.6 + Math.random() * (.5 + heat * .15));
        s.animate(
            [{ transform: 'none', opacity: 1 }, { transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d}px) rotate(260deg) scale(.3)`, opacity: 0 }],
            { duration: 500 + Math.random() * 300, delay: 120, easing: 'cubic-bezier(.1, .7, .3, 1)', fill: 'backwards' },
        ).onfinish = () => s.remove();
    }
}

// ---- rankings ----------------------------------------------------------------------------------------------------
/** Players, best first, each with a rank (the same score, the same rank). */
function ranked(s) {
    const list = s.players.filter(p => !p.spectator).sort((a, b) => b.score - a.score);
    return list.map(p => ({ ...p, rank: list.findIndex(q => q.score === p.score) + 1 }));
}
const nameOf = (p, s) => p.nickname + (p.uid === s.me ? '（你）' : '') + (p.connected ? '' : '（離線）');

function bar(share) {
    const fill = el('i');
    fill.style.transform = `scaleX(${share})`;
    return el('span', 'bar', fill);
}

/** The strip above the board: the top four and, if not among them, this player. */
function renderRace(s) {
    const all = ranked(s);
    let show = all.slice(0, 5);
    const me = all.find(p => p.uid === s.me);
    if (me && !show.includes(me)) show = [...all.slice(0, 4), me];
    $('race').replaceChildren(...show.map(p => el('div', `racer${p.uid === s.me ? ' is-me' : ''}`, el('span', '', `${p.rank}. ${p.nickname}`), el('b', '', `${p.score} 分`), bar(p.pairs / s.pairs))));
}

function rankRows(s, detail, live = false) {
    return el('div', `ranks${live ? ' live' : ''}`, ...ranked(s).map(p => {
        const who = el('span', 'who', nameOf(p, s), el('small', '', detail(p)));
        if (live) who.append(bar(p.pairs / s.pairs));
        return el('div', `rank${p.uid === s.me ? ' is-me' : ''}`, el('b', '', String(p.rank)), who, el('span', 'pts', String(p.score)));
    }));
}
const roundDetail = p => `本回合 +${p.roundScore}` + (p.place ? `，第 ${p.place} 個完成，時間加分 ${p.timeBonus}` : `，配到 ${p.pairs} 對`);

// ---- what covers the board -----------------------------------------------------------------------------------------
function renderCover(s) {
    const cover = $('cover');
    const me = s.players.find(p => p.uid === s.me);
    let content = null;
    let clear = false;
    if (s.phase === 'READY') content = [el('p', '', `第 ${s.round} 回合，共 ${s.totalRounds} 回合`), el('h3', '', s.roundTheme.name), el('p', '', `${s.pairs} 對牌，先偷看 ${s.previewMs / 1000} 秒`), countdown('開始倒數')];
    else if (s.phase === 'BREAK' && stage.on(s)) content = [el('h3', '', `第 ${s.round} 回合結束`), countdown('下一回合倒數'), el('div', 'two', stage.recap(s.recap), rankRows(s, roundDetail))];
    else if (s.phase === 'BREAK') content = [el('h3', '', `第 ${s.round} 回合結束`), countdown('下一回合倒數'), rankRows(s, roundDetail)];
    else if (stage.on(s)) content = s.phase === 'PREVIEW' ? [el('h3', '', '玩家正在偷看！'), stage.gallery(s)] : null;
    else if (s.spectator) content = s.phase === 'PREVIEW' ? [el('h3', '', '偷看中'), el('p', '', '玩家正在記牌')] : [rankRows(s, p => p.place ? `第 ${p.place} 個完成` : `${p.pairs} / ${s.pairs} 對`, true)];
    else if (s.phase === 'PLAY' && matched.size === s.pairs * 2) {
        clear = true;
        content = [el('h3', '', '全部配對！'), el('p', '', me?.place ? `第 ${me.place} 個完成，時間加分 +${me.timeBonus}` : '計分中…'), el('p', 'muted', '等其他人完成')];
    }
    cover.hidden = !content;
    cover.classList.toggle('is-clear', clear);
    cover.replaceChildren(...(content ?? []));
}

/** Seconds until the next thing starts; renderClock keeps the number going. */
function countdown(text) {
    const p = el('p', 'countdown', text, el('b', ''), ' 秒');
    p.setAttribute('role', 'timer');
    p.setAttribute('aria-live', 'off');
    return p;
}

function renderClock() {
    const s = state;
    if (s?.status !== 'PLAYING') return;
    const left = Math.max(0, s.phaseEndsAt - nowMs());
    const playing = s.phase === 'PLAY';
    stage.clock(s, playing, left);
    $('secs').textContent = playing ? String(Math.ceil(left / 1000)) : s.phase === 'PREVIEW' ? '記住！' : '';
    $('secs').classList.toggle('is-low', playing && left < 10_000);
    const count = document.querySelector('.countdown b');
    if (count) count.textContent = String(Math.max(1, Math.ceil(left / 1000)));
    $('timefill').style.transform = `scaleX(${playing ? Math.min(1, left / s.limitMs) : 1})`;
}
setInterval(renderClock, 100);

// ---- waiting room ------------------------------------------------------------------------------------------------
function renderThemes(s, host) {
    for (const box of document.querySelectorAll('.themes')) {
        const title = el('div', 'themes-title', host ? '選擇題庫' : `題庫：${s.themes.find(t => t.id === s.themeId)?.name ?? ''}`);
        const list = el('div', 'theme-list', ...(host ? s.themes : []).map(t => {
            const b = el('button', '', t.name);
            b.type = 'button';
            b.setAttribute('aria-pressed', String(t.id === s.themeId));
            b.onclick = () => send({ t: 'setTheme', theme: t.id });
            return b;
        }));
        box.replaceChildren(title, list);
    }
}

function renderSeats(box, s, host) {
    const pill = (p) => {
        const e = el('span', `pill${p.connected ? '' : ' is-off'}`, nameOf(p, s) + (p.isHost ? ' 👑' : '') + (p.isBot ? ' 🤖' : ''));
        if (host && !p.isBot && !p.isHost) {
            const b = el('button', 'seat-toggle', p.spectator ? '改為參賽' : '設為觀戰');
            b.type = 'button';
            b.onclick = () => send({ t: 'setSpectator', uid: p.uid, on: !p.spectator });
            e.append(b);
        }
        return e;
    };
    const players = s.players.filter(p => !p.spectator);
    const watchers = s.players.filter(p => p.spectator);
    box.replaceChildren(el('div', 'seats-heading', `玩家 ${players.length} / ${s.maxPlayers}`), ...players.map(pill));
    if (watchers.length) box.append(el('div', 'seats-heading', `觀戰 ${watchers.length}（不佔玩家名額）`), ...watchers.map(pill));
}

// ---- rendering -----------------------------------------------------------------------------------------------------
let lastPhase = '';
function render(s) {
    const host = s.hostUid === s.me;
    const playing = s.status === 'PLAYING';
    const finished = s.status === 'FINISHED';
    document.body.classList.toggle('in-play', playing);
    document.body.classList.toggle('is-spectator', s.spectator);
    $('room').textContent = s.roomId;
    $('watchTag').hidden = !s.spectator;
    $('lobby').hidden = s.status !== 'LOBBY';
    $('play').hidden = !playing;
    $('final').hidden = !finished;

    const phase = `${s.gameNo}:${s.round}:${playing ? s.phase : s.status}`;
    const changed = phase !== lastPhase;
    const wasHere = lastPhase !== '';
    lastPhase = phase;

    if (!playing) {
        stage.reset();
        renderThemes(s, host);
        const count = s.players.filter(p => !p.spectator).length;
        if (finished) renderFinal(s, host, changed, wasHere);
        else {
            $('bigCode').hidden = !s.spectator;
            $('bigCodeNum').textContent = s.roomId;
            renderSeats($('lobbyPlayers'), s, host);
            $('addBot').hidden = $('start').hidden = !host;
            $('addBot').disabled = count >= s.maxPlayers;
            $('start').disabled = count < s.minPlayers;
            $('wait').textContent = !host ? '等待房主開始遊戲…' : count < s.minPlayers ? `至少需要 ${s.minPlayers} 位玩家才能開始（觀戰不算）` : '人到齊就可以開始';
        }
        return;
    }
    stopConfetti();
    buildBoard(s);
    if (resync) {
        matched = new Set(s.matched);
        open = [];
        closeMissed();
        combo = s.players.find(p => p.uid === s.me)?.combo ?? 0;
        resync = false;
    }
    if (s.phase !== 'PLAY') $('board').classList.remove('is-hot');
    if (changed && s.phase === 'PLAY') {
        sounds.go();
        if (!s.spectator) $('status').textContent = '找出兩張一樣的牌！';
    }
    $('roundName').textContent = `第 ${s.round} 回合 ${s.roundTheme.name}`;
    $('myScore').textContent = String(s.players.find(p => p.uid === s.me)?.score ?? 0);
    paint();
    renderRace(s);
    stage.render(s);
    renderCover(s);
    renderClock();
}

function renderFinal(s, host, changed, wasHere) {
    const list = ranked(s);
    const top = list.filter(p => p.rank === 1);
    $('champion').replaceChildren(el('i', '', '🏆'), el('span', '', top.length > 1 ? '並列冠軍' : '冠軍'), el('b', '', top.map(p => nameOf(p, s)).join('、')), el('span', '', `${top[0]?.score ?? 0} 分`));
    $('finalRanking').replaceChildren(rankRows(s, p => `最高 ${p.bestCombo} 連擊`));
    $('finalRecap').hidden = !stage.on(s) || !s.recap;
    if (!$('finalRecap').hidden) $('finalRecap').replaceChildren(stage.recap(s.recap, `第 ${s.recap.round} 回合`));
    $('finalHost').hidden = $('restart').hidden = !host;
    $('finalWait').hidden = host;
    if (host) renderSeats($('finalSeats'), s, host);
    if (!changed) return;
    scrollTo(0, 0);
    if (wasHere) { sounds.win(); startConfetti(); }
}

// ---- confetti at the end ---------------------------------------------------------------------------------------------
let confettiFrame = 0;
function startConfetti() {
    if (reduceMotion.matches) return;
    const canvas = $('confetti');
    const ctx = canvas.getContext('2d');
    canvas.hidden = false;
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    const colors = ['#f0a024', '#e8542f', '#1d7672', '#4fa59c', '#d8487a'];
    let pieces = Array.from({ length: 120 }, (_, i) => ({
        x: Math.random() * innerWidth, y: -Math.random() * innerHeight * 1.5, v: 2 + Math.random() * 2.5, a: Math.random() * 6, size: 6 + Math.random() * 6, color: colors[i % colors.length],
    }));
    cancelAnimationFrame(confettiFrame);
    let last = performance.now();
    const tick = (now) => {
        const step = Math.min(3, (now - last) / 16.7); // the same speed on 60 and 120 Hz screens
        last = now;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (const p of pieces) {
            p.y += p.v * step;
            p.a += .06 * step;
            p.x += Math.sin(p.a) * step;
            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.a);
            ctx.scale(1, Math.cos(p.a * 1.6));
            ctx.fillStyle = p.color;
            ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 1.4);
            ctx.restore();
        }
        pieces = pieces.filter(p => p.y < canvas.height + 20);
        if (pieces.length) confettiFrame = requestAnimationFrame(tick);
        else stopConfetti();
    };
    confettiFrame = requestAnimationFrame(tick);
}
function stopConfetti() {
    cancelAnimationFrame(confettiFrame);
    $('confetti').hidden = true;
}

// (stage.js, loaded next, opens the connection once both files are here)
