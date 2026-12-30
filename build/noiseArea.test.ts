import { describe, expect, it } from "bun:test";

/*
 * noiseArea.ts 的遮罩 / 合成测试。
 *
 * bun 里没有 OffscreenCanvas，这里用一个记录调用的假画布顶替：只验证
 * 「画了什么、用了什么混合模式、填了哪些像素」，不做真正的光栅化。
 */

type Op = [string, ...unknown[]];

class FakeCtx {
    ops: Op[] = [];
    globalAlpha = 1;
    globalCompositeOperation = "source-over";
    fillStyle: unknown = "#000";
    /** getImageData 依次返回的数据；用完后返回全透明 */
    pixelQueue: Uint8ClampedArray[] = [];
    /** maskHitAt 用：给定坐标的 alpha */
    hitAlpha: (x: number, y: number) => number = () => 0;
    /** createPattern 的返回值；null 表示环境不支持 pattern */
    createPatternResult: (() => unknown) | null = () => ({ setTransform() {} });

    constructor(private readonly canvas: FakeCanvas) {}

    setTransform(...args: unknown[]) { this.ops.push(["setTransform", ...args]); }
    save() { this.ops.push(["save"]); }
    restore() { this.ops.push(["restore"]); }
    clearRect(x: number, y: number, w: number, h: number) { this.ops.push(["clearRect", x, y, w, h]); }
    beginPath() { this.ops.push(["beginPath"]); }
    closePath() { this.ops.push(["closePath"]); }
    moveTo(x: number, y: number) { this.ops.push(["moveTo", x, y]); }
    lineTo(x: number, y: number) { this.ops.push(["lineTo", x, y]); }
    bezierCurveTo(...args: number[]) { this.ops.push(["bezierCurveTo", ...args]); }
    quadraticCurveTo(...args: number[]) { this.ops.push(["quadraticCurveTo", ...args]); }
    fill(rule?: string) {
        this.ops.push(["fill", rule, this.fillStyle, this.globalCompositeOperation]);
    }
    fillRect(x: number, y: number, w: number, h: number) {
        this.ops.push([
            "fillRect", x, y, w, h,
            this.fillStyle, this.globalAlpha, this.globalCompositeOperation,
        ]);
    }
    drawImage(source: unknown, ...args: unknown[]) {
        this.ops.push(["drawImage", source, ...args, this.globalCompositeOperation]);
    }
    createImageData(w: number, h: number) {
        return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
    }
    putImageData(image: { data: Uint8ClampedArray }, x: number, y: number) {
        this.ops.push(["putImageData", image, x, y]);
    }
    getImageData(x: number, y: number, w: number, h: number) {
        const queued = this.pixelQueue.shift() ?? FakeCanvas.sharedPixelQueue.shift();
        if (queued) return { data: queued, width: w, height: h };
        const data = new Uint8ClampedArray(w * h * 4);
        if (w === 1 && h === 1) {
            data[3] = this.hitAlpha(x, y);
        }
        return { data, width: w, height: h };
    }
    createPattern(_tile: unknown, repeat: string) {
        this.ops.push(["createPattern", repeat]);
        return this.createPatternResult ? this.createPatternResult() : null;
    }
}

class FakeCanvas {
    static instances: FakeCanvas[] = [];
    /** 所有画布共享的 getImageData 返回队列（内部新建的 scratch 画布用） */
    static sharedPixelQueue: Uint8ClampedArray[] = [];
    ctx: FakeCtx;
    constructor(public width: number, public height: number) {
        this.ctx = new FakeCtx(this);
        FakeCanvas.instances.push(this);
    }
    getContext(_kind: string) {
        return this.ctx;
    }
}

const g = globalThis as any;
g.OffscreenCanvas ??= FakeCanvas;
g.DOMMatrix ??= class DOMMatrix {
    constructor(public values?: number[]) {}
};

const {
    NOISE_MASK_WIDTH,
    buildNoiseGroupMask,
    createNoiseMaskCanvas,
    displaceNoiseMaskPixels,
    getMaskContext,
    maskHitAt,
    packNoiseMaskTexture,
    renderOfficialNoiseMask,
    styleNoiseMask,
    subtractNoiseMask,
    traceSvgPath,
} = await import("../noiseArea");

type MaskCanvas = ReturnType<typeof createNoiseMaskCanvas>;

function newCanvas(width = 100, height = 50): MaskCanvas {
    return createNoiseMaskCanvas(width, height) as unknown as MaskCanvas;
}

function ctxOf(canvas: MaskCanvas): FakeCtx {
    return getMaskContext(canvas) as unknown as FakeCtx;
}

const rectArea = (x: number, width: number, rotation = 0) => ({
    evalShape: () => ({ kind: "rect", x, y: 0, width, height: 10, rotation }),
}) as any;

const pathArea = (d: string, fillRule: "nonzero" | "evenodd" = "nonzero") => ({
    evalShape: () => ({ kind: "path", d, fillRule }),
}) as any;

const bitmapArea = (w: number, h: number, pixels: number[]) => ({
    evalShape: () => ({
        kind: "bitmap",
        frameIndex: 0,
        width: w,
        height: h,
        pixels: new Uint8Array(pixels),
        drawX: 0,
        drawY: 0,
        drawWidth: 100,
        drawHeight: 100,
        fillRule: "nonzero",
    }),
}) as any;

const simpleCtx = () => {
    const ops: Op[] = [];
    return {
        ops,
        moveTo: (x: number, y: number) => ops.push(["M", x, y]),
        lineTo: (x: number, y: number) => ops.push(["L", x, y]),
        bezierCurveTo: (...args: number[]) => ops.push(["C", ...args]),
        quadraticCurveTo: (...args: number[]) => ops.push(["Q", ...args]),
        closePath: () => ops.push(["Z"]),
    };
};

describe("traceSvgPath", () => {
    const run = (d: string) => {
        const ctx = simpleCtx();
        traceSvgPath(ctx as never, d);
        return ctx.ops;
    };

    it("绝对 / 相对命令与闭合", () => {
        expect(run("M10 20 L30 40 Z")).toEqual([
            ["M", 10, 20],
            ["L", 30, 40],
            ["Z"],
        ]);
        expect(run("m5 5 l10 10 h5 v5 z")).toEqual([
            ["M", 5, 5],
            ["L", 15, 15],
            ["L", 20, 15],
            ["L", 20, 20],
            ["Z"],
        ]);
        expect(run("M0 0 H10 V20 h-5 v-5")).toEqual([
            ["M", 0, 0],
            ["L", 10, 0],
            ["L", 10, 20],
            ["L", 5, 20],
            ["L", 5, 15],
        ]);
    });

    it("隐式重复命令（M 后续坐标当 L、L 可跟多组坐标）", () => {
        expect(run("M0 0 10 10 20 20")).toEqual([
            ["M", 0, 0],
            ["L", 10, 10],
            ["L", 20, 20],
        ]);
        expect(run("M0 0 L10 10 20 20")).toEqual([
            ["M", 0, 0],
            ["L", 10, 10],
            ["L", 20, 20],
        ]);
    });

    it("三次 / 二次贝塞尔与平滑反射", () => {
        expect(run("M0 0 C 1 2 3 4 5 6 S 7 8 9 10")).toEqual([
            ["M", 0, 0],
            ["C", 1, 2, 3, 4, 5, 6],
            ["C", 7, 8, 7, 8, 9, 10],
        ]);
        // S 前面不是 C/S：控制点取当前点
        expect(run("M0 0 L 5 5 S 6 6 7 7")).toEqual([
            ["M", 0, 0],
            ["L", 5, 5],
            ["C", 5, 5, 6, 6, 7, 7],
        ]);
        expect(run("M0 0 Q 1 2 3 4 T 7 8")).toEqual([
            ["M", 0, 0],
            ["Q", 1, 2, 3, 4],
            ["Q", 5, 6, 7, 8],
        ]);
        // T 前面不是 Q/T：控制点取当前点
        expect(run("M0 0 L 5 5 T 7 8")).toEqual([
            ["M", 0, 0],
            ["L", 5, 5],
            ["Q", 5, 5, 7, 8],
        ]);
        // 相对 S：前一段 C 的控制点 (12,12) 关于当前点 (13,13) 反射
        expect(run("M10 10 c 1 1 2 2 3 3 s 1 1 2 2")).toEqual([
            ["M", 10, 10],
            ["C", 11, 11, 12, 12, 13, 13],
            ["C", 14, 14, 14, 14, 15, 15],
        ]);
        expect(run("M10 10 q 1 1 2 2 t 2 2")).toEqual([
            ["M", 10, 10],
            ["Q", 11, 11, 12, 12],
            ["Q", 13, 13, 14, 14],
        ]);
    });

    it("圆弧命令", () => {
        const ops = run("M0 0 A 10 10 0 0 1 20 0");
        expect(ops[0]).toEqual(["M", 0, 0]);
        expect(ops.length).toBeGreaterThan(3);
        const last = ops[ops.length - 1]!;
        expect(last[0]).toBe("L");
        expect(last[1] as number).toBeCloseTo(20);
        expect(last[2] as number).toBeCloseTo(0);

        // 相对圆弧 + 大弧 / 另一方向 + 旋转
        const ops2 = run("m0 0 a 10 5 30 1 0 20 0");
        expect(ops2.length).toBeGreaterThan(3);
        const last2 = ops2[ops2.length - 1]!;
        expect(last2[1] as number).toBeCloseTo(20);
        expect(last2[2] as number).toBeCloseTo(0);

        // rx / ry 为 0 或起终点重合：直接连线
        expect(run("M0 0 A 0 10 0 0 1 20 0")).toEqual([
            ["M", 0, 0],
            ["L", 20, 0],
        ]);
        expect(run("M0 0 A 10 10 0 0 1 0 0")).toEqual([
            ["M", 0, 0],
            ["L", 0, 0],
        ]);
        // 半径不足以连接两点时按比例放大
        const ops3 = run("M0 0 A 1 1 0 0 1 20 0");
        expect(ops3.length).toBeGreaterThan(2);
    });

    it("Z 之后不继承旧命令，孤立数字被忽略", () => {
        expect(run("M0 0 L5 5 Z 6 6")).toEqual([
            ["M", 0, 0],
            ["L", 5, 5],
            ["Z"],
        ]);
        expect(run("10 20 M0 0 L 5 5")).toEqual([
            ["M", 0, 0],
            ["L", 5, 5],
        ]);
        // 命令后没有数字就结束
        expect(run("M0 0 L")).toEqual([["M", 0, 0]]);
        // 科学计数法与小数
        expect(run("M1e1 .5 L-2.5 3.25")).toEqual([
            ["M", 10, 0.5],
            ["L", -2.5, 3.25],
        ]);
    });
});

describe("遮罩命中与挖除", () => {
    it("maskHitAt 越界 / 空画布返回 false，按像素 alpha 判断", () => {
        expect(maskHitAt(null, 0, 0)).toBe(false);
        const canvas = newCanvas(10, 10);
        const ctx = ctxOf(canvas);
        ctx.hitAlpha = (x, y) => (x === 5 && y === 5 ? 255 : 0);
        expect(maskHitAt(canvas, 5.9, 5.2)).toBe(true);
        expect(maskHitAt(canvas, 4, 5)).toBe(false);
        expect(maskHitAt(canvas, -1, 0)).toBe(false);
        expect(maskHitAt(canvas, 10, 0)).toBe(false);
        expect(maskHitAt(canvas, 0, 10)).toBe(false);
    });

    it("subtractNoiseMask 用 destination-out 挖掉排除区域", () => {
        const target = newCanvas(20, 10);
        const exclude = newCanvas(20, 10);
        const ctx = ctxOf(target);
        subtractNoiseMask(target, exclude);
        expect(ctx.ops).toEqual([
            ["save"],
            ["setTransform", 1, 0, 0, 1, 0, 0],
            ["drawImage", exclude, 0, 0, 20, 10, "destination-out"],
            ["restore"],
        ]);

        // 任一为空时什么都不做
        const ctx2 = ctxOf(newCanvas(20, 10));
        subtractNoiseMask(null, exclude);
        subtractNoiseMask(target, null);
        expect(ctx2.ops).toEqual([]);
    });
});

describe("噪域材质样式", () => {
    it("上色并按噪点透明度裁剪，返回 target", () => {
        const source = newCanvas(20, 10);
        const target = newCanvas(20, 10);
        const ctx = ctxOf(target);
        const result = styleNoiseMask(
            source, target, 20, 10, [255, 64, 84], 0.8, 1.5, 2,
        );
        expect(result).toBe(target);
        // 第一个操作是复位变换
        expect(ctx.ops[0]).toEqual(["setTransform", 1, 0, 0, 1, 0, 0]);
        expect(ctx.ops[1]).toEqual(["clearRect", 0, 0, 20, 10]);
        expect(ctx.ops[2]).toEqual(["drawImage", source, 0, 0, 20, 10, "source-over"]);
        // source-in 上色
        const tint = ctx.ops.find(op => op[0] === "fillRect")!;
        expect(tint[5]).toBe("rgb(255,64,84)");
        expect(tint[7]).toBe("source-in");
        // destination-in 用噪点 pattern 裁剪，透明度限制在 0..1
        const clip = ctx.ops.filter(op => op[0] === "fillRect")[1]!;
        expect(clip[6]).toBe(0.8);
        expect(clip[7]).toBe("destination-in");
        expect(ctx.ops.some(op => op[0] === "createPattern" && op[1] === "repeat")).toBe(true);
        expect(ctx.globalAlpha).toBe(1);
        expect(ctx.globalCompositeOperation).toBe("source-over");
    });

    it("alpha 越界被夹到 0..1", () => {
        const source = newCanvas(4, 4);
        const target = newCanvas(4, 4);
        const ctx = ctxOf(target);
        styleNoiseMask(source, target, 4, 4, [0, 0, 0], 5);
        expect(ctx.ops.filter(op => op[0] === "fillRect")[1]![6]).toBe(1);
        styleNoiseMask(source, target, 4, 4, [0, 0, 0], -1);
        expect(ctx.ops.filter(op => op[0] === "fillRect").at(-1)![6]).toBe(0);
    });

    it("环境不支持 pattern 时退回纯色半透明填充", () => {
        const source = newCanvas(4, 4);
        const target = newCanvas(4, 4);
        const ctx = ctxOf(target);
        ctx.createPatternResult = null;
        styleNoiseMask(source, target, 4, 4, [1, 2, 3], 0.5);
        const last = ctx.ops.filter(op => op[0] === "fillRect").at(-1)!;
        expect(last[5]).toBe("rgba(255,255,255,0.5)");
    });

    it("pattern.setTransform 抛错时忽略", () => {
        const source = newCanvas(4, 4);
        const target = newCanvas(4, 4);
        const ctx = ctxOf(target);
        ctx.createPatternResult = () => ({
            setTransform() { throw new Error("unsupported"); },
        });
        expect(() => styleNoiseMask(source, target, 4, 4, [1, 2, 3], 0.5, 1)).not.toThrow();
        const last = ctx.ops.filter(op => op[0] === "fillRect").at(-1)!;
        expect(typeof last[5]).toBe("object");
    });
});

describe("buildNoiseGroupMask 合成分组", () => {
    it("空组返回 null", () => {
        expect(buildNoiseGroupMask([], [], 0, { width: 1350, height: 10 }, false)).toBeNull();
    });

    it("普通形状取并集（逐个 source-over 填充）", () => {
        const target = newCanvas(NOISE_MASK_WIDTH, 10);
        const ctx = ctxOf(target);
        const result = buildNoiseGroupMask(
            [rectArea(0, 100), rectArea(200, 50)],
            [],
            0,
            { width: NOISE_MASK_WIDTH, height: 10 },
            false,
            target,
        );
        expect(result).toBe(target);
        expect(ctx.ops[0]).toEqual(["setTransform", 1, 0, 0, 1, 0, 0]);
        expect(ctx.ops[1]).toEqual(["clearRect", 0, 0, NOISE_MASK_WIDTH, 10]);
        const fills = ctx.ops.filter(op => op[0] === "fill");
        expect(fills).toHaveLength(2);
        for (const fill of fills) {
            expect(fill[2]).toBe("#fff");
            expect(fill[3]).toBe("source-over");
        }
        // 矩形四角有 moveTo / lineTo
        expect(ctx.ops.filter(op => op[0] === "moveTo")).toHaveLength(2);
        expect(ctx.ops.filter(op => op[0] === "closePath")).toHaveLength(2);
    });

    it("反转形状默认按 xor 做奇偶覆盖", () => {
        const target = newCanvas(NOISE_MASK_WIDTH, 10);
        const ctx = ctxOf(target);
        buildNoiseGroupMask(
            [rectArea(0, 100)],
            [rectArea(0, 50), rectArea(0, 25)],
            0,
            { width: NOISE_MASK_WIDTH, height: 10 },
            false,
            target,
        );
        const fills = ctx.ops.filter(op => op[0] === "fill");
        expect(fills).toHaveLength(3);
        expect(fills[0]![3]).toBe("source-over");
        expect(fills[1]![3]).toBe("xor");
        expect(fills[2]![3]).toBe("xor");
        // 反转分支结束后恢复 source-over
        expect(ctx.ops.filter(op => op[0] === "restore").length).toBeGreaterThanOrEqual(1);
    });

    it("ignoreTripleInversion 只保留反转覆盖计数恰好为 1 的像素", () => {
        const target = newCanvas(NOISE_MASK_WIDTH, 1);
        const ctx = ctxOf(target);
        FakeCanvas.instances.length = 0;
        // 像素 0 被两个反转形状覆盖，像素 1 只被一个覆盖
        const first = new Uint8ClampedArray(NOISE_MASK_WIDTH * 4);
        first[3] = 255;
        const second = new Uint8ClampedArray(NOISE_MASK_WIDTH * 4);
        second[3] = 255;
        second[7] = 255;
        FakeCanvas.sharedPixelQueue = [first, second];

        buildNoiseGroupMask(
            [],
            [rectArea(0, 50), rectArea(0, 25)],
            0,
            { width: NOISE_MASK_WIDTH, height: 1 },
            true,
            target,
        );

        // 两个反转形状的像素都被读走
        expect(FakeCanvas.sharedPixelQueue).toEqual([]);
        // 找到生成反转结果的那张画布（最后创建的实例）
        const invertCanvas = FakeCanvas.instances.at(-1)!;
        const put = invertCanvas.ctx.ops.find(op => op[0] === "putImageData")!;
        const data = (put[1] as { data: Uint8ClampedArray }).data;
        // 像素 0 计数 2 → 不保留；像素 1 计数 1 → 保留
        expect(data[3]).toBe(0);
        expect(data[7]).toBe(255);
        expect(data[4]).toBe(255);
        expect(data[5]).toBe(255);
        expect(data[6]).toBe(255);
        // 最终结果与普通遮罩做 xor
        const draw = ctx.ops.find(op => op[0] === "drawImage")!;
        expect(draw[1]).toBe(invertCanvas);
        expect(draw[4]).toBe("xor");
    });

    it("支持路径（含 evenodd）与位图形状", () => {
        const target = newCanvas(NOISE_MASK_WIDTH, 10);
        const ctx = ctxOf(target);
        FakeCanvas.instances.length = 0;
        buildNoiseGroupMask(
            [
                pathArea("M0 0 L10 0 L10 10 Z", "evenodd"),
                pathArea("M0 0 L5 5 Z"),
                bitmapArea(2, 1, [1, 0]),
            ],
            [],
            0,
            { width: NOISE_MASK_WIDTH, height: 10 },
            false,
            target,
        );
        const fills = ctx.ops.filter(op => op[0] === "fill");
        expect(fills[0]![1]).toBe("evenodd");
        expect(fills[1]![1]).toBeUndefined();
        // 位图：putImageData 到临时画布再 drawImage 到目标
        const temp = FakeCanvas.instances[0]!;
        expect(temp.ctx.ops.some(op => op[0] === "putImageData")).toBe(true);
        const draw = ctx.ops.find(op => op[0] === "drawImage")!;
        expect(draw[1]).toBe(temp);
        expect(draw.length).toBe(7);
    });

    it("旋转矩形仍按四个角连成闭合路径", () => {
        const target = newCanvas(NOISE_MASK_WIDTH, 10);
        const ctx = ctxOf(target);
        buildNoiseGroupMask(
            [rectArea(0, 100, 45)],
            [],
            0,
            { width: NOISE_MASK_WIDTH, height: 10 },
            false,
            target,
        );
        expect(ctx.ops.filter(op => op[0] === "lineTo")).toHaveLength(3);
        expect(ctx.ops.filter(op => op[0] === "closePath")).toHaveLength(1);
    });
});

describe("官方风格噪点边缘", () => {
    const LOW_W = Math.ceil(NOISE_MASK_WIDTH / 4);
    const LOW_H = Math.ceil(50 / 4);
    const solidRectPixels = (lw: number, lh: number) => {
        const data = new Uint8ClampedArray(lw * lh * 4);
        for (let y = Math.floor(lh * 0.25); y < Math.floor(lh * 0.75); y++) {
            for (let x = Math.floor(lw * 0.25); x < Math.floor(lw * 0.75); x++) {
                const i = (y * lw + x) * 4;
                data[i] = 255;
                data[i + 1] = 255;
                data[i + 2] = 255;
                data[i + 3] = 255;
            }
        }
        return data;
    };
    const resetOps = () => {
        for (const inst of FakeCanvas.instances) inst.ctx.ops.length = 0;
    };
    const allFillStyles = () => FakeCanvas.instances.flatMap(inst =>
        inst.ctx.ops.filter(op => op[0] === "fillRect").map(op => op[5]),
    );

    it("噪点位移保持中心覆盖、打散边缘，且随时间变化", () => {
        const lw = 80;
        const lh = 40;
        const source = solidRectPixels(lw, lh);
        const out = new Uint8ClampedArray(lw * lh * 4);
        displaceNoiseMaskPixels(source, out, lw, lh, 0);
        // 中心仍然被覆盖
        expect(out[(20 * lw + 40) * 4 + 3]).toBe(255);
        // 输出 alpha 只有 0 / 255，RGB 恒为白
        let changed = 0;
        for (let i = 0; i < out.length; i += 4) {
            expect(out[i]).toBe(255);
            expect(out[i + 1]).toBe(255);
            expect(out[i + 2]).toBe(255);
            expect(out[i + 3] === 0 || out[i + 3] === 255).toBe(true);
            if (out[i + 3] !== source[i + 3]) changed++;
        }
        // 边缘被噪声推开，不能和原矩形一模一样
        expect(changed).toBeGreaterThan(0);

        // 同一时间确定性一致
        const again = new Uint8ClampedArray(lw * lh * 4);
        displaceNoiseMaskPixels(source, again, lw, lh, 0);
        expect(Array.from(again)).toEqual(Array.from(out));

        // 时间推进后噪声场移动，形状随之变化
        const later = new Uint8ClampedArray(lw * lh * 4);
        displaceNoiseMaskPixels(source, later, lw, lh, 3.7);
        expect(Array.from(later)).not.toEqual(Array.from(out));
    });

    it("渲染官方风格遮罩：低分辨率合成后放大，带填充 / 描边 / 发光", () => {
        resetOps();
        FakeCanvas.sharedPixelQueue = [solidRectPixels(LOW_W, LOW_H)];
        const source = newCanvas(NOISE_MASK_WIDTH, 50);
        const target = newCanvas(NOISE_MASK_WIDTH, 50);
        const ctx = ctxOf(target);
        resetOps();

        const result = renderOfficialNoiseMask(
            source, target, NOISE_MASK_WIDTH, 50,
            [182, 60, 60], 0.667, 1.2,
            {
                edgeColor: [255, 84, 84],
                edgeAlpha: 0.8,
                glowColor: [255, 64, 64],
                glowAlpha: 0.35,
            },
        );
        expect(result).toBe(target);

        // 目标画布最终是从低分辨率样式画布放大绘制
        const draw = ctx.ops.find(op => op[0] === "drawImage")!;
        expect(draw[1]).toBeInstanceOf(FakeCanvas);
        expect(draw.slice(2)).toEqual([
            0, 0, LOW_W, LOW_H,
            0, 0, NOISE_MASK_WIDTH, 50,
            "source-over",
        ]);

        // 填充 / 描边 / 发光都按给定 rgba 上过色
        const fillStyles = allFillStyles();
        expect(fillStyles).toContain("rgba(182,60,60,0.667)");
        expect(fillStyles).toContain("rgba(255,84,84,0.8)");
        expect(fillStyles).toContain("rgba(255,64,64,0.35)");
    });

    it("displace=false 只做低分辨率块状边缘，不套噪点位移", () => {
        resetOps();
        FakeCanvas.sharedPixelQueue = [solidRectPixels(LOW_W, LOW_H)];
        const source = newCanvas(NOISE_MASK_WIDTH, 50);
        const target = newCanvas(NOISE_MASK_WIDTH, 50);
        const ctx = ctxOf(target);
        resetOps();

        renderOfficialNoiseMask(
            source, target, NOISE_MASK_WIDTH, 50,
            [26, 26, 34], 0.62, 1.2,
            { displace: false },
        );

        // 没有描边 / 发光时只上填充色
        const fillStyles = allFillStyles();
        expect(fillStyles).toContain("rgba(26,26,34,0.62)");
        expect(fillStyles.some(style => String(style).includes("255,84,84"))).toBe(false);
        // 仍然放大到目标尺寸
        const draw = ctx.ops.find(op => op[0] === "drawImage")!;
        expect(draw.length).toBe(11);
    });
});

describe("GPU 噪域遮罩打包", () => {
    const channelFill = (ctx: FakeCtx) =>
        ctx.ops.filter(op => op[0] === "fillRect" && op[7] === "source-in").map(op => op[5]);

    it("R/G/B 分别写入 disabled / ready / active，黑底不透明", () => {
        const disabled = newCanvas(20, 10);
        const ready = newCanvas(20, 10);
        const active = newCanvas(20, 10);
        const target = newCanvas(20, 10);
        const ctx = ctxOf(target);
        for (const inst of FakeCanvas.instances) inst.ctx.ops.length = 0;

        packNoiseMaskTexture(disabled, ready, active, target, 20, 10, false);

        // 铺不透明黑底
        const first = ctx.ops.find(op => op[0] === "fillRect")!;
        expect(first[5]).toBe("rgb(0,0,0)");
        expect(first[6]).toBe(1);
        expect(first[7]).toBe("source-over");

        // 三个通道按顺序用 source-in 上纯色，再 lighter 叠回目标
        const allFills = FakeCanvas.instances.flatMap(inst => channelFill(inst.ctx));
        expect(allFills).toEqual(["rgb(255,0,0)", "rgb(0,255,0)", "rgb(0,0,255)"]);
        const lighterDraws = ctx.ops.filter(op =>
            op[0] === "drawImage" && op[op.length - 1] === "lighter",
        );
        expect(lighterDraws).toHaveLength(3);
        // 不翻转时不改变换
        expect(ctx.ops.some(op => op[0] === "setTransform" && op[4] === -1)).toBe(false);
    });

    it("flipY=true 时把遮罩垂直翻转后叠入", () => {
        const mask = newCanvas(20, 10);
        const target = newCanvas(20, 10);
        const ctx = ctxOf(target);
        packNoiseMaskTexture(mask, null, null, target, 20, 10, true);
        expect(ctx.ops).toContainEqual(["setTransform", 1, 0, 0, -1, 0, 10]);
    });

    it("空组跳过对应通道", () => {
        const active = newCanvas(20, 10);
        for (const inst of FakeCanvas.instances) inst.ctx.ops.length = 0;
        const target2 = newCanvas(20, 10);
        const ctx2 = ctxOf(target2);
        for (const inst of FakeCanvas.instances) inst.ctx.ops.length = 0;
        packNoiseMaskTexture(null, null, active, target2, 20, 10, false);
        const fills = FakeCanvas.instances.flatMap(inst => channelFill(inst.ctx));
        expect(fills).toEqual(["rgb(0,0,255)"]);
        expect(ctx2.ops.filter(op => op[0] === "drawImage" && op[op.length - 1] === "lighter")).toHaveLength(1);
        // 目标画布仍然铺了黑底
        expect(ctx2.ops.some(op => op[0] === "fillRect" && op[5] === "rgb(0,0,0)")).toBe(true);
    });
});
