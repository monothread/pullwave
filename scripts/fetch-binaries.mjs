#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
    chmodSync,
    copyFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function option(name) {
    return args.find((arg) => {
        return arg.startsWith(`--${name}=`);
    })?.split('=')[1];
}

const FORCE = args.includes('--force');
const PLATFORM = option('platform') ?? process.platform;
const BIN_DIR = option('out') ? resolve(option('out')) : join(ROOT, 'resources', 'bin');
const LIB_DIR = join(BIN_DIR, '..', 'lib');
const FFMPEG_SOURCE_MARKER = join(BIN_DIR, '.ffmpeg-source');

const YTDLP_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
const DENO_BASE = 'https://github.com/denoland/deno/releases/latest/download';
const FFMPEG_BASE = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest';
const FFMPEG_CHECKSUMS_URL = `${FFMPEG_BASE}/checksums.sha256`;
const FFMPEG_LIBRARIES_IN_LIB_FOLDER = 'lib-folder';
const FFMPEG_LIBRARIES_BESIDE_EXECUTABLES = 'beside-executables';

const TARGETS = {
    linux: {
        ytdlpAsset: 'yt-dlp_linux',
        ytdlpFile: 'yt-dlp',
        denoArchive: 'deno-x86_64-unknown-linux-gnu.zip',
        denoFile: 'deno',
        ffmpegAsset: /^ffmpeg-n(\d{1,3})\.(\d{1,3})-latest-linux64-gpl-shared-\d{1,3}\.\d{1,3}\.tar\.xz$/,
        ffmpegFiles: ['ffmpeg', 'ffprobe'],
        ffmpegLibraries: FFMPEG_LIBRARIES_IN_LIB_FOLDER
    },
    win32: {
        ytdlpAsset: 'yt-dlp.exe',
        ytdlpFile: 'yt-dlp.exe',
        denoArchive: 'deno-x86_64-pc-windows-msvc.zip',
        denoFile: 'deno.exe',
        ffmpegAsset: /^ffmpeg-n(\d{1,3})\.(\d{1,3})-latest-win64-gpl-shared-\d{1,3}\.\d{1,3}\.zip$/,
        ffmpegFiles: ['ffmpeg.exe', 'ffprobe.exe'],
        ffmpegLibraries: FFMPEG_LIBRARIES_BESIDE_EXECUTABLES
    }
};

const TARGET = TARGETS[PLATFORM];
if (!TARGET) {
    console.error(`Unsupported platform "${PLATFORM}". Use linux or win32.`);
    process.exit(1);
}

const ANI_DIR = join(BIN_DIR, 'ani');
const ANI_MARKER = join(ANI_DIR, '.sources');
const ANI_CLI_SOURCE = {
    url: 'https://raw.githubusercontent.com/pystardust/ani-cli/90238a891fbf96291b7dccf8f2fb2fa16638ddb0/ani-cli',
    sha256: '60f10c12f2397811d137a76156555803d0913985fe73499dafda1a84771fe917'
};
const BUSYBOX_W32_BASE = 'https://frippery.org/files/busybox';
const BUSYBOX_W32_FALLBACK_BASE = 'https://github.com/monothread/pullwave/releases/download/ci-binaries';
const ANI_TOOLS = {
    linux: {
        busybox: {
            url: 'https://busybox.net/downloads/binaries/1.35.0-x86_64-linux-musl/busybox',
            sha256: '6e123e7f3202a8c1e9b1f94d8941580a25135382b99e8d3e34fb858bba311348'
        },
        busyboxFile: 'busybox',
        curl: {
            url: 'https://github.com/stunnel/static-curl/releases/download/8.22.0/curl-linux-x86_64-musl-8.22.0.tar.xz',
            sha256: 'dfb02460ba2abe513087538f12a3cf79b74b64a5ea3787ce8ac0cdb11251f884'
        },
        curlFile: 'curl'
    },
    win32: {
        busybox: {
            url: `${BUSYBOX_W32_BASE}/busybox-w64u-FRP-6075-g169694ebd.exe`,
            fallbackUrl: `${BUSYBOX_W32_FALLBACK_BASE}/busybox-w64u-FRP-6075-g169694ebd.exe`,
            sha256: '6e263d154d8548d1eb936f65d1d8312c80df31c45974e48d6335e4dcc0f4f34c',
            publishedSums: `${BUSYBOX_W32_BASE}/SHA256SUM`,
            publishedName: 'busybox-w64u-FRP-6075-g169694ebd.exe'
        },
        busyboxFile: 'busybox.exe',
        curl: {
            url: 'https://github.com/stunnel/static-curl/releases/download/8.22.0/curl-windows-x86_64-8.22.0.tar.xz',
            sha256: '8a57d1a52ea246f50be9e3f24a1d539d4fd23884405efbe18c6eb44eaf8ca524'
        },
        curlFile: 'curl.exe'
    }
};
const ANI = ANI_TOOLS[PLATFORM];
const ANI_SOURCES = { aniCli: ANI_CLI_SOURCE, busybox: ANI.busybox, curl: ANI.curl };
const ANI_FILES = ['ani-cli', ANI.busyboxFile, ANI.curlFile];

async function download(url) {
    const response = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'pullwave-build' } });
    if (!response.ok) {
        throw new Error(`Download failed (${response.status}): ${url}`);
    }
    return Buffer.from(await response.arrayBuffer());
}

function digest(algorithm, data) {
    return createHash(algorithm).update(data).digest('hex');
}

function verify(algorithm, data, expected, label) {
    const actual = digest(algorithm, data);
    if (actual !== expected.toLowerCase()) {
        throw new Error(`${label}: ${algorithm} mismatch (expected ${expected}, got ${actual})`);
    }
}

function extractHash(text, length) {
    const match = new RegExp(`\\b[0-9a-fA-F]{${length}}\\b`).exec(text);
    if (!match) {
        throw new Error(`No ${length}-character checksum found in: ${text.slice(0, 80)}`);
    }
    return match[0];
}

function isPresent(...names) {
    return !FORCE && names.every((name) => {
        return existsSync(join(BIN_DIR, name));
    });
}

function extractZip(archivePath, destination) {
    mkdirSync(destination, { recursive: true });
    if (process.platform === 'win32') {
        const systemTar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
        execFileSync(existsSync(systemTar) ? systemTar : 'tar', ['-xf', archivePath, '-C', destination]);
        return;
    }
    execFileSync('unzip', ['-o', '-q', archivePath, '-d', destination]);
}

function extractTarXz(archivePath, destination) {
    mkdirSync(destination, { recursive: true });
    if (process.platform === 'win32') {
        const systemTar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
        execFileSync(existsSync(systemTar) ? systemTar : 'tar', ['-xf', archivePath, '-C', destination]);
        return;
    }
    execFileSync('tar', ['-xJf', archivePath, '-C', destination]);
}

function findFile(directory, fileName) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const fullPath = join(directory, entry.name);
        if (entry.isFile() && entry.name === fileName) {
            return fullPath;
        }
        if (entry.isDirectory()) {
            const found = findFile(fullPath, fileName);
            if (found) {
                return found;
            }
        }
    }
    return null;
}

function findDirectory(directory, name) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
            continue;
        }
        const fullPath = join(directory, entry.name);
        const found = entry.name === name ? fullPath : findDirectory(fullPath, name);
        if (found) {
            return found;
        }
    }
    return null;
}

function installFile(source, name) {
    const target = join(BIN_DIR, name);
    copyFileSync(source, target);
    chmodSync(target, 0o755);
}

async function fetchYtdlp() {
    if (isPresent(TARGET.ytdlpFile)) {
        return;
    }
    console.log(`> yt-dlp (${TARGET.ytdlpAsset})`);
    const sums = (await download(`${YTDLP_BASE}/SHA2-256SUMS`)).toString('utf-8');
    const expected = sums.split('\n').map((line) => {
        return line.trim().split(/\s+/);
    }).find(([, name]) => {
        return name === TARGET.ytdlpAsset;
    });
    if (!expected) {
        throw new Error(`${TARGET.ytdlpAsset} not found in SHA2-256SUMS`);
    }
    const binary = await download(`${YTDLP_BASE}/${TARGET.ytdlpAsset}`);
    verify('sha256', binary, expected[0], 'yt-dlp');
    const target = join(BIN_DIR, TARGET.ytdlpFile);
    writeFileSync(`${target}.tmp`, binary);
    chmodSync(`${target}.tmp`, 0o755);
    renameSync(`${target}.tmp`, target);
}

async function fetchDeno(workDir) {
    if (isPresent(TARGET.denoFile)) {
        return;
    }
    console.log('> deno');
    const expected = extractHash((await download(`${DENO_BASE}/${TARGET.denoArchive}.sha256sum`)).toString('utf-8'), 64);
    const archive = await download(`${DENO_BASE}/${TARGET.denoArchive}`);
    verify('sha256', archive, expected, 'deno');
    const archivePath = join(workDir, 'deno.zip');
    writeFileSync(archivePath, archive);
    const extracted = join(workDir, 'deno');
    extractZip(archivePath, extracted);
    const binary = findFile(extracted, TARGET.denoFile);
    if (!binary) {
        throw new Error(`${TARGET.denoFile} not found in the deno archive`);
    }
    installFile(binary, TARGET.denoFile);
}

function isFfmpegBuildUrl(url) {
    return url.startsWith(`${FFMPEG_BASE}/`) && TARGET.ffmpegAsset.test(url.slice(FFMPEG_BASE.length + 1));
}

function readFfmpegMarker() {
    if (!existsSync(FFMPEG_SOURCE_MARKER)) {
        return null;
    }
    const [url, ...libraries] = readFileSync(FFMPEG_SOURCE_MARKER, 'utf-8').split('\n').map((line) => {
        return line.trim();
    }).filter((line) => {
        return line.length > 0;
    });
    return url === undefined ? null : { url, libraries };
}

function isFfmpegCurrent() {
    const marker = readFfmpegMarker();
    if (marker === null || !isFfmpegBuildUrl(marker.url) || marker.libraries.length === 0) {
        return false;
    }
    return isPresent(...TARGET.ffmpegFiles) && marker.libraries.every((library) => {
        return existsSync(join(BIN_DIR, library));
    });
}

async function newestFfmpegBuild() {
    let newest = null;
    for (const line of (await download(FFMPEG_CHECKSUMS_URL)).toString('utf-8').split('\n')) {
        const [sha256, name] = line.trim().split(/\s+/);
        const branch = name === undefined ? null : TARGET.ffmpegAsset.exec(name);
        if (branch === null || !/^[0-9a-f]{64}$/i.test(sha256)) {
            continue;
        }
        const order = Number(branch[1]) * 1000 + Number(branch[2]);
        if (newest === null || order > newest.order) {
            newest = { url: `${FFMPEG_BASE}/${name}`, sha256, order };
        }
    }
    if (newest === null) {
        throw new Error(`No ${PLATFORM} build of ffmpeg is listed in ${FFMPEG_CHECKSUMS_URL}`);
    }
    return newest;
}

function installFfmpegLibraryFolder(extracted) {
    const libraries = findDirectory(extracted, 'lib');
    if (!libraries) {
        throw new Error('lib folder not found in the ffmpeg archive');
    }
    rmSync(LIB_DIR, { recursive: true, force: true });
    cpSync(libraries, LIB_DIR, { recursive: true, verbatimSymlinks: true });
    return readdirSync(LIB_DIR).map((name) => {
        return `../lib/${name}`;
    });
}

function removeLibrariesBesideExecutables() {
    for (const name of readdirSync(BIN_DIR)) {
        if (name.toLowerCase().endsWith('.dll')) {
            rmSync(join(BIN_DIR, name), { force: true });
        }
    }
}

function installFfmpegLibrariesBesideExecutables(executablesDir) {
    removeLibrariesBesideExecutables();
    const libraries = readdirSync(executablesDir).filter((name) => {
        return name.toLowerCase().endsWith('.dll');
    });
    if (libraries.length === 0) {
        throw new Error('no .dll found beside the executables of the ffmpeg archive');
    }
    for (const name of libraries) {
        installFile(join(executablesDir, name), name);
    }
    return libraries;
}

async function fetchFfmpeg(workDir) {
    if (isFfmpegCurrent()) {
        return;
    }
    console.log('> ffmpeg + ffprobe');
    const build = await newestFfmpegBuild();
    const archive = await download(build.url);
    verify('sha256', archive, build.sha256, 'ffmpeg');
    const isZip = build.url.endsWith('.zip');
    const archivePath = join(workDir, isZip ? 'ffmpeg.zip' : 'ffmpeg.tar.xz');
    writeFileSync(archivePath, archive);
    const extracted = join(workDir, 'ffmpeg');
    if (isZip) {
        extractZip(archivePath, extracted);
    } else {
        mkdirSync(extracted, { recursive: true });
        execFileSync('tar', ['-xJf', archivePath, '-C', extracted]);
    }
    rmSync(FFMPEG_SOURCE_MARKER, { force: true });
    let executablesDir = null;
    for (const name of TARGET.ffmpegFiles) {
        const binary = findFile(extracted, name);
        if (!binary) {
            throw new Error(`${name} not found in the ffmpeg archive`);
        }
        installFile(binary, name);
        executablesDir = dirname(binary);
    }
    const libraries = TARGET.ffmpegLibraries === FFMPEG_LIBRARIES_IN_LIB_FOLDER
        ? installFfmpegLibraryFolder(extracted)
        : installFfmpegLibrariesBesideExecutables(executablesDir);
    const license = findFile(extracted, 'GPLv3.txt') ?? findFile(extracted, 'LICENSE.txt') ?? findFile(extracted, 'LICENSE');
    if (license) {
        copyFileSync(license, join(BIN_DIR, 'ffmpeg-GPLv3.txt'));
    }
    writeFileSync(FFMPEG_SOURCE_MARKER, `${[build.url, ...libraries].join('\n')}\n`);
}

function expectedAniMarker() {
    return `${Object.values(ANI_SOURCES).map((source) => {
        return source.sha256;
    }).join('\n')}\n`;
}

function isAniCurrent() {
    const sameSources = existsSync(ANI_MARKER) && readFileSync(ANI_MARKER, 'utf-8') === expectedAniMarker();
    return !FORCE && sameSources && ANI_FILES.every((name) => {
        return existsSync(join(ANI_DIR, name));
    });
}

async function downloadWithFallback(source, label) {
    try {
        return await download(source.url);
    } catch (error) {
        if (!source.fallbackUrl) {
            throw error;
        }
        console.warn(`${label}: primary download failed (${error.message}); using fallback`);
        return download(source.fallbackUrl);
    }
}

async function fetchVerified(source, label) {
    const data = await downloadWithFallback(source, label);
    verify('sha256', data, source.sha256, label);
    return data;
}

async function crossCheckPublishedHash(source, label) {
    if (!source.publishedSums) {
        return;
    }
    let sumsText;
    try {
        sumsText = (await download(source.publishedSums)).toString('utf-8');
    } catch (error) {
        console.warn(`${label}: could not reach ${source.publishedSums} (${error.message}); trusting the pinned hash`);
        return;
    }
    const line = sumsText.split('\n').find((candidate) => {
        return candidate.trim().endsWith(source.publishedName);
    });
    if (!line) {
        console.warn(`${label}: not listed in ${source.publishedSums} any more; trusting the pinned hash`);
        return;
    }
    if (extractHash(line, 64).toLowerCase() !== source.sha256) {
        throw new Error(`${label}: the checksum published at ${source.publishedSums} differs from the pinned one`);
    }
}

async function fetchAniTools(workDir) {
    if (isAniCurrent()) {
        return;
    }
    console.log('> ani-cli + busybox + curl');
    mkdirSync(ANI_DIR, { recursive: true });
    writeFileSync(join(workDir, 'ani-cli'), await fetchVerified(ANI_SOURCES.aniCli, 'ani-cli'));
    writeFileSync(join(workDir, ANI.busyboxFile), await fetchVerified(ANI_SOURCES.busybox, 'busybox'));
    await crossCheckPublishedHash(ANI_SOURCES.busybox, 'busybox');
    const curlArchive = join(workDir, 'curl.tar.xz');
    writeFileSync(curlArchive, await fetchVerified(ANI_SOURCES.curl, 'curl'));
    const extracted = join(workDir, 'curl');
    extractTarXz(curlArchive, extracted);
    const curl = findFile(extracted, ANI.curlFile);
    if (!curl) {
        throw new Error(`${ANI.curlFile} not found in the static-curl archive`);
    }
    for (const [source, name] of [[join(workDir, 'ani-cli'), 'ani-cli'], [join(workDir, ANI.busyboxFile), ANI.busyboxFile], [curl, ANI.curlFile]]) {
        const target = join(ANI_DIR, name);
        copyFileSync(source, target);
        chmodSync(target, 0o755);
    }
    writeFileSync(ANI_MARKER, expectedAniMarker());
}

async function main() {
    mkdirSync(BIN_DIR, { recursive: true });
    const workDir = mkdtempSync(join(tmpdir(), 'pullwave-bin-'));
    try {
        await fetchYtdlp();
        await fetchDeno(workDir);
        await fetchFfmpeg(workDir);
        await fetchAniTools(workDir);
        console.log(`Binaries for ${PLATFORM} ready in ${BIN_DIR}`);
    } finally {
        rmSync(workDir, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error.message);
    process.exit(1);
});
