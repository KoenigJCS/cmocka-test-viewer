import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as vscode from 'vscode';
import { CoverageRun } from '../coverage';

suite('GCC coverage', () => {
	test('collects isolated coverage from the selected execution', async function () {
		if (process.platform !== 'linux') { this.skip(); }
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cmocka-coverage-test-'));
		const coverage = await CoverageRun.create();
		try {
			const source = path.join(directory, 'example.c');
			const binary = path.join(directory, 'example');
			await fs.writeFile(source, 'int main(int argc, char **argv) {\n if (argc > 1) {\n  return argv[1][0];\n }\n return 0;\n}\n');
			execFileSync('gcc', ['--coverage', '-O0', source, '-o', binary]);
			const gcovWrapper = path.join(directory, 'custom-gcov');
			const gcovMarker = path.join(directory, 'gcov-used');
			await fs.writeFile(gcovWrapper, `#!/bin/sh\nprintf used > "${gcovMarker}"\nexec gcov "$@"\n`, { mode: 0o700 });
			execFileSync(binary, [], { env: { ...process.env, ...await coverage.environment(gcovWrapper) } });
			const results: vscode.FileCoverage[] = [];
			const details = new WeakMap<vscode.FileCoverage, vscode.FileCoverageDetail[]>();
			await coverage.collect({
				addCoverage: result => { results.push(result); },
				appendOutput: () => {}
			}, details, new vscode.CancellationTokenSource().token);
			const result = results.find(item => item.uri.fsPath === source);
			assert.ok(result);
			assert.strictEqual(await fs.readFile(gcovMarker, 'utf8'), 'used');
			assert.strictEqual(result.statementCoverage.total, 4);
			assert.strictEqual(result.statementCoverage.covered, 3);
			assert.ok(details.get(result)?.some(item => item instanceof vscode.StatementCoverage && item.executed === 1));
			assert.ok(details.get(result)?.some(item => item instanceof vscode.StatementCoverage && item.executed === 0));
			await assert.rejects(fs.access(path.join(directory, 'example.gcda')));

			execFileSync(binary, [''], { env: { ...process.env, ...await coverage.environment() } });
			const combined: vscode.FileCoverage[] = [];
			await coverage.collect({
				addCoverage: item => { combined.push(item); },
				appendOutput: () => {}
			}, details, new vscode.CancellationTokenSource().token);
			const combinedResult = combined.find(item => item.uri.fsPath === source);
			assert.ok(combinedResult);
			assert.strictEqual(combinedResult.statementCoverage.covered, 4);
			assert.ok(details.get(combinedResult)?.some(item => item instanceof vscode.StatementCoverage && item.executed === 2));
			await assert.rejects(fs.access(path.join(directory, 'example.gcda')));
		} finally {
			await coverage.dispose();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});

	test('reports missing instrumentation', async () => {
		const coverage = await CoverageRun.create();
		try {
			await coverage.environment();
			await assert.rejects(coverage.collect({ addCoverage: () => {}, appendOutput: () => {} },
				new WeakMap(), new vscode.CancellationTokenSource().token), /No coverage data/);
		} finally {
			await coverage.dispose();
		}
	});
});
