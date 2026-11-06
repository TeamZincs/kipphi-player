import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { compile } from "condcomp";

/**
 * 生成 simulator 构建
 *
 * 产物全放在 `simulator/` 子目录：
 *
 * ```
 * simulator/index.ts      ← 由 index.ts 按 simulator tag 编译
 * simulator/player.ts     ← 同上（带可玩逻辑）
 * simulator/matrix.ts     ← 转发：export * from "../matrix"
 * ...
 * ```
 *
 * 只有带条件编译标记的模块需要真正编译；其余模块原样转发到上一级，
 * 这样编译产物内部的 `./matrix` 之类相对引用能在这里解析到。
 */

const OUT_DIR = "simulator";

/** 带标记的模块要编译，其余的纯转发 */
function hasMarkers(source: string): boolean {
    return /#(begin|only)\(/.test(source);
}

const files = readdirSync(".", { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => entry.name)
    // 构建脚本自己不进产物
    .filter((name) => !name.startsWith("."));

mkdirSync(OUT_DIR, { recursive: true });

let compiled = 0;
let forwarded = 0;

for (const name of files) {
    const source = readFileSync(name, "utf-8").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    const target = join(OUT_DIR, name);

    // 入口必须编译：它自己可能没有标记，但它的 `./player` 要解析到 simulator/ 里那份
    if (name === "index.ts" || hasMarkers(source)) {
        writeFileSync(target, compile(source, ["simulator"]), "utf-8");
        compiled++;
    } else {
        // 纯转发：`./matrix` 在 simulator/ 里也能解析到。
        // 没有 export 的模块（polyfill 那种纯副作用文件）不能 `export *`，改成 import
        const forwardedName = name.replace(/\.ts$/, "");
        const forward = /^\s*export\s/m.test(source)
            ? `export * from "../${forwardedName}";`
            : `import "../${forwardedName}";`;

        writeFileSync(target, `${forward}\n`, "utf-8");
        forwarded++;
    }
}

// 只生成 TS，不打包：这个库只分发源码，消费者自己用 vite / bun 去构建
console.log(`[simulator] 编译 ${compiled} 个、转发 ${forwarded} 个 → ${OUT_DIR}/（只有 .ts）`);

/**
 * 类型检查
 *
 * 必要的一步：`#only(simulator)` 在默认源码里是块注释，tsc 根本看不见里面的代码，
 * 而 `bun build` 只转译不查类型。像「模块级 const 引用了后面才声明的常量」
 * （TDZ）这种错，只有切出来、生成成真 TS 之后才暴露。
 */
// 参数和平时手跑的那套一致：不给 target/lib 的话 tsc 会按 ES3 处理，
// `for (const x of set)` 之类全会误报
const check = Bun.spawnSync(
    [
        "bun",
        "node_modules/typescript/bin/tsc",
        "--noEmit",
        "--target", "esnext",
        "--module", "preserve",
        "--moduleResolution", "bundler",
        "--lib", "es2020,dom",
        "--skipLibCheck",
        join(OUT_DIR, "index.ts"),
    ],
    { stdout: "pipe", stderr: "pipe" },
);

const report = `${check.stdout?.toString() ?? ""}${check.stderr?.toString() ?? ""}`;
// `respack.ts` 的 drawImage 重载在 TS 5 下本来就报 TS2349，与 simulator 无关，
// 不能让它把整个构建卡住；其它文件的错误一律视为失败
// 只看我们自己生成的文件：`kipphi` 现在直接吃 src，它自己那堆既有错误（bpm.ts 的
// `next` 覆盖、easing.ts 的调用参数）不该由这里负责
const errors = report
    .split(/\r?\n/)
    .filter((line) => /^simulator\/[^(]+\(\d+,\d+\): error TS\d+/.test(line))
    .filter((line) => !line.startsWith("simulator/respack.ts"));

if ((check.exitCode ?? 1) !== 0) console.log(report.trim());

if (errors.length > 0) {
    console.error("[simulator] 类型检查没过");
    process.exit(1);
}

console.log("[simulator] 类型检查通过");

// 让 `dirname` 的导入不被 lint 抱怨（打包那步去掉后暂时用不上）
void dirname;
