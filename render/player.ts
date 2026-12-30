// ===-=== Generated, do no edit. ===-===
import { 
    Chart,
    Note,
    type NNNOrTail,
    NodeType,
    TimeCalculator,
    NNNode,
    JudgeLine,
    type RGB,
    type NNOrTail,
    HNList,
    NNList,
    NoteNode,
    NoteType,
    TC,
    NNNodeLike,
    type TimeT,
    type EffectStartNode,
    Op,
    VideoScale,
    composeNoiseAreasAt,
} from "kipphi";
import {
    NOISE_AREA_SHADER_NAME,
    NOISE_MASK_WIDTH,
    buildNoiseGroupMask,
    createNoiseMaskCanvas,
    maskHitAt,
    packNoiseMaskTexture,
    renderOfficialNoiseMask,
    styleNoiseMask,
    subtractNoiseMask,
    type MaskCanvas,
    type NoiseAreaRenderStyle,
} from "./noiseArea";

import { Tinter } from "./tinter";
import { drawLine, innerProduct, rgb, rgba } from "./util";
import { Coordinate, identity, Matrix33 } from "./matrix";
import { drawNthFrame, Images } from "./image";
import { type Vector } from "./util";
import { NOTE_HEIGHT, NOTE_WIDTH, PLAY_HOLD_TAIL } from "./constants";


import type { Respack } from "./respack";
import "./polyfill";
import type { VideoFrameSource } from "./video";

import { Canvas, type CanvasRenderingContext2D, type Image, type ImageData } from "skia-canvas";
import { AudioProcessor } from "./audioProcessor";


/**
 * 绘图上下文：
 * - 浏览器：`LayerContext2D`（GPU 图层，合批 + 实例化绘制）
 * - Node：skia-canvas 的 `CanvasRenderingContext2D`
 */
type PlayContext2D = CanvasRenderingContext2D

    ;

/**
 * GPU 上下文的类型。
 * 浏览器端就是 `AnyGPUContext2D`；Node 端没有 GPU 后端，占用一个 any 占位，
 * 这样共享代码里的 `this.gpu` 在浏览器端仍然是有类型的。
 */

type GPUContext2D = any;

const HOLD_HE_SPEED = 2;
const HOLD_HE_INTERVAL = 1 / HOLD_HE_SPEED;

// 扩展JudgeLine，在上面缓存每帧的数据
declare module "kipphi" {
    interface JudgeLine {
        renderMatrix: Matrix33;
        moveX: number;
        moveY: number;
        rotate: number;
        alpha: number;
        transformedX: number;
        transformedY: number;
        optimized: boolean;
        color: [number, number, number];
        scaleX: number;
        scaleY: number;
    }
}

const ENABLE_PLAYER = true;
const DRAWS_NOTES = true;

const LINE_WIDTH = 6.75;
const HIT_EFFECT_SIZE = 200;

// 以原点为中心，渲染的半径
const RENDER_SCOPE = 1000;

const COMBO_TEXT = "KIPPHI";

const CURVE_NODE_SHAPE: [number, number][] = [[-5, -5], [-5, 5], [5, 5], [5, -5], [0, -14]];

const STANDARD_WIDTH =  1350;
const STANDARD_HEIGHT = 900;
const BASE_LINE_LENGTH = 4050;
const getVector = (theta: number): [Vector, Vector] => [[Math.cos(theta), Math.sin(theta)], [-Math.sin(theta), Math.cos(theta)]]
type HEX = number;


type HTMLCanvasElement = Canvas;
type OffscreenCanvas = Canvas;
type ImageBitmap = Image;
type HTMLImageElement = Image;
type ProcessedTexture = Canvas;
const OffscreenCanvas = Canvas;
type OffscreenCanvasRenderingContext2D = CanvasRenderingContext2D;
const __IS_BROWSER = false;
const createImageBitmap = async <T>(img: T) => img;

const HOLD_LAYER = 3;
const DRAG_LAYER = 4;
const TAP_LAYER = 5;
const FLICK_LAYER = 6;
const HIT_EFFECT_LAYER = 7;
const NOTE_TYPE_LAYER_MAP = [null, TAP_LAYER, HOLD_LAYER, FLICK_LAYER, DRAG_LAYER]
/**
 * GPU 模式：图层下标直接当 z 用。
 *
 * ```
 * 0        底图（模糊背景 + 压暗）
 * 1        背景视频
 * [2, 3)   判定线（没有 zIndex 的线按 zOrder 排序后等间距分槽）
 * 3~6      hold / drag / tap / flick 音符层
 * 7        打击特效
 * 8~15     PhiZone 规定的谱面 UI 层，见下表
 * 16       只放帧率和时间的覆盖层 —— 它永远不进特效区间
 * 17       贴图边框 / 线号 / 曲线（调试）
 * ```
 *
 * UI 沿用 PhiZone 的编号：
 *
 * ```
 * 8  暂停按钮           9  Combo 计数器       10 Combo 下的文字   11 分数
 * 12 标准差与准确率（本项目没有，跳过）
 * 13 进度条             14 曲目标题           15 等级名称与难度
 * ```
 *
 * UI 元素**共用一个图层画布**，靠 `setDrawZ` 各给一个 z；没有 GPU 上下文时 z 没有
 * 意义，它们本来就全落在图层 8 上 —— 多开 2D 画布只会多一遍合成，不划算。
 *
 * 判定线不能和底图共用 0：谱师写 `zIndex: 2` 时希望它压在背景和视频之上，
 * 而背景视频是 1。所以底图/视频各占一个整数，线挤在 [2, 3) 里。
 */
const GPU_Z_BASE = 0;
/** 底图 */
const GPU_Z_BACKGROUND = 0;
/** 背景视频 */
const GPU_Z_VIDEO = 1;
/**
 * 背景视频层「之上」的起点（不含视频层本身）
 *
 * 噪域 GPU pass 拿到的场景纹理只包含 z 落在 [这个值, GPU_Z_MAX_VALUE) 的实例。
 */
const GPU_Z_ABOVE_VIDEO = GPU_Z_VIDEO + 1e-6;
/** 噪域 disabled 底色：在判定线之前 */
const GPU_Z_NOISE_DISABLED = 1.5;
/** 判定线 z 区间的下界（含） */
const GPU_Z_LINE_BASE = 2;
/** 判定线 z 区间的上界（不含） */
const GPU_Z_LINE_TOP = 3;
/** 谱面 UI 的基础图层：暂停按钮，同时也是 2D 模式下所有 UI 的落点 */
const CHART_UI_LAYER = 8;
/** 非 global 特效的上界：含 UI 层开始的部分不受影响 */
const GPU_Z_UI = CHART_UI_LAYER;
/* ---- PhiZone 的 8~15 层 ---- */
/** 8 暂停按钮 */
const GPU_Z_UI_PAUSE = 8;
/** 9 Combo 计数器 */
const GPU_Z_UI_COMBO = 9;
/** 10 Combo 计数器下方的文字 */
const GPU_Z_UI_COMBO_TEXT = 10;
/** 11 分数 */
const GPU_Z_UI_SCORE = 11;
// 12 是 PhiZone 的标准差与准确率，本项目没有
/** 13 进度条 */
const GPU_Z_UI_BAR = 13;
/** 14 曲目标题 */
const GPU_Z_UI_TITLE = 14;
/** 15 等级名称与难度 */
const GPU_Z_UI_LEVEL = 15;
/** 噪域 ready / active：在谱面 HUD 之后、调试层之前 */
const GPU_Z_NOISE_TOP = 16;
/**
 * f64 能表示的最大有限值。
 *
 * 特效树的范围上界用它：谱师写的 `targetRange` 可能比所有整数层都大，上界卡在
 * 16 的话 `applyEffects` 会把这种区间当成非法、直接扔掉。HUD 正好压在这个值上，
 * 而区间不含右端，所以 HUD 依然落在特效范围之外。
 */
const GPU_Z_MAX_VALUE = Number.MAX_VALUE;
/**
 * 用户 `zIndex` 能到达的最高值：比 f64 上界低一档
 *
 * 这个量级上 f64 的 ulp 是 `2^971`。留这一档是为了让 HUD 严格在用户内容之上 ——
 * 等 z 时谁在上取决于提交顺序（覆盖层比 UI 图层先建），不保险。
 */
const GPU_Z_TOP_VALUE = GPU_Z_MAX_VALUE - 2 ** 971;
/**
 * HUD（帧率 / 时间）的 z：直接压 f64 上界
 *
 * 谱面里的 `zIndex` 是用户写的，见过有人填 1e9、1e30 这种量级；只要 HUD 在
 * 一个普通整数上，就会被人压住，而 HUD 应该是"永远最上层"。
 */
const GPU_Z_HUD = GPU_Z_MAX_VALUE;
/** 17 贴图边框 / 线号 / 曲线（调试） */
const GPU_Z_DEBUG = 17;
const GPU_Z_MAX = 18;
/** 贴图边框所在的图层（调试），同时也是它的 z */
const TEXTURE_BOUNDS_LAYER = GPU_Z_DEBUG;
const NO_LAYER_INDICES = [HOLD_LAYER, DRAG_LAYER, TAP_LAYER, FLICK_LAYER, HIT_EFFECT_LAYER, TEXTURE_BOUNDS_LAYER, CHART_UI_LAYER];



/** kipphi 的操作列表（`Op.OperationList`），编辑器的资源变更就是从它发出来的 */
type OperationList = Op.OperationList;

/** 渲染后端优先级 */
export type RendererPreference = "auto" | "webgpu" | "webgl1" | "canvas2d";

/**
 * 调试覆盖层要画哪几块，按位组合，赋给 {@linkcode Player.showStats}
 *
 * ```ts
 * player.showStats = StatsOverlay.Time;                              // 只要正下方的时码
 * player.showStats = StatsOverlay.Time | StatsOverlay.Details;       // 再加一行纹理/后端
 * player.showStats = StatsOverlay.None;                              // 关掉
 * ```
 */
export const StatsOverlay = {
    /** 什么都不画 */
    None: 0,
    /** 正下方：时间 + 拍数 */
    Time: 1,
    /** 左上第一行：帧率，以及平均 / 最大帧时间 */
    Timing: 2,
    /** 右上：纹理数 / 绘制调用 / 着色器趟数 / 后端名 */
    Details: 4,
    /** 全开（默认） */
    All: 7,
} as const;

/**
 * 建播放器时的选项
 *
 * 这里**只放「副作用大、而且整个生命周期都不会变」的东西**：选哪个渲染后端、
 * 要不要每帧等视频解码之类。它们会落到 `Player` 上并被标成 `readonly` ——
 * 想换就得重建播放器。
 *
 * 反过来，那种改一下只是「下次渲染时多画一行 / 少画一行」的开关
 * （比如 {@linkcode Player.showStats}）**不该进来**，直接当普通属性赋值就好。
 */
export interface PlayerOptions {
    /**
     * 渲染后端优先级：
     * - `auto`（默认）：WebGPU → WebGL 1 → Canvas 2D
     * - `webgpu`：明确想要 WebGPU（拿不到时同样会往后退）
     * - `webgl1`：优先 WebGL 1，不行再退 Canvas 2D
     * - `canvas2d`：只用 Canvas 2D
     */
    renderer?: RendererPreference;
    /** 复用外部创建好的 GPUDevice（仅 WebGPU 有效） */
    device?: unknown;
    /**
     * 播放时是否**严格等背景视频解码**，默认 `false`
     *
     * 开了之后播放循环每帧先 `await prepareVideo()` 再画。代价很直接：
     * 拖进度条、暂停后逐帧看的时候，位置一直在变，解码永远追不上，于是每帧都要
     * 等满预算 —— 手感会明显变迟钝（实测拖条从跟手变成一卡一卡）。
     *
     * 所以默认关掉：实时预播放只要「尽快画出来」就够了，视频落后半帧没人看得出来。
     * 需要每帧都对得上（录制、导出）就走 {@linkcode Player.prepareVideo} 手动等，
     * 录制端本来就是这么干的。
     */
    strictVideoSync?: boolean;
    /**
     * Canvas 2D 噪域渲染风格，默认 `"noise"`（GPU 上下文改用 noiseShader.ts 的片元着色器，不受此项影响）
     *
     * - `"noise"`：用噪点位移把遮罩边缘打散成不规则锯齿，并叠加描边与外发光
     * - `"flat"`：旧的平整纯色矩形，保留作为兼容 / 低开销回退
     */
    noiseAreaStyle?: NoiseAreaRenderStyle;
}


// 资源适配器：Node 端没有 GPU，不需要着色器
export interface ResourceAdapter {
    // 取一张贴图（名字与 chart.scanAllTextures() 里的一致）
    texture?(name: string): Promise<ImageBitmap | null>;
    // 取一段视频（名字与 chart.scanAllVideos() 里的一致）
    video?(name: string): Promise<VideoFrameSource | null>;
}

/**
 * 监听 `OperationList`，把编辑过程中新引用到的资源同步给播放器。
 *
 * 直接按住「会引入资源的操作类」：`onOperation` 会穿透复合操作、`UnionOperation`
 * 和 `LazyOperation`，被 `rewrite` 合并掉的变更也会按 `do` 通知一次。
 * 撤销时不需要做任何事——已经加载的资源不卸载。
 */
class ResourceSyncWatcher {
    private readonly hooks: { klass: Op.OperationClass; listener: Op.OperationListener<Op.OperationClass> }[] = [];

    constructor(
        private readonly player: Player,
        private readonly operations: OperationList,
    ) { }

    attach() {
        // 判定线换纹理
        this.hook(Op.JudgeLinePropChangeOperation, (operation, direction) => {
            if (direction === "do" && operation.field === "texture") {
                void this.player.loadTexture(operation.value as string);
            }
        });



        // 视频是列表（BgVideo）：新增一条或改路径时把媒体装载起来
        this.hook(Op.BgVideoAddOperation, (operation, direction) => {
            if (direction === "do") {
                void this.player.loadVideo(operation.init.path);
            }
        });
        this.hook(Op.BgVideoPathChangeOperation, (operation, direction) => {
            if (direction === "do") {
                void this.player.loadVideo(operation.path);
            }
        });
    }

    detach() {
        for (const { klass, listener } of this.hooks) this.operations.offOperation(klass, listener);
        this.hooks.length = 0;
    }

    private hook<C extends Op.OperationClass>(klass: C, listener: Op.OperationListener<C>) {
        this.operations.onOperation(klass, listener);
        this.hooks.push({ klass, listener: listener as Op.OperationListener<Op.OperationClass> });
    }
}

/** 结算动画用的缓动（easeOutCubic） */
function easeOutCubic(t: number): number {
    const inv = 1 - Math.min(Math.max(t, 0), 1);

    return 1 - inv * inv * inv;
}

/** Canvas 2D 噪域配色：不活跃用浅红，ready 白色闪烁（不再是黄色） */
const NOISE_DISABLED_COLOR: [number, number, number] = [255, 153, 153];
const NOISE_DISABLED_ALPHA = 0.55;
const NOISE_READY_COLOR: [number, number, number] = [255, 255, 255];
/** ready 闪烁角速度（rad/s），与官方 ready 脉冲的 37.9 同量级 */
const NOISE_READY_BLINK_SPEED = 37.9;

function noiseReadyAlpha(seconds: number): number {
    return 0.15 + 0.65 * (0.5 + 0.5 * Math.sin(seconds * NOISE_READY_BLINK_SPEED));
}

export class Player extends EventTarget {
    canvas: HTMLCanvasElement;
    context: PlayContext2D;
    /**
     * 谱面自己的 UI 层（combo、进度条、曲名、线号、曲线）。
     * 它属于谱面的一部分，会被非 global 的特效处理到。
     */
    chartUIContext: PlayContext2D;
    /** 噪域 disabled 底色层（仅 GPU；Canvas2D 直接按渲染顺序画到主上下文） */
    private noiseDisabledContext: PlayContext2D | null = null;
    /** 噪域 ready / active 层（仅 GPU） */
    private noiseTopContext: PlayContext2D | null = null;
    /**
     * 覆盖层，**只放帧率和时间**。
     * GPU 模式下 z 高于所有谱面图层，因此永远不会被特效区间覆盖。
     */
    overlayContext: PlayContext2D;
    /**
     * GPU 上下文（仅浏览器）。
     * 为 null 时退回 Canvas 2D —— Node 端恒为 null。
     */
    readonly gpu: GPUContext2D | null = null;
    /** 浏览器端是否尝试走 GPU 后端，失败会自动退回 Canvas 2D */
    static gpuEnabled = true;
    /** 打开后在控制台输出每帧的 记录/提交 耗时，用来找卡顿 */
    static debugTiming = false;
    tinter: Tinter = new Tinter('line');
    chart: Chart;

    audioProcessor: AudioProcessor;

    playing: boolean;




    background: ImageBitmap;
    blurredBackground: ProcessedTexture;
    noteSize: number;
    noteHeight: number;
    hitEffectSize: number;
    // soundQueue: SoundEntity[];
    lastBeats: number;
    lastRenderingBeats: number;



    currentCombo: number = 0;
    lastUncountedNNN: NNNOrTail | null = null;
    lastUncountedTailNNN: NNNOrTail | null = null;
    lastCountedBeats: number = 0;
    /** 上一次算 combo 时的拍数：比它小 = 时间倒回去了，游标要整体重置 */
    lastComboBeats: number = Number.NaN;

    showsInfo = true;
    showsLineID = false;
    showsRenderingBaseline = false;
    showsLineCurve = false;
    /**
     * 右下角显示每个**活跃背景视频**的真实帧率（默认关）。
     *
     * 统计的是「这一秒里实际画出了多少个不同时间戳的 VideoFrame」，不是
     * `requestAnimationFrame` 的次数 —— 解码器复用同一帧时不会虚高。
     *
     * ```ts
     * player.showsVideoStats = true;
     * ```
     */
    showsVideoStats = false;
    curveFPS = 15;
    curveMinDuration = 4;
    /** In Seconds */
    baseOffset = -0.017;
    /**
     * 为渲染部分采用不同的偏移值（比如蓝牙耳机延迟高，容易音画不同步）
     */
    renderingOffset = 0;
    /**
     * 若设为真，则打击特效产生后会留在原地，而不是跟着判定线移动。
     * 
     * 这是本家标准行为，但是如果追求性能，可以设为false。
     * 
     * 在浏览器端，这个值默认就是false。
     */
    hitEffectNoFollows = !__IS_BROWSER;

    /**
     * 播放循环里是否严格等背景视频解码，见 {@linkcode PlayerOptions.strictVideoSync}
     *
     * 默认关：开着的话拖进度条会明显变迟钝。它是从 options 来的，整个生命周期固定，
     * 所以 `readonly` —— 要改就重建播放器。
     */
    readonly strictVideoSync: boolean = false;

    /**
     * 噪域渲染风格，见 {@linkcode PlayerOptions.noiseAreaStyle}
     *
     * Canvas 2D 默认 `"noise"`（噪点锯齿边缘）；`"flat"` 回退到平整纯色矩形。
     */
    readonly noiseAreaStyle: NoiseAreaRenderStyle = "noise";

    /**
     * 调试覆盖层画哪几块，默认**全开**（{@linkcode StatsOverlay.All}）
     *
     * `Player` 是 **editor-first** 的：面向的是谱师，随时看得见帧率、帧时间和时间码
     * 是日常需要，所以默认就摆出来；用不上的人自己关（`player.showStats = 0`）。
     *
     * 它只是渲染时几个按位判断，几乎零开销、随时能改，所以**不进 options**
     * （见 {@linkcode PlayerOptions} 里那条约定），直接赋值：
     *
     * ```ts
     * player.showStats = StatsOverlay.Time | StatsOverlay.Timing;
     * ```
     *
     * 用屏幕坐标画（不跟着谱面变换）。注意它是画进画面里的，正常播放无所谓，
     * 录制导出想要干净画面就关掉（{@linkcode recordPlayer} 会自己关）。
     */
    showStats: number = StatsOverlay.All;

    /**
     * 曲终结算画面，**默认关**
     *
     * 开着时：曲子放完 → 谱面 UI（`chart.*Attach` 那 7 个）与调试覆盖层从上下边缘飞出，
     * 曲绘裁成 3:2 圆角矩形从左移入，判定统计 / Max Combo / 分数从右移入。
     */
    showsResult = false;

    /** UI 控件收回用时（秒） */
    static readonly RESULT_UI_EXIT_SECONDS = 0.5;

    /** 结算界面进入用时（秒）：UI 收完之后才开始 */
    static readonly RESULT_ENTER_SECONDS = 1.2;

    /** 进入结算态之后经过的真实时间（秒） */
    resultElapsed = 0;

    /** 已经进入结算态 */
    resultStarted = false;

    /** 上一帧的真实时间，用来推进 `resultElapsed` */
    private resultLastRealTime = 0;

    /* -------------------- 真实帧率诊断 -------------------- */
    /** 上一次采样到的 `time` 值：它每变一次，音符才挪一下 */
    private statsLastTime = Number.NaN;
    /** 本统计窗口内 `time` 变了几次 —— 也就是「画面实际更新了几次」 */
    private statsTimeChanges = 0;
    /** 本窗口内相邻帧的间隔总和（毫秒） */
    private statsIntervalSum = 0;
    /** 上一帧的真实时间，用来算帧间隔 */
    private statsLastFrameRealTime = 0;

    /** UI 控件收回进度 0→1 */
    get resultUiExit(): number {
        return easeOutCubic(Math.min(this.resultElapsed / Player.RESULT_UI_EXIT_SECONDS, 1));
    }

    /** 结算面板进入进度 0→1（等 UI 收完才开始计时） */
    get resultEnter(): number {
        const after = Math.max(this.resultElapsed - Player.RESULT_UI_EXIT_SECONDS, 0);

        return easeOutCubic(Math.min(after / Player.RESULT_ENTER_SECONDS, 1));
    }

    heightRatio: number;

    
    textureMapping: Map<string, ImageBitmap> = new Map();
    videoMapping: Map<string, VideoFrameSource> = new Map();

    /** 本帧正在播的背景视频路径（`drawStats` 用） */
    private activeVideos: string[] = [];
    /**
     * 每个背景视频最近 1 秒**实际画出**的帧时间戳。
     *
     * 只记时间戳，不持有 `VideoFrame` —— 否则会把解码器的输出纹理池占住。
     */
    private readonly videoFrameLog = new Map<
        string,
        { timestamp: number; at: number }[]
    >();

    /* ---------------------------- 资源加载 ---------------------------- */

    /** 资源适配器，由 {@linkcode use} 设置 */
    private adapter: ResourceAdapter | null = null;
    /** 编辑操作监听，由 {@linkcode watch} 设置 */
    private resourceWatcher: ResourceSyncWatcher | null = null;
    private syncingResources = false;
    private syncPending = false;
    /** 已经提醒过的资源问题，同一个 key 只提一次 */
    private readonly warnedResources = new Set<string>();

    rootMatrix: Matrix33;
    baseMatrix: Matrix33;
    ratio: number;

    // 不使用无法寻路SVG滤镜的OffscreenCanvas
    // GPU 模式下第一项为 null（不需要中间画布），第二项是 LayerContext2D
    layers: [HTMLCanvasElement | null, PlayContext2D][] = new Array(GPU_Z_MAX);

    /* ---------------------------- 噪域遮罩缓存 ---------------------------- */
    private noiseDisabledMask: MaskCanvas | null = null;
    private noiseReadyMask: MaskCanvas | null = null;
    private noiseActiveMask: MaskCanvas | null = null;
    /** active 组的逻辑遮罩画布（可复用；noiseActiveMask 为空表示当前没有 active） */
    private noiseActiveMaskCanvas: MaskCanvas | null = null;
    private noiseDisabledStyledCanvas: MaskCanvas | null = null;
    private noiseReadyStyledCanvas: MaskCanvas | null = null;
    private noiseActiveStyledCanvas: MaskCanvas | null = null;
    /** 本帧实际要画的样式遮罩（组为空时为 null） */
    private noiseDisabledStyled: MaskCanvas | null = null;
    private noiseReadyStyled: MaskCanvas | null = null;
    private noiseActiveStyled: MaskCanvas | null = null;
    private noiseMaskHeight = 0;
    /** GPU 路径：三个状态打包成一张 RGBA 遮罩纹理的源画布 */
    private noiseMaskPackCanvas: MaskCanvas | null = null;
    /** 本帧 GPU 噪域 pass 是否有遮罩可画 */
    private noiseGpuMaskActive = false;
    

    public height: number;

    /**
     * 直接用构造函数只会得到 Canvas 2D —— 浏览器端的 GPU 后端需要 await 初始化，
     * 而构造函数不能是异步的。请改用 `await Player.create(...)`。
     *
     * 这个构造函数保留下来是给 Node 渲染端（skia-canvas）和「我就是想用 2D」的场景用的。
     */
    constructor(
        canvas: HTMLCanvasElement,
        audioProcessor: AudioProcessor,

        background: ImageBitmap,
        public respack: Respack,
        options: PlayerOptions & { gpu?: GPUContext2D } = {},
    ) {
        super();
        this.canvas = canvas
        this.audioProcessor = audioProcessor;


        this.noiseAreaStyle = options.noiseAreaStyle ?? "noise";

        if (this.gpu) {
            // 图层直接就是 GPU 图层，按 z 排序，不再需要中间画布
            this.context = this.gpu.createLayer(GPU_Z_BASE);
            // HUD 直接压在 f32 上界：用户传多大的 zIndex 都翻不上去
            this.overlayContext = this.gpu.createLayer(GPU_Z_HUD);
            for (const index of NO_LAYER_INDICES) {
                this.layers[index] = [null, this.gpu.createLayer(index)];
            }
            this.chartUIContext = this.layers[CHART_UI_LAYER]![1];

            this.noiseDisabledContext = this.gpu.createLayer(GPU_Z_NOISE_DISABLED);
            this.noiseTopContext = this.gpu.createLayer(GPU_Z_NOISE_TOP);
        } else {
            this.context = canvas.getContext("2d");
            this.overlayContext = this.context;
            const newLayer = () => {
                const cvs = document.createElement("canvas");
                cvs.width = canvas.width;
                cvs.height = canvas.height;
                return [cvs, cvs.getContext("2d")] as [HTMLCanvasElement, CanvasRenderingContext2D];
            }
            for (const index of NO_LAYER_INDICES) {
                this.layers[index] = newLayer();
            }
            this.chartUIContext = this.layers[CHART_UI_LAYER]![1];
        }
        this.background = background;

        this.blurringRadius = 50;

        this.useNewAspect();

        this.playing = false;
        this.noteSize = NOTE_WIDTH;
        this.noteHeight = NOTE_HEIGHT;
        this.hitEffectSize = this.noteSize * 1.3;

    }



    /**
     * 创建播放器的唯一推荐入口。
     *
     * 浏览器端按 `options.renderer` 选后端（默认 `auto`：WebGPU → WebGL 1 → Canvas 2D），
     * 失败会自动往后退，不会抛错；Node 端固定 Canvas 2D。
     *
     * ```ts
     * const player = await Player.create(canvas, audioProcessor, audio, background, respack, {
     *     renderer: "webgl1",
     * });
     * ```
     */
    static async create(
        canvas: HTMLCanvasElement,
        audioProcessor: AudioProcessor,

        background: ImageBitmap,
        respack: Respack,
        options: PlayerOptions = {},
    ): Promise<Player> {


        return new Player(canvas, audioProcessor, background, respack, { ...options, gpu: null });
    }

    useNewAspect() {
        const canvas = this.canvas;
        const height = this.height = canvas.height / canvas.width * STANDARD_WIDTH;
        this.heightRatio = height === STANDARD_HEIGHT ? 1 : height / STANDARD_HEIGHT;
        const ratio = this.ratio = canvas.width / STANDARD_WIDTH
        this.rootMatrix = this.baseMatrix = identity.scale(ratio, ratio);
        this.cameraRatio = this._cameraRatio; // 原地磕哒
        if (this.gpu) this.gpu.resize(canvas.width, canvas.height);
        for (const layer of this.layers) {
            if (!layer || !layer[0]) continue;
            layer[0].height = canvas.height;
            layer[0].width = canvas.width;
        }
    }
    override addEventListener(type: "drawn" | "play" | "pause", listener: (e: Event) => void, options?: EventListenerOptions): void {
        super.addEventListener(type, listener, options);
    }
    /** 当前渲染后端的展示名（Node 端恒为 Canvas 2D） */
    get rendererName(): string {
        if (!this.gpu) return "Canvas 2D";
        return this.gpu.kind === "webgpu" ? "WebGPU" : "WebGL 1";
    }

    audioCurrentTime: number = 0;
    playbackRate: number = 1;
    /**
     * 时间源平滑：把低频的 `audio.currentTime` 插值成每帧都更新的连续时间
     *
     * 手机上 `currentTime` 常常只有 24Hz —— rAF 跑 60/120，但音符的时间戳每 40ms
     * 才跳一次，看起来就是「帧率很高但画面一顿一顿」。这里以音频时钟为锚点，
     * 用 `performance.now()` 补齐两次更新之间的部分；音频一跳就重新对齐，
     * 顺带处理 seek / 暂停 / 变速。
     *
     * 关掉就是原来的行为（严格跟随 `currentTime`）。
     */
    smoothTime = true;

    /** 上一次锚定的音频时钟值 */
    private clockAudio = Number.NaN;
    /** 锚定时对应的真实时间 */
    private clockReal = 0;
    /** 平滑之后的时间（秒，还没扣 chart.offset / 加 baseOffset） */
    private clockValue = Number.NaN;
    /** 刚调过 play()，音频时钟还没真正开始走（起播有延迟） */
    private clockPending = false;

    /**
     * 每帧开头调一次，把音频时钟插值成连续时间
     *
     * 只在「播放中 + 音频时钟这一帧没变」时外推，其它情况一律以音频为准，
     * 所以不会累积漂移。
     */
    private updateClock(): void {
        const audio = this.audio?.currentTime ?? 0;
        const now = performance.now();
        const rate = this.audio?.playbackRate || 1;

        if (!this.smoothTime || this.offlineTime !== null || !this.playing) {
            this.clockAudio = audio;
            this.clockReal = now;
            this.clockValue = audio;
            this.clockPending = false;

            return;
        }

        /*
         * 起播时 audio.play() 到 currentTime 真正开始走之间有延迟。
         *
         * 这段时间如果照常外推，会把整段起播延迟当成「音频没更新」直接顶到
         * 60ms 上限；等音频一动又弹回真实位置 —— 表现就是每次点播放，
         * 编辑器时间轴先跳一下再弹回去。等音频时钟第一次变化后再开始平滑。
         */
        if (this.clockPending) {
            if (audio === this.clockAudio) {
                this.clockReal = now;
                this.clockValue = audio;

                return;
            }

            this.clockPending = false;
        }

        const elapsed = Math.max(0, (now - this.clockReal) / 1000) * rate;
        // 最多领先音频时钟 60ms（按真实时间算，乘倍速换算成音频时间）
        const predicted = Math.min(this.clockValue + elapsed, audio + 0.06 * rate);

        if (audio === this.clockAudio) {
            this.clockValue = predicted;
            this.clockReal = now;

            return;
        }

        /*
         * 音频时钟更新了（手机常见 24Hz，每次新值可能带几毫秒的观测/量化误差）。
         *
         * 之前直接 `clockValue = audio` 吸附，结果每来一次新值就把时间轴拽一下，
         * 播放时整条时间轴一直在小幅抖动。现在只消化一部分误差，让剩下几毫秒
         * 在接下来几帧里平滑收敛；只有偏差很大（seek 等跳变）才直接对齐。
         */
        const error = audio - predicted;

        if (Math.abs(error) > 0.15) {
            this.clockAudio = audio;
            this.clockReal = now;
            this.clockValue = audio;

            return;
        }

        // 播放中时钟只前进不后退，避免修正量把画面往回拽
        this.clockValue = Math.max(this.clockValue, predicted + error * 0.25);
        this.clockReal = now;
        this.clockAudio = audio;
    }

    get time(): number {

        return this.audioCurrentTime - this.chart.offset / 1000 + this.baseOffset;
    }
    get beats(): number {
        return this.chart.timeCalculator.secondsToBeats(this.time)
    }
    set renderingBeats(value: number) {
        const renderingTime = this.chart.timeCalculator.toSeconds(value);
        const time = renderingTime - this.renderingOffset * this.audio.playbackRate;
        this.audio.currentTime = time + this.chart.offset / 1000 - this.baseOffset;
    }
    get renderingBeats(): number {

        return this.chart.timeCalculator.secondsToBeats(this.time + this.renderingOffset * this.playbackRate)
    }
    get renderingTime(): number {

        return this.time + this.renderingOffset * this.playbackRate;
    }
    _blurringRadius: number = 50;

    get blurringRadius() {
        return this._blurringRadius;
    }

    set blurringRadius(radius: number) {
        this._blurringRadius = radius;
        const { canvas, background } = this;
        const bgCanvas = new OffscreenCanvas(canvas.width, canvas.height);
        const bgContext = bgCanvas.getContext("2d");
        bgContext.filter = `blur(${radius}px)`
        bgContext.drawImage(background, 0, 0, canvas.width, canvas.height);
        this.blurredBackground = bgCanvas;
        createImageBitmap(bgCanvas).then(img => {
            this.blurredBackground = img;
        })
    }
    _cameraRatio = 1;
    set cameraRatio(ratio: number) { 
        this._cameraRatio = ratio;
        const hw = STANDARD_WIDTH / 2;
        const hh = this.height / 2;
        this.baseMatrix = identity.scale(this.ratio, this.ratio)
            .translate(hw * (1 - ratio), hh * (1 - ratio))
            .scale(ratio, ratio)
    }
    get cameraRatio() { return this._cameraRatio; }

    /**
     * 计算当前combo。
     * 
     * 这是少有的一个非无状态的方法。
     * @param renderingBeats 
     */

    computeCombo(renderingBeats: number) {
        const {chart} = this;
        const beats = renderingBeats;
        let lastUncountedNNN = this.lastUncountedNNN || chart.nnnList.head.next;
        let lastUncountedTailNNN = this.lastUncountedTailNNN || chart.nnnList.head.next
        let lastCountedBeats = this.lastCountedBeats || 0;
        let combo = this.currentCombo;
        // 时间倒回去了（拖进度条 / 重播）：游标已经跑到新位置后面，
        // 不重置就会把"已经数过的"再叠加一遍 —— combo 和分数都会虚高
        const rewound = Number.isFinite(this.lastComboBeats) && beats < this.lastComboBeats - 1e-6;
        if (!this.playing || this.time <= 1 || rewound) {
            combo = 0;
            lastUncountedNNN = chart.nnnList.head.next;
            lastUncountedTailNNN = chart.nnnList.head.next;
            lastCountedBeats = 0;
        }
        this.lastComboBeats = beats;
        const countUntil = chart.nnnList.getNodeAt(beats);
        if (!TC.lt(countUntil.startTime, lastUncountedNNN.startTime)) {
            for (let node: NNNOrTail = lastUncountedNNN; node.type !== NodeType.TAIL && node !== countUntil; node = node.next) {
                const nns = node.noteNodes;
                const nnsLength = nns.length;
                for (let i = 0; i < nnsLength; i++) {
                    const nn = nns[i];
                    combo += nn.notes.reduce((num: number, note: Note) => num + (note.isFake ? 0 : 1), 0);
                }
            }
            this.lastUncountedNNN = countUntil;
        }
        const countHoldTailUntil = chart.nnnList.getNodeAt(beats);
        if (!TC.lt(countHoldTailUntil.startTime, lastUncountedNNN.startTime)) {
            let uncounted = null;
            for (let node: NNNOrTail = lastUncountedTailNNN; node.type !== NodeType.TAIL && node !== countHoldTailUntil; node = node.next) {
                const hns = node.holdNodes;
                const len = hns.length;
                for (let i = 0; i < len; i++) {
                    const hn = hns[i];
                    const notes = hn.notes;
                    const l = notes.length;
                    let j = 0;
                    for (; j < l; j++) {
                        const note = notes[j];
                        if (TC.toBeats(note.endTime) > beats) {
                            if (!uncounted) {
                                uncounted = node;
                            }
                        } else {
                            break;
                        }
                    }
                    for (; j < l; j++) {
                        const note = notes[j];
                        if (note.isFake || TC.toBeats(note.endTime) < lastCountedBeats) {
                            continue;
                        }
                        combo++;
                    }
                }
            }
            this.lastUncountedTailNNN = uncounted || countHoldTailUntil;
            this.lastCountedBeats = beats;
        }
        this.currentCombo = combo;
    }
    private map: Map<string, JudgeLine[]>; 
    /**
     * 当前这一刻在放哪个背景视频
     *
     * @returns 视频源，以及它在**视频自己**时间轴上的位置（秒）
     */
    private videosAt(
        renderingBeats: number,
        renderingTime: number
    ): { source: VideoFrameSource; time: number }[] {
        const chart = this.chart;

        if (!chart) return null;

        const found: { source: VideoFrameSource; time: number }[] = [];
        for (const video of chart.videos) {
            if (renderingBeats < video.startBeats) continue;
            const name = video.path.trim();
            if (!name) continue;
            const source = this.videoMapping.get(name);
            if (!source) continue;
            const local = renderingTime - chart.timeCalculator.toSeconds(video.startBeats);
            // 结束时刻由媒体自身时长决定
            if (source.duration > 0 && local >= source.duration) continue;
            found.push({ source, time: local });
        }
        return found;
    }

    /**
     * 记录一帧**实际画出来**的视频帧。
     *
     * 同一个 `timestamp` 连续出现说明解码器还没吐新帧、渲染复用了旧帧，
     * 这时不计入帧率 —— 否则 rAF 60Hz 会把 30fps 的源显示成 60fps。
     */
    private trackVideoFrame(name: string, frame: { timestamp: number }): void {
        const now = performance.now();
        let log = this.videoFrameLog.get(name);

        if (!log) {
            log = [];
            this.videoFrameLog.set(name, log);
        }

        const last = log[log.length - 1];

        if (!last || last.timestamp !== frame.timestamp) {
            log.push({ timestamp: frame.timestamp, at: now });
        }

        this.pruneVideoFrames(log, now);
    }

    /** 最近 1 秒画出的不同视频帧数 ≈ 该视频的真实帧率 */
    private videoFps(name: string): number {
        const log = this.videoFrameLog.get(name);

        if (!log) return 0;

        const now = performance.now();

        this.pruneVideoFrames(log, now);

        return log.length;
    }

    private pruneVideoFrames(
        log: { timestamp: number; at: number }[],
        now: number,
    ): void {
        while (log.length > 0 && now - log[0]!.at > 1000) log.shift();
    }

    /**
     * 等背景视频把 `time` 那一帧解出来
     *
     * 解码是异步的，而 {@linkcode render} 是同步的：不等的话那一帧只能拿到
     * 「已经解出来的帧」，常常就是第一帧 —— 背景视频看着像卡住了。
     *
     * - 播放循环在 `strictVideoSync` 下每帧都会调
     * - 录制端每帧手动调（`await player.prepareVideo()`）
     * - 没有背景视频、或者已经解好时立刻返回，几乎不花钱
     *
     * @param time 谱面时间轴上的秒数，缺省当前渲染时刻
     */
    async prepareVideo(time: number = this.renderingTime): Promise<void> {
        const chart = this.chart;

        if (!chart) return;

        const found = this.videosAt(chart.timeCalculator.secondsToBeats(time), time);

        // 可能有多个视频同时在播，全都等一遍
        await Promise.all(found.map(item => item.source.prepare(item.time)));
    }



    /**
     * 曲终结算画面
     *
     * 曲绘裁成 3:2 的圆角矩形（高 70% 画布）从左侧移入；
     * 判定统计 / Max Combo / 分数从右侧移入，压在同一个圆角矩形里（半透明）。
     */
    private renderResult(): void {
        if (!this.resultStarted) return;

        const hud = this.overlayContext;
        const canvas = this.canvas;
        const w = canvas.width;
        const h = canvas.height;
        const t = this.resultEnter;




        // 准确度：分数里扣掉连击分（10_0000 * combo/物量），剩下的占 90_0000 的百分比
        const resultAccuracy = resultTotal > 0
            ? ((resultPerfect + 0.5 * resultGood) / resultTotal) * 100
            : 0;

        // 曲绘：3:2、高 55% 画布、偏左；圆角矩形
        const marginX = w * 0.06;
        const gap = w * 0.03;
        let artW = h * 0.55 * 1.5;
        // 右侧面板至少留 30% 宽度；画布太窄时按宽度收缩（比例仍保持 3:2）
        const maxArtW = w - marginX * 2 - gap - w * 0.3;

        if (artW > maxArtW) artW = Math.max(maxArtW, w * 0.2);

        const artH = artW / 1.5;
        const targetX = marginX;
        const artX = -artW + (targetX + artW) * t;
        const artY = (h - artH) / 2;
        const cornerRadius = Math.min(artW, artH) * 0.06;

        hud.save();
        hud.setTransform(identity);
        hud.globalAlpha = 1;

        // 画面变模糊：把模糊背景整屏再铺一层压掉清晰的谱面，再蒙一层深色
        // （跟着 UI 收回一起加深）
        hud.globalAlpha = 0.85 * this.resultUiExit;
        hud.drawImage(this.blurredBackground, 0, 0, w, h);
        hud.fillStyle = "#0006";
        hud.fillRect(0, 0, w, h);
        hud.globalAlpha = 1;

        // 源图按 3:2 居中裁切，圆角矩形贴过去
        if (this.background) {
            const source = this.background;
            const srcH = Math.min(source.height, source.width / 1.5);
            const srcW = srcH * 1.5;

            drawRoundedImage(
                hud,
                source,
                (source.width - srcW) / 2,
                (source.height - srcH) / 2,
                srcW,
                srcH,
                artX,
                artY,
                artW,
                artH,
                cornerRadius,
            );
        }

        // 曲绘下沿的向内阴影：保证压在上面的曲名 / 难度看得清
        // （离屏画布 + 线性渐变 + 圆角裁切，一次生成后缓存）
        {
            const shadow = getRoundedBottomShadow(artW, artH, cornerRadius);

            if (shadow) hud.drawImage(shadow, artX, artY, artW, artH);
        }

        // 曲名（左下）、难度（右下）
        hud.fillStyle = "#fff";
        hud.textBaseline = "bottom";
        hud.font = `${Math.round(h * 0.026)}px phigros`;

        const pad = artH * 0.05;

        hud.textAlign = "left";
        hud.fillText(this.chart?.name ?? "", artX + pad, artY + artH - pad);

        hud.textAlign = "right";
        hud.fillText(this.chart?.level ?? "", artX + artW - pad, artY + artH - pad);

        // 右侧面板：从右滑入，宽度由剩余空间决定
        const panelX0 = artX + artW + gap;
        const panelW = Math.max(w - marginX - panelX0, w * 0.18);
        const panelX = panelX0 + (w - panelX0) * (1 - t);

        // 面板也是圆角
        hud.fillStyle = "#0009";
        hud.beginPath();
        hud.roundRect(panelX, artY, panelW, artH, cornerRadius);
        hud.fill();

        // 分数：最上面、最大、补齐七位
        hud.fillStyle = "#fff";
        hud.textAlign = "center";
        hud.textBaseline = "top";
        hud.font = `${Math.round(h * 0.075)}px phigros`;
        hud.fillText(
            resultScore.toFixed(0).padStart(7, "0"),
            panelX + panelW / 2,
            artY + artH * 0.12,
        );

        // Max Combo：靠左，数字在上、标签在下；准确度靠右
        const comboY = artY + artH * 0.36;
        const comboX = panelX + panelW * 0.08;

        hud.textAlign = "left";
        hud.font = `${Math.round(h * 0.05)}px phigros`;
        hud.fillText(String(resultMaxCombo), comboX, comboY);

        hud.font = `${Math.round(h * 0.022)}px phigros`;
        hud.fillText("Max Combo", comboX, comboY + h * 0.055);

        hud.textAlign = "right";
        hud.font = `${Math.round(h * 0.03)}px phigros`;
        hud.fillText(
            `${resultAccuracy.toFixed(2)}%`,
            panelX + panelW - panelW * 0.08,
            comboY,
        );
        hud.textAlign = "center";

        // 三种判定：横向排列，数字在上、名字在下
        const judges: [string, number][] = [
            ["Perfect", resultPerfect],
            ["Good", resultGood],
            ["Miss", resultMiss],
        ];
        const cell = panelW / judges.length;
        const judgeY = artY + artH * 0.56;

        judges.forEach(([label, value], index) => {
            const cx = panelX + cell * (index + 0.5);

            hud.font = `${Math.round(h * 0.045)}px phigros`;
            hud.fillText(String(value), cx, judgeY);
            hud.font = `${Math.round(h * 0.022)}px phigros`;
            hud.fillText(label, cx, judgeY + h * 0.055);
        });



        hud.restore();
    }

    /** 噪域遮罩画布尺寸随画布比例变化，尺寸变了就重建 */
    private ensureNoiseCanvases(maskHeight: number): void {
        if (this.noiseMaskHeight === maskHeight && this.noiseDisabledMask) return;
        this.noiseMaskHeight = maskHeight;
        const create = () => createNoiseMaskCanvas(NOISE_MASK_WIDTH, maskHeight);
        this.noiseDisabledMask = create();
        this.noiseReadyMask = create();
        this.noiseActiveMaskCanvas = create();
        this.noiseDisabledStyledCanvas = create();
        this.noiseReadyStyledCanvas = create();
        this.noiseActiveStyledCanvas = create();
        this.noiseMaskPackCanvas = this.gpu ? create() : null;
    }

    /**
     * 求值当前拍数的噪域并按状态合成分组遮罩
     *
     * disabled / ready / active 三组各自按「普通并集 XOR 反转覆盖」求值；
     * 高状态覆盖会从低状态遮罩里挖掉，避免半透明材质叠在一起。
     * 遮罩分辨率是 1350 × 逻辑高度，和标准坐标一一对应，命中测试也直接用它。
     */
    private prepareNoiseAreas(beats: number, seconds: number): void {
        this.noiseDisabledStyled = null;
        this.noiseReadyStyled = null;
        this.noiseActiveStyled = null;
        this.noiseActiveMask = null;
        this.noiseGpuMaskActive = false;

        const areas = this.chart?.noiseAreas;
        if (!areas || areas.length === 0) return;

        const maskHeight = Math.max(1, Math.round(this.height));
        this.ensureNoiseCanvases(maskHeight);
        const mask = { width: NOISE_MASK_WIDTH, height: this.height };
        const composition = composeNoiseAreasAt(areas, beats, this.chart.noiseAreaOptions ?? {});
        const ignoreTriple = composition.options.ignoreTripleInversion === true;

        const active = buildNoiseGroupMask(
            composition.active.normal, composition.active.invert,
            beats, mask, ignoreTriple, this.noiseActiveMaskCanvas!,
        );
        const ready = buildNoiseGroupMask(
            composition.ready.normal, composition.ready.invert,
            beats, mask, ignoreTriple, this.noiseReadyMask!,
        );
        const disabled = buildNoiseGroupMask(
            composition.disabled.normal, composition.disabled.invert,
            beats, mask, ignoreTriple, this.noiseDisabledMask!,
        );

        if (active) {
            subtractNoiseMask(ready, active);
            subtractNoiseMask(disabled, active);
        }
        if (ready) subtractNoiseMask(disabled, ready);

        // GPU 路径：CPU 只负责把三个状态遮罩打包成一张纹理，配色和边缘效果
        // 全部交给 noiseShader.ts 里的片元着色器处理。
        if (this.gpu && this.gpu.getShader(NOISE_AREA_SHADER_NAME)) {
            this.noiseActiveMask = active;
            if (active || ready || disabled) {
                packNoiseMaskTexture(
                    disabled, ready, active, this.noiseMaskPackCanvas!,
                    NOISE_MASK_WIDTH, maskHeight,
                    this.gpu.kind === "webgl1",
                );
                this.noiseGpuMaskActive = true;
            }
            return;
        }

        const readyAlpha = noiseReadyAlpha(seconds);
        if (this.noiseAreaStyle === "flat") {
            if (disabled) {
                this.noiseDisabledStyled = styleNoiseMask(
                    disabled, this.noiseDisabledStyledCanvas!,
                    NOISE_MASK_WIDTH, maskHeight,
                    NOISE_DISABLED_COLOR, NOISE_DISABLED_ALPHA, seconds,
                );
            }
            if (ready) {
                this.noiseReadyStyled = styleNoiseMask(
                    ready, this.noiseReadyStyledCanvas!,
                    NOISE_MASK_WIDTH, maskHeight,
                    NOISE_READY_COLOR, readyAlpha, seconds,
                );
            }
            if (active) {
                this.noiseActiveStyled = styleNoiseMask(
                    active, this.noiseActiveStyledCanvas!,
                    NOISE_MASK_WIDTH, maskHeight, [255, 64, 84], 0.82, seconds,
                );
                this.noiseActiveMask = active;
            }
            return;
        }

        // 默认风格：disabled / ready 只有低分辨率块状边缘，active 再叠噪点位移与描边发光
        if (disabled) {
            this.noiseDisabledStyled = renderOfficialNoiseMask(
                disabled, this.noiseDisabledStyledCanvas!,
                NOISE_MASK_WIDTH, maskHeight,
                NOISE_DISABLED_COLOR, NOISE_DISABLED_ALPHA, seconds,
                { displace: false },
            );
        }
        if (ready) {
            this.noiseReadyStyled = renderOfficialNoiseMask(
                ready, this.noiseReadyStyledCanvas!,
                NOISE_MASK_WIDTH, maskHeight,
                NOISE_READY_COLOR, readyAlpha, seconds,
                { displace: false },
            );
        }
        if (active) {
            // 暗红填充 + 亮红描边 + 红色外发光（程序化配色，不读取任何皮肤资源）
            this.noiseActiveStyled = renderOfficialNoiseMask(
                active, this.noiseActiveStyledCanvas!,
                NOISE_MASK_WIDTH, maskHeight, [182, 60, 60], 0.667, seconds,
                {
                    edgeColor: [255, 84, 84],
                    edgeAlpha: 0.8,
                    glowColor: [255, 64, 64],
                    glowAlpha: 0.35,
                },
            );
            this.noiseActiveMask = active;
        }
    }

    /** 把样式遮罩按标准坐标铺到指定上下文（1350 × 逻辑高度） */
    private drawNoiseStyled(context: PlayContext2D, styled: MaskCanvas | null): void {
        if (!styled) return;
        const height = this.height;
        context.save();
        context.setTransform(this.baseMatrix);
        context.translate(STANDARD_WIDTH / 2, height / 2);
        if (this.gpu) this.gpu.invalidateTexture(styled as unknown as TexImageSource);
        (context as CanvasRenderingContext2D).drawImage(
            styled as unknown as CanvasImageSource,
            -STANDARD_WIDTH / 2, -height / 2, STANDARD_WIDTH, height,
        );
        context.restore();
    }

    private drawNoiseDisabled(context: PlayContext2D): void {
        if (!this.noiseDisabledStyled) return;
        const target = this.noiseDisabledContext ?? context;
        this.drawNoiseStyled(target, this.noiseDisabledStyled);
    }

    private drawNoiseTop(context: PlayContext2D): void {
        if (!this.noiseReadyStyled && !this.noiseActiveStyled) return;
        const target = this.noiseTopContext ?? context;
        this.drawNoiseStyled(target, this.noiseReadyStyled);
        this.drawNoiseStyled(target, this.noiseActiveStyled);
    }

    /** 标准坐标（1350 宽）处是否被 active 噪域阻挡触点 */
    isNoiseBlockedAt(standardX: number, standardY: number): boolean {
        return maskHitAt(this.noiseActiveMask, standardX, standardY);
    }

    /** 画一帧（同步）。背景视频要提前用 {@linkcode prepareVideo} 等解码 */
    render() {
        if (!ENABLE_PLAYER) {
            return;
        }


        // 先把音频时钟插值成连续时间，后面所有 this.time 都吃这个
        this.updateClock();

        // 曲终结算：曲子放完就进结算态，进度按真实时间推进（0.8s）
        if (!this.showsResult) {
            this.resultStarted = false;
            this.resultElapsed = 0;
            this.resultLastRealTime = 0;
        } else {
            const realNow = performance.now();

            if (!this.resultStarted && this.chart && this.time >= this.chart.duration) {
                this.resultStarted = true;
                this.resultElapsed = 0;
                this.resultLastRealTime = realNow;
                this.pause();
            }

            if (this.resultStarted) {
                const dt = this.resultLastRealTime
                    ? Math.min((realNow - this.resultLastRealTime) / 1000, 0.1)
                    : 0;

                this.resultLastRealTime = realNow;
                this.resultElapsed += dt;
            }
        }

        const context = this.context;
        const chart = this.chart;
        const renderingBeats = this.renderingBeats;
        const renderingTime = this.renderingTime;

        // 噪域遮罩每帧重算一次：disabled 画在判定线前，ready / active 画在 HUD 后
        this.prepareNoiseAreas(renderingBeats, renderingTime);

        const height = this.height;
        const hh = height / 2;
        context.setTransform(this.baseMatrix)
        context.translate(STANDARD_WIDTH / 2, hh);
        context.save();
        if (!this.gpu) {
            // GPU 模式下每帧 flush 时会自动重新开始，不需要手动清图层
            for (const layer of this.layers) {
                if (!layer) continue;
                const ctx = layer[1];
                ctx.setTransform(this.rootMatrix);
                ctx.clearRect(0, 0, STANDARD_WIDTH, height);
            }
            // 虽然还要加个图片，但是如果不clear，在Node环境下，会泄漏很多内存
            context.clearRect(-STANDARD_WIDTH, -height, STANDARD_WIDTH * 2, height * 2);
        }
        // 底图固定在最底层；判定线从 2 开始，所以底图不能跟线共用 z=0
        this.setDrawZ(context, GPU_Z_BACKGROUND);
        context.drawImage(this.blurredBackground, -STANDARD_WIDTH / 2, -hh, STANDARD_WIDTH, height);
        // 涂灰色（背景变暗）
        context.fillStyle = "#0008";
        context.fillRect(-27000, -18000, 54000, 36000);

        /*
         * 被视频附着的判定线：本帧要"当作贴图"用，所以必须在画视频之前
         * precalculate —— 视频用的是那条线的 `renderMatrix`（含父线链），
         * 正常流程里 precalculate 排在视频之后（lineQueue 那一轮）。
         * 顺带：这条线不能被"空线优化"跳过，否则 renderMatrix 是上一帧的陈旧值。
         */
        this.attachedVideoLines = new Set();
        for (const bgVideo of chart.videos) {
            const line = this.findAttachLine(bgVideo.attach);
            if (line) {
                this.attachedVideoLines.add(line);
            }
        }
        for (const line of this.chart.orphanLines) {
            this.precalculate(
                identity.translate(STANDARD_WIDTH / 2, hh).scale(1, -this.heightRatio),
                line, renderingBeats, renderingTime
            );
        }

        /*
         * 视频是**列表**（Phira / PZP 的真实结构）：每个从自己的起点开始，
         * 播到媒体自身时长结束，时间窗可以重叠 —— 也就是允许多个视频同时播放。
         * 注意渲染是同步的：帧要在这之前用 prepareVideo() 等好。
         */
        for (const bgVideo of chart.videos) {
            if (renderingBeats < bgVideo.startBeats) {
                continue;
            }
            const name = bgVideo.path.trim();
            if (name === "" || !this.videoMapping.has(name)) {
                continue;
            }
            const videoEle = this.videoMapping.get(name)!;
            const timeCalculator = this.chart.timeCalculator;
            const videoTime = renderingTime - timeCalculator.toSeconds(bgVideo.startBeats);
            // 结束时刻由媒体自身时长决定（Phira/PZP 都是 start + duration）
            if (videoEle.duration > 0 && videoTime >= videoEle.duration) {
                continue;
            }
            /*
             * 先进活跃列表再取帧：取不到帧时帧率应该显示 0，而不是整个视频
             * 从右下角消失 —— 那会把「解码停了」看成「视频没在播」。
             */
            this.activeVideos.push(name);
            const fr = videoEle.getFrame(videoTime);
            if (!fr) {
                continue;
            }
            this.trackVideoFrame(name, fr);
            const videoScale = bgVideo.scale;
            // alpha/dim 是**视频局部时间**的序列
            const dim = bgVideo.evalDim(renderingBeats);
            const alpha = bgVideo.evalAlpha(renderingBeats);
            /*
             * PZP 的视频增强：
             * - `zIndex` 决定这一段的层级，缺省是背景视频那一层（压在底图之上、判定线之下）
             * - `attach` 把视频钉到某条判定线上：位置/旋转/色调按因子跟随
             */
            const attach = bgVideo.attach;
            const attachedLine = this.findAttachLine(attach);
            const tinter = this.tinter;

            // 注意 save/restore 必须配对：GPU 模式下 tint 也在状态机里，
            // 提前 continue 会把 dim/alpha 泄漏到后面的判定线和音符上
            context.save()
            this.setDrawZ(context, bgVideo.zIndex ?? GPU_Z_VIDEO);
            /*
             * `alphaFactor` 是"与线的透明度相乘"的系数。谱面里 0 表示**没填**
             * （PZP 的编辑器会把没设置的数值因子写成 0），照字面乘会把整段视频
             * 乘成完全透明 —— Nap 的第二个视频就是 `alphaFactor: 0`：attach 还没
             * 实现时它按整屏铺、能正常显示，实现之后直接消失了。所以 0 一律当 1。
             */
            /*
             * 透明度：PZP 的 `Video.update` 每帧都会用视频自己的 alpha 覆盖
             * `updateAttach` 算出来的那一个（line 先更新、video 后更新），
             * 所以 `alphaFactor` / 线的 alpha 实际上都不生效 —— 这里照可观测量实现。
             */
            context.globalAlpha = alpha;
            tinter.setDim(context, dim);
            // 色调：PZP 是"按 tintFactor 从白色往线的颜色插值"，0 = 不上色
            const tintFactor = attach?.tintFactor ?? 1;
            if (attachedLine && tintFactor !== 0) {
                /*
                 * 这里必须自己算颜色：`judgeLine.color` 只有 `renderLine` 画过线
                 * 之后才有值，而视频排在判定线之前画（线还可能被 appearanceOnAttach
                 * 隐藏、或走的是自定义贴图分支），直接读会拿到 undefined。
                 */
                const color = this.lineRenderColor(
                    attachedLine,
                    attachedLine.extendedLayer.color
                        ?.getValueAtBySecs(renderingBeats, renderingTime, timeCalculator)
                        ?? [200, 200, 120],
                );
                tinter.setTint(context, [
                    color[0] * tintFactor + 255 * (1 - tintFactor),
                    color[1] * tintFactor + 255 * (1 - tintFactor),
                    color[2] * tintFactor + 255 * (1 - tintFactor),
                ]);
            }
            /*
             * 附着时的位置/旋转，完全照 PZP 的 `Video.updateAttach`：
             *
             *   位置 = 屏幕中心 + 线的世界坐标 × positionX/YFactor
             *   旋转 = -线的旋转 × rotationFactor
             *
             * 因子是 `?? 1`，**0 就是 0**（"不跟随"）—— Nap 那个 attach 全写 0，
             * 所以在 PZP 里它其实钉在屏幕中心、不跟 2 号线走。之前我用线的矩阵
             * 直接当视频的坐标系，两个问题一起犯了：既没算居中（跑到左上角），
             * 又把 0 当成"跟随"。
             */
            if (attachedLine) {
                const positionXFactor = attach?.positionXFactor ?? 1;
                const positionYFactor = attach?.positionYFactor ?? 1;
                const rotationFactor = attach?.rotationFactor ?? 1;
                // 世界坐标（设备像素）换回谱面单位；谱面 y 向上，屏幕 y 向下
                const worldX = (attachedLine.transformedX - STANDARD_WIDTH / 2) / this.heightRatio;
                const worldY = (hh - attachedLine.transformedY) / this.heightRatio;
                context.setTransform(this.baseMatrix);
                context.translate(
                    STANDARD_WIDTH / 2 + worldX * positionXFactor,
                    hh - worldY * positionYFactor,
                );
                context.rotate(-attachedLine.rotate * rotationFactor);
            }
            const origWidth = fr.displayWidth;
            const origHeight = fr.displayHeight;
            /*
             * 尺寸全部按**逻辑坐标**算（`baseMatrix` 把 1 单位画成
             * `canvas.width / STANDARD_WIDTH` 像素），所以画布的逻辑高度是
             * `height / ratio`，逻辑宽高比就是 `canvas.width / canvas.height`。
             *
             * 以前拿 `STANDARD_WIDTH`（逻辑）去除 `height`（像素），比例是错的 ——
             * 画布不是 1350 宽时视频会整体偏大或偏小（siren 那个就是被算小了）。
             */
            const logicalHeight = height / this.ratio;
            const canvasAspect = this.canvas.width / this.canvas.height;
            /** 视频在屏幕上的宽高（按 scale 模式算好，后面统一画） */
            let drawWidth = STANDARD_WIDTH;
            let drawHeight = logicalHeight;
            switch (videoScale) {
                case VideoScale.cropCenter: {
                    // cover：铺满画布，超出部分裁掉
                    const ratio = (origWidth / origHeight) > canvasAspect
                        ? (logicalHeight / origHeight)
                        : (STANDARD_WIDTH / origWidth);
                    drawHeight = origHeight * ratio;
                    drawWidth = origWidth * ratio;
                    break;
                }
                case VideoScale.fit:
                    // 拉伸：直接铺满
                    break;
                case VideoScale.inside: {
                    // contain：完整放进画布
                    const ratio = (origWidth / origHeight) < canvasAspect
                        ? (logicalHeight / origHeight)
                        : (STANDARD_WIDTH / origWidth);
                    drawHeight = origHeight * ratio;
                    drawWidth = origWidth * ratio;
                    break;
                }
            }
            if (attachedLine && attach) {
                /*
                 * 三个 mode 的语义（PZP 文档 + 参考实现）：
                 *
                 * - `1` 缩放：视频按线的 scaleX/scaleY 一起缩放（**改变绘制尺寸**）
                 * - `2` 裁剪：横向裁到线自身的显示宽度，纵向裁到「高度 × scaleY」
                 * - `3`（仅 scaleXMode）裁剪：裁到「视频宽度 × 线 scaleX」
                 *
                 * 以前 0/1 都当"不处理"，于是 `scaleXMode: 1` 的视频永远是满屏大小
                 *（kum 的 IA.mp4 就是这么画得过大的）。裁剪没有 mask，用 drawImage 的
                 * 源矩形把中间那块裁出来，轴对齐时与原实现等价。
                 */
                const lineScaleX = attachedLine.scaleX;
                const lineScaleY = attachedLine.scaleY;
                // mode 1：缩放绘制尺寸
                if (attach.scaleXMode === 1) {
                    drawWidth *= lineScaleX;
                    drawHeight *= attach.scaleYMode === 1 ? lineScaleY : 1;
                } else if (attach.scaleYMode === 1) {
                    drawHeight *= lineScaleY;
                }
                // 逻辑坐标：线的显示宽度就是 BASE_LINE_LENGTH × scaleX
                const lineWidth = BASE_LINE_LENGTH * lineScaleX;
                const limitWidth = attach.scaleXMode === 2 ? lineWidth
                    : attach.scaleXMode === 3 ? drawWidth * lineScaleX
                    : drawWidth;
                const limitHeight = attach.scaleYMode === 2 ? drawHeight * lineScaleY : drawHeight;
                const visibleWidth = Math.min(drawWidth, limitWidth);
                const visibleHeight = Math.min(drawHeight, limitHeight);
                const sourceWidth = origWidth * (visibleWidth / drawWidth);
                const sourceHeight = origHeight * (visibleHeight / drawHeight);
                context.drawImage(
                    fr,
                    (origWidth - sourceWidth) / 2, (origHeight - sourceHeight) / 2,
                    sourceWidth, sourceHeight,
                    -visibleWidth / 2, -visibleHeight / 2,
                    visibleWidth, visibleHeight,
                );
            } else {
                // 没有附着：整屏铺，和以前一样以屏幕中心为锚
                context.drawImage(fr, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
            }
            if (attachedLine && tintFactor !== 0) {
                tinter.clearTint(context);
            }
            context.restore()
        }

        // 画出渲染范围圆
        context.strokeStyle = "#66ccff";
        context.beginPath();
        context.arc(0, 0, RENDER_SCOPE, 0, 2 * Math.PI);
        context.stroke()
        context.restore()

        // 打击特效图层在渲染中从不改变变换矩阵，而Note图层的矩阵一直与判定线的同步
        this.layers[HIT_EFFECT_LAYER][1].setTransform(this.baseMatrix);

        context.save()

        context.strokeStyle = "#FFFFFF"
        // drawLine(context, -1350, 0, 1350, 0)
        // drawLine(context, 0, 900, 0, -900);
        context.restore();

        
        // 噪域 disabled 底色：压在视频之上、判定线之下
        this.drawNoiseDisabled(context);

        // console.log("rendering")
        // 每帧重算一次判定线的 z：谱面可能刚被编辑过
        this.assignLineZ();
        const lineQueue = [...chart.judgeLines].sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0));
        // precalculate 已经在画视频之前跑过（视频要读附着线的 renderMatrix）
        for (let line of lineQueue) {
            if (line.optimized) {
                continue;
            }
            context.save();
            this.renderLine(line, renderingBeats, renderingTime);
            context.restore();
        }
        context.save()
        // drawLine(hitContext, 0, 900, 1350, 0);



        if (!this.gpu) {
            // GPU 模式下图层各自带 z，交给 GPU 排序，不需要手动合成
            context.resetTransform();
            for (const layer of this.layers) {
                if (!layer) continue;
                context.drawImage(layer[0], 0, 0, this.canvas.width, this.canvas.height);
            }
        }
        context.restore()

        if (this.showsLineCurve) {
            this.renderLineCurve(renderingBeats);
        }
        if (this.showsLineID) {
            this.renderLineIDs();
        }

        // 谱面自己的 UI（combo/进度条/曲名…）：归在谱面图层里，会被非 global 的特效处理到
        const chartUI = this.chartUIContext;
        if (this.showsInfo) {
            chartUI.save()
            const setTransformAlphaScaleColor = (lineOrNull: JudgeLine | null, fill: RGB, transform: Matrix33 = identity) => {
                // 曲终：上半屏（transform.f < 0）往上飞、下半屏往下飞，同时淡出
                const exit = this.resultStarted ? this.resultUiExit : 0;
                const exitY = (transform.f < 0 ? -1 : 1) * hh * 2.4 * exit;

                if (!lineOrNull) {
                    chartUI.setTransform(this.baseMatrix.transform(transform).translate(STANDARD_WIDTH / 2, hh + exitY));
                    chartUI.globalAlpha = 1 - exit;
                } else {
                    chartUI.setTransform(this.baseMatrix.transform(transform).transform(lineOrNull.renderMatrix).scale(lineOrNull.scaleX, lineOrNull.scaleY));
                    chartUI.scale(1, -1);
                    chartUI.translate(0, exitY);
                    chartUI.globalAlpha = (lineOrNull.alpha / 255) * (1 - exit);
                }
                setColor(lineOrNull, fill)
            }
            const setColor = (lineOrNull: JudgeLine | null, fill: RGB) => {
                if (!lineOrNull) {
                    chartUI.fillStyle = rgb(fill[0], fill[1], fill[2]);
                } else {
                    const color = lineOrNull.color;
                    chartUI.fillStyle = rgb(fill[0] * color[0] / 255, fill[1] * color[1] / 255, fill[2] * color[2] / 255);
                }
            }
            // autoplay：combo / 分数按谱面推过去
            this.computeCombo(renderingBeats);
            const WHITE = [255, 255, 255] as RGB;
            chartUI.font = "32px phigros"
            chartUI.textAlign = "left";

            const title = chart.name;
            const level = chart.level;


            const hw = STANDARD_WIDTH / 2;

            // name（PhiZone 14 层：曲目标题）
            this.setDrawZ(chartUI, GPU_Z_UI_TITLE);
            setTransformAlphaScaleColor(chart.nameAttach, WHITE, identity.translate(-hw + 43, hh - 34))
            chartUI.fillText(title, 0, 0);

            // level（PhiZone 15 层：等级名称与难度）
            this.setDrawZ(chartUI, GPU_Z_UI_LEVEL);
            chartUI.textAlign = "right";
            setTransformAlphaScaleColor(chart.levelAttach, WHITE, identity.translate(hw - 43, hh - 34))
            chartUI.fillText(level, 0, 0);

            chartUI.font = "40px phigros";
            // score


            const text = score.toFixed(0).padStart(7, "0")
            chartUI.textBaseline = "top";
            // score（PhiZone 11 层）
            this.setDrawZ(chartUI, GPU_Z_UI_SCORE);
            setTransformAlphaScaleColor(chart.scoreAttach, WHITE, identity.translate(hw - 39, -hh + 30))
            chartUI.fillText(text, 0, 0);

            // pause（PhiZone 8 层）
            this.setDrawZ(chartUI, GPU_Z_UI_PAUSE);
            setTransformAlphaScaleColor(chart.pauseAttach, WHITE, identity.translate(-hw + 39, -hh + 30))
            chartUI.fillRect(0, 2, 8, 30)
            chartUI.fillRect(16, 2, 8, 30)


            // bar（PhiZone 13 层）
            this.setDrawZ(chartUI, GPU_Z_UI_BAR);
            const progress = this.time / chart.duration;
            const barWidth = progress * STANDARD_WIDTH;
            setTransformAlphaScaleColor(chart.barAttach, [170, 170, 170], identity.translate(-hw, -hh));
            chartUI.fillRect(0, 0, barWidth, 8)
            chartUI.fillStyle = "#fff"

            chartUI.fillRect(barWidth, 0, 2, 8)

            if (combo >= 3) { // combo(number)
                chartUI.textAlign = "center";
                chartUI.textBaseline = "alphabetic";

                // Combo 数字（PhiZone 9 层）
                this.setDrawZ(chartUI, GPU_Z_UI_COMBO);
                chartUI.font = "64px phigros"
                setTransformAlphaScaleColor(chart.combonumberAttach, WHITE, identity.translate(0, -hh + 50))
                chartUI.fillText(combo.toString(), 0, 20);

                // Combo 下方文字（PhiZone 10 层）
                this.setDrawZ(chartUI, GPU_Z_UI_COMBO_TEXT);
                chartUI.font = "24px phigros";
                setTransformAlphaScaleColor(chart.comboAttach, WHITE, identity.translate(0, -hh + 95))
                chartUI.fillText(COMBO_TEXT, 0, 0);

            }
            chartUI.restore();
        }
        // 噪域 ready / active：在谱面 UI 之后绘制
        this.drawNoiseTop(context);
        // 真正的覆盖层：只放帧率和时间，z 高于所有谱面图层，永远不受特效影响


        // 曲终结算（默认关，`showsResult` 打开才画）
        if (this.showsResult) this.renderResult();





        this.dispatchEvent(new Event("drawn"));

        // this.soundQueue = [];
        
        // console.timeEnd("render")
    }
    precalculate(matrix: Matrix33, judgeLine: JudgeLine, beats: number, seconds: number) {
        
        const timeCalculator = this.chart.timeCalculator
        const alpha = judgeLine.getStackedValueBySeconds("alpha", beats, seconds, timeCalculator);
        /*
         * 空线优化：没有音符、透明、没有子线、没挂 UI 的线不参与渲染。
         *
         * 但**被视频附着的线**必须留着 —— 视频要挂在它的坐标系上，
         * `renderMatrix`/`transformedX` 都只能靠 precalculate 算出来。
         */
        if (judgeLine.nnLists.size === 0 && judgeLine.hnLists.size === 0 && alpha <= 0
            && judgeLine.children.size === 0 && !judgeLine.hasAttachUI
            && !this.attachedVideoLines.has(judgeLine)) {
            judgeLine.optimized = true;
            return;
        } else {
            judgeLine.optimized = false;
        }
        const x = judgeLine.getStackedValueBySeconds("moveX", beats, seconds, timeCalculator);
        const y = judgeLine.getStackedValueBySeconds("moveY", beats, seconds, timeCalculator);
        const theta = judgeLine.getStackedValueBySeconds("rotate", beats, seconds, timeCalculator) * Math.PI / 180;
        judgeLine.moveX = x;
        judgeLine.moveY = y;
        judgeLine.rotate = theta;
        judgeLine.alpha = alpha;
        const {x: transformedX, y: transformedY} = new Coordinate(x, y).mul(matrix);

        
        const ratio = this.heightRatio;
        judgeLine.transformedX = transformedX;
        judgeLine.transformedY = transformedY;
        if (this.showsLineID) {
            const map = this.map;
            const k = Math.round(transformedX) + "," + Math.round(transformedY);
            if (map.has(k)) {
                map.get(k)!.push(judgeLine);
            } else {
                map.set(k, [judgeLine]);
            }
        }
        const renderMatrix = judgeLine.rotatesWithFather
            ? matrix
                .translate(x, y)
                .rotate(-theta)
            : identity
                .translate(transformedX, transformedY)
                .scale(1, -1)
                .rotate(-theta);
        //console.log( judgeLine.id, transformedX, transformedY, matrix)
        // Cache a matrix
        judgeLine.renderMatrix = renderMatrix;
        const forChildren = renderMatrix.scale(1, ratio);
        if (judgeLine.children.size !== 0) {
            for (let line of judgeLine.children) {
                this.precalculate(forChildren, line, beats, seconds);
            }
        }
    }
    /**
     * 计算判定线在某时刻的矩阵。特别适用于过去时。
     * 
     * 在当前代码，这个方法仅用在开启打击特效滞留时。
     * 
     * （KPP尽可能遵守“无状态渲染”，不会缓存打击特效在之前的位置。）
     * @param judgeLine 
     * @param beats 
     */
    calculateLineMatrix(judgeLine: JudgeLine, beatsOrSeconds: number, useSeconds: boolean = false) {
        const seconds = useSeconds ? beatsOrSeconds : this.chart.timeCalculator.toSeconds(beatsOrSeconds);
        const beats = useSeconds ? this.chart.timeCalculator.secondsToBeats(seconds) : beatsOrSeconds;
        return this._calculateLineMatrix(judgeLine, beats, seconds).scale(1, 1 / this.heightRatio);
    }
    _calculateLineMatrix(judgeLine: JudgeLine, beats: number, seconds: number) {
        const hw = STANDARD_WIDTH / 2;
        const hh = this.height / 2;
        const ratio = this.heightRatio;
        const x = judgeLine.getStackedValue("moveX", beats);
        const y = judgeLine.getStackedValue("moveY", beats);
        const theta = judgeLine.getStackedValue("rotate", beats) * Math.PI / 180;
        const father = judgeLine.father;
        const parentMatrix = father ? this._calculateLineMatrix(father, beats, seconds) : identity.translate(hw, hh).scale(1, -ratio);
        if (judgeLine.rotatesWithFather) {
            return parentMatrix.translate(x, y).rotate(-theta).scale(1, ratio);
        } else {
            const {x: tx, y: ty} = new Coordinate(x, y).mul(parentMatrix);
            return identity.translate(tx, ty).scale(1, -1).rotate(-theta).scale(1, ratio);
        }
    }
    renderLineCurve(beats: number) {
        // 属于谱面 UI，跟着谱面一起被特效处理；调试用，压在 UI 之上
        const context = this.chartUIContext;
        this.setDrawZ(context, GPU_Z_DEBUG);
        const timeCalculator = this.chart.timeCalculator;
        const curveFPS = this.curveFPS;

        // 可玩构建与渲染构建都没有 greenLine，曲线调试固定看第 0 条
        const line = this.chart.judgeLines[0];
        const curveMinDuration = this.curveMinDuration;
        // const beatss: number[] = [];
        // const beatss2: number[] = [];
        // const layers = line.eventLayers;
        // const len = layers.length;
        // for (const type of ["moveX", "moveY"] as const) {
        //     for (let i = 0; i < len; i++) {
        //         const layer = layers[i];
        //         if (!layer) {
        //             continue;
        //         }
        //         const seq = layer[type];
        //         if (!seq) {
        //             continue;
        //         }
        //         const node = seq.getNodeAt(beats);
        //         if (node) {
        //             beatss.push(TC.toBeats(node.time));
        //             const endNode = node.next;
        //             if (endNode.type !== NodeType.TAIL) {
        //                 beatss2.push(TC.toBeats(endNode.time));
        //             }
        //         }
        //     }
        // }
        // const toStartAt = Math.min(Math.max(...beatss), Math.floor(beats) - curveMinDuration / 2);
        // const toEndAt =  Math.max(Math.min(...beatss2), Math.floor(beats) + curveMinDuration / 2);
        const toStartAt = Math.max(Math.floor(beats) - curveMinDuration / 2, 0);
        const toEndAt = Math.min(Math.ceil(beats) + curveMinDuration / 2, this.chart.effectiveBeats);
        const startSecs = Math.round(timeCalculator.toSeconds(toStartAt) * curveFPS) / curveFPS;
        const endSecs = timeCalculator.toSeconds(toEndAt);
        const duration = endSecs - startSecs;
        const frames = Math.round(duration * curveFPS);
        context.save();
        for (let i = 0; i < frames; i++) {
            const secs = startSecs + i / curveFPS;
            const matrix = this.calculateLineMatrix(line, secs, true);
            context.setTransform(this.baseMatrix.transform(matrix));
            context.fillStyle = `hsl(${i / frames * 360}, 100%, 50%)`;
            context.beginPath();
            context.moveTo(CURVE_NODE_SHAPE[0][0], CURVE_NODE_SHAPE[0][1]);
            for (let p = 1; p < CURVE_NODE_SHAPE.length; p++) {
                context.lineTo(CURVE_NODE_SHAPE[p][0], CURVE_NODE_SHAPE[p][1]);
            }
            context.closePath();
            context.fill();
        }
        context.restore();
    }
    renderLineIDs() {
        const context = this.chartUIContext;
        this.setDrawZ(context, GPU_Z_DEBUG);
        const map = this.map;
        context.save();
        context.setTransform(this.baseMatrix);
        context.font = "30px phigros"
        context.fillStyle = "white";
        for (const [_, lines] of map) {
            const x = lines[0].transformedX;
            const y = lines[0].transformedY;
            const ids = lines.map(line => line.id);
            ids.sort((a, b) => a - b);
            const len = ids.length;
            const segs: string[] = [];
            let prev = ids[0];
            let starting = prev;
            for (let i = 1; i < len; i++) {
                const cur = ids[i];
                if (cur !== prev + 1) {
                    segs.push(prev === starting ? starting.toString() : `${starting}~${prev}`);
                    starting = cur;
                }
                prev = cur;
            }
            segs.push(prev === starting ? prev.toString() : `${starting}~${prev}`);
            context.fillText(segs.join(", "), x, y + 40);
        }
    }
    renderLine(judgeLine: JudgeLine, beats: number, seconds: number) {
        const context = this.context;
        // PZP 的 zIndex 优先；没写就用 assignLineZ() 按 zOrder 分到的槽位。
        // 调用方已经 save/restore，所以这里的 z 不会漏到下一处绘制
        this.setDrawZ(context, judgeLine.zIndex ?? this.lineZ.get(judgeLine));
        const respack = this.respack;
        const timeCalculator = this.chart.timeCalculator;
        const alpha = judgeLine.alpha;
        const theta = judgeLine.rotate;
        const myMatrix = judgeLine.renderMatrix;
        const transformedX = judgeLine.transformedX;
        const transformedY = judgeLine.transformedY;
        const mat = this.baseMatrix.transform(myMatrix).scale(1, -1)
        context.setTransform(mat);

        // Draw Line
        const scaleX = judgeLine.extendedLayer.scaleX.getValueAtBySecs(beats, seconds, timeCalculator);
        const scaleY = judgeLine.extendedLayer.scaleY.getValueAtBySecs(beats, seconds, timeCalculator);
        judgeLine.scaleX = scaleX;
        judgeLine.scaleY = scaleY;

        /*
         * PZP 的 `scaleOnNotes`：
         *
         * - 0：音符完全不受 scaleX 影响（Phigros 原版行为）
         * - 1：音符层的横轴跟着 scaleX 一起缩放（位置和宽度都变）
         * - 2：裁剪 —— 位置不动，只画落在线自身（缩放后）横向范围内的音符。
         *      GPU 图层没有 clip，做不到把跨界音符"切一半"，所以这里是整颗地取舍，
         *      真正意义上的裁剪要等图层支持 clip。
         */
        const noteMat = judgeLine.scaleOnNotes === 1 ? mat.scale(scaleX, 1) : mat;
        this.layers[HOLD_LAYER][1].setTransform(noteMat);
        this.layers[DRAG_LAYER][1].setTransform(noteMat);
        this.layers[TAP_LAYER][1].setTransform(noteMat);
        this.layers[FLICK_LAYER][1].setTransform(noteMat);
        this.layers[TEXTURE_BOUNDS_LAYER][1].setTransform(mat);
        this.noteClipSpanX = judgeLine.scaleOnNotes === 2
            ? [
                -BASE_LINE_LENGTH * judgeLine.anchor[0] * scaleX,
                BASE_LINE_LENGTH * (1 - judgeLine.anchor[0]) * scaleX,
            ]
            : null;
        const anchor = judgeLine.anchor;
        // console.log(scaleX, scaleY, anchor)

        let textureName = judgeLine.texture;
        if (textureName !== "line.png" && !this.textureMapping.get(textureName)) {
            textureName = "line.png";
        }

        const hasText = !!judgeLine.extendedLayer.text;
        const hasUIAttached = judgeLine.hasAttachUI;
        /**
         * 被视频附着的线怎么画自己，由 PZP 的 `appearanceOnAttach` 决定
         *
         * - `0` 隐藏（缺省）
         * - `1` 白色
         * - `2` 默认颜色（FC/AP 指示器色，我们画成 line.png 的金黄色）
         *
         * 文字始终照画 —— PZP 只隐藏线本身的精灵（贴图 / line.png）。
         */
        const attachedAppearance = this.attachedVideoLines.has(judgeLine) ? judgeLine.appearanceOnAttach : -1;
        /** 没附着视频时为 -1，行为与以前完全一致 */
        const hiddenForVideo = attachedAppearance === 0;
        const whiteForVideo = attachedAppearance === 1;

        // 文字不受影响：PZP 只隐藏线本身的精灵（贴图 / line.png）
        if (hasText && alpha > 0) {
            const textContent = judgeLine.extendedLayer.text.getValueAtBySecs(beats, seconds, timeCalculator) as string;
            context.save();
            context.fillStyle = rgba(...judgeLine.extendedLayer.color?.getValueAtBySecs(beats, seconds, timeCalculator) ?? [255, 255, 255], alpha);
            context.globalAlpha = alpha / 255;
            context.font = "54px phigros";
            context.scale(scaleX, scaleY);
            context.textAlign = "center";
            context.textBaseline = "middle";
            const metrics = context.measureText(textContent);
            const height = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
            const width = metrics.width;
            context.fillText(textContent, width * (-anchor[0] + 0.5), height * (anchor[1] - 0.5));
            context.restore();
        }
        if (!hasText && !hasUIAttached && alpha > 0 && !hiddenForVideo) {
            if (textureName === "line.png") {
                const lineColor: RGB = judgeLine.color = whiteForVideo
                    ? [255, 255, 255]
                    : this.lineRenderColor(
                        judgeLine,
                        judgeLine.extendedLayer.color?.getValueAtBySecs(beats, seconds, timeCalculator) ?? [200, 200, 120],
                    );
                context.fillStyle = rgba(...lineColor, alpha / 255)
                const scaledWidth = BASE_LINE_LENGTH * scaleX;
                const scaledHeight = LINE_WIDTH * scaleY;
                context.fillRect(-scaledWidth * anchor[0], -scaledHeight * anchor[1], scaledWidth, scaledHeight)
                // Fixes #1 on "kipphiApparatusLegacy"
            } else {
                context.save();
                context.scale(scaleX, scaleY);
                this.renderedTextures++;
                const lineColor: RGB = whiteForVideo
                    ? [255, 255, 255]
                    : this.lineRenderColor(
                        judgeLine,
                        judgeLine.extendedLayer.color?.getValueAtBySecs(beats, seconds, timeCalculator) ?? [255, 255, 255],
                    );
                context.globalAlpha = alpha / 255;
                const bitmap = this.textureMapping.get(textureName);
                let texture: ImageBitmap | OffscreenCanvas = bitmap;
                // if (lineColor.some(x => x !== 255)) {
                //     texture = this.tintLineTexture(bitmap, lineColor);
                // }
                const width = bitmap.width;
                const height = bitmap.height;
                this.tinter.setTint(context, lineColor);
                context.drawImage(texture,
                    -width * anchor[0], -height * anchor[1], width, height);

                // 可玩构建与渲染构建都没有 greenLine，只看 showsLineID
                if (this.showsLineID) {
                    const context = this.layers[TEXTURE_BOUNDS_LAYER][1];

                    context.strokeStyle = "#FFF4";
                    context.lineWidth = 3;
                    context.setLineDash([20, 10, 5, 10]);
                    context.strokeRect(-width * anchor[0] * scaleX, -height * anchor[1] * scaleY, width * scaleX, height * scaleY);
                    context.setLineDash([10, 35])
                    drawLine(context, 0, 0, width * -anchor[0] * scaleX, height * -anchor[1] * scaleY)
                    drawLine(context, 0, 0, width * -anchor[0] * scaleX, height * (1-anchor[1]) * scaleY)
                    drawLine(context, 0, 0, width * (1-anchor[0]) * scaleX, height * -anchor[1] * scaleY)
                    drawLine(context, 0, 0, width * (1-anchor[0]) * scaleX, height * (1-anchor[1]) * scaleY)
                }
                context.restore();
            }
        } else if (hasUIAttached) {
            judgeLine.color = judgeLine.extendedLayer.color?.getValueAtBySecs(beats, seconds, timeCalculator) ?? [255, 255, 255];
        }

        // Draw Anchor


        // if (this.showsLineID) {
        //     context.save();
        //     context.fillStyle = "white";
        //     context.font = "40px phigros";
                
        //     context.fillText(`#${judgeLine.id} ${judgeLine.name.toLowerCase() === "untitled" ? "" : judgeLine.name}`, 10, 50);
        //     context.restore();
        // }

        judgeLine.computeCurrentFloorPosition(beats, timeCalculator);

        /** 判定线的法向量 */
        const nVector: Vector = getVector(theta)[1] // 奇变偶不变，符号看象限(
        const toCenter: Vector = [675 - transformedX, 450 - transformedY];
        // 法向量是单位向量，分母是1，不写
        /** the distance between the center and the line */
        const innerProd = innerProduct(toCenter, nVector);
        // 法向量朝向判定线正面
        // 现在法向量和内积的结果：如果正面对着中心点，内积为正，反之为负
        // 因此，innerProd的正负是重要的。如果offset为负，note在更低的地方被判定，“实际判定线”距离圆心更远
        // 所以distance要变大。因此，是innerProd - offset的绝对值。
        // （这是KPA家族代码中不可逾越的一座史山）
        const judgeLineCover = judgeLine.cover;
        const getYs = judgeLineCover ? (offset: number) => {
            
            const distance: number = Math.abs(innerProd - offset);
            let startY = distance - RENDER_SCOPE;
            const endY = distance + RENDER_SCOPE;
            if (startY < 0) startY = 0;
            return [startY, endY]
        } : (offset: number) => {
            
            const distance: number = Math.abs(innerProd - offset);
            const startY = distance - RENDER_SCOPE; // 显示线下音符
            const endY = distance + RENDER_SCOPE;
            return [startY, endY]
        }
        
        const drawScope = (endY: number, startY: number) => {
            if (endY<=1e-6) return
            context.save()
            context.font = "80px phigros";
            context.textBaseline = "middle";
            context.strokeStyle = "#66ccff"
            context.fillStyle = "#66ccff";
            context.lineWidth = 2
            drawLine(context, -1350, +endY, 1350, +endY)
            context.fillText(`${endY.toFixed(2)}e`, 0, +endY)
            drawLine(context, -1350, -endY, 1350, -endY)
            context.fillText(`${endY.toFixed(2)}e`, 0, -endY)
            context.strokeStyle = "#ffcc66";
            context.fillStyle = "#ffcc66";
            drawLine(context, -1350, +startY, 1350, +startY)
            context.fillText(`${startY.toFixed(2)}s`, 0, +startY);
            drawLine(context, -1350, -startY, 1350, -startY)
            context.fillText(`${startY.toFixed(2)}s`, 0, -startY);
            context.restore()
        }
        
        const hitFxDuration = respack.hitFxDuration;
        const hitRenderLimitSecs = this.renderingTime > hitFxDuration ? this.renderingTime - hitFxDuration : 0;
        const hitRenderLimitBeats = timeCalculator.secondsToBeats(hitRenderLimitSecs); // 渲染 ? 秒内的打击特效
        const holdTrees = judgeLine.hnLists;
        const noteTrees = judgeLine.nnLists;

        const showsRenderingBaseline = this.showsRenderingBaseline;
        // console.time("Updating integral");
        
        // console.timeEnd("Updating integral");
        
        for (let trees of [holdTrees, noteTrees]) {
            for (const [_, list] of trees) {
                const speedVal: number = list.speed;
                if (DRAWS_NOTES && alpha >= 0) {
                    // 渲染音符
                    // console.time("computeTimeRange")
                    const [startY, endY] = getYs(list.medianYOffset)
                    if (showsRenderingBaseline) {
                        drawScope(endY, startY);
                    }
                    const timeRanges = speedVal !== 0 ? judgeLine.computeTimeRange(beats, timeCalculator, startY / speedVal, endY / speedVal) : [[0, Infinity] as [number, number]];
                    list.timeRanges = timeRanges;

                    let lastTime: TimeT = [-1, 0, 0];
                    
                    // console.timeEnd("computeTimeRange");
                    // console.time("Rendering notes");
                    // console.log(timeRanges, startY, endY);
                    for (let range of timeRanges) {
                        const start = range[0];
                        const end = range[1];
                        // drawScope(judgeLine.getStackedIntegral(start, timeCalculator))
                        // drawScope(judgeLine.getStackedIntegral(end, timeCalculator))
                        
                        let noteNode: NNOrTail = list.getNodeAt(start, true);
                        while (noteNode.type !== NodeType.TAIL
                            && !TC.gt(noteNode.startTime, lastTime)) {
                            noteNode = noteNode.next;
                        }
                        // console.log(noteNode)
                        let startBeats: number;
                        // console.log(noteNode, end, start);
                        
                        while (!(noteNode.type === NodeType.TAIL)
                            && (startBeats = TC.toBeats(noteNode.startTime)) <= end
                        ) {
                            // 判断是否为多押
                            const isChord = noteNode.notes.length > 1
                                || noteNode.totalNode.noteNodes.some(node => node !== noteNode && node.notes.length)
                                || noteNode.totalNode.holdNodes.some(node => node !== noteNode && node.notes.length);
                            this.renderSameTimeNotes(noteNode, isChord, judgeLine, judgeLineCover, timeCalculator, beats);
                            lastTime = noteNode.startTime;
                            noteNode = noteNode.next;
                        }
                        
                    }
                    // console.timeEnd("Rendering notes");
                }
                // console.time("Rendering hit effects");
                // 打击特效
                if (beats > 0) {
                    if (list instanceof HNList) {
                        // 可玩模式下打击特效由 playDrawHits 按判定结果画，
                        // 不再让 autoplay 按「过了就算命中」给每个音符铺一遍

                    }
                }
                // console.timeEnd("Rendering hit effects");

            }

        }

        // 自动播放的打击音只留在 autoplay 构建里：
        // 可玩构建由判定驱动（playTick 里按判定结果 playNoteSound），
        // 否则同一个音符会被 renderLine 和判定各响一次

    }
    lastUnplayedNNNode: NNNode | NNNodeLike<NodeType.TAIL>;
    /**
     * 这个不一样，在低帧率情况下，由于帧与帧时间间隔过长，中间有些Note播放不了。
     * 
     * 我们把播放放到每条判定线的渲染里面来减少这种情况。
     * 
     * 因此这里才需要实时获取beats
     * @returns 
     */
    playSounds() {

        const beats = this.beats;
        const timeCalculator = this.chart.timeCalculator;
        const lastNNN: NNNOrTail = this.lastUnplayedNNNode;
        const startingFrom = lastNNN.type === NodeType.TAIL ? Infinity : TC.toBeats(lastNNN.startTime);
        const needsReset = startingFrom >= beats || timeCalculator.segmentToSeconds(startingFrom, beats) > 0.05;
        // 超过0.05秒就会认为是快进过来的，这个时候，如果播放会很吵
        if (needsReset) {
            this.lastUnplayedNNNode = this.chart.nnnList.getNodeAt(beats)
            return;
        }
        let node: NNNOrTail = lastNNN;
        for (; node.type !== NodeType.TAIL && TC.toBeats(node.startTime) < beats; node = node.next) {
            // 内层循环会遮蔽 node，先把这一拍的拍数取出来
            const noteBeats = TC.toBeats(node.startTime);
            const nns = node.noteNodes;
            const hns = node.holdNodes;
            const nnl = nns.length;
            for (let i = 0; i < nnl; i++) {
                const node: NoteNode = nns[i];
                const nl = node.notes.length;
                for (let j = 0; j < nl; j++) {
                    const note = node.notes[j];
                    if (note.isFake) {
                        continue;
                    }
                    this.audioProcessor.playNoteSound(note.type, noteBeats);
                }
            }
            const hnl = hns.length;
            for (let i = 0; i < hnl; i++) {
                const node: NoteNode = hns[i];
                const nl = node.notes.length;
                for (let j = 0; j < nl; j++) {
                    const note: Note = node.notes[j];
                    if (note.isFake) {
                        continue;
                    }
                    this.audioProcessor.playNoteSound(NoteType.hold, noteBeats);
                }
            }
        }
        this.lastUnplayedNNNode = node;
    }
    renderHitEffects(matrix: Matrix33, tree: NNList, startBeats: number, endBeats: number, timeCalculator: TimeCalculator) {
        let noteNode = tree.getNodeAt(startBeats, true);
        const { respack, renderingTime, hitEffectNoFollows } = this;
        const hitContext = this.layers[HIT_EFFECT_LAYER][1];
        const line = tree.parentLine
        // console.log(hitContext.getTransform())
        const end = tree.getNodeAt(endBeats);
        const heSize = this.hitEffectSize;
        if (noteNode.type === NodeType.TAIL) {
            return;
        }
        while (noteNode !== end) {
            const beats = TC.toBeats(noteNode.startTime);
            const notes = noteNode.notes
            , len = notes.length
            for (let i = 0; i < len; i++) {
                const note = notes[i];
                if (note.isFake) {
                    continue;
                }
                const posX = note.positionX;
                const yo = note.yOffset * (note.above ? 1 : -1);
                const {x, y} = new Coordinate(posX, yo).mul(hitEffectNoFollows ? this.calculateLineMatrix(line, beats) : matrix);
                // console.log("he", x, y);
                const he = note.tintHitEffects;
                this.setDrawZ(hitContext, note.zIndexHitEffects ?? HIT_EFFECT_LAYER);
                respack.hitDrawer(hitContext, x, y, heSize, renderingTime - timeCalculator.toSeconds(beats), he)
            }

            noteNode = <NoteNode>noteNode.next
        } 
    }
    /**
     * 
     * @param judgeLine 
     * @param tree 
     * @param beats 当前拍数
     * @param startBeats 
     * @param endBeats 截止拍数
     * @param timeCalculator 
     * @returns 
     */
    renderHoldHitEffects(matrix: Matrix33, tree: HNList, beats: number, startBeats: number, endBeats: number, timeCalculator: TimeCalculator) {
        const start = tree.getNodeAt(startBeats, true);
        const { respack, renderingTime, hitEffectNoFollows } = this;
        const hitContext = this.layers[HIT_EFFECT_LAYER][1];
        const line = tree.parentLine
        let noteNode = start;
        const end = tree.getNodeAt(endBeats);
        const hitEffectDuration = respack.hitFxDuration;
        const heSize = this.hitEffectSize;
        if (noteNode.type === NodeType.TAIL) {
            return;
        }
        // if (noteNode !== end)
        // console.log("start", start, startBeats, endBeats)
        while (noteNode !== end) {
            const notes = noteNode.notes
            , len = notes.length
            for (let i = 0; i < len; i++) {
                const note = notes[i];
                if (note.isFake) {
                    continue;
                }
                if (hitEffectNoFollows) {
                    const endTimeSecs = timeCalculator.toSeconds(Math.floor(TC.toBeats(note.endTime) * 2) / 2);
                    if (renderingTime > endTimeSecs + hitEffectDuration) {
                        continue;
                    }
                } else if (startBeats > TC.toBeats(note.endTime)) {
                    continue;
                }
                const posX = note.positionX;
                const yo = note.yOffset * (note.above ? 1 : -1);
                const noteStartBeats = TC.toBeats(note.startTime);
                let beatsToRender = Math.floor((Math.min(beats, TC.toBeats(note.endTime)) - noteStartBeats - 0.01) * HOLD_HE_SPEED) / HOLD_HE_SPEED + noteStartBeats;
                while (beatsToRender >= Math.max(startBeats, TC.toBeats(note.startTime))) {
                    const {x, y} = new Coordinate(posX, yo).mul(hitEffectNoFollows ? this.calculateLineMatrix(line, beatsToRender) : matrix);
                    const tintHE = note.tintHitEffects;
                    this.setDrawZ(hitContext, note.zIndexHitEffects ?? HIT_EFFECT_LAYER);
                    respack.hitDrawer(hitContext, x, y, heSize, renderingTime - timeCalculator.toSeconds(beatsToRender), tintHE);
                    beatsToRender -= HOLD_HE_INTERVAL;
                }
            }
            noteNode = <NoteNode>noteNode.next
        }
    }
    /**
     * 
     */
    // 能只在外面拿一遍cover就绝对不在这里面拿10遍cover（
    renderSameTimeNotes(noteNode: NoteNode, chord: boolean, judgeLine: JudgeLine, cover: boolean, timeCalculator: TimeCalculator, beats: number) {
        
        if (noteNode.isHold) {
            const startY = judgeLine.getRelativeFloorPositionAt(TC.toBeats(noteNode.startTime), timeCalculator) * noteNode.parentSeq.speed;
            const notes = noteNode.notes
                , len = notes.length
            for (let i = 0; i < len; i++) {
                const note = notes[i]
                this.renderNote(
                    note,
                    chord,
                    startY,
                    beats,
                    cover,
                    judgeLine.getRelativeFloorPositionAt(TC.toBeats(note.endTime), timeCalculator) * note.speed
                    )
            }
        } else {
            // console.log("renderSameTimeNotes", noteNode)
            const notes = noteNode.notes
            , len = notes.length
            for (let i = 0; i < len; i++) {
                const note = notes[i];
                
                this.renderNote(
                    note,
                    chord,
                    judgeLine.getRelativeFloorPositionAt(TC.toBeats(note.startTime), timeCalculator) * note.speed,
                    beats,
                    cover
                )

            }
        }
    }
    renderNote(note: Note, chord: boolean, positionY: number, beats: number, cover: boolean, endpositionY?: number) {
        // console.log("hyw?");
        // console.log(note, this.beats)


        if (TC.toBeats(note.startTime) - note.visibleBeats > beats) {
            return;
        }


        const isJudging = TC.toBeats(note.startTime) <= beats
        if (positionY < 0 && (!endpositionY || endpositionY < 0) && cover && !isJudging) {
            return;
        }
        if (cover && note.type === NoteType.hold && positionY < 0) {
            positionY = 0;
        }
        const ratio = this.heightRatio;
        const context = this.layers[NOTE_TYPE_LAYER_MAP[note.type]][1];
        const respack = this.respack;
        let zero = 0;
        const positionX = note.positionX;
        
        if (note.yOffset) {
            positionY += note.yOffset;
            endpositionY += note.yOffset;
            zero = note.yOffset;
        }

        positionY = -positionY;
        endpositionY = -endpositionY
        zero = -zero;
        
        let length = endpositionY - positionY
        const size = this.noteSize * note.size;
        const half = size / 2;
        /*
         * `scaleOnNotes = 2`（裁剪）：位置不动，只画落在线自身横向范围内的音符。
         * GPU 图层没有 clip，跨界音符做不到"切一半"，这里整颗取舍。
         */
        const clipSpan = this.noteClipSpanX;
        if (clipSpan && (positionX + half < clipSpan[0] || positionX - half > clipSpan[1])) {
            return;
        }
        const opac = note.alpha < 255
        context.save();
        // PZP 的 zIndex：设置了就画到那一层，没设置就用音符类型对应的默认层
        this.setDrawZ(context, note.zIndex);
        if (!note.above) {
            context.scale(1, -1);
        }


        if (note.type === NoteType.hold) {
            positionY = isJudging ? zero : positionY;
            length = isJudging ? (endpositionY - zero) : length;
            length = -length
            const HOLD_BODY = chord ? respack.HOLD_BODY_HL : respack.HOLD_BODY;
            const HOLD_HEAD = chord ? respack.HOLD_HEAD_HL : respack.HOLD_HEAD;
            const HOLD_TAIL = chord ? respack.HOLD_TAIL_HL : respack.HOLD_TAIL;

            const holdSize = chord ? respack.holdHlRatio * size : size;
            const holdHalf = holdSize / 2;
            context.drawImage(HOLD_BODY, positionX - holdHalf, (positionY - length) * ratio, holdSize, length * ratio);
            if (!isJudging || respack.holdKeepHead) {
                const h = holdSize * (HOLD_HEAD.height / HOLD_HEAD.width)
                context.drawImage(HOLD_HEAD, positionX - holdHalf, (positionY * ratio - (respack.holdCompact ? h / 2 : 0)) ,
                    holdSize, h);
            }
            const tailHeight = holdSize * (HOLD_TAIL.height / HOLD_TAIL.width)
            context.drawImage(HOLD_TAIL, positionX - holdHalf, (positionY - length) * ratio - (respack.holdCompact ? tailHeight / 2 : tailHeight),
                holdSize, tailHeight);
        } else {
            respack.noteDrawer(context, positionX, positionY * ratio, size, this.noteSize, note.type, chord, note.tint);
        }
        
        // 不再使用叠加的方法

        context.restore()
        
    }
    tintLineTexture(bitmap: ImageBitmap, color: RGB): OffscreenCanvas {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        context.globalCompositeOperation = "source-in";
        context.fillStyle = rgb(...color);
        context.fillRect(0, 0, bitmap.width, bitmap.height);
        context.globalCompositeOperation = "multiply";
        context.drawImage(bitmap, 0, 0);
        return canvas;
    }


    /**
     * 设置资源适配器。
     *
     * 谱面引用的贴图 / 视频 / 着色器都由它提供，可以在 {@linkcode receive} 之前或之后调用；
     * 已经有谱面的话会立刻补一次缺的资源。
     *
     * ```ts
     * player.use({
     *     texture: name => fetchImage(name),
     *     video: name => fetchVideo(name),
     *     shader: path => fetchShader(path),
     * });
     * ```
     */
    use(adapter: ResourceAdapter) {
        this.adapter = adapter;
        if (this.chart) void this.syncResources();
        return this;
    }

    /**
     * 监听编辑器的操作列表，编辑过程中新引用到的资源会自动补齐。
     *
     * 每次 `do` / `undo` / `redo` 后立刻对齐一次（扫描很便宜，已有的资源直接跳过），
     * 连续操作由 {@linkcode syncResources} 自己合并。引用被删掉时不做任何处理——
     * 已经加载的资源留着，不卸载。
     *
     * 不接编辑器（纯播放器）就不用调。重复调用会换掉上一个监听。
     *
     * ```ts
     * player.watch(new Op.OperationList(chart));
     * ```
     */
    watch(operations: OperationList) {
        this.resourceWatcher?.detach();
        this.resourceWatcher = new ResourceSyncWatcher(this, operations);
        this.resourceWatcher.attach();
        return this;
    }

    /** 停止监听操作列表 */
    unwatch() {
        this.resourceWatcher?.detach();
        this.resourceWatcher = null;
    }

    /**
     * 把已经加载好的资源交给另一个播放器（离屏录制用）
     *
     * 贴图 / 视频直接共用，适配器也一起带过去，这样对方 `receive()` 时不会重复取。
     * @internal
     */
    copyResourcesTo(target: Player) {
        target.textureMapping = new Map(this.textureMapping);
        target.videoMapping = new Map(this.videoMapping);
        target.adapter = this.adapter;
    }

    /**
     * 接收一张谱面。
     *
     * 贴图 / 视频 / 着色器都从 {@linkcode use} 设置的适配器取；再 {@linkcode watch}
     * 上编辑器的操作列表，之后编辑过程中新加的资源也会自动补。
     *
     * 重复调用可以换谱面，已经加载过的资源会保留。
     */
    async receive(chart: Chart) {
        this.chart = chart;
        this.lastUnplayedNNNode = chart.nnnList.head.next;
        await this.syncResources();

    }

    /**
     * 把谱面当前引用到的资源补齐（已经加载过的跳过）。
     *
     * `receive()` 会调一次；编辑期由 {@linkcode watch} 按操作类型精准补，
     * 这里留作兜底（比如批量操作、或宿主自己改了谱面结构）。
     * @internal
     */
    async syncResources() {
        const chart = this.chart;
        if (!chart) return;
        if (!this.adapter) return this.warnNoAdapter();
        if (this.syncingResources) {
            // 正在同步时又被叫了一次，等这一轮跑完再补一遍
            this.syncPending = true;
            return;
        }
        this.syncingResources = true;
        try {
            for (const name of chart.scanAllTextures()) await this.loadTexture(name);
            for (const name of chart.scanAllVideos()) await this.loadVideo(name);

        } finally {
            this.syncingResources = false;
            if (this.syncPending) {
                this.syncPending = false;
                void this.syncResources();
            }
        }
    }

    /**
     * 取一张贴图（已有则跳过）
     * @internal
     */
    async loadTexture(name: string) {
        // line.png 是播放器自带的默认线纹理，谱面包里没有这个文件
        if (!name || name === "line.png" || this.textureMapping.has(name)) return;
        const adapter = this.adapter;
        if (!adapter) return this.warnNoAdapter();
        const texture = await this.fetchResource("texture", name, adapter.texture?.(name));
        if (texture) this.textureMapping.set(name, texture);
    }

    /**
     * 取一段视频（已有则跳过）
     * @internal
     */
    async loadVideo(name: string) {
        if (!name || this.videoMapping.has(name)) return;
        const adapter = this.adapter;
        if (!adapter) return this.warnNoAdapter();
        const video = await this.fetchResource("video", name, adapter.video?.(name));
        if (video) this.videoMapping.set(name, video);
    }



    private warnNoAdapter() {
        this.warnResourceOnce("no-adapter",
            "[Player] 还没有设置资源适配器，贴图/视频/着色器都拿不到；"
            + "请先 player.use({ texture, video, shader })");
    }

    /** 取一个资源；适配器没实现或失败都只 warn 一次，返回 null */
    private async fetchResource<T>(kind: string, name: string, job: Promise<T | null> | undefined): Promise<T | null> {
        if (!job) {
            this.warnResourceOnce(`missing:${kind}`,
                `[Player] 资源适配器没有实现 ${kind}()，相关资源会被跳过（谱面里用到的第一个是 ${name}）`);
            return null;
        }
        try {
            return await job;
        } catch (error) {
            this.warnResourceOnce(`fail:${kind}:${name}`, `[Player] ${kind} 加载失败: ${name}`, error);
            return null;
        }
    }

    /** 同一类问题只提醒一次 */
    private warnResourceOnce(key: string, message: string, error?: unknown) {
        if (this.warnedResources.has(key)) return;
        this.warnedResources.add(key);
        if (error === undefined) console.warn(message);
        else console.warn(message, error);
    }

    destroy() {
        this.unwatch();
        this.tinter.destroy();
    }
}

