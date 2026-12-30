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

/** GPU 噪域着色器在 EffectShader 注册表里的名字 */
export const NOISE_AREA_SHADER_NAME = "#noiseArea";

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

/* ------------------------------------------------------------------ *
 * 官方风格噪点边缘
 * ------------------------------------------------------------------ */

/** 噪域渲染风格：`noise` 近似官方着色器，`flat` 为旧的平整纯色回退 */
export type NoiseAreaRenderStyle = "noise" | "flat";

/**
 * 低分辨率遮罩的格子大小（逻辑像素）
 *
 * 官方 blockMask 是屏幕 1/8 分辨率、按最近邻采样；这里用 4 逻辑像素的格子
 * 近似，既保留块状噪点，又让逐像素位移只在小图上计算。
 */
const NOISE_CELL_SIZE = 4;

/** 噪点位移参数（数值参考公开的 NoiseField 参数，不加载任何皮肤资源） */
const NOISE_DISPLACE_SPEED = 2.59;
const NOISE_DISPLACE_STRENGTH = 0.1;
const NOISE_DISPLACE_MAP_ST: [number, number] = [2.13, 1.02];

/** 描边 / 发光的半径（低分辨率格子数，1 格 = 4 逻辑像素） */
const NOISE_EDGE_RADIUS_CELLS = 1;
const NOISE_GLOW_RADIUS_CELLS = 3;

const NOISE_TEX_SIZE = 256;
/**
 * 官方 BlockNoise1.png 的统计特征：平滑噪声，标准差约 0.132（33.6/255），
 * 相邻纹素相关系数 0.93 左右。纯白噪声会把小矩形直接打碎成散点，
 * 这里用 6 纹素网格的平滑值噪声逼近官方的连贯波浪感。
 */
const NOISE_TEX_GRID_CELL = 6;
const NOISE_TEX_STD = 33.6 / 255;
let blockNoiseTexture: Uint8Array | null = null;

/** 生成一张确定性的 256×256 平滑噪声图，等价于官方 BlockNoise1.png 的作用 */
function getBlockNoiseTexture(): Uint8Array {
    if (blockNoiseTexture) return blockNoiseTexture;
    const size = NOISE_TEX_SIZE;
    const gridSize = Math.max(2, Math.round(size / NOISE_TEX_GRID_CELL));
    const grid = new Float32Array(gridSize * gridSize);
    for (let y = 0; y < gridSize; y++) {
        for (let x = 0; x < gridSize; x++) {
            const n = Math.sin((x + 1) * 12.9898 + (y + 1) * 78.233) * 43758.5453;
            grid[y * gridSize + x] = n - Math.floor(n);
        }
    }
    const values = new Float32Array(size * size);
    let mean = 0;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const fx = (x / size) * gridSize;
            const fy = (y / size) * gridSize;
            const x0 = Math.floor(fx);
            const y0 = Math.floor(fy);
            let tx = fx - x0;
            let ty = fy - y0;
            tx = tx * tx * (3 - 2 * tx);
            ty = ty * ty * (3 - 2 * ty);
            const x1 = (x0 + 1) % gridSize;
            const y1 = (y0 + 1) % gridSize;
            const x0m = x0 % gridSize;
            const y0m = y0 % gridSize;
            const a = grid[y0m * gridSize + x0m]!;
            const b = grid[y0m * gridSize + x1]!;
            const c = grid[y1 * gridSize + x0m]!;
            const d = grid[y1 * gridSize + x1]!;
            const v = a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
            values[y * size + x] = v;
            mean += v;
        }
    }
    mean /= size * size;
    let variance = 0;
    for (let i = 0; i < values.length; i++) {
        const d = values[i]! - mean;
        variance += d * d;
    }
    const std = Math.sqrt(variance / values.length) || 1;
    const tex = new Uint8Array(size * size);
    const scale = NOISE_TEX_STD / std;
    for (let i = 0; i < values.length; i++) {
        const v = 0.5 + (values[i]! - mean) * scale;
        tex[i] = Math.round(Math.max(0, Math.min(1, v)) * 255);
    }
    blockNoiseTexture = tex;
    return tex;
}

/** 镜像重复（对应官方 texture wrap=mirror） */
function mirrorNoiseIndex(index: number): number {
    const period = NOISE_TEX_SIZE * 2;
    let m = index % period;
    if (m < 0) m += period;
    return m < NOISE_TEX_SIZE ? m : period - 1 - m;
}

function sampleBlockNoise(u: number, v: number): number {
    const tex = getBlockNoiseTexture();
    const ix = mirrorNoiseIndex(Math.floor(u * NOISE_TEX_SIZE));
    const iy = mirrorNoiseIndex(Math.floor(v * NOISE_TEX_SIZE));
    return tex[iy * NOISE_TEX_SIZE + ix]! / 255;
}

/**
 * 按官方 composeActive 的规则对低分辨率遮罩做噪点位移
 *
 * `source` / `out` 都是 `lw×lh` 的 RGBA 数据，alpha > 127 视为覆盖。
 * 边缘采样点被 BlockNoise 噪声场推动，直边因此碎成不规则的锯齿。
 */
export function displaceNoiseMaskPixels(
    source: Uint8ClampedArray,
    out: Uint8ClampedArray,
    lw: number,
    lh: number,
    time: number,
): void {
    const dirX = Math.SQRT1_2;
    const dirY = Math.SQRT1_2;
    const perpX = -dirY;
    const perpY = dirX;
    const t = (time / 20) * NOISE_DISPLACE_SPEED;
    const [stX, stY] = NOISE_DISPLACE_MAP_ST;
    for (let y = 0; y < lh; y++) {
        const v = (y + 0.5) / lh;
        for (let x = 0; x < lw; x++) {
            const u = (x + 0.5) / lw;
            const du = u * stX;
            const dv = v * stY;
            const a1 = sampleBlockNoise(du + dirX * t, dv + dirY * t) - 0.5;
            const a2 = sampleBlockNoise(du + perpX * t, dv + perpY * t) - 0.5;
            const mu = u + (dirX * a1 + perpX * a2) * NOISE_DISPLACE_STRENGTH;
            const mv = v + (dirY * a1 + perpY * a2) * NOISE_DISPLACE_STRENGTH;
            const sx = Math.floor(mu * lw);
            const sy = Math.floor(mv * lh);
            const i = (y * lw + x) * 4;
            out[i] = 255;
            out[i + 1] = 255;
            out[i + 2] = 255;
            if (sx < 0 || sy < 0 || sx >= lw || sy >= lh) {
                out[i + 3] = 0;
            } else {
                out[i + 3] = source[(sy * lw + sx) * 4 + 3]! > 127 ? 255 : 0;
            }
        }
    }
}

interface NoiseScratch {
    width: number;
    height: number;
    lw: number;
    lh: number;
    lowMask: MaskCanvas;
    lowStyled: MaskCanvas;
    lowPaint: MaskCanvas;
    lowDilated: MaskCanvas;
    lowRing: MaskCanvas;
    lowGlow: MaskCanvas;
}

let noiseScratch: NoiseScratch | null = null;

function getNoiseScratch(width: number, height: number): NoiseScratch {
    const lw = Math.max(1, Math.ceil(width / NOISE_CELL_SIZE));
    const lh = Math.max(1, Math.ceil(height / NOISE_CELL_SIZE));
    if (noiseScratch
        && noiseScratch.width === width && noiseScratch.height === height
        && noiseScratch.lw === lw && noiseScratch.lh === lh) {
        return noiseScratch;
    }
    noiseScratch = {
        width,
        height,
        lw,
        lh,
        lowMask: createMaskCanvas(lw, lh),
        lowStyled: createMaskCanvas(lw, lh),
        lowPaint: createMaskCanvas(lw, lh),
        lowDilated: createMaskCanvas(lw, lh),
        lowRing: createMaskCanvas(lw, lh),
        lowGlow: createMaskCanvas(lw, lh),
    };
    return noiseScratch;
}

/** 把逻辑遮罩缩到低分辨率并二值化；`time` 非空时叠加噪点位移 */
function drawLowResMask(
    source: MaskCanvas,
    scratch: NoiseScratch,
    time: number | null,
): MaskCanvas {
    const { lw, lh } = scratch;
    const ctx = getMaskContext(scratch.lowMask);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, lw, lh);
    ctx.drawImage(
        source as unknown as CanvasImageSource,
        0, 0, scratch.width, scratch.height,
        0, 0, lw, lh,
    );
    const image = ctx.getImageData(0, 0, lw, lh);
    if (time === null) {
        const data = image.data;
        for (let i = 0; i < data.length; i += 4) {
            const alpha = data[i + 3]! > 127 ? 255 : 0;
            data[i] = 255;
            data[i + 1] = 255;
            data[i + 2] = 255;
            data[i + 3] = alpha;
        }
        ctx.putImageData(image, 0, 0);
    } else {
        const out = ctx.createImageData(lw, lh);
        displaceNoiseMaskPixels(image.data, out.data, lw, lh, time);
        ctx.putImageData(out, 0, 0);
    }
    return scratch.lowMask;
}

/** 低分辨率形态学膨胀：把 source 向四周平移 radius 格后取并集，可再挖掉 subtract */
function buildLowResDilation(
    source: MaskCanvas,
    target: MaskCanvas,
    lw: number,
    lh: number,
    radiusCells: number,
    subtract?: MaskCanvas,
): void {
    const ctx = getMaskContext(target);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, lw, lh);
    ctx.drawImage(source as unknown as CanvasImageSource, 0, 0);
    if (radiusCells > 0) {
        const steps = 12;
        for (let i = 0; i < steps; i++) {
            const angle = (i / steps) * Math.PI * 2;
            const dx = Math.cos(angle) * radiusCells;
            const dy = Math.sin(angle) * radiusCells;
            ctx.drawImage(source as unknown as CanvasImageSource, dx, dy);
        }
    }
    if (subtract) {
        ctx.globalCompositeOperation = "destination-out";
        ctx.drawImage(subtract as unknown as CanvasImageSource, 0, 0);
    }
    ctx.globalCompositeOperation = "source-over";
}

/** 把遮罩按给定颜色和透明度上色，结果写入 target */
function paintLowResMask(
    mask: MaskCanvas,
    target: MaskCanvas,
    lw: number,
    lh: number,
    color: [number, number, number],
    alpha: number,
): void {
    const ctx = getMaskContext(target);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, lw, lh);
    ctx.drawImage(mask as unknown as CanvasImageSource, 0, 0);
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = `rgba(${Math.round(color[0])},${Math.round(color[1])},${Math.round(color[2])},${Math.max(0, Math.min(1, alpha))})`;
    ctx.fillRect(0, 0, lw, lh);
    ctx.globalCompositeOperation = "source-over";
}

export interface NoiseMaskStyleOptions {
    /** 是否按官方 composeActive 做噪点位移，默认 true；false 时只保留低分辨率块状边缘 */
    displace?: boolean;
    /** 描边颜色，不传则不画描边 */
    edgeColor?: [number, number, number];
    /** 描边透明度，默认 0.8 */
    edgeAlpha?: number;
    /** 外发光颜色，不传则不画发光 */
    glowColor?: [number, number, number];
    /** 外发光透明度，默认 0.35 */
    glowAlpha?: number;
}

/**
 * 官方风格的噪域材质：低分辨率遮罩 + 噪点位移边缘 + 可选描边 / 外发光
 *
 * 整体在 1/4 逻辑分辨率上合成（对应官方 1/8 blockMask 与 1/4 effectRT），
 * 再平滑放大回 `width×height`，因此逐像素循环只跑在 1/16 的面积上。
 */
export function renderOfficialNoiseMask(
    source: MaskCanvas,
    target: MaskCanvas,
    width: number,
    height: number,
    tint: [number, number, number],
    alpha: number,
    time: number,
    options: NoiseMaskStyleOptions = {},
): MaskCanvas {
    const scratch = getNoiseScratch(width, height);
    const { lw, lh } = scratch;
    const displace = options.displace ?? true;
    const lowMask = drawLowResMask(source, scratch, displace ? time : null);

    const styledCtx = getMaskContext(scratch.lowStyled);
    styledCtx.setTransform(1, 0, 0, 1, 0, 0);
    styledCtx.globalAlpha = 1;
    styledCtx.globalCompositeOperation = "source-over";
    styledCtx.clearRect(0, 0, lw, lh);
    // 填充色
    styledCtx.drawImage(lowMask as unknown as CanvasImageSource, 0, 0);
    styledCtx.globalCompositeOperation = "source-in";
    styledCtx.fillStyle = `rgba(${Math.round(tint[0])},${Math.round(tint[1])},${Math.round(tint[2])},${Math.max(0, Math.min(1, alpha))})`;
    styledCtx.fillRect(0, 0, lw, lh);
    styledCtx.globalCompositeOperation = "source-over";

    const hasEdge = options.edgeColor !== undefined;
    const glowAlpha = options.glowAlpha ?? 0.35;
    const hasGlow = options.glowColor !== undefined && glowAlpha > 0;

    if (hasEdge || hasGlow) {
        // 膨胀一圈：dilated = 遮罩向外扩 1 格（含原遮罩）
        buildLowResDilation(
            lowMask, scratch.lowDilated, lw, lh, NOISE_EDGE_RADIUS_CELLS,
        );
        if (hasGlow) {
            // 光晕 = 扩 3 格 - 已扩 1 格的区域，只留在描边外侧
            buildLowResDilation(
                lowMask, scratch.lowGlow, lw, lh, NOISE_GLOW_RADIUS_CELLS,
                scratch.lowDilated,
            );
            paintLowResMask(
                scratch.lowGlow, scratch.lowPaint, lw, lh,
                options.glowColor!, glowAlpha,
            );
            styledCtx.drawImage(scratch.lowPaint as unknown as CanvasImageSource, 0, 0);
        }
        if (hasEdge) {
            // 描边环 = 扩 1 格 - 原遮罩
            const ringCtx = getMaskContext(scratch.lowRing);
            ringCtx.setTransform(1, 0, 0, 1, 0, 0);
            ringCtx.globalAlpha = 1;
            ringCtx.globalCompositeOperation = "source-over";
            ringCtx.clearRect(0, 0, lw, lh);
            ringCtx.drawImage(scratch.lowDilated as unknown as CanvasImageSource, 0, 0);
            ringCtx.globalCompositeOperation = "destination-out";
            ringCtx.drawImage(lowMask as unknown as CanvasImageSource, 0, 0);
            ringCtx.globalCompositeOperation = "source-over";
            paintLowResMask(
                scratch.lowRing, scratch.lowPaint, lw, lh,
                options.edgeColor!, options.edgeAlpha ?? 0.8,
            );
            styledCtx.drawImage(scratch.lowPaint as unknown as CanvasImageSource, 0, 0);
        }
    }

    const ctx = getMaskContext(target);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(
        scratch.lowStyled as unknown as CanvasImageSource,
        0, 0, lw, lh,
        0, 0, width, height,
    );
    return target;
}

let packScratch: MaskCanvas | null = null;
let packScratchWidth = 0;
let packScratchHeight = 0;

/**
 * 把三个状态的逻辑遮罩打包成一张 GPU 用的 RGBA 遮罩纹理
 *
 * 通道约定：R = disabled，G = ready，B = active，A 恒为 1（黑底不透明，
 * 这样预乘 alpha 上传后通道值仍是纯 0..1 覆盖度）。
 *
 * `flipY` 为 true 时把整张图垂直翻转：WebGL 里 canvas 上传的纹理 v=0 在
 * 图像顶部，而离屏渲染目标（`screenTexture`）v=0 在底部；翻转后片元着色器
 * 可以直接用与 `screenTexture` 相同的 `uv` 采样这张遮罩。
 */
export function packNoiseMaskTexture(
    disabled: MaskCanvas | null,
    ready: MaskCanvas | null,
    active: MaskCanvas | null,
    target: MaskCanvas,
    width: number,
    height: number,
    flipY = false,
): MaskCanvas {
    if (!packScratch || packScratchWidth !== width || packScratchHeight !== height) {
        packScratch = createMaskCanvas(width, height);
        packScratchWidth = width;
        packScratchHeight = height;
    }
    const ctx = getMaskContext(target);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgb(0,0,0)";
    ctx.fillRect(0, 0, width, height);

    const drawChannel = (mask: MaskCanvas | null, color: string) => {
        if (!mask) return;
        const scratchCtx = getMaskContext(packScratch!);
        scratchCtx.setTransform(1, 0, 0, 1, 0, 0);
        scratchCtx.globalAlpha = 1;
        scratchCtx.globalCompositeOperation = "source-over";
        scratchCtx.clearRect(0, 0, width, height);
        scratchCtx.drawImage(mask as unknown as CanvasImageSource, 0, 0, width, height);
        scratchCtx.globalCompositeOperation = "source-in";
        scratchCtx.fillStyle = color;
        scratchCtx.fillRect(0, 0, width, height);
        scratchCtx.globalCompositeOperation = "source-over";

        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        if (flipY) ctx.setTransform(1, 0, 0, -1, 0, height);
        ctx.drawImage(packScratch as unknown as CanvasImageSource, 0, 0, width, height);
        ctx.restore();
    };

    drawChannel(disabled, "rgb(255,0,0)");
    drawChannel(ready, "rgb(0,255,0)");
    drawChannel(active, "rgb(0,0,255)");

    ctx.setTransform(1, 0, 0, 1, 0, 0);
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
