'use strict';
// 火眼金睛心臟病 — a card every 3 seconds while everybody counts 1 → 13; slap when the count matches the card.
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
    if (!state || state.status !== 'PLAYING' || !state.card || slappedTurn === state.turn || nowMs() < state.cooldownUntil) return;
    if (!send({ t: 'slap', turn: state.turn })) return;
    slappedTurn = state.turn;
    navigator.vibrate?.(30);
    const b = $('slap');
    b.classList.add('is-slapped');
    b.classList.remove('pop');
    void b.offsetWidth; // restart the animation
    b.classList.add('pop');
}
$('slap').addEventListener('pointerdown', (e) => { if (e.button === 0) slap(); });
$('slap').onclick = slap; // the keyboard (Enter / Space); a touch already slapped on pointerdown, so this does nothing then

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
    const players = [...s.players].sort((a, b) => b.score - a.score);
    const topScore = players[0]?.score;
    const hasLeader = players.length > 1 && topScore > players[players.length - 1].score;
    const list = document.createElement('div');
    list.className = 'ranking-list';
    let place = 0;
    let previousScore;

    const LEADERBOARD_SIZE = 5; // only the top five are listed
    for (const [index, player] of players.entries()) {
        if (index >= LEADERBOARD_SIZE) break;
        if (index === 0 || player.score !== previousScore) place = index + 1;
        previousScore = player.score;
        const isLeader = hasLeader && player.score === topScore;
        const row = document.createElement('div');
        row.className = `ranking-row${isLeader ? ' is-leader' : ''}`;

        const placeBadge = document.createElement('span');
        placeBadge.className = 'ranking-place';
        placeBadge.textContent = String(place);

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

function render(s) {
    $('entry').hidden = true;
    $('game').hidden = false;
    $('room').textContent = s.roomId;
    const host = s.hostUid === s.me;
    const finished = s.status === 'FINISHED';
    const enough = s.players.length >= s.minPlayers;
    $('lobby').hidden = s.status !== 'LOBBY';
    $('board').hidden = s.status === 'LOBBY';
    $('addBot').hidden = !host;
    $('addBot').disabled = botBusy || s.players.length >= s.maxPlayers;
    $('start').hidden = !host;
    $('start').disabled = !enough;
    $('wait').textContent = host ? (enough ? '人到齊後，由房主開始遊戲' : `至少需要 ${s.minPlayers} 位玩家才能開始`) : '等待房主開始遊戲…';
    $('lobbyPlayers').replaceChildren(...s.players.map(p => {
        const el = document.createElement('span');
        el.className = 'pill';
        el.textContent = p.nickname + (p.isBot ? ' 🤖' : ' ') + (p.isHost ? ' 👑' : '') + (p.uid === s.me ? '（你）' : '') + (p.connected ? '' : '（離線）');
        return el;
    }));
    $('progress').textContent = finished ? '遊戲結束' : `第 ${s.turn} / ${s.totalTurns} 張`;
    $('clock').textContent = finished ? '看看誰是反應王！' : '準備好搶拍';
    $('count').textContent = s.count ?? '–';
    card($('current'), s.card);
    const cooling = nowMs() < s.cooldownUntil;
    if (s.status !== 'PLAYING' || slappedTurn !== s.turn) slappedTurn = 0; // a new card: the button comes back up
    $('slap').disabled = s.status !== 'PLAYING' || !s.card || cooling;
    $('slap').classList.toggle('is-slapped', slappedTurn !== 0);
    clearTimeout(cooldownTimer);
    if (cooling) cooldownTimer = setTimeout(() => { if (state) render(state); }, s.cooldownUntil - nowMs() + 30); // the button comes back by itself
    $('result').textContent = s.result || (finished ? '遊戲結束！' : ' ');
    renderReady(s);
    renderSlaps(s);
    renderRanking(s);
    $('restart').hidden = !(host && finished);
}

connect();
