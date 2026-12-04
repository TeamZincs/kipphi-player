# 透明视频（alpha 视频）接入指南

面向 **KPA 编辑器 / 播放器侧的接入方**。看完这一篇就能把「带透明通道的背景视频」接对，包括**后端预生成遮罩**的缓存方案。

---

## 0. 一句话背景

浏览器里只有 `<video>` 元素能解出 VP8/VP9 WebM 的 alpha 通道；WebCodecs 的 `VideoDecoder` 给它同样的文件只会吐出 `NV12`，alpha 在进入 JS 之前就没了（实测）。

所以播放器里有两条实现：

| 实现 | 解码方式 | alpha | seek / 倒放 |
|---|---|---|---|
| `VideoElementSource` | `<video>` + `drawImage` | ✅ 原生保留 | ❌ 逐帧 seek，会卡 |
| `MaskedVideoSource` | WebCodecs：颜色流 + 遮罩流合成 | ✅ 靠遮罩还原 | ✅ 帧级索引 |

`createVideoSource()` 会在两者之间**自动选择**，并且（默认）**先给你能用的 `<video>` 源，再在后台换成遮罩源**，切换发生在源对象内部 —— 你不需要监听回调，也不需要替换引用。

---

## 1. 快速上手

```ts
import { createVideoSource, setWasmPath } from "./video";

// web-demuxer 的 wasm 位置，按你的打包方式设置一次即可
setWasmPath("/wasm-files/web-demuxer.wasm");

const source = await createVideoSource(file);           // File | string(URL) 都可以

// 之后跟普通视频源完全一样
source.duration;                                        // 秒
const frame = source.getFrame(localSeconds);            // VideoFrame | null
await source.prepare(localSeconds);                     // 需要精确一帧时先等
source.destroy();                                       // 不用了记得释放
```

- `localSeconds` 是**视频自己时间轴**上的秒数（= 谱面时间 − 该视频的起始时间），不是全曲时间。
- **返回的 `VideoFrame` 由源对象持有**，下一次取帧时会被 `close()`，调用方**不要**自己 close。
- 源对象只在浏览器主线程、有 `document` 的环境里可用（内部要建 `<video>` / canvas / SVG 滤镜）。

---

## 2. 选项

```ts
interface VideoSourceOptions {
    alphaMode?: "auto" | "element" | "preprocess";  // 缺省 "auto"
    mask?: Blob | File | string;                    // 预生成的遮罩视频（推荐）
    alphaProgress?: (percent: number) => void;      // 抓帧预处理的进度 0~1
    videoDrift?: number;                            // <video> 阶段允许的漂移，秒，缺省 0.2

    // 下面这些只影响 WebCodecs 转码路径，透明视频一般不用动
    gopSize?: number;        // 重编码 GOP，缺省 10
    encodeWidth?: number;    // 缺省 1280
    encodeHeight?: number;   // 缺省 720
    bitrate?: number;        // 缺省 4 Mbps
    codec?: string;          // 缺省按 H.264 Baseline → 其它档位 → VP8 依次尝试
    bufferSize?: number;     // 每个方向保留的帧数，缺省 12
    reverse?: boolean;       // 是否额外编一条反向流（流畅倒放），缺省 true
    alpha?: boolean;         // 强制保留/丢弃 alpha（透明视频已改走遮罩，这里基本用不到）
}
```

### `alphaMode` 三档

| 值 | 行为 | 什么时候用 |
|---|---|---|
| `"auto"`（缺省） | 立刻返回 `<video>` 源；后台生成遮罩流，好了之后在**源内部**无缝切换 | 交互播放（编辑器、游玩） |
| `"element"` | 只用 `<video>`，不做任何升级 | 只想立刻有画面、不在乎倒放 |
| `"preprocess"` | 等遮罩流完全准备好才返回（期间 `await` 会阻塞） | 离线导出 / 录制，不能有中途换源 |

`"auto"` 下可以读 `source.stage` 判断当前阶段：

```ts
if (source instanceof UpgradableVideoSource) {
    source.stage;   // "element" → "masked"
}
```

不需要轮询，它只用于显示「正在优化画面…」这类提示。

---

## 3. 预生成遮罩（推荐，KPA 后端做）

自己抓帧生成遮罩要把源**完整播一遍**（耗时 ≈ 视频时长）。交给后端用 ffmpeg 生成一次、缓存到磁盘，就能做到「第二次打开秒开」。

### 3.1 生成命令

```sh
# 从透明视频里抽出 alpha，存成普通 H.264 灰度视频
ffmpeg -i siren.webm -vf alphaextract -c:v libx264 -pix_fmt yuv420p -crf 18 siren.mask.mp4
```

- `alphaextract` 输出的是灰度图：**白 = 不透明，黑 = 全透明**（正好是播放器要的「亮度 = alpha」）；
- 容器/编码随便（H.264 最好，硬解快）；尺寸、帧率、时长最好和源一致，不一致也能用（播放器按时间取帧，尺寸会缩放）。

### 3.2 缓存建议

```
<cacheDir>/video-mask/<源文件内容哈希>.mp4
```

- 用**文件内容哈希**（不是路径+mtime），源被替换时自动失效；
- 生成放在后端线程里做，前端先按 `alphaMode: "auto"` 立刻播（`<video>` 阶段已经有 alpha，观感不差）；
- 下次打开把缓存文件传给 `mask` 即可。

### 3.3 传给播放器

```ts
// Tauri 侧：读成 File（Blob 也行）
const bytes = await readFile(maskPath);
const maskFile = new File([bytes], "siren.mask.mp4", { type: "video/mp4" });

const source = await createVideoSource(sourceFile, { mask: maskFile });
```

```ts
// 也可以直接给 URL / 绝对路径字符串
const source = await createVideoSource(sourceFile, { mask: "asset://localhost/…/siren.mask.mp4" });
```

给了 `mask` 之后：

- **不再抓帧**，颜色流走普通 WebCodecs 转码（硬件编码，比抓帧快一个数量级）；
- `alphaProgress` 不会被调用；
- `alphaMode: "auto"` 下这时升级几乎是瞬间的（转码真做完的那一刻），通常第一帧就已经是 `masked` 阶段。

---

## 4. 生命周期

```ts
const source = await createVideoSource(file);

// 播放循环里
const frame = source.getFrame(t);
if (frame) draw(frame);

// 切谱面 / 换视频时
source.destroy();
```

- `destroy()` 会停掉 `<video>`、关掉解码器、释放遮罩流，**不会**再调用任何回调；
- `"auto"` 阶段如果遮罩流在 `destroy()` 之后才准备好，内部会直接销毁它，不会泄漏；
- 同一个 `File` 不要重复创建多个源（每个源都会各转一遍码）。

---

## 5. 播放器契约

```ts
interface VideoFrameSourceLike {
    readonly duration: number;                 // 媒体时长（秒）
    getFrame(time: number): VideoFrame | null; // 没有可用帧时返回 null
    prepare(time: number): Promise<void>;      // 等这一帧解出来
    destroy?(): void;
}
```

| 方法 | 语义 |
|---|---|
| `getFrame(t)` | 尽量给最近的帧；连续播放时不要在外部逐帧 `prepare`（会打断解码流水） |
| `prepare(t)` | 只在**暂停 / 拖进度条 / 需要精确一帧**时调用 |
| 返回的帧 | 归源所有，下次取帧时被 close —— 不要自己 close，也不要跨多帧长期持有 |
| `duration` | 用来算视频的结束时刻：`起始拍 + duration` |

透明视频的 `<video>` 阶段还额外遵守一条：**只有时间窗在 `[0, duration)` 内才取帧**，超出就当作没了（和 Phira/PZP 一致）。

---

## 6. 排障对照表

| 控制台 | 含义 |
|---|---|
| `[video] xxx 带透明通道，先用 <video> 解码（可正常显示 alpha）` | 检测到了 alpha，进入透明视频分支 |
| `[video] xxx 使用预生成的遮罩视频` | 用了你传的 `mask` |
| `[video] xxx 没有预生成遮罩，开始抓帧预处理…` | 没传 `mask`，正在自己生成（耗时 ≈ 时长） |
| `[video] xxx 遮罩流就绪，切换到 WebCodecs 合成` | 升级完成，此后 seek / 倒放走帧级索引 |
| `[video] 遮罩视频读取失败` | `mask` 文件不是可读的视频，或 wasm 路径没配 |
| 画面有 alpha 但倒放很卡 | 还停在 `element` 阶段（遮罩没生成完 / 生成失败），看上面几条 |

---

## 7. 单独判断「这个视频有没有透明通道」

导入素材 / 决定要不要让后端生成遮罩时，可以**只问这一个问题**，不用建视频源、不用解码：

```ts
import { probeTransparency } from "./video";

const hasAlpha = await probeTransparency(file);   // File | Blob | string(URL)
```

- 返回 `Promise<boolean>`：`true` = 带 alpha，`false` = 不带（或读不出来，见下）；
- **开销极小**：只读文件头 1MB（`File`/`Blob` 走 `slice`，URL 走一次 `Range` 请求），不解码、不建解码器；
- 判断规则：
  - 容器是 EBML（WebM/MKV）**且**存在 `AlphaMode = 1`（字节 `53 C0 81 01`）→ `true`；
  - 其它容器（mp4/mov…）→ `false`（H.264 这类根本装不下 alpha）；
- **不看文件名、不看扩展名**：KPA 如果把视频都包成 `new File([...], "file.mp4")`，结论依然正确；
- 读失败（文件损坏、Range 不被支持）一律返回 `false`，不会抛异常 —— 最坏情况只是按普通视频处理。

典型用法（让后端只对真正需要的素材生成遮罩）：

```ts
if (await probeTransparency(sourceFile)) {
    const mask = await ensureMaskCache(sourceFile);   // 后端 ffmpeg alphaextract，带上缓存
    return createVideoSource(sourceFile, { mask });
}
return createVideoSource(sourceFile);                 // 普通视频，走 WebCodecs 快路径
```

> `createVideoSource()` 内部也是用同一个函数做分流，所以上面的判断和播放器的选择**一定一致**，不会出现「你判成透明、播放器却走了普通路径」。`siren.webm` 这类走透明路径，普通 `xxx.mp4` 仍然走原来的 WebCodecs 快路径，行为完全不变。
