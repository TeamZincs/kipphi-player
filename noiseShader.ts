/**
 * GPU 噪域着色器
 *
 * 这是 GPU 渲染路径里唯一需要你手写的部分，CPU 侧的框架（遮罩打包、纹理上传、
 * 作用范围、场景快照）已经搭好了。下面是可运行的占位实现，直接改成你想要的效果即可。
 *
 * ── 可用输入 ──────────────────────────────────────────────────────────────
 *
 * `screenTexture`：背景视频层以上（不含背景视频层本身）的全部内容，
 *                  预乘 alpha。相当于官方 NoiseField 里能拿到的场景颜色。
 * `maskTexture`：  噪域遮罩纹理，预乘 alpha，黑底不透明（alpha 恒为 1），
 *                  三个状态分别放在三个颜色通道里：
 *                    R = disabled（不活跃）
 *                    G = ready（预警）
 *                    B = active（激活）
 *                  通道值是 0..1 的覆盖度；CPU 已按后端处理好 Y 翻转，
 *                  直接用与 `screenTexture` 相同的 `uv` 采样即可。
 * `uv`：           0..1 屏幕坐标，与 `screenTexture` 对齐（WGSL 里是 `in.uv`）。
 * `screenSize`：   画布像素尺寸 vec2。
 * `time`：         当前播放时间（秒）。
 *
 * 另外可以在 GLSL 里自行声明 `uniform` / 在 WGSL 里用 `// @uniform` 注释
 * 添加自定义参数，播放器暂时不会自动传值，默认值会生效；如果想从 CPU 传参，
 * 可以后续在 `Player.applyEffects()` 里给噪域请求补 `uniforms`。
 *
 * 输出：处理后的「背景视频层以上」画面，预乘 alpha，按 over 混合叠回底层。
 * 注意 `screenTexture` 里已经包含判定线、音符、谱面 UI 等所有高于视频层的内容；
 * 背景视频本身不在里面，所以这里不需要（也拿不到）视频纹理。
 *
 * ── 约束 ──────────────────────────────────────────────────────────────────
 *
 * 如果谱面的某个 Effect 的作用区间同时跨过背景视频层和它以上的内容，
 * 噪域 pass 和这个 Effect 的区间会冲突，此时行为未定义——CPU 侧会直接跳过
 * 噪域 pass（保留谱面 Effect）。
 */
import type { EffectShader } from "./context";
import { NOISE_AREA_SHADER_NAME } from "./noiseArea";

export const NOISE_AREA_SHADER: EffectShader = {
    name: NOISE_AREA_SHADER_NAME,
    /** 额外纹理输入：名字要和 GLSL uniform / WGSL 全局变量名一致 */
    textures: ["maskTexture"],
    glsl: `
        void main() {
            vec4 scene = texture2D(screenTexture, uv);
            vec3 m = texture2D(maskTexture, uv).rgb;

            // 占位实现：直接把三个状态按预乘 alpha 叠到场景上。
            // 想写噪点边缘 / 位移 / 描边 / 发光 / 场景扰动，都在这里改。
            vec4 color = scene;

            if (m.r > 0.001) {
                // disabled：浅红色
                vec4 layer = vec4(1.0, 0.6, 0.6, 1.0) * (m.r * 0.55);
                color = layer + color * (1.0 - layer.a);
            }
            if (m.g > 0.001) {
                // ready：白色快速闪烁
                float blink = 0.15 + 0.65 * (0.5 + 0.5 * sin(time * 37.9));
                vec4 layer = vec4(1.0, 1.0, 1.0, 1.0) * (m.g * blink);
                color = layer + color * (1.0 - layer.a);
            }
            if (m.b > 0.001) {
                // active：暗红填充
                vec4 layer = vec4(0.714, 0.235, 0.235, 1.0) * (m.b * 0.667);
                color = layer + color * (1.0 - layer.a);
            }

            gl_FragColor = color;
        }
    `,
    wgsl: `
        let scene = textureSample(screenTexture, samp, in.uv);
        let m = textureSample(maskTexture, samp, in.uv).rgb;

        // 占位实现：与 GLSL 版保持一致，可自由改写
        var color = scene;

        if (m.r > 0.001) {
            let layer = vec4f(1.0, 0.6, 0.6, 1.0) * (m.r * 0.55);
            color = layer + color * (1.0 - layer.a);
        }
        if (m.g > 0.001) {
            let blink = 0.15 + 0.65 * (0.5 + 0.5 * sin(time * 37.9));
            let layer = vec4f(1.0, 1.0, 1.0, 1.0) * (m.g * blink);
            color = layer + color * (1.0 - layer.a);
        }
        if (m.b > 0.001) {
            let layer = vec4f(0.714, 0.235, 0.235, 1.0) * (m.b * 0.667);
            color = layer + color * (1.0 - layer.a);
        }

        return color;
    `,
};
