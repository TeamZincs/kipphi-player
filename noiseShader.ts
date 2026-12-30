/**
 * GPU 噪域着色器
 *
 * 这是 GPU 渲染路径里唯一需要手写的部分，CPU 侧的框架（遮罩打包、纹理上传、
 * 作用范围、场景快照）已经搭好了。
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
        precision highp float;

        float hash21(vec2 p) {
            vec3 p3 = fract(vec3(p.xyx) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
        }
        float hash31(vec3 p) {
            return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        }
        float hash13(vec3 p3) {
            p3 = fract(p3 * 0.1031);
            p3 += dot(p3, p3.zyx + 31.32);
            return fract((p3.x + p3.y) * p3.z);
        }
        float valueNoise(vec3 p) {
            vec3 i = floor(p);
            vec3 fr = fract(p);
            vec3 u = fr * fr * (3.0 - 2.0 * fr);

            float a = hash31(i + vec3(0.0, 0.0, 0.0));
            float b = hash31(i + vec3(1.0, 0.0, 0.0));
            float c = hash31(i + vec3(0.0, 1.0, 0.0));
            float d = hash31(i + vec3(1.0, 1.0, 0.0));
            float e = hash31(i + vec3(0.0, 0.0, 1.0));
            float f = hash31(i + vec3(1.0, 0.0, 1.0));
            float g = hash31(i + vec3(0.0, 1.0, 1.0));
            float h = hash31(i + vec3(1.0, 1.0, 1.0));

            return mix(
                mix(mix(a, b, u.x), mix(c, d, u.x), u.y),
                mix(mix(e, f, u.x), mix(g, h, u.x), u.y),
                u.z
            );
        }
        float valueNoise2(vec2 p) {
            vec2 i = floor(p);
            vec2 fr = fract(p);
            vec2 u = fr * fr * (3.0 - 2.0 * fr);
            float a = hash21(i);
            float b = hash21(i + vec2(1.0, 0.0));
            float c = hash21(i + vec2(0.0, 1.0));
            float d = hash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }

        float roundHalfUp(float v) {
            return floor(v + 0.5);
        }
        float discretize(float v, float base, float modulus) {
            float i = roundHalfUp(v * base);
            if (mod(i, modulus) == 0.0) {
                return i / base;
            }
            return 0.0;
        }

        // 与 Canvas displaceNoiseMaskPixels 同构的域扭曲：
        // 噪声网格频率 / 漂移速度 / 位移幅度按 4px 低分辨率遮罩对齐，
        // 只是把 256×256 的 BlockNoise 纹理换成程序化 valueNoise2。
        vec2 warpOffset(vec2 coord, float t) {
            vec2 p = coord * vec2(90.88, 43.52);
            float shift = t * 5.525;
            vec2 dir = vec2(0.70710678, 0.70710678);
            vec2 perp = vec2(-0.70710678, 0.70710678);
            // valueNoise2 的 std 约 0.19，乘 0.7 后接近 BlockNoise1 的 0.132
            float a1 = (valueNoise2(p + dir * shift) - 0.5) * 0.7;
            float a2 = (valueNoise2(p + perp * shift) - 0.5) * 0.7;
            return (dir * a1 + perp * a2) * 0.1;
        }

        // 在输出格子网格上判断某个格子是否落在扭曲后的 active 区域里
        bool activeAtCell(vec2 cell, vec2 stepUV, float t) {
            vec2 warped = cell + warpOffset(cell, t);
            vec2 warpedCell = (floor(warped / stepUV) + 0.5) * stepUV;
            return texture2D(maskTexture, warpedCell).b > 0.5;
        }

        void main() {
            vec4 scene = texture2D(screenTexture, uv);
            vec2 logicalSize = vec2(screenSize.x / screenSize.y * 900.0, 900.0);
            vec2 stepUV = vec2(4.0 / logicalSize.x, 4.0 / logicalSize.y);
            vec2 cellUV = (floor(uv / stepUV) + 0.5) * stepUV;
            vec2 sliceUV = vec2(cellUV.x, (floor(uv.y / (stepUV.y * 2.0)) + 0.5) * stepUV.y * 2.0);

            float discreteTime = floor(time * 30.0) / 30.0;
            float discreteTime2 = floor(time * 10.0) / 10.0;

            // 低分辨率 + 离散性：扭曲偏移在 4px 格子中心求值，扭曲后的坐标
            // 再吸附回格子中心，输出在格内恒定，边缘保持像素块状。
            bool active = activeAtCell(cellUV, stepUV, discreteTime);

            // 描边在输出格子空间外扩 1 格（8 邻域）：每个邻格都用它自己的
            // 扭曲坐标判断，避免扭曲梯度大的地方跳格导致漏描边。
            bool edge = false;
            if (!active) {
                for (int i = -1; i <= 1; i++) {
                    for (int j = -1; j <= 1; j++) {
                        if (i != 0 || j != 0) {
                            vec2 neighborCell = cellUV + vec2(float(i), float(j)) * stepUV;
                            if (activeAtCell(neighborCell, stepUV, discreteTime)) {
                                edge = true;
                            }
                        }
                    }
                }
            }

            vec3 m = texture2D(maskTexture, cellUV).rgb;
            float lowFreqNoiseValue = valueNoise(vec3(cellUV * 25.0, discreteTime2));
            float highFreqNoiseValue = valueNoise(vec3(cellUV * 100.0, discreteTime * 4.0)) - 0.5;
            float highFreqNoiseValue2 = valueNoise(vec3(-cellUV * 100.0, discreteTime * 4.0)) - 0.5;

            vec4 color = scene;
            if (active) {
                // active：暗红填充 + 离散高光
                float discreteRatio = discretize(hash13(vec3(sliceUV * 10.0, highFreqNoiseValue + 0.5)), 20.0, 5.0);
                vec4 layer = mix(vec4(0.714, 0.235, 0.235, 1.0) * 0.667, vec4(1.0, 0.364, 0.455, 0.7), discreteRatio);
                color = layer + color * (1.0 - layer.a);
                vec4 backdropColor = texture2D(screenTexture, sliceUV + vec2(highFreqNoiseValue * 16.0 * stepUV.x, highFreqNoiseValue2 * 16.0 * stepUV.y));
                color = backdropColor + color * (1.0 - backdropColor.a);
            } else if (edge) {
                color = vec4(1.000, 0.300, 0.300, 1.0);
            } else {
                if (m.r > 0.001) {
                    // disabled：浅红色 + 离散高光
                    float discreteRatio = pow(discretize(hash13(vec3(sliceUV, lowFreqNoiseValue)), 40.0, 10.0), 2.0);
                    vec4 layer = mix(vec4(0.65, 0.3, 0.3, 0.50), vec4(1.0, 0.4, 0.4, 0.60), discreteRatio);
                    color = layer + color * (1.0 - layer.a);
                }
                if (m.g > 0.001) {
                    // ready：白色快速闪烁
                    float blink = 0.15 + 0.65 * (0.5 + 0.5 * sin(time * 37.9));
                    vec4 layer = vec4(1.0, 1.0, 1.0, 1.0) * (m.g * blink);
                    color = layer + color * (1.0 - layer.a);
                }
            }

            gl_FragColor = color;
        }
    `,
    wgslPrelude: `
        fn hash21(p: vec2f) -> f32 {
            var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
            p3 = p3 + vec3f(dot(p3, p3.yzx + vec3f(33.33)));
            return fract((p3.x + p3.y) * p3.z);
        }
        fn hash31(p: vec3f) -> f32 {
            return fract(sin(dot(p, vec3f(12.9898, 78.233, 37.719))) * 43758.5453);
        }
        fn hash13(p3in: vec3f) -> f32 {
            var p3 = fract(p3in * 0.1031);
            p3 = p3 + vec3f(dot(p3, p3.zyx + vec3f(31.32)));
            return fract((p3.x + p3.y) * p3.z);
        }
        fn valueNoise(p: vec3f) -> f32 {
            let i = floor(p);
            let fr = fract(p);
            let u = fr * fr * (3.0 - 2.0 * fr);

            let a = hash31(i + vec3f(0.0, 0.0, 0.0));
            let b = hash31(i + vec3f(1.0, 0.0, 0.0));
            let c = hash31(i + vec3f(0.0, 1.0, 0.0));
            let d = hash31(i + vec3f(1.0, 1.0, 0.0));
            let e = hash31(i + vec3f(0.0, 0.0, 1.0));
            let f = hash31(i + vec3f(1.0, 0.0, 1.0));
            let g = hash31(i + vec3f(0.0, 1.0, 1.0));
            let h = hash31(i + vec3f(1.0, 1.0, 1.0));

            return mix(
                mix(mix(a, b, u.x), mix(c, d, u.x), u.y),
                mix(mix(e, f, u.x), mix(g, h, u.x), u.y),
                u.z
            );
        }
        fn valueNoise2(p: vec2f) -> f32 {
            let i = floor(p);
            let fr = fract(p);
            let u = fr * fr * (3.0 - 2.0 * fr);
            let a = hash21(i);
            let b = hash21(i + vec2f(1.0, 0.0));
            let c = hash21(i + vec2f(0.0, 1.0));
            let d = hash21(i + vec2f(1.0, 1.0));
            return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }
        fn roundHalfUp(v: f32) -> f32 {
            return floor(v + 0.5);
        }
        fn discretize(v: f32, base: f32, modulus: f32) -> f32 {
            let i = roundHalfUp(v * base);
            let m = i - floor(i / modulus) * modulus;
            if (m == 0.0) {
                return i / base;
            }
            return 0.0;
        }
        fn warpOffset(coord: vec2f, t: f32) -> vec2f {
            let p = coord * vec2f(90.88, 43.52);
            let shift = t * 5.525;
            let dir = vec2f(0.70710678, 0.70710678);
            let perp = vec2f(-0.70710678, 0.70710678);
            let a1 = (valueNoise2(p + dir * shift) - 0.5) * 0.7;
            let a2 = (valueNoise2(p + perp * shift) - 0.5) * 0.7;
            return (dir * a1 + perp * a2) * 0.1;
        }
        fn sampleMask(tex: texture_2d<f32>, s: sampler, coord: vec2f) -> vec3f {
            return textureSampleLevel(tex, s, coord, 0.0).rgb;
        }
        fn activeAtCell(tex: texture_2d<f32>, s: sampler, cell: vec2f, stepUV: vec2f, t: f32) -> bool {
            let warped = cell + warpOffset(cell, t);
            let warpedCell = (floor(warped / stepUV) + vec2f(0.5)) * stepUV;
            return sampleMask(tex, s, warpedCell).b > 0.5;
        }

    `,
    wgsl: `
        let scene = textureSample(screenTexture, samp, in.uv);
        let logicalSize = vec2f(screenSize.x / screenSize.y * 900.0, 900.0);
        let stepUV = vec2f(4.0 / logicalSize.x, 4.0 / logicalSize.y);
        let cellUV = (floor(in.uv / stepUV) + vec2f(0.5)) * stepUV;
        let sliceUV = vec2f(cellUV.x, (floor(in.uv.y / (stepUV.y * 2.0)) + 0.5) * stepUV.y * 2.0);

        let discreteTime = floor(time * 30.0) / 30.0;
        let discreteTime2 = floor(time * 10.0) / 10.0;

        let active = activeAtCell(maskTexture, samp, cellUV, stepUV, discreteTime);

        var edge = false;
        if (!active) {
            for (var i = -1; i <= 1; i = i + 1) {
                for (var j = -1; j <= 1; j = j + 1) {
                    if (i != 0 || j != 0) {
                        let neighborCell = cellUV + vec2f(f32(i), f32(j)) * stepUV;
                        if (activeAtCell(maskTexture, samp, neighborCell, stepUV, discreteTime)) {
                            edge = true;
                        }
                    }
                }
            }
        }

        let m = sampleMask(maskTexture, samp, cellUV);
        let lowFreqNoiseValue = valueNoise(vec3f(cellUV * 25.0, discreteTime2));
        let highFreqNoiseValue = valueNoise(vec3f(cellUV * 100.0, discreteTime * 4.0)) - 0.5;
        let highFreqNoiseValue2 = valueNoise(vec3f(-cellUV * 100.0, discreteTime * 4.0)) - 0.5;

        var color = scene;
        if (active) {
            let discreteRatio = discretize(hash13(vec3f(sliceUV * 10.0, highFreqNoiseValue + 0.5)), 20.0, 5.0);
            let layer = mix(vec4f(0.714, 0.235, 0.235, 1.0) * 0.667, vec4f(1.0, 0.364, 0.455, 0.7), discreteRatio);
            color = layer + color * (1.0 - layer.a);
            let backdropColor = textureSampleLevel(
                screenTexture, samp,
                sliceUV + vec2f(highFreqNoiseValue * 16.0 * stepUV.x, highFreqNoiseValue2 * 16.0 * stepUV.y),
                0.0
            );
            color = backdropColor + color * (1.0 - backdropColor.a);
        } else if (edge) {
            color = vec4f(1.0, 0.3, 0.3, 1.0);
        } else {
            if (m.r > 0.001) {
                let discreteRatio = pow(discretize(hash13(vec3f(sliceUV, lowFreqNoiseValue)), 40.0, 10.0), 2.0);
                let layer = mix(vec4f(0.65, 0.3, 0.3, 0.50), vec4f(1.0, 0.4, 0.4, 0.60), discreteRatio);
                color = layer + color * (1.0 - layer.a);
            }
            if (m.g > 0.001) {
                let blink = 0.15 + 0.65 * (0.5 + 0.5 * sin(time * 37.9));
                let layer = vec4f(1.0, 1.0, 1.0, 1.0) * (m.g * blink);
                color = layer + color * (1.0 - layer.a);
            }
        }

        return color;
    `,
};
