import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';

import { compile } from 'condcomp';

/**
 * 把带条件编译标记的源码编译成 `render` 变体
 *
 * 标记语义由 condcomp 提供（`// #begin(tag,...) … // #end` 与
 * `/* #only(tag) { … } *\/`，与目标 tag 有交集才参与构建）。
 * 这里以前自己用正则处理，标记改版后与源码对不上：正则多了一个捕获组，
 * 块内容会被替换成字面量 `render`；结束标记也还按旧的 `#end(default)` 匹配。
 */
function processFile(content: string): string {
    return compile(content, ['render']);
}

export function buildFile(inputFile: string): void {
    console.log(`Processing: ${inputFile}`);

    const sourceContent = readFileSync(inputFile, 'utf-8');
    const processedContent = "// ===-=== Generated, do no edit. ===-===\n" + processFile(sourceContent);

    const OUTPUT_DIR = join(__dirname, '../render');
    if (!existsSync(OUTPUT_DIR)) {
        mkdirSync(OUTPUT_DIR, { recursive: true });
    }

    const fileName = inputFile.split('/').pop() || inputFile.split('\\').pop() || 'output.ts';
    const outputFile = join(OUTPUT_DIR, fileName);
    writeFileSync(outputFile, processedContent, 'utf-8');

    console.log(`✓ Output: ${outputFile}`);
}


if (import.meta.main) {

    const args = process.argv.slice(2);

    if (args.length === 0) {
        console.log('Usage: bun build/buildNode.ts <input-file>');
        console.log('Example: bun build/buildNode.ts player.ts');
        process.exit(1);
    }

    buildFile(args[0]);
}
