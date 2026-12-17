import * as path from 'path';

export function toHostPath(file: string, cygwinRoot?: string): string {
	if (!cygwinRoot || !file.startsWith('/') || file.startsWith('//')) { return file; }
	const drive = file.match(/^\/cygdrive\/([A-Za-z])(?=\/|$)(.*)$/);
	if (drive) { return path.win32.normalize(`${drive[1]}:${drive[2] || '/'}`); }
	return path.win32.join(cygwinRoot, file.replace(/^\/usr\/(bin|lib)(?=\/|$)/, '/$1'));
}

export function toolEnvironment(cygwinRoot?: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const env = { ...base };
	if (cygwinRoot) {
		const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH') ?? 'PATH';
		env[key] = [path.win32.join(cygwinRoot, 'bin'), env[key]].filter(Boolean).join(';');
	}
	return env;
}
