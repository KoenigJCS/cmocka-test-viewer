import * as path from 'path';

export interface CompileEntry {
	directory: string;
	file: string;
	command?: string;
	arguments?: string[];
	output?: string;
}

export interface TestCase {
	name: string;
	/** Zero-based source line of the registration. */
	line: number;
}

/** Infer the native executable from a CMake object-file path in the compile database. */
export function executableForEntry(entry: CompileEntry, buildDirectory?: string): string | undefined {
	if (typeof entry.directory !== 'string' || typeof entry.file !== 'string') { return undefined; }
	const outputIndex = entry.arguments?.indexOf('-o') ?? -1;
	const commandOutput = outputIndex >= 0 ? entry.arguments?.[outputIndex + 1]
		: entry.command?.match(/(?:^|\s)-o\s+(?:"([^"]+)"|'([^']+)'|(\S+))/)?.slice(1).find(Boolean);
	const output = commandOutput ?? entry.output;
	if (!output) { return undefined; }
	const match = output.replace(/\\/g, '/').match(/^(.*?)CMakeFiles\/([^/]+)\.dir\//);
	if (!match) { return undefined; }
	return path.resolve(commandOutput ? entry.directory : (buildDirectory ?? entry.directory), match[1], match[2] + (process.platform === 'win32' ? '.exe' : ''));
}

export function discoverCases(source: string): TestCase[] {
	// Preserve offsets while ignoring commented-out macros and string literals.
	const cleaned = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
		match => match.replace(/[^\n]/g, ' '));
	const cases: TestCase[] = [];
	const seen = new Set<string>();
	const pattern = /\bcmocka_unit_test(?:_setup|_teardown|_setup_teardown|_prestate)?\s*\(\s*([A-Za-z_]\w*)/g;
	for (const match of cleaned.matchAll(pattern)) {
		if (!seen.has(match[1])) {
			seen.add(match[1]);
			cases.push({ name: match[1], line: cleaned.slice(0, match.index).split('\n').length - 1 });
		}
	}
	return cases;
}

export interface FailureLocation {
	file: string;
	/** One-based source line reported by CMocka. */
	line: number;
	message: string;
}

export interface TestResult {
	status: 'passed' | 'failed' | 'skipped';
	failures: FailureLocation[];
}

export interface ParsedTestRun {
	results: Map<string, TestResult>;
	/** A started case without an end marker, for example after a crash. */
	incompleteTest?: string;
}

/** Associate CMocka result and assertion records with the currently running case. */
export function parseTestRun(output: string): ParsedTestRun {
	const results = new Map<string, TestResult>();
	let current: string | undefined;
	let message = '';
	let failures: FailureLocation[] = [];
	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.replace(/^(?:\s*\[build\]\s*)+/, '').replace(/\x1b\[[0-9;]*m/g, '');
		const start = line.match(/\[\s*RUN\s*\]\s+([A-Za-z_]\w*)\s*$/);
		if (start) { current = start[1]; results.delete(current); message = ''; failures = []; continue; }
		if (!current) { continue; }
		const error = line.match(/\[\s*ERROR\s*\]\s*---\s*(.*)$/);
		if (error) { message = error[1]; continue; }
		const location = line.match(/\[\s*LINE\s*\]\s*---\s*(.+):(\d+):\s*(?:error:\s*)?(.*)$/);
		if (location && Number(location[2]) > 0) {
			failures.push({ file: location[1], line: Number(location[2]), message: message || location[3] || 'CMocka assertion failed' });
		}
		const end = line.match(/\[\s*(OK|FAILED|SKIPPED)\s*\]\s+([A-Za-z_]\w*)\s*$/);
		if (end && end[2] === current) {
			results.set(current, { status: end[1] === 'OK' ? 'passed' : end[1] === 'FAILED' ? 'failed' : 'skipped', failures });
			current = undefined;
		}
	}
	return { results, incompleteTest: current };
}

export function parseTestOutput(output: string): Map<string, TestResult> {
	return parseTestRun(output).results;
}
