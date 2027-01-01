// WebSocket side of 翻牌對對碰 (path /ws/pairgame): the same device cookie as the other games, its own rooms.
import { WebSocket } from 'ws';
import { PairError, PairRooms, type PairRoom } from './rooms.ts';

interface Conn {
  ws: WebSocket;
  sid: string;
}

export class PairHub {
  rooms: PairRooms;
  private conns = new Map<string, Set<Conn>>();
  private timers = new Map<string, NodeJS.Timeout>();
  private sweepTimer: NodeJS.Timeout;
  private roomIdleMs: number | undefined;

  constructor(opts: { sweepMs?: number; roomIdleMs?: number; now?: () => number; rng?: () => number } = {}) {
    this.rooms = new PairRooms({ now: opts.now, rng: opts.rng });
    this.rooms.isConnected = (sid) => this.isConnected(sid);
    this.rooms.onMove = (room, move) => {
      for (const p of this.rooms.spectators(room)) for (const c of this.conns.get(p.sid!) ?? []) this.sendTo(c, { t: 'move', ...move });
    };
    this.roomIdleMs = opts.roomIdleMs;
    this.sweepTimer = setInterval(() => this.sweep(), opts.sweepMs ?? 60_000);
    this.sweepTimer.unref();
  }

  isConnected(sid: string | null): boolean {
    return !!sid && (this.conns.get(sid)?.size ?? 0) > 0;
  }

  sweep(): string[] {
    const removed = this.rooms.sweep(this.roomIdleMs);
    for (const id of removed) {
      const t = this.timers.get(id);
      if (t) clearTimeout(t);
      this.timers.delete(id);
    }
    return removed;
  }

  close(): void {
    clearInterval(this.sweepTimer);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  // ---- connections ------------------------------------------------------------------------------

  attach(ws: WebSocket, sid: string): void {
    const conn: Conn = { ws, sid };
    let set = this.conns.get(sid);
    if (!set) this.conns.set(sid, (set = new Set()));
    set.add(conn);
    this.sendTo(conn, { t: 'hello', serverNow: Date.now() });
    this.sendState(conn);
    const b = this.rooms.binding(sid);
    if (b) this.broadcast(b.room); // the others see this player online again

    ws.on('message', (data) => {
      let msg: any;
      try {
        if ((data as Buffer).length > 4096) throw new Error('too large');
        msg = JSON.parse(String(data));
      } catch {
        return this.sendTo(conn, { t: 'error', code: 'BAD_MESSAGE', message: '訊息格式錯誤' });
      }
      try {
        this.handle(conn, msg);
      } catch (e) {
        if (e instanceof PairError) this.sendTo(conn, { t: 'error', code: e.code, message: e.message, ref: msg?.t });
        else {
          console.error('[pairgame] unexpected error', e);
          this.sendTo(conn, { t: 'error', code: 'INTERNAL', message: '伺服器錯誤' });
        }
      }
    });
    ws.on('close', () => {
      set!.delete(conn);
      if (!set!.size) {
        this.conns.delete(sid);
        const bb = this.rooms.binding(sid);
        if (!bb) return;
        // still in the room (cookie brings them back), shown offline; the round no longer waits for them
        if (this.rooms.checkRoundDone(bb.room)) this.after(bb.room);
        else this.broadcast(bb.room);
      }
    });
  }

  private handle(conn: Conn, msg: any): void {
    const sid = conn.sid;
    const r = this.rooms;
    switch (msg?.t) {
      case 'ping':
        return;
      case 'create':
        return this.after(r.createRoom(sid, msg.nickname).room);
      case 'join': {
        const { room, uid } = r.joinRoom(sid, msg.roomId, msg.nickname, msg.watch === true);
        this.after(room);
        if (msg.watch !== true && room.players.find((p) => p.uid === uid)?.spectator)
          for (const c of this.conns.get(sid) ?? []) this.sendTo(c, { t: 'error', code: 'JOINED_AS_SPECTATOR', message: '玩家已滿，你以觀戰身分加入' });
        return;
      }
      case 'leave': {
        const room = r.leave(sid);
        for (const c of this.conns.get(sid) ?? []) this.sendTo(c, { t: 'state', state: null });
        if (room) {
          if (room.status === 'CLOSED') this.sweep();
          else this.after(room);
        }
        return;
      }
      case 'addBot':
        return this.after(r.addBot(sid));
      case 'setSpectator':
        return this.after(r.setSpectator(sid, msg.uid, msg.on));
      case 'start':
        return this.after(r.start(sid));
      case 'setTheme':
        return this.after(r.setTheme(sid, msg.theme));
      case 'try': {
        const { room, match } = r.tryPair(sid, msg);
        if (match) this.after(room); // a miss changes nothing for the other players (spectators got a `move`)
        return;
      }
      default:
        throw new PairError('UNKNOWN_MESSAGE', '未知的訊息');
    }
  }

  // ---- sending ----------------------------------------------------------------------------------

  private sendTo(conn: Conn, payload: unknown): void {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify(payload));
  }

  private sendState(conn: Conn): void {
    const b = this.rooms.binding(conn.sid);
    this.sendTo(conn, { t: 'state', state: b ? this.rooms.view(b.room, b.uid) : null });
  }

  broadcast(room: PairRoom): void {
    for (const p of room.players) {
      if (!p.sid) continue;
      const view = this.rooms.view(room, p.uid);
      for (const c of this.conns.get(p.sid) ?? []) this.sendTo(c, { t: 'state', state: view });
    }
  }

  private after(room: PairRoom): void {
    this.schedule(room);
    this.broadcast(room);
  }

  /** One timer per room: the next phase or the next computer move, whichever comes first. */
  private schedule(room: PairRoom): void {
    const old = this.timers.get(room.roomId);
    if (old) clearTimeout(old);
    this.timers.delete(room.roomId);
    const at = this.rooms.nextTickAt(room);
    if (at === null) return;
    this.timers.set(
      room.roomId,
      setTimeout(() => {
        this.timers.delete(room.roomId);
        this.rooms.tick(room);
        this.after(room);
      }, Math.max(0, at - Date.now())),
    );
  }
}
