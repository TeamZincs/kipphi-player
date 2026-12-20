#!/usr/bin/env node
/**
 * 等待 npm registry 上的包版本可查。
 *
 * 用法：node scripts/wait-npm.mjs kipphi@3.0.0-beta.1
 *
 * kipphi-player 依赖 kipphi；本地可能同时推了两个仓库的 tag，上游 publish
 * workflow 还没跑完时，这里挂起等待，避免 publish 拿到不存在的依赖版本。
 */
const timeoutMs = Number(process.env.WAIT_NPM_TIMEOUT_MS ?? 30 * 60 * 1000);
const intervalMs = Number(process.env.WAIT_NPM_INTERVAL_MS ?? 15_000);

function parseSpec(spec) {
    const at = spec.lastIndexOf('@');
    if (at <= 0 || at === spec.length - 1) {
        throw new Error(`无效的包版本写法: ${spec}（应为 pkg@version）`);
    }
    return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

const specs = process.argv.slice(2).map(parseSpec);

if (specs.length === 0) {
    console.error('用法: node scripts/wait-npm.mjs pkg@version [...]');
    process.exit(1);
}

function registryUrl(name, version) {
    const encoded = name.replace('/', '%2F');
    return `https://registry.npmjs.org/${encoded}/${encodeURIComponent(version)}`;
}

async function isPublished(name, version) {
    try {
        const res = await fetch(registryUrl(name, version), {
            headers: { accept: 'application/json' }
        });

        if (res.status === 404) return false;
        if (!res.ok) {
            console.log(`[wait-npm] ${name}@${version} registry 返回 ${res.status}，继续重试`);
            return false;
        }

        const data = await res.json();
        return data.version === version;
    } catch (error) {
        console.log(`[wait-npm] 请求 ${name}@${version} 失败: ${error.message}，继续重试`);
        return false;
    }
}

const pending = new Map(specs.map((spec) => [`${spec.name}@${spec.version}`, spec]));
const deadline = Date.now() + timeoutMs;

console.log(`[wait-npm] 等待以下包在 npm 上可查（超时 ${Math.round(timeoutMs / 60000)} 分钟）:`);
for (const key of pending.keys()) console.log(`  - ${key}`);

while (pending.size > 0) {
    const results = await Promise.all(
        [...pending.values()].map(async (spec) => ({
            spec,
            ok: await isPublished(spec.name, spec.version)
        }))
    );

    for (const { spec, ok } of results) {
        if (!ok) continue;
        const key = `${spec.name}@${spec.version}`;
        pending.delete(key);
        console.log(`[wait-npm] ✓ ${key} 已发布`);
    }

    if (pending.size === 0) break;

    if (Date.now() >= deadline) {
        console.error('[wait-npm] 等待超时，仍未发布的包:');
        for (const key of pending.keys()) console.error(`  - ${key}`);
        process.exit(1);
    }

    console.log(`[wait-npm] 还有 ${pending.size} 个包未就绪，${intervalMs / 1000}s 后重试`);
    await new Promise((r) => setTimeout(r, intervalMs));
}

console.log('[wait-npm] 所有依赖均已发布');
