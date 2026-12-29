#!/usr/bin/env bun
/**
 * kipphi-player 发布脚本：更新版本号与 kipphi 依赖 → 重新生成 render 产物 → 提交 → 打 tag → 推送。
 *
 * 推送 `v<version>` tag 后由 GitHub Actions 的 publish workflow 等待 kipphi
 * 发布完成后再发布 kipphi-player。
 *
 * 用法：bun scripts/release.mjs <version> [--kipphi <version>] [--yes] [--no-push]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const args = { version: '', kipphi: '', yes: false, noPush: false };
const argv = process.argv.slice(2);

for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--yes' || arg === '-y') args.yes = true;
    else if (arg === '--no-push') args.noPush = true;
    else if (arg === '--kipphi') args.kipphi = argv[++i];
    else if (arg.startsWith('-')) throw new Error(`未知参数: ${arg}`);
    else if (!args.version) args.version = arg;
    else throw new Error(`多余参数: ${arg}`);
}

if (!args.version) throw new Error('缺少版本号。用法: bun scripts/release.mjs <version>');
if (!VERSION_RE.test(args.version)) throw new Error(`版本号格式不对: ${args.version}`);

function run(cmd, cmdArgs, cwd = ROOT, options = {}) {
    return execFileSync(cmd, cmdArgs, {
        cwd,
        stdio: options.capture ? 'pipe' : 'inherit',
        encoding: 'utf8'
    });
}

function git(...gitArgs) {
    return run('git', gitArgs, ROOT, { capture: true }).trim();
}

function assertClean() {
    const status = git('status', '--porcelain', '--untracked-files=no');
    if (status) throw new Error(`有未提交的改动，先处理干净:\n${status}`);

    const branch = git('branch', '--show-current');
    if (branch !== 'master') throw new Error(`当前分支是 ${branch || '(detached)'}，发布需要在 master 分支`);
}

function assertTagFree(tag) {
    try {
        git('rev-parse', '-q', '--verify', `refs/tags/${tag}`);
        throw new Error(`已经存在 tag ${tag}`);
    } catch (error) {
        if (!String(error.message).includes('已经存在')) return;
        throw error;
    }
}

function replaceVersion(raw, next) {
    const updated = raw.replace(/^([ \t]*"version"[ \t]*:[ \t]*")[^"]+(")/m, `$1${next}$2`);
    if (updated === raw) throw new Error('未能更新 version 字段');
    return updated;
}

function replaceKipphiDependency(raw, next) {
    const updated = raw.replace(/^([ \t]*"kipphi"[ \t]*:[ \t]*")[^"]+(")/m, `$1${next}$2`);
    if (updated === raw) throw new Error('未能更新 dependencies.kipphi 字段');
    return updated;
}

async function confirm(question) {
    if (args.yes) return;

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question(`${question} (y/N) `)).trim().toLowerCase();
    rl.close();

    if (answer !== 'y' && answer !== 'yes') {
        console.log('已取消');
        process.exit(0);
    }
}

assertClean();
assertTagFree(`v${args.version}`);

const pkgFile = join(ROOT, 'package.json');
const pkg = JSON.parse(readFileSync(pkgFile, 'utf8').replace(/^\uFEFF/, ''));
if (pkg.version === args.version) throw new Error(`版本号已经是 ${args.version}`);

const siblingKipphi = join(ROOT, '..', 'kipphi', 'package.json');
const kipphiVersion =
    args.kipphi ||
    (existsSync(siblingKipphi)
        ? JSON.parse(readFileSync(siblingKipphi, 'utf8').replace(/^\uFEFF/, '')).version
        : pkg.dependencies.kipphi);

if (!VERSION_RE.test(kipphiVersion)) throw new Error(`kipphi 版本号格式不对: ${kipphiVersion}`);

const pkgRaw = readFileSync(pkgFile, 'utf8');
writeFileSync(pkgFile, replaceKipphiDependency(replaceVersion(pkgRaw, args.version), kipphiVersion));

const renderPkgFile = join(ROOT, 'render', 'package.json');
const renderRaw = readFileSync(renderPkgFile, 'utf8');
writeFileSync(
    renderPkgFile,
    replaceKipphiDependency(replaceVersion(renderRaw, args.version), kipphiVersion)
);

// render 目录里的 TS 是条件编译产物，随源码一起提交，发布前重新生成
run('bun', ['run', 'build/build.ts']);

const generatedFiles = [
    'render/image.ts',
    'render/player.ts',
    'render/noiseArea.ts',
    'render/matrix.ts',
    'render/util.ts',
    'render/respack.ts',
    'render/constants.ts',
    'render/respack-phira.ts',
    'render/tinter.ts',
    'render/video.ts'
].filter((rel) => existsSync(join(ROOT, rel)));

git('add', 'package.json', 'render/package.json', ...generatedFiles);
git('commit', '-m', `chore: bump to ${args.version}`);
git('tag', `v${args.version}`);

console.log(`[kipphi-player] 已提交并打 tag v${args.version}（kipphi 依赖 ${kipphiVersion}）`);

if (args.noPush) {
    console.log('已跳过推送（--no-push）');
    process.exit(0);
}

await confirm(`确认推送 kipphi-player master 和 tag v${args.version}？`);
git('push', 'origin', 'HEAD');
git('push', 'origin', `refs/tags/v${args.version}`);
console.log(`[kipphi-player] 已推送，等待 GitHub Actions 发布 kipphi-player@${args.version}`);
