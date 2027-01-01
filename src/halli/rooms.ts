// 火眼金睛心臟病 (Slap Heart) rooms: the same room model as the other games (6-digit number, host, player list,
// device cookie) with its own rules: a card every 1.2 seconds while everyone counts 1 → 13, and whoever slaps first
// when the count matches the card scores. The server is the authority for the deck, the clock and every slap.
import { randomBytes } from 'node:crypto';

export class HalliError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 10;
/** Spectators (a projector, people who only watch) do not count toward MAX_PLAYERS; they have their own limit. */
export const MAX_SPECTATORS = 20;
/** One card every 1.2 seconds: about how fast people flip cards when they play at a table. */
export const DEAL_MS = 1200;
/** The pause between pressing start and the first card. */
export const READY_MS = 3000;
/** A wrong slap (or a slap on the joker) costs 3 points and locks the button for 2 seconds. */
export const PENALTY = 3;
export const COOLDOWN_MS = 2000;
/** 1st, 2nd and 3rd correct slap on a card; everybody after that scores nothing. */
export const PLACE_POINTS = [10, 5, 1];
/** 40 ordinary cards drawn from a 52-card deck, plus one joker at a random place. */
export const NORMAL_CARDS = 40;
export const ROOM_IDLE_MS = 30 * 60 * 1000;

export const SUITS = ['♠', '♥', '♦', '♣'] as const;
export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const;

export type Card = { rank: string; suit: string };
export type HalliStatus = 'LOBBY' | 'PLAYING' | 'FINISHED' | 'CLOSED';

export interface HalliPlayer {
  uid: string;
  nickname: string;
  /** null for a computer player. */
  sid: string | null;
  isBot: boolean;
  /** Watches without playing: cannot slap, is not ranked. Only the host sets it, outside a game. */
  spectator: boolean;
  score: number;
  cooldownUntil: number;
}

export interface HalliSlap {
  uid: string;
  nickname: string;
  /** 1 = first correct slap on this card. */
  place: number;
  points: number;
}

export interface HalliRoom {
  roomId: string;
  hostUid: string;
  players: HalliPlayer[];
  status: HalliStatus;
  deck: Card[];
  /** How many cards have been dealt (0 before the first card). */
  turn: number;
  /** When the next card comes (or the game ends, after the last card); null outside a game. */
  nextDealAt: number | null;
  /** Correct slaps on the current card, in order. */
  slaps: HalliSlap[];
  /** Everybody who already slapped the current card (right or wrong): each player counts once per card. */
  slapped: string[];
  /** The latest thing that happened, shown under the slap button. */
  result: string;
  /** When each computer player will slap the current card. */
  botPlans: { uid: string; at: number }[];
  botSeq: number;
  createdAt: number;
  updatedAt: number;
}

export const rankValue = (rank: string): number => RANKS.indexOf(rank as (typeof RANKS)[number]) + 1;

export class HalliRooms {
  rooms = new Map<string, HalliRoom>();
  sessions = new Map<string, { roomId: string; uid: string }>();
  /** The clocks; public so a test can shorten them. */
  dealMs = DEAL_MS;
  readyMs = READY_MS;
  private now: () => number;
  private rng: () => number;

  constructor(opts: { now?: () => number; rng?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
    this.rng = opts.rng ?? Math.random;
  }

  // ---- lookup ---------------------------------------------------------------------------------

  getRoom(roomId: string): HalliRoom {
    const r = this.rooms.get(String(roomId).trim());
    if (!r || r.status === 'CLOSED') throw new HalliError('ROOM_NOT_FOUND', '找不到房間');
    return r;
  }

  binding(sid: string): { room: HalliRoom; uid: string; player: HalliPlayer } | null {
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
    if (!b) throw new HalliError('NOT_IN_ROOM', '你不在任何房間內');
    return b;
  }

  private needHost(sid: string) {
    const b = this.need(sid);
    if (b.room.hostUid !== b.uid) throw new HalliError('NOT_HOST', '只有房主可以執行');
    return b;
  }

  // ---- joining and leaving --------------------------------------------------------------------

  createRoom(sid: string, nickname: unknown): { room: HalliRoom; uid: string } {
    const nick = this.cleanNickname(nickname);
    this.detach(sid);
    let roomId: string;
    do roomId = String(Math.floor(this.rng() * 1_000_000)).padStart(6, '0');
    while (this.rooms.has(roomId));
    const uid = this.newUid();
    const t = this.now();
    const room: HalliRoom = {
      roomId, hostUid: uid, players: [this.newPlayer(uid, nick, sid, false)], status: 'LOBBY',
      deck: [], turn: 0, nextDealAt: null, slaps: [], slapped: [], result: '', botPlans: [], botSeq: 0, createdAt: t, updatedAt: t,
    };
    this.rooms.set(roomId, room);
    this.sessions.set(sid, { roomId, uid });
    return { room, uid };
  }

  /** watch: comes in as a spectator from the start, so it never takes a player's place (also during a game). */
  joinRoom(sid: string, roomId: unknown, nickname: unknown, watch = false): { room: HalliRoom; uid: string } {
    const room = this.getRoom(String(roomId ?? ''));
    const existing = this.binding(sid);
    if (existing && existing.room === room) return { room, uid: existing.uid };
    // with every player's place taken, a newcomer comes in to watch (so a projector can still join a full room)
    const asSpectator = watch || this.playing(room).length >= MAX_PLAYERS;
    if (asSpectator && this.spectators(room).length >= MAX_SPECTATORS) throw new HalliError('ROOM_FULL', watch ? `觀戰已滿（${MAX_SPECTATORS} 人）` : `房間已滿（${MAX_PLAYERS} 位玩家、${MAX_SPECTATORS} 位觀戰）`);
    const nick = this.cleanNickname(nickname);
    this.detach(sid);
    const uid = this.newUid();
    const player = this.newPlayer(uid, nick, sid, false);
    player.spectator = asSpectator;
    room.players.push(player);
    this.sessions.set(sid, { roomId: room.roomId, uid });
    this.touch(room);
    return { room, uid };
  }

  leave(sid: string): HalliRoom | null {
    const b = this.binding(sid);
    if (!b) return null;
    this.removeMember(b.room, b.uid);
    this.sessions.delete(sid);
    return b.room;
  }

  addBot(sid: string): HalliRoom {
    const { room } = this.needHost(sid);
    if (room.status !== 'LOBBY') throw new HalliError('NOT_IN_LOBBY', '遊戲進行中，不能加入電腦玩家');
    if (this.playing(room).length >= MAX_PLAYERS) throw new HalliError('ROOM_FULL', `房間已滿（${MAX_PLAYERS} 人）`);
    room.botSeq += 1;
    room.players.push(this.newPlayer(this.newUid(), `電腦玩家 ${room.botSeq}`, null, true));
    this.touch(room);
    return room;
  }

  /** The host turns a player into a spectator or back, in the waiting room or between games (never during one). */
  setSpectator(sid: string, targetUid: unknown, on: unknown): HalliRoom {
    const { room } = this.needHost(sid);
    if (room.status === 'PLAYING') throw new HalliError('ALREADY_PLAYING', '遊戲進行中，不能更改觀戰');
    const target = room.players.find((p) => p.uid === targetUid);
    if (!target) throw new HalliError('NO_SUCH_PLAYER', '找不到這位玩家');
    if (target.isBot) throw new HalliError('BOT_CANNOT_WATCH', '電腦玩家不能觀戰');
    if (target.uid === room.hostUid) throw new HalliError('HOST_MUST_PLAY', '房主必須參賽');
    const want = on === true;
    if (want === target.spectator) return room;
    if (want && this.spectators(room).length >= MAX_SPECTATORS) throw new HalliError('TOO_MANY_SPECTATORS', `觀戰最多 ${MAX_SPECTATORS} 人`);
    if (!want && this.playing(room).length >= MAX_PLAYERS) throw new HalliError('ROOM_FULL', `玩家已滿（${MAX_PLAYERS} 人）`);
    target.spectator = want;
    this.touch(room);
    return room;
  }

  /** Everyone who plays (and is ranked): bots and people who are not watching. */
  playing(room: HalliRoom): HalliPlayer[] {
    return room.players.filter((p) => !p.spectator);
  }

  spectators(room: HalliRoom): HalliPlayer[] {
    return room.players.filter((p) => p.spectator);
  }

  private removeMember(room: HalliRoom, uid: string): void {
    room.players = room.players.filter((p) => p.uid !== uid);
    room.botPlans = room.botPlans.filter((b) => b.uid !== uid);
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
  }

  private detach(sid: string): void {
    const b = this.binding(sid);
    if (!b) return;
    this.removeMember(b.room, b.uid);
    this.sessions.delete(sid);
  }

  // ---- the game -------------------------------------------------------------------------------

  /** Start a game from the waiting room, or a new one after the last ended (scores go back to 0). */
  start(sid: string): HalliRoom {
    const { room } = this.needHost(sid);
    if (room.status === 'PLAYING') throw new HalliError('ALREADY_PLAYING', '遊戲已經開始');
    if (this.playing(room).length < MIN_PLAYERS) throw new HalliError('NOT_ENOUGH_PLAYERS', `至少需要 ${MIN_PLAYERS} 位玩家才能開始（觀戰不算）`);
    for (const p of room.players) {
      p.score = 0;
      p.cooldownUntil = 0;
    }
    room.deck = this.newDeck();
    room.turn = 0;
    room.slaps = [];
    room.slapped = [];
    room.botPlans = [];
    room.result = '準備開始…';
    room.status = 'PLAYING';
    room.nextDealAt = this.now() + this.readyMs;
    this.touch(room);
    return room;
  }

  /** 40 random cards from a full deck, shuffled, with one joker slipped in at a random place. */
  private newDeck(): Card[] {
    const all: Card[] = [];
    for (const suit of SUITS) for (const rank of RANKS) all.push({ rank, suit });
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [all[i], all[j]] = [all[j]!, all[i]!];
    }
    const deck = all.slice(0, NORMAL_CARDS);
    deck.splice(Math.floor(this.rng() * (deck.length + 1)), 0, { rank: 'JOKER', suit: '' });
    return deck;
  }

  currentCard(room: HalliRoom): Card | null {
    return room.turn > 0 ? (room.deck[room.turn - 1] ?? null) : null;
  }

  /** The number everybody says with this card: 1 → 13, then from 1 again. */
  currentCount(room: HalliRoom): number | null {
    return room.turn > 0 ? ((room.turn - 1) % 13) + 1 : null;
  }

  isMatch(room: HalliRoom): boolean {
    const card = this.currentCard(room);
    return !!card && card.rank !== 'JOKER' && rankValue(card.rank) === this.currentCount(room);
  }

  slap(sid: string, turn: unknown): HalliRoom {
    const { room, uid, player } = this.need(sid);
    if (room.status !== 'PLAYING') throw new HalliError('NOT_PLAYING', '遊戲尚未開始');
    if (player.spectator) throw new HalliError('SPECTATOR', '觀戰中不能拍牌');
    if (typeof turn === 'number' && turn !== room.turn) return room; // a slap that left before the next card: it does not count for either
    this.doSlap(room, uid);
    return room;
  }

  private doSlap(room: HalliRoom, uid: string): void {
    const player = room.players.find((p) => p.uid === uid);
    if (!player) return;
    if (room.turn === 0) throw new HalliError('NO_CARD', '還沒出牌');
    if (this.now() < player.cooldownUntil) throw new HalliError('COOLDOWN', '拍錯暫停中');
    if (room.slapped.includes(uid)) throw new HalliError('ALREADY_SLAPPED', '這張牌你已經拍過了');
    room.slapped.push(uid);
    const card = this.currentCard(room)!;
    if (this.isMatch(room)) {
      const place = room.slaps.length + 1;
      const points = PLACE_POINTS[place - 1] ?? 0;
      player.score += points;
      room.slaps.push({ uid, nickname: player.nickname, place, points });
      room.result = points ? `${player.nickname} 第 ${place} 個拍到！+${points} 分` : `${player.nickname} 拍到了，但只有前 3 名得分`;
    } else {
      player.score -= PENALTY;
      player.cooldownUntil = this.now() + COOLDOWN_MS;
      room.result = card.rank === 'JOKER' ? `${player.nickname} 拍到鬼牌！−${PENALTY} 分` : `${player.nickname} 拍錯了！−${PENALTY} 分`;
    }
    this.touch(room);
  }

  /** Deal the next card, or end the game after the last one. */
  private deal(room: HalliRoom): void {
    if (room.turn >= room.deck.length) {
      room.status = 'FINISHED';
      room.nextDealAt = null;
      room.botPlans = [];
      const ranked = this.playing(room);
      const top = Math.max(...ranked.map((p) => p.score));
      const winners = ranked.filter((p) => p.score === top).map((p) => p.nickname);
      room.result = `遊戲結束！${winners.join('、')} 以 ${top} 分獲勝`;
      this.touch(room);
      return;
    }
    room.turn += 1;
    room.slaps = [];
    room.slapped = [];
    room.result = '';
    room.nextDealAt = this.now() + this.dealMs;
    this.planBots(room);
    this.touch(room);
  }

  /** Computer players slap a matching card after a human-like delay; now and then one slaps by mistake. */
  private planBots(room: HalliRoom): void {
    const match = this.isMatch(room);
    const joker = this.currentCard(room)?.rank === 'JOKER';
    const t = this.now();
    room.botPlans = [];
    for (const p of room.players) {
      if (!p.isBot) continue;
      const go = match ? this.rng() < 0.9 : this.rng() < (joker ? 0.08 : 0.04);
      if (go) room.botPlans.push({ uid: p.uid, at: t + 400 + Math.floor(this.rng() * 700) }); // 0.4–1.1 s: inside one card's time
    }
  }

  /** When something happens next in this room on its own (a card, a computer slap); null if nothing will. */
  nextTickAt(room: HalliRoom): number | null {
    if (room.status !== 'PLAYING' || room.nextDealAt === null) return null;
    return Math.min(room.nextDealAt, ...room.botPlans.map((b) => b.at));
  }

  /** Run everything that is due. */
  tick(room: HalliRoom): void {
    if (room.status !== 'PLAYING') return;
    const t = this.now();
    const due = room.botPlans.filter((b) => b.at <= t);
    room.botPlans = room.botPlans.filter((b) => b.at > t);
    for (const b of due) {
      try {
        this.doSlap(room, b.uid);
      } catch (e) {
        if (!(e instanceof HalliError)) throw e;
      }
    }
    if (room.nextDealAt !== null && room.nextDealAt <= t) this.deal(room);
  }

  // ---- what a device sees -----------------------------------------------------------------------

  view(room: HalliRoom, uid: string, isConnected: (sid: string | null) => boolean) {
    const me = room.players.find((p) => p.uid === uid);
    return {
      roomId: room.roomId,
      me: uid,
      hostUid: room.hostUid,
      status: room.status,
      serverNow: this.now(),
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      maxSpectators: MAX_SPECTATORS,
      spectator: !!me?.spectator,
      players: room.players.map((p) => ({
        uid: p.uid, nickname: p.nickname, score: p.score, isBot: p.isBot, isHost: p.uid === room.hostUid, spectator: p.spectator,
        connected: p.isBot || isConnected(p.sid),
      })),
      turn: room.turn,
      totalTurns: room.deck.length || NORMAL_CARDS + 1,
      count: this.currentCount(room),
      card: this.currentCard(room),
      nextDealAt: room.nextDealAt,
      slaps: room.slaps,
      result: room.result,
      cooldownUntil: me?.cooldownUntil ?? 0,
    };
  }

  // ---- recycling ------------------------------------------------------------------------------

  /** Drop closed rooms and rooms nobody has been connected to for a while. */
  sweep(isConnected: (sid: string | null) => boolean, idleMs = ROOM_IDLE_MS): string[] {
    const removed: string[] = [];
    for (const [id, room] of this.rooms) {
      const online = room.players.some((p) => !p.isBot && isConnected(p.sid));
      const idle = !online && this.now() - room.updatedAt >= idleMs;
      if (room.status !== 'CLOSED' && !idle) continue;
      this.rooms.delete(id);
      for (const [sid, b] of this.sessions) if (b.roomId === id) this.sessions.delete(sid);
      removed.push(id);
    }
    return removed;
  }

  // ---- helpers --------------------------------------------------------------------------------

  private newPlayer(uid: string, nickname: string, sid: string | null, isBot: boolean): HalliPlayer {
    return { uid, nickname, sid, isBot, spectator: false, score: 0, cooldownUntil: 0 };
  }

  private touch(room: HalliRoom): void {
    room.updatedAt = this.now();
  }

  private cleanNickname(n: unknown): string {
    const s = typeof n === 'string' ? n.trim() : '';
    if (!s || s.length > 12) throw new HalliError('BAD_NICKNAME', '暱稱需為 1–12 字');
    return s;
  }

  private newUid(): string {
    return 'h_' + randomBytes(6).toString('hex');
  }
}
