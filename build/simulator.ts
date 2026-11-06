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
        // 纯转发：`./matrix` 在 simulator/ 里也能解析到
        const forwardedName = name.replace(/\.ts$/, "");
        writeFileSync(target, `export * from "../${forwardedName}";\n`, "utf-8");
        forwarded++;
    }
}

console.log(`[simulator] 编译 ${compiled} 个、转发 ${forwarded} 个 → ${OUT_DIR}/`);

// 再交给 bun 打包（入口是编译后的那份）
const build = Bun.spawnSync(
    ["bun", "build", join(OUT_DIR, "index.ts"), "--outfile", join(OUT_DIR, "index.js"), "--external", "kipphi"],
    { stdout: "inherit", stderr: "inherit" },
);

process.exit(build.exitCode ?? 0);

// 让 `dirname` 的导入不被 tree-shake 抱怨
void dirname;
