import YAML from "yaml";


import { type PhiraRespackConfig, type PhiraRespackConfigExtended } from "./respack-phira";
import { hex2rgb, NoteType } from "kipphi";
import { Tinter } from "./tinter";
// #begin(default,simulator)
import type { LayerContext2D } from "./context";
// #end

// #begin(default,simulator)
const __IS_BROWSER = true;
type ProcessedTexture = ImageBitmap | OffscreenCanvas;
type FileBearer = Blob;
type Cropped = ImageBitmap;
type CanvasDrawSource = ImageBitmap | OffscreenCanvas;
const toText = (blob: Blob) => blob.text();
// #end

type HEX = number;

/**
 * 画音符 / 打击特效用的上下文。
 * 浏览器端可能是 GPU 图层（LayerContext2D），Node 端是 skia-canvas 的 2D 上下文。
 */
// #begin(default,simulator)
type NoteDrawContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | LayerContext2D;
// #end
/* #only(render) {
type NoteDrawContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
} */


/* #only(render) {
import { Image, Canvas, type CanvasRenderingContext2D } from "skia-canvas";
type ImageBitmap = Image;
type OffscreenCanvas = Canvas;
const OffscreenCanvas = Canvas;
type ProcessedTexture = Canvas;
const __IS_BROWSER = false;
type OffscreenCanvasRenderingContext2D = CanvasRenderingContext2D;
const createImageBitmap = async <T extends any>(a: T) => a;
type FileBearer = Buffer;
type Cropped = Canvas;
const toText = (buffer: Buffer) => buffer.toString();
type CanvasDrawSource = Canvas | Image;
} */

/**
 * 在联合类型的绘制上下文上调用 `drawImage`
 *
 * `NoteDrawContext` 既是浏览器的 2D 上下文、也是 GPU 图层（`LayerContext2D`）：
 * 前者的 `drawImage` 吃 `CanvasImageSource`、后者吃 `TexImageSource`，两个参数类型
 * 互不相关，联合类型因此整体「不可调用」（TS2349）。运行时两者都支持同样的
 * 3/5/9 参数重载，所以这里按目标上下文的形状收窄一次，调用点不用各写一份断言。
 */
const drawImage = (ctx: NoteDrawContext, image: CanvasDrawSource, ...args: number[]) =>
    (ctx as unknown as {
        drawImage(image: CanvasDrawSource, ...args: number[]): void;
    }).drawImage(image, ...args);

export class Respack {
    TAP: ImageBitmap;
    HOLD_HEAD: Cropped;
    HOLD_BODY: Cropped;
    HOLD_TAIL: Cropped;
    FLICK: ImageBitmap;
    DRAG: ImageBitmap;

    TAP_HL: ImageBitmap;
    HOLD_HEAD_HL: Cropped;
    HOLD_BODY_HL: Cropped;
    HOLD_TAIL_HL: Cropped;
    FLICK_HL: ImageBitmap;
    DRAG_HL: ImageBitmap;

    HIT_FX: CanvasDrawSource;
    /** Good 判定用的打击特效（加载时就用 colorGood 预染好） */
    HIT_FX_GOOD: CanvasDrawSource;

    TAP_SE?: FileBearer;
    FLICK_SE?: FileBearer;
    DRAG_SE?: FileBearer;

    
    tintNotesMapping: Map<HEX, ProcessedTexture> = new Map();
    tintEffectMapping: Map<HEX, ProcessedTexture> = new Map();


    holdKeepHead: boolean = false;
    holdRepeat: boolean = false;
    holdCompact: boolean = false;
    hitFxFrames: [number, number] = [4, 4];
    hitFxDuration: number = 0.5;

    colorPerfect: number = 0xe1ffec9f;
    /** Good 判定的打击特效颜色（蓝色），来自资源包 info.yml 的 `colorGood` */
    colorGood: number = 0xa0eeff9f;

    holdHlRatio: number = 1;

    tinter = new Tinter("note");

    constructor() {
        
    }
    hitDrawer: (
        ctx: NoteDrawContext,
        cx: number,
        cy: number,
        width: number,
        timeOrBeats: number,
        tint?: HEX,
        /** 明确指定用哪张预染贴图：true = Good 版、false = Perfect 版、省略 = 按 tint 猜 */
        good?: boolean
    ) => void;
    spawnHitDrawer() {
        const frames = this.hitFxFrames;
        const duration = this.hitFxDuration;
        const totalFrames = frames[0] * frames[1];
        const fw = this.HIT_FX.width / frames[0];
        const fh = this.HIT_FX.height / frames[1];
        const asp = fh / fw;
        const tinter = this.tinter;
        this.hitDrawer = (ctx, cx, cy, width, time, tint, good) => {
            const frame = Math.floor(time / duration * totalFrames);
            const fx = frame % frames[0];
            const fy = Math.floor(frame / frames[0]);
            const height = width * asp;
            // Perfect / Good 有现成预染好的贴图，直接换图；
            // 优先用调用方显式给的 `good`，不靠颜色比较 ——
            // 有些资源包把 colorGood 和 colorPerfect 配成同一个值，比颜色会永远命中 Good 那张
            // 其它 tint（判定线自定义色）才走运行时染色，否则会叠两层
            const preTinted = good === true
                ? this.HIT_FX_GOOD
                : good === false
                    ? this.HIT_FX
                    : tint === this.colorGood
                        ? this.HIT_FX_GOOD
                        : tint === this.colorPerfect
                            ? this.HIT_FX
                            : null;
            const needTint = typeof tint === "number" && tint !== 0xffffff && !preTinted;
            if (needTint) {
                tinter.setTint(ctx, hex2rgb(tint));
            }
            drawImage(ctx, preTinted ?? this.HIT_FX, fx * fw, fy * fh, fw, fh,
                cx - width / 2, cy - height / 2, width, height);
            if (needTint) tinter.clearTint(ctx);
        }
    }
    noteDrawer: (
        ctx: NoteDrawContext,
        cx: number,
        cy: number,
        width: number,
        stdWidth: number,
        type: Exclude<NoteType, NoteType.hold>,
        chord: boolean,
        tint?: HEX
    ) => void;
    spawnNoteDrawer() {
        const arr = [null,
            // 1           2       3             4
            this.TAP   , null, this.FLICK   , this.DRAG,
            this.TAP_HL, null, this.FLICK_HL, this.DRAG_HL];
        const widths = arr.map(img => img ? img.width : 0);
        const heights = arr.map(img => img ? img.height : 0);
        const aspects = widths.map((w, i) => heights[i] / w);
        const hlRatios = [this.TAP_HL.width / this.TAP.width, NaN, this.FLICK_HL.width / this.FLICK.width, this.DRAG_HL.width / this.DRAG.width];
        const tinter = this.tinter;
        this.noteDrawer = (ctx, cx, cy, width, stdWidth, type, chord, tint) => {
            const index = type + (chord ? 4 : 0);
            const ratio = chord ? hlRatios[type - 1] : 1;
            const img = arr[index];
            const asp = aspects[index];
            const height = stdWidth * asp * ratio;
            width *= ratio;
            
            if (tint && tint !== 0xffffff) {
                tinter.setTint(ctx, hex2rgb(tint))
            }
            drawImage(ctx, img, cx - width / 2, cy - height / 2, width, height);
            if (tint && tint !== 0xffffff) tinter.clearTint(ctx);
        };
        this.holdHlRatio = this.HOLD_BODY_HL.width / this.HOLD_BODY.width;
    }
    // holdDrawer: (
    //     ctx: CanvasRenderingContext2D,
    //     cx: number,
    //     yhead: number,
    //     ytail: number,
    //     width: number,
    //     type: NoteType.hold,
    //     chord: boolean
    // ) => void; 

    // spawnHoldDrawer() {
    //     const holdKeepHead = this.holdKeepHead;
    //     const holdCompact = this.holdCompact;
    //     const HOLD_BODY = this.HOLD_BODY;
    //     const HOLD_HEAD = this.HOLD_HEAD;
    //     const HOLD_TAIL = this.HOLD_TAIL;
    //     this.holdDrawer = holdKeepHead
    //     ? (ctx, cx, yhead, ytail, width, type, chord) => {
    //         ctx.drawImage()
    //     }
    // }
    /**
     * 从Phira资源包的结构加载资源包
     * @param readFile 一个函数，接受一个路径，返回资源包内该路径的文件。（KPP本身不负责解压）
     * 
     * 在浏览器中，它应当返回一个Blob，而在Node中应当返回buffer。
     * @returns 资源包对象
     */
    static async loadFromPhira(readFile: (path: string) => Promise<FileBearer>) {
        const pack = new Respack();


        const meta = YAML.parse(await toText(await readFile("info.yml"))) as PhiraRespackConfigExtended;
        pack.holdKeepHead = meta.holdKeepHead;
        pack.holdRepeat = meta.holdRepeat;
        pack.holdCompact = meta.holdCompact;
        pack.hitFxFrames = meta.hitFx;
        pack.colorPerfect = meta.colorPerfect ?? 0xe1ffec9f;
        pack.colorGood = meta.colorGood ?? 0xa0eeffff;
        pack.hitFxDuration = meta.hitFxDuration ?? 0.5;

        pack.HIT_FX = await Respack.loadImage(await readFile(`hit_fx.png`));
        pack.HIT_FX = await Respack.tintImage(pack.HIT_FX, pack.colorPerfect);
        // Good 版也预染：运行时再叠一层染色会发绿，且每帧都要走一遍 tinter
        pack.HIT_FX_GOOD = await Respack.tintImage(
            await Respack.loadImage(await readFile(`hit_fx.png`)),
            pack.colorGood,
        );

        pack.TAP = await Respack.loadImage(await readFile("click.png"));
        pack.FLICK = await Respack.loadImage(await readFile("flick.png"));
        pack.DRAG = await Respack.loadImage(await readFile("drag.png"));

        pack.TAP_HL = await Respack.loadImage(await readFile("click_mh.png"));
        pack.FLICK_HL = await Respack.loadImage(await readFile("flick_mh.png"));
        pack.DRAG_HL = await Respack.loadImage(await readFile("drag_mh.png"));

        const hold = await Respack.loadImage(await readFile("hold.png"));
        const hold_hl = await Respack.loadImage(await readFile("hold_mh.png"));

        pack.HOLD_TAIL = await pack.cropImage(hold, 0, 0, hold.width, meta.holdAtlas[0]);
        pack.HOLD_BODY = await pack.cropImage(hold, 0, meta.holdAtlas[0], hold.width, hold.height - meta.holdAtlas[1] - meta.holdAtlas[0]);
        pack.HOLD_HEAD = await pack.cropImage(hold, 0, hold.height - meta.holdAtlas[1], hold.width, meta.holdAtlas[1]);
        
        pack.HOLD_TAIL_HL = await pack.cropImage(hold_hl, 0, 0, hold_hl.width, meta.holdAtlasMH[0]);
        pack.HOLD_BODY_HL = await pack.cropImage(hold_hl, 0, meta.holdAtlasMH[0], hold_hl.width, hold_hl.height - meta.holdAtlasMH[1] - meta.holdAtlasMH[0]);
        pack.HOLD_HEAD_HL = await pack.cropImage(hold_hl, 0, hold_hl.height - meta.holdAtlasMH[1], hold_hl.width, meta.holdAtlasMH[1]);

        // 音效是**可选**的（Phira 资源包规范）：包里没有就让它们留空，
        // 由 `AudioProcessor` 用自己的兜底音效。缺音效不该让整个资源包加载失败
        const ext = meta.useAudio ?? "ogg";
        pack.TAP_SE = await readFile(`click.${ext}`).catch(() => undefined);
        pack.FLICK_SE = await readFile(`flick.${ext}`).catch(() => undefined);
        pack.DRAG_SE = await readFile(`drag.${ext}`).catch(() => undefined);

        pack.spawnHitDrawer();
        pack.spawnNoteDrawer();
        return pack;
    }
// #begin(default,simulator)
    static async loadImage(blob: Blob) {
        if (!blob) {
            throw new Error("Blob is null or undefined");
        }
        return await createImageBitmap(blob);
    }
// #end
/* #only(render) {
    static async loadImage(buffer: Buffer) {
        if (!buffer) {
            throw new Error("Buffer is null or undefined");
        }
        const img = new Image();
        
        return await new Promise<Image>((resolve, reject) => {
            img.src = buffer;
            if (img.complete) { // 血的教训
                resolve(img);
            }
            img.onload = () => resolve(img);
            img.onerror = () => reject(img);
        });
    }
} */
    async cropImage(image: ImageBitmap, x: number, y: number, width: number, height: number, tint?: number) {
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d");
        context.drawImage(image, x, y, width, height, 0, 0, width, height);
        return await createImageBitmap(canvas);
    }
    static async tintImage(image: ImageBitmap, tint: number) {
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        //context.drawImage(image, 0, 0);
        //context.globalCompositeOperation = "source-in";
        // context.drawImage(image, 0, 0);
        // context.globalCompositeOperation = "multiply";
        // context.fillStyle = `#${tint.toString(16).padStart(8, "0")}`;
        // context.fillRect(0, 0, image.width, image.height);
        // 这个canvas自己的multiply有问题，所以自己手动实现一个
        context.drawImage(image, 0, 0);
        const data = context.getImageData(0, 0, image.width, image.height);
        for (let i = 0; i < data.data.length; i += 4) {
            data.data[i] = Math.round(data.data[i] * (tint >>> 16 & 0xff) / 255);
            data.data[i + 1] = Math.round(data.data[i + 1] * (tint >>> 8 & 0xff) / 255);
            data.data[i + 2] = Math.round(data.data[i + 2] * (tint & 0xff) / 255);
            data.data[i + 3] = Math.round(data.data[i + 3] * (tint >>> 24) / 255);
            // 踩坑：要用>>>，防止tint被认为是三十二位负数
        }
        context.putImageData(data, 0, 0);
        return await createImageBitmap(canvas);
    }

    
    
    getNoteFromType(type: NoteType) {
        const arr = [null,
            // 1           2                 3             4
            this.TAP   , this.HOLD_HEAD, this.FLICK   , this.DRAG];
        return arr[type];
    }
}