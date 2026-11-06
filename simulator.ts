/* #only(simulator) {
import { NodeType, NoteType, TC, type Chart, type JudgeLine, type Note } from "kipphi";

import type { Player } from "./player";

/** 标准谱面宽度（和 `player.ts` 里的同名常量一致） */
const STANDARD_WIDTH = 1350;

/**
 * 可玩模拟器：判定 + 进入谱面前的准备场景
 *
 * 设计约束（按需求）：
 * - **谱面只读**：任何判定结果都不写回 `Note` / `JudgeLine`，全部状态留在本类里
 *   （`judged` / `holding` / `touchPoints` 三个集合与哈希表）
 * - 判定窗口：Perfect ±80ms、Good ±160ms，超出即 Miss
 * - 一个触点同时命中多个音符时，取**位置最近**的那个音符头
 * - Flick：触点速度超过阈值才算「可判」；判掉一次后本次加速作废，
 *   速度回落到阈值以下才重新获得资格
 * - Drag：在判定范围内时，如果音符时间已到（早于当前时间）立刻判，
 *   否则留到下一帧再判
 *
 * 坐标：判定统一在**标准坐标系**（1350×900 那一套，`positionX` / `transformedX`
 * 所在的空间）里做，指针按画布矩形等比映射进去。旋转判定线只取平移分量，
 * 属于第一版的近似（见 `SimulatorOptions.hitTest`）。
 */

export type JudgeGrade = "perfect" | "good" | "miss";

/** 音符类型（`NoteType` 的枚举值是数字，这里用名字方便外部读） */
export type JudgeNoteType = "tap" | "hold" | "flick" | "drag";

export interface JudgeResult {
    note: Note;
    line: JudgeLine;
    type: JudgeNoteType;
    grade: JudgeGrade;
    /** 打击时刻（秒，渲染时间轴） */
    time: number;
    /** 与音符判定时刻的偏差（毫秒，正数=晚） */
    deltaMs: number;
}

export interface SimulatorOptions {
    /** Perfect 窗口，缺省 ±80ms */
    perfectMs?: number;
    /** Good 窗口，缺省 ±160ms */
    goodMs?: number;
    /** Flick 的速度阈值，单位「标准坐标/秒」，缺省 2200 */
    flickSpeed?: number;
    /** 判定整体偏移（毫秒），正值表示判定往后挪，缺省 0 */
    offsetMs?: number;
    /** 判定回调 */
    onJudge?: (result: JudgeResult) => void;
    /** 全押上、漏掉（Miss）时也会回调 */
    onMiss?: (note: Note, line: JudgeLine, type: JudgeNoteType) => void;
    /**
     * 自定义命中测试
     *
     * 默认只比较横坐标（`|touchX - noteX|`），要更精确可以在这里换成按
     * 判定线矩阵算出的真实屏幕位置。
     */
    hitTest?: (note: Note, line: JudgeLine, touchX: number) => number;
}

interface NoteTarget {
    note: Note;
    line: JudgeLine;
    type: JudgeNoteType;
    /** 判定时刻（毫秒） */
    timeMs: number;
    /** hold 结束时刻（毫秒），非 hold 等于 `timeMs` */
    endMs: number;
    isHold: boolean;
}

interface TouchPoint {
    id: number;
    /** 标准坐标 */
    x: number;
    y: number;
    /** 速度（标准坐标/秒） */
    speed: number;
    lastX: number;
    lastY: number;
    lastTime: number;
    /** 速度超过阈值 → 有 flick 资格 */
    flickArmed: boolean;
    /** 本次加速已经用掉了 flick 资格，回落之后才能再次获得 */
    flickUsed: boolean;
}

const DEFAULT_PERFECT_MS = 80;
const DEFAULT_GOOD_MS = 160;
const DEFAULT_FLICK_SPEED = 2200;

const TYPE_NAMES: Record<number, JudgeNoteType> = {
    [NoteType.tap]: "tap",
    [NoteType.hold]: "hold",
    [NoteType.flick]: "flick",
    [NoteType.drag]: "drag",
};

/**
 * 可玩模拟器
 *
 * ```ts
 * const simulator = new Simulator(player);
 * simulator.start();          // 进准备场景，点一下才开始
 * ```
 */
export class Simulator {
    /** 判定结果：谱面模型没被碰过，状态都在这里 */
    readonly judged = new Map<Note, JudgeGrade>();
    /** 正在按住的 hold（头判过了、还没松手） */
    readonly holding = new Set<Note>();
    /** 当前触点，按 pointerId */
    readonly touchPoints = new Map<number, TouchPoint>();

    /** 连击、分数之类的派生统计 */
    combo = 0;
    maxCombo = 0;
    perfect = 0;
    good = 0;
    miss = 0;

    private readonly perfectMs: number;
    private readonly goodMs: number;
    private readonly flickSpeed: number;
    private readonly offsetMs: number;
    private readonly options: SimulatorOptions;

    private readonly targets: NoteTarget[] = [];
    /** 已判过的音符（避免每帧线性扫 `targets` 判断 `judged.has`） */
    private readonly settled = new Set<NoteTarget>();
    private cursor = 0;

    private frame = 0;
    private running = false;
    private listening = false;
    private readonly onFrame: () => void;

    constructor(readonly player: Player, options: SimulatorOptions = {}) {
        this.options = options;
        this.perfectMs = options.perfectMs ?? DEFAULT_PERFECT_MS;
        this.goodMs = options.goodMs ?? DEFAULT_GOOD_MS;
        this.flickSpeed = options.flickSpeed ?? DEFAULT_FLICK_SPEED;
        this.offsetMs = options.offsetMs ?? 0;
        this.onFrame = () => this.update();
    }

    /* ------------------------------ 索引 ------------------------------ */

    /**
     * 把谱面里所有音符摊平成一个按时间排序的数组
     *
     * 只读：`Note` / `NoteNode` 一个字段都不改，判定状态全在本类。
     */
    private buildIndex(): void {
        this.targets.length = 0;
        this.settled.clear();
        this.cursor = 0;

        const chart: Chart | undefined = this.player.chart;

        if (!chart) return;

        for (const line of chart.judgeLines) {
            this.collectLine(line, false);
            this.collectLine(line, true);
        }

        this.targets.sort((a, b) => a.timeMs - b.timeMs);
    }

    private collectLine(line: JudgeLine, holds: boolean): void {
        const lists = holds ? line.hnLists : line.nnLists;

        for (const list of lists.values()) {
            let node = list.head.next as unknown as { type: NodeType; notes?: Note[]; next: unknown };

            while (node && node.type !== NodeType.TAIL) {
                const notes = node.notes;

                if (notes) {
                    for (const note of notes) {
                        const type = TYPE_NAMES[note.type];

                        if (!type) continue;

                        this.targets.push({
                            note,
                            line,
                            type,
                            timeMs: TC.toSeconds(note.startTime) * 1000,
                            endMs: TC.toSeconds(note.endTime) * 1000,
                            isHold: type === "hold",
                        });
                    }
                }

                node = node.next as unknown as { type: NodeType; notes?: Note[]; next: unknown };
            }
        }
    }

    /* ------------------------------ 生命周期 ------------------------------ */

    /** 进准备场景：点一下才开始计时 */
    async start(): Promise<void> {
        if (this.targets.length === 0) this.buildIndex();
        await this.ready();
        this.player.play();
        this.resume();
    }

    /** 暂停判定（播放器暂停时也调它，避免暂停期间狂漏音符） */
    pause(): void {
        this.running = false;
        cancelAnimationFrame(this.frame);
    }

    resume(): void {
        if (this.running) return;
        this.running = true;
        this.attachInput();
        this.frame = requestAnimationFrame(this.tick);
    }

    /** 彻底销毁：摘监听、清状态 */
    destroy(): void {
        this.pause();
        this.detachInput();
        this.judged.clear();
        this.holding.clear();
        this.touchPoints.clear();
    }

    /**
     * 进入谱面前的场景
     *
     * 现在是最小实现：在画布上盖一层「点击开始」，等到 pointerdown 才放行。
     * 之后要加倒计时、选难度之类，往这里塞就行。
     */
    async ready(): Promise<void> {
        const canvas = this.player.canvas;
        const context = canvas.getContext("2d");

        if (!context) return;

        const paint = () => {
            context.save();
            context.setTransform(1, 0, 0, 1, 0, 0);
            context.fillStyle = "#000A";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.fillStyle = "#FFF";
            context.textAlign = "center";
            context.textBaseline = "middle";
            context.font = `${Math.round(canvas.height / 12)}px phigros`;
            context.fillText("点击开始", canvas.width / 2, canvas.height / 2);
            context.restore();
        };

        paint();

        await new Promise<void>((resolve) => {
            const once = (): void => {
                canvas.removeEventListener("pointerdown", once);
                resolve();
            };

            canvas.addEventListener("pointerdown", once);
        });
    }

    /* ------------------------------ 每帧 ------------------------------ */

    private tick = (): void => {
        if (!this.running) return;
        this.update();
        this.frame = requestAnimationFrame(this.tick);
    };

    /** 推进一次判定；也可以外部手动调（比如录制时逐帧步进） */
    update(): void {
        if (this.player.chart && this.targets.length === 0) this.buildIndex();

        const nowMs = this.player.time * 1000 + this.offsetMs;

        this.judgeTouches(nowMs);
        this.sweepMissed(nowMs);
    }

    private judgeTouches(nowMs: number): void {
        if (this.touchPoints.size === 0) return;

        for (const touch of this.touchPoints.values()) {
            const target = this.pick(nowMs, touch);

            if (!target) continue;
            if (!this.canJudge(target, nowMs, touch)) continue;

            this.settle(target, this.gradeOf(nowMs - target.timeMs), nowMs - target.timeMs);

            if (target.type === "flick") {
                // 这次加速用掉了：回落之前不再具备 flick 资格
                touch.flickArmed = false;
                touch.flickUsed = true;
            }
        }
    }

    /**
     * 找这个触点当下该判的音符头
     *
     * 多个候选时取**位置最近**的（`hitTest` 默认比横坐标距离）。
     */
    private pick(nowMs: number, touch: TouchPoint): NoteTarget | null {
        const limit = this.goodMs;
        let best: NoteTarget | null = null;
        let bestDistance = Infinity;

        for (let i = this.cursor; i < this.targets.length; i++) {
            const target = this.targets[i]!;

            // 列表按时间升序：离得太远就没必要再往后找
            if (target.timeMs - nowMs > limit) break;
            if (this.settled.has(target)) continue;
            if (nowMs - target.timeMs > limit) continue;

            const distance = this.options.hitTest
                ? this.options.hitTest(target.note, target.line, touch.x)
                : Math.abs(this.noteX(target) - touch.x);

            if (distance < bestDistance) {
                bestDistance = distance;
                best = target;
            }
        }

        return best;
    }

    /** 各类音符的额外条件（flick 资格、drag 的「到点才判」） */
    private canJudge(target: NoteTarget, nowMs: number, touch: TouchPoint): boolean {
        switch (target.type) {
            case "flick":
                return touch.flickArmed && !touch.flickUsed;
            case "drag":
                // 到点立刻判；没到点就留到下一帧
                return target.timeMs <= nowMs;
            default:
                return true;
        }
    }

    private gradeOf(deltaMs: number): JudgeGrade {
        const abs = Math.abs(deltaMs);

        if (abs <= this.perfectMs) return "perfect";
        if (abs <= this.goodMs) return "good";

        return "miss";
    }

    private settle(target: NoteTarget, grade: JudgeGrade, deltaMs: number): void {
        this.settled.add(target);
        this.judged.set(target.note, grade);

        const result: JudgeResult = {
            note: target.note,
            line: target.line,
            type: target.type,
            grade,
            time: target.timeMs / 1000,
            deltaMs,
        };

        if (grade === "miss") {
            this.miss++;
            this.combo = 0;
            this.options.onMiss?.(target.note, target.line, target.type);
        } else {
            this.combo++;
            this.maxCombo = Math.max(this.maxCombo, this.combo);
            if (grade === "perfect") this.perfect++;
            else this.good++;
        }

        if (this.player.simulatorJudge) this.player.simulatorJudge(result);
        this.options.onJudge?.(result);
        this.advanceCursor();
    }

    /** 漏判：过了 Good 窗口还没判的音符 */
    private sweepMissed(nowMs: number): void {
        for (let i = this.cursor; i < this.targets.length; i++) {
            const target = this.targets[i]!;

            if (target.timeMs - nowMs > this.goodMs) break;
            if (this.settled.has(target)) continue;
            if (nowMs - target.timeMs <= this.goodMs) continue;

            this.settle(target, "miss", nowMs - target.timeMs);
        }

        this.advanceCursor();
    }

    /** 把游标推到「第一个还没结算的音符」，省得每帧从头扫 */
    private advanceCursor(): void {
        while (this.cursor < this.targets.length && this.settled.has(this.targets[this.cursor]!)) {
            this.cursor++;
        }
    }

    private noteX(target: NoteTarget): number {
        return target.line.transformedX + target.note.positionX;
    }

    /* ------------------------------ 输入 ------------------------------ */

    private attachInput(): void {
        if (this.listening) return;
        this.listening = true;

        const canvas = this.player.canvas;
        canvas.addEventListener("pointerdown", this.pointerDown);
        canvas.addEventListener("pointermove", this.pointerMove);
        canvas.addEventListener("pointerup", this.pointerUp);
        canvas.addEventListener("pointercancel", this.pointerUp);
    }

    private detachInput(): void {
        if (!this.listening) return;
        this.listening = false;

        const canvas = this.player.canvas;
        canvas.removeEventListener("pointerdown", this.pointerDown);
        canvas.removeEventListener("pointermove", this.pointerMove);
        canvas.removeEventListener("pointerup", this.pointerUp);
        canvas.removeEventListener("pointercancel", this.pointerUp);
    }

    /** 客户端坐标 → 标准坐标（`positionX` / `transformedX` 那一套） */
    private toStandard(event: PointerEvent): { x: number; y: number } {
        const rect = this.player.canvas.getBoundingClientRect();
        const ratio = STANDARD_WIDTH / Math.max(rect.width, 1);

        return {
            x: (event.clientX - rect.left) * ratio,
            y: (event.clientY - rect.top) * ratio,
        };
    }

    private pointerDown = (event: PointerEvent): void => {
        const point = this.toStandard(event);
        const now = performance.now();

        this.touchPoints.set(event.pointerId, {
            id: event.pointerId,
            x: point.x,
            y: point.y,
            speed: 0,
            lastX: point.x,
            lastY: point.y,
            lastTime: now,
            flickArmed: false,
            flickUsed: false,
        });
    };

    private pointerMove = (event: PointerEvent): void => {
        const touch = this.touchPoints.get(event.pointerId);

        if (!touch) return;

        const point = this.toStandard(event);
        const now = performance.now();
        const dt = Math.max(now - touch.lastTime, 1) / 1000;
        const speed = Math.hypot(point.x - touch.lastX, point.y - touch.lastY) / dt;

        touch.x = point.x;
        touch.y = point.y;
        touch.speed = speed;
        touch.lastX = point.x;
        touch.lastY = point.y;
        touch.lastTime = now;

        if (speed >= this.flickSpeed) {
            // 加速到阈值：获得 flick 资格（上一次用掉之后要等回落才会重新给）
            if (!touch.flickUsed) touch.flickArmed = true;
        } else {
            // 回落：资格和「用掉了」一起复位
            touch.flickArmed = false;
            touch.flickUsed = false;
        }
    };

    private pointerUp = (event: PointerEvent): void => {
        this.touchPoints.delete(event.pointerId);
    };
}
} */

/* #only(simulator) {
export default Simulator;
} */
