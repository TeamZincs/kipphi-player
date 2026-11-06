import { NoteType } from "kipphi";
import { NOTE_HEIGHT, NOTE_WIDTH } from "./constants";

// #begin(default,simulator)
const __IS_BROWSER = true;
type ImageSource = Blob | string;
// #end


/* #only(render) {
import { Canvas, Image, type CanvasRenderingContext2D } from "skia-canvas";
async function createImageBitmap(s) {
    return s;
} // do nothing

type ImageBitmap = Image;
type CanvasImageSource = Image | Canvas;
type HTMLImageElement = Image;
type OffscreenCanvas = Canvas;
const OffscreenCanvas = Canvas;

const __IS_BROWSER = false;
type ImageSource = Blob | string | Buffer;
} */
const CELL_SIZE = 256;

export class Images {
// #begin(default,simulator)
    static readonly ANCHOR: ImageBitmap
    /** 多押 */
    static readonly BELOW: ImageBitmap
    // static readonly HIT_FX: ImageBitmap
// #end

    static async loadAndOptimize({
        anchor, below
    }: {
        anchor: ImageSource,
        below: ImageSource,
    }) {
// #begin(default,simulator)
        // @ts-expect-error 只读是对外的
        Images.ANCHOR = await createImageBitmap(await Images.loadImage(anchor));
        // @ts-expect-error 只读是对外的
        Images.BELOW = await createImageBitmap(await Images.loadNoteImage(below));
// #end
    }
    static async loadImage(src: ImageSource) {
        src = src instanceof Blob ? URL.createObjectURL(src) : src;
        const img = new Image();

        return await new Promise<HTMLImageElement>((resolve, reject) => {
            img.onload = () => resolve(img);
            // 直接把 Event 丢出去的话，上层 `error.message` 是 undefined，
            // 只会看到「初始化失败：undefined」，根本不知道是哪张图、什么地址
            img.onerror = () => reject(new Error(`图片加载失败：${img.src}`));
            img.src = src;
        });
    }
    static async loadNoteImage(src: ImageSource) {
        const img = await Images.loadImage(src);
        const canvas = new OffscreenCanvas(NOTE_WIDTH, NOTE_HEIGHT);
// #begin(default,simulator)
        const w = img.naturalWidth;
        const h = img.naturalHeight;
// #end
/* #only(render) {
        const w = img.width;
        const h = img.height;
} */
        canvas.getContext("2d")
            .drawImage(img, NOTE_WIDTH / 2 - w / 2, NOTE_HEIGHT / 2 - h / 2, w, h);
        return canvas
    }
    static async loadHoldImage(src: ImageSource) {
        const img = await Images.loadImage(src);
// #begin(default,simulator)
        const w = img.naturalWidth;
        const h = img.naturalHeight;
// #end
/* #only(render) {
        const w = img.width;
        const h = img.height;
} */
        const canvas = new OffscreenCanvas(NOTE_WIDTH, h);
        canvas.getContext("2d")
            .drawImage(img, NOTE_WIDTH / 2 - w / 2, 0, w, h);
        return canvas
    }
    // static getImageFromType(type: NoteType, hightlighted?: boolean) {
    //     return [void 0, Images.TAP, Images.HOLD_HEAD, Images.FLICK, Images.DRAG,
    //         Images.TAP_HL, Images.HOLD_HEAD_HL, Images.FLICK_HL, Images.DRAG_HL
    //     ][type + (hightlighted ? 4 : 0)]
    // }

}

export const drawNthFrame = (context: CanvasRenderingContext2D, source: CanvasImageSource, ord: number, dx: number, dy: number, dw: number, dh: number) => {
    const x = ord % 4;
    const y = (ord - x) / 4
    context.drawImage(source, x * CELL_SIZE, y * CELL_SIZE, CELL_SIZE, CELL_SIZE, dx, dy, dw, dh)
}
