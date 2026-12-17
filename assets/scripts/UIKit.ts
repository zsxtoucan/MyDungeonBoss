import {
    Node, UITransform, Graphics, Label, Color, Sprite, SpriteFrame, Button, UIOpacity,
    Layers, BlockInputEvents, Tween, HorizontalTextAlignment, VerticalTextAlignment, Vec3, Vec2, EditBox,
} from 'cc';

export const FONT = 'Microsoft JhengHei';

const colorCache: Record<string, Color> = {};
export function hex(c: string, a = 255): Color {
    const key = c + ':' + a;
    if (!colorCache[key]) {
        const n = parseInt(c.slice(1), 16);
        colorCache[key] = new Color((n >> 16) & 255, (n >> 8) & 255, n & 255, a);
    }
    return colorCache[key].clone();
}

export function mkNode(name: string, parent?: Node | null, w = 0, h = 0, x = 0, y = 0): Node {
    const n = new Node(name);
    n.layer = Layers.Enum.UI_2D;
    const t = n.addComponent(UITransform);
    t.setContentSize(w, h);
    if (parent) parent.addChild(n);
    n.setPosition(x, y, 0);
    return n;
}

export function size(n: Node, w: number, h: number) { n.getComponent(UITransform)!.setContentSize(w, h); }
export function anchor(n: Node, ax: number, ay: number) { n.getComponent(UITransform)!.setAnchorPoint(ax, ay); }

export function drawRound(g: Graphics, w: number, h: number, r: number, fill: Color | null, stroke?: Color | null, lw = 0, ax = 0.5, ay = 0.5) {
    g.clear();
    const x = -w * ax, y = -h * ay;
    r = Math.min(r, w / 2, h / 2);
    if (fill) { g.fillColor = fill; g.roundRect(x, y, w, h, r); g.fill(); }
    if (stroke && lw > 0) {
        g.lineWidth = lw; g.strokeColor = stroke;
        g.roundRect(x + lw / 2, y + lw / 2, w - lw, h - lw, Math.max(0, r - lw / 2));
        g.stroke();
    }
}

export function panel(name: string, parent: Node, w: number, h: number, x: number, y: number,
    fill: Color | null, stroke?: Color | null, lw = 0, r = 16): Node {
    const n = mkNode(name, parent, w, h, x, y);
    const g = n.addComponent(Graphics);
    drawRound(g, w, h, r, fill, stroke, lw);
    return n;
}

export interface LabelOpts {
    w?: number; bold?: boolean; align?: 'left' | 'center' | 'right'; valign?: 'top' | 'center' | 'bottom';
    outline?: string; outlineW?: number; lineH?: number; ax?: number; ay?: number; shadow?: boolean;
}

export function label(parent: Node, text: string, fontSize: number, color = '#ffffff', x = 0, y = 0, o: LabelOpts = {}): Label {
    const n = mkNode('lbl', parent, o.w || 10, fontSize + 8, x, y);
    const l = n.addComponent(Label);
    l.useSystemFont = true;
    l.fontFamily = FONT;
    l.fontSize = fontSize;
    l.lineHeight = o.lineH || Math.round(fontSize * 1.3);
    l.color = hex(color);
    l.isBold = !!o.bold;
    l.horizontalAlign = o.align === 'left' ? HorizontalTextAlignment.LEFT : o.align === 'right' ? HorizontalTextAlignment.RIGHT : HorizontalTextAlignment.CENTER;
    l.verticalAlign = o.valign === 'top' ? VerticalTextAlignment.TOP : o.valign === 'bottom' ? VerticalTextAlignment.BOTTOM : VerticalTextAlignment.CENTER;
    if (o.w) { l.overflow = Label.Overflow.RESIZE_HEIGHT; }
    else l.overflow = Label.Overflow.NONE;
    if (o.outline) {
        (l as any).enableOutline = true;
        (l as any).outlineColor = hex(o.outline);
        (l as any).outlineWidth = o.outlineW || 2;
    }
    if (o.shadow) {
        (l as any).enableShadow = true;
        (l as any).shadowColor = hex('#000000', 150);
        (l as any).shadowOffset = new Vec2(0, -2);
        (l as any).shadowBlur = 2;
    }
    if (o.ax !== undefined || o.ay !== undefined) anchor(n, o.ax ?? 0.5, o.ay ?? 0.5);
    l.string = text;
    return l;
}

export function sprite(parent: Node, sf: SpriteFrame | null, w: number, h: number, x = 0, y = 0): Sprite {
    const n = mkNode('spr', parent, w, h, x, y);
    const s = n.addComponent(Sprite);
    s.sizeMode = Sprite.SizeMode.CUSTOM;
    s.trim = false;
    s.spriteFrame = sf;
    n.getComponent(UITransform)!.setContentSize(w, h);
    return s;
}

/** sprite sized to a target height, keeping aspect ratio */
export function spriteH(parent: Node, sf: SpriteFrame | null, h: number, x = 0, y = 0): Sprite {
    let w = h;
    if (sf) { const os = sf.originalSize; w = h * os.width / os.height; }
    return sprite(parent, sf, w, h, x, y);
}

export function setSpriteH(s: Sprite, sf: SpriteFrame | null, h: number) {
    s.spriteFrame = sf;
    let w = h;
    if (sf) { const os = sf.originalSize; w = h * os.width / os.height; }
    s.node.getComponent(UITransform)!.setContentSize(w, h);
}

export function opacity(n: Node): UIOpacity {
    return n.getComponent(UIOpacity) || n.addComponent(UIOpacity);
}

export function blockInput(n: Node) { n.addComponent(BlockInputEvents); }

export interface BtnStyle { fill: string; stroke?: string; text?: string; fontSize?: number; radius?: number; }

export const STYLE = {
    primary: { fill: '#f2a03a', stroke: '#7a3e12', text: '#3b1d08' } as BtnStyle,
    danger: { fill: '#d9553f', stroke: '#6e1d12', text: '#ffffff' } as BtnStyle,
    normal: { fill: '#fff3d9', stroke: '#8a5a2b', text: '#5a3414' } as BtnStyle,
    dark: { fill: '#3a2550', stroke: '#c99a4e', text: '#ffe9bd' } as BtnStyle,
    green: { fill: '#6fbf5a', stroke: '#2f6a22', text: '#ffffff' } as BtnStyle,
    sel: { fill: '#ffd24d', stroke: '#a8641a', text: '#3b1d08' } as BtnStyle,
    disabled: { fill: '#8f8596', stroke: '#5d546a', text: '#e8e2ee' } as BtnStyle,
};

export class Btn {
    node: Node;
    g: Graphics;
    lbl: Label;
    button: Button;
    w: number; h: number;
    style: BtnStyle;
    enabled = true;
    private cb: (() => void) | null;

    constructor(parent: Node, text: string, w: number, h: number, x: number, y: number, style: BtnStyle, cb: (() => void) | null) {
        this.w = w; this.h = h; this.style = style; this.cb = cb;
        this.node = mkNode('btn', parent, w, h, x, y);
        this.g = this.node.addComponent(Graphics);
        this.lbl = label(this.node, text, style.fontSize || Math.min(26, Math.round(h * 0.42)), style.text || '#ffffff', 0, 0, { bold: true });
        this.button = this.node.addComponent(Button);
        this.button.transition = Button.Transition.SCALE;
        this.button.zoomScale = 0.94;
        this.button.duration = 0.08;
        this.button.target = this.node;
        this.node.on(Button.EventType.CLICK, () => { if (this.enabled && this.cb) this.cb(); });
        this.redraw();
    }
    redraw() {
        const s = this.enabled ? this.style : STYLE.disabled;
        drawRound(this.g, this.w, this.h, this.style.radius ?? Math.min(this.h / 2, 18), hex(s.fill), hex(s.stroke || '#000000'), 3);
        this.lbl.color = hex(s.text || '#ffffff');
    }
    setEnabled(b: boolean) { this.enabled = b; this.button.interactable = b; this.redraw(); return this; }
    setStyle(s: BtnStyle) { this.style = s; this.redraw(); return this; }
    setText(t: string) { this.lbl.string = t; return this; }
    setCb(cb: () => void) { this.cb = cb; return this; }
}

/** generic clickable area (no visuals) */
export function onTap(n: Node, cb: () => void) {
    n.on(Node.EventType.TOUCH_END, (e: any) => { cb(); e.propagationStopped = true; });
}

export function stopTweensDeep(n: Node) {
    Tween.stopAllByTarget(n);
    const op = n.getComponent(UIOpacity); if (op) Tween.stopAllByTarget(op);
    n.children.forEach(stopTweensDeep);
}

export function clearChildren(n: Node) {
    const kids = n.children.slice();
    kids.forEach(k => { stopTweensDeep(k); k.removeFromParent(); k.destroy(); });
}

export function worldPos(n: Node): Vec3 { return n.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0)); }
export function toLocal(target: Node, world: Vec3): Vec3 { return target.getComponent(UITransform)!.convertToNodeSpaceAR(world); }

/** a one-line text field on a rounded panel; the EditBox must be created while its node is in an active tree */
export function editBox(parent: Node, w: number, h: number, x: number, y: number,
    o: { placeholder?: string; text?: string; maxLength?: number; fontSize?: number; fill?: string; stroke?: string; color?: string; hint?: string; align?: 'left' | 'center' } = {}): EditBox {
    const bg = panel('field', parent, w, h, x, y, hex(o.fill || '#ffffff'), hex(o.stroke || '#b98a4a'), 3, Math.min(14, h / 2));
    const n = mkNode('edit', bg, w - 24, h - 6, 0, 0);
    const eb = n.addComponent(EditBox);
    eb.maxLength = o.maxLength ?? 12;
    eb.inputMode = EditBox.InputMode.SINGLE_LINE;
    const fs = o.fontSize || 22;
    for (const lb of [eb.textLabel, eb.placeholderLabel]) {
        if (!lb) continue;
        lb.fontSize = fs; lb.lineHeight = fs + 4; lb.fontFamily = FONT; lb.useSystemFont = true;
        lb.verticalAlign = VerticalTextAlignment.CENTER;
        lb.horizontalAlign = o.align === 'left' ? HorizontalTextAlignment.LEFT : HorizontalTextAlignment.CENTER;
        lb.overflow = Label.Overflow.CLAMP;
        // EditBox makes its labels 100×100; give them the whole field so longer text isn't cut off
        lb.node.getComponent(UITransform)!.setContentSize(w - 32, h - 6);
        lb.node.setPosition(0, 0, 0);
    }
    if (eb.textLabel) eb.textLabel.color = hex(o.color || '#4a2a10');
    if (eb.placeholderLabel) eb.placeholderLabel.color = hex(o.hint || '#b9a080');
    eb.placeholder = o.placeholder || '';
    eb.string = o.text || '';
    return eb;
}
