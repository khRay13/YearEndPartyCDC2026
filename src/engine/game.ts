import { createDeck, judgeShot, shuffle } from './cards.ts';
import type { Card, Rng, ShotResult } from './cards.ts';

export const INITIAL_CHIPS = 100_000;
export const CHIP_UNIT = 100;
export const MIN_BET = 100;
/** 底注: every player still in pays this when a round starts with an empty pot (spec 5.4a). */
export const ANTE = 1_000;
/** Computer boldness: 1 保守, 2 普通 (default), 3 大膽 (spec 8.2). */
export type Boldness = 1 | 2 | 3;
export const DEFAULT_BOLDNESS: Boldness = 2;
/** betShare: part of the player's chips put on an attractive gate; shootAt: smallest hit chance worth shooting. */
export const BOLDNESS_PROFILE: Record<Boldness, { betShare: [number, number]; shootAt: number }> = {
  1: { betShare: [0.01, 0.03], shootAt: 0.45 },
  2: { betShare: [0.02, 0.06], shootAt: 0.33 },
  3: { betShare: [0.05, 0.15], shootAt: 0.25 },
};
/** The four chip denominations, smallest first. */
export const CHIP_VALUES = [100, 1_000, 10_000, 100_000] as const;
/** Only the two smallest chips can ever be locked, so the minimum bet never goes above 10,000. */
export const MAX_LOCKED_CHIPS = 2;
/**
 * Chip locking (spec 4.3.1). As the deck gets used up the smallest chip still allowed is locked, so the pot grows
 * faster and nobody drags a long round out with tiny bets. Thresholds are the % of the deck already out (gate and
 * flipped cards) at the moment of betting; the 10,000 and 100,000 chips are never locked.
 *
 * Why so low: a round ends on every HIT or COLLISION, so rounds are short (about 2.6 cards flipped on average;
 * simulated over 3.9M rounds, only 2.3% of bets happen with 25% of the deck gone, 0.8% at 30%, 0.1% at 40%).
 * Steps like 25/50/75 would barely trigger. 15/20 affects ~13% / ~5% of all bets.
 */
export const CHIP_LOCK_AT_PERCENT = [15, 20] as const;

/**
 * Lock thresholds per deck count. With two decks the same round still flips ~2.6 cards, but a card is only half
 * as many percent of the deck, so the percentages are scaled to keep the same share of bets affected
 * (see the simulation notes in SPEC 4.3.1).
 */
export const CHIP_LOCK_AT_PERCENT_BY_DECKS: Record<number, readonly number[]> = {
  1: CHIP_LOCK_AT_PERCENT,
  2: [7.5, 10],
};
/** The host picks one of these in the waiting room (default 1 deck = 52 cards, 2 decks = 104). */
export const DECK_OPTIONS = [1, 2] as const;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 12;
/**
 * How many standard 52-card decks are shuffled together. The game is played with ONE (52 cards): two decks
 * (104) were tried and made the pace too slow. Everything else derives from this constant.
 */
export const DECK_COPIES = 1;
export const DECK_SIZE = 52 * DECK_COPIES;
/** Rounds to the nearest multiple of 100 (exact ties round up). */
export function roundTo100(amount: number): number {
  return Math.floor(amount / 100 + 0.5) * 100;
}
/** A 窄門 (narrow gate) has exactly one rank strictly between the posts, e.g. 7 and 9. */
export const NARROW_GATE_SPAN = 2;

/**
 * Half of an amount, rounded to the nearest multiple of 100 (exact ties round up).
 * Used for the dealer's reduced collision payment and the dealer's narrow-gate bonus.
 */
export function halfPot100(amount: number): number {
  return Math.floor(amount / 200 + 0.5) * 100;
}

export type Action = 'SHOOT' | 'PASS';
export type TurnResult = ShotResult | 'PASS';

export class GameError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'GameError';
    this.code = code;
  }
}

export interface PlayerStats {
  hit: number;
  miss: number;
  collision: number;
  pass: number;
  autoPlay: number;
  allIn: number;
  totalBet: number;
}

export interface PlayerState {
  uid: string;
  nickname: string;
  chips: number;
  eliminated: boolean;
  /** Final rank, set at elimination (or to 1 for the winner). */
  rank: number | null;
  lastAction: Action | null;
  stats: PlayerStats;
}

/** The antes collected when a round started on an empty pot, and who could not afford to stay. */
export interface AnteRecord {
  total: number;
  paid: { uid: string; paid: number }[];
  eliminated: string[];
}

export interface TurnRecord {
  turnId: number;
  roundNumber: number;
  uid: string;
  bet: number;
  action: Action;
  thirdCard: Card | null;
  result: TurnResult;
  extraPayment: number;
  potAfter: number;
  isAuto: boolean;
  isAllIn: boolean;
  eliminated: boolean;
  /** Gate cards in force when this turn was played (the live gate may change after it). */
  gate: [Card, Card];
  /** Pot after the shot was settled (what players watched; e.g. grown by a collision payment). */
  potSettled: number;
  /** Dealer for the round that follows this turn (differs from dealerUid when the seat changed). */
  nextDealerUid: string;
  /** 0.5 when the dealer collided (pays half the pot, to the nearest 100), otherwise 1 (the full pot). */
  extraMultiplier: 1 | 0.5;
  /** The hit landed on a narrow gate (posts differ by exactly 2). */
  narrowGate: boolean;
  /** Extra chips the dealer paid the shooter for hitting the dealer's narrow gate (0 if none). */
  dealerBonus: number;
  /** The dealer hit a narrow gate: half the pot is collected from the other players, split evenly (spec 7.2.2). */
  lootShare: number;
  dealerLoot: number;
  lootFrom: { uid: string; paid: number }[];
  /** Players knocked out because they could not pay their share. */
  lootEliminated: string[];
  /** Dealer's chips after that bonus, and whether paying it knocked the dealer out. */
  dealerChipsSettled: number;
  dealerEliminated: boolean;
  /** The player's chips right after placing the bet / after the shot was settled (before any dealer payout). */
  chipsAfterBet: number;
  chipsSettled: number;
  /** Dealer in force during this turn. */
  dealerUid: string;
  /** Pot right after this turn's bet, before the shot was settled (what players saw at stake). */
  potAfterBet: number;
  /** True when this turn ended the round (HIT / COLLISION / deck exhausted) and a new one began. */
  roundEnded: boolean;
  /** Antes for the round that started after this turn; null when none were due. */
  ante: AnteRecord | null;
}

export interface GameOptions {
  rng?: Rng;
  /** Who deals first (the room host). Dealers then rotate in seat order each round. */
  dealerUid?: string;
  /** Override shuffling (tests). Receives a fresh ordered deck; first element is drawn first. */
  shuffler?: (deck: Card[]) => Card[];
  /** Override the chip-lock thresholds in % of the deck used (tests pass [] to turn locking off). */
  chipLockAtPercent?: readonly number[];
  /** How many 52-card decks are shuffled together: 1 (default) or 2. */
  deckCopies?: number;
  /** Whether two posts of consecutive rank (8 and 9) may be dealt. Default true; false redraws them. */
  allowConsecutive?: boolean;
}

export interface GameSnapshot {
  deckCopies?: number;
  allowConsecutive?: boolean;
  players: PlayerState[];
  order: string[];
  status: 'PLAYING' | 'FINISHED';
  pot: number;
  roundNumber: number;
  deck: Card[];
  gate: [Card, Card];
  history: TurnRecord[];
  eliminationOrder: string[];
  dealerUid: string;
  turn: CurrentTurn;
  turnIdx: number;
  turnCounter: number;
}

interface CurrentTurn {
  uid: string;
  bet: number | null;
  betIsAuto: boolean;
}

export class Game {
  players: PlayerState[];
  order: string[];
  status: 'PLAYING' | 'FINISHED' = 'PLAYING';
  pot = 0;
  roundNumber = 0;
  deck: Card[] = [];
  gate: [Card, Card];
  history: TurnRecord[] = [];
  /** Uids in order of elimination (first eliminated first). */
  eliminationOrder: string[] = [];
  turn: CurrentTurn;
  /** 莊家: collects the pot whenever a round ends without a HIT. */
  dealerUid: string;

  private rng: Rng;
  private chipLockAt: readonly number[] = CHIP_LOCK_AT_PERCENT;
  /** 52-card decks shuffled together this game (1 or 2). */
  deckCopies = 1;
  /** Consecutive-rank gates are dealt (true) or redrawn (false). */
  allowConsecutive = true;
  private shuffler: (deck: Card[]) => Card[];
  private turnIdx = 0;
  private turnCounter = 0;

  constructor(players: { uid: string; nickname: string }[], opts: GameOptions = {}) {
    if (players.length < MIN_PLAYERS) throw new GameError('NOT_ENOUGH_PLAYERS', '至少需要 2 位玩家');
    if (players.length > MAX_PLAYERS) throw new GameError('TOO_MANY_PLAYERS', '最多 12 位玩家');
    if (new Set(players.map((p) => p.uid)).size !== players.length) {
      throw new GameError('DUPLICATE_UID', 'UID 不可重複');
    }
    this.rng = opts.rng ?? Math.random;
    const copies = opts.deckCopies ?? 1;
    if (!(DECK_OPTIONS as readonly number[]).includes(copies)) throw new GameError('BAD_DECK', '牌組只能是 1 副或 2 副');
    this.deckCopies = copies;
    this.allowConsecutive = opts.allowConsecutive ?? true;
    this.chipLockAt = opts.chipLockAtPercent ?? CHIP_LOCK_AT_PERCENT_BY_DECKS[copies]!;
    this.shuffler = opts.shuffler ?? ((d) => shuffle(d, this.rng));
    this.players = players.map((p) => ({
      uid: p.uid,
      nickname: p.nickname,
      chips: INITIAL_CHIPS,
      eliminated: false,
      rank: null,
      lastAction: null,
      stats: { hit: 0, miss: 0, collision: 0, pass: 0, autoPlay: 0, allIn: 0, totalBet: 0 },
    }));
    this.order = players.map((p) => p.uid);
    if (opts.dealerUid && !this.order.includes(opts.dealerUid)) throw new GameError('UNKNOWN_PLAYER', '莊家不在玩家名單');
    this.dealerUid = opts.dealerUid ?? this.order[0]!;
    this.gate = this.startRound();
    // The dealer (the room host) plays first.
    this.collectAnte(); // nobody can go broke here: everyone starts with far more than the ante
    this.turnIdx = this.order.indexOf(this.dealerUid);
    this.turn = { uid: this.dealerUid, bet: null, betIsAuto: false };
  }

  /**
   * Who is up after the current turn: the next seat, except that a collision ends the round and the next dealer
   * opens instead.
   */
  nextUids(): { next: string; onCollision: string } {
    return { next: this.seatAfter(this.order[this.turnIdx]!), onCollision: this.seatAfter(this.dealerUid) };
  }

  /** Chance of a hit on the current gate, judged from the cards everybody has seen (never from the deck). */
  hitChance(): number {
    const left = new Array<number>(14).fill(4 * this.deckCopies);
    const seen = [...this.gate];
    for (const r of this.history) if (r.roundNumber === this.roundNumber && r.thirdCard) seen.push(r.thirdCard);
    for (const c of seen) left[c.rank]!--;
    let hit = 0;
    let all = 0;
    for (let rank = 1; rank <= 13; rank++) {
      all += left[rank]!;
      if (judgeShot(this.gate[0].rank, this.gate[1].rank, rank as Card['rank']) === 'HIT') hit += left[rank]!;
    }
    return all > 0 ? hit / all : 0;
  }

  get currentUid(): string {
    return this.turn.uid;
  }

  get remainingCards(): number {
    return this.deck.length;
  }

  /** Total cards in this game's deck: 52 per deck. */
  get deckSize(): number {
    return 52 * this.deckCopies;
  }

  /** % of the deck already out of the box (gate, discarded gate tries and flipped cards). */
  get deckUsedPercent(): number {
    return ((this.deckSize - this.deck.length) / this.deckSize) * 100;
  }

  /** How many of the smallest chips are locked right now (0..2). */
  get lockedChipCount(): number {
    const used = this.deckUsedPercent;
    return Math.min(MAX_LOCKED_CHIPS, this.chipLockAt.filter((t) => used >= t).length);
  }

  /** The chips that are locked right now, smallest first. */
  get lockedChips(): number[] {
    return CHIP_VALUES.slice(0, this.lockedChipCount);
  }

  /** The smallest chip still allowed: every bet must be a multiple of it (unless it is an All-in). */
  get minChip(): number {
    return CHIP_VALUES[this.lockedChipCount]!;
  }

  /** Id of the turn currently awaiting action (monotonic; used for de-duplication). */
  get currentTurnId(): number {
    return this.turnCounter + 1;
  }

  /** Serializable snapshot (includes the secret deck: server-side persistence only). */
  snapshot(): GameSnapshot {
    return structuredClone({
      deckCopies: this.deckCopies,
      allowConsecutive: this.allowConsecutive,
      players: this.players,
      order: this.order,
      status: this.status,
      pot: this.pot,
      roundNumber: this.roundNumber,
      deck: this.deck,
      gate: this.gate,
      history: this.history,
      eliminationOrder: this.eliminationOrder,
      dealerUid: this.dealerUid,
      turn: this.turn,
      turnIdx: this.turnIdx,
      turnCounter: this.turnCounter,
    });
  }

  static restore(s: GameSnapshot, opts: GameOptions = {}): Game {
    const g = Object.create(Game.prototype) as Game;
    const d = structuredClone(s);
    g.rng = opts.rng ?? Math.random;
    g.shuffler = opts.shuffler ?? ((deck) => shuffle(deck, g.rng));
    Object.assign(g, d);
    g.allowConsecutive = d.allowConsecutive ?? true;
    g.deckCopies = d.deckCopies ?? 1; // snapshots from before the deck option existed were single-deck
    g.chipLockAt = opts.chipLockAtPercent ?? CHIP_LOCK_AT_PERCENT_BY_DECKS[g.deckCopies]!;
    g.dealerUid ??= g.order[0]!;
    return g;
  }

  /** Consistency checks (spec 15.2/15.3). Returns a list of problems; empty = healthy. */
  checkIntegrity(): string[] {
    const problems: string[] = [];
    const expected = this.players.length * INITIAL_CHIPS;
    if (this.totalChips !== expected) problems.push(`chips not conserved: ${this.totalChips} != ${expected}`);
    if (this.pot < 0) problems.push('negative pot');
    for (const p of this.players) {
      if (p.chips < 0) problems.push(`negative chips: ${p.uid}`);
      if (p.chips % CHIP_UNIT !== 0) problems.push(`chips not multiple of 100: ${p.uid}`);
    }
    // Two decks: every suit+rank may appear at most twice among the cards still in the deck + the gate.
    const counts = new Map<string, number>();
    for (const c of [...this.deck, ...this.gate]) counts.set(c.suit + c.rank, (counts.get(c.suit + c.rank) ?? 0) + 1);
    for (const [k, n] of counts) if (n > this.deckCopies) problems.push(`card ${k} appears ${n} times (max ${this.deckCopies})`);
    if (this.deck.length > this.deckSize - 2) problems.push('deck too large');
    if (this.gate[0].rank === this.gate[1].rank) problems.push('gate cards equal rank');
    return problems;
  }

  player(uid: string): PlayerState {
    const p = this.players.find((x) => x.uid === uid);
    if (!p) throw new GameError('UNKNOWN_PLAYER', '玩家不存在');
    return p;
  }

  /** Total chips in play (players + pot); constant over the whole match. */
  get totalChips(): number {
    return this.players.reduce((s, p) => s + p.chips, 0) + this.pot;
  }

  /** Final ranking, best first. Only meaningful once FINISHED. */
  ranking(): { uid: string; nickname: string; rank: number; chips: number }[] {
    return this.players
      .filter((p) => p.rank !== null)
      .map((p) => ({ uid: p.uid, nickname: p.nickname, rank: p.rank!, chips: p.chips }))
      .sort((a, b) => a.rank - b.rank);
  }

  // ---- player actions ----------------------------------------------------

  placeBet(uid: string, amount: number, isAuto = false): void {
    this.assertTurn(uid);
    if (this.turn.bet !== null) throw new GameError('BET_ALREADY_PLACED', '本回合已下注');
    const p = this.player(uid);
    if (!Number.isInteger(amount) || amount < MIN_BET) throw new GameError('BET_TOO_LOW', '最低下注 100');
    if (amount % CHIP_UNIT !== 0) throw new GameError('BET_NOT_MULTIPLE', '下注金額須為 100 的倍數');
    if (amount > p.chips) throw new GameError('BET_EXCEEDS_CHIPS', '下注超過持有籌碼');
    // Locked chips cannot be used, so a bet must be made of the chips still open, i.e. be a multiple of the
    // smallest open chip. All-in is always allowed, whatever the chips add up to.
    const min = this.minChip;
    if (amount !== p.chips && (amount < min || amount % min !== 0)) {
      throw new GameError('BET_CHIP_LOCKED', `目前最小籌碼為 ${min}，下注須為 ${min} 的倍數（或 All-in）`);
    }
    p.chips -= amount;
    this.pot += amount;
    p.stats.totalBet += amount;
    this.turn.bet = amount;
    this.turn.betIsAuto = isAuto;
  }

  decide(uid: string, action: Action, isAuto = false): TurnRecord {
    this.assertTurn(uid);
    if (this.turn.bet === null) throw new GameError('BET_REQUIRED', '必須先下注');
    const p = this.player(uid);
    if (action === 'PASS' && p.lastAction === 'PASS') {
      throw new GameError('CONSECUTIVE_PASS', '上一回合已 PASS，本回合必須射龍門');
    }
    const bet = this.turn.bet;
    const potAfterBet = this.pot;
    const chipsAfterBet = p.chips;
    const dealerAtTurn = this.dealerUid;
    const isDealer = uid === dealerAtTurn;
    const auto = isAuto || this.turn.betIsAuto;
    const isAllIn = p.chips === 0;
    let thirdCard: Card | null = null;
    let result: TurnResult = 'PASS';
    let extra = 0;
    let extraMultiplier: 1 | 0.5 = 1;
    let narrowGate = false;
    let dealerBonus = 0;
    let lootShare = 0;
    let dealerLoot = 0;
    const lootFrom: { uid: string; paid: number }[] = [];

    if (action === 'PASS') {
      p.stats.pass++;
    } else {
      thirdCard = this.deck.shift()!;
      result = judgeShot(this.gate[0].rank, this.gate[1].rank, thirdCard.rank);
      if (result === 'HIT') {
        p.chips += this.pot;
        this.pot = 0;
        p.stats.hit++;
        // 窄門: when a non-dealer hits a narrow gate the dealer pays them half the pot on top (spec 7.2.1).
        narrowGate = Math.abs(this.gate[0].rank - this.gate[1].rank) === NARROW_GATE_SPAN;
        if (narrowGate && !isDealer) {
          const dealer = this.player(dealerAtTurn);
          dealerBonus = Math.min(halfPot100(potAfterBet), dealer.chips);
          dealer.chips -= dealerBonus;
          p.chips += dealerBonus;
        } else if (narrowGate && isDealer) {
          // The dealer hit a narrow gate: half the pot he wins is collected from the other players, split evenly
          // and rounded to 100 (spec 7.2.2). Someone who cannot pay their share pays everything they have.
          const di = this.order.indexOf(dealerAtTurn);
          const seatsAfterDealer = [...this.order.slice(di + 1), ...this.order.slice(0, di)];
          const others = seatsAfterDealer.map((u) => this.player(u)).filter((x) => !x.eliminated);
          if (others.length > 0) {
            lootShare = roundTo100(halfPot100(potAfterBet) / others.length);
            for (const o of others) {
              const paid = Math.min(lootShare, o.chips);
              o.chips -= paid;
              p.chips += paid;
              dealerLoot += paid;
              lootFrom.push({ uid: o.uid, paid });
            }
          }
        }
      } else if (result === 'MISS') {
        p.stats.miss++;
      } else {
        // A collision costs the full pot; a collision by the dealer costs only half of it, rounded to the
        // nearest 100 (spec 7.4.1). Never more than the player holds.
        extraMultiplier = isDealer ? 0.5 : 1;
        const owed = isDealer ? halfPot100(this.pot) : this.pot;
        extra = Math.min(owed, p.chips);
        p.chips -= extra;
        this.pot += extra;
        p.stats.collision++;
      }
    }
    p.lastAction = action;
    if (auto) p.stats.autoPlay++;
    if (isAllIn) p.stats.allIn++;

    const chipsSettled = p.chips;
    const dealerChipsSettled = this.player(dealerAtTurn).chips;

    // Elimination is judged only after settlement (spec 6.4 / 10.1). The dealer can also be knocked out
    // by paying the narrow-gate bonus.
    let eliminated = false;
    let dealerEliminated = false;
    if (p.chips === 0) {
      this.eliminate(p);
      eliminated = true;
    }
    const dealerPlayer = this.player(dealerAtTurn);
    if (dealerPlayer.chips === 0 && !dealerPlayer.eliminated) {
      this.eliminate(dealerPlayer);
      dealerEliminated = true;
    }
    const lootEliminated: string[] = [];
    for (const l of lootFrom) {
      const o = this.player(l.uid);
      if (o.chips === 0 && !o.eliminated) {
        this.eliminate(o);
        lootEliminated.push(o.uid);
      }
    }

    // Round end: HIT (shooter took the pot), COLLISION (pot kept for the next round) or deck exhausted
    // (pot kept too). Whatever ended it, the deal passes to the next player in seat order (spec 7.6).
    const roundEnded = result === 'HIT' || result === 'COLLISION' || this.deck.length === 0;
    const potSettled = this.pot;
    // A dealer who is out cannot keep the seat: it passes on at once, unless the round ends now (that rotates).
    if (this.player(this.dealerUid).eliminated && !roundEnded) this.advanceDealer();

    const record: TurnRecord = {
      turnId: ++this.turnCounter,
      roundNumber: this.roundNumber,
      uid,
      bet,
      action,
      thirdCard,
      result,
      extraPayment: extra,
      extraMultiplier,
      narrowGate,
      lootShare,
      dealerLoot,
      lootFrom,
      lootEliminated,
      dealerBonus,
      dealerChipsSettled,
      dealerEliminated,
      nextDealerUid: this.dealerUid,
      potAfter: this.pot,
      potSettled,
      chipsAfterBet,
      chipsSettled,
      dealerUid: dealerAtTurn,
      potAfterBet,
      isAuto: auto,
      isAllIn,
      eliminated,
      gate: [this.gate[0], this.gate[1]],
      roundEnded: false,
      ante: null,
    };
    record.roundEnded = roundEnded && !(this.players.filter((x) => !x.eliminated).length <= 1);
    this.history.push(record);
    // After a collision (or an exhausted deck) the new dealer opens the next round; after a HIT play simply
    // continues in turn order.
    record.ante = this.afterTurn(roundEnded, result !== 'HIT');
    record.nextDealerUid = this.dealerUid; // dealer for the round that follows this turn
    return record;
  }

  /**
   * Computer play for the current player (offline / timeout / kicked / bot), as bold as asked (spec 8).
   * Keeps an already-placed bet. A gate not worth shooting gets the smallest bet (it is lost on PASS anyway).
   */
  autoPlay(boldness: Boldness = DEFAULT_BOLDNESS): TurnRecord {
    const uid = this.turn.uid;
    const p = this.player(uid);
    const { betShare, shootAt } = BOLDNESS_PROFILE[boldness];
    const chance = this.hitChance();
    const worth = chance >= shootAt;
    if (this.turn.bet === null) {
      const min = this.minChip;
      let amount = min;
      if (worth) {
        const share = betShare[0] + this.rng() * (betShare[1] - betShare[0]);
        amount = Math.max(min, Math.floor((p.chips * share) / min) * min);
        // a bold computer now and then pushes everything onto a very good gate
        if (boldness === 3 && chance >= 0.6 && this.rng() < 0.2) amount = p.chips;
      }
      this.placeBet(uid, Math.min(amount, p.chips), true);
    }
    const action: Action = p.lastAction === 'PASS' || worth ? 'SHOOT' : 'PASS';
    return this.decide(uid, action, true);
  }

  // ---- internals ---------------------------------------------------------

  private assertTurn(uid: string): void {
    if (this.status !== 'PLAYING') throw new GameError('GAME_FINISHED', '遊戲已結束');
    const p = this.player(uid);
    if (p.eliminated) throw new GameError('ELIMINATED', '玩家已淘汰');
    if (uid !== this.turn.uid) throw new GameError('NOT_YOUR_TURN', '尚未輪到該玩家');
  }

  private finishIfDecided(): boolean {
    const alive = this.players.filter((p) => !p.eliminated);
    if (alive.length > 1) return false;
    this.status = 'FINISHED';
    if (alive[0]) alive[0].rank = 1;
    return true;
  }

  private seatAfter(uid: string): string {
    const n = this.order.length;
    let i = this.order.indexOf(uid);
    for (let k = 0; k < n; k++) {
      i = (i + 1) % n;
      if (!this.player(this.order[i]!).eliminated) break;
    }
    return this.order[i]!;
  }

  /**
   * Every player still in pays the ante into the pot. Whoever would have nothing left pays all they have and is out
   * (poorest first, so they rank lowest). If nobody can afford it, the richest is excused and wins.
   */
  private collectAnte(): AnteRecord {
    const alive = this.players.filter((p) => !p.eliminated).sort((a, b) => a.chips - b.chips);
    const excused = alive.every((p) => p.chips <= ANTE) ? alive[alive.length - 1] : undefined;
    const ante: AnteRecord = { total: 0, paid: [], eliminated: [] };
    for (const p of alive) {
      if (p === excused) continue;
      const paid = Math.min(ANTE, p.chips);
      p.chips -= paid;
      this.pot += paid;
      ante.total += paid;
      ante.paid.push({ uid: p.uid, paid });
    }
    for (const p of alive) {
      if (p === excused || p.chips > 0) continue;
      this.eliminate(p);
      ante.eliminated.push(p.uid);
    }
    return ante;
  }

  private afterTurn(roundEnded: boolean, dealerOpens = false): AnteRecord | null {
    if (this.finishIfDecided()) return null;
    let ante: AnteRecord | null = null;
    // Settlement is done: the deal passes on, cards are collected and reshuffled, a new gate is revealed.
    if (roundEnded) {
      this.advanceDealer();
      this.gate = this.startRound();
      // only an empty pot needs seeding: a pot kept after a collision carries the new round as it is
      if (this.pot === 0) ante = this.collectAnte();
      if (this.finishIfDecided()) return ante;
      if (this.player(this.dealerUid).eliminated) this.advanceDealer();
      if (dealerOpens) {
        this.turnIdx = this.order.indexOf(this.dealerUid);
        this.turn = { uid: this.dealerUid, bet: null, betIsAuto: false };
        return ante;
      }
    }
    do {
      this.turnIdx = (this.turnIdx + 1) % this.order.length;
    } while (this.player(this.order[this.turnIdx]!).eliminated);
    this.turn = { uid: this.order[this.turnIdx]!, bet: null, betIsAuto: false };
    return ante;
  }

  private eliminate(pl: PlayerState): void {
    pl.eliminated = true;
    pl.rank = this.players.filter((x) => !x.eliminated).length + 1;
    this.eliminationOrder.push(pl.uid);
  }

  /** Dealer rotates to the next remaining player in seat order. */
  private advanceDealer(): void {
    const n = this.order.length;
    let i = this.order.indexOf(this.dealerUid);
    for (let k = 0; k < n; k++) {
      i = (i + 1) % n;
      if (!this.player(this.order[i]!).eliminated) {
        this.dealerUid = this.order[i]!;
        return;
      }
    }
  }

  /**
   * Shuffle a fresh deck and draw two gate cards (spec 5.4). Only equal ranks are thrown away and redrawn.
   * Consecutive ranks (8 and 9: two posts and no goal between them) are allowed by default (the host can switch
   * that off in the waiting room, then they are redrawn too): nobody can hit,
   * so such a round only ends in a miss or a collision, and the pot can be pumped up to wipe out whoever
   * collides.
   */
  private startRound(): [Card, Card] {
    this.roundNumber++;
    this.deck = this.shuffler(createDeck(this.deckCopies));
    for (;;) {
      const a = this.deck.shift();
      const b = this.deck.shift();
      if (!a || !b) throw new GameError('DECK_EXHAUSTED', '牌堆不足以建立龍門');
      if (a.rank === b.rank) continue;
      if (!this.allowConsecutive && Math.abs(a.rank - b.rank) === 1) continue;
      return [a, b];
    }
  }
}
