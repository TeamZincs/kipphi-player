import { WebDemuxer } from "web-demuxer";

let wasmPath: string | undefined;

/**
 * 设置 web-demuxer 的 wasm 路径
 *
 * 相对路径会按**页面**（`document.baseURI`）解析成绝对地址。
 * 必须这么做：wasm 是在 web-demuxer 自己的 worker 里加载的，
 * 相对路径会按那个 worker 的地址（blob: 或 `/assets/xxx.js`）去解析 → 必然 404。
 *
 * ```ts
 * setWasmPath("./web-demuxer.wasm");                  // 放在站点根目录（public/）
 * setWasmPath("https://cdn.jsdelivr.net/npm/web-demuxer@4/dist/wasm-files/web-demuxer.wasm");
 * ```
 */
export function setWasmPath(p: string | URL) {
    wasmPath = p instanceof URL ? p.href : p;
}

/** 相对路径按页面地址补全成绝对地址（worker 里加载 wasm 只认绝对地址） */
function absoluteWasmPath(path: string) {
    try {
        return new URL(path, document.baseURI).href;
    } catch {
        return path;
    }
}

const US = 1e-6;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** flush 最多等多久（毫秒） */
const FLUSH_MS = 5000;
/**
 * 转码多久没有任何新帧就算卡住（毫秒）
 *
 * 这里会**截断**转码（用已经转好的部分继续），所以给得很宽：
 * 慢一点的机器上转 4K 素材，几秒不出帧是正常的。
 */
const TRANSCODE_STALL_MS = 15_000;



const clamp = (x: number, l: number, r: number) => x < l ? l : x > r ? r : x;

export interface VideoSourceOptions {
    /** 重编码的 GOP 大小（帧） @default 10 */
    gopSize?: number;
    /** 重编码宽度 @default 1280 */
    encodeWidth?: number;
    /** 重编码高度 @default 720 */
    encodeHeight?: number;
    /** 重编码码率 @default 4000000 */
    bitrate?: number;
    /**
     * 重编码用的 codec。默认优先 H.264 Baseline（桌面端普遍有硬编硬解，最快），
     * 不支持时依次退回其它 H.264 档位、最后退 VP8。
     */
    codec?: string;
    /** 透明视频（<video> 解码）允许的播放位置漂移，秒 @default 0.2 */
    videoDrift?: number;
    /**
     * 透明视频怎么处理
     *
     * - `auto`（缺省）：先 `<video>` 播（立刻可看），后台生成遮罩流，
     *   好了之后在源对象内部无缝切换 —— 调用方什么都不用做
     * - `element`：只用 `<video>`（不倒放优化，但零等待）
     * - `preprocess`：等遮罩流准备好再返回（离线导出 / 录制用，别用在交互里）
     */
    alphaMode?: "auto" | "element" | "preprocess";
    /**
     * **预生成的遮罩视频**，后端用 ffmpeg `alphaextract` 从源里抽出 alpha 的灰度视频
     *
     * ```sh
     * ffmpeg -i siren.webm -vf alphaextract -c:v libx264 -pix_fmt yuv420p siren.mask.mp4
     * ```
     *
     * 给了就走「颜色转码 + 遮罩解码」的快路径，不需要再抓一遍帧；建议按源文件
     * 的哈希缓存到磁盘上，第二次打开就是秒开。
     */
    mask?: Blob | File | string;
    /** 抓帧预处理的进度回调（0~1），用预生成遮罩时不会触发 */
    alphaProgress?: (percent: number) => void;
    /** 解码队列里允许排队的压缩块上限（不占输出纹理） @default 12 */
    bufferSize?: number;
    /** 预解码前瞻帧数；不传时按 `bufferSize / 2` 推算 */
    lookahead?: number;
    /**
     * **显式覆盖**链表里保留的 `VideoFrame` 数（不传则按 `bufferSize` 推算）。
     *
     * WebView2 的硬件 H.264 解码器输出池只有 6 张左右：保留 6 帧会把池子占满，
     * 解码器不再吐帧（`count=6 / queue=6 / configured`）。Electron 的 Chromium
     * 池子更大，保留 6 帧可以稳定跑满 60fps。
     *
     * 所以由宿主决定：Electron 不传（保持默认），Tauri/WebView2 传 4。
     */
    retainFrames?: number;
    /**
     * 只按**当前请求位置**丢旧帧，不按链表长度裁剪。
     *
     * 解码器可以多吐几帧而不会因为“链表太长”把还没轮到的帧提前 close；
     * 目标帧没出来时回退到上一帧，绝不取未来帧（`early` 恒为 0）。
     *
     * @default false（按长度裁剪，兼容旧行为）
     */
    trimByRequest?: boolean;
    /**
     * 保留源的 alpha 通道（RGBA 视频），**缺省自动探测**
     *
     * 只有 VP8 / VP9 能携带 alpha，H.264 一律丢掉 —— 所以开了之后重编码只用
     * VP8/VP9，编码配置带 `alpha: "keep"`。代价很直接：没有硬件编码，转码明显更慢。
     *
     * - 不写：先解一帧看源到底有没有 alpha（`I420`/`NV12` = 没有，`RGBA`/`BGRA` = 有），
     *   有才保留，避免把普通视频也拖进慢路径
     * - `true`：强制保留
     * - `false`：强制丢掉
     *
     * 浏览器不支持带 alpha 的编码器时会 warn 一声并退回普通编码
     *（宁可丢透明通道，也不能让整段视频放不出来）。
     */
    alpha?: boolean;
    /**
     * 是否额外转一条**反向流**，默认 `true`
     *
     * 反向流只为「流畅倒放 / 把进度条往回拖」服务：它让反方向也变成顺序解码。
     * 代价很实在 —— 多一个常驻编码器、转码量翻倍（大素材上加载慢一大截）。
     *
     * 只做实时播放（视频一直往前走、偶尔 seek 一下）的话关掉：
     * 往回拖仍然能用，只是要从正向流的关键帧重新解（GOP 只有 10 帧，慢一点点）。
     */
    reverse?: boolean;
    /**
     * **不重编码**，直接按顺序解源流，默认 `false`
     *
     * 重编码换来的是「GOP 只有 10 帧」的随机访问能力，代价是 1 个源解码器 +
     * 1~2 个编码器、以及一次完整的全片重编码。
     *
     * 录制 / 离线导出是**严格顺序、不回头**的渲染，随机访问一次都用不上，
     * 那套重编码纯亏（还会和录制自己的编码器抢资源）。这种场景就开 `sequential`：
     * demux 一遍把 chunk 收下来（不解码不编码，几百毫秒），播放时顺序解。
     *
     * 代价：往回拖 / 倒放要按**源视频自己的 GOP**重新定位，源 GOP 大的话会顿一下。
     */
    sequential?: boolean;
    /** 转码进度，percent 为 0~1 */
    onProgress?: (percent: number, stage: string) => void;
    /**
     * 视频比这个秒数长时，只转够这么多秒就先对外可用，剩下的后台接着转
     * @default 10
     */
    readySeconds?: number;
}

interface FrameNode {
    /** 原始帧号 */
    orig: number;
    val: VideoFrame;
    next: FrameNode | null;
    /** 是否曾经被交给渲染；用来统计「解出来但从未显示」的帧 */
    taken?: boolean;
}

/**
 * 双流 alpha 用的两个 SVG 滤镜 id
 *
 * 编码时 `alpha → 亮度`，回放时 `亮度 → alpha` 再 `destination-in` 合成。
 * 都是 `feColorMatrix`，全在 GPU 上跑，不需要读回像素。
 */
const ALPHA_TO_LUMA_FILTER = "__kpp_alpha_to_luma";
const LUMA_TO_ALPHA_FILTER = "__kpp_luma_to_alpha";

/**
 * 往文档里挂一份隐藏的 SVG 滤镜（幂等）
 *
 * 必须挂在 `document` 上、并且用 DOM canvas 才能用 `ctx.filter = "url(#id)"` ——
 * `OffscreenCanvas` 没有文档，拿不到滤镜引用。
 */
function ensureAlphaFilters(): boolean {
    if (typeof document === "undefined" || !document.body) {
        return false;
    }
    if (document.getElementById(ALPHA_TO_LUMA_FILTER)) {
        return true;
    }
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.style.position = "absolute";
    svg.style.pointerEvents = "none";
    svg.style.opacity = "0";
    // R' = A（把 alpha 复制到三个通道），A' = 1
    const toLuma = document.createElementNS(ns, "filter");
    toLuma.setAttribute("id", ALPHA_TO_LUMA_FILTER);
    toLuma.setAttribute("color-interpolation-filters", "sRGB");
    toLuma.innerHTML = '<feColorMatrix type="matrix"'
        + ' values="0 0 0 1 0  0 0 0 1 0  0 0 0 1 0  0 0 0 0 1"/>';
    // R' = G' = B' = 1（白），A' = R（把亮度还原成 alpha）
    const toAlpha = document.createElementNS(ns, "filter");
    toAlpha.setAttribute("id", LUMA_TO_ALPHA_FILTER);
    toAlpha.setAttribute("color-interpolation-filters", "sRGB");
    toAlpha.innerHTML = '<feColorMatrix type="matrix"'
        + ' values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1 0 0 0 0"/>';
    svg.appendChild(toLuma);
    svg.appendChild(toAlpha);
    document.body.appendChild(svg);
    return true;
}

/**
 * 单向的流：一条重编码出来的 chunk 序列 + 一个常驻解码器 + 一个帧链表。
 *
 * 链表只在尾部追加、头部丢弃 —— 因为**两条流内部都只往前解**。
 * 正向流与反向流唯一的区别是「流内下标 ↔ 原始帧号」的映射。
 */
class DirStream {
    /** 卡住时会整个换掉，所以不是 readonly */
    decoder: VideoDecoder;
    /** 重新定位过几次（排查用；每次 reset 都会让解码器丢弃在途的帧） */
    resets = 0;
    /** 解码器交过来的帧数 / 我们关掉的帧数（排查泄漏用，两者应该基本相等） */
    received = 0;
    closed = 0;
    /**
     * 真正交给渲染的取帧统计：
     * - early：取到的帧**比请求的新**（解码器跑在前面）
     * - late：取到的帧**比请求的旧**（目标还没解出来，退而求其次）
     * - same：连续两次拿到同一个 timestamp（相位漂移 / 解码器没吐新帧）
     */
    early = 0;
    late = 0;
    same = 0;
    /**
     * 解出来、进过链表，但**从未被交给渲染**就被 close 的帧数。
     *
     * 它专门区分两种丢帧：
     * - `early` 高 + `dropped` 高：解码器跑前面，帧被 trim 提前关掉
     * - `early` 低 + `late` 高 + `dropped` 高：取样跨过了该帧（目标还没到，
     *   下一次请求已经跳到后面，中间那帧再也没被 take）
     */
    dropped = 0;
    /** 上一次**展示**取到的帧时间戳；`prepare` 的试探不算 */
    private lastTakenTs: number | null = null;
    /** 直通模式下源时间戳是否单调递增（有 B 帧就不单调） */
    ordered = true;

    /** 关掉一帧并计数 */
    private kill(frame: VideoFrame) {
        try { frame.close(); } catch { }
        this.closed++;
    }
    head: FrameNode | null = null;
    tail: FrameNode | null = null;
    count = 0;
    /** 原始第 0 帧的副本，负时间时直接给这个（反向流里它在最后，转完才有） */
    first: VideoFrame | null = null;
    /** 下一个要喂给解码器的 chunk 下标 */
    fedUpTo = 0;
    /** 已经重新定位、但新帧还没到（此时不能再 reset，否则永远解不出帧） */
    pendingReset = false;
    /**
     * seek 目标帧；非 null 表示正在重新定位。
     *
     * seek 期间不能按请求位置裁旧帧 —— `resetTo()` 特意保留了旧帧做兜底，
     * 裁掉它们会让拖条时直接返回 null（画面空白）。目标帧到达、或者解码器
     * 已经越过目标之后，再恢复正常裁剪。
     */
    private seekTarget: number | null = null;
    /** 预解码的前瞻帧数 */
    readonly lookahead: number;

    /**
     * 链表里最多留几帧
     *
     * `VideoFrame` 占着解码器的输出纹理。我们攥得越多，解码器能用的空闲纹理越少；
     * 录制时编码器还要一份，池子一下就见底 —— 解码器于是不再吐帧（队列满着、
     * 状态还是 configured），表现就是"放几帧 → 卡住 → 重建后又放几帧"。
     * 渲染只需要"当前这一帧 + 一点余量"，12 帧纯属浪费。
     */
    readonly retain: number;

    constructor(
        readonly reverse: boolean,
        readonly chunks: EncodedVideoChunk[],
        readonly total: number,
        readonly gop: number,
        readonly fps: number,
        readonly window: number,
        private readonly config: VideoDecoderConfig,
        private readonly onError: (e: Error) => void,
        /** 直通模式：帧号按解出来的顺序编号，时间戳记进 frameTimes */
        private readonly bySequence = false,
        /** 帧号 → 源时间戳（秒）；直通模式下由这里填 */
        private readonly frameTimes: number[] = [],
        /** 显式前瞻帧数；不传按 window/2 推算 */
        private readonly lookaheadFrames?: number,
        /** 显式覆盖保留帧数；见 {@link VideoSourceOptions.retainFrames} */
        private readonly retainFrames?: number,
        /** 按请求位置丢旧帧：只保留 `orig` 及之后，不再按长度裁 */
        readonly trimByRequest = false
    ) {
        this.lookahead = lookaheadFrames ?? Math.max(2, Math.floor(window / 2));

        // 指针链表只留很少几帧：每一帧都占着解码器的一张输出纹理，攥多了解码器
        // 就没有缓冲可写，会把队列堵死（实测：攥 9 帧时收 23 块只吐出 6 帧，
        // 之后队列一直卡在 9）。
        //
        // 直通模式更是只需要「当前这一帧」，直接压到 3。
        this.retain = this.retainFrames ?? (bySequence ? 3 : Math.max(4, this.lookahead + 3));
        this.decoder = this.createDecoder();
        this.decoder.configure(config);
    }

    /**
     * 新建一个解码器。
     *
     * 重建时也要用同一套 output / error 回调，所以抽出来。
     */
    private createDecoder(): VideoDecoder {
        return new VideoDecoder({
            output: frame => this.receive(frame),
            error: e => this.onError(e instanceof Error ? e : new Error(String(e)))
        });
    }

    /** 流内下标 → 原始帧号 */
    toOrig(pos: number) {
        return this.reverse ? this.total - 1 - pos : pos;
    }
    /** 原始帧号 → 流内下标 */
    toPos(orig: number) {
        return this.reverse ? this.total - 1 - orig : orig;
    }

    has(orig: number) {
        for (let n = this.head; n; n = n.next) {
            if (n.orig === orig) return true;
        }
        return false;
    }

    /**
     * 取最接近 orig 的那一帧
     *
     * 交出去的是**链表里那个 VideoFrame 本身**，不 close、也不克隆：
     * 画的地方（`drawImage` / `texImage2D` / `copyExternalImageToTexture`）
     * 都是在调用那一刻就把画面快照走了，返回之后这一帧就可以回收。
     */
    take(orig: number, record = false): VideoFrame | null {
        let best: FrameNode | null = null;
        let bestDelta = Infinity;
        for (let n = this.head; n; n = n.next) {
            const delta = Math.abs(n.orig - orig);
            if (delta < bestDelta) {
                bestDelta = delta;
                best = n;
            }
        }
        if (best && record) {
            best.taken = true;
            this.recordPresentation(orig, best.val);
        }
        return best ? best.val : null;
    }

    /**
     * 只丢**早于当前请求**的帧，不按链表长度裁。
     *
     * 旧策略是 `count > retain` 就从头丢，解码器跑前面时会把还没轮到展示的
     * 未来帧也丢掉。这个策略只清掉已经不可能再被请求的过去帧。
     */
    private trimBefore(orig: number): void {
        while (this.head && this.head.orig < orig) {
            const node = this.head;
            this.head = node.next;
            if (!this.head) this.tail = null;
            if (!node.taken) this.dropped++;
            this.kill(node.val);
            this.count--;
        }
    }

    /**
     * 重定位时只留**离目标最近的一帧**当兜底，其余全部关掉。
     *
     * `resetTo()` 以前为了 seek 不空白保留整条链表；按请求裁剪的模式下没有
     * 长度上限，连续拖动会留下大量旧位置的帧（实测涨到 500+），既污染
     * “最近帧”又会占满纹理池。
     */
    private keepNearest(orig: number): void {
        if (!this.trimByRequest) return;

        let best: FrameNode | null = null;
        let bestDelta = Infinity;

        for (let n = this.head; n; n = n.next) {
            const delta = Math.abs(n.orig - orig);

            if (delta < bestDelta) {
                bestDelta = delta;
                best = n;
            }
        }

        for (let n = this.head; n;) {
            const next = n.next;

            if (n !== best) {
                if (!n.taken) this.dropped++;
                this.kill(n.val);
                this.count--;
            }

            n = next;
        }

        this.head = best;
        this.tail = best;
        if (best) best.next = null;
    }

    /** 目标帧到达后，清掉目标窗口之外的旧帧（尤其是反方向 seek 留下的未来帧） */
    private trimAround(orig: number): void {
        if (!this.trimByRequest) return;

        const low = orig - 1;
        const high = orig + this.window;
        let previous: FrameNode | null = null;

        for (let n = this.head; n;) {
            const next = n.next;

            if (n.orig < low || n.orig > high) {
                if (previous) previous.next = next;
                else this.head = next;

                if (this.tail === n) this.tail = previous;

                if (!n.taken) this.dropped++;
                this.kill(n.val);
                this.count--;
            } else {
                previous = n;
            }

            n = next;
        }

        if (!this.head) this.tail = null;
    }

    /**
     * 取 `orig` 这一帧；目标没出来时**只回退到上一帧**，绝不取未来帧。
     *
     * 保留 `orig - 1` 是必要的：解码器晚一帧到的时候，如果下一次请求立刻
     * 把 n 当“过去帧”丢掉，它就永远没机会展示了。
     *
     * 这样 `early` 恒为 0，晚帧由 `late` 统计。
     */
    takeExact(orig: number, record = false): VideoFrame | null {
        // seek 期间保留兜底帧，不按请求位置裁
        if (record && this.seekTarget === null) this.trimBefore(orig - 1);

        let previous: FrameNode | null = null;
        let exact: FrameNode | null = null;

        for (let n = this.head; n; n = n.next) {
            if (n.orig === orig) {
                exact = n;
                break;
            }

            if (n.orig < orig) previous = n;
        }

        if (exact) {
            if (this.seekTarget !== null) this.trimAround(orig);

            this.seekTarget = null;

            if (record) {
                exact.taken = true;
                this.recordPresentation(orig, exact.val);
            }

            return exact.val;
        }

        /*
         * seek 期间目标还没到：允许拿“最近帧”（包括未来帧）先顶上，
         * 否则拖条时会空白。正常播放不走这里，所以 `early` 仍然恒为 0。
         */
        if (this.seekTarget !== null) {
            const fallback = this.take(orig, record);

            // 解码器已经越过目标，说明没法再拿到精确帧了，恢复正常裁剪
            if (this.tail && this.tail.orig > orig) this.seekTarget = null;

            return fallback;
        }

        if (!previous) {
            /*
             * 连上一帧都没有（典型是向前拖到未解码区域）：退回最近帧，
             * 保证画面不空白。正常播放时 `trimBefore(orig - 1)` 会保留
             * 上一帧，不会走到这里。
             */
            return this.take(orig, record);
        }

        if (record) {
            previous.taken = true;
            this.recordPresentation(orig, previous.val);
        }

        return previous.val;
    }

    /**
     * 记录一次**展示**取帧。`prepare()` 里的试探性 `getFrame()` 不记录，
     * 否则等待过程会把 early/late/same 全部刷爆。
     */
    recordPresentation(orig: number, frame: VideoFrame): void {
        if (orig > 0) {
            const got = Math.round(frame.timestamp / 1e6 * this.fps);
            const delta = got - orig;

            if (delta > 0) this.early++;
            else if (delta < 0) this.late++;
        }

        if (this.lastTakenTs !== null && frame.timestamp === this.lastTakenTs) {
            this.same++;
        }

        this.lastTakenTs = frame.timestamp;
    }

    /** 等「下一帧解出来」的挂起者 */
    private waiters: (() => void)[] = [];

    /**
     * 等新的一帧解出来，最多等 `ms` 毫秒
     *
     * 比 `sleep(0)` 轮询快：定时器嵌套几层之后会被钳到 4ms。
     *
     * **超时必须把自己从名单里摘掉**。以前是 `Promise.race([onFrame(), sleep(8)])`，
     * 走 sleep 那条路时待命者永远留在数组里 —— 录制一千多帧就堆上万，
     * 之后每解出一帧都要把它们全部跑一遍，主线程整个垮掉，
     * 解码器的 output 回调更是排不上队（表现就是"解码器卡住"）。
     */
    waitFrame(ms: number): Promise<void> {
        return new Promise<void>(resolve => {
            let settled = false;

            const finish = () => {
                if (settled) return;
                settled = true;

                const index = this.waiters.indexOf(finish);

                if (index >= 0) this.waiters.splice(index, 1);
                clearTimeout(timer);
                resolve();
            };
            const timer = setTimeout(finish, ms);

            this.waiters.push(finish);
        });
    }

    private notifyFrame() {
        if (this.waiters.length === 0) return;

        // 每个 finish 会把自己从名单里摘掉，先拷一份再遍历
        for (const finish of [...this.waiters]) finish();
    }

    /**
     * 是否需要重新定位。
     * 以「已解出的最新一帧」为基准判断：目标在它之后就继续往前解；
     * 在它之前但还在窗口内就直接用；只有落后超过一整个窗口才重定位。
     */
    needsReset(pos: number) {
        if (this.pendingReset) return false; // 已经定位过了，等帧到
        if (!this.tail) return true;
        const last = this.toPos(this.tail.orig);

        /*
         * 向前大跳（拖进度条）不能靠顺序解码追：目标可能在几百帧之外，
         * `ensure()` 会从当前 fed 位置一路喂过去，期间画面一直没帧。
         * 跳得超过一个窗口就重定位到目标附近的关键帧。
         */
        if (pos > last + this.window) return true;

        if (pos >= last) return false;
        return pos < last - this.window;
    }

    /**
     * 重新定位：从 pos 之前最近的那个关键帧开始解。
     * 不清空已有帧 —— 留着当「最近的帧」兜底，否则重定位期间会拿到 null。
     */
    resetTo(pos: number) {
        let start = 0;
        for (let i = Math.min(pos, this.chunks.length - 1); i >= 0; i--) {
            if (this.chunks[i]!.type === "key") { start = i; break; }
        }
        this.resets++;

        // 只留一帧旧画面做 seek 兜底，避免旧位置的帧越积越多
        this.keepNearest(this.toOrig(pos));

        /*
         * **不要用 `reset()`。**
         *
         * `reset()` 会丢弃所有在途输出，而 Chromium 在这条路径上会把丢弃的
         * `VideoFrame` 当垃圾回收，不调用 `close()`：
         *
         *   A VideoFrame was garbage collected without being closed.
         *
         * 每 reset 一次就漏一两帧。解码器的输出纹理池被这些"已 GC 未 close"
         * 的帧占着，池子见底后 `state` 还是 `configured`、队列也可能非空，
         * 但再也不会吐帧 —— 表现就是「解几帧背景视频就不动了」。
         *
         * 关掉旧解码器再新建：`close()` 会释放它的在途输出。
         */
        if (this.decoder.state !== "closed") {
            try {
                this.decoder.close();
            } catch {
                // 已经关了 / 正在关，忽略
            }
        }
        this.decoder = this.createDecoder();
        this.decoder.configure(this.config);
        this.fedUpTo = start;
        this.pendingReset = true;
        this.seekTarget = pos;
    }

    /** 补帧到 pos（含前瞻） */
    ensure(pos: number) {
        const target = Math.min(this.chunks.length - 1, pos + this.lookahead);
        let guard = 0;
        while (this.fedUpTo <= target && this.fedUpTo < this.chunks.length && guard++ < 128) {
            if (this.decoder.state !== "configured") break;
            // 队列太深就停手。这里按 `window` 而不是 `retain`：排队的只是压缩块，
            // 不占输出纹理；真正抢池子的是「解出来还没关的帧」，那个由 trim 管
            if (this.decoder.decodeQueueSize >= this.window) break;
            this.decoder.decode(this.chunks[this.fedUpTo++]!);
        }
    }

    /**
     * 换向时把别的链表里的帧收过来当种子，
     * 避免切换瞬间没有帧可用。
     */
    adopt(seeds: FrameNode[], pivotOrig: number) {
        this.dropAll();
        seeds.sort((a, b) => this.toPos(a.orig) - this.toPos(b.orig));
        for (const node of seeds) {
            node.next = null;
            if (this.tail) this.tail.next = node;
            else this.head = node;
            this.tail = node;
            this.count++;
        }
        this.resetTo(this.toPos(pivotOrig));
    }

    private receive(frame: VideoFrame) {
        this.received++;

        let orig: number;

        if (this.bySequence) {
            // 直通模式：源流的帧率可能标错或是 VFR，按「第几帧」编号最稳，
            // 时间 → 帧号交给 frameTimes 二分查
            const pts = frame.timestamp * US;
            const last = this.frameTimes[this.frameTimes.length - 1];

            // 有 B 帧时解码顺序 ≠ 显示顺序，时间戳就不单调，二分查会失效
            if (last !== undefined && pts < last) this.ordered = false;

            orig = this.frameTimes.length;
            this.frameTimes.push(pts);
        } else {
            const pos = Math.round(frame.timestamp * US * this.fps);
            orig = this.toOrig(pos);
        }

        // 只挡负数：正向流的 total 是「已转码的帧数」，会一直涨，不能拿它当上界
        if (orig < 0 || this.has(orig)) {
            this.kill(frame);
            return;
        }
        this.pendingReset = false;
        if (orig === 0 && !this.first) this.first = frame.clone();
        const node: FrameNode = { orig, val: frame, next: null };
        if (this.tail) this.tail.next = node;
        else this.head = node;
        this.tail = node;
        this.count++;
        this.trim();
        this.notifyFrame();
    }

    /**
     * 只保留 window 帧：从头部（流内最旧）丢
     *
     * **必须无条件下手**。以前留了个「最近交出去的几帧先别关」的名单，一旦名单里的人
     * 正好是链表头，这里就 `break` 掉 —— 帧再也丢不出去，越堆越多，`has` / `take`
     * 每次遍历整个链表，解码器也会因为 VideoFrame 一直没还给系统而停止出帧。
     * 拖进度条时最明显：取到的「最接近的帧」恰好就是链表头。
     */
    private trim() {
        /*
         * `trimByRequest` 模式只在 `takeExact()` 里按请求位置丢旧帧，
         * 不再按长度裁。这样解码器可以多吐几帧，而不至于因为链表“太长”
         * 把还没轮到展示的帧提前关掉。
         *
         * `ChunkVideoSource` 仍用按长度裁，否则它的链表会无限增长。
         */
        if (this.trimByRequest) return;

        while (this.count > this.retain && this.head) {
            const node = this.head;
            this.head = node.next;
            if (!this.head) this.tail = null;
            if (!node.taken) this.dropped++;
            this.kill(node.val);
            this.count--;
        }
    }

    dropAll() {
        for (let n = this.head; n;) {
            const next = n.next;
            if (!n.taken) this.dropped++;
            this.kill(n.val);
            n = next;
        }
        this.head = this.tail = null;
        this.count = 0;
    }

    /** 摘出新方向紧邻的那些帧（不 close，所有权转交） */
    harvest(dir: number, pivotOrig: number): FrameNode[] {
        const taken: FrameNode[] = [];
        let prev: FrameNode | null = null;
        let node = this.head;
        while (node) {
            const next = node.next;
            const keep = dir > 0 ? node.orig >= pivotOrig : node.orig <= pivotOrig;
            if (keep) {
                if (prev) prev.next = next;
                else this.head = next;
                if (this.tail === node) this.tail = prev;
                this.count--;
                node.next = null;
                taken.push(node);
            } else {
                prev = node;
            }
            node = next;
        }
        return taken;
    }

    close() {
        this.dropAll();

        if (this.first) this.kill(this.first);
        this.first = null;
        if (this.decoder.state !== "closed") this.decoder.close();
    }
}

/**
 * 渲染用的视频源：同步索取某一时刻的视频帧，正反两个方向都流畅。
 *
 * 加载时把整段视频**重编码成两条 10 帧小 GOP 的流**：
 *
 * - 正向流：第 i 个位置 ↔ 原始第 i 帧
 * - 反向流：第 i 个位置 ↔ 原始第 `N-1-i` 帧
 *
 * 于是**两个方向都变成「顺序往前解」**，反向播放 = 正向播放反向流。
 * 小 GOP 保证任何一帧最多只需解 10 帧就能拿到。
 *
 * 取到的 {@link VideoFrame} 归缓冲区所有：用完即画，不要 close，也不要跨 await 持有。
 */
export class VideoRenderingSource {
    readonly source: File | string;
    readonly demuxer: WebDemuxer;

    readonly gop: number;
    readonly window: number;
    readonly width: number;
    readonly height: number;
    readonly bitrate: number;
    readonly codec: string;

    fps = 60;
    duration = 0;
    /** 总帧数 */
    total = 0;

    /** 正向流：第一次取帧时才建（见 ensureForward） */
    forward: DirStream | null = null;
    /** 反向流：要等整段转完（它的开头来自视频最后那个 GOP），而且真的倒放时才建 */
    backward: DirStream | null = null;
    current: DirStream | null = null;
    direction = 1;
    private lastOrig = -1;
    /**
     * 展示请求的帧号统计（只看 `getFrame(record=true)`，`prepare` 不算）。
     *
     * - sameReq：连续两次想要**同一个** orig（渲染重复采样）
     * - skipReq：两次请求之间**漏问**了多少帧（orig 跳号）
     */
    sameReq = 0;
    skipReq = 0;
    private lastRequestedOrig = -1;
    /**
     * 朝当前方向**相反**方向累积的位移（帧）。
     *
     * 时间轴抖动一帧就让 `orig` 比上一帧小，原逻辑会立刻切到反向、关掉解码器
     * 再从关键帧重解。`switchDirection()` 现在要重建解码器，这种抖动会把帧率
     * 拖死。累计超过 2 帧（约 33ms @60fps）才认定真的在往回走。
     */
    private drift = 0;
    error: Error | null = null;
    destroyed = false;

    private readonly onProgress?: (percent: number, stage: string) => void;
    /** 转码后台任务 */
    transcoding: Promise<unknown> | null = null;

    /** 正向流的 chunk（转码过程中会一直往里加，DirStream 直接持有这个引用） */
    private readonly forwardChunks: EncodedVideoChunk[] = [];

    /**
     * 每帧在**源视频**里的时间戳（秒）
     *
     * 容器里写的 `avg_frame_rate` / `r_frame_rate` 不一定可信（实测有 94 秒、1245 帧
     * 的 BGA 被标成 60fps），拿它换算「时间 → 帧号」会让视频播到第 20 秒就停住。
     * 所以按解码出来的帧自己的时间戳建表，用二分查。
     */
    private readonly frameTimes: number[] = [];
    /** 时间戳是否单调；有 B 帧（解码顺序 ≠ 显示顺序）时就不单调，退回按容器帧率算 */
    private framesMonotonic = true;
    private replayConfig: VideoDecoderConfig | null = null;
    /** 就绪所需帧数；视频比 readySeconds 短时等全部转完 */
    private readyFrames = 0;
    private markReady: () => void = () => { };
    private readonly readyPromise = new Promise<void>(resolve => { this.markReady = resolve; });
    private readonly readySeconds: number;
    /** 要不要建反向流（见 {@link VideoSourceOptions.reverse}） */
    private readonly buildReverse: boolean;
    /** 直通模式：不重编码，顺序解源流（见 {@link VideoSourceOptions.sequential}） */
    readonly sequential: boolean;
    /** 直通模式收下来的源流 chunk */
    private readonly sourceChunks: EncodedVideoChunk[] = [];
    /** 保留 alpha 的开关；`null` = 按源 codec 自动判断（见 {@link VideoSourceOptions.alpha}） */
    private readonly alphaOption: boolean | null;
    /** 显式前瞻帧数；见 {@link VideoSourceOptions.lookahead} */
    private readonly lookaheadFrames: number | undefined;
    /** 显式覆盖保留帧数；见 {@link VideoSourceOptions.retainFrames} */
    private readonly retainFrames: number | undefined;
    /** 按请求位置丢旧帧；见 {@link VideoSourceOptions.trimByRequest} */
    private readonly trimByRequest: boolean;

    private constructor(source: File | string, options: VideoSourceOptions = {}) {
        this.source = source;
        this.gop = Math.max(1, options.gopSize ?? 10);
        this.window = Math.max(2, options.bufferSize ?? 12);
        this.width = options.encodeWidth ?? 1280;
        this.height = options.encodeHeight ?? 720;
        this.bitrate = options.bitrate ?? 4_000_000;
        this.codec = options.codec ?? "";
        this.readySeconds = options.readySeconds ?? 10;
        this.buildReverse = options.reverse ?? true;
        this.sequential = options.sequential ?? false;
        this.alphaOption = options.alpha ?? null;
        this.lookaheadFrames = options.lookahead;
        this.retainFrames = options.retainFrames;
        this.trimByRequest = options.trimByRequest ?? false;
        this.onProgress = options.onProgress;
        this.demuxer = new WebDemuxer({
            wasmFilePath: wasmPath === undefined ? undefined : absoluteWasmPath(wasmPath)
        });
    }

    static async from(source: File | string, options: VideoSourceOptions = {}) {
        const instance = new this(source, options);
        await instance.init();
        return instance;
    }

    static async fromFile(source: File, options: VideoSourceOptions = {}) {
        return this.from(source, options);
    }

    async init() {
        await this.demuxer.load(this.source);
        const info = await this.demuxer.getMediaInfo();
        this.duration = info.duration;
        const stream = await this.demuxer.getMediaStream("video");
        const [num, den] = String(stream.avg_frame_rate || stream.r_frame_rate || "").split("/").map(Number);
        if (num > 0 && den > 0) this.fps = num / den;
        const sourceConfig = await this.demuxer.getDecoderConfig("video") as VideoDecoderConfig;

        // 回放解码一旦出错，getFrame 就永远返回 null，画面会停在最后一帧 ——
        // 所以这里必须留个声响，不然只能看到"背景视频卡住"这种表象
        const onReplayError = (e: Error) => {
            console.error("[video] 回放解码失败，背景视频会停在当前帧:", e);
            this.error = e;
        };

        this.onReplayError = onReplayError;

        /*
         * 直通模式：不重编码，直接按顺序解源流
         *
         * 只给 `sequential: true`（录制 / 离线导出）用。曾经试过让 VP8/VP9 源
         * 自动走这条以保住 alpha，但这条路是"按需 seek + flush"逐个解，没有帧缓存
         * 也没有预读，回放会一抖一抖、跳帧 —— 播放必须走重编码那条。
         *
         * VP8 / VP9 的 alpha 通道暂时只能丢掉：Chrome 的 WebCodecs 编码器
         * 不支持 `alpha: "keep"`（实测 vp8 / vp09 都是 supported: false），
         * 只能靠"另编一条 alpha 流再合成"解决，那是另一件事。
         */
        if (this.sequential) {
            await this.collect(sourceConfig);

            return;
        }

        // 视频比 readySeconds 长，就只等这么多帧先就绪，剩下的后台接着转
        this.readyFrames = this.duration > this.readySeconds
            ? Math.round(this.readySeconds * this.fps)
            : Infinity;

        const done = this.transcode(sourceConfig);
        done.catch(e => {
            // 转码失败也要放行，否则 init 永远挂着
            this.error = e instanceof Error ? e : new Error(String(e));
            this.markReady();
        });
        await this.readyPromise;
        if (this.error) throw this.error;

        // 正向流按需创建（见 ensureForward）：硬件 H.264 解码会话有数量上限
        // （常见 3 个），两条视频各建正反向就是 4 个，多出来的会被静默丢弃 ——
        // 状态还是 `configured`，但队列再也不会前进，画面就定在开头几帧。

        // 整段转完后只把反向流的 chunk 留着，等真的需要倒放时再建解码器
        this.transcoding = done.then(({ backward }) => {
            if (this.destroyed) return;
            // 关掉反向流时这里是空数组：留 null，别建用不上的解码器
            this.backwardChunks = backward.length > 0 ? backward : null;
            this.onProgress?.(1, "reverse-ready");
        }).catch(() => { }); // 错误已经由上面的 done.catch 处理了
    }

    /** 回放解码器：真正要用的时候才建 */
    private readonly replayError = (e: Error) => this.onReplayError?.(e);
    private onReplayError: ((e: Error) => void) | null = null;
    private backwardChunks: EncodedVideoChunk[] | null = null;

    /**
     * 直通模式：只 demux，不解码也不重编码
     *
     * 录制 / 离线导出是严格顺序、不回头的渲染，随机访问一次都用不上；那套「重编码成
     * 10 帧小 GOP + 反向流」纯亏：一个源解码器 + 两个编码器跑满全片，还会和录制
     * 自己的编码器抢资源（实测把录制拖到十几帧）。
     */
    private async collect(sourceConfig: VideoDecoderConfig): Promise<void> {
        const startedAt = performance.now();
        const reader = this.demuxer.read("video", 0, this.duration || undefined).getReader();

        try {
            while (true) {
                const { done, value } = await reader.read();

                if (done) break;
                this.sourceChunks.push(value as EncodedVideoChunk);
            }
        } finally {
            try { await reader.cancel(); } catch { }
        }

        this.replayConfig = sourceConfig;
        this.total = this.sourceChunks.length;
        this.transcoding = Promise.resolve();
        this.markReady();
        this.onProgress?.(1, "passthrough");
        console.log(`[video] 直通模式：${this.sourceChunks.length} 块 /`
            + ` ${((performance.now() - startedAt) / 1000).toFixed(2)}s 收完（没有重编码）`);
    }

    /** 需要正向流时才创建（省一个硬件解码会话） */
    private ensureForward(): DirStream | null {
        // 还没就绪（replayConfig 没有）就没法配置解码器
        if (!this.replayConfig) return null;
        if (!this.forward) {
            this.forward = new DirStream(
                false,
                this.sequential ? this.sourceChunks : this.forwardChunks,
                this.total, this.gop, this.fps, this.window,
                this.replayConfig, this.replayError,
                this.sequential,
                this.frameTimes,
                this.lookaheadFrames,
                this.retainFrames,
                this.trimByRequest
            );
        }
        if (!this.current) this.current = this.forward;

        return this.forward;
    }

    /** 需要反向流时才创建（反向数据转码完才有） */
    private ensureBackward(): DirStream | null {
        if (this.backward) return this.backward;
        if (!this.backwardChunks) return null;

        this.backward = new DirStream(true, this.backwardChunks, this.total, this.gop, this.fps,
            this.window, this.replayConfig!, this.replayError,
            false, undefined, this.lookaheadFrames, this.retainFrames, this.trimByRequest);

        return this.backward;
    }

    /** 检查是否够帧数可以对外可用了 */
    private checkReady() {
        if (!this.replayConfig) return;
        this.total = this.forwardChunks.length;
        if (this.forwardChunks.length >= this.readyFrames) this.markReady();
    }

    // ==== 转码 ====

    private async transcode(sourceConfig: VideoDecoderConfig) {
        const gop = this.gop;
        const fps = this.fps;
        const { width, height, bitrate } = this;

        // H.264 Baseline（42E0）优先：桌面端普遍有硬件编码 + 硬件解码，编解都最快；
        // 而且 Baseline 没有 B 帧，天然没有重排延迟。不支持再退其它档位、最后退 VP8。
        // 注意 level 要够：720p 是 3600 宏块，Level 3.0（1E）只有 1620，会被直接拒
        /*
         * RGBA 视频：只有 VP8 / VP9 能携带 alpha，H.264 一律丢掉。
         *
         * 能不能保留按源 codec 判断（`vp8` / `vp09.*` 才可能有 alpha）：
         * WebCodecs 的 `VideoDecoder` 解 VP9-alpha 时只给 `NV12`，
         * `frame.format` 里看不出 alpha，所以"解一帧看看"这条路不可靠。
         */
        const alphaCapable = /^vp0?[89]/.test(sourceConfig.codec);
        const wantAlpha = this.alphaOption ?? alphaCapable;

        const makeCandidate = (codec: string, alpha: boolean): VideoEncoderConfig => {
            const candidate: VideoEncoderConfig = {
                codec,
                width,
                height,
                bitrate,
                framerate: fps,
                latencyMode: "quality"
            };
            if (codec.startsWith("avc")) {
                (candidate as VideoEncoderConfig & { avc?: { format: string } }).avc = { format: "avc" };
            }
            if (alpha) {
                (candidate as VideoEncoderConfig & { alpha?: "keep" }).alpha = "keep";
            }
            return candidate;
        };

        let encoderConfig: VideoEncoderConfig | null = null;
        let keepAlpha = false;

        // 先试带 alpha 的编码器（VP8 / VP9）；一个都不支持就退回普通编码，别把视频搞没了
        if (wantAlpha) {
            for (const codec of ["vp8", "vp09.00.10.08"]) {
                const candidate = makeCandidate(codec, true);
                const support = await VideoEncoder.isConfigSupported(candidate);
                if (support.supported) {
                    encoderConfig = support.config ?? candidate;
                    keepAlpha = true;
                    break;
                }
            }
            if (!encoderConfig) {
                console.warn(
                    "[video] 这个浏览器编不出带 alpha 的 VP8/VP9（isConfigSupported 全失败），"
                    + "已退回普通编码 —— 源里的透明区域会变成黑色"
                );
            }
        }

        // H.264 Baseline（42E0）优先：桌面端普遍有硬件编码 + 硬件解码，编解都最快；
        // 而且 Baseline 没有 B 帧，天然没有重排延迟。不支持再退其它档位、最后退 VP8。
        // 注意 level 要够：720p 是 3600 宏块，Level 3.0（1E）只有 1620，会被直接拒
        const codecs = [...new Set([
            this.codec,
            "avc1.42E028", // Baseline L4.0
            "avc1.42E01F", // Baseline L3.1
            "avc1.4D4028", // Main L4.0
            "avc1.640028", // High L4.0
            "vp8"
        ])].filter(Boolean) as string[];

        for (const codec of codecs) {
            if (encoderConfig) {
                break;
            }
            const candidate = makeCandidate(codec, keepAlpha);
            const support = await VideoEncoder.isConfigSupported(candidate);
            if (support.supported) {
                encoderConfig = support.config ?? candidate;
                break;
            }
        }
        if (!encoderConfig) {
            throw new Error("没有可用的视频编码器");
        }

        let replayConfig: VideoDecoderConfig = {
            codec: encoderConfig.codec,
            codedWidth: width,
            codedHeight: height
        };
        // 反向流按 GOP 分桶，最后按 GOP 倒序拼接。
        // 分桶依据是 chunk 继承的帧时间戳（= 原始帧号），不依赖「一帧恰好一个 chunk」。
        const reverseGops: EncodedVideoChunk[][] = [];

        const canvas = typeof OffscreenCanvas !== "undefined"
            ? new OffscreenCanvas(width, height)
            : Object.assign(document.createElement("canvas"), { width, height });
        // alpha 必须开着：RGBA 视频的透明区域要靠它透出下一层
        const context = canvas.getContext("2d", { alpha: true }) as CanvasRenderingContext2D;

        let gopBuffer: VideoFrame[] = [];
        let index = 0;
        let estimated = Math.max(1, Math.round(this.duration * fps));

        const pushReverseGop = () => {
            try {
                // 倒序编码：最后一个帧做关键帧，其余做 P 帧（不建反向流的话直接丢掉）
                if (reverseEncoder) {
                    for (let i = gopBuffer.length - 1; i >= 0; i--) {
                        reverseEncoder.encode(gopBuffer[i]!, { keyFrame: i === gopBuffer.length - 1 });
                    }
                }
            } catch (error) {
                // 编码器已出错时 encode 会抛；记下来让主循环退出
                this.error = error instanceof Error ? error : new Error(String(error));
            } finally {
                // 无论如何都要把这一批帧还回去，否则它们会被 GC 掉并占住纹理
                for (const frame of gopBuffer) frame.close();
                gopBuffer = [];
            }
        };

        const forwardEncoder = new VideoEncoder({
            output: (chunk, meta) => {
                if (meta?.decoderConfig) {
                    replayConfig = meta.decoderConfig;
                    this.replayConfig = meta.decoderConfig;
                }
                this.forwardChunks.push(chunk);
                this.checkReady();
            },
            error: e => { this.error = e instanceof Error ? e : new Error(String(e)); }
        });
        // 反向流是可选的：它只为「流畅倒放 / 往回拖」服务，代价是多一个编码器、
        // 多转一倍的量。只做实时预览的话关掉能省不少。
        const reverseEncoder = this.buildReverse
            ? new VideoEncoder({
                output: chunk => {
                    const origIndex = Math.round(chunk.timestamp * US * fps);
                    const g = Math.floor(origIndex / gop);
                    while (reverseGops.length <= g) reverseGops.push([]);
                    reverseGops[g]!.push(chunk);
                },
                error: e => { this.error = e instanceof Error ? e : new Error(String(e)); }
            })
            : null;

        forwardEncoder.configure(encoderConfig);
        reverseEncoder?.configure(encoderConfig);

        const decoder = new VideoDecoder({
            output: source => {
                const i = index++;
                // 记下源帧的真实时间戳：换算「时间 → 帧号」用得上
                const pts = source.timestamp * US;
                const last = this.frameTimes[this.frameTimes.length - 1];

                if (last !== undefined && pts < last) this.framesMonotonic = false;
                this.frameTimes.push(pts);

                /*
                 * 逐帧先清空：带 alpha 的帧不会覆盖整张画布，不清的话透明区域
                 * 会留着上一帧的内容（普通视频看不出来，RGBA 视频会糊成重影）。
                 */
                context.clearRect(0, 0, width, height);
                context.drawImage(source, 0, 0, width, height);
                source.close(); // 立刻还给源解码器
                const scaled = new VideoFrame(canvas as CanvasImageSource, {
                    timestamp: Math.round(i * 1e6 / fps),
                    duration: Math.round(1e6 / fps)
                });
                try {
                    forwardEncoder.encode(scaled, { keyFrame: i % gop === 0 });
                    gopBuffer.push(scaled);
                } catch (error) {
                    // encode 抛错时这帧不能留在外面等 GC —— 立刻还回去
                    try { scaled.close(); } catch { }
                    this.error = error instanceof Error ? error : new Error(String(error));
                }
                if (gopBuffer.length >= gop) pushReverseGop();
                if (this.onProgress && (i & 31) === 0) {
                    this.onProgress(Math.min(1, i / estimated), "transcode");
                }
            },
            error: e => { this.error = e instanceof Error ? e : new Error(String(e)); }
        });
        decoder.configure(sourceConfig);

        // 背压必须把两个编码器也算上：解码比编码快得多，
        // 只压解码器的话帧会堆在编码器队列里（每帧一张完整图像，几 GB 很轻松）
        const backlogged = () => decoder.decodeQueueSize > 8
            || forwardEncoder.encodeQueueSize > 12
            || (reverseEncoder?.encodeQueueSize ?? 0) > 12;

        const startedAt = performance.now();
        const reader = this.demuxer.read("video", 0, this.duration || undefined).getReader();

        /**
         * 看门狗：一段时间没有任何新帧就当卡住了，用已经转好的部分收尾
         *
         * 实测（Designant.zip）里 94 秒的 BGA 只能读到 20.7 秒，之后
         * `reader.read()` 永远不返回 —— 没有这层保护的话整个转码挂在那儿，
         * `total` 不再增长，`transcoding` 也永远不 resolve，反向流永远建不出来。
         */
        let lastIndex = -1;
        let lastProgressAt = performance.now();
        let stalled = false;
        let wake: (() => void) | null = null;
        const stall = new Promise<void>(resolve => { wake = resolve; });

        const watchdog = setInterval(() => {
            if (index !== lastIndex) {
                lastIndex = index;
                lastProgressAt = performance.now();

                return;
            }
            if (performance.now() - lastProgressAt > TRANSCODE_STALL_MS && !stalled) {
                stalled = true;
                console.warn(`[video] 转码卡住了（已解 ${index} 帧、到 ${(this.frameTimes[index - 1] ?? 0).toFixed(2)}s，`
                    + `容器说 ${this.duration.toFixed(2)}s；队列 解码=${decoder.decodeQueueSize}`
                    + ` 正向=${forwardEncoder.encodeQueueSize} 反向=${reverseEncoder?.encodeQueueSize ?? 0}），`
                    + `用已经转好的部分继续`);
                wake?.();
            }
        }, 500);

        try {
            while (!this.error && !this.destroyed) {
                const next = await Promise.race([reader.read(), stall.then(() => null)]);

                // 卡住了
                if (!next) break;
                if (next.done) break;

                lastProgressAt = performance.now();
                decoder.decode(next.value as EncodedVideoChunk);

                while (backlogged() && !this.error && !stalled) {
                    await this.nextDequeue(decoder);
                }
                if (stalled) break;
            }
        } finally {
            clearInterval(watchdog);
        }

        try { await reader.cancel(); } catch { }

        if (gopBuffer.length) pushReverseGop();

        // flush 也可能卡住（解码器已经不动了），都带超时
        const settle = async (promise: Promise<void>, ms: number, label: string) => {
            try {
                await Promise.race([promise, sleep(ms)]);
            } catch (error) {
                console.warn(`[video] ${label} 失败`, error);
            }
        };

        await settle(decoder.flush(), FLUSH_MS, "decoder.flush");
        await settle(forwardEncoder.flush(), FLUSH_MS, "forwardEncoder.flush");
        if (reverseEncoder) await settle(reverseEncoder.flush(), FLUSH_MS, "reverseEncoder.flush");
        this.total = index;
        this.onProgress?.(1, "transcode");
        const seconds = (performance.now() - startedAt) / 1000;
        const span = (this.frameTimes[this.frameTimes.length - 1] ?? 0).toFixed(2);
        console.log(`[video] 转码完成: ${encoderConfig.codec} ${width}x${height} ${this.total} 帧,`
            + ` 源时间戳 0~${span}s (有效 ${(this.total / Math.max(Number(span), 0.01)).toFixed(1)} fps,`
            + ` 容器声明 ${this.fps.toFixed(2)} fps),`
            + ` 耗时 ${seconds.toFixed(1)}s (${(this.total / Math.max(seconds, 0.001)).toFixed(1)} fps)`);

        decoder.close();
        forwardEncoder.close();
        reverseEncoder?.close();

        // 每个桶里是「该 GOP 的帧倒序」，把桶按 GOP 倒序拼起来，
        // 才是从最后一帧往前放的流
        const expectedGops = Math.ceil(this.total / gop);
        if (reverseGops.length !== expectedGops) {
            // 分桶靠 chunk 继承帧时间戳，万一编码器没保留时间戳就会走这里
            console.warn("[video] 反向流分桶数不符:", reverseGops.length, "应为", expectedGops);
        }
        const backwardChunks: EncodedVideoChunk[] = [];
        for (let g = reverseGops.length - 1; g >= 0; g--) {
            for (const chunk of reverseGops[g]!) backwardChunks.push(chunk);
        }

        this.total = this.forwardChunks.length;
        this.markReady(); // 短视频（readyFrames = Infinity）全靠这里放行
        return { backward: this.buildReverse ? this.retimestamp(backwardChunks) : [] };
    }

    /** 把 chunk 的时间戳按流内顺序重写成严格升序 */
    private retimestamp(chunks: EncodedVideoChunk[]) {
        const step = Math.round(1e6 / this.fps);
        return chunks.map((chunk, i) => {
            // EncodedVideoChunk 没有 data 属性，只能用 copyTo 取数据
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            return new EncodedVideoChunk({
                type: chunk.type,
                timestamp: i * step,
                duration: step,
                data
            });
        });
    }

    /**
     * 等解码器消化一点（最多等 `ms` 毫秒）
     *
     * 必须带超时并且**一定把监听摘掉**：以前用 `Promise.race([等待, sleep(4)])`，
     * 走 sleep 那条路时监听器永远不会被移除，几千帧下来堆成几万个，
     * 之后每次 dequeue 都要把它们全跑一遍 —— 转码就是这么被拖死的。
     */
    private nextDequeue(decoder: VideoDecoder, ms = 8): Promise<void> {
        return new Promise<void>(resolve => {
            const target = decoder as unknown as EventTarget;
            let done = false;

            const finish = () => {
                if (done) return;
                done = true;
                target.removeEventListener("dequeue", handler);
                clearTimeout(timer);
                resolve();
            };
            const handler = () => finish();
            const timer = setTimeout(finish, ms);

            target.addEventListener("dequeue", handler);
        });
    }

    // ==== 对外接口 ====

    /**
     * 时间（秒，源视频时间轴）→ 帧号
     *
     * 优先查真实的帧时间戳表（容器里的帧率常常不靠谱）；表还不可用时退回按帧率算。
     */
    private indexAt(time: number): number {
        const times = this.frameTimes;
        // 直通模式下时间戳表是回放解码器一边解一边填的
        const ordered = this.sequential ? (this.forward?.ordered ?? true) : this.framesMonotonic;

        if (!ordered || times.length < 2) {
            return Math.max(0, Math.round(time * this.fps));
        }

        if (time <= times[0]!) return 0;

        let low = 0;
        let high = times.length - 1;
        let best = 0;

        while (low <= high) {
            const mid = (low + high) >> 1;

            if (times[mid]! <= time) {
                best = mid;
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }

        return best;
    }

    /** 记录展示请求的 orig 序列；只统计真正给渲染的那次 */
    private recordRequest(orig: number): void {
        if (this.lastRequestedOrig >= 0) {
            if (orig === this.lastRequestedOrig) {
                this.sameReq++;
            } else {
                const gap = Math.abs(orig - this.lastRequestedOrig) - 1;

                // 大跳变是 seek，不算“漏问”；只统计连续播放中的小跳号
                if (gap > 0 && gap < 100) this.skipReq += gap;
            }
        }

        this.lastRequestedOrig = orig;
    }

    /** 同步索取 time（秒）时刻的帧；`record=false` 用于 `prepare()` 的试探 */
    getFrame(time: number, record = true): VideoFrame | null {
        if (this.error) return null;

        // 正向流按需建；还没这个函数的时候 current 是空的
        this.ensureForward();

        if (!this.current) return null;

        const orig = clamp(this.indexAt(time), 0, Math.max(0, this.total - 1));

        if (record) this.recordRequest(orig);

        if (this.lastOrig >= 0 && orig !== this.lastOrig) {
            const delta = orig - this.lastOrig;

            if (Math.sign(delta) === this.direction) {
                // 顺着当前方向走，之前的反向漂移作废
                this.drift = 0;
            } else {
                this.drift += delta;

                // 超过 2 帧才切；一帧级的抖动直接忽略
                if (this.drift < -2 || this.drift > 2) {
                    this.switchDirection(delta > 0 ? 1 : -1, this.lastOrig);
                    this.drift = 0;
                }
            }
        }
        this.lastOrig = orig;

        const stream = this.current;
        const pos = stream.toPos(orig);
        // 链表覆盖不到：要么往前继续解，要么重新定位
        if (stream.needsReset(pos)) stream.resetTo(pos);

        /**
         * 「要哪一帧」和「该往哪喂」是两回事
         *
         * 直通模式下 `indexAt` 查的是**已经解出来**的帧时间戳，所以时间跑在前面时
         * `orig` 永远等于「最后一帧」。拿它当喂帧目标的话，喂帧窗口就钉在原地：
         * 解码器不再有新输入、`frameTimes` 不再增长、`orig` 也就永远不前进 ——
         * 死锁。实测卡在第 6 帧、`fed` 停在 12、`queue` 是 0。
         *
         * 所以喂帧位置按**时间**算（不受已解出多少限制），取帧还是按 `orig`。
         */
        const feed = this.sequential
            ? clamp(Math.round(time * this.fps), 0, Math.max(0, this.total - 1))
            : pos;

        stream.ensure(feed);
        // 负时间（以及 time 很小）一律给第一帧
        if (orig <= 0 && stream.first) {
            if (record) stream.recordPresentation(orig, stream.first);
            return stream.first;
        }

        /*
         * 两种取帧策略都由调用方决定：
         * - trimByRequest：只丢过期帧 + 精确取帧/回退上一帧（early 恒 0）
         * - 否则：旧的“取最接近帧”，允许拿未来帧，交给长度裁剪控制
         */
        return stream.trimByRequest
            ? stream.takeExact(orig, record)
            : stream.take(orig, record);
    }

    /**
     * 当前解码状态（排查「背景视频不动」用）
     *
     * 直接打在录制日志里，一眼能看出是「没转完 / 解不出来 / 取错了帧」哪一种。
     */
    debugState() {
        const stream = this.current;

        return {
            total: this.total,
            frameTimes: this.frameTimes.length,
            lastTs: +(this.frameTimes[this.frameTimes.length - 1] ?? 0).toFixed(2),
            ask: this.lastOrig,
            dir: this.direction,
            list: stream ? `${stream.head?.orig ?? "-"}..${stream.tail?.orig ?? "-"}` : "-",
            count: stream?.count ?? -1,
            keep: stream?.retain ?? -1,
            fed: stream?.fedUpTo ?? -1,
            decoder: stream?.decoder.state ?? "-",
            queue: stream?.decoder.decodeQueueSize ?? -1,
            resets: stream?.resets ?? -1,
            // 解码器交过来多少帧、我们关掉多少帧；两者差得远就是泄漏
            received: stream?.received ?? -1,
            closed: stream?.closed ?? -1,
            // 展示取帧统计：早于/晚于请求、连续同帧
            early: stream?.early ?? -1,
            late: stream?.late ?? -1,
            same: stream?.same ?? -1,
            dropped: stream?.dropped ?? -1,
            // 请求序列统计：重复请求 / 跳号请求
            sameReq: this.sameReq,
            skipReq: this.skipReq,
            error: this.error ? String(this.error) : null
        };
    }

    /**
     * 等整段转码（含反向流）结束
     *
     * 录制 / 离线渲染前值得先等一下：转码自己占一个解码器 + 两个编码器，
     * 和录制抢的话两边都慢（实测后台渲染只剩十几帧）。
     */
    async ready(): Promise<void> {
        if (this.transcoding) await this.transcoding;
        else await this.readyPromise;
    }

    /**
     * 等后台解码把 `time`（秒）那一帧解出来
     *
     * 解码是异步的，而取帧是同步的：不等的话 `getFrame` 只能给到「已经解出来的帧」，
     * 通常是第一帧 —— 背景视频看着就像卡住了。所以渲染前先 await 这个。
     *
     * - `budget`：最多等多少毫秒。超时就拿着现有帧凑合，卡一帧比整帧不画好
     * - 还没转到那一帧（转码还在追）时立刻返回，等也没用
     */
    async prepare(time: number, budget = 50): Promise<void> {
        if (this.error) return;

        this.ensureForward();

        const stream = this.current;

        if (!stream) return;

        // 想要哪一帧（还没截到范围内）
        const wanted = this.indexAt(time);

        // 转码还没转到这儿，等也等不到
        if (wanted >= this.total) return;

        const orig = clamp(wanted, 0, Math.max(0, this.total - 1));
        const deadline = performance.now() + budget;

        // 直通模式：帧时间戳表是**边解边填**的，`indexAt` 在追上来之前只能给出
        // 「最后一帧」，拿它判断「解好了没」永远为真。所以这里按**时间**算目标帧号，
        // 一直等到解码追到那儿（最多等 budget）。
        if (this.sequential) {
            const target = clamp(Math.round(time * this.fps), 0, Math.max(0, this.total - 1));

            while (this.frameTimes.length <= target && !this.error && performance.now() < deadline) {
                this.getFrame(time, false);
                await stream.waitFrame(8);
            }

            return;
        }

        for (let i = 0; i < 512; i++) {
            const current = this.current;

            if (!current) return;
            if (current.has(orig)) return;

            // 解码已经越过这个位置了：`take` 会给最接近的一帧，差一两帧看不出来，
            // 再等下去就是每帧白等一个 budget
            if (current.tail && current.toPos(current.tail.orig) >= current.toPos(orig)) return;

            if (performance.now() >= deadline) return;

            // 重新定位一次：这一轮 await 期间可能换了方向或者重定位过
            this.getFrame(time, false);

            // 等下一帧解出来（不是睡固定时间：定时器会被钳到 4ms，白等）
            await current.waitFrame(8);
        }
    }

    private switchDirection(dir: number, pivotOrig: number) {
        const current = this.current ?? this.ensureForward();

        if (!current) return;

        const next = dir > 0 ? this.forward : this.ensureBackward();

        // 反向流还没准备好就先继续用正向流（会退化成「给最近的帧」）
        if (!next || next === current) {
            this.direction = dir;
            return;
        }
        // 1. 收获当前链表里、新方向紧邻的那几帧
        const seeds = current.harvest(dir, pivotOrig);

        /*
         * 2. **直接关掉旧方向的解码器**，而不是留着复用。
         *
         * 硬件 H.264 解码会话有上限（常见 3 个）。两个视频各走过一次倒放后，
         * forward + backward 就是 4 个会话，超出的那个会被静默丢弃 ——
         * `state` 还是 `configured`、队列也可能非空，但永远不再吐帧。
         *
         * chunk 都还在（`forwardChunks` / `backwardChunks`），需要时
         * `ensureForward()` / `ensureBackward()` 会重新建。
         */
        if (current === this.forward) this.forward = null;
        if (current === this.backward) this.backward = null;
        current.close();

        // 3. 新方向：拿这批帧做种子，从 pivot 所在 GOP 重新开始解
        next.adopt(seeds, pivotOrig);
        this.current = next;
        this.direction = dir;
        // 换向后的第一个请求不该拿来和换向前比较
        this.lastRequestedOrig = -1;
    }

    destroy() {
        this.destroyed = true;
        this.forward?.close();
        this.backward?.close();
        this.markReady();
        try { this.demuxer.destroy(); } catch { }
    }
}

/**
 * 播放器需要的视频源接口
 *
 * 有两种实现：
 * - {@linkcode VideoRenderingSource}：WebCodecs 解码 + 重编码（快、可倒放，但**丢 alpha**）
 * - {@linkcode VideoElementSource}：`<video>` 元素直接解码（**保留 alpha**，倒放靠 seek）
 */
export interface VideoFrameSourceLike {
    /** 媒体总时长（秒） */
    readonly duration: number;
    /** 取指定时间的那一帧；没有画面时返回 null */
    getFrame(time: number): VideoFrame | null;
    /** 等某一帧解出来（异步、精确） */
    prepare(time: number): Promise<void>;
    /** 释放资源 */
    destroy?(): void;
}

/** {@linkcode VideoElementSource} 的选项 */
export interface VideoElementOptions {
    /** 允许的播放位置漂移（秒），超过才把 `currentTime` 拉回来 @default 0.2 */
    drift?: number;
}

/**
 * 用 `<video>` 元素解码的视频源 —— **只有带透明通道的视频才该用它**
 *
 * 为什么不用 WebCodecs：Chromium 的 `VideoDecoder` 解 VP9-alpha（WebM 的
 * BlockAdditions）时只给出 `NV12`，alpha 平面直接丢掉；而 `<video>` 元素的解码
 * 路径是保留 alpha 的（PZP 就是这么做的，它用的 Phaser `GameObjects.Video`
 * 本质也是 `<video>`）。代价是：
 *
 * - 不能倒放：Chromium 的 `playbackRate` 不支持负数（实测设 -1 抛
 *   `NotSupportedError`，合法下限是 0.0625），只能逐帧 seek；
 * - 没有帧级索引，快速拖动时的定位精度取决于关键帧间隔。
 *
 * 连续播放时让它自己 `play()`，只在漂移超过 `drift` 时才纠正 `currentTime`，
 * 所以正常速度下是平滑的。
 *
 * @since 3.0.0
 */
export class VideoElementSource implements VideoFrameSourceLike {
    duration = 0;
    private readonly video: HTMLVideoElement;
    private canvas: HTMLCanvasElement | null = null;
    private context: CanvasRenderingContext2D | null = null;
    /** 上一次返回的帧，下次取帧前必须关掉，否则会触发 GC 告警/卡顿 */
    private frame: VideoFrame | null = null;
    private objectUrl: string | null = null;
    private destroyed = false;
    private readonly drift: number;

    constructor(source: File | string, options: VideoElementOptions = {}) {
        this.drift = options.drift ?? 0.2;
        const video = document.createElement("video");
        video.muted = true;          // 自动播放的前提
        video.playsInline = true;
        video.preload = "auto";
        if (typeof source === "string") {
            video.src = source;
        } else {
            this.objectUrl = URL.createObjectURL(source);
            video.src = this.objectUrl;
        }
        this.video = video;
    }

    static async from(source: File | string, options: VideoElementOptions = {}) {
        const instance = new this(source, options);
        await instance.init();
        return instance;
    }

    async init() {
        const video = this.video;
        if (video.readyState >= 2) {
            this.duration = video.duration;
            return;
        }
        await new Promise<void>((resolve, reject) => {
            const onLoaded = () => {
                cleanup();
                resolve();
            };
            const onError = () => {
                cleanup();
                reject(new Error(video.error?.message ?? "video load failed"));
            };
            const cleanup = () => {
                video.removeEventListener("loadeddata", onLoaded);
                video.removeEventListener("error", onError);
            };
            video.addEventListener("loadeddata", onLoaded);
            video.addEventListener("error", onError);
        });
        this.duration = video.duration;
        // 让元素自己往下播（后面按漂移纠正位置）
        void video.play().catch(() => { });
    }

    /** 上一帧请求的时间，用来判断谱面有没有在推进 */
    private lastTarget = -1;
    /** 上一次尝试 `play()` 的时刻，避免每帧都调 */
    private lastPlayAttempt = 0;

    getFrame(time: number): VideoFrame | null {
        if (this.destroyed) return null;
        const video = this.video;
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
        const target = Math.min(Math.max(time, 0), Math.max(0, this.duration - 1e-3));
        const advanced = target > this.lastTarget + 1e-4;
        this.lastTarget = target;
        /*
         * 谱面在推进 → 让元素自己播（连续播放才平滑）；
         * 谱面停着（暂停 / 拖动中）→ 把元素也暂停，靠 seek 定位，别让它自己跑掉。
         */
        if (advanced) {
            if (video.paused && performance.now() - this.lastPlayAttempt > 500) {
                this.lastPlayAttempt = performance.now();
                void video.play().catch(() => { });
            }
        } else if (!video.paused) {
            video.pause();
        }
        /*
         * 只在漂移过大、且**当前没有在 seek** 时才纠正位置。
         * seek 途中再设 currentTime 会把它打断重来，表现就是"隔几秒才闪一帧"。
         */
        if (!video.seeking && Math.abs(video.currentTime - target) > this.drift) {
            video.currentTime = target;
        }
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            this.canvas = canvas;
            this.context = canvas.getContext("2d", { alpha: true }) as CanvasRenderingContext2D;
        }
        const ctx = this.context!;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.filter = "none";
        ctx.globalCompositeOperation = "source-over";
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(video, 0, 0, w, h);
        this.frame?.close();
        this.frame = new VideoFrame(this.canvas!, {
            timestamp: Math.round(target * 1e6),
            // 透明区域必须保留，否则会变成黑块
            alpha: "keep"
        });
        return this.frame;
    }

    /** 精确定位（暂停 / 拖进度条时用） */
    async prepare(time: number): Promise<void> {
        if (this.destroyed) return;
        const video = this.video;
        const target = Math.min(Math.max(time, 0), Math.max(0, this.duration - 1e-3));
        if (Math.abs(video.currentTime - target) < 1e-3) return;
        await new Promise<void>(resolve => {
            const done = () => {
                video.removeEventListener("seeked", done);
                resolve();
            };
            video.addEventListener("seeked", done);
            video.currentTime = target;
            // 有的实现 seek 到同一帧不触发 seeked，兜个底
            setTimeout(done, 500);
        });
    }

    destroy() {
        this.destroyed = true;
        try { this.video.pause(); } catch { /* 忽略 */ }
        this.video.removeAttribute("src");
        try { this.video.load(); } catch { /* 忽略 */ }
        try { this.frame?.close(); } catch { /* 忽略 */ }
        this.frame = null;
        if (this.objectUrl) {
            URL.revokeObjectURL(this.objectUrl);
            this.objectUrl = null;
        }
    }
}

/**
 * 探测视频到底有没有透明像素
 *
 * WebCodecs 那条路看不出 alpha（解出来是 NV12），所以只能真解码再读像素：
 * 用 `<video>` 定位到几个时间点，画到小画布上读 `ImageData`，只要有一个像素的
 * alpha < 250 就算"带透明"。
 *
 * @returns 探测失败一律返回 `false`（走 WebCodecs 快路径）
 */
export async function probeTransparency(source: File | Blob | string): Promise<boolean> {
    /*
     * 只看**容器**，不读像素。
     *
     * 之前那版是把 `<video>` 画到画布上再 `getImageData`，在 Tauri 的 asset 协议下
     * 会因为跨源把画布污染，`getImageData` 直接抛 `SecurityError`，于是永远判成
     * "没有透明"（kum 的 siren.webm 就是这样被漏掉的）。
     *
     * WebM 的 alpha 由 Tracks 里的 `AlphaMode = 1` 声明（EBML id 0x53C0），
     * 字节序列是 `53 C0 81 01`，就在文件头部 —— 读 1MB 扫一遍即可，也不会被污染。
     */
    const head = await readHead(source);
    if (!head) {
        return false;
    }
    return webmDeclaresAlpha(head);
}

/** 读文件开头 1MB（字符串源用 Range 请求） */
async function readHead(source: File | Blob | string): Promise<Uint8Array | null> {
    try {
        if (typeof source === "string") {
            const response = await fetch(source, { headers: { Range: "bytes=0-1048575" } });
            if (!response.ok) return null;
            return new Uint8Array(await response.arrayBuffer());
        }
        return new Uint8Array(await source.slice(0, 1 << 20).arrayBuffer());
    } catch {
        return null;
    }
}

/**
 * WebM 容器里有没有声明 `AlphaMode = 1`
 *
 * EBML 元素 `AlphaMode`（0x53C0）长度为 1、值为 1 时，字节就是 `53 C0 81 01`。
 * 同时检查 EBML 头（`1A 45 DF A3`），避免把别的格式误判成"WebM 但没有 alpha"。
 */
function webmDeclaresAlpha(head: Uint8Array): boolean {
    const isEbml = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    if (!isEbml) {
        // mp4 / mov 这些容器带不了 alpha（H.264 没有透明通道）
        return false;
    }
    const limit = Math.min(head.length - 3, 1 << 20);
    for (let i = 0; i < limit; i++) {
        if (head[i] === 0x53 && head[i + 1] === 0xc0 && head[i + 2] === 0x81 && head[i + 3] === 0x01) {
            return true;
        }
    }
    return false;
}

/**
 * 按「有没有透明通道」自动挑实现
 *
 * - 有透明像素 → {@linkcode VideoElementSource}（保住 alpha，代价是不能倒放）
 * - 没有 → {@linkcode VideoRenderingSource}（WebCodecs 快路径）
 *
 * 只对 `vp8` / `vp09` 这类**可能**带 alpha 的源才值得探测：探测本身要解一帧，
 * 普通 mp4 直接走快路径。
 */
export async function createVideoSource(
    source: File | string,
    options: VideoSourceOptions = {}
): Promise<VideoFrameSourceLike> {
    const name = typeof source === "string" ? source : source.name;
    /*
     * **不看文件名**：上游（KPA）把拿到的任何视频都包成一个叫 `file.mp4` 的 File，
     * 按扩展名筛会把所有 webm 都当成 mp4 直接跳过探测。容器探测本身只读 1MB
     * 文件头，代价可以忽略。
     */
    if (await probeTransparency(source)) {
        /*
         * 透明视频只有 `<video>` 能解出 alpha；而 `<video>` 的 seek / 倒放很差。
         * 所以先立刻可看（`<video>`），再在后台换成「颜色 + 遮罩」的 WebCodecs 源。
         *
         * 遮罩有两个来源：
         * - `options.mask`：后端 ffmpeg 预生成并缓存的灰度视频（首选，秒开）
         * - 没给：自己抓一遍帧生成（耗时约等于视频时长）
         */
        console.info(`[video] ${name} 带透明通道，先用 <video> 解码（可正常显示 alpha）`);
        const element = await VideoElementSource.from(source, { drift: options.videoDrift });
        const mode = options.alphaMode ?? "auto";

        const build = async () => {
            if (options.mask) {
                console.info(`[video] ${name} 使用预生成的遮罩视频`);
                return MaskedVideoSource.fromMask(source, options.mask, options);
            }
            console.info(`[video] ${name} 没有预生成遮罩，开始抓帧预处理…`);
            return MaskedVideoSource.fromCapture(source, { onProgress: options.alphaProgress });
        };

        if (mode === "element") {
            return element;
        }
        if (mode === "preprocess") {
            const masked = await build();
            if (masked) {
                console.info(`[video] ${name} 预处理完成，走 WebCodecs + 遮罩合成`);
                element.destroy?.();
                return masked;
            }
            console.warn(`[video] ${name} 预处理失败，继续用 <video> 直接播放`);
            return element;
        }

        // `auto`：先给调用方一个能用的源，遮罩流好了再在内部无缝切过去
        const upgradable = new UpgradableVideoSource(element);
        void build()
            .then(masked => {
                if (masked) {
                    console.info(`[video] ${name} 遮罩流就绪，切换到 WebCodecs 合成`);
                    upgradable.upgrade(masked);
                }
            })
            .catch(error => console.warn(`[video] ${name} 遮罩流生成失败，继续用 <video>`, error));
        return upgradable;
    }
    return VideoRenderingSource.from(source, options);
}

/** 一次预处理（rVFC 抓帧）产出的东西 */
export interface CapturedVideo {
    /** 颜色流 */
    colorChunks: EncodedVideoChunk[];
    colorConfig: VideoDecoderConfig;
    /** 遮罩流（亮度 = alpha） */
    maskChunks: EncodedVideoChunk[];
    maskConfig: VideoDecoderConfig;
    /** 秒 */
    duration: number;
    /** 估算帧率（帧数 / 时长） */
    fps: number;
    /** 帧数 */
    total: number;
    width: number;
    height: number;
}

/**
 * 用 `<video>` 当解码器，把「颜色 + alpha」抓成两条可随机访问的编码流
 *
 * 这是唯一能既保住 alpha、又拿回帧级 seek / 倒放的路子：WebCodecs 的
 * `VideoDecoder` 解 VP9-alpha 只给 `NV12`（alpha 在解码阶段就没了），而
 * `<video>` 元素解出来的帧是带 alpha 的 —— 那就用它解一遍，把 alpha 抓成
 * 独立的灰度流，之后回放完全走 WebCodecs。
 *
 * 抓帧用 `requestVideoFrameCallback`：它按**呈现帧**回调，`meta.mediaTime`
 * 就是这一帧的媒体时间，不需要猜帧号。
 *
 * 代价是**一次性的**：耗时约等于视频时长 + 编码时间，因此调用方应该缓存结果。
 *
 * @returns 抓不到（没有 alpha 滤镜支持、加载失败等）时返回 `null`
 */
export async function captureTransparentVideo(
    source: File | string,
    options: {
        /** 进度回调，0~1 */
        onProgress?: (percent: number) => void;
        /** 关键帧间隔（帧） @default 10 */
        gopSize?: number;
    } = {}
): Promise<CapturedVideo | null> {
    if (typeof document === "undefined" || !ensureAlphaFilters()) {
        return null;
    }
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    let objectUrl: string | null = null;
    if (typeof source === "string") {
        video.src = source;
    } else {
        objectUrl = URL.createObjectURL(source);
        video.src = objectUrl;
    }
    const cleanup = () => {
        try { video.pause(); } catch { /* 忽略 */ }
        video.removeAttribute("src");
        try { video.load(); } catch { /* 忽略 */ }
        if (objectUrl) URL.revokeObjectURL(objectUrl);
    };

    try {
        await new Promise<void>((resolve, reject) => {
            if (video.readyState >= 2) return resolve();
            video.addEventListener("loadeddata", () => resolve(), { once: true });
            video.addEventListener("error", () => reject(new Error("load")), { once: true });
        });
        const width = video.videoWidth;
        const height = video.videoHeight;
        const duration = video.duration;
        if (!width || !height || !Number.isFinite(duration) || duration <= 0) {
            return null;
        }

        const colorChunks: EncodedVideoChunk[] = [];
        const maskChunks: EncodedVideoChunk[] = [];
        let colorConfig: VideoDecoderConfig | null = null;
        let maskConfig: VideoDecoderConfig | null = null;

        // 选一个能用的编码器（和 transcode 里同一套优先级）
        const candidates = ["avc1.42E028", "avc1.42E01F", "avc1.4D4028", "avc1.640028", "vp8"];
        let encoderConfig: VideoEncoderConfig | null = null;
        for (const codec of candidates) {
            const candidate: VideoEncoderConfig = {
                codec, width, height, bitrate: 4_000_000,
                framerate: 60, latencyMode: "quality"
            };
            if (codec.startsWith("avc")) {
                (candidate as VideoEncoderConfig & { avc?: { format: string } }).avc = { format: "avc" };
            }
            const support = await VideoEncoder.isConfigSupported(candidate);
            if (support.supported) {
                encoderConfig = support.config ?? candidate;
                break;
            }
        }
        if (!encoderConfig) {
            return null;
        }

        const makeEncoder = (
            onChunk: (chunk: EncodedVideoChunk) => void,
            onConfig: (config: VideoDecoderConfig) => void
        ) => new VideoEncoder({
            output: (chunk, meta) => {
                if (meta?.decoderConfig) onConfig(meta.decoderConfig);
                onChunk(chunk);
            },
            error: () => { /* 出错时上层会因 chunks 为空而退回 */ }
        });

        const colorEncoder = makeEncoder(
            chunk => colorChunks.push(chunk),
            config => { colorConfig = config; }
        );
        const maskEncoder = makeEncoder(
            chunk => maskChunks.push(chunk),
            config => { maskConfig = config; }
        );
        colorEncoder.configure(encoderConfig);
        maskEncoder.configure({
            ...encoderConfig,
            bitrate: Math.max(400_000, Math.round((encoderConfig.bitrate ?? 4_000_000) * 0.4))
        });

        const colorCanvas = document.createElement("canvas");
        colorCanvas.width = width;
        colorCanvas.height = height;
        const colorCtx = colorCanvas.getContext("2d", { alpha: true }) as CanvasRenderingContext2D;
        const maskCanvas = document.createElement("canvas");
        maskCanvas.width = width;
        maskCanvas.height = height;
        const maskCtx = maskCanvas.getContext("2d", { alpha: true }) as CanvasRenderingContext2D;

        const gop = Math.max(1, options.gopSize ?? 10);
        const frameDuration = 1e6 / 60;
        let index = 0;

        await new Promise<void>(resolve => {
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                resolve();
            };
            const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
                if (settled) return;
                const timestamp = Math.round(meta.mediaTime * 1e6);
                // 颜色
                colorCtx.clearRect(0, 0, width, height);
                colorCtx.drawImage(video, 0, 0, width, height);
                const colorFrame = new VideoFrame(colorCanvas, { timestamp, duration: frameDuration, alpha: "keep" });
                colorEncoder.encode(colorFrame, { keyFrame: index % gop === 0 });
                colorFrame.close();
                // 遮罩：alpha → 亮度
                maskCtx.clearRect(0, 0, width, height);
                maskCtx.filter = `url(#${ALPHA_TO_LUMA_FILTER})`;
                maskCtx.drawImage(video, 0, 0, width, height);
                maskCtx.filter = "none";
                const maskFrame = new VideoFrame(maskCanvas, { timestamp, duration: frameDuration });
                maskEncoder.encode(maskFrame, { keyFrame: index % gop === 0 });
                maskFrame.close();

                index++;
                options.onProgress?.(Math.min(1, meta.mediaTime / duration));

                // 编码器堵了就等一等，别让帧堆在内存里
                if (colorEncoder.encodeQueueSize > 24) {
                    video.pause();
                    const resume = () => {
                        if (settled) return;
                        if (colorEncoder.encodeQueueSize > 8) {
                            setTimeout(resume, 30);
                        } else {
                            void video.play().catch(() => { });
                        }
                    };
                    setTimeout(resume, 30);
                }

                if (meta.mediaTime >= duration - 1e-3) {
                    finish();
                    return;
                }
                video.requestVideoFrameCallback(onFrame);
            };
            video.addEventListener("ended", finish, { once: true });
            video.requestVideoFrameCallback(onFrame);
            void video.play().catch(() => finish());
        });

        await colorEncoder.flush().catch(() => { });
        await maskEncoder.flush().catch(() => { });
        colorEncoder.close();
        maskEncoder.close();

        if (!colorConfig || !maskConfig || colorChunks.length === 0 || maskChunks.length === 0) {
            return null;
        }
        options.onProgress?.(1);

        return {
            colorChunks,
            colorConfig,
            maskChunks,
            maskConfig,
            duration,
            fps: Math.max(1, Math.round(colorChunks.length / duration)),
            total: colorChunks.length,
            width,
            height
        };
    } catch {
        return null;
    } finally {
        cleanup();
    }
}

/**
 * 用「颜色 + 遮罩」两条预编码流回放的视频源
 *
 * 帧级索引、可倒放（只有正向流，倒退靠就近帧），alpha 靠合成：
 * 遮罩是一张灰度图（亮度 = 原来的 alpha），回放时用 `lumaToAlpha` 滤镜还原成
 * alpha 再 `destination-in` 乘到颜色层上。
 *
 * @since 3.0.0
 */
/**
 * 把「已编好的 chunk 序列」包成一个视频源
 *
 * 抓帧生成的双流只在内存里，没有容器文件，所以不能交给 {@linkcode VideoRenderingSource}
 * 去 demux；这里直接把它当成一条可随机访问的帧流。
 */
class ChunkVideoSource implements VideoFrameSourceLike {
    readonly duration: number;
    private readonly stream: DirStream;

    constructor(
        chunks: EncodedVideoChunk[],
        config: VideoDecoderConfig,
        private readonly total: number,
        private readonly fps: number,
        duration: number,
        window = 12,
    ) {
        this.duration = duration;
        this.stream = new DirStream(false, chunks, total, 10, fps, window, config,
            error => console.warn("[video] 颜色流解码失败", error));
    }

    getFrame(time: number): VideoFrame | null {
        const orig = Math.min(Math.max(Math.round(time * this.fps), 0), Math.max(0, this.total - 1));
        if (this.stream.needsReset(orig)) this.stream.resetTo(orig);
        this.stream.ensure(orig);
        return this.stream.take(orig);
    }

    async prepare(time: number) {
        this.getFrame(time);
    }

    destroy() {
        this.stream.close();
    }
}


/** `Blob` 不是 `File` 时包一层，web-demuxer 只认 `File` / URL */
function toFileInput(source: Blob | File | string, name = "video.mp4"): File | string {
    if (typeof source === "string" || source instanceof File) {
        return source;
    }
    return new File([source], name, { type: source.type || "video/mp4" });
}


/**
 * 读一个**预生成的遮罩视频**（灰度，亮度 = alpha）
 *
 * 后端可以用 `ffmpeg -vf alphaextract` 从透明视频里抽出 alpha 存成普通 mp4，
 * 播放器这边 demux 成 chunk 流直接喂解码器 —— 不需要再把源播一遍去抓帧。
 */
async function loadMaskVideo(mask: Blob | File | string): Promise<{
    chunks: EncodedVideoChunk[];
    config: VideoDecoderConfig;
    fps: number;
    total: number;
} | null> {
    const demuxer = new WebDemuxer({
        wasmFilePath: wasmPath === undefined ? undefined : absoluteWasmPath(wasmPath)
    });
    // WebDemuxer.load 只认 File / URL，Blob 先包一层
    try {
        await demuxer.load(toFileInput(mask, "mask.mp4"));
        const info = await demuxer.getMediaInfo();
        const config = await demuxer.getDecoderConfig("video") as VideoDecoderConfig;
        const stream = await demuxer.getMediaStream("video");
        const [num, den] = String(stream.avg_frame_rate || stream.r_frame_rate || "").split("/").map(Number);
        const fps = (num && den) ? num / den : 60;
        const chunks: EncodedVideoChunk[] = [];
        const reader = demuxer.read("video", 0, info.duration || undefined).getReader();
        for (; ;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value as EncodedVideoChunk);
        }
        if (!chunks.length) {
            console.warn("[video] 遮罩视频里没有可用的视频帧");
            return null;
        }
        return { chunks, config, fps, total: chunks.length };
    } catch (error) {
        console.warn("[video] 遮罩视频读取失败", error);
        return null;
    } finally {
        try { demuxer.destroy(); } catch { /* 忽略 */ }
    }
}

/**
 * 「先能看，再变好」的透明视频源
 *
 * 透明视频只有 `<video>` 能解出 alpha，但 `<video>` 的 seek / 倒放很差；
 * WebCodecs + 遮罩那条路又快又准，却要先花一遍时间预处理。
 *
 * 这个类把两件事合在一起：创建时立刻用 `<video>` 播，后台默默生成遮罩流，
 * 好了之后在**下一帧**无缝换过去 —— 调用方拿到的是一个稳定的源对象，
 * 不需要监听回调、也不需要自己替换引用。
 *
 * ```ts
 * const video = await createVideoSource(file);      // 已经是这个类
 * video.stage;                                      // "element" → "masked"
 * ```
 *
 * @since 3.0.0
 */
export class UpgradableVideoSource implements VideoFrameSourceLike {
    /** 当前阶段：`element` = `<video>` 直出（有 alpha，倒放慢），`masked` = 遮罩合成（快、可倒放） */
    stage: "element" | "masked" = "element";
    private active: VideoFrameSourceLike;
    private pending: VideoFrameSourceLike | null = null;
    private disposed = false;

    constructor(initial: VideoFrameSourceLike) {
        this.active = initial;
    }

    get duration() {
        return this.active.duration;
    }

    getFrame(time: number): VideoFrame | null {
        this.swapIfReady();
        return this.active.getFrame(time);
    }

    async prepare(time: number) {
        this.swapIfReady();
        await this.active.prepare?.(time);
    }

    destroy() {
        this.disposed = true;
        this.active.destroy?.();
        this.pending?.destroy?.();
        this.pending = null;
    }

    /**
     * 换到准备好的实现（内部用）
     *
     * 不在调用当时就换，而是等下一次 `getFrame` —— 上一帧可能已经被播放器
     * 拿去画了，立刻销毁旧源会撞上"帧正在被使用"。
     */
    upgrade(next: VideoFrameSourceLike) {
        if (this.disposed) {
            next.destroy?.();
            return;
        }
        this.pending = next;
    }

    private swapIfReady() {
        const next = this.pending;
        if (!next) return;
        this.pending = null;
        const previous = this.active;
        this.active = next;
        this.stage = "masked";
        previous.destroy?.();
    }
}

export class MaskedVideoSource implements VideoFrameSourceLike {
    readonly duration: number;
    private canvas: HTMLCanvasElement | null = null;
    private context: CanvasRenderingContext2D | null = null;
    private frame: VideoFrame | null = null;

    /**
     * @param color 颜色流（可以来自抓帧编码，也可以是普通的 WebCodecs 视频源）
     * @param mask 遮罩流的解码器（亮度 = alpha）
     * @param maskFps 遮罩流的帧率，用来把时间换算成帧号
     * @param maskTotal 遮罩流的帧数
     */
    constructor(
        private readonly color: VideoFrameSourceLike,
        private readonly mask: DirStream,
        private readonly maskFps: number,
        private readonly maskTotal: number,
    ) {
        this.duration = color.duration;
    }

    /**
     * 抓帧生成遮罩：`<video>` 播一遍，颜色与 alpha 各编一条流
     *
     * 耗时约等于视频时长，适合**没有预生成遮罩**的时候兜底。
     */
    static async fromCapture(source: File | string, options: {
        onProgress?: (percent: number) => void;
    } = {}) {
        const captured = await captureTransparentVideo(source, options);
        if (!captured) return null;
        const onError = (error: Error) => console.warn("[video] 颜色流解码失败", error);
        const color = new ChunkVideoSource(
            captured.colorChunks, captured.colorConfig, captured.total, captured.fps, captured.duration,
        );
        const mask = new DirStream(false, captured.maskChunks, captured.total, 10,
            captured.fps, 12, captured.maskConfig, onError);
        return new MaskedVideoSource(color, mask, captured.fps, captured.total);
    }

    /**
     * 用**预生成的遮罩**（后端 ffmpeg `alphaextract` 出来的灰度视频）
     *
     * 好处是不用再把源播一遍去抓帧：颜色走普通 WebCodecs 转码（硬件编码，
     * 比抓帧快一个数量级），遮罩视频直接 demux 成 chunk 流。KPA 可以把这个
     * 遮罩文件缓存到磁盘，第二次打开就是秒开。
     */
    static async fromMask(
        source: File | string,
        mask: Blob | File | string,
        options: VideoSourceOptions = {},
    ) {
        /*
         * 合成要靠 `ctx.filter = url(#lumaToAlpha)` 把遮罩的亮度还原成 alpha，
         * 而那两个 SVG 滤镜是在 `ensureAlphaFilters()` 里挂到文档上的。
         * 只有抓帧那条路调过它 —— 走预生成遮罩时如果不补这一步，`filter` 指向
         * 一个不存在的 id，浏览器会**静默忽略**它（等于 filter: none），
         * `destination-in` 就退化成"用不透明遮罩乘一遍"，画面全程不透明。
         */
        if (!ensureAlphaFilters()) {
            console.warn("[video] 环境不支持 canvas 滤镜，无法用遮罩还原透明通道");
            return null;
        }
        // 颜色流本来就不需要 alpha（透明度由遮罩提供），别再去试 VP8-alpha 编码
        const color = await VideoRenderingSource.from(source, { ...options, alpha: false });
        const loaded = await loadMaskVideo(mask);
        if (!loaded) {
            color.destroy?.();
            return null;
        }
        const onError = (error: Error) => console.warn("[video] 遮罩流解码失败", error);
        const stream = new DirStream(false, loaded.chunks, loaded.total, 10,
            loaded.fps, 12, loaded.config, onError);
        console.info(`[video] 遮罩流：${loaded.total} 帧 @ ${loaded.fps.toFixed(2)}fps，`
            + `${loaded.config.codec}`);
        return new MaskedVideoSource(color, stream, loaded.fps, loaded.total);
    }

    getFrame(time: number): VideoFrame | null {
        const color = this.color.getFrame(time);
        if (!color) return null;
        const orig = Math.min(Math.max(Math.round(time * this.maskFps), 0), Math.max(0, this.maskTotal - 1));
        if (this.mask.needsReset(orig)) this.mask.resetTo(orig);
        this.mask.ensure(orig);
        const mask = this.mask.take(orig);
        return mask ? this.compose(color, mask) : color;
    }

    /** 颜色流要先把帧喂进去，遮罩同步喂一份 */
    async prepare(time: number) {
        await this.color.prepare?.(time);
        this.getFrame(time);
    }

    destroy() {
        this.color.destroy?.();
        this.mask.close();
        try { this.frame?.close(); } catch { /* 忽略 */ }
        this.frame = null;
    }

    /** 颜色帧 + 遮罩帧 → 带 alpha 的合成帧 */
    private compose(color: VideoFrame, mask: VideoFrame): VideoFrame {
        /*
         * 兜底：滤镜必须真实存在，否则 `filter` 会被静默忽略、`destination-in`
         * 变成"不透明遮罩乘一遍"，结果是完全不透明（而且没有任何报错）。
         */
        if (!ensureAlphaFilters()) {
            return color;
        }
        const w = color.displayWidth;
        const h = color.displayHeight;
        if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            this.canvas = canvas;
            this.context = canvas.getContext("2d", { alpha: true }) as CanvasRenderingContext2D;
        }
        const ctx = this.context!;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.filter = "none";
        ctx.globalCompositeOperation = "source-over";
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(color, 0, 0, w, h);
        ctx.globalCompositeOperation = "destination-in";
        ctx.filter = `url(#${LUMA_TO_ALPHA_FILTER})`;
        ctx.drawImage(mask, 0, 0, w, h);
        ctx.filter = "none";
        ctx.globalCompositeOperation = "source-over";
        this.frame?.close();
        this.frame = new VideoFrame(this.canvas!, { timestamp: color.timestamp, alpha: "keep" });
        return this.frame;
    }
}


export { VideoRenderingSource as VideoFrameSource };

/// #enddeclaration
