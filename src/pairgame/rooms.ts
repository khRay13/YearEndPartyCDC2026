// 翻牌對對碰 rooms: the same room model as the other games (6-digit number, host, player list, spectators, device cookie)
// with its own rules: three rounds of a memory game. Everybody gets the same layout and plays their own copy at the
// same time. The server deals, keeps the clock and the scores, and checks every pair.
import { randomBytes } from 'node:crypto';
import { loadThemes, pickPictures, shuffle, type Picture, type Theme } from './themes.ts';

export class PairError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 10;
/** Spectators do not count toward MAX_PLAYERS; they have their own limit. */
export const MAX_SPECTATORS = 20;
/** More cards each round: a longer look at the start, and more time. */
export const ROUNDS = [
  { pairs: 4, previewMs: 1000, limitMs: 40_000 },
  { pairs: 5, previewMs: 3000, limitMs: 60_000 },
  { pairs: 8, previewMs: 5000, limitMs: 90_000 },
] as const;
export const READY_MS = 3000;
/** Added to the preview for the cards turning over, so they are fully visible for the whole of previewMs. */
export const FLIP_MS = 350;
export const BREAK_MS = 6000;
/** A pair scores 10; every further pair in a row is worth 5 more, up to 30. */
export const PAIR_POINTS = 10;
export const COMBO_STEP = 5;
export const MAX_PAIR_POINTS = 30;
export const ROOM_IDLE_MS = 30 * 60 * 1000;
/** Each round takes the next picture set. */
export const MIX = 'mix';

const MAX_PAIRS = Math.max(...ROUNDS.map((r) => r.pairs));

export const pairPoints = (combo: number): number => Math.min(PAIR_POINTS + (combo - 1) * COMBO_STEP, MAX_PAIR_POINTS);

export type PairStatus = 'LOBBY' | 'PLAYING' | 'FINISHED' | 'CLOSED';
export type Phase = 'READY' | 'PREVIEW' | 'PLAY' | 'BREAK';

export interface PairPlayer {
  uid: string;
  nickname: string;
  /** null for a computer player. */
  sid: string | null;
  isBot: boolean;
  spectator: boolean;
  score: number;
  // this round:
  roundScore: number;
  /** Positions of the cards already paired. */
  matched: number[];
  combo: number;
  bestCombo: number;
  tries: number;
  /** 1 = first to clear the board this round; 0 = not cleared yet. */
  place: number;
  timeBonus: number;
  /** The longest run of pairs, and how long clearing the board took, this round. */
  roundCombo: number;
  clearMs: number;
  /** Where the big screen shows each card of this player: shuffled, so that nobody can read the real places off it. */
  spread: number[];
  /** When a computer player turns its next two cards. */
  botAt: number;
}

/** Two cards somebody turned over, as the big screen shows them: [place on the screen, which of the faces]. */
export interface Move {
  uid: string;
  cards: [number, number][];
  match: boolean;
  combo: number;
}

/** What the big screen tells about a finished round. */
export interface Recap {
  round: number;
  /** The two pictures people turned over together by mistake most often; look-alikes first. */
  confused: { a: Picture; b: Picture; count: number; similar: boolean } | null;
  fastest: { nickname: string; seconds: number } | null;
  combo: { nicknames: string[]; combo: number } | null;
}

export interface PairRoom {
  roomId: string;
  hostUid: string;
  players: PairPlayer[];
  status: PairStatus;
  themeId: string;
  /** Counts games in this room, so a device can tell a new board from the one it has. */
  gameNo: number;
  /** 1-based; 0 before the first game. */
  round: number;
  phase: Phase | null;
  phaseEndsAt: number | null;
  roundTheme: Theme | null;
  faces: Picture[];
  /** For every position, which of `faces` is there. */
  board: number[];
  /** This round's mistakes by people (not bots): "face-face" → how often. */
  mistakes: Map<string, number>;
  recap: Recap | null;
  botSeq: number;
  createdAt: number;
  updatedAt: number;
}

export class PairRooms {
  rooms = new Map<string, PairRoom>();
  sessions = new Map<string, { roomId: string; uid: string }>();
  themes: Theme[];
  /** Whether a device is online; a round does not wait for people who are not. Set by the hub. */
  isConnected: (sid: string | null) => boolean = () => true;
  /** Called for every two cards turned over. Set by the hub. */
  onMove: (room: PairRoom, move: Move) => void = () => {};
  private now: () => number;
  private rng: () => number;

  constructor(opts: { now?: () => number; rng?: () => number; themes?: Theme[] } = {}) {
    this.now = opts.now ?? Date.now;
    this.rng = opts.rng ?? Math.random;
    this.themes = opts.themes ?? loadThemes(MAX_PAIRS);
  }

  // ---- lookup ---------------------------------------------------------------------------------

  getRoom(roomId: string): PairRoom {
    const r = this.rooms.get(String(roomId).trim());
    if (!r || r.status === 'CLOSED') throw new PairError('ROOM_NOT_FOUND', '找不到房間');
    return r;
  }

  binding(sid: string): { room: PairRoom; uid: string; player: PairPlayer } | null {
    const b = this.sessions.get(sid);
    if (!b) return null;
    const room = this.rooms.get(b.roomId);
    const player = room?.players.find((p) => p.uid === b.uid);
    if (!room || room.status === 'CLOSED' || !player) {
      this.sessions.delete(sid);
      return null;
    }
    return { room, uid: b.uid, player };
  }

  private need(sid: string) {
    const b = this.binding(sid);
    if (!b) throw new PairError('NOT_IN_ROOM', '你不在任何房間內');
    return b;
  }

  private needHost(sid: string) {
    const b = this.need(sid);
    if (b.room.hostUid !== b.uid) throw new PairError('NOT_HOST', '只有房主可以執行');
    return b;
  }

  /** Everyone who plays (and is ranked): bots and people who are not watching. */
  playing(room: PairRoom): PairPlayer[] {
    return room.players.filter((p) => !p.spectator);
  }

  spectators(room: PairRoom): PairPlayer[] {
    return room.players.filter((p) => p.spectator);
  }

  // ---- joining and leaving --------------------------------------------------------------------

  createRoom(sid: string, nickname: unknown): { room: PairRoom; uid: string } {
    const nick = this.cleanNickname(nickname);
    this.detach(sid);
    let roomId: string;
    do roomId = String(Math.floor(this.rng() * 1_000_000)).padStart(6, '0');
    while (this.rooms.has(roomId));
    const uid = this.newUid();
    const t = this.now();
    const room: PairRoom = {
      roomId, hostUid: uid, players: [this.newPlayer(uid, nick, sid, false)], status: 'LOBBY', themeId: MIX, gameNo: 0,
      round: 0, phase: null, phaseEndsAt: null, roundTheme: null, faces: [], board: [], mistakes: new Map(), recap: null, botSeq: 0, createdAt: t, updatedAt: t,
    };
    this.rooms.set(roomId, room);
    this.sessions.set(sid, { roomId, uid });
    return { room, uid };
  }

  /** watch: comes in as a spectator from the start, so it never takes a player's place (also during a game). */
  joinRoom(sid: string, roomId: unknown, nickname: unknown, watch = false): { room: PairRoom; uid: string } {
    const room = this.getRoom(String(roomId ?? ''));
    const existing = this.binding(sid);
    if (existing && existing.room === room) return { room, uid: existing.uid };
    // with every player's place taken, a newcomer comes in to watch
    const asSpectator = watch || this.playing(room).length >= MAX_PLAYERS;
    if (asSpectator && this.spectators(room).length >= MAX_SPECTATORS) throw new PairError('ROOM_FULL', watch ? `觀戰已滿（${MAX_SPECTATORS} 人）` : `房間已滿（${MAX_PLAYERS} 位玩家、${MAX_SPECTATORS} 位觀戰）`);
    const nick = this.cleanNickname(nickname);
    this.detach(sid);
    const uid = this.newUid();
    const player = this.newPlayer(uid, nick, sid, false);
    player.spectator = asSpectator;
    this.clearRound(room, player);
    room.players.push(player);
    this.sessions.set(sid, { roomId: room.roomId, uid });
    this.touch(room);
    return { room, uid };
  }

  leave(sid: string): PairRoom | null {
    const b = this.binding(sid);
    if (!b) return null;
    this.removeMember(b.room, b.uid);
    this.sessions.delete(sid);
    return b.room;
  }

  addBot(sid: string): PairRoom {
    const { room } = this.needHost(sid);
    if (room.status !== 'LOBBY') throw new PairError('NOT_IN_LOBBY', '遊戲進行中，不能加入電腦玩家');
    if (this.playing(room).length >= MAX_PLAYERS) throw new PairError('ROOM_FULL', `房間已滿（${MAX_PLAYERS} 人）`);
    room.botSeq += 1;
    room.players.push(this.newPlayer(this.newUid(), `電腦玩家 ${room.botSeq}`, null, true));
    this.touch(room);
    return room;
  }

  /** The host turns a player into a spectator or back, in the waiting room or between games (never during one). */
  setSpectator(sid: string, targetUid: unknown, on: unknown): PairRoom {
    const { room } = this.needHost(sid);
    if (room.status === 'PLAYING') throw new PairError('ALREADY_PLAYING', '遊戲進行中，不能更改觀戰');
    const target = room.players.find((p) => p.uid === targetUid);
    if (!target) throw new PairError('NO_SUCH_PLAYER', '找不到這位玩家');
    if (target.isBot) throw new PairError('BOT_CANNOT_WATCH', '電腦玩家不能觀戰');
    if (target.uid === room.hostUid) throw new PairError('HOST_MUST_PLAY', '房主必須參賽');
    const want = on === true;
    if (want === target.spectator) return room;
    if (want && this.spectators(room).length >= MAX_SPECTATORS) throw new PairError('TOO_MANY_SPECTATORS', `觀戰最多 ${MAX_SPECTATORS} 人`);
    if (!want && this.playing(room).length >= MAX_PLAYERS) throw new PairError('ROOM_FULL', `玩家已滿（${MAX_PLAYERS} 人）`);
    target.spectator = want;
    this.touch(room);
    return room;
  }

  setTheme(sid: string, themeId: unknown): PairRoom {
    const { room } = this.needHost(sid);
    if (room.status === 'PLAYING') throw new PairError('ALREADY_PLAYING', '遊戲進行中，不能更換題庫');
    if (themeId !== MIX && !this.themes.some((t) => t.id === themeId)) throw new PairError('NO_SUCH_THEME', '找不到這個題庫');
    room.themeId = themeId as string;
    this.touch(room);
    return room;
  }

  private removeMember(room: PairRoom, uid: string): void {
    room.players = room.players.filter((p) => p.uid !== uid);
    const humans = room.players.filter((p) => !p.isBot);
    if (!humans.length) {
      room.status = 'CLOSED';
      return;
    }
    if (room.hostUid === uid) {
      // the host always plays: a player takes over if there is one, otherwise a spectator, who then plays
      const next = humans.find((p) => !p.spectator) ?? humans[0]!;
      next.spectator = false;
      room.hostUid = next.uid;
    }
    this.touch(room);
    this.checkRoundDone(room);
  }

  private detach(sid: string): void {
    this.leave(sid);
  }

  // ---- the game -------------------------------------------------------------------------------

  /** Start a game from the waiting room, or a new one after the last ended (scores go back to 0). */
  start(sid: string): PairRoom {
    const { room } = this.needHost(sid);
    if (room.status === 'PLAYING') throw new PairError('ALREADY_PLAYING', '遊戲已經開始');
    if (this.playing(room).length < MIN_PLAYERS) throw new PairError('NOT_ENOUGH_PLAYERS', `至少需要 ${MIN_PLAYERS} 位玩家才能開始（觀戰不算）`);
    if (!this.themes.length) throw new PairError('NO_THEMES', '沒有可用的題庫');
    for (const p of room.players) {
      p.score = 0;
      p.bestCombo = 0;
    }
    room.status = 'PLAYING';
    room.gameNo += 1;
    this.deal(room, 1);
    return room;
  }

  private deal(room: PairRoom, round: number): void {
    const { pairs } = ROUNDS[round - 1]!;
    room.round = round;
    room.roundTheme = this.themes.find((t) => t.id === room.themeId) ?? this.themes[(round - 1) % this.themes.length]!;
    room.faces = pickPictures(room.roundTheme, pairs, this.rng);
    const positions = room.faces.flatMap((_, i) => [i, i]);
    room.board = shuffle(positions, this.rng);
    room.mistakes = new Map();
    room.recap = null;
    for (const p of room.players) this.clearRound(room, p);
    this.enter(room, 'READY', READY_MS);
  }

  private clearRound(room: PairRoom, p: PairPlayer): void {
    p.spread = shuffle(room.board.map((_, i) => i), this.rng);
    p.roundCombo = 0;
    p.clearMs = 0;
    p.roundScore = 0;
    p.matched = [];
    p.combo = 0;
    p.tries = 0;
    p.place = 0;
    p.timeBonus = 0;
  }

  private enter(room: PairRoom, phase: Phase, ms: number): void {
    room.phase = phase;
    room.phaseEndsAt = this.now() + ms;
    this.touch(room);
  }

  /** A player turned over two cards. Returns whether they match, or null when it came too late to count. */
  tryPair(sid: string, msg: { a?: unknown; b?: unknown; game?: unknown; round?: unknown }): { room: PairRoom; match: boolean | null } {
    const { room, player } = this.need(sid);
    if (player.spectator) throw new PairError('SPECTATOR', '觀戰中不能翻牌');
    if (room.status !== 'PLAYING' || room.phase !== 'PLAY' || msg.game !== room.gameNo || msg.round !== room.round || this.now() >= room.phaseEndsAt!) return { room, match: null };
    const { a, b } = msg;
    const valid = (i: unknown): i is number => Number.isInteger(i) && (i as number) >= 0 && (i as number) < room.board.length && !player.matched.includes(i as number);
    if (!valid(a) || !valid(b) || a === b) throw new PairError('BAD_PAIR', '這兩張牌不能翻');
    // nobody turns pairs over this fast for long (the slack lets a slow network deliver a few at once)
    const elapsed = ROUNDS[room.round - 1]!.limitMs - (room.phaseEndsAt! - this.now());
    if (player.tries >= 5 + elapsed / 250) throw new PairError('TOO_FAST', '翻太快了');
    return { room, match: this.resolve(room, player, a, b) };
  }

  private resolve(room: PairRoom, player: PairPlayer, a: number, b: number): boolean {
    player.tries += 1;
    if (room.board[a] !== room.board[b]) {
      player.combo = 0;
      if (!player.isBot) {
        const key = [room.board[a]!, room.board[b]!].sort((x, y) => x - y).join('-');
        room.mistakes.set(key, (room.mistakes.get(key) ?? 0) + 1);
      }
      this.onMove(room, this.move(room, player, a, b, false));
      return false;
    }
    player.combo += 1;
    player.roundCombo = Math.max(player.roundCombo, player.combo);
    player.bestCombo = Math.max(player.bestCombo, player.combo);
    player.matched.push(a, b);
    this.award(player, pairPoints(player.combo));
    if (player.matched.length === room.board.length) {
      player.place = this.playing(room).filter((p) => p.place > 0).length + 1;
      player.clearMs = ROUNDS[room.round - 1]!.limitMs - (room.phaseEndsAt! - this.now());
      player.timeBonus = Math.max(0, Math.floor((room.phaseEndsAt! - this.now()) / 1000)); // a point for every second left
      this.award(player, player.timeBonus);
    }
    this.touch(room);
    this.onMove(room, this.move(room, player, a, b, true));
    this.checkRoundDone(room);
    return true;
  }

  private move(room: PairRoom, p: PairPlayer, a: number, b: number, match: boolean): Move {
    return { uid: p.uid, cards: [a, b].map((i) => [p.spread[i]!, room.board[i]!]), match, combo: p.combo };
  }

  private award(player: PairPlayer, points: number): void {
    player.score += points;
    player.roundScore += points;
  }

  /** The round ends early once everybody who is still here has cleared the board. Returns whether it ended. */
  checkRoundDone(room: PairRoom): boolean {
    if (room.status !== 'PLAYING' || room.phase !== 'PLAY') return false;
    const waitingFor = this.playing(room).some((p) => p.place === 0 && (p.isBot || this.isConnected(p.sid)));
    const anyDone = this.playing(room).some((p) => p.place > 0);
    if (waitingFor || !anyDone) return false; // (everybody offline: the clock decides)
    this.endRound(room);
    return true;
  }

  private endRound(room: PairRoom): void {
    room.recap = this.makeRecap(room);
    if (room.round < ROUNDS.length) return this.enter(room, 'BREAK', BREAK_MS);
    room.status = 'FINISHED';
    room.phase = null;
    room.phaseEndsAt = null;
    this.touch(room);
  }

  private makeRecap(room: PairRoom): Recap {
    const mistakes = [...room.mistakes].map(([key, count]) => {
      const [a, b] = key.split('-').map((i) => room.faces[Number(i)]!) as [Picture, Picture];
      return { a, b, count, similar: a.group === b.group };
    });
    mistakes.sort((x, y) => Number(y.similar) - Number(x.similar) || y.count - x.count);
    const players = this.playing(room);
    const first = players.find((p) => p.place === 1);
    const combo = Math.max(0, ...players.map((p) => p.roundCombo));
    return {
      round: room.round,
      confused: mistakes[0] ?? null,
      fastest: first ? { nickname: first.nickname, seconds: Math.round(first.clearMs / 100) / 10 } : null,
      combo: combo > 1 ? { nicknames: players.filter((p) => p.roundCombo === combo).map((p) => p.nickname), combo } : null,
    };
  }

  /** Computer players take 1.3–2.6 s for two cards and remember more as the round goes on. */
  private playBot(room: PairRoom, bot: PairPlayer): void {
    const open = room.board.map((_, i) => i).filter((i) => !bot.matched.includes(i));
    const a = open[Math.floor(this.rng() * open.length)]!;
    const twin = open.find((i) => i !== a && room.board[i] === room.board[a])!;
    const knows = open.length === 2 || this.rng() < Math.min(0.8, 0.15 + (bot.tries / ROUNDS[room.round - 1]!.pairs) * 0.4);
    const b = knows ? twin : open.find((i) => i !== a && i !== twin)!;
    bot.botAt = this.nextBotAt();
    this.resolve(room, bot, a, b);
  }

  private nextBotAt(): number {
    return this.now() + 1300 + Math.floor(this.rng() * 1300);
  }

  private activeBots(room: PairRoom): PairPlayer[] {
    return room.phase === 'PLAY' ? room.players.filter((p) => p.isBot && p.place === 0) : [];
  }

  /** When something happens next in this room on its own; null if nothing will. */
  nextTickAt(room: PairRoom): number | null {
    if (room.status !== 'PLAYING' || room.phaseEndsAt === null) return null;
    return Math.min(room.phaseEndsAt, ...this.activeBots(room).map((b) => b.botAt));
  }

  /** Run everything that is due. */
  tick(room: PairRoom): void {
    if (room.status !== 'PLAYING') return;
    const t = this.now();
    if (t < room.phaseEndsAt!) {
      for (const bot of this.activeBots(room)) if (bot.botAt <= t && room.phase === 'PLAY') this.playBot(room, bot);
      return;
    }
    const r = ROUNDS[room.round - 1]!;
    if (room.phase === 'READY') this.enter(room, 'PREVIEW', r.previewMs + FLIP_MS);
    else if (room.phase === 'PREVIEW') {
      this.enter(room, 'PLAY', r.limitMs);
      for (const p of room.players) if (p.isBot) p.botAt = this.nextBotAt();
    } else if (room.phase === 'PLAY') this.endRound(room);
    else this.deal(room, room.round + 1);
  }

  // ---- what a device sees -----------------------------------------------------------------------

  view(room: PairRoom, uid: string) {
    const me = room.players.find((p) => p.uid === uid);
    const r = ROUNDS[room.round - 1];
    const watching = !!me?.spectator;
    const live = room.status === 'PLAYING' && !watching;
    return {
      roomId: room.roomId,
      me: uid,
      hostUid: room.hostUid,
      status: room.status,
      serverNow: this.now(),
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      spectator: !!me?.spectator,
      themes: [{ id: MIX, name: '綜合（每回合換題）' }, ...this.themes.map((t) => ({ id: t.id, name: t.name }))],
      themeId: room.themeId,
      players: room.players.map((p) => ({
        uid: p.uid, nickname: p.nickname, score: p.score, roundScore: p.roundScore, pairs: p.matched.length / 2, combo: p.combo, bestCombo: p.bestCombo,
        place: p.place, timeBonus: p.timeBonus, isBot: p.isBot, isHost: p.uid === room.hostUid, spectator: p.spectator, connected: p.isBot || this.isConnected(p.sid),
      })),
      gameNo: room.gameNo,
      round: room.round,
      totalRounds: ROUNDS.length,
      phase: room.phase,
      phaseEndsAt: room.phaseEndsAt,
      previewMs: r?.previewMs ?? 0,
      limitMs: r?.limitMs ?? 0,
      pairs: r?.pairs ?? 0,
      roundTheme: room.roundTheme ? { name: room.roundTheme.name, fit: room.roundTheme.fit } : null,
      // The pictures come first so phones can load them; where they are is only told when the cards turn over.
      // Spectators never get `board`: everybody has the same layout, so a big screen would give the answers away.
      // They get every player's pairs at shuffled places instead (`tables`, and a `move` message for every two cards).
      faces: room.status === 'PLAYING' ? room.faces.map(({ src, label }) => ({ src, label })) : [],
      board: live && (room.phase === 'PREVIEW' || room.phase === 'PLAY') ? room.board : null,
      matched: me?.matched ?? [],
      tables: watching && room.phase === 'PLAY' ? Object.fromEntries(this.playing(room).map((p) => [p.uid, p.matched.map((i) => [p.spread[i], room.board[i]])])) : null,
      recap: watching ? room.recap : null,
    };
  }

  // ---- recycling ------------------------------------------------------------------------------

  /** Drop closed rooms and rooms nobody has been connected to for a while. */
  sweep(idleMs = ROOM_IDLE_MS): string[] {
    const removed: string[] = [];
    for (const [id, room] of this.rooms) {
      const online = room.players.some((p) => !p.isBot && this.isConnected(p.sid));
      const idle = !online && this.now() - room.updatedAt >= idleMs;
      if (room.status !== 'CLOSED' && !idle) continue;
      this.rooms.delete(id);
      for (const [sid, b] of this.sessions) if (b.roomId === id) this.sessions.delete(sid);
      removed.push(id);
    }
    return removed;
  }

  // ---- helpers --------------------------------------------------------------------------------

  private newPlayer(uid: string, nickname: string, sid: string | null, isBot: boolean): PairPlayer {
    return {
      uid, nickname, sid, isBot, spectator: false, score: 0, roundScore: 0, matched: [], combo: 0, bestCombo: 0, tries: 0,
      place: 0, timeBonus: 0, roundCombo: 0, clearMs: 0, spread: [], botAt: 0,
    };
  }

  private touch(room: PairRoom): void {
    room.updatedAt = this.now();
  }

  private cleanNickname(n: unknown): string {
    const s = typeof n === 'string' ? n.trim() : '';
    if (!s || s.length > 12) throw new PairError('BAD_NICKNAME', '暱稱需為 1–12 字');
    return s;
  }

  private newUid(): string {
    return 'p_' + randomBytes(6).toString('hex');
  }
}
