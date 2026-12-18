import {
    _decorator, Component, Node, SpriteFrame, ImageAsset, AudioClip, AudioSource, resources, tween, Tween,
    Vec3, view, ResolutionPolicy, sys, Label, VerticalTextAlignment, HorizontalTextAlignment, Sprite, Graphics, UITransform, EditBox, UIOpacity,
} from 'cc';
import {
    MONSTERS, CHARACTERS, TYPE_NAME, WINGED, Card, CardType, Declared, Monster, Player, GameState, BoardEntry,
    declareLabel, cardLabel, shortLabel, isLie, cardImgPath, monsterCardPath, monsterCharPath, charPath,
    shuffle, rand, freshHand, sortHand, calcPower, publicEstimate, PowerResult, aiDecideTurn, aiDecideChallenge,
    aiDecideAttitude, finalTotal,
} from './GameData';
import {
    hex, mkNode, size, anchor, drawRound, panel, label, sprite, spriteH, setSpriteH, opacity, blockInput,
    Btn, STYLE, BtnStyle, onTap, clearChildren, worldPos, toLocal, FONT, editBox,
} from './UIKit';
import { DungeonEvent, DungeonView, MONSTER_COUNT } from './DungeonRules';
import {
    NetRoom, PublicRoom, createRoomCode, fetchPublicRooms, forgetSeatRoom, invitedRoom, lastSeatRoom, rememberRoom, roomLink, validRoomCode,
} from './DungeonNet';

const { ccclass } = _decorator;

const DESIGN_W = 1920, DESIGN_H = 1080;
const LOBBY_URL = 'https://bow-capybara.ow-apybara.workers.dev/';
const PREFS_KEY = 'capybara-dungeon-setup-v1';
const MUSIC_VOLUME = 0.35, MUSIC_FADE = 0.8;

type Slot = 'left' | 'tl' | 'tr' | 'right';
const SEAT_SLOTS: Record<number, Slot[]> = { 2: ['left', 'right'], 3: ['left', 'tl', 'right'], 4: ['left', 'tl', 'tr', 'right'] };
// seat (cushion) positions in design space, measured from the 16:9 scene art
const SLOT_POS: Record<Slot, [number, number, number]> = {
    left: [-600, -150, 230], tl: [-300, 45, 190], tr: [370, 45, 190], right: [620, -150, 230],
};
const YOU_POS: [number, number, number] = [-115, -350, 200];

const EXPR_BADGE: Record<string, string> = {
    proud: '⭐', happy: '💖', celebrate: '🎉', laugh: '😆', expect: '💖', sneaky: '😏',
    surprised: '❗', sweat: '💧', embarrassed: '💦', cry: '😭', sad: '💧', calm: '',
};

const ZONE_STYLE: Record<CardType, { name: string; short: string; fill: string; stroke: string; bar: string }> = {
    sword: { name: '文具寶劍區', short: '寶劍', fill: '#8c2f25', stroke: '#f0a184', bar: '#ef6a50' },
    computer: { name: '魔法電腦區', short: '電腦', fill: '#24508a', stroke: '#8fc4f0', bar: '#5c9cf0' },
    leave: { name: '假單區', short: '假單', fill: '#3f6e32', stroke: '#b5e09a', bar: '#7fd062' },
};
const ZONE_TYPES: CardType[] = ['sword', 'computer', 'leave'];
// table zones: three wide trays under the monster
const ZONE_W = 300, ZONE_H = 160, ZONE_GAP = 316, ZONE_Y = -132;
// your hand (bottom middle) and the action dock (bottom right)
const HAND_X = 232, HAND_Y = -404, CARD_W = 160, CARD_H = 224, HAND_MAX_W = 560;
const DOCK_X = 722, DOCK_W = 436;

function signed(v: number) { return v > 0 ? '+' + v : v < 0 ? '−' + (-v) : '0'; }

function sleep(ms: number): Promise<void> { return new Promise(r => setTimeout(r, ms)); }

interface SeatView {
    pid: number; slot: Slot | 'you'; root: Node; body: Node; charSpr: Sprite; glow: Node;
    bubble: Node; bubbleLbl: Label; bubbleTimer?: any; thinking: Label; expr: Label; bankrupt: Node;
    fan: Node | null; nameLbl: Label | null; chips: Node | null;
    closerRing: Node; closerTag: Node;
}
interface ZoneView { type: CardType; root: Node; count: Label; total: Label; pile: Node; older: string; }
/** One seat's part in a settled round, for the per-person score list. */
interface SettlePerson { name: string; closer: boolean; attitude: 'support' | 'scoff' | null; }
interface Overlay { root: Node; paper: Node; }

@ccclass('DungeonGame')
export class DungeonGame extends Component {
    /* ---------- assets ---------- */
    private frames: Record<string, SpriteFrame> = {};
    private clips: Record<string, AudioClip> = {};

    /* ---------- state ---------- */
    private G: GameState | null = null;
    private gameToken = 0;
    private selChar = 0;
    private setupCount = 4;
    private nickname = '柚子';
    private ui = {
        selected: -1, declare: null as Declared | null, humanTurnResolve: null as ((v: any) => void) | null,
        confirmClose: false, countdownLeft: 0, countdownResolve: null as ((v: boolean) => void) | null,
    };

    /* ---------- nodes ---------- */
    private root!: Node;
    private seatLayer!: Node;
    private tableLayer!: Node;
    private youLayer!: Node;
    private hudLayer!: Node;
    private fxLayer!: Node;
    private overlayLayer!: Node;
    private seatViews: Record<number, SeatView> = {};
    private youSeat: SeatView | null = null;
    private zones: Record<string, ZoneView> = {};
    private monsterRoot!: Node; private monsterBody!: Node; private monsterSpr!: Sprite;
    private monsterAura!: Node; private monsterSweat!: Label; private monsterStars!: Label;
    private monsterMid = '';
    private infoName!: Node; private infoRule!: Label; private infoDeck!: Label;
    private infoPanel!: Node; private closeBanner!: Node;
    private eqRow!: Node; private eqBar!: Graphics; private eqNote!: Label;
    private votePanel!: Node;
    /** While it's your turn to vote: what a click on 力挺/訕笑 does. */
    private votePick: ((v: 'support' | 'scoff') => void) | null = null;
    /** Your vote this round (kept here too, since online views hide unrevealed votes). */
    private myVote: 'support' | 'scoff' | null = null;
    private bannerTitle!: Label; private bannerPill!: Label;
    private hand!: Node; private youLine!: Node;
    private statusLbl!: Label; private countdown!: Node; private countdownFill!: Graphics;
    private declareRow!: Node; private actionRow!: Node;
    private toastNode!: Node; private toastTimer: any = null;
    private logPanel!: Node; private logLbl!: Label; private logLines: string[] = [];
    private soundBtn!: Btn;

    private ovSetup!: Overlay; private ovRules!: Overlay; private ovReveal!: Overlay; private ovEnlarge!: Overlay;
    private ovSettle!: Overlay; private ovFinal!: Overlay;
    private setupRefs: any = {};
    private revealDone: (() => void) | null = null;
    private musicPending: Record<string, boolean> = {};

    /* ---------- audio ---------- */
    private soundOn = true;
    private musicUnlocked = false;
    private musicDesired = 'theme';
    private music: Record<string, AudioSource> = {};
    private audioCtx: any = null;

    /* =========================================================== */
    onLoad() {
        view.setDesignResolutionSize(DESIGN_W, DESIGN_H, ResolutionPolicy.SHOW_ALL);
        this.root = mkNode('Game', this.node, DESIGN_W, DESIGN_H);
        const loading = label(this.root, '溫泉桌台準備中…', 40, '#ffe9bd', 0, 0, { bold: true });
        this.loadAssets(p => { loading.string = '溫泉桌台準備中… ' + Math.round(p * 100) + '%'; }).then(() => {
            loading.node.destroy();
            this.build();
        });
        // first touch anywhere unlocks music (autoplay policy)
        this.node.on(Node.EventType.TOUCH_START, () => this.unlockMusic(), this, true);
    }

    update(dt: number) {
        // music crossfade
        const step = MUSIC_VOLUME / MUSIC_FADE * dt;
        for (const name in this.music) {
            const src = this.music[name];
            const target = (this.soundOn && this.musicUnlocked && name === this.musicDesired) ? MUSIC_VOLUME : 0;
            let v = src.volume;
            if (v < target) v = Math.min(target, v + step); else if (v > target) v = Math.max(target, v - step);
            src.volume = v;
            if (target > 0 && !src.playing && !this.musicPending[name]) { src.play(); this.musicPending[name] = true; }
            if (target === 0 && v <= 0.001 && (src.playing || this.musicPending[name])) { src.pause(); this.musicPending[name] = false; }
        }
        // challenge countdown
        if (this.ui.countdownResolve) {
            this.ui.countdownLeft -= dt;
            const left = Math.max(0, this.ui.countdownLeft);
            drawRound(this.countdownFill, 400 * left / 8, 10, 5, hex('#ffd24d'), null, 0, 0, 0.5);
            const e = this.G && this.G.board[this.G.board.length - 1];
            if (e) this.setStatus(this.G!.players[e.by].name + ' 宣告「' + declareLabel(e.declared) + '」・質疑？' + Math.ceil(left) + ' 秒');
            if (this.ui.countdownLeft <= 0) this.finishCountdown(false);
        }
    }

    /* =========================================================== */
    /*  assets                                                      */
    /* =========================================================== */
    private async loadAssets(progress: (p: number) => void) {
        const paths: string[] = ['img/ui/scene', 'img/ui/token', 'img/ui/hall'];
        ['battle-back', 'monster-back', 'attitude-support', 'attitude-scoff', 'quick-ref', 'credit-bankrupt',
            'sword-1', 'sword-2', 'computer-1', 'computer-2', 'leave-x'].forEach(n => paths.push('img/cards/' + n));
        CHARACTERS.forEach(c => paths.push(charPath(c.key)));
        MONSTERS.forEach(m => { paths.push(monsterCardPath(m)); paths.push(monsterCharPath(m)); });
        let done = 0;
        const total = paths.length + 3;
        const tick = () => { done++; progress(done / total); };
        await Promise.all(paths.map(p => new Promise<void>(res => {
            resources.load(p, ImageAsset, (err, img) => {
                if (err || !img) console.error('load fail', p, err);
                else this.frames[p] = SpriteFrame.createWithImage(img);
                tick(); res();
            });
        })));
        await Promise.all(['theme', 'table', 'tension'].map(n => new Promise<void>(res => {
            resources.load('audio/bgm-' + n, AudioClip, (err, clip) => {
                if (!err && clip) this.clips[n] = clip;
                tick(); res();
            });
        })));
    }
    private sf(path: string): SpriteFrame | null { return this.frames[path] || null; }

    /* =========================================================== */
    /*  sound                                                       */
    /* =========================================================== */
    private tone(f: number, d: number, type = 'sine', delay = 0, vol = .12) {
        if (!this.soundOn || !sys.isBrowser) return;
        try {
            const AC = (globalThis as any).AudioContext || (globalThis as any).webkitAudioContext;
            if (!AC) return;
            if (!this.audioCtx) this.audioCtx = new AC();
            const ctx = this.audioCtx;
            if (ctx.state === 'suspended') ctx.resume();
            const t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain();
            o.type = type; o.frequency.value = f;
            g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + d);
            o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + d + .02);
        } catch (e) { /* ignore */ }
    }
    private sfx(kind: string) {
        switch (kind) {
            case 'click': this.tone(660, .07, 'triangle'); break;
            case 'play': this.tone(520, .1, 'triangle'); this.tone(780, .12, 'triangle', .07); break;
            case 'challenge': this.tone(220, .16, 'sawtooth', 0, .07); this.tone(196, .22, 'sawtooth', .13, .07); break;
            case 'good': this.tone(659, .13, 'triangle'); this.tone(880, .16, 'triangle', .1); this.tone(1175, .22, 'triangle', .2); break;
            case 'bad': this.tone(392, .16, 'triangle'); this.tone(311, .2, 'triangle', .13); this.tone(233, .3, 'triangle', .26); break;
            case 'flip': this.tone(440, .09, 'sine', 0, .08); break;
            case 'close': this.tone(587, .12, 'triangle'); this.tone(880, .2, 'triangle', .1); break;
        }
    }
    private initMusic() {
        const n = mkNode('Music', this.root);
        ['theme', 'table', 'tension'].forEach(name => {
            const src = n.addComponent(AudioSource);
            src.clip = this.clips[name] || null;
            src.loop = true; src.playOnAwake = false; src.volume = 0;
            this.music[name] = src;
        });
    }
    private setMusic(name: string) { this.musicDesired = name; }
    private unlockMusic() { this.musicUnlocked = true; }
    private setSoundOn(on: boolean) {
        this.soundOn = on;
        if (on) this.musicUnlocked = true;
        else for (const k in this.music) { this.music[k].volume = 0; this.music[k].pause(); this.musicPending[k] = false; }
    }

    /* =========================================================== */
    /*  build scene                                                 */
    /* =========================================================== */
    private build() {
        this.initMusic();
        // background
        const bg = sprite(this.root, this.sf('img/ui/scene'), DESIGN_W, DESIGN_H);
        bg.node.name = 'Background';

        this.seatLayer = mkNode('Seats', this.root);
        this.tableLayer = mkNode('Table', this.root);
        this.youLayer = mkNode('You', this.root);
        this.hudLayer = mkNode('HUD', this.root);
        this.fxLayer = mkNode('FX', this.root, DESIGN_W, DESIGN_H);
        this.overlayLayer = mkNode('Overlays', this.root);

        this.buildMonster();
        this.buildZones();
        this.buildYou();
        this.buildHud();
        this.buildToast();
        this.buildLogPanel();
        this.buildOverlays();

        this.restorePrefs();
        this.syncSetup(this.setupCount);
        this.previewState(this.setupCount);
        this.showOverlay(this.ovSetup, true);
        const invited = invitedRoom();
        if (invited) { this.openHall(); this.joinRoom(invited); }
    }

    /* ---------- monster on the table ---------- */
    private buildMonster() {
        this.monsterRoot = mkNode('Monster', this.tableLayer, 280, 290, 0, -42);
        anchor(this.monsterRoot, 0.5, 0);
        const shadow = mkNode('shadow', this.monsterRoot, 220, 40, 0, 0);
        const sg = shadow.addComponent(Graphics);
        sg.fillColor = hex('#2a1408', 110); sg.ellipse(0, 0, 110, 20); sg.fill();
        this.monsterAura = mkNode('aura', this.monsterRoot, 300, 300, 0, 140);
        const ag = this.monsterAura.addComponent(Graphics);
        ag.fillColor = hex('#ffd24d', 70); ag.circle(0, 0, 150); ag.fill();
        ag.fillColor = hex('#ffd24d', 60); ag.circle(0, 0, 115); ag.fill();
        this.monsterAura.active = false;
        this.monsterBody = mkNode('body', this.monsterRoot, 280, 290, 0, 0);
        anchor(this.monsterBody, 0.5, 0);
        this.monsterSpr = sprite(this.monsterBody, null, 120, 168, 0, 0);
        anchor(this.monsterSpr.node, 0.5, 0);
        this.monsterSweat = label(this.monsterBody, '💦', 46, '#ffffff', 95, 230);
        this.monsterSweat.node.active = false;
        this.monsterStars = label(this.monsterBody, '⭐ ⭐ ⭐', 34, '#ffffff', 0, 300);
        this.monsterStars.node.active = false;
        onTap(this.monsterBody, () => this.openMonsterCard());
        this.monsterIdle();
    }
    private monsterIdle() {
        Tween.stopAllByTarget(this.monsterSpr.node);
        this.monsterSpr.node.setScale(1, 1, 1);
        const winged = this.G && this.G.monster && WINGED[this.G.monster.id];
        const t = tween(this.monsterSpr.node)
            .to(1.1, { scale: new Vec3(1.02, 0.97, 1) }, { easing: 'sineInOut' })
            .to(1.1, { scale: new Vec3(1, 1.02, 1) }, { easing: 'sineInOut' });
        tween(this.monsterSpr.node).repeatForever(t).start();
        if (winged) {
            Tween.stopAllByTarget(this.monsterBody);
            this.monsterBody.setPosition(0, 0, 0);
            tween(this.monsterBody).repeatForever(
                tween(this.monsterBody).to(0.6, { position: new Vec3(0, 14, 0) }, { easing: 'sineInOut' })
                    .to(0.6, { position: new Vec3(0, 0, 0) }, { easing: 'sineInOut' })).start();
        }
    }
    private resetMonsterBody() {
        Tween.stopAllByTarget(this.monsterBody);
        this.monsterBody.setPosition(0, 0, 0);
        this.monsterBody.angle = 0;
        this.monsterBody.setScale(1, 1, 1);
        opacity(this.monsterBody).opacity = 255;
        this.monsterSweat.node.active = false;
        this.monsterStars.node.active = false;
    }
    private monsterEnter() {
        this.resetMonsterBody();
        this.monsterBody.setPosition(0, 220, 0);
        this.monsterBody.setScale(0.4, 0.4, 1);
        opacity(this.monsterBody).opacity = 0;
        tween(opacity(this.monsterBody)).to(0.3, { opacity: 255 }).start();
        tween(this.monsterBody)
            .to(0.45, { position: new Vec3(0, 0, 0), scale: new Vec3(1.08, 0.92, 1) }, { easing: 'quadIn' })
            .to(0.15, { scale: new Vec3(0.96, 1.08, 1) })
            .to(0.12, { scale: new Vec3(1.12, 1.12, 1) })   // roar
            .to(0.3, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' })
            .call(() => this.monsterIdle())
            .start();
    }
    private monsterLook(pid: number) {
        let x = 0;
        if (pid !== 0) { const v = this.seatViews[pid]; x = v ? v.root.position.x : 0; }
        else x = YOU_POS[0];
        const ang = x < -60 ? 6 : (x > 120 ? -6 : 0);
        tween(this.monsterBody).to(0.25, { angle: ang }).delay(1.4).to(0.3, { angle: 0 }).start();
    }
    private monsterPeek() {
        tween(this.monsterBody).to(0.25, { scale: new Vec3(1.12, 1.12, 1) }, { easing: 'quadOut' })
            .delay(1.1).to(0.3, { scale: new Vec3(1, 1, 1) }).start();
    }
    private monsterNervous(on: boolean) {
        this.monsterSweat.node.active = on;
        Tween.stopAllByTarget(this.monsterSweat.node);
        if (on) {
            tween(this.monsterSweat.node).repeatForever(
                tween(this.monsterSweat.node).to(0.5, { position: new Vec3(95, 215, 0) }).to(0.5, { position: new Vec3(95, 235, 0) })).start();
            tween(this.monsterBody).repeat(6, tween(this.monsterBody).to(0.06, { angle: -2.5 }).to(0.06, { angle: 2.5 })).to(0.06, { angle: 0 }).start();
        }
    }

    /* ---------- board zones ---------- */
    private buildZones() {
        ZONE_TYPES.forEach((t, i) => {
            const st = ZONE_STYLE[t];
            const root = panel('zone-' + t, this.tableLayer, ZONE_W, ZONE_H, (i - 1) * ZONE_GAP, ZONE_Y, hex(st.fill, 228), hex(st.stroke), 3, 16);
            const name = label(root, st.name, 21, '#fff3d9', -ZONE_W / 2 + 14, 56, { bold: true, ax: 0, outline: '#2a1408', outlineW: 2 });
            name.updateRenderData(true);
            const count = label(root, '0 張', 16, '#ffe9bd', -ZONE_W / 2 + 22 + name.node.getComponent(UITransform)!.width, 55, { ax: 0, bold: true });
            // the zone's declared total, big, so the sum on top can be checked zone by zone
            const total = label(root, '', 28, '#ffffff', ZONE_W / 2 - 14, 56, { ax: 1, bold: true, outline: '#2a1408', outlineW: 3 });
            const pile = mkNode('pile', root, ZONE_W - 20, 120, 0, -14);
            this.zones[t] = { type: t, root, count, total, pile, older: '' };
        });
    }

    /* ---------- your seat, hand, you-line ---------- */
    private buildYou() {
        this.youSeat = this.buildSeatView(this.youLayer, 0, 'you', YOU_POS[0], YOU_POS[1], YOU_POS[2]);
        this.hand = mkNode('Hand', this.youLayer, HAND_MAX_W + 80, CARD_H, HAND_X, HAND_Y);
        opacity(this.hand);
        this.youLine = mkNode('YouLine', this.youLayer, 10, 40, -880, -505);
    }

    private buildSeatView(parent: Node, pid: number, slot: Slot | 'you', x: number, y: number, charH: number): SeatView {
        const root = mkNode('seat-' + pid, parent, 10, 10, x, y);
        const glow = mkNode('glow', root, 10, 10, 0, 6);
        const gg = glow.addComponent(Graphics);
        gg.fillColor = hex('#ffd24d', 90); gg.ellipse(0, 0, charH * 0.55, charH * 0.13); gg.fill();
        gg.lineWidth = 4; gg.strokeColor = hex('#ffd24d', 230); gg.ellipse(0, 0, charH * 0.55, charH * 0.13); gg.stroke();
        glow.active = false;
        const shadow = mkNode('shadow', root, 10, 10, 0, 4);
        const sg = shadow.addComponent(Graphics);
        sg.fillColor = hex('#2a1408', 90); sg.ellipse(0, 0, charH * 0.32, charH * 0.07); sg.fill();
        const body = mkNode('body', root, 10, charH, 0, -6);
        anchor(body, 0.5, 0);
        const charSpr = sprite(body, null, charH * 0.7, charH, 0, 0);
        anchor(charSpr.node, 0.5, 0);
        // idle breathing
        tween(charSpr.node).repeatForever(tween(charSpr.node)
            .to(1.3 + Math.random() * .4, { scale: new Vec3(1.015, 0.985, 1) }, { easing: 'sineInOut' })
            .to(1.3, { scale: new Vec3(1, 1, 1) }, { easing: 'sineInOut' })).start();
        const expr = label(body, '', 44, '#ffffff', charH * 0.33, charH * 0.88);
        const bankrupt = panel('bankrupt', body, 104, 30, 0, charH * 0.45, hex('#b84a3a', 235), hex('#ffe9bd'), 2, 10);
        label(bankrupt, '信用破產', 18, '#ffffff', 0, 0, { bold: true });
        bankrupt.active = false;
        const back = slot === 'tl' || slot === 'tr';
        const side = slot === 'tl' ? -1 : 1;
        // [x, y] for things that normally float over the head
        const over = (dy: number): [number, number] => back ? [side * charH * 0.62, charH * 0.62 + dy * 0.4] : [0, charH + dy];
        const thinking = label(root, '', 20, '#ffe9bd', ...over(6), { bold: true, outline: '#2a1408', outlineW: 3 });
        // who closed this round: a red-gold ring on the cushion and a tag over the head
        const closerRing = mkNode('closer-ring', root, 10, 10, 0, 6);
        const cg = closerRing.addComponent(Graphics);
        cg.fillColor = hex('#ff7a3a', 70); cg.ellipse(0, 0, charH * 0.6, charH * 0.15); cg.fill();
        cg.lineWidth = 6; cg.strokeColor = hex('#ff9a3a', 240); cg.ellipse(0, 0, charH * 0.6, charH * 0.15); cg.stroke();
        closerRing.active = false;
        closerRing.setSiblingIndex(0);
        const closerTag = panel('closer-tag', root, 104, 34, ...over(30), hex('#d9553f'), hex('#ffe9bd'), 3, 17);
        label(closerTag, '結案者', 20, '#ffffff', 0, 0, { bold: true });
        closerTag.active = false;

        let fan: Node | null = null, nameLbl: Label | null = null, chips: Node | null = null;
        if (slot !== 'you') {
            const fx = slot === 'left' || slot === 'tl' ? 62 : -62;
            fan = mkNode('fan', body, 90, 60, fx, charH * 0.3);
            nameLbl = label(root, '', 20, '#fff3d9', 0, -34, { bold: true, outline: '#2a1408', outlineW: 3 });
            chips = mkNode('chips', root, 10, 30, 0, -66);
        }
        const bubble = mkNode('bubble', root, 10, 10, ...(back ? [side * (charH * 0.62 + 40), charH * 0.95] as [number, number] : [0, charH + 66] as [number, number]));
        bubble.addComponent(Graphics);
        const bubbleLbl = label(bubble, '', 22, '#4a2a10', 0, 0, { bold: true });
        bubble.active = false;
        const v: SeatView = { pid, slot, root, body, charSpr, glow, bubble, bubbleLbl, thinking, expr, bankrupt, fan, nameLbl, chips, closerRing, closerTag };
        return v;
    }

    /* ---------- HUD: banner, capsule buttons, monster info, dock ---------- */
    private buildHud() {
        const h = this.hudLayer;
        // capsule buttons
        const cap = (t: string, x: number, cb: () => void) =>
            new Btn(h, t, 124, 46, x, 500, { fill: '#3a2550', stroke: '#c99a4e', text: '#ffe9bd', fontSize: 20, radius: 23 }, cb);
        cap('遊戲規則', -880, () => { this.sfx('click'); this.showOverlay(this.ovRules, true); });
        this.soundBtn = cap('音效開', -746, () => {
            this.setSoundOn(!this.soundOn);
            this.soundBtn.setText(this.soundOn ? '音效開' : '音效關');
            if (this.soundOn) this.sfx('click');
        });
        cap('遊戲紀錄', -612, () => { this.sfx('click'); this.logPanel.active = !this.logPanel.active; this.renderLog(); });
        cap('換角色', 880, () => { this.sfx('click'); this.backToSetup(); });
        // 放在水豚大廳網站裡時，同一個分頁回到大廳；其他地方開新分頁。
        cap('返回大廳', 746, () => this.goLobbySite());

        // banner
        const banner = panel('banner', h, 520, 92, 0, 488, hex('#2a1838', 215), hex('#c99a4e'), 3, 22);
        this.bannerTitle = label(banner, '職場地下城', 36, '#ffd24d', 0, 14, { bold: true, outline: '#4a2008', outlineW: 3 });
        this.bannerPill = label(banner, '溫泉桌台準備中', 19, '#ffe9bd', 0, -26, { bold: true });

        // monster info panel
        const info = this.infoPanel = panel('monster-info', h, 940, 112, 0, 378, hex('#2a1838', 205), hex('#c99a4e'), 3, 20);
        this.infoName = mkNode('name-row', info, 10, 40, 0, 28);
        this.infoRule = label(info, '', 22, '#fff3d9', 0, -10, { bold: true, w: 900 });
        this.infoDeck = label(info, '', 17, '#d9c2a0', 0, -40);
        onTap(info, () => this.openMonsterCard());
        // the closer's banner takes the info panel's place while the table votes and flips
        this.closeBanner = panel('close-banner', h, 1000, 112, 0, 378, hex('#5a1e2a', 238), hex('#ffb03a'), 4, 20);
        this.closeBanner.active = false;

        // the declared-power equation: always on, so the sum can be checked at a glance
        const eq = panel('equation', h, 1280, 96, 0, 270, hex('#2a1838', 220), hex('#8a6a9a'), 2, 18);
        this.eqRow = mkNode('eq-row', eq, 10, 36, 0, 18);
        const bar = mkNode('eq-bar', eq, 10, 10, -600, -24);
        this.eqBar = bar.addComponent(Graphics);
        this.eqNote = label(eq, '', 16, '#d9c2a0', 230, -24, { ax: 0, bold: true });

        // action dock (bottom right)
        const dock = panel('dock', h, DOCK_W, 270, DOCK_X, -395, hex('#2a1838', 225), hex('#c99a4e'), 3, 22);
        this.statusLbl = label(dock, '', 21, '#fff3d9', 0, 98, { bold: true, w: DOCK_W - 30 });
        this.countdown = mkNode('countdown', dock, 400, 10, 0, 62);
        panel('cd-bg', this.countdown, 400, 10, 0, 0, hex('#000000', 130), null, 0, 5);
        const cdf = mkNode('cd-fill', this.countdown, 400, 10, -200, 0);
        this.countdownFill = cdf.addComponent(Graphics);
        this.countdown.active = false;
        this.declareRow = mkNode('declare', dock, DOCK_W - 20, 90, 0, 4);
        this.actionRow = mkNode('actions', dock, DOCK_W - 20, 70, 0, -88);

        // voting on a close: big, bottom middle, with the numbers to decide on
        this.votePanel = panel('vote', h, 1060, 300, -60, -382, hex('#2a1838', 240), hex('#ffb03a'), 4, 24);
        blockInput(this.votePanel);
        this.votePanel.active = false;
    }

    /* ---------- toast ---------- */
    private buildToast() {
        this.toastNode = mkNode('Toast', this.hudLayer, 10, 10, 0, 160);
        this.toastNode.addComponent(Graphics);
        opacity(this.toastNode).opacity = 0;
        this.toastNode.active = false;
    }
    private toast(main: string, sub?: string, ms = 2100, pid?: number) {
        const t = this.toastNode;
        clearChildren(t);
        const hasAva = pid !== undefined && pid !== null && this.G && this.G.players[pid];
        const avaW = hasAva ? 80 : 0;
        const mainL = label(t, main, 30, '#ffd24d', 0, sub ? 18 : 0, { bold: true, outline: '#4a2008', outlineW: 3 });
        let subL: Label | null = null;
        if (sub) subL = label(t, sub, 20, '#fff3d9', 0, -22, { bold: true, w: sub.length > 30 ? 720 : 0 });
        mainL.updateRenderData(true); if (subL) subL.updateRenderData(true);
        const tw = Math.max(mainL.node.getComponent(UITransform)!.width, subL ? subL.node.getComponent(UITransform)!.width : 0);
        const subH = subL ? subL.node.getComponent(UITransform)!.height : 0;
        const w = tw + 60 + avaW, hgt = sub ? 64 + subH : 72;
        if (subL) subL.node.setPosition(avaW / 2, -hgt / 2 + 14 + subL.node.getComponent(UITransform)!.height / 2);
        mainL.node.setPosition(avaW / 2, sub ? hgt / 2 - 30 : 0);
        if (hasAva) {
            const sf = this.sf(charPath(this.G!.players[pid!].charKey));
            const s = spriteH(t, sf, 64, -w / 2 + 48, 0);
            s.node.setSiblingIndex(0);
        }
        size(t, w, hgt);
        drawRound(t.getComponent(Graphics)!, w, hgt, 22, hex('#2a1838', 240), hex('#ffd24d'), 3);
        t.active = true;
        const op = opacity(t);
        Tween.stopAllByTarget(op);
        Tween.stopAllByTarget(t);
        t.setScale(0.9, 0.9, 1);
        tween(t).to(0.18, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' }).start();
        tween(op).to(0.15, { opacity: 255 }).start();
        clearTimeout(this.toastTimer);
        this.toastTimer = setTimeout(() => {
            tween(op).to(0.25, { opacity: 0 }).call(() => { t.active = false; }).start();
        }, ms);
    }

    /* ---------- log panel ---------- */
    private buildLogPanel() {
        this.logPanel = panel('LogPanel', this.overlayLayer, 470, 940, 700, -20, hex('#1e1229', 240), hex('#c99a4e'), 3, 20);
        blockInput(this.logPanel);
        label(this.logPanel, '遊戲紀錄', 26, '#ffd24d', -205, 435, { bold: true, ax: 0 });
        new Btn(this.logPanel, '✕', 50, 44, 195, 435, STYLE.dark, () => { this.logPanel.active = false; });
        this.logLbl = label(this.logPanel, '', 17, '#fff3d9', -215, 400, { w: 430, align: 'left', ax: 0, ay: 1, lineH: 23, valign: 'top' });
        this.logPanel.active = false;
    }
    private log(msg: string, cls?: string) {
        const prefix = cls === 'lg-round' ? '◆ ' : cls === 'lg-good' ? '✔ ' : cls === 'lg-bad' ? '✘ ' : '・';
        this.logLines.push(prefix + msg);
        while (this.logLines.length > 90) this.logLines.shift();
        if (this.logPanel.active) this.renderLog();
    }
    private renderLog() {
        // show the newest lines that fit (~36 visual lines)
        let budget = 36; const out: string[] = [];
        for (let i = this.logLines.length - 1; i >= 0 && budget > 0; i--) {
            const lines = Math.ceil(this.logLines[i].length / 24);
            if (lines > budget && out.length) break;
            budget -= lines; out.unshift(this.logLines[i]);
        }
        this.logLbl.string = out.join('\n');
    }

    /* =========================================================== */
    /*  overlays                                                    */
    /* =========================================================== */
    private makeOverlay(name: string, w: number, h: number, paperFill: string | null, onBackdrop?: () => void): Overlay {
        const root = mkNode(name, this.overlayLayer, 4000, 4000);
        const g = root.addComponent(Graphics);
        g.fillColor = hex('#120a1a', 170); g.rect(-2000, -2000, 4000, 4000); g.fill();
        blockInput(root);
        if (onBackdrop) onTap(root, onBackdrop);
        const paper = paperFill ? panel('paper', root, w, h, 0, 0, hex(paperFill), hex('#b98a4a'), 5, 26) : mkNode('paper', root, w, h);
        blockInput(paper);
        root.active = false;
        return { root, paper };
    }
    private showOverlay(o: Overlay, on: boolean) {
        o.root.active = on;
        if (on) {
            o.root.setSiblingIndex(o.root.parent!.children.length - 1);
            o.paper.setScale(0.92, 0.92, 1);
            tween(o.paper).to(0.18, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' }).start();
        }
    }

    private buildOverlays() {
        this.buildSetupOverlay();
        // rules
        this.ovRules = this.makeOverlay('Rules', 1560, 930, '#fff3d9', () => this.showOverlay(this.ovRules, false));
        const rp = this.ovRules.paper;
        label(rp, '遊戲規則', 40, '#7a3e12', 0, 415, { bold: true });
        const rules = [
            '【目標】所有怪物打完後總分最高者獲勝（計分指示物＋正面怪物分數−背面怪物每張 2 分；平手比剩餘手牌）。',
            '【起始手牌】每人文具寶劍 1、2，魔法電腦 1、2，假單各 1 張。怪物張數：3 人 5 隻、4 人 6 隻、5 人 7 隻。',
            '【你的回合二選一】(A) 選 1 張手牌，宣告類型與數值（可以說謊），蓋牌放到宣告的區域；(B) 宣告結案。',
            '【質疑】出牌後其他人依順序可質疑（每張最多 1 人）。宣告屬實→質疑者拿信用破產、出牌者 +1 分；說謊→出牌者拿信用破產、質疑者 +1 分。翻開的卡移到正確區域。',
            '【信用破產】不能質疑、出牌必須明牌、自己宣告結案時總戰力 −2；做完下一個動作後棄掉。',
            '【結案】其他人秘密表態力挺／訕笑後同時亮出，翻開全桌依怪物特殊規則算總戰力（假單戰力＝怪物卡上的數字）。達標且符合特殊條件→成功：結案者 +3、力挺者各 +2、怪物正面歸結案者；失敗：訕笑者各 +2、怪物背面歸結案者。',
            '【每輪結束】收回打出的戰鬥卡洗混，從結案者開始輪流發牌（手牌數可能不平均），翻下一隻怪物。',
        ];
        label(rp, rules.join('\n\n'), 22, '#4a2a10', -730, 360, { w: 980, align: 'left', ax: 0, ay: 1, valign: 'top', lineH: 31 });
        sprite(rp, this.sf('img/cards/quick-ref'), 420, 588, 520, 40);
        new Btn(rp, '知道了', 280, 70, -170, -395, STYLE.primary, () => { this.sfx('click'); this.showOverlay(this.ovRules, false); });
        new Btn(rp, '回主畫面換角色', 300, 70, 170, -395, STYLE.normal, () => { this.sfx('click'); this.backToSetup(); });

        // reveal (challenge flip)
        this.ovReveal = this.makeOverlay('Reveal', 800, 760, null, () => { if (this.revealDone) this.revealDone(); });
        onTap(this.ovReveal.paper, () => { if (this.revealDone) this.revealDone(); });
        // enlarge monster card
        this.ovEnlarge = this.makeOverlay('Enlarge', 560, 784, null, () => this.showOverlay(this.ovEnlarge, false));
        onTap(this.ovEnlarge.paper, () => this.showOverlay(this.ovEnlarge, false));
        // settle and final (contents built on demand)
        this.ovSettle = this.makeOverlay('Settle', 1640, 990, '#fff3d9');
        this.ovFinal = this.makeOverlay('Final', 1320, 990, '#fff3d9');
        this.buildOnlineOverlays();
    }

    /* ---------- setup overlay ---------- */
    private buildSetupOverlay() {
        this.ovSetup = this.makeOverlay('Setup', 1260, 1010, '#fff3d9');
        this.ovSetup.root.active = true; // EditBox builds its labels on preload
        const p = this.ovSetup.paper, R = this.setupRefs;
        label(p, '職場地下城・真心不騙', 44, '#7a3e12', 0, 448, { bold: true });
        label(p, '選一隻水豚當你的角色，圍著溫泉木桌一起結案（或說謊）', 22, '#8a6238', 0, 402, { bold: true });
        // preview
        panel('stage', p, 760, 230, 0, 260, hex('#f6e3bf'), hex('#d4ad72'), 3, 22);
        R.preview = spriteH(p, null, 210, -250, 260);
        R.pName = label(p, '', 40, '#5a3414', -90, 310, { bold: true, ax: 0 });
        R.pTagBg = panel('tag', p, 150, 34, -15, 262, hex('#f2a03a'), null, 0, 17);
        R.pTag = label(R.pTagBg, '', 19, '#3b1d08', 0, 0, { bold: true });
        R.pLine = label(p, '', 22, '#8a6238', -90, 212, { ax: 0, bold: true });
        // character row
        R.charBtns = [];
        CHARACTERS.forEach((c, i) => {
            const x = (i - 2) * 150;
            const b = panel('char-' + c.key, p, 132, 150, x, 60, hex('#fffaf0'), hex('#d4ad72'), 3, 18);
            spriteH(b, this.sf(charPath(c.key)), 100, 0, 14);
            label(b, c.name, 21, '#5a3414', 0, -56, { bold: true });
            onTap(b, () => this.selectCharacter(i));
            R.charBtns.push(b);
        });
        // nickname
        label(p, '你的暱稱', 24, '#5a3414', -150, -50, { bold: true });
        const ebBg = panel('nick-bg', p, 300, 56, 60, -50, hex('#ffffff'), hex('#b98a4a'), 3, 14);
        const ebNode = mkNode('nick', ebBg, 280, 50, 0, 0);
        const eb = ebNode.addComponent(EditBox);
        eb.maxLength = 8;
        eb.inputMode = EditBox.InputMode.SINGLE_LINE;
        for (const lb of [eb.textLabel, eb.placeholderLabel]) {
            if (!lb) continue;
            lb.fontSize = 26; lb.lineHeight = 30; lb.fontFamily = FONT;
            lb.verticalAlign = VerticalTextAlignment.CENTER;
            lb.horizontalAlign = HorizontalTextAlignment.CENTER;
            lb.overflow = Label.Overflow.CLAMP;
        }
        if (eb.textLabel) eb.textLabel.color = hex('#4a2a10');
        if (eb.placeholderLabel) eb.placeholderLabel.color = hex('#b9a080');
        ebNode.on(EditBox.EventType.TEXT_CHANGED, () => {
            this.nickname = (eb.string || '').trim().slice(0, 8);
            this.savePrefs(); this.renderSetupSeats();
            if (this.G && this.G.phase === 'setup') { this.G.players[0].name = this.currentNickname(); this.renderYouLine(); }
        });
        R.eb = eb;
        // player count
        label(p, '這一桌幾個人？（其他座位由剩下的水豚同事補上）', 22, '#5a3414', 0, -118, { bold: true });
        R.countBtns = [] as Btn[];
        [3, 4, 5].forEach((n, i) => {
            const b = new Btn(p, n + ' 人\n怪物 ' + ({ 3: 5, 4: 6, 5: 7} as any)[n] + ' 隻', 200, 76, (i - 1) * 230, -178, STYLE.normal,
                () => { this.sfx('click'); this.syncSetup(n); this.previewState(n); });
            b.lbl.fontSize = 22; b.lbl.lineHeight = 28;
            R.countBtns.push(b);
        });
        R.seats = mkNode('setup-seats', p, 10, 100, 0, -282);
        label(p, '每輪翻開一隻怪物工作，輪流蓋牌出戰鬥卡並宣告類型與數值——可以說謊。別人可以質疑翻你的牌；覺得戰力夠了就宣告結案，其他人表態力挺或訕笑，翻開全桌依怪物特殊規則結算。抓謊、結案、表態都得分，怪物打完總分最高者獲勝。',
            19, '#8a6238', 0, -378, { w: 1120, lineH: 26 });
        new Btn(p, '和電腦玩', 300, 72, -330, -455, STYLE.primary, () => { this.sfx('close'); this.unlockMusic(); this.startGame(this.setupCount); });
        new Btn(p, '線上多人（開房／加入）', 360, 72, 20, -455, STYLE.green, () => this.openHall());
        new Btn(p, '完整規則', 200, 60, 350, -455, STYLE.normal, () => { this.sfx('click'); this.showOverlay(this.ovRules, true); });
    }

    private currentNickname(): string { return this.nickname || CHARACTERS[this.selChar].name; }

    private syncSetup(n: number) {
        this.setupCount = n;
        const R = this.setupRefs, c = CHARACTERS[this.selChar];
        R.countBtns.forEach((b: Btn, i: number) => b.setStyle(i + 3 === n ? STYLE.sel : STYLE.normal));
        R.charBtns.forEach((b: Node, i: number) => {
            drawRound(b.getComponent(Graphics)!, 132, 150, 18, hex(i === this.selChar ? '#ffe7a8' : '#fffaf0'), hex(i === this.selChar ? '#e08a1e' : '#d4ad72'), i === this.selChar ? 6 : 3);
        });
        setSpriteH(R.preview, this.sf(charPath(c.key)), 210);
        R.preview.node.setScale(0.85, 0.85, 1);
        tween(R.preview.node).to(0.25, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' }).start();
        R.pName.string = c.name;
        R.pTag.string = c.tag;
        R.pLine.string = '「' + c.line + '」';
        R.eb.placeholder = c.name;
        if (R.eb.string !== this.nickname) R.eb.string = this.nickname;
        this.renderSetupSeats();
        this.savePrefs();
    }
    private renderSetupSeats() {
        const host: Node = this.setupRefs.seats;
        clearChildren(host);
        const mine = CHARACTERS[this.selChar];
        const rest = CHARACTERS.filter((c, i) => i !== this.selChar);
        const list = [{ c: mine, name: this.currentNickname(), sub: '你・下方座位', you: true }];
        for (let i = 0; i < this.setupCount - 1; i++) list.push({ c: rest[i], name: rest[i].name, sub: rest[i].tag, you: false });
        const step = 170, x0 = -(list.length - 1) * step / 2;
        list.forEach((it, i) => {
            const b = panel('s', host, 150, 104, x0 + i * step, 0, hex(it.you ? '#ffe7a8' : '#f6e3bf'), hex(it.you ? '#e08a1e' : '#d4ad72'), 2, 14);
            spriteH(b, this.sf(charPath(it.c.key)), 64, -42, 4);
            label(b, it.name, 19, '#5a3414', 26, 14, { bold: true });
            label(b, it.sub, 14, '#8a6238', 26, -16);
        });
    }
    private selectCharacter(i: number) {
        if (i === this.selChar) return;
        if (!this.nickname || this.nickname === CHARACTERS[this.selChar].name) this.nickname = CHARACTERS[i].name;
        this.selChar = i;
        this.sfx('click');
        this.syncSetup(this.setupCount);
        this.previewState(this.setupCount);
    }
    private savePrefs() {
        try {
            sys.localStorage.setItem(PREFS_KEY, JSON.stringify({ char: CHARACTERS[this.selChar].key, nickname: this.nickname, count: this.setupCount }));
        } catch (e) { /* storage blocked */ }
    }
    private restorePrefs() {
        this.nickname = CHARACTERS[this.selChar].name;
        try {
            const raw = sys.localStorage.getItem(PREFS_KEY);
            if (!raw) return;
            const prefs = JSON.parse(raw);
            if (!prefs || typeof prefs !== 'object') return;
            CHARACTERS.forEach((c, i) => { if (c.key === prefs.char) this.selChar = i; });
            if ([3, 4, 5].indexOf(prefs.count) >= 0) this.setupCount = prefs.count;
            if (typeof prefs.nickname === 'string' && prefs.nickname.trim()) this.nickname = prefs.nickname.trim().slice(0, 8);
            else this.nickname = CHARACTERS[this.selChar].name;
        } catch (e) { /* corrupt */ }
    }
    private backToSetup() {
        if (this.net) { this.showOverlay(this.ovRules, false); this.openRoomOverlay(); return; }
        this.gameToken++;
        this.finishCountdown(false, true);
        this.ui.humanTurnResolve = null;
        clearChildren(this.fxLayer);
        [this.ovSettle, this.ovFinal, this.ovRules, this.ovReveal, this.ovEnlarge].forEach(o => this.showOverlay(o, false));
        this.logPanel.active = false;
        this.resetMonsterBody();
        this.monsterNervous(false);
        this.syncSetup(this.setupCount);
        this.previewState(this.setupCount);
        this.showOverlay(this.ovSetup, true);
    }

    /* =========================================================== */
    /*  players / seats                                             */
    /* =========================================================== */
    private makePlayers(n: number): Player[] {
        const mine = CHARACTERS[this.selChar];
        const players: Player[] = [{
            id: 0, name: this.currentNickname(), charName: mine.name, charKey: mine.key, isAI: false, hand: [], score: 0,
            monsters: [], bankrupt: false, attitude: null, attitudeShown: false, expr: null,
        }];
        const rest = CHARACTERS.filter((c, i) => i !== this.selChar);
        for (let i = 1; i < n; i++) {
            const d = rest[i - 1];
            players.push({
                id: i, name: d.name, charName: d.name, charKey: d.key, isAI: true, hand: [], score: 0, monsters: [],
                bankrupt: false, attitude: null, attitudeShown: false, expr: null, lie: d.lie, challenge: d.challenge, bold: d.bold,
            });
        }
        return players;
    }
    private buildSeats() {
        clearChildren(this.seatLayer);
        this.seatViews = {};
        const G = this.G!;
        const opps = G.players.slice(1), slots = SEAT_SLOTS[opps.length] || SEAT_SLOTS[3];
        // draw back seats (tl/tr) first so side seats overlap them
        const order = opps.map((p, i) => ({ p, slot: slots[i] })).sort((a, b) => (a.slot === 'tl' || a.slot === 'tr' ? 0 : 1) - (b.slot === 'tl' || b.slot === 'tr' ? 0 : 1));
        order.forEach(({ p, slot }) => {
            const [x, y, h] = SLOT_POS[slot];
            const v = this.buildSeatView(this.seatLayer, p.id, slot, x, y, h);
            setSpriteH(v.charSpr, this.sf(charPath(p.charKey)), h);
            this.seatViews[p.id] = v;
        });
        this.seatViews[0] = this.youSeat!;
        setSpriteH(this.youSeat!.charSpr, this.sf(charPath(G.players[0].charKey)), YOU_POS[2]);
    }
    private previewState(n: number) {
        this.setMusic('theme');
        this.G = { players: this.makePlayers(n), monsterDeck: [], roundIdx: 0, monster: null, board: [], turn: -1, phase: 'setup', closer: -1 };
        this.G.players.forEach(p => { p.hand = freshHand(); });
        this.resetMonsterBody();
        this.monsterNervous(false);
        this.monsterMid = '';
        this.buildSeats();
        this.renderAll(); this.setActions([]); this.hideDeclare(); this.setStatus('');
    }

    private exprOf(p: Player): string | null { return p.expr || (p.bankrupt ? 'sad' : null); }
    private setExpression(pid: number, expr: string, ms = 2600) {
        const G = this.G;
        if (!G || !G.players[pid]) return;
        const p = G.players[pid];
        p.expr = expr;
        clearTimeout(p.exprTimer);
        this.renderSeats();
        this.animExpr(pid, expr);
        if (ms !== 0) {
            p.exprTimer = setTimeout(() => {
                if (p.expr === expr) { p.expr = null; if (this.G && this.G.players.indexOf(p) >= 0) this.renderSeats(); }
            }, ms);
        }
    }
    private animExpr(pid: number, expr: string) {
        const v = this.seatViews[pid]; if (!v) return;
        const b = v.body;
        Tween.stopAllByTarget(b);
        b.setPosition(0, -6, 0); b.angle = 0;
        const base = new Vec3(0, -6, 0), up = new Vec3(0, 18, 0);
        if (expr === 'celebrate' || expr === 'laugh' || expr === 'happy') {
            tween(b).repeat(expr === 'celebrate' ? 3 : 2, tween(b).to(0.16, { position: up }, { easing: 'quadOut' }).to(0.16, { position: base }, { easing: 'quadIn' })).start();
        } else if (expr === 'proud' || expr === 'expect') {
            tween(b).to(0.15, { position: new Vec3(0, 8, 0) }).to(0.2, { position: base }).start();
        } else if (expr === 'surprised') {
            tween(b).to(0.08, { position: new Vec3(0, 14, 0) }).to(0.12, { position: base }).start();
        } else if (expr === 'cry' || expr === 'embarrassed' || expr === 'sad') {
            tween(b).repeat(4, tween(b).to(0.06, { angle: -4 }).to(0.06, { angle: 4 })).to(0.06, { angle: 0 }).start();
        } else if (expr === 'sneaky' || expr === 'sweat') {
            tween(b).to(0.2, { angle: 5 }).delay(0.8).to(0.25, { angle: 0 }).start();
        }
    }
    private bubble(pid: number, text: string, ms = 3400) {
        const v = this.seatViews[pid]; if (!v) return;
        v.bubbleLbl.string = text;
        v.bubbleLbl.updateRenderData(true);
        const tw = v.bubbleLbl.node.getComponent(UITransform)!.width;
        const w = tw + 34, h = 48;
        const g = v.bubble.getComponent(Graphics)!;
        drawRound(g, w, h, 20, hex('#fffaf0'), hex('#8a5a2b'), 3);
        g.fillColor = hex('#fffaf0'); g.moveTo(-10, -h / 2 + 2); g.lineTo(0, -h / 2 - 12); g.lineTo(10, -h / 2 + 2); g.close(); g.fill();
        v.bubble.active = true;
        v.bubble.setScale(0.6, 0.6, 1);
        Tween.stopAllByTarget(v.bubble);
        tween(v.bubble).to(0.16, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' }).start();
        clearTimeout(v.bubbleTimer);
        v.bubbleTimer = setTimeout(() => { if (v.bubble.isValid) v.bubble.active = false; }, ms);
    }

    /* =========================================================== */
    /*  rendering                                                   */
    /* =========================================================== */
    private wonCount(p: Player) { return p.monsters.filter(m => m.faceUp).length; }
    private downCount(p: Player) { return p.monsters.length - this.wonCount(p); }

    /** builds a pill chip; returns the node (width already set) */
    private chip(parent: Node, text: string, fill: string, color: string, fontSize = 17, icon?: SpriteFrame | null): Node {
        const n = mkNode('chip', parent, 10, fontSize + 14);
        const g = n.addComponent(Graphics);
        const lbl = label(n, text, fontSize, color, 0, 0, { bold: true });
        lbl.updateRenderData(true);
        let tw = lbl.node.getComponent(UITransform)!.width;
        if (tw < 4) tw = text.length * fontSize * 0.9;
        const iconW = icon ? fontSize + 6 : 0;
        const w = tw + 22 + iconW, h = fontSize + 14;
        size(n, w, h);
        drawRound(g, w, h, h / 2, hex(fill), hex('#000000', 70), 2);
        lbl.node.setPosition(iconW / 2, 0);
        if (icon) sprite(n, icon, fontSize + 4, fontSize + 4, -w / 2 + 11 + (fontSize + 4) / 2, 0);
        return n;
    }
    private layoutRow(nodes: Node[], gap: number, align: 'left' | 'center') {
        const ws = nodes.map(n => n.getComponent(UITransform)!.width);
        const total = ws.reduce((s, w) => s + w, 0) + gap * Math.max(0, nodes.length - 1);
        let x = align === 'center' ? -total / 2 : 0;
        nodes.forEach((n, i) => { n.setPosition(x + ws[i] / 2, n.position.y, 0); x += ws[i] + gap; });
        return total;
    }

    private setBanner() {
        const G = this.G, t = this.bannerTitle;
        if (!G || G.phase === 'setup') { t.string = '職場地下城'; t.color = hex('#ffd24d'); this.bannerPill.string = '溫泉桌台準備中'; return; }
        if (G.phase === 'final') { t.string = '最終結算'; return; }
        const p = G.players[G.turn];
        t.color = hex('#ffd24d');
        if (G.phase === 'attitude' || G.phase === 'settle') t.string = G.players[G.closer].name + ' 宣告結案！';
        else if (G.phase === 'challenge') t.string = '質疑窗口';
        else if (p && p.id === 0) { t.string = '你的回合'; t.color = hex('#9df27a'); }
        else if (p) t.string = p.name + ' 的回合';
        this.bannerPill.string = '第 ' + (G.roundIdx + 1) + '／' + G.monsterDeck.length + ' 隻怪物・' + G.players.length + ' 人桌台';
    }

    private renderSeats() {
        const G = this.G; if (!G) return;
        G.players.forEach(p => {
            const v = this.seatViews[p.id]; if (!v) return;
            const expr = this.exprOf(p);
            const isActive = G.turn === p.id && (G.phase === 'turn' || G.phase === 'challenge');
            v.glow.active = isActive;
            const isCloser = (G.phase === 'attitude' || G.phase === 'settle') && G.closer === p.id;
            v.closerRing.active = isCloser;
            v.closerTag.active = isCloser;
            v.thinking.string = (isActive && p.isAI) ? '思考中…' : '';
            v.expr.string = expr ? (EXPR_BADGE[expr] || '') : '';
            v.bankrupt.active = p.bankrupt;
            if (v.fan) {
                clearChildren(v.fan);
                const show = Math.min(p.hand.length, 7);
                for (let k = 0; k < show; k++) {
                    const off = k - (show - 1) / 2;
                    const s = sprite(v.fan, this.sf('img/cards/battle-back'), 34, 48, off * 9, -Math.abs(off) * 2.2);
                    s.node.angle = -off * 9;
                }
            }
            const away = this.online && !!this.onlineView && this.onlineView.away.indexOf(p.id) >= 0;
            if (v.nameLbl) v.nameLbl.string = p.name + (this.online && p.isAI ? '（電腦）' : away ? '（離線）' : '') + '・' + p.hand.length + ' 張';
            if (v.chips) {
                clearChildren(v.chips);
                const list: Node[] = [this.chip(v.chips, p.score + ' 分', '#fff3d9', '#5a3414', 16, this.sf('img/ui/token'))];
                if (p.monsters.length) list.push(this.chip(v.chips, '怪物 ' + this.wonCount(p) + (this.downCount(p) ? '・背面 ' + this.downCount(p) : ''), '#e8d4ff', '#3a2550', 16));
                if (p.bankrupt) list.push(this.chip(v.chips, '信用破產', '#b84a3a', '#ffffff', 16));
                if (p.attitudeShown) list.push(this.chip(v.chips, p.attitude === 'support' ? '力挺' : '訕笑', p.attitude === 'support' ? '#6fbf5a' : '#d9553f', '#ffffff', 16));
                else if (p.attitude) list.push(this.chip(v.chips, '已表態', '#8f8596', '#ffffff', 16));
                this.layoutRow(list, 6, 'center');
            }
        });
        this.renderYouLine();
    }
    private renderYouLine() {
        const G = this.G; const el = this.youLine;
        clearChildren(el);
        if (!G) return;
        const me = G.players[0];
        const list: Node[] = [];
        list.push(this.chip(el, me.name + '・' + me.hand.length + ' 張', '#3a2550', '#ffe9bd', 19));
        list.push(this.chip(el, me.score + ' 分', '#fff3d9', '#5a3414', 19, this.sf('img/ui/token')));
        if (me.monsters.length) list.push(this.chip(el, '怪物 ' + this.wonCount(me) + (this.downCount(me) ? '・背面 ' + this.downCount(me) : ''), '#e8d4ff', '#3a2550', 19));
        if (me.bankrupt) list.push(this.chip(el, '信用破產：明牌出牌・結案 −2', '#b84a3a', '#ffffff', 19));
        if (me.attitudeShown) list.push(this.chip(el, me.attitude === 'support' ? '力挺' : '訕笑', me.attitude === 'support' ? '#6fbf5a' : '#d9553f', '#ffffff', 19));
        this.layoutRow(list, 8, 'left');
    }
    private renderBoard() {
        const G = this.G;
        clearChildren(this.infoName);
        if (!G || !G.monster) {
            if (this.monsterMid !== 'back') {
                this.monsterMid = 'back';
                setSpriteH(this.monsterSpr, this.sf('img/cards/monster-back'), 168);
                this.monsterIdle();
            }
            this.monsterAura.active = false;
            const n = label(this.infoName, '尚未翻開怪物', 28, '#ffd24d', 0, 0, { bold: true });
            this.layoutRow([n.node], 0, 'center');
            this.infoRule.string = '選好人數後開始，怪物會站上桌台中央。';
            this.infoDeck.string = '怪物牌堆・點怪物看完整卡';
        } else {
            const m = G.monster;
            if (this.monsterMid !== String(m.id)) {
                this.monsterMid = String(m.id);
                setSpriteH(this.monsterSpr, this.sf(monsterCharPath(m)), 270);
                this.monsterIdle();
            }
            const nameL = label(this.infoName, m.name, 30, '#ffd24d', 0, 0, { bold: true, outline: '#4a2008', outlineW: 2 });
            nameL.updateRenderData(true);
            const row = [nameL.node,
            this.chip(this.infoName, '需求 ' + m.hp, '#d9553f', '#ffffff', 18),
            this.chip(this.infoName, '成功 ' + m.score + ' 分', '#f2a03a', '#3b1d08', 18),
            this.chip(this.infoName, '假單 ＝ ' + m.leave, '#6fbf5a', '#ffffff', 18)];
            this.layoutRow(row, 10, 'center');
            this.infoRule.string = '特殊規則：' + m.rule;
            this.infoDeck.string = '第 ' + (G.roundIdx + 1) + '／' + G.monsterDeck.length + ' 隻・剩下 ' + (G.monsterDeck.length - G.roundIdx - 1) + ' 隻・點怪物看完整卡';
            this.monsterAura.active = this.declaredPower()!.enough;
        }
        this.renderZones();
        this.renderEquation();
        this.renderCloseBanner();
        this.renderVotePanel();
    }

    /** What the table knows of each played card: its face once flipped, otherwise what was declared. */
    private knownCards(board: BoardEntry[]): Declared[] {
        return board.map(e => e.revealed ? { type: e.card.type, val: e.card.val } : { type: e.declared.type, val: e.declared.val || 0 });
    }
    /** The declared power, split by zone the way the equation row shows it. */
    private declaredPower() {
        const G = this.G;
        if (!G || !G.monster) return null;
        const m = G.monster;
        const r = calcPower(m, this.knownCards(G.board));
        const sums: Record<CardType, number> = { sword: 0, computer: 0, leave: 0 };
        r.parts.forEach(p => { sums[p.card.type] += p.value; });
        const excluded = r.parts.filter(p => p.excluded).reduce((s, p) => s + p.value, 0);
        const closer = G.closer >= 0 ? G.players[G.closer] : null;
        const penalty = (G.phase === 'attitude' || G.phase === 'settle') && closer && closer.bankrupt ? 2 : 0;
        const total = r.total - penalty;
        return { m, r, sums, excluded, penalty, total, enough: total >= m.hp && r.condOk };
    }

    private renderZones() {
        const G = this.G;
        ZONE_TYPES.forEach(z => {
            const zv = this.zones[z];
            const entries = G ? G.board.filter(e => (e.revealed ? e.card.type : e.declared.type) === z) : [];
            zv.count.string = entries.length + ' 張';
            clearChildren(zv.pile);
            if (!entries.length) {
                zv.total.string = '';
                label(zv.pile, '尚無出牌', 18, '#ffffff', 0, 6).color = hex('#ffffff', 150);
                return;
            }
            const m = G!.monster;
            const sum = m ? calcPower(m, this.knownCards(entries)).parts.reduce((s, p) => s + p.value, 0) : 0;
            zv.total.string = '合計 ' + signed(sum);
            // one slot per card, each with its own declared label underneath: nothing overlaps
            const slots = 5, cellW = (ZONE_W - 20) / slots;
            const shown = entries.length > slots ? entries.slice(-(slots - 1)) : entries;
            const cells = shown.length + (entries.length > slots ? 1 : 0);
            const x0 = -((cells - 1) * cellW) / 2;
            shown.forEach((e, i) => {
                const x = x0 + i * cellW;
                const lie = e.revealed && isLie(e.card, e.declared);
                sprite(zv.pile, this.sf(e.revealed ? cardImgPath(e.card) : 'img/cards/battle-back'), 44, 62, x, 22);
                if (lie) {
                    const tag = panel('lie', zv.pile, 30, 22, x + 14, 44, hex('#d9553f'), hex('#ffe9bd'), 2, 8);
                    label(tag, '謊', 15, '#ffffff', 0, 0, { bold: true });
                }
                const what = e.revealed ? shortLabel(e.card) : shortLabel(e.declared);
                label(zv.pile, what, 19, lie ? '#ffb0a0' : e.revealed ? '#d6ffc4' : '#ffffff', x, -24, { bold: true, outline: '#2a1408', outlineW: 2 });
                label(zv.pile, G!.players[e.by].name, 17, '#ffe9bd', x, -46, { bold: true });
            });
            if (entries.length > slots) {
                const older = entries.slice(0, entries.length - shown.length);
                zv.older = older.map(e => G!.players[e.by].name + '：' + (e.revealed ? shortLabel(e.card) : shortLabel(e.declared))).join('、');
                const st = ZONE_STYLE[z];
                const more = new Btn(zv.pile, '＋' + older.length, 46, 58, x0 + shown.length * cellW, 20,
                    { fill: '#fff3d9', stroke: '#8a5a2b', text: '#5a3414', fontSize: 17, radius: 10 },
                    () => { this.sfx('click'); this.toast(st.name + '先前的牌', zv.older, 4200); });
                label(zv.pile, '先前', 17, '#ffe9bd', more.node.position.x, -24, { bold: true });
            }
        });
    }

    /** Builds the equation chips into `row`: zone sums ＋ … ＝ total ／ need, then whether it's enough. */
    private equationChips(row: Node, big: boolean): Node[] {
        const d = this.declaredPower()!, m = d.m, fs = big ? 20 : 19;
        const list: Node[] = [];
        const op = (s: string) => list.push(label(row, s, big ? 26 : 24, '#ffe9bd', 0, 0, { bold: true }).node);
        ZONE_TYPES.forEach((z, i) => {
            const st = ZONE_STYLE[z], n = d.r.counts[z];
            if (i) op('＋');
            const text = z === 'leave' ? st.short + ' ' + n + ' 張×' + m.leave + '＝' + signed(d.sums[z]) : st.short + ' ' + n + ' 張 ' + signed(d.sums[z]);
            list.push(this.chip(row, text, st.fill, '#ffffff', fs));
        });
        if (d.excluded) { op('－'); list.push(this.chip(row, (m.excludeHigh ? '最高' : '最低') + '一張不計 ' + signed(-d.excluded), '#6c6274', '#ffffff', fs)); }
        if (d.penalty) { op('－'); list.push(this.chip(row, '結案者信用破產 −2', '#b84a3a', '#ffffff', fs)); }
        op('＝');
        list.push(this.chip(row, '宣告總和 ' + d.total, '#ffd24d', '#3b1d08', fs + 4));
        op('／');
        list.push(this.chip(row, '需求 ' + m.hp, '#d9553f', '#ffffff', fs + 4));
        const short = m.hp - d.total;
        list.push(this.chip(row, d.enough ? '✓ 夠了' : short > 0 ? '✗ 還差 ' + short : '✗ 條件未滿', d.enough ? '#6fbf5a' : '#e08a1e', '#ffffff', fs));
        d.r.condNotes.forEach(c => list.push(this.chip(row, c.text.replace('魔法電腦', '電腦').replace('文具寶劍', '寶劍'), c.ok ? '#3f6e32' : '#8c2f25', '#ffffff', fs - 3)));
        return list;
    }

    private renderEquation() {
        const row = this.eqRow, g = this.eqBar;
        clearChildren(row);
        g.clear();
        row.setScale(1, 1, 1);
        const d = this.declaredPower();
        if (!d) {
            const n = label(row, '尚未翻開怪物：翻開後這裡會算出全桌宣告的戰力', 21, '#ffe9bd', 0, 0, { bold: true });
            this.layoutRow([n.node], 0, 'center');
            this.eqNote.string = '';
            return;
        }
        const w = this.layoutRow(this.equationChips(row, false), 8, 'center');
        if (w > 1240) row.setScale(1240 / w, 1240 / w, 1);
        // bar: one coloured piece per zone, minus pieces hatched at the end, white line at the need
        const W = 800, H = 16;
        const pos = ZONE_TYPES.reduce((s, z) => s + Math.max(0, d.sums[z]), 0);
        const neg = ZONE_TYPES.reduce((s, z) => s + Math.max(0, -d.sums[z]), 0) + d.excluded + d.penalty;
        const maxV = Math.max(d.m.hp * 1.3, pos * 1.05, 1);
        drawRound(g, W, H, H / 2, hex('#000000', 130), null, 0, 0, 0.5);
        let x = 0;
        ZONE_TYPES.forEach(z => {
            const v = Math.max(0, d.sums[z]); if (!v) return;
            const w2 = W * v / maxV;
            g.fillColor = hex(ZONE_STYLE[z].bar); g.rect(x, -H / 2, w2, H); g.fill();
            x += w2;
        });
        if (neg > 0 && x > 0) {
            const w2 = Math.min(x, W * neg / maxV);
            g.fillColor = hex('#1a0a0a', 210); g.rect(x - w2, -H / 2, w2, H); g.fill();
            g.strokeColor = hex('#ff6a50'); g.lineWidth = 2; g.rect(x - w2, -H / 2, w2, H); g.stroke();
        }
        const nx = W * d.m.hp / maxV;
        g.strokeColor = hex('#ffffff'); g.lineWidth = 4; g.moveTo(nx, -H / 2 - 7); g.lineTo(nx, H / 2 + 7); g.stroke();
        this.eqNote.string = '白線＝需求 ' + d.m.hp + '・宣告可能說謊，翻牌才算數';
    }

    private renderCloseBanner() {
        const G = this.G, B = this.closeBanner;
        const show = !!G && !!G.monster && G.closer >= 0 && (G.phase === 'attitude' || G.phase === 'settle');
        B.active = show;
        this.infoPanel.active = !show;
        clearChildren(B);
        if (!show) return;
        const m = G!.monster!, closer = G!.players[G!.closer];
        spriteH(B, this.sf(charPath(closer.charKey)), 96, -440, -6);
        label(B, (closer.id === 0 ? '你' : closer.name) + ' 宣告結案！挑戰「' + m.name + '」', 32, '#ffd24d', -380, 26, { bold: true, ax: 0, outline: '#4a2008', outlineW: 3 });
        const row = mkNode('facts', B, 10, 30, -380, -14);
        const chips = [
            this.chip(row, '需求 ' + m.hp, '#d9553f', '#ffffff', 18),
            this.chip(row, '成功 +' + m.score + ' 分', '#f2a03a', '#3b1d08', 18),
            this.chip(row, '假單＝' + m.leave, '#6fbf5a', '#ffffff', 18),
        ];
        if (closer.bankrupt) chips.push(this.chip(row, '結案者信用破產：總戰力 −2', '#b84a3a', '#ffffff', 18));
        this.layoutRow(chips, 8, 'left');
        label(B, '特殊規則：' + m.rule, 19, '#fff3d9', -380, -44, { bold: true, ax: 0 });
    }

    /** The vote on a close. Shown to everyone while the table votes; buttons only for whoever still has to vote. */
    private renderVotePanel() {
        const G = this.G, V = this.votePanel;
        const show = !!G && !!G.monster && G.phase === 'attitude' && G.closer >= 0;
        V.active = show;
        clearChildren(V);
        if (!show) return;
        const closer = G!.players[G!.closer];
        const voters = G!.players.filter(p => p.id !== closer.id);
        const shown = voters.some(p => p.attitudeShown);
        const title = closer.id === 0 ? '你宣告結案了！等大家表態' : shown ? '表態揭曉！' : closer.name + ' 宣告結案！你覺得會成功嗎？';
        label(V, title, 30, '#ffd24d', 0, 118, { bold: true, outline: '#4a2008', outlineW: 3 });
        const row = mkNode('sum', V, 10, 36, 0, 70);
        const w = this.layoutRow(this.equationChips(row, true), 8, 'center');
        if (w > 1010) row.setScale(1010 / w, 1010 / w, 1);
        label(V, '桌上可能有謊話：翻牌後的「實際總和 ≥ 需求」而且特殊條件達成，結案才算成功。', 18, '#d9c2a0', 0, 32, { bold: true });
        const pick = this.votePick;
        if (pick) {
            const b1 = new Btn(V, '力挺：結案成功你 +2', 460, 96, -245, -40, STYLE.green, () => pick('support'));
            const b2 = new Btn(V, '訕笑：結案失敗你 +2', 460, 96, 245, -40, STYLE.danger, () => pick('scoff'));
            [b1, b2].forEach((b, i) => {
                b.lbl.fontSize = 26;
                b.lbl.node.setPosition(30, 0);
                sprite(b.node, this.sf(i ? 'img/cards/attitude-scoff' : 'img/cards/attitude-support'), 52, 74, -230 + 46, 0);
            });
        } else {
            const mine = closer.id === 0 ? null : this.myVote;
            const msg = closer.id === 0 ? '其他人正在決定力挺或訕笑…'
                : mine ? '你選了「' + (mine === 'support' ? '力挺' : '訕笑') + '」' + (shown ? '' : '，等其他人表態…') : '等待表態…';
            label(V, msg, 26, '#fff3d9', 0, -40, { bold: true });
        }
        // progress: who has voted (and how, once shown)
        const done = voters.filter(p => p.attitude || (p.id === 0 && this.myVote)).length;
        const parts = voters.map(p => {
            const name = p.id === 0 ? '你' : p.name;
            if (p.attitudeShown) return name + ' ' + (p.attitude === 'support' ? '力挺' : '訕笑');
            return name + ' ' + (p.attitude || (p.id === 0 && this.myVote) ? '✓' : '…');
        });
        label(V, '表態進度 ' + done + '／' + voters.length + '：' + parts.join('・'), 20, '#ffe9bd', 0, -118, { bold: true });
    }
    private renderHand() {
        const G = this.G; const hand = this.hand;
        clearChildren(hand);
        if (!G) return;
        const me = G.players[0], n = me.hand.length;
        const myTurn = G.phase === 'turn' && G.turn === 0;
        opacity(hand).opacity = myTurn || G.phase === 'setup' ? 255 : 190;
        const CW = CARD_W, CH = CARD_H;
        // big cards; overlap more as the hand grows, so it never runs into your capybara or the dock
        const step = n > 1 ? Math.min(CW * 0.64, (HAND_MAX_W - CW) / (n - 1)) : 0;
        let selNode: Node | null = null;
        me.hand.forEach((c, i) => {
            const off = i - (n - 1) / 2;
            const sel = this.ui.selected === i;
            const s = sprite(hand, this.sf(cardImgPath(c)), CW, CH, off * step, -Math.abs(off) * 5 + (sel ? 46 : 0));
            s.node.angle = -off * 2.4;
            if (sel) { s.node.setScale(1.1, 1.1, 1); selNode = s.node; }
            onTap(s.node, () => this.onHandCardClick(i));
        });
        if (selNode) (selNode as Node).setSiblingIndex(hand.children.length - 1);
        if (!n) label(hand, '手牌已出完，只能宣告結案', 24, '#ffe9bd', 0, 0, { bold: true, outline: '#5a2d0a', outlineW: 3 });
        this.renderYouLine();
    }
    private renderAll() { this.setBanner(); this.renderSeats(); this.renderBoard(); this.renderHand(); }

    private setStatus(text: string) { this.statusLbl.string = text || ''; }

    private setActions(btns: { text: string; style?: BtnStyle; cb?: () => void; disabled?: boolean; icon?: string }[]) {
        clearChildren(this.actionRow);
        if (!btns.length) return;
        const w = btns.length === 1 ? 320 : 200, gap = 12;
        const x0 = -((btns.length - 1) * (w + gap)) / 2;
        btns.forEach((b, i) => {
            const btn = new Btn(this.actionRow, b.text, w, 66, x0 + i * (w + gap), 0, b.style || STYLE.normal, b.cb || null);
            if (b.disabled) btn.setEnabled(false);
            if (b.icon) {
                btn.lbl.fontSize = 20;
                btn.lbl.node.setPosition(24, 0);
                sprite(btn.node, this.sf(b.icon), 40, 56, -w / 2 + 34, 0);
            }
        });
    }
    private hideDeclare() { clearChildren(this.declareRow); }

    /* =========================================================== */
    /*  game setup & loop                                           */
    /* =========================================================== */
    private startGame(n: number) {
        this.gameToken++;
        const token = this.gameToken;
        const monsterCount = ({ 3: 5, 4: 6, 5: 7 } as any)[n];
        const deck = shuffle(MONSTERS.slice()).slice(0, monsterCount).sort((a, b) => a.hp - b.hp);
        this.G = { players: this.makePlayers(n), monsterDeck: deck, roundIdx: 0, monster: null, board: [], turn: Math.floor(Math.random() * n), phase: 'turn', closer: -1 };
        this.G.players.forEach(p => { p.hand = freshHand(); sortHand(p); });
        this.buildSeats();
        this.logLines = [];
        this.log('開局：' + n + ' 人桌台，怪物 ' + monsterCount + ' 隻（由弱到強）。', 'lg-round');
        this.log('你的角色：' + this.G.players[0].charName + '（' + this.G.players[0].name + '）。座位順序（順時針）：' + this.G.players.map(p => p.name).join(' → '));
        this.showOverlay(this.ovSetup, false);
        this.showOverlay(this.ovFinal, false);
        this.setMusic('table');
        this.runGame(token);
    }
    private async runGame(token: number) {
        const G = this.G!;
        while (G.roundIdx < G.monsterDeck.length) {
            if (token !== this.gameToken) return;
            await this.runRound(token);
            if (token !== this.gameToken) return;
            G.roundIdx++;
        }
        if (token !== this.gameToken) return;
        this.showFinal();
    }
    private async runRound(token: number) {
        const G = this.G!;
        G.monster = G.monsterDeck[G.roundIdx];
        G.board = []; G.closer = -1;
        G.players.forEach(p => { p.attitude = null; p.attitudeShown = false; });
        this.myVote = null; this.votePick = null;
        G.phase = 'turn';
        this.ui.selected = -1; this.ui.declare = null;
        this.renderAll(); this.setActions([]); this.hideDeclare();
        this.monsterEnter();
        this.sfx('flip');
        const m = G.monster;
        this.log('— 第 ' + (G.roundIdx + 1) + ' 隻怪物：' + m.name + '（需求 ' + m.hp + '，成功 ' + m.score + ' 分，假單＝' + m.leave + '）' + m.rule, 'lg-round');
        this.toast('怪物出現：' + m.name, '需求戰力 ' + m.hp + '・' + m.rule, 1900);
        this.setStatus(G.players[G.turn].name + ' 先手');
        await sleep(1500);
        while (true) {
            if (token !== this.gameToken) return;
            const p = G.players[G.turn];
            const hadBankrupt = p.bankrupt;
            const action = await this.takeTurn(p, token);
            if (token !== this.gameToken) return;
            if (action === 'close') { await this.doClose(p, token); break; }
            if (hadBankrupt && p.bankrupt) {
                p.bankrupt = false;
                this.log(p.name + ' 做完動作，棄掉信用破產卡。');
                this.toast(p.name + ' 棄掉信用破產卡', '信用恢復', 1300, p.id);
                this.renderAll();
            }
            G.turn = (p.id + 1) % G.players.length;
        }
        if (token !== this.gameToken) return;
        // collect played cards, shuffle, redeal from closer
        if (G.roundIdx < G.monsterDeck.length - 1) {
            const pool = shuffle(G.board.map(e => e.card));
            G.board = [];
            let idx = G.closer;
            pool.forEach(c => { G.players[idx].hand.push(c); idx = (idx + 1) % G.players.length; });
            G.players.forEach(sortHand);
            G.turn = G.closer;
            this.log('收回打出的戰鬥卡洗混，從結案者 ' + G.players[G.closer].name + ' 開始發牌。手牌：' + G.players.map(p => p.name + ' ' + p.hand.length + ' 張').join('、'));
            this.renderAll();
            await sleep(900);
        }
    }

    /* ---------- turns ---------- */
    private async takeTurn(p: Player, token: number): Promise<string> {
        const G = this.G!;
        G.phase = 'turn'; G.turn = p.id;
        this.ui.selected = -1; this.ui.declare = null; this.ui.confirmClose = false;
        this.renderAll(); this.hideDeclare();
        if (p.isAI) {
            this.setActions([{ text: p.name + ' 思考中…', disabled: true }]);
            this.setStatus(p.name + ' 的回合' + (p.bankrupt ? '（信用破產：明牌出牌）' : ''));
            await sleep(rand(950, 1500));
            if (token !== this.gameToken) return 'played';
            const d = aiDecideTurn(G, p);
            if (d.action === 'close') return 'close';
            await this.playCard(p, d.cardIndex, d.declared, token);
            return 'played';
        }
        this.setStatus('你的回合：選一張手牌出牌，或宣告結案' + (p.bankrupt ? '（信用破產：必須明牌）' : ''));
        this.renderHumanActions();
        const result: any = await new Promise(r => { this.ui.humanTurnResolve = r; });
        this.ui.humanTurnResolve = null;
        if (token !== this.gameToken) return 'played';
        this.hideDeclare(); this.setActions([]);
        if (result.action === 'close') return 'close';
        await this.playCard(p, result.cardIndex, result.declared, token);
        return 'played';
    }
    private renderHumanActions() {
        const me = this.G!.players[0];
        const canPlay = me.hand.length > 0 && this.ui.selected >= 0;
        this.setActions([
            {
                text: '出牌宣告', style: STYLE.primary, disabled: !canPlay, cb: () => {
                    if (this.ui.selected < 0 || !this.ui.declare || !this.ui.humanTurnResolve) return;
                    this.sfx('click');
                    this.ui.humanTurnResolve({ action: 'play', cardIndex: this.ui.selected, declared: this.ui.declare });
                }
            },
            {
                text: this.ui.confirmClose ? '確定結案？再按一次' : '宣告結案', style: STYLE.danger, cb: () => {
                    if (!this.ui.humanTurnResolve) return;
                    if (!this.ui.confirmClose) {
                        this.ui.confirmClose = true; this.sfx('click'); this.renderHumanActions();
                        this.setStatus('確定結案？再按一次「確定結案」');
                        setTimeout(() => {
                            if (this.ui.confirmClose && this.G && this.G.phase === 'turn' && this.G.turn === 0 && this.ui.humanTurnResolve) {
                                this.ui.confirmClose = false; this.renderHumanActions();
                            }
                        }, 3500);
                        return;
                    }
                    this.sfx('close');
                    this.ui.humanTurnResolve({ action: 'close' });
                }
            },
        ]);
    }
    private onHandCardClick(i: number) {
        const G = this.G;
        if (!G || G.phase !== 'turn' || G.turn !== 0 || !this.ui.humanTurnResolve) return;
        this.sfx('click');
        this.ui.selected = (this.ui.selected === i) ? -1 : i;
        this.ui.confirmClose = false;
        if (this.ui.selected >= 0) {
            const c = G.players[0].hand[this.ui.selected];
            this.ui.declare = { type: c.type, val: c.val };
            this.showDeclareMenu(c);
            this.setStatus('選擇要宣告的類型（可以說謊），再按「出牌宣告」');
        } else { this.ui.declare = null; this.hideDeclare(); this.setStatus('你的回合：選一張手牌出牌，或宣告結案'); }
        this.renderHand(); this.renderHumanActions();
    }
    private showDeclareMenu(actual: Card) {
        const me = this.G!.players[0], row = this.declareRow;
        clearChildren(row);
        const options: Declared[] = [{ type: 'sword', val: 1 }, { type: 'sword', val: 2 }, { type: 'computer', val: 1 }, { type: 'computer', val: 2 }, { type: 'leave', val: 0 }];
        label(row, me.bankrupt ? '信用破產・明牌宣告' : '宣告為', 19, '#ffe9bd', -200, 30, { bold: true, ax: 0 });
        const lying = !!this.ui.declare && isLie(actual, this.ui.declare);
        if (lying) {
            const tag = panel('lie', row, 96, 28, 150, 30, hex('#d9553f'), hex('#ffe9bd'), 2, 14);
            label(tag, '說謊中', 17, '#ffffff', 0, 0, { bold: true });
        }
        options.forEach((o, idx) => {
            const sel = !!this.ui.declare && this.ui.declare.type === o.type && this.ui.declare.val === o.val;
            const dis = me.bankrupt && !(o.type === actual.type && o.val === actual.val);
            const st: BtnStyle = sel ? STYLE.sel : (o.type === 'sword' ? { fill: '#f6c3b4', stroke: '#8c2f25', text: '#5a160e' } : o.type === 'computer' ? { fill: '#bcd8f4', stroke: '#24508a', text: '#10305a' } : { fill: '#cfe8bf', stroke: '#3f6e32', text: '#1f3e14' });
            const b = new Btn(row, o.type === 'leave' ? '假單' : (o.type === 'sword' ? '寶劍 ' : '電腦 ') + o.val, 78, 50, (idx - 2) * 83, -14, { ...st, fontSize: 19, radius: 14 }, () => {
                this.ui.declare = options[idx]; this.sfx('click'); this.showDeclareMenu(actual);
            });
            if (dis) b.setEnabled(false);
        });
    }

    private seatAnchor(pid: number): Node | null {
        if (pid === 0) return this.hand;
        const v = this.seatViews[pid];
        return v ? (v.fan || v.body) : null;
    }
    private async animateCardFlight(p: Player, card: Card, declared: Declared) {
        const src = this.seatAnchor(p.id), dst = this.zones[declared.type].pile;
        if (!src || !dst) { await sleep(120); return; }
        const s = toLocal(this.fxLayer, worldPos(src)), t = toLocal(this.fxLayer, worldPos(dst));
        const showFace = p.id === 0 || p.bankrupt;
        const spr = sprite(this.fxLayer, this.sf(showFace ? cardImgPath(card) : 'img/cards/battle-back'), 104, 146, s.x, s.y);
        const n = spr.node;
        n.setScale(0.82, 0.82, 1);
        await new Promise<void>(r => tween(n).to(0.27, { position: new Vec3(s.x, s.y + 60, 0), scale: new Vec3(1.06, 1.06, 1), angle: 7 }, { easing: 'quadOut' }).call(() => r()).start());
        if (p.id === 0 && !p.bankrupt) {
            await new Promise<void>(r => tween(n).to(0.11, { scale: new Vec3(0, 1.06, 1) }).call(() => r()).start());
            spr.spriteFrame = this.sf('img/cards/battle-back');
            await new Promise<void>(r => tween(n).to(0.11, { scale: new Vec3(1.06, 1.06, 1) }).call(() => r()).start());
        }
        const mid = new Vec3((s.x + t.x) / 2, Math.max(s.y, t.y) + 120, 0);
        await new Promise<void>(r => tween(n)
            .to(0.28, { position: mid, angle: -9, scale: new Vec3(0.8, 0.8, 1) }, { easing: 'sineOut' })
            .to(0.26, { position: new Vec3(t.x, t.y, 0), angle: 0, scale: new Vec3(0.45, 0.45, 1) }, { easing: 'sineIn' })
            .call(() => r()).start());
        n.destroy();
        this.landRing(t);
    }
    private landRing(p: Vec3) {
        const ring = mkNode('ring', this.fxLayer, 10, 10, p.x, p.y);
        const g = ring.addComponent(Graphics);
        g.lineWidth = 5; g.strokeColor = hex('#ffd24d'); g.circle(0, 0, 30); g.stroke();
        ring.setScale(0.4, 0.4, 1);
        tween(ring).to(0.5, { scale: new Vec3(1.6, 1.6, 1) }).start();
        tween(opacity(ring)).to(0.5, { opacity: 0 }).call(() => ring.destroy()).start();
    }
    private async playCard(p: Player, cardIndex: number, declared: Declared, token: number) {
        const G = this.G!;
        const card = p.hand.splice(cardIndex, 1)[0];
        const entry: BoardEntry = { card, declared: { type: declared.type, val: declared.val }, by: p.id, revealed: p.bankrupt, uid: card.uid };
        // same random expression distribution whether honest or lying
        const roll = Math.random();
        this.setExpression(p.id, roll < .58 ? 'proud' : (roll < .8 ? 'calm' : 'sweat'), 2400);
        this.bubble(p.id, declareLabel(declared) + '！');
        this.log(p.name + ' 宣告「' + declareLabel(declared) + '」，' + (p.bankrupt ? '明牌放到' + TYPE_NAME[card.type] + '區。' : '蓋牌放到' + TYPE_NAME[declared.type] + '區。'));
        this.ui.selected = -1; this.ui.declare = null; this.hideDeclare();
        this.renderAll();
        this.monsterLook(p.id);
        this.sfx('play');
        await this.animateCardFlight(p, card, declared);
        if (token !== this.gameToken) return;
        G.board.push(entry);
        this.sfx('flip');
        this.renderAll();
        await sleep(520);
        if (token !== this.gameToken) return;
        if (!p.bankrupt) await this.challengeWindow(entry, token);
        else this.setStatus(p.name + ' 明牌出牌，無需質疑');
        if (token === this.gameToken) this.setMusic('table');
        this.renderAll();
        await sleep(420);
    }

    /* ---------- challenge ---------- */
    private async challengeWindow(entry: BoardEntry, token: number) {
        const G = this.G!;
        G.phase = 'challenge';
        this.setMusic('tension');
        const declarer = G.players[entry.by];
        const order: Player[] = [];
        for (let k = 1; k < G.players.length; k++) order.push(G.players[(entry.by + k) % G.players.length]);
        for (const p of order) {
            if (token !== this.gameToken) return;
            if (p.bankrupt) { this.log(p.name + ' 信用破產，不能質疑。'); continue; }
            G.turn = p.id; this.renderAll();
            let wants = false;
            if (p.isAI) {
                this.setStatus(p.name + ' 考慮是否質疑 ' + declarer.name + ' 的「' + declareLabel(entry.declared) + '」…');
                this.setActions([{ text: '質疑窗口進行中…', disabled: true }]);
                await sleep(rand(520, 850));
                if (token !== this.gameToken) return;
                wants = aiDecideChallenge(G, p, entry);
            } else {
                wants = await this.humanChallengePrompt(entry);
                if (token !== this.gameToken) return;
            }
            if (!wants) this.log(p.name + ' 不質疑。');
            if (wants) { await this.resolveChallenge(p, entry, token); return; }
        }
        this.setStatus('無人質疑，' + declarer.name + ' 的牌留在桌上');
        this.setActions([]);
    }
    private humanChallengePrompt(entry: BoardEntry): Promise<boolean> {
        return new Promise(resolve => {
            this.ui.countdownLeft = 8;
            this.ui.countdownResolve = resolve;
            this.countdown.active = true;
            drawRound(this.countdownFill, 400, 10, 5, hex('#ffd24d'), null, 0, 0, 0.5);
            const declarer = this.G!.players[entry.by];
            this.setStatus(declarer.name + ' 宣告「' + declareLabel(entry.declared) + '」・質疑？8 秒');
            this.setActions([
                { text: '質疑！翻他的牌', style: STYLE.danger, cb: () => { this.sfx('challenge'); this.finishCountdown(true); } },
                { text: '略過', style: STYLE.normal, cb: () => { this.sfx('click'); this.finishCountdown(false); } },
            ]);
        });
    }
    private finishCountdown(v: boolean, silent = false) {
        const r = this.ui.countdownResolve;
        this.ui.countdownResolve = null;
        this.countdown.active = false;
        if (!silent) this.setActions([]);
        if (r) r(v);
    }
    private async resolveChallenge(challenger: Player, entry: BoardEntry, token: number) {
        const G = this.G!;
        const declarer = G.players[entry.by];
        this.setExpression(declarer.id, 'surprised', 2200);
        this.setExpression(challenger.id, 'proud', 2200);
        this.bubble(challenger.id, '質疑！你說謊了吧？');
        this.monsterPeek();
        this.sfx('challenge');
        this.log(challenger.name + ' 質疑 ' + declarer.name + ' 的「' + declareLabel(entry.declared) + '」！');
        this.setStatus(challenger.name + ' 質疑！翻開 ' + declarer.name + ' 的牌…');
        this.setActions([]);
        this.renderAll();
        await sleep(1050);
        if (token !== this.gameToken) return;
        entry.revealed = true;
        const lied = isLie(entry.card, entry.declared);
        await this.showReveal(entry.card,
            lied ? '抓到了！實際是「' + cardLabel(entry.card) + '」' : '宣告屬實，就是「' + cardLabel(entry.card) + '」',
            lied ? declarer.name + ' 說謊，拿信用破產卡；' + challenger.name + ' +1 分' : challenger.name + ' 質疑失敗，拿信用破產卡；' + declarer.name + ' +1 分');
        if (token !== this.gameToken) return;
        if (lied) {
            declarer.bankrupt = true; challenger.score += 1;
            this.setExpression(challenger.id, 'laugh', 3000);
            this.setExpression(declarer.id, 'cry', 3000);
            this.log('質疑成功：' + declarer.name + ' 說謊拿信用破產，' + challenger.name + ' +1 分。', 'lg-good');
            this.toast('質疑成功！', declarer.name + ' 拿信用破產・' + challenger.name + ' +1 分', 2100, challenger.id);
            this.sfx(challenger.id === 0 ? 'good' : 'bad');
        } else {
            challenger.bankrupt = true; declarer.score += 1;
            this.setExpression(declarer.id, 'proud', 3000);
            this.setExpression(challenger.id, 'embarrassed', 3000);
            this.log('質疑失敗：' + challenger.name + ' 拿信用破產，' + declarer.name + ' +1 分。', 'lg-bad');
            this.toast('質疑失敗', challenger.name + ' 拿信用破產・' + declarer.name + ' +1 分', 2100, declarer.id);
            this.sfx(declarer.id === 0 ? 'good' : 'bad');
        }
        this.log('翻開的卡移到正確的' + TYPE_NAME[entry.card.type] + '區。');
        this.renderAll();
        await sleep(1250);
    }
    private showReveal(card: Card, caption: string, sub: string): Promise<void> {
        return new Promise(resolve => {
            const o = this.ovReveal, p = o.paper;
            clearChildren(p);
            const s = sprite(p, this.sf(cardImgPath(card)), 320, 448, 0, 90);
            label(p, caption, 38, '#ffd24d', 0, -190, { bold: true, outline: '#4a2008', outlineW: 3 });
            label(p, sub, 24, '#fff3d9', 0, -240, { bold: true, outline: '#2a1408', outlineW: 2 });
            this.showOverlay(o, true);
            s.node.setScale(0, 1, 1);
            tween(s.node).to(0.32, { scale: new Vec3(1.08, 1.08, 1) }, { easing: 'backOut' }).to(0.12, { scale: new Vec3(1, 1, 1) }).start();
            this.sfx('flip');
            let done = false;
            const finish = () => {
                if (done) return; done = true;
                this.revealDone = null;
                this.showOverlay(o, false); resolve();
            };
            this.revealDone = finish;
            setTimeout(finish, 2100);
        });
    }

    /* ---------- close & settlement ---------- */
    private async doClose(closer: Player, token: number) {
        const G = this.G!;
        G.phase = 'attitude'; G.closer = closer.id; G.turn = closer.id;
        this.setMusic('tension');
        const hadBankrupt = closer.bankrupt;
        this.setExpression(closer.id, 'proud', 2800);
        this.bubble(closer.id, '結案！戰力夠了！');
        this.monsterNervous(true);
        this.sfx('close');
        this.log(closer.name + ' 宣告結案！' + (hadBankrupt ? '（信用破產：總戰力 −2）' : ''), 'lg-round');
        this.toast(closer.name + ' 宣告結案！', '其他人表態：力挺還是訕笑？', 1800, closer.id);
        this.renderAll(); this.setActions([]); this.hideDeclare();
        await sleep(1300);
        if (token !== this.gameToken) return;
        const others = G.players.filter(p => p.id !== closer.id);
        for (const p of others) {
            if (token !== this.gameToken) return;
            if (p.isAI) {
                G.turn = p.id; this.renderAll();
                this.setStatus(p.name + ' 秘密表態中…');
                await sleep(rand(650, 1050));
                p.attitude = aiDecideAttitude(G, p, closer);
                this.bubble(p.id, '表態好了', 1200);
                this.renderAll();
            } else {
                G.turn = p.id;
                this.setStatus('輪到你表態：在下方選力挺或訕笑');
                p.attitude = await new Promise<'support' | 'scoff'>(resolve => {
                    this.votePick = v => { this.sfx('click'); this.votePick = null; this.myVote = v; resolve(v); };
                    this.setActions([]);
                    this.renderAll();
                });
                if (token !== this.gameToken) return;
                this.setStatus('已表態');
                this.bubble(0, '表態好了', 1200);
                this.renderAll();
            }
        }
        await sleep(650);
        if (token !== this.gameToken) return;
        others.forEach(p => {
            p.attitudeShown = true;
            this.setExpression(p.id, p.attitude === 'support' ? 'expect' : 'sneaky', 2400);
            this.bubble(p.id, p.attitude === 'support' ? '力挺！會成功！' : '訕笑！一定失敗！', 2600);
            this.log(p.name + ' 表態：' + (p.attitude === 'support' ? '力挺' : '訕笑'));
        });
        this.sfx('flip'); this.renderAll();
        this.setStatus('亮出表態！翻開全桌結算…');
        await sleep(1650);
        if (token !== this.gameToken) return;
        await this.settleRound(closer, hadBankrupt, token);
        if (hadBankrupt && closer.bankrupt) {
            closer.bankrupt = false;
            this.log(closer.name + ' 結案後棄掉信用破產卡。');
        }
        if (token === this.gameToken && G.roundIdx < G.monsterDeck.length - 1) this.setMusic('table');
        this.renderAll();
    }

    private async settleRound(closer: Player, closerBankrupt: boolean, token: number) {
        const G = this.G!;
        G.phase = 'settle';
        this.setMusic('tension');
        G.board.forEach(e => { e.revealed = true; });
        this.renderAll();
        const m = G.monster!;
        const result = calcPower(m, G.board.map(e => e.card));
        const penalty = closerBankrupt ? 2 : 0;
        const finalTot = result.total - penalty;
        const success = finalTot >= m.hp && result.condOk;
        const changes: string[] = [];
        if (success) {
            closer.score += 3; changes.push(closer.name + ' 結案成功 +3 分');
            G.players.forEach(p => { if (p.id !== closer.id && p.attitude === 'support') { p.score += 2; changes.push(p.name + ' 力挺猜中 +2 分'); } });
            closer.monsters.push({ monster: m, faceUp: true });
        } else {
            G.players.forEach(p => { if (p.id !== closer.id && p.attitude === 'scoff') { p.score += 2; changes.push(p.name + ' 訕笑猜中 +2 分'); } });
            if (!changes.length) changes.push('沒有人訕笑，無人得分');
            closer.monsters.push({ monster: m, faceUp: false });
        }
        if (success) {
            this.setExpression(closer.id, 'celebrate', 3400);
            G.players.forEach(p => { if (p.id !== closer.id) this.setExpression(p.id, 'happy', 3000); });
            this.spawnConfetti();
        } else {
            this.setExpression(closer.id, 'cry', 3400);
            G.players.forEach(p => { if (p.id !== closer.id) this.setExpression(p.id, p.attitude === 'scoff' ? 'laugh' : 'sad', 3000); });
        }
        this.log('結算：總戰力 ' + finalTot + '／需求 ' + m.hp + (result.condOk ? '' : '（特殊條件未達成）') + ' → ' + (success ? '結案成功' : '結案失敗') + '。' + changes.join('；'), success ? 'lg-good' : 'lg-bad');

        const people: SettlePerson[] = G.players.map(p => ({ name: p.id === 0 ? '你' : p.name, closer: p.id === closer.id, attitude: p.id === closer.id ? null : p.attitude }));
        await this.showSettlePaper(m, closer.name, G.board, by => G.players[by].name, result, success, finalTot, penalty, changes, G.roundIdx >= G.monsterDeck.length - 1, null, people);
        if (token !== this.gameToken) return;
        await this.monsterSettleReaction(closer, success, m, token);
    }

    /**
     * The results sheet: the played cards are flipped one at a time (翻下一張), each showing what was declared,
     * what it really is and what it adds; then the monster's rule corrections; then the verdict and everyone's points.
     * Resolves when it closes (its last button, or settleClose() from outside).
     */
    private async showSettlePaper(m: Monster, closerName: string, board: BoardEntry[], nameOf: (by: number) => string, result: PowerResult,
        success: boolean, finalTot: number, penalty: number, changes: string[], last: boolean, onNext: (() => void) | null,
        people: SettlePerson[]) {
        const o = this.ovSettle, P = o.paper;
        clearChildren(P);
        label(P, '翻牌判決：' + m.name, 40, '#7a3e12', 0, 452, { bold: true });
        label(P, closerName + ' 結案・需求 ' + m.hp + '・成功 +' + m.score + ' 分・假單＝' + m.leave + '・特殊規則：' + m.rule, 21, '#8a6238', 0, 406, { bold: true });

        // left: monster, running total, verdict, points
        const LX = -575;
        const smImg = spriteH(P, this.sf(monsterCharPath(m)), 210, LX, 245);
        const totalLbl = label(P, '', 34, '#5a3414', LX, 112, { bold: true });
        const BW = 440, BH = 24;
        panel('sp-bg', P, BW, BH, LX, 74, hex('#e5d2ad'), hex('#b98a4a'), 2, 12);
        const barNode = mkNode('sp-fill', P, BW, BH, LX - BW / 2, 74);
        const bar = barNode.addComponent(Graphics);
        const condRow = mkNode('cond', P, 10, 30, LX, 34);
        const verdict = mkNode('verdict', P, 460, 420, LX, -190);
        // right: the cards, then the step-by-step log
        const RX = 200, RW = 1080;
        const n = board.length;
        const perRow = Math.min(7, Math.max(1, n)), cellW = 152, cellH = 232;
        const rows = Math.max(1, Math.ceil(n / perRow));
        // more than two rows of cards: shrink the grid so the log keeps its room
        const gridScale = rows > 2 ? 2 / rows : 1;
        const gridTop = 380, gridH = rows * cellH * gridScale;
        const grid = mkNode('grid', P, perRow * cellW, rows * cellH, RX, gridTop - gridH / 2);
        grid.setScale(gridScale, gridScale, 1);
        if (!n) label(P, '桌上沒有任何戰鬥卡', 24, '#8a6238', RX, 300, { bold: true });
        type Cell = { card: Sprite; top: Label; bottom: Label; node: Node };
        const cells: Cell[] = board.map((e, i) => {
            const col = i % perRow, r = Math.floor(i / perRow);
            const x = -perRow * cellW / 2 + cellW / 2 + col * cellW, y = rows * cellH / 2 - cellH / 2 - r * cellH;
            const node = mkNode('cell', grid, cellW, cellH, x, y);
            const card = sprite(node, this.sf('img/cards/battle-back'), 114, 160, 0, 30);
            const top = label(node, '宣告 ' + shortLabel(e.declared), 21, '#5a3414', 0, -66, { bold: true });
            const bottom = label(node, nameOf(e.by), 19, '#8a6238', 0, -94, { bold: true });
            return { card, top, bottom, node };
        });
        const logTop = gridTop - gridH - 10;
        const logH = Math.max(150, logTop + 388);
        const logBox = panel('log', P, RW, logH, RX, logTop - logH / 2, hex('#f6e3bf'), hex('#d4ad72'), 2, 16);
        const logLbl = label(logBox, '', 22, '#5a3414', -RW / 2 + 20, logH / 2 - 14, { w: RW - 40, align: 'left', ax: 0, ay: 1, valign: 'top', lineH: 30 });
        const lines: string[] = [];
        const addLine = (s: string) => {
            lines.push(s);
            const max = Math.floor((logH - 24) / 30);
            logLbl.string = lines.slice(-max).join('\n');
        };

        let running = 0;
        const counts: Record<CardType, number> = { sword: 0, computer: 0, leave: 0 };
        const drawBar = (val: number, done: boolean) => {
            totalLbl.string = '實際總和 ' + val + ' ／ 需求 ' + m.hp;
            totalLbl.color = hex(done ? (success ? '#2f8a22' : '#c0392b') : '#5a3414');
            bar.clear();
            const maxV = Math.max(m.hp * 1.3, val, 1);
            if (val > 0) drawRound(bar, BW * Math.min(1, val / maxV), BH, BH / 2, hex(val >= m.hp ? '#6fe05a' : '#ffb03a'), null, 0, 0, 0.5);
            const nx = BW * m.hp / maxV;
            bar.strokeColor = hex('#7a3e12'); bar.lineWidth = 4; bar.moveTo(nx, -BH / 2 - 8); bar.lineTo(nx, BH / 2 + 8); bar.stroke();
        };
        const drawCond = () => {
            clearChildren(condRow);
            if (!m.need) return;
            const list = (Object.keys(m.need) as CardType[]).map(z => {
                const need = (m.need as any)[z], ok = counts[z] >= need;
                return this.chip(condRow, ZONE_STYLE[z].short + ' ' + counts[z] + '／需 ' + need + (ok ? ' ✓' : ''), ok ? '#6fbf5a' : '#b98a4a', '#ffffff', 17);
            });
            this.layoutRow(list, 6, 'center');
        };
        drawBar(0, false); drawCond();
        addLine('全桌 ' + n + ' 張蓋牌，按「翻下一張」一張一張翻開：說謊的牌會標出來，總和用實際的牌算。');

        const shake = () => {
            if (!smImg.isValid) return;
            Tween.stopAllByTarget(smImg.node);
            smImg.node.setPosition(LX, 245, 0);
            tween(smImg.node).to(0.08, { position: new Vec3(LX - 12, 245, 0) }).to(0.08, { position: new Vec3(LX + 8, 245, 0) }).to(0.08, { position: new Vec3(LX, 245, 0) }).start();
        };
        const flip = (i: number, quick: boolean) => {
            const e = board[i], part = result.parts[i], c = cells[i];
            const lie = isLie(e.card, e.declared);
            const show = () => {
                c.card.spriteFrame = this.sf(cardImgPath(e.card));
                c.top.string = '實際 ' + shortLabel(e.card) + ' ' + signed(part.value);
                c.top.color = hex(part.value > 0 ? '#2f8a22' : part.value < 0 ? '#c0392b' : '#8f8596');
                c.bottom.string = nameOf(e.by) + (lie ? '・宣' + shortLabel(e.declared) : '');
                if (lie) {
                    const tag = panel('lie', c.node, 84, 34, 0, 112, hex('#d9553f'), hex('#7a1d12'), 2, 12);
                    label(tag, '說謊！', 21, '#ffffff', 0, 0, { bold: true });
                }
            };
            if (quick) show();
            else {
                tween(c.card.node).to(0.12, { scale: new Vec3(0, 1, 1) }).call(show).to(0.16, { scale: new Vec3(1.08, 1.08, 1) }).to(0.08, { scale: new Vec3(1, 1, 1) }).start();
                this.sfx('flip');
                shake();
            }
            running += part.value;
            counts[e.card.type]++;
            addLine((i + 1) + '. ' + nameOf(e.by) + ' 宣告「' + declareLabel(e.declared) + '」→ 實際「' + cardLabel(e.card) + '」' + (lie ? '（說謊！）' : '') +
                '：' + (part.note && part.card.type !== 'leave' ? part.note + '，' : '') + (e.card.type === 'leave' ? '假單＝' + m.leave + '，' : '') + signed(part.value) + '　累計 ' + running);
        };
        // rule corrections that only make sense once every card is up
        const hasRules = result.parts.some(p => p.excluded) || penalty > 0 || result.condNotes.length > 0;
        const applyRules = () => {
            result.parts.forEach((p, i) => {
                if (!p.excluded) return;
                running -= p.value;
                const c = cells[i];
                c.top.string = '不計（' + shortLabel(p.card) + '）';
                c.top.color = hex('#8f8596');
                opacity(c.card.node).opacity = 110;
                addLine('規則修正：' + m.name + '「' + m.rule + '」→ ' + cardLabel(p.card) + ' 不計，' + signed(-p.value) + '　累計 ' + running);
            });
            if (penalty) { running -= penalty; addLine('規則修正：結案者信用破產，總戰力 −' + penalty + '　累計 ' + running); }
            result.condNotes.forEach(cn => addLine('特殊條件：' + cn.text));
        };

        const people2 = people.map(p => {
            if (p.closer) return { p, pts: success ? 3 : 0, why: success ? '結案成功・正面怪物（最後 +' + m.score + '）' : '結案失敗・背面怪物（最後 −2）' };
            if (!p.attitude) return { p, pts: 0, why: '沒有表態' };
            const hit = (p.attitude === 'support') === success;
            return { p, pts: hit ? 2 : 0, why: (p.attitude === 'support' ? '力挺' : '訕笑') + (hit ? '猜中 +2' : '沒猜中 0') };
        });
        const showVerdict = () => {
            running = finalTot;
            drawBar(finalTot, true);
            const why = finalTot < m.hp ? '實際總和 ' + finalTot + ' 不到需求 ' + m.hp : !result.condOk ? '特殊條件沒有達成' : '實際總和 ' + finalTot + ' ≥ 需求 ' + m.hp + (result.condNotes.length ? '，條件也達成' : '');
            addLine('判決：' + why + ' → ' + (success ? '結案成功！' : '結案失敗…'));
            const ban = panel('banner', verdict, 440, 78, 0, 170, hex(success ? '#6fbf5a' : '#d9553f'), hex(success ? '#2f6a22' : '#6e1d12'), 4, 20);
            label(ban, success ? '結案成功！' : '結案失敗…', 40, '#ffffff', 0, 0, { bold: true, outline: success ? '#2f6a22' : '#6e1d12', outlineW: 3 });
            label(verdict, why, 22, '#8a6238', 0, 110, { bold: true, w: 440 });
            label(verdict, '這一輪得分', 24, '#7a3e12', 0, 70, { bold: true });
            people2.forEach((x, i) => {
                const y = 28 - i * 52;
                const row = panel('pt', verdict, 440, 46, 0, y, hex(x.pts > 0 ? '#e4f4d8' : '#f6e3bf'), hex('#d4ad72'), 2, 12);
                label(row, x.p.name, 22, '#5a3414', -205, 0, { bold: true, ax: 0 });
                label(row, x.why, 18, '#8a6238', 20, 0, { ax: 0.5, bold: true });
                label(row, x.pts ? '+' + x.pts : '0', 26, x.pts ? '#2f8a22' : '#8f8596', 205, 0, { bold: true, ax: 1 });
            });
            this.sfx(success ? 'good' : 'bad');
            if (smImg.isValid) {
                if (success) tween(smImg.node).to(0.5, { angle: 80 }, { easing: 'quadIn' }).start();
                else tween(smImg.node).repeat(3, tween(smImg.node).to(0.15, { position: new Vec3(LX, 267, 0) }).to(0.15, { position: new Vec3(LX, 245, 0) })).start();
            }
        };

        // the steps the big button walks through
        let flipped = 0, stage: 'flip' | 'rules' | 'verdict' | 'done' = n ? 'flip' : hasRules ? 'rules' : 'verdict';
        const close = () => {
            this.sfx('click'); if (onNext) onNext(); this.showOverlay(o, false);
            const r = (o as any)._resolve; (o as any)._resolve = null; if (r) r();
        };
        const main = new Btn(P, '', 420, 78, RX - 150, -440, STYLE.primary, () => { if (stage !== 'done') this.sfx('click'); advance(false); });
        const all = new Btn(P, '全部翻開', 240, 66, RX + 220, -440, STYLE.normal, () => {
            this.sfx('click');
            while (stage === 'flip') advance(true);
            if (stage === 'rules') advance(true);
            if (stage === 'verdict') advance(true);
        });
        const label2 = () => {
            if (stage === 'flip') main.setText('翻下一張（' + (flipped + 1) + '／' + n + '）');
            else if (stage === 'rules') main.setText('套用怪物規則');
            else if (stage === 'verdict') main.setText('看判決');
            else main.setText(last ? '看最終結算' : '繼續：下一隻怪物');
            all.node.active = stage !== 'done';
        };
        const advance = (quick: boolean) => {
            if (stage === 'flip') {
                flip(flipped, quick); flipped++;
                drawBar(running, false); drawCond();
                if (flipped >= n) stage = hasRules ? 'rules' : 'verdict';
            } else if (stage === 'rules') {
                applyRules(); drawBar(running, false); stage = 'verdict';
            } else if (stage === 'verdict') {
                showVerdict(); stage = 'done';
            } else { close(); return; }
            label2();
        };
        (o as any)._advance = advance;
        label2();

        this.showOverlay(o, true);
        this.renderAll();
        await new Promise<void>(resolve => { (o as any)._resolve = resolve; });
    }
    private settleClose() {
        const o = this.ovSettle;
        const r = (o as any)._resolve; (o as any)._resolve = null;
        if (o.root.active) this.showOverlay(o, false);
        if (r) r();
    }

    private async monsterSettleReaction(closer: Player, success: boolean, m: Monster, token: number) {
        this.monsterNervous(false);
        const b = this.monsterBody;
        Tween.stopAllByTarget(b);
        b.angle = 0;
        if (success) {
            tween(b).to(0.7, { angle: 90 }, { easing: 'bounceOut' }).start();
            this.sfx('bad');
        } else {
            tween(b).repeat(3, tween(b).to(0.18, { position: new Vec3(0, 30, 0) }, { easing: 'quadOut' }).to(0.18, { position: new Vec3(0, 0, 0) }, { easing: 'quadIn' })).start();
            this.monsterStars.node.active = false;
            this.sfx('challenge');
        }
        await sleep(success ? 1150 : 1250);
        if (token !== this.gameToken) return;
        // monster card flies to the closer's seat
        const dstNode = this.seatAnchor(closer.id);
        if (dstNode) {
            const s = toLocal(this.fxLayer, worldPos(this.monsterRoot)), t = toLocal(this.fxLayer, worldPos(dstNode));
            s.y += 130;
            const spr = sprite(this.fxLayer, this.sf(success ? monsterCardPath(m) : 'img/cards/monster-back'), 120, 168, s.x, s.y);
            const n = spr.node;
            await new Promise<void>(r => tween(n)
                .to(0.37, { position: new Vec3((s.x + t.x) / 2, (s.y + t.y) / 2 + 90, 0), angle: -10, scale: new Vec3(0.9, 0.9, 1) }, { easing: 'sineOut' })
                .to(0.31, { position: new Vec3(t.x, t.y, 0), angle: 0, scale: new Vec3(0.5, 0.5, 1) }, { easing: 'sineIn' })
                .call(() => r()).start());
            n.destroy();
            this.landRing(t);
        }
        tween(opacity(b)).to(0.3, { opacity: 0 }).start();
        await sleep(420);
        b.angle = 0; b.setPosition(0, 0, 0);
    }

    private spawnConfetti() {
        const colors = ['#ffd24d', '#ff7d9c', '#8fd0e8', '#a8d98a', '#f2a65a', '#fff3d9'];
        for (let i = 0; i < 38; i++) {
            const x = (Math.random() * 0.84 - 0.42) * DESIGN_W;
            const n = mkNode('confetti', this.fxLayer, 14, 22, x, DESIGN_H / 2 + 20);
            const g = n.addComponent(Graphics);
            g.fillColor = hex(colors[i % colors.length]); g.rect(-7, -11, 14, 22); g.fill();
            const dur = 1.5 + Math.random() * 1.1;
            tween(n).delay(Math.random() * 0.35)
                .to(dur, { position: new Vec3(x + Math.random() * 130 - 65, DESIGN_H / 2 - (0.52 + Math.random() * 0.36) * DESIGN_H, 0), angle: 360 + Math.random() * 540 }, { easing: 'quadOut' })
                .call(() => n.destroy()).start();
        }
    }

    /* ---------- final ---------- */
    private showFinal() {
        const G = this.G!;
        G.phase = 'final'; this.setActions([]); this.hideDeclare(); this.setStatus('');
        this.setMusic('theme');
        const rows = G.players.map(p => { const f = finalTotal(p); return { p, total: f.total, monsterScore: f.monsterScore }; })
            .sort((a, b) => b.total - a.total || b.p.hand.length - a.p.hand.length);
        const winner = rows[0];
        this.log('最終結算：' + rows.map(r => r.p.name + ' ' + r.total + ' 分').join('、'), 'lg-round');
        const o = this.ovFinal, P = o.paper;
        clearChildren(P);
        label(P, '最終結算', 42, '#7a3e12', 0, 450, { bold: true });
        const ban = panel('banner', P, 700, 70, 0, 380, hex('#6fbf5a'), hex('#2f6a22'), 4, 20);
        label(ban, winner.p.id === 0 ? '你獲勝了！（' + winner.p.charName + '）' : winner.p.name + ' 獲勝！', 34, '#ffffff', 0, 0, { bold: true, outline: '#2f6a22', outlineW: 3 });
        label(P, '指示物分＋正面怪物分−背面怪物每張 2 分（平手比剩餘手牌）', 20, '#8a6238', 0, 320, { bold: true });
        rows.forEach((r, i) => {
            const p = r.p, y = 240 - i * 122;
            const row = panel('row', P, 1200, 110, 0, y, hex(i === 0 ? '#ffe7a8' : '#f6e3bf'), hex(i === 0 ? '#e08a1e' : '#d4ad72'), i === 0 ? 4 : 2, 18);
            label(row, String(i + 1), 44, i === 0 ? '#e08a1e' : '#8a6238', -555, 0, { bold: true });
            spriteH(row, this.sf(charPath(p.charKey)), 92, -470, 0);
            label(row, p.name + (p.name !== p.charName ? '（' + p.charName + '）' : ''), 28, '#5a3414', -410, 24, { bold: true, ax: 0 });
            label(row, '指示物 ' + p.score + ' 分・怪物 ' + (r.monsterScore >= 0 ? '+' : '') + r.monsterScore + ' 分・剩餘手牌 ' + p.hand.length + ' 張', 19, '#8a6238', -410, -20, { ax: 0 });
            p.monsters.forEach((x, k) => {
                const s = sprite(row, this.sf(x.faceUp ? monsterCardPath(x.monster) : 'img/cards/monster-back'), 54, 76, 190 + k * 46, 0);
                if (!x.faceUp) opacity(s.node).opacity = 170;
            });
            label(row, r.total + ' 分', 40, '#7a3e12', 545, 0, { bold: true, ax: 1 });
        });
        if (this.online) this.onlineFinalButtons(P);
        else new Btn(P, '再玩一局', 320, 74, 0, -440, STYLE.primary, () => {
            this.sfx('click');
            this.showOverlay(o, false);
            this.previewState(G.players.length);
            this.syncSetup(G.players.length);
            this.showOverlay(this.ovSetup, true);
        });
        this.showOverlay(o, true);
        this.renderAll();
        this.setExpression(winner.p.id, 'celebrate', 4000);
        if (winner.p.id === 0) this.spawnConfetti();
        this.sfx(winner.p.id === 0 ? 'good' : 'bad');
    }

    /* ---------- monster card enlarge ---------- */
    private openMonsterCard() {
        const G = this.G;
        if (!G || !G.monster) return;
        this.sfx('click');
        const P = this.ovEnlarge.paper;
        clearChildren(P);
        sprite(P, this.sf(monsterCardPath(G.monster)), 560, 784, 0, 0);
        this.showOverlay(this.ovEnlarge, true);
    }

    /* =========================================================== */
    /*  online (線上多人) — layout follows 逆時孤島's online hall     */
    /* =========================================================== */
    private net: NetRoom | null = null;
    private online = false;
    private roomCode = '';
    private netStatus = '';
    private roomNote = '';
    private publicRooms: PublicRoom[] = [];
    private loadingRooms = false;
    private roomFilter: 'all' | 'open' | 'almost' = 'all';
    private roomsPage = 0;
    private setupTitle = '';
    private setupSeats = 4;
    private creatingRoom = false;
    private pendingSetup: { title: string; seats: number } | null = null;
    private editingTitle: string | null = null;
    private ovHall!: Overlay;
    private ovRoom!: Overlay;
    private hallRefs: any = {};
    private roomRefs: any = {};
    private roomsTimer: any = null;
    private steps: { events: DungeonEvent[]; view: DungeonView }[] = [];
    private stepping = false;
    private stepWaiters: (() => void)[] = [];
    private onlineView: DungeonView | null = null;
    private askToken = 0;

    private buildOnlineOverlays() {
        this.buildHall();
        this.buildRoom();
    }

    /* ---------- 線上大廳: create a room on the left, the open rooms on the right ---------- */
    private buildHall() {
        const o = this.ovHall = this.makeOverlay('Hall', 1800, 960, null);
        o.root.active = true; // EditBox builds its labels on preload
        const P = o.paper, H = this.hallRefs;
        // the hall's own picture fills the screen; the panels sit on it, see-through enough to show it
        const art = sprite(o.root, this.sf('img/ui/hall'), DESIGN_W, DESIGN_H);
        art.node.name = 'HallArt';
        P.setSiblingIndex(o.root.children.length - 1); // panels above the picture
        panel('bg', P, 1800, 960, 0, 0, hex('#21142c', 40), hex('#c99a4e'), 4, 26);
        panel('head', P, 1760, 96, 0, 420, hex('#1a0f24', 200), null, 0, 18);
        label(P, '線上大廳', 46, '#ffd24d', -860, 420, { bold: true, ax: 0, outline: '#4a2008', outlineW: 3 });
        label(P, '開一間房，或加入朋友的房間。', 21, '#d9c2a0', -630, 414, { ax: 0 });
        new Btn(P, '遊戲規則', 160, 52, 470, 420, STYLE.dark, () => { this.sfx('click'); this.showOverlay(this.ovRules, true); });
        new Btn(P, '返回主畫面', 200, 52, 680, 420, STYLE.dark, () => { this.sfx('click'); this.closeHall(); });

        // left: the new room's settings, chosen before it exists
        const L = panel('make', P, 600, 800, -570, -45, hex('#2e1d3c', 196), hex('#8a6a9a'), 3, 18);
        label(L, '建立房間', 32, '#fff3d9', -272, 355, { bold: true, ax: 0 });
        label(L, '先設定好再開房', 18, '#bfa8cf', 272, 355, { ax: 1 });
        panel('rule', L, 552, 2, 0, 322, hex('#8a6a9a'));
        label(L, '你的暱稱', 21, '#ffd24d', -272, 290, { bold: true, ax: 0 });
        H.nick = editBox(L, 552, 52, 0, 248, { placeholder: '例如 小明，最多 8 字', maxLength: 8, fill: '#fff7e6', align: 'left' });
        H.nick.node.on(EditBox.EventType.TEXT_CHANGED, () => { this.nickname = (H.nick.string || '').trim().slice(0, 8); this.savePrefs(); this.refreshHallTitleHint(); });
        label(L, '房間名稱', 21, '#ffd24d', -272, 196, { bold: true, ax: 0 });
        label(L, '不填就用「暱稱 的房間」', 16, '#bfa8cf', 272, 196, { ax: 1 });
        H.title = editBox(L, 552, 52, 0, 154, { placeholder: '', maxLength: 16, fill: '#fff7e6', align: 'left' });
        H.title.node.on(EditBox.EventType.TEXT_CHANGED, () => { this.setupTitle = H.title.string || ''; });
        label(L, '人數', 21, '#ffd24d', -272, 100, { bold: true, ax: 0 });
        label(L, '開局時空位由電腦水豚補上', 16, '#bfa8cf', 272, 100, { ax: 1 });
        H.counts = [3, 4, 5].map((n, i) => new Btn(L, n + ' 人・怪物 ' + MONSTER_COUNT[n] + ' 隻', 176, 56, (i - 1) * 188, 52, STYLE.dark, () => {
            this.sfx('click'); this.setupSeats = n; this.refreshHallCounts();
        }));
        H.counts.forEach((b: Btn) => { b.lbl.fontSize = 19; });
        label(L, '建好後會直接進入茶水間，等同事到齊再開局；室長之後仍可改房名和人數。', 17, '#d9c2a0', 0, -10, { w: 552, align: 'left' });
        H.create = new Btn(L, '＋ 建立房間', 552, 72, 0, -96, STYLE.primary, () => this.createRoom());
        H.quick = new Btn(L, '快速加入一間房', 552, 58, 0, -180, STYLE.dark, () => {
            this.sfx('click');
            const best = this.publicRooms.filter(r => r.players < r.capacity).sort((a, b) => b.players - a.players)[0];
            if (best) this.joinRoom(best.code);
            else { this.netStatus = '現在沒有空位的房間，自己開一間吧。'; this.renderHallList(); }
        });
        H.quickHint = label(L, '', 16, '#bfa8cf', 0, -228);
        H.resume = new Btn(L, '', 552, 52, 0, -286, STYLE.green, () => { const code = lastSeatRoom(); if (code) this.joinRoom(code); });
        label(L, '朋友傳來的連結，打開就會自動進房。', 16, '#bfa8cf', 0, -350);

        // right: the open rooms
        const R = panel('list', P, 1120, 800, 300, -45, hex('#2e1d3c', 186), hex('#8a6a9a'), 3, 18);
        label(R, '房間列表', 32, '#fff3d9', -520, 355, { bold: true, ax: 0 });
        H.count = label(R, '載入中…', 18, '#bfa8cf', -340, 352, { ax: 0 });
        new Btn(R, '重新整理', 150, 46, 460, 355, STYLE.dark, () => { this.sfx('click'); this.netStatus = ''; this.refreshRooms(); });
        panel('rule', R, 1060, 2, 0, 322, hex('#8a6a9a'));
        H.code = editBox(R, 800, 54, -130, 270, { placeholder: '輸入朋友給的 6 碼房間代碼', maxLength: 6, fill: '#fff7e6', fontSize: 24 });
        const joinByCode = () => {
            const typed = (H.code.string || '').trim().toUpperCase();
            if (validRoomCode(typed)) this.joinRoom(typed);
            else { this.netStatus = '房間代碼是 6 個英文字母或數字，請再確認一次。'; this.renderHallList(); }
        };
        H.code.node.on(EditBox.EventType.EDITING_RETURN, joinByCode);
        new Btn(R, '用代碼加入', 220, 54, 410, 270, STYLE.primary, () => { this.sfx('click'); joinByCode(); });
        H.filters = ([['all', '全部房間'], ['open', '還有空位'], ['almost', '快滿了']] as const).map(([key, text], i) =>
            new Btn(R, text, 140, 44, -455 + i * 152, 206, STYLE.dark, () => {
                this.sfx('click'); this.roomFilter = key; this.roomsPage = 0; this.renderHallList();
            }));
        H.list = mkNode('rooms', R, 1060, 560, 0, -60);
        H.status = label(R, '', 18, '#f2a990', 0, -372, { w: 1040 });
        o.root.active = false;
    }

    private refreshHallCounts() {
        const H = this.hallRefs;
        H.counts.forEach((b: Btn, i: number) => b.setStyle(i + 3 === this.setupSeats ? STYLE.sel : STYLE.dark));
    }
    private refreshHallTitleHint() {
        this.hallRefs.title.placeholder = (this.currentNickname() || '同事') + ' 的房間';
    }

    private openHall() {
        this.sfx('click');
        this.unlockMusic();
        const H = this.hallRefs;
        this.showOverlay(this.ovSetup, false);
        this.showOverlay(this.ovRoom, false);
        this.showOverlay(this.ovHall, true);
        H.nick.string = this.nickname;
        H.title.string = this.setupTitle;
        this.refreshHallTitleHint();
        this.refreshHallCounts();
        const last = lastSeatRoom();
        H.resume.node.active = !!last;
        if (last) H.resume.setText('回到上一個房間 ' + last);
        this.renderHallList();
        this.refreshRooms();
        clearInterval(this.roomsTimer);
        this.roomsTimer = setInterval(() => { if (this.ovHall.root.active) this.refreshRooms(); }, 15000);
    }

    private closeHall() {
        clearInterval(this.roomsTimer);
        this.netStatus = '';
        this.showOverlay(this.ovHall, false);
        this.syncSetup(this.setupCount);
        this.previewState(this.setupCount);
        this.showOverlay(this.ovSetup, true);
    }

    private async refreshRooms() {
        this.loadingRooms = true;
        this.renderHallList();
        try {
            this.publicRooms = await fetchPublicRooms();
        } catch (e) {
            this.netStatus = '連不上房間服務，請稍後再按「重新整理」。';
        }
        this.loadingRooms = false;
        if (this.ovHall.root.active) this.renderHallList();
    }

    private roomState(r: PublicRoom) {
        if (r.players >= r.capacity) return 'full';
        return r.capacity - r.players <= 1 ? 'almost' : 'open';
    }

    private renderHallList() {
        const H = this.hallRefs, host: Node = H.list;
        clearChildren(host);
        H.filters.forEach((b: Btn, i: number) => b.setStyle((['all', 'open', 'almost'] as const)[i] === this.roomFilter ? STYLE.sel : STYLE.dark));
        const rooms = this.publicRooms;
        const joinable = rooms.filter(r => r.players < r.capacity);
        H.count.string = this.loadingRooms && !rooms.length ? '載入中…' : '共 ' + rooms.length + ' 間房間・' + joinable.length + ' 間可以加入';
        H.quickHint.string = joinable.length ? '會挑一間還有空位、人最多的房間。' : '目前沒有可以加入的房間。';
        H.create.setText(this.creatingRoom ? '正在建立房間…' : '＋ 建立房間');
        H.status.string = this.netStatus;
        const shown = rooms.filter(r => this.roomFilter === 'all' || (this.roomFilter === 'open' ? r.players < r.capacity : this.roomState(r) === 'almost'));
        const pageSize = 4;
        const pages = Math.max(1, Math.ceil(shown.length / pageSize));
        this.roomsPage = Math.min(this.roomsPage, pages - 1);
        const page = shown.slice(this.roomsPage * pageSize, (this.roomsPage + 1) * pageSize);
        if (!page.length) {
            const empty = panel('empty', host, 1040, 240, 0, 80, hex('#1e1229', 200), hex('#5d4a6a'), 2, 14);
            label(empty, this.loadingRooms ? '正在找開放中的房間…' : rooms.length ? '沒有符合條件的房間' : '目前沒有開放的房間', 26, '#fff3d9', 0, 28, { bold: true });
            label(empty, rooms.length ? '換一個篩選條件看看。' : '在左邊建一間房，把房間代碼傳給朋友吧。', 19, '#bfa8cf', 0, -24);
        }
        page.forEach((r, i) => {
            const state = this.roomState(r);
            const card = panel('room', host, 1040, 104, 0, 200 - i * 116, hex(state === 'full' ? '#241730' : '#3a2550'), hex(state === 'full' ? '#4a3a5a' : '#8a6a9a'), 2, 12);
            const name = label(card, r.name, 24, state === 'full' ? '#a898b8' : '#fff3d9', -490, 16, { bold: true, ax: 0, align: 'left' });
            name.overflow = Label.Overflow.SHRINK; size(name.node, 380, 34);
            const minutes = Math.max(0, Math.floor((Date.now() - r.createdAt) / 60000));
            const age = minutes < 1 ? '剛剛開房' : minutes < 60 ? minutes + ' 分鐘前開房' : Math.floor(minutes / 60) + ' 小時前開房';
            label(card, '代碼 ' + r.code + '・' + age, 17, '#bfa8cf', -490, -20, { ax: 0 });
            const barW = 200, share = Math.min(1, r.players / Math.max(1, r.capacity));
            panel('bar', card, barW, 14, 20, 0, hex('#120a1a'), null, 0, 7);
            const tint = state === 'open' ? '#ffd24d' : state === 'almost' ? '#f2a65a' : '#8f8596';
            if (share > 0) panel('fill', card, Math.max(14, barW * share), 14, 20 - barW / 2 + Math.max(14, barW * share) / 2, 0, hex(tint), null, 0, 7);
            label(card, r.players + ' / ' + r.capacity + ' 人', 20, '#fff3d9', 180, 0, { bold: true });
            const tag = panel('tag', card, 96, 34, 300, 0, hex('#1e1229'), hex(tint), 2, 17);
            label(tag, state === 'full' ? '已滿' : state === 'almost' ? '快滿了' : '等待中', 17, tint, 0, 0, { bold: true });
            if (state === 'full') label(card, '等有人離開', 18, '#a898b8', 440, 0);
            else new Btn(card, '加入', 120, 54, 440, 0, STYLE.primary, () => { this.sfx('click'); this.joinRoom(r.code); });
        });
        if (pages > 1) {
            if (this.roomsPage > 0) new Btn(host, '上一頁', 130, 44, -170, -262, STYLE.dark, () => { this.roomsPage--; this.renderHallList(); });
            label(host, (this.roomsPage + 1) + ' / ' + pages, 20, '#d9c2a0', 0, -262);
            if (this.roomsPage < pages - 1) new Btn(host, '下一頁', 130, 44, 170, -262, STYLE.dark, () => { this.roomsPage++; this.renderHallList(); });
        }
    }

    private async createRoom() {
        if (this.creatingRoom) return;
        this.sfx('click');
        this.creatingRoom = true;
        this.netStatus = '正在建立房間…';
        this.renderHallList();
        let code = '';
        try { code = await createRoomCode(); }
        catch (e) { this.netStatus = '連不上伺服器：' + (e instanceof Error ? e.message : '請稍後再試。'); }
        this.creatingRoom = false;
        if (code) this.joinRoom(code, { title: cleanTitle(this.setupTitle), seats: this.setupSeats });
        else this.renderHallList();
    }

    /** Connects to a room and follows it: the waiting room, the game starting, and every move after that. */
    private joinRoom(code: string, setup: { title: string; seats: number } | null = null) {
        this.leaveRoomQuietly();
        this.pendingSetup = setup;
        this.roomCode = code;
        this.netStatus = '連線中…';
        this.roomNote = '';
        const net = this.net = new NetRoom(code, this.currentNickname());
        net.onLobby = lobby => {
            if (this.net !== net) return;
            rememberRoom(code);
            if (this.netStatus === '連線中…') this.netStatus = '';
            const me = net.me;
            if (me) {
                this.selChar = me.profile;
                // A default nickname follows the capybara the server gave this player.
                const own = CHARACTERS[me.profile]?.name;
                if (own && !lobby.started && (!me.name || (me.name !== own && CHARACTERS.some(c => c.name === me.name)))) {
                    this.nickname = own;
                    this.savePrefs();
                    if (this.roomRefs.nick) this.roomRefs.nick.string = own;
                    net.rename(own);
                } else if (me.name && me.name !== this.nickname && this.roomRefs.nick && !this.roomRefs.nick.isFocused()) {
                    // the room remembers this seat's name (e.g. after a refresh): show that one
                    this.nickname = me.name;
                    this.savePrefs();
                    this.roomRefs.nick.string = me.name;
                }
                if (this.pendingSetup && me.host && !lobby.started) {
                    const s = this.pendingSetup;
                    this.pendingSetup = null;
                    if (s.title && s.title !== lobby.title) net.setTitle(s.title);
                    if (s.seats !== lobby.seats) net.setSeats(s.seats);
                }
            }
            if (!lobby.started && this.online) {
                // The host started over: everyone back to the waiting room.
                this.exitOnlineGame();
                this.openRoomOverlay();
                return;
            }
            if (!this.online) this.openRoomOverlay();
            else if (this.ovRoom.root.active) this.renderRoom();
        };
        net.onGame = view => { if (this.net === net) this.enterOnline(view); };
        net.onStep = (events, view) => {
            if (this.net !== net) return;
            if (!this.online) this.enterOnline(view);
            this.pushStep(events, view);
        };
        net.onError = (message, fatal) => {
            if (this.net !== net) return;
            this.netStatus = message;
            if (fatal && message.indexOf('另一個分頁') < 0) forgetSeatRoom(net.code);
            if (fatal) {
                this.net = null;
                this.roomCode = '';
                rememberRoom('');
                if (this.online) this.exitOnlineGame();
                this.showOverlay(this.ovRoom, false);
                this.openHall();
                this.netStatus = message;
                this.renderHallList();
                return;
            }
            if (this.online) this.toast(message, undefined, 2200);
            else if (this.ovRoom.root.active) this.renderRoom();
        };
        net.onStatus = connected => {
            if (this.net !== net) return;
            this.netStatus = connected ? '' : '連線中斷，正在重新連線…';
            if (this.online && !connected) this.toast('連線中斷', '正在重新連線…', 2500);
            if (this.ovRoom.root.active) this.renderRoom();
        };
        clearInterval(this.roomsTimer);
        this.showOverlay(this.ovHall, false);
        this.openRoomOverlay();
    }

    private leaveRoomQuietly() {
        this.editingTitle = null;
        this.pendingSetup = null;
        if (this.net) this.net.leave();
        this.net = null;
        this.roomCode = '';
        rememberRoom('');
    }

    /** Leaves the room for good (during a game the seat is played by the computer). */
    private leaveRoom() {
        this.sfx('click');
        this.leaveRoomQuietly();
        if (this.online) this.exitOnlineGame();
        this.showOverlay(this.ovRoom, false);
        this.netStatus = '';
        this.openHall();
    }

    /* ---------- 茶水間 (waiting room) ---------- */
    private buildRoom() {
        const o = this.ovRoom = this.makeOverlay('Room', 1800, 960, null);
        o.root.active = true;
        const P = o.paper, R = this.roomRefs;
        panel('bg', P, 1800, 960, 0, 0, hex('#21142c', 248), hex('#c99a4e'), 4, 26);
        R.left = mkNode('left', P, 780, 900, -470, 0);
        const right = panel('pick', P, 900, 880, 430, -10, hex('#2e1d3c', 245), hex('#8a6a9a'), 3, 18);
        label(right, '選擇角色與暱稱', 32, '#fff3d9', -420, 392, { bold: true, ax: 0 });
        label(right, '每隻水豚只能由一個人選', 18, '#bfa8cf', 420, 392, { ax: 1 });
        panel('rule', right, 852, 2, 0, 360, hex('#8a6a9a'));
        R.chars = mkNode('chars', right, 860, 260, 0, 200);
        R.preview = mkNode('preview', right, 860, 160, 0, -10);
        label(right, '你的暱稱', 22, '#ffd24d', -420, -130, { bold: true, ax: 0 });
        R.nick = editBox(right, 560, 56, 40, -130, { placeholder: '最多 8 字', maxLength: 8, fill: '#fff7e6' });
        const saveName = () => {
            const name = (R.nick.string || '').trim().slice(0, 8);
            this.nickname = name;
            this.savePrefs();
            this.net?.rename(name);
        };
        R.nick.node.on(EditBox.EventType.EDITING_DID_ENDED, saveName);
        R.nick.node.on(EditBox.EventType.EDITING_RETURN, saveName);
        R.hint = label(right, '', 19, '#d9c2a0', 0, -250, { w: 840 });
        R.rules = new Btn(right, '遊戲規則', 220, 56, -230, -370, STYLE.dark, () => { this.sfx('click'); this.showOverlay(this.ovRules, true); });
        new Btn(right, '返回大廳網站', 220, 56, 230, -370, STYLE.dark, () => this.goLobbySite());
        o.root.active = false;
    }

    private openRoomOverlay() {
        this.showOverlay(this.ovHall, false);
        this.showOverlay(this.ovSetup, false);
        if (!this.ovRoom.root.active) {
            this.showOverlay(this.ovRoom, true);
            this.roomRefs.nick.string = this.nickname;
        }
        this.renderRoom();
    }

    private renderRoom() {
        const net = this.net, lobby = net?.lobby ?? null, R = this.roomRefs;
        const me = net?.me;
        const host = !!me?.host;
        const started = !!lobby?.started;
        const members = lobby?.members ?? [];
        const seats = Math.max(lobby?.seats ?? 4, members.length);
        // characters (right)
        clearChildren(R.chars);
        CHARACTERS.forEach((c, i) => {
            const owner = members.find(m => m.profile === i);
            const mine = !!owner && owner.id === me?.id;
            const taken = !!owner && !mine;
            const card = panel('char', R.chars, 156, 230, (i - 2) * 168, 0, hex(mine ? '#ffe7a8' : taken ? '#4a3a5a' : '#fffaf0'), hex(mine ? '#e08a1e' : '#d4ad72'), mine ? 6 : 3, 18);
            const s = spriteH(card, this.sf(charPath(c.key)), 130, 0, 26);
            if (taken) opacity(s.node).opacity = 110;
            label(card, c.name, 22, taken ? '#d9c2a0' : '#5a3414', 0, -70, { bold: true });
            label(card, taken ? (owner!.name || '同事') + ' 選了' : mine ? '你' : c.tag, 15, taken ? '#d9c2a0' : '#8a6238', 0, -96);
            if (!taken && !started) onTap(card, () => {
                if (!net?.connected || mine) return;
                this.sfx('click');
                this.selChar = i;
                if (!this.nickname || CHARACTERS.some(x => x.name === this.nickname)) { this.nickname = c.name; R.nick.string = c.name; net.rename(c.name); }
                this.savePrefs();
                net.pick(i);
            });
        });
        clearChildren(R.preview);
        const pc = CHARACTERS[me ? me.profile : this.selChar] || CHARACTERS[0];
        label(R.preview, pc.name + '・' + pc.tag, 28, '#ffd24d', 0, 30, { bold: true });
        label(R.preview, '「' + pc.line + '」', 21, '#fff3d9', 0, -12);
        R.hint.string = started ? '牌局進行中，角色和暱稱要等下一局才能換。' : '選好角色後按「準備完成」。室長按「開始遊戲」就開局，空位由電腦水豚補上。';

        // the room (left) — not redrawn while the host is typing a new room name
        if (this.editingTitle !== null && host && !started) return;
        this.editingTitle = null;
        const L: Node = R.left;
        clearChildren(L);
        const box = panel('box', L, 780, 880, 0, -10, hex('#2e1d3c', 245), hex('#8a6a9a'), 3, 18);
        label(box, '茶水間', 42, '#fff3d9', -360, 380, { bold: true, ax: 0 });
        label(box, '等同事到齊再開工', 18, '#bfa8cf', -360, 340, { ax: 0 });
        if (this.roomCode) {
            label(box, '房間代碼', 15, '#bfa8cf', 150, 398, { ax: 1 });
            label(box, this.roomCode, 32, '#ffd24d', 150, 366, { bold: true, ax: 1 });
            new Btn(box, '複製邀請', 160, 52, 270, 380, STYLE.primary, () => this.copyInvite(lobby?.title || ''));
        }
        const renamable = host && !!lobby && !started && !!net?.connected;
        const titleText = (lobby?.title || '茶水間') + '・' + members.length + ' 位同事';
        const tl = label(box, titleText, 24, '#ffd24d', -360, 290, { bold: true, ax: 0, align: 'left' });
        tl.overflow = Label.Overflow.SHRINK; size(tl.node, renamable ? 560 : 720, 34);
        if (renamable) new Btn(box, '改房名', 120, 44, 300, 290, STYLE.dark, () => this.editRoomTitle(box, lobby!.title));
        panel('rule', box, 732, 2, 0, 258, hex('#8a6a9a'));
        for (let i = 0; i < 5; i++) {
            const m = members[i];
            const mine = !!m && m.id === me?.id;
            const filler = !m && i < seats;
            const y = 212 - i * 74;
            const row = panel('seat', box, 732, 64, 0, y, hex(mine ? '#4c3560' : '#3a2550'), mine ? hex('#c99a4e') : null, mine ? 2 : 0, 10);
            if (!m && !filler) opacity(row).opacity = 110;
            const dot = !m || !m.connected ? '#8f8596' : m.host ? '#ffd24d' : m.ready ? '#9cca8c' : '#f2a65a';
            panel('dot', row, 12, 12, -344, 0, hex(dot), null, 0, 6);
            if (m) spriteH(row, this.sf(charPath(CHARACTERS[m.profile]?.key || 'yuzu')), 54, -302, 0);
            const name = m ? (m.name || CHARACTERS[m.profile]?.name || '同事') + (mine ? '（你）' : '') : filler ? '電腦水豚補位' : '空位';
            const nl = label(row, name, 22, m ? (m.connected ? '#fff3d9' : '#a898b8') : '#a898b8', -262, 0, { bold: !!m, ax: 0, align: 'left' });
            nl.overflow = Label.Overflow.SHRINK; size(nl.node, 260, 32);
            const status = m ? (!m.connected ? '離線' : m.host ? '室長' : m.ready ? '已準備' : '未準備') : '';
            const canKick = host && !!m && !mine && !started;
            label(row, m ? (CHARACTERS[m.profile]?.name || '') + '・' + status : '', 18, m && m.connected ? dot : '#a898b8', canKick ? 220 : 340, 0, { ax: 1 });
            if (canKick) new Btn(row, '移除', 90, 42, 300, 0, STYLE.dark, () => { this.sfx('click'); net!.kick(m.id); });
        }
        const waiting = members.some(m => m.connected && !m.host && !m.ready);
        if (lobby && !started) {
            if (host) {
                label(box, '人數', 22, '#ffd24d', -360, -176, { bold: true, ax: 0 });
                new Btn(box, '−', 52, 48, -240, -176, STYLE.dark, () => { if (net?.connected) net.setSeats(seats - 1); });
                label(box, seats + ' 人', 24, '#fff3d9', -160, -176, { bold: true });
                new Btn(box, '+', 52, 48, -80, -176, STYLE.dark, () => { if (net?.connected) net.setSeats(seats + 1); });
                label(box, '怪物 ' + MONSTER_COUNT[seats] + ' 隻・3～5 人', 18, '#bfa8cf', 360, -176, { ax: 1 });
            } else label(box, '人數：' + seats + ' 人・怪物 ' + MONSTER_COUNT[seats] + ' 隻', 22, '#fff3d9', -360, -176, { ax: 0 });
        }
        if (me && !started && net?.connected) {
            if (host) {
                new Btn(box, waiting ? '等待同事準備' : '開始遊戲', 340, 66, 180, -258, STYLE.primary, () => {
                    if (waiting) return;
                    this.sfx('close'); this.unlockMusic(); net.start();
                }).setEnabled(!waiting);
            } else {
                new Btn(box, me.ready ? '取消準備' : '準備完成', 340, 66, 180, -258, me.ready ? STYLE.dark : STYLE.primary, () => {
                    this.sfx('click'); this.unlockMusic(); net.ready(!me.ready);
                });
            }
        }
        const inGame = started && this.online;
        if (inGame) new Btn(box, '回到牌局', 340, 66, -180, -258, STYLE.green, () => { this.sfx('click'); this.showOverlay(this.ovRoom, false); });
        new Btn(box, started ? '離開牌局（電腦代打）' : '離開房間', 340, inGame ? 66 : 56, inGame ? 180 : -180, -258, STYLE.dark, () => this.leaveRoom());
        const tip = started ? (this.online ? '牌局進行中。' : '正在接回牌局…') : host
            ? (waiting ? '其他同事按「準備完成」後就能開局。' : '朋友可以從房間列表加入，空位由電腦水豚補上。')
            : '選好角色後，按「準備完成」。';
        const note = this.netStatus || this.roomNote || tip;
        label(box, note, 19, this.netStatus ? '#f2a990' : this.roomNote ? '#ffd24d' : '#d9c2a0', 0, -350, { w: 720 });
    }

    private editRoomTitle(box: Node, current: string) {
        this.sfx('click');
        this.editingTitle = current;
        const bar = panel('title-edit', box, 732, 60, 0, 290, hex('#2e1d3c'), null, 0, 10);
        const eb = editBox(bar, 540, 50, -90, 0, { text: current, maxLength: 16, fill: '#fff7e6', align: 'left', placeholder: '新的房間名稱，最多 16 字' });
        const save = () => {
            if (this.editingTitle === null) return;
            this.editingTitle = null;
            this.net?.setTitle(cleanTitle(eb.string || ''));
            this.renderRoom();
        };
        eb.node.on(EditBox.EventType.EDITING_RETURN, save);
        new Btn(bar, '儲存', 150, 50, 280, 0, STYLE.primary, save);
        this.scheduleOnce(() => { if (eb.isValid) eb.focus(); }, 0);
    }

    private copyInvite(title: string) {
        const code = this.roomCode;
        const message = '來玩《職場地下城》！房間「' + (title || '茶水間') + '」，代碼 ' + code + '\n' + roomLink(code);
        const done = (ok: boolean) => {
            if (this.roomCode !== code) return;
            this.roomNote = ok ? '已複製邀請訊息，貼給朋友就能加入。' : '無法自動複製，請把房間代碼 ' + code + ' 告訴朋友。';
            if (this.ovRoom.root.active) this.renderRoom();
            setTimeout(() => { if (this.roomCode === code) { this.roomNote = ''; if (this.ovRoom.root.active) this.renderRoom(); } }, 4000);
        };
        this.sfx('click');
        const clip = typeof navigator !== 'undefined' ? (navigator as any).clipboard : undefined;
        if (clip && clip.writeText) clip.writeText(message).then(() => done(true), () => done(false));
        else done(false);
    }

    private goLobbySite() {
        const w = (globalThis as any).window;
        if (w && w.location && w.location.hostname === new URL(LOBBY_URL).hostname) w.location.assign('/');
        else sys.openURL(LOBBY_URL);
    }

    /* ---------- the online table ---------- */
    private enterOnline(view: DungeonView) {
        this.gameToken++;
        this.cancelAsk();
        this.online = true;
        this.steps = [];
        this.stepping = false;
        this.flushStepWaiters();
        this.settleClose();
        [this.ovSetup, this.ovHall, this.ovRoom, this.ovFinal, this.ovReveal, this.ovEnlarge].forEach(o => this.showOverlay(o, false));
        this.revealDone = null;
        clearChildren(this.fxLayer);
        this.resetMonsterBody();
        this.monsterNervous(false);
        this.logLines = [];
        this.log('線上牌局：' + view.size + ' 人桌台，怪物 ' + view.deckSize + ' 隻。', 'lg-round');
        this.G = null;
        this.applyView(view, true);
        this.log('座位順序（順時針）：' + this.G!.players.map(p => p.name + (p.isAI ? '（電腦）' : '')).join(' → '));
        this.setMusic(view.G.phase === 'final' ? 'theme' : 'table');
        if (view.G.phase === 'final') this.showFinal();
    }

    private exitOnlineGame() {
        this.gameToken++;
        this.cancelAsk();
        this.online = false;
        this.onlineView = null;
        this.steps = [];
        this.stepping = false;
        this.flushStepWaiters();
        this.settleClose();
        [this.ovFinal, this.ovReveal, this.ovEnlarge].forEach(o => this.showOverlay(o, false));
        this.revealDone = null;
        clearChildren(this.fxLayer);
        this.previewState(Math.max(3, Math.min(5, this.net?.lobby?.seats ?? this.setupCount)));
    }

    /** Puts the server's picture of the table on screen, and asks the player for whatever is theirs to do. */
    private applyView(view: DungeonView, rebuild = false) {
        const old = this.G;
        const G = view.G;
        G.monsterDeck = new Array(view.deckSize).fill(view.G.monster);
        if (old && !rebuild) G.players.forEach(p => { const was = old.players[p.id]; if (was) { p.expr = was.expr; p.exprTimer = was.exprTimer; } });
        this.G = G;
        this.onlineView = view;
        if (rebuild) {
            this.monsterMid = '';
            this.buildSeats();
        }
        this.renderAll();
        this.setupAsk(view);
    }

    private cancelAsk() {
        this.askToken++;
        this.ui.humanTurnResolve = null;
        this.ui.confirmClose = false;
        if (this.ui.countdownResolve) this.finishCountdown(false, true);
        this.ui.selected = -1;
        this.ui.declare = null;
        this.votePick = null;
        if (this.declareRow) this.hideDeclare();
    }

    private setupAsk(view: DungeonView) {
        this.cancelAsk();
        const G = this.G!, net = this.net, token = this.askToken;
        const me = G.players[0];
        const live = () => token === this.askToken && this.net === net && !!net;
        this.setActions([]);
        if (view.ask === 'turn') {
            this.setStatus('你的回合：選一張手牌出牌，或宣告結案' + (me.bankrupt ? '（信用破產：必須明牌）' : ''));
            this.ui.humanTurnResolve = (r: any) => {
                if (!live()) return;
                this.ui.humanTurnResolve = null;
                this.hideDeclare();
                this.setActions([{ text: '送出中…', disabled: true }]);
                if (r.action === 'close') net!.act({ k: 'close' });
                else {
                    const card = G.players[0].hand[r.cardIndex];
                    if (card) net!.act({ k: 'play', uid: card.uid, declared: r.declared });
                }
            };
            this.renderHumanActions();
            this.renderHand();
            return;
        }
        if (view.ask === 'challenge') {
            const entry = G.board[G.board.length - 1];
            if (!entry) return;
            this.humanChallengePrompt(entry).then(yes => {
                if (!live()) return;
                if (!yes) this.log('你不質疑。');
                this.setActions([{ text: yes ? '已質疑，等待結果…' : '已略過', disabled: true }]);
                net!.act({ k: 'challenge', yes });
            });
            this.ui.countdownLeft = Math.max(1, Math.min(8, view.left / 1000));
            return;
        }
        if (view.ask === 'attitude') {
            this.setStatus('輪到你表態：在下方選力挺或訕笑');
            this.votePick = (v: 'support' | 'scoff') => {
                if (!live()) return;
                this.sfx('click');
                this.votePick = null;
                this.myVote = v;
                this.setStatus('已表態，等待其他人…');
                this.bubble(0, '表態好了', 1200);
                net!.act({ k: 'attitude', v });
                this.renderVotePanel();
            };
            this.renderVotePanel();
            return;
        }
        if (view.ask === 'next') {
            // Back from a reconnect while the results are up: let them move on.
            this.setStatus('這一輪已經結算完了');
            this.setActions([{
                text: G.roundIdx >= view.deckSize - 1 ? '看最終結算' : '下一隻怪物', style: STYLE.primary, cb: () => {
                    if (!live()) return;
                    this.sfx('click');
                    this.setActions([{ text: '等待其他同事…', disabled: true }]);
                    net!.act({ k: 'next' });
                },
            }]);
            return;
        }
        // Someone else's move.
        const name = (s: number) => G.players[s]?.name || '';
        const away = (s: number) => view.away.indexOf(s) >= 0;
        if (G.phase === 'turn') this.setStatus(name(G.turn) + ' 的回合' + (away(G.turn) ? '（離線，稍後由電腦代打）' : ''));
        else if (G.phase === 'challenge') this.setStatus('等待其他人決定是否質疑…');
        else if (G.phase === 'attitude') this.setStatus('等待其他人表態…（還有 ' + view.waiting.length + ' 人）');
        else if (G.phase === 'settle') this.setStatus(view.nextWaiting.length ? '等待其他同事看完結算…' : '');
        else this.setStatus('');
    }

    private pushStep(events: DungeonEvent[], view: DungeonView) {
        this.steps.push({ events, view });
        if (events.length) this.flushStepWaiters();
        if (!this.stepping) this.runSteps();
    }
    private flushStepWaiters() {
        const list = this.stepWaiters;
        this.stepWaiters = [];
        list.forEach(f => f());
    }
    private waitForStep(): Promise<void> {
        return new Promise(r => {
            if (this.steps.some(s => s.events.length)) r();
            else this.stepWaiters.push(r);
        });
    }
    /** Waits, but hurries along when more steps are already queued (a slow screen catching up). */
    private wait(ms: number) { return sleep(this.steps.length ? Math.round(ms * 0.25) : ms); }

    private async runSteps() {
        this.stepping = true;
        const token = this.gameToken;
        while (this.steps.length) {
            const s = this.steps.shift()!;
            if (s.events.length) this.cancelAsk();
            for (const ev of s.events) {
                await this.playEvent(ev, token);
                if (token !== this.gameToken) return;
            }
            this.applyView(s.view);
            if (s.events.some(e => e.e === 'final')) this.showFinal();
        }
        this.stepping = false;
    }

    private async playEvent(ev: DungeonEvent, token: number) {
        const G = this.G!;
        const P = (i: number) => G.players[i];
        switch (ev.e) {
            case 'monster': {
                const m = ev.monster;
                G.monster = m; G.roundIdx = ev.round; G.board = []; G.closer = -1; G.turn = ev.first; G.phase = 'turn';
                G.players.forEach(p => { p.attitude = null; p.attitudeShown = false; });
                this.myVote = null;
                this.renderAll(); this.setActions([]); this.hideDeclare();
                this.monsterEnter();
                this.sfx('flip');
                this.setMusic('table');
                this.log('— 第 ' + (ev.round + 1) + ' 隻怪物：' + m.name + '（需求 ' + m.hp + '，成功 ' + m.score + ' 分，假單＝' + m.leave + '）' + m.rule, 'lg-round');
                this.toast('怪物出現：' + m.name, '需求戰力 ' + m.hp + '・' + m.rule, 1900);
                this.setStatus(P(ev.first).name + ' 先手');
                await this.wait(1500);
                break;
            }
            case 'play': {
                const p = P(ev.by);
                if (ev.by === 0) { const i = p.hand.findIndex(c => c.uid === ev.card.uid); if (i >= 0) p.hand.splice(i, 1); }
                else p.hand.pop();
                const roll = Math.random();
                this.setExpression(p.id, roll < .58 ? 'proud' : (roll < .8 ? 'calm' : 'sweat'), 2400);
                this.bubble(p.id, declareLabel(ev.declared) + '！');
                this.log(p.name + ' 宣告「' + declareLabel(ev.declared) + '」，' + (ev.open ? '明牌放到' + TYPE_NAME[ev.card.type] + '區。' : '蓋牌放到' + TYPE_NAME[ev.declared.type] + '區。'));
                this.ui.selected = -1; this.ui.declare = null; this.hideDeclare(); this.setActions([]);
                this.renderAll();
                this.monsterLook(p.id);
                this.sfx('play');
                await this.animateCardFlight(p, ev.card, ev.declared);
                if (token !== this.gameToken) return;
                G.board.push({ card: ev.card, declared: ev.declared, by: ev.by, revealed: ev.open, uid: ev.card.uid });
                this.sfx('flip');
                this.renderAll();
                if (ev.open) this.setStatus(p.name + ' 明牌出牌，無需質疑');
                await this.wait(520);
                break;
            }
            case 'window': {
                G.phase = 'challenge';
                this.setMusic('tension');
                const e = G.board[G.board.length - 1];
                this.setStatus(P(ev.by).name + ' 宣告「' + (e ? declareLabel(e.declared) : '') + '」・等待質疑…');
                this.renderAll();
                break;
            }
            case 'pass':
                if (ev.by !== 0) this.log(P(ev.by).name + ' 不質疑。');
                break;
            case 'challenge': {
                const challenger = P(ev.by), declarer = P(ev.target);
                this.setExpression(declarer.id, 'surprised', 2200);
                this.setExpression(challenger.id, 'proud', 2200);
                this.bubble(challenger.id, '質疑！你說謊了吧？');
                this.monsterPeek();
                this.sfx('challenge');
                this.log(challenger.name + ' 質疑 ' + declarer.name + ' 的「' + declareLabel(ev.declared) + '」！');
                this.setStatus(challenger.name + ' 質疑！翻開 ' + declarer.name + ' 的牌…');
                this.setActions([]);
                this.renderAll();
                await this.wait(1050);
                if (token !== this.gameToken) return;
                const entry = G.board[G.board.length - 1];
                if (entry) { entry.card = ev.card; entry.revealed = true; }
                const reveal = this.showReveal(ev.card,
                    ev.lied ? '抓到了！實際是「' + cardLabel(ev.card) + '」' : '宣告屬實，就是「' + cardLabel(ev.card) + '」',
                    ev.lied ? declarer.name + ' 說謊，拿信用破產卡；' + challenger.name + ' +1 分' : challenger.name + ' 質疑失敗，拿信用破產卡；' + declarer.name + ' +1 分');
                if (this.steps.length) setTimeout(() => { if (this.revealDone) this.revealDone(); }, 700);
                await reveal;
                if (token !== this.gameToken) return;
                if (ev.lied) {
                    declarer.bankrupt = true; challenger.score += 1;
                    this.setExpression(challenger.id, 'laugh', 3000);
                    this.setExpression(declarer.id, 'cry', 3000);
                    this.log('質疑成功：' + declarer.name + ' 說謊拿信用破產，' + challenger.name + ' +1 分。', 'lg-good');
                    this.toast('質疑成功！', declarer.name + ' 拿信用破產・' + challenger.name + ' +1 分', 2100, challenger.id);
                    this.sfx(challenger.id === 0 ? 'good' : 'bad');
                } else {
                    challenger.bankrupt = true; declarer.score += 1;
                    this.setExpression(declarer.id, 'proud', 3000);
                    this.setExpression(challenger.id, 'embarrassed', 3000);
                    this.log('質疑失敗：' + challenger.name + ' 拿信用破產，' + declarer.name + ' +1 分。', 'lg-bad');
                    this.toast('質疑失敗', challenger.name + ' 拿信用破產・' + declarer.name + ' +1 分', 2100, declarer.id);
                    this.sfx(declarer.id === 0 ? 'good' : 'bad');
                }
                this.renderAll();
                await this.wait(1250);
                break;
            }
            case 'nochallenge':
                this.setStatus('無人質疑，' + P(ev.by).name + ' 的牌留在桌上');
                this.setMusic('table');
                await this.wait(400);
                break;
            case 'clear': {
                const p = P(ev.seat);
                p.bankrupt = false;
                this.log(p.name + ' 做完動作，棄掉信用破產卡。');
                this.toast(p.name + ' 棄掉信用破產卡', '信用恢復', 1300, p.id);
                this.renderAll();
                break;
            }
            case 'turn':
                G.turn = ev.seat; G.phase = 'turn';
                this.setMusic('table');
                this.renderAll();
                break;
            case 'close': {
                const closer = P(ev.seat);
                G.phase = 'attitude'; G.closer = ev.seat; G.turn = ev.seat;
                this.myVote = null;
                this.setMusic('tension');
                this.setExpression(closer.id, 'proud', 2800);
                this.bubble(closer.id, '結案！戰力夠了！');
                this.monsterNervous(true);
                this.sfx('close');
                this.log(closer.name + ' 宣告結案！' + (ev.bankrupt ? '（信用破產：總戰力 −2）' : ''), 'lg-round');
                this.toast(closer.name + ' 宣告結案！', '其他人表態：力挺還是訕笑？', 1800, closer.id);
                this.renderAll(); this.setActions([]); this.hideDeclare();
                await this.wait(1300);
                break;
            }
            case 'attituded': {
                const p = P(ev.seat);
                if (!p.attitude) p.attitude = 'support';
                if (ev.seat !== 0) this.bubble(ev.seat, '表態好了', 1200);
                this.renderAll();
                break;
            }
            case 'attitudes':
                ev.list.forEach(x => {
                    const p = P(x.seat);
                    p.attitude = x.v; p.attitudeShown = true;
                    this.setExpression(p.id, x.v === 'support' ? 'expect' : 'sneaky', 2400);
                    this.bubble(p.id, x.v === 'support' ? '力挺！會成功！' : '訕笑！一定失敗！', 2600);
                    this.log(p.name + ' 表態：' + (x.v === 'support' ? '力挺' : '訕笑'));
                });
                this.sfx('flip');
                this.renderAll();
                this.setStatus('亮出表態！翻開全桌結算…');
                await this.wait(1650);
                break;
            case 'settle': {
                const m = ev.monster, closer = P(ev.closer);
                G.phase = 'settle';
                G.board = ev.board;
                this.setMusic('tension');
                this.renderAll();
                const result = calcPower(m, ev.board.map(e => e.card));
                if (ev.success) {
                    this.setExpression(closer.id, 'celebrate', 3400);
                    G.players.forEach(p => { if (p.id !== closer.id) this.setExpression(p.id, 'happy', 3000); });
                    this.spawnConfetti();
                } else {
                    this.setExpression(closer.id, 'cry', 3400);
                    G.players.forEach(p => { if (p.id !== closer.id) this.setExpression(p.id, p.attitude === 'scoff' ? 'laugh' : 'sad', 3000); });
                }
                this.log('結算：總戰力 ' + ev.total + '／需求 ' + m.hp + (result.condOk ? '' : '（特殊條件未達成）') + ' → ' + (ev.success ? '結案成功' : '結案失敗') + '。' + ev.changes.join('；'), ev.success ? 'lg-good' : 'lg-bad');
                const net = this.net;
                const people: SettlePerson[] = G.players.map(p => ({ name: p.id === 0 ? '你' : p.name, closer: p.id === closer.id, attitude: p.id === closer.id ? null : p.attitude }));
                const sheet = this.showSettlePaper(m, closer.name, ev.board, by => P(by).name, result, ev.success, ev.total, ev.penalty, ev.changes, ev.last, () => {
                    net?.act({ k: 'next' });
                    this.setStatus('等待其他同事看完結算…');
                }, people);
                // Everyone moved on (or time ran out): close the sheet here too.
                await Promise.race([sheet, this.waitForStep()]);
                this.settleClose();
                if (token !== this.gameToken) return;
                await this.monsterSettleReaction(closer, ev.success, m, token);
                break;
            }
            case 'redeal':
                this.log('收回打出的戰鬥卡洗混，從結案者 ' + P(ev.from).name + ' 開始發牌。手牌：' + G.players.map((p, i) => p.name + ' ' + ev.counts[i] + ' 張').join('、'));
                G.board = [];
                this.renderAll();
                await this.wait(900);
                break;
            case 'final':
                break;
        }
    }

    private onlineFinalButtons(P: Node) {
        const host = !!this.net?.me?.host;
        if (host) new Btn(P, '再玩一局（回茶水間）', 380, 74, -210, -440, STYLE.primary, () => { this.sfx('click'); this.net?.rematch(); });
        else new Btn(P, '等室長開新局', 320, 74, -210, -440, STYLE.disabled, null).setEnabled(false);
        new Btn(P, '離開房間', 260, 74, 200, -440, STYLE.normal, () => this.leaveRoom());
    }
}

function cleanTitle(t: string) { return (t || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16); }
