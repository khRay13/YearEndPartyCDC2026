'use strict';
// 火眼金睛心臟病 — a card every 1.2 seconds while everybody counts 1 → 13; slap when the count matches the card.
// The server (WebSocket /ws/halli) is the authority for the deck, the clock and the scores; this page only shows them.
const $ = id => document.getElementById(id);

// ---- small helpers ---------------------------------------------------------------------------------------------
let messageTimer = null;
function showMessage(message) { $('message').textContent = message; $('message').classList.add('show'); clearTimeout(messageTimer); messageTimer = setTimeout(() => $('message').classList.remove('show'), 3000); }
let offset = 0;
const nowMs = () => Date.now() + offset; // the server's clock, as far as we can tell

// ---- connection ------------------------------------------------------------------------------------------------
let ws = null;
let state = null; // the latest room state (null: not in a room)
let botBusy = false;
let cooldownTimer = null;

function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(msg)); return true; }
    showMessage('連線中斷，請稍候再試');
    return false;
}

function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws/halli`);
    ws.onopen = () => { $('conn').hidden = true; };
    ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'hello') offset = m.serverNow - Date.now();
        else if (m.t === 'state') onState(m.state, m.notice);
        else if (m.t === 'error') {
            botBusy = false;
            if (m.ref === 'slap' && m.code !== 'ALREADY_SLAPPED') slappedTurn = 0; // the server turned the slap away: the button comes back up
            showMessage(m.message || '發生錯誤');
            if (state) render(state);
        }
    };
    ws.onclose = () => {
        $('conn').hidden = false;
        setTimeout(connect, 1000);
    };
}
setInterval(() => send({ t: 'ping' }), 25000);

function onState(s, notice) {
    if (!window.__firstState) { window.__firstState = true; setTimeout(() => document.dispatchEvent(new Event('app-ready')), 0); } // nav.js waits for this
    if (notice) showMessage(notice);
    if (s && typeof s.serverNow === 'number') offset = s.serverNow - Date.now();
    botBusy = false;
    state = s;
    if (!s) return showEntry();
    render(s);
}

function showEntry() {
    document.body.classList.remove('in-game', 'in-play');
    $('entry').hidden = false;
    $('game').hidden = true;
}

// ---- controls --------------------------------------------------------------------------------------------------
$('name').value = localStorage.getItem('nick') || '';
$('code').oninput = (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); };
function nickname() { const n = $('name').value.trim(); localStorage.setItem('nick', n); return n; }
$('create').onclick = () => send({ t: 'create', nickname: nickname() });
$('join').onclick = () => send({ t: 'join', roomId: $('code').value.trim(), nickname: nickname() });
$('watch').onclick = () => send({ t: 'join', roomId: $('code').value.trim(), nickname: nickname() || '觀眾', watch: true });
$('copyCode').onclick = async () => {
    if (!state) return;
    try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(state.roomId);
        else {
            const input = document.createElement('textarea');
            input.value = state.roomId;
            document.body.append(input);
            input.select();
            if (!document.execCommand('copy')) throw new Error('複製失敗');
            input.remove();
        }
        showMessage('房號已複製');
    } catch { showMessage('無法複製房號，請使用安全連線。'); }
};
$('leave').onclick = () => send({ t: 'leave' });
$('addBot').onclick = () => { if (botBusy) return; if (send({ t: 'addBot' })) { botBusy = true; $('addBot').disabled = true; } };
$('start').onclick = () => send({ t: 'start' });
$('restart').onclick = () => send({ t: 'start' });
// The slap goes out the moment the finger touches the button (pointerdown, not click: click only fires on release),
// and the button looks pressed straight away instead of waiting for the server's answer. One slap per card counts,
// so the button stays down until the next card (or until the server turns the slap away).
let slappedTurn = 0;
function slap() {
    if (!state || state.spectator || state.status !== 'PLAYING' || !state.card || slappedTurn === state.turn || nowMs() < state.cooldownUntil) return;
    if (!send({ t: 'slap', turn: state.turn })) return;
    slappedTurn = state.turn;
    playSlap();
    buzz();
    const b = $('slap');
    b.classList.add('is-slapped');
    b.classList.remove('pop');
    void b.offsetWidth; // restart the animation
    b.classList.add('pop');
}
$('slap').addEventListener('pointerdown', (e) => { if (e.button === 0) slap(); });
$('slap').onclick = slap; // the keyboard (Enter / Space); a touch already slapped on pointerdown, so this does nothing then

// ---- sound ------------------------------------------------------------------------------------------------------
// Background music from the moment this page opens until it is left: entering a room, playing and 「再玩一次」 all happen
// on this same page, so the music never stops, and it loops forever. Every slap plays one hand clap. Both are played
// through the Web Audio API: the clap starts with no delay, the music loops without a gap (the silence at the ends of
// the file is skipped), and the volume works on iPhones too. Browsers only allow sound once the person has touched the
// page, so it starts at the first touch, click or key (if the browser allows it earlier, it starts at once).
// The 🔊 button mutes and unmutes everything; the choice is remembered on this device.
const SOUND_KEY = 'halli-sound';
const BGM_VOLUME = .2; // the music stays in the background
const CLAP_VOLUME = 1.6; // the clap stands out above it
const DUCK = .35; // and the music dips to this share of its volume for a moment while it plays
const BGM_LOOP = { start: .35, end: 88.33 }; // seconds: where the music really starts and ends in bgm.mp3
let soundOn = localStorage.getItem(SOUND_KEY) !== 'off';
let audio = null;
let master = null;
let bgmGain = null;
let clapBuf = null;
let bgmBuf = null;
let bgmSrc = null;

async function load(url) {
    const data = await (await fetch(url)).arrayBuffer();
    return audio.decodeAudioData(data);
}

function startAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audio) {
        audio = new AC();
        master = audio.createGain();
        master.gain.value = soundOn ? 1 : 0;
        master.connect(audio.destination);
        bgmGain = audio.createGain();
        bgmGain.gain.value = BGM_VOLUME;
        bgmGain.connect(master);
        load('/halli/sound/clap.wav').then(b => { clapBuf = b; }).catch(() => {});
        load('/halli/sound/bgm.mp3').then(b => { bgmBuf = b; startMusic(); }).catch(() => {});
    }
    if (audio.state !== 'running') audio.resume().then(startMusic, () => {});
    startMusic();
}

function startMusic() {
    if (bgmSrc || !bgmBuf || audio.state !== 'running') return;
    bgmSrc = audio.createBufferSource();
    bgmSrc.buffer = bgmBuf;
    bgmSrc.loop = true;
    bgmSrc.loopStart = BGM_LOOP.start;
    bgmSrc.loopEnd = Math.min(BGM_LOOP.end, bgmBuf.duration);
    bgmSrc.connect(bgmGain);
    bgmSrc.start(0, BGM_LOOP.start);
}

startAudio(); // (most browsers keep it waiting for the first touch)
for (const type of ['pointerdown', 'touchend', 'click', 'keydown']) document.addEventListener(type, startAudio, true);

function playSlap() {
    if (!clapBuf || audio.state !== 'running') return;
    const t = audio.currentTime;
    const src = audio.createBufferSource();
    src.buffer = clapBuf;
    const gain = audio.createGain();
    gain.gain.value = CLAP_VOLUME;
    src.connect(gain).connect(master);
    src.start(t);
    bgmGain.gain.cancelScheduledValues(t);
    bgmGain.gain.setTargetAtTime(BGM_VOLUME * DUCK, t, .01);
    bgmGain.gain.setTargetAtTime(BGM_VOLUME, t + .18, .08);
}

// A short buzz with every slap. Android phones have the Vibration API. iPhones do not, but on iOS 18 and later Safari
// gives a light haptic tap whenever a switch (<input type="checkbox" switch>) is flipped, so a hidden one is flipped.
// Older iPhones and computers simply do not buzz.
const hapticSwitch = (() => {
    if (navigator.vibrate) return null;
    const label = document.createElement('label');
    label.className = 'haptic';
    label.setAttribute('aria-hidden', 'true');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    label.append(input);
    document.body.append(label);
    return label;
})();
function buzz() {
    if (navigator.vibrate) navigator.vibrate(40);
    else hapticSwitch?.click();
}

function renderSoundButtons() {
    for (const b of document.querySelectorAll('.sound-toggle')) {
        b.textContent = soundOn ? '🔊' : '🔇';
        b.setAttribute('aria-label', soundOn ? '關閉聲音' : '開啟聲音');
        b.setAttribute('aria-pressed', String(!soundOn));
    }
}
for (const b of document.querySelectorAll('.sound-toggle')) b.addEventListener('click', () => {
    soundOn = !soundOn;
    localStorage.setItem(SOUND_KEY, soundOn ? 'on' : 'off');
    if (master) master.gain.setTargetAtTime(soundOn ? 1 : 0, audio.currentTime, .02);
    renderSoundButtons();
});
renderSoundButtons();

// ---- the card --------------------------------------------------------------------------------------------------
const faceCardNames = { A: 'ACE', J: 'JACK', Q: 'QUEEN', K: 'KING' };
function card(el, value) {
    const isJoker = value?.rank === 'JOKER';
    el.replaceChildren();
    el.classList.toggle('red', !!value && (value.suit === '♥' || value.suit === '♦'));
    el.classList.toggle('face-card', !!value && value.rank in faceCardNames);
    el.classList.toggle('joker-card', isJoker);
    el.removeAttribute('data-rank');

    if (!value) {
        el.textContent = '?';
        el.setAttribute('aria-label', '等待出牌');
        return;
    }

    el.dataset.rank = value.rank;
    el.setAttribute('aria-label', `${value.rank} ${value.suit}`);
    if (isJoker) {
        el.setAttribute('aria-label', '鬼牌');
        // a real joker's corners: the word stacked letter by letter, top left and (upside down) bottom right
        for (const position of ['top', 'bottom']) {
            const corner = document.createElement('span');
            corner.className = `joker-corner joker-corner-${position}`;
            corner.setAttribute('aria-hidden', 'true');
            for (const letter of 'JOKER') {
                const b = document.createElement('b');
                b.textContent = letter;
                corner.append(b);
            }
            el.append(corner);
        }
        const artwork = document.createElement('span');
        artwork.className = 'joker-art';
        artwork.setAttribute('aria-hidden', 'true');
        const symbol = document.createElement('span');
        symbol.className = 'joker-symbol';
        symbol.textContent = '🃏';
        const name = document.createElement('strong');
        name.textContent = 'JOKER';
        artwork.append(symbol, name);
        el.append(artwork);
        return;
    }
    if (!(value.rank in faceCardNames)) {
        el.textContent = `${value.rank} ${value.suit}`;
        return;
    }

    const makeCorner = position => {
        const corner = document.createElement('span');
        corner.className = `card-corner card-corner-${position}`;
        corner.setAttribute('aria-hidden', 'true');
        const rank = document.createElement('b');
        rank.textContent = value.rank;
        const suit = document.createElement('span');
        suit.textContent = value.suit;
        corner.append(rank, suit);
        return corner;
    };

    const artwork = document.createElement('span');
    artwork.className = 'face-art';
    artwork.setAttribute('aria-hidden', 'true');
    for (const position of ['nw', 'ne', 'sw', 'se']) {
        const motif = document.createElement('span');
        motif.className = `face-motif face-motif-${position}`;
        motif.textContent = value.suit;
        artwork.append(motif);
    }
    const medallion = document.createElement('span');
    medallion.className = 'face-medallion';
    const name = document.createElement('small');
    name.textContent = faceCardNames[value.rank];
    const rank = document.createElement('strong');
    rank.textContent = value.rank;
    const suit = document.createElement('span');
    suit.textContent = value.suit;
    medallion.append(name, rank, suit);
    artwork.append(medallion);

    el.append(makeCorner('top'), artwork, makeCorner('bottom'));
}

// ---- rendering -------------------------------------------------------------------------------------------------
function renderSlaps(s) {
    const container = $('slapResults');
    const slaps = Array.isArray(s.slaps) ? s.slaps : [];
    container.hidden = slaps.length === 0;
    container.replaceChildren();
    if (!slaps.length) return;
    const title = document.createElement('div');
    title.className = 'slap-title';
    title.textContent = '本張搶拍';
    container.append(title);
    for (const slap of slaps) {
        const row = document.createElement('div');
        row.className = 'slap-row';
        const name = document.createElement('span');
        name.textContent = slap.place + '. ' + slap.nickname + (slap.uid === s.me ? '（你）' : '');
        const score = document.createElement('b');
        score.textContent = slap.points ? '+' + slap.points + ' 分' : '未得分';
        row.append(name, score);
        container.append(row);
    }
}

function renderRanking(s) {
    document.body.classList.add('in-game');
    document.body.classList.toggle('in-play', s.status !== 'LOBBY');
    const ranking = $('ranking');
    const players = s.players.filter(p => !p.spectator).sort((a, b) => b.score - a.score); // spectators are not ranked
    const topScore = players[0]?.score;
    const hasLeader = players.length > 1 && topScore > players[players.length - 1].score;
    const finished = s.status === 'FINISHED';
    const list = document.createElement('div');
    list.className = 'ranking-list';
    let place = 0;
    let previousScore;

    const LEADERBOARD_SIZE = finished || s.spectator ? Infinity : 5; // the top five on a player's phone; everybody in the final result and on the big screen
    for (const [index, player] of players.entries()) {
        if (index >= LEADERBOARD_SIZE) break;
        if (index === 0 || player.score !== previousScore) place = index + 1;
        previousScore = player.score;
        const isChampion = finished && player.score === topScore;
        const isLeader = !finished && hasLeader && player.score === topScore;
        const row = document.createElement('div');
        row.className = `ranking-row${isLeader ? ' is-leader' : ''}${isChampion ? ' is-champion' : ''}`;
        if (finished) row.style.setProperty('--i', String(index)); // the rows come in one after another

        const placeBadge = document.createElement('span');
        placeBadge.className = 'ranking-place';
        placeBadge.textContent = isChampion ? '🏆' : String(place);

        const identity = document.createElement('span');
        identity.className = 'ranking-player';
        const name = document.createElement('b');
        name.className = 'ranking-name';
        name.textContent = `${player.nickname}${player.isBot ? ' 🤖' : ''}`;
        identity.append(name);
        if (player.uid === s.me) {
            const you = document.createElement('small');
            you.className = 'you-tag';
            you.textContent = '你';
            identity.append(you);
        }
        if (isLeader) {
            const leader = document.createElement('small');
            leader.className = 'leader-tag';
            leader.textContent = '♛ 領先';
            identity.append(leader);
        }

        const score = document.createElement('span');
        score.className = 'ranking-points';
        const points = document.createElement('b');
        points.textContent = String(player.score);
        const unit = document.createElement('small');
        unit.textContent = '分';
        score.append(points, unit);
        row.append(placeBadge, identity, score);
        list.append(row);
    }
    ranking.replaceChildren(list);
    $('rankTitle').textContent = finished ? '最終排名' : s.spectator ? '即時排名' : 'RANK 5';
    $('rankSub').textContent = finished ? 'FINAL RESULT' : s.spectator ? 'LIVE RANKING' : '排行榜前五名';
    renderChampion(s, players, finished);
}

function renderChampion(s, players, finished) {
    const el = $('champion');
    el.hidden = !finished || !players.length;
    if (el.hidden) return;
    const top = players[0].score;
    const champions = players.filter(p => p.score === top);
    const crown = document.createElement('div');
    crown.className = 'champion-crown';
    crown.textContent = '🏆';
    const label = document.createElement('div');
    label.className = 'champion-label';
    label.textContent = champions.length > 1 ? `並列冠軍 · CHAMPIONS` : '冠軍 · CHAMPION';
    const names = document.createElement('div');
    names.className = `champion-names${champions.length > 2 ? ' is-many' : ''}`;
    names.textContent = champions.map(p => p.nickname + (p.uid === s.me ? '（你）' : '')).join('、');
    const score = document.createElement('div');
    score.className = 'champion-score';
    score.textContent = `${top} 分`;
    el.replaceChildren(crown, label, names, score);
}

// ---- the award ceremony ------------------------------------------------------------------------------------------
// When a game ends, the card and the slap button make way and the leaderboard rises from the bottom of the screen to
// show the final result; behind it two spotlights sweep and a warm glow lights up, and confetti falls over everything.
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let lastStatus = null;

function renderCeremony(s, update) {
    const finished = s.status === 'FINISHED';
    const rising = finished && lastStatus === 'PLAYING' && !reduceMotion.matches;
    lastStatus = s.status;
    const panel = $('scores');
    const before = rising ? panel.getBoundingClientRect().top : 0;
    document.body.classList.toggle('is-finished', finished);
    $('ceremony').hidden = !finished;
    update();
    if (rising) {
        const after = panel.getBoundingClientRect().top;
        panel.animate([{ transform: `translateY(${before - after}px)` }, { transform: 'none' }], { duration: 900, easing: 'cubic-bezier(.18,.85,.25,1)' });
    }
    if (finished && (rising || !confettiRunning)) startConfetti(rising ? 5000 : 2500);
    if (!finished) stopConfetti();
}

const CONFETTI_COLORS = ['#ffd76a', '#ffb44f', '#ee5c48', '#ff8fb1', '#fff6e7', '#7fd1c7', '#b28dff'];
let confettiRunning = false;
let confettiFrame = 0;
let confettiPieces = [];
let confettiUntil = 0;

function startConfetti(ms) {
    if (reduceMotion.matches) return;
    const canvas = $('confetti');
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const piece = (y) => ({
        x: Math.random() * innerWidth, y, w: 6 + Math.random() * 6, h: 9 + Math.random() * 8,
        vy: 1.6 + Math.random() * 2.4, vx: -.6 + Math.random() * 1.2, sway: Math.random() * Math.PI * 2,
        rot: Math.random() * Math.PI, vr: -.12 + Math.random() * .24,
        color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
    });
    confettiPieces = Array.from({ length: Math.round(Math.min(110, innerWidth / 4)) }, () => piece(-Math.random() * innerHeight));
    confettiUntil = performance.now() + ms;
    canvas.hidden = false;
    if (confettiRunning) return;
    confettiRunning = true;
    const tick = (now) => {
        ctx.clearRect(0, 0, innerWidth, innerHeight);
        if (now < confettiUntil && confettiPieces.length < 150 && Math.random() < .45) confettiPieces.push(piece(-20));
        for (const p of confettiPieces) {
            p.sway += .05;
            p.x += p.vx + Math.sin(p.sway) * .8;
            p.y += p.vy;
            p.rot += p.vr;
            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.scale(1, Math.cos(p.sway * 1.7)); // the flutter: it turns over as it falls
            ctx.fillStyle = p.color;
            ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
            ctx.restore();
        }
        confettiPieces = confettiPieces.filter(p => p.y < innerHeight + 20);
        if (confettiPieces.length) confettiFrame = requestAnimationFrame(tick);
        else stopConfetti();
    };
    confettiFrame = requestAnimationFrame(tick);
}

function stopConfetti() {
    cancelAnimationFrame(confettiFrame);
    confettiRunning = false;
    confettiPieces = [];
    const canvas = $('confetti');
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    canvas.hidden = true;
}

// Before the first card: 「預備～」, then 「開始！」 for the last second, timed by the server's clock so every phone
// changes at the same moment; it goes away when the first card arrives.
const GO_MS = 1000;
let readyTimer = null;
function renderReady(s) {
    clearTimeout(readyTimer);
    const el = $('ready');
    const waiting = s.status === 'PLAYING' && s.turn === 0 && typeof s.nextDealAt === 'number';
    if (!waiting) { el.hidden = true; el.className = 'ready'; return; }
    const left = s.nextDealAt - nowMs();
    const go = left <= GO_MS;
    const text = go ? '開始！' : '預備～';
    if (el.hidden || el.textContent !== text) {
        el.textContent = text;
        el.className = 'ready ' + (go ? 'is-go' : 'is-set'); // a new class restarts the pop-in animation
    }
    el.hidden = false;
    if (!go) readyTimer = setTimeout(() => { if (state) renderReady(state); }, left - GO_MS + 10);
}

// The dealt cards make a pile: each new card drops onto the table from above, as if someone put it down, and the one
// before it stays underneath, peeking out. Each card lands at its own slight angle (the same on every phone).
let shownTurn = 0;
let shownCard = null;
const tilt = turn => ((turn * 7) % 9) - 4; // -4 … 4 degrees
function renderPile(s) {
    const current = $('current');
    const under = $('under');
    if (s.status === 'LOBBY' || !s.turn) {
        shownTurn = 0;
        shownCard = null;
        under.hidden = true;
        current.classList.remove('deal');
        current.style.setProperty('--tilt', '0deg');
        card(current, null);
        return;
    }
    if (s.turn !== shownTurn) {
        if (shownCard && s.turn === shownTurn + 1) {
            card(under, shownCard);
            under.style.setProperty('--tilt', tilt(shownTurn) + 'deg');
            under.hidden = false;
        } else under.hidden = true; // (joined or came back in the middle: no card under this one yet)
        current.style.setProperty('--tilt', tilt(s.turn) + 'deg');
        current.classList.remove('deal');
        void current.offsetWidth; // restart the animation
        current.classList.add('deal');
        shownTurn = s.turn;
        shownCard = s.card;
    }
    card(current, s.card);
}

// The people in the room: players first (n / 10), then spectators. The host can move a person (not a bot, not the
// host) between the two, in the waiting room and between games.
function renderSeats(container, s, host, compact = false) {
    const chip = (p) => {
        const el = document.createElement('span');
        el.className = `pill${p.spectator ? ' is-watching' : ''}`;
        el.textContent = (p.spectator ? '👀 ' : '') + p.nickname + (p.isBot ? ' 🤖' : '') + (p.isHost ? ' 👑' : '') + (p.uid === s.me ? '（你）' : '') + (p.connected ? '' : '（離線）');
        if (host && !p.isBot && !p.isHost) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'seat-toggle';
            b.textContent = p.spectator ? '改為參賽' : '設為觀戰';
            b.onclick = () => send({ t: 'setSpectator', uid: p.uid, on: !p.spectator });
            el.append(b);
        }
        return el;
    };
    const players = s.players.filter(p => !p.spectator);
    const watchers = s.players.filter(p => p.spectator);
    const heading = (text) => { const h = document.createElement('div'); h.className = 'seats-heading'; h.textContent = text; return h; };
    const items = compact ? s.players.filter(p => !p.isBot).map(chip) : [heading(`玩家 ${players.length} / ${s.maxPlayers}`), ...players.map(chip)];
    if (!compact && watchers.length) items.push(heading(`觀戰 ${watchers.length}（不佔玩家名額）`), ...watchers.map(chip));
    container.replaceChildren(...items);
}

// On the big screen nobody slaps, so it claps along whenever somebody gets a card right.
let heardSlaps = { turn: 0, n: 0 };
function clapForOthers(s) {
    const n = Array.isArray(s.slaps) ? s.slaps.length : 0;
    if (s.spectator && s.status === 'PLAYING' && s.turn === heardSlaps.turn && n > heardSlaps.n) playSlap();
    heardSlaps = { turn: s.turn, n };
}

function render(s) {
    $('entry').hidden = true;
    $('game').hidden = false;
    $('room').textContent = s.roomId;
    const host = s.hostUid === s.me;
    const finished = s.status === 'FINISHED';
    const playing = s.players.filter(p => !p.spectator);
    const enough = playing.length >= s.minPlayers;
    document.body.classList.toggle('is-spectator', !!s.spectator);
    $('watchTag').hidden = !s.spectator;
    $('bigCode').hidden = !s.spectator;
    $('bigCodeNum').textContent = s.roomId;
    $('lobby').hidden = s.status !== 'LOBBY';
    $('board').hidden = s.status === 'LOBBY';
    $('addBot').hidden = !host;
    $('addBot').disabled = botBusy || playing.length >= s.maxPlayers;
    $('start').hidden = !host;
    $('start').disabled = !enough;
    $('wait').textContent = host ? (enough ? '人到齊後，由房主開始遊戲' : `至少需要 ${s.minPlayers} 位玩家才能開始（觀戰不算）`) : s.spectator ? '你在觀戰，等待房主開始遊戲…' : '等待房主開始遊戲…';
    renderSeats($('lobbyPlayers'), s, host);
    $('finalSeats').hidden = !(finished && host && s.players.some(p => !p.isBot && !p.isHost));
    if (!$('finalSeats').hidden) renderSeats($('finalSeatList'), s, host, true);
    $('progress').textContent = finished ? '遊戲結束' : `第 ${s.turn} / ${s.totalTurns} 張`;
    $('clock').textContent = finished ? '看看誰是反應王！' : s.spectator ? '' : '準備好搶拍';
    clapForOthers(s);
    $('count').textContent = s.count ?? '–';
    renderPile(s);
    const cooling = nowMs() < s.cooldownUntil;
    if (s.status !== 'PLAYING' || slappedTurn !== s.turn) slappedTurn = 0; // a new card: the button comes back up
    $('slap').disabled = s.status !== 'PLAYING' || !s.card || cooling;
    $('slap').classList.toggle('is-slapped', slappedTurn !== 0);
    clearTimeout(cooldownTimer);
    if (cooling) cooldownTimer = setTimeout(() => { if (state) render(state); }, s.cooldownUntil - nowMs() + 30); // the button comes back by itself
    $('result').textContent = s.result || (finished ? '遊戲結束！' : ' ');
    renderReady(s);
    renderSlaps(s);
    renderCeremony(s, () => {
        renderRanking(s);
        $('restart').hidden = !(host && finished);
        $('finalWait').hidden = !(finished && !host);
    });
}

connect();
