import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { BUSYBOX_APPLETS, WINDOWS_SYSTEM_VARIABLES } from '@main/services/aniCliLocator';
import { executableName } from '@main/services/binaryResolver';

export const RESOURCES_DIR = join(__dirname, '../../resources');
export const ANI_BIN_DIR = join(RESOURCES_DIR, 'bin', 'ani');
export const BUSYBOX_PATH = join(ANI_BIN_DIR, executableName('busybox'));
export const CURL_PATH = join(ANI_BIN_DIR, executableName('curl'));
export const ANI_CLI_PATH = join(ANI_BIN_DIR, 'ani-cli');
export const RUNNER_PATH = join(RESOURCES_DIR, 'ani-scripts', 'pullwave-run.sh');

export function toShellPath(path: string): string {
    return process.platform === 'win32' ? path.replaceAll('\\', '/') : path;
}

export function windowsSystemEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    if (process.platform !== 'win32') {
        return {};
    }
    const env: NodeJS.ProcessEnv = {};
    WINDOWS_SYSTEM_VARIABLES.forEach((key) => {
        const value = baseEnv[key];
        if (value !== undefined) {
            env[key] = value;
        }
    });
    return env;
}

export function prepareBusyboxTools(directory: string, applets: readonly string[] = BUSYBOX_APPLETS): string {
    mkdirSync(directory, { recursive: true });
    if (process.platform !== 'win32') {
        applets.forEach((name) => {
            const target = join(directory, name);
            if (!existsSync(target)) {
                symlinkSync(BUSYBOX_PATH, target);
            }
        });
    }
    return directory;
}

export function busyboxEnv(folders: readonly string[], extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    const pathKey = process.platform === 'win32' ? 'Path' : 'PATH';
    return {
        ...windowsSystemEnv(),
        [pathKey]: folders.join(delimiter),
        ...extra
    };
}
