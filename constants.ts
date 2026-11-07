/**
 * Hold 的末尾这一段不要求按住（毫秒）
 *
 * 判定时把 `endMs - PLAY_HOLD_TAIL` 当成「必须按到」的时刻；
 * 时长比这还短的 hold，头判完下一帧就会结算。
 */
export const PLAY_HOLD_TAIL = 200;

export const NOTE_WIDTH = 200;
export const NOTE_HEIGHT = 30;