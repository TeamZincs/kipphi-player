import { readFileSync, writeFileSync } from "fs";
import { EOL } from "os";


function error(s: string): never {
    console.error(s);
    process.exit(1);
}

function switchTo(source: string, tag: string) {

    if (source.includes(`#begin(${tag})`)) {
        error("已经是这个tag了");
    }
    
    const lines = source.split('\n');
    const result: string[] = [];
    let i = 0;
    let inBeforeBlock = false;

    let buf: string[] = [];
    let beforeTag!: string;

    while (i < lines.length) {
        const trimmed = lines[i].trim();

        

        // 检查是否是 //#begin(default) 开始标记
        if (trimmed.startsWith('//')) {
            if (!inBeforeBlock) {
                const m = trimmed.match(/#begin\((.*?)\)/)?.[1]
                if (m) {
                    if (typeof beforeTag !== "undefined" && beforeTag !== m) {
                        error(`出现了多个活跃的条件编译标签：${beforeTag} 和 ${m}。位于第 ${i + 1} 行`);
                    }
                    beforeTag = m;
                    inBeforeBlock = true;
                } else {
                    result.push(lines[i]);
                }
            } else {
                const m = trimmed.match(/#end\((!?.*?)\)/)?.[1]
                if (m) {
                    if (m === beforeTag) {
                        inBeforeBlock = false;
                        result.push(`/* #only(${beforeTag}) {\n${buf.join('\n')}\n} */`)
                        buf = [];
                    } else {
                        error(`出现了多个活跃的条件编译标签：${beforeTag} 和 ${m}。位于第 ${i + 1} 行`)
                    }
                } else {
                    buf.push(lines[i]);
                }
            }
            i++;
            continue;
        }

        if (inBeforeBlock) {
            buf.push(lines[i].replaceAll("*/", "* /"));
            i++;
            continue;
        }



        // 普通行，保留
        result.push(lines[i]);
        i++;
    }
    source = result.join('\n');
    
    const regex = new RegExp(`(?<=\n|^) *\\/\\*\\s*#only\\(${tag}\\)\\s*\\{([\\s\\S]*?)\\}\\s*\\*\\/ *(?=\n)`, 'g');
    source = source.replace(regex, (match, innerContent) => {
        let trimmed;
        if (!(trimmed = innerContent.match(/^ *\n([\s\S]*?)\n *$/)?.[1])) {
            error("#only块不宜写作行内形式。块内内容：" + innerContent);
        }
        // 返回注释内的内容
        return `// #begin(${tag})\n` + trimmed.replaceAll("* /", "*/")+ `\n// #end(${tag})`;
    });
    const tryFind = source.indexOf(`#only(${tag})`);
    if (tryFind !== -1) {
        error(`仍有未处理干净的#only(${tag})块：${source.substring(tryFind, tryFind + 50)}`)
    }
    return source;
}

function compile(source: string, tag: string) {
    const lines = source.split('\n');
    const result: string[] = [];
    let i = 0;
    let inBeforeBlock = false;

    let buf: string[] = [];
    let beforeTag!: string;

    while (i < lines.length) {
        const trimmed = lines[i].trim();

        // 检查是否是 //#begin(default) 开始标记
        if (trimmed.startsWith('//')) {
            if (!inBeforeBlock) {
                const m = trimmed.match(/#begin\((.*?)\)/)?.[1]
                if (m) {
                    if (typeof beforeTag !== "undefined" && beforeTag !== m) {
                        error(`出现了多个活跃的条件编译标签：${beforeTag} 和 ${m}。位于第 ${i + 1} 行`);
                    }
                    beforeTag = m;
                    inBeforeBlock = true;
                } else {
                    result.push(lines[i]);
                }
            } else {
                const m = trimmed.match(/#end\((!?.*?)\)/)?.[1]
                if (m) {
                    if (m === beforeTag) {
                        inBeforeBlock = false;
                        if (tag === beforeTag) {
                            result.push(`\n${buf.join('\n')}\n`)
                        }
                        buf = [];
                    } else {
                        error(`出现了多个活跃的条件编译标签：${beforeTag} 和 ${m}。位于第 ${i + 1} 行`)
                    }
                } else {
                    buf.push(lines[i]);
                }
            }
            i++;
            continue;
        }

        if (inBeforeBlock) {
            buf.push(lines[i]);
            i++;
            continue;
        }



        // 普通行，保留
        result.push(lines[i]);
        i++;
    }
    source = result.join('\n');
    
    const regex = new RegExp(`(?<=\n|^) *\\/\\*\\s*#only\\(([A-za-z]+)\\)\\s*\\{([\\s\\S]*?)\\}\\s*\\*\\/ *(?=\n)`, 'g');
    source = source.replace(regex, (match, tagHere, innerContent) => {
        let trimmed;
        if (!(trimmed = innerContent.match(/^ *\n([\s\S]*?)\n *$/)?.[1])) {
            error("#only块不宜写作行内形式。块内内容：" + innerContent);
        }
        // 返回注释内的内容
        return tagHere !== tag ? "\n" : trimmed;
    });
    const tryFind = source.indexOf(`#only(${tag})`);
    if (tryFind !== -1) {
        error(`仍有未处理干净的#only(${tag})块：${source.substring(tryFind, tryFind + 50)}`)
    }
    return source;
}

function unifyEOL(s: string) {
    return s.replaceAll("\r\n", "\n").replace("\r", "\n");
}

if (import.meta.main) {
    const args = process.argv.slice(2);
    if (args.length === 0) {
        console.log(`Usage: bun condcomp switch <tag> <inputFileA> ...`);
        console.log("       bun condcomp compile <tag> <inputFileA>:<outputFileA> ...")
    }
    if (args[0] === "switch") {
        const tag = args[1];
        const inputFiles = args.slice(2);
        if (inputFiles.length === 0) {
            error("请至少指定一个输入文件");
        }
        const processed = [];
        for (const file of inputFiles) {
            const source = unifyEOL(readFileSync(file, 'utf-8'));
            const result = switchTo(source, tag);
            processed.push(result);
        }
        for (const idx in processed) {
            writeFileSync(inputFiles[idx], processed[idx].replaceAll("\n", EOL), 'utf-8');
        }
    } else if (args[0] === "compile") {
        const tag = args[1];
        const filePairs = args.slice(2).map(s => {
            const pair = s.split(':');
            if (pair.length !== 2) {
                error(`输入文件 ${s} 格式错误，请使用 <inputFileA>:<outputFileA> 的格式`);
            }
            return pair
        });
        if (filePairs.length === 0) {
            error("请至少指定一个输入文件");
        }
        const processed = [];
        for (const [file, _] of filePairs) {
            const source = unifyEOL(readFileSync(file, 'utf-8'));
            const result = compile(source, tag);
            processed.push(result);
        }
        for (const idx in processed) {
            writeFileSync(filePairs[idx][1], processed[idx].replaceAll("\n", EOL), 'utf-8');
        }
    }
}

