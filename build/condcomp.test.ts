import { describe, expect, it } from "bun:test";

import { compile, formatTags, intersects, parse, parseTags, render, switchTo } from "./condcomp";

const SOURCE = [
    "// #begin(default,simulator)",
    "const shared = 1;",
    "// #end",
    "",
    "/* #only(simulator) {",
    "const onlySim = 2;",
    "} */",
    "",
    "/* #only(render) {",
    "const onlyRender = 3;",
    "} */",
    "",
    "const tail = 4;",
    "",
].join("\n");

describe("tag 解析", () => {
    it("逗号分隔、去空、去重、保序", () => {
        expect(parseTags(" default , simulator ,, default ")).toEqual(["default", "simulator"]);
        expect(formatTags(["a", "b"])).toBe("a,b");
    });

    it("有交集即为真", () => {
        expect(intersects(["default", "simulator"], ["simulator"])).toBe(true);
        expect(intersects(["default"], ["render"])).toBe(false);
    });
});

describe("switch", () => {
    it("按 tags 激活：simulator 保留 shared 和 onlySim", () => {
        const { source } = switchTo(SOURCE, ["simulator"]);

        expect(source).toContain("// #begin(default,simulator)");
        expect(source).toContain("const shared = 1;");
        expect(source).toContain("// #begin(simulator)");
        expect(source).toContain("const onlySim = 2;");
        expect(source).toContain("/* #only(render) {");
        expect(source).toContain("const onlyRender = 3;");
    });

    it("切到 default 时 simulator 块回到休眠注释", () => {
        const { source } = switchTo(SOURCE, ["default"]);

        expect(source).toContain("/* #only(simulator) {");
        expect(source).toContain("const shared = 1;");
    });

    it("幂等：同一个 tag 连切两次，第二次逐字节相同", () => {
        const once = switchTo(SOURCE, ["simulator"]).source;
        const twice = switchTo(once, ["simulator"]);

        expect(twice.changed).toBe(false);
        expect(twice.source).toBe(once);
    });

    it("往返幂等：default → simulator → default 与直接 default 一致", () => {
        const direct = switchTo(SOURCE, ["default"]).source;
        const detour = switchTo(switchTo(SOURCE, ["simulator"]).source, ["default"]).source;

        expect(detour).toBe(direct);
    });

    it("来回切两轮不会长出多余空行", () => {
        let source = SOURCE;

        for (let round = 0; round < 2; round++) {
            source = switchTo(switchTo(source, ["simulator"]).source, ["default"]).source;
        }

        expect(source).toBe(switchTo(SOURCE, ["default"]).source);
        expect(source.match(/\n{3,}/g)).toBeNull();
    });

    it("标记行会被规整成标准形态（多余空格、空格分隔的 tag）", () => {
        const messy = ["// #begin( default ,  simulator )", "const a = 1;", "// #end(default)", ""].join("\n");
        const { source } = switchTo(messy, ["default"]);

        expect(source).toContain("// #begin(default,simulator)");
        expect(source).toContain("// #end");
    });
});

describe("compile", () => {
    it("丢掉未激活的块", () => {
        const output = compile(SOURCE, ["default"]);

        expect(output).toContain("const shared = 1;");
        expect(output).not.toContain("onlySim");
        expect(output).not.toContain("onlyRender");
        expect(output).not.toContain("#only(");
        expect(output).not.toContain("#begin(");
    });

    it("simulator 下把两份都带出来", () => {
        const output = compile(SOURCE, ["simulator"]);

        expect(output).toContain("const shared = 1;");
        expect(output).toContain("const onlySim = 2;");
        expect(output).not.toContain("onlyRender");
    });
});

describe("parse / render", () => {
    it("普通行原样保留，块内容一个字不动", () => {
        const blocks = parse(SOURCE);
        const active = (tags: string[]) => intersects(tags, ["default"]);
        const rendered = render(blocks, active);

        // 规整后的形态，语义等价
        expect(rendered).toBe(switchTo(SOURCE, ["default"]).source);
    });
});

describe("缩进的标记", () => {
    // 类里有缩进的那种写法：标记前面有空格，必须照样认
    const indented = [
        "class Player {",
        "    render() {",
        "        // #begin(default)",
        "        const combo = this.currentCombo;",
        "        // #end",
        "        /* #only(simulator) {",
        "        const combo = this.playState.combo;",
        "        } */",
        "    }",
        "}",
        "",
    ].join("\n");

    it("带缩进的 #begin(default) 在 simulator 下要被回收成注释", () => {
        const output = switchTo(indented, ["simulator"]).source;

        expect(output).toContain("/* #only(default) {");
        expect(output).toContain("// #begin(simulator)");
        // 不能残留两份声明
        expect(output.match(/const combo/g)?.length).toBe(2); // 一活一注释
        expect(compile(indented, ["simulator"]).match(/const combo/g)?.length).toBe(1);
    });

    it("带缩进也幂等", () => {
        const once = switchTo(indented, ["simulator"]).source;

        expect(switchTo(once, ["simulator"]).changed).toBe(false);
        expect(switchTo(switchTo(once, ["default"]).source, ["simulator"]).source).toBe(once);
    });
});

describe("嵌套", () => {
    const nested = [
        "// #begin(a,b)",
        "foo;",
        "// #begin(a)",
        "bar;",
        "// #end",
        "baz;",
        "// #end",
        "",
    ].join("\n");

    // 平铺等价写法：把外层拆成两段，内层夹在中间
    const flat = [
        "// #begin(a,b)",
        "foo;",
        "// #end",
        "// #begin(a)",
        "bar;",
        "// #end",
        "// #begin(a,b)",
        "baz;",
        "// #end",
        "",
    ].join("\n");

    it("直接拒绝", () => {
        expect(() => parse(nested)).toThrow(/不支持嵌套/);
    });

    it("switch 也走同一条拒绝路径", () => {
        expect(() => switchTo(nested, ["a"])).toThrow(/不支持嵌套/);
    });

    it("平铺写法等价：a 下三段都在", () => {
        const output = compile(flat, ["a"]);

        expect(output).toContain("foo;");
        expect(output).toContain("bar;");
        expect(output).toContain("baz;");
    });

    it("平铺写法等价：b 下没有 a 专属的那段", () => {
        const output = compile(flat, ["b"]);

        expect(output).toContain("foo;");
        expect(output).not.toContain("bar;");
        expect(output).toContain("baz;");
    });

    it("平铺写法的 switch 依然幂等", () => {
        const once = switchTo(flat, ["a"]).source;

        expect(switchTo(once, ["a"]).changed).toBe(false);
        expect(switchTo(switchTo(once, ["b"]).source, ["a"]).source).toBe(once);
    });
});
