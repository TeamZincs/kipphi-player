import { readFileSync, writeFileSync } from "node:fs";
import { EOL } from "node:os";

/**
 * 条件编译
 *
 * 源码里同时放着「默认构建」和「其它变体（如 simulator / render）」的代码，
 * 靠两种标记区分：
 *
 * ```
 * // #begin(default,simulator)      ← 激活区（当前这份源码按这个 tag 集合构建）
 * ...代码...
 * // #end
 *
 * /* #only(render) {                ← 休眠区（块注释，正常编译时是注释）
 * ...代码...
 * } *\/
 * ```
 *
 * **语义**：一个块参与构建，当且仅当它的 tag 集合与目标 tag 集合**有交集**。
 *
 * **不支持嵌套**（会直接报错）。任何嵌套都有等价的平铺写法：
 *
 * ```
 * // #begin(a,b)          →    // #begin(a,b)
 * foo                        foo
 * // #begin(a)                // #end
 * bar                        // #begin(a)
 * // #end                     bar
 * baz                        // #end
 * // #end                     // #begin(a,b)
 *                            baz
 *                            // #end
 * ```
 *
 * 表达能力完全一样（`b` 是 `a` 的超集时），可读性反而更好 —— 块的第一层就看得见
 * 每段代码属于谁，不用在脑子里维护“我还欠几个 #end”。
 *
 * 两个命令：
 *
 * - `switch <tags>`：把源码**就地**改成「按 tags 激活」的样子（改完就能直接 `bun build`）
 * - `compile <tags> <in>:<out>`：不动源码，输出一份只有激活内容的副本
 *
 * `switch` 是幂等的：第一次会把文件规整成标准形态（标记行不留多余空格、
 * tag 之间用一个逗号且不空格、块内内容一个字不动），之后再怎么切都是逐字节相同的。
 */

/** 一个块：要么激活，要么休眠，内容原样保存 */
interface Block {
    tags: string[];
    /** 块内内容，按行存，不含标记行 */
    content: string[];
    /** 前面的普通行（可能为空） */
    lead: string[];
}

/**
 * `#begin` / `#only` 的标记行
 *
 * **必须允许行首缩进**：这些标记一般都写在方法体里，前面有缩进。
 * 老实现是 `lines[i].trim()` 之后再匹配；这里漏了 `\s*` 的话，带缩进的标记会被
 * 当成普通文本原样吞掉 —— 表现为「切了但没生效」，而且只在缩进的那一半出问题。
 */
const BEGIN = /^\s*\/\/\s*#begin\(([^)]*)\)\s*$/;
const END = /^\s*\/\/\s*#end(?:\(([^)]*)\))?\s*$/;
/** 休眠块的开头：`/* #only(tags) {` */
const ONLY_OPEN = /^\s*\/\*\s*#only\(([^)]*)\)\s*\{\s*$/;
/** 休眠块的结尾：`} *\/` */
const ONLY_CLOSE = /^\s*\}\s*\*\/\s*$/;

/** 条件编译的用法错误（标记不配对、嵌套、tag 为空……） */
export class CondcompError extends Error {
    name = "CondcompError";
}

function fail(message: string, line?: number): never {
    throw new CondcompError(line === undefined ? message : `${message}（第 ${line} 行）`);
}

/** `default, simulator` → `["default","simulator"]`，去空去重保序 */
export function parseTags(raw: string): string[] {
    const tags = raw
        .split(",")
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0);

    return [...new Set(tags)];
}

/** 规范化后的 tag 串：`a,b`（无空格） */
export function formatTags(tags: string[]): string {
    return tags.join(",");
}

/** 两个 tag 集合有没有交集 */
export function intersects(a: string[], b: string[]): boolean {
    return a.some((tag) => b.includes(tag));
}

/**
 * 把源码切成「普通行 + 块」
 *
 * 标记行本身不进 `content`，重建时按当前激活状态重新生成 —— 这是幂等的前提。
 */
export function parse(source: string): Block[] {
    const lines = source.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
    const blocks: Block[] = [];
    let lead: string[] = [];
    let index = 0;

    while (index < lines.length) {
        const line = lines[index]!;
        const begin = BEGIN.exec(line);
        const open = begin ? null : ONLY_OPEN.exec(line);

        if (!begin && !open) {
            lead.push(line);
            index++;
            continue;
        }

        const tags = parseTags((begin ?? open)![1] ?? "");

        if (tags.length === 0) fail("条件编译标记里没有 tag", index + 1);

        const content: string[] = [];
        const close = begin ? END : ONLY_CLOSE;
        const closeTag = begin ? tags : null;

        index++;

        let closed = false;

        while (index < lines.length) {
            const current = lines[index]!;

            if (close.test(current)) {
                // `#end(...)` 里写什么都无所谓（老文件里会留着 `#end(default)`，
                // 而开头可能已经改成 `#begin(default,simulator)`）。重建时统一写成 `#end`
                closed = true;
                index++;
                break;
            }

            // 不支持嵌套：内层的 `#begin` / `#only` 一律拒绝。
            // 平铺写法表达能力一样，可读性还更好，见文件头的例子
            if (BEGIN.test(current) || ONLY_OPEN.test(current)) {
                fail(
                    "条件编译块不支持嵌套：请拆成平铺写法"
                    + `（内层块上面那半段用 #end 收掉，下面那半段重新开一个同 tag 的 #begin）`,
                    index + 1,
                );
            }

            content.push(current);
            index++;
        }

        if (!closed) fail(`条件编译块没有闭合：#begin(${formatTags(tags)})`, index);

        blocks.push({ tags, content, lead });
        lead = [];
    }

    // 收尾：最后一段普通行也要挂住（挂在 tags 为空的伪块上）
    if (lead.length > 0 || blocks.length === 0) blocks.push({ tags: [], content: [], lead });

    return blocks;
}

/**
 * 重建源码
 *
 * @param active 判断某个块的 tag 集合当前是否激活
 * @param drop   休眠块要不要整个丢掉（`compile` 用）；否则写成块注释
 */
export function render(
    blocks: Block[],
    active: (tags: string[]) => boolean,
    drop = false,
): string {
    const out: string[] = [];

    for (const block of blocks) {
        out.push(...block.lead);

        if (block.tags.length === 0) continue;

        if (active(block.tags)) {
            // compile 时连标记一起丢掉，产物里只剩内容
            if (drop) out.push(...block.content);
            else out.push(`// #begin(${formatTags(block.tags)})`, ...block.content, "// #end");

            continue;
        }

        if (drop) {
            // 丢掉也要占一行，行号别整个错位
            out.push("");

            continue;
        }

        out.push(`/* #only(${formatTags(block.tags)}) {`, ...block.content, "} */");
    }

    return out.join("\n");
}

/** 就地切换：把 `source` 改成「按 tags 激活」的样子，返回值是否真的变了 */
export function switchTo(source: string, tags: string[]): { source: string; changed: boolean } {
    const next = render(parse(source), (blockTags) => intersects(blockTags, tags));

    return { source: next, changed: next !== source };
}

/** 输出一份只有激活内容的副本 */
export function compile(source: string, tags: string[]): string {
    return render(
        parse(source),
        (blockTags) => intersects(blockTags, tags),
        true,
    );
}

/** 读文件时统一 EOL，免得 CRLF 混进来让幂等失败 */
function read(path: string): string {
    return readFileSync(path, "utf-8").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

// 用法错误（`fail` 抛出来的）只打一行，别甩调用栈
process.on("uncaughtException", (error) => {
    console.error(error instanceof CondcompError ? error.message : error);
    process.exit(1);
});

if (import.meta.main) {
    const [command, tagArg, ...rest] = process.argv.slice(2);

    if (!command || !tagArg) {
        console.log("用法：");
        console.log("  bun condcomp switch <tag[,tag...]> <file...>");
        console.log("  bun condcomp compile <tag[,tag...]> <in>:<out> ...");
        console.log("");
        console.log("例：");
        console.log("  bun build/condcomp.ts switch simulator player.ts index.ts");
        console.log("  bun build/condcomp.ts switch default player.ts index.ts");
        process.exit(1);
    }

    const tags = parseTags(tagArg);

    if (tags.length === 0) fail("没有有效的 tag");

    if (command === "switch") {
        if (rest.length === 0) fail("至少给一个文件");

        for (const file of rest) {
            const source = read(file);
            const result = switchTo(source, tags);

            if (!result.changed) {
                console.log(`${file}：已经是 ${formatTags(tags)}，没动`);

                continue;
            }

            writeFileSync(file, result.source.replaceAll("\n", EOL), "utf-8");
            console.log(`${file}：已切换到 ${formatTags(tags)}`);
        }
    } else if (command === "compile") {
        if (rest.length === 0) fail("至少给一组 <in>:<out>");

        for (const pair of rest) {
            const split = pair.lastIndexOf(":");

            if (split < 0) fail(`输入 ${pair} 格式不对，应为 <in>:<out>`);

            const input = pair.slice(0, split);
            const output = pair.slice(split + 1);

            writeFileSync(output, compile(read(input), tags).replaceAll("\n", EOL), "utf-8");
            console.log(`${input} → ${output}（${formatTags(tags)}）`);
        }
    } else {
        fail(`不认识的命令：${command}`);
    }
}
