import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as vscode from 'vscode';

const execFileAsync = promisify(execFile);

interface GcovReport {
	current_working_directory: string;
	files: { file: string; lines: { line_number: number; count: number }[] }[];
}

export class CoverageRun {
	private groups: { directory: string; gcov: string }[] = [];

	private constructor(private readonly directory: string) {}

	static async create(): Promise<CoverageRun> {
		return new CoverageRun(await fs.mkdtemp(path.join(os.tmpdir(), 'cmocka-coverage-')));
	}

	async environment(gcov = 'gcov'): Promise<NodeJS.ProcessEnv> {
		const directory = path.join(this.directory, String(this.groups.length));
		await fs.mkdir(directory);
		this.groups.push({ directory, gcov });
		// Keep counters from each execution separate from the build's existing .gcda files.
		return { GCOV_PREFIX: directory, GCOV_PREFIX_STRIP: '0' };
	}

	async collect(run: Pick<vscode.TestRun, 'appendOutput' | 'addCoverage'>, details: WeakMap<vscode.FileCoverage, vscode.FileCoverageDetail[]>, token: vscode.CancellationToken): Promise<void> {
		const files: { file: string; prefix: string; gcov: string }[] = [];
		const visit = async (directory: string, prefix: string, gcov: string): Promise<void> => {
			for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
				const name = path.join(directory, entry.name);
				if (entry.isDirectory()) { await visit(name, prefix, gcov); }
				else if (entry.isFile() && name.endsWith('.gcda')) { files.push({ file: name, prefix, gcov }); }
			}
		};
		for (const group of this.groups) {
			const previous = files.length;
			await visit(group.directory, group.directory, group.gcov);
			if (previous === files.length) {
				throw new Error('No coverage data was produced for a selected test execution. Build all selected tests and their dependencies with GCC --coverage, then run them again.');
			}
		}
		const coverage = new Map<string, Map<number, number>>();
		for (const { file, prefix, gcov } of files) {
			if (token.isCancellationRequested) { return; }
			const relative = path.relative(prefix, file);
			const original = path.join(path.parse(process.cwd()).root, relative);
			const gcno = file.slice(0, -5) + '.gcno';
			await fs.copyFile(original.slice(0, -5) + '.gcno', gcno);
			const result = await execFileAsync(gcov, ['--json-format', '--stdout', gcno], { maxBuffer: 32 * 1024 * 1024 });
			if (result.stderr.trim()) { run.appendOutput(`${gcov}: ${result.stderr.replace(/\r?\n/g, '\r\n')}\r\n`); }
			const report: GcovReport = JSON.parse(result.stdout);
			for (const source of report.files) {
				const sourcePath = path.resolve(report.current_working_directory, source.file);
				const lines = coverage.get(sourcePath) ?? new Map<number, number>();
				for (const line of source.lines) {
					if (line.line_number > 0) { lines.set(line.line_number, (lines.get(line.line_number) ?? 0) + line.count); }
				}
				coverage.set(sourcePath, lines);
			}
		}
		for (const [file, lines] of coverage) {
			const statements = [...lines].sort((a, b) => a[0] - b[0])
				.map(([line, count]) => new vscode.StatementCoverage(count, new vscode.Position(line - 1, 0)));
			const result = vscode.FileCoverage.fromDetails(vscode.Uri.file(file), statements);
			details.set(result, statements);
			run.addCoverage(result);
		}
	}

	async dispose(): Promise<void> {
		await fs.rm(this.directory, { recursive: true, force: true });
	}
}
