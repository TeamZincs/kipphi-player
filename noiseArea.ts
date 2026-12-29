/**
 * 噪域（NoiseArea）的 2D 遮罩与合成辅助
 *
 * 几何求值交给 kipphi 的 `NoiseArea`，这里只负责把矩形 / SVG path / 1-bit 动图
 * 画成遮罩，并按「普通并集 XOR 反转覆盖」的规则合成分组遮罩。
 *
 * 遮罩使用逻辑坐标分辨率（宽固定 1350，高为播放器逻辑高度），绘制到画布时
 * 再缩放到像素尺寸；这样命中测试（标准坐标）和绘制共用同一套坐标。
 */
import type { NoiseArea, NoiseShapeEvaluation } from "kipphi";

// #begin(default,simulator)
export type MaskCanvas = OffscreenCanvas;
type MaskContext = OffscreenCanvasRenderingContext2D;
const createMaskCanvas = (width: number, height: number): MaskCanvas =>
    new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
// #end

/* #only(render) {
import { Canvas, type CanvasRenderingContext2D } from "skia-canvas";
export type MaskCanvas = Canvas;
type MaskContext = CanvasRenderingContext2D;
const createMaskCanvas = (width: number, height: number): MaskCanvas =>
    new Canvas(Math.max(1, width), Math.max(1, height));
} */

export const NOISE_MASK_WIDTH = 1350;

export function createNoiseMaskCanvas(width: number, height: number): MaskCanvas {
    return createMaskCanvas(width, height);
}

export function getMaskContext(canvas: MaskCanvas): MaskContext {
    return canvas.getContext("2d") as MaskContext;
}

/* ------------------------------------------------------------------ *
 * SVG path 解析（遮罩填充用）
 * ------------------------------------------------------------------ */

const PATH_TOKEN = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/g;

type PathToken = { command: string } | { number: number };

function tokenizePath(d: string): PathToken[] {
    const tokens: PathToken[] = [];
    PATH_TOKEN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PATH_TOKEN.exec(d))) {
        if (match[1]) tokens.push({ command: match[1] });
        else tokens.push({ number: parseFloat(match[2]!) });
    }
    return tokens;
}

function arcToPoints(
    x1: number, y1: number,
    rx: number, ry: number,
    rotation: number,
    largeArc: boolean,
    sweep: boolean,
    x2: number, y2: number,
): [number, number][] {
    if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) {
        return [[x2, y2]];
    }
    rx = Math.abs(rx);
    ry = Math.abs(ry);
    const phi = rotation * Math.PI / 180;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);
    const dx = (x1 - x2) / 2;
    const dy = (y1 - y2) / 2;
    const x1p = cosPhi * dx + sinPhi * dy;
    const y1p = -sinPhi * dx + cosPhi * dy;
    let rxSq = rx * rx;
    let rySq = ry * ry;
    const x1pSq = x1p * x1p;
    const y1pSq = y1p * y1p;
    const lambda = x1pSq / rxSq + y1pSq / rySq;
    if (lambda > 1) {
        const scale = Math.sqrt(lambda);
        rx *= scale;
        ry *= scale;
        rxSq = rx * rx;
        rySq = ry * ry;
    }
    const sign = largeArc === sweep ? -1 : 1;
    const numerator = Math.max(0, rxSq * rySq - rxSq * y1pSq - rySq * x1pSq);
    const denominator = rxSq * y1pSq + rySq * x1pSq;
    const coef = sign * Math.sqrt(denominator === 0 ? 0 : numerator / denominator);
    const cxp = coef * (rx * y1p / ry);
    const cyp = coef * -(ry * x1p / rx);
    const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
    const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
    const angle = (ux: number, uy: number, vx: number, vy: number) => {
        const dot = ux * vx + uy * vy;
        const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
        const cos = len === 0 ? 1 : Math.max(-1, Math.min(1, dot / len));
        const sign = ux * vy - uy * vx < 0 ? -1 : 1;
        return sign * Math.acos(cos);
    };
    const ux = (x1p - cxp) / rx;
    const uy = (y1p - cyp) / ry;
    const vx = (-x1p - cxp) / rx;
    const vy = (-y1p - cyp) / ry;
    const startAngle = angle(1, 0, ux, uy);
    let deltaAngle = angle(ux, uy, vx, vy);
    if (!sweep && deltaAngle > 0) deltaAngle -= Math.PI * 2;
    else if (sweep && deltaAngle < 0) deltaAngle += Math.PI * 2;
    const steps = Math.max(4, Math.ceil(Math.abs(deltaAngle) / (Math.PI / 16)));
    const points: [number, number][] = [];
    for (let i = 1; i <= steps; i++) {
        const a = startAngle + deltaAngle * (i / steps);
        const ex = rx * Math.cos(a);
        const ey = ry * Math.sin(a);
        points.push([
            cosPhi * ex - sinPhi * ey + cx,
            sinPhi * ex + cosPhi * ey + cy,
        ]);
    }
    return points;
}

/**
 * 把 SVG path 字符串描到 2D 上下文中
 *
 * 只负责路径构造，调用方决定 fill / stroke 和变换。支持 M/L/H/V/C/S/Q/T/A/Z。
 */
export function traceSvgPath(ctx: MaskContext, d: string): void {
    const tokens = tokenizePath(d);
    let index = 0;
    let command = "";
    let cx = 0;
    let cy = 0;
    let startX = 0;
    let startY = 0;
    let lastControlX = 0;
    let lastControlY = 0;
    let lastCommand = "";

    const nextNumber = (): number | null => {
        const token = tokens[index];
        if (!token || "command" in token) return null;
        index++;
        return token.number;
    };
    const hasNumber = () => {
        const token = tokens[index];
        return !!token && !("command" in token);
    };

    while (index < tokens.length) {
        const token = tokens[index];
        if (token && "command" in token) {
            command = token.command;
            index++;
        } else if (!command) {
            index++;
            continue;
        }
        if (!command) break;
        const relative = command === command.toLowerCase();
        const upper = command.toUpperCase();
        if (upper === "Z") {
            ctx.closePath();
            cx = startX;
            cy = startY;
            lastCommand = "Z";
            command = "";
            continue;
        }
        if (!hasNumber()) {
            command = "";
            continue;
        }
        const first = upper === "M";
        let consumed = false;
        if (first) {
            while (hasNumber()) {
                const x = nextNumber()!;
                const y = nextNumber()!;
                const px = relative ? cx + x : x;
                const py = relative ? cy + y : y;
                if (!consumed) {
                    ctx.moveTo(px, py);
                    startX = px;
                    startY = py;
                } else {
                    ctx.lineTo(px, py);
                }
                cx = px;
                cy = py;
                consumed = true;
                lastCommand = "M";
            }
        } else if (upper === "L") {
            while (hasNumber()) {
                const x = nextNumber()!;
                const y = nextNumber()!;
                const px = relative ? cx + x : x;
                const py = relative ? cy + y : y;
                ctx.lineTo(px, py);
                cx = px;
                cy = py;
                lastCommand = "L";
            }
        } else if (upper === "H") {
            while (hasNumber()) {
                const x = nextNumber()!;
                const px = relative ? cx + x : x;
                ctx.lineTo(px, cy);
                cx = px;
                lastCommand = "H";
            }
        } else if (upper === "V") {
            while (hasNumber()) {
                const y = nextNumber()!;
                const py = relative ? cy + y : y;
                ctx.lineTo(cx, py);
                cy = py;
                lastCommand = "V";
            }
        } else if (upper === "C") {
            while (hasNumber()) {
                const x1 = nextNumber()!;
                const y1 = nextNumber()!;
                const x2 = nextNumber()!;
                const y2 = nextNumber()!;
                const x = nextNumber()!;
                const y = nextNumber()!;
                const p1x = relative ? cx + x1 : x1;
                const p1y = relative ? cy + y1 : y1;
                const p2x = relative ? cx + x2 : x2;
                const p2y = relative ? cy + y2 : y2;
                const px = relative ? cx + x : x;
                const py = relative ? cy + y : y;
                ctx.bezierCurveTo(p1x, p1y, p2x, p2y, px, py);
                lastControlX = p2x;
                lastControlY = p2y;
                cx = px;
                cy = py;
                lastCommand = "C";
            }
        } else if (upper === "S") {
            while (hasNumber()) {
                const x2 = nextNumber()!;
                const y2 = nextNumber()!;
                const x = nextNumber()!;
                const y = nextNumber()!;
                const p1x = lastCommand === "C" || lastCommand === "S"
                    ? 2 * cx - lastControlX
                    : cx;
                const p1y = lastCommand === "C" || lastCommand === "S"
                    ? 2 * cy - lastControlY
                    : cy;
                const p2x = relative ? cx + x2 : x2;
                const p2y = relative ? cy + y2 : y2;
                const px = relative ? cx + x : x;
                const py = relative ? cy + y : y;
                ctx.bezierCurveTo(p1x, p1y, p2x, p2y, px, py);
                lastControlX = p2x;
                lastControlY = p2y;
                cx = px;
                cy = py;
                lastCommand = "S";
            }
        } else if (upper === "Q") {
            while (hasNumber()) {
                const x1 = nextNumber()!;
                const y1 = nextNumber()!;
                const x = nextNumber()!;
                const y = nextNumber()!;
                const p1x = relative ? cx + x1 : x1;
                const p1y = relative ? cy + y1 : y1;
                const px = relative ? cx + x : x;
                const py = relative ? cy + y : y;
                ctx.quadraticCurveTo(p1x, p1y, px, py);
                lastControlX = p1x;
                lastControlY = p1y;
                cx = px;
                cy = py;
                lastCommand = "Q";
            }
        } else if (upper === "T") {
            while (hasNumber()) {
                const x = nextNumber()!;
                const y = nextNumber()!;
                const p1x = lastCommand === "Q" || lastCommand === "T"
                    ? 2 * cx - lastControlX
                    : cx;
                const p1y = lastCommand === "Q" || lastCommand === "T"
                    ? 2 * cy - lastControlY
                    : cy;
                const px = relative ? cx + x : x;
                const py = relative ? cy + y : y;
                ctx.quadraticCurveTo(p1x, p1y, px, py);
                lastControlX = p1x;
                lastControlY = p1y;
                cx = px;
                cy = py;
                lastCommand = "T";
            }
        } else if (upper === "A") {
            while (hasNumber()) {
                const rx = nextNumber()!;
                const ry = nextNumber()!;
                const rotation = nextNumber()!;
                const largeArc = nextNumber()! !== 0;
                const sweep = nextNumber()! !== 0;
                const x = nextNumber()!;
                const y = nextNumber()!;
                const px = relative ? cx + x : x;
                const py = relative ? cy + y : y;
                for (const point of arcToPoints(cx, cy, rx, ry, rotation, largeArc, sweep, px, py)) {
                    ctx.lineTo(point[0], point[1]);
                }
                cx = px;
                cy = py;
                lastCommand = "A";
            }
        } else {
            index++;
        }
    }
}

/* ------------------------------------------------------------------ *
 * 遮罩绘制
 * ------------------------------------------------------------------ */

/** 逻辑遮罩坐标：宽 1350，高 = 播放器逻辑高度 */
export interface NoiseMaskSize {
    width: number;
    /** 逻辑高度（1350 宽那一套，16:9 时约 759.375） */
    height: number;
}

function drawEvaluation(
    ctx: MaskContext,
    evaluation: NoiseShapeEvaluation,
    mask: NoiseMaskSize,
    color: string,
): void {
    const scaleY = mask.height / 900;
    const originX = NOISE_MASK_WIDTH / 2;
    const originY = mask.height / 2;
    const toX = (x: number) => x + originX;
    const toY = (y: number) => originY - y * scaleY;

    ctx.save();
    ctx.fillStyle = color;
    if (evaluation.kind === "rect") {
        const { x, y, width, height, rotation } = evaluation;
        const rad = rotation * Math.PI / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const hw = width / 2;
        const hh = height / 2;
        // 倾角顺时针为正：y 向上的坐标系里顺时针是数学负角
        const corners: [number, number][] = [
            [-hw, -hh],
            [hw, -hh],
            [hw, hh],
            [-hw, hh],
        ];
        ctx.beginPath();
        for (let i = 0; i < corners.length; i++) {
            const [lx, ly] = corners[i]!;
            const rx = lx * cos + ly * sin;
            const ry = -lx * sin + ly * cos;
            const px = toX(x + rx);
            const py = toY(y + ry);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
    } else if (evaluation.kind === "path") {
        // path 字符串在噪域画布坐标系（中心原点，x 右 y 上）
        ctx.setTransform(1, 0, 0, -scaleY, originX, originY);
        ctx.beginPath();
        traceSvgPath(ctx, evaluation.d);
        if (evaluation.fillRule === "evenodd") {
            (ctx.fill as (rule?: CanvasFillRule) => void)("evenodd");
        } else {
            ctx.fill();
        }
    } else if (evaluation.kind === "bitmap") {
        if (evaluation.pixels.length > 0 && evaluation.width > 0 && evaluation.height > 0) {
            const image = ctx.createImageData(evaluation.width, evaluation.height);
            const data = image.data;
            for (let i = 0; i < evaluation.pixels.length; i++) {
                if (evaluation.pixels[i]) {
                    data[i * 4] = 255;
                    data[i * 4 + 1] = 255;
                    data[i * 4 + 2] = 255;
                    data[i * 4 + 3] = 255;
                }
            }
            const temp = createMaskCanvas(evaluation.width, evaluation.height);
            const tempCtx = getMaskContext(temp);
            tempCtx.putImageData(image, 0, 0);
            const left = toX(evaluation.drawX - evaluation.drawWidth / 2);
            const top = toY(evaluation.drawY + evaluation.drawHeight / 2);
            const width = evaluation.drawWidth;
            const height = evaluation.drawHeight * scaleY;
            ctx.drawImage(temp as unknown as CanvasImageSource, left, top, width, height);
        }
    }
    ctx.restore();
}

/**
 * 把一个分组（普通 + 反转）画成遮罩
 *
 * 普通形状 source-over 取并集；反转形状默认用 xor 做奇偶覆盖，
 * `ignoreTripleInversion` 时仅反转计数恰好为 1 的区域生效。
 * 最终结果即「普通并集 XOR 反转覆盖」。
 */
export function buildNoiseGroupMask(
    normal: NoiseArea[],
    invert: NoiseArea[],
    beats: number,
    mask: NoiseMaskSize,
    ignoreTripleInversion: boolean,
    target?: MaskCanvas,
): MaskCanvas | null {
    if (normal.length === 0 && invert.length === 0) return null;
    const canvas = target ?? createMaskCanvas(NOISE_MASK_WIDTH, Math.max(1, Math.round(mask.height)));
    const ctx = getMaskContext(canvas);
    const width = NOISE_MASK_WIDTH;
    const height = Math.max(1, Math.round(mask.height));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, width, height);

    for (const area of normal) {
        drawEvaluation(ctx, area.evalShape(beats), mask, "#fff");
    }
    if (invert.length === 0) return canvas;

    if (!ignoreTripleInversion) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = "xor";
        for (const area of invert) {
            drawEvaluation(ctx, area.evalShape(beats), mask, "#fff");
        }
        ctx.restore();
        return canvas;
    }

    // ignoreTripleInversion：逐形状栅格化并累加覆盖次数，只保留恰好为 1 的像素
    const counts = new Uint16Array(width * height);
    const scratch = createMaskCanvas(width, height);
    const scratchCtx = getMaskContext(scratch);
    for (const area of invert) {
        scratchCtx.setTransform(1, 0, 0, 1, 0, 0);
        scratchCtx.globalCompositeOperation = "source-over";
        scratchCtx.clearRect(0, 0, width, height);
        drawEvaluation(scratchCtx, area.evalShape(beats), mask, "#fff");
        const image = scratchCtx.getImageData(0, 0, width, height);
        const data = image.data;
        for (let i = 0; i < counts.length; i++) {
            if (data[i * 4 + 3]! > 127) counts[i] = counts[i]! + 1;
        }
    }
    const invertCanvas = createMaskCanvas(width, height);
    const invertCtx = getMaskContext(invertCanvas);
    const invertImage = invertCtx.createImageData(width, height);
    for (let i = 0; i < counts.length; i++) {
        if (counts[i] === 1) {
            invertImage.data[i * 4] = 255;
            invertImage.data[i * 4 + 1] = 255;
            invertImage.data[i * 4 + 2] = 255;
            invertImage.data[i * 4 + 3] = 255;
        }
    }
    invertCtx.putImageData(invertImage, 0, 0);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "xor";
    ctx.drawImage(invertCanvas as unknown as CanvasImageSource, 0, 0);
    ctx.restore();
    return canvas;
}

/* ------------------------------------------------------------------ *
 * 材质 / 样式
 * ------------------------------------------------------------------ */

let noisePatternTile: MaskCanvas | null = null;

function getNoisePatternTile(): MaskCanvas {
    if (noisePatternTile) return noisePatternTile;
    const size = 128;
    const tile = createMaskCanvas(size, size);
    const ctx = getMaskContext(tile);
    const image = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            // 确定性的像素噪声（两套频率叠加，避免过于规则）
            const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
            const a = n - Math.floor(n);
            const m = Math.sin((x * 0.5 + y) * 7.13) * 24634.6345;
            const b = m - Math.floor(m);
            const alpha = 0.55 + 0.45 * ((a + b) / 2);
            const i = (y * size + x) * 4;
            image.data[i] = 255;
            image.data[i + 1] = 255;
            image.data[i + 2] = 255;
            image.data[i + 3] = Math.round(alpha * 255);
        }
    }
    ctx.putImageData(image, 0, 0);
    noisePatternTile = tile;
    return tile;
}

/**
 * 把白色遮罩染成带噪点材质的样式，写入 target 画布
 *
 * 用 `source-in` 上色、`destination-in` 乘噪点 alpha；返回 target。
 */
export function styleNoiseMask(
    source: MaskCanvas,
    target: MaskCanvas,
    width: number,
    height: number,
    tint: [number, number, number],
    alpha: number,
    time: number = 0,
    noiseScale: number = 1,
): MaskCanvas {
    const ctx = getMaskContext(target);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(source as unknown as CanvasImageSource, 0, 0, width, height);

    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = `rgb(${Math.round(tint[0])},${Math.round(tint[1])},${Math.round(tint[2])})`;
    ctx.fillRect(0, 0, width, height);

    ctx.globalCompositeOperation = "destination-in";
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    const tile = getNoisePatternTile();
    const pattern = ctx.createPattern(tile as unknown as CanvasImageSource, "repeat");
    if (pattern) {
        const tx = Math.cos(time * 0.37) * 4;
        const ty = Math.sin(time * 0.29) * 4;
        if (typeof DOMMatrix !== "undefined"
            && "setTransform" in pattern && typeof pattern.setTransform === "function") {
            try {
                pattern.setTransform(new DOMMatrix([
                    noiseScale, 0, 0, noiseScale,
                    tx * noiseScale, ty * noiseScale,
                ]));
            } catch {
                // 某些环境（旧浏览器 / skia）不支持 pattern.setTransform，忽略
            }
        }
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, width, height);
    } else {
        // 没有 pattern 时至少把整体透明度落下去
        ctx.fillStyle = `rgba(255,255,255,${Math.max(0, Math.min(1, alpha))})`;
        ctx.fillRect(0, 0, width, height);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    return target;
}

/** 从 target 遮罩里挖掉 exclude 覆盖的部分（高状态覆盖低状态材质） */
export function subtractNoiseMask(target: MaskCanvas | null, exclude: MaskCanvas | null): void {
    if (!target || !exclude) return;
    const ctx = getMaskContext(target);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "destination-out";
    ctx.drawImage(exclude as unknown as CanvasImageSource, 0, 0, target.width, target.height);
    ctx.restore();
}

/** 读取遮罩在标准坐标（1350 宽逻辑坐标，y 向下）处是否覆盖 */
export function maskHitAt(
    canvas: MaskCanvas | null,
    standardX: number,
    standardY: number,
): boolean {
    if (!canvas) return false;
    const width = canvas.width;
    const height = canvas.height;
    const x = Math.floor(standardX);
    const y = Math.floor(standardY);
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const ctx = getMaskContext(canvas);
    const pixel = ctx.getImageData(x, y, 1, 1).data;
    return pixel[3]! > 0;
}
