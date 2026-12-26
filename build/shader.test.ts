import { describe, expect, it } from "bun:test";

// player.ts 顶层会碰浏览器全局（polyfill / 类型引用），在 bun 里先垫一层最小桩
const g = globalThis as any;
g.window ??= g;
g.document ??= {
    createElement: () => ({
        width: 0,
        height: 0,
        style: {},
        getContext: () => null,
        addEventListener: () => {},
    }),
};
g.navigator ??= {};
g.HTMLCanvasElement ??= class {};
g.HTMLImageElement ??= class {};
g.HTMLAudioElement ??= class {};
g.ImageBitmap ??= class {};
g.VideoFrame ??= class {};
g.AudioContext ??= class {};

const { Player } = await import("../player");

function fakePlayer(gpu: unknown) {
    const player = Object.create(Player.prototype) as any;
    player.gpu = gpu;
    player.warnedShaders = new Set(["/a.glsl"]);
    return player;
}

describe("Player 着色器热更新", () => {
    it("reloadShader 覆盖注册并清掉未注册警告", () => {
        const added: unknown[] = [];
        const player = fakePlayer({ addShader: (shader: unknown) => added.push(shader) });
        const shader = { name: "/a.glsl", glsl: "void main(){}" };

        player.reloadShader(shader);

        expect(added).toEqual([shader]);
        expect(player.warnedShaders.has("/a.glsl")).toBe(false);
    });

    it("validateShader 把校验委托给 GPU 上下文", async () => {
        const seen: unknown[] = [];
        const shader = { name: "/a.glsl", glsl: "bad" };
        const player = fakePlayer({
            addShader: () => {},
            validateShader: async (item: unknown) => {
                seen.push(item);
                return "compile error";
            },
        });

        expect(await player.validateShader(shader)).toBe("compile error");
        expect(seen).toEqual([shader]);
    });

    it("没有 GPU 上下文时校验直接通过", async () => {
        const player = Object.create(Player.prototype) as any;
        player.gpu = null;
        expect(await player.validateShader({ name: "/a.glsl", glsl: "bad" })).toBeNull();
    });
});
