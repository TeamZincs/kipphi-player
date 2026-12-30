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
// #begin(default,simulator)
import { AudioProcessor } from "./audio";
// #end
import { Tinter } from "./tinter";
import { drawLine, innerProduct, rgb, rgba } from "./util";
import { Coordinate, identity, Matrix33 } from "./matrix";
import { drawNthFrame, Images } from "./image";
import { type Vector } from "./util";
import { NOTE_HEIGHT, NOTE_WIDTH, PLAY_HOLD_TAIL } from "./constants";

/* #only(simulator) {
// ===================== 可玩模式（判定） =====================
// Player 本身是纯 autoplay，可玩的部分全部塞进这段条件编译块里：
// 判定状态、输入、准备场景。谱面（Note / JudgeLine）只读，
// 任何判定结果都只写进 PlayState，不回写谱面模型。

export type PlayGrade = "perfect" | "good" | "miss";
export type PlayKind = "tap" | "hold" | "flick" | "drag";

interface PlayTarget {
    note: Note;
    line: JudgeLine;
    kind: PlayKind;
    // 判定时刻（毫秒）
    timeMs: number;
    // hold 的结束时刻（毫秒），非 hold 与 timeMs 相同
    endMs: number;
    isHold: boolean;
}

// 尾巴判定的 hold：头判过了、还没结算
interface PlayHold {
    target: PlayTarget;
    // 头判出来的等级，尾巴结算时用它
    grade: PlayGrade;
    // 头判定时的偏差（毫秒），尾巴结算成功才记进偏移统计
    deltaMs: number;
    // 已经连续多少帧没有手按在判定带里。中间换手断一帧不算断，超过 1 帧才判 miss
    released: number;
    // 下一次持续打击特效的拍数（每拍两个 → 半拍一个）
    nextEffectBeats: number;
}

// hold 末尾的豁免时长在 constants.ts（PLAY_HOLD_TAIL）

// Phigros 是**垂直判定**：以音符所在的那条轴线为中心，一条无限长的带状区域都能判，
const PLAY_BAND_HALF = 150;

// 打击偏移直方图：8ms 一桶、共 40 个桶，覆盖 [-160, 160)
// 桶是**左闭右开** `[k*8, (k+1)*8)`：0 刻度正好落在 -1 和 0 两桶之间，
// 而不是某一组的中心（否则会出现一个「以 0 为中心」的白条）
const PLAY_HIT_BUCKET_MS = 8;
const PLAY_HIT_BUCKETS = 40;

function playHitBucket(deltaMs: number): number {
    const half = PLAY_HIT_BUCKETS / 2;

    return Math.max(-half, Math.min(half - 1, Math.floor(deltaMs / PLAY_HIT_BUCKET_MS)));
}

interface PlayHit {
    // 标准坐标
    x: number;
    y: number;
    // 该冒出来的时刻（秒，渲染时间轴）。提前判掉的 flick / drag 会排在音符自己的时刻
    at: number;
    size: number;
    // 染色：Good 用资源包里的 colorGood
    tint: number;
    // 是否用 Good 版贴图。hold 只有头那一下可能是 good，后面的持续特效一律 false
    good: boolean;
    // 打击特效的 z（PZP 的 zIndexHitEffects，没设置就是 HIT_EFFECT_LAYER）
    z: number;
}

// 排期播放的打击音：提前判掉的 flick / drag 用
interface PlaySound {
    // 该响的时刻（秒，渲染时间轴）
    at: number;
    type: NoteType;
    beats: number;
}

interface PlayTouch {
    id: number;
    // 标准坐标（1350 宽那一套）
    x: number;
    y: number;
    // 速度：标准坐标/秒
    speed: number;
    lastX: number;
    lastAt: number;
    // 超过阈值才有 flick 资格
    armed: boolean;
    // 本次加速的资格已经用掉，回落之后才会恢复
    used: boolean;
    // 这个触点已经判掉一个 tap / hold 头 / flick 了，抬起来之前不再判
    consumed: boolean;
    // 出现过多少帧。tap / hold 只在第 0 帧有机会（按下那一下）
    frames: number;
}

export interface PlayState {
    // 只读谱面的外面挂的全部状态
    judged: Map<Note, PlayGrade>;
    // 头判过、等尾巴的 hold
    holding: Map<Note, PlayHold>;
    touches: Map<number, PlayTouch>;

    targets: PlayTarget[];
    settled: Set<PlayTarget>;
    cursor: number;
    // 索引是按哪个 chart 建的：换谱面（receive）之后要重建
    builtFor: Chart | null;

    // 还没消失的打击特效
    hitEffects: PlayHit[];

    // 排期到点的打击音（提前判掉的 flick / drag）
    sounds: PlaySound[];

    // 打击偏移直方图：桶号（8ms 一桶）→ 次数，结算时画出来
    offsetHistogram: Map<number, number>;

    perfect: number;
    good: number;
    miss: number;
    combo: number;
    maxCombo: number;
    // 分数，公式见 playUpdateScore
    score: number;

    perfectMs: number;
    goodMs: number;
    flickSpeed: number;

    // 准备场景：还没点「开始」
    ready: boolean;
    // 暂停中（双击画布进入）
    paused: boolean;
    // 继续之后要重播到这一刻（毫秒）：这之前的 note 不判、半透明，屏幕上显示倒计时
    rewindUntilMs: number;
    // 双击检测
    lastTapAt: number;
    lastTapX: number;
    lastTapY: number;
    // 当前这一帧的按钮命中区（画布像素），由 overlay 绘制时填
    buttons: { id: string; x: number; y: number; w: number; h: number }[];
    // 谱面 UI 那个暂停图标的矩形（画布像素），渲染时按真实变换算出来
    pauseRect: { x: number; y: number; w: number; h: number } | null;
}

export function createPlayState(
    perfectMs = 80,
    goodMs = 160,
    flickSpeed = 2200,
): PlayState {
    return {
        judged: new Map(),
        holding: new Map(),
        touches: new Map(),
        targets: [],
        settled: new Set(),
        cursor: 0,
        builtFor: null,
        hitEffects: [],
        sounds: [],
        offsetHistogram: new Map(),
        perfect: 0,
        good: 0,
        miss: 0,
        combo: 0,
        maxCombo: 0,
        score: 0,
        perfectMs,
        goodMs,
        flickSpeed,
        ready: false,
        paused: false,
        rewindUntilMs: 0,
        lastTapAt: 0,
        lastTapX: 0,
        lastTapY: 0,
        buttons: [],
        pauseRect: null,
    };
}

const PLAY_KIND: Record<number, PlayKind> = {
    [NoteType.tap]: "tap",
    [NoteType.hold]: "hold",
    [NoteType.flick]: "flick",
    [NoteType.drag]: "drag",
};

// 摊平谱面里的所有音符，按时间排序。只读，不改 Note 一个字段
function playBuildIndex(player: Player): void {
    const state = player.playState;
    const chart = player.chart;

    state.targets.length = 0;
    state.settled.clear();
    state.cursor = 0;

    if (!chart) return;

    // `TC` 只有 `toBeats`，TimeT → 秒要走谱面自己的 TimeCalculator
    const tc = chart.timeCalculator;
    // 同一条 hold 可能同时挂在 nnLists / hnLists 里，按音符去重：
    // 一个音符只能算一份物量（否则分数分母、combo 总数都会虚高）
    const seen = new Set<Note>();

    for (const line of chart.judgeLines) {
        for (const holds of [false, true]) {
            const lists = holds ? line.hnLists : line.nnLists;

            for (const list of lists.values()) {
                let node = list.head.next as any;

                while (node && node.type !== NodeType.TAIL) {
                    const notes: Note[] | undefined = node.notes;

                    if (notes) {
                        for (const note of notes) {
                            if (seen.has(note)) continue;
                            // 假音符只用来表演，不参与判定、也不该进物量
                            if (note.isFake) continue;

                            const kind = PLAY_KIND[note.type];

                            if (kind) {
                                seen.add(note);
                                state.targets.push({
                                    note,
                                    line,
                                    kind,
                                    timeMs: tc.toSeconds(TC.toBeats(note.startTime)) * 1000,
                                    endMs: tc.toSeconds(TC.toBeats(note.endTime)) * 1000,
                                    isHold: holds,
                                });
                            }
                        }
                    }

                    node = node.next;
                }
            }
        }
    }

    state.targets.sort((a, b) => a.timeMs - b.timeMs);
}

// 音符头落在标准坐标系的哪一点
//
// 和 autoplay 的打击特效算法保持一致：带上音符自己的 `yOffset`（有 yOffset 的音符
// 画在判定线上方/下方若干距离，特效不能还压在判定线上），位置用
// `calculateLineMatrix` 算 —— 它和打击特效图层的 `baseMatrix` 是同一套坐标。
function playNotePoint(
    player: Player,
    target: PlayTarget,
    beats = TC.toBeats(target.note.startTime),
): { x: number; y: number } {
    const note = target.note;
    const yo = note.yOffset * (note.above ? 1 : -1);
    const point = new Coordinate(note.positionX, yo).mul(
        player.calculateLineMatrix(target.line, beats),
    );

    return { x: point.x, y: point.y };
}

// 触点换到判定线的局部坐标（判定圆的旋转、翻转都跟着线走）
function playTouchLocal(target: PlayTarget, touch: PlayTouch): { x: number; y: number } | null {
    const matrix = target.line.renderMatrix;

    if (!matrix) return null;

    const local = new Coordinate(touch.x, touch.y).mul(matrix.invert());

    return { x: local.x, y: local.y };
}

// **判定范围**：只看横向 —— Phigros 是垂直判定，以音符所在轴线为中心的无限长带状区域
function playNoteDistance(target: PlayTarget, touch: PlayTouch): number {
    const local = playTouchLocal(target, touch);

    if (!local) {
        return Math.abs(target.line.transformedX + target.note.positionX - touch.x);
    }

    return Math.abs(local.x - target.note.positionX);
}

// **优先级**：x、y 都算。同一条带里可能有多个音符（比如上下分布的两条线），
// 谁更近按二维距离排，而不是只看横向
function playNotePriority(target: PlayTarget, touch: PlayTouch): number {
    const local = playTouchLocal(target, touch);

    if (!local) {
        return Math.hypot(
            target.line.transformedX + target.note.positionX - touch.x,
            target.line.transformedY - touch.y,
        );
    }

    return Math.hypot(local.x - target.note.positionX, local.y);
}

function playAdvance(state: PlayState): void {
    while (state.cursor < state.targets.length && state.settled.has(state.targets[state.cursor]!)) {
        state.cursor++;
    }
}

// 计分只有这一处：hold 的尾巴结算也走它
function playCount(state: PlayState, grade: PlayGrade): void {
    if (grade === "miss") {
        state.miss++;
        state.combo = 0;
        playUpdateScore(state);

        return;
    }

    state.combo++;
    state.maxCombo = Math.max(state.maxCombo, state.combo);

    if (grade === "perfect") state.perfect++;
    else state.good++;
    playUpdateScore(state);
}

// 分数 = 10_0000 * (最大曾达到的 combo / 物量) + 90_0000 * (Perfect / 物量 + 0.5 * Good / 物量)
function playUpdateScore(state: PlayState): void {
    const total = state.targets.length;

    if (total === 0) {
        state.score = 0;

        return;
    }

    state.score = 100000 * (state.maxCombo / total)
        + 900000 * (state.perfect / total + 0.5 * state.good / total);
}

// 结算一个音符：标记、计分、游标前移
function playSettle(state: PlayState, target: PlayTarget, grade: PlayGrade): void {
    state.settled.add(target);
    state.judged.set(target.note, grade);
    playCount(state, grade);
    playAdvance(state);
}

// 找这个触点当下该判的音符
//
// 三类**平行**：`tap/hold`、`drag`、`flick` 各自独立，同一帧里互不影响。
// tap/hold 和 flick 各取最近的一个，drag 没有限流 —— 带里有几条就判几条。
//
// 注意：这个函数在 `#only(simulator)` 块里，块本身是注释，所以这里不能用
// `/** … * /` 那种块注释（会提前闭合，默认构建直接语法错误）。一律用 `//`。
function playPickAll(
    state: PlayState,
    nowMs: number,
    touch: PlayTouch,
    firstFrame: boolean,
): PlayTarget[] {
    const result: PlayTarget[] = [];
    // tap 和 hold 头分开比：tap 永远优先，只有带里没有 tap 时才轮到 hold 头
    let tap: { target: PlayTarget; distance: number } | null = null;
    let hold: { target: PlayTarget; distance: number } | null = null;
    let flick: { target: PlayTarget; distance: number } | null = null;

    for (let i = state.cursor; i < state.targets.length; i++) {
        const target = state.targets[i]!;

        if (target.timeMs - nowMs > state.goodMs) break;
        if (state.settled.has(target)) continue;
        if (nowMs - target.timeMs > state.goodMs) continue;

        const group = target.kind === "tap" || target.kind === "hold"
            ? "tapHold"
            : target.kind;

        // tap / hold 只认触点出现的第一帧
        if (group === "tapHold" && !firstFrame) continue;
        // flick 要「这次加速还没用掉」
        if (group === "flick" && !(touch.armed && !touch.used)) continue;

        // 范围：垂直判定，超出带宽就当没点中（只看横向）
        if (playNoteDistance(target, touch) > PLAY_BAND_HALF) continue;

        // 优先级：带里可能有好几个，按二维距离挑最近的
        const distance = playNotePriority(target, touch);

        if (group === "drag") {
            // drag 没有限流：一帧内带里有多少条就判多少条
            result.push(target);

            continue;
        }

        if (group === "tapHold") {
            if (target.kind === "tap") {
                if (!tap || distance < tap.distance) tap = { target, distance };
            } else if (!hold || distance < hold.distance) {
                hold = { target, distance };
            }
        } else if (!flick || distance < flick.distance) {
            flick = { target, distance };
        }
    }

    // tap 优先于 hold 头：同一帧里带内两者都在，也只判 tap，
    // hold 头留到下一帧（那时还没判的话）
    if (tap) result.push(tap.target);
    else if (hold) result.push(hold.target);

    if (flick) result.push(flick.target);

    return result;
}

// 每帧推进一次判定（由 render() 里调）
export function playTick(player: Player): void {
    const state = player.playState;

    // 换了谱面（receive 之后）就得重建：音符是从 chart 摊出来的
    if (state.builtFor !== player.chart) {
        playBuildIndex(player);
        state.builtFor = player.chart;
    }

    if (!player.playing) return;

    // 准备场景 / 暂停：什么都不判
    if (state.ready || state.paused) return;

    // `player.time` 里已经带了 `baseOffset` 和 `chart.offset`
    // （见 get currentTime：current - chart.offset/1000 + baseOffset），
    // 所以这里直接读，别再加一次，否则会重复偏移
    const nowMs = player.time * 1000;

    // 继续之后重播的那几秒：音符已经作废，只放画面、不判定
    if (state.rewindUntilMs > 0 && nowMs < state.rewindUntilMs) return;

    // 0. 到点该响的打击音
    playFlushSounds(player);

    // 1. 触点能判的先判
    for (const touch of state.touches.values()) {
        // active 噪域阻挡触点
        if (player.isNoiseBlockedAt(touch.x, touch.y)) continue;
        // tap / hold 只在触点出现的第一帧有机会：按下那一下判不到，
        // 之后按着不放也不会再判（drag / flick 不受影响）
        const firstFrame = touch.frames === 0;

        touch.frames++;

        // 同一帧三类可以各判一个（tap/hold、drag、flick 平行）
        for (const target of playPickAll(state, nowMs, touch, firstFrame)) {

        const abs = Math.abs(nowMs - target.timeMs);
        // drag / flick 没有 Good 档：只要判上了就是 Perfect
        const grade: PlayGrade =
            target.kind === "drag" || target.kind === "flick"
                ? "perfect"
                : abs <= state.perfectMs
                    ? "perfect"
                    : "good";

        // 打击偏移直方图：8ms 一桶（±160ms → ±20 桶）。
        // hold 要等尾巴结算成功才记，中途断掉的不进统计
        // 只有 tap 的 delta 是真·打击时机（hold 头在尾巴结算时记、用的是同一个 delta）。
        // drag 是「进 160ms 窗口就判」，delta 恒为 -160；flick 是加速到阈值就判 ——
        // 这两个量的是规则本身，不是手速，记进来就是 -160 桶上一座假峰。
        if (target.kind === "tap") {
            const bucket = playHitBucket(nowMs - target.timeMs);
            state.offsetHistogram.set(bucket, (state.offsetHistogram.get(bucket) ?? 0) + 1);
        }

        // 打击音：tap / hold 当场响；flick / drag 提前判上，但声音排到它自己的时刻
        const sound: PlaySound = {
            at: target.timeMs / 1000,
            type: target.note.type as NoteType,
            beats: TC.toBeats(target.note.startTime),
        };

        if (target.kind === "flick" || target.kind === "drag") {
            state.sounds.push(sound);
        } else {
            player.audioProcessor.playNoteSound(sound.type, sound.beats);
        }

        // 打击特效：只记一笔，画的时候按时间衰减。
        // tap / hold 当场冒；提前判掉的 flick / drag 排到音符自己的时刻，
        // 否则手一滑，音符还没到就炸出一朵特效
        const hitPoint = playNotePoint(player, target);
        state.hitEffects.push({
            x: hitPoint.x,
            y: hitPoint.y,
            at:
                target.kind === "flick" || target.kind === "drag"
                    ? target.timeMs / 1000
                    : player.time,
            size: player.hitEffectSize,
            tint:
                grade === "good"
                    ? player.respack.colorGood
                    : player.respack.colorPerfect,
            good: grade === "good",
            z: target.note.zIndexHitEffects ?? HIT_EFFECT_LAYER,
        });

        // hold 一律等尾巴结算（一个 hold = 一个物量、一个 combo）：
        // 头判完先挂起；不足 0.2s 的那种 releaseMs 已经过去，下一帧扫描时立刻结算
        if (target.isHold) {
            state.settled.add(target);
            state.judged.set(target.note, grade);
            state.holding.set(target.note, {
                target,
                grade,
                deltaMs: nowMs - target.timeMs,
                released: 0,
                nextEffectBeats: player.renderingBeats + 0.5,
            });
            playAdvance(state);
        } else {
            // 不足 0.2s 的 hold 和 tap 等效
            playSettle(state, target, grade);
        }

            if (target.kind === "flick") {
                touch.armed = false;
                touch.used = true;
            }
        }
    }

    // 2. hold：按到 endMs - PLAY_HOLD_TAIL ms 就算完成；提前松手算 miss
    for (const [note, hold] of state.holding) {
        const releaseMs = hold.target.endMs - PLAY_HOLD_TAIL;

        if (nowMs >= releaseMs) {
            state.holding.delete(note);
            playCount(state, hold.grade);

            // 完整按满才算一次有效打击，现在才记进偏移统计
            const holdBucket = playHitBucket(hold.deltaMs);
            state.offsetHistogram.set(
                holdBucket,
                (state.offsetHistogram.get(holdBucket) ?? 0) + 1,
            );

            continue;
        }

        // 任意触点落在判定带里就算按着：换手、断一帧都不算断
        let pressed = false;
        for (const touch of state.touches.values()) {
            if (player.isNoiseBlockedAt(touch.x, touch.y)) continue;
            if (playNoteDistance(hold.target, touch) <= PLAY_BAND_HALF) {
                pressed = true;

                break;
            }
        }

        hold.released = pressed ? 0 : hold.released + 1;

        // 按住期间持续冒打击特效：每拍两个（半拍一个）
        // 位置用**当前拍数**算 —— 判定线在动，特效要跟着线走，不是钉在起手位置
        const holdBeats = player.renderingBeats;

        if (pressed && holdBeats >= hold.nextEffectBeats) {
            const point = playNotePoint(player, hold.target, holdBeats);

            // 持续特效跟头一个等级：头判成 good 的 hold，后面也是 Good 色
            const holdGood = hold.grade === "good";

            state.hitEffects.push({
                x: point.x,
                y: point.y,
                at: player.time,
                size: player.hitEffectSize,
                tint: holdGood
                    ? player.respack.colorGood
                    : player.respack.colorPerfect,
                good: holdGood,
                z: hold.target.note.zIndexHitEffects ?? HIT_EFFECT_LAYER,
            });

            hold.nextEffectBeats = holdBeats + 0.5;
        }

        // 松开超过 1 帧才算真的断了
        if (hold.released > 1) {
            state.holding.delete(note);
            state.judged.set(note, "miss");
            playCount(state, "miss");
        }
    }

    // 3. 过了 Good 窗口还没判的算漏
    for (let i = state.cursor; i < state.targets.length; i++) {
        const target = state.targets[i]!;

        if (target.timeMs - nowMs > state.goodMs) break;
        if (state.settled.has(target)) continue;
        if (nowMs - target.timeMs <= state.goodMs) continue;

        playSettle(state, target, "miss");
    }

    playAdvance(state);
}

// 排期到点的打击音（提前判掉的 flick / drag）
function playFlushSounds(player: Player): void {
    const state = player.playState;

    for (let i = state.sounds.length - 1; i >= 0; i--) {
        const sound = state.sounds[i]!;

        if (player.time < sound.at) continue;

        player.audioProcessor.playNoteSound(sound.type, sound.beats);
        state.sounds.splice(i, 1);
    }
}

// 打击特效：0.3 秒内淡出，按标准坐标画在基础层上
function playDrawHits(player: Player): void {
    const state = player.playState;

    if (state.hitEffects.length === 0) return;

    // 淡出时长不是固定值，跟着资源包走（hit_fx 的帧数 × 每帧时长）
    const effectDuration = player.respack.hitFxDuration || 0.5;

    for (let i = state.hitEffects.length - 1; i >= 0; i--) {
        if (player.time - state.hitEffects[i]!.at > effectDuration) {
            state.hitEffects.splice(i, 1);
        }
    }

    if (state.hitEffects.length === 0) return;

    // 打击特效归在 HIT_EFFECT_LAYER（autoplay 那套也画在这儿），不能画在 base 层
    const context = player.layers[HIT_EFFECT_LAYER][1];

    context.save();
    context.setTransform(player.baseMatrix);
    for (const hit of state.hitEffects) {
        // 排在未来（提前判掉的 flick / drag）：时间没到就先不冒
        if (player.time < hit.at) continue;

        player.setDrawZ(context, hit.z);
        player.respack.hitDrawer(
            context,
            hit.x,
            hit.y,
            hit.size,
            player.time - hit.at,
            hit.tint as any,
            hit.good,
        );
    }
    context.restore();
}

function playToStandard(player: Player, event: PointerEvent): { x: number; y: number } {
    const rect = player.canvas.getBoundingClientRect();
    const ratio = STANDARD_WIDTH / Math.max(rect.width, 1);

    return {
        x: (event.clientX - rect.left) * ratio,
        y: (event.clientY - rect.top) * ratio,
    };
}

// 画布像素坐标：overlay 的按钮是按画布位图尺寸画的，和标准坐标不是一回事
function playToCanvas(player: Player, event: PointerEvent): { x: number; y: number } {
    const rect = player.canvas.getBoundingClientRect();

    return {
        x: (event.clientX - rect.left) * player.canvas.width / Math.max(rect.width, 1),
        y: (event.clientY - rect.top) * player.canvas.height / Math.max(rect.height, 1),
    };
}

// 继续的时候往回倒多久
const PLAY_REWIND_MS = 3000;

function playPause(player: Player): void {
    const state = player.playState;

    if (state.paused || state.ready) return;

    state.paused = true;
    state.touches.clear();
    player.pause();
}

function playResume(player: Player): void {
    const state = player.playState;

    if (!state.paused) return;

    state.paused = false;

    // 往回倒 3 秒。这一段已经放过了，重播时不判、也不计 miss
    const fromMs = Math.max(player.time * 1000 - PLAY_REWIND_MS, 0);

    state.rewindUntilMs = player.time * 1000;

    // 窗口里的音符直接作废：不判、不计 miss，画面上仍然半透明地放一遍
    for (const target of state.targets) {
        if (target.timeMs > state.rewindUntilMs) break;
        if (state.settled.has(target)) continue;

        state.settled.add(target);
    }

    playAdvance(state);

    player.renderingBeats = player.chart.timeCalculator.secondsToBeats(fromMs / 1000);
    player.play();
}

function playRestart(player: Player): void {
    const state = player.playState;

    state.judged.clear();
    state.holding.clear();
    state.touches.clear();
    state.settled.clear();
    state.hitEffects.length = 0;
    state.sounds.length = 0;
    state.offsetHistogram.clear();
    state.buttons = [];
    state.cursor = 0;
    state.builtFor = null;
    state.perfect = 0;
    state.good = 0;
    state.miss = 0;
    state.combo = 0;
    state.maxCombo = 0;
    state.score = 0;
    state.paused = false;
    state.ready = false;
    state.rewindUntilMs = 0;
    state.lastTapAt = 0;

    // 结算界面也退掉
    player.resultStarted = false;
    player.resultElapsed = 0;

    player.renderingBeats = 0;
    player.play();
}

function playButton(player: Player, id: string): void {
    if (id === "restart") playRestart(player);
    else if (id === "resume") playResume(player);
    else if (id === "pause") playPause(player);
}

function playPointerDown(player: Player, event: PointerEvent): void {
    const state = player.playState;
    const standard = playToStandard(player, event);
    const pixels = playToCanvas(player, event);
    const now = performance.now();

    // 1. 准备场景：点一下才开始
    if (state.ready) {
        state.ready = false;
        player.play();

        return;
    }

    const inside = (button: { x: number; y: number; w: number; h: number }) =>
        pixels.x >= button.x && pixels.x <= button.x + button.w
        && pixels.y >= button.y && pixels.y <= button.y + button.h;

    // 2. 暂停图标（谱面 UI 自己画的那个）：双击它才暂停，
    //    在画布别处双击不该停（否则打歌时连点两下就断了）
    const onPauseIcon = playHitPause(state, pixels);
    const doubleTap = now - state.lastTapAt < 300
        && Math.hypot(pixels.x - state.lastTapX, pixels.y - state.lastTapY) < 60;

    state.lastTapAt = now;
    state.lastTapX = pixels.x;
    state.lastTapY = pixels.y;

    if (onPauseIcon) {
        if (doubleTap) playPause(player);

        // 点在图标上不当判定用
        return;
    }

    // 3. 其它按钮（暂停界面 / 结算界面）
    const hit = state.buttons.find(inside);

    if (hit) {
        playButton(player, hit.id);

        return;
    }

    if (state.paused) return;

    // active 噪域阻挡触点（普通 / 反转覆盖同时用于显示与输入）
    if (player.isNoiseBlockedAt(standard.x, standard.y)) return;

    state.touches.set(event.pointerId, {
        id: event.pointerId,
        x: standard.x,
        y: standard.y,
        speed: 0,
        lastX: standard.x,
        lastAt: performance.now(),
        armed: false,
        used: false,
        consumed: false,
        frames: 0,
    });
}

function playPointerMove(player: Player, event: PointerEvent): void {
    const touch = player.playState.touches.get(event.pointerId);

    if (!touch) return;

    const state = player.playState;
    const point = playToStandard(player, event);
    const now = performance.now();
    const dt = Math.max(now - touch.lastAt, 1) / 1000;

    touch.speed = Math.hypot(point.x - touch.x, point.y - touch.y) / dt;
    touch.x = point.x;
    touch.y = point.y;
    touch.lastX = point.x;
    touch.lastAt = now;

    if (touch.speed >= state.flickSpeed) {
        // 加速到阈值：给 flick 资格（上次用掉之后要等回落才会重新给）
        if (!touch.used) touch.armed = true;
    } else {
        touch.armed = false;
        touch.used = false;
    }
}

function playPointerUp(player: Player, event: PointerEvent): void {
    const touch = player.playState.touches.get(event.pointerId);

    if (touch) player.playState.touches.delete(event.pointerId);
}

export function playAttach(player: Player): void {
    const canvas = player.canvas;

    if (player.playAttached) return;

    player.playAttached = true;
    canvas.addEventListener("pointerdown", player.playDown);
    canvas.addEventListener("pointermove", player.playMove);
    canvas.addEventListener("pointerup", player.playUp);
    canvas.addEventListener("pointercancel", player.playUp);
}

export function playDetach(player: Player): void {
    const canvas = player.canvas;

    if (!player.playAttached) return;

    player.playAttached = false;
    canvas.removeEventListener("pointerdown", player.playDown);
    canvas.removeEventListener("pointermove", player.playMove);
    canvas.removeEventListener("pointerup", player.playUp);
    canvas.removeEventListener("pointercancel", player.playUp);
    player.playState.touches.clear();
}

type PlayIcon = "play" | "arrow" | "pause";

// 图形按钮：圆角方块 + 图标，**不写字**，同时把命中区记到 state 里
function playDrawButton(
    player: Player,
    x: number,
    y: number,
    size: number,
    id: string,
    icon: PlayIcon,
): void {
    const hud = player.overlayContext;

    hud.fillStyle = "#fff2";
    hud.beginPath();
    hud.roundRect(x, y, size, size, size * 0.28);
    hud.fill();

    playDrawIcon(hud, x, y, size, icon);

    player.playState.buttons.push({ id, x, y, w: size, h: size });
}

function playDrawIcon(
    hud: Player["overlayContext"],
    x: number,
    y: number,
    size: number,
    icon: PlayIcon,
): void {
    if (icon === "play") {
        // 实心三角
        hud.fillStyle = "#fff";
        hud.beginPath();
        hud.moveTo(x + size * 0.34, y + size * 0.24);
        hud.lineTo(x + size * 0.78, y + size * 0.5);
        hud.lineTo(x + size * 0.34, y + size * 0.76);
        hud.closePath();
        hud.fill();

        return;
    }

    if (icon === "pause") {
        // 两条竖杠
        const barW = size * 0.14;
        const barH = size * 0.44;

        hud.fillStyle = "#fff";
        hud.fillRect(x + size * 0.32 - barW / 2, y + size / 2 - barH / 2, barW, barH);
        hud.fillRect(x + size * 0.66 - barW / 2, y + size / 2 - barH / 2, barW, barH);

        return;
    }

    // 环形箭头（重来）
    const cx = x + size / 2;
    const cy = y + size / 2;
    const r = size * 0.28;
    const start = Math.PI * 1.15;
    const end = Math.PI * 2.1;

    hud.strokeStyle = "#fff";
    hud.lineWidth = size * 0.11;
    hud.beginPath();
    hud.arc(cx, cy, r, start, end);
    hud.stroke();

    // 箭头尖
    const tipX = cx + Math.cos(end) * r;
    const tipY = cy + Math.sin(end) * r;

    hud.fillStyle = "#fff";
    hud.beginPath();
    hud.moveTo(tipX + size * 0.09, tipY);
    hud.lineTo(tipX - size * 0.06, tipY - size * 0.11);
    hud.lineTo(tipX - size * 0.06, tipY + size * 0.11);
    hud.closePath();
    hud.fill();
}

// 谱面 UI 自带的暂停图标：矩形不写死，由渲染时真正生效的变换反算出来
// （记录在 `playState.pauseRect`，坐标是画布像素）
function playHitPause(state: PlayState, pixels: { x: number; y: number }): boolean {
    const rect = state.pauseRect;

    if (!rect) return false;

    const pad = 16;

    return pixels.x >= rect.x - pad && pixels.x <= rect.x + rect.w + pad
        && pixels.y >= rect.y - pad && pixels.y <= rect.y + rect.h + pad;
}

// 把局部矩形经一次 2D 仿射变换后求包围盒（DOMMatrix / Matrix33 都是 a~f 六个分量）
function playTransformRect(
    matrix: { a: number; b: number; c: number; d: number; e: number; f: number },
    x: number,
    y: number,
    w: number,
    h: number,
): { x: number; y: number; w: number; h: number } {
    const point = (px: number, py: number) => ({
        x: matrix.a * px + matrix.c * py + matrix.e,
        y: matrix.b * px + matrix.d * py + matrix.f,
    });
    const corners = [point(x, y), point(x + w, y), point(x, y + h), point(x + w, y + h)];
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);

    return {
        x: minX,
        y: minY,
        w: Math.max(...xs) - minX,
        h: Math.max(...ys) - minY,
    };
}

// 准备场景 / 暂停界面 / 倒计时
//
// 全部画在 overlay 层，每帧重画 —— 不能像以前那样直接往
// `canvas.getContext("2d")` 上涂：GPU 后端下那个 context 是 null，
// 场景根本画不出来（点开始就直接开打了）。
//
// 注意：这个函数在 `#only(simulator)` 块里，块本身是注释，别在这里用块注释。
export function playDrawOverlay(player: Player): void {
    const state = player.playState;
    const hud = player.overlayContext;
    const canvas = player.canvas;
    const w = canvas.width;
    const h = canvas.height;

    // 每帧重建命中区（结算界面的「重玩」按钮会在 renderResult 里追加）
    state.buttons = [];

    if (!state.ready && !state.paused && state.rewindUntilMs === 0) return;

    hud.save();
    hud.setTransform(identity);

    if (state.ready) {
        hud.fillStyle = "#000B";
        hud.fillRect(0, 0, w, h);
        hud.fillStyle = "#fff";
        hud.textAlign = "center";
        hud.textBaseline = "middle";
        hud.font = `${Math.round(h / 12)}px phigros`;
        hud.fillText("点击开始", w / 2, h / 2);
    }

    if (state.paused) {
        hud.fillStyle = "#000C";
        hud.fillRect(0, 0, w, h);

        const size = h * 0.16;
        const gap = w * 0.06;
        const x0 = w / 2 - size - gap / 2;
        const y0 = h / 2 - size / 2;

        playDrawButton(player, x0, y0, size, "restart", "arrow");
        playDrawButton(player, x0 + size + gap, y0, size, "resume", "play");
    }

    if (state.rewindUntilMs > 0) {
        if (player.time * 1000 < state.rewindUntilMs) {
            // 重播那几秒：屏幕中间显示剩余秒数
            const remain = Math.ceil((state.rewindUntilMs - player.time * 1000) / 1000);

            hud.fillStyle = "#fff";
            hud.textAlign = "center";
            hud.textBaseline = "middle";
            hud.font = `${Math.round(h * 0.16)}px phigros`;
            hud.fillText(String(remain), w / 2, h / 2);
        } else {
            state.rewindUntilMs = 0;
        }
    }

    hud.restore();
}
} */
import type { Respack } from "./respack";
import "./polyfill";
import type { VideoFrameSource } from "./video";

/* #only(render) {
import { Canvas, type CanvasRenderingContext2D, type Image, type ImageData } from "skia-canvas";
import { AudioProcessor } from "./audioProcessor";
} */
// #begin(default,simulator)
import { AnyGPUContext2D, drawRoundedImage, getRoundedBottomShadow, type EffectRange, type EffectRequest, type EffectShader, type EffectUniforms, type LayerContext2D } from "./context";
import { NOISE_AREA_SHADER } from "./noiseShader";
// #end

/**
 * 绘图上下文：
 * - 浏览器：`LayerContext2D`（GPU 图层，合批 + 实例化绘制）
 * - Node：skia-canvas 的 `CanvasRenderingContext2D`
 */
type PlayContext2D = CanvasRenderingContext2D
// #begin(default,simulator)
    | LayerContext2D
// #end
    ;

/**
 * GPU 上下文的类型。
 * 浏览器端就是 `AnyGPUContext2D`；Node 端没有 GPU 后端，占用一个 any 占位，
 * 这样共享代码里的 `this.gpu` 在浏览器端仍然是有类型的。
 */
// #begin(default,simulator)
type GPUContext2D = AnyGPUContext2D;
// #end
/* #only(render) {
type GPUContext2D = any;
} */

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

// #begin(default,simulator)
type ProcessedTexture = OffscreenCanvas | ImageBitmap;
const __IS_BROWSER = true;
// #end
/* #only(render) {
type HTMLCanvasElement = Canvas;
type OffscreenCanvas = Canvas;
type ImageBitmap = Image;
type HTMLImageElement = Image;
type ProcessedTexture = Canvas;
const OffscreenCanvas = Canvas;
type OffscreenCanvasRenderingContext2D = CanvasRenderingContext2D;
const __IS_BROWSER = false;
const createImageBitmap = async <T>(img: T) => img;
} */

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

// #begin(default,simulator)

/**
 * 内置特效着色器（Phira 的 `effect.shader` 名字）。
 *
 * 注意：`chromatic` 的参数名（power / sampleCount）与 Phira 文档一致；
 * `blur` 的参数名是本项目自定的（Phira 文档没给内置清单），
 * 谱面里实际用到的内置名以 Phira 为准，加到这里就行。
 *
 * 自定义着色器（`shader` 以 `/` 开头，指向谱面包内文件）走
 * {@linkcode Player.receive} 的 `shaderFetcher`，只有 GLSL（WebGL 1）能用。
 */
export const BUILTIN_EFFECT_SHADERS: EffectShader[] = [
    {
        // 色差：R / B 通道沿「像素 → 屏幕中心」方向反向偏移
        name: "chromatic",
        glsl: `
        uniform float power;        // %0.05%
        uniform float sampleCount;  // %5% 谱面会传，这里只用于兼容

        void main() {
            vec2 dir = uv - vec2(0.5);
            float r = texture2D(screenTexture, uv + dir * power).r;
            float g = texture2D(screenTexture, uv).g;
            float b = texture2D(screenTexture, uv - dir * power).b;
            float a = texture2D(screenTexture, uv).a;
            gl_FragColor = vec4(r, g, b, a);
        }
        `,
        wgsl: `
        let dir = in.uv - vec2f(0.5, 0.5);
        let r = textureSample(screenTexture, samp, in.uv + dir * power).r;
        let g = textureSample(screenTexture, samp, in.uv).g;
        let b = textureSample(screenTexture, samp, in.uv - dir * power).b;
        let a = textureSample(screenTexture, samp, in.uv).a;
        return vec4f(r, g, b, a);
        `,
    },
    {
        // 高斯模糊（水平），与 #blur-y 串成两趟
        name: "#blur-x",
        glsl: `
        uniform float radius; // %0.01%

        void main() {
            vec2 texel = vec2(1.0) / screenSize;
            vec4 sum = vec4(0.0);
            float total = 0.0;
            for (int i = -4; i <= 4; i++) {
                float w = exp(-float(i * i) / 8.0);
                sum += texture2D(screenTexture, uv + vec2(float(i), 0.0) * radius * texel) * w;
                total += w;
            }
            gl_FragColor = sum / total;
        }
        `,
        wgsl: `
        let texel = vec2f(1.0, 1.0) / screenSize;
        var sum = vec4f(0.0, 0.0, 0.0, 0.0);
        var total = 0.0;
        for (var i = -4; i <= 4; i++) {
            let fi = f32(i);
            let w = exp(-fi * fi / 8.0);
            sum += textureSample(screenTexture, samp, in.uv + vec2f(fi, 0.0) * radius * texel) * w;
            total += w;
        }
        return sum / total;
        `,
    },
    {
        // 高斯模糊（垂直）
        name: "#blur-y",
        glsl: `
        uniform float radius; // %0.01%

        void main() {
            vec2 texel = vec2(1.0) / screenSize;
            vec4 sum = vec4(0.0);
            float total = 0.0;
            for (int i = -4; i <= 4; i++) {
                float w = exp(-float(i * i) / 8.0);
                sum += texture2D(screenTexture, uv + vec2(0.0, float(i)) * radius * texel) * w;
                total += w;
            }
            gl_FragColor = sum / total;
        }
        `,
        wgsl: `
        let texel = vec2f(1.0, 1.0) / screenSize;
        var sum = vec4f(0.0, 0.0, 0.0, 0.0);
        var total = 0.0;
        for (var i = -4; i <= 4; i++) {
            let fi = f32(i);
            let w = exp(-fi * fi / 8.0);
            sum += textureSample(screenTexture, samp, in.uv + vec2f(0.0, fi) * radius * texel) * w;
            total += w;
        }
        return sum / total;
        `,
    },
    {
        // 像素化：把画面量化成 size 像素一块（Phira: pixel / size 10.0）
        name: "pixel",
        glsl: `
        uniform float size; // %10.0%

        void main() {
            vec2 blocks = screenSize / max(size, 1.0);
            gl_FragColor = texture2D(screenTexture, (floor(uv * blocks) + 0.5) / blocks);
        }
        `,
        wgsl: `
        let blocks = screenSize / max(size, 1.0);
        return textureSample(screenTexture, samp, (floor(in.uv * blocks) + vec2f(0.5, 0.5)) / blocks);
        `,
    },
    {
        // 灰度：factor 0 = 原色，1 = 完全灰度（Phira: grayscale / factor 1.0）
        name: "grayscale",
        glsl: `
        uniform float factor; // %1.0%

        void main() {
            vec4 c = texture2D(screenTexture, uv);
            float gray = dot(c.rgb, vec3(0.299, 0.587, 0.114));
            gl_FragColor = vec4(mix(c.rgb, vec3(gray), factor), c.a);
        }
        `,
        wgsl: `
        let c = textureSample(screenTexture, samp, in.uv);
        let gray = dot(c.rgb, vec3f(0.299, 0.587, 0.114));
        return vec4f(mix(c.rgb, vec3f(gray), factor), c.a);
        `,
    },
    {
        // 暗角：边缘向 color 渐变。extend = 从边缘算起的深度，radius 越小影响范围越大
        // （Phira: vignette / color 黑、extend 0.25、radius 15.0）
        name: "vignette",
        glsl: `
        uniform vec4 color;   // %0 0 0 1%
        uniform float extend; // %0.25%
        uniform float radius; // %15.0%

        void main() {
            vec4 c = texture2D(screenTexture, uv);
            vec2 d = (uv - 0.5) * 2.0;
            float dist = length(d);
            float inner = 1.0 - clamp(extend, 0.0, 1.0);
            float t = smoothstep(inner, 1.0 + 1.0 / max(radius, 0.001), dist);
            // 预乘 alpha：目标色也要乘上原来的 alpha
            gl_FragColor = vec4(mix(c.rgb, color.rgb * c.a, t), c.a);
        }
        `,
        wgsl: `
        let c = textureSample(screenTexture, samp, in.uv);
        let d = (in.uv - vec2f(0.5, 0.5)) * 2.0;
        let dist = length(d);
        let inner = 1.0 - clamp(extend, 0.0, 1.0);
        let t = smoothstep(inner, 1.0 + 1.0 / max(radius, 0.001), dist);
        return vec4f(mix(c.rgb, color.rgb * c.a, t), c.a);
        `,
    },
    {
        // 圆形模糊：越靠近屏幕中心越糊，糊出来的那团会显得更亮
        // （Phira: circleBlur / size 10.0，单位像素）
        name: "circleBlur",
        glsl: `
        uniform float size; // %10.0%

        void main() {
            vec2 dir = uv - 0.5;
            float dist = length(dir * screenSize);
            float strength = clamp(size / max(dist, 1.0), 0.0, 1.0) * 0.02;
            vec4 sum = vec4(0.0);
            for (int i = 0; i < 8; i++) {
                sum += texture2D(screenTexture, uv + dir * (float(i) / 7.0 - 0.5) * strength);
            }
            gl_FragColor = sum / 8.0;
        }
        `,
        wgsl: `
        let dir = in.uv - vec2f(0.5, 0.5);
        let dist = length(dir * screenSize);
        let strength = clamp(size / max(dist, 1.0), 0.0, 1.0) * 0.02;
        var sum = vec4f(0.0, 0.0, 0.0, 0.0);
        for (var i = 0; i < 8; i++) {
            sum += textureSample(screenTexture, samp, in.uv + dir * (f32(i) / 7.0 - 0.5) * strength);
        }
        return sum / 8.0;
        `,
    },
    {
        // 冲击波：以 (centerX, centerY) 为圆心向外推一圈，progress 0 → 1 播放一次
        // （Phira: shockwave / progress 0.2、centerX/Y 0.5、width 0.1、distortion 0.8、expand 10.0）
        name: "shockwave",
        glsl: `
        uniform float progress;   // %0.2%
        uniform float centerX;    // %0.5%
        uniform float centerY;    // %0.5%
        uniform float width;      // %0.1%
        uniform float distortion; // %0.8%
        uniform float expand;     // %10.0%

        void main() {
            vec2 diff = uv - vec2(centerX, centerY);
            float dist = length(diff);
            float radius = progress * max(expand, 0.001) * 0.1;
            // smoothstep 要求 edge0 < edge1，这里反过来写再取补
            float band = 1.0 - smoothstep(0.0, max(width, 0.001), abs(dist - radius));
            vec2 dir = dist > 0.0001 ? diff / dist : vec2(0.0);
            float amount = band * distortion * 0.5 * (1.0 - progress) / max(expand, 0.001);
            gl_FragColor = texture2D(screenTexture, uv - dir * amount);
        }
        `,
        wgsl: `
        let diff = in.uv - vec2f(centerX, centerY);
        let dist = length(diff);
        let radius = progress * max(expand, 0.001) * 0.1;
        let band = 1.0 - smoothstep(0.0, max(width, 0.001), abs(dist - radius));
        let dir = select(vec2f(0.0, 0.0), diff / max(dist, 0.0001), dist > 0.0001);
        let amount = band * distortion * 0.5 * (1.0 - progress) / max(expand, 0.001);
        return textureSample(screenTexture, samp, in.uv - dir * amount);
        `,
    },
    {
        // 鱼眼：以屏幕中心为原点做径向缩放，power 为负时是「隧道」那种往里吸的效果
        // （Phira: fisheye / power -0.1）
        name: "fisheye",
        glsl: `
        uniform float power; // %-0.1%

        void main() {
            vec2 dir = uv - 0.5;
            float r = length(dir) * 2.0;          // 0 中心，1 边缘
            float scale = 1.0 - power * r * r;
            gl_FragColor = texture2D(screenTexture, vec2(0.5) + dir * scale);
        }
        `,
        wgsl: `
        let dir = in.uv - vec2f(0.5, 0.5);
        let r = length(dir) * 2.0;
        let scale = 1.0 - power * r * r;
        return textureSample(screenTexture, samp, vec2f(0.5, 0.5) + dir * scale);
        `,
    },
    {
        // 故障：按水平条带随机错位 + RGB 分离，rate 控制「这一帧是否闪烁」
        // （Phira: glitch / power 0.3、rate 0.6、speed 5.0、blockCount 30.5、colorRate 0.01）
        name: "glitch",
        glsl: `
        uniform float power;      // %0.3%
        uniform float rate;       // %0.6%
        uniform float speed;      // %5.0%
        uniform float blockCount; // %30.5%
        uniform float colorRate;  // %0.01%

        float rand(vec2 p) {
            return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
        }

        void main() {
            // 把时间切成 speed 帧/s 的格子：同一格内图案不变，跨格才重新掷骰子
            float t = floor(time * speed);
            float on = step(1.0 - rate, rand(vec2(t, 7.0)));
            float block = floor(uv.y * blockCount);
            float shift = (rand(vec2(block, t)) - 0.5) * power * 0.2 * on;
            vec2 sampleUv = vec2(uv.x + shift, uv.y);

            float d = colorRate * 0.1 * on;
            float r = texture2D(screenTexture, sampleUv + vec2(d, 0.0)).r;
            float g = texture2D(screenTexture, sampleUv).g;
            float b = texture2D(screenTexture, sampleUv - vec2(d, 0.0)).b;
            float a = texture2D(screenTexture, sampleUv).a;
            gl_FragColor = vec4(r, g, b, a);
        }
        `,
        wgslPrelude: `
fn rand(p: vec2f) -> f32 {
    return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453);
}
        `,
        wgsl: `
        let t = floor(time * speed);
        let on = step(1.0 - rate, rand(vec2f(t, 7.0)));
        let block = floor(in.uv.y * blockCount);
        let shift = (rand(vec2f(block, t)) - 0.5) * power * 0.2 * on;
        let sampleUv = vec2f(in.uv.x + shift, in.uv.y);

        let d = colorRate * 0.1 * on;
        let r = textureSample(screenTexture, samp, sampleUv + vec2f(d, 0.0)).r;
        let g = textureSample(screenTexture, samp, sampleUv).g;
        let b = textureSample(screenTexture, samp, sampleUv - vec2f(d, 0.0)).b;
        let a = textureSample(screenTexture, samp, sampleUv).a;
        return vec4f(r, g, b, a);
        `,
    },
    {
        // 噪点：按 uv + seed 生成平滑的伪随机偏移，seed 连续变化时图案也连续变化
        // （Phira: noise / seed 81.0、power 0.03）
        name: "noise",
        glsl: `
        uniform float seed;  // %81.0%
        uniform float power; // %0.03%

        vec2 noiseOffset(vec2 p, float s) {
            return vec2(
                sin(p.x * 97.0 + s) + sin(p.y * 133.0 - s * 1.3) + sin((p.x + p.y) * 61.0 + s * 0.7),
                cos(p.y * 89.0 - s * 1.1) + cos(p.x * 151.0 + s) + cos((p.x - p.y) * 73.0 - s * 0.9)
            ) / 3.0;
        }

        void main() {
            gl_FragColor = texture2D(screenTexture, uv + noiseOffset(uv, seed) * power);
        }
        `,
        wgslPrelude: `
fn noiseOffset(p: vec2f, s: f32) -> vec2f {
    return vec2f(
        sin(p.x * 97.0 + s) + sin(p.y * 133.0 - s * 1.3) + sin((p.x + p.y) * 61.0 + s * 0.7),
        cos(p.y * 89.0 - s * 1.1) + cos(p.x * 151.0 + s) + cos((p.x - p.y) * 73.0 - s * 0.9)
    ) / 3.0;
}
        `,
        wgsl: `
        return textureSample(screenTexture, samp, in.uv + noiseOffset(in.uv, seed) * power);
        `,
    },
    {
        // 放射模糊：从这个中心往外拉，sampleCount 越高越连贯（也越贵）
        // （Phira: radialBlur / centerX 0.5、centerY 0.5、power 0.01、sampleCount 3）
        name: "radialBlur",
        glsl: `
        uniform float centerX;     // %0.5%
        uniform float centerY;     // %0.5%
        uniform float power;       // %0.01%
        uniform float sampleCount; // %3%

        void main() {
            vec2 center = vec2(centerX, centerY);
            vec2 dir = uv - center;
            int count = int(clamp(sampleCount, 1.0, 64.0));
            float last = float(max(count, 2) - 1);
            vec4 sum = vec4(0.0);
            for (int i = 0; i < 64; i++) {
                if (i >= count) break;
                float t = float(i) / last;
                sum += texture2D(screenTexture, center + dir * (1.0 + power * t));
            }
            gl_FragColor = sum / float(count);
        }
        `,
        wgsl: `
        let center = vec2f(centerX, centerY);
        let dir = in.uv - center;
        let count = i32(clamp(sampleCount, 1.0, 64.0));
        let last = f32(max(count, 2) - 1);
        var sum = vec4f(0.0, 0.0, 0.0, 0.0);
        for (var i = 0; i < 64; i++) {
            if (i >= count) { break; }
            let t = f32(i) / last;
            sum += textureSample(screenTexture, samp, center + dir * (1.0 + power * t));
        }
        return sum / f32(count);
        `,
    },
];

/**
 * 特效在 `[start, end]` 内的进度（0 → 1）。
 *
 * Phira 的 `shockwave` 等效果靠 `progress` 推进动画：谱面通常自己写一条
 * 从 0 到 1 的 `progress` 事件；没写的时候（比如只写了个固定 duration 的
 * shockwave）就用这里按特效区间算出来的值兜底。
 */
function effectProgress(effect: EffectStartNode, beats: number): number {
    const end = effect.getEndTime();
    if (!end) return 0;
    const startBeats = TC.toBeats(effect.time);
    const endBeats = TC.toBeats(end);
    if (!(endBeats > startBeats)) return 0;
    return Math.min(1, Math.max(0, (beats - startBeats) / (endBeats - startBeats)));
}

/** 一个非 global 特效在 Z 轴上的作用范围 */
interface EffectWindow {
    from: number;
    to: number;
    /** 相交但不包含时（非法组合）是否优先留下 */
    exclusive: boolean;
    chain: EffectRequest[];
}

/**
 * 把一个特效区间挂进特效树，返回是否挂上了（`false` = 非法冲突，被丢掉）。
 *
 * 规则对应 context 的渲染语义：
 *
 * - 区间完全相同 → 链并进已有节点（先后 = 声明顺序）；
 * - 一层包住另一层 → 嵌进去：内层只处理自己那段 z，输出交给外层继续处理；
 * - 区间包住几个已有的兄弟 → 那几个兄弟改挂到新区间下面；
 * - 相交但互不包含 → 非法组合，丢掉新区间（调用方计数并显示）。
 *
 * 调用方保证 `children` 按 `from` 升序、兄弟之间互不相交。
 */
function insertEffectRange(root: EffectRange, range: EffectRange): boolean {
    // 同区间（根区间也算）：并链
    if (root.from === range.from && root.to === range.to) {
        root.chain.push(...range.chain);
        return true;
    }

    // 找到能容纳它的最深的区间
    let node = root;
    for (;;) {
        const child = node.children?.find(item =>
            item.from <= range.from && range.to <= item.to
            && !(item.from === range.from && item.to === range.to));
        if (!child) break;
        node = child;
    }

    const children = node.children ?? (node.children = []);
    const swallowed: EffectRange[] = [];
    for (const child of children) {
        if (child.to <= range.from || child.from >= range.to) continue;          // 不相交
        if (child.from === range.from && child.to === range.to) {
            child.chain.push(...range.chain);                                   // 同区间：并链
            return true;
        }
        if (range.from <= child.from && child.to <= range.to) {
            swallowed.push(child);                                              // 新区间包住它
            continue;
        }
        return false;                                                           // 相交但互不包含
    }

    if (swallowed.length > 0) {
        node.children = children.filter(child => !swallowed.includes(child));
        range.children = [...swallowed, ...(range.children ?? [])];
    }
    node.children!.push(range);
    node.children!.sort((a, b) => a.from - b.from);
    return true;
}

/** 颜色类 uniform 的名字特征（与 PZP 的 `correctRange` 保持一致） */
const COLOR_UNIFORM_NAME = /color|tint|rgb|rgba/i;

/**
 * 把「写成 0~255 的颜色 uniform」归一化到 0~1
 *
 * 谱师习惯按绘图软件的经验把颜色写 0~255（`fogColor = [219, 218, 191, 255]`），
 * 而着色器里是直接 `mix(fogColor, color, factor)` —— 219 这种值混出来的结果远大于
 * 1，写进 `gl_FragColor` 会被 clamp 成 **纯白**。
 *
 * PZP 在 `ShaderPipeline.correctRange()` 里做了同样的事：名字含 `color` / `tint` /
 * `rgb` / `rgba`、且前三个分量有任何一个 > 1 的数组，整体除以 255。我们照做，
 * 保证同一张谱在两个播放器里表现一致。
 *
 * 只处理 vec3 / vec4（`length >= 3`），标量和二元向量不动。
 */
function normalizeColorUniforms<T extends object>(uniforms: T): T {
    const table = uniforms as Record<string, unknown>;
    for (const [name, value] of Object.entries(table)) {
        if (!COLOR_UNIFORM_NAME.test(name) || !Array.isArray(value) || value.length < 3) {
            continue;
        }
        const numbers = value as number[];
        const oversize = numbers.slice(0, 3).some(each => typeof each === "number" && each > 1);
        if (!oversize) {
            continue;
        }
        table[name] = numbers.map(each => (typeof each === "number" ? each / 255 : each));
    }
    return uniforms;
}

/** `blur` 展开成水平 + 垂直两趟（我们的特效链天然支持） */
const EFFECT_CHAINS: Record<string, (uniforms: EffectUniforms) => EffectRequest[]> = {
    // radius 缺省值写在这两个着色器自己的 `// %0.01%` 里
    blur: (uniforms) => [
        { shader: "#blur-x", uniforms },
        { shader: "#blur-y", uniforms },
    ],
};
// #end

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

// #begin(default,simulator)
/**
 * 资源适配器：谱面用到的贴图 / 视频 / 着色器都从这里取。
 *
 * 三个方法都是可选的——只做纯音频预览的宿主可以一个都不实现，
 * 只做 2D 预览的宿主可以只实现 `texture`。
 *
 * ```ts
 * player.use({
 *     texture: name => fetchImage(name),
 *     video: name => fetchVideo(name),
 *     shader: path => fetchShader(path),
 * });
 * await player.receive(chart);
 * ```
 */
export interface ResourceAdapter {
    /** 取一张贴图（名字与 `chart.scanAllTextures()` 里的一致） */
    texture?(name: string): Promise<ImageBitmap | null>;
    /** 取一段视频（名字与 `chart.scanAllVideos()` 里的一致） */
    video?(name: string): Promise<VideoFrameSource | null>;
    /** 取一个自定义特效着色器（路径与 `chart.scanAllShaders()` 一致，以 `/` 开头） */
    shader?(path: string): Promise<EffectShader | null>;
}
// #end
/* #only(render) {
// 资源适配器：Node 端没有 GPU，不需要着色器
export interface ResourceAdapter {
    // 取一张贴图（名字与 chart.scanAllTextures() 里的一致）
    texture?(name: string): Promise<ImageBitmap | null>;
    // 取一段视频（名字与 chart.scanAllVideos() 里的一致）
    video?(name: string): Promise<VideoFrameSource | null>;
}
} */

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

// #begin(default,simulator)
        // 新增特效 / 换着色器
        this.hook(Op.EffectAddOperation, (operation, direction) => {
            if (direction === "do") void this.player.loadShader(operation.effect.shader);
        });
        this.hook(Op.EffectPropChangeOperation, (operation, direction) => {
            if (direction === "do" && operation.field === "shader") {
                void this.player.loadShader(operation.value as string);
            }
        });
// #end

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
// #begin(default,simulator)
    audio: HTMLAudioElement;
    /**
     * 把 `<audio>` 接进 Web Audio 用的上下文（没接上就是 null）。
     *
     * Android WebView 上裸 `<audio>` 起播时 `currentTime` 会先走几十毫秒、
     * 卡住约 300ms 再继续，时间轴就表现为「闪一下 → 停一下 → 才正常流动」。
     * 接到 AudioContext 后媒体时钟由音频线程驱动，`currentTime` 每帧连续更新。
     */
    private audioContext: AudioContext | null = null;
// #end
    audioProcessor: AudioProcessor;
// #begin(default,simulator)
    /**
     * 离线渲染用的时钟（秒，未加 offset）
     *
     * 设上之后 `time` 就不再读 `audio.currentTime`，而是用这个值——
     * 录制时逐帧推它即可，不用去 seek `<audio>`。
     * 传 `null` 恢复成跟随音频。
     */
    offlineTime: number | null = null;
// #end
    playing: boolean;

// #begin(default)
    /** 编辑器里选中的那条线染绿；可玩构建换成 FC / AP 指示器（见另一份实现） */
    private lineRenderColor(judgeLine: JudgeLine, base: RGB): RGB {
        return this.greenLine === judgeLine.id ? [100, 255, 100] : base;
    }
// #end

/* #only(simulator) {
    // 可玩模式：谱面只读，判定状态全在这个对象里（见文件顶部那段条件编译块）
    readonly playState: PlayState = createPlayState();
    // 输入有没有挂上，避免重复绑定
    playAttached = false;

    // FC / AP 指示器
    //
    // 开着时，**没有颜色序列**的判定线按当前成绩染色：
    // - 从没出现过 good 以下 —— 保持原本的默认颜色
    // - 出现过 good、但没有 miss —— 资源包里 colorGood 那个浅蓝
    // - 出现过 miss —— 白色
    //
    // 有颜色序列的线一律不动（那是谱面自己指定的）。
    //
    // 注意：本方法在 `#only(simulator)` 块里，块本身是注释，这里不能用块注释。
    showsAPFC = true;

    // 判定线最终用的颜色（`base` 是谱面/资源包给的原色）
    private lineRenderColor(judgeLine: JudgeLine, base: RGB): RGB {
        if (!this.showsAPFC) return base;
        // 谱面自己指定了颜色序列就别覆盖
        if (judgeLine.extendedLayer.color) return base;

        const state = this.playState;

        if (state.miss > 0) return [255, 255, 255];

        if (state.good > 0) {
            const hex = this.respack.colorGood;

            return [(hex >>> 24) & 0xff, (hex >>> 16) & 0xff, (hex >>> 8) & 0xff];
        }

        return base;
    }

    // 进准备场景，点一下才开始
    async startPlay(): Promise<void> {
        if (this.playState.targets.length === 0) playBuildIndex(this);

        // 先进准备场景：画面上盖一层「点击开始」，等玩家点一下才 play()
        // （以前在这里 await 一个 promise 并直接往 canvas.getContext("2d") 上画，
        //   GPU 后端下那个 context 是 null，场景画不出来，于是点开始就直接开打了）
        this.playState.ready = true;
        this.playState.paused = false;
        this.playState.rewindUntilMs = 0;
        playAttach(this);
    }

    // 退出可玩模式：摘输入、暂停；战绩还在 this.playState 里，想看随时看
    stopPlay(): void {
        playDetach(this);
        this.pause();
    }

    // 输入回调要固定引用，挂/摘才配得上
    readonly playDown = (event: PointerEvent): void => playPointerDown(this, event);
    readonly playMove = (event: PointerEvent): void => playPointerMove(this, event);
    readonly playUp = (event: PointerEvent): void => playPointerUp(this, event);
} */
    background: ImageBitmap;
    blurredBackground: ProcessedTexture;
    noteSize: number;
    noteHeight: number;
    hitEffectSize: number;
    // soundQueue: SoundEntity[];
    lastBeats: number;
    lastRenderingBeats: number;

// #begin(default)
    /** 编辑器里要高亮的那条判定线；只有 autoplay / 编辑器构建有 */
    greenLine: number = 0;
// #end

    currentCombo: number = 0;
    lastUncountedNNN: NNNOrTail | null = null;
    lastUncountedTailNNN: NNNOrTail | null = null;
    lastCountedBeats: number = 0;
    /** 上一次算 combo 时的拍数：比它小 = 时间倒回去了，游标要整体重置 */
    lastComboBeats: number = Number.NaN;
// #begin(default,simulator)
    lastRenderingRealTime: number = 0;
    renderedFrames: number = 0;
    lastMeasuredFPSStr: string = "N/A (N/A, longest N/A)";
    collectedFrameTime: number = 0;
    longestFrameTime: number = 0;
    renderedTextures: number = 0;
    /** 上一帧的 draw call 数（GPU 模式；Canvas 2D 恒为 0） */
    lastDrawCalls: number = 0;
    /** 上一帧跑过的特效着色器趟数（blur 这种两趟的算 2） */
    lastEffectCount: number = 0;
    /** 最近一次组树时丢掉的特效数（区间相交但互不包含，正常应为 0） */
    lastInvalidEffectCount: number = 0;
    /** 最近一个统计窗口内平均每帧的 draw call 数，显示用 */
    averageDrawCalls: number = 0;
    private drawCallsInWindow: number = 0;
// #end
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
// #begin(default,simulator)
        audio: HTMLAudioElement,
// #end
        background: ImageBitmap,
        public respack: Respack,
        options: PlayerOptions & { gpu?: GPUContext2D } = {},
    ) {
        super();
        this.canvas = canvas
        this.audioProcessor = audioProcessor;

// #begin(default,simulator)
        this.gpu = options.gpu ?? null;
        // 严格等视频解码：见 PlayerOptions.strictVideoSync（默认关，开着拖条会迟钝）
        this.strictVideoSync = options.strictVideoSync ?? false;
// #end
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
// #begin(default,simulator)
            // 内置着色器只有浏览器/可玩构建里有（渲染构建的着色器由调用方注入）
            this.gpu.addShaders(BUILTIN_EFFECT_SHADERS);
            // GPU 噪域 pass 的着色器（占位实现，见 noiseShader.ts）
            this.gpu.addShader(NOISE_AREA_SHADER);
// #end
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
// #begin(default,simulator)
        this.audio = audio;
        this.audio.addEventListener("ended", () => {
            this.playing = false;
        })
        this.attachAudioContext(audio);
// #end
    }

// #begin(default,simulator)
    /**
     * 把 `<audio>` 接到 Web Audio（MediaElementAudioSourceNode）。
     *
     * 复用 AudioProcessor 的 AudioContext：同一个音频设备和时钟，也少建一个上下文。
     * 已经接过的元素会抛 InvalidStateError，直接退回原来的直接播放。
     */
    private attachAudioContext(audio: HTMLAudioElement): void {
        if (typeof AudioContext === "undefined") return;

        try {
            const context = this.audioProcessor?.audioContext ?? new AudioContext();
            const source = context.createMediaElementSource(audio);

            source.connect(context.destination);
            this.audioContext = context;
        } catch {
            // 已经接过 / 环境不支持
        }
    }
// #end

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
// #begin(default,simulator)
        audio: HTMLAudioElement,
// #end
        background: ImageBitmap,
        respack: Respack,
        options: PlayerOptions = {},
    ): Promise<Player> {
// #begin(default,simulator)
        const preference = options.renderer ?? "auto";
        if (Player.gpuEnabled && preference !== "canvas2d") {
            try {
                const gpu = await AnyGPUContext2D.create({
                    canvas,
                    // 'webgl1' 就只试 WebGL 1；其余交给 auto（WebGPU 失败会自动退 WebGL 1）
                    backend: preference === "webgl1" ? "webgl1" : "auto",
                    clearColor: [0, 0, 0, 0],
                    device: options.device,
                });
                return new Player(canvas, audioProcessor, audio, background, respack, { ...options, gpu });
            } catch (error) {
                if (preference !== "auto") {
                    console.warn(`[Player] ${preference} 后端不可用，退回 Canvas 2D:`, error);
                }
            }
        }
// #end
// #begin(default,simulator)
        return new Player(canvas, audioProcessor, audio, background, respack, { ...options, gpu: null });
// #end
/* #only(render) {
        return new Player(canvas, audioProcessor, background, respack, { ...options, gpu: null });
} */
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
/* #only(render) {

    audioCurrentTime: number = 0;
    playbackRate: number = 1;
} */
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
// #begin(default,simulator)
        // 录制时走 offlineTime；正常播放用平滑过的时钟（没平滑过就退回音频原值）
        const current = this.offlineTime
            ?? (this.smoothTime && Number.isFinite(this.clockValue)
                ? this.clockValue
                : this.audio.currentTime ?? 0);

        return current - this.chart.offset / 1000 + this.baseOffset;
// #end
/* #only(render) {
        return this.audioCurrentTime - this.chart.offset / 1000 + this.baseOffset;
} */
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
// #begin(default,simulator)
        return this.chart.timeCalculator.secondsToBeats(this.renderingTime);
// #end
/* #only(render) {
        return this.chart.timeCalculator.secondsToBeats(this.time + this.renderingOffset * this.playbackRate)
} */
    }
    get renderingTime(): number {
// #begin(default,simulator)
        return this.time + this.renderingOffset * this.audio.playbackRate;
// #end
/* #only(render) {
        return this.time + this.renderingOffset * this.playbackRate;
} */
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

// #begin(default,simulator)
    /**
     * 调试覆盖层：帧率 / 帧时间 / 时间码，按 {@linkcode Player.showStats} 的位选画
     *
     * 用**屏幕坐标**（identity 变换）画：画布比例变、相机怎么转，这几行字都待在
     * 左上角和正下方。以前是乘 `baseMatrix` 画的，跟着谱面一起缩放。
     */
    private drawStats(frameMs: number): void {
        const hud = this.overlayContext;
        const canvas = this.canvas;
        const now = performance.now();
        const flags = this.showStats;
        // 只要时间码的话，帧率统计完全不用攒
        const measuring = (flags & (StatsOverlay.Timing | StatsOverlay.Details)) !== 0;

        if (measuring) {
            this.renderedFrames++;
            this.collectedFrameTime += frameMs;
            this.longestFrameTime = Math.max(this.longestFrameTime, frameMs);

            // 时间源：`time` 每变一次，音符才会挪一下。
            // 它一秒变几次 ≈ 画面实际更新了几次（rAF 再快也没用）
            if (this.time !== this.statsLastTime) {
                this.statsLastTime = this.time;
                this.statsTimeChanges++;
            }

            // 帧间隔：rAF 自己有没有掉帧
            if (this.statsLastFrameRealTime > 0) {
                this.statsIntervalSum += now - this.statsLastFrameRealTime;
            }

            this.statsLastFrameRealTime = now;

            if (now - this.lastRenderingRealTime >= 1000) {
                const elapsedMs = now - this.lastRenderingRealTime;
                const average = this.collectedFrameTime / this.renderedFrames;
                const averageInterval = this.statsIntervalSum / this.renderedFrames;

                this.lastMeasuredFPSStr = `${(this.renderedFrames * 1000 / elapsedMs).toFixed(1)} fps`
                    + ` (avg ${average.toFixed(2)}ms, max ${this.longestFrameTime.toFixed(2)}ms)`
                    + ` | 时间源 ${this.statsTimeChanges}Hz, 帧间隔 ${averageInterval.toFixed(1)}ms`;
                this.averageDrawCalls = this.drawCallsInWindow / this.renderedFrames;
                this.lastRenderingRealTime = now;
                this.renderedFrames = 0;
                this.collectedFrameTime = 0;
                this.longestFrameTime = 0;
                this.drawCallsInWindow = 0;
                this.statsTimeChanges = 0;
                this.statsIntervalSum = 0;
            }
        }

        hud.save();
        hud.setTransform(identity);
        hud.font = "20px phigros";
        hud.fillStyle = "#ddd";

        // 曲终：覆盖层跟着上下边缘飞走（上面两块往上、时间码往下）
        const statsExit = this.resultStarted ? this.resultUiExit : 0;
        const topShift = -canvas.height * statsExit;
        const bottomShift = canvas.height * statsExit;

        hud.globalAlpha = 1 - statsExit;

        // 左上第一行：帧率 + 帧时间
        if (flags & StatsOverlay.Timing) {
            hud.setTransform(identity);
            hud.translate(0, topShift);
            hud.textAlign = "left";
            hud.textBaseline = "top";
            hud.fillText(this.lastMeasuredFPSStr, 36, 8);
        }

        // 左上第二行：纹理数 / 绘制调用 / 着色器趟数 / 后端
        if (flags & StatsOverlay.Details) {
            // 文本每帧重画，但内容一秒才变一次，这样不会每帧都重新光栅化一张文字纹理
            const drawCallInfo = this.gpu ? `, ${this.averageDrawCalls.toFixed(1)} dc` : "";
            // 着色器趟数一般不会剧烈变化，这里直接用当帧的值，不做窗口平均
            const effectInfo = this.gpu ? `, ${this.lastEffectCount} shader` : "";

            hud.setTransform(identity);
            hud.translate(0, topShift);
            hud.textAlign = "right";
            hud.textBaseline = "top";
            hud.fillText(
                `${this.renderedTextures} tex${drawCallInfo}${effectInfo}, ${this.rendererName}`,
                canvas.width - 36,
                8
            );

            // 非法特效：区间相交但互不包含，这种请求会被丢掉。正常谱面为 0，
            // 出现了才提示，平时不占地方
            if (this.lastInvalidEffectCount > 0) {
                hud.fillStyle = "#f66";
                hud.fillText(
                    `${this.lastInvalidEffectCount} invalid fx`,
                    canvas.width - 36,
                    34
                );
                hud.fillStyle = "#ddd";
            }
        }

        // 正下方：时间码
        if (flags & StatsOverlay.Time) {
            hud.setTransform(identity);
            hud.translate(0, bottomShift);
            hud.textAlign = "center";
            hud.textBaseline = "bottom";
            hud.fillText(
                `${this.time.toFixed(2)}s ${this.renderingBeats.toFixed(2)}b`,
                canvas.width / 2,
                canvas.height - 8
            );
        }

        /*
         * 右下角：每个活跃背景视频的真实帧率。
         *
         * 用 `activeVideos`（本帧 render 里填的）而不是 `videoMapping` ——
         * 后者包含已加载但当前没在播的视频，显示出来只会误导。
         */
        if (this.showsVideoStats) {
            const names = [...new Set(this.activeVideos)];

            hud.setTransform(identity);
            hud.translate(0, bottomShift);
            hud.textAlign = "right";
            hud.textBaseline = "bottom";

            for (let i = 0; i < names.length; i++) {
                const name = names[i]!;
                // Windows 路径可能用反斜杠，统一按两种分隔符取文件名
                const label = name.split(/[\\/]/).pop() ?? name;
                const debug = (
                    this.videoMapping.get(name) as
                        | {
                            debugState?: () => {
                                early: number;
                                late: number;
                                same: number;
                                dropped: number;
                                sameReq: number;
                                skipReq: number;
                            };
                        }
                        | undefined
                )?.debugState?.();
                const counts = debug
                    ? `  早${debug.early} 晚${debug.late} 同${debug.same} 丢${debug.dropped}`
                        + ` 重${debug.sameReq} 跳${debug.skipReq}`
                    : "";

                hud.fillText(
                    `${label}: ${this.videoFps(name)} fps${counts}`,
                    canvas.width - 36,
                    canvas.height - 8 - i * 20,
                );
            }
        }
        hud.restore();
    }
// #end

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

/* #only(simulator) {
        const resultPerfect = this.playState.perfect;
        const resultGood = this.playState.good;
        const resultMiss = this.playState.miss;
        const resultMaxCombo = this.playState.maxCombo;
        const resultScore = this.playState.score;
        const resultTotal = this.playState.targets.length;
} */
// #begin(default)
        const resultPerfect = 0;
        const resultGood = 0;
        const resultMiss = 0;
        const resultMaxCombo = this.currentCombo;
        const resultScore = 0;
        const resultTotal = 0;
// #end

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

/* #only(simulator) {
        // 打击偏移直方图（8ms 一桶）：全部朝上，横轴在下面
        const histogram = this.playState.offsetHistogram;
        const buckets = PLAY_HIT_BUCKETS;
        const half = buckets / 2;
        const histW = panelW * 0.92;
        const histH = artH * 0.18;
        const histX = panelX + panelW * 0.04;
        const axisY = artY + artH * 0.86;
        // 40 个桶平分，每个桶占 barW；刻度画在桶的**边界**上，
        // 所以 0 正好落在 -1 和 0 两桶之间
        const barW = histW / buckets;

        let peak = 1;

        for (const count of histogram.values()) {
            if (count > peak) peak = count;
        }

        // 横轴
        hud.fillStyle = "#fff5";
        hud.fillRect(histX, axisY, histW, 1);

        // 刻度：每 40ms 一个，标在轴下面
        hud.fillStyle = "#fff8";
        hud.font = `${Math.round(h * 0.018)}px phigros`;
        hud.textAlign = "center";
        hud.textBaseline = "top";

        for (let ms = -160; ms <= 160; ms += 40) {
            const x = histX + ((ms + 160) / 320) * histW;

            hud.fillRect(x, axisY, 1, h * 0.008);
            hud.fillText(String(ms), x, axisY + h * 0.012);
        }

        // 柱子（一律朝上）。桶是左闭右开：-1 号是 [-8, 0)，0 号是 [0, 8)
        for (const [bucket, count] of histogram) {
            if (bucket < -half || bucket >= half) continue;

            const barH = Math.max(1, (count / peak) * histH);
            const x = histX + (bucket + half) * barW;

            hud.fillStyle = bucket < 0 ? "#8cf" : "#fc8";
            hud.fillRect(x + barW * 0.15, axisY - barH, barW * 0.7, barH);
        }

        // 整个画布左下角的「重玩」：图形按钮，贴画布边距，不在曲绘里
        {
            const size = Math.round(h * 0.1);
            const pad = Math.round(h * 0.035);

            playDrawButton(this, pad, h - size - pad, size, "restart", "arrow");
        }
} */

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

// #begin(default,simulator)
        this.map = new Map();
        this.activeVideos = [];
        const start = performance.now();
        this.renderedTextures = 0;
// #end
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

/* #only(simulator) {
        // 打击特效必须在**合帧之前**画：之前塞在 playTick（render 末尾）里、
        // 还画在 base 层，早就过了 flush，所以一帧都看不见
        playDrawHits(this);
        playDrawOverlay(this);
} */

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
// #begin(default)
            const combo = this.currentCombo;
// #end
/* #only(simulator) {
            const combo = this.playState.combo;
} */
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
// #begin(default)
            const score = combo / chart.maxCombo * 100_0000;
// #end
/* #only(simulator) {
            // 可玩模式：分数由判定算出来（playUpdateScore），不再按 combo 估算
            const score = this.playState.score;
} */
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
/* #only(simulator) {
            // 记下图标此刻在画布像素下的矩形：用**当前真正生效**的变换反算，
            // attach 自带的变换、结算退场位移都会自动算进去，不用写死坐标
            this.playState.pauseRect = playTransformRect(
                chartUI.getTransform() as any,
                0,
                2,
                24,
                32,
            );
} */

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
// #begin(default,simulator)
        if (this.showStats) this.drawStats(performance.now() - start);
// #end

        // 曲终结算（默认关，`showsResult` 打开才画）
        if (this.showsResult) this.renderResult();

// #begin(default,simulator)
        // 收集到的绘制在这里一次性排序、合批、实例化绘制，然后清空图层记录
        // 特效要在 flush 前设置好：区间内的图层会先进离屏纹理再过着色器
        this.applyEffects(renderingBeats);
        const flushStart = performance.now();
        const stats = this.gpu?.flush();
        // draw call 数每帧都记（flush 本来就为了合批算过一遍，这里是白拿的）
        this.lastDrawCalls = stats?.batches ?? 0;
        this.lastEffectCount = stats?.effects ?? 0;
        this.drawCallsInWindow += this.lastDrawCalls;
        if (Player.debugTiming) {
            const end = performance.now();
            console.log(`[player] 帧 ${(end - start).toFixed(1)}ms`
                + `（记录 ${(flushStart - start).toFixed(1)}ms / 提交 ${(end - flushStart).toFixed(1)}ms，`
                + `实例 ${stats?.instances ?? 0}，批次 ${stats?.batches ?? 0}）`);
        }
// #end

/* #only(simulator) {
        playTick(this);
} */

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
// #begin(default)
        const line = this.chart.judgeLines[this.greenLine];
// #end
/* #only(render,simulator) {
        // 可玩构建与渲染构建都没有 greenLine，曲线调试固定看第 0 条
        const line = this.chart.judgeLines[0];
} */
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
// #begin(default)
                if (this.showsLineID || this.greenLine === judgeLine.id) {
// #end
/* #only(render,simulator) {
                // 可玩构建与渲染构建都没有 greenLine，只看 showsLineID
                if (this.showsLineID) {
} */
                    const context = this.layers[TEXTURE_BOUNDS_LAYER][1];
// #begin(default)
                    context.strokeStyle = this.greenLine === judgeLine.id ? "rgb(100, 255, 100)" : "#FFF4";
// #end
/* #only(render,simulator) {
                    context.strokeStyle = "#FFF4";
} */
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

// #begin(default,simulator)
        if (!hiddenForVideo) context.drawImage(Images.ANCHOR, -10, -10);
// #end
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
// #begin(default)
                        this.renderHoldHitEffects(myMatrix, list, beats, hitRenderLimitBeats, beats, timeCalculator)
                    } else {
                        this.renderHitEffects(myMatrix, list, hitRenderLimitBeats, beats, timeCalculator)
// #end
                    }
                }
                // console.timeEnd("Rendering hit effects");

            }

        }

        // 自动播放的打击音只留在 autoplay 构建里：
        // 可玩构建由判定驱动（playTick 里按判定结果 playNoteSound），
        // 否则同一个音符会被 renderLine 和判定各响一次
// #begin(default)
        this.playSounds();
// #end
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
// #begin(default,simulator)
        if (!this.playing) {
            return;
        }
// #end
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
/* #only(simulator) {
        // 过了判定点还没被判掉的音符：再留 40ms 做淡出，不能一到点就不画。
        // **仅限非 hold**：hold 的尾巴几乎和头重合，多画这 40ms 会让整条落到判定线
        // 后面，而绘制时 positionY / length 是按“在线上”算的，符号一翻就画到另一侧去了
        const simEndBeats = TC.toBeats(note.endTime);
        // 淡出只是视觉上的 40ms，判定窗口不受影响（Good 仍是 160ms）
        const simFading = !this.playState.judged.has(note)
            && note.type !== NoteType.hold
            && this.time <= this.chart.timeCalculator.toSeconds(simEndBeats) + 0.04;
        if (simEndBeats < beats && !simFading) {
            return;
        }
} */
// #begin(default)
        if (TC.toBeats(note.endTime) < beats) {
            return;
        }
// #end
        if (TC.toBeats(note.startTime) - note.visibleBeats > beats) {
            return;
        }
/* #only(simulator) {
        // tap 判完就消失；flick / drag 提前判掉时还要画到它自己的时刻，
        // 对应的打击特效也排在那一刻（见 playTick 里的 hitEffects）
        if (note.type === NoteType.tap && this.playState.judged.has(note)) {
            return;
        }
} */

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
/* #only(simulator) {
        const simGrade = this.playState.judged.get(note);

        // alpha 必须**从确定值算起**，不能在上一笔的 globalAlpha 上累乘：
        // 前一个正在淡出的 tap 会把它压到接近 0，而下一个音符如果既不是 miss 也不带
        // note.alpha，就压根不会重置 —— 于是紧跟着的 hold 也被一起变淡（看起来像 tap 消失）
        let simAlpha = opac ? note.alpha / 255 : 1;

        // 判 miss 的音符压暗：autoplay 里它一直是亮的，可玩模式要能看出「这个漏了」
        if (simGrade === "miss") simAlpha *= 0.35;

        // 重播窗口（继续后倒回去的那几秒）：这些音符已经作废，半透明放一遍
        const simRewindUntil = this.playState.rewindUntilMs;
        const simRewindActive = simRewindUntil > 0 && this.time * 1000 <= simRewindUntil;

        if (simRewindActive) {
            const simNoteMs = this.chart.timeCalculator.toSeconds(TC.toBeats(note.startTime)) * 1000;

            if (simNoteMs >= simRewindUntil - PLAY_REWIND_MS) simAlpha *= 0.35;
        } else if (!simGrade && note.type !== NoteType.hold) {
            // 没被判掉就过线的音符：40ms 内淡出到 0。
            // hold 例外 —— 它要到 160ms 之后被判 miss 才变半透明，
            // 中途先淡出会变成「闪没一下又回来」
            const simStart = this.chart.timeCalculator.toSeconds(TC.toBeats(note.startTime));
            const simPassed = this.time - simStart;

            if (simPassed > 0) simAlpha *= Math.max(0, 1 - simPassed / 0.04);
        }

        context.globalAlpha = simAlpha;
} */
// #begin(default)
        if (opac) {
            context.globalAlpha = note.alpha / 255;
        }
// #end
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
// #begin(default,simulator)
        if (!note.above) {
            context.drawImage(Images.BELOW, positionX - half, (positionY * ratio - NOTE_HEIGHT / 2), size, NOTE_HEIGHT);
        }
// #end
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
// #begin(default,simulator)

    /**
     * 把所有已知纹理事先传到 GPU。
     *
     * 不预热的话，播放第一帧会在录制阶段集中做几十次 texImage2D
     * （canvas 源还要在 CPU 上做一次预乘），很容易出现一次几百毫秒到几秒的卡顿，
     * 表现就是「刚开始播放卡住不动」。
     */
    warmup() {
        const gpu = this.gpu;
        if (!gpu) return;

        const upload = (source: TexImageSource | null | undefined) => {
            if (!source) return;
            try {
                gpu.getTexture(source);
            } catch (error) {
                console.warn("[Player] 纹理预热失败，将在用到时再上传:", error);
            }
        };

        for (const texture of this.textureMapping.values()) upload(texture);
        upload(Images.ANCHOR);
        upload(Images.BELOW);
        upload(this.background);
        upload(this.blurredBackground);
        const respack = this.respack;
        for (const source of [
            respack.TAP, respack.DRAG, respack.FLICK,
            respack.TAP_HL, respack.FLICK_HL, respack.DRAG_HL,
            respack.HOLD_BODY, respack.HOLD_HEAD, respack.HOLD_TAIL,
            respack.HOLD_BODY_HL, respack.HOLD_HEAD_HL, respack.HOLD_TAIL_HL,
            respack.HIT_FX,
        ]) {
            upload(source);
        }

        // 再跑一次空提交：让着色器首次使用、实例缓冲分配、交换链初始化的开销也发生在这里。
        // 播放中重新 receive 的话就不做了，免得闪一帧空白。
        if (!this.playing) {
            const base = this.context;
            base.save();
            base.globalAlpha = 0;      // 完全透明，屏幕上什么都看不到
            base.fillRect(0, 0, 1, 1);
            base.restore();
            gpu.flush();
        }
    }

    /** 已经提醒过「未注册」的着色器名 */
    private readonly warnedShaders = new Set<string>();

    /** 注册一个特效着色器（谱面带的自定义着色器，或应用自备的） */
    addEffectShader(shader: EffectShader) {
        this.gpu?.addShader(shader);
    }

    /**
     * 重新加载 / 覆盖一个特效着色器
     *
     * 同名旧着色器的编译结果会被 `gpu.addShader` 释放，下一帧按新源码编译。
     * 同时清掉「未注册」的警告记录，之前因缺失被跳过的特效会重新参与渲染。
     */
    reloadShader(shader: EffectShader) {
        if (!shader?.name) return;
        this.warnedShaders.delete(shader.name);
        this.gpu?.addShader(shader);
    }

    /**
     * 显式编译一次着色器做校验
     *
     * 成功返回 `null`，失败返回编译 / 链接错误文本；不会改动已注册的着色器，
     * 也不会把失败结果留在编译缓存里。
     */
    async validateShader(shader: EffectShader): Promise<string | null> {
        if (!this.gpu) return null;
        return this.gpu.validateShader(shader);
    }

    /**
     * 把谱面的 Phira 特效应用到这个帧上。
     *
     * 每个特效的作用范围（Z 轴）：
     *
     * - `global: true` → `0` 到 `GPU_Z_MAX_VALUE`，即整个屏幕（含谱面 UI），
     *   但**永远不含** HUD —— 它正好压在 `GPU_Z_MAX_VALUE` 上，而区间不含右端；
     *   此时 `targetRange` 无效；
     * - 带 `targetRange`（PhiZone Player 的扩展）→ `[minZIndex, maxZIndex)`，
     *   上限只夹到 f32 上界（不再是 16），所以谱师写 `maxZIndex: 100` 也能生效；
     *   只有不写 `targetRange` 时才默认停在 UI 之下；
     * - 都没有 → `[0, GPU_Z_UI)`，谱面自己的 UI 不受影响。
     *
     * 同一时刻可能有多个特效的范围交叠，这里**把区间组装成一棵树**再交给
     * context（一帧只传一个根区间，context 不碰嵌套关系）：
     *
     * - 根区间是 `0` 到 `GPU_Z_MAX_VALUE` 的 no-op，普通特效作为子树挂进去；
     * - global 特效就是根的 `chain`，包住所有窗口，最后整块跑一遍；
     * - 一层包住另一层 → 嵌进去，内层只处理自己那段 z，结果交给外层继续处理；
     * - 相交但互不包含 → 非法组合，丢掉其中一个并计数（右上角显示）。
     *
     * 每帧调用一次即可（内部会先清掉上一帧的设置）。
     */
    applyEffects(beats: number) {
        const gpu = this.gpu;
        if (!gpu) return;

        gpu.clearEffects();
        gpu.time = this.renderingTime;
        this.lastInvalidEffectCount = 0;

        const effects = this.chart.getActiveEffects(beats);
        const windows: EffectWindow[] = [];
        const globalChain: EffectRequest[] = [];
        const missing: string[] = [];

        for (const effect of effects) {
            // 谱面自己写了 progress 就以谱面为准（spread 在后面覆盖），没写才用按区间算的
            const uniforms = normalizeColorUniforms({
                progress: effectProgress(effect, beats),
                ...effect.evalVars(beats)
            });
            const chain = EFFECT_CHAINS[effect.value]?.(uniforms) ?? [{ shader: effect.value, uniforms }];
            for (const request of chain) {
                if (!gpu.getShader(request.shader) && !missing.includes(request.shader)) missing.push(request.shader);
            }

            if (effect.global) {
                globalChain.push(...chain);
                continue;
            }

            // 没写 targetRange 就是「整个谱面」，不碰谱面 UI；
            // 写了的按谱面的来，但仍然不允许伸进只放帧率/时间的覆盖层
            const range = effect.targetRange;
            const from = Math.max(GPU_Z_BASE, range ? range.minZIndex : GPU_Z_BASE);
            const to = Math.min(range ? GPU_Z_MAX_VALUE : GPU_Z_UI, range ? range.maxZIndex : GPU_Z_UI);
            // 整段都在覆盖层上就直接忽略
            if (!(to > from)) continue;
            windows.push({ from, to, exclusive: range?.exclusive === true, chain });
        }

        for (const name of missing) {
            // 每个没注册的着色器只提醒一次，别每帧刷屏
            if (this.warnedShaders.has(name)) continue;
            this.warnedShaders.add(name);
            console.warn(`[Player] 特效着色器未注册，已跳过: ${name}`
                + "（自定义着色器请通过 receive() 的 shaderFetcher 或 addEffectShader() 注册）");
        }

        // 根区间：整条 z 轴、本体是 no-op，普通特效都作为子树挂进去。
        // global 特效就是根自己的链 —— 它包住所有窗口，自然最后整块跑一遍
        const root: EffectRange = { from: GPU_Z_BASE, to: GPU_Z_MAX_VALUE, chain: [], children: [] };

        // exclusive 的先插，非法相交时它留下；其余按声明顺序（sort 是稳定的），先写的留下
        windows.sort((a, b) => Number(b.exclusive) - Number(a.exclusive));

        let dropped = 0;
        for (const window of windows) {
            if (!insertEffectRange(root, window)) dropped++;
        }
        root.chain.push(...globalChain);

        // GPU 噪域特化 pass：作用范围是「背景视频层以上（不含视频层）」到 HUD 之前，
        // 片元着色器里的 screenTexture 就是这一段 z 区间的画面（判定线 / 音符 / UI 等）。
        // 放在谱面特效之后插入：如果某个谱面特效的区间横跨视频层和它以上的内容，
        // 会和这个区间相交而不包含，按约定属于未定义行为，这里直接放弃噪域 pass。
        if (this.noiseGpuMaskActive && this.noiseMaskPackCanvas
            && gpu.getShader(NOISE_AREA_SHADER_NAME)) {
            gpu.invalidateTexture(this.noiseMaskPackCanvas as unknown as TexImageSource);
            const maskTexture = gpu.getTexture(this.noiseMaskPackCanvas as unknown as TexImageSource);
            const noiseRange: EffectRange = {
                from: GPU_Z_ABOVE_VIDEO,
                to: GPU_Z_MAX_VALUE,
                chain: [{
                    shader: NOISE_AREA_SHADER_NAME,
                    textures: { maskTexture },
                }],
            };
            if (!insertEffectRange(root, noiseRange)) dropped++;
        }

        this.lastInvalidEffectCount = dropped;

        // 全是空区间 / 全被丢掉时别让 context 白开一轮离屏渲染
        if (root.chain.length === 0 && root.children!.length === 0) return;
        gpu.setEffect(root);
    }

    /** 本帧每条判定线的 z（`assignLineZ()` 每帧重建） */
    private readonly lineZ = new Map<JudgeLine, number>();

    /**
     * 当前正在渲染的那条线的横向可见范围（谱面坐标）
     *
     * 只有 `scaleOnNotes === 2` 时才有值，`renderNote` 用它做"裁剪"。
     * 一条线的音符是连续渲染的，所以用字段传递是安全的。
     */
    private noteClipSpanX: [number, number] | null = null;



    /**
     * 本帧被视频附着的判定线（视频是列表，可能有好几条）
     *
     * 这些线：按 `appearanceOnAttach` 决定自己怎么画，并且不会被"空线优化"跳过
     * （见 precalculate）—— 视频要用它们的 `renderMatrix`。
     */
    private attachedVideoLines: Set<JudgeLine> = new Set();

    /** 把 `attach.line` 解析成判定线（下标或 id 都认） */
    private findAttachLine(attach: { line: number } | null | undefined) {
        if (!attach) {
            return null;
        }
        const lines = this.chart?.judgeLines ?? [];
        return lines.find(line => line.id === attach.line) ?? lines[attach.line] ?? null;
    }

    /**
     * 临时给接下来的绘制指定 z（PZP 的 `zIndex` / `zIndexHitEffects`）。
     *
     * 只有 GPU 模式有 z 的概念：实例自带 z，`flush()` 时统一按 z 排序，所以
     * `zIndex` 能把对象插到任意两层之间（比如 3.5）。Canvas 2D 是按图层画布
     * 的固定顺序合成的，这里直接忽略，保持原来的层序。
     *
     * `z` 为 `undefined` 时什么都不做 —— 调用方直接传 `note.zIndex` 即可保留默认层。
     */
    setDrawZ(context: PlayContext2D, z: number | undefined) {
        if (!this.gpu || z === undefined) return;
        /*
         * z 是 f64 存的，精度够用，不用再按量程夹——只挡住三种会让排序失效的值：
         * NaN（比较恒 false）、±Infinity（相减得 NaN），以及超出 f64 上界的值。
         * 越界的都收到 `GPU_Z_TOP_VALUE`，仍然严格低于 HUD。
         */
        (context as unknown as { z: number }).z = Number.isNaN(z)
            ? 0
            : Math.min(GPU_Z_TOP_VALUE, Math.max(-GPU_Z_TOP_VALUE, z));
    }

    /**
     * 判定线的 z：`[2, 3)` 里按 `zOrder` 等间距分槽
     *
     * 底图在 0、背景视频在 1，所以判定线必须整体浮在它们上面；但线之间仍然要按
     * 谱师写的 `zOrder` 保持先后。没有 `zIndex` 的线取分槽结果，写了 `zIndex`
     * 的线照旧覆盖（`zIndex` 允许落在两条线之间，比如 2.5）。
     *
     * 每帧重建，谱面被编辑后不用手动通知。Canvas 2D 模式没有 z 的概念，直接跳过。
     */
    private assignLineZ() {
        this.lineZ.clear();
        if (!this.gpu) return;
        const lines = [...(this.chart?.judgeLines ?? [])];
        if (lines.length === 0) return;
        // zOrder 相同也保持稳定：Array.prototype.sort 是稳定排序
        lines.sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0));
        const step = (GPU_Z_LINE_TOP - GPU_Z_LINE_BASE) / lines.length;
        for (let i = 0; i < lines.length; i++) {
            this.lineZ.set(lines[i]!, GPU_Z_LINE_BASE + i * step);
        }
    }

    private update() {
        if (!this.playing) {
            return;
        }
        // 严格模式：先等视频解码跟上这一帧再画；等多久有上限，追不上就先用现有的帧
        requestAnimationFrame(() => {
            const frame = this.strictVideoSync
                ? this.prepareVideo().then(() => this.render())
                : Promise.resolve(this.render());

            frame.catch(error => console.error("[Player] 渲染失败", error)).finally(() => this.update());
        })
        this.lastBeats = this.beats
    }
    play() {
        // 自动播放策略可能让 AudioContext 处于 suspended，点播放时顺手恢复
        if (this.audioContext && this.audioContext.state !== "running") {
            void this.audioContext.resume();
        }
        this.audio.play()
        this.playing = true;
        /*
         * 重新锚定平滑时钟，并标记「等音频真正开始走」。
         *
         * 暂停期间 clockReal 停在旧时刻，直接恢复会让第一帧把整段停顿当成
         * 音频未更新而外推满 60ms，时间轴先跳一下再弹回。
         */
        const audio = this.audio.currentTime ?? 0;
        this.clockAudio = audio;
        this.clockReal = performance.now();
        this.clockValue = audio;
        this.clockPending = true;
        this.update();
        this.dispatchEvent(new Event("play"));
    }
    pause() {
        this.audio.pause()
        this.playing = false
        this.dispatchEvent(new Event("pause"));
    }
// #end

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
// #begin(default,simulator)
        // 纹理已经全部解码好，趁现在（加载阶段）就传到 GPU，别留到播放第一帧
        this.warmup();
// #end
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
// #begin(default,simulator)
            for (const path of chart.scanAllShaders()) await this.loadShader(path);
// #end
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

// #begin(default,simulator)
    /**
     * 取一个自定义特效着色器并注册（已有则跳过）
     * @internal
     */
    async loadShader(path: string) {
        const gpu = this.gpu;
        if (!gpu || !path || gpu.getShader(path)) return;
        const adapter = this.adapter;
        if (!adapter) return this.warnNoAdapter();
        const shader = await this.fetchResource("shader", path, adapter.shader?.(path));
        if (!shader) return;
        // 注册名必须和谱面里的 effect.shader 完全一致，否则查不到；
        // 适配器可能返回去掉 `/` 前缀的路径，统一以请求的 path 为准
        shader.name = path;
        if (gpu.kind === "webgpu" && !shader.wgsl) {
            this.warnResourceOnce(`wgsl:${path}`, `[Player] ${path} 只有 GLSL 版本，WebGPU 后端下会被跳过`);
            return;
        }
        gpu.addShader(shader);
    }
// #end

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

